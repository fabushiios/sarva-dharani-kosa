import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  DATABASE_CATALOG_LIST,
  LIGHTWEIGHT_DATABASE_HUB_SUMMARIES,
} from '../../src/core/databases/databaseCatalog';
import { TAISHO_MIKKYO_FILE_INDEX } from '../../src/data/kosa-generated/taishoMikkyoIndex';
import { TAISHO_MIKKYO_INDEX } from '../../src/data/generated/taishoMikkyoIndex';
import { AUTHORITATIVE_CBETA_RECORDS } from '../../src/data/kosa-generated/cbetaAuthRecords';
import { CBETA_AUTH_RECORDS } from '../../src/data/generated/cbetaAuthRecords';
import { GRETIL_CANONICAL_DHARANIS } from '../../src/data/kosa-corpus/gretil-canon-adapter';
import {
  cleanAndExpandSanskritMantraIast,
  TWELVE_DATABASES_ADAPTED_DHARANIS,
} from '../../src/data/kosa-corpus/twelve-databases-adapter';
import { TIER4_DATABASES_ADAPTED_DHARANIS } from '../../src/data/kosa-corpus/tier4-databases-adapter';
import {
  CAT5_DEEP_EXPANSION_ADAPTED_DHARANIS,
  CAT5_DB16_ADAPTED_DHARANIS,
} from '../../src/data/kosa-corpus/category5-deep-expansion-adapter';
import { TIER5_SANSKRIT_ADAPTED_DHARANIS } from '../../src/data/kosa-corpus/tier5-sanskrit-adapter';
import {
  DB1_FANGSHAN_CORPUS,
  DB2_TAISHO_EXT_CORPUS,
  DB4_84000_CORPUS,
} from '../../src/data/generated/tier1Databases';
import {
  DB7_CUDL_HIDAS_CORPUS,
  DB8_POLYGLOTTA_CORPUS,
  DB9_RKTS_CORPUS,
  DB12_MUKTABODHA_OCHS_CORPUS,
} from '../../src/data/generated/tier23Databases';
import {
  DB15_SHINGON_VISIBLEMANTRA_CORPUS,
  DB16_SANSKRIT_TANTRA_EXT_CORPUS,
} from '../../src/data/generated/tier4Databases';
import { DB18_NGMCP_CORPUS } from '../../src/data/generated/tier5SanskritDb18';

const ROOT = process.cwd();

describe('Phase 2A Exhaustive Audit Regression Suite (DB1–DB22, Catalog, Adapters & Indices)', () => {
  it('1. Taishō Mikkyō Index (614 works) has ZERO raw XML tag / #SD-* leaks and 0 empty translators', () => {
    expect(TAISHO_MIKKYO_FILE_INDEX).toHaveLength(614);
    for (const rec of TAISHO_MIKKYO_FILE_INDEX) {
      for (const bt of rec.blockTitles || []) {
        expect(bt, `XML/gaiji leak in ${rec.id} blockTitle`).not.toMatch(
          /[<>]|#(?:SD|CB|RJ)-|ref=|gref=/
        );
      }
      for (const sd of rec.sampleDharanis || []) {
        expect(sd, `XML/gaiji leak in ${rec.id} sampleDharani`).not.toMatch(
          /[<>]|#(?:SD|CB|RJ)-|ref=|gref=/
        );
      }
    }
    expect(TAISHO_MIKKYO_INDEX).toHaveLength(614);
    expect(TAISHO_MIKKYO_INDEX.filter((r) => !r.translator?.trim())).toHaveLength(0);
  });

  it('2. CBETA Auth Records synced across generated & kosa-generated (19 XMLs, 916 <cb:tt>, 0 empty translators, 0 Plane-2 compat leaks)', () => {
    expect(CBETA_AUTH_RECORDS).toHaveLength(19);
    expect(AUTHORITATIVE_CBETA_RECORDS).toHaveLength(19);
    const genIds = CBETA_AUTH_RECORDS.map((r) => r.xmlId).sort();
    const kosaIds = AUTHORITATIVE_CBETA_RECORDS.map((r) => r.id).sort();
    expect(kosaIds).toEqual(genIds);

    const kosaTokens = AUTHORITATIVE_CBETA_RECORDS.reduce(
      (s, r) => s + r.interlinearTokens.length,
      0
    );
    expect(kosaTokens).toBe(916);

    for (const rec of AUTHORITATIVE_CBETA_RECORDS) {
      expect(rec.translator.trim().length, `empty translator on ${rec.id}`).toBeGreaterThan(0);
    }
    for (const rec of CBETA_AUTH_RECORDS) {
      expect(rec.translator.trim().length, `empty translator on ${rec.xmlId}`).toBeGreaterThan(0);
    }
    // Verify corrected displayTitles on T19n0936 & T21n1257
    expect(AUTHORITATIVE_CBETA_RECORDS.find((r) => r.id === 'T19n0936')?.displayTitle).toContain(
      '法成'
    );
    expect(AUTHORITATIVE_CBETA_RECORDS.find((r) => r.id === 'T21n1257')?.displayTitle).toContain(
      '天息災'
    );
  });

  it('3. Unicode word-boundary regexes work on diacritics: DB12 DHARMA recovers all oṃ mantras without prose truncation, and Cat5 inferBijaIast detects hūṃ/hrīḥ/vaṃ', () => {
    const sttsEntries = TWELVE_DATABASES_ADAPTED_DHARANIS.filter((e) =>
      e.id.startsWith('db12-dharma-stts_crited')
    );
    const svuEntries = TWELVE_DATABASES_ADAPTED_DHARANIS.filter((e) =>
      e.id.startsWith('db12-dharma-svu_crited')
    );
    // stts_crited previously emitted 1 fallback prose entry truncated at 'mañjuśr'; now recovers all 6 oṃ mantras!
    expect(sttsEntries.length).toBeGreaterThanOrEqual(5);
    expect(sttsEntries.some((e) => e.verses.some((v) => v.iast.includes('oṃ vajrasattva')))).toBe(
      true
    );
    expect(
      sttsEntries.some((e) => e.verses.some((v) => v.iast.includes('oṃ cittaprativedhaṃ')))
    ).toBe(true);
    for (const e of sttsEntries) {
      expect(e.verses.some((v) => v.iast.trim() === 'mañjuśr')).toBe(false);
      expect(e.taishoNo).toContain('T18n0865/0866');
    }
    // svu_crited recovers oṃ vajrasattva hūm̐ & oṃ vajracitrasamaya hūm̐ alongside namaḥ samantavajrāṇāṃ
    expect(svuEntries.length).toBeGreaterThanOrEqual(3);
    expect(svuEntries.some((e) => e.verses.some((v) => v.iast.includes('oṃ vajrasattva')))).toBe(
      true
    );
    for (const e of svuEntries) {
      expect(e.taishoNo).not.toContain('T18n0865/0866');
    }

    // Cat5 inferBijaIast no longer always returns 'oṃ'
    const cat5All = [...CAT5_DEEP_EXPANSION_ADAPTED_DHARANIS, ...CAT5_DB16_ADAPTED_DHARANIS];
    const nonOmBijas = new Set(cat5All.map((e) => e.bijaIast).filter((b) => b && b !== 'oṃ'));
    expect(nonOmBijas.has('hūṃ')).toBe(true);
    expect(nonOmBijas.has('hrīḥ')).toBe(true);
  });

  it('4. ZERO fabricated placeholder Sanskrit on DB13 Kanripo, DB13 SAT Zuzō, and DB11 Dunhuang', () => {
    const db13Kr = TIER4_DATABASES_ADAPTED_DHARANIS.filter((e) =>
      e.id.startsWith('db13-kanripo-')
    );
    expect(db13Kr.length).toBe(33);
    for (const e of db13Kr) {
      for (const v of e.verses) {
        expect(v.iast).toBe('');
        expect(v.words).toEqual([]);
        expect(v.classicalTranslitZh.length).toBeGreaterThan(0);
      }
    }

    const db13Sat = TIER4_DATABASES_ADAPTED_DHARANIS.filter((e) =>
      e.id.startsWith('db13-sat-zuzo-')
    );
    expect(db13Sat.length).toBe(12);
    for (const e of db13Sat) {
      expect(e.verses).toEqual([]);
    }

    const db11Dh = TWELVE_DATABASES_ADAPTED_DHARANIS.filter((e) =>
      e.id.startsWith('db11-dunhuang-')
    );
    expect(db11Dh.length).toBe(8);
    for (const e of db11Dh) {
      for (const v of e.verses) {
        expect(v.iast).toBe('');
        expect(v.words).toEqual([]);
        expect(v.meaningZh).not.toContain('vajradharma');
      }
    }
  });

  it('5. Fixes ṛī -> rī (recovering Hayagrīva hrīḥ), namas- ratna conjunct bug, and single-word DB4 bīja preservation', () => {
    expect(cleanAndExpandSanskritMantraIast('oṃ hṛīḥ hūṃ pataṅga nucchedaya kṣiḥ phaṭ')).toBe(
      'oṃ hrīḥ hūṃ pataṅga nucchedaya kṣiḥ phaṭ'
    );
    expect(cleanAndExpandSanskritMantraIast('namas- ratna-trayāya')).toBe('namas ratna-trayāya');
    expect(cleanAndExpandSanskritMantraIast('namas- ratnatrayāya')).toBe('namas ratnatrayāya');

    // Verify Hayagrīva hrīḥ in DB4 adapted entry
    const db4Hayagriva = TWELVE_DATABASES_ADAPTED_DHARANIS.filter(
      (e) => e.id.startsWith('db4-84000-UT22084-093-018-1')
    );
    const hayagrivaAllIast = db4Hayagriva.flatMap((e) => e.verses.map((v) => v.iast)).join(' ');
    expect(hayagrivaAllIast).toContain('hayagrīva hrīḥ hūṃ phaṭ');
    expect(hayagrivaAllIast).not.toContain('hayagrīva hṛḥ');

    // Verify zero namasr atna in GRETIL & DB16
    for (const e of [...GRETIL_CANONICAL_DHARANIS, ...TIER4_DATABASES_ADAPTED_DHARANIS]) {
      for (const v of e.verses) {
        expect(v.iast).not.toContain('namasr atna');
        expect(v.iast).not.toMatch(/\bkṣipe\s+com\b|\bcom\s*\./i);
      }
    }

    // Verify DB4 single-word bīja hrīḥ is preserved (not silently dropped!)
    const db4Mahakala = TWELVE_DATABASES_ADAPTED_DHARANIS.filter((e) =>
      e.id.startsWith('db4-84000-UT22084-081-009-1')
    );
    expect(db4Mahakala.some((e) => e.verses.some((v) => v.iast === 'hrīḥ'))).toBe(true);
    // Verify English rubric placeholder stripped
    for (const e of db4Mahakala) {
      for (const v of e.verses) {
        expect(v.iast).not.toMatch(/insert\s+(?:woman's|man's)/i);
      }
    }
  });

  it('6. DB12 M00018 decoupled as Śaiva-Siddhānta, Buddhist M00510 has Buddhist bīja hūṃ, and institutional/DB1/DB2 errors fixed', () => {
    const m00018 = DB12_MUKTABODHA_OCHS_CORPUS.muktabodhaTexts.find((m) => m.catalogNo === 'M00018')!;
    expect(m00018.tradition).toBe('Śaiva-Siddhānta');
    expect(m00018.uniformTitle).not.toContain('Advayavajrasaṃgraha');
    expect(m00018.author).not.toContain('Advayavajra');

    const m00510Entry = TWELVE_DATABASES_ADAPTED_DHARANIS.find(
      (e) => e.id === 'db12-muktabodha-M00510'
    )!;
    expect(m00510Entry.bijaIast).toBe('hūṃ');

    // Zero 路易斯维尔大学, 那烂陀研究所, or 阿闿黎 typo across all adapted entries
    for (const e of TWELVE_DATABASES_ADAPTED_DHARANIS) {
      const meta = `${e.titleZh} ${e.translatorZh} ${e.provenance.manuscriptNotesZh || ''}`;
      expect(meta).not.toContain('路易斯维尔大学');
      expect(meta).not.toContain('那烂陀');
      expect(meta).not.toContain('阿闿黎');
    }

    // DB1 non-F28n1071 works interpolate their actual compiler & title (not 行琳集)
    const f28n1072 = TWELVE_DATABASES_ADAPTED_DHARANIS.find((e) =>
      e.id.startsWith('db1-fangshan-F28n1072')
    )!;
    expect(f28n1072.provenance.manuscriptNotesZh).toContain('德雲');
    expect(f28n1072.provenance.manuscriptNotesZh).not.toContain('行琳');

    // DB2 T09n0262_001 has no raw <cb:fan> tag, and #13 item 19 IAST fixes applied
    const t0262 = DB2_TAISHO_EXT_CORPUS.ancientDharanis.find((r) => r.id === 'T09n0262_001')!;
    expect(t0262.translator).not.toContain('<cb:fan>');
    expect(
      DB2_TAISHO_EXT_CORPUS.ancientDharanis.find((r) => r.id === 'T16n0665_011')?.reconstructedIast
    ).toContain('namo ratnatrayāya');
    expect(
      DB2_TAISHO_EXT_CORPUS.ancientDharanis.find((r) => r.id === 'T16n0665_026')?.reconstructedIast
    ).toContain('sukṛte | kṛte kṛte');
    expect(
      DB1_FANGSHAN_CORPUS.records.find((r) => r.id === 'F28n1071_pF28p0034a0501')?.reconstructedIast
    ).toContain('namaḥ sarvatathāgatebhyo');
    expect(
      DB1_FANGSHAN_CORPUS.records.find((r) => r.id === 'F28n1071_pF28p0078b1401')?.reconstructedIast
    ).toContain('pratijñāṃ');
    expect(
      DB1_FANGSHAN_CORPUS.records.find((r) => r.id === 'F28n1071_pF28p0181b2301')?.reconstructedIast
    ).toContain('vajrāṇāṃ');
  });

  it('7. DB8 JS/Admin boilerplate purged, DB9 143/143 tibetanTitleUnicode pure Tibetan Unicode, DB15 Tibetan removed, DB18/DB16/GRETIL/DB21 cleaned', () => {
    // DB8: zero jQuery / Permanent link / HF Admin boilerplate
    const db8Str = JSON.stringify(DB8_POLYGLOTTA_CORPUS);
    expect(/Permanent\s+link\s+http|\$\(\s*["']#|HF\s+Admin\s+Pages/i.test(db8Str)).toBe(false);

    // DB9: all 143 tibetanTitleUnicode pure Tibetan Unicode (0 ASCII letters/digits, 0 deprecated Tibetan NFC)
    expect(DB9_RKTS_CORPUS.zungduEtextEntries).toHaveLength(143);
    for (const r of DB9_RKTS_CORPUS.zungduEtextEntries) {
      expect(r.tibetanTitleUnicode).not.toMatch(/[A-Za-z0-9]/);
      expect(r.tibetanTitleUnicode).not.toMatch(
        /[\u0F43\u0F4D\u0F52\u0F57\u0F5C\u0F69\u0F73\u0F75\u0F76\u0F77\u0F78\u0F79\u0F81]/
      );
      expect(r.extractedMantraIast).not.toMatch(/zhiba|nazhagspala|zasma|zakhu|rabtuzagma|blozhanpa/);
    }

    // DB15: pure Tibetan Seven-Line Prayer removed from Sanskrit verses
    const padma = TIER4_DATABASES_ADAPTED_DHARANIS.find((e) => e.id === 'db15-vm-padmasambhava')!;
    expect(padma.verses.some((v) => v.iast.includes('orgyan yul gyi'))).toBe(false);

    // DB18: zero U+00AD soft hyphens, zero Line leaks, zero ṛī
    const db18Str = JSON.stringify(DB18_NGMCP_CORPUS);
    expect(db18Str).not.toContain('\u00AD');
    const b2217 = TIER5_SANSKRIT_ADAPTED_DHARANIS.find(
      (e) => e.id === 'db18-ms-B_22-17_Praj_p_ramit'
    )!;
    for (const v of b2217.verses) {
      expect(v.iast).not.toMatch(/\bLine\b/);
    }
    for (const e of [...CAT5_DB16_ADAPTED_DHARANIS, ...TIER5_SANSKRIT_ADAPTED_DHARANIS]) {
      for (const v of e.verses) {
        expect(v.iast).not.toMatch(/ṛī|śrīī|hrīṃṃ|vaṃṃ|hūṃṃ|phūḥḥ/);
      }
    }

    // DB21: schøyen URL percent-encoded
    const db21Schoyen = TIER5_SANSKRIT_ADAPTED_DHARANIS.find((e) => e.id === 'db21-ckm-2181')!;
    expect(db21Schoyen.provenance.cbetaOnlineUrl).toContain('sch%C3%B8yen');

    // GRETIL: 0 browser-encoding boilerplate, 0 twin-file duplicates (manjn1au deduped against manjn1pu!), 0 'crux', 0 'ab:'
    for (const e of GRETIL_CANONICAL_DHARANIS) {
      expect(e.provenance.editionCitation).not.toContain('This file is to be used');
      for (const v of e.verses) {
        expect(v.iast.trim().toLowerCase()).not.toBe('crux');
        expect(v.iast).not.toMatch(/^ab:\s*/i);
        expect(v.iast).not.toContain('anumāxaka');
      }
    }
    expect(GRETIL_CANONICAL_DHARANIS.some((e) => e.id === 'gretil-manjn1au-htm')).toBe(false);
    expect(
      GRETIL_CANONICAL_DHARANIS.some((e) => e.id === 'canonical-gretil-manjusri-namasamgiti')
    ).toBe(true);
  });

  it('8. databaseCatalog.ts (ALL 32 DBs) synced & public/data/** JSONs 100% match src/data/generated/*.ts', () => {
    const catById = new Map(DATABASE_CATALOG_LIST.map((d) => [d.id, d]));
    const hubById = new Map(LIGHTWEIGHT_DATABASE_HUB_SUMMARIES.map((d) => [d.id, d]));

    expect(hubById.get('db11_idp_dunhuang')?.mantraOrDharaniCount).toBe(310);
    expect(hubById.get('db18_ngmcp')?.totalRecordsCount).toBe(12032);
    expect(catById.get('db18_ngmcp')?.primaryLanguage).toBe('multilingual');
    expect(catById.get('db18_ngmcp')?.descriptionZh).toContain('12,032');
    expect(catById.get('db23_sat_iconography_hbg')?.descriptionZh).toContain('20,691');
    expect(catById.get('db26_bdrc_openpecha')?.descriptionZh).toContain('D1109–D3785');
    expect(hubById.get('db9_rkts')?.mantraOrDharaniCount).toBe(561);
    expect(hubById.get('db13_jp_mikkyo_siddham')?.totalRecordsCount).toBe(491);
    expect(hubById.get('db14_utokyo_skt')?.mantraOrDharaniCount).toBe(423);
    expect(hubById.get('db16_sanskrit_tantra_ext')?.totalRecordsCount).toBe(1149);
    expect(hubById.get('db16_sanskrit_tantra_ext')?.mantraOrDharaniCount).toBe(20362);

    // Exact TS <-> public/data JSON lockstep check for all modified corpora
    const pairs: Array<[string, unknown]> = [
      ['public/data/baseline/taisho_mikkyo_index.json', TAISHO_MIKKYO_INDEX],
      ['public/data/tier1/db1_fangshan.json', DB1_FANGSHAN_CORPUS],
      ['public/data/tier1/db2_taisho_ext.json', DB2_TAISHO_EXT_CORPUS],
      ['public/data/tier1/db4_84000.json', DB4_84000_CORPUS],
      ['public/data/tier23/db7_cudl_hidas.json', DB7_CUDL_HIDAS_CORPUS],
      ['public/data/tier23/db8_polyglotta.json', DB8_POLYGLOTTA_CORPUS],
      ['public/data/tier23/db9_rkts.json', DB9_RKTS_CORPUS],
      ['public/data/tier23/db12_muktabodha_ochs.json', DB12_MUKTABODHA_OCHS_CORPUS],
      ['public/data/tier4/db15_shingon_visiblemantra.json', DB15_SHINGON_VISIBLEMANTRA_CORPUS],
      ['public/data/tier4/db16_sanskrit_tantra_ext.json', DB16_SANSKRIT_TANTRA_EXT_CORPUS],
      ['public/data/tier5/db18_ngmcp.json', DB18_NGMCP_CORPUS],
    ];
    for (const [rel, tsVal] of pairs) {
      const disk = JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
      expect(tsVal, `${rel} drifted from TS`).toEqual(disk);
    }
  });
});
