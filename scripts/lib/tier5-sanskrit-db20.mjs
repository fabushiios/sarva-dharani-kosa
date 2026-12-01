/**
 * scripts/lib/tier5-sanskrit-db20.mjs
 *
 * DB20 (db20_sanskrit_lexicons) + `db20_lexicon_enrichment.json`:
 *  1. Cologne CDSL (`sanskrit-lexicon/csl-orig`, branch `main`, CC-BY-SA-4.0):
 *     - BHS (Edgerton Buddhist Hybrid Sanskrit): all 17,839 <L> entries
 *     - MW (Monier-Williams): all 286,525 <L> entries grouped by <k1> (NEVER first-<L>-wins!)
 *       -> ~7,243 Buddhist/Tantric unique stems with <srs/> stripped and L->l, |->lh, ~->ṃ (zero ḻ!)
 *  2. Hamburg ITLR (`christiansteinert/tibetan-dictionary`, branch `master`):
 *     - `itlr_20230509.json`: all 3,688 entries (`bod` Tibetan field deduplicated, `ṁ->ṃ`, live `itlr.net/hwid:<id>`)
 *  3. DCS (`OliverHellwig/sanskrit`, branch `master`, CC-BY-4.0):
 *     - All 13 Buddhist folders (151 `.conllu` files via GitHub API/raw — no 1.92 GB clone!)
 *     - Fixes corrupted U+FFB1 -> ḷ and U+FFDE -> ṝ, skips MWT `1-2` rows, strips `[...]` lacunae
 *     - Transparently documents chapter cutoffs (SDhPS 18/27, LAS 2/10, Divyāv 20/38, ŚiSam 1/19)
 */
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  RAW_CACHE_ROOT,
  PROBE_DATE_UTC,
  CHROME_HEADERS,
  fetchTextCached,
  scrubTextSafe,
  sanitizeStrictIast,
  slugifyAscii,
} from './tier5-sanskrit-common.mjs';

const CACHE_DIR = path.join(RAW_CACHE_ROOT, 'db20_lexicons');
const BHS_URL = 'https://raw.githubusercontent.com/sanskrit-lexicon/csl-orig/main/v02/bhs/bhs.txt';
const MW_URL = 'https://raw.githubusercontent.com/sanskrit-lexicon/csl-orig/main/v02/mw/mw.txt';
const ITLR_URL =
  'https://raw.githubusercontent.com/christiansteinert/tibetan-dictionary/master/_input/dictionaries/conversion/ITLR/itlr_20230509.json';
const DCS_API_BASE = 'https://api.github.com/repos/OliverHellwig/sanskrit/contents/dcs/data/conllu/files/';
const DCS_RAW_BASE = 'https://raw.githubusercontent.com/OliverHellwig/sanskrit/master/dcs/data/conllu/files/';

const PURE_STEM_KEY_RE = /^[a-zāīūṛṝḷḹṅñṭḍṇśṣṃḥ-]+$/;

const SLP1_TO_IAST = {
  A: 'ā', I: 'ī', U: 'ū', f: 'ṛ', F: 'ṝ', x: 'ḷ', X: 'ḹ',
  E: 'ai', O: 'au', M: 'ṃ', H: 'ḥ',
  K: 'kh', G: 'gh', N: 'ṅ',
  C: 'ch', J: 'jh', Y: 'ñ',
  w: 'ṭ', W: 'ṭh', q: 'ḍ', Q: 'ḍh', R: 'ṇ',
  T: 'th', D: 'dh',
  P: 'ph', B: 'bh',
  S: 'ś', z: 'ṣ',
  L: 'l',    // Vedic retroflex ळ -> 'l' (strict IAST forbids 'ḻ'!)
  '|': 'lh', // Vedic ळ्ह -> 'lh'
  '~': 'ṃ',  // Candrabindu -> 'ṃ'
};

export function slp1ToPureIast(slp1) {
  const cleaned = String(slp1 || '')
    .replace(/<srs\s*\/>/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/[/^\\]/g, '')
    .replace(/[˚—–+[\]{}()0-9]/g, ' ');
  let out = '';
  for (const ch of cleaned) out += SLP1_TO_IAST[ch] ?? ch;
  return out.normalize('NFC').replace(/ṁ/g, 'ṃ').replace(/\s+/g, ' ').trim();
}

function normalizeStemKey(rawIast) {
  const k = scrubTextSafe(rawIast)
    .toLowerCase()
    .replace(/ṁ/g, 'ṃ')
    .replace(/ḻ/g, 'l')
    .replace(/[√?*'°()[\]{}\s]+/g, '')
    .replace(/^-+|-+$/g, '');
  if (k.length < 2 || !PURE_STEM_KEY_RE.test(k)) return '';
  return k;
}

const DANGLING_TAIL_WORD_RE =
  /\s+(?:of|the|a|an|in|to|for|with|or|and|by|at|on|from|into|as)\s*$/i;

function stripUnbalancedTrailingOpeners(str) {
  let out = str;
  for (const [open, close] of [
    ['(', ')'],
    ['[', ']'],
  ]) {
    while (true) {
      let depth = 0;
      let lastUnmatched = -1;
      for (let i = 0; i < out.length; i++) {
        if (out[i] === open) {
          if (depth === 0) lastUnmatched = i;
          depth++;
        } else if (out[i] === close && depth > 0) {
          depth--;
        }
      }
      if (depth > 0 && lastUnmatched >= 0) {
        if (lastUnmatched >= 16) {
          out = out.slice(0, lastUnmatched).trim();
        } else {
          out = `${out.slice(0, lastUnmatched)} ${out.slice(lastUnmatched + 1)}`.replace(/\s+/g, ' ').trim();
        }
      } else {
        break;
      }
    }
  }
  return out;
}

function stripTrailingDanglingWords(str) {
  let out = str.replace(/[,;:\-–—(\[]+$/, '').trim();
  for (let pass = 0; pass < 3; pass++) {
    const next = out
      .replace(DANGLING_TAIL_WORD_RE, '')
      .replace(/[,;:\-–—(\[]+$/, '')
      .trim();
    if (next === out || next.length < 12) break;
    out = next;
  }
  return out;
}

function truncateCleanBoundary(str, maxLen = 140) {
  if (!str) return '';
  let s = String(str)
    .replace(/\s+/g, ' ')
    .replace(/^[\s,;:.)\]}\-–—]+/, '')
    .trim();
  if (!s) return '';
  if (s.length <= maxLen) return s;

  const cut = s.slice(0, maxLen - 1);
  // Prefer truncating at a balanced clause boundary (`;`), else at a clean word boundary (NEVER mid-word!)
  const semi = cut.lastIndexOf(';');
  if (semi >= Math.floor(maxLen * 0.52)) {
    const prefix = stripTrailingDanglingWords(stripUnbalancedTrailingOpeners(cut.slice(0, semi)));
    if (prefix.length >= 16) return prefix;
  }
  const space = cut.lastIndexOf(' ');
  const rawBase = space >= Math.floor(maxLen * 0.45) ? cut.slice(0, space) : space > 16 ? cut.slice(0, space) : cut;
  const cleaned = stripTrailingDanglingWords(stripUnbalancedTrailingOpeners(rawBase));
  if (!cleaned) return `${rawBase.trim()}…`;
  return /[….!?]$/.test(cleaned) ? cleaned : `${cleaned}…`;
}

function cleanGlossaryText(raw, maxLen = 140) {
  let s = scrubTextSafe(raw)
    .replace(/\[Page[^\]]*\]/g, ' ')
    .replace(/〔[^〕]*〕/g, ' ')
    .replace(/<srs\s*\/>/g, '')
    // Preserve `<ab>N.</ab>` as "name" and expanded `<ab n="circle">c˚</ab>` as "circle"
    .replace(/<ab[^>]*>\s*N\.\s*<\/ab>/gi, 'name')
    .replace(/<ab\s+n="([^"]{2,40})"[^>]*>[^<]*˚[^<]*<\/ab>/gi, '$1')
    // Strip remaining Cologne grammatical/citation tags WITH their inner boilerplate before extracting English gloss!
    .replace(/<lex[^>]*>[\s\S]*?<\/lex>/gi, ' ')
    .replace(/<ab[^>]*>[\s\S]*?<\/ab>/gi, ' ')
    .replace(/<ls[^>]*>[\s\S]*?<\/ls>/gi, ' ')
    .replace(/<pcol[^>]*>[\s\S]*?<\/pcol>/gi, ' ')
    .replace(/<info[^>]*\/?>/gi, ' ')
    .replace(/<s>([\s\S]*?)<\/s>/g, (_, inner) => slp1ToPureIast(inner))
    .replace(/<[^>]+>/g, ' ')
    // Non-greedy BHS/MW inline formatting markers `{@...@}`, `{%...%}`, `{#...#}` + strip any residual `@`!
    .replace(/\{[@%#]([^}@%#]*)[@%#]?\}/g, '$1')
    .replace(/[@{}¦]/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\\n|\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Strip leading grammatical/etymology parenthetical notes `(also written ...)`, `(5. su and √ ah; ...)`, `(ifc. ...)`
  s = s
    .replace(/^(?:\(\s*(?:also\s+written|rarely|ifc\.|fr\.|prob\.|only|g\.|cf\.|pl\.|du\.|A|am|ā|ī|f\.|m\.|n\.)[^)]{0,110}\)\s*[,;:.]*\s*)+/i, '')
    .replace(/^\(\s*(?:\d+\.\s*)?[^)]{0,90}√[^)]{0,90}\)\s*[,;:.]*\s*/i, '')
    .replace(/^(?:\(\s*[a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ]{1,6}\s*\)\s*[,;:.]*\s*)+/i, '')
    .replace(/\(\s*with\s*;\s*/gi, '(')
    .replace(/\(\s*\)/g, ' ')
    .replace(/\(\s+([^)]*)\)/g, '($1)')
    .replace(/\s+\)/g, ')')
    .replace(/\(\s*([,;:])/g, '(')
    // Collapse empty semicolons/commas, `:;`, `: .`, & strip leading/trailing punctuation (including `)`)
    .replace(/:\s*;/g, ';')
    .replace(/:\s*\.(?=\s|$)/g, '')
    .replace(/;\s*(?:;\s*)+/g, '; ')
    .replace(/,\s*(?:,\s*)+/g, ', ')
    .replace(/,\s*;/g, ';')
    .replace(/;\s*,/g, '; ')
    .replace(/\s+([,;:])/g, '$1')
    .replace(/^[\s,;:.)\]}\-–—]+/, '')
    .replace(/[,;:\s—–\-]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  return truncateCleanBoundary(s, maxLen);
}

/* ============================================================================
 * 1. Cologne BHS Parser (All 17,839 entries)
 * ========================================================================== */

function parseBhsText(txt) {
  const blocks = txt.split('<LEND>');
  let rawEntryCount = 0;
  const byStem = new Map(); // stemKey -> merged record
  const esotericCandidates = [];

  const ESOTERIC_RE =
    /\b(?:dhāraṇī|mantra|bīja|vidyā|tantra|maṇḍala|mudrā|sādhana|svāhā|hūṃ|oṃ|hṛdaya|stotra|avalokiteśvara|mañjuśrī|tārā|vajra|prajñāpāramitā|bhaiṣajyaguru|amitābha|vairocana|akṣobhya|mahākāla|hayagrīva|uṣṇīṣa|sitātapatrā|pratisarā|vasudhārā|kurukullā|mārīcī|amoghapāśa|cundā|jambhala)\b/i;

  for (const block of blocks) {
    const hdr = block.match(/<L>([^<\n]+)<pc>([^<\n]+)<k1>([^<\n]+)<k2>([^\n]+)/);
    if (!hdr) continue;
    rawEntryCount++;
    const L = hdr[1].trim();
    const slp1 = hdr[3].trim();
    const iastHead = slp1ToPureIast(slp1);
    const stemKey = normalizeStemKey(iastHead);
    if (!stemKey) continue;

    const bodyStart = block.indexOf('\n', hdr.index);
    const body = bodyStart >= 0 ? block.slice(bodyStart + 1) : '';
    const afterBar = body.includes('¦') ? body.slice(body.indexOf('¦') + 1) : body;

    // Merge italic glosses split across `[Page...]` markers (e.g. `{%spot of%} [Page416-a] {%ground marked out...%}`)
    const afterBarMerged = afterBar.replace(/%\}\s*\[Page[^\]]*\]\s*\{%/g, ' ');

    // Extract italicized English glosses {%...%}
    const glosses = [];
    for (const gm of afterBarMerged.matchAll(/\{%([\s\S]*?)%\}/g)) {
      const g = cleanGlossaryText(gm[1], 100);
      if (g && g.length >= 2 && !glosses.includes(g)) glosses.push(g);
      if (glosses.length >= 4) break;
    }
    const en =
      glosses.length > 0
        ? truncateCleanBoundary(glosses.join('; '), 140)
        : cleanGlossaryText(afterBarMerged, 140);

    // Extract Tibetan <tib>...</tib> (stripping any literal \n or line breaks)
    const tib = [];
    for (const tm of body.matchAll(/<tib>([\s\S]*?)<\/tib>/g)) {
      const t = scrubTextSafe(tm[1]).replace(/\\n|\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
      if (t && !tib.includes(t)) tib.push(t);
    }

    // Extract Buddhist Sanskrit primary citations <ls>...</ls>
    const ls = [];
    for (const lm of body.matchAll(/<ls[^>]*>([\s\S]*?)<\/ls>/g)) {
      const ref = scrubTextSafe(lm[1].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
      if (ref && !ls.includes(ref)) ls.push(ref);
      if (ls.length >= 5) break;
    }

    // Extract POS from <lex>
    const lexMatch = body.match(/<lex>([^<]+)<\/lex>/);
    const pos = lexMatch ? scrubTextSafe(lexMatch[1]).trim() : '';

    const prev = byStem.get(stemKey);
    if (!prev) {
      byStem.set(stemKey, { L, slp1, iast: iastHead, en, pos, tib, ls });
    } else {
      if (en && prev.en.length < 100 && !prev.en.includes(en.slice(0, 24))) {
        prev.en = truncateCleanBoundary(`${prev.en}; ${en}`, 140);
      }
      for (const t of tib) if (!prev.tib.includes(t)) prev.tib.push(t);
      for (const r of ls) if (prev.ls.length < 6 && !prev.ls.includes(r)) prev.ls.push(r);
    }

    // Score for esoteric/core Buddhist lexical dossier showcase
    const isCoreBuddhistBhs =
      ESOTERIC_RE.test(iastHead) ||
      ESOTERIC_RE.test(en) ||
      (tib.length > 0 && ls.length >= 2 && en.length >= 8) ||
      /\b(?:bodhi|samādhi|prajñā|dhyāna|karuṇā|śūnyatā|tathāgata|sugata|bhagavat|sūtra|gāthā|rakṣā|paritta|stuti|stava|pūjā|abhiṣeka|cakra|padma|ratna|guhya|yoga|dharma|saṅgha|nirvāṇa|paramitā|pāramitā)\b/i.test(
        iastHead
      );
    if (isCoreBuddhistBhs) {
      esotericCandidates.push({
        L,
        slp1,
        stemKey,
        iast: iastHead,
        en,
        pos,
        tib: tib.slice(0, 6),
        ls: ls.slice(0, 6),
        fullSnippet: cleanGlossaryText(afterBar, 480),
        score:
          (ESOTERIC_RE.test(iastHead) ? 14 : 0) +
          (/\bdhāraṇī\b|\bmantra\b|\bbīja\b|\bsvāhā\b|\bmudrā\b|\bmaṇḍala\b/i.test(iastHead + ' ' + en) ? 10 : 0) +
          (ESOTERIC_RE.test(en) ? 6 : 0) +
          (tib.length > 0 ? 5 : 0) +
          Math.min(ls.length, 4),
      });
    }
  }

  // Deduplicate & select top 180 BHS esoteric dossiers
  esotericCandidates.sort((a, b) => b.score - a.score || a.stemKey.localeCompare(b.stemKey));
  const bhsEsotericEntries = [];
  const seenKey = new Set();
  for (const c of esotericCandidates) {
    if (seenKey.has(c.stemKey)) continue;
    seenKey.add(c.stemKey);
    bhsEsotericEntries.push({
      id: `db20-bhs-${slugifyAscii(c.slp1, 40)}-${c.L}`,
      L: c.L,
      slp1: c.slp1,
      headwordIast: c.iast,
      pos: c.pos || undefined,
      en: c.en,
      tib: c.tib,
      ls: c.ls,
      snippet: c.fullSnippet,
      lookupUrl: `https://www.sanskrit-lexicon.uni-koeln.de/scans/csl-apidev/getword.php?dict=bhs&input=slp1&key=${encodeURIComponent(
        c.slp1
      )}`,
    });
    if (bhsEsotericEntries.length >= 180) break;
  }

  return { rawEntryCount, byStem, bhsEsotericEntries };
}

/* ============================================================================
 * 2. Cologne MW Parser (All 286,525 <L> grouped by <k1> — Buddhist/Tantric first!)
 * ========================================================================== */

// Note: NO trailing `\b` after literal `.` (`Buddh.`, `Lalit.`, `Tantr.`, etc.) because `\.\b` fails before space or `<`!
const MW_BUDDH_TANTRA_BODY_RE =
  /<ns>(?:Buddhists|Tāntrik)<\/ns>|mystical?\s+(?:letter|syllable|verse|charm|word|formula)|<s1>Mantra<\/s1>|magical\s+(?:formula|efficacy)|incantation|intertwinings?\s+of\s+the\s+fingers|sacred\s+(?:formula|text)|charmed\s+<ab[^>]*>c|summoning\s+or\s+conjuring|subduing\s+by\s+charms|\b(?:Buddh\.|Buddhist|Lalit\.|SaddhP\.|Kāraṇḍ\.|Divyāv\.|Sukh\.|Vajracch\.|Dharmas\.|Mahāvy\.|Kālac\.|Bodhisattva|Tathāgata|Avalokiteśvara|Mañjuśrī|Amitābha|Vajrapāṇi|Vairocana|Akṣobhya|Prajñāpāramitā|dhāraṇī|bīja-mantra|Tantr\.|Tantric|Tantras)/i;

// High-precision Tantric/esoteric primary sense tier (ranks bīja L.145392, mantra L.157240, mudrā L.165545, dhāraṇī L.100993 #1!)
const MW_TOP_TANTRIC_RE =
  /mystical?\s+(?:letter|syllable|verse|charm)|<s1>Mantra<\/s1>|intertwinings?\s+of\s+the\s+fingers|summoning\s+or\s+conjuring|charmed\s+<ab[^>]*>c|Buddh\.\s*goddess|Kālac\./i;

const MW_TANTRIC_PRIORITY_RE =
  /mystical?\s+(?:letter|syllable|verse|charm|word|formula)|<s1>Mantra<\/s1>|magical\s+(?:formula|efficacy)|incantation|intertwinings?\s+of\s+the\s+fingers|sacred\s+formula|charmed\s+<ab[^>]*>c|summoning\s+or\s+conjuring|subduing\s+by\s+charms|<ns>Tāntrik<\/ns>|Kālac\.|dhāraṇī|Buddh\.\s*goddess/i;

const MW_CORE_ESOTERIC_K1_RE =
  /^(?:DAraRI|mantra|bIja|tantra|maRqala|mudrA|sADana|vidyA|svAhA|oM|hUM|hrIH|Pawa|vajra|tArA|avalokiteSvara|maYjuSrI|amitABa|vErocana|akzoBya|boDisattva|taTAgat|budDa|prajYApAramitA|uzRIza|sitAtapatrA|vasuDArA|mahAkAla|hayagrIva|mArIcI|kurukullA|cundA|pratisarA|BEzajyaguru|samADi|SUnyatA|karuRA|pAramitA|nirvARa|dAnapAramitA|Darma|saMGa|ratnatraya|stotra|homa|aBizeka|cakra|qAkinI|heruka|hevajra|kAlacakra|guhyasamAja|yogeSvara|yoginI|padmapARi|lokeSvara|suKAvatI|jambHala|aparimitAyus)/i;

function parseMwText(txt) {
  const blocks = txt.split('<LEND>');
  let totalL = 0;
  // Group ALL <L> senses by k1 first (NEVER first-<L>-wins!)
  const grouped = new Map(); // slp1 -> Array<{ L, isBuddh, en, pos, ls, rawSnippet }>

  for (const block of blocks) {
    const hdr = block.match(/<L>([^<\n]+)<pc>([^<\n]+)<k1>([^<\n]+)<k2>([^\n]+)/);
    if (!hdr) continue;
    totalL++;
    const L = hdr[1].trim();
    const slp1 = hdr[3].trim();
    const bodyStart = block.indexOf('\n', hdr.index);
    const body = bodyStart >= 0 ? block.slice(bodyStart + 1) : '';
    const isBuddhBody = MW_BUDDH_TANTRA_BODY_RE.test(body);
    const isTopTantric = MW_TOP_TANTRIC_RE.test(body);
    const isTantricPriority = MW_TANTRIC_PRIORITY_RE.test(body);
    const isCoreK1 = MW_CORE_ESOTERIC_K1_RE.test(slp1);
    if (!isBuddhBody && !isCoreK1) continue;

    const afterBar = body.includes('¦') ? body.slice(body.indexOf('¦') + 1) : body;
    // Skip bare cross-reference stubs like "See mudrā below." or "See p. 785, col. 3."
    if (/^\s*(?:\([^)]+\),?\s*)?See\b/i.test(cleanGlossaryText(afterBar, 80))) continue;
    const en = cleanGlossaryText(afterBar, 140);
    if (!en) continue;

    const lexMatch = body.match(/<lex>([^<]+)<\/lex>/);
    const pos = lexMatch ? scrubTextSafe(lexMatch[1]).trim() : '';
    const ls = [];
    for (const lm of body.matchAll(/<ls[^>]*>([\s\S]*?)<\/ls>/g)) {
      const ref = scrubTextSafe(lm[1].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
      if (ref && !ls.includes(ref)) ls.push(ref);
      if (ls.length >= 4) break;
    }

    let arr = grouped.get(slp1);
    if (!arr) {
      arr = [];
      grouped.set(slp1, arr);
    }
    arr.push({
      L,
      isBuddhBody,
      isTopTantric,
      isTantricPriority,
      isCoreK1,
      en,
      pos,
      ls,
      snippet: cleanGlossaryText(afterBar, 380),
    });
  }

  const byStem = new Map();
  const mwCandidates = [];

  for (const [slp1, senses] of grouped.entries()) {
    const iastHead = slp1ToPureIast(slp1);
    const stemKey = normalizeStemKey(iastHead);
    if (!stemKey) continue;

    // Sort top Tantric senses FIRST (bīja L.145392, mantra L.157240, mudrā L.165545, dhāraṇī L.100993),
    // then broader Tantric senses, then Buddhist senses, then general senses!
    senses.sort(
      (a, b) =>
        Number(b.isTopTantric) - Number(a.isTopTantric) ||
        Number(b.isTantricPriority) - Number(a.isTantricPriority) ||
        Number(b.isBuddhBody) - Number(a.isBuddhBody)
    );
    const best = senses[0];
    const mergedEnParts = [];
    const mergedLs = [];
    for (const s of senses.slice(0, 3)) {
      if (s.en && !mergedEnParts.includes(s.en)) mergedEnParts.push(s.en);
      for (const r of s.ls) if (mergedLs.length < 5 && !mergedLs.includes(r)) mergedLs.push(r);
    }
    const mergedEn = truncateCleanBoundary(
      mergedEnParts.join('; ').replace(/;\s*(?:;\s*)+/g, '; '),
      150
    );

    byStem.set(stemKey, {
      L: best.L,
      slp1,
      iast: iastHead,
      en: mergedEn,
      pos: best.pos,
      ls: mergedLs,
      isTantricPriority: best.isTantricPriority,
      sensesCount: senses.length,
    });

    if (best.isCoreK1 || /\bdhāraṇī|mystic|bīja|buddhist|bodhisattva|tathāgata|tantr/i.test(mergedEn)) {
      mwCandidates.push({
        L: best.L,
        slp1,
        stemKey,
        iast: iastHead,
        en: mergedEn,
        pos: best.pos,
        ls: mergedLs,
        snippet: truncateCleanBoundary(
          senses
            .slice(0, 3)
            .map((s) => `[L.${s.L}] ${s.snippet}`)
            .join('\n'),
          560
        ),
        score:
          (best.isCoreK1 ? 10 : 0) +
          (best.isBuddhBody ? 6 : 0) +
          (/^(?:dhāraṇī|mantra|bīja|tantra|maṇḍala|mudrā|sādhana|svāhā|tārā|avalokiteśvara|mañjuśrī|vajra|prajñāpāramitā|buddha|bodhisattva|tathāgata|amitābha|vairocana|akṣobhya|mahākāla|hayagrīva|vasudhārā|uṣṇīṣa)$/i.test(
            stemKey
          )
            ? 20
            : 0),
      });
    }
  }

  mwCandidates.sort((a, b) => b.score - a.score || a.stemKey.localeCompare(b.stemKey));
  const mwBuddhistEntries = mwCandidates.slice(0, 120).map((c) => ({
    id: `db20-mw-${slugifyAscii(c.slp1, 40)}-${c.L}`,
    L: c.L,
    slp1: c.slp1,
    headwordIast: c.iast,
    pos: c.pos || undefined,
    en: c.en,
    ls: c.ls,
    snippet: c.snippet,
    lookupUrl: `https://www.sanskrit-lexicon.uni-koeln.de/scans/csl-apidev/getword.php?dict=mw&input=slp1&key=${encodeURIComponent(
      c.slp1
    )}`,
  }));

  return { totalL, matchedRawSenses: Array.from(grouped.values()).reduce((a, b) => a + b.length, 0), byStem, mwBuddhistEntries };
}

/* ============================================================================
 * 3. Hamburg ITLR Parser (All 3,688 entries)
 * ========================================================================== */

function parseItlrJson(jsonText) {
  const parsed = JSON.parse(jsonText);
  const entries = Array.isArray(parsed?.entries) ? parsed.entries : [];
  const byStem = new Map();
  const itlrNoSkt = [];
  const showcaseCandidates = [];

  const ESOTERIC_ITLR_RE =
    /(?:dhāraṇī|mantra|bīja|vidyā|hṛdaya|sādhana|mudrā|maṇḍala|tantra|svāhā|hūṃ|oṃ|tārā|avalokiteśvara|mañjuśrī|vajra|prajñāpāramitā|buddha|bodhisattva|tathāgata|samādhi|śūnyatā|jñāna|stotra|gzungs|sngags)/i;

  for (const e of entries) {
    const url = String(e.url || '');
    const hm = url.match(/hwid:(\d+)$/);
    const hwid = hm ? hm[1] : '';
    const rawSkt = scrubTextSafe(String(e.skt || ''))
      .replace(/&amp;/g, '&')
      .replace(/ṁ/g, 'ṃ')
      .trim();
    const type = scrubTextSafe(String(e.type || '')).trim();
    const bod = Array.isArray(e.bod)
      ? [
          ...new Set(
            e.bod
              .map((s) =>
                scrubTextSafe(String(s))
                  .replace(/\\n|\r?\n/g, ' ')
                  .replace(/\s+/g, ' ')
                  .trim()
              )
              .filter(Boolean)
          ),
        ]
      : [];
    const eng = Array.isArray(e.eng)
      ? [
          ...new Set(
            e.eng
              .map((s) =>
                scrubTextSafe(String(s))
                  .replace(/\\n|\r?\n/g, ' ')
                  .replace(/^[“”‘’"']+|[“”‘’"']+$/g, '')
                  .replace(/\s+/g, ' ')
                  .trim()
              )
              .filter(Boolean)
          ),
        ]
      : [];
    const keyinfo = Array.isArray(e.keyinfo)
      ? e.keyinfo
          .map((s) => scrubTextSafe(String(s)).replace(/\\n|\r?\n/g, ' ').replace(/\s+/g, ' ').trim())
          .filter(Boolean)
      : [];

    if (!rawSkt) {
      itlrNoSkt.push({
        hwid,
        type,
        bod,
        eng,
        keyinfo: keyinfo.slice(0, 2),
        url,
      });
      continue;
    }

    const stemKey = normalizeStemKey(rawSkt);
    const enStr = truncateCleanBoundary(eng.length > 0 ? eng.join('; ') : keyinfo[0] || '', 140);
    if (stemKey) {
      const prev = byStem.get(stemKey);
      if (!prev) {
        byStem.set(stemKey, { hwid, skt: rawSkt, type, bod, eng, en: enStr, keyinfo, url });
      } else {
        for (const b of bod) if (!prev.bod.includes(b)) prev.bod.push(b);
        for (const g of eng) if (!prev.eng.includes(g)) prev.eng.push(g);
        if (!prev.en && enStr) prev.en = enStr;
      }
    }

    const joined = `${rawSkt} ${bod.join(' ')} ${eng.join(' ')} ${keyinfo.join(' ')}`;
    if (ESOTERIC_ITLR_RE.test(joined)) {
      showcaseCandidates.push({
        hwid,
        skt: rawSkt,
        type,
        bod: bod.slice(0, 6),
        eng: eng.slice(0, 6),
        keyinfo: keyinfo.slice(0, 2).map((k) => truncateCleanBoundary(k, 320)),
        url,
        score:
          (/(?:dhāraṇī|mantra|bīja|vidyā|tantra|maṇḍala|mudrā|sādhana|gzungs|sngags)/i.test(joined)
            ? 15
            : 5) +
          (eng.length > 0 ? 4 : 0) +
          (bod.length > 0 ? 3 : 0),
      });
    }
  }

  showcaseCandidates.sort((a, b) => b.score - a.score || Number(a.hwid) - Number(b.hwid));
  const itlrBuddhistEntries = showcaseCandidates.slice(0, 150).map((c) => ({
    id: `db20-itlr-hwid-${c.hwid}`,
    hwid: c.hwid,
    headwordIast: c.skt,
    type: c.type || 'Word/Term/Phrase',
    bod: c.bod,
    eng: c.eng,
    keyinfo: c.keyinfo,
    url: c.url,
  }));

  return { rawCount: entries.length, byStem, itlrNoSkt, itlrBuddhistEntries };
}

/* ============================================================================
 * 4. DCS Buddhist CoNLL-U Fetcher & Parser (All 13 Buddhist Folders = 151 Files)
 * ========================================================================== */

const DCS_BUDDHIST_FOLDERS = [
  {
    folder: 'Abhidharmakośa',
    titleZh: '阿毗达磨俱舍论颂（DCS 梵文语料库）',
    titleEn: 'Abhidharmakośakārikā (DCS CoNLL-U, Ch. 1–2)',
    coverageNote: 'Ch. 1–2 of 8 kośasthānas (opens with om namo buddhāya)',
  },
  {
    folder: 'Abhidharmakośabhāṣya',
    titleZh: '阿毗达磨俱舍论释（DCS 梵文语料库）',
    titleEn: 'Abhidharmakośabhāṣya (DCS CoNLL-U, AK 1.43.2 excerpt)',
    coverageNote: 'Single partial commentary excerpt on AK 1.43.2',
  },
  {
    folder: 'Avadānaśataka',
    titleZh: '撰集百缘经（DCS 梵文语料库）',
    titleEn: 'Avadānaśataka (DCS CoNLL-U, Avadānas 1–23 of 100)',
    coverageNote: 'Partial (22 files, stories 1–23 of 100)',
  },
  {
    folder: 'Bodhicaryāvatāra',
    titleZh: '入菩萨行论（寂天菩萨造 · DCS 完整10品）',
    titleEn: 'Bodhicaryāvatāra (Śāntideva, DCS Complete Ch. 1–10)',
    coverageNote: 'COMPLETE (all 10 chapters)',
  },
  {
    folder: 'Buddhacarita',
    titleZh: '佛所行赞（马鸣菩萨造 · DCS 现存14品）',
    titleEn: 'Buddhacarita (Aśvaghoṣa, DCS Cantos 1–14)',
    coverageNote: 'All 14 extant Sanskrit cantos',
  },
  {
    folder: 'Divyāvadāna',
    titleZh: '天譬喻经（DCS 梵文语料库 · 第1–20品）',
    titleEn: 'Divyāvadāna (DCS CoNLL-U, Ch. 1–20 of 38)',
    coverageNote: 'Truncated at Ch. 20 of 38 — MISSING Ch. 33 (Śārdūlakarṇāvadāna dhāraṇīs; covered in DB19 TITUS!)',
  },
  {
    folder: 'Lalitavistara',
    titleZh: '方广大庄严经（DCS 梵文语料库 · 第1–14品）',
    titleEn: 'Lalitavistara (DCS CoNLL-U, Ch. 1–14 of 27)',
    coverageNote: 'Partial (Ch. 1–14 of 27)',
  },
  {
    folder: 'Laṅkāvatārasūtra',
    titleZh: '入楞伽经（DCS 梵文语料库 · 第1–2品）',
    titleEn: 'Laṅkāvatārasūtra (DCS CoNLL-U, Ch. 1–2 of 10)',
    coverageNote: 'Truncated at Ch. 2 of 10 — MISSING Ch. 9 Dhāraṇīparivarta (covered in DB19 TITUS lanka009.htm!)',
  },
  {
    folder: 'Mūlamadhyamakārikāḥ',
    titleZh: '根本中论颂（龙树菩萨造 · DCS 完整27品）',
    titleEn: 'Mūlamadhyamakārikāḥ (Nāgārjuna, DCS Complete Ch. 1–27)',
    coverageNote: 'COMPLETE (all 27 chapters)',
  },
  {
    folder: 'Nyāyabindu',
    titleZh: '正理滴论（法称论师造 · DCS 第1–2品）',
    titleEn: 'Nyāyabindu (Dharmakīrti, DCS Ch. 1–2 of 3)',
    coverageNote: 'Ch. 1–2 of 3',
  },
  {
    folder: 'Saddharmapuṇḍarīkasūtra',
    titleZh: '妙法莲华经（DCS 梵文语料库 · 第1–18品）',
    titleEn: 'Saddharmapuṇḍarīkasūtra (DCS CoNLL-U, Ch. 1–18 of 27)',
    coverageNote: 'Truncated at Ch. 18 of 27 — MISSING Ch. 21/26 Dhāraṇīparivarta (covered in DB3/DB16!)',
  },
  {
    folder: 'Saundarānanda',
    titleZh: '美难陀诗（马鸣菩萨造 · DCS 完整18品）',
    titleEn: 'Saundarānanda (Aśvaghoṣa, DCS Complete Cantos 1–18)',
    coverageNote: 'COMPLETE (all 18 cantos)',
  },
  {
    folder: 'Śikṣāsamuccaya',
    titleZh: '大乘集菩萨学论（寂天菩萨造 · DCS 第1品）',
    titleEn: 'Śikṣāsamuccaya (Śāntideva, DCS Ch. 1 of 19)',
    coverageNote: 'Truncated at Ch. 1 of 19 (opens with namaḥ sarvabuddhabodhisatvebhyaḥ)',
  },
];

function getOptionalGithubAuthHeader() {
  if (process.env.GITHUB_TOKEN) {
    return { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` };
  }
  try {
    const tok = execFileSync('gh', ['auth', 'token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (tok) return { Authorization: `Bearer ${tok}` };
  } catch {
    // unauthenticated fallback (13 requests << 60/hr limit)
  }
  return {};
}

async function runPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let idx = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (idx < items.length) {
      const i = idx++;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

function parseDcsConlluText(conllu, folderName, lemmaMap, stanzaCollector) {
  let tokenCount = 0;
  let corruptFixed = 0;
  const lines = conllu.split(/\r?\n/);

  for (const line of lines) {
    if (line.startsWith('# text =')) {
      const rawSent = line.slice('# text ='.length).trim();
      // Strip bracketed editorial lacunae like `[... au3 letterausjhjh]`
      const noBrackets = rawSent.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
      const pure = sanitizeStrictIast(noBrackets, { allowShort: false, maxLength: 260 });
      if (pure && pure.length >= 12) {
        const isPriority =
          /\b(?:oṃ|om|namaḥ|namo|namas|tathāgat|bodhisattv|sugat|bhagav|prajñā|śūnyat|bodhicitt|dhāraṇī|mantra|svāhā|saddharm|mañjuśr|avalokit|amitābh)\b/i.test(
            pure
          );
        if (isPriority && stanzaCollector.priority.length < 18) {
          if (!stanzaCollector.seen.has(pure.toLowerCase())) {
            stanzaCollector.seen.add(pure.toLowerCase());
            stanzaCollector.priority.push(pure);
          }
        } else if (stanzaCollector.fallback.length < 12) {
          if (!stanzaCollector.seen.has(pure.toLowerCase())) {
            stanzaCollector.seen.add(pure.toLowerCase());
            stanzaCollector.fallback.push(pure);
          }
        }
      }
      continue;
    }
    if (!line || line.startsWith('#')) continue;
    const cols = line.split('\t');
    if (cols.length < 4) continue;
    // Skip Multiword Token (MWT) range rows like `2-4`
    if (cols[0].includes('-') || cols[0].includes('.')) continue;

    let lemma = cols[2] || '';
    const upos = cols[3] || '';
    if (!lemma || lemma === '_') continue;
    if (lemma.includes('\uFFB1') || lemma.includes('\uFFDE')) {
      corruptFixed++;
      lemma = lemma.replace(/\uFFB1/g, 'ḷ').replace(/\uFFDE/g, 'ṝ');
    }
    const stemKey = normalizeStemKey(lemma);
    if (!stemKey) continue;
    tokenCount++;

    let rec = lemmaMap.get(stemKey);
    if (!rec) {
      rec = { freq: 0, uposCounts: {}, texts: new Set() };
      lemmaMap.set(stemKey, rec);
    }
    rec.freq++;
    if (upos && upos !== '_') {
      rec.uposCounts[upos] = (rec.uposCounts[upos] || 0) + 1;
    }
    if (rec.texts.size < 4) rec.texts.add(folderName);
  }

  return { tokenCount, corruptFixed };
}

export async function fetchDb20SanskritLexicons() {
  console.log('[DB20] Starting Cologne BHS + MW + Hamburg ITLR + DCS Buddhist CoNLL-U ingestion...');

  // 1. Download & parse Cologne BHS
  const { text: bhsText } = await fetchTextCached(BHS_URL, path.join(CACHE_DIR, 'bhs.txt'), {
    headers: CHROME_HEADERS,
    timeoutMs: 60000,
    retries: 3,
  });
  const bhs = parseBhsText(bhsText);
  console.log(
    `[DB20] Cologne BHS: ${bhs.rawEntryCount} raw <L> -> ${bhs.byStem.size} unique stems, ${bhs.bhsEsotericEntries.length} curated esoteric dossiers`
  );

  // 2. Download & parse Cologne MW
  const { text: mwText } = await fetchTextCached(MW_URL, path.join(CACHE_DIR, 'mw.txt'), {
    headers: CHROME_HEADERS,
    timeoutMs: 120000,
    retries: 3,
  });
  const mw = parseMwText(mwText);
  console.log(
    `[DB20] Cologne MW: ${mw.totalL} total <L> -> ${mw.byStem.size} merged Buddhist/Tantric unique stems, ${mw.mwBuddhistEntries.length} curated dossiers`
  );

  // 3. Download & parse Hamburg ITLR
  const { text: itlrText } = await fetchTextCached(
    ITLR_URL,
    path.join(CACHE_DIR, 'itlr_20230509.json'),
    { headers: CHROME_HEADERS, timeoutMs: 45000, retries: 3 }
  );
  const itlr = parseItlrJson(itlrText);
  console.log(
    `[DB20] Hamburg ITLR: ${itlr.rawCount} raw entries -> ${itlr.byStem.size} Skt stems (+ ${itlr.itlrNoSkt.length} no-Skt entries), ${itlr.itlrBuddhistEntries.length} curated dossiers`
  );

  // 4. Enumerate & fetch all 13 DCS Buddhist CoNLL-U folders
  const ghHeaders = {
    ...CHROME_HEADERS,
    Accept: 'application/vnd.github+json',
    ...getOptionalGithubAuthHeader(),
  };

  const dcsLemmaMap = new Map();
  const dcsBuddhistStanzas = [];
  let totalDcsFiles = 0;
  let totalDcsTokens = 0;
  let totalDcsCorruptFixed = 0;

  for (const spec of DCS_BUDDHIST_FOLDERS) {
    const dirSlug = slugifyAscii(spec.folder, 40);
    const listCache = path.join(CACHE_DIR, 'dcs_lists', `${dirSlug}.json`);
    const listUrl = `${DCS_API_BASE}${encodeURIComponent(spec.folder)}`;
    const { text: listJson } = await fetchTextCached(listUrl, listCache, {
      headers: ghHeaders,
      timeoutMs: 30000,
      retries: 3,
    });
    const entries = JSON.parse(listJson);
    const conlluFiles = Array.isArray(entries)
      ? entries.filter((f) => f.name && f.name.endsWith('.conllu')).map((f) => f.name).sort()
      : [];

    const stanzaCollector = { priority: [], fallback: [], seen: new Set() };

    await runPool(conlluFiles, 6, async (fileName) => {
      const rawUrl = `${DCS_RAW_BASE}${encodeURIComponent(spec.folder)}/${encodeURIComponent(fileName)}`;
      const fileCache = path.join(CACHE_DIR, 'dcs_files', dirSlug, fileName);
      const { text: conllu } = await fetchTextCached(rawUrl, fileCache, {
        headers: CHROME_HEADERS,
        timeoutMs: 35000,
        retries: 3,
      });
      const stats = parseDcsConlluText(conllu, spec.folder, dcsLemmaMap, stanzaCollector);
      totalDcsTokens += stats.tokenCount;
      totalDcsCorruptFixed += stats.corruptFixed;
    });

    totalDcsFiles += conlluFiles.length;
    const versesIast = [...stanzaCollector.priority];
    for (const f of stanzaCollector.fallback) {
      if (versesIast.length >= 12) break;
      versesIast.push(f);
    }

    dcsBuddhistStanzas.push({
      id: `db20-dcs-${dirSlug}`,
      folder: spec.folder,
      titleZh: spec.titleZh,
      titleEn: spec.titleEn,
      filesCount: conlluFiles.length,
      coverageNote: spec.coverageNote,
      githubDirUrl: `https://github.com/OliverHellwig/sanskrit/tree/master/dcs/data/conllu/files/${encodeURIComponent(
        spec.folder
      )}`,
      dcsPortalUrl: 'https://www.sanskrit-linguistics.org/dcs/',
      versesIast,
    });
    console.log(
      `[DB20] DCS ${spec.folder}: ${conlluFiles.length} files -> ${versesIast.length} verified Sanskrit stanzas`
    );
  }

  console.log(
    `[DB20] DCS totals: ${totalDcsFiles} files, ${totalDcsTokens} tokens, ${dcsLemmaMap.size} unique Buddhist lemmas, ${totalDcsCorruptFixed} U+FFB1/U+FFDE corruptions fixed`
  );

  // 5. Build unified pre-normalized lowercase-IAST `stems` map for `db20_lexicon_enrichment.json`
  const stems = {};

  const ensureStem = (k) => {
    if (!stems[k]) {
      stems[k] = { en: '', srcs: [] };
    }
    return stems[k];
  };

  // Layer A: Cologne BHS (all 17,777 unique stems)
  for (const [k, rec] of bhs.byStem.entries()) {
    const s = ensureStem(k);
    s.slp1 = rec.slp1;
    if (rec.en) s.en = rec.en;
    if (rec.pos) s.pos = rec.pos;
    if (rec.tib.length > 0) s.tib = rec.tib.slice(0, 4);
    if (rec.ls.length > 0) s.ls = rec.ls.slice(0, 4);
    if (!s.srcs.includes('bhs')) s.srcs.push('bhs');
  }

  // Layer B: Cologne MW Buddhist/Tantric (preserve Tantric MW sense even when BHS has a general/palmistry gloss!)
  const CORE_TANTRIC_PREPEND_MW = new Set([
    'bīja',
    'mantra',
    'sādhana',
    'maṇḍala',
    'mudrā',
    'dhāraṇī',
  ]);
  for (const [k, rec] of mw.byStem.entries()) {
    const s = ensureStem(k);
    if (!s.slp1) s.slp1 = rec.slp1;
    if (!s.en && rec.en) {
      s.en = rec.en;
    } else if (s.en && rec.en && !s.en.toLowerCase().includes(rec.en.slice(0, 20).toLowerCase())) {
      if (CORE_TANTRIC_PREPEND_MW.has(k) || rec.isTantricPriority) {
        // Put Tantric MW sense alongside BHS sense cleanly within 180 chars
        s.en = truncateCleanBoundary(
          CORE_TANTRIC_PREPEND_MW.has(k) ? `${rec.en}; ${s.en}` : `${s.en}; ${rec.en}`,
          180
        );
      } else if (s.en.length < 75) {
        s.en = truncateCleanBoundary(`${s.en}; ${rec.en}`, 150);
      }
    }
    if (!s.pos && rec.pos) s.pos = rec.pos;
    if (!s.ls && rec.ls.length > 0) s.ls = rec.ls.slice(0, 3);
    if (!s.srcs.includes('mw')) s.srcs.push('mw');
  }

  // Layer C: Hamburg ITLR (all 3,674 Skt stems with Tibetan `bod` & `itlrHwid`)
  for (const [k, rec] of itlr.byStem.entries()) {
    const s = ensureStem(k);
    if (rec.eng.length > 0) {
      const itlrEn = truncateCleanBoundary(rec.eng.join('; '), 120);
      if (!s.en) s.en = itlrEn;
    } else if (!s.en && rec.en) {
      s.en = rec.en;
    }
    if (rec.bod.length > 0) {
      const mergedTib = new Set(s.tib || []);
      for (const b of rec.bod.slice(0, 4)) mergedTib.add(b);
      s.tib = Array.from(mergedTib).slice(0, 5);
    }
    if (rec.hwid) s.itlrHwid = rec.hwid;
    if (!s.srcs.includes('itlr')) s.srcs.push('itlr');
  }

  // Layer D: DCS Buddhist lemmas (`lemma`, `upos`, `freq`)
  for (const [k, rec] of dcsLemmaMap.entries()) {
    const s = ensureStem(k);
    // Pick top UPOS tag
    const topPos = Object.entries(rec.uposCounts).sort((a, b) => b[1] - a[1])[0]?.[0];
    if (!s.pos && topPos) s.pos = topPos;
    s.dcsFreq = rec.freq;
    if (!s.srcs.includes('dcs')) s.srcs.push('dcs');
  }

  // Final sweep on `stems` to guarantee zero `; ;`, zero `@`, zero leading punctuation (incl. `)`),
  // zero unbalanced trailing `(`/ `[`, and zero blank `zh`
  for (const s of Object.values(stems)) {
    if (s.en) {
      s.en = stripUnbalancedTrailingOpeners(
        s.en
          .replace(/@/g, '')
          .replace(/:\s*;/g, ';')
          .replace(/:\s*\.(?=\s|$)/g, '')
          .replace(/;\s*(?:;\s*)+/g, '; ')
          .replace(/^[\s,;:.)\]}\-–—]+/, '')
          .replace(/[,;:\s—–\-]+$/, '')
          .trim()
      )
        .replace(/[,;:\s—–\-]+$/, '')
        .trim();
    }
    if ('zh' in s && !s.zh) delete s.zh;
  }

  const totalUniqueStems = Object.keys(stems).length;

  const enrichmentPayload = {
    schemaVersion: '1.0.0',
    generatedAtUtc: PROBE_DATE_UTC,
    description:
      'Unified pre-normalized lowercase-IAST Buddhist Sanskrit lexical enrichment merging Cologne CDSL (BHS + MW Buddhist/Tantric), Hamburg ITLR (Skt-Tib-En with hwid), and DCS Buddhist CoNLL-U lemmas for M6 scripts/build_sanskrit_lexicon.py.',
    sources: {
      cologne_bhs: {
        endpoint: BHS_URL,
        license: 'CC-BY-SA-4.0',
        rawEntryCount: bhs.rawEntryCount,
        emittedStemCount: bhs.byStem.size,
      },
      cologne_mw_buddhist: {
        endpoint: MW_URL,
        license: 'CC-BY-SA-4.0',
        totalRawLCount: mw.totalL,
        matchedRawSenseCount: mw.matchedRawSenses,
        emittedStemCount: mw.byStem.size,
      },
      hamburg_itlr: {
        endpoint: ITLR_URL,
        livePortal: 'https://www.itlr.net/',
        license: 'Academic Open Reference (Hamburg University / Dr. Orna Almogi & Prof. Kiyonori Nagasaki)',
        rawEntryCount: itlr.rawCount,
        emittedStemCount: itlr.byStem.size,
        noSktEntryCount: itlr.itlrNoSkt.length,
      },
      dcs_buddhist: {
        endpoint: 'https://github.com/OliverHellwig/sanskrit/tree/master/dcs/data/conllu/files',
        license: 'CC-BY-4.0',
        foldersCount: DCS_BUDDHIST_FOLDERS.length,
        conlluFileCount: totalDcsFiles,
        totalTokens: totalDcsTokens,
        corruptCodepointsFixed: totalDcsCorruptFixed,
        emittedStemCount: dcsLemmaMap.size,
      },
    },
    counts: {
      bhsRaw: bhs.rawEntryCount,
      bhsStems: bhs.byStem.size,
      mwTotalL: mw.totalL,
      mwStems: mw.byStem.size,
      itlrRaw: itlr.rawCount,
      itlrStems: itlr.byStem.size,
      itlrNoSkt: itlr.itlrNoSkt.length,
      dcsFiles: totalDcsFiles,
      dcsLemmas: dcsLemmaMap.size,
      totalUniqueStems,
    },
    stems,
    itlrNoSkt: itlr.itlrNoSkt,
  };

  const mainPayload = {
    databaseId: 'db20_sanskrit_lexicons',
    generatedAtUtc: PROBE_DATE_UTC,
    stats: enrichmentPayload.counts,
    sourceCoverageManifest: [
      {
        subSource: 'Cologne CDSL — Edgerton Buddhist Hybrid Sanskrit Dictionary (bhs.txt, CC-BY-SA-4.0)',
        status: 'ingested',
        endpoint: BHS_URL,
        probeDateUtc: PROBE_DATE_UTC,
        recordCount: bhs.rawEntryCount,
        notes: `All ${bhs.rawEntryCount} <L> entries (${bhs.byStem.size} unique IAST stems) merged into db20_lexicon_enrichment.json + ${bhs.bhsEsotericEntries.length} curated esoteric/dhāraṇī lexical dossiers projected into db20_sanskrit_lexicons.json (with <tib> & <ls> citations).`,
      },
      {
        subSource: 'Cologne CDSL — Monier-Williams Sanskrit-English Dictionary (mw.txt, Buddhist/Tantric subset)',
        status: 'ingested',
        endpoint: MW_URL,
        probeDateUtc: PROBE_DATE_UTC,
        recordCount: mw.byStem.size,
        notes: `Grouped all ${mw.totalL} <L> senses by <k1> prioritizing Buddhist/Tantric senses (never first-<L>-wins), extracting ${mw.byStem.size} merged Buddhist/Tantric unique stems into db20_lexicon_enrichment.json + ${mw.mwBuddhistEntries.length} curated dossiers. Stripped <srs/> and mapped L->l, |->lh, ~->ṃ (zero ḻ).`,
      },
      {
        subSource: 'Hamburg ITLR — Indo-Tibetan Lexical Resource (itlr_20230509.json)',
        status: 'ingested',
        endpoint: ITLR_URL,
        probeDateUtc: PROBE_DATE_UTC,
        recordCount: itlr.rawCount,
        notes: `All ${itlr.rawCount} entries (${itlr.byStem.size} Sanskrit stems + ${itlr.itlrNoSkt.length} Tibetan-only entries) ingested with deduplicated Tibetan 'bod' equivalents and live https://www.itlr.net/hwid:<id> permalinks; ${itlr.itlrBuddhistEntries.length} curated Buddhist/esoteric dossiers projected.`,
      },
      {
        subSource: 'DCS — Digital Corpus of Sanskrit (13 Buddhist CoNLL-U Folders, CC-BY-4.0)',
        status: 'ingested',
        endpoint: 'https://github.com/OliverHellwig/sanskrit/tree/master/dcs/data/conllu/files',
        probeDateUtc: PROBE_DATE_UTC,
        recordCount: totalDcsFiles,
        notes: `All ${totalDcsFiles} CoNLL-U files (${dcsLemmaMap.size} Buddhist lemmas, ${totalDcsCorruptFixed} U+FFB1->ḷ/U+FFDE->ṝ corruptions fixed) + ${dcsBuddhistStanzas.length} Buddhist stanza collections. Transparent chapter cutoffs: Saddharmapuṇḍarīka Ch.1–18/27 (missing Ch.21/26 Dhāraṇīparivarta), Laṅkāvatāra Ch.1–2/10 (missing Ch.9 Dhāraṇīparivarta), Divyāvadāna Ch.1–20/38 (missing Ch.33 Śārdūlakarṇāvadāna), Śikṣāsamuccaya Ch.1/19.`,
      },
    ],
    dcsBuddhistStanzas,
    bhsEsotericEntries: bhs.bhsEsotericEntries,
    mwBuddhistEntries: mw.mwBuddhistEntries,
    itlrBuddhistEntries: itlr.itlrBuddhistEntries,
  };

  return { mainPayload, enrichmentPayload };
}
