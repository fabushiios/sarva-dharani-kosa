/**
 * tests/unit/tier4-jp-sanskrit-databases.test.ts
 *
 * Comprehensive Verification Suite for Tier 4 (DB #13 – DB #16):
 *  - DB #13: Japan Mikkyō (SAT Taishō Zuzō Vol. 1–12, Kanripo T75–T79/T84) & Full Taishō T18–T21/X <cb:tt> Siddhaṃ
 *  - DB #14: University of Tokyo General Library Sanskrit Manuscripts (Matsunami Catalogue, 525 MSS)
 *  - DB #15: Japanese Shingon / Tendai Siddhaṃ Mantra Cycles & Visible Mantra Archive
 *  - DB #16: Extended International Sanskrit Tantras, Sādhanas & Academic Editions (DSBC + GRETIL TEI + DharmaMitra)
 *  - Universal cross-database wiki-linking (including T21n1286 堅牢地天儀軌 + anti-false-positive verification)
 *  - Original source resolution & DatabaseHubExplorer / SidebarFilter / Search integration
 */
import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BUILTIN_DHARANI_CORPUS } from '../../src/data';
import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';
import { ALL_16_DATABASES, TIER4_DATABASE_SUMMARIES } from '../../src/data/unifiedCorpusRegistry';
import {
  DATABASE_CATALOG_LIST,
  resolveEntryDatabaseId,
} from '../../src/core/databases/databaseCatalog';
import {
  hasEntryCompleteOriginalSanskrit,
  isClassicalChineseOnlyEntry,
  isCbetaSiddhamRomanizedIast,
  resolveEffectiveVerseFields,
} from '../../src/core/provenance/fieldProvenance';
import {
  findSanskritLinksForParagraph,
  findSanskritLinksForEntry,
  findBacklinksForSanskritEntry,
} from '../../src/core/links/mantraWikiLinkEngine';
import { searchAllByDatabase } from '../../src/core/search/searchEngine';
import { collectEntrySources } from '../../src/core/sources/entrySources';
import { DatabaseHubExplorer } from '../../src/components/DatabaseHubExplorer';
import { SidebarFilter } from '../../src/components/layout/SidebarFilter';
import type { CanonCatalogItem } from '../../src/core/canon/canonLibraryTypes';

const TIER4_IDS = [
  'db13_jp_mikkyo_siddham',
  'db14_utokyo_skt',
  'db15_shingon_visiblemantra',
  'db16_sanskrit_tantra_ext',
] as const;

describe('Tier 4 Universal Expansion: Japanese Mikkyō/Siddhaṃ & Extended International Sanskrit Databases (DB13–DB16)', () => {
  it('1. Registers all 4 Tier 4 databases across DATABASE_CATALOG_LIST, ALL_16_DATABASES, FIRST_SCREEN_CORPUS, and BUILTIN_DHARANI_CORPUS', () => {
    const catalogIds = DATABASE_CATALOG_LIST.map((d) => d.id);
    for (const id of TIER4_IDS) {
      expect(catalogIds, `missing ${id} in DATABASE_CATALOG_LIST`).toContain(id);
    }

    expect(TIER4_DATABASE_SUMMARIES).toHaveLength(4);
    expect(ALL_16_DATABASES).toHaveLength(16);

    const byDb = new Map<string, number>();
    for (const entry of BUILTIN_DHARANI_CORPUS) {
      const dbId = resolveEntryDatabaseId(entry);
      byDb.set(dbId, (byDb.get(dbId) || 0) + 1);
    }

    expect(byDb.get('db13_jp_mikkyo_siddham') || 0).toBeGreaterThanOrEqual(270);
    expect(byDb.get('db14_utokyo_skt') || 0).toBeGreaterThanOrEqual(100);
    expect(byDb.get('db15_shingon_visiblemantra') || 0).toBeGreaterThanOrEqual(60);
    expect(byDb.get('db16_sanskrit_tantra_ext') || 0).toBeGreaterThanOrEqual(70);

    // Every Tier 4 DB has an instant-boot representative in FIRST_SCREEN_CORPUS
    for (const id of TIER4_IDS) {
      expect(
        FIRST_SCREEN_CORPUS.some((e) => e.provenance.databaseId === id),
        `missing ${id} in FIRST_SCREEN_CORPUS`
      ).toBe(true);
    }
  });

  it('2. Enforces honest provenance across DB13 (CBETA #SD-* Siddhaṃ vs Chinese-only Kanripo/SAT), DB14, DB15, and DB16', () => {
    // DB13A: CBETA T18n0859 real #SD-* Siddhaṃ -> hasEntryCompleteOriginalSanskrit=true, siddham=db-original, iast=derived-reference
    const db13Sd = BUILTIN_DHARANI_CORPUS.find((e) => e.id.startsWith('db13-taisho-sd-T18n0859'))!;
    expect(db13Sd).toBeDefined();
    expect(hasEntryCompleteOriginalSanskrit(db13Sd)).toBe(true);
    expect(isClassicalChineseOnlyEntry(db13Sd)).toBe(false);
    const sdEff = resolveEffectiveVerseFields(db13Sd.verses[0], false);
    expect(sdEff.siddhamOrigin).toBe('db-original');
    expect(sdEff.iastOrigin).toBe('derived-reference');
    expect(isCbetaSiddhamRomanizedIast(sdEff.siddhamOrigin, sdEff.iastOrigin)).toBe(true);
    // Verify 1-2 char akṣaras like "na", "sa", "ta" were NOT dropped (and conjunct "sa rva" healed to "sarva")!
    expect(db13Sd.verses.map((v) => v.iast).join(' ')).toContain('na maḥ sarva ta thā ga te bhyaḥ');

    // DB13B: Kanripo T75n2385 Japanese Tendai treatise -> strictly Chinese-only (zero fabricated Sanskrit!)
    const db13Kr = BUILTIN_DHARANI_CORPUS.find((e) => e.id === 'db13-kanripo-T75n2385')!;
    expect(db13Kr).toBeDefined();
    expect(hasEntryCompleteOriginalSanskrit(db13Kr)).toBe(false);
    expect(isClassicalChineseOnlyEntry(db13Kr)).toBe(true);

    // DB13C: SAT Taishō Zuzō Vol. 1 -> IIIF catalog entry with strictly empty verses (zero fabricated Sanskrit!)
    const db13Sat = BUILTIN_DHARANI_CORPUS.find((e) => e.id === 'db13-sat-zuzo-vol-01')!;
    expect(db13Sat).toBeDefined();
    expect(hasEntryCompleteOriginalSanskrit(db13Sat)).toBe(false);
    expect(db13Sat.verses).toEqual([]);

    // DB14: University of Tokyo Sanskrit Manuscript -> complete original Sanskrit
    const db14Ms = BUILTIN_DHARANI_CORPUS.find((e) => e.provenance.databaseId === 'db14_utokyo_skt')!;
    expect(db14Ms).toBeDefined();
    expect(hasEntryCompleteOriginalSanskrit(db14Ms)).toBe(true);

    // DB15: Shingon T21n1286 堅牢地天儀軌長咒 -> complete original Sanskrit + Siddhaṃ + CBETA classical Zh
    const prthiviLong = BUILTIN_DHARANI_CORPUS.find((e) => e.id === 'db15-jp-shingon-12deva-prthivi-long')!;
    expect(prthiviLong).toBeDefined();
    expect(hasEntryCompleteOriginalSanskrit(prthiviLong)).toBe(true);
    expect(prthiviLong.verses.map((v) => v.iast).join(' ')).toContain('prabharatne');
    expect(prthiviLong.verses.map((v) => v.iast).join(' ')).toContain('pṛthivī');
    expect(prthiviLong.verses.map((v) => v.classicalTranslitZh).join('')).toContain('比里底毘');

    // DB15 Visible Mantra: zero script/romaji header leaks
    const vmAcala = BUILTIN_DHARANI_CORPUS.find((e) => e.id === 'db15-vm-acala-fudo')!;
    expect(vmAcala).toBeDefined();
    expect(hasEntryCompleteOriginalSanskrit(vmAcala)).toBe(true);
    const vmIastAll = vmAcala.verses.map((v) => v.iast).join(' ');
    expect(vmIastAll).toContain('samantavajrānāṃ');
    expect(vmIastAll).not.toMatch(/fu dō|myō ō|siddhaṃ|devanāgarī/i);

    // DB16: DSBC Ext + GRETIL TEI + DharmaMitra -> complete original Sanskrit
    const db16Dsbc = BUILTIN_DHARANI_CORPUS.find((e) => e.id.startsWith('db16-dsbc-ext-'))!;
    const db16Gretil = BUILTIN_DHARANI_CORPUS.find((e) => e.id.startsWith('db16-gretil-tei-'))!;
    const db16Dm = BUILTIN_DHARANI_CORPUS.find((e) => e.id.startsWith('db16-dm-ext-'))!;
    expect(hasEntryCompleteOriginalSanskrit(db16Dsbc)).toBe(true);
    expect(hasEntryCompleteOriginalSanskrit(db16Gretil)).toBe(true);
    expect(hasEntryCompleteOriginalSanskrit(db16Dm)).toBe(true);
  });

  it('3. Universal cross-database wiki-linking: T21n1286 links to authentic DB15 Pṛthivī Sanskrit (NEVER falsely to 安土地真言) and works universally across canon', () => {
    // (A) Exact paragraph from CBETA T21n1286 《堅牢地天儀軌》
    const t1286Links = findSanskritLinksForParagraph({
      paragraphText:
        '曩莫三曼多母馱南(一)唵(二)鉢羅(二合)婆(三)囉怛儞(二合四)設哩三曼多(五)阿馱阿馱(六)阿豆阿豆(七)比里底毘比里底毘曳(八)莎訶',
      headingAbove: '堅牢地天儀軌',
      sourceCbetaId: 'T21n1286',
      sourceTitle: '堅牢地天儀軌',
      sutraDharaniBlockCount: 1,
      allEntries: BUILTIN_DHARANI_CORPUS,
      limit: 4,
    });
    expect(t1286Links.length).toBeGreaterThanOrEqual(1);
    expect(t1286Links[0].targetEntry.id).toBe('db15-jp-shingon-12deva-prthivi-long');
    expect(t1286Links[0].targetDbId).toBe('db15_shingon_visiblemantra');
    // Must NEVER falsely link to 安土地真言 (which only shares stock opening 曩莫三曼多母馱南)
    expect(t1286Links.some((l) => l.targetEntry.titleZh.includes('安土地'))).toBe(false);

    // (B) Even WITHOUT sourceCbetaId/heading, pure phonetic matching of T21n1286 matches Pṛthivī and NEVER 安土地真言!
    const purePhoneticLinks = findSanskritLinksForParagraph({
      paragraphText:
        '曩莫三曼多母馱南唵鉢羅婆囉怛儞設哩三曼多阿馱阿馱阿豆阿豆比里底毘比里底毘曳莎訶',
      allEntries: BUILTIN_DHARANI_CORPUS,
      limit: 4,
    });
    expect(purePhoneticLinks.length).toBeGreaterThanOrEqual(1);
    expect(purePhoneticLinks[0].targetEntry.id).toBe('db15-jp-shingon-12deva-prthivi-long');
    expect(purePhoneticLinks.some((l) => l.targetEntry.titleZh.includes('安土地'))).toBe(false);

    // (C) Universal check across multiple other Taishō sutras newly empowered by DB13/DB15/DB16!
    const universalCases: Array<{
      cbetaId: string;
      title: string;
      expectedDbIds: string[];
    }> = [
      { cbetaId: 'T08n0243', title: '大樂金剛不空真實三麼耶經（般若理趣經）', expectedDbIds: ['db16_sanskrit_tantra_ext'] },
      { cbetaId: 'T20n1191', title: '大方廣菩薩藏文殊師利根本儀軌經', expectedDbIds: ['db16_sanskrit_tantra_ext', 'db13_jp_mikkyo_siddham'] },
      { cbetaId: 'T19n1006', title: '廣大寶樓閣善住秘密陀羅尼經', expectedDbIds: ['db16_sanskrit_tantra_ext', 'db13_jp_mikkyo_siddham'] },
      { cbetaId: 'T21n1285', title: '佛說寶賢陀羅尼經', expectedDbIds: ['db15_shingon_visiblemantra', 'db16_sanskrit_tantra_ext'] },
      { cbetaId: 'T18n0867', title: '金剛峰樓閣一切瑜伽瑜祇經', expectedDbIds: ['db13_jp_mikkyo_siddham', 'db15_shingon_visiblemantra'] },
      { cbetaId: 'T21n1287', title: '大黑天神法', expectedDbIds: ['db15_shingon_visiblemantra', 'db16_sanskrit_tantra_ext', 'db13_jp_mikkyo_siddham'] },
    ];

    for (const tc of universalCases) {
      const dummyEntry = {
        ...BUILTIN_DHARANI_CORPUS[0],
        id: `canon-scripture-${tc.cbetaId}`,
        titleZh: tc.title,
        sutraSourceZh: `${tc.title} (${tc.cbetaId})`,
        taishoNo: tc.cbetaId,
        provenance: {
          ...BUILTIN_DHARANI_CORPUS[0].provenance,
          cbetaId: tc.cbetaId,
          rawSnippet: '',
        },
        verses: [],
      };
      const links = findSanskritLinksForEntry(dummyEntry, BUILTIN_DHARANI_CORPUS, 6);
      expect(links.length, `expected Sanskrit wiki-links for ${tc.cbetaId}`).toBeGreaterThan(0);
      expect(
        links.some((l) => tc.expectedDbIds.includes(l.targetDbId)),
        `expected ${tc.cbetaId} to link into ${tc.expectedDbIds.join('/')} (got ${links.map((l) => l.targetDbId).join(', ')})`
      ).toBe(true);
    }

    // (D) Reverse backlink from DB15 T21n1286 Pṛthivī entry back to CBETA canon item T21n1286
    const prthiviLong = BUILTIN_DHARANI_CORPUS.find((e) => e.id === 'db15-jp-shingon-12deva-prthivi-long')!;
    const sampleCanon: CanonCatalogItem[] = [
      { id: 'T21n1286', collection: 'T', vol: 'T21', title: '堅牢地天儀軌', byline: '唐 善無畏譯', chars: 1850, dharani: 1 },
    ];
    const backlinks = findBacklinksForSanskritEntry(prthiviLong, BUILTIN_DHARANI_CORPUS, sampleCanon, 4);
    expect(backlinks.some((b) => b.codeId === 'T21n1286')).toBe(true);
  });

  it('4. Resolves native original sources for DB13–DB16 and renders all 16 databases in DatabaseHubExplorer, SidebarFilter & Search', () => {
    const db13Kr = BUILTIN_DHARANI_CORPUS.find((e) => e.id === 'db13-kanripo-T75n2385')!;
    const krSources = collectEntrySources(db13Kr);
    expect(krSources[0].kind).toBe('bkkbooks-yaml');
    expect(krSources.some((s) => s.kind === 'cbeta')).toBe(false);

    const db13Sat = BUILTIN_DHARANI_CORPUS.find((e) => e.id === 'db13-sat-zuzo-vol-01')!;
    expect(collectEntrySources(db13Sat)[0].kind).toBe('sat-zuzo-iiif');

    const db14Ms = BUILTIN_DHARANI_CORPUS.find((e) => e.provenance.databaseId === 'db14_utokyo_skt')!;
    expect(collectEntrySources(db14Ms)[0].kind).toBe('utokyo-skt-iiif');

    const db15Vm = BUILTIN_DHARANI_CORPUS.find((e) => e.id === 'db15-vm-acala-fudo')!;
    expect(collectEntrySources(db15Vm)[0].kind).toBe('visible-mantra');

    const db15Shingon = BUILTIN_DHARANI_CORPUS.find((e) => e.id === 'db15-jp-shingon-12deva-prthivi-long')!;
    const shingonSources = collectEntrySources(db15Shingon);
    expect(shingonSources[0].kind).toBe('tier4-json');
    expect(shingonSources.some((s) => s.kind === 'cbeta' && s.id === 'T21n1286')).toBe(true);

    const db16Dm = BUILTIN_DHARANI_CORPUS.find((e) => e.id.startsWith('db16-dm-ext-'))!;
    expect(collectEntrySources(db16Dm)[0].kind).toBe('tier4-json');

    // Search hits DB15 for 坚牢地天 & DB16 for 理趣经
    const earthSearch = searchAllByDatabase(BUILTIN_DHARANI_CORPUS, [], '坚牢地天');
    expect(earthSearch.byDatabase.get('db15_shingon_visiblemantra')?.length).toBeGreaterThanOrEqual(1);

    const nayaSearch = searchAllByDatabase(BUILTIN_DHARANI_CORPUS, [], '般若理趣');
    expect(nayaSearch.byDatabase.get('db16_sanskrit_tantra_ext')?.length).toBeGreaterThanOrEqual(1);

    // DatabaseHubExplorer renders all 30 DBs including Tier 4 & Tier 5
    const hubHtml = renderToStaticMarkup(React.createElement(DatabaseHubExplorer));
    expect(hubHtml).toContain('全球 30 大国际佛典');
    expect(hubHtml).toContain('DB13');
    expect(hubHtml).toContain('DB14');
    expect(hubHtml).toContain('DB15');
    expect(hubHtml).toContain('DB16');
    expect(hubHtml).toContain('Tier 4');
    expect(hubHtml).toContain('Tier 5');

    // SidebarFilter dropdown lists DB13–DB16
    const sidebarHtml = renderToStaticMarkup(
      React.createElement(SidebarFilter, {
        allEntries: FIRST_SCREEN_CORPUS,
        activeDatabaseId: 'db15_shingon_visiblemantra',
        onSelectDatabaseId: () => {},
        selectedId: FIRST_SCREEN_CORPUS[0].id,
        onSelectEntry: () => {},
        onlyBookmarked: false,
        onToggleOnlyBookmarked: () => {},
        bookmarkedIds: new Set<string>(),
      })
    );
    expect(sidebarHtml).toContain('DB13');
    expect(sidebarHtml).toContain('DB14');
    expect(sidebarHtml).toContain('DB15');
    expect(sidebarHtml).toContain('DB16');
  });
});
