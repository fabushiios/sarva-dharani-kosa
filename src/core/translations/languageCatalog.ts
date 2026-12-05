/**
 * src/core/translations/languageCatalog.ts
 *
 * Pure, DOM-free 30-mode Scripture Full-Text Language Catalog (Contract 4),
 * lean client-side Traditional->Simplified Buddhist Classical Chinese converter (`lzh-Hans`),
 * surrogate-safe UTF-16 span mapper, and 1:1 `paraIndex` alignment helpers with
 * unconditional Xuanzang `五不翻` verbatim dhāraṇī preservation.
 *
 * Pure metadata & validators live in `./languageMeta` (zero external deps) and are
 * re-exported here for full backward compatibility.
 */
import { ConverterFactory } from 'opencc-js/core';
import dictCompat from 'opencc-js/dict/CJK_Compatibility_Ideographs';
import dictTSPhrases from 'opencc-js/dict/TSPhrases';
import dictTSChars from 'opencc-js/dict/TSCharacters';

import {
  SCRIPTURE_LANGUAGE_CATALOG,
  type ScriptureLangMeta,
} from './languageMeta';

export {
  SCRIPTURE_LANGUAGE_GROUPS,
  SCRIPTURE_LANGUAGE_CATALOG,
  STATIC_DB_SCRIPTURE_LANG_CODES,
  isValidScriptureLangCode,
  isStaticDbScriptureLangCode,
  getScriptureLanguageMeta,
  getScriptureLanguageMetaOrDefault,
  mapUtf16SpanAcrossConvertedText,
  normalizeCanonicalParaKind,
  alignScriptureParagraphs,
  type ScriptureLangGroup,
  type ScriptureLangCode,
  type ScriptureLangMeta,
  type ScriptureLangGroupMeta,
  type CanonicalParaKind,
  type AlignableParagraphInput,
  type AlignedScriptureParagraph,
} from './languageMeta';

// ── Lean Client-Side Traditional -> Simplified Buddhist Classical Chinese ────

/**
 * 17 common CBETA Taishō historical orthographic variants left unconverted by
 * standard OpenCC `TSCharacters` (strictly 1-to-1 BMP replacements).
 */
const CBETA_BUDDHIST_T2S_OVERRIDES: ReadonlyArray<readonly [string, string]> = [
  ['呪', '咒'],
  ['廻', '回'],
  ['衞', '卫'],
  ['覩', '睹'],
  ['甞', '尝'],
  ['慙', '惭'],
  ['堦', '阶'],
  ['墖', '塔'],
  ['麤', '粗'],
  ['闗', '关'],
  ['鬪', '斗'],
  ['聼', '听'],
  ['躰', '体'],
  ['叅', '参'],
  ['恠', '怪'],
  ['刼', '劫'],
  ['寚', '宝'],
];

let cachedTradToSimp: ((text: string) => string) | null = null;
const TRAD_TO_SIMP_LRU = new Map<string, string>();
const MAX_TRAD_TO_SIMP_LRU = 2048;

/**
 * Convert Traditional Classical Chinese (`lzh` / CBETA) to accurate Simplified Chinese
 * (`lzh-Hans`) using lazy-initialized OpenCC `t2s` + CBETA Taishō orthographic overrides.
 * Never uses destructive search-folding variants (`foldCjkVariant`).
 */
export function convertTradToSimp(text: string): string {
  if (!text) return text;
  if (text.length <= 2048) {
    const hit = TRAD_TO_SIMP_LRU.get(text);
    if (hit !== undefined) return hit;
  }
  if (!cachedTradToSimp) {
    cachedTradToSimp = ConverterFactory(
      [dictCompat, CBETA_BUDDHIST_T2S_OVERRIDES],
      [dictTSPhrases, dictTSChars]
    );
  }
  const converted = cachedTradToSimp(text);
  if (text.length <= 2048) {
    if (TRAD_TO_SIMP_LRU.size >= MAX_TRAD_TO_SIMP_LRU) {
      const oldest = TRAD_TO_SIMP_LRU.keys().next().value;
      if (oldest !== undefined) TRAD_TO_SIMP_LRU.delete(oldest);
    }
    TRAD_TO_SIMP_LRU.set(text, converted);
  }
  return converted;
}

export const toSimplifiedClassicalChinese = convertTradToSimp;

/**
 * Filter all 30 scripture language modes by ISO/mode code, BCP-47 tag, Chinese name
 * (Simplified or Traditional), native name, English name, or search alias.
 */
export function filterScriptureLanguages(query: string): ScriptureLangMeta[] {
  const raw = typeof query === 'string' ? query.trim() : '';
  if (!raw) return [...SCRIPTURE_LANGUAGE_CATALOG];

  const qLower = raw.toLowerCase();
  const qSimp = convertTradToSimp(raw).toLowerCase();

  return SCRIPTURE_LANGUAGE_CATALOG.filter((item) => {
    const fields: string[] = [
      item.code,
      item.htmlLang,
      item.zhName,
      item.nativeName,
      item.enName,
      item.shortLabel,
      ...(item.searchAliases ?? []),
    ];
    for (const field of fields) {
      const fLower = field.toLowerCase();
      if (fLower.includes(qLower) || (qSimp !== qLower && fLower.includes(qSimp))) {
        return true;
      }
    }
    return false;
  });
}
