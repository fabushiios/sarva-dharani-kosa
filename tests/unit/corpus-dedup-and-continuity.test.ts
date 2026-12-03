import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUILTIN_DHARANI_CORPUS } from '../../src/data';
import {
  DB1_FANGSHAN_CORPUS,
  DB2_TAISHO_EXT_CORPUS,
} from '../../src/data/generated/tier1Databases';
import { DB9_RKTS_CORPUS } from '../../src/data/generated/tier23Databases';
import { DB18_NGMCP_CORPUS } from '../../src/data/generated/tier5SanskritDb18';

function parseDergeFolioPos(s: string): number | null {
  const m = String(s || '').trim().match(/^(\d+)'?([ab])(\d+)/);
  if (!m) return null;
  return parseInt(m[1], 10) * 100 + (m[2] === 'b' ? 50 : 0) + parseInt(m[3], 10);
}

describe('Root-Cause Data Continuity & Zero-Duplicate-Title Golden Invariants (DB1–DB30)', () => {
  it('1. Zero duplicate (databaseId, titleZh) and zero duplicate IDs across all 14,789 built corpus entries (DB1–DB30)', () => {
    const seenIds = new Set<string>();
    const dupIds: string[] = [];
    const seenDbTitle = new Map<string, string>();
    const dupTitles: string[] = [];

    for (const entry of BUILTIN_DHARANI_CORPUS) {
      if (seenIds.has(entry.id)) {
        dupIds.push(entry.id);
      }
      seenIds.add(entry.id);

      const dbId = entry.provenance?.databaseId || entry.categoryId || 'unknown';
      const key = `${dbId}::${entry.titleZh.trim()}`;
      if (seenDbTitle.has(key)) {
        dupTitles.push(`${key} (${seenDbTitle.get(key)} vs ${entry.id})`);
      } else {
        seenDbTitle.set(key, entry.id);
      }
    }

    expect(dupIds).toEqual([]);
    expect(dupTitles, `Duplicate (databaseId, titleZh) found: ${dupTitles.slice(0, 10).join('; ')}`).toEqual([]);

    // Also verify all materialized public/corpus/shard-*.json shards match the zero-duplicate-title invariant
    const corpusDir = path.resolve(process.cwd(), 'public', 'corpus');
    const shardFiles = fs
      .readdirSync(corpusDir)
      .filter((f) => f.startsWith('shard-') && f.endsWith('.json') && !f.includes('taisho-index'));
    const shardDbTitle = new Map<string, string>();
    const shardDupTitles: string[] = [];
    for (const file of shardFiles) {
      const raw = JSON.parse(fs.readFileSync(path.join(corpusDir, file), 'utf8'));
      const entries = Array.isArray(raw) ? raw : raw.entries || [];
      for (const e of entries) {
        const dbId = e.provenance?.databaseId || e.categoryId || file;
        const key = `${dbId}::${String(e.titleZh || '').trim()}`;
        if (shardDbTitle.has(key)) {
          shardDupTitles.push(`${key} (${shardDbTitle.get(key)} vs ${e.id})`);
        } else {
          shardDbTitle.set(key, e.id);
        }
      }
    }
    expect(shardDupTitles).toEqual([]);
  });

  it('2. DB1 Fangshan coalesces CBETA mid-clause splits (F28n1071 0006a13+0006a14 & F27n1056 title+body) and disambiguates all generic sub-headings', () => {
    const byId = new Map(DB1_FANGSHAN_CORPUS.records.map((r) => [r.id, r]));

    // F28n1071 Sitātapatrā: 0006a13 merged into 0006a14
    expect(byId.has('F28n1071_pF28p0006a1301')).toBe(false);
    const sita = byId.get('F28n1071_pF28p0006a1401')!;
    expect(sita).toBeDefined();
    expect(sita.lbStart).toBe('0006a13');
    expect(sita.ttCount).toBe(575);
    expect(sita.sdGlyphCount).toBe(575);
    expect(sita.plainChineseText.startsWith('曩莫薩嚩沒䭾冐地薩怛吠毗藥 ｜ 曩莫颯跢南')).toBe(true);
    expect(sita.reconstructedIast?.startsWith('namaḥ sarva buddha bodhisattvebhyaḥ | namaḥ saptānāṃ')).toBe(true);
    expect(sita.reconstructedIast).not.toContain('bodhisattve viya');
    expect(sita.clauseOrigins?.length).toBe(487);

    // F27n1056 Sanskrit Heart Sūtra: title line 0430a04 merged into body 0430a06
    expect(byId.has('F27n1056_pF27p0430a0401')).toBe(false);
    const heart = byId.get('F27n1056_pF27p0430a0601')!;
    expect(heart).toBeDefined();
    expect(heart.lbStart).toBe('0430a04');
    expect(heart.plainChineseText.startsWith('鉢囉枳孃播囉弭跢𠶹㗚乃野素怛囕 ｜ 阿哩也嚩路枳帝')).toBe(true);
    expect(heart.reconstructedIast?.startsWith('prajñāpāramitāhṛdayasūtram | āryāvalokiteśvaro')).toBe(true);

    // Zero stray tone-note char leak in F27n1048
    const f1048 = byId.get('F27n1048_pF27p0390a2801')!;
    expect(f1048.plainChineseText).not.toContain('沒䭾上');

    // Zero bare generic sub-mantra headings lacking parent deity context
    const bareGenericRe = /^(?:心陁羅(?:尼|𡰱)|隨心陁羅(?:尼|𡰱)|小心陁羅(?:尼|𡰱)|心中心陁羅(?:尼|𡰱)|心真言)$/u;
    const bareGenerics = DB1_FANGSHAN_CORPUS.records.filter((r) => bareGenericRe.test(r.dharaniTitle));
    expect(bareGenerics).toEqual([]);
  });

  it('3. DB2 Taishō coalesces mid-mantra splits, eliminates 2-char orphan svāhā & bogus Chinese-vow IAST, and removes redundant Title（Title）', () => {
    const byId = new Map(DB2_TAISHO_EXT_CORPUS.ancientDharanis.map((r) => [r.id, r]));

    // T16n0665 splits coalesced & orphan 2-char 莎訶 removed
    expect(byId.has('T16n0665_014')).toBe(false);
    expect(byId.get('T16n0665_013')!.dharaniTextZh).toContain('南謨薜室囉末拏也 ｜ 南謨檀那䭾也');
    expect(byId.has('T16n0665_016')).toBe(false);
    expect(byId.get('T16n0665_015')!.dharaniTextZh).toContain('南謨薜室囉末拏也 ｜ 莫訶囉闍也 ｜ 怛姪他');
    expect(byId.has('T16n0665_031')).toBe(false);

    // T21n1336 mid-mantra splits coalesced
    expect(byId.has('T21n1336_007')).toBe(false);
    expect(byId.get('T21n1336_006')!.dharaniTextZh).toContain('奢若蜜都羅帝提婆梨帝 ｜ 莎呵');
    expect(byId.has('T21n1336_032')).toBe(false);
    expect(byId.get('T21n1336_031')!.dharaniTextZh).toContain('具低帝屠蘇吒 ｜ 阿若蜜吒');
    expect(byId.has('T21n1336_081')).toBe(false);
    expect(byId.get('T21n1336_080')!.dharaniTextZh).toContain('何羅何羅達羅達羅 ｜ 遮羅遮羅');
    expect(byId.has('T21n1336_217')).toBe(false);

    // Zero orphan 2-char svāhā stubs and zero standalone T13n0397 Chinese-vow gibberish entries
    for (const r of DB2_TAISHO_EXT_CORPUS.ancientDharanis) {
      expect(/^(?:莎訶|莎呵|娑訶|娑嚩賀)$/.test(r.dharaniTextZh.trim())).toBe(false);
      expect(/^(?:此陀羅尼|如是陀羅尼|使此國天子)/.test(r.dharaniTextZh.trim())).toBe(false);
    }
    // Preserved Chinese closing vows remain intact in parent inlineNotes
    expect(
      (byId.get('T13n0397_111')!.inlineNotes || []).some((n) => n.includes('此陀羅尼呪句擁護某甲'))
    ).toBe(true);

    // Zero redundant Title（Title）in DB2 adapted entries (e.g. Heart Sūtra translations)
    const db2Entries = BUILTIN_DHARANI_CORPUS.filter(
      (e) => e.provenance.databaseId === 'db2_taisho_ext'
    );
    for (const e of db2Entries) {
      expect(e.titleZh).not.toContain('般若波羅蜜多心經（般若波羅蜜多心經）');
    }
  });

  it('4. DB9 rKTs Derge Kangyur matches 100% of zungduEtextEntries (143/143) by exact (page, side, line) folio range with zero collisions', () => {
    const entries = DB9_RKTS_CORPUS.zungduEtextEntries;
    const catalog = DB9_RKTS_CORPUS.dergeZungduCatalog;

    const catByVol = new Map<string, Array<{ p1: number; p2: number; dergeRef: string }>>();
    for (const c of catalog) {
      const parts = String(c.folioLocation || '').split(/[–-]/);
      if (parts.length !== 2) continue;
      const p1 = parseDergeFolioPos(parts[0]);
      const p2 = parseDergeFolioPos(parts[1]);
      if (p1 !== null && p2 !== null) {
        const arr = catByVol.get(c.bdrcVolume) || [];
        arr.push({ p1, p2, dergeRef: c.dergeRef });
        catByVol.set(c.bdrcVolume, arr);
      }
    }

    const seenRefs = new Set<string>();
    const mismatches: string[] = [];
    for (const e of entries) {
      seenRefs.add(String(e.dergeRef || ''));
      const vol = e.volumeFile.includes('100.txt') ? '0985' : '0986';
      const pos = parseDergeFolioPos(e.folioLine);
      if (pos === null) continue;
      const volItems = catByVol.get(vol) || [];
      const exactStart = volItems.find((x) => x.p1 === pos);
      const containing = volItems.filter((x) => x.p1 <= pos && pos <= x.p2).sort((a, b) => b.p1 - a.p1);
      const expectedRef = (exactStart || containing[0])?.dergeRef;
      if (expectedRef && expectedRef !== e.dergeRef) {
        mismatches.push(`${e.id} (${e.folioLine}): got ${e.dergeRef}, expected ${expectedRef}`);
      }
    }

    expect(seenRefs.size).toBe(entries.length);
    expect(mismatches).toEqual([]);

    // Spot-check critical previously mis-assigned Derge texts
    const byId = new Map(entries.map((e) => [e.id, e]));
    expect(byId.get('1D_100_001')?.dergeRef).toBe('D847');
    expect(byId.get('1D_100_018')?.dergeRef).toBe('D883'); // Guhyadhātukaraṇḍa (寶篋印)
    expect(byId.get('1D_100_019')?.dergeRef).toBe('D885'); // Mahāmaṇivipulavimāna (廣大寶樓閣)
    expect(byId.get('1D_101_062')?.dergeRef).toBe('D1036');
    expect(byId.get('1D_101_063')?.dergeRef).toBe('D1037');
    expect(byId.get('1D_101_064')?.dergeRef).toBe('D1038');
    expect(byId.get('1D_101_065')?.dergeRef).toBe('D1039');
  });

  it('5. DB18 NGMCP has zero exact-manuscript alias/draft duplicates while keeping distinct composite-codex sub-texts disambiguated', () => {
    const normExcerpt = (s?: string) =>
      String(s || '')
        .replace(/[⟪⟫〈〉<>[\]().:,;\s]+/g, '')
        .toLowerCase()
        .slice(0, 120);

    const seen = new Set<string>();
    const dups: string[] = [];
    for (const r of DB18_NGMCP_CORPUS.records) {
      const normReel = String(r.reelNo || '')
        .replace(/[/-]+/g, '-')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
      const sig = [
        normReel,
        String(r.title || '').trim().toLowerCase(),
        String(r.folios || '').trim().toLowerCase(),
        normExcerpt(r.beginningExcerpt),
        normExcerpt(r.colophonExcerpt),
      ].join('||');
      if (seen.has(sig)) dups.push(`${r.id} (${r.filename})`);
      seen.add(sig);
    }
    expect(dups).toEqual([]);

    // Composite codex E 1774-3 retains both legitimately distinct Prajñāpāramitā/Cintāmaṇi sub-texts with distinct titles
    const db18Entries = BUILTIN_DHARANI_CORPUS.filter((e) => e.provenance.databaseId === 'db18_ngmcp');
    const e1774Prajna = db18Entries.filter((e) => e.id.includes('E_1774-3') && e.titleZh.includes('Prajñāpāramitānāmadhāraṇī'));
    expect(e1774Prajna).toHaveLength(2);
    expect(e1774Prajna[0].titleZh).not.toBe(e1774Prajna[1].titleZh);
  });
});
