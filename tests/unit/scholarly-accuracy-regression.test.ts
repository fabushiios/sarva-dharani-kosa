import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  cleanEditorialIast,
  devanagariToIast,
  iastToDevanagari,
  iastToIpa,
  iastToSiddham,
  siddhamToIast,
} from '../../src/core/sanskrit/transliterator';
import {
  siddhamUnicodeToSlp1,
  slp1ToIast,
  slp1ToIpa as legacySlp1ToIpa,
} from '../../src/core/transliterator';
import { analyzeSanskritProsody } from '../../src/core/sanskrit/prosody';
import { syllabifySlp1Word } from '../../src/core/prosody';
import {
  generateVerseChinesePhonetics,
  mapSyllableToChinesePhonetics,
} from '../../src/core/sanskrit/phoneticMapper';
import { alignClassicalTranslitToSyllables } from '../../src/core/sanskrit/translitPlaybackAlign';
import {
  matchIastOriginalAksharaFlags,
  resolveEffectiveVerseFields,
  resolveVerseMixedSegments,
} from '../../src/core/provenance/fieldProvenance';
import {
  analyzeSanskritWord,
  hydrateExtendedSanskritLexicon,
} from '../../src/core/sanskrit/sanskritLexicon';
import {
  cleanAndExpandSanskritMantraIast,
  TWELVE_DATABASES_ADAPTED_DHARANIS,
} from '../../src/data/kosa-corpus/twelve-databases-adapter';
import { BASELINE_CURATED_DHARANIS } from '../../src/data/corpus';
import { SANSKRIT_CORE_LEXICON } from '../../src/data/generated/sanskritCoreLexicon';
import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';
import { ALL_GRETIL_MANTRA_RECORDS } from '../../src/data/kosa-generated/gretilAllMantras';
import { AUTHORITATIVE_GRETIL_RECORDS } from '../../src/data/kosa-generated/gretilAuthRecords';
import { CORPUS_CACHE_BUCKET } from '../../src/services/corpus/cloudCorpusService';
import {
  CBETA_TT_CORRECTIONS,
  lookupCbetaTtErratum,
} from '../../scripts/lib/cbeta-tt-errata';
import type { DharaniEntry, DharaniVerse } from '../../src/types/kosaTypes';

const ROOT = process.cwd();

function readJson<T = Record<string, unknown>>(relPath: string): T {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relPath), 'utf8')) as T;
}

function splitZhClauses(raw: string): string[] {
  return String(raw || '')
    .split(/\s*｜\s*|[。；！？\n]+/)
    .map((c) => c.trim())
    .filter((c) => c.length > 0 && !/^[0-9\s]+$/.test(c));
}

function splitIastClauses(raw: string): string[] {
  return String(raw || '')
    .replace(/\s*\|\|\s*$/, '')
    .split(/\s*\|\s*/)
    .map((c) => c.trim())
    .filter((c) => c.length > 0);
}

interface Db1Record {
  id: string;
  xmlId: string;
  workId: string;
  dharaniTitle: string;
  plainChineseText: string;
  reconstructedIast?: string;
  clauseOrigins?: string[];
  tokens?: Array<{
    tokenType?: string;
    clauseIndex?: number;
    textZh?: string;
    iast?: string;
    siddhamRef?: string;
    siddhamUnicode?: string;
  }>;
}

interface Db2AncientDharani {
  id: string;
  workId: string;
  dharaniTitle: string;
  dharaniTextZh: string;
  reconstructedIast?: string;
}

interface Db2LexiconEntry {
  id: string;
  workId: string;
  headwordZh: string;
  iast?: string;
  devanagari?: string;
  siddhamUnicode?: string;
}

/* ============================================================================
 * 1. User-Reported Flagship Cases (DB1 Primary Landing: F28n1071_pF28p0006a1401)
 * ========================================================================== */
describe('1. User-Reported Flagship Cases — DB1 Fangshan Sitātapatrā (F28n1071_pF28p0006a1401)', () => {
  const db1 = readJson<{ records: Db1Record[] }>('public/data/tier1/db1_fangshan.json');
  const sita = db1.records.find((r) => r.id === 'F28n1071_pF28p0006a1401')!;
  const zhClauses = splitZhClauses(sita?.plainChineseText || '');
  const iastClauses = splitIastClauses(sita?.reconstructedIast || '');

  const adaptedSita = TWELVE_DATABASES_ADAPTED_DHARANIS.find(
    (e) => e.id === 'db1-fangshan-F28n1071_pF28p0006a1401'
  );
  const firstScreenSita = FIRST_SCREEN_CORPUS.find(
    (e) => e.id === 'db1-fangshan-F28n1071_pF28p0006a1401'
  );

  it('Clause 21 (落乞讖弭): IAST is lakṣmī (not lakṣma), Siddhaṃ has ī (𑖩𑖎𑖿𑖬𑖿𑖦𑖱), Devanāgarī is लक्ष्मी, with honest provenance', () => {
    expect(sita).toBeDefined();
    expect(zhClauses[20]).toBe('落乞讖弭');
    expect(iastClauses[20]).toBe('lakṣmī');
    expect(iastClauses[20]).not.toBe('lakṣma');
    expect(iastToSiddham(iastClauses[20])).toBe('𑖩𑖎𑖿𑖬𑖿𑖦𑖱');
    expect(iastToDevanagari(iastClauses[20])).toBe('लक्ष्मी');

    // Adapted & first-screen verse 21 must never silently pass an emended glyph as unmodified db-original
    for (const entry of [adaptedSita, firstScreenSita]) {
      expect(entry).toBeDefined();
      const v21 = entry!.verses[20];
      expect(v21.iast).toBe('lakṣmī');
      const eff = resolveEffectiveVerseFields(v21, false);
      expect(eff.devanagariText).toBe('लक्ष्मी');
      expect(iastToSiddham(v21.iast)).toBe('𑖩𑖎𑖿𑖬𑖿𑖦𑖱');

      if (eff.siddhamOrigin === 'db-original') {
        // Only valid as db-original if it explicitly preserves stone glyph + documents emendation transparently
        expect(v21.tangNoteZh || '').toMatch(/kṣma|SD-B2E4|订正|原刻/);
      } else {
        expect(['mixed', 'derived-reference']).toContain(eff.siddhamOrigin);
        expect(eff.siddhamText).toBe('𑖩𑖎𑖿𑖬𑖿𑖦𑖱');
      }
    }
  });

  it('Clauses 81 & 86 (尾特吻娑曩迦哩寅): IAST is vidhvaṃsanakarīṃ (not vidhutsadakarīn), zero dhut card, stone variant u/tsa/da documented', () => {
    expect(zhClauses[80]).toBe('尾特吻娑曩迦哩寅');
    expect(iastClauses[80]).toBe('vidhvaṃsanakarīṃ');

    expect(zhClauses[85]).toBe('尾特吻娑曩迦哩寅');
    expect(iastClauses[85]).toBe('vidhvaṃsanakarīṃ');
    expect(iastClauses[85]).not.toContain('vidhuts');
    expect(iastClauses[85]).not.toMatch(/karīn$/);

    const prosody = analyzeSanskritProsody(iastClauses[85]);
    expect(prosody.map((s) => s.iast)).not.toContain('dhut');

    // Adapted & first-screen verse 86 must transparently retain stone <cb:tt> variant tokens (never hide 吻/u)
    for (const entry of [adaptedSita, firstScreenSita]) {
      expect(entry).toBeDefined();
      const v86 = entry!.verses[85];
      expect(v86.iast).toBe('vidhvaṃsanakarīṃ');
      const note = v86.tangNoteZh || '';
      const rawToks = (v86.originalSiddhamTokens || []).join(' ');
      expect(`${note} ${rawToks}`).toMatch(/吻|𑖄|\bu\b/);
      expect(`${note} ${rawToks}`).toMatch(/tsa|娑/);
      expect(`${note} ${rawToks}`).toMatch(/da|曩/);
    }
  });

  it('Clauses 84, 156, 161, 427, 429, 432: fixes prasādanakarīṃ, vidhvaṃsanakara, dantaśūlaṃ, marmaśūlaṃ, udaraśūlaṃ', () => {
    expect(zhClauses[83]).toBe('鉢囉娑娜曩迦哩寅');
    expect(iastClauses[83]).toBe('prasādanakarīṃ');

    expect(zhClauses[155]).toBe('尾特吻娑曩迦囉');
    expect(iastClauses[155]).toBe('vidhvaṃsanakara');

    expect(zhClauses[160]).toBe('尾特吻娑曩迦囉');
    expect(iastClauses[160]).toBe('vidhvaṃsanakara');

    const idxDanta = zhClauses.indexOf('難多戍藍');
    expect(idxDanta).toBeGreaterThan(400);
    expect(iastClauses[idxDanta]).toMatch(/^danta/);
    expect(iastClauses[idxDanta]).not.toMatch(/^data/);

    const idxMarma = zhClauses.indexOf('沫麼戍藍');
    expect(idxMarma).toBeGreaterThan(400);
    expect(iastClauses[idxMarma]).toMatch(/^marma/);
    expect(iastClauses[idxMarma]).not.toMatch(/^mama/);

    const idxUdara = zhClauses.indexOf('鄔娜囉戍藍');
    expect(idxUdara).toBeGreaterThan(400);
    expect(iastClauses[idxUdara]).toMatch(/^udara/);
    expect(iastClauses[idxUdara]).not.toMatch(/^badara/);

    // #41 flagship errata: c270 bhagini, c360 indriye phaṭ, c423 mukha rogaṃ, c77 bandhanamokṣaṇīṃ, c483 namas tathāgatāya
    expect(iastClauses[269]).not.toMatch(/bhadgini/i);
    expect(iastClauses[359]).toMatch(/indr[iī]ye/i);
    expect(iastClauses[359]).not.toMatch(/īnṛye/i);
    expect(iastClauses[422]).toMatch(/^mukha\s+rogaṃ$/i);
    expect(iastClauses[422]).not.toMatch(/makha/i);
  });

  it('Fangshan Shurangama root-cause fixes: Tang phonology, 9 stone <cb:tt> errata, trūṃ lexicon, DP segmentation & errata clauseIndex isolation', () => {
    // 1. Systemic Tang char/erhe/sanhe & contextual rules
    expect(iastClauses[27]).toBe('adhimuktaka śmaśānavāsine'); // c028
    expect(iastClauses[68]).toBe('teṣāṃ namaskṛtvā'); // c069 釤 -> ṣaṃ
    expect(iastClauses[69]).toMatch(/tathāgatoṣṇīṣaṃ$/); // c070
    expect(iastClauses[71]).toBe('nāmāparājitāṃ'); // c072 曩麼跛囉尒擔 (never namaḥ parājitaṃ!)
    expect(iastClauses[87]).toBe('ghoraṃ duḥsvapnānāṃ ca nāśanīṃ'); // c088
    expect(iastClauses[89]).toBe('aparājitaṃ mahāghorāṃ'); // c090 具𫬠 -> ghorāṃ
    expect(iastClauses[105]).toBe('vajrādaṇḍīṃ'); // c106 難膩 -> daṇḍī
    expect(iastClauses[128]).toBe('sarve rakṣaṃ kurvantu mama'); // c129 薩吠 -> sarve (not save)
    expect(iastClauses[231]).toBe('teṣāṃ sarveṣāṃ'); // c232
    expect(iastClauses[269]).toMatch(/^caturbhaginī(?=\s|$)/); // c270 拶咄 -> catur
    expect(iastClauses[297]).toBe('stathāgatoṣṇīṣaṃ'); // c298
    expect(iastClauses[302]).toBe('vikasitātapatre'); // c303
    expect(iastClauses[330]).toBe('sarva piśācebhyaḥ phaṭ'); // c331 際 -> ce (not je)
    expect(iastClauses[356]).toBe('agniye phaṭ'); // c357 屹𩕳 -> gni (not ghni)
    expect(iastClauses[358]).toBe('kālādaṇḍīye phaṭ'); // c359
    expect(iastClauses[360]).toBe('raudriye phaṭ'); // c361 嘮 -> rau (not lau)
    expect(iastClauses[364]).toBe('adhimuktaka śmaśānavāsinīye phaṭ'); // c365
    expect(iastClauses[365]).toBe('ye kecit sattva mama'); // c366 kecit (never citta)
    expect(iastClauses[366]).toBe('duṣṭacitta'); // c367
    expect(iastClauses[367]).toBe('pāpacittā'); // c368
    expect(iastClauses[368]).toBe('raudracittā'); // c369
    expect(iastClauses[370]).toBe('amaitracitta'); // c371
    expect(iastClauses[383]).toBe('gandhāhārā'); // c384 彥 -> gan (not yan)
    expect(iastClauses[387]).toBe('pāpacittā'); // c388 (honors explicit <note>引</note>)
    expect(iastClauses[388]).toBe('duṣṭacittā'); // c389
    expect(iastClauses[389]).toBe('raudracitta'); // c390
    expect(iastClauses[417]).toBe('śirortti'); // c418
    expect(iastClauses[438]).toBe('sarvaṅga pratyaṅga śūlaṃ'); // c439 薩𠕀誐 -> sarvaṅga
    expect(iastClauses[439]).toBe('bhūtavetāḍa'); // c440
    expect(iastClauses[440]).toBe('ḍākaḍākinī'); // c441
    expect(iastClauses[456]).toBe('mṛga'); // c457 沒哩誐 -> mṛga (not briga)
    expect(iastClauses[458]).toBe('teṣāṃ sarveṣāṃ'); // c459
    expect(iastClauses[459]).toBe('sitātapatraṃ'); // c460 𫬠 -> raṃ
    expect(iastClauses[460]).toBe('mahā vajroṣṇīṣaṃ'); // c461
    expect(iastClauses[483]).toBe('sugatāyārhate'); // c484

    // 2. All 9 newly curated Fangshan stone <cb:tt> errata on pF28p0006a1401
    expect(iastClauses[49]).toBe('akṣobhyāya'); // c050 屈𱽧 #SD-A6B4 kṣa->kṣo
    expect(iastClauses[72]).toBe('pratyaṅgirāṃ'); // c073 儗 #SD-C965 ṅki->ṅgi
    expect(iastClauses[86]).toBe('sarvaśatrunivāraṇīṃ'); // c087 咄嚕 #SD-AA63 trū->tru
    expect(iastClauses[175]).toBe('sitātapatra mahā vajroṣṇīṣa'); // c176 跢 #SD-A557 ta->tā
    expect(iastClauses[247]).toBe('nārāyaṇa pañcamahāmudrā'); // c248 拏 #SD-C9FD ṇḍa->ṇa
    expect(iastClauses[278]).toBe('nagna śramaṇa'); // c279 麼 #SD-A5CD ba->ma
    expect(iastClauses[343]).toBe('sarvārthasādhakebhyaḥ phaṭ'); // c344 毗藥 #SD-A879 bhyā->bhyaḥ
    expect(iastClauses[404]).toBe('mantranandika graha'); // c405 難 #SD-A5A9 na->nan
    expect(iastClauses[429]).toBe('pārśvaśūlaṃ'); // c430 囉濕嚩 #SD-C1A5 rṣva->rśva

    // 3. All 12 豽嚕唵 clauses unified to trūṃ (matching stone #SD-E4FA) & lexicon entry resolves cleanly
    const trumIndices = [134, 137, 140, 143, 146, 149, 153, 157, 162, 167, 172, 479];
    for (const idx of trumIndices) {
      expect(zhClauses[idx]).toBe('豽嚕唵');
      expect(iastClauses[idx]).toBe('trūṃ');
    }
    const trumGloss = analyzeSanskritWord('trūṃ');
    expect(trumGloss.meaningZh).toMatch(/大白伞盖|佛顶|结界/);
    expect(trumGloss.meaningZh).not.toMatch(/字门/);

    // 4. All 10 訖㗚擔尾你琰 clauses unified to feminine accusative kṛtāṃ vidyāṃ
    for (const idx of [252, 257, 261, 266, 270, 275, 279, 283, 287, 292]) {
      expect(iastClauses[idx]).toBe('kṛtāṃ vidyāṃ');
    }

    // 5. DP word segmentation & Wave-2 canonical fixes (never split mid-word across Sitātapatrā compounds)
    expect(iastClauses[218]).toBe('kaṇṭhakāminī grahā'); // c219
    expect(iastClauses[322]).toBe('sarva garuḍebhyaḥ phaṭ'); // c323 (#16 妳 de->ḍe)
    expect(iastClauses[400]).toBe('ḍākaḍākinī graha'); // c401
    expect(iastClauses[448]).toBe('paravaira kāntāra'); // c449
    expect(iastClauses[457]).toBe('svaparajīva'); // c458

    // 6. lookupCbetaTtErratum strict clauseIndex scoping: errata at c247/c278 must NEVER leak onto distant clauses
    expect(lookupCbetaTtErratum('pF28p0006a1401', '拏', '#SD-C9FD', 247)?.correctedIast).toBe('ṇa');
    expect(lookupCbetaTtErratum('pF28p0006a1401', '拏', '#SD-C9FD', 97)).toBeUndefined();
    expect(lookupCbetaTtErratum('pF28p0006a1401', '麼', '#SD-A5CD', 278)?.correctedIast).toBe('ma');
    expect(lookupCbetaTtErratum('pF28p0006a1401', '麼', '#SD-A5CD', 90)).toBeUndefined();
    expect(iastClauses[10]).toBe('samyakpratipannānāṃ'); // c011
    expect(iastClauses[90]).toBe('mahābalāṃ'); // c091
    expect(iastClauses[97]).toBe('pāṇḍaravāsinī'); // c098
    expect(iastClauses[198]).toBe('rāja daṇḍa bhayā'); // c199
    expect(iastClauses[209]).toBe('kumbhāṇḍa grahā'); // c210
    expect(iastClauses[395]).toMatch(/kumbhāṇḍa/i); // c396
  });
});

/* ============================================================================
 * 2. DB1 & DB2 Corpus-Wide Reconstruction & Alignment Invariants
 * ========================================================================== */
describe('2. DB1 & DB2 Corpus-Wide Reconstruction, Hygiene & Clause Parity Invariants', () => {
  const db1 = readJson<{ records: Db1Record[] }>('public/data/tier1/db1_fangshan.json');
  const db2 = readJson<{
    ancientDharanis: Db2AncientDharani[];
    lexiconEntries: Db2LexiconEntry[];
  }>('public/data/tier1/db2_taisho_ext.json');

  it('DB1 (all 739 records): zero kpra-, vidhuts/vidhvun/vidhvaṃsn/vidhrv, gṛghna, kcch, maru muru, svāha/svahā, śolaṃ, ṝ, gdi, nama skṛ, bandha namo kṣaṇīṃ, consonant-only clauses, or raw <p cb:type> tags', () => {
    const kpraHits: string[] = [];
    const vidhHits: string[] = [];
    const grghnaHits: string[] = [];
    const kcchHits: string[] = [];
    const maruMuruHits: string[] = [];
    const svahaHits: string[] = [];
    const solamHits: string[] = [];
    const longRHits: string[] = [];
    const gdiHits: string[] = [];
    const splitHits: string[] = [];
    const consOnlyHits: string[] = [];
    const rawTagHits: string[] = [];

    for (const r of db1.records) {
      const title = String(r.dharaniTitle || '');
      if (/<p\b[^>]*cb:type|<cb:tt/i.test(title)) {
        rawTagHits.push(`${r.id}: ${title}`);
      }
      const iast = String(r.reconstructedIast || '');
      if (!iast) continue;

      if (/(?:^|[\s|])kpr|akpratihata/i.test(iast)) kpraHits.push(`${r.id}: ${iast.slice(0, 120)}`);
      if (/vidhuts|vidhvun|vidhvaṃsn|vidhrv/i.test(iast)) vidhHits.push(r.id);
      if (/gṛghna/i.test(iast)) grghnaHits.push(r.id);
      if (/kcch/i.test(iast)) kcchHits.push(r.id);
      if (/maru\s*muru/i.test(iast)) maruMuruHits.push(r.id);
      if (/(?<!\p{L})sv(?:āha|ahā)(?!\p{L})/iu.test(iast)) svahaHits.push(r.id);
      if (/śolaṃ/i.test(iast)) solamHits.push(r.id);
      if (/ṝ/i.test(iast)) longRHits.push(r.id);
      if (/gdi/i.test(iast)) gdiHits.push(r.id);
      if (/nama\s+skṛ|nama\s+stathā|bandha\s+namo\s+kṣaṇ/i.test(iast)) splitHits.push(r.id);

      for (const cl of splitIastClauses(iast)) {
        for (const tok of cl.split(/\s+/).filter(Boolean)) {
          const bare = tok.replace(/[|।॥.,;:!?()[\]'"]/g, '');
          if (bare && !/[aāiīuūṛṝḷḹeēoō]/i.test(bare)) {
            consOnlyHits.push(`${r.id}: "${tok}" in "${cl}"`);
          }
        }
      }
    }

    expect(kpraHits).toEqual([]);
    expect(vidhHits).toEqual([]);
    expect(grghnaHits).toEqual([]);
    expect(kcchHits).toEqual([]);
    expect(maruMuruHits).toEqual([]);
    expect(svahaHits).toEqual([]);
    expect(solamHits).toEqual([]);
    expect(longRHits).toEqual([]);
    expect(gdiHits).toEqual([]);
    expect(splitHits).toEqual([]);
    expect(consOnlyHits).toEqual([]);
    expect(rawTagHits).toEqual([]);

    // Systemic Tang phonology & preserved errata invariants across all 739 DB1 records
    const systemicHits: string[] = [];
    for (const r of db1.records) {
      const iast = String(r.reconstructedIast || '');
      const zh = String(r.plainChineseText || '');
      if (zh.includes('薩吠') && /(?:^|[\s|])save(?:[\s|]|$)/i.test(iast)) {
        systemicHits.push(`${r.id}: 薩吠->save`);
      }
      if (/sarvaga\s+pratyaṅga/i.test(iast)) {
        systemicHits.push(`${r.id}: sarvaga pratyaṅga`);
      }
      if (/thāgateryo|pratikñāṃ|vajraṇḍā/i.test(iast)) {
        systemicHits.push(`${r.id}: regressed 9819218 erratum`);
      }
    }
    expect(systemicHits).toEqual([]);
  });

  it('DB1 (all 739 records): exact clauseOrigins.length parity with reconstructedIast clauses', () => {
    const mismatches: string[] = [];
    for (const r of db1.records) {
      const iastClauses = splitIastClauses(r.reconstructedIast || '');
      const origins = r.clauseOrigins || [];
      if (iastClauses.length > 0 && origins.length !== iastClauses.length) {
        mismatches.push(`${r.id}: clauseOrigins=${origins.length} vs iast=${iastClauses.length}`);
      }
    }
    expect(mismatches).toEqual([]);
  });

  it('DB2 (all ancientDharanis & lexiconEntries): zero dz digraphs, zero tennṛ, Heart Sūtras have pāragate (not para gate), zero svāha/svahā/svaha typos, clean lexiconEntries', () => {
    const dzHits: string[] = [];
    const tennrHits: string[] = [];
    const svahaHits: string[] = [];
    const heartParaGateHits: string[] = [];
    const titleTagHits: string[] = [];

    for (const r of db2.ancientDharanis) {
      if (/<cb:tt|<p\b/i.test(r.dharaniTitle || '')) {
        titleTagHits.push(`${r.id}: ${r.dharaniTitle}`);
      }
      const iast = String(r.reconstructedIast || '');
      if (!iast) continue;

      if (/(?:^|[\s|])dz|dz[aāiīuūeēoō]/i.test(iast)) dzHits.push(`${r.id}: ${iast.slice(0, 100)}`);
      if (/tennṛ/i.test(iast)) tennrHits.push(`${r.id}: ${iast.slice(0, 100)}`);
      if (/(?<!\p{L})sv(?:āha|ahā|aha)(?!\p{L})/iu.test(iast)) svahaHits.push(r.id);

      if (/^T08n025[01235]_/.test(r.id)) {
        if (/\bpara\s+gate\b/i.test(iast) || !/pāragate/i.test(iast)) {
          heartParaGateHits.push(`${r.id}: ${iast}`);
        }
      }
    }

    expect(titleTagHits).toEqual([]);
    expect(dzHits).toEqual([]);
    expect(tennrHits).toEqual([]);
    expect(svahaHits).toEqual([]);
    expect(heartParaGateHits).toEqual([]);

    const badLex: string[] = [];
    for (const lex of db2.lexiconEntries) {
      const iast = String(lex.iast || '');
      const deva = String(lex.devanagari || '');
      if (lex.id === 'T54n2133B_0009' && /divaaḥ/i.test(iast)) {
        badLex.push(`${lex.id}: ${iast}`);
      }
      if (/[（）？]/.test(iast) || /[（）？]/.test(deva)) {
        badLex.push(`${lex.id}: ${iast || deva}`);
      }
    }
    expect(badLex).toEqual([]);
  });
});

/* ============================================================================
 * 3. DB4, DB6, DB9, DB13, DB15, DB16, DB26, GRETIL, Curated & Lexicon Hygiene
 * ========================================================================== */
describe('3. Cross-Database (DB4–DB26, GRETIL, Curated, Lexicon) Scholarly Hygiene Invariants', () => {
  it('DB4 (84000): preserves Parṇaśabarī & canonical Sanskrit dhāraṇīs while blocking all English prose sentences and svāha typos', () => {
    const db4 = readJson<{
      records: Array<{ utId: string; mantras?: Array<{ id?: string; sanskritIast?: string }> }>;
    }>('public/data/tier1/db4_84000.json');

    const englishLeaks: string[] = [];
    const svahaHits: string[] = [];
    const englishProseRe =
      /\b(?:Frighten|Paralyze|their mouths|knowledge declaring|different garbs|Svāhā to|Bring forth|Destroy the|Protect me|May all|Listen to|Cook,\s*cook|Hurry,\s*hurry|savioress|Dance,\s*dance|Chop,\s*chop|Murder,\s*murder|Black Acala|White Acala|Support,\s*support|Quick,\s*quick|Splendorous)\b/i;

    const byUt = new Map(db4.records.map((r) => [r.utId, r]));
    // Verify the 3 pure canonical Sanskrit dhāraṇīs falsely deleted earlier are preserved!
    const parnasabariMantras = (byUt.get('UT22084-090-003-1810')?.mantras || [])
      .map((m) => String(m.sanskritIast || ''))
      .join(' ');
    expect(parnasabariMantras).toMatch(/parṇaśabare/i);
    expect(parnasabariMantras).toMatch(/cure\s+cure/i);

    const ut50Mantras = (byUt.get('UT22084-050-003-33107')?.mantras || [])
      .map((m) => String(m.sanskritIast || ''))
      .join(' ');
    expect(ut50Mantras).toMatch(/vīryanirhāra\s+cure/i);

    const ut902Mantras = (byUt.get('UT22084-090-002-842')?.mantras || [])
      .map((m) => String(m.sanskritIast || ''))
      .join(' ');
    expect(ut902Mantras).toMatch(/are\s+araṇe\s+bale/i);

    for (const rec of db4.records) {
      for (const m of rec.mantras || []) {
        const s = String(m.sanskritIast || '').trim();
        if (!s) continue;
        if (englishProseRe.test(s)) {
          englishLeaks.push(`${rec.utId}/${m.id || ''}: ${s.slice(0, 80)}`);
        }
        if (/(?<!\p{L})sv(?:āha|ahā)(?!\p{L})/iu.test(s)) {
          svahaHits.push(`${rec.utId}/${m.id || ''}`);
        }
      }
    }
    expect(englishLeaks).toEqual([]);
    expect(svahaHits).toEqual([]);
  });

  it('DB3 & DB5: zero detached pha ṭ in DB3 and zero GRETIL running-header sigla (Tbh/Mvts/Tss) in DB5', () => {
    const db3 = readJson<{
      dharaniSamgrahaSections?: Array<{ sectionNumber: number; extractedMantras?: string[] }>;
    }>('public/data/tier1/db3_dsbc_gretil.json');
    const sec60 = (db3.dharaniSamgrahaSections || []).find((s) => s.sectionNumber === 60);
    expect(sec60).toBeDefined();
    expect((sec60!.extractedMantras || []).join(' ')).not.toMatch(/\bpha\s+ṭ\b/i);

    const db5 = readJson<{
      records?: Array<{ id?: string; sampleSegments?: string[] }>;
    }>('public/data/tier1/db5_buddhanexus.json');
    const db5Bad: string[] = [];
    for (const r of db5.records || []) {
      for (const seg of r.sampleSegments || []) {
        if (/\b(?:Mvts|Tbh|VMv|BrhUp|ChUp|Tss)\b/.test(seg)) {
          db5Bad.push(`${r.id}: ${seg.slice(0, 60)}`);
        }
      }
    }
    expect(db5Bad).toEqual([]);
  });

  it('DB6 (SARIT): zero <locus> XML tags leaked in JSON text', () => {
    const rawDb6 = fs.readFileSync(path.join(ROOT, 'public/data/tier1/db6_sarit.json'), 'utf8');
    expect(/<\/?locus\b/i.test(rawDb6), 'XML <locus> tag leaked in db6_sarit.json').toBe(false);
  });

  it('DB9 (rKTs) & Cat5 DB9: zero EWTS +-stripping corruptions (saiñapra/badhocisvāhā) and cat5-db9-D0657#3 has lakṣmī (not lakṣma)', () => {
    const db9 = readJson<{
      zungduEtextEntries: Array<{ id: string; extractedMantraIast?: string }>;
    }>('public/data/tier23/db9_rkts.json');
    const ewtsCorruptions: string[] = [];
    for (const e of db9.zungduEtextEntries) {
      const s = String(e.extractedMantraIast || '');
      if (/saiñapra|badhocisvāhā/i.test(s)) {
        ewtsCorruptions.push(`${e.id}: ${s.slice(0, 100)}`);
      }
    }
    expect(ewtsCorruptions).toEqual([]);

    const cat5Db9 = readJson<{
      entries: Array<{ id: string; mantras?: Array<{ iast?: string }> }>;
    }>('public/data/tier5/cat5_db9_rkts_tantra_ext.json');
    const d657 = cat5Db9.entries.find((e) => e.id === 'cat5-db9-D0657');
    expect(d657).toBeDefined();
    const joinedMantra3 = String(d657!.mantras?.[2]?.iast || '');
    expect(joinedMantra3).toContain('lakṣmī');
    expect(joinedMantra3).not.toMatch(/\blakṣma\b/);
  });

  it('DB13 (Japan Mikkyō Siddhaṃ): flagship sutras repaired (T19n1002 ma hā mu drā, T20n1078 cu nde, T20n1061 mantra, T19n0974B no svā hāsamapta) and zero <cb:tt> in titles', () => {
    const db13 = readJson<{
      taishoSiddhamRecords: Array<{
        id: string;
        xmlId: string;
        workTitle?: string;
        blockTitle?: string;
        iastClauses?: string[];
      }>;
    }>('public/data/tier4/db13_jp_mikkyo_siddham.json');

    const byId = new Map(db13.taishoSiddhamRecords.map((r) => [r.id, r]));

    const t1002 = (byId.get('T19n1002_tt_1')?.iastClauses || []).join(' ');
    expect(t1002).not.toContain('ma hā pro');
    expect(t1002).toMatch(/ma\s*hā\s*mu\s*drā/i);

    const t1078 = (byId.get('T20n1078_tt_1')?.iastClauses || []).join(' ');
    expect(t1078).not.toContain('cā ddhe');
    expect(t1078).toMatch(/cu\s*nde/i);

    const t1061 = (byId.get('T20n1061_tt_1')?.iastClauses || []).join(' ');
    expect(t1061).not.toMatch(/\bvantra\b/i);

    const t0974b = (byId.get('T19n0974B_tt_1')?.iastClauses || []).join(' ');
    expect(t0974b).not.toContain('svā hāsamapta');

    const tagHits: string[] = [];
    for (const r of db13.taishoSiddhamRecords) {
      if (/<cb:tt/i.test(`${r.workTitle || ''} ${r.blockTitle || ''}`)) {
        tagHits.push(r.id);
      }
    }
    expect(tagHits).toEqual([]);
  });

  it('DB15 (Shingon / VisibleMantra): zero web-scrape/video-title noise, zero ASCII om, and complete unbroken flagship mantras (vm-vairocana, vm-vajrasattva, vm-arapacana, vm-three-refuges)', () => {
    const db15 = readJson<{
      visibleMantraRecords: Array<{ id: string; slug: string; mantrasIast?: string[] }>;
      shingonCycleRecords: Array<{ id: string; iast?: string }>;
    }>('public/data/tier4/db15_shingon_visiblemantra.json');

    const noiseRe =
      /oṃ devas white|For example to increase life use:|dziwanateye|beh ka dze-yah|bazara aratanno|sowaka|sowa ha|Amitāyus\s*:|Calligraphy Video|Meditating on Arapacana|\bCausation\b/i;
    const badHits: string[] = [];
    const byId = new Map(db15.visibleMantraRecords.map((r) => [r.id, r]));

    for (const r of db15.visibleMantraRecords) {
      for (const m of r.mantrasIast || []) {
        if (noiseRe.test(m) || /(?<!\p{L})om(?!\p{L})/iu.test(m)) {
          badHits.push(`${r.id}: ${m.slice(0, 80)}`);
        }
      }
    }
    for (const r of db15.shingonCycleRecords) {
      const m = String(r.iast || '');
      if (noiseRe.test(m) || /(?<!\p{L})om(?!\p{L})/iu.test(m)) {
        badHits.push(`${r.id}: ${m.slice(0, 80)}`);
      }
    }
    expect(badHits).toEqual([]);

    expect((byId.get('vm-arapacana')?.mantrasIast || []).join(' ')).toMatch(/a\s+ra\s+pa\s+ca\s+na/i);
    expect((byId.get('vm-vairocana')?.mantrasIast || []).join(' ')).toMatch(/ma\s*hā\s*mu\s*drā/i);
    expect((byId.get('vm-vajrasattva')?.mantrasIast || []).join(' ')).toMatch(/ti\s*ṣṭha\s+dṛ\s*ḍho/i);
    expect((byId.get('vm-three-refuges')?.mantrasIast || []).join(' ')).toMatch(/sa[ṅṃ]ghaṃ\s+śaraṇaṃ\s+gacchāmi/i);
  });

  it('DB16 & GRETIL: zero Mvsts/Mvts/Tbh/VMv/BrhUp/gbm/Q: siglum leaks, zero ASCII om, zero svāha/svahā typos, and GRETIL Heart Sūtra prajñāpāramitāyai', () => {
    const gretilBad: string[] = [];
    const siglumRe = /\b(?:Mvsts|Mvts|gbm|Tbh|VMv|BrhUp|BrhUpBh|ChUp|ChUpBh|Svp|SjDh|BhStc|MKm)\b|(?:^|\s)Q:/;
    const asciiOmRe = /(?<!\p{L})om(?!\p{L})/iu;
    const badSvahaRe = /(?<!\p{L})sv(?:āha|ahā)(?!\p{L})/iu;

    for (const rec of [...AUTHORITATIVE_GRETIL_RECORDS, ...ALL_GRETIL_MANTRA_RECORDS]) {
      const recAny = rec as unknown as Record<string, unknown>;
      const texts = [
        ...(Array.isArray(recAny.extractedVerses) ? (recAny.extractedVerses as string[]) : []),
        ...(Array.isArray(recAny.mantraVerses) ? (recAny.mantraVerses as string[]) : []),
        ...(Array.isArray(recAny.extractedMantras) ? (recAny.extractedMantras as string[]) : []),
        ...(Array.isArray(recAny.verses) ? (recAny.verses as string[]) : []),
      ];
      for (const t of texts) {
        const s = String(t || '');
        if (siglumRe.test(s) || asciiOmRe.test(s) || badSvahaRe.test(s) || /prajāpāramitāyai/i.test(s)) {
          gretilBad.push(`${String(recAny.id || recAny.fileName || '')}: ${s.slice(0, 70)}`);
        }
      }
    }
    expect(gretilBad).toEqual([]);

    const db16Files = [
      'public/data/tier4/db16_sanskrit_tantra_ext.json',
      'public/data/tier5/cat5_db16_sanskrit_ext_p1.json',
      'public/data/tier5/cat5_db16_sanskrit_ext_p2.json',
      'public/data/tier5/cat5_db16_sanskrit_ext_p3.json',
    ];
    const db16Bad: string[] = [];
    for (const f of db16Files) {
      const raw = readJson<Record<string, unknown>>(f);
      const visit = (node: unknown, ctx: string) => {
        if (!node) return;
        if (Array.isArray(node)) {
          node.forEach((x, idx) => visit(x, `${ctx}[${idx}]`));
          return;
        }
        if (typeof node === 'object') {
          const obj = node as Record<string, unknown>;
          for (const key of ['iast', 'extractedMantras', 'mantrasIast', 'sanskritIast']) {
            const val = obj[key];
            if (typeof val === 'string') {
              if (siglumRe.test(val) || asciiOmRe.test(val) || badSvahaRe.test(val)) {
                db16Bad.push(`${f}:${ctx}.${key}: ${val.slice(0, 70)}`);
              }
            } else if (Array.isArray(val)) {
              for (const item of val) {
                const s = typeof item === 'string' ? item : String((item as Record<string, unknown>)?.iast || '');
                if (s && (siglumRe.test(s) || asciiOmRe.test(s) || badSvahaRe.test(s))) {
                  db16Bad.push(`${f}:${ctx}.${key}: ${s.slice(0, 70)}`);
                }
              }
            }
          }
          for (const [k, v] of Object.entries(obj)) {
            if (k !== 'iast' && k !== 'extractedMantras' && k !== 'mantrasIast' && k !== 'sanskritIast') {
              if (v && typeof v === 'object') visit(v, `${ctx}.${k}`);
            }
          }
        }
      };
      visit(raw, '');
    }
    expect(db16Bad).toEqual([]);
  });

  it('DB20 & DB29: zero &nbsp; in db20_lexicon_enrichment.json, zero ASCII om in DB20 DCS stanzas, zero aaḥ in DB29 sf253', () => {
    const db20EnrichRaw = fs.readFileSync(
      path.join(ROOT, 'public/data/tier5/db20_lexicon_enrichment.json'),
      'utf8'
    );
    expect(/&nbsp;/i.test(db20EnrichRaw), '&nbsp; leaked in db20_lexicon_enrichment.json').toBe(false);

    const db20 = readJson<{ dcsBuddhistStanzas?: Array<{ id?: string; iast?: string }> }>(
      'public/data/tier5/db20_sanskrit_lexicons.json'
    );
    for (const st of db20.dcsBuddhistStanzas || []) {
      expect(String(st.iast || '')).not.toMatch(/(?<!\p{L})om(?!\p{L})/iu);
    }

    const db29 = readJson<{ turfanSfRecords?: Array<{ id?: string; verses?: Array<{ iast?: string }> }> }>(
      'public/data/tier5/db29_turfan_silkroad.json'
    );
    const sf253 = (db29.turfanSfRecords || []).find((r) => String(r.id || '').includes('sf253'));
    expect(sf253).toBeDefined();
    expect((sf253!.verses || []).map((v) => v.iast || '').join(' ')).not.toContain('aaḥ');
  });

  it('DB26 (BDRC / OpenPecha p1–p3): zero <sic> XML tags leaked in titles or payloads', () => {
    for (const part of ['p1', 'p2', 'p3']) {
      const raw = fs.readFileSync(
        path.join(ROOT, `public/data/tier5/db26_bdrc_openpecha_${part}.json`),
        'utf8'
      );
      expect(/<\/?sic\b/i.test(raw), `XML <sic> tag leaked in db26_${part}`).toBe(false);
    }
  });

  it('Curated Corpus (src/data/corpus/*): fixes Mahāśrī, Vajravidāraṇa, Āryatārā, Mārīcī, Cintāmaṇicakra, Ekādaśamukha, Guhyadhātukaraṇḍa', () => {
    const byId = new Map(BASELINE_CURATED_DHARANIS.map((d) => [d.id, d]));

    const mahasri = byId.get('sri-mahadevi-dharani')!;
    expect(mahasri).toBeDefined();
    const mahasriIast = mahasri.verses.map((v) => v.iast).join(' ');
    expect(mahasriIast).not.toMatch(/mahā-?kleśe/i);
    expect(mahasriIast).not.toMatch(/namo\s+śrī-?mahādevyāya/i);

    const vajravidarana = byId.get('vajravidarana-dharani')!;
    expect(vajravidarana).toBeDefined();
    const vvIast = vajravidarana.verses.map((v) => v.iast).join(' ');
    expect(vvIast).toMatch(/caṇḍa-?vajrapāṇaye/i);
    expect(vvIast).not.toMatch(/candravajrapāṇaye/i);

    const tara = byId.get('aryatara-mulamantra')!;
    expect(tara).toBeDefined();
    const taraZh = tara.verses.map((v) => v.tangChinese).join(' ');
    expect(taraZh).not.toContain('多。都多。都');
    expect(taraZh).toContain('多咧');

    const marici = byId.get('marici-dharani')!;
    expect(marici).toBeDefined();
    const mariciZh = marici.verses.map((v) => v.tangChinese).join(' ');
    expect(mariciZh).not.toContain('摩利支玉');

    const cintamani = byId.get('cintamanicakra-dharani')!;
    expect(cintamani).toBeDefined();
    const cmZh = cintamani.verses.map((v) => v.tangChinese).join(' ');
    const cmIast = cintamani.verses.map((v) => v.iast).join(' ');
    expect(cmZh).not.toContain('篅囉');
    expect(cmIast).not.toContain('ākarṣāya');

    const ekadasa = byId.get('ekadasamukha-avalokitesvara-dharani')!;
    expect(ekadasa).toBeDefined();
    const ekZh = ekadasa.verses.map((v) => v.tangChinese).join(' ');
    expect(ekZh).not.toContain('।');

    const guhya = byId.get('guhyadhatukaranda-dharani')!;
    expect(guhya).toBeDefined();
    const guhyaIast = guhya.verses.map((v) => v.iast).join(' ');
    expect(guhyaIast).toContain('maṇḍalālaṃkārālaṃkṛte');
    expect(guhyaIast).not.toContain('maṇḍālaṃkārālaṃkṛte');
  });

  it('Sanskrit Lexicon (sanskrit-lexicon-v1.json & SANSKRIT_CORE_LEXICON): zero HTML entities, zero MW noise glosses, zero pure-English zh slots', () => {
    const extLex = readJson<Record<string, [string, string?, string?]>>(
      'public/corpus/sanskrit-lexicon-v1.json'
    );
    const htmlEntityRe = /&(?:amp|quot|lt|gt|apos|#\d+);/i;
    const mwNoiseRe =
      /\b(?:name of a (?:yoginī|rākṣasī|yakṣa|yakṣiṇī|nāga|demon|king|river|mountain|sage|town|prince)|one who has no wife|oh!\s*fie!|ivory-worker|O a star \/ in a star)\b/i;
    const hasCjkRe = /[\u3400-\u9fff\u{20000}-\u{323af}]/u;

    const entityHits: string[] = [];
    const noiseHits: string[] = [];
    const pureEnZhHits: string[] = [];

    for (const [label, dict] of [
      ['core', SANSKRIT_CORE_LEXICON],
      ['ext', extLex],
    ] as const) {
      for (const [k, tuple] of Object.entries(dict)) {
        const zh = String(tuple[0] || '').trim();
        const en = String(tuple[1] || '').trim();
        if (htmlEntityRe.test(zh) || htmlEntityRe.test(en)) {
          entityHits.push(`${label}:${k}`);
        }
        if (mwNoiseRe.test(zh) || mwNoiseRe.test(en)) {
          noiseHits.push(`${label}:${k} => ${zh} | ${en}`);
        }
        if (zh && !hasCjkRe.test(zh) && /[a-zA-Z]{3,}/.test(zh)) {
          pureEnZhHits.push(`${label}:${k} => ${zh}`);
        }
      }
    }

    expect(entityHits).toEqual([]);
    expect(noiseHits.slice(0, 20)).toEqual([]);
    expect(pureEnZhHits.slice(0, 20)).toEqual([]);
  });
});

/* ============================================================================
 * 4. Frontend Phonetics, Transliteration, IPA, Prosody, Alignment & Provenance
 * ========================================================================== */
describe('4. Frontend Linguistic, IPA, Transliteration, Alignment, Provenance & CSS Invariants', () => {
  it('IPA-1: Standalone labial bījas (oṃ, hūṃ, bhrūṃ, trūṃ) NEVER assimilate across word boundaries', () => {
    expect(iastToIpa('oṃ namaḥ')).toMatch(/^oːm\s+n̪/);
    expect(iastToIpa('oṃ namaḥ')).not.toMatch(/^oːn̪/);
    expect(iastToIpa('oṃ tāre')).toMatch(/^oːm\s+t̪/);
    expect(iastToIpa('oṃ gate')).toMatch(/^oːm\s+ɡ/);
    expect(iastToIpa('oṃ gate')).not.toMatch(/^oːŋ/);
    expect(iastToIpa('hūṃ trūṃ')).toMatch(/^ɦuːm\s+t̪ɾuːm/);

    const omSyl = analyzeSanskritProsody('oṃ namaḥ')[0];
    expect(omSyl.ipa).toMatch(/^oːm$/);
  });

  it('IPA-2 & CSS Font: Candrabindu nasalization is distinct in IPA, and IPA classes use Gentium Plus (--font-iast), NOT JetBrains Mono', () => {
    const candraIpa = iastToIpa('am\u0310');
    expect(candraIpa).toContain('\u0303');
    expect(candraIpa).not.toContain('m̃');

    const readerCss = fs.readFileSync(path.join(ROOT, 'src/styles/reader.css'), 'utf8');
    const baseCss = fs.readFileSync(path.join(ROOT, 'src/styles/base.css'), 'utf8');

    const scriptIpaRule = readerCss.match(/\.script-content-ipa\s*\{[^}]*\}/)?.[0] || '';
    expect(scriptIpaRule).toContain('var(--font-iast)');
    expect(scriptIpaRule).not.toContain('var(--font-mono)');

    const sylIpaRule = readerCss.match(/\.syl-ipa\s*\{[^}]*\}/)?.[0] || '';
    expect(sylIpaRule).toContain('var(--font-iast)');
    expect(sylIpaRule).not.toContain('var(--font-mono)');

    const baseIpaRule = baseCss.match(/\.ipa-text\s*\{[^}]*\}/)?.[0] || '';
    expect(baseIpaRule).toContain('var(--font-iast)');
    expect(baseIpaRule).not.toContain('var(--font-mono)');
  });

  it('T1/T2/T3/T4: Alternate Siddhaṃ vowels U+115D8..DB, Vedic ळ↔ḻ round-trip, slp1ToIast m̐ (no ँ), cleanEditorialIast & Sitā adapter preservation', () => {
    // T1: Unicode 8.0 alternate Siddhaṃ vowels
    expect(siddhamToIast('\u{115D8}\u{115D9}\u{115DA}\u{115DB}')).toBe('iiīu');
    expect(siddhamUnicodeToSlp1('\u{115D8}\u{115D9}\u{115DA}\u{115DB}')).not.toMatch(
      /[\u{11580}-\u{115FF}]/u
    );

    // T2: Devanāgarī ळ -> ḻ round-trip (must not corrupt into vocalic ऌ)
    const iastLa = devanagariToIast('मीळ्ह');
    expect(iastLa).toContain('ḻ');
    expect(iastToDevanagari(iastLa)).not.toContain('ऌ');

    // T3: slp1ToIast must emit Latin combining candrabindu m̐ (U+0310), never Devanāgarī ँ (U+0901)
    expect(slp1ToIast('hU~')).toBe('hūm\u0310');
    expect(slp1ToIast('hU~')).not.toContain('ँ');

    // T4: Editorial IAST cleaning, ॐ ligature after (, bare consonant + ṃ, and Sitā preservation
    expect(cleanEditorialIast('tāl\u0310')).not.toBe('tālm\u0310');
    expect(iastToDevanagari('(oṃ)')).toContain('ॐ');
    expect(iastToSiddham('om')).toMatch(/^𑖌[𑖽𑖼]$/u);
    expect(iastToSiddham('kṃ')).not.toBe('𑖎𑖽');
    expect(cleanAndExpandSanskritMantraIast('oṃ Sitā ca tārā svāhā')).toMatch(/sitā/i);
  });

  it('IPA-3 (Legacy Engine Safety): zero Myanmar ဉ (U+1009) in src/core/prosody.ts, intact kṣ cluster, no double-length ːː on avagraha', () => {
    const legacyProsodySrc = fs.readFileSync(path.join(ROOT, 'src/core/prosody.ts'), 'utf8');
    expect(legacyProsodySrc.includes('\u1009'), 'Myanmar ဉ (U+1009) found in src/core/prosody.ts').toBe(false);

    const lakshmiSyls = syllabifySlp1Word('lakzmI').map(
      (s) => `${s.onset}${s.vowel}${s.coda}${s.mod}`
    );
    expect(lakshmiSyls).not.toContain('lak');

    expect(legacySlp1ToIpa("so'ham")).not.toContain('ːː');
  });

  it('PHON-1 (Modern Mandarin Phonetic Matrix): distinguishes ki/ke, te/ti, hi/he and prevents word-final -hum -> 吽', () => {
    const ki = mapSyllableToChinesePhonetics('ki').modernZh;
    const ke = mapSyllableToChinesePhonetics('ke').modernZh;
    expect(ki).not.toBe(ke);

    const te = mapSyllableToChinesePhonetics('te').modernZh;
    const ti = mapSyllableToChinesePhonetics('ti').modernZh;
    expect(te).not.toBe(ti);

    const hi = mapSyllableToChinesePhonetics('hi').modernZh;
    const he = mapSyllableToChinesePhonetics('he').modernZh;
    expect(hi).not.toBe(he);

    const bahum = generateVerseChinesePhonetics('bahum', false).modernPhoneticZh;
    expect(bahum).not.toContain('吽');
  });

  it('PROS-1 (Pāṇinian Prosody): word-final single consonant before initial vowel is laghu, standalone consonant never fabricates vowel a', () => {
    const punarApi = analyzeSanskritProsody('punar api');
    const nar = punarApi.find((s) => s.iast === 'nar');
    expect(nar).toBeDefined();
    expect(nar!.weight).toBe('laghu');

    const bareT = analyzeSanskritProsody('ṭ');
    expect(bareT.every((s) => s.vowel !== 'a')).toBe(true);
  });

  it('ALIGN-1 (Classical Chinese Playback Alignment): aligns vidhvaṃsanakarīṃ + 尾特吻娑曩迦哩寅 with zero off-by-one shift', () => {
    const syls = analyzeSanskritProsody('vidhvaṃsanakarīṃ');
    const aligned = alignClassicalTranslitToSyllables('尾特吻娑曩迦哩寅', syls).filter(
      (t) => t.kind === 'token'
    );
    const bySylIdx = new Map<number, string>();
    for (const tok of aligned) {
      const prev = bySylIdx.get(tok.firstSylIndex) || '';
      bySylIdx.set(tok.firstSylIndex, prev + tok.text);
    }
    const mapped = syls.map((s) => `${s.iast}:${bySylIdx.get(s.index) || ''}`);
    expect(mapped).toEqual([
      'vi:尾',
      'dhvaṃ:特吻',
      'sa:娑',
      'na:曩',
      'ka:迦',
      'rīṃ:哩寅',
    ]);
  });

  it('PROV-4 (Mixed Provenance Segments): handles ॐ and trailing Siddhaṃ virāma 𑖿 cleanly with zero off-by-one shifts or ASCII hyphen tofu leaks', () => {
    const mixedVerse: DharaniVerse = {
      id: 'reg-prov4-test',
      index: 1,
      iast: 'oṃ sarva-tathāgata-hṛdaya phaṭ',
      classicalTranslitZh: '唵 薩嚩怛他孽多紇哩馱耶 泮吒',
      modernPhoneticZh: '',
      meaningZh: '嗡，一切如来心，摧破！',
      meaningEn: 'Oṃ, heart of all Tathāgatas, phaṭ!',
      words: [],
      originalIastTokens: ['oṃ', 'phaṭ'],
      fieldSources: {
        iast: 'mixed',
        siddham: 'mixed',
        devanagari: 'mixed',
        classicalTranslitZh: 'db-original',
        modernPhoneticZh: 'derived-reference',
        ipa: 'derived-reference',
        prosody: 'derived-reference',
        meaningZh: 'derived-reference',
        meaningEn: 'derived-reference',
        words: 'derived-reference',
      },
    };

    const devSegs = resolveVerseMixedSegments(mixedVerse, 'devanagari', false);
    const omSeg = devSegs.find((s) => s.text.includes('ॐ'));
    expect(omSeg).toBeDefined();
    expect(omSeg!.origin).toBe('db-original');

    const sidSegs = resolveVerseMixedSegments(mixedVerse, 'siddham', false);
    const joinedSid = sidSegs.map((s) => s.text).join('');
    expect(joinedSid).not.toContain('-');
    expect(sidSegs.some((s) => s.origin === 'db-original')).toBe(true);
    expect(sidSegs.some((s) => s.origin === 'derived-reference')).toBe(true);

    // #44 P3: standalone vowelless consonant virāma (`oṃ ṭ svāhā`, orig: ['ṭ']) isolates cleanly
    const bareViramaVerse: DharaniVerse = {
      ...mixedVerse,
      id: 'reg-prov4-bare-virama',
      iast: 'oṃ ṭ svāhā',
      classicalTranslitZh: '唵 吒 娑嚩賀',
      originalIastTokens: ['ṭ'],
    };
    const bareSidOrig = resolveVerseMixedSegments(bareViramaVerse, 'siddham', false).filter(
      (s) => s.origin === 'db-original'
    );
    const bareDevOrig = resolveVerseMixedSegments(bareViramaVerse, 'devanagari', false).filter(
      (s) => s.origin === 'db-original'
    );
    expect(bareSidOrig.map((s) => s.text).join('').trim()).toBe('𑖘𑖿');
    expect(bareDevOrig.map((s) => s.text).join('').trim()).toBe('ट्');
  });

  it('LEX-1 (Compound Decomposition & Source Typo): decomposes vidhvaṃsanakarīṃ cleanly and fixes whoconceals', () => {
    const lexSrc = fs.readFileSync(path.join(ROOT, 'src/core/sanskrit/sanskritLexicon.ts'), 'utf8');
    expect(lexSrc.includes('whoconceals'), 'Typo whoconceals found in sanskritLexicon.ts').toBe(false);

    const analysis = analyzeSanskritWord('vidhvaṃsanakarīṃ');
    expect(analysis.meaningZh.length).toBeGreaterThan(2);
    expect(analysis.meaningZh).not.toMatch(/字门|种子字音节/);
  });

  it('CACHE-BUST & DB16 HEADERS: CORPUS_CACHE_BUCKET >= v23 (invalidates stale v22 lakṣma shards) and DB16 has 0 Title:/Source:/Published: leaks', () => {
    const ver = Number(CORPUS_CACHE_BUCKET.match(/v(\d+)$/)?.[1] || '0');
    expect(ver).toBeGreaterThanOrEqual(23);

    const db16 = readJson<{
      dsbcExtRecords?: Array<{ extractedMantrasIast?: string[] }>;
      gretilTeiRecords?: Array<{ extractedMantrasIast?: string[] }>;
      dharmaMitraRecords?: Array<{ extractedMantrasIast?: string[] }>;
    }>('public/data/tier4/db16_sanskrit_tantra_ext.json');
    const leaked: string[] = [];
    for (const list of [
      db16.dsbcExtRecords || [],
      db16.gretilTeiRecords || [],
      db16.dharmaMitraRecords || [],
    ]) {
      for (const rec of list) {
        for (const m of rec.extractedMantrasIast || []) {
          if (/^(?:Title|Source|Published)\s*:/i.test(m.trim())) leaked.push(m);
        }
      }
    }
    expect(leaked).toEqual([]);
  });
});

/* ============================================================================
 * 5. Wave-2 Root-Cause Scholarly Regression Invariants
 * ========================================================================== */
describe('5. Wave-2 Root-Cause Scholarly Regression Invariants (Errata, Reconstruction, Provenance, Align, Lexicon, Curated & DB15)', () => {
  it('W2-ERRATA & DB1 RECONSTRUCTION: locks in >=219 CBETA <cb:tt> errata, <=1 clause isolation, Shurangama phonology/segmentation, zero samyaksa regressions & F27 clause parity', () => {
    expect(CBETA_TT_CORRECTIONS.length).toBeGreaterThanOrEqual(219);

    // c25 tripura (底哩 #SD-CBE3 tṛ->tri) MUST NOT bleed onto c28 mātṛgaṇa (|28-25|=3)
    expect(lookupCbetaTtErratum('pF28p0006a1401', '底哩', '#SD-CBE3', 25)?.correctedIast).toBe('tri');
    expect(lookupCbetaTtErratum('pF28p0006a1401', '底哩', '#SD-CBE3', 28)).toBeUndefined();

    // pF28p0111b1601 c12 noteZh documents fanqie 蒲憾反 -> śubhaṃ
    const f111Erratum = lookupCbetaTtErratum('pF28p0111b1601', '戍', '#SD-A5DD', 12);
    expect(f111Erratum?.noteZh || '').toContain('蒲憾反');

    const db1 = readJson<{ records: Db1Record[] }>('public/data/tier1/db1_fangshan.json');
    const byId = new Map(db1.records.map((r) => [r.id, r]));

    // F28 Shurangama (487 clauses): Wave-2 errata & phonology/segmentation fixes
    const sita = byId.get('F28n1071_pF28p0006a1401')!;
    const zh487 = splitZhClauses(sita.plainChineseText);
    const iast487 = splitIastClauses(sita.reconstructedIast || '');
    expect(zh487.length).toBe(487);
    expect(iast487.length).toBe(487);

    expect(iast487[2]).toBe('samyaksaṃbuddha'); // v3 (never samyaksabuddha)
    expect(iast487[5]).toBe('namo loke arhatāṃ'); // v6 (never namo lokerhattāṃ)
    expect(iast487[25]).toBe('tripura nagara'); // v26 (#16 tṛ->tri)
    expect(iast487[26]).toBe('vidrāpaṇakarāya'); // v27 (#16 ṇā->ṇa)
    expect(iast487[28]).toBe('mātṛgaṇa'); // v29 (non-bleed from v26)
    expect(iast487[39]).toBe('gajakulāya'); // v40 (#16 jja->ja)
    expect(iast487[47]).toBe('samyaksaṃbuddhāya'); // v48
    expect(iast487[75]).toBe('akālaṃ mṛtyuparitrāṇakarīṃ'); // v76 (#16 ṇā->ṇa)
    expect(iast487[91]).toBe('mahā caṇḍāṃ'); // v92 (<note>引</note>)
    expect(iast487[126]).toBe('śaśiprabhāṃ ityete'); // v127 (蒲憾反)
    expect(iast487[131]).toBe('ṛṣigaṇa praśastāya'); // v132 (#16 ṇā->ṇa + #24)
    expect(iast487[147]).toBe('paravidyā saṃbhakṣaṇakara'); // v148 (#16 ṇā->ṇa)
    expect(iast487[179]).toBe('koṭī śatasahasra netre'); // v180 (甯怛𡃤->netre)
    expect(iast487[182]).toBe('tribhuvana maṇḍala'); // v183 (#16 tṛ->tri)
    expect(iast487[222]).toBe('jīvitāhāriṇyā'); // v223
    expect(iast487[223]).toBe('rudhirāhāriṇyā'); // v224
    expect(iast487[256]).toBe('mātṛgaṇa sahīyāya'); // v257 (#16 ṇā->ṇa)
    expect(iast487[322]).toBe('sarva garuḍebhyaḥ phaṭ'); // v323 (#16 de->ḍe)
    expect(iast487[323]).toBe('sarva gandharvebhyaḥ phaṭ'); // v324 (巘達吠->gandharve)
    expect(iast487[331]).toBe('sarva kumbhāṇḍebhyaḥ phaṭ'); // v332 (#16 mbha->mbhā)
    expect(iast487[345]).toBe('caturbhaginībhyaḥ phaṭ'); // v346 (#16 gni->ginī)
    expect(iast487[379]).toBe('majjāhārā'); // v380 (#16 rja->jjā)
    expect(iast487[435]).toBe('jaṅghāśūlaṃ'); // v436 (#16 jā->ja, ṅgha->ṅghā)
    expect(iast487[462]).toBe('yāvaddvādaśayojanābhyantareṇa'); // v463 (#16 ḍa->ṇa)
    expect(iast487[463]).toBe('sīmābandhaṃ karomi'); // v464
    expect(iast487[464]).toBe('diśābandhaṃ karomi'); // v465
    expect(iast487[466]).toBe('tejobandhaṃ karomi'); // v467
    expect(iast487[474]).toBe('vera vajradhare'); // v475 (#16 dhā->dha)
    expect(iast487[484]).toBe('samyaksaṃbuddhāya'); // v485
    expect(iast487[485]).toBe('siddhyantu mantrapadā'); // v486

    // Zero DB1-wide samyaksa (missing ṃ) regressions across all 739 records
    const samyaksaRegressions = db1.records
      .filter((r) => /samyaksa(?:\s|buddh)/i.test(r.reconstructedIast || ''))
      .map((r) => r.id);
    expect(samyaksaRegressions).toEqual([]);

    // Non-F28 DB1 exact 1:1 clause parity: F27n1048 (476:476), F27n1050 (95:95), F27n1064 (71:71)
    const f1048 = byId.get('F27n1048_pF27p0390a2801')!;
    expect(splitZhClauses(f1048.plainChineseText).length).toBe(476);
    expect(splitIastClauses(f1048.reconstructedIast || '').length).toBe(476);

    const f1050 = byId.get('F27n1050_pF27p0400a0401')!;
    expect(splitZhClauses(f1050.plainChineseText).length).toBe(95);
    expect(splitIastClauses(f1050.reconstructedIast || '').length).toBe(95);
    expect(f1050.reconstructedIast).toContain('mahālakuṭadharāya');
    expect(f1050.reconstructedIast).toContain('dharaṇīndreśvara');

    const f1064 = byId.get('F27n1064_pF27p0507a0301')!;
    expect(splitZhClauses(f1064.plainChineseText).length).toBe(71);
    expect(splitIastClauses(f1064.reconstructedIast || '').length).toBe(71);
    expect(f1064.reconstructedIast).toContain('mahālakuṭadharāya svāhā');
  });

  it('W2-PROVENANCE & ALIGNMENT: 0 false-green erratum provenance, 原刻异文 preserved on all-erratum verses, Unicode 8.0 stone glyphs preserved, and sarva / C+ṛ / bhyaḥ phaṭ alignment', () => {
    const sitaAdapted = TWELVE_DATABASES_ADAPTED_DHARANIS.find(
      (e) => e.id === 'db1-fangshan-F28n1071_pF28p0006a1401'
    )!;
    expect(sitaAdapted).toBeDefined();

    // All-erratum derived verses (v86, v223, v363, v432, v440) explicitly record 原刻异文 in tangNoteZh
    for (const vNum of [86, 223, 363, 432, 440]) {
      const v = sitaAdapted.verses[vNum - 1];
      expect(v.tangNoteZh || '', `Missing 原刻异文 on v${vNum}`).toContain('原刻异文');
    }

    // Unicode 8.0 stone Siddhaṃ alt glyphs (𑗜/𑗝/𑖼) preserved in siddhamOriginal on mixed verses
    const altGlyphCount = sitaAdapted.verses.filter((v) =>
      /[\u{115DC}\u{115DD}\u{115BC}]/u.test(v.siddhamOriginal || '')
    ).length;
    expect(altGlyphCount).toBeGreaterThanOrEqual(15);

    // Mid-clause token must never jump back to akṣara 0 under strictVerbatim matching (v7 nna guard)
    const v7Strict = matchIastOriginalAksharaFlags('namaḥ srotāpannānāṃ', ['sro', 'pa', 'nna'], {
      strictVerbatim: true,
    });
    expect(v7Strict.aksharaFlags[0]).toBe(false);
    expect(v7Strict.matchedAksharaByToken.get(2)).toBeUndefined();

    // translitPlaybackAlign: sarva (1-char sar), bhyaḥ phaṭ (non-split), and C+ṛ (2-char vocalic liquid)
    const alignMap = (zh: string, iast: string) => {
      const syls = analyzeSanskritProsody(iast);
      const aligned = alignClassicalTranslitToSyllables(zh, syls).filter((t) => t.kind === 'token');
      const bySyl = new Map<number, string>();
      for (const tok of aligned) {
        bySyl.set(tok.firstSylIndex, (bySyl.get(tok.firstSylIndex) || '') + tok.text);
      }
      return syls.map((s) => `${s.iast}:${bySyl.get(s.index) || ''}`);
    };
    expect(alignMap('薩嚩提吠毗藥癹吒', 'sarva devebhyaḥ phaṭ')).toEqual([
      'sar:薩',
      'va:嚩',
      'de:提',
      've:吠',
      'bhyaḥ:毗藥',
      'phaṭ:癹吒',
    ]);
    expect(alignMap('訖㗚擔尾你琰', 'kṛtāṃ vidyāṃ')).toEqual([
      'kṛ:訖㗚',
      'tāṃ:擔',
      'vi:尾',
      'dyāṃ:你琰',
    ]);
    expect(alignMap('薩嚩櫱嚕妳毗藥癹吒', 'sarva garuḍebhyaḥ phaṭ')).toEqual([
      'sar:薩',
      'va:嚩',
      'ga:櫱',
      'ru:嚕',
      'ḍe:妳',
      'bhyaḥ:毗藥',
      'phaṭ:癹吒',
    ]);
  });

  it('W2-LEXICON 487-VERSE SHARD GATE: 0 MT traps, 0 dhatu_mantra fallbacks, 0 empty EN/ZH across all 487 live Shurangama verses in shard-12db.json', () => {
    const extLex = readJson<Record<string, [string, string?, string?]>>(
      'public/corpus/sanskrit-lexicon-v1.json'
    );
    hydrateExtendedSanskritLexicon(extLex);

    const shard12 = readJson<DharaniEntry[]>('public/corpus/shard-12db.json');
    const shur = shard12.find((e) => e.id === 'db1-fangshan-F28n1071_pF28p0006a1401')!;
    expect(shur).toBeDefined();
    expect(shur.verses.length).toBe(487);

    const mtTrapRe =
      /字门|种子字音节|活期|权利|出租|活该|忍不住|喳喳|粗放|报刊|猥亵性暴露|微细坦克|巨无霸|短暂裤子|佛口婆心|军队亲们|油光光|宝衣羊毛|停车|转载|成办次品|腕级|脆弱文字|公平面色|服务天神|絮叨|尸吊|发现物|紧恶|恶障慧眼|酒席|花样|楼阁|饮料|极微|正彼|正·彼|尊尊/;
    const badVerses: string[] = [];
    const dhatuTokens: string[] = [];

    for (const v of shur.verses) {
      const zh = String(v.meaningZh || '').trim();
      const en = String(v.meaningEn || '').trim();
      if (!zh || !en || mtTrapRe.test(zh)) {
        badVerses.push(`v${v.index} [${v.iast}] => ${zh} | ${en}`);
      }
      for (const tok of String(v.iast || '').split(/\s+/).filter(Boolean)) {
        const a = analyzeSanskritWord(tok);
        if (a.sourceLayer === 'dhatu_mantra' || !a.meaningEn || !a.meaningZh) {
          dhatuTokens.push(`v${v.index}:${tok} (${a.sourceLayer}) => ${a.meaningZh} | ${a.meaningEn}`);
        }
      }
    }

    expect(badVerses).toEqual([]);
    expect(dhatuTokens).toEqual([]);

    // Spot-check flagship Wave-2 semantic glosses
    expect(shur.verses[181].meaningZh).toContain('金刚广大崇高尊'); // v182 vajrodāra
    expect(shur.verses[376].meaningZh).toContain('食胎'); // v377 garbhāhāra (not 藏楼阁)
    expect(shur.verses[398].meaningZh).toContain('影魅'); // v399 cchāya graha
  });

  it('W2-DB2, CURATED & DB15: Xuanzang 去(二合) kṣ-, T09n0262_001 20:20 saṅga, 0 divāaḥ, curated non-mixup, DB15 T19n0937 & v27 cache bust', () => {
    const db2 = readJson<{
      ancientDharanis: Db2AncientDharani[];
      lexiconEntries: Db2LexiconEntry[];
    }>('public/data/tier1/db2_taisho_ext.json');
    const byId2 = new Map(db2.ancientDharanis.map((r) => [r.id, r]));

    // T09n0262_001 Lotus Sūtra: exact 20:20 parity & canonical saṅga readings
    const t09 = byId2.get('T09n0262_001')!;
    expect(splitZhClauses(t09.dharaniTextZh).length).toBe(20);
    expect(splitIastClauses(t09.reconstructedIast || '').length).toBe(20);
    expect(t09.reconstructedIast).toContain('suāvartani');
    expect(t09.reconstructedIast).toContain('saṅgāpagate');
    expect(t09.reconstructedIast).toContain('tryadhvasaṅgatulye arate prāpte');
    expect(t09.reconstructedIast).toContain('sarvasaṅgasamatikrānte');

    // Xuanzang 去(二合) kṣ- preservation & boundary-guarded svāhā in T11n0310
    expect(byId2.get('T11n0310_010')?.reconstructedIast).toContain('arakṣasa');
    expect(byId2.get('T11n0310_010')?.reconstructedIast).toContain('sahasra netra');
    expect(byId2.get('T11n0310_015')?.reconstructedIast).toContain('akṣara');
    expect(byId2.get('T11n0310_015')?.reconstructedIast).toContain('rakṣana');

    // Zero divāaḥ across DB1 & DB2; T54n2133A_0008 & T54n2134_0019 clean divāḥ
    const lexById = new Map(db2.lexiconEntries.map((l) => [l.id, l]));
    expect(lexById.get('T54n2133A_0008')?.iast).toBe('divāḥ');
    expect(lexById.get('T54n2134_0019')?.iast).toBe('divāḥ');
    expect(fs.readFileSync(path.join(ROOT, 'public/data/tier1/db1_fangshan.json'), 'utf8')).not.toContain('divāaḥ');
    expect(fs.readFileSync(path.join(ROOT, 'public/data/tier1/db2_taisho_ext.json'), 'utf8')).not.toContain('divāaḥ');

    // Curated flagships: Uṣṇīṣavijayā / Guhyadhātukaraṇḍa non-mixup + Nīlakaṇṭha / Śūraṅgama / Small Dhāraṇīs
    const curatedById = new Map(BASELINE_CURATED_DHARANIS.map((d) => [d.id, d]));

    const usnisa = curatedById.get('usnisavijaya-dharani')!;
    const usnisaV2 = usnisa.verses[1].iast;
    expect(usnisaV2).toContain('vajra-garbhe');
    expect(usnisaV2).toContain('oṃ bhrūṃ svāhā');
    expect(usnisaV2).not.toContain('amṛtodbhave');

    const guhya = curatedById.get('guhyadhatukaranda-dharani')!;
    const guhyaV2 = guhya.verses[1].iast;
    expect(guhyaV2).toContain('supratiṣṭhita-stūpe');
    expect(guhyaV2).toContain('sarva-tathāgatoṣṇīṣa-dhātu-mudrāṇi');
    expect(guhyaV2).not.toContain('budhya budhya siddhya siddhya');

    const nila = curatedById.get('nilakantha-dharani')!;
    const nilaAll = nila.verses.map((v) => v.iast).join(' ');
    expect(nilaAll).toContain('sarva-bhayeṣu trāṇa-karāya');
    expect(nilaAll).toContain('viṣa viṣaṃ praṇāśaya');
    expect(nilaAll).toContain('darśanena prahlādaya manaḥ');
    expect(nilaAll).not.toContain('vaṣa vaṣaṃ');

    const shurCur = curatedById.get('surangama-dharani')!;
    expect(shurCur.verses.map((v) => v.iast).join(' ')).toContain('abhedye jvalita-ṭaṃkāri');
    expect(shurCur.authoritativeSource?.rawExcerpt || '').toContain('跋闍囉陀唎槃陀');

    const sri = curatedById.get('sri-mahadevi-dharani')!;
    expect(sri.verses.map((v) => v.iast).join(' ')).toContain('mahā-vikopite');
    const jvala = curatedById.get('jvala-mahaugra-dharani')!;
    expect(jvala.verses.map((v) => v.iast).join(' ')).toContain('kha kha khāhi khāhi');
    expect(jvala.verses.map((v) => v.iast).join(' ')).not.toContain('khā khā khāhi khāhi');

    // DB15 VisibleMantra fixes: T19n0937 attribution & Sanskrit orthography
    const db15 = readJson<{
      visibleMantraRecords: Array<{ id: string; cbetaId?: string; mantrasIast?: string[] }>;
    }>('public/data/tier4/db15_shingon_visiblemantra.json');
    const vmById = new Map(db15.visibleMantraRecords.map((r) => [r.id, r]));
    expect(vmById.get('vm-infinite-life-dharani')?.cbetaId).toBe('T19n0937');
    expect((vmById.get('vm-avalokitesvara')?.mantrasIast || []).join(' ')).toContain('amaraṇi');
    expect((vmById.get('vm-avalokitesvara')?.mantrasIast || []).join(' ')).not.toContain('amāraṇi');
    expect((vmById.get('vm-ksitigarbha')?.mantrasIast || []).join(' ')).toContain('bo dhi sa ttvā ya');
    expect((vmById.get('vm-ksitigarbha')?.mantrasIast || []).join(' ')).not.toContain('bodhisattvayaḥ');
    expect((vmById.get('vm-vairocana')?.mantrasIast || []).join(' ')).toContain('a vi ra hūṃ khaṃ');
    expect((vmById.get('vm-akasagarbha')?.mantrasIast || []).join(' ')).toContain('ga rbhā ya');
    expect((vmById.get('vm-padmasambhava')?.mantrasIast || []).join(' ')).toContain('siddhiphala');

    // CacheStorage bucket bumped to >= v28
    const ver = Number(CORPUS_CACHE_BUCKET.match(/v(\d+)$/)?.[1] || '0');
    expect(ver).toBeGreaterThanOrEqual(28);
  });
});

describe('6. Wave-3 Systemic Root-Cause Regression Invariants (Fangshan Stone Errata, Sandhi Segmentation, BHS Resolution & DB29 Sync)', () => {
  it('W3-FLAGSHIP: F28n1071_pF28p0053a0401 (廣大寶樓閣善住秘密陀羅尼) has accurate IAST, prosody, mixed provenance & zero dhatu_mantra across all 14 clauses', () => {
    const shard = readJson<DharaniEntry[]>('public/corpus/shard-12db.json');
    const entry = shard.find((e) => e.id === 'db1-fangshan-F28n1071_pF28p0053a0401');
    expect(entry).toBeDefined();
    expect(entry!.verses.length).toBe(14);

    // v5 (Clause 4): tathatā nidarśane — stone ttā/dā errata fixed & documented as 原刻异文
    const v5 = entry!.verses[4];
    expect(v5.iast).toBe('tathatā nidarśane');
    expect(v5.classicalTranslitZh).toBe('怛闥跢𩕳捺㗚捨甯');
    expect(v5.meaningZh).toContain('真如');
    expect(v5.meaningZh).toContain('示现');
    expect(v5.meaningZh).not.toMatch(/展览会|无住安立|施度调伏/);
    expect(v5.tangNoteZh).toContain('ttā=跢·原刻异文');
    expect(v5.tangNoteZh).toContain('dā=捺·原刻异文');
    expect(v5.fieldSources?.siddham).toBe('mixed');

    // Exact prosody for tathatā nidarśane (tha is now laghu, NOT false guru from stone ttā!)
    const prosody = analyzeSanskritProsody(v5.iast);
    expect(prosody.map((s) => `${s.iast}:${s.weight}`)).toEqual([
      'ta:laghu',
      'tha:laghu',
      'tā:guru',
      'ni:laghu',
      'dar:guru',
      'śa:laghu',
      'ne:guru',
    ]);

    // v7 (suprabhe), v8 (vimale), v12 (buddhāvilokite), v13 (guhyādhiṣṭhita garbhe)
    const v7 = entry!.verses[6];
    expect(v7.iast).toBe('suprabhe');
    expect(v7.meaningZh).toContain('妙光');
    expect(v7.meaningZh).not.toMatch(/好看|英俊/);

    const v8 = entry!.verses[7];
    expect(v8.iast).toBe('vimale');
    expect(v8.meaningZh).toContain('离垢');
    expect(v8.meaningZh).not.toContain('毘磨利');

    const v12 = entry!.verses[11];
    expect(v12.iast).toBe('buddhāvilokite');
    expect(v12.meaningZh).toContain('佛所观照');
    expect(v12.meaningZh).not.toMatch(/解脱系缚|施度调伏/);

    const v13 = entry!.verses[12];
    expect(v13.iast).toBe('guhyādhiṣṭhita garbhe');
    expect(v13.meaningZh).toContain('秘密加持');
    expect(v13.meaningZh).toContain('藏');
    expect(v13.meaningZh).not.toContain('依止处');

    // Zero dhatu_mantra fallback across all 14 clauses
    for (const v of entry!.verses) {
      for (const w of v.iast.split(/\s+/).filter(Boolean)) {
        const analysis = analyzeSanskritWord(w);
        expect(analysis.sourceLayer, `Unexpected dhatu_mantra on ${w} in v${v.index}`).not.toBe('dhatu_mantra');
      }
    }
  });

  it('W3-DB1-SYSTEMIC: 0 tathattā, 0 un-annotated false-long <cb:tt> regressions, 0 sandhi-clipped splits & 0 以->i future splits across all 739 DB1 records', () => {
    const db1 = readJson<{
      records: Array<{ xmlId: string; reconstructedIast?: string }>;
    }>('public/data/tier1/db1_fangshan.json');

    const sandhiClippedRe =
      /[aāo]\s+(?:dhiṣṭh(?:it|ān|a)|valok(?:it|an|in)|nugat|nugām|laṅkṛt|laṅkār|bhiṣ(?:ik|ek)|bhisaṃbuddh|[trpk]oṣṇīṣ|ebhyo|ebhyaḥ)/;
    const bannedErrata = [
      'tathattā',
      'tathatta',
      'nidārśane',
      'adbhūte',
      'gūṇākarāya',
      'traidhātūka',
      'pūṇya',
      'anūsaṃdhi',
      'maitreṇā',
      'śāṃkarāya',
      'gaganagāṃja',
      'svayaṃbhūve',
      'hūtaśani',
      'cakradhāre',
      'ākūṭaya',
      // Post-AST <cb:tt> lexical guard auto-repairs
      'praṇāta',
      'sāṃskāra',
      'buddhakṣettra',
      'upadrāva',
      'lābdhi',
      'namāskṛtvā',
      'paśūpati',
      // Intervocalic 以 -> yi future-verb splits
      'māvartta iṣyāmi',
      'avartta iṣyāmi',
      'kīrtta iṣyami',
      'mavāhā iṣyāmi',
    ];

    for (const r of db1.records) {
      const iast = r.reconstructedIast || '';
      expect(sandhiClippedRe.test(iast), `Sandhi-clipped split in ${r.xmlId}: ${iast}`).toBe(false);
      for (const bad of bannedErrata) {
        expect(iast.includes(bad), `Banned erratum "${bad}" in ${r.xmlId}`).toBe(false);
      }
    }
  });

  it('W3-CORPUS-HYGIENE: 0 Wave-3 MT traps across DB1-DB12 shard and DB29 Turfan Silk Road pre-baked glosses', () => {
    const mtRe = /展览会|好看、英俊|神父|不怎么样|教练机|小老婆|刁滑|隶圉|报刊三藐/;
    const shard12 = fs.readFileSync(path.join(ROOT, 'public/corpus/shard-12db.json'), 'utf8');
    const db29Raw = fs.readFileSync(path.join(ROOT, 'public/data/tier5/db29_turfan_silkroad.json'), 'utf8');
    const shardSrp = fs.readFileSync(path.join(ROOT, 'public/corpus/shard-tier5-silkroad-pali.json'), 'utf8');
    expect(mtRe.test(shard12)).toBe(false);
    expect(mtRe.test(db29Raw)).toBe(false);
    expect(mtRe.test(shardSrp)).toBe(false);
  });
});

describe('7. Wave-4 Comprehensive Root-Cause Regression Invariants (CBETA #SD-* Gaiji, DB2 Comment & Six-Dynasties/Yijing Fixes, DB1 Contextual Phonetics)', () => {
  it('W4-DB1-GAIJI-AND-PHONETICS: zero malformed CBETA #SD-* clusters (jṇ/ṇc/ṅh/ṅś/ṅs/ṣtha) and zero Wave-4 DB1 transcription/segmentation regressions across all 739 records', () => {
    const db1 = readJson<{
      records: Array<{ xmlId: string; reconstructedIast?: string }>;
    }>('public/data/tier1/db1_fangshan.json');

    const bannedPatterns: Array<[string, RegExp]> = [
      ['jṇ', /jṇ/],
      ['ṇc/ṇj', /ṇ[cj]/],
      ['ṅh/ṅś/ṅs', /ṅ[hśṣs]/],
      ['ṣtha', /ṣtha/],
      ['ścaṃṇa', /ścaṃṇ/],
      ['nama ścaṇḍa', /nama\s+ścaṇḍ/],
      ['jaṃmūdvīpe', /jaṃmūdvīp/],
      ['hajambūdvīpe', /hajambūdvīpe/],
      ['sarvaduḥ khebhyaḥ', /sarvaduḥ\s+khe/],
      ['varuḍa', /(?:^|[\s|])varuḍa/],
      ['garuṇa', /(?:^|[\s|])garuṇa(?:[\s|]|$)/],
      ['veṇurya/veṇūrya', /veṇū?rya/],
      ['sabopa', /sabopa/],
      ['saten', /saten(?:[\s|]|$)/],
      ['krudha', /krudha/],
      ['naha', /(?:^|[\s|])naha(?:[\s|]|$)/],
      ['nnāga', /(?:^|[\s|])nnāga/],
      ['saṃmyakpratipann', /saṃmyakpratipann/],
      ['vajrakhor', /vajrakhor/],
      ['double anusvāra ṃṃ', /ṃṃ/],
    ];

    for (const r of db1.records) {
      const iast = r.reconstructedIast || '';
      for (const [label, re] of bannedPatterns) {
        expect(re.test(iast), `Wave-4 DB1 regression "${label}" in ${r.xmlId}: ${iast.slice(0, 140)}`).toBe(false);
      }
    }

    // Spot-check repaired flagship DB1 passages
    const byXml = new Map(db1.records.map((r) => [r.xmlId, r.reconstructedIast || '']));
    expect(byXml.get('pF28p0170b0501')).toContain('jambūdvīpe');
    expect(byXml.get('pF28p0170b0501')).toContain('pravarṣateha jambūdvīpe');
    expect(byXml.get('pF28p0162b1401')).toContain('namaś caṇḍa vajrapāṇaye');
    expect(byXml.get('pF28p0239b1001')).toContain('ṛṣi satyena');
    expect(byXml.get('pF28p0129b1801')).toContain('vajravaiḍūryālaṅkṛta');
    expect(byXml.get('pF28p0129b1801')).toContain('krodharāja');
  });

  it('W4-DB2-HYGIENE-AND-SIX-DYNASTIES: zero XML comment leaks in T13n0397_010 and clean T21n1336 (蛇=ya) & T16n0665 Yijing reconstructions', () => {
    const db2 = readJson<{
      ancientDharanis: Array<{ id: string; dharaniTextZh?: string; reconstructedIast?: string }>;
    }>('public/data/tier1/db2_taisho_ext.json');

    const byId = new Map(db2.ancientDharanis.map((r) => [r.id, r]));

    // Zero XML comment prose leak across all DB2 records
    for (const r of db2.ancientDharanis) {
      expect(r.dharaniTextZh || '', `XML comment leak in ${r.id}`).not.toMatch(/的來源|saywhat|校勘/);
    }

    // T13n0397_010: XML comment stripped & 𭒂 (CB02725) mapped as bha (variant of 婆)
    const t0397 = byId.get('T13n0397_010');
    expect(t0397).toBeDefined();
    expect(t0397!.dharaniTextZh).toContain('阿摩𭒂呵囉');
    expect(t0397!.reconstructedIast).toContain('amabhahāra');
    expect(t0397!.reconstructedIast).not.toContain('ṇehāra');

    // T21n1336_104 & T21n1336_097: Six-Dynasties 蛇 -> ya & canonical refuge invocations
    const t1336_104 = byId.get('T21n1336_104');
    expect(t1336_104?.reconstructedIast).toContain('namo ratnatrayāya | nama ārya | avalokite | śvarāya | bodhisattvāya | mahāsattvāya');

    const t1336_097 = byId.get('T21n1336_097');
    expect(t1336_097?.reconstructedIast).toContain('namo buddhāya | namo dharmāya | namo saṃghāya');

    // T16n0665_012 & T16n0665_013: Yijing Vaiśravaṇa & Mahārāja invocations
    const t0665_012 = byId.get('T16n0665_012');
    expect(t0665_012?.reconstructedIast).toContain('namo vaiśravaṇāya mahārājāya');
    expect(t0665_012?.reconstructedIast).toContain('mahāvikrama');
    expect(t0665_012?.reconstructedIast).toContain('rakṣa rakṣa');

    const t0665_013 = byId.get('T16n0665_013');
    expect(t0665_013?.reconstructedIast).toContain('namo vaiśravaṇāya');
  });
});



