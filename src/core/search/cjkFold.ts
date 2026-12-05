import { CJK_VARIANT_GROUPS } from './generated/cjkVariantFold';

const BMP_START = 0x2e80;
const BMP_END = 0xa000;
const BMP_LEN = BMP_END - BMP_START; // 28,928 code points -> 57.8 KB Uint16Array

interface FoldTables {
  map: Map<string, string>;
  bmp: Uint16Array; // 0 = unchanged; >0 = BMP replacement code unit; 0xffff = consult map (astral rep)
}

let variantTables: FoldTables | null = null;
let phoneticTables: FoldTables | null = null;
let phoneticGroupsRaw: string | null = null;
let phoneticLoadPromise: Promise<void> | null = null;

function buildVariantTables(): FoldTables {
  if (variantTables) return variantTables;
  const map = new Map<string, string>();
  const bmp = new Uint16Array(BMP_LEN);
  const lines = CJK_VARIANT_GROUPS.split('\n');
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    if (!line) continue;
    const chars = Array.from(line);
    const rep = chars[0];
    const repCp = rep.codePointAt(0)!;
    const repBmp = repCp <= 0xfffe ? repCp : 0xffff;
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      map.set(ch, rep);
      if (ch !== rep) {
        const cp = ch.codePointAt(0)!;
        if (cp >= BMP_START && cp < BMP_END) {
          bmp[cp - BMP_START] = repBmp;
        }
      }
    }
  }
  variantTables = { map, bmp };
  return variantTables;
}

function tryLoadPhoneticGroupsSyncNode(): string | null {
  if (phoneticGroupsRaw !== null) return phoneticGroupsRaw;
  try {
    const proc = (globalThis as unknown as {
      process?: {
        versions?: { node?: string };
        cwd?: () => string;
        getBuiltinModule?: (id: string) => {
          existsSync: (p: string) => boolean;
          readFileSync: (p: string, enc: string) => string;
        };
      };
    }).process;
    if (proc?.versions?.node && typeof proc.getBuiltinModule === 'function' && typeof proc.cwd === 'function') {
      const fsMod = proc.getBuiltinModule('fs');
      const srcPath = `${proc.cwd()}/src/core/search/generated/cjkPhoneticFold.ts`;
      if (fsMod && fsMod.existsSync(srcPath)) {
        const rawTs = fsMod.readFileSync(srcPath, 'utf-8');
        const eqIdx = rawTs.indexOf('CJK_PHONETIC_GROUPS');
        if (eqIdx >= 0) {
          const quoteStart = rawTs.indexOf('"', eqIdx);
          const quoteEnd = rawTs.lastIndexOf('"');
          if (quoteStart >= 0 && quoteEnd > quoteStart) {
            phoneticGroupsRaw = JSON.parse(rawTs.slice(quoteStart, quoteEnd + 1)) as string;
            return phoneticGroupsRaw;
          }
        }
      }
    }
  } catch {
    // Browser environment — loaded asynchronously via `ensureCjkPhoneticFoldLoaded()`
  }
  return null;
}

function compilePhoneticTablesFromRaw(groupsStr: string): FoldTables {
  const map = new Map<string, string>();
  const bmp = new Uint16Array(BMP_LEN);
  const lines = groupsStr.split('\n');
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    if (!line) continue;
    const colon = line.indexOf(':');
    const chars = Array.from(line.slice(colon + 1));
    if (chars.length === 0) continue;
    const rep = chars[0];
    const repCp = rep.codePointAt(0)!;
    const repBmp = repCp <= 0xfffe ? repCp : 0xffff;
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      map.set(ch, rep);
      if (ch !== rep) {
        const cp = ch.codePointAt(0)!;
        if (cp >= BMP_START && cp < BMP_END) {
          bmp[cp - BMP_START] = repBmp;
        }
      }
    }
  }
  return { map, bmp };
}

function buildPhoneticTables(): FoldTables | null {
  if (phoneticTables) return phoneticTables;
  const raw = phoneticGroupsRaw ?? tryLoadPhoneticGroupsSyncNode();
  if (!raw) return null;
  phoneticTables = compilePhoneticTablesFromRaw(raw);
  return phoneticTables;
}

/**
 * Lazily loads the 150 KiB Unihan CJK phonetic folding table in browser runtime
 * (strictly off the initial eager JS bundle!). Synchronous in Node/Vitest.
 */
export function ensureCjkPhoneticFoldLoaded(): Promise<void> {
  if (phoneticTables || phoneticGroupsRaw) return Promise.resolve();
  if (tryLoadPhoneticGroupsSyncNode()) return Promise.resolve();
  if (!phoneticLoadPromise) {
    phoneticLoadPromise = import('./generated/cjkPhoneticFold')
      .then((mod) => {
        if (mod?.CJK_PHONETIC_GROUPS) {
          phoneticGroupsRaw = mod.CJK_PHONETIC_GROUPS;
          phoneticTables = null;
        }
      })
      .catch(() => {
        phoneticLoadPromise = null;
      });
  }
  return phoneticLoadPromise;
}

export function isCjkPhoneticFoldLoaded(): boolean {
  return Boolean(phoneticTables || phoneticGroupsRaw || tryLoadPhoneticGroupsSyncNode());
}

function createLazyMapProxy(getMap: () => Map<string, string>): Map<string, string> {
  return new Proxy(new Map<string, string>(), {
    get(_target, prop) {
      const real = getMap();
      const val = Reflect.get(real, prop, real);
      return typeof val === 'function' ? val.bind(real) : val;
    },
  });
}

/**
 * Character -> representative of its toneless Mandarin syllable (derived from Unicode Unihan).
 * Lazily materialized on first access (async chunk in browser, synchronous in Node/Vitest).
 */
export const CJK_PHONETIC_FOLD: Map<string, string> = createLazyMapProxy(
  () => (buildPhoneticTables() ?? buildVariantTables()).map
);

/**
 * Character -> canonical Traditional/Simplified/Variant representative (derived from Unihan_Variants).
 * Lazily materialized on first access so module import does 0ms work.
 */
export const CJK_VARIANT_FOLD: Map<string, string> = createLazyMapProxy(
  () => buildVariantTables().map
);

function foldWithTables(text: string, tables: FoldTables): string {
  const len = text.length;
  const { bmp, map } = tables;
  let out = '';
  let lastCopied = 0;

  for (let i = 0; i < len; ) {
    const code = text.charCodeAt(i);
    if (code >= BMP_START && code < BMP_END) {
      const mapped = bmp[code - BMP_START];
      if (mapped !== 0) {
        if (lastCopied < i) out += text.slice(lastCopied, i);
        out += mapped === 0xffff ? (map.get(text[i]) ?? text[i]) : String.fromCharCode(mapped);
        lastCopied = i + 1;
      }
      i += 1;
    } else if (code >= 0xf900 && code <= 0xfaff) {
      const ch = text[i];
      const rep = map.get(ch);
      if (rep !== undefined && rep !== ch) {
        if (lastCopied < i) out += text.slice(lastCopied, i);
        out += rep;
        lastCopied = i + 1;
      }
      i += 1;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
      const cp = text.codePointAt(i)!;
      if (cp >= 0x20000 && cp <= 0x323af) {
        const ch = text.slice(i, i + 2);
        const rep = map.get(ch);
        if (rep !== undefined && rep !== ch) {
          if (lastCopied < i) out += text.slice(lastCopied, i);
          out += rep;
          lastCopied = i + 2;
        }
      }
      i += 2;
    } else {
      i += 1;
    }
  }

  if (lastCopied === 0) return text;
  if (lastCopied < len) out += text.slice(lastCopied);
  return out;
}

/**
 * Fast single-codepoint variant fold for inner loops (e.g. meritHighlighter).
 */
export function foldCjkVariantChar(ch: string): string {
  if (!ch) return ch;
  const tables = buildVariantTables();
  const code = ch.charCodeAt(0);
  if (ch.length === 1 && code >= BMP_START && code < BMP_END) {
    const mapped = tables.bmp[code - BMP_START];
    if (mapped === 0) return ch;
    return mapped === 0xffff ? (tables.map.get(ch) ?? ch) : String.fromCharCode(mapped);
  }
  return tables.map.get(ch) ?? ch;
}

export function foldCjkPhonetic(text: string): string {
  if (!text) return text;
  const tables = buildPhoneticTables();
  if (!tables) {
    // Trigger background load in browser if accessed before idle warmup; fall back to variant fold
    void ensureCjkPhoneticFoldLoaded();
    return foldWithTables(text, buildVariantTables());
  }
  return foldWithTables(text, tables);
}

export function foldCjkVariant(text: string): string {
  if (!text) return text;
  return foldWithTables(text, buildVariantTables());
}
