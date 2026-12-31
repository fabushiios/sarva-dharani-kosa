/**
 * scripts/build-cjk-phonetic-fold.mjs
 *
 * Generates src/core/search/generated/cjkPhoneticFold.ts from the Unicode Unihan database
 * (kMandarin primary + kTGHZ2013 / kXHC1983 / kHanyuPinyin / kHanyuPinlu / Unihan_Variants
 * fallback) plus official CBETA Gaiji normalized forms (`cbeta_gaiji.json`).
 *
 * Every CJK character (including rare CJK Ext A–I Buddhist woodblock variants such as
 * `𪗇 -> 臍 (qi)`, `䟽 -> 疏 (shu)`, `𢔌 -> 俾 (bi)`) is mapped to ONE representative
 * character per toneless Mandarin syllable, so search & chanting alignment compare Chinese
 * text by *sound*:
 *
 *  - Traditional / Simplified (羅/罗, 馱/驮, 堅/坚) share a reading → fold together;
 *  - dhāraṇī transliteration variants (儞/你, 陁/陀, 囉/啰, 嚩/缚) fold together;
 *  - CBETA rare woodblock variants (𪗇/臍, 䟽/疏, 𢔌/俾) fold together.
 *
 * Usage: node scripts/build-cjk-phonetic-fold.mjs   (downloads Unihan.zip & cbeta_gaiji.json if not cached)
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const CACHE_DIR = 'data/raw/unihan';
const ZIP = path.join(CACHE_DIR, 'Unihan.zip');
const GAIJI_PATH = path.join(CACHE_DIR, 'cbeta_gaiji.json');
const OUT = 'src/core/search/generated/cjkPhoneticFold.ts';

fs.mkdirSync(CACHE_DIR, { recursive: true });
if (!fs.existsSync(ZIP)) {
  const res = await fetch('https://www.unicode.org/Public/UCD/latest/ucd/Unihan.zip');
  if (!res.ok) throw new Error(`Unihan download failed: HTTP ${res.status}`);
  fs.writeFileSync(ZIP, Buffer.from(await res.arrayBuffer()));
}
if (!fs.existsSync(GAIJI_PATH)) {
  const res = await fetch('https://raw.githubusercontent.com/cbeta-org/cbeta_gaiji/master/cbeta_gaiji.json');
  if (!res.ok) throw new Error(`CBETA gaiji download failed: HTTP ${res.status}`);
  fs.writeFileSync(GAIJI_PATH, Buffer.from(await res.arrayBuffer()));
}

const readFromZip = (name) =>
  execFileSync('python3', ['-c', `import zipfile,sys;sys.stdout.write(zipfile.ZipFile(${JSON.stringify(ZIP)}).read(${JSON.stringify(name)}).decode())`], {
    maxBuffer: 1 << 28,
  }).toString();

const readings = readFromZip('Unihan_Readings.txt');
const variantsText = readFromZip('Unihan_Variants.txt');
const otherMappings = readFromZip('Unihan_OtherMappings.txt');

const inGb2312 = new Set();
for (const line of otherMappings.split('\n')) {
  const m = line.match(/^U\+([0-9A-F]+)\tkGB0\t/);
  if (m) inGb2312.add(parseInt(m[1], 16));
}

const toneless = (py) => {
  const cleaned = py
    .trim()
    .replace(/\(.*?\)/g, '')
    .normalize('NFD')
    .replace(/u\u0308/gi, 'v')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[1-5]$/g, '')
    .toLowerCase()
    .replace(/[^a-z]/g, '');
  if (!cleaned) return '';
  if (cleaned === 'jv') return 'ju';
  if (cleaned === 'qv') return 'qu';
  if (cleaned === 'xv') return 'xu';
  if (cleaned === 'yv') return 'yu';
  return cleaned;
};

/** Parse Unihan readings with strict priority (kMandarin first to preserve existing groupings 100%) */
const byPriority = {
  kMandarin: new Map(),
  kTGHZ2013: new Map(),
  kXHC1983: new Map(),
  kHanyuPinyin: new Map(),
  kHanyuPinlu: new Map(),
};

for (const line of readings.split('\n')) {
  if (!line || line.startsWith('#')) continue;
  const parts = line.split('\t');
  if (parts.length < 3) continue;
  const [cpStr, field, value] = parts;
  if (!(field in byPriority)) continue;
  const cp = parseInt(cpStr.slice(2), 16);
  if (!Number.isFinite(cp)) continue;

  let syl = '';
  if (field === 'kMandarin') {
    const first = value.trim().split(/\s+/)[0];
    if (first) syl = toneless(first);
  } else if (field === 'kTGHZ2013' || field === 'kXHC1983' || field === 'kHanyuPinyin') {
    const entries = value.trim().split(/\s+/);
    outer: for (const ent of entries) {
      const colonIdx = ent.indexOf(':');
      const pyPart = colonIdx >= 0 ? ent.slice(colonIdx + 1) : ent;
      for (const py of pyPart.split(',')) {
        const s = toneless(py);
        if (s) {
          syl = s;
          break outer;
        }
      }
    }
  } else if (field === 'kHanyuPinlu') {
    const first = value.trim().split(/\s+/)[0];
    if (first) syl = toneless(first);
  }

  if (syl && !byPriority[field].has(cp)) {
    byPriority[field].set(cp, syl);
  }
}

const cpToSyl = new Map();
const PRIORITY_ORDER = ['kMandarin', 'kTGHZ2013', 'kXHC1983', 'kHanyuPinyin', 'kHanyuPinlu'];
for (const field of PRIORITY_ORDER) {
  for (const [cp, syl] of byPriority[field]) {
    if (!cpToSyl.has(cp)) cpToSyl.set(cp, syl);
  }
}

// Only accept syllables that exist in standard kMandarin inventory (avoid bogus exotic Unihan tokens)
const validMandarinSyllables = new Set(byPriority.kMandarin.values());
for (const [cp, syl] of [...cpToSyl.entries()]) {
  if (!validMandarinSyllables.has(syl)) {
    cpToSyl.delete(cp);
  }
}

// Propagate readings across Unihan_Variants + CBETA Gaiji normalized forms + MOE variant groups
const variantLinks = new Map();
const addVariantLink = (cp, targetCp) => {
  if (!Number.isFinite(cp) || !Number.isFinite(targetCp) || targetCp === cp) return;
  const existing = variantLinks.get(cp);
  if (existing) {
    if (!existing.includes(targetCp)) existing.push(targetCp);
  } else {
    variantLinks.set(cp, [targetCp]);
  }
};

const VARIANT_FIELDS = new Set([
  'kSimplifiedVariant',
  'kTraditionalVariant',
  'kZVariant',
  'kSemanticVariant',
  'kSpecializedSemanticVariant',
  'kCompatibilityVariant',
]);

for (const line of variantsText.split('\n')) {
  if (!line || line.startsWith('#')) continue;
  const parts = line.split('\t');
  if (parts.length < 3) continue;
  const [cpStr, field, value] = parts;
  if (!VARIANT_FIELDS.has(field)) continue;
  const cp = parseInt(cpStr.slice(2), 16);
  if (!Number.isFinite(cp)) continue;
  for (const tok of value.trim().split(/\s+/)) {
    const m = tok.match(/^U\+([0-9A-Fa-f]+)/);
    if (m) addVariantLink(cp, parseInt(m[1], 16));
  }
}

const cbetaGaiji = JSON.parse(fs.readFileSync(GAIJI_PATH, 'utf8'));
const moeBaseToCps = new Map();
for (const entry of Object.values(cbetaGaiji)) {
  const u = typeof entry?.uni_char === 'string' ? entry.uni_char : '';
  const uChars = Array.from(u);
  if (uChars.length !== 1) continue;
  const uCp = uChars[0].codePointAt(0);
  if (uCp === undefined) continue;

  const normStr =
    (typeof entry?.norm_uni_char === 'string' && entry.norm_uni_char) ||
    (typeof entry?.norm_big5_char === 'string' && entry.norm_big5_char) ||
    '';
  const normChars = Array.from(normStr);
  if (normChars.length === 1) {
    const nCp = normChars[0].codePointAt(0);
    if (nCp !== undefined) addVariantLink(uCp, nCp);
  }

  const moeId = typeof entry?.moe_variant_id === 'string' ? entry.moe_variant_id.trim() : '';
  if (moeId) {
    const base = moeId.split('-')[0];
    if (base) {
      let grp = moeBaseToCps.get(base);
      if (!grp) {
        grp = [];
        moeBaseToCps.set(base, grp);
      }
      if (!grp.includes(uCp)) grp.push(uCp);
      if (normChars.length === 1) {
        const nCp = normChars[0].codePointAt(0);
        if (nCp !== undefined && !grp.includes(nCp)) grp.push(nCp);
      }
    }
  }
}
for (const grp of moeBaseToCps.values()) {
  if (grp.length < 2) continue;
  const sorted = [...grp].sort((a, b) => a - b);
  for (const cp of sorted) {
    for (const target of sorted) {
      if (target !== cp) addVariantLink(cp, target);
    }
  }
}

for (let pass = 0; pass < 4; pass++) {
  let added = 0;
  for (const [cp, targets] of variantLinks) {
    if (cpToSyl.has(cp)) continue;
    for (const target of targets) {
      const syl = cpToSyl.get(target);
      if (syl) {
        cpToSyl.set(cp, syl);
        added++;
        break;
      }
    }
  }
  if (added === 0) break;
}

// Tang Esoteric mouth-radical phonetic rule: `[口*X]` dhāraṇī glyphs inherit X's syllable
for (const entry of Object.values(cbetaGaiji)) {
  const u = typeof entry?.uni_char === 'string' ? entry.uni_char : '';
  const uChars = Array.from(u);
  if (uChars.length !== 1) continue;
  const uCp = uChars[0].codePointAt(0);
  if (uCp === undefined || cpToSyl.has(uCp)) continue;
  const comp = typeof entry?.composition === 'string' ? entry.composition.trim() : '';
  const m = comp.match(/^\[口\*([^\[\]()+\-/*@]+)\]$/u);
  if (!m) continue;
  const baseChars = Array.from(m[1]);
  if (baseChars.length !== 1) continue;
  const baseCp = baseChars[0].codePointAt(0);
  if (baseCp === undefined) continue;
  const syl = cpToSyl.get(baseCp);
  if (syl) cpToSyl.set(uCp, syl);
}

/** syllable -> code points */
const groups = new Map();
for (const [cp, syl] of cpToSyl) {
  let arr = groups.get(syl);
  if (!arr) {
    arr = [];
    groups.set(syl, arr);
  }
  arr.push(cp);
}

// Representative: the most "standard" member — a GB2312 character if any, lowest code point.
const lines = [];
let total = 0;
for (const [syl, cps] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
  cps.sort((a, b) => (inGb2312.has(b) - inGb2312.has(a)) || a - b);
  const rep = String.fromCodePoint(cps[0]);
  const members = cps.slice(1).map((c) => String.fromCodePoint(c)).join('');
  total += cps.length;
  lines.push(`${syl}:${rep}${members}`);
}

const out = `// AUTO-GENERATED by scripts/build-cjk-phonetic-fold.mjs from Unicode Unihan (kMandarin, kTGHZ2013, kXHC1983, kHanyuPinyin, kHanyuPinlu, Unihan_Variants, kGB0) + CBETA Gaiji variants.
// DO NOT EDIT. ${groups.size} toneless syllables, ${total} characters.
// Format: "syllable:<representative><members…>" per line.
export const CJK_PHONETIC_GROUPS = ${JSON.stringify(lines.join('\n'))};
`;
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, out);
console.log(`Wrote ${OUT}: ${groups.size} syllables, ${total} chars, ${(out.length / 1024).toFixed(0)} KB`);
