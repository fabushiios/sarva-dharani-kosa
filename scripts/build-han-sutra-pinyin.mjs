/**
 * scripts/build-han-sutra-pinyin.mjs
 *
 * Generates `src/core/chinese/generated/unihanTonedPinyin.ts` from the official
 * Unicode Unihan database (`Unihan_Readings.txt` + `Unihan_Variants.txt`).
 *
 * Every CJK character across BMP + CJK Extensions A–I + Compatibility Ideographs
 * receives a verified, Kokoro-compatible numbered Mandarin Pinyin syllable (`bo1`, `re3`, `qie2`, ...)
 * with multi-tier fallback:
 *   kMandarin -> kTGHZ2013 -> kXHC1983 -> kHanyuPinyin -> kHanyuPinlu -> Unihan_Variants chain
 *
 * Output is stored in inverted `syllable:chars` form (~160 KB raw, ~55 KB gzipped)
 * and dynamically imported as a code-split chunk so initial page load adds 0 KB.
 *
 * Usage: node scripts/build-han-sutra-pinyin.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const CACHE_DIR = 'data/raw/unihan';
const ZIP = path.join(CACHE_DIR, 'Unihan.zip');
const OUT = 'src/core/chinese/generated/unihanTonedPinyin.ts';

fs.mkdirSync(CACHE_DIR, { recursive: true });
if (!fs.existsSync(ZIP)) {
  console.log('Downloading official Unicode Unihan.zip...');
  const res = await fetch('https://www.unicode.org/Public/UCD/latest/ucd/Unihan.zip');
  if (!res.ok) throw new Error(`Unihan download failed: HTTP ${res.status}`);
  fs.writeFileSync(ZIP, Buffer.from(await res.arrayBuffer()));
}

const readFromZip = (name) =>
  execFileSync(
    'python3',
    [
      '-c',
      `import zipfile,sys;sys.stdout.write(zipfile.ZipFile(${JSON.stringify(ZIP)}).read(${JSON.stringify(name)}).decode('utf-8'))`,
    ],
    { maxBuffer: 1 << 28 }
  ).toString();

const readingsText = readFromZip('Unihan_Readings.txt');
const variantsText = readFromZip('Unihan_Variants.txt');

/**
 * Valid Mandarin numbered syllables accepted by Kokoro-82M-v1.1-zh `ZH_MAP`
 * after standard pinyin initial/final decomposition.
 */
const VALID_INITIALS = [
  'zh', 'ch', 'sh',
  'b', 'p', 'm', 'f', 'd', 't', 'n', 'l',
  'g', 'k', 'h', 'j', 'q', 'x', 'r', 'z', 'c', 's',
];

const VALID_FINALS = new Set([
  'a', 'o', 'e', 'ie', 'ai', 'ei', 'ao', 'ou', 'an', 'en', 'ang', 'eng', 'er',
  'i', 'u', 'v', 'ii', 'iii', 've',
  'ia', 'ian', 'iang', 'iao', 'in', 'ing', 'iong', 'iou', 'ong',
  'ua', 'uai', 'uan', 'uang', 'uei', 'uen', 'ueng', 'uo',
  'van', 'vn',
]);

/**
 * Splits a normalized pinyin syllable (without tone digit) into Kokoro `{ initial, final }`
 * or returns `null` if it cannot be represented in standard Mandarin phonology.
 */
function splitPinyinToKokoroParts(base) {
  let s = base.toLowerCase().trim();
  if (!s) return null;

  // Handle rare interjections / syllabic nasals in Unihan
  if (s === 'm' || s === 'hm') return { initial: 'm', final: 'u' };
  if (s === 'n' || s === 'ng' || s === 'hng') return { initial: '', final: 'en' };
  if (s === 'r') return { initial: '', final: 'er' };
  if (s === 'lo') return { initial: 'l', final: 'uo' };
  if (s === 'yo') return { initial: '', final: 'iou' };
  if (s === 'nve') return { initial: 'n', final: 've' };
  if (s === 'lve') return { initial: 'l', final: 've' };
  if (s === 'nue') return { initial: 'n', final: 've' };
  if (s === 'lue') return { initial: 'l', final: 've' };
  if (s === 'nou') return { initial: 'n', final: 'ou' };
  if (s === 'den') return { initial: 'd', final: 'en' };
  if (s === 'tei') return { initial: 't', final: 'ei' };
  if (s === 'cei') return { initial: 'c', final: 'ei' };
  if (s === 'kei') return { initial: 'k', final: 'ei' };
  if (s === 'fiao') return { initial: 'f', final: 'iao' };
  if (s === 'biang') return { initial: 'b', final: 'iang' };
  if (s === 'chua') return { initial: 'ch', final: 'ua' };
  if (s === 'shei') return { initial: 'sh', final: 'ei' };
  if (s === 'zei') return { initial: 'z', final: 'ei' };
  if (s === 'zhei') return { initial: 'zh', final: 'ei' };
  if (s === 'nen') return { initial: 'n', final: 'en' };
  if (s === 'nun') return { initial: 'n', final: 'uen' };
  if (s === 'dia') return { initial: 'd', final: 'ia' };
  if (s === 'tia') return { initial: 't', final: 'ia' };
  if (s === 'lia') return { initial: 'l', final: 'ia' };
  if (s === 'nia') return { initial: 'n', final: 'ia' };
  if (s === 'eng') return { initial: '', final: 'eng' };

  // Zero-initial y- / w- forms
  if (s.startsWith('y')) {
    const rest = s.slice(1);
    if (rest === 'u') return { initial: '', final: 'v' };
    if (rest === 'ue') return { initial: '', final: 've' };
    if (rest === 'uan') return { initial: '', final: 'van' };
    if (rest === 'un') return { initial: '', final: 'vn' };
    if (rest === 'i') return { initial: '', final: 'i' };
    if (rest === 'in') return { initial: '', final: 'in' };
    if (rest === 'ing') return { initial: '', final: 'ing' };
    if (rest === 'a') return { initial: '', final: 'ia' };
    if (rest === 'e') return { initial: '', final: 'ie' };
    if (rest === 'ao') return { initial: '', final: 'iao' };
    if (rest === 'ou') return { initial: '', final: 'iou' };
    if (rest === 'an') return { initial: '', final: 'ian' };
    if (rest === 'ang') return { initial: '', final: 'iang' };
    if (rest === 'ong') return { initial: '', final: 'iong' };
    return null;
  }

  if (s.startsWith('w')) {
    const rest = s.slice(1);
    if (rest === 'u') return { initial: '', final: 'u' };
    if (rest === 'a') return { initial: '', final: 'ua' };
    if (rest === 'o') return { initial: '', final: 'uo' };
    if (rest === 'ai') return { initial: '', final: 'uai' };
    if (rest === 'ei') return { initial: '', final: 'uei' };
    if (rest === 'an') return { initial: '', final: 'uan' };
    if (rest === 'en') return { initial: '', final: 'uen' };
    if (rest === 'ang') return { initial: '', final: 'uang' };
    if (rest === 'eng') return { initial: '', final: 'ueng' };
    return null;
  }

  let initial = '';
  for (const cand of VALID_INITIALS) {
    if (s.startsWith(cand)) {
      initial = cand;
      s = s.slice(cand.length);
      break;
    }
  }

  // Standard pinyin spelling normalizations to Kokoro finals
  if (initial === 'j' || initial === 'q' || initial === 'x') {
    if (s === 'u') s = 'v';
    else if (s === 'ue') s = 've';
    else if (s === 'uan') s = 'van';
    else if (s === 'un') s = 'vn';
  }
  if (s === 'iu') s = 'iou';
  else if (s === 'ui') s = 'uei';
  else if (s === 'un') s = 'uen';
  else if (s === 'ue') s = 've';
  else if (s === 'van') s = 'van';
  else if (s === 'vn') s = 'vn';

  if (s === 'i') {
    if (initial === 'z' || initial === 'c' || initial === 's') s = 'ii';
    else if (initial === 'zh' || initial === 'ch' || initial === 'sh' || initial === 'r') s = 'iii';
  }

  if (!VALID_FINALS.has(s)) {
    return null;
  }
  return { initial, final: s };
}

const TONE_MAP = new Map([
  ['ā', ['a', 1]], ['á', ['a', 2]], ['ǎ', ['a', 3]], ['à', ['a', 4]],
  ['ē', ['e', 1]], ['é', ['e', 2]], ['ě', ['e', 3]], ['è', ['e', 4]],
  ['ī', ['i', 1]], ['í', ['i', 2]], ['ǐ', ['i', 3]], ['ì', ['i', 4]],
  ['ō', ['o', 1]], ['ó', ['o', 2]], ['ǒ', ['o', 3]], ['ò', ['o', 4]],
  ['ū', ['u', 1]], ['ú', ['u', 2]], ['ǔ', ['u', 3]], ['ù', ['u', 4]],
  ['ǖ', ['v', 1]], ['ǘ', ['v', 2]], ['ǚ', ['v', 3]], ['ǜ', ['v', 4]],
  ['ü', ['v', 0]],
  ['ń', ['n', 2]], ['ň', ['n', 3]], ['ǹ', ['n', 4]],
  ['ḿ', ['m', 2]],
]);

/**
 * Converts a tone-marked or numbered Unihan Pinyin string into canonical numbered pinyin (`bo1`, `lv4`, ...).
 * Returns `null` if invalid.
 */
function normalizeUnihanPinyin(raw) {
  if (!raw) return null;
  let cleaned = raw.trim().toLowerCase();
  // Strip parenthesized frequency or dictionary source annotations
  cleaned = cleaned.replace(/\(.*?\)/g, '').trim();
  if (!cleaned) return null;

  // Handle combined diacritics on ê or m̀ via NFD
  const nfc = cleaned.normalize('NFC');
  let tone = 0;
  let letters = '';

  for (const ch of nfc) {
    if (ch >= '1' && ch <= '5') {
      tone = Number(ch);
      continue;
    }
    const mapped = TONE_MAP.get(ch);
    if (mapped) {
      letters += mapped[0];
      if (mapped[1] > 0) tone = mapped[1];
      continue;
    }
    if (ch === 'ê') {
      letters += 'e';
      continue;
    }
    // Check NFD decomposition for combining accents (e.g. m̀, ê̄, ế, ê̌, ề)
    const nfd = ch.normalize('NFD');
    if (nfd.length > 1) {
      let baseCh = nfd[0];
      if (baseCh === 'u' && nfd.includes('\u0308')) baseCh = 'v';
      if (baseCh === 'e' && nfd.includes('\u0302')) baseCh = 'e';
      if (nfd.includes('\u0304')) tone = 1;
      else if (nfd.includes('\u0301')) tone = 2;
      else if (nfd.includes('\u030c')) tone = 3;
      else if (nfd.includes('\u0300')) tone = 4;
      if (/[a-z]/.test(baseCh)) letters += baseCh;
      continue;
    }
    if (ch >= 'a' && ch <= 'z') {
      letters += ch;
    }
  }

  if (!letters) return null;
  // Classical Chinese readings should default to tone 1 or 5; Unihan toneless is neutral tone 5,
  // except single-char entries without tone should be tone 1 if clearly missing tone or 5 if neutral.
  if (tone === 0) tone = 5;

  // Normalize canonical spelling for standard numbered pinyin
  if (letters === 'm' || letters === 'hm') letters = 'mu';
  else if (letters === 'n' || letters === 'ng' || letters === 'hng') letters = 'en';
  else if (letters === 'r') letters = 'er';
  else if (letters === 'lo') letters = 'luo';
  else if (letters === 'yo') letters = 'you';
  else if (letters === 'nue') letters = 'nve';
  else if (letters === 'lue') letters = 'lve';
  else if (letters === 'jv') letters = 'ju';
  else if (letters === 'qv') letters = 'qu';
  else if (letters === 'xv') letters = 'xu';
  else if (letters === 'yv') letters = 'yu';

  // Verify Kokoro split compatibility
  const split = splitPinyinToKokoroParts(letters);
  if (!split) return null;

  return `${letters}${tone}`;
}

/**
 * Parse Unihan_Readings.txt with strict authority priority per code point.
 */
const byPriority = {
  kMandarin: new Map(),
  kTGHZ2013: new Map(),
  kXHC1983: new Map(),
  kHanyuPinyin: new Map(),
  kHanyuPinlu: new Map(),
};

for (const line of readingsText.split('\n')) {
  if (!line || line.startsWith('#')) continue;
  const parts = line.split('\t');
  if (parts.length < 3) continue;
  const [cpStr, field, value] = parts;
  if (!(field in byPriority)) continue;
  const cp = parseInt(cpStr.slice(2), 16);
  if (!Number.isFinite(cp)) continue;

  let candidate = null;
  if (field === 'kMandarin') {
    // First token is standard Putonghua (zh-Hans) when two readings are listed
    const toks = value.trim().split(/\s+/);
    for (const tok of toks) {
      const norm = normalizeUnihanPinyin(tok);
      if (norm) {
        candidate = norm;
        break;
      }
    }
  } else if (field === 'kTGHZ2013' || field === 'kXHC1983' || field === 'kHanyuPinyin') {
    // Format: "10001.010:pīnyīn,pīnyīn2 10002.020:pīnyīn3"
    const entries = value.trim().split(/\s+/);
    outer: for (const ent of entries) {
      const colonIdx = ent.indexOf(':');
      const pyPart = colonIdx >= 0 ? ent.slice(colonIdx + 1) : ent;
      for (const py of pyPart.split(',')) {
        const norm = normalizeUnihanPinyin(py);
        if (norm) {
          candidate = norm;
          break outer;
        }
      }
    }
  } else if (field === 'kHanyuPinlu') {
    // Format: "de(12345) di4(678)"
    const entries = value.trim().split(/\s+/);
    for (const ent of entries) {
      const norm = normalizeUnihanPinyin(ent);
      if (norm) {
        candidate = norm;
        break;
      }
    }
  }

  if (candidate) {
    byPriority[field].set(cp, candidate);
  }
}

const cpToPinyin = new Map();
const PRIORITY_ORDER = ['kMandarin', 'kTGHZ2013', 'kXHC1983', 'kHanyuPinyin', 'kHanyuPinlu'];
for (const field of PRIORITY_ORDER) {
  for (const [cp, py] of byPriority[field]) {
    if (!cpToPinyin.has(cp)) {
      cpToPinyin.set(cp, py);
    }
  }
}

const directCount = cpToPinyin.size;

/**
 * Parse Unihan_Variants.txt to fill readings for rare CJK Ext-A..I & Z-variant characters
 * that have no direct reading entry in Unihan_Readings.txt.
 */
const variantLinks = new Map();
const VARIANT_FIELDS = new Set([
  'kSimplifiedVariant',
  'kTraditionalVariant',
  'kZVariant',
  'kSemanticVariant',
  'kSpecializedSemanticVariant',
  'kCompatibilityVariant',
]);

function addVariantLink(cp, targetCp) {
  if (!Number.isFinite(cp) || !Number.isFinite(targetCp) || targetCp === cp) return;
  const existing = variantLinks.get(cp);
  if (existing) {
    if (!existing.includes(targetCp)) existing.push(targetCp);
  } else {
    variantLinks.set(cp, [targetCp]);
  }
}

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
    if (m) {
      addVariantLink(cp, parseInt(m[1], 16));
    }
  }
}

// Ingest official CBETA Gaiji database (`uni_char -> norm_uni_char/norm_big5_char` + shared `moe_variant_id` base)
// so rare CBETA Buddhist woodblock variants (e.g. `𪗇 -> 臍`, `䟽 -> 疏`, `𢔌 -> 俾`) inherit exact Mandarin readings.
const GAIJI_PATH = path.join(CACHE_DIR, 'cbeta_gaiji.json');
if (!fs.existsSync(GAIJI_PATH)) {
  console.log('Downloading official CBETA cbeta_gaiji.json...');
  const res = await fetch('https://raw.githubusercontent.com/cbeta-org/cbeta_gaiji/master/cbeta_gaiji.json');
  if (!res.ok) throw new Error(`CBETA gaiji download failed: HTTP ${res.status}`);
  fs.writeFileSync(GAIJI_PATH, Buffer.from(await res.arrayBuffer()));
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
  // Prefer BMP targets first within each MOE variant cluster
  const sorted = [...grp].sort((a, b) => a - b);
  for (const cp of sorted) {
    for (const target of sorted) {
      if (target !== cp) addVariantLink(cp, target);
    }
  }
}

// Multi-pass propagation across variant graph (max 4 hops)
let variantResolved = 0;
for (let pass = 0; pass < 4; pass++) {
  let added = 0;
  for (const [cp, targets] of variantLinks) {
    if (cpToPinyin.has(cp)) continue;
    for (const target of targets) {
      const py = cpToPinyin.get(target);
      if (py) {
        cpToPinyin.set(cp, py);
        added++;
        variantResolved++;
        break;
      }
    }
  }
  if (added === 0) break;
}

// Tang Esoteric mouth-radical phonetic rule: for unmapped CBETA dhāraṇī transliteration glyphs
// formed strictly as `[口*X]` (e.g. `𠼐 [口*犁] -> li2`, `𭌆 [口*履] -> lv3`, `𡆗 [口*邏] -> luo2`),
// inherit the verified Mandarin reading of their single right-hand phonetic base `X`.
let mouthPhoneticResolved = 0;
for (const entry of Object.values(cbetaGaiji)) {
  const u = typeof entry?.uni_char === 'string' ? entry.uni_char : '';
  const uChars = Array.from(u);
  if (uChars.length !== 1) continue;
  const uCp = uChars[0].codePointAt(0);
  if (uCp === undefined || cpToPinyin.has(uCp)) continue;
  const comp = typeof entry?.composition === 'string' ? entry.composition.trim() : '';
  const m = comp.match(/^\[口\*([^\[\]()+\-/*@]+)\]$/u);
  if (!m) continue;
  const baseChars = Array.from(m[1]);
  if (baseChars.length !== 1) continue;
  const baseCp = baseChars[0].codePointAt(0);
  if (baseCp === undefined) continue;
  const py = cpToPinyin.get(baseCp);
  if (py) {
    cpToPinyin.set(uCp, py);
    mouthPhoneticResolved++;
    variantResolved++;
  }
}
if (mouthPhoneticResolved > 0) {
  console.log(`Resolved ${mouthPhoneticResolved} Tang Esoteric [口*X] dhāraṇī characters via phonetic base.`);
}

/**
 * Curated Buddhist / CBETA Dhāraṇī Transliteration & Classical Sutra single-character overrides
 * (handles rare mouth-radical transliteration characters and Ext-B/C sutra glyphs).
 */
const CBETA_RARE_OVERRIDES = {
  // Traditional / Rare CBETA Buddhist transliteration glyphs
  '嚩': 'wa2',
  '囉': 'luo2',
  '啰': 'luo2',
  '儞': 'ni3',
  '罽': 'ji4',
  '佉': 'qie1',
  '唵': 'an3',
  '吽': 'hong1',
  '吒': 'zha4',
  '娑': 'suo1',
  '訶': 'he1',
  '诃': 'he1',
  '馱': 'tuo2',
  '驮': 'tuo2',
  '陁': 'tuo2',
  '嚧': 'lu2',
  '唎': 'li4',
  '紇': 'he2',
  '纥': 'he2',
  '哩': 'li1',
  '怛': 'da2',
  '咥': 'die2',
  '呾': 'da2',
  '蘖': 'nie4',
  '蘗': 'nie4',
  '抳': 'ni3',
  '攞': 'luo2',
  '鑁': 'wan4',
  '糝': 'san3',
  '祇': 'qi2',
  '伽': 'qie2',
  '刹': 'cha4',
  '剎': 'cha4',
  '幢': 'chuang2',
  '闍': 'she2',
  '阇': 'she2',
  '忉': 'dao1',
  '犍': 'jian1',
  '旃': 'zhan1',
  '栴': 'zhan1',
  '睺': 'hou2',
  '閦': 'chu4',
  '耨': 'nou4',
  '藐': 'miao3',
  '鉢': 'bo1',
  '缽': 'bo1',
  '懺': 'chan4',
  '忏': 'chan4',
  '偈': 'ji4',
  '楞': 'leng2',
  '薩': 'sa4',
  '埵': 'duo3',
  '涅': 'nie4',
  '槃': 'pan2',
  '毗': 'pi2',
  '毘': 'pi2',
  '醯': 'xi1',
  '迦': 'jia1',
  '鞞': 'bi3',
  '闥': 'ta4',
  '闼': 'ta4',
  '荼': 'tu2',
  '鳩': 'jiu1',
  '鸠': 'jiu1',
  '憍': 'jiao1',
  '蕅': 'ou3',
  '顗': 'yi3',
  '佛': 'fo2',
  '呪': 'zhou4',
  '咒': 'zhou4',
  '狦': 'shan1',
  '唅': 'han2',
  '嚂': 'lan2',
  '嚊': 'xi4',
  '嚍': 'ceng2',
  '嚕': 'lu3',
  '噜': 'lu3',
  '嚤': 'mo2',
  '嚦': 'li4',
  '嚧': 'lu2',
  '嚬': 'pin2',
  '嚥': 'yan4',
  '嚾': 'huan1',
  '囄': 'li2',
  '囉': 'luo2',
  '𠼝': 'luo2',
  '𡀔': 'lu2',
  '𠴕': 'luo2',
  '𠿬': 'wa2',
  '𡀝': 'zha4',
  '𠺕': 'li4',
  '𠺖': 'suo1',
  '𠼪': 'mo2',
  '𡁜': 'sa4',
  '𠾴': 'he1',
  '𠾶': 'na4',
};

for (const [ch, py] of Object.entries(CBETA_RARE_OVERRIDES)) {
  const cp = ch.codePointAt(0);
  if (cp !== undefined) {
    const norm = normalizeUnihanPinyin(py);
    if (!norm) {
      throw new Error(`Invalid CBETA override pinyin for ${ch}: ${py}`);
    }
    cpToPinyin.set(cp, norm);
  }
}

// Group code points by canonical numbered pinyin syllable
const groups = new Map();
for (const [cp, py] of cpToPinyin) {
  let arr = groups.get(py);
  if (!arr) {
    arr = [];
    groups.set(py, arr);
  }
  arr.push(cp);
}

const lines = [];
let totalChars = 0;
for (const [py, cps] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
  cps.sort((a, b) => a - b);
  totalChars += cps.length;
  lines.push(`${py}:${cps.map((c) => String.fromCodePoint(c)).join('')}`);
}

const out = `// AUTO-GENERATED by scripts/build-han-sutra-pinyin.mjs from Unicode Unihan (kMandarin, kTGHZ2013, kXHC1983, kHanyuPinyin, kHanyuPinlu, Unihan_Variants) + CBETA rare transliteration overrides.
// DO NOT EDIT MANUALLY. ${groups.size} Kokoro-verified toned syllables, ${totalChars} CJK characters (${directCount} direct + ${variantResolved} variant-resolved).
// Format: "syllable:<chars…>" per line.
export const UNIHAN_TONED_PINYIN_GROUPS = ${JSON.stringify(lines.join('\n'))};
`;

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, out, 'utf8');
console.log(
  `Wrote ${OUT}: ${groups.size} syllables, ${totalChars} chars (${directCount} direct + ${variantResolved} variants), ${(out.length / 1024).toFixed(1)} KB`
);
