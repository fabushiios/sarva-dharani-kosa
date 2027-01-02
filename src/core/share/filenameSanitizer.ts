/**
 * src/core/share/filenameSanitizer.ts
 *
 * Cross-OS filename sanitization for exported Dhāraṇī share posters, ZIP archives, and audio files.
 *
 * Prevents OS file managers (macOS Finder, Windows Explorer, iOS Files, Android) from rendering
 * boxed `?` tofu glyphs or `U+FFFD` replacement characters when exporting titles that contain:
 *   1. Rare CBETA / Fangshan stone-canon CJK Extension B–I gaiji (e.g. `𡰱` U+21C31 -> `尼`,
 *      `𢙣` U+22663 -> `惡`, `𦙘` U+26658 -> `胝`, `𭦟` U+2D99F -> `曼`, `𱽧` U+31F67 -> `樞`),
 *      which render via our bundled `'Sarva Rare Han'` webfont inside the browser/Canvas,
 *      but are missing from OS system UI fonts used by Finder/Explorer.
 *   2. Lone UTF-16 surrogates created by naive `.slice(0, N)` on strings with non-BMP code points.
 *   3. Private Use Area (PUA), control characters, `U+FFFD`, and OS-illegal path separators.
 */

const CJK_VARIANT_FOLD_GLOBAL_KEY = '__SARVA_CJK_VARIANT_FOLD__';

function getOptionalCjkVariantFold(): ReadonlyMap<string, string> | null {
  const g = globalThis as Record<string, unknown>;
  const map = g[CJK_VARIANT_FOLD_GLOBAL_KEY];
  return map && typeof (map as ReadonlyMap<string, string>).get === 'function'
    ? (map as ReadonlyMap<string, string>)
    : null;
}

/**
 * Registers the full Unihan variant fold map once `cjk-fold` is lazily loaded by search/app chunks.
 */
export function registerFilenameCjkVariantFold(map: ReadonlyMap<string, string>): void {
  (globalThis as Record<string, unknown>)[CJK_VARIANT_FOLD_GLOBAL_KEY] = map;
}

/**
 * Authoritative Buddhist / CBETA Fangshan non-BMP (CJK Extension B–I & Compatibility Supplement)
 * gaiji -> universally supported BMP CJK equivalents.
 */
export const NON_BMP_GAIJI_FILENAME_MAP: Record<string, string> = {
  '𠕀': '盎', // U+20540 (朅吒𠕀誐 / 薩𠕀誐 -> khaṭvāṅga / sarvāṅga)
  '𡇪': '唵', // U+211EA (T21n1235 𡇪大道心驅策法)
  '𡰱': '尼', // U+21C31 (Fangshan stele variant of 尼: 陁羅𡰱 / 摩𡰱)
  '𢙣': '惡', // U+22663 (Fangshan stele variant of 惡: 止非時𢙣風雨 / 滅一切𢙣趣)
  '𤀎': '澤', // U+2400E (野𤀎 -> 野澤)
  '𤘽': '拘', // U+2463D (阿吒婆𤘽 -> 阿吒婆拘 Āṭavaka)
  '𤙖': '吽', // U+24656 (T18n0913 火𤙖供養儀軌 -> 火吽)
  '𦙘': '胝', // U+26658 (七俱𦙘佛母准提 -> 七俱胝)
  '𦯧': '葉', // U+26BE7 (聖𦯧衣觀自在 -> 聖葉衣觀自在 Parṇaśavarī)
  '𦼮': '芉', // U+26F2E (稻𦼮喩經 -> 稻芉喩經 Śālistamba)
  '𧁨': '蘇', // U+27068 (𧁨悉地羯羅 -> 蘇悉地羯羅 Susiddhikara)
  '𧆛': '拘', // U+2719B (尼𧆛陁天女 -> 尼拘陁 Nyagrodha)
  '𧒗': '蠆', // U+27497 (壁𧒗鬼名 -> 壁蠆)
  '𨢘': '醯', // U+28898 (摩𨢘首羅天王 -> 摩醯首羅 Maheśvara)
  '𪘨': '提', // U+2A628 (阿摩𪘨法 / 阿末𪘨 -> 阿摩提)
  '𭦟': '曼', // U+2D99F (聖𭦟殊室利 / 𭦟茶羅 / 閻𭦟德迦 -> 曼)
  '𭻥': '癎', // U+2DEE5 (治卆𭻥 -> 治卒癎)
  '莽': '莽', // U+2F99D (忙莽雞 -> 忙莽雞 Māmakī, NFKC = 莽)
  '𱽧': '樞', // U+31F67 (大力烏𱽧澁麼 -> 烏樞澁麼 Ucchuṣma)
};

/**
 * Rare CJK Extension A (`U+3400`–`U+4DBF`) archaic variants appearing in Buddhist titles ->
 * standard universal BMP CJK equivalents so older OS UI fonts never render missing-glyph boxes.
 */
export const EXT_A_GAIJI_FILENAME_MAP: Record<string, string> = {
  '㑹': '會', // U+3479
  '㝵': '礙', // U+3775 (無㝵大道塲 -> 無礙大道場)
  '㮈': '奈', // U+3B88 (㮈女 -> 奈女)
  '㵎': '澗', // U+3D4E (㵎底土 -> 澗底土)
  '䑓': '臺', // U+4453 (蓮䑓 -> 蓮臺)
  '䖝': '蟲', // U+459D (毒䖝 -> 毒蟲)
  '䟽': '疏', // U+47FD (末䟽 / 畧䟽 -> 疏)
  '䡄': '軌', // U+4844 (儀䡄 -> 儀軌)
};

function isBmpSafeChar(str: string): boolean {
  if (!str) return false;
  for (const ch of Array.from(str)) {
    const cp = ch.codePointAt(0) ?? 0;
    if (
      cp > 0xffff ||
      (cp >= 0xd800 && cp <= 0xdfff) ||
      (cp >= 0xe000 && cp <= 0xf8ff) ||
      cp === 0xfffd
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Replaces rare non-BMP / PUA / unpaired-surrogate characters (and optionally CJK Ext-A archaic
 * variants) with universally displayable BMP characters so OS file managers never render `?` tofu.
 */
export function normalizeRareCharsForOsFilename(
  rawText: string,
  options: { normalizeExtA?: boolean } = {}
): string {
  const { normalizeExtA = true } = options;
  if (!rawText) return '';

  const out: string[] = [];
  for (const ch of Array.from(rawText)) {
    const cp = ch.codePointAt(0) ?? 0;

    // Strip unpaired UTF-16 surrogates, U+FFFD replacement char, Private Use Area,
    // ASCII/C1 control chars, and BiDi directional override/isolate spoofing controls
    if (
      (cp >= 0xd800 && cp <= 0xdfff) ||
      (cp >= 0xe000 && cp <= 0xf8ff) ||
      cp === 0xfffd ||
      cp < 0x20 ||
      (cp >= 0x7f && cp <= 0x9f) ||
      cp === 0x061c ||
      cp === 0x200e ||
      cp === 0x200f ||
      (cp >= 0x202a && cp <= 0x202e) ||
      (cp >= 0x2066 && cp <= 0x2069)
    ) {
      continue;
    }

    if (cp > 0xffff) {
      const mapped = NON_BMP_GAIJI_FILENAME_MAP[ch];
      if (mapped) {
        out.push(mapped);
        continue;
      }
      // Try canonical compatibility decomposition (e.g. CJK Compatibility Ideographs Supplement U+2F800..U+2FA1F)
      const nfkc = ch.normalize('NFKC');
      if (nfkc !== ch && isBmpSafeChar(nfkc)) {
        out.push(nfkc);
        continue;
      }
      // Try Unihan variant fold if loaded and it yields a BMP character
      const folded = getOptionalCjkVariantFold()?.get(ch);
      if (folded && isBmpSafeChar(folded)) {
        out.push(folded);
        continue;
      }
      // Drop remaining unmapped non-BMP glyph so OS Finder/Explorer never shows a boxed `?`
      continue;
    }

    if (normalizeExtA && cp >= 0x3400 && cp <= 0x4dbf) {
      const mappedA = EXT_A_GAIJI_FILENAME_MAP[ch];
      if (mappedA) {
        out.push(mappedA);
        continue;
      }
      const foldedA = getOptionalCjkVariantFold()?.get(ch);
      if (foldedA && isBmpSafeChar(foldedA) && (foldedA.codePointAt(0) ?? 0) >= 0x4e00) {
        out.push(foldedA);
        continue;
      }
    }

    // Normalize CJK Compatibility Ideographs (U+F900..U+FAFF) to canonical unified CJK
    if (cp >= 0xf900 && cp <= 0xfaff) {
      const nfc = ch.normalize('NFC');
      out.push(isBmpSafeChar(nfc) ? nfc : ch);
      continue;
    }

    out.push(ch);
  }

  return out.join('');
}

const WINDOWS_RESERVED_DEVICE_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;

/**
 * Builds a clean, codepoint-safe, OS-portable base filename for exported share poster PNGs & ZIPs.
 * Never emits `?`, boxed missing-glyph tofu, unpaired UTF-16 surrogates, BiDi controls,
 * Windows reserved device names, or illegal path characters.
 */
export function sanitizePosterFileBaseName(
  rawTitle: string | undefined | null,
  maxCodePoints = 32,
  fallback = '梵音分享卡'
): string {
  const normalized = normalizeRareCharsForOsFilename(String(rawTitle ?? ''), {
    normalizeExtA: true,
  });

  const cleaned = normalized
    .replace(/[\\/:*?"<>|\s]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._]+|[._]+$/g, '');

  const sliced = Array.from(cleaned)
    .slice(0, Math.max(1, maxCodePoints))
    .join('')
    .replace(/[._]+$/g, '');

  if (!sliced) return fallback;
  if (WINDOWS_RESERVED_DEVICE_RE.test(sliced)) {
    return `${sliced}_`;
  }
  return sliced;
}

const MAX_AUDIO_UTF8_BASENAME_BYTES = 248;
const WINDOWS_RESERVED_AUDIO_FILENAME_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
let sharedAudioUtf8Encoder: TextEncoder | null = null;

function getSharedAudioUtf8Encoder(): TextEncoder | null {
  if (typeof TextEncoder === 'undefined') return null;
  if (!sharedAudioUtf8Encoder) {
    sharedAudioUtf8Encoder = new TextEncoder();
  }
  return sharedAudioUtf8Encoder;
}

/**
 * Sanitizes a Dharani title so it matches the exact displayed Dharani name
 * while remaining 100% legal on Windows, macOS, Linux, iOS, and Android filesystems.
 */
export function sanitizeDharaniFileBaseName(
  rawTitle: string | undefined | null,
  fallbackTitle = '陀罗尼音频'
): string {
  const candidate = normalizeRareCharsForOsFilename(String(rawTitle ?? ''), {
    normalizeExtA: false,
  })
    .replace(/[\u0000-\u001f\u007f]+/g, '')
    .replace(/[\\/:*?"<>|]+/g, '·')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');

  const rawBase = candidate || fallbackTitle;
  const base = WINDOWS_RESERVED_AUDIO_FILENAME_RE.test(rawBase) ? `${rawBase}_audio` : rawBase;

  const encoder = getSharedAudioUtf8Encoder();
  if (!encoder) {
    return Array.from(base).slice(0, 80).join('');
  }

  if (encoder.encode(base).byteLength <= MAX_AUDIO_UTF8_BASENAME_BYTES) {
    return base;
  }

  let acc = '';
  let usedBytes = 0;
  for (const cp of base) {
    const code = cp.codePointAt(0) ?? 0;
    const cpBytes = code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
    if (usedBytes + cpBytes > MAX_AUDIO_UTF8_BASENAME_BYTES) {
      break;
    }
    acc += cp;
    usedBytes += cpBytes;
  }
  const truncated = acc.trim().replace(/[.\s]+$/g, '') || fallbackTitle;
  return WINDOWS_RESERVED_AUDIO_FILENAME_RE.test(truncated) ? `${truncated}_audio` : truncated;
}

