import { describe, it, expect } from 'vitest';
import { BUILTIN_DHARANI_CORPUS } from '../../src/data';
import {
  cbetaOnlineUrl,
  cbetaXmlUrl,
  citedCanonIds,
  gretilMirrorUrl,
  parseCanonIds,
} from '../../src/core/sources/citationCheck';
import {
  DATABASE_CATALOG_LIST,
  resolveEntryDatabaseId,
} from '../../src/core/databases/databaseCatalog';
import { collectEntrySources } from '../../src/core/sources/entrySources';
import {
  HAN_GRAM,
  hanUnits,
  locateSpan,
  stripShortHanAnnotations,
} from '../../src/core/sources/textAlignment';

describe('canonical source attribution & authoritative database purity', () => {
  it('ensures every entry in BUILTIN_DHARANI_CORPUS comes from an authoritative database (zero hand-authored curated entries)', () => {
    expect(BUILTIN_DHARANI_CORPUS.length).toBeGreaterThanOrEqual(14000);
    expect(DATABASE_CATALOG_LIST.some((d) => (d.id as string) === 'curated_core')).toBe(false);
    expect(DATABASE_CATALOG_LIST[0].id).toBe('gretil_canon');

    for (const entry of BUILTIN_DHARANI_CORPUS) {
      const hasExternalDb = Boolean(entry.provenance.databaseId);
      const isGretil =
        entry.categoryId === 'gretil-canonical' ||
        entry.id.startsWith('gretil-') ||
        entry.id.startsWith('canonical-gretil-');
      expect(
        hasExternalDb || isGretil,
        `Unexpected non-database entry in corpus: ${entry.id}`
      ).toBe(true);
      const resolvedDb = resolveEntryDatabaseId(entry);
      expect(resolvedDb).toBeTruthy();
      expect(collectEntrySources(entry).length).toBeGreaterThan(0);
    }
  });

  it('parses canon numbers of any CBETA collection and constructs official URLs', () => {
    expect(parseCanonIds('T21n1286 / F28n1071, T19n0974B (X01n0001)')).toEqual([
      'T21n1286',
      'F28n1071',
      'T19n0974B',
      'X01n0001',
    ]);
    expect(cbetaXmlUrl('T21n1286')).toBe(
      'https://raw.githubusercontent.com/cbeta-org/xml-p5/master/T/T21/T21n1286.xml'
    );
    expect(cbetaOnlineUrl('T08n0251')).toBe('https://cbetaonline.dila.edu.tw/zh/T08n0251');
    expect(
      gretilMirrorUrl('https://gretil.sub.uni-goettingen.de/gretil/1_sanskr/4_rellit/buddh/prajnhsu.htm')
    ).toBe(
      'https://raw.githubusercontent.com/INDOLOGY/GRETIL-mirror/master/gretil.sub.uni-goettingen.de/gretil/1_sanskr/4_rellit/buddh/prajnhsu.htm'
    );
    const heart = BUILTIN_DHARANI_CORPUS[0];
    expect(citedCanonIds(heart)).toContain('T08n0251');
  });

  it('locates Chinese dhāraṇī spans across variant characters and inline annotations', () => {
    const query = hanUnits(
      stripShortHanAnnotations('南無喝囉怛那哆囉夜耶(一)南無阿唎耶(二)婆盧羯帝爍鉢囉耶(三)')
    );
    const body =
      '爾時觀世音菩薩即說呪曰南無喝羅怛那哆羅夜耶南無阿唎耶婆盧羯帝爍鉢羅耶菩提薩埵婆耶';
    const m = locateSpan(query, hanUnits(stripShortHanAnnotations(body)), HAN_GRAM);
    expect(m).not.toBeNull();
    expect(m!.coverage).toBeGreaterThanOrEqual(0.8);
  });
});
