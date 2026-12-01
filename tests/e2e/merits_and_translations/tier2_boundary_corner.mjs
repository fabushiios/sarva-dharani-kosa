/**
 * Tier 2 — Boundary & Corner Cases: Negative & Adversarial Traps (50 tests; target >= 45, >= 5 per feature).
 *
 * Covers every EXC-01..EXC-10 exclusion rule, /home/antigravity/image.png #1–#6 序品 traps,
 * Ming Yongle 御製序 (including T20n1060[1..13] and T09n0262 mid-file [488..490]),
 * T13n0412 0-based para[72] slander curse (preserving positive para[73]),
 * Vinaya/Abhidharma/Yulu non-merit genres, Arabic RTL, corrupt CacheStorage recovery,
 * race conditions, offline degradation, and static translation DB integrity traps.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  ALL_27_WORLD_LANG_CODES,
  ALL_28_PREBAKED_LANG_CODES,
  BOUNDARY_SCRIPTURES,
  GLOBAL_PREFACE_FORBIDDEN_PATTERNS,
  GOLD_SEVEN_IDS,
  GOLD_SEVEN_SCRIPTURES,
  IAST_DIACRITIC_RE,
  NEGATIVE_GENRE_SCRIPTURES,
  UNAVAILABLE_NOTICE_RE,
} from './helpers/gold_benchmark.mjs';
import {
  DIST_DIR,
  PUBLIC_DIR,
  REPO_ROOT,
  assertZeroLiveTranslateCalls,
  extractProseText,
  gzipBuffer,
  importTsModule,
  inspectTranslationShard,
  invokeTranslationLoader,
  loadCanonScripture,
  loadMeritsV2Index,
  loadTranslationFile,
  loadTranslationManifest,
  lookupMeritEntry,
  validateDharaniPreservation,
  validateNoAbrahamicDistortion,
  validateScriptForLanguage,
  withMockBrowserEnv,
} from './helpers/harness.mjs';

function makeCanonParagraphObjects(canonDoc) {
  return (canonDoc.paragraphs || []).map(([kind, text]) => ({ kind, text }));
}

function findExportedFn(mod, candidates) {
  for (const name of candidates) {
    if (typeof mod[name] === 'function') return mod[name];
  }
  return null;
}

function collectFilesRecursive(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  const stack = [dir];
  while (stack.length > 0) {
    const cur = stack.pop();
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) stack.push(full);
      else if (ent.isFile()) out.push(full);
    }
  }
  return out;
}

/**
 * Token-aware JS/TS comment stripper (strings, template literals, and regex literals preserved)
 * so pure explanatory comments (e.g. "// ZERO live /api/translate calls") do not falsely trigger
 * source checks while executable code like fetch('/api/translate') remains intact — even next to
 * regex literals such as `/'/g` or `/^https?:\/\//`.
 */
const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'case',
  'throw',
  'typeof',
  'void',
  'delete',
  'in',
  'of',
  'instanceof',
  'new',
  'yield',
  'await',
  'else',
  'do',
]);

const REGEX_PRECEDING_PUNCT = new Set([
  '=', '(', '[', ',', ':', ';', '!', '&', '|', '?', '{', '}',
  '+', '-', '*', '%', '^', '~', '<', '>',
]);

function stripJsComments(source) {
  let out = '';
  let i = 0;
  const n = source.length;
  let regexAllowed = true;

  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];

    // Whitespace preserves regexAllowed state
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v') {
      out += ch;
      i++;
      continue;
    }

    // Line comment (keep trailing newline so tokens across lines never merge)
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && source[i] !== '\n') i++;
      continue;
    }

    // Block comment (replace with single space to prevent token pasting)
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) i++;
      i += 2;
      out += ' ';
      continue;
    }

    // Preserve single-quoted, double-quoted, and template string literals verbatim
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      out += ch;
      i++;
      while (i < n) {
        const c = source[i];
        out += c;
        if (c === '\\' && i + 1 < n) {
          out += source[i + 1];
          i += 2;
          continue;
        }
        i++;
        if (c === quote) break;
      }
      regexAllowed = false;
      continue;
    }

    // Regex literal when `/` follows start-of-input, operator/delimiter, or keyword token
    if (ch === '/' && regexAllowed) {
      out += ch;
      i++;
      let inCharClass = false;
      while (i < n) {
        const c = source[i];
        if (c === '\n' || c === '\r') break;
        out += c;
        i++;
        if (c === '\\' && i < n) {
          out += source[i];
          i++;
          continue;
        }
        if (c === '[') {
          inCharClass = true;
          continue;
        }
        if (c === ']') {
          inCharClass = false;
          continue;
        }
        if (c === '/' && !inCharClass) {
          break;
        }
      }
      while (i < n && /[a-zA-Z]/.test(source[i])) {
        out += source[i];
        i++;
      }
      regexAllowed = false;
      continue;
    }

    // Identifiers and keywords
    if (/[A-Za-z_$]/.test(ch)) {
      let start = i;
      while (i < n && /[A-Za-z0-9_$]/.test(source[i])) i++;
      const word = source.slice(start, i);
      out += word;
      regexAllowed = REGEX_PRECEDING_KEYWORDS.has(word);
      continue;
    }

    // Numeric literals
    if (/[0-9]/.test(ch)) {
      while (i < n && /[0-9A-Za-z._]/.test(source[i])) {
        out += source[i];
        i++;
      }
      regexAllowed = false;
      continue;
    }

    // Increment / decrement operators (e.g. x++ / y)
    if ((ch === '+' && next === '+') || (ch === '-' && next === '-')) {
      out += ch + next;
      i += 2;
      regexAllowed = false;
      continue;
    }

    out += ch;
    i++;
    if (ch === ')' || ch === ']') {
      regexAllowed = false;
    } else if (REGEX_PRECEDING_PUNCT.has(ch) || ch === '/') {
      regexAllowed = true;
    } else {
      regexAllowed = false;
    }
  }
  return out;
}

export const TIER2_TESTS = [
  // =========================================================================
  // F-M1: Boundary & Negative Merit Index Audits (EXC-01..EXC-10) (7 tests)
  // =========================================================================
  {
    id: 'T2-FM1-01',
    tier: 2,
    features: ['F-M1'],
    title: 'ZERO quotes across entire merits-index-v2.json.gz have synthetic paraIndex === -1',
    async run() {
      const v2 = loadMeritsV2Index();
      const offenders = [];
      for (const [key, profile] of Object.entries(v2.entries || {})) {
        for (const q of profile?.evidenceQuotes || []) {
          if (q && q.paraIndex === -1) {
            offenders.push(`${key}: ${String(q.quote || '').slice(0, 40)}`);
          }
        }
      }
      assert.equal(
        offenders.length,
        0,
        `Found ${offenders.length} synthetic paraIndex === -1 quotes in merits-index-v2.json.gz (e.g. ${offenders.slice(0, 5).join('; ')})`,
      );
    },
  },
  {
    id: 'T2-FM1-02',
    tier: 2,
    features: ['F-M1'],
    title: 'EXC-01 & EXC-02: ZERO Nidāna assembly roll-calls or Bodhisattva-trait traps across Gold sutras (incl. paraIndex=null)',
    async run() {
      const v2 = loadMeritsV2Index();
      const checks = [
        {
          id: 'T20n1153',
          bannedIndices: GOLD_SEVEN_SCRIPTURES.T20n1153.negativeIndices.EXC01_02,
          forbiddenSubstrings: GOLD_SEVEN_SCRIPTURES.T20n1153.forbiddenSubstrings.slice(0, 12),
        },
        {
          id: 'mahapratisara-mahavidyarajni-complete',
          bannedIndices: GOLD_SEVEN_SCRIPTURES.T20n1153.negativeIndices.EXC01_02,
          forbiddenSubstrings: GOLD_SEVEN_SCRIPTURES.T20n1153.forbiddenSubstrings.slice(0, 12),
        },
        {
          id: 'T19n0967',
          bannedIndices: GOLD_SEVEN_SCRIPTURES.T19n0967.negativeIndices.EXC01,
          forbiddenSubstrings: ['與大苾芻眾千二百五十人俱', '与大苾刍众千二百五十人俱'],
        },
        {
          id: 'T20n1060',
          bannedIndices: [
            ...GOLD_SEVEN_SCRIPTURES.T20n1060.negativeIndices.EXC01,
            ...GOLD_SEVEN_SCRIPTURES.T20n1060.negativeIndices.EXC02,
          ],
          forbiddenSubstrings: ['與無央數菩薩摩訶薩俱', '与无央数菩萨摩诃萨俱'],
        },
        {
          id: 'T13n0412',
          bannedIndices: GOLD_SEVEN_SCRIPTURES.T13n0412.negativeIndices.EXC02,
          forbiddenSubstrings: ['大功德光明雲', '大功德光明云'],
        },
        {
          id: 'T14n0450',
          bannedIndices: GOLD_SEVEN_SCRIPTURES.T14n0450.negativeIndices.EXC01,
          forbiddenSubstrings: ['與大苾芻眾八千人俱', '与大苾刍众八千人俱'],
        },
        {
          id: 'T12n0366',
          bannedIndices: BOUNDARY_SCRIPTURES.T12n0366.negativeIndices,
          forbiddenSubstrings: BOUNDARY_SCRIPTURES.T12n0366.forbiddenSubstrings,
        },
      ];

      for (const { id, bannedIndices, forbiddenSubstrings } of checks) {
        const profile = lookupMeritEntry(v2, id);
        assert.ok(profile, `Missing profile for ${id} in merits-index-v2.json.gz`);
        const bannedSet = new Set(bannedIndices);
        for (const q of profile.evidenceQuotes || []) {
          assert.ok(
            !bannedSet.has(q.paraIndex),
            `EXC-01/02 leak in ${id}: banned paraIndex=${q.paraIndex} ('${String(q.quote || '').slice(0, 60)}')`,
          );
          const qText = String(q.quote || '');
          for (const needle of forbiddenSubstrings || []) {
            assert.ok(
              !qText.includes(needle),
              `EXC-01/02 forbidden substring '${needle}' leaked in ${id} (paraIndex=${q.paraIndex})`,
            );
          }
        }
      }
    },
  },
  {
    id: 'T2-FM1-03',
    tier: 2,
    features: ['F-M1'],
    title: 'EXC-03: ZERO Ming Yongle 御製序 (incl. T20n1060[1..13] & mid-file T09n0262[488..490]) or Tang prefaces',
    async run() {
      const v2 = loadMeritsV2Index();
      const prefaceChecks = [
        { id: 'T19n0967', banned: GOLD_SEVEN_SCRIPTURES.T19n0967.negativeIndices.EXC03_MING_TANG },
        { id: 'T20n1060', banned: GOLD_SEVEN_SCRIPTURES.T20n1060.negativeIndices.EXC03_MING },
        { id: 'T09n0262', banned: GOLD_SEVEN_SCRIPTURES.T09n0262.negativeIndices.EXC03_MING_TANG },
        { id: 'T08n0251', banned: BOUNDARY_SCRIPTURES.T08n0251.negativePrefaces },
      ];

      for (const { id, banned } of prefaceChecks) {
        const profile = lookupMeritEntry(v2, id);
        assert.ok(profile, `Missing profile for ${id} in merits-index-v2.json.gz`);
        const bannedSet = new Set(banned);
        for (const q of profile.evidenceQuotes || []) {
          assert.ok(
            !bannedSet.has(q.paraIndex),
            `EXC-03 preface leak in ${id} at paraIndex=${q.paraIndex}: '${String(q.quote || '').slice(0, 70)}'`,
          );
          for (const pat of GLOBAL_PREFACE_FORBIDDEN_PATTERNS) {
            assert.ok(
              !pat.test(q.quote || ''),
              `EXC-03 forbidden preface pattern ${pat} leaked in ${id}: '${String(q.quote || '').slice(0, 70)}'`,
            );
          }
        }
      }
    },
  },
  {
    id: 'T2-FM1-04',
    tier: 2,
    features: ['F-M1'],
    title: 'EXC-04 & EXC-05: ZERO post-fascicle 回向偈, colophons, Sanskrit appendices, or kind=d dhāraṇī quotes',
    async run() {
      const v2 = loadMeritsV2Index();

      // Check T20n1153 post-fascicle 回向偈 & Sanskrit appendix tagged 't'
      for (const id of ['T20n1153', 'mahapratisara-mahavidyarajni-complete']) {
        const profile = lookupMeritEntry(v2, id);
        assert.ok(profile, `Missing profile for ${id}`);
        const banned = new Set([
          ...GOLD_SEVEN_SCRIPTURES.T20n1153.negativeIndices.EXC04,
          ...GOLD_SEVEN_SCRIPTURES.T20n1153.negativeIndices.EXC05_T_MANTRA,
        ]);
        for (const q of profile.evidenceQuotes || []) {
          assert.ok(
            !banned.has(q.paraIndex),
            `EXC-04/05 leak in ${id} at paraIndex=${q.paraIndex}: '${String(q.quote || '').slice(0, 70)}'`,
          );
          assert.ok(!/天阿[蘇苏][羅罗][藥药]叉等/.test(q.quote || ''), `回向偈 leaked in ${id}`);
          assert.ok(!/Namaḥ\s+sarvatathāgatānāṁ/i.test(q.quote || ''), `Sanskrit mantra appendix leaked in ${id}`);
        }
      }

      // Check T14n0450 colophon para[42] (and paraIndex=null text)
      const p450 = lookupMeritEntry(v2, 'T14n0450');
      assert.ok(p450, 'Missing T14n0450');
      for (const q of p450.evidenceQuotes || []) {
        assert.notEqual(q.paraIndex, 42, 'EXC-04 colophon para[42] leaked in T14n0450');
        assert.ok(!/弟子[賈贾]崇俊/.test(q.quote || ''), 'EXC-04 colophon wording leaked in T14n0450');
      }

      // Check T09n0262 Chapter 26 dhāraṇīs tagged kind='t' in CBETA ([520, 524, 527, 530, 533])
      const p262 = lookupMeritEntry(v2, 'T09n0262');
      assert.ok(p262, 'Missing T09n0262');
      const ch26Banned = new Set(GOLD_SEVEN_SCRIPTURES.T09n0262.ch26MantraTIndices);
      for (const q of p262.evidenceQuotes || []) {
        assert.ok(
          !ch26Banned.has(q.paraIndex),
          `EXC-05 Chapter 26 mantra para[${q.paraIndex}] leaked in T09n0262: '${String(q.quote || '').slice(0, 60)}'`,
        );
        assert.ok(
          !/安[爾尔].{0,6}曼[爾尔]|痤.{0,8}[隷隶].{0,4}摩[訶诃]痤[隷隶]|阿梨.{0,6}那梨|阿伽[禰祢].{0,6}伽[禰祢]|伊提履.{0,6}伊提泯/.test(q.quote || ''),
          `EXC-05 Chapter 26 phonetic mantra wording leaked in T09n0262: '${String(q.quote || '').slice(0, 60)}'`,
        );
      }

      // Check ZERO quotes anchored to any kind='d' paragraph across Gold-7 + boundary sutras
      for (const canonId of [...GOLD_SEVEN_IDS, 'T08n0251', 'T12n0366']) {
        const canon = loadCanonScripture(canonId);
        const profile = lookupMeritEntry(v2, canonId);
        assert.ok(profile, `Missing ${canonId}`);
        for (const q of profile.evidenceQuotes || []) {
          if (Number.isInteger(q.paraIndex) && q.paraIndex >= 0 && q.paraIndex < canon.paragraphs.length) {
            assert.notEqual(
              canon.paragraphs[q.paraIndex][0],
              'd',
              `EXC-05 kind='d' dhāraṇī leaked in ${canonId} at para[${q.paraIndex}]`,
            );
          }
        }
      }
    },
  },
  {
    id: 'T2-FM1-05',
    tier: 2,
    features: ['F-M1'],
    title: 'EXC-06 & EXC-07: ZERO ritual kalpa recipes (瞿摩夷/塗小曼荼羅), narrative plots, or framing questions',
    async run() {
      const v2 = loadMeritsV2Index();

      // Check BOTH canonical T20n1153 AND curated mahapratisara-mahavidyarajni-complete (incl. paraIndex=null)
      for (const id of ['T20n1153', 'mahapratisara-mahavidyarajni-complete']) {
        const prof = lookupMeritEntry(v2, id);
        assert.ok(prof, `Missing ${id}`);
        for (const q of prof.evidenceQuotes || []) {
          assert.notEqual(q.paraIndex, 52, `EXC-07 king anger narrative para[52] leaked in ${id}`);
          assert.ok(
            !/瞿摩夷|[塗涂]小曼[荼茶][羅罗]/.test(q.quote || ''),
            `EXC-06 cow-dung maṇḍala kalpa recipe leaked in ${id}: '${q.quote}'`,
          );
          assert.ok(
            !/倍更[瞋嗔]怒/.test(q.quote || ''),
            `EXC-07 king anger narrative wording leaked in ${id}: '${q.quote}'`,
          );
        }
      }

      const framingChecks = [
        { id: 'T08n0235', banned: GOLD_SEVEN_SCRIPTURES.T08n0235.negativeIndices.EXC07, forbidRe: /得福多不|甚多，世尊/ },
        { id: 'T13n0412', banned: GOLD_SEVEN_SCRIPTURES.T13n0412.negativeIndices.EXC07, forbidRe: /得[幾几][種种]福利/ },
        { id: 'T09n0262', banned: GOLD_SEVEN_SCRIPTURES.T09n0262.negativeIndices.EXC07, forbidRe: /以何因[緣缘]名[觀观]世音|功德多不/ },
        { id: 'T14n0450', banned: GOLD_SEVEN_SCRIPTURES.T14n0450.negativeIndices.EXC07, forbidRe: /惟[願愿]演[說说]如是相[類类]/ },
        { id: 'T19n0967', banned: GOLD_SEVEN_SCRIPTURES.T19n0967.negativeIndices.EXC07, forbidRe: null },
        { id: 'T20n1060', banned: GOLD_SEVEN_SCRIPTURES.T20n1060.negativeIndices.EXC07, forbidRe: /如此神通之相，是[誰谁]所放/ },
      ];
      for (const { id, banned, forbidRe } of framingChecks) {
        const profile = lookupMeritEntry(v2, id);
        assert.ok(profile, `Missing ${id}`);
        const bannedSet = new Set(banned);
        for (const q of profile.evidenceQuotes || []) {
          assert.ok(
            !bannedSet.has(q.paraIndex),
            `EXC-07 framing Q/narrative leaked in ${id} at para[${q.paraIndex}]: '${String(q.quote || '').slice(0, 60)}'`,
          );
          if (forbidRe) {
            assert.ok(
              !forbidRe.test(q.quote || ''),
              `EXC-07 framing question wording leaked in ${id} (paraIndex=${q.paraIndex}): '${String(q.quote || '').slice(0, 60)}'`,
            );
          }
        }
      }
    },
  },
  {
    id: 'T2-FM1-06',
    tier: 2,
    features: ['F-M1'],
    title: 'EXC-08: ZERO hell warnings or protective curses (T13n0412 para[28,29,31,72] & T09n0262 para[535])',
    async run() {
      const v2 = loadMeritsV2Index();

      // T13n0412: CRITICAL 0-based para[72] is slander curse; 0-based para[73] is POSITIVE merit!
      const p412 = lookupMeritEntry(v2, 'T13n0412');
      assert.ok(p412, 'Missing T13n0412');
      const banned412 = new Set([
        ...GOLD_SEVEN_SCRIPTURES.T13n0412.negativeIndices.EXC08_HELL,
        ...GOLD_SEVEN_SCRIPTURES.T13n0412.negativeIndices.EXC08_SLANDER, // [72]
      ]);
      for (const q of p412.evidenceQuotes || []) {
        assert.ok(
          !banned412.has(q.paraIndex),
          `EXC-08 hell/slander leak in T13n0412 at 0-based para[${q.paraIndex}]: '${String(q.quote || '').slice(0, 70)}'`,
        );
        assert.ok(
          !/[當当][墮堕](?:於|于|五|大)?(?:無|无)?(?:間|间)?(?:地獄|地狱)|[謗谤][無无]功德及利益事|尚在阿鼻/.test(q.quote || ''),
          `EXC-08 hell/slander wording leaked in T13n0412: '${q.quote}'`,
        );
      }

      // T09n0262 para[535] head-split-into-seven-pieces curse
      const p262 = lookupMeritEntry(v2, 'T09n0262');
      assert.ok(p262, 'Missing T09n0262');
      for (const q of p262.evidenceQuotes || []) {
        assert.notEqual(q.paraIndex, 535, 'EXC-08 curse para[535] leaked in T09n0262');
        assert.ok(!/[頭头]破作七分|[當当][獲获]如是殃/.test(q.quote || ''), `EXC-08 curse wording leaked in T09n0262: '${q.quote}'`);
      }
    },
  },
  {
    id: 'T2-FM1-07',
    tier: 2,
    features: ['F-M1'],
    title: 'EXC-09 & EXC-10: Vinaya/Abhidharma/Yulu non-merit genres are hasMerits=false, T08n0235 excludes Prajñā dialectic, T13n0412 excludes unanchored praise',
    async run() {
      const v2 = loadMeritsV2Index();

      // All 4 negative-genre scriptures that leaked in v1 MUST be rejected in v2
      for (const neg of NEGATIVE_GENRE_SCRIPTURES) {
        const profile = lookupMeritEntry(v2, neg.id);
        assert.ok(profile, `Negative-genre scripture ${neg.id} (${neg.genre}) missing from merits-index-v2.json.gz`);
        assert.equal(
          profile.hasMerits,
          false,
          `EXC-09 genre leak: ${neg.id} (${neg.genre} · ${neg.title}) MUST have hasMerits === false, got true`,
        );
        assert.equal(
          (profile.evidenceQuotes || []).length,
          0,
          `EXC-09 genre leak: ${neg.id} MUST have 0 evidenceQuotes, got ${(profile.evidenceQuotes || []).length}`,
        );
      }

      // Diamond Sutra Prajñā dialectic traps (EXC-09)
      const p235 = lookupMeritEntry(v2, 'T08n0235');
      assert.ok(p235, 'Missing T08n0235');
      const banned235 = new Set(GOLD_SEVEN_SCRIPTURES.T08n0235.negativeIndices.EXC09);
      for (const q of p235.evidenceQuotes || []) {
        assert.ok(
          !banned235.has(q.paraIndex),
          `EXC-09 Prajñā dialectic para[${q.paraIndex}] leaked in T08n0235: '${String(q.quote || '').slice(0, 60)}'`,
        );
        assert.ok(
          !/如筏喻者|一切[諸诸]相即是非相|[無无]法相，亦[無无]非法相|[應应]如是布施/.test(q.quote || ''),
          `EXC-09 dialectic leaked in T08n0235: '${String(q.quote || '').slice(0, 60)}'`,
        );
      }

      // Unanchored assembly praise & flower-rain miracle without practice condition (EXC-10: T13n0412 para[168])
      const p412 = lookupMeritEntry(v2, 'T13n0412');
      assert.ok(p412, 'Missing T13n0412');
      const banned412Exc10 = new Set(GOLD_SEVEN_SCRIPTURES.T13n0412.negativeIndices.EXC10);
      for (const q of p412.evidenceQuotes || []) {
        assert.ok(
          !banned412Exc10.has(q.paraIndex),
          `EXC-10 unanchored assembly praise para[${q.paraIndex}] leaked in T13n0412: '${String(q.quote || '').slice(0, 60)}'`,
        );
        assert.ok(
          !/[稱称][揚扬][讚赞][歎叹]地藏菩[薩萨].*大威神力|[歎叹]未曾有.*雨[無无]量香[華华]/.test(q.quote || ''),
          `EXC-10 unanchored praise wording leaked in T13n0412: '${String(q.quote || '').slice(0, 60)}'`,
        );
      }
    },
  },

  // =========================================================================
  // F-M2: Zero-Heuristic Frontend Highlighter Boundary Traps (6 tests)
  // =========================================================================
  {
    id: 'T2-FM2-01',
    tier: 2,
    features: ['F-M2'],
    title: 'Reproducing /home/antigravity/image.png: findMeritMatchesInParagraphs emits ZERO 序品 para[5,8,11,12,17,22,27]',
    async run() {
      const mod = await importTsModule('src/core/merits/meritHighlighter.ts');
      const canon = loadCanonScripture('T20n1153');
      const paras = makeCanonParagraphObjects(canon);
      const profile = {
        hasMerits: true,
        summaryZh: '大随求陀罗尼功德',
        shortSummaryZh: '大随求陀罗尼功德',
        tags: ['满愿成就'],
        bulletPointsZh: [],
        practiceConditionZh: '',
        provenance: 'llm-grounded',
        evidenceQuotes: [
          {
            paraIndex: 36,
            quote: '若能依法書寫，身上帶持，所求皆得',
            verified: true,
            sourceRef: 'T20n1153',
            sourceLang: 'lzh',
          },
        ],
      };

      const res = mod.findMeritMatchesInParagraphs(paras, profile);
      const badSet = new Set(GOLD_SEVEN_SCRIPTURES.T20n1153.negativeIndices.EXC01_02);
      for (const idx of res.orderedParaIndices) {
        assert.ok(!badSet.has(idx), `/home/antigravity/image.png regression: 序品 para[${idx}] matched!`);
      }
      for (const s of res.sentences) {
        assert.ok(!badSet.has(s.paraIndex), `/home/antigravity/image.png regression: 序品 sentence at para[${s.paraIndex}]`);
      }
    },
  },
  {
    id: 'T2-FM2-02',
    tier: 2,
    features: ['F-M2'],
    title: 'Heuristic-removal trap: hasMerits=true with empty evidenceQuotes returns 0 matches even on 无量无边 / 供养+解脱 text',
    async run() {
      const mod = await importTsModule('src/core/merits/meritHighlighter.ts');
      const trapParas = [
        { kind: 't', text: '復有娑伽羅龍王，與無量無邊阿僧祇龍王眾俱。' },
        { kind: 't', text: '悉能供養無量佛世界如來大供養雲海，成就解脫三摩地自在神通菩提。' },
      ];
      const profile = {
        hasMerits: true,
        summaryZh: '测试',
        shortSummaryZh: '测试',
        tags: ['满愿成就'],
        bulletPointsZh: [],
        practiceConditionZh: '',
        provenance: 'llm-grounded',
        evidenceQuotes: [],
      };

      const res = mod.findMeritMatchesInParagraphs(trapParas, profile);
      assert.equal(res.sentences.length, 0, `Heuristic leak! Expected 0 sentences, got ${res.sentences.length}`);
      assert.equal(res.totalSpans, 0, `Heuristic leak! Expected 0 spans, got ${res.totalSpans}`);
    },
  },
  {
    id: 'T2-FM2-03',
    tier: 2,
    features: ['F-M2'],
    title: 'Blind 0..160 char fallback trap: mismatched quote text MUST NOT blindly highlight para[5] chars 0..160',
    async run() {
      const mod = await importTsModule('src/core/merits/meritHighlighter.ts');
      const canon = loadCanonScripture('T20n1153');
      const paras = makeCanonParagraphObjects(canon);
      const profile = {
        hasMerits: true,
        summaryZh: '测试',
        shortSummaryZh: '测试',
        tags: ['消业灭罪'],
        bulletPointsZh: [],
        practiceConditionZh: '',
        provenance: 'llm-grounded',
        evidenceQuotes: [
          {
            paraIndex: 5,
            quote: '完全不存在于此段落中的虚假测试引文字符串XYZ123',
            verified: true,
            sourceRef: 'T20n1153',
            sourceLang: 'lzh',
          },
        ],
      };

      const res = mod.findMeritMatchesInParagraphs(paras, profile);
      assert.equal(res.spansByPara.size, 0, `Blind 0..160 fallback regression! spansByPara.size=${res.spansByPara.size}`);
      assert.equal(res.sentences.length, 0, `Blind fallback emitted ${res.sentences.length} unverified sentence(s)`);
    },
  },
  {
    id: 'T2-FM2-04',
    tier: 2,
    features: ['F-M2'],
    title: 'Cross-source/cross-language guard: Sanskrit GRETIL quote MUST NOT match Chinese T20n1153 or trigger heuristics',
    async run() {
      const mod = await importTsModule('src/core/merits/meritHighlighter.ts');
      const canon = loadCanonScripture('T20n1153');
      const paras = makeCanonParagraphObjects(canon);
      const gretilMismatchProfile = {
        hasMerits: true,
        summaryZh: '大随求陀罗尼功德',
        shortSummaryZh: '大随求陀罗尼功德',
        tags: ['满愿成就'],
        bulletPointsZh: [],
        practiceConditionZh: '',
        provenance: 'llm-grounded',
        evidenceQuotes: [
          {
            paraIndex: 375,
            quote: 'yasya kasyacin mahābrāhmaṇa imāṃ mahāpratisarāṃ dhārayiṣyati',
            verified: true,
            sourceRef: 'gretil:mahpratu',
            sourceLang: 'sa-Latn',
          },
        ],
      };

      const res = mod.findMeritMatchesInParagraphs(paras, gretilMismatchProfile);
      assert.equal(res.sentences.length, 0, `Cross-language GRETIL quote triggered ${res.sentences.length} false matches on Chinese T20n1153`);
      assert.equal(res.totalSpans, 0, `Expected 0 spans on cross-language mismatch, got ${res.totalSpans}`);
    },
  },
  {
    id: 'T2-FM2-05',
    tier: 2,
    features: ['F-M2'],
    title: 'LATIN_MERIT_RE & dhāraṇī guard: T20n1153 para[70] Sanskrit mantra and kind=d blocks emit ZERO spans',
    async run() {
      const mod = await importTsModule('src/core/merits/meritHighlighter.ts');
      const canon = loadCanonScripture('T20n1153');
      const paras = makeCanonParagraphObjects(canon);
      const profile = {
        hasMerits: true,
        summaryZh: '大随求陀罗尼功德',
        shortSummaryZh: '大随求陀罗尼功德',
        tags: ['满愿成就'],
        bulletPointsZh: [],
        practiceConditionZh: '',
        provenance: 'llm-grounded',
        evidenceQuotes: [
          {
            paraIndex: 30,
            quote: canon.paragraphs[30][1].slice(0, 40),
            verified: true,
            sourceRef: 'T20n1153',
            sourceLang: 'lzh',
          },
        ],
      };

      const res = mod.findMeritMatchesInParagraphs(paras, profile);
      assert.ok(!res.spansByPara.has(70), 'LATIN_MERIT_RE regression: para[70] Sanskrit mantra highlighted (#25 in image.png)!');
      assert.ok(!res.spansByPara.has(30), 'kind="d" dhāraṇī para[30] must NEVER receive merit highlight spans!');
    },
  },
  {
    id: 'T2-FM2-06',
    tier: 2,
    features: ['F-M2'],
    title: 'Translator byline filtering & hasMerits=false / null profile returns clean empty match result',
    async run() {
      const mod = await importTsModule('src/core/merits/meritHighlighter.ts');
      const paras = [
        { kind: 'h', text: '佛說測試大陀羅尼經' },
        { kind: 'h', text: '開府儀同三司特進試鴻臚卿三藏法師不空奉詔譯' },
        { kind: 't', text: '若有善男子受持讀誦此陀羅尼，一切罪障悉皆消滅。' },
      ];

      const nullRes = mod.findMeritMatchesInParagraphs(paras, null);
      assert.deepEqual(nullRes.orderedParaIndices, []);
      assert.equal(nullRes.totalSpans, 0);
      assert.equal(nullRes.sentences.length, 0);

      const falseRes = mod.findMeritMatchesInParagraphs(paras, {
        hasMerits: false,
        summaryZh: '',
        shortSummaryZh: '',
        tags: [],
        bulletPointsZh: [],
        practiceConditionZh: '',
        provenance: 'rule-non-merit-genre',
        evidenceQuotes: [],
      });
      assert.equal(falseRes.sentences.length, 0);

      const validRes = mod.findMeritMatchesInParagraphs(paras, {
        hasMerits: true,
        summaryZh: '灭罪',
        shortSummaryZh: '灭罪',
        tags: ['消业灭罪'],
        bulletPointsZh: [],
        practiceConditionZh: '',
        provenance: 'llm-grounded',
        evidenceQuotes: [
          {
            paraIndex: 2,
            quote: '若有善男子受持讀誦此陀羅尼，一切罪障悉皆消滅',
            verified: true,
            sourceLang: 'lzh',
          },
        ],
      });
      assert.equal(validRes.sentences.length, 1);
      const heading = String(validRes.sentences[0].sectionHeading || '');
      assert.ok(
        !/開府儀同三司|三藏法師.*譯|奉詔譯/.test(heading),
        `Translator byline leaked into sectionHeading: '${heading}'`,
      );
    },
  },

  // =========================================================================
  // F-M3: Merits Service v2 Boundary & Error Recovery (5 tests)
  // =========================================================================
  {
    id: 'T2-FM3-01',
    tier: 2,
    features: ['F-M3'],
    title: 'meritsService rejects SPA 200 text/html fallback on /corpus/merits-index-v2.json.gz and falls through to /hf-cdn/',
    async run() {
      const gz = gzipBuffer({
        version: '2.0',
        specVersion: '2.0',
        generatedAt: '2026-12-01T00:00:00Z',
        entries: { 'canon:T08n0251': { hasMerits: true, summaryZh: 'ok', tags: [], bulletPointsZh: [], evidenceQuotes: [], model: 'm', provenance: 'llm-grounded' } },
      });
      const seen = [];

      await withMockBrowserEnv(
        {
          fetchImpl: async (url) => {
            const u = String(url);
            seen.push(u);
            if (u === '/corpus/merits-index-v2.json.gz') {
              return new Response('<!DOCTYPE html><html><body>SPA</body></html>', {
                status: 200,
                headers: { 'Content-Type': 'text/html; charset=utf-8' },
              });
            }
            if (u === '/hf-cdn/corpus/merits-index-v2.json.gz') {
              return new Response(gz, { status: 200, headers: { 'Content-Type': 'application/gzip' } });
            }
            return new Response('Not Found', { status: 404 });
          },
        },
        async () => {
          const mod = await importTsModule('src/services/corpus/meritsService.ts', { fresh: true });
          const res = await mod.loadMeritsFullIndex();
          assert.ok(seen.includes('/corpus/merits-index-v2.json.gz'), `Expected primary fetch to /corpus/merits-index-v2.json.gz; got ${JSON.stringify(seen)}`);
          assert.ok(seen.includes('/hf-cdn/corpus/merits-index-v2.json.gz'), `Expected fallback to /hf-cdn/corpus/merits-index-v2.json.gz; got ${JSON.stringify(seen)}`);
          assert.equal(res?.entries?.['canon:T08n0251']?.hasMerits, true);
        },
      );
    },
  },
  {
    id: 'T2-FM3-02',
    tier: 2,
    features: ['F-M3'],
    title: 'meritsService v1->v2 migration ignores poisoned sarva-dharani-merits-v1 bucket and evicts it',
    async run() {
      const poisonedV1 = gzipBuffer({
        version: '1.0',
        generatedAt: '2026-01-01T00:00:00Z',
        entries: { 'mahapratisara-mahavidyarajni-complete': { hasMerits: true, shortSummaryZh: 'POISONED_V1', evidenceQuotes: [{ paraIndex: 375, quote: 'POISON' }] } },
      });
      const freshV2 = gzipBuffer({
        version: '2.0',
        specVersion: '2.0',
        generatedAt: '2026-12-01T00:00:00Z',
        entries: { 'mahapratisara-mahavidyarajni-complete': { hasMerits: true, summaryZh: 'FRESH_V2', tags: ['满愿成就'], bulletPointsZh: [], evidenceQuotes: [{ paraIndex: 36, quote: '所求皆得', verified: true, sourceLang: 'lzh' }], model: 'v2', provenance: 'llm-grounded' } },
      });

      await withMockBrowserEnv(
        {
          initialCaches: {
            'sarva-dharani-merits-v1': {
              '/_merits_cache_v1/merits-index-v1.json.gz': { body: poisonedV1, status: 200, headers: { 'Content-Type': 'application/gzip' } },
            },
          },
          fetchImpl: async (url) => {
            if (String(url).includes('merits-index-v2.json.gz')) {
              return new Response(freshV2, { status: 200, headers: { 'Content-Type': 'application/gzip' } });
            }
            return new Response('Not Found', { status: 404 });
          },
        },
        async ({ caches }) => {
          const mod = await importTsModule('src/services/corpus/meritsService.ts', { fresh: true });
          const res = await mod.loadMeritsFullIndex();
          await new Promise((r) => setTimeout(r, 30));
          const entry = res?.entries?.['mahapratisara-mahavidyarajni-complete'];
          assert.equal(entry?.summaryZh ?? entry?.shortSummaryZh, 'FRESH_V2', 'Loaded stale v1 instead of fresh v2');
          assert.equal(await caches.has('sarva-dharani-merits-v1'), false, 'Stale v1 bucket was not evicted');
        },
      );
    },
  },
  {
    id: 'T2-FM3-03',
    tier: 2,
    features: ['F-M3'],
    title: 'meritsService gracefully falls back to merits-index-v1.json.gz when all v2 mirrors return 404',
    async run() {
      const fallbackV1 = gzipBuffer({
        version: '1.0',
        generatedAt: '2026-01-01T00:00:00Z',
        entries: { 'canon:T08n0251': { hasMerits: true, shortSummaryZh: 'v1-fallback', tags: [], bulletPointsZh: [], practiceConditionZh: '', evidenceQuotes: [], provenance: 'llm-grounded' } },
      });
      const seen = [];

      await withMockBrowserEnv(
        {
          fetchImpl: async (url) => {
            const u = String(url);
            seen.push(u);
            if (u.includes('merits-index-v2.json.gz')) return new Response('Not Found', { status: 404 });
            if (u.includes('merits-index-v1.json.gz')) return new Response(fallbackV1, { status: 200, headers: { 'Content-Type': 'application/gzip' } });
            return new Response('Not Found', { status: 404 });
          },
        },
        async () => {
          const mod = await importTsModule('src/services/corpus/meritsService.ts', { fresh: true });
          const res = await mod.loadMeritsFullIndex();
          assert.ok(seen.some((u) => u.includes('merits-index-v2.json.gz')), 'Must try merits-index-v2.json.gz before falling back to v1');
          assert.ok(seen.some((u) => u.includes('merits-index-v1.json.gz')), 'Must fall back to merits-index-v1.json.gz on 404');
          const entry = res?.entries?.['canon:T08n0251'];
          assert.equal(entry?.shortSummaryZh ?? entry?.summaryZh, 'v1-fallback');
        },
      );
    },
  },
  {
    id: 'T2-FM3-04',
    tier: 2,
    features: ['F-M3'],
    title: 'meritsService recovers from corrupt/truncated gzip bytes inside sarva-dharani-merits-v2 CacheStorage',
    async run() {
      const corruptBytes = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0xde, 0xad, 0xbe, 0xef]);
      const cleanV2 = gzipBuffer({
        version: '2.0',
        specVersion: '2.0',
        generatedAt: '2026-12-01T00:00:00Z',
        entries: { 'canon:T08n0251': { hasMerits: true, summaryZh: 'RECOVERED_CLEAN', tags: [], bulletPointsZh: [], evidenceQuotes: [], model: 'm', provenance: 'llm-grounded' } },
      });

      await withMockBrowserEnv(
        {
          initialCaches: {
            'sarva-dharani-merits-v2': {
              '/_merits_cache_v2/merits-index-v2.json.gz': { body: corruptBytes, status: 200, headers: { 'Content-Type': 'application/gzip' } },
              '/_merits_cache_v1/merits-index-v2.json.gz': { body: corruptBytes, status: 200, headers: { 'Content-Type': 'application/gzip' } },
            },
          },
          fetchImpl: async (url) => {
            if (String(url).includes('merits-index-v2.json.gz')) {
              return new Response(cleanV2, { status: 200, headers: { 'Content-Type': 'application/gzip' } });
            }
            return new Response('Not Found', { status: 404 });
          },
        },
        async ({ caches }) => {
          const mod = await importTsModule('src/services/corpus/meritsService.ts', { fresh: true });
          const res = await mod.loadMeritsFullIndex();
          assert.ok(caches.openedBuckets.includes('sarva-dharani-merits-v2'), 'Must use v2 cache bucket');
          const entry = res?.entries?.['canon:T08n0251'];
          assert.equal(entry?.summaryZh ?? entry?.shortSummaryZh, 'RECOVERED_CLEAN');
        },
      );
    },
  },
  {
    id: 'T2-FM3-05',
    tier: 2,
    features: ['F-M3'],
    title: 'lookupFullMerit & lookupCatalogMerit safely return null on empty/null/missing/prefixed edge keys',
    async run() {
      const mod = await importTsModule('src/services/corpus/meritsService.ts', { fresh: true });
      assert.equal(mod.lookupFullMerit(null, 'T20n1153'), null);
      assert.equal(mod.lookupFullMerit({ version: '2.0', generatedAt: '', entries: {} }, ''), null);
      assert.equal(mod.lookupFullMerit({ version: '2.0', generatedAt: '', entries: {} }, 'canon:Z99n9999'), null);
      assert.equal(mod.lookupFullMerit({ version: '2.0', generatedAt: '', entries: {} }, 'canon-scripture-Z99n9999'), null);
      assert.equal(mod.lookupCatalogMerit({}, ''), null);
      assert.equal(mod.lookupCatalogMerit({}, 'canon-scripture-Z99n9999'), null);
    },
  },

  // =========================================================================
  // F-T1: Vernacular Chinese (zh-modern) Boundary & Fidelity Traps (5 tests)
  // =========================================================================
  {
    id: 'T2-FT1-01',
    tier: 2,
    features: ['F-T1'],
    title: 'Short (T08n0251, 16 paras) vs Long (T09n0262, 573 paras) boundary alignment with zero tail truncation',
    async run() {
      for (const [id, expectedCount] of [['T08n0251', 16], ['T09n0262', 573]]) {
        const canon = loadCanonScripture(id);
        assert.equal(canon.paragraphs.length, expectedCount);
        const trans = await loadTranslationFile('zh-modern', id);
        assert.equal(trans.paragraphs.length, expectedCount, `${id} zh-modern truncated: got ${trans.paragraphs.length} / ${expectedCount}`);
        for (let i = expectedCount - 3; i < expectedCount; i++) {
          assert.equal(trans.paragraphs[i][0], canon.paragraphs[i][0], `${id} tail para[${i}] kind mismatch`);
          assert.ok(trans.paragraphs[i][1].trim().length > 0, `${id} tail para[${i}] empty`);
        }
      }
    },
  },
  {
    id: 'T2-FT1-02',
    tier: 2,
    features: ['F-T1'],
    title: 'Tang pronunciation glosses in T20n1153 para[30] preserved intact without literal prose hallucination',
    async run() {
      const canon = loadCanonScripture('T20n1153');
      const trans = await loadTranslationFile('zh-modern', 'T20n1153');
      const orig30 = canon.paragraphs[30][1];
      const mod30 = trans.paragraphs[30][1];
      await validateDharaniPreservation(orig30, mod30, canon.dharani);
      assert.ok(
        mod30.includes('去引') || mod30.includes('二合') || mod30.includes('曩莫'),
        `Tang pronunciation glosses/phonetics stripped from T20n1153 para[30]: '${mod30.slice(0, 120)}'`,
      );
    },
  },
  {
    id: 'T2-FT1-03',
    tier: 2,
    features: ['F-T1'],
    title: 'Zero-omission enumerated lists: T20n1060 15 bad deaths/15 good births & T13n0412 28 benefits intact',
    async run() {
      const FIRST_ITEM_RE = /(第一|一者|（一）|\(一\)|一、|第1|（1）|\(1\)|(?<!\d)1[.、：:])/;
      const MID_15_ITEM_RE =
        /(第七|七者|（七）|\(七\)|七、|第7|（7）|\(7\)|(?<!\d)7[.、：:]|第八|八者|（八）|\(八\)|八、|第8|（8）|\(8\)|(?<!\d)8[.、：:])/;
      const FIFTEENTH_ITEM_RE = /(第十五|十五者|（十五）|\(十五\)|十五、|第15|（15）|\(15\)|15[.、：:])/;
      const MID_28_ITEM_RE =
        /(第十四|十四者|（十四）|\(十四\)|十四、|第14|（14）|\(14\)|14[.、：:]|第十五|十五者|（十五）|\(十五\)|十五、|第15|（15）|\(15\)|15[.、：:])/;
      const TWENTY_EIGHTH_ITEM_RE = /(第二十八|二十八者|（二十八）|\(二十八\)|二十八、|第28|（28）|\(28\)|28[.、：:])/;
      const LAZY_ABBREV_RE = /(?:等等|以此类推|以下从略|以下略|略去|从略|省略)/;

      const canon1060 = loadCanonScripture('T20n1060');
      const t1060 = await loadTranslationFile('zh-modern', 'T20n1060');
      const p50 = t1060.paragraphs[50][1];
      const p51 = t1060.paragraphs[51][1];
      assert.ok(
        /十五|15/.test(p50) && FIRST_ITEM_RE.test(p50) && MID_15_ITEM_RE.test(p50) && FIFTEENTH_ITEM_RE.test(p50),
        `T20n1060 para[50] missing complete 15 bad deaths enumeration (items 1, interior 7/8, through 15)`,
      );
      assert.ok(
        p50.trim().length >= Math.floor(canon1060.paragraphs[50][1].trim().length * 0.85),
        `T20n1060 para[50] truncated: len=${p50.trim().length} < 85% of orig (${canon1060.paragraphs[50][1].trim().length})`,
      );
      assert.ok(
        /十五|15/.test(p51) && FIRST_ITEM_RE.test(p51) && MID_15_ITEM_RE.test(p51) && FIFTEENTH_ITEM_RE.test(p51),
        `T20n1060 para[51] missing complete 15 good births enumeration (items 1, interior 7/8, through 15)`,
      );
      assert.ok(
        p51.trim().length >= Math.floor(canon1060.paragraphs[51][1].trim().length * 0.85),
        `T20n1060 para[51] truncated: len=${p51.trim().length} < 85% of orig (${canon1060.paragraphs[51][1].trim().length})`,
      );
      assert.ok(!LAZY_ABBREV_RE.test(p50) && !LAZY_ABBREV_RE.test(p51), 'Lazy abbreviation (等等/从略) detected in T20n1060 enumerated lists');

      const canon0412 = loadCanonScripture('T13n0412');
      const t0412 = await loadTranslationFile('zh-modern', 'T13n0412');
      const p166 = t0412.paragraphs[166][1];
      assert.ok(
        /二十八|28/.test(p166) && FIRST_ITEM_RE.test(p166) && MID_28_ITEM_RE.test(p166) && TWENTY_EIGHTH_ITEM_RE.test(p166),
        'T13n0412 para[166] missing complete 28 benefits enumeration (items 1, interior 14/15, through 28)',
      );
      assert.ok(
        p166.trim().length >= Math.floor(canon0412.paragraphs[166][1].trim().length * 0.85),
        `T13n0412 para[166] truncated: len=${p166.trim().length} < 85% of orig (${canon0412.paragraphs[166][1].trim().length})`,
      );
      assert.ok(!LAZY_ABBREV_RE.test(p166), 'Lazy abbreviation detected in T13n0412 28 benefits');
    },
  },
  {
    id: 'T2-FT1-04',
    tier: 2,
    features: ['F-T1'],
    title: 'Gāthā verse structure preservation in T20n1153 para[29, 64] preserves rhythmic/line breaks',
    async run() {
      const canon = loadCanonScripture('T20n1153');
      const trans = await loadTranslationFile('zh-modern', 'T20n1153');
      for (const idx of GOLD_SEVEN_SCRIPTURES.T20n1153.gathaParaIndices) {
        const orig = canon.paragraphs[idx][1];
        const mod = trans.paragraphs[idx][1];
        assert.ok(mod.trim().length >= orig.trim().length * 0.85, `T20n1153 gāthā para[${idx}] overly condensed`);
        const hasLineBreaks = mod.includes('\n') || (mod.match(/[。；！？]/g) || []).length >= 3;
        assert.ok(hasLineBreaks, `T20n1153 gāthā para[${idx}] collapsed into flat single clause without stanza/line structure`);
      }
    },
  },
  {
    id: 'T2-FT1-05',
    tier: 2,
    features: ['F-T1'],
    title: 'Inline parenthetical translator note in T20n1153 para[54] stays visibly parenthesized/annotated',
    async run() {
      const trans = await loadTranslationFile('zh-modern', 'T20n1153');
      const p54 = trans.paragraphs[54][1];
      assert.ok(
        /[（(【\[].*(五天竺|天竺|印度|灌顶|授官|注).*[）)】\]]/.test(p54),
        `Translator inline note in T20n1153 para[54] was deleted or silently merged without parentheses: '${p54.slice(0, 200)}'`,
      );
    },
  },

  // =========================================================================
  // F-T2: World-Language Boundary, Distortion & Script Hygiene Traps (6 tests)
  // =========================================================================
  {
    id: 'T2-FT2-01',
    tier: 2,
    features: ['F-T2'],
    title: 'ZERO Abrahamic lexical distortions (God/Christ/sin/soul) across all Gold-7 + T08n0251 English packs',
    async run() {
      for (const id of [...GOLD_SEVEN_IDS, 'T08n0251']) {
        const trans = await loadTranslationFile('en', id);
        validateNoAbrahamicDistortion(extractProseText(trans), `en:${id}`);
      }
    },
  },
  {
    id: 'T2-FT2-02',
    tier: 2,
    features: ['F-T2'],
    title: 'ZERO Classical Chinese leakage (< 1% Han & zero >=6-char Han clauses in prose) across non-CJK languages',
    async run() {
      const nonCjk = ['en', 'fr', 'de', 'es', 'ru', 'ar', 'th', 'bo', 'hi', 'vi'];
      for (const lang of nonCjk) {
        const trans = await loadTranslationFile(lang, 'T08n0251');
        const prose = extractProseText(trans);
        validateScriptForLanguage(lang, prose);
        const hanRun = prose.match(/[\u4E00-\u9FFF]{6,}/);
        assert.ok(
          !hanRun,
          `[${lang}] Untranslated Classical Chinese clause (${hanRun?.[0].length} contiguous Han chars) leaked in prose: '${hanRun?.[0]}'`,
        );
      }
    },
  },
  {
    id: 'T2-FT2-03',
    tier: 2,
    features: ['F-T2'],
    title: 'Arabic (ar) RTL script, BiDi control hygiene (no unclosed overrides), and intact dhāraṇī on T20n1153 & T08n0251',
    async run() {
      for (const id of ['T08n0251', 'T20n1153']) {
        const canon = loadCanonScripture(id);
        const trans = await loadTranslationFile('ar', id);
        const prose = extractProseText(trans);
        validateScriptForLanguage('ar', prose);
        // Check zero unbalanced BiDi embedding/override chars U+202A..U+202E without matching PDF U+202C
        const opens = (prose.match(/[\u202A-\u202E]/g) || []).length;
        const closes = (prose.match(/\u202C/g) || []).length;
        assert.equal(opens, closes, `Unbalanced BiDi override control chars in ar:${id} (opens=${opens}, closes=${closes})`);

        const dIdx = id === 'T08n0251' ? 14 : 30;
        await validateDharaniPreservation(canon.paragraphs[dIdx][1], trans.paragraphs[dIdx][1], canon.dharani);
      }
    },
  },
  {
    id: 'T2-FT2-04',
    tier: 2,
    features: ['F-T2'],
    title: 'Western academic IAST diacritics present in en, fr, de translations of T20n1153 & T19n0967',
    async run() {
      for (const lang of ['en', 'fr', 'de']) {
        for (const id of ['T20n1153', 'T19n0967']) {
          const trans = await loadTranslationFile(lang, id);
          const full = `${trans.title}\n${extractProseText(trans)}`;
          assert.ok(
            IAST_DIACRITIC_RE.test(full),
            `${lang}:${id} lacks scholarly IAST diacritics (e.g. dhāraṇī / Tathāgata / uṣṇīṣa / Mahāpratisarā)`,
          );
        }
      }
    },
  },
  {
    id: 'T2-FT2-05',
    tier: 2,
    features: ['F-T2'],
    title: 'Adversarial dhāraṇī hallucination check across ALL 27 world languages on T08n0251 para[14]',
    async run() {
      const canon = loadCanonScripture('T08n0251');
      const dOrig = canon.paragraphs[14][1];
      for (const lang of ALL_27_WORLD_LANG_CODES) {
        const trans = await loadTranslationFile(lang, 'T08n0251');
        assert.equal(trans.paragraphs[14][0], 'd', `T08n0251 ${lang} para[14] must have kind='d'`);
        await validateDharaniPreservation(dOrig, trans.paragraphs[14][1], canon.dharani);
      }
    },
  },
  {
    id: 'T2-FT2-06',
    tier: 2,
    features: ['F-T2'],
    title: 'Low-resource Buddhist heritage script integrity (bo, my, si, km, lo, mn, ne, ta): zero mojibake or empty collapse',
    async run() {
      const langs = ['bo', 'my', 'si', 'km', 'lo', 'mn', 'ne', 'ta'];
      const canon = loadCanonScripture('T08n0251');
      for (const lang of langs) {
        const trans = await loadTranslationFile(lang, 'T08n0251');
        for (let i = 0; i < canon.paragraphs.length; i++) {
          const [cKind, cText] = canon.paragraphs[i];
          if (cKind === 't' && cText.trim().length > 0) {
            const tText = trans.paragraphs[i][1];
            assert.ok(typeof tText === 'string' && tText.trim().length >= 5, `${lang} para[${i}] collapsed to empty/trivial output`);
            assert.ok(!tText.includes('\uFFFD'), `${lang} para[${i}] contains U+FFFD mojibake`);
          }
        }
        validateScriptForLanguage(lang, extractProseText(trans));
      }
    },
  },

  // =========================================================================
  // F-T3: Translation Client Boundary & Fault Recovery (5 tests)
  // =========================================================================
  {
    id: 'T2-FT3-01',
    tier: 2,
    features: ['F-T3'],
    title: 'Static CDN 404 cascade across all 3 CDN mirrors cleanly returns unavailable/null with ZERO /api/translate calls',
    async run() {
      const canon = loadCanonScripture('T08n0251');
      const seen = [];

      await withMockBrowserEnv(
        {
          fetchImpl: async (url) => {
            seen.push(String(url));
            return new Response('Not Found', { status: 404 });
          },
        },
        async () => {
          const mod = await importTsModule('src/services/translations/scriptureTranslationService.ts', { fresh: true });
          const loader = findExportedFn(mod, [
            'loadScriptureTranslation',
            'getScriptureTranslation',
            'fetchScriptureTranslation',
          ]);
          assert.ok(loader, `No scripture translation loader found in scriptureTranslationService.ts`);
          const res = await invokeTranslationLoader(loader, canon, 'en', seen);
          assert.ok(
            res === null || res === undefined || res?.available === false || res?.status === 'unavailable',
            `Expected clean unavailable/null on 404 cascade, got: ${JSON.stringify(res)}`,
          );
          assert.ok(
            seen.some((u) => u.includes('/hf-cdn/translations')) && seen.some((u) => u.includes('/translations')),
            `Expected static CDN fallback chain to be attempted; saw: ${JSON.stringify(seen)}`,
          );
          assertZeroLiveTranslateCalls(seen, 'T2-FT3-01');
        },
      );
    },
  },
  {
    id: 'T2-FT3-02',
    tier: 2,
    features: ['F-T3'],
    title: 'Corrupt/truncated bytes in sarva-scripture-translations-v1 CacheStorage recover via clean CDN refetch',
    async run() {
      const canon = loadCanonScripture('T08n0251');
      const corrupt = new Uint8Array([0x1f, 0x8b, 0x00, 0xff, 0x00]);
      const validFile = {
        id: 'T08n0251',
        lang: 'en',
        title: 'Heart Sūtra (Recovered)',
        model: 'test-model',
        standard: 'academic-v1',
        generatedAt: '2026-12-01T00:00:00Z',
        paragraphs: canon.paragraphs.map(([k, t], i) => [k, k === 'd' ? t : `Clean recovered EN ${i}`]),
      };
      const gzValid = gzipBuffer(validFile);
      const seen = [];

      let corruptCacheHits = 0;
      let corruptInjectedOnce = false;

      await withMockBrowserEnv(
        {
          initialCaches: {
            'sarva-scripture-translations-v1': {
              '/_translations_cache_v1/en/T/T08n0251.json.gz': { body: corrupt, status: 200 },
              '/hf-cdn/translations/en/T/T08n0251.json.gz': { body: corrupt, status: 200 },
              '/translations/en/T/T08n0251.json.gz': { body: corrupt, status: 200 },
              'en/T/T08n0251.json.gz': { body: corrupt, status: 200 },
              'en:T08n0251': { body: corrupt, status: 200 },
            },
          },
          fetchImpl: async (url) => {
            const u = String(url);
            seen.push(u);
            if (u.includes('en/T/T08n0251.json.gz')) {
              return new Response(gzValid, { status: 200, headers: { 'Content-Type': 'application/gzip' } });
            }
            return new Response('Not Found', { status: 404 });
          },
        },
        async ({ caches }) => {
          // Wrap caches.open so corrupt-byte injection is 100% cache-key-agnostic across any key scheme
          const origOpen = caches.open.bind(caches);
          caches.open = async (bucketName) => {
            const cache = await origOpen(bucketName);
            if (bucketName !== 'sarva-scripture-translations-v1') return cache;
            const origMatch = cache.match.bind(cache);
            return {
              ...cache,
              async match(req) {
                const key = typeof req === 'string' ? req : req?.url || String(req);
                const hit = await origMatch(req);
                if (hit) {
                  if (key.includes('T08n0251')) corruptCacheHits++;
                  return hit;
                }
                if (!corruptInjectedOnce && key.includes('T08n0251')) {
                  corruptInjectedOnce = true;
                  corruptCacheHits++;
                  return new Response(corrupt, {
                    status: 200,
                    headers: { 'Content-Type': 'application/octet-stream' },
                  });
                }
                return undefined;
              },
            };
          };

          const mod = await importTsModule('src/services/translations/scriptureTranslationService.ts', { fresh: true });
          const loader = findExportedFn(mod, [
            'loadScriptureTranslation',
            'getScriptureTranslation',
            'fetchScriptureTranslation',
          ]);
          assert.ok(loader, 'Translation loader export missing');
          const res = await invokeTranslationLoader(loader, canon, 'en', seen);
          assert.equal(res?.title, 'Heart Sūtra (Recovered)', 'Failed to recover cleanly from corrupt CacheStorage');
          assert.ok(corruptCacheHits >= 1, 'Expected corrupt CacheStorage entry to be consulted before recovery');
          assert.ok(seen.length >= 1, 'Expected clean CDN refetch after corrupt CacheStorage bytes');
        },
      );
    },
  },
  {
    id: 'T2-FT3-03',
    tier: 2,
    features: ['F-T3'],
    title: 'Invalid localStorage sarva_scripture_lang_v1 value safely resets/falls back to original without throwing',
    async run() {
      await withMockBrowserEnv(
        { initialLocalStorage: { sarva_scripture_lang_v1: 'klingon-99-invalid' } },
        async () => {
          const storageMod = await importTsModule('src/services/storage/storageService.ts', { fresh: true });
          const transMod = await importTsModule('src/services/translations/scriptureTranslationService.ts', { fresh: true });
          const loadFn =
            findExportedFn(storageMod, ['loadScriptureLang', 'getScriptureLang', 'loadPreferredScriptureLang', 'getSavedScriptureLang']) ||
            findExportedFn(transMod, ['loadScriptureLang', 'getScriptureLang', 'loadPreferredScriptureLang', 'getSavedScriptureLang']);
          assert.ok(loadFn, 'No scripture language loader exported');
          assert.equal(loadFn(), 'original', 'Invalid localStorage lang must fall back safely to original');
        },
      );
    },
  },
  {
    id: 'T2-FT3-04',
    tier: 2,
    features: ['F-T3'],
    title: 'SPA 200 text/html response on /hf-cdn/translations/* is rejected and falls through cleanly to /translations/*',
    async run() {
      const canon = loadCanonScripture('T08n0251');
      const gzValid = gzipBuffer({
        id: 'T08n0251',
        lang: 'fr',
        title: 'Sūtra du Cœur',
        model: 'test',
        standard: 'academic-v1',
        generatedAt: '2026-12-01T00:00:00Z',
        paragraphs: canon.paragraphs.map(([k, t], i) => [k, k === 'd' ? t : `Paragraphe français ${i}`]),
      });
      const seen = [];

      await withMockBrowserEnv(
        {
          fetchImpl: async (url) => {
            const u = String(url);
            seen.push(u);
            if (u.startsWith('/hf-cdn/translations/')) {
              return new Response('<!DOCTYPE html><html><body>SPA</body></html>', {
                status: 200,
                headers: { 'Content-Type': 'text/html' },
              });
            }
            if (u.startsWith('/translations/fr/T/T08n0251.json.gz')) {
              return new Response(gzValid, { status: 200, headers: { 'Content-Type': 'application/gzip' } });
            }
            return new Response('Not Found', { status: 404 });
          },
        },
        async () => {
          const mod = await importTsModule('src/services/translations/scriptureTranslationService.ts', { fresh: true });
          const loader = findExportedFn(mod, [
            'loadScriptureTranslation',
            'getScriptureTranslation',
            'fetchScriptureTranslation',
          ]);
          assert.ok(loader, 'Translation loader export missing');
          const res = await invokeTranslationLoader(loader, canon, 'fr', seen);
          assert.equal(res?.title, 'Sūtra du Cœur', 'Failed to reject SPA HTML and fall through to /translations/');
        },
      );
    },
  },
  {
    id: 'T2-FT3-05',
    tier: 2,
    features: ['F-T3'],
    title: 'Long-sutra static shard loading (T09n0262, 573 paras) aligns 1:1 and caches in sarva-scripture-translations-v1 (0 fetches on 2nd load)',
    async run() {
      const canon = loadCanonScripture('T09n0262');
      assert.equal(canon.paragraphs.length, 573);
      const gzShard = gzipBuffer({
        id: 'T09n0262',
        lang: 'en',
        title: 'Lotus Sūtra (573-para Static Shard)',
        model: 'buddhist-nlp/mitra-qwen35-translate',
        standard: 'academic-v1',
        generatedAt: '2026-12-01T00:00:00Z',
        paragraphs: canon.paragraphs.map(([k, t], i) => [k, k === 'd' ? t : `Lotus Sūtra English paragraph ${i}`]),
      });
      const seen = [];
      let networkFetches = 0;

      await withMockBrowserEnv(
        {
          fetchImpl: async (url) => {
            const u = String(url);
            seen.push(u);
            networkFetches++;
            if (u.includes('en/T/T09n0262.json.gz')) {
              return new Response(gzShard, { status: 200, headers: { 'Content-Type': 'application/gzip' } });
            }
            return new Response('Not Found', { status: 404 });
          },
        },
        async ({ caches }) => {
          const mod1 = await importTsModule('src/services/translations/scriptureTranslationService.ts', { fresh: true });
          const loader1 = findExportedFn(mod1, [
            'loadScriptureTranslation',
            'getScriptureTranslation',
            'fetchScriptureTranslation',
          ]);
          assert.ok(loader1, 'Translation loader export missing');
          const first = await invokeTranslationLoader(loader1, canon, 'en', seen);
          assert.equal(first?.paragraphs?.length, 573, 'Long-sutra static shard must preserve all 573 paragraphs');
          assert.equal(first.paragraphs[559][1], canon.paragraphs[559][1], 'T09n0262 dhāraṇī para[559] must remain verbatim');
          assert.ok(caches.openedBuckets.includes('sarva-scripture-translations-v1'), 'Must persist long shard in CacheStorage');

          // Allow async cache.put to flush, then re-import fresh module (clears in-memory map) and verify CacheStorage hit = 0 network fetches!
          await new Promise((r) => setTimeout(r, 30));
          const fetchesBeforeSecond = networkFetches;
          const mod2 = await importTsModule('src/services/translations/scriptureTranslationService.ts', { fresh: true });
          const loader2 = findExportedFn(mod2, [
            'loadScriptureTranslation',
            'getScriptureTranslation',
            'fetchScriptureTranslation',
          ]);
          const second = await invokeTranslationLoader(loader2, canon, 'en', seen);
          assert.equal(second?.paragraphs?.length, 573, 'Second load from CacheStorage must return all 573 paragraphs');
          assert.equal(
            networkFetches,
            fetchesBeforeSecond,
            `Expected 0 additional network fetches on 2nd load (CacheStorage hit), saw ${networkFetches - fetchesBeforeSecond}`,
          );
        },
      );
    },
  },

  // =========================================================================
  // F-T4: Full-Text Language Switcher UI Corner Cases (5 tests)
  // =========================================================================
  {
    id: 'T2-FT4-01',
    tier: 2,
    features: ['F-T4'],
    title: 'Arabic (ar) sets dir=rtl & lang=ar in BOTH InlineOriginalTextPanel and CanonLibrary, restoring ltr on switch back',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();

      await pw.withContext({}, async (client) => {
        await client.call('goto', {
          url: `${srv.baseUrl}${BOUNDARY_SCRIPTURES.T08n0251.cbetaDeepLink}`,
          wait_for_fulltext: true,
          timeout_ms: 10000,
        });
        const arInline = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'ar', wait_ms: 5000 });
        assert.ok(arInline.dir === 'rtl' || arInline.hasRtlDescendant || arInline.computedDir === 'rtl', 'Inline panel must set RTL for Arabic');
        assert.ok(String(arInline.lang || '').toLowerCase().startsWith('ar'), `Inline panel must set lang="ar", got '${arInline.lang}'`);

        // Switch back to original -> restores ltr
        const backOrig = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'original', wait_ms: 3000 });
        assert.notEqual(backOrig.computedDir, 'rtl', 'Switching back from ar to original must restore dir=ltr');

        // Verify RTL in CanonLibrary CanonTextView modal too
        await client.call('open_canon_library', { timeout_ms: 10000 });
        await client.call('open_canon_modal', { canon_id: 'T08n0251', timeout_ms: 10000 });
        const arModal = await client.call('select_lang_mode', { scope: 'canon_modal', lang_code: 'ar', wait_ms: 5000 });
        assert.ok(arModal.dir === 'rtl' || arModal.hasRtlDescendant || arModal.computedDir === 'rtl', 'CanonTextView modal must set RTL for Arabic');
      });
    },
  },
  {
    id: 'T2-FT4-02',
    tier: 2,
    features: ['F-T4'],
    title: 'Language Switcher search filters across Chinese/English/ISO/Tibetan/Japanese and handles no-match gracefully',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();

      await pw.withContext({}, async (client) => {
        await client.call('goto', {
          url: `${srv.baseUrl}${BOUNDARY_SCRIPTURES.T08n0251.cbetaDeepLink}`,
          wait_for_fulltext: true,
          timeout_ms: 10000,
        });
        for (const [query, expectedRe] of [
          ['白话', /白话|现代汉语/],
          ['English', /English|英语/i],
          ['བོད་', /བོད་|藏/],
          ['日本語', /日本語|日/],
        ]) {
          const r = await client.call('search_lang_switcher', { scope: 'inline', query });
          assert.ok(r.visibleOptions.length >= 1, `Search '${query}' returned 0 options`);
          const joined = r.visibleOptions.map((o) => `${o.code} ${o.text}`).join(' ');
          assert.ok(expectedRe.test(joined), `Search '${query}' did not match ${expectedRe}; got '${joined}'`);
        }

        const empty = await client.call('search_lang_switcher', { scope: 'inline', query: 'zzzz-nonexistent-lang-999' });
        assert.equal(empty.visibleOptions.length, 0, 'Non-existent search query must filter down to 0 options');
        const diag = await client.call('get_diagnostics');
        assert.equal(diag.pageErrors.length, 0, `Uncaught page errors during switcher search: ${diag.pageErrors.join('; ')}`);
      });
    },
  },
  {
    id: 'T2-FT4-03',
    tier: 2,
    features: ['F-T4'],
    title: 'Total offline / static CDN 404 degrades gracefully with honest notice, readable original text & ZERO /api/translate requests',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();

      await pw.withContext(
        {
          routes: [
            { url_pattern: '**/translations/**', status: 404, body: 'Not Found', content_type: 'text/plain' },
          ],
        },
        async (client) => {
          await client.call('goto', {
            url: `${srv.baseUrl}${BOUNDARY_SCRIPTURES.T08n0251.cbetaDeepLink}`,
            wait_for_fulltext: true,
            timeout_ms: 10000,
          });
          const res = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'de', wait_ms: 4000 });
          assert.ok(res.paraCount >= 10 && res.text.length >= 50, 'Original text must remain readable when static DB shard is unavailable');
          assert.ok(
            UNAVAILABLE_NOTICE_RE.test(res.rootText || ''),
            `Expected genuine honest unavailable notice in panel on static DB 404 (not toolbar chrome); got snippet: '${String(res.rootText || '').slice(0, 240)}'`,
          );
          const diag = await client.call('get_diagnostics');
          assertZeroLiveTranslateCalls(diag.requests, 'T2-FT4-03');
          assert.equal(diag.pageErrors.length, 0, `Uncaught page errors during offline fault: ${diag.pageErrors.join('; ')}`);
        },
      );
    },
  },
  {
    id: 'T2-FT4-04',
    tier: 2,
    features: ['F-T4'],
    title: 'Rapid sequential switching race condition (genuinely deferred in-flight zh-modern then fast en) keeps final en selection',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();
      const canon251 = loadCanonScripture('T08n0251');

      await pw.withContext(
        {
          routes: [
            {
              url_pattern: '**/translations/manifest.json.gz',
              status: 200,
              gzip_body: true,
              content_type: 'application/gzip',
              body: JSON.stringify({
                version: '1.0.0',
                generatedAt: '2026-12-01T00:00:00Z',
                models: { 'zh-modern': 'race-test', en: 'race-test' },
                languages: ['zh-modern', 'en'],
                scriptures: { T08n0251: ['zh-modern', 'en'] },
                counts: { 'zh-modern': 1, en: 1 },
              }),
            },
            {
              url_pattern: '**/translations/zh-modern/**',
              status: 200,
              defer_key: 'race_zh_modern',
              gzip_body: true,
              content_type: 'application/gzip',
              body: JSON.stringify({
                id: 'T08n0251',
                lang: 'zh-modern',
                title: '心经白话（延迟）',
                model: 'race-test',
                standard: 'academic-v1',
                generatedAt: '2026-12-01T00:00:00Z',
                paragraphs: canon251.paragraphs.map(([k, t], i) => [k, k === 'd' ? t : `延迟到达的白话文段落 ${i}`]),
              }),
            },
            {
              url_pattern: '**/translations/en/**',
              status: 200,
              gzip_body: true,
              content_type: 'application/gzip',
              body: JSON.stringify({
                id: 'T08n0251',
                lang: 'en',
                title: 'Heart Sūtra (Fast Winner)',
                model: 'race-test',
                standard: 'academic-v1',
                generatedAt: '2026-12-01T00:00:00Z',
                paragraphs: canon251.paragraphs.map(([k, t], i) => [k, k === 'd' ? t : `Fast English winner paragraph ${i} of the Bodhisattva.`]),
              }),
            },
          ],
        },
        async (client) => {
          await client.call('goto', {
            url: `${srv.baseUrl}${BOUNDARY_SCRIPTURES.T08n0251.cbetaDeepLink}`,
            wait_for_fulltext: true,
            timeout_ms: 10000,
          });
          // 1. Trigger deferred zh-modern WITHOUT waiting so its HTTP request stays genuinely in-flight
          await client.call('select_lang_mode', { scope: 'inline', lang_code: 'zh-modern', wait_for_settle: false });
          // 2. Immediately switch to fast en and confirm it finishes & renders while zh-modern is still pending
          const enPanel = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'en', wait_ms: 4000 });
          assert.ok(
            enPanel.text.includes('Fast English winner'),
            `Fast English shard did not render while zh-modern was in-flight; got snippet: '${String(enPanel.text || '').slice(0, 140)}'`,
          );
          // 3. Release the held zh-modern response so it arrives LATE and verify it does NOT clobber active en
          const released = await client.call('release_deferred_route', { defer_key: 'race_zh_modern', wait_ms: 2000, settle_ms: 500 });
          assert.ok(
            (released?.releasedCount ?? 0) >= 1 || (released?.abortedCount ?? 0) >= 1,
            `Expected deferred zh-modern route to be intercepted & released (or cleanly aborted), got ${JSON.stringify(released)}`,
          );
          const finalPanel = await client.call('inspect_fulltext_panel', { scope: 'inline' });
          assert.ok(
            !finalPanel.text.includes('延迟到达的白话文段落'),
            'Race condition bug: late-arriving zh-modern overwrote active en selection!',
          );
          assert.ok(
            finalPanel.text.includes('Fast English winner'),
            `Expected final rendered prose to remain 'Fast English winner', got lang='${finalPanel.lang}', snippet='${String(finalPanel.text || '').slice(0, 140)}'`,
          );
        },
      );
    },
  },
  {
    id: 'T2-FT4-05',
    tier: 2,
    features: ['F-T4'],
    title: 'Extreme scripture lengths (T08n0251 16 paras & T09n0262 573 paras) render cleanly after switching to zh-modern & en',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();

      await pw.withContext({}, async (client) => {
        // Shortest sutra: T08n0251 (16 paras)
        await client.call('goto', {
          url: `${srv.baseUrl}${BOUNDARY_SCRIPTURES.T08n0251.cbetaDeepLink}`,
          wait_for_fulltext: true,
          timeout_ms: 10000,
        });
        const sMod = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'zh-modern', wait_ms: 5000 });
        assert.equal(sMod.paraCount, 16, `Expected all 16 paras on T08n0251, got ${sMod.paraCount}`);

        // Longest Gold sutra: T09n0262 (573 paras)
        await client.call('goto', {
          url: `${srv.baseUrl}${GOLD_SEVEN_SCRIPTURES.T09n0262.cbetaDeepLink}`,
          wait_for_fulltext: true,
          timeout_ms: 10000,
        });
        await client.call('ensure_full_text_scope', { scope: 'inline' });
        const lEn = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'en', wait_ms: 6000 });
        assert.ok(lEn.paraCount >= 300, `Expected full long-sutra paragraphs on T09n0262, got ${lEn.paraCount}`);
        validateScriptForLanguage('en', lEn.proseText || lEn.text);
        const diag = await client.call('get_diagnostics');
        assert.equal(diag.pageErrors.length, 0, `Page errors on long sutra render: ${diag.pageErrors.join('; ')}`);
      });
    },
  },

  // =========================================================================
  // F-DB: Static Translation DB Negative/Boundary Traps & Zero-Live-API (6 tests)
  // =========================================================================
  {
    id: 'T2-FDB-01',
    tier: 2,
    features: ['F-DB'],
    title: 'Zero live /api/translate requests on static DB/CDN miss (returns clean unavailable/null)',
    async run() {
      const unprebaked = {
        id: 'Z99n9999',
        collection: 'Z',
        title: '未收录测试经',
        paragraphs: [
          ['h', '未收录测试经'],
          ['t', '如是我闻，一时佛在舍卫国。'],
        ],
      };
      const seen = [];

      await withMockBrowserEnv(
        {
          fetchImpl: async (url) => {
            seen.push(String(url));
            return new Response('Not Found', { status: 404 });
          },
        },
        async () => {
          const mod = await importTsModule('src/services/translations/scriptureTranslationService.ts', { fresh: true });
          const loader = findExportedFn(mod, [
            'loadScriptureTranslation',
            'getScriptureTranslation',
            'fetchScriptureTranslation',
          ]);
          assert.ok(loader, 'Translation loader export missing from scriptureTranslationService.ts');
          const res = await invokeTranslationLoader(loader, unprebaked, 'de', seen);
          assert.ok(
            res === null || res === undefined || res?.available === false || res?.status === 'unavailable',
            `Expected clean unavailable/null for missing static DB entry, got: ${JSON.stringify(res)}`,
          );
          assertZeroLiveTranslateCalls(seen, 'T2-FDB-01');
        },
      );
    },
  },
  {
    id: 'T2-FDB-02',
    tier: 2,
    features: ['F-DB'],
    title: 'Zero dangling, 0-byte, corrupt-gzip, or HTML shards across sampled manifest.scriptures declarations',
    async run() {
      const manifest = await loadTranslationManifest();
      const entries = Object.entries(manifest.scriptures || {});
      assert.ok(entries.length >= 8, `Expected >= 8 scriptures in static DB manifest, got ${entries.length}`);

      const sampleIds = [...new Set([...GOLD_SEVEN_IDS, 'T08n0251', ...entries.slice(0, 12).map(([id]) => id)])]
        .filter((id) => Array.isArray(manifest.scriptures[id]) && manifest.scriptures[id].length > 0);

      for (const id of sampleIds) {
        const langs = manifest.scriptures[id];
        for (const lang of langs.slice(0, 4)) {
          const meta = await inspectTranslationShard(lang, id);
          assert.ok(meta.isGzip && meta.byteLength > 20, `Corrupt or empty shard ${meta.rel}`);
          assert.ok(Array.isArray(meta.parsed?.paragraphs) && meta.parsed.paragraphs.length > 0, `Shard ${meta.rel} has empty paragraphs[]`);
        }
      }
    },
  },
  {
    id: 'T2-FDB-03',
    tier: 2,
    features: ['F-DB'],
    title: 'Strict shard path-vs-payload integrity: file.id === <canonId> and file.lang === <lang> across sampled shards',
    async run() {
      const samplePairs = [
        ...ALL_28_PREBAKED_LANG_CODES.map((lang) => [lang, 'T08n0251']),
        ...GOLD_SEVEN_IDS.map((id) => ['zh-modern', id]),
        ...GOLD_SEVEN_IDS.map((id) => ['en', id]),
        ['ja', 'T20n1153'],
      ];
      for (const [lang, id] of samplePairs) {
        const doc = await loadTranslationFile(lang, id);
        assert.equal(doc.id, id, `Path/payload id mismatch on ${lang}/${id}: got '${doc.id}'`);
        assert.equal(doc.lang, lang, `Path/payload lang mismatch on ${lang}/${id}: got '${doc.lang}'`);
      }
    },
  },
  {
    id: 'T2-FDB-04',
    tier: 2,
    features: ['F-DB'],
    title: 'Zero placeholder/empty/null translation paragraphs (TODO / [TRANSLATION MISSING] / undefined) across sampled shards',
    async run() {
      const PLACEHOLDER_RE = /(\b(TODO|TBD|FIXME|TRANSLATION\s+MISSING|NOT\s+TRANSLATED|undefined)\b|\[object Object\]|待翻译|翻译缺失)/i;
      for (const [lang, id] of [
        ['zh-modern', 'T20n1153'],
        ['zh-modern', 'T20n1060'],
        ['en', 'T20n1153'],
        ['en', 'T08n0235'],
        ['ja', 'T08n0251'],
        ['ar', 'T08n0251'],
      ]) {
        const canon = loadCanonScripture(id);
        const doc = await loadTranslationFile(lang, id);
        assert.equal(doc.paragraphs.length, canon.paragraphs.length, `Length mismatch on ${lang}:${id}`);
        for (let i = 0; i < canon.paragraphs.length; i++) {
          const [, srcText] = canon.paragraphs[i];
          const [, transText] = doc.paragraphs[i];
          if (srcText && srcText.trim().length > 0) {
            assert.ok(typeof transText === 'string' && transText.trim().length > 0, `Blank/null paragraph at ${lang}:${id}[${i}]`);
            assert.ok(!PLACEHOLDER_RE.test(transText), `Placeholder text leaked at ${lang}:${id}[${i}]: '${transText.slice(0, 100)}'`);
          }
        }
      }
    },
  },
  {
    id: 'T2-FDB-05',
    tier: 2,
    features: ['F-DB'],
    title: 'Browser E2E: un-prebaked long-tail CBETA scripture shows honest unavailable notice, keeps original readable, 0 /api/translate calls',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();

      await pw.withContext(
        {
          routes: [
            // Guarantee T26n1536 (long-tail Abhidharma) returns 404 from static translations CDN
            { url_pattern: '**/translations/**/T26n1536.json.gz', status: 404, body: 'Not Found', content_type: 'text/plain' },
          ],
        },
        async (client) => {
          await client.call('goto', {
            url: `${srv.baseUrl}/?dharani=canon-scripture-T26n1536`,
            wait_for_fulltext: true,
            timeout_ms: 15000,
          });
          const res = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'fr', wait_ms: 4000 });
          assert.ok(res.paraCount >= 10 && res.text.length >= 50, 'Original Classical text must remain readable on static DB miss');
          const panelFullText = await client.call('eval_js', {
            expr: "() => (document.querySelector('#reader-original-fulltext-section')?.innerText || '')",
          });
          assert.ok(
            UNAVAILABLE_NOTICE_RE.test(panelFullText.value || ''),
            `Expected genuine honest unavailable notice when scripture+language is absent from static DB (not generic 原典/原文 toolbar chrome); got snippet: '${String(panelFullText.value || '').slice(0, 240)}'`,
          );
          const diag = await client.call('get_diagnostics');
          assertZeroLiveTranslateCalls(diag.requests, 'T2-FDB-05');
          assert.equal(diag.pageErrors.length, 0, `Uncaught page errors on un-prebaked scripture: ${diag.pageErrors.join('; ')}`);
        },
      );
    },
  },
  {
    id: 'T2-FDB-06',
    tier: 2,
    features: ['F-DB'],
    title: 'Bundle & source pure-static enforcement: src/services/translations/* & dist/assets/*.js contain ZERO /api/translate calls',
    async run() {
      const svcPath = path.join(REPO_ROOT, 'src', 'services', 'translations', 'scriptureTranslationService.ts');
      assert.ok(fs.existsSync(svcPath), 'src/services/translations/scriptureTranslationService.ts does not exist yet');

      const transDir = path.join(REPO_ROOT, 'src', 'services', 'translations');
      for (const f of collectFilesRecursive(transDir)) {
        const content = fs.readFileSync(f, 'utf8');
        const codeOnly = stripJsComments(content);
        assert.ok(
          !/\/api\/translate\b/.test(codeOnly),
          `Pure Static DB violation: ${path.relative(REPO_ROOT, f)} references live /api/translate in executable code`,
        );
      }

      const assetsDir = path.join(DIST_DIR, 'assets');
      assert.ok(fs.existsSync(assetsDir), 'dist/assets/ directory missing');
      for (const f of collectFilesRecursive(assetsDir).filter((p) => p.endsWith('.js'))) {
        const content = fs.readFileSync(f, 'utf8');
        assert.ok(
          !/\/api\/translate\b/.test(content),
          `Pure Static DB violation: compiled bundle ${path.relative(REPO_ROOT, f)} references live /api/translate`,
        );
      }
    },
  },

  // =========================================================================
  // F-OPS: Staging Hygiene, Space Budget & Branch Isolation Guardrails (5 tests)
  // =========================================================================
  {
    id: 'T2-FOPS-01',
    tier: 2,
    features: ['F-OPS'],
    title: 'ZERO public/translations/ or dist/translations/ bulk multi-language packs inside Static Space or git public/',
    async run() {
      assert.equal(fs.existsSync(path.join(PUBLIC_DIR, 'translations')), false, 'public/translations/ MUST NOT exist (zero git/Static Space bloat)');
      assert.equal(fs.existsSync(path.join(DIST_DIR, 'translations')), false, 'dist/translations/ MUST NOT exist (translations belong on HF Model Hub CDN)');

      for (const root of [PUBLIC_DIR, DIST_DIR]) {
        for (const f of collectFilesRecursive(root)) {
          const rel = path.relative(root, f);
          assert.ok(
            !/(^|\/)(zh-modern|en|ja|ko|bo|ar)\/[TXJ]\/[TXJ]\d+n\d+\.json\.gz$/.test(rel),
            `Bulk translation pack leaked into ${path.basename(root)}/: ${rel}`,
          );
        }
      }
    },
  },
  {
    id: 'T2-FOPS-02',
    tier: 2,
    features: ['F-OPS'],
    title: 'ZERO files in dist/ exceed Cloudflare Pages / HF Static Space 24 MiB single-file budget',
    async run() {
      assert.ok(fs.existsSync(DIST_DIR), 'dist/ directory missing');
      const MAX_BYTES = 24 * 1024 * 1024;
      const oversized = [];
      for (const f of collectFilesRecursive(DIST_DIR)) {
        const size = fs.statSync(f).size;
        if (size > MAX_BYTES) {
          oversized.push(`${path.relative(DIST_DIR, f)} (${(size / 1048576).toFixed(2)} MiB)`);
        }
      }
      assert.equal(oversized.length, 0, `Oversized >24 MiB files in dist/: ${oversized.join(', ')}`);
    },
  },
  {
    id: 'T2-FOPS-03',
    tier: 2,
    features: ['F-OPS'],
    title: '.github/workflows/deploy-hf.yml strictly isolates Staging from production branch, v* tags, and Cloudflare deploys',
    async run() {
      const yml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'deploy-hf.yml'), 'utf8');
      assert.ok(!/\bproduction\b/.test(yml), 'deploy-hf.yml MUST NEVER reference production branch');
      assert.ok(!/\btags:\s*\n?\s*-?\s*['"]?v\*/.test(yml), 'deploy-hf.yml MUST NEVER trigger on v* tags');
      assert.ok(!/wrangler\s+pages\s+deploy|deploy-cf-prod\.sh/.test(yml), 'deploy-hf.yml MUST NEVER deploy to Cloudflare production');
    },
  },
  {
    id: 'T2-FOPS-04',
    tier: 2,
    features: ['F-OPS'],
    title: 'scripts/deploy-hf-and-cf.sh targets translations sync strictly to MODEL_ID (never SPACE_ID/dist) and honors --hf-only',
    async run() {
      const src = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'deploy-hf-and-cf.sh'), 'utf8');
      assert.ok(src.includes('translations-release.json'), 'deploy-hf-and-cf.sh missing translations-release.json sync');
      assert.ok(
        /path_in_repo\s*=\s*["']translations["']/.test(src) && src.includes('repo_type="model"'),
        'Translations upload must target HF Model Hub (repo_type="model", path_in_repo="translations")',
      );
      assert.ok(!/cp\s+.*translations.*dist\b/.test(src), 'deploy-hf-and-cf.sh must NEVER copy translations/ into dist/');
      assert.ok(src.includes('SKIP_CLOUDFLARE') && src.includes('--hf-only'), 'Must honor SKIP_CLOUDFLARE / --hf-only gate');
    },
  },
  {
    id: 'T2-FOPS-05',
    tier: 2,
    features: ['F-OPS'],
    title: 'data/translations-release.json rejects placeholder SHA-256 hashes, non-HTTPS URLs, and v* production tags',
    async run() {
      const filePath = path.join(REPO_ROOT, 'data', 'translations-release.json');
      assert.ok(fs.existsSync(filePath), 'data/translations-release.json missing');
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      assert.ok(Array.isArray(parsed.bundles) && parsed.bundles.length >= 1, 'bundles[] must be non-empty');
      for (const b of parsed.bundles) {
        assert.ok(/^https:\/\//.test(b.url || ''), `Bundle URL must be HTTPS: '${b.url}'`);
        assert.ok(
          !/\/releases\/download\/v\d/i.test(b.url || ''),
          `CRITICAL: Release URL uses v* tag ('${b.url}') which would trigger production deploy-cloudflare-prod.yml! Use non-v* tag (e.g. translations-v1).`,
        );
        assert.ok(/^[0-9a-f]{64}$/i.test(b.sha256 || ''), `Invalid sha256: '${b.sha256}'`);
        assert.ok(!/^0{64}$/.test(b.sha256), 'Placeholder all-zero sha256 rejected');
      }
    },
  },
];
