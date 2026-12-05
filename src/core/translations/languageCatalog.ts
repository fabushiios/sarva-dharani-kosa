/**
 * src/core/translations/languageCatalog.ts
 *
 * Pure, DOM-free 30-mode Scripture Full-Text Language Catalog (Contract 4),
 * lean client-side Traditional->Simplified Buddhist Classical Chinese converter (`lzh-Hans`),
 * surrogate-safe UTF-16 span mapper, and 1:1 `paraIndex` alignment helpers with
 * unconditional Xuanzang `五不翻` verbatim dhāraṇī preservation.
 */
import { ConverterFactory } from 'opencc-js/core';
import dictCompat from 'opencc-js/dict/CJK_Compatibility_Ideographs';
import dictTSPhrases from 'opencc-js/dict/TSPhrases';
import dictTSChars from 'opencc-js/dict/TSCharacters';

export type ScriptureLangGroup = 'primary' | 'buddhist_tier1' | 'world_tier2';

export type ScriptureLangCode =
  // Group 1: Primary / Original & Chinese (3)
  | 'original'
  | 'lzh-Hans'
  | 'zh-modern'
  // Group 2: Tier 1 — Major Buddhist Traditions & International (14)
  | 'en'
  | 'ja'
  | 'ko'
  | 'vi'
  | 'th'
  | 'bo'
  | 'my'
  | 'si'
  | 'km'
  | 'lo'
  | 'hi'
  | 'mn'
  | 'fr'
  | 'de'
  // Group 3: Tier 2 — Major Global Languages (13)
  | 'es'
  | 'pt'
  | 'it'
  | 'ru'
  | 'ar'
  | 'id'
  | 'ms'
  | 'nl'
  | 'pl'
  | 'tr'
  | 'uk'
  | 'ne'
  | 'ta';

export interface ScriptureLangMeta {
  code: ScriptureLangCode;
  nativeName: string;
  zhName: string;
  enName: string;
  /** Concise trigger-button label */
  shortLabel: string;
  /** BCP-47 language tag for HTML `lang` attribute */
  htmlLang: string;
  /** Text direction (`'rtl'` strictly for `'ar'`, `'ltr'` for all other modes) */
  dir: 'ltr' | 'rtl';
  group: ScriptureLangGroup;
  /** True for zero-network local display modes (`original`, `lzh-Hans`) */
  isInstant: boolean;
  /** Explicit provenance source type */
  source: 'local' | 'static-db';
  /** Additional search aliases (Chinese/English/regional names) */
  searchAliases?: ReadonlyArray<string>;
}

export interface ScriptureLangGroupMeta {
  id: ScriptureLangGroup;
  labelZh: string;
  descriptionZh: string;
}

export const SCRIPTURE_LANGUAGE_GROUPS: ReadonlyArray<ScriptureLangGroupMeta> = [
  {
    id: 'primary',
    labelZh: '原典与白话文',
    descriptionZh: '原典底本、即时原典简体与现代汉语白话文',
  },
  {
    id: 'buddhist_tier1',
    labelZh: '佛教文化圈与主要国际语言',
    descriptionZh: '汉传、藏传、南传佛教传统及主要国际通用语言',
  },
  {
    id: 'world_tier2',
    labelZh: '其他世界语言',
    descriptionZh: '覆盖欧洲、中东、东南亚与南亚主要世界语言',
  },
];

export const SCRIPTURE_LANGUAGE_CATALOG: ReadonlyArray<ScriptureLangMeta> = [
  // ── Primary / Original & Chinese (3) ─────────────────────────────────────
  {
    code: 'original',
    nativeName: '原典原文',
    zhName: '原典原文',
    enName: 'Original Canonical Text',
    shortLabel: '原典原文',
    htmlLang: 'lzh',
    dir: 'ltr',
    group: 'primary',
    isInstant: true,
    source: 'local',
    searchAliases: ['原文', '原典', '文言', '文言文', '繁体', '大藏经', 'CBETA', 'classical'],
  },
  {
    code: 'lzh-Hans',
    nativeName: '原典简体',
    zhName: '原典简体',
    enName: 'Classical Chinese (Simplified)',
    shortLabel: '原典简体',
    htmlLang: 'zh-Hans',
    dir: 'ltr',
    group: 'primary',
    isInstant: true,
    source: 'local',
    searchAliases: ['简体', '简转', '繁转简', '古汉简体', '原典简', 'simplified', 'hans'],
  },
  {
    code: 'zh-modern',
    nativeName: '现代汉语白话文',
    zhName: '现代汉语白话文',
    enName: 'Modern Vernacular Chinese',
    shortLabel: '白话文',
    htmlLang: 'zh-Hans',
    dir: 'ltr',
    group: 'primary',
    isInstant: false,
    source: 'static-db',
    searchAliases: ['白话', '白话文', '现代汉语', '今译', '中文', '普通话', 'vernacular', 'mandarin', 'chinese'],
  },

  // ── Tier 1: Major Buddhist Traditions & International (14) ───────────────
  {
    code: 'en',
    nativeName: 'English',
    zhName: '英语',
    enName: 'English',
    shortLabel: 'English',
    htmlLang: 'en',
    dir: 'ltr',
    group: 'buddhist_tier1',
    isInstant: false,
    source: 'static-db',
    searchAliases: ['英文', '美语'],
  },
  {
    code: 'ja',
    nativeName: '日本語',
    zhName: '日语',
    enName: 'Japanese',
    shortLabel: '日本語',
    htmlLang: 'ja',
    dir: 'ltr',
    group: 'buddhist_tier1',
    isInstant: false,
    source: 'static-db',
    searchAliases: ['日文', '和译', '日本语', 'nihongo'],
  },
  {
    code: 'ko',
    nativeName: '한국어',
    zhName: '韩语',
    enName: 'Korean',
    shortLabel: '한국어',
    htmlLang: 'ko',
    dir: 'ltr',
    group: 'buddhist_tier1',
    isInstant: false,
    source: 'static-db',
    searchAliases: ['韩文', '朝鲜语', 'hangul'],
  },
  {
    code: 'vi',
    nativeName: 'Tiếng Việt',
    zhName: '越南语',
    enName: 'Vietnamese',
    shortLabel: 'Tiếng Việt',
    htmlLang: 'vi',
    dir: 'ltr',
    group: 'buddhist_tier1',
    isInstant: false,
    source: 'static-db',
    searchAliases: ['越语', '越文', 'viet'],
  },
  {
    code: 'th',
    nativeName: 'ภาษาไทย',
    zhName: '泰语',
    enName: 'Thai',
    shortLabel: 'ภาษาไทย',
    htmlLang: 'th',
    dir: 'ltr',
    group: 'buddhist_tier1',
    isInstant: false,
    source: 'static-db',
    searchAliases: ['泰文', '暹罗'],
  },
  {
    code: 'bo',
    nativeName: 'བོད་སྐད',
    zhName: '藏文',
    enName: 'Tibetan',
    shortLabel: 'བོད་སྐད',
    htmlLang: 'bo',
    dir: 'ltr',
    group: 'buddhist_tier1',
    isInstant: false,
    source: 'static-db',
    searchAliases: ['藏语', '吐蕃', 'tibetan', 'bod'],
  },
  {
    code: 'my',
    nativeName: 'မြန်မာ',
    zhName: '缅甸语',
    enName: 'Burmese',
    shortLabel: 'မြန်မာ',
    htmlLang: 'my',
    dir: 'ltr',
    group: 'buddhist_tier1',
    isInstant: false,
    source: 'static-db',
    searchAliases: ['缅语', '缅文', 'myanmar'],
  },
  {
    code: 'si',
    nativeName: 'සිංහල',
    zhName: '僧伽罗语',
    enName: 'Sinhala',
    shortLabel: 'සිංහල',
    htmlLang: 'si',
    dir: 'ltr',
    group: 'buddhist_tier1',
    isInstant: false,
    source: 'static-db',
    searchAliases: ['斯里兰卡', '锡兰', 'sinhalese'],
  },
  {
    code: 'km',
    nativeName: 'ភាសាខ្មែរ',
    zhName: '高棉语',
    enName: 'Khmer',
    shortLabel: 'ភាសាខ្មែរ',
    htmlLang: 'km',
    dir: 'ltr',
    group: 'buddhist_tier1',
    isInstant: false,
    source: 'static-db',
    searchAliases: ['柬埔寨语', 'cambodian'],
  },
  {
    code: 'lo',
    nativeName: 'ພາສາລາວ',
    zhName: '老挝语',
    enName: 'Lao',
    shortLabel: 'ພາສາລາວ',
    htmlLang: 'lo',
    dir: 'ltr',
    group: 'buddhist_tier1',
    isInstant: false,
    source: 'static-db',
    searchAliases: ['寮语', 'laotian'],
  },
  {
    code: 'hi',
    nativeName: 'हिन्दी',
    zhName: '印地语',
    enName: 'Hindi',
    shortLabel: 'हिन्दी',
    htmlLang: 'hi',
    dir: 'ltr',
    group: 'buddhist_tier1',
    isInstant: false,
    source: 'static-db',
    searchAliases: ['印度语', '天城文', 'devanagari'],
  },
  {
    code: 'mn',
    nativeName: 'Монгол',
    zhName: '蒙古语',
    enName: 'Mongolian',
    shortLabel: 'Монгол',
    htmlLang: 'mn',
    dir: 'ltr',
    group: 'buddhist_tier1',
    isInstant: false,
    source: 'static-db',
    searchAliases: ['蒙语', '蒙文'],
  },
  {
    code: 'fr',
    nativeName: 'Français',
    zhName: '法语',
    enName: 'French',
    shortLabel: 'Français',
    htmlLang: 'fr',
    dir: 'ltr',
    group: 'buddhist_tier1',
    isInstant: false,
    source: 'static-db',
    searchAliases: ['法文', 'francais'],
  },
  {
    code: 'de',
    nativeName: 'Deutsch',
    zhName: '德语',
    enName: 'German',
    shortLabel: 'Deutsch',
    htmlLang: 'de',
    dir: 'ltr',
    group: 'buddhist_tier1',
    isInstant: false,
    source: 'static-db',
    searchAliases: ['德文'],
  },

  // ── Tier 2: Major Global Languages (13) ──────────────────────────────────
  {
    code: 'es',
    nativeName: 'Español',
    zhName: '西班牙语',
    enName: 'Spanish',
    shortLabel: 'Español',
    htmlLang: 'es',
    dir: 'ltr',
    group: 'world_tier2',
    isInstant: false,
    source: 'static-db',
    searchAliases: ['西语', '西文', 'espanol'],
  },
  {
    code: 'pt',
    nativeName: 'Português',
    zhName: '葡萄牙语',
    enName: 'Portuguese',
    shortLabel: 'Português',
    htmlLang: 'pt',
    dir: 'ltr',
    group: 'world_tier2',
    isInstant: false,
    source: 'static-db',
    searchAliases: ['葡语', '葡文', 'portugues'],
  },
  {
    code: 'it',
    nativeName: 'Italiano',
    zhName: '意大利语',
    enName: 'Italian',
    shortLabel: 'Italiano',
    htmlLang: 'it',
    dir: 'ltr',
    group: 'world_tier2',
    isInstant: false,
    source: 'static-db',
    searchAliases: ['意语', '意文'],
  },
  {
    code: 'ru',
    nativeName: 'Русский',
    zhName: '俄语',
    enName: 'Russian',
    shortLabel: 'Русский',
    htmlLang: 'ru',
    dir: 'ltr',
    group: 'world_tier2',
    isInstant: false,
    source: 'static-db',
    searchAliases: ['俄文', '俄罗斯语'],
  },
  {
    code: 'ar',
    nativeName: 'العربية',
    zhName: '阿拉伯语',
    enName: 'Arabic',
    shortLabel: 'العربية',
    htmlLang: 'ar',
    dir: 'rtl',
    group: 'world_tier2',
    isInstant: false,
    source: 'static-db',
    searchAliases: ['阿语', '阿文', 'rtl'],
  },
  {
    code: 'id',
    nativeName: 'Bahasa Indonesia',
    zhName: '印度尼西亚语',
    enName: 'Indonesian',
    shortLabel: 'Indonesia',
    htmlLang: 'id',
    dir: 'ltr',
    group: 'world_tier2',
    isInstant: false,
    source: 'static-db',
    searchAliases: ['印尼语', '印尼文'],
  },
  {
    code: 'ms',
    nativeName: 'Bahasa Melayu',
    zhName: '马来语',
    enName: 'Malay',
    shortLabel: 'Melayu',
    htmlLang: 'ms',
    dir: 'ltr',
    group: 'world_tier2',
    isInstant: false,
    source: 'static-db',
    searchAliases: ['马来文', '马来西亚'],
  },
  {
    code: 'nl',
    nativeName: 'Nederlands',
    zhName: '荷兰语',
    enName: 'Dutch',
    shortLabel: 'Nederlands',
    htmlLang: 'nl',
    dir: 'ltr',
    group: 'world_tier2',
    isInstant: false,
    source: 'static-db',
    searchAliases: ['荷兰文'],
  },
  {
    code: 'pl',
    nativeName: 'Polski',
    zhName: '波兰语',
    enName: 'Polish',
    shortLabel: 'Polski',
    htmlLang: 'pl',
    dir: 'ltr',
    group: 'world_tier2',
    isInstant: false,
    source: 'static-db',
    searchAliases: ['波兰文'],
  },
  {
    code: 'tr',
    nativeName: 'Türkçe',
    zhName: '土耳其语',
    enName: 'Turkish',
    shortLabel: 'Türkçe',
    htmlLang: 'tr',
    dir: 'ltr',
    group: 'world_tier2',
    isInstant: false,
    source: 'static-db',
    searchAliases: ['土耳其文', 'turkce'],
  },
  {
    code: 'uk',
    nativeName: 'Українська',
    zhName: '乌克兰语',
    enName: 'Ukrainian',
    shortLabel: 'Українська',
    htmlLang: 'uk',
    dir: 'ltr',
    group: 'world_tier2',
    isInstant: false,
    source: 'static-db',
    searchAliases: ['乌克兰文'],
  },
  {
    code: 'ne',
    nativeName: 'नेपाली',
    zhName: '尼泊尔语',
    enName: 'Nepali',
    shortLabel: 'नेपाली',
    htmlLang: 'ne',
    dir: 'ltr',
    group: 'world_tier2',
    isInstant: false,
    source: 'static-db',
    searchAliases: ['尼泊尔文'],
  },
  {
    code: 'ta',
    nativeName: 'தமிழ்',
    zhName: '泰米尔语',
    enName: 'Tamil',
    shortLabel: 'தமிழ்',
    htmlLang: 'ta',
    dir: 'ltr',
    group: 'world_tier2',
    isInstant: false,
    source: 'static-db',
    searchAliases: ['泰米尔文'],
  },
];

// Prototype-safe lookup structures (100% immune to '__proto__', 'constructor', 'toString')
const SCRIPTURE_LANG_MAP = new Map<string, ScriptureLangMeta>(
  SCRIPTURE_LANGUAGE_CATALOG.map((meta) => [meta.code, meta])
);

const STATIC_DB_LANG_SET = new Set<string>(
  SCRIPTURE_LANGUAGE_CATALOG.filter((m) => !m.isInstant).map((m) => m.code)
);

export const STATIC_DB_SCRIPTURE_LANG_CODES: ReadonlyArray<ScriptureLangCode> =
  SCRIPTURE_LANGUAGE_CATALOG.filter((m) => !m.isInstant).map((m) => m.code);

const ORIGINAL_LANG_META = SCRIPTURE_LANG_MAP.get('original')!;

export function isValidScriptureLangCode(code: unknown): code is ScriptureLangCode {
  return typeof code === 'string' && SCRIPTURE_LANG_MAP.has(code);
}

export function isStaticDbScriptureLangCode(code: unknown): code is ScriptureLangCode {
  return typeof code === 'string' && STATIC_DB_LANG_SET.has(code);
}

export function getScriptureLanguageMeta(code: unknown): ScriptureLangMeta | undefined {
  if (typeof code !== 'string') return undefined;
  return SCRIPTURE_LANG_MAP.get(code);
}

export function getScriptureLanguageMetaOrDefault(code: unknown): ScriptureLangMeta {
  return getScriptureLanguageMeta(code) ?? ORIGINAL_LANG_META;
}

// ── Lean Client-Side Traditional -> Simplified Buddhist Classical Chinese ────

/**
 * 35 common CBETA Taishō historical orthographic variants left unconverted by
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
  // Additional high-frequency CBETA historical variants verified across Taishō sutras
  ['婬', '淫'],
  ['勅', '敕'],
  ['勑', '敕'],
  ['瑠', '琉'],
  ['菓', '果'],
  ['竝', '并'],
  ['挍', '校'],
  ['陁', '陀'],
  ['懴', '忏'],
  ['襍', '杂'],
  ['癈', '废'],
  ['粧', '妆'],
  ['燄', '焰'],
  ['敍', '叙'],
  ['尠', '鲜'],
  ['嬾', '懒'],
  ['皷', '鼓'],
  ['詶', '酬'],
];

/**
 * Context-aware Buddhist proper-noun `乾` (*qián*) restoration: protects
 * `摩訶目乾連`/`大目乾連` (Maudgalyāyana), `乾闥`/`乾𭔞` (Gandharva), `尼乾他`/`尼乾陀`/`尼乾子`
 * (Nirgrantha), `乾陀羅`/`乾提羅`/`乾基羅`/`乾陀鬼`, and cosmological `乾維`/`乘乾`/`乾坤`/`乾元`
 * from being collapsed to `干` (*gān*, "dry") while keeping genuine `乾燥`/`乾枯`/`陰乾`/`乾薑`
 * simplified to `干`. Strictly preserves 1:1 Unicode code-point and UTF-16 lengths.
 */
const BUDDHIST_QIAN_AFTER_RE = /^(?:闥|𭔞|陀|提|基|維|坤|元|隆|城)/u;

function restoreBuddhistQianFromSource(orig: string, converted: string): string {
  if (!orig.includes('乾') || !converted.includes('干')) return converted;
  const origCps = Array.from(orig);
  const convCps = Array.from(converted);
  if (origCps.length !== convCps.length) return converted;

  let changed = false;
  for (let i = 0; i < origCps.length; i++) {
    if (origCps[i] !== '乾' || convCps[i] !== '干') continue;
    const prevCp = i > 0 ? origCps[i - 1] : '';
    const nextCp = i + 1 < origCps.length ? origCps[i + 1] : '';
    const next2 = origCps.slice(i + 1, i + 3).join('');
    const isProtectedQian =
      (prevCp === '目' && (nextCp === '連' || nextCp === '连')) ||
      BUDDHIST_QIAN_AFTER_RE.test(next2) ||
      (prevCp === '尼' && (nextCp === '他' || nextCp === '陀' || nextCp === '子')) ||
      prevCp === '乘';
    if (isProtectedQian) {
      convCps[i] = '乾';
      changed = true;
    }
  }
  return changed ? convCps.join('') : converted;
}

let cachedTradToSimp: ((text: string) => string) | null = null;

/**
 * Convert Traditional Classical Chinese (`lzh` / CBETA) to accurate Simplified Chinese
 * (`lzh-Hans`) using lazy-initialized OpenCC `t2s` + CBETA Taishō orthographic overrides
 * + Buddhist proper-noun `乾` protection.
 * Never uses destructive search-folding variants (`foldCjkVariant`).
 */
export function convertTradToSimp(text: string): string {
  if (!text) return text;
  if (!cachedTradToSimp) {
    cachedTradToSimp = ConverterFactory(
      [dictCompat, CBETA_BUDDHIST_T2S_OVERRIDES],
      [dictTSPhrases, dictTSChars]
    );
  }
  return restoreBuddhistQianFromSource(text, cachedTradToSimp(text));
}

export const toSimplifiedClassicalChinese = convertTradToSimp;

/**
 * Maps a UTF-16 `[start, end]` span from `origText` to `convText` when both strings
 * share the same Unicode code-point count (an exact invariant of OpenCC `t2s`).
 * O(1) fast path when UTF-16 lengths match; exact surrogate-safe code-point projection
 * otherwise so BMP<->astral CJK Ext-B substitutions never shift highlight spans or
 * split UTF-16 surrogate pairs.
 */
export function mapUtf16SpanAcrossConvertedText(
  origText: string,
  convText: string,
  start: number,
  end: number
): [number, number] {
  const clampedStart = Math.max(0, Math.min(origText.length, start));
  const clampedEnd = Math.max(clampedStart, Math.min(origText.length, end));
  if (
    origText.length === convText.length &&
    !/[\uD800-\uDFFF]/.test(origText) &&
    !/[\uD800-\uDFFF]/.test(convText)
  ) {
    return [clampedStart, clampedEnd];
  }

  let cpStart = 0;
  let cpEnd = 0;
  let cpCount = 0;
  let foundStart = false;
  let foundEnd = false;

  for (let i = 0; i < origText.length; ) {
    if (!foundStart && i >= clampedStart) {
      cpStart = cpCount;
      foundStart = true;
    }
    if (!foundEnd && i >= clampedEnd) {
      cpEnd = cpCount;
      foundEnd = true;
      break;
    }
    const cp = origText.codePointAt(i)!;
    i += cp > 0xffff ? 2 : 1;
    cpCount++;
  }
  if (!foundStart) cpStart = cpCount;
  if (!foundEnd) cpEnd = cpCount;

  let outStart = convText.length;
  let outEnd = convText.length;
  let foundOutStart = false;
  let foundOutEnd = false;
  let curCp = 0;

  for (let i = 0; i < convText.length; ) {
    if (!foundOutStart && curCp === cpStart) {
      outStart = i;
      foundOutStart = true;
    }
    if (!foundOutEnd && curCp === cpEnd) {
      outEnd = i;
      foundOutEnd = true;
      break;
    }
    const cp = convText.codePointAt(i)!;
    i += cp > 0xffff ? 2 : 1;
    curCp++;
  }
  if (!foundOutStart) outStart = convText.length;
  if (!foundOutEnd) outEnd = convText.length;

  return [Math.min(outStart, outEnd), Math.max(outStart, outEnd)];
}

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

// ── Strict 1:1 Paragraph Alignment with Verbatim Dhāraṇī Preservation ────────

export type CanonicalParaKind = 'h' | 't' | 'd';

export type AlignableParagraphInput =
  | { kind: string; text: string }
  | readonly [string, string];

export interface AlignedScriptureParagraph {
  /** Exact 0-based canonical CBETA paraIndex */
  paraIndex: number;
  kind: CanonicalParaKind;
  /** Canonical original paragraph text */
  originalText: string;
  /** Active display text (for `kind === 'd'`, ALWAYS verbatim `originalText`) */
  displayText: string;
  /** True when canonical `kind === 'd'` was preserved verbatim */
  isDharaniPreserved: boolean;
  /** True when translation omitted/emptied a prose/heading slot and fell back to `originalText` */
  isFallbackOriginal: boolean;
}

export function normalizeCanonicalParaKind(rawKind: string): CanonicalParaKind {
  const k = typeof rawKind === 'string' ? rawKind.toLowerCase() : '';
  if (k === 'h' || k === 'head') return 'h';
  if (k === 'd' || k === 'dharani') return 'd';
  return 't';
}

/**
 * Align canonical original paragraphs (`CbetaFullParagraph[]` or `CanonTextFile.paragraphs`)
 * strictly 1:1 by `paraIndex` against a `ScriptureTranslationFile.paragraphs` array.
 *
 * Hard Invariants:
 * 1. Output length ALWAYS equals `originalParagraphs.length` (`out[i].paraIndex === i`).
 * 2. Every canonical `kind === 'd'` / `'dharani'` slot ALWAYS sets `displayText = originalText`
 *    verbatim (`isDharaniPreserved: true`), even if `translatedParagraphs` omits, empties,
 *    relabels, or mutates that slot (Xuanzang `五不翻` / academic dhāraṇī invariant).
 * 3. Shorter, longer, empty, or null `translatedParagraphs` arrays never throw or drift indices.
 */
export function alignScriptureParagraphs(
  originalParagraphs: ReadonlyArray<AlignableParagraphInput>,
  translatedParagraphs: ReadonlyArray<readonly [CanonicalParaKind, string]> | null | undefined
): AlignedScriptureParagraph[] {
  const trans = Array.isArray(translatedParagraphs) ? translatedParagraphs : [];
  return originalParagraphs.map((item, paraIndex) => {
    const isObj = !Array.isArray(item) && typeof item === 'object' && item !== null && 'kind' in item;
    const rawKind = isObj ? item.kind : item[0];
    const originalText = isObj ? item.text : item[1];
    const kind = normalizeCanonicalParaKind(rawKind);

    if (kind === 'd') {
      return {
        paraIndex,
        kind,
        originalText,
        displayText: originalText,
        isDharaniPreserved: true,
        isFallbackOriginal: false,
      };
    }

    const entry = paraIndex < trans.length ? trans[paraIndex] : undefined;
    const translatedText =
      Array.isArray(entry) && typeof entry[1] === 'string' ? entry[1] : '';

    if (translatedText.trim().length > 0) {
      return {
        paraIndex,
        kind,
        originalText,
        displayText: translatedText,
        isDharaniPreserved: false,
        isFallbackOriginal: false,
      };
    }

    return {
      paraIndex,
      kind,
      originalText,
      displayText: originalText,
      isDharaniPreserved: false,
      isFallbackOriginal: originalText.trim().length > 0,
    };
  });
}
