#!/usr/bin/env npx tsx
/**
 * scripts/build-han-phonology-model.ts
 *
 * Compiles the empirical runtime Chinese-to-Sanskrit Historical Phonology Model
 * (`src/core/sanskrit/hanPhonologyModel.ts`) for the 6-Layer Sanskrit Phonetic
 * Reconstruction Engine (`hanMantraReconstructor.ts`).
 *
 * Sources reconciled:
 *  1. DB1 Fangshan Stone Canon (`public/data/tier1/db1_fangshan.json`, 8,297 `<cb:tt>`
 *     Siddhaṃ-Chinese stone alignments filtered through `isCleanSingleCharVoteCandidate`)
 *  2. DB2 Taishō `T54n2132` 悉曇字記 (`public/data/tier1/db2_taisho_ext.json`, 593 gold entries)
 *  3. Curated Tang/Song/Six-Dynasties historical phonology tables (`BUDDHIST_CHAR_MAP`,
 *     `ERHE_MAP`, `SANHE_MAP`, `SIHE_MAP`, and `BUDDHIST_PHRASE_ENTRIES`) from
 *     `scripts/repair-sanskrit-reconstructions.ts`
 *
 * Output is lazy-loaded by the Reconstruction Studio so it adds 0 bytes to the initial bundle.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCleanSingleCharVoteCandidate } from './lib/cbeta-tt-errata';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const DB1_PATH = path.join(ROOT, 'public/data/tier1/db1_fangshan.json');
const DB2_PATH = path.join(ROOT, 'public/data/tier1/db2_taisho_ext.json');
const REPAIR_SCRIPT_PATH = path.join(ROOT, 'scripts/repair-sanskrit-reconstructions.ts');
const OUT_PATH = path.join(ROOT, 'src/core/sanskrit/hanPhonologyModel.ts');

function extractObjectLiteralFromTs(source: string, constName: string): Record<string, string> {
  const startIdx = source.indexOf(`const ${constName}: Record<string, string> = {`);
  if (startIdx < 0) throw new Error(`Could not locate ${constName}`);
  const braceStart = source.indexOf('{', startIdx);
  let depth = 0;
  let endIdx = -1;
  for (let i = braceStart; i < source.length; i++) {
    const ch = source[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        endIdx = i;
        break;
      }
    }
  }
  if (endIdx < 0) throw new Error(`Unclosed object literal for ${constName}`);
  const literal = source.slice(braceStart, endIdx + 1);
  // Safe local build-time evaluation of pure string-to-string literal
  return new Function(`return (${literal});`)() as Record<string, string>;
}

function extractPhraseEntriesFromTs(source: string): Array<[string, string]> {
  const marker = 'const BUDDHIST_PHRASE_ENTRIES: Array<[string, string]> = (';
  const startIdx = source.indexOf(marker);
  if (startIdx < 0) throw new Error('Could not locate BUDDHIST_PHRASE_ENTRIES');
  const arrStart = source.indexOf('[', startIdx + marker.length);
  const sortIdx = source.indexOf('] as Array<[string, string]>)', arrStart);
  if (sortIdx < 0) throw new Error('Could not locate end of BUDDHIST_PHRASE_ENTRIES');
  const literal = source.slice(arrStart, sortIdx + 1);
  return new Function(`return (${literal});`)() as Array<[string, string]>;
}

function main() {
  const repairSrc = fs.readFileSync(REPAIR_SCRIPT_PATH, 'utf8');
  const buddhistCharMap = extractObjectLiteralFromTs(repairSrc, 'BUDDHIST_CHAR_MAP');
  const erheMap = extractObjectLiteralFromTs(repairSrc, 'ERHE_MAP');
  const sanheMap = extractObjectLiteralFromTs(repairSrc, 'SANHE_MAP');
  const siheMap = extractObjectLiteralFromTs(repairSrc, 'SIHE_MAP');
  const phraseEntries = extractPhraseEntriesFromTs(repairSrc);

  // 1. Mine clean empirical single-char Siddhaṃ votes from DB1 Fangshan & DB2 T54n2132
  const empiricalCounts = new Map<string, Map<string, number>>();
  const addVote = (zhRaw: string, iastRaw: string, weight: number): boolean => {
    const zh = zhRaw.replace(/[（(][^）)]*[）)]|\s+/g, '').trim();
    const iast = iastRaw.trim().toLowerCase().replace(/m\u0310/g, 'ṃ');
    if (!zh || !iast) return false;
    if (Array.from(zh).length !== 1) return false;
    if (!isCleanSingleCharVoteCandidate(zh, iast)) return false;
    const inner = empiricalCounts.get(zh) || new Map<string, number>();
    inner.set(iast, (inner.get(iast) || 0) + weight);
    empiricalCounts.set(zh, inner);
    return true;
  };

  let db1CleanVotes = 0;
  const db1 = JSON.parse(fs.readFileSync(DB1_PATH, 'utf8')) as {
    records?: Array<{ tokens?: Array<{ tokenType?: string; textZh?: string; iast?: string }> }>;
  };
  for (const r of db1.records || []) {
    for (const t of r.tokens || []) {
      if (t.tokenType === 'cb_tt' && t.textZh && t.iast) {
        if (addVote(t.textZh, t.iast, 1)) db1CleanVotes++;
      }
    }
  }

  let db2CleanVotes = 0;
  const db2 = JSON.parse(fs.readFileSync(DB2_PATH, 'utf8')) as {
    lexiconEntries?: Array<{ headwordZh?: string; iast?: string }>;
  };
  for (const e of db2.lexiconEntries || []) {
    if (e.headwordZh && e.iast) {
      if (addVote(e.headwordZh, e.iast, 3)) db2CleanVotes++;
    }
  }

  // 2. Build compact multi-candidate phonology table:
  //    Each entry maps a Classical Chinese char -> Array<[iast, weight0to100]> (up to top 3 candidates)
  //    Combining curated Tang/Song BUDDHIST_CHAR_MAP + empirical DB1/DB2 votes + curated phonetic alternates
  const CURATED_MULTI_CANDIDATES: Record<string, Array<[string, number]>> = {
    阿: [['a', 68], ['ā', 32]],
    唵: [['oṃ', 96], ['auṃ', 4]],
    嗡: [['oṃ', 96], ['auṃ', 4]],
    吽: [['hūṃ', 86], ['huṃ', 14]],
    鑁: [['vaṃ', 92], ['va', 8]],
    鍐: [['vaṃ', 92], ['va', 8]],
    覽: [['raṃ', 54], ['laṃ', 46]],
    囕: [['raṃ', 88], ['laṃ', 12]],
    藍: [['laṃ', 62], ['raṃ', 38]],
    唅: [['haṃ', 94], ['ha', 6]],
    憾: [['haṃ', 82], ['hma', 18]],
    欠: [['khaṃ', 92], ['haṃ', 8]],
    坎: [['khaṃ', 58], ['haṃ', 42]],
    佉: [['kha', 76], ['khaṃ', 24]],
    摩: [['ma', 82], ['mā', 12], ['mo', 6]],
    尼: [['ni', 55], ['ṇi', 45]],
    抳: [['ṇi', 78], ['ni', 22]],
    鉢: [['pa', 74], ['pad', 18], ['ba', 8]],
    缽: [['pa', 74], ['pad', 18], ['ba', 8]],
    波: [['pa', 68], ['va', 20], ['ba', 12]],
    頭: [['du', 46], ['d', 36], ['tu', 18]],
    迷: [['me', 82], ['mi', 18]],
    銘: [['me', 84], ['miṃ', 16]],
    娑: [['sa', 88], ['sva', 12]],
    莎: [['svā', 72], ['sa', 28]],
    婆: [['bha', 54], ['va', 38], ['pa', 8]],
    嚩: [['va', 86], ['vā', 14]],
    訶: [['ha', 56], ['hā', 44]],
    賀: [['hā', 62], ['ha', 38]],
    囉: [['ra', 86], ['rā', 14]],
    羅: [['ra', 62], ['la', 38]],
    攞: [['la', 84], ['ra', 16]],
    伽: [['ga', 55], ['gha', 45]],
    迦: [['ka', 88], ['kā', 12]],
    耶: [['ya', 78], ['yā', 22]],
    夜: [['yā', 72], ['ya', 28]],
    多: [['ta', 82], ['tā', 18]],
    怛: [['ta', 62], ['t', 38]],
    跢: [['tā', 58], ['ta', 42]],
    陀: [['da', 56], ['dha', 44]],
    馱: [['dha', 82], ['dhā', 18]],
    那: [['na', 68], ['ṇa', 32]],
    娜: [['na', 56], ['da', 44]],
    曩: [['na', 86], ['nā', 14]],
    薩: [['sa', 72], ['sar', 18], ['sat', 10]],
    菩: [['bo', 92], ['bho', 8]],
    提: [['dhi', 56], ['de', 44]],
    帝: [['te', 84], ['ti', 16]],
    底: [['ti', 84], ['te', 16]],
    地: [['dhi', 86], ['di', 14]],
    盧: [['lo', 66], ['lu', 34]],
    吉: [['ki', 82], ['kī', 18]],
    濕: [['ś', 54], ['śi', 46]],
    利: [['ri', 64], ['li', 36]],
    唎: [['ri', 76], ['li', 24]],
    慕: [['mo', 82], ['mu', 18]],
    謨: [['mo', 84], ['mu', 16]],
    曷: [['ha', 54], ['r', 30], ['a', 16]],
    爾: [['ji', 46], ['ni', 32], ['d', 22]],
    他: [['tha', 76], ['thā', 24]],
    振: [['cin', 84], ['ciṃ', 16]],
    真: [['cin', 82], ['ciṃ', 18]],
    都: [['tu', 68], ['du', 32]],
  };

  const charCandidates: Record<string, Array<[string, number]>> = {};

  // Populate from curated multi-candidates first
  for (const [zh, cands] of Object.entries(CURATED_MULTI_CANDIDATES)) {
    charCandidates[zh] = cands;
  }

  // Merge full BUDDHIST_CHAR_MAP + empirical DB1/DB2 distributions
  const allCharKeys = new Set<string>([
    ...Object.keys(buddhistCharMap),
    ...empiricalCounts.keys(),
  ]);

  for (const ch of allCharKeys) {
    if (charCandidates[ch]) {
      // Optionally enrich with empirical runner-up if strongly attested
      const emp = empiricalCounts.get(ch);
      if (emp) {
        const existingSet = new Set(charCandidates[ch].map(([s]) => s));
        const topEmp = [...emp.entries()]
          .filter(([syl, cnt]) => cnt >= 3 && !existingSet.has(syl))
          .sort((a, b) => b[1] - a[1])[0];
        if (topEmp && charCandidates[ch].length < 3) {
          charCandidates[ch].push([topEmp[0], 12]);
        }
      }
      continue;
    }

    const base = buddhistCharMap[ch];
    const emp = empiricalCounts.get(ch);
    const merged = new Map<string, number>();
    if (base) {
      merged.set(base.toLowerCase(), 70);
    }
    if (emp) {
      let totalEmp = 0;
      for (const cnt of emp.values()) totalEmp += cnt;
      for (const [syl, cnt] of emp.entries()) {
        const share = Math.max(8, Math.round((cnt / Math.max(1, totalEmp)) * 60));
        merged.set(syl, (merged.get(syl) || 0) + share);
      }
    }
    const ranked = [...merged.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3);
    if (ranked.length === 0) continue;
    const sum = ranked.reduce((acc, [, w]) => acc + w, 0);
    charCandidates[ch] = ranked.map(([syl, w]) => [syl, Math.max(5, Math.round((w / sum) * 100))]);
  }

  // Filter phrase entries to authentic Sanskrit transliteration phrases (exclude prose sentences)
  const cleanPhrases: Array<[string, string]> = [];
  const seenPhrase = new Set<string>();
  for (const [zh, iast] of phraseEntries) {
    if (!zh || !iast) continue;
    if (/擁護某甲|是神呪護|是諸呪護/.test(zh)) continue;
    if (seenPhrase.has(zh)) continue;
    seenPhrase.add(zh);
    cleanPhrases.push([zh, iast.trim()]);
  }

  // Sort longest first for greedy/lattice matching
  cleanPhrases.sort((a, b) => Array.from(b[0]).length - Array.from(a[0]).length);

  // Merge extra Tang-era Erhe conjuncts missing from repair script
  const fullErhe: Record<string, string> = {
    ...erheMap,
    鉢頭: 'pad',
    波頭: 'pad',
    鉢訥: 'pad',
    鉢納: 'pad',
    喝囉: 'ra',
    曷羅: 'ra',
    怛那: 'tna',
    多羅: 'tra',
    濕波: 'śva',
    薩跢: 'satva',
    他爾: 'tad',
    爾耶: 'dya',
    鉢頭迷: 'padme',
  };

  const out = `/**
 * src/core/sanskrit/hanPhonologyModel.ts
 *
 * AUTO-GENERATED by \`scripts/build-han-phonology-model.ts\`.
 * Empirical Tang/Song/Six-Dynasties Classical Chinese -> Sanskrit IAST Phonology Model.
 *
 * Reconciles:
 *  - DB1 Fangshan Stone Canon (\`db1_fangshan.json\`): ${db1CleanVotes} clean \`<cb:tt>\` Siddhaṃ alignments
 *  - DB2 Taishō \`T54n2132\` 悉曇字記 (\`db2_taisho_ext.json\`): ${db2CleanVotes} gold entries
 *  - ${Object.keys(charCandidates).length} multi-candidate historical phonology characters
 *  - ${cleanPhrases.length} verified Buddhist dhāraṇī multi-character phrases
 *  - ${Object.keys(fullErhe).length} 二合 / ${Object.keys(sanheMap).length} 三合 / ${Object.keys(siheMap).length} 四合 inline conjunct rules
 */

export const HAN_PHONOLOGY_STATS = {
  db1CleanSiddhamVotes: ${db1CleanVotes},
  db2SiddhamLexiconEntries: ${db2CleanVotes},
  charCount: ${Object.keys(charCandidates).length},
  phraseCount: ${cleanPhrases.length},
  erheCount: ${Object.keys(fullErhe).length},
  sanheCount: ${Object.keys(sanheMap).length},
} as const;

/** Multi-candidate empirical syllable distribution: char -> Array<[iastSyllable, weightPercent]> */
export const HAN_CHAR_CANDIDATES: Readonly<Record<string, ReadonlyArray<readonly [string, number]>>> = ${JSON.stringify(
    charCandidates
  )};

/** Verified Tang/Song/Six-Dynasties multi-character dhāraṇī phrases (longest-first) */
export const HAN_DHARANI_PHRASES: ReadonlyArray<readonly [string, string]> = ${JSON.stringify(
    cleanPhrases
  )};

/** Inline 二合 conjunct table */
export const HAN_ERHE_MAP: Readonly<Record<string, string>> = ${JSON.stringify(fullErhe)};

/** Inline 三合 conjunct table */
export const HAN_SANHE_MAP: Readonly<Record<string, string>> = ${JSON.stringify(sanheMap)};

/** Inline 四合 conjunct table */
export const HAN_SIHE_MAP: Readonly<Record<string, string>> = ${JSON.stringify(siheMap)};
`;

  fs.writeFileSync(OUT_PATH, out, 'utf8');
  const sizeKb = (Buffer.byteLength(out, 'utf8') / 1024).toFixed(1);
  console.log(
    `✅ Generated ${path.relative(ROOT, OUT_PATH)} (${sizeKb} KB): ` +
      `${Object.keys(charCandidates).length} chars, ${cleanPhrases.length} phrases, ` +
      `${Object.keys(fullErhe).length} 二合, ${Object.keys(sanheMap).length} 三合 ` +
      `(from ${db1CleanVotes} DB1 + ${db2CleanVotes} DB2 votes)`
  );
}

main();
