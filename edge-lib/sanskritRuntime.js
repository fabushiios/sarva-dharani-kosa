/**
 * edge-lib/sanskritRuntime.js
 *
 * Lightweight, zero-dependency Classical Sanskrit transliteration, diacritic-folding,
 * and display-title normalization helpers for Cloudflare Pages Edge SSR functions.
 *
 * Allows `public/seo/dharani-buckets/` to store 100% untruncated mantra verses
 * (`iast` + `classicalZh` + `meanZh`) across all ~9,000+ non-empty dhāraṇīs within
 * the strict <= 8 MiB gzipped SEO asset budget, while still rendering full Siddhaṃ,
 * Devanāgarī, IAST, IPA, clean ASCII romanization, and subscript-free search text
 * on every Edge SSR page in < 1 ms.
 */

const DEVA_IND_VOWEL = {
  a: 'अ', ā: 'आ', i: 'इ', ī: 'ई', u: 'उ', ū: 'ऊ',
  ṛ: 'ऋ', ṝ: 'ॠ', ḷ: 'ऌ', ḹ: 'ॡ', e: 'ए', ai: 'ऐ', o: 'ओ', au: 'औ',
};

const DEVA_MATRA = {
  a: '', ā: 'ा', i: 'ि', ī: 'ी', u: 'ु', ū: 'ू',
  ṛ: 'ृ', ṝ: 'ॄ', ḷ: 'ॢ', ḹ: 'ॣ', e: 'े', ai: 'ै', o: 'ो', au: 'ौ',
};

const DEVA_CONS = {
  k: 'क', kh: 'ख', g: 'ग', gh: 'घ', ṅ: 'ङ',
  c: 'च', ch: 'छ', j: 'ज', jh: 'झ', ñ: 'ञ',
  ṭ: 'ट', ṭh: 'ठ', ḍ: 'ड', ḍh: 'ढ', ṇ: 'ण',
  t: 'त', th: 'थ', d: 'द', dh: 'ध', n: 'न',
  p: 'प', ph: 'फ', b: 'ब', bh: 'भ', m: 'म',
  y: 'य', r: 'र', l: 'ल', v: 'व',
  ś: 'श', ṣ: 'ष', s: 'स', h: 'ह', ḻ: 'ळ',
};

const SID_IND_VOWEL = {
  a: '𑖀', ā: '𑖁', i: '𑖂', ī: '𑖃', u: '𑖄', ū: '𑖅',
  ṛ: '𑖆', ṝ: '𑖇', ḷ: '𑖈', ḹ: '𑖉', e: '𑖊', ai: '𑖋', o: '𑖌', au: '𑖍',
};

const SID_MATRA = {
  a: '', ā: '𑖯', i: '𑖰', ī: '𑖱', u: '𑖲', ū: '𑖳',
  ṛ: '𑖴', ṝ: '𑖵', ḷ: '𑖿𑖩𑖴', ḹ: '𑖿𑖩𑖵', e: '𑖸', ai: '𑖹', o: '𑖺', au: '𑖻',
};

const SID_CONS = {
  k: '𑖎', kh: '𑖏', g: '𑖐', gh: '𑖑', ṅ: '𑖒',
  c: '𑖓', ch: '𑖔', j: '𑖕', jh: '𑖖', ñ: '𑖗',
  ṭ: '𑖘', ṭh: '𑖙', ḍ: '𑖚', ḍh: '𑖛', ṇ: '𑖜',
  t: '𑖝', th: '𑖞', d: '𑖟', dh: '𑖠', n: '𑖡',
  p: '𑖢', ph: '𑖣', b: '𑖤', bh: '𑖥', m: '𑖦',
  y: '𑖧', r: '𑖨', l: '𑖩', v: '𑖪',
  ś: '𑖫', ṣ: '𑖬', s: '𑖭', h: '𑖮', ḻ: '𑖩',
};

const IPA_VOWEL = {
  a: 'ɐ', ā: 'ɑː', i: 'ɪ', ī: 'iː', u: 'ʊ', ū: 'uː',
  ṛ: 'r̩', ṝ: 'r̩ː', ḷ: 'l̩', ḹ: 'l̩ː', e: 'eː', ai: 'ɐi̯', o: 'oː', au: 'ɐu̯',
};

const IPA_CONS = {
  k: 'k', kh: 'kʰ', g: 'ɡ', gh: 'ɡʱ', ṅ: 'ŋ',
  c: 't͡ɕ', ch: 't͡ɕʰ', j: 'd͡ʑ', jh: 'd͡ʑʱ', ñ: 'ɲ',
  ṭ: 'ʈ', ṭh: 'ʈʰ', ḍ: 'ɖ', ḍh: 'ɖʱ', ṇ: 'ɳ',
  t: 't̪', th: 't̪ʰ', d: 'd̪', dh: 'd̪ʱ', n: 'n̪',
  p: 'p', ph: 'pʰ', b: 'b', bh: 'bʱ', m: 'm',
  y: 'j', r: 'ɾ', l: 'l', v: 'ʋ',
  ś: 'ɕ', ṣ: 'ʂ', s: 's', h: 'ɦ', ḻ: 'ɭ',
};

const ASPIRATABLE = new Set(['k', 'g', 'c', 'j', 'ṭ', 'ḍ', 't', 'd', 'p', 'b']);

function prepIast(raw) {
  return String(raw || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/w/g, 'v')
    .replace(/ṁ/g, 'ṃ');
}

function translitIndic(raw, indVowel, matra, cons, virama, anusvara, visarga, candrabindu, isSiddham) {
  const s = prepIast(raw);
  if (!s) return '';
  let out = '';
  let afterCons = false;
  let pendingSpace = false;
  const n = s.length;
  let i = 0;

  while (i < n) {
    const ch = s[i];
    const next = i + 1 < n ? s[i + 1] : '';

    // Special sacred Oṃ
    if (
      !afterCons &&
      ch === 'o' &&
      (next === 'ṃ' || (next === 'm' && s[i + 2] === '\u0310')) &&
      (i + 2 >= n || /[\s|,.;:!?/()—–-]/.test(s[i + (next === 'ṃ' ? 2 : 3)] || ''))
    ) {
      if (pendingSpace && out.length > 0) {
        out += ' ';
        pendingSpace = false;
      }
      out += isSiddham ? '𑖌𑖽' : 'ॐ';
      i += next === 'ṃ' ? 2 : 3;
      continue;
    }

    // Diphthongs ai / au
    if (ch === 'a' && (next === 'i' || next === 'u')) {
      const dip = ch + next;
      if (afterCons) {
        out += matra[dip];
        afterCons = false;
      } else {
        if (pendingSpace && out.length > 0) {
          out += ' ';
          pendingSpace = false;
        }
        out += indVowel[dip];
      }
      i += 2;
      continue;
    }

    // Single vowel
    if (indVowel[ch] !== undefined) {
      if (afterCons) {
        out += matra[ch];
        afterCons = false;
      } else {
        if (pendingSpace && out.length > 0) {
          out += ' ';
          pendingSpace = false;
        }
        out += indVowel[ch];
      }
      i += 1;
      continue;
    }

    // Anusvāra / Candrabindu / Visarga
    if (ch === 'ṃ') {
      out += anusvara;
      afterCons = false;
      i += 1;
      continue;
    }
    if (ch === 'm' && next === '\u0310') {
      out += candrabindu;
      afterCons = false;
      i += 2;
      continue;
    }
    if (ch === 'ḥ') {
      out += visarga;
      afterCons = false;
      i += 1;
      continue;
    }

    // Consonant (with optional aspiration)
    if (cons[ch] !== undefined) {
      let tok = ch;
      if (next === 'h' && ASPIRATABLE.has(ch)) {
        tok = ch + 'h';
        i += 2;
      } else {
        i += 1;
      }
      if (afterCons) {
        out += virama;
      } else if (pendingSpace && out.length > 0) {
        out += ' ';
        pendingSpace = false;
      }
      out += cons[tok];
      afterCons = true;
      continue;
    }

    // Separator or punctuation
    if (afterCons) {
      out += virama;
      afterCons = false;
    }
    if (!isSiddham && (ch === '|' || ch === '/')) {
      if (next === ch) {
        out += ' ॥ ';
        i += 2;
      } else {
        out += ' । ';
        i += 1;
      }
      pendingSpace = false;
      continue;
    }
    if (out.length > 0) {
      pendingSpace = true;
    }
    i += 1;
  }

  if (afterCons) {
    out += virama;
  }
  return out.replace(/\s+/g, ' ').trim();
}

export function iastToDevanagariLight(iast) {
  return translitIndic(iast, DEVA_IND_VOWEL, DEVA_MATRA, DEVA_CONS, '्', 'ं', 'ः', 'ँ', false);
}

export function iastToSiddhamLight(iast) {
  return translitIndic(iast, SID_IND_VOWEL, SID_MATRA, SID_CONS, '𑖿', '𑖽', '𑖾', '𑖼', true);
}

export function iastToIpaLight(iast) {
  const s = prepIast(iast);
  if (!s) return '';
  let out = '';
  const n = s.length;
  let i = 0;
  while (i < n) {
    const ch = s[i];
    const next = i + 1 < n ? s[i + 1] : '';
    if (ch === '|' || ch === '/') {
      if (next === ch) {
        out += ' ‖ ';
        i += 2;
      } else {
        out += ' | ';
        i += 1;
      }
      continue;
    }
    if (ch === "'" || ch === '’') {
      i += 1;
      continue;
    }
    if (ch === 'ṃ') {
      if (i + 1 >= n || /[\s|,.;:!?/()-]/.test(next)) {
        out += 'm';
      } else if (/[kgṅ]/.test(next)) {
        out += 'ŋ';
      } else if (/[cjñ]/.test(next)) {
        out += 'ɲ';
      } else if (/[ṭḍṇ]/.test(next)) {
        out += 'ɳ';
      } else if (/[tdn]/.test(next)) {
        out += 'n̪';
      } else if (/[pbm]/.test(next)) {
        out += 'm';
      } else {
        out += '̃';
      }
      i += 1;
      continue;
    }
    if (ch === 'ḥ') {
      out += 'h';
      i += 1;
      continue;
    }
    if (ch === 'a' && (next === 'i' || next === 'u')) {
      out += IPA_VOWEL[ch + next];
      i += 2;
      continue;
    }
    if (IPA_VOWEL[ch] !== undefined) {
      out += IPA_VOWEL[ch];
      i += 1;
      continue;
    }
    if (IPA_CONS[ch] !== undefined) {
      if (next === 'h' && ASPIRATABLE.has(ch)) {
        out += IPA_CONS[ch + 'h'];
        i += 2;
      } else {
        out += IPA_CONS[ch];
        i += 1;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out.replace(/\s+/g, ' ').trim();
}

/**
 * Strips all Sanskrit/Pāli diacritics into clean lowercase ASCII for Google search matching
 * (e.g. "Oṃ maṇi padme hūṃ" -> "om mani padme hum").
 */
export function stripDiacriticsAscii(input) {
  return String(input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’'`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Removes Unicode subscript markers (`₍...₎`) from modern Chinese phonetic annotations
 * so Google indexes continuous Chinese phrases cleanly (e.g. "巴₍德₎美" -> "巴德美").
 */
export function stripSubscriptPhonetics(input) {
  return String(input || '')
    .replace(/[₍₎()（）]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Cleans internal corpus prefixes (e.g. `【DB1·房山石经】`, `【梵本原典】`) and rare
 * stone-carved CJK glyph variants for crisp, high-CTR Google SERP `<title>` / `<h1>`.
 */
export function cleanDharaniDisplayTitle(rawTitle) {
  let s = String(rawTitle || '').trim();
  if (!s) return '';
  // Strip leading internal database badges like 【DB1·房山石经】 or 【梵本】
  s = s.replace(/^【[^】]{1,28}】\s*/g, '');
  // Strip trailing raw `.htm` / `.xml` filename tags in parentheses
  s = s.replace(/\s*\([a-z0-9_.-]+\.(?:htm|html|xml)\)\s*$/i, '');
  // Normalize rare stone-carved variants into standard searchable CJK
  s = s
    .replace(/陁羅𡰱|陁羅尼|陀羅𡰱/g, '陀罗尼')
    .replace(/陁/g, '陀')
    .replace(/𡰱/g, '尼')
    .replace(/𦙘/g, '胝')
    .replace(/㝵/g, '碍')
    .replace(/揔/g, '总')
    .replace(/塲/g, '场')
    .replace(/\s+/g, ' ')
    .trim();
  return s;
}

/**
 * Fills omitted Siddhaṃ, Devanāgarī, and IPA fields on a compact SEO verse record at Edge SSR time.
 */
export function enrichSeoVerse(v) {
  if (!v || typeof v !== 'object') return v;
  const iast = String(v.iast || '').trim();
  if (!iast) return v;
  return {
    ...v,
    siddham: v.siddham || iastToSiddhamLight(iast),
    deva: v.deva || iastToDevanagariLight(iast),
    ipa: v.ipa || iastToIpaLight(iast),
  };
}
