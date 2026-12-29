import { describe, expect, it } from 'vitest';
import { BUILTIN_DHARANI_CORPUS } from '../../src/data';
import { DB2_TAISHO_EXT_CORPUS } from '../../src/data/generated/tier1Databases';
import {
  getSearchSuggestions,
  hydrateTaishoSearchIndex,
  normalizeSearchText,
} from '../../src/core/search/searchEngine';
import { TAISHO_MIKKYO_FILE_INDEX } from '../../src/data/kosa-generated/taishoMikkyoIndex';
import { reconstructIastFromChineseTranslit } from '../../src/services/cbeta/cbetaLiveService';

describe('Root-Cause Fixes: Authoritative Corpus Completeness, Anti-Merging ("一咒一篇"), and 帝天神咒 Search', () => {
  it('preserves complete authoritative GRETIL Sanskrit records and OCHS Mantrakoṣa without truncation, and removes hand-authored curated entries', () => {
    const byId = new Map(BUILTIN_DHARANI_CORPUS.map((e) => [e.id, e]));

    // Hand-authored curated entries are completely removed
    expect(byId.has('nilakantha-mahakaruna-dharani')).toBe(false);
    expect(byId.has('usnisavijaya-dharani')).toBe(false);
    expect(byId.has('shurangama-sitatapatra-hrdaya')).toBe(false);
    expect(byId.has('ten-small-01-cintamanicakra')).toBe(false);

    // 1. Flagship GRETIL Heart Sūtra leads the corpus cleanly with authentic IAST
    const heart = BUILTIN_DHARANI_CORPUS[0];
    expect(heart.id).toBe('canonical-gretil-prajnaparamita-hrdaya');
    expect(heart.verses.length).toBeGreaterThanOrEqual(10);
    expect(heart.verses[0].fieldSources?.iast).toBe('db-original');

    // 2. GRETIL Sitātapatrā & Hidas Mahāpratisarā complete editions
    const sitatapatra = byId.get('canonical-gretil-sitatapatra')!;
    expect(sitatapatra).toBeDefined();
    expect(sitatapatra.verses.length).toBeGreaterThanOrEqual(30);

    const mahapratisara = byId.get('canonical-gretil-mahapratisara-hidas')!;
    expect(mahapratisara).toBeDefined();
    expect(mahapratisara.verses.length).toBeGreaterThanOrEqual(400);

    // 3. Restored GRETIL Grahamātṛkā (full untruncated 162 clauses, previously 35) & OCHS Mantrakoṣa (69 verses, no .slice(0, 8))
    const grahamatrka = BUILTIN_DHARANI_CORPUS.find((e) =>
      e.provenance.gretilFile === 'grahmdhu.htm'
    );
    expect(grahamatrka).toBeDefined();
    expect(grahamatrka!.verses.length).toBeGreaterThanOrEqual(150);

    const ochsMantrakosa = byId.get('db12-ochs-ochs_000_000_259_mantrakosa')!;
    expect(ochsMantrakosa.verses.length).toBe(69);
  });

  it('maintains un-merged DB2/DB4/DB10 entries and clean GRETIL Sanskrit verses without ellipsis truncation', () => {
    const gretilEntries = BUILTIN_DHARANI_CORPUS.filter(
      (e) => e.categoryId === 'gretil-canonical'
    );
    // After deduplicating 6 twin-file GRETIL mirrors (manjn1au/dvavims/maivy/vamvup/maitrs/paraks),
    // canonical GRETIL entries total 267 (down from 273 pre-dedup).
    expect(gretilEntries.length).toBeGreaterThanOrEqual(265);

    // DB2 ancientDharanis must have zero bare-digit titles ("2", "3", etc.) and zero "合十五首"
    for (const rec of DB2_TAISHO_EXT_CORPUS.ancientDharanis) {
      expect(/^\d+$/.test(rec.dharaniTitle.trim())).toBe(false);
      expect(rec.dharaniTitle).not.toContain('合十五首');
    }

    // Multi-mantra sutras in DB4 & DB10 are un-merged into standalone entries (-m2, -m3...)
    const ids = new Set(BUILTIN_DHARANI_CORPUS.map((e) => e.id));
    expect(ids.has('db4-84000-UT22084-091-057-1')).toBe(true);
    expect(ids.has('db4-84000-UT22084-091-057-1-m2')).toBe(true);
    expect(ids.has('db4-84000-UT22084-090-008-1-m2')).toBe(true);
    expect(ids.has('db10-nibs-ms-SA00016.001')).toBe(true);
    expect(ids.has('db10-nibs-ms-SA00016.001-m2')).toBe(true);
  });

  it('generic search: every Taishō scripture is found by its title and by its own dhāraṇī text as a user would paste it', () => {
    hydrateTaishoSearchIndex(TAISHO_MIKKYO_FILE_INDEX);
    const misses: string[] = [];
    for (const ts of TAISHO_MIKKYO_FILE_INDEX) {
      const probes = [ts.titleTrad, ...ts.sampleDharanis.map((d) => Array.from(d).slice(0, 40).join('').replace(/[[(（][^\])）]*$/, ''))];
      for (const probe of probes) {
        if (!probe || Array.from(probe).length < 4) continue;
        const ids = getSearchSuggestions(BUILTIN_DHARANI_CORPUS, probe, 200)
          .filter((h) => h.kind === 'taisho-scripture')
          .map((h) => h.taishoScriptureId);
        if (!ids.includes(ts.id)) misses.push(`${ts.id}: ${probe}`);
      }
    }
    expect(misses.slice(0, 10), `${misses.length} misses`).toEqual([]);
  }, 300_000);

  it('the 坚牢地天 long mantra pasted with clause numbers and simplified/variant characters finds T21n1286', () => {
    hydrateTaishoSearchIndex(TAISHO_MIKKYO_FILE_INDEX);
    const pasted =
      '曩莫三曼多母驮南(一)唵(二)钵罗(二合)婆(三)啰怛你(四)设哩三曼多(五)阿驮阿驮(六)阿豆阿豆(七)比里底毗比里底毗曳(八)莎诃';
    const ids = getSearchSuggestions(BUILTIN_DHARANI_CORPUS, pasted, 40)
      .filter((h) => h.kind === 'taisho-scripture')
      .map((h) => h.taishoScriptureId);
    expect(ids).toContain('T21n1286');
    // No hand-written stand-in entries exist.
    const ids2 = new Set(BUILTIN_DHARANI_CORPUS.map((e) => e.id));
    expect(ids2.has('prthivi-devi-dharani')).toBe(false);
  });

  it('normalisation is generic: Traditional/Simplified/variant spellings and romanisations coincide', () => {
    expect(normalizeSearchText('地天陁羅尼')).toBe(normalizeSearchText('地天陀罗尼'));
    expect(normalizeSearchText('囉怛儞')).toBe(normalizeSearchText('啰怛你'));
    expect(normalizeSearchText('堅牢地天儀軌')).toBe(normalizeSearchText('坚牢地天仪轨'));
    expect(normalizeSearchText('鉢羅(二合)婆(三)')).toBe(normalizeSearchText('钵罗婆'));
    expect(normalizeSearchText('om shree swaha')).toBe(normalizeSearchText('oṃ śrī svāhā'));

    // 3. CBETA live service phonetic reconstructor never emits generic fake fallback
    const recon = reconstructIastFromChineseTranslit('南無三滿多沒馱喃 唵 鉢囉婆囉怛尼 娑嚩賀');
    expect(recon).toContain('oṃ');
    expect(recon).toContain('svāhā');
    expect(recon).not.toContain('sarva-tathāgata-hṛdaya-dhāraṇī');
  });
});
