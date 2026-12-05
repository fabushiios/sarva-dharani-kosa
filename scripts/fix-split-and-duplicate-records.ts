/**
 * scripts/fix-split-and-duplicate-records.ts
 *
 * Root-Cause Data Hygiene & Continuity Repair across DB1, DB2, DB9, and DB18:
 *  1. DB1 (Fangshan Stone Canon):
 *     - Coalesces CBETA mid-clause split F28n1071_pF28p0006a1301 + pF28p0006a1401 into one
 *       complete 487-clause, 575-<cb:tt> Sitātapatrā dhāraṇī (healing orphaned 二合 -> bodhisattvebhyaḥ).
 *     - Coalesces F27n1056_pF27p0430a0401 (Sanskrit title line 已上經題) + pF27p0430a0601 (body).
 *     - Cleans stray tone-note leak 沒䭾上 -> 沒䭾 in F27n1048.
 *     - Disambiguates all remaining DB1 duplicate dharaniTitle groups using authentic CBETA XML
 *       <cb:mulu> hierarchy, <head><note> qualifiers (略本, 出《十輪經》, 二道), parent deity context,
 *       and Fangshan work/translator metadata (F27n1048 vs F27n1063, F27n1056 vs F27n1060).
 *  2. DB2 (Taishō Ancient Dhāraṇīs):
 *     - Coalesces verified contiguous CBETA <p cb:type="dharani"> mid-mantra splits in
 *       T16n0665 (013+014, 015+016), T21n1336 (006+007, 031+032, 080+081, 216+217), and
 *       T13n0397 (106+107+108 and 13 contiguous closing-vow splits 109+110 .. 133+134,
 *       preserving Chinese vows verbatim in inlineNotes and eliminating bogus Chinese-as-Sanskrit IAST).
 *     - Removes orphan 2-char closing svāhā stub T16n0665_031 (「莎訶」 detached from <lg> hymn).
 *     - Re-sequences （第 N 呪） ordinal suffixes cleanly with zero gaps.
 *  3. DB9 (rKTs Derge Kangyur gZungs 'dus):
 *     - Fixes page-only folio matching bug (127/143 mis-assigned dergeRef / rktsId / tohokuIds /
 *       wrongly prepended sanskritTitleStandard) using exact (page, side, line) tuple matching.
 *  4. DB18 (NGMCP Descriptive Catalogue):
 *     - Deduplicates 13 upstream alias/draft HTML copies describing identical physical manuscripts.
 *
 * Idempotent: safe to re-run at any time. Regenerates tier1Databases.ts, tier23Databases.ts,
 * and tier5SanskritDb18.ts cleanly.
 */

import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT = process.cwd();
const TIER1_DIR = path.join(ROOT, 'public', 'data', 'tier1');
const TIER23_DIR = path.join(ROOT, 'public', 'data', 'tier23');
const TIER5_DIR = path.join(ROOT, 'public', 'data', 'tier5');
const GENERATED_DIR = path.join(ROOT, 'src', 'data', 'generated');

function safeWordSlice(str: string, maxLen: number): string {
  if (!str || str.length <= maxLen) return str;
  const sub = str.slice(0, maxLen);
  const lastDoubleDanda = Math.max(sub.lastIndexOf(' || '), sub.lastIndexOf(' ｜ '));
  if (lastDoubleDanda >= Math.floor(maxLen * 0.55)) return sub.slice(0, lastDoubleDanda).trim();
  const lastDanda = sub.lastIndexOf(' | ');
  if (lastDanda >= Math.floor(maxLen * 0.6)) return sub.slice(0, lastDanda).trim();
  const lastSpace = sub.lastIndexOf(' ');
  if (lastSpace >= Math.floor(maxLen * 0.65)) return sub.slice(0, lastSpace).trim();
  return Array.from(str).slice(0, maxLen).join('');
}

function isPuaCodePoint(cp: number): boolean {
  return (
    (cp >= 0xe000 && cp <= 0xf8ff) ||
    (cp >= 0xf0000 && cp <= 0xffffd) ||
    (cp >= 0x100000 && cp <= 0x10fffd)
  );
}

/* ============================================================================
 * 1. DB1 Fangshan Stone Canon Repair
 * ========================================================================== */

interface XmlContextInfo {
  mulus: string[];
  headNotes: string[];
}

function parseF28XmlContexts(): Map<string, XmlContextInfo> {
  const gzPath = path.join(ROOT, 'data', 'raw', 'cbeta', 'F28n1071.xml.gz');
  const xml = zlib.gunzipSync(readFileSync(gzPath)).toString('utf8');

  const charMap = new Map<string, string>([
    ['CB16765', '薩'],
    ['CB01007', '葉'],
    ['CB21884', '髻'],
    ['CB00112', '尼'],
    ['CB22066', '鉢'],
    ['CB01002', '㝵'],
    ['CB00501', '䭾'],
    ['CB00155', '冐'],
  ]);
  for (const cm of xml.matchAll(/<char xml:id="(CB\d+)">([\s\S]*?)<\/char>/g)) {
    const [, cid, body] = cm;
    if (charMap.has(cid)) continue;
    const u =
      body.match(/<mapping type="unicode">U\+([0-9A-Fa-f]+)<\/mapping>/) ||
      body.match(/<mapping type="normal_unicode">U\+([0-9A-Fa-f]+)<\/mapping>/);
    if (u) {
      const cp = parseInt(u[1], 16);
      if (!isPuaCodePoint(cp)) {
        charMap.set(cid, String.fromCodePoint(cp));
        continue;
      }
    }
    const nf = body.match(/<localName>normalized form<\/localName>\s*<value>([^<]+)<\/value>/);
    if (nf) charMap.set(cid, nf[1].trim());
  }

  const resolveG = (s: string) =>
    s
      .replace(/<g\s+ref="#(CB\d+)"[^>]*>[\s\S]*?<\/g>/g, (_, id) => charMap.get(id) || '')
      .replace(/<g\s+ref="#(CB\d+)"\s*\/>/g, (_, id) => charMap.get(id) || '');

  const cleanText = (s: string) =>
    resolveG(s.replace(/<note\b[^>]*>[\s\S]*?<\/note>/g, ''))
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, '')
      .trim();

  const extractHeadNotes = (headInner: string): string[] => {
    const notes: string[] = [];
    for (const nm of headInner.matchAll(/<note\b[^>]*place="inline"[^>]*>([\s\S]*?)<\/note>/g)) {
      const t = resolveG(nm[1]).replace(/<[^>]+>/g, '').replace(/\s+/g, '').trim();
      if (t && !/(?:反|切|上|去|入|引)$/.test(t) && !/譯$/.test(t)) {
        notes.push(t);
      }
    }
    return notes;
  };

  // Track div stack using streaming open/close token scan
  const tokenRe =
    /<cb:div\b[^>]*>|<\/cb:div>|<cb:mulu\b[^>]*>([\s\S]*?)<\/cb:mulu>|<head\b[^>]*>([\s\S]*?)<\/head>|<p\b([^>]*\bcb:type="dharani"[^>]*)>/g;

  const stack: Array<{ mulu?: string; headNotes: string[] }> = [];
  const result = new Map<string, XmlContextInfo>();

  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(xml)) !== null) {
    const tok = m[0];
    if (tok.startsWith('<cb:div')) {
      stack.push({ headNotes: [] });
    } else if (tok === '</cb:div>') {
      stack.pop();
    } else if (m[1] !== undefined) {
      const top = stack[stack.length - 1];
      if (top) {
        const cleaned = cleanText(m[1]);
        if (cleaned) top.mulu = cleaned;
      }
    } else if (m[2] !== undefined) {
      const top = stack[stack.length - 1];
      if (top) {
        top.headNotes.push(...extractHeadNotes(m[2]));
      }
    } else if (m[3] !== undefined) {
      const idM = m[3].match(/xml:id="([^"]+)"/);
      if (idM) {
        result.set(idM[1], {
          mulus: stack.map((s) => s.mulu).filter((x): x is string => Boolean(x)),
          headNotes: stack.flatMap((s) => s.headNotes),
        });
      }
    }
  }
  return result;
}

const GENERIC_SUB_HEAD_RE = /^(?:心陁羅(?:尼|𡰱)|隨心陁羅(?:尼|𡰱)|小心陁羅(?:尼|𡰱)|心中心陁羅(?:尼|𡰱)|心真言)$/u;
const CN_ORD = ['其一', '其二', '其三', '其四', '其五', '其六', '其七', '其八'];

function trimMainDeityPrefix(mainTitle: string): string {
  return (
    mainTitle
      .replace(/（[^）]*）$/gu, '')
      .replace(/(?:根本)?(?:大)?(?:陁羅(?:尼|𡰱)|陀羅尼|真言)$/gu, '')
      .trim() || mainTitle
  );
}

async function repairDb1(): Promise<Record<string, unknown>> {
  const db1Path = path.join(TIER1_DIR, 'db1_fangshan.json');
  const db1 = JSON.parse(await fs.readFile(db1Path, 'utf8')) as Record<string, unknown>;
  const records = db1.records as Array<Record<string, unknown>>;

  // 1A. Coalesce F28n1071 pF28p0006a1301 + pF28p0006a1401 (idempotent)
  const idx13 = records.findIndex((r) => r.id === 'F28n1071_pF28p0006a1301');
  const idx14 = records.findIndex((r) => r.id === 'F28n1071_pF28p0006a1401');
  if (idx13 !== -1 && idx14 !== -1) {
    const r13 = records[idx13];
    const r14 = records[idx14];
    const zh13 = String(r13.plainChineseText || '').trim();
    const zh14 = String(r14.plainChineseText || '').trim();
    const iast14 = String(r14.reconstructedIast || '').trim();

    if (!zh14.startsWith(zh13)) {
      r14.lbStart = String(r13.lbStart || '0006a13');
      r14.plainChineseText = `${zh13} ｜ ${zh14}`;
      // Heal orphaned <note place="inline">二合</note> for 毗藥 -> bhyaḥ
      const iast13Fixed = String(r13.reconstructedIast || 'namaḥ sarva buddha bodhisattvebhyaḥ')
        .replace(/\s*\|\|\s*$/, '')
        .replace(/bodhisattve\s+viya$/i, 'bodhisattvebhyaḥ')
        .trim();
      r14.reconstructedIast = `${iast13Fixed} | ${iast14}`;

      const tok13 = (r13.tokens as Array<Record<string, unknown>>) || [];
      const tok14 = (r14.tokens as Array<Record<string, unknown>>) || [];
      const shifted14 = tok14.map((t) =>
        typeof t.clauseIndex === 'number' ? { ...t, clauseIndex: (t.clauseIndex as number) + 1 } : t
      );
      r14.tokens = [...tok13, ...shifted14];
      r14.ttCount = Number(r13.ttCount || 0) + Number(r14.ttCount || 0);
      r14.sdGlyphCount = Number(r13.sdGlyphCount || 0) + Number(r14.sdGlyphCount || 0);

      const pt13 = (r13.phoneticTagCounts as Record<string, number>) || {};
      const pt14 = (r14.phoneticTagCounts as Record<string, number>) || {};
      r14.phoneticTagCounts = {
        erHe: (pt13.erHe || 0) + (pt14.erHe || 0),
        sanHe: (pt13.sanHe || 0) + (pt14.sanHe || 0),
        yin: (pt13.yin || 0) + (pt14.yin || 0),
        tanShe: (pt13.tanShe || 0) + (pt14.tanShe || 0),
      };

      const co13 = (r13.clauseOrigins as string[]) || ['mixed'];
      const co14 = (r14.clauseOrigins as string[]) || [];
      r14.clauseOrigins = [...co13, ...co14];
    }
    records.splice(idx13, 1);
    console.log(
      `[DB1] Merged F28n1071_pF28p0006a1301 -> F28n1071_pF28p0006a1401 (ttCount=${r14.ttCount}, clauses=${(r14.clauseOrigins as string[]).length})`
    );
  }

  // 1B. Coalesce F27n1056 pF27p0430a0401 (已上經題) + pF27p0430a0601 (body) (idempotent)
  const idx04 = records.findIndex((r) => r.id === 'F27n1056_pF27p0430a0401');
  const idx06 = records.findIndex((r) => r.id === 'F27n1056_pF27p0430a0601');
  if (idx04 !== -1 && idx06 !== -1) {
    const r04 = records[idx04];
    const r06 = records[idx06];
    const zh04 = String(r04.plainChineseText || '').trim();
    const zh06 = String(r06.plainChineseText || '').trim();
    if (!zh06.startsWith(zh04)) {
      r06.lbStart = String(r04.lbStart || '0430a04');
      r06.plainChineseText = `${zh04} ｜ ${zh06}`;
      const iast04 = String(r04.reconstructedIast || 'prajñāpāramitāhṛdayasūtram')
        .replace(/\s*\|\|\s*$/, '')
        .trim();
      const iast06 = String(r06.reconstructedIast || '').trim();
      r06.reconstructedIast = `${iast04} | ${iast06}`;

      const tok04 = (r04.tokens as Array<Record<string, unknown>>) || [];
      const tok06 = (r06.tokens as Array<Record<string, unknown>>) || [];
      const shifted06 = tok06.map((t) =>
        typeof t.clauseIndex === 'number' ? { ...t, clauseIndex: (t.clauseIndex as number) + 1 } : t
      );
      r06.tokens = [...tok04, ...shifted06];
      r06.ttCount = Number(r04.ttCount || 0) + Number(r06.ttCount || 0);
      r06.sdGlyphCount = Number(r04.sdGlyphCount || 0) + Number(r06.sdGlyphCount || 0);

      const pt04 = (r04.phoneticTagCounts as Record<string, number>) || {};
      const pt06 = (r06.phoneticTagCounts as Record<string, number>) || {};
      r06.phoneticTagCounts = {
        erHe: (pt04.erHe || 0) + (pt06.erHe || 0),
        sanHe: (pt04.sanHe || 0) + (pt06.sanHe || 0),
        yin: (pt04.yin || 0) + (pt06.yin || 0),
        tanShe: (pt04.tanShe || 0) + (pt06.tanShe || 0),
      };

      const co04 = (r04.clauseOrigins as string[]) || ['derived-reference'];
      const co06 = (r06.clauseOrigins as string[]) || [];
      r06.clauseOrigins = [...co04, ...co06];
    }
    records.splice(idx04, 1);
    console.log(`[DB1] Merged F27n1056_pF27p0430a0401 -> F27n1056_pF27p0430a0601`);
  }

  // 1C. Clean stray tone-note char leak in F27n1048 (沒䭾上 -> 沒䭾) and raw XML tag in F28n1072 title
  for (const r of records) {
    if (r.id === 'F27n1048_pF27p0390a2801' && typeof r.plainChineseText === 'string') {
      r.plainChineseText = r.plainChineseText.replace(/沒䭾上/g, '沒䭾');
    }
    if (r.workId === 'F28n1072' && typeof r.dharaniTitle === 'string' && r.dharaniTitle.includes('<p')) {
      r.dharaniTitle = '一切佛菩薩名集（22卷總持名號與夾注音釋・總序及百處梵音對勘）';
    }
  }

  // 1D. Disambiguate ALL duplicate dharaniTitle groups using authentic CBETA XML context
  const xmlCtxMap = parseF28XmlContexts();

  // Compute nearest preceding non-generic title BEFORE mutating titles
  const origTitles = records.map((r) => String(r.dharaniTitle || '').trim());
  const titleCounts = new Map<string, number>();
  for (const t of origTitles) {
    titleCounts.set(t, (titleCounts.get(t) || 0) + 1);
  }

  // Pass 1: Apply XML-native qualifiers (headNotes like 略本/出《十輪經》, mulu level-3 ordinals 之一..之五, parent mulu, generic sub-mantra parent deity, non-F28n1071 work+translator)
  const newTitles = [...origTitles];
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const base = origTitles[i];
    if ((titleCounts.get(base) || 0) <= 1) continue;

    const workId = String(r.workId || '');
    const xmlId = String(r.xmlId || '');
    const ctx = xmlCtxMap.get(xmlId);

    // Non-F28n1071 works colliding (F27n1048 vs F27n1063, F27n1056 vs F27n1060)
    if (workId !== 'F28n1071') {
      const comp = String(r.compilerOrTranslator || '');
      const shortTrans = comp.includes('不空')
        ? '唐不空譯'
        : comp.includes('慈賢')
          ? '宋慈賢譯'
          : comp.includes('金剛智')
            ? '唐金剛智譯'
            : workId;
      newTitles[i] = `${base}（${workId}・${shortTrans}）`;
      continue;
    }

    // Generic sub-mantra headings: prefix with nearest preceding main deity/sutra title
    if (GENERIC_SUB_HEAD_RE.test(base)) {
      let parentMain = '';
      for (let j = i - 1; j >= Math.max(0, i - 12); j--) {
        if (records[j].workId !== 'F28n1071') break;
        if (!GENERIC_SUB_HEAD_RE.test(origTitles[j])) {
          parentMain = trimMainDeityPrefix(origTitles[j]);
          break;
        }
      }
      if (parentMain) {
        newTitles[i] = `${parentMain}・${base}`;
        continue;
      }
    }

    // Authentic XML <head> inline qualifiers (e.g. 略本, 出《十輪經》)
    if (ctx && ctx.headNotes.length > 0) {
      const nonCountNotes = ctx.headNotes.filter((n) => n !== '二道');
      if (nonCountNotes.length > 0) {
        newTitles[i] = `${base}（${nonCountNotes[0]}）`;
        continue;
      }
    }

    // Authentic XML <cb:mulu level="3"> ordinals (之一, 之二, 之三, 之四, 之五)
    if (ctx && ctx.mulus.length >= 3) {
      const leafMulu = ctx.mulus[ctx.mulus.length - 1];
      const midMulu = ctx.mulus[ctx.mulus.length - 2];
      if (/^之[一二三四五六七八九十]+$/.test(leafMulu)) {
        newTitles[i] = `${base}（${leafMulu}）`;
        continue;
      }
      if (midMulu && !midMulu.startsWith('及') && midMulu !== base) {
        newTitles[i] = `${trimMainDeityPrefix(midMulu)}・${base}`;
        continue;
      }
    }
  }

  // Pass 2: Any remaining collisions (e.g. 二道, 寶髻十二緣生4首, 佛心陁羅尼2首, 釋迦牟尼如來陁羅尼2首, 白衣觀自在3首, 葉衣觀自在3首, 一切如來心/隨心 across rolls)
  const pass2Groups = new Map<string, number[]>();
  newTitles.forEach((t, idx) => {
    const arr = pass2Groups.get(t) || [];
    arr.push(idx);
    pass2Groups.set(t, arr);
  });

  for (const [title, idxs] of pass2Groups.entries()) {
    if (idxs.length <= 1) continue;
    // Check if records span distinct rolls (juan)
    const distinctJuans = new Set(idxs.map((i) => records[i].juan));
    if (distinctJuans.size === idxs.length) {
      for (const i of idxs) {
        const ctx = xmlCtxMap.get(String(records[i].xmlId || ''));
        const sectionTag = ctx?.mulus[0] ? `・${ctx.mulus[0]}` : '';
        newTitles[i] = `${title}（卷${records[i].juan}${sectionTag}）`;
      }
      continue;
    }
    // Check if XML <head> literally says 二道
    const firstCtx = xmlCtxMap.get(String(records[idxs[0]].xmlId || ''));
    const isErDao = firstCtx?.headNotes.includes('二道') && idxs.length === 2;
    idxs.forEach((i, k) => {
      if (isErDao) {
        newTitles[i] = `${title}（二道之${k === 0 ? '一' : '二'}）`;
      } else {
        const ord = CN_ORD[k] || `之${k + 1}`;
        newTitles[i] = `${title}（${ord}）`;
      }
    });
  }

  // Apply updated titles & verify 0 duplicates
  const finalSet = new Set<string>();
  let renamedCount = 0;
  for (let i = 0; i < records.length; i++) {
    if (records[i].dharaniTitle !== newTitles[i]) {
      records[i].dharaniTitle = newTitles[i];
      renamedCount++;
    }
    if (finalSet.has(newTitles[i])) {
      throw new Error(`DB1 duplicate title remains after repair: ${newTitles[i]}`);
    }
    finalSet.add(newTitles[i]);
  }

  // Update summary & f28n1071Stats
  const f1071Count = records.filter((r) => r.workId === 'F28n1071').length;
  const summary = db1.summary as Record<string, unknown>;
  if (summary) {
    summary.totalRecordsCount = records.length;
    if (Array.isArray(summary.highlights)) {
      summary.highlights = (summary.highlights as string[]).map((h) =>
        h.replace(/730\s*首陀羅尼/g, `${f1071Count} 首陀羅尼（已合併 0006a13+0006a14 跨欄斷段）`)
      );
    }
  }
  const f28Stats = db1.f28n1071Stats as Record<string, unknown>;
  if (f28Stats) {
    f28Stats.totalDharaniBlocks = f1071Count;
  }

  await fs.writeFile(db1Path, JSON.stringify(db1, null, 2), 'utf8');
  console.log(
    `[DB1] Complete: ${records.length} records (${f1071Count} F28n1071), 0 duplicate titles (${renamedCount} disambiguated).`
  );
  return db1;
}

/* ============================================================================
 * 2. DB2 Taishō Ancient Dhāraṇīs Repair
 * ========================================================================== */

async function repairDb2(): Promise<Record<string, unknown>> {
  const db2Path = path.join(TIER1_DIR, 'db2_taisho_ext.json');
  const db2 = JSON.parse(await fs.readFile(db2Path, 'utf8')) as Record<string, unknown>;
  let ads = (db2.ancientDharanis as Array<Record<string, unknown>>) || [];

  const byId = new Map(ads.map((r) => [String(r.id), r]));
  const toDrop = new Set<string>();

  const mergeMantras = (firstId: string, secondId: string, label: string) => {
    const a = byId.get(firstId);
    const b = byId.get(secondId);
    if (!a || !b) return;
    const zhA = String(a.dharaniTextZh || '').trim();
    const zhB = String(b.dharaniTextZh || '').trim();
    const alreadyMerged =
      zhA.endsWith(zhB) || (zhB.length >= 12 && zhA.includes(zhB.slice(0, 20)));
    if (!alreadyMerged) {
      a.dharaniTextZh = `${zhA} ｜ ${zhB}`;
      const iastA = String(a.reconstructedIast || '').replace(/\s*\|\|\s*$/, '').trim();
      const iastB = String(b.reconstructedIast || '').trim();
      if (iastA && iastB) {
        a.reconstructedIast = `${iastA} | ${iastB}`;
      }
      const notesA = (a.inlineNotes as string[]) || [];
      const notesB = (b.inlineNotes as string[]) || [];
      a.inlineNotes = Array.from(new Set([...notesA, ...notesB])).slice(0, 15);
    }
    toDrop.add(secondId);
    console.log(`[DB2] Merged ${firstId} + ${secondId} (${label})`);
  };

  // 2A. T16n0665 mid-mantra splits & orphan 2-char 莎訶
  mergeMantras('T16n0665_013', 'T16n0665_014', 'T16n0665 Vaiśravaṇa dhāraṇī split across <lb n="0430c23"/>');
  mergeMantras('T16n0665_015', 'T16n0665_016', 'T16n0665 Vaiśravaṇa root dhāraṇī split across <lb n="0431a07"/>');
  if (byId.has('T16n0665_031') && String(byId.get('T16n0665_031')!.dharaniTextZh || '').trim() === '莎訶') {
    toDrop.add('T16n0665_031');
    console.log('[DB2] Removed orphan 2-char closing svāhā stub T16n0665_031 (detached from <lg> Sarasvatī hymn)');
  }

  // 2B. T21n1336 verified zero-prose contiguous mid-mantra splits
  mergeMantras('T21n1336_006', 'T21n1336_007', 'T21n1336 Kaśyapa Buddha dhāraṇī final svāhā clause');
  mergeMantras('T21n1336_031', 'T21n1336_032', 'T21n1336 Clause 1 + Clauses 2-9 split');
  mergeMantras('T21n1336_080', 'T21n1336_081', 'T21n1336 Avalokiteśvara heart dhāraṇī mid-mantra split');
  mergeMantras('T21n1336_216', 'T21n1336_217', 'T21n1336 Maheśvara dhāraṇī mid-phrase split');

  // 2C. T13n0397 須彌藏分 contiguous Chinese closing-vow splits
  // Special 3-block sequence: 106 (mantra) + 107 (Chinese vow) + 108 (Sanskrit continuation)
  const attachChineseVowNote = (parentId: string, vowId: string) => {
    const parent = byId.get(parentId);
    const vow = byId.get(vowId);
    if (!parent || !vow) return;
    const vowText = String(vow.dharaniTextZh || '').trim();
    const notes = (parent.inlineNotes as string[]) || [];
    const tag = `结愿回向句：${vowText}`;
    if (!notes.includes(tag)) {
      notes.push(tag);
      parent.inlineNotes = notes;
    }
    toDrop.add(vowId);
  };

  if (byId.has('T13n0397_106') && byId.has('T13n0397_107')) {
    attachChineseVowNote('T13n0397_106', 'T13n0397_107');
    if (byId.has('T13n0397_108')) {
      mergeMantras('T13n0397_106', 'T13n0397_108', 'T13n0397_106 + vow 107 + Sanskrit continuation 108');
    }
  }

  const vowPairs: Array<[string, string]> = [
    ['T13n0397_109', 'T13n0397_110'],
    ['T13n0397_111', 'T13n0397_112'],
    ['T13n0397_113', 'T13n0397_114'],
    ['T13n0397_115', 'T13n0397_116'],
    ['T13n0397_117', 'T13n0397_118'],
    ['T13n0397_119', 'T13n0397_120'],
    ['T13n0397_121', 'T13n0397_122'],
    ['T13n0397_123', 'T13n0397_124'],
    ['T13n0397_125', 'T13n0397_126'],
    ['T13n0397_127', 'T13n0397_128'],
    ['T13n0397_129', 'T13n0397_130'],
    ['T13n0397_131', 'T13n0397_132'],
    ['T13n0397_133', 'T13n0397_134'],
  ];
  for (const [pId, vId] of vowPairs) {
    if (byId.has(pId) && byId.has(vId)) {
      attachChineseVowNote(pId, vId);
    }
  }
  console.log(`[DB2] Coalesced ${toDrop.size} split/vow/orphan blocks across T16n0665, T21n1336, and T13n0397.`);

  ads = ads.filter((r) => !toDrop.has(String(r.id)));

  // Re-sequence （第 N 呪） ordinal suffixes cleanly within each (workId, baseTitle) group so no gaps remain
  const groupIndices = new Map<string, number[]>();
  const baseOf = (t: string) => t.replace(/（第\s*\d+\s*呪）$/, '').trim();
  ads.forEach((r, idx) => {
    const t = String(r.dharaniTitle || '');
    if (/（第\s*\d+\s*呪）$/.test(t)) {
      const k = `${r.workId}::${baseOf(t)}`;
      const arr = groupIndices.get(k) || [];
      arr.push(idx);
      groupIndices.set(k, arr);
    }
  });
  for (const [k, idxs] of groupIndices.entries()) {
    const base = k.split('::')[1];
    if (idxs.length === 1) {
      ads[idxs[0]].dharaniTitle = base;
    } else {
      idxs.forEach((idx, pos) => {
        ads[idx].dharaniTitle = `${base}（第 ${pos + 1} 呪）`;
      });
    }
  }

  db2.ancientDharanis = ads;
  const summary = db2.summary as Record<string, unknown>;
  if (summary) {
    summary.mantraOrDharaniCount = ads.length;
    const lexLen = ((db2.lexiconEntries as unknown[]) || []).length;
    const trLen = ((db2.siddhamTreatises as unknown[]) || []).length;
    const chLen = ((db2.siddham18Chapters as unknown[]) || []).length;
    summary.totalRecordsCount = lexLen + trLen + chLen + ads.length;
  }

  await fs.writeFile(db2Path, JSON.stringify(db2, null, 2), 'utf8');
  console.log(`[DB2] Complete: ${ads.length} clean ancientDharanis.`);
  return db2;
}

/* ============================================================================
 * 3. Regenerate src/data/generated/tier1Databases.ts
 * ========================================================================== */

async function regenerateTier1Ts(db1: Record<string, unknown>, db2: Record<string, unknown>) {
  const db3 = JSON.parse(await fs.readFile(path.join(TIER1_DIR, 'db3_dsbc_gretil.json'), 'utf8')) as Record<string, unknown>;
  const db4 = JSON.parse(await fs.readFile(path.join(TIER1_DIR, 'db4_84000.json'), 'utf8')) as Record<string, unknown>;
  const db5 = JSON.parse(await fs.readFile(path.join(TIER1_DIR, 'db5_buddhanexus.json'), 'utf8')) as Record<string, unknown>;
  const db6 = JSON.parse(await fs.readFile(path.join(TIER1_DIR, 'db6_sarit.json'), 'utf8')) as Record<string, unknown>;

  const db1Recs = db1.records as Array<Record<string, unknown>>;
  const db1Compact = {
    ...db1,
    records: db1Recs.map((r, idx) => {
      const xmlId = String(r.xmlId || '');
      const workId = String(r.workId || '');
      const allToks = (r.tokens as Array<{ tokenType?: string }>) || [];
      const keepHeadTokens =
        xmlId === 'pF28p0038a0301' || idx < 5 || idx === 92 || workId !== 'F28n1071';
      const compactTokens = keepHeadTokens
        ? [
            ...allToks.slice(0, 30),
            ...allToks.slice(30).filter((t) => t.tokenType === 'cb_tt'),
          ]
        : allToks.filter((t) => t.tokenType === 'cb_tt');
      return {
        ...r,
        compilerOrTranslator: r.compilerOrTranslator || '唐 行琳 集',
        plainChineseText: r.plainChineseText,
        reconstructedIast: r.reconstructedIast,
        ...(Array.isArray(r.clauseOrigins) ? { clauseOrigins: r.clauseOrigins } : {}),
        tokens: compactTokens,
      };
    }),
  };

  const db2Any = db2 as {
    summary: unknown;
    lexiconEntries: unknown[];
    siddhamTreatises: unknown[];
    siddhamRegistryStats: unknown;
    siddham18Chapters: Array<Record<string, unknown>>;
    ancientDharanis: Array<Record<string, unknown>>;
  };
  const db2TsCompact = {
    ...db2Any,
    lexiconEntries: db2Any.lexiconEntries || [],
    siddham18Chapters: (db2Any.siddham18Chapters || []).map((ch) => ({
      ...ch,
      sampleCells: ((ch.sampleCells as unknown[]) || []).slice(0, 5),
    })),
    ancientDharanis: (db2Any.ancientDharanis || []).map((r, idx) => {
      const workId = String(r.workId || '');
      const notes = (r.inlineNotes as string[]) || [];
      const keepNotes =
        idx < 8 ||
        workId === 'T09n0262' ||
        workId === 'T10n0293' ||
        workId === 'T16n0665' ||
        workId.startsWith('T08') ||
        notes.some((n) => n.startsWith('结愿回向句'));
      return {
        ...r,
        dharaniTextZh: safeWordSlice(String(r.dharaniTextZh || ''), 6000),
        reconstructedIast: safeWordSlice(String(r.reconstructedIast || ''), 8000),
        inlineNotes: keepNotes ? notes.slice(0, 4) : [],
      };
    }),
  };

  const db3Any = db3 as {
    summary: unknown;
    dharaniSamgrahaSections: Array<Record<string, unknown>>;
    dsbcBooks?: unknown[];
    gretilExpandedRecords: Array<Record<string, unknown>>;
  };
  const db3Compact = {
    ...db3Any,
    dharaniSamgrahaSections: (db3Any.dharaniSamgrahaSections || []).map((s) => ({
      ...s,
      paragraphsIast: ((s.paragraphsIast as string[]) || []).slice(0, 16),
      paragraphsDevanagari: ((s.paragraphsDevanagari as string[]) || []).slice(0, 4),
      extractedMantras: (s.extractedMantras as string[]) || [],
    })),
    dsbcBooks: db3Any.dsbcBooks || [],
    gretilExpandedRecords: (db3Any.gretilExpandedRecords || []).map((g) => ({
      ...g,
      textExcerptIast: safeWordSlice(String(g.textExcerptIast || ''), 1200),
      extractedMantras: (g.extractedMantras as string[]) || [],
    })),
  };

  const db4Any = db4 as {
    summary: unknown;
    records: Array<Record<string, unknown>>;
    glossary: unknown[];
  };
  const db4Compact = {
    ...db4Any,
    records: (db4Any.records || []).map((r, idx) => ({
      ...r,
      mantras: ((r.mantras as Array<Record<string, unknown>>) || []).map((m) => ({
        ...m,
        sanskritIast: m.sanskritIast,
        criticalNotes:
          idx < 4
            ? ((m.criticalNotes as string[]) || []).slice(0, 3)
            : ((m.criticalNotes as string[]) || []).slice(0, 1).map((n) => safeWordSlice(n, 160)),
      })),
      ...(Array.isArray(r.tibetanAlignedLines)
        ? { tibetanAlignedLines: (r.tibetanAlignedLines as unknown[]).slice(0, 6) }
        : {}),
      ...(Array.isArray(r.englishAlignedLines)
        ? { englishAlignedLines: (r.englishAlignedLines as unknown[]).slice(0, 6) }
        : {}),
    })),
    glossary: (db4Any.glossary || []).slice(0, 55),
  };

  const db5Any = db5 as {
    summary: unknown;
    records: Array<Record<string, unknown>>;
  };
  const db5Compact = {
    ...db5Any,
    records: (db5Any.records || []).map((r) => ({
      ...r,
      ...(Array.isArray(r.colophonsExtracted)
        ? { colophonsExtracted: (r.colophonsExtracted as unknown[]).slice(0, 18) }
        : {}),
      sampleSegments: ((r.sampleSegments as unknown[]) || []).slice(0, 12),
    })),
  };

  const db6Any = db6 as {
    summary: unknown;
    records: Array<Record<string, unknown>>;
  };
  const db6Compact = {
    ...db6Any,
    records: (db6Any.records || []).map((r) =>
      r.filename === 'caryamelapakapradipa.xml'
        ? {
            ...r,
            featuredUnits: ((r.featuredUnits as Array<Record<string, unknown>>) || []).map(
              (u, idx) => ({
                ...u,
                cleanSanskritIast: u.cleanSanskritIast,
                criticalApparatus:
                  idx < 5 ? ((u.criticalApparatus as unknown[]) || []).slice(0, 3) : [],
              })
            ),
          }
        : r
    ),
  };

  const summaries = [
    db1Compact.summary,
    db2TsCompact.summary,
    db3Compact.summary,
    db4Compact.summary,
    db5Compact.summary,
    db6Compact.summary,
  ];

  const tsContent = `/**
 * src/data/generated/tier1Databases.ts
 * AUTO-GENERATED by scripts/fix-split-and-duplicate-records.ts — DO NOT EDIT MANUALLY.
 * Genuine Category I Open-Source Structured Corpora (Databases #1–#6, Features F3–F8)
 */

import type {
  DatabaseId,
  DatabaseMetadataSummary,
  Db1FangshanCorpus,
  Db2TaishoExtCorpus,
  Db3DsbcGretilCorpus,
  Db4EightFourThousandCorpus,
  Db5BuddhaNexusCorpus,
  Db6SaritCorpus,
} from '../../types/corpus';

export const DB1_FANGSHAN_CORPUS: Db1FangshanCorpus = ${JSON.stringify(db1Compact)};

export const DB2_TAISHO_EXT_CORPUS: Db2TaishoExtCorpus = ${JSON.stringify(db2TsCompact)};

export const DB3_DSBC_GRETIL_CORPUS: Db3DsbcGretilCorpus = ${JSON.stringify(db3Compact)};

export const DB4_84000_CORPUS: Db4EightFourThousandCorpus = ${JSON.stringify(db4Compact)};

export const DB5_BUDDHANEXUS_CORPUS: Db5BuddhaNexusCorpus = ${JSON.stringify(db5Compact)};

export const DB6_SARIT_CORPUS: Db6SaritCorpus = ${JSON.stringify(db6Compact)};

export const TIER1_DATABASE_SUMMARIES: DatabaseMetadataSummary[] = ${JSON.stringify(summaries, null, 2)};

export const TIER1_DATABASES_BY_ID: Record<
  'db1_fangshan' | 'db2_taisho_ext' | 'db3_dsbc_gretil' | 'db4_84000' | 'db5_buddhanexus' | 'db6_sarit',
  | Db1FangshanCorpus
  | Db2TaishoExtCorpus
  | Db3DsbcGretilCorpus
  | Db4EightFourThousandCorpus
  | Db5BuddhaNexusCorpus
  | Db6SaritCorpus
> = {
  db1_fangshan: DB1_FANGSHAN_CORPUS,
  db2_taisho_ext: DB2_TAISHO_EXT_CORPUS,
  db3_dsbc_gretil: DB3_DSBC_GRETIL_CORPUS,
  db4_84000: DB4_84000_CORPUS,
  db5_buddhanexus: DB5_BUDDHANEXUS_CORPUS,
  db6_sarit: DB6_SARIT_CORPUS,
};

export function isTier1DatabaseId(id: string): id is keyof typeof TIER1_DATABASES_BY_ID {
  return id in TIER1_DATABASES_BY_ID;
}
`;

  const outPath = path.join(GENERATED_DIR, 'tier1Databases.ts');
  await fs.writeFile(outPath, tsContent, 'utf8');
  console.log(`[Tier1 TS] Wrote ${outPath} (${(tsContent.length / 1024 / 1024).toFixed(2)} MB)`);
}

/* ============================================================================
 * 4. DB9 rKTs Derge Folio-Range Repair & tier23Databases.ts Regeneration
 * ========================================================================== */

function parseFolioPos(s: string): number | null {
  const m = String(s || '').trim().match(/^(\d+)'?([ab])(\d+)/);
  if (!m) return null;
  return parseInt(m[1], 10) * 100 + (m[2] === 'b' ? 50 : 0) + parseInt(m[3], 10);
}

async function repairDb9AndRegenerateTier23() {
  const db9Path = path.join(TIER23_DIR, 'db9_rkts.json');
  const db9 = JSON.parse(await fs.readFile(db9Path, 'utf8')) as Record<string, unknown>;
  const catalog = (db9.dergeZungduCatalog as Array<Record<string, unknown>>) || [];
  const entries = (db9.zungduEtextEntries as Array<Record<string, unknown>>) || [];

  const catByVol = new Map<string, Array<{ p1: number; p2: number; item: Record<string, unknown> }>>();
  const catByRef = new Map<string, Record<string, unknown>>();
  for (const c of catalog) {
    catByRef.set(String(c.dergeRef || ''), c);
    const vol = String(c.bdrcVolume || '');
    const parts = String(c.folioLocation || '').split(/[–-]/);
    if (parts.length === 2) {
      const p1 = parseFolioPos(parts[0]);
      const p2 = parseFolioPos(parts[1]);
      if (p1 !== null && p2 !== null) {
        const arr = catByVol.get(vol) || [];
        arr.push({ p1, p2, item: c });
        catByVol.set(vol, arr);
      }
    }
  }

  let fixedRefs = 0;
  const seenRefs = new Set<string>();

  for (const e of entries) {
    const vol = String(e.volumeFile || '').includes('100.txt') ? '0985' : '0986';
    const pos = parseFolioPos(String(e.folioLine || ''));
    if (pos === null) continue;
    const volItems = catByVol.get(vol) || [];
    const exactStart = volItems.find((x) => x.p1 === pos)?.item;
    const containing = volItems.filter((x) => x.p1 <= pos && pos <= x.p2).sort((a, b) => b.p1 - a.p1);
    const before = volItems.filter((x) => x.p1 <= pos).sort((a, b) => b.p1 - a.p1);
    const matched = exactStart || containing[0]?.item || before[0]?.item;
    if (!matched) continue;

    const oldRef = String(e.dergeRef || '');
    const newRef = String(matched.dergeRef || '');
    const oldCat = catByRef.get(oldRef);
    const oldStdSkt = oldCat ? String(oldCat.sanskritTitleStandard || '') : '';
    const newStdSkt = String(matched.sanskritTitleStandard || '');

    // Unwrap any previously-prepended WRONG standard title: `${oldStdSkt} (${convertedTitle})` -> convertedTitle
    let curTitle = String(e.sanskritTitleIast || '').trim();
    if (oldRef !== newRef && oldStdSkt && curTitle.startsWith(`${oldStdSkt} (`) && curTitle.endsWith(')')) {
      curTitle = curTitle.slice(oldStdSkt.length + 2, -1).trim();
    } else if (
      oldRef === newRef &&
      newStdSkt &&
      curTitle.startsWith(`${newStdSkt} (`) &&
      curTitle.endsWith(')')
    ) {
      // already cleanly wrapped for the right catalog item
    }

    if (oldRef !== newRef) {
      fixedRefs++;
      e.dergeRef = newRef;
      const rktsId = String(matched.rktsId || '');
      e.crossRefs = {
        ...((e.crossRefs as Record<string, unknown>) || {}),
        rktsIds: rktsId ? [rktsId, newRef] : [newRef],
        tohokuIds: [`Toh ${newRef.replace(/^D/, '')}`],
        bdrcWorkId: 'MW22084',
      };
      if (String(e.folioLine || '').startsWith('1b1') && e.volumeFile === '1D/101.txt') {
        e.sanskritTitleIast = curTitle.startsWith('Āryamahāvajrameruśikharakūṭāgāradhāraṇī')
          ? curTitle
          : `Āryamahāvajrameruśikharakūṭāgāradhāraṇī (${curTitle})`;
      } else if (
        newStdSkt &&
        !curTitle.toLowerCase().includes(newStdSkt.toLowerCase().slice(0, 8))
      ) {
        e.sanskritTitleIast = `${newStdSkt} (${curTitle})`;
      } else {
        e.sanskritTitleIast = curTitle;
      }
    }
    seenRefs.add(newRef);
  }

  if (seenRefs.size !== entries.length) {
    throw new Error(`DB9 dergeRef collision remains: ${seenRefs.size} unique / ${entries.length} entries`);
  }

  await fs.writeFile(db9Path, JSON.stringify(db9, null, 2), 'utf8');
  console.log(`[DB9] Fixed ${fixedRefs} mis-mapped dergeRefs (${seenRefs.size}/${entries.length} unique 1-to-1 matches).`);

  // Regenerate src/data/generated/tier23Databases.ts
  const db7 = JSON.parse(await fs.readFile(path.join(TIER23_DIR, 'db7_cudl_hidas.json'), 'utf8'));
  const db8 = JSON.parse(await fs.readFile(path.join(TIER23_DIR, 'db8_polyglotta.json'), 'utf8'));
  const db10 = JSON.parse(await fs.readFile(path.join(TIER23_DIR, 'db10_all_nibs.json'), 'utf8'));
  const db11 = JSON.parse(await fs.readFile(path.join(TIER23_DIR, 'db11_idp_dunhuang.json'), 'utf8'));
  const db12 = JSON.parse(await fs.readFile(path.join(TIER23_DIR, 'db12_muktabodha_ochs.json'), 'utf8'));

  const tsContent = `/**
 * src/data/generated/tier23Databases.ts
 * Auto-generated by scripts/fix-split-and-duplicate-records.ts
 * Complete Category II & III Databases (DBs #7–#12) for 梵音寶典 · Sarva-Dhāraṇī-Kośa (M3)
 */

import type {
  DatabaseMetadataSummary,
  Db7CudlHidasCorpus,
  Db8PolyglottaCorpus,
  Db9RktsCorpus,
  Db10AllNibsCorpus,
  Db11IdpDunhuangCorpus,
  Db12MuktabodhaOchsCorpus,
} from '../../types/corpus';

export const DB7_CUDL_HIDAS_CORPUS: Db7CudlHidasCorpus = ${JSON.stringify(db7, null, 2)};

export const DB8_POLYGLOTTA_CORPUS: Db8PolyglottaCorpus = ${JSON.stringify(db8, null, 2)};

export const DB9_RKTS_CORPUS: Db9RktsCorpus = ${JSON.stringify(db9, null, 2)};

export const DB10_ALL_NIBS_CORPUS: Db10AllNibsCorpus = ${JSON.stringify(db10, null, 2)};

export const DB11_IDP_DUNHUANG_CORPUS: Db11IdpDunhuangCorpus = ${JSON.stringify(db11, null, 2)};

export const DB12_MUKTABODHA_OCHS_CORPUS: Db12MuktabodhaOchsCorpus = ${JSON.stringify(db12, null, 2)};

export const TIER23_DATABASE_SUMMARIES: DatabaseMetadataSummary[] = [
  DB7_CUDL_HIDAS_CORPUS.summary,
  DB8_POLYGLOTTA_CORPUS.summary,
  DB9_RKTS_CORPUS.summary,
  DB10_ALL_NIBS_CORPUS.summary,
  DB11_IDP_DUNHUANG_CORPUS.summary,
  DB12_MUKTABODHA_OCHS_CORPUS.summary,
];

export const TIER23_DATABASES_BY_ID = {
  db7_cudl_hidas: DB7_CUDL_HIDAS_CORPUS,
  db8_polyglotta: DB8_POLYGLOTTA_CORPUS,
  db9_rkts: DB9_RKTS_CORPUS,
  db10_all_nibs: DB10_ALL_NIBS_CORPUS,
  db11_idp_dunhuang: DB11_IDP_DUNHUANG_CORPUS,
  db12_muktabodha_ochs: DB12_MUKTABODHA_OCHS_CORPUS,
} as const;
`;

  const outPath = path.join(GENERATED_DIR, 'tier23Databases.ts');
  await fs.writeFile(outPath, tsContent, 'utf8');
  console.log(`[Tier23 TS] Wrote ${outPath} (${(tsContent.length / 1024 / 1024).toFixed(2)} MB)`);
}

/* ============================================================================
 * 5. DB18 NGMCP Exact-Manuscript Deduplication & tier5SanskritDb18.ts Regeneration
 * ========================================================================== */

async function repairDb18AndRegenerateTs() {
  const db18Path = path.join(TIER5_DIR, 'db18_ngmcp.json');
  const db18 = JSON.parse(await fs.readFile(db18Path, 'utf8')) as Record<string, unknown>;
  const records = (db18.records as Array<Record<string, unknown>>) || [];
  const beforeCount = records.length;

  const normExcerpt = (s: unknown) =>
    String(s || '')
      .replace(/[⟪⟫〈〉<>[\]().:,;\s]+/g, '')
      .toLowerCase()
      .slice(0, 120);

  const dedupedByKey = new Map<string, Record<string, unknown>>();
  for (const r of records) {
    const normReel = String(r.reelNo || '')
      .replace(/[/-]+/g, '-')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
    const normTitle = String(r.title || '').trim().toLowerCase();
    const sig = [
      normReel,
      normTitle,
      String(r.folios || '').trim().toLowerCase(),
      normExcerpt(r.beginningExcerpt),
      normExcerpt(r.colophonExcerpt),
    ].join('||');
    const existing = dedupedByKey.get(sig);
    if (!existing) {
      dedupedByKey.set(sig, r);
    } else {
      const existingUnchecked = ((existing.categories as string[]) || []).some((c) =>
        /unchecked|needing revisions/i.test(c)
      );
      const candidateUnchecked = ((r.categories as string[]) || []).some((c) =>
        /unchecked|needing revisions/i.test(c)
      );
      if (existingUnchecked && !candidateUnchecked) {
        dedupedByKey.set(sig, r);
      }
    }
  }

  const deduped = Array.from(dedupedByKey.values());
  db18.records = deduped;

  const withSanskritExcerpts = deduped.filter(
    (r) => Array.isArray(r.extractedMantrasIast) && (r.extractedMantrasIast as unknown[]).length > 0
  ).length;
  const totalExtractedClauses = deduped.reduce(
    (s, r) => s + (Array.isArray(r.extractedMantrasIast) ? (r.extractedMantrasIast as unknown[]).length : 0),
    0
  );
  const pureNonSanskritCount = deduped.filter((r) => Boolean(r.isPureNonSanskrit)).length;

  const summary = db18.summary as Record<string, unknown>;
  if (summary) {
    summary.descriptiveBuddhistCount = deduped.length;
    summary.withSanskritExcerpts = withSanskritExcerpts;
    summary.totalExtractedClauses = totalExtractedClauses;
    summary.pureNonSanskritCount = pureNonSanskritCount;
  }
  const manifest = (db18.sourceCoverageManifest as Array<Record<string, unknown>>) || [];
  if (manifest[0]) {
    manifest[0].recordCount = deduped.length;
  }

  await fs.writeFile(db18Path, JSON.stringify(db18, null, 2), 'utf8');
  console.log(
    `[DB18] Deduplicated ${beforeCount - deduped.length} exact-manuscript alias/draft entries (${beforeCount} -> ${deduped.length}).`
  );

  // Emit tier5SanskritDb18.ts in exact multi-line RAW_CHUNKS format (maxLineLen < 12000)
  const jsonText = JSON.stringify(db18);
  const chunkSize = 4000;
  const chunks: string[] = [];
  for (let i = 0; i < jsonText.length; i += chunkSize) {
    chunks.push(JSON.stringify(jsonText.slice(i, i + chunkSize)));
  }
  const tsText = `/**
 * src/data/generated/tier5SanskritDb18.ts
 * AUTO-GENERATED by scripts/fix-split-and-duplicate-records.ts — DO NOT EDIT MANUALLY.
 * Lossless Tier 5 Sanskrit corpus payload (0% truncation, 100% authentic open-access sources).
 */
import type { Db18NgmcpCorpus } from './tier5SanskritTypes';

const RAW_CHUNKS: string[] = [
  ${chunks.join(',\n  ')},
];

export const DB18_NGMCP_CORPUS: Db18NgmcpCorpus = JSON.parse(RAW_CHUNKS.join('')) as Db18NgmcpCorpus;
`;

  const outPath = path.join(GENERATED_DIR, 'tier5SanskritDb18.ts');
  await fs.writeFile(outPath, tsText, 'utf8');
  console.log(`[DB18 TS] Wrote ${outPath} (${(tsText.length / 1024 / 1024).toFixed(2)} MB)`);
}

async function main() {
  console.log('=== Running Root-Cause Data Continuity & Deduplication Repair ===');
  const db1 = await repairDb1();
  const db2 = await repairDb2();
  await regenerateTier1Ts(db1, db2);
  await repairDb9AndRegenerateTier23();
  await repairDb18AndRegenerateTs();
  console.log('=== All JSON & generated TS modules repaired cleanly! ===');
}

main().catch((err) => {
  console.error('Repair failed:', err);
  process.exit(1);
});
