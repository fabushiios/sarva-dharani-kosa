import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DB23_ADAPTED_DHARANIS,
  DB23_ALL_SAT_ZUZO_ANNOTATIONS,
  DB23_ALL_SAT_ZUZO_TREATISES,
  DB23_ALL_SAT_ZUZO_VOLUMES,
  DB24_ADAPTED_DHARANIS,
  DB25_ADAPTED_DHARANIS,
  TIER5_EASTASIA_ADAPTED_DHARANIS,
  TIER5_EASTASIA_DATABASE_SUMMARIES,
  TIER5_EASTASIA_JSON_MANIFEST,
  TIER5_EASTASIA_PROXY_HOSTS,
  buildSatZuzoCropUrl,
} from '../../src/data/kosa-corpus/tier5-eastasia-adapter';
import {
  DB23_HOBOGIRIN_CORPUS,
  DB23_INBUDS_INDEX,
  DB23_SAT_OMEKAS_CORPUS,
  DB23_SAT_ZUZO_PARTS,
  DB23_SAT_ZUZO_PART_FILES,
  DB24_JP_IIIF_MANUSCRIPTS_CORPUS,
  DB25_KORYO_TRIPITAKA_CORPUS,
} from '../../src/data/generated/tier5EastAsiaDatabases';
import {
  canChantDharaniEntry,
  hasEntryCompleteOriginalSanskrit,
  isClassicalChineseOnlyEntry,
  resolveVerseFieldOrigin,
} from '../../src/core/provenance/fieldProvenance';
import { isProvenancePlaceholderMeaning } from '../../src/core/sanskrit/sanskritLexicon';
import { iastToSiddham } from '../../src/core/sanskrit/transliterator';
import { iastToSiddhamUnicode } from '../../src/core/transliterator';

const HARD_MAX_BYTES = 18 * 1024 * 1024;
const PUA_RE = /[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFF}]/u;
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const BMP_COMPAT_RE = /[\uF900-\uFAFF]/;
const UNRESOLVED_GAIJI_RE = /#(?:CB|SD|RJ)-?[0-9A-Za-z]+|\[(?:CB|SD|RJ)[0-9A-Za-z-]+\]/;
const SAT_CBETA_GAIJI_ENTITY_RE = /&(?:T\d+|M\d+|MT\d+|I-CB\d+|HNG[0-9-]+)[;；]?|HD-IB-[0-9A-F]+/;
const RESIDUAL_HTML_ENTITY_RE = /&(?:amp|lt|gt|quot|apos|nbsp|#\d+|#x[0-9a-f]+);/i;
const RAW_HTML_TAG_RE = /<\/?(?:b|i|div|span|p|br|a|table|tr|td|script|style|title|siddham)\b[^>]*>/i;
const KABC_IDS_GAIJI_RE = /[▼%]\(|夕\+頁\)|\(嶙-山\)|[+*()]/;
const FANQIE_TONE_PARENS_RE = /[（(][^）)]*(?:切|反|去聲|去声|上聲|上声|平聲|平声|入聲|入声)[）)]/;
const UNWRAPPED_WONJU_RE =
  /(?:(?<![第百十])(?:二合|三合|四合)(?![掌腕指印灑])|(?<!南無|南謨)(?:上音|去音|平音|入音)(?!如來)|半音|下同|音[\u4E00-\u9FFF]{1,3}[反切]|[丁商停烏][\u4E00-\u9FFF]{1,2}[反切])/;
const HANGUL_RE = /[\uAC00-\uD7A3\u1100-\u11FF\u3130-\u318F]/;
const KOREAN_PROSE_LEAK_RE =
  /[.?!,]|니라|외우고|외운다|대명을|중생|보호하기|보리수나무|다음과|같은|이것이|다음에|마땅히|갖가지|지니고|온갖|경례|금강보/;
const STRICT_IAST_RE = /^[-a-zA-ZāīūṛṝḷḹēōṃḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ'\u0310\s|—–.,:;!?()]+$/;
const NOTO_SANS_SIDDHAM_VALID_RE = /^[\u{11580}-\u{115B5}\u{115B8}-\u{115DD} ]+$/u;

const PURE_METADATA_URI_HOSTS = new Set([
  'doi.org',
  'creativecommons.org',
  'rightsstatements.org',
  'hdl.handle.net',
]);

const URL_FIELD_KEYS = new Set([
  'manifestUrl',
  'manifestV2Url',
  'manifestV3Url',
  'viewerUrl',
  'itemUrl',
  'samplePageUrl',
  'pdfUrl',
  'recordUrl',
  'kabcViewUrl',
  'woodblockViewerUrl',
  'lancasterUrl',
  'searchUrl',
  'mirrorSearchUrl',
  'portalUrl',
  'categoryUrl',
  'sourceUrl',
  'cbetaOnlineUrl',
  'gretilRawUrl',
]);

function scanStringsDeep(
  value: unknown,
  trail: string,
  failures: string[],
  opts: { checkHtmlAndEntities?: boolean } = {},
  limit = 25
): void {
  if (failures.length >= limit) return;
  if (typeof value === 'string') {
    if (PUA_RE.test(value)) failures.push(`PUA at ${trail}: ${value.slice(0, 80)}`);
    if (LONE_SURROGATE_RE.test(value)) failures.push(`Lone surrogate at ${trail}`);
    if (BMP_COMPAT_RE.test(value)) failures.push(`BMP compat ideograph at ${trail}: ${value.slice(0, 80)}`);
    if (UNRESOLVED_GAIJI_RE.test(value)) failures.push(`Unresolved #CB/#SD/#RJ at ${trail}: ${value.slice(0, 80)}`);
    if (SAT_CBETA_GAIJI_ENTITY_RE.test(value)) {
      failures.push(`Unresolved SAT/Morohashi/CBETA/HNG gaiji entity at ${trail}: ${value.slice(0, 100)}`);
    }
    if (opts.checkHtmlAndEntities) {
      if (RESIDUAL_HTML_ENTITY_RE.test(value)) {
        failures.push(`Residual HTML entity at ${trail}: ${value.slice(0, 100)}`);
      }
      if (RAW_HTML_TAG_RE.test(value)) {
        failures.push(`Raw HTML/XML tag at ${trail}: ${value.slice(0, 100)}`);
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length && failures.length < limit; i++) {
      scanStringsDeep(value[i], `${trail}[${i}]`, failures, opts, limit);
    }
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (failures.length >= limit) break;
      scanStringsDeep(v, `${trail}.${k}`, failures, opts, limit);
    }
  }
}

function collectUrlHostsDeep(value: unknown, hosts: Set<string>): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) collectUrlHostsDeep(item, hosts);
    return;
  }
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === 'string' && URL_FIELD_KEYS.has(k) && /^https?:\/\//i.test(v)) {
      try {
        const host = new URL(v).hostname.toLowerCase();
        if (host && !PURE_METADATA_URI_HOSTS.has(host)) {
          hosts.add(host);
        }
      } catch {
        // ignore malformed URI
      }
    } else if (v && typeof v === 'object') {
      collectUrlHostsDeep(v, hosts);
    }
  }
}

describe('Tier 5 East Asia Databases (M2: DB23–DB25) — Architecture, Lossless Parity & Hygiene', () => {
  it('exports all required adapter contracts with exact shapes and 100% dynamic proxy host coverage', () => {
    expect(TIER5_EASTASIA_DATABASE_SUMMARIES).toHaveLength(3);
    expect(TIER5_EASTASIA_DATABASE_SUMMARIES.map((s) => s.id)).toEqual([
      'db23_sat_iconography_hbg',
      'db24_jp_iiif_manuscripts',
      'db25_koryo_tripitaka',
    ]);
    expect(TIER5_EASTASIA_DATABASE_SUMMARIES.map((s) => s.numericId)).toEqual([23, 24, 25]);
    for (const summary of TIER5_EASTASIA_DATABASE_SUMMARIES) {
      expect(summary.priorityTier).toBe(5);
      expect(summary.totalRecordsCount).toBeGreaterThan(0);
      expect(summary.mantraEntriesCount).toBeGreaterThan(0);
      expect(summary.sourceFiles.length).toBeGreaterThan(0);
      for (const sf of summary.sourceFiles) {
        expect(sf.startsWith('public/')).toBe(false);
        expect(fs.existsSync(path.join('public/data/tier5', sf))).toBe(true);
      }
      expect(summary.sourceCoverageManifest.length).toBeGreaterThan(0);
    }

    // Deduplicated proxy host list (17 hosts) + required IIIF crop/federated/302-redirect hosts
    expect(new Set(TIER5_EASTASIA_PROXY_HOSTS).size).toBe(TIER5_EASTASIA_PROXY_HOSTS.length);
    expect(TIER5_EASTASIA_PROXY_HOSTS).toHaveLength(17);
    expect(TIER5_EASTASIA_PROXY_HOSTS).toContain('imgsrv.dhii.jp');
    expect(TIER5_EASTASIA_PROXY_HOSTS).toContain('iiif.dl.itc.u-tokyo.ac.jp');
    expect(TIER5_EASTASIA_PROXY_HOSTS).toContain('da.dl.itc.u-tokyo.ac.jp');

    // Dynamic 100% proxy-host coverage scan across ALL adapted entries AND ALL 9 JSONs!
    const discoveredHosts = new Set<string>();
    collectUrlHostsDeep(TIER5_EASTASIA_ADAPTED_DHARANIS, discoveredHosts);
    for (const item of TIER5_EASTASIA_JSON_MANIFEST) {
      const parsed = JSON.parse(fs.readFileSync(item.jsonPath, 'utf8'));
      collectUrlHostsDeep(parsed, discoveredHosts);
    }
    const proxySet = new Set(TIER5_EASTASIA_PROXY_HOSTS.map((h) => h.toLowerCase()));
    const missingHosts = Array.from(discoveredHosts).filter((h) => !proxySet.has(h));
    expect(missingHosts, `Missing proxy hosts in TIER5_EASTASIA_PROXY_HOSTS: ${missingHosts.join(', ')}`).toEqual([]);

    // All adapted entry IDs globally unique and cleanly prefixed
    const ids = new Set<string>();
    for (const e of TIER5_EASTASIA_ADAPTED_DHARANIS) {
      expect(ids.has(e.id), `duplicate entry id ${e.id}`).toBe(false);
      ids.add(e.id);
      expect(/^db2[345]-/.test(e.id), `bad entry id prefix ${e.id}`).toBe(true);
      expect(e.categoryId).toBe('global-12db-canon');
      expect(e.provenance.sourceType).toBe('GLOBAL-12DB');
    }
    expect(TIER5_EASTASIA_ADAPTED_DHARANIS.length).toBe(
      DB23_ADAPTED_DHARANIS.length + DB24_ADAPTED_DHARANIS.length + DB25_ADAPTED_DHARANIS.length
    );
  });

  it('enforces strict < 18 MiB file size on EVERY emitted JSON and generated TS file', () => {
    const jsonFiles = fs
      .readdirSync('public/data/tier5')
      .filter((f) => /^db2[345]_.*\.json$/.test(f))
      .map((f) => path.join('public/data/tier5', f));
    expect(jsonFiles.length).toBeGreaterThanOrEqual(7);
    for (const p of jsonFiles) {
      const size = fs.statSync(p).size;
      expect(size, `${p} must be non-empty`).toBeGreaterThan(0);
      expect(size, `${p} exceeds 18 MiB limit (${size} bytes)`).toBeLessThan(HARD_MAX_BYTES);
    }

    const tsFiles = fs
      .readdirSync('src/data/generated')
      .filter((f) => /^tier5EastAsia.*\.ts$/.test(f))
      .map((f) => path.join('src/data/generated', f));
    expect(tsFiles.length).toBeGreaterThanOrEqual(8);
    for (const p of tsFiles) {
      const size = fs.statSync(p).size;
      expect(size, `${p} must be non-empty`).toBeGreaterThan(0);
      expect(size, `${p} exceeds 18 MiB limit (${size} bytes)`).toBeLessThan(HARD_MAX_BYTES);
    }
  });

  it('verifies 100% full-array 1:1 lossless JSON <-> TS deterministic ID parity across TIER5_EASTASIA_JSON_MANIFEST', () => {
    const tsByJsonPath = new Map<string, Record<string, unknown>>();
    DB23_SAT_ZUZO_PART_FILES.forEach((f, idx) => {
      tsByJsonPath.set(`public/data/tier5/${f}`, DB23_SAT_ZUZO_PARTS[idx] as unknown as Record<string, unknown>);
    });
    tsByJsonPath.set('public/data/tier5/db23_sat_omekas.json', DB23_SAT_OMEKAS_CORPUS as unknown as Record<string, unknown>);
    tsByJsonPath.set('public/data/tier5/db23_hobogirin.json', DB23_HOBOGIRIN_CORPUS as unknown as Record<string, unknown>);
    tsByJsonPath.set('public/data/tier5/db23_inbuds_index.json', DB23_INBUDS_INDEX as unknown as Record<string, unknown>);
    tsByJsonPath.set(
      'public/data/tier5/db24_jp_iiif_manuscripts.json',
      DB24_JP_IIIF_MANUSCRIPTS_CORPUS as unknown as Record<string, unknown>
    );
    tsByJsonPath.set(
      'public/data/tier5/db25_koryo_tripitaka.json',
      DB25_KORYO_TRIPITAKA_CORPUS as unknown as Record<string, unknown>
    );

    expect(TIER5_EASTASIA_JSON_MANIFEST.length).toBe(tsByJsonPath.size);

    for (const entry of TIER5_EASTASIA_JSON_MANIFEST) {
      expect(fs.existsSync(entry.jsonPath), `missing JSON ${entry.jsonPath}`).toBe(true);
      const rawJson = JSON.parse(fs.readFileSync(entry.jsonPath, 'utf8')) as Record<string, unknown>;
      const tsObj = tsByJsonPath.get(entry.jsonPath);
      expect(tsObj, `missing TS export mapping for ${entry.jsonPath}`).toBeTruthy();

      for (const key of entry.contentKeys) {
        const jArr = rawJson[key] as Array<Record<string, unknown>>;
        const tArr = tsObj![key] as Array<Record<string, unknown>>;
        expect(Array.isArray(jArr), `${entry.jsonPath}.${key} not array in JSON`).toBe(true);
        expect(Array.isArray(tArr), `${entry.jsonPath}.${key} not array in TS`).toBe(true);
        expect(tArr.length, `lossless length mismatch at ${entry.jsonPath}.${key}`).toBe(jArr.length);

        // Full 100% element-by-element ID parity (ZERO sampling!)
        const seenIds = new Set<string>();
        for (let i = 0; i < jArr.length; i++) {
          const jId = jArr[i].id;
          const tId = tArr[i].id;
          expect(typeof jId === 'string' && jId.length > 0, `missing deterministic id at ${entry.jsonPath}.${key}[${i}]`).toBe(
            true
          );
          expect(tId, `ID mismatch at ${entry.jsonPath}.${key}[${i}]`).toBe(jId);
          expect(seenIds.has(jId as string), `duplicate id ${jId} at ${entry.jsonPath}.${key}[${i}]`).toBe(false);
          seenIds.add(jId as string);

          // Nested DB25 mantras array 100% parity
          if (entry.jsonPath.endsWith('db25_koryo_tripitaka.json') && key === 'records') {
            const jMantras = jArr[i].mantras as Array<Record<string, unknown>>;
            const tMantras = tArr[i].mantras as Array<Record<string, unknown>>;
            expect(tMantras.length, `mantras count mismatch on ${jId}`).toBe(jMantras.length);
            for (let mIdx = 0; mIdx < jMantras.length; mIdx++) {
              expect(tMantras[mIdx].id, `mantra ID mismatch on ${jId}[${mIdx}]`).toBe(jMantras[mIdx].id);
            }
          }
        }
      }
    }
  });
});

describe('DB23 (`db23_sat_iconography_hbg`) — SAT Zuzō, Omeka S, Hōbōgirin TEI & INBUDS', () => {
  it('ingests all 26 SAT Zuzō manifests, 13,314 canvases, valid xywh & preserves attributes on empty <b></b>', () => {
    expect(DB23_ALL_SAT_ZUZO_VOLUMES).toHaveLength(26);
    const totalCanvases = DB23_ALL_SAT_ZUZO_VOLUMES.reduce((s, v) => s + v.totalCanvases, 0);
    expect(totalCanvases).toBe(13314);
    expect(DB23_ALL_SAT_ZUZO_TREATISES.length).toBeGreaterThanOrEqual(460);
    expect(DB23_ALL_SAT_ZUZO_ANNOTATIONS.length).toBe(20691);

    let withXywh = 0;
    const annById = new Map<string, (typeof DB23_ALL_SAT_ZUZO_ANNOTATIONS)[number]>();
    for (const ann of DB23_ALL_SAT_ZUZO_ANNOTATIONS) {
      annById.set(ann.id, ann);
      expect(ann.v.length).toBeGreaterThan(0);
      expect(ann.p.length).toBeGreaterThan(0);
      if (ann.b) {
        expect(/^\d+(?:\.\d+)?,\d+(?:\.\d+)?,\d+(?:\.\d+)?,\d+(?:\.\d+)?$/.test(ann.b), `bad xywh ${ann.b} on ${ann.id}`).toBe(
          true
        );
        withXywh++;
      }
    }
    expect(withXywh).toBeGreaterThan(20000);

    // Regression guard: empty <b></b> + non-empty category MUST preserve iconographic attributes in `a`!
    for (const targetId of ['03_0274_4', '03_0274_5', '04_0657_6', '08_0216_5']) {
      const ann = annById.get(targetId);
      expect(ann, `missing SAT Zuzō annotation ${targetId}`).toBeTruthy();
      expect(ann!.a.length, `dropped attributes on ${targetId}`).toBeGreaterThan(10);
    }

    // Regression guard: resolved CBETA/SAT gaiji entities (zero raw &I-CB...; / &MT...; / &HNG...; / HD-IB-*)
    expect(annById.get('02_0976_3')?.n).toBe('七倶胝佛母');
    expect(annById.get('02_0976_4')?.n).toBe('毗倶胝菩薩');
    expect(annById.get('02_0983_5')?.n).toBe('次迦栴\u{2848C}擁');
    expect(annById.get('02_0987_1')?.n).toBe('肥者耶');

    const sampleCrop = buildSatZuzoCropUrl(DB23_ALL_SAT_ZUZO_ANNOTATIONS[0], '300,');
    expect(sampleCrop).toMatch(/^https:\/\/dzkimgs\.l\.u-tokyo\.ac\.jp\/iiifimgs\/zuzoubu\/.+\.tif\/.+\/300,\/0\/default\.jpg$/);
    expect(sampleCrop).not.toContain('!400,400');
  });

  it('ingests all 1,970 SAT Omeka S items with 100% IIIF manifests on sets 1539 & 1600', () => {
    expect(DB23_SAT_OMEKAS_CORPUS.items.length).toBe(1970);
    const set1539 = DB23_SAT_OMEKAS_CORPUS.items.filter((i) => i.itemSetId === 1539);
    const set1600 = DB23_SAT_OMEKAS_CORPUS.items.filter((i) => i.itemSetId === 1600);
    expect(set1539.length).toBe(58);
    expect(set1600.length).toBe(373);
    expect(set1539.every((i) => Boolean(i.manifestUrl && i.manifestUrl.includes('manifest')))).toBe(true);
    expect(set1600.every((i) => Boolean(i.manifestUrl && i.manifestUrl.includes('manifest')))).toBe(true);
  });

  it('parses all 3,018 Hōbōgirin master <bibl>, fixes T1156B/T1462/T220, and enforces pure Sanskrit titleSanskritIast', () => {
    expect(DB23_HOBOGIRIN_CORPUS.totalMasterBibls).toBe(3018);
    expect(DB23_HOBOGIRIN_CORPUS.records.length).toBe(3018);
    expect(DB23_HOBOGIRIN_CORPUS.totalPersonCrossRefs).toBe(915);
    expect(DB23_HOBOGIRIN_CORPUS.esotericT18T21Count).toBe(611);
    expect(DB23_HOBOGIRIN_CORPUS.dharaniCount).toBeGreaterThanOrEqual(239);
    expect(DB23_HOBOGIRIN_CORPUS.esotericCoreCount).toBeGreaterThanOrEqual(868);

    const byId = new Map(DB23_HOBOGIRIN_CORPUS.records.map((r) => [r.id, r]));

    expect(byId.get('T402')?.titleZh).toBe('寶星陀羅尼經');
    expect(byId.get('T220')?.cbetaId).toBe('T05n0220');

    // Both Japanese rōmaji mistags cleanly flagged & excluded from sanskritTitleClean
    expect(byId.get('T947')?.sanskritIsJapaneseMistag).toBe(true);
    expect(byId.get('T947')?.sanskritTitleClean).toBeUndefined();
    expect(byId.get('T1156B')?.sanskritIsJapaneseMistag).toBe(true);
    expect(byId.get('T1156B')?.sanskritTitleClean).toBeUndefined();

    // Non-Sanskrit upstream TEI abbreviation/numeral mistags T88 ("An") & T342 ("IV") cleanly excluded
    expect(byId.get('T88')?.sanskritTitleClean).toBeUndefined();
    expect(byId.get('T342')?.sanskritTitleClean).toBeUndefined();

    // Resolved SAT/Morohashi/Taishō gaiji entities & stripped upstream-escaped <title>/<siddham> tags
    expect(byId.get('T1115')?.titleZh).toBe('觀自在菩薩阿摩\u{2A628}法');
    expect(byId.get('T1378A')?.titleZh).toBe('玄師颰陀所説神呪經');
    expect(byId.get('T1378B')?.titleZh).toBe('幻師颰陀神呪經');
    expect(byId.get('T959')?.translators.map((t) => t.nameZh)).toContain('辯弘');
    expect(byId.get('T1955')?.translators.map((t) => t.nameZh)).toContain('道\u{2DBA8}');
    expect(byId.get('T1062B')?.note).not.toContain('<title');
    expect(byId.get('T2512')?.titleZh).toBe('阿(a)字祕釋');
    expect(byId.get('T2513')?.titleZh).toBe('vaṃ字義');

    // Truncated [p cleanly stripped on T1462
    expect(byId.get('T1462')?.sanskritTitleClean).toBe('Samantapāsādikā');

    let sawPrajna = false;
    let sawDharani = false;
    let validSaCount = 0;
    for (const r of DB23_HOBOGIRIN_CORPUS.records) {
      expect(RESIDUAL_HTML_ENTITY_RE.test(r.note), `residual HTML entity in ${r.id}.note: ${r.note}`).toBe(false);
      expect(SAT_CBETA_GAIJI_ENTITY_RE.test(r.titleZh), `raw gaiji in ${r.id}.titleZh: ${r.titleZh}`).toBe(false);
      if (!r.sanskritTitleClean) continue;
      validSaCount++;
      expect(r.sanskritTitleClean.length, `short/mistag sanskritTitleClean on ${r.id}: ${r.sanskritTitleClean}`).toBeGreaterThanOrEqual(4);
      expect(/^[IVXLCDM]+$/.test(r.sanskritTitleClean), `Roman numeral mistag on ${r.id}: ${r.sanskritTitleClean}`).toBe(false);
      expect(/^An\.?$/i.test(r.sanskritTitleClean), `An. abbreviation mistag on ${r.id}`).toBe(false);
      expect(/[±°*?[\]˙‰_]/.test(r.sanskritTitleClean), `uncleaned marker in ${r.id}: ${r.sanskritTitleClean}`).toBe(false);
      expect(/dhārañī/i.test(r.sanskritTitleClean), `unfixed OCR ñ in ${r.id}: ${r.sanskritTitleClean}`).toBe(false);
      if (/prajñā/i.test(r.sanskritTitleClean)) sawPrajna = true;
      if (/dhāraṇī/i.test(r.sanskritTitleClean)) sawDharani = true;
    }
    expect(validSaCount).toBe(708);
    expect(sawPrajna).toBe(true);
    expect(sawDharani).toBe(true);

    // Verify precise TP* authority documentation wording in DB23 sourceCoverageManifest
    const db23Summary = TIER5_EASTASIA_DATABASE_SUMMARIES.find((s) => s.id === 'db23_sat_iconography_hbg')!;
    const hbgManifest = db23Summary.sourceCoverageManifest.find((m) => m.subSource.includes('Hōbōgirin'));
    expect(hbgManifest?.notes).toContain(
      '915 TP* translator authority <person> entries (777 directly referenced across the 3,018 master <bibl> records, out of 967 total <person> nodes)'
    );

    // ZERO Japanese rōmaji placed in adapted db23-hbg-* titleSanskritIast!
    const hbgEntries = DB23_ADAPTED_DHARANIS.filter((e) => e.id.startsWith('db23-hbg-'));
    expect(hbgEntries.length).toBeGreaterThanOrEqual(868);
    for (const entry of hbgEntries) {
      const hbgId = entry.id.replace(/^db23-hbg-/, '');
      const rec = byId.get(hbgId);
      expect(rec, `missing Hōbōgirin record for ${entry.id}`).toBeTruthy();
      expect(entry.titleSanskritIast, `titleSanskritIast mismatch on ${entry.id}`).toBe(rec!.sanskritTitleClean || '');
      expect(entry.titleSanskritIast).not.toMatch(/\[var\.|_|^r\s+[A-Z]/);
    }
  });

  it('enforces strict JAIBS link-only compliance for INBUDS (6 queries, zero article rows)', () => {
    expect(DB23_INBUDS_INDEX.status).toBe('partial-license-link-only');
    expect(DB23_INBUDS_INDEX.queries).toHaveLength(6);
    expect(DB23_INBUDS_INDEX.queries.map((q) => q.query)).toEqual([
      '陀羅尼',
      '悉曇',
      '真言',
      'dhāraṇī',
      'mantra',
      'siddham',
    ]);
    for (const q of DB23_INBUDS_INDEX.queries) {
      expect(q.verifiedHitCount).toBeGreaterThan(0);
      expect(q.searchUrl).toContain('21dzk.l.u-tokyo.ac.jp/INBUDS/search.php');
      expect((q as unknown as Record<string, unknown>).articles).toBeUndefined();
    }
    expect(DB23_ADAPTED_DHARANIS.every((e) => e.verses.length === 0)).toBe(true);
  });
});

describe('DB24 (`db24_jp_iiif_manuscripts`) — Kokusho DB, Kyoto RMDA, Toyo Bunko & Ryukoku Link-Only', () => {
  it('ingests complete Kokusho DB records with verified direct & parent manifests, exact licenses, and strict imageDownloadAllowed', () => {
    const records = DB24_JP_IIIF_MANUSCRIPTS_CORPUS.kokushoRecords;
    const byBid = new Map(records.map((r) => [r.bid, r]));
    expect(records.length).toBeGreaterThanOrEqual(2900);
    expect(DB24_JP_IIIF_MANUSCRIPTS_CORPUS.stats.kokushoImageDirectCount).toBeGreaterThanOrEqual(1000);
    expect(DB24_JP_IIIF_MANUSCRIPTS_CORPUS.stats.kokushoParentImageOnlyCount).toBeGreaterThanOrEqual(200);

    const breakdown = DB24_JP_IIIF_MANUSCRIPTS_CORPUS.stats.kokushoLicenseBreakdown;
    for (const regime of ['pdm', 'cc-by-sa', 'cc-by-nc', 'noc-cr', 'all-rights-reserved', 'external-iiif', 'catalog-only']) {
      expect(breakdown[regime] || 0, `expected Kokusho license regime "${regime}" > 0`).toBeGreaterThan(0);
    }

    // Spot-check parent-imaged resolutions & stale direct-image fixes
    const r100039662 = byBid.get('100039662');
    expect(r100039662?.parentBiblioId).toBe('100039499');
    expect(r100039662?.licenseCategory).toBe('cc-by-nc');
    expect(r100039662?.isOpenImage).toBe(true);
    expect(r100039662?.canvasCount).toBe(1334);

    const r100351730 = byBid.get('100351730');
    expect(r100351730?.parentBiblioId).toBe('100351728');
    expect(r100351730?.licenseCategory).toBe('all-rights-reserved');
    expect(r100351730?.isOpenImage).toBe(false);
    expect(r100351730?.imageDownloadAllowed).toBe(false);
    expect(r100351730?.canvasCount).toBe(44);

    for (const staleBerlinBid of ['29259050', '29259096']) {
      const rec = byBid.get(staleBerlinBid);
      expect(rec?.hasDirectImage).toBe(false);
      expect(rec?.manifestUrl).toBeUndefined();
      expect(rec?.licenseCategory).toBe('catalog-only');
      expect(rec?.isOpenImage).toBe(false);
      expect(rec?.imageDownloadAllowed).toBe(false);
    }

    const r100237854 = byBid.get('100237854');
    expect(r100237854).toBeTruthy();
    if (r100237854!.hasDirectImage) {
      expect(r100237854!.isExternalFederatedIiif).toBe(true);
      expect(r100237854!.manifestUrl).toBe('https://www.dl.ndl.go.jp/api/iiif/2532096/manifest.json');
      expect(r100237854!.canvasCount).toBe(21);
    } else {
      expect(r100237854!.manifestUrl).toBeUndefined();
    }

    for (const rec of records) {
      expect(rec.titleJa).not.toMatch(/<!doctype|<html/i);

      // Strict non-open license enforcement on imageDownloadAllowed
      if (!rec.isOpenImage) {
        expect(
          rec.imageDownloadAllowed,
          `non-open Kokusho bid=${rec.bid} (${rec.licenseCategory}) falsely allows imageDownloadAllowed`
        ).toBe(false);
      }

      if (rec.manifestUrl) {
        expect(rec.manifestUrl).toMatch(/^https?:\/\//);
      }

      // Every direct-image record MUST have a valid manifestUrl (and canvasCount > 0 when hosted on NIJL)
      if (rec.hasDirectImage) {
        expect(rec.manifestUrl, `direct-image Kokusho bid=${rec.bid} missing manifestUrl`).toBeTruthy();
        if (!rec.isExternalFederatedIiif) {
          expect(rec.canvasCount || 0, `direct NIJL Kokusho bid=${rec.bid} missing canvasCount > 0`).toBeGreaterThan(0);
        }
      }

      // Every parent-only record MUST have resolved manifestUrl, real non-generic license, and canvasCount > 0 (when NIJL)
      if (!rec.hasDirectImage && rec.hasParentImage) {
        expect(rec.parentBiblioId, `parentOnly Kokusho bid=${rec.bid} missing parentBiblioId`).toBeTruthy();
        expect(rec.manifestUrl, `parentOnly Kokusho bid=${rec.bid} missing resolved manifestUrl`).toBeTruthy();
        expect(rec.licenseCategory, `parentOnly Kokusho bid=${rec.bid} fell back to usage-terms`).not.toBe('usage-terms');
        if (!rec.isExternalFederatedIiif) {
          expect(rec.canvasCount || 0, `parentOnly NIJL Kokusho bid=${rec.bid} missing canvasCount > 0`).toBeGreaterThan(0);
        }
      }

      // Federated external IIIF records MUST NOT point manifestUrl back to kokusho.nijl.ac.jp
      if (rec.isExternalFederatedIiif && rec.manifestUrl) {
        expect(
          rec.manifestUrl.startsWith('https://kokusho.nijl.ac.jp/'),
          `external IIIF bid=${rec.bid} still points to NIJL ${rec.manifestUrl}`
        ).toBe(false);
      }
    }
  });

  it('ingests Kyoto Univ RMDA with zero internal IP leaks and zero thumbnails on rights-reserved CSEAS holdings', () => {
    const rmda = DB24_JP_IIIF_MANUSCRIPTS_CORPUS.kyotoRmdaRecords;
    expect(rmda.length).toBeGreaterThanOrEqual(110);
    expect(DB24_JP_IIIF_MANUSCRIPTS_CORPUS.stats.kyotoRmdaOpenFreeLicenseCount).toBeGreaterThanOrEqual(105);
    expect(DB24_JP_IIIF_MANUSCRIPTS_CORPUS.stats.kyotoRmdaRightsReservedCount).toBeGreaterThanOrEqual(5);

    expect(JSON.stringify(rmda)).not.toContain('133.3.249.142');
    expect(JSON.stringify(TIER5_EASTASIA_DATABASE_SUMMARIES)).not.toContain('133.3.249.142');

    const restricted = rmda.filter((r) => !r.isOpenLicense);
    expect(restricted.length).toBeGreaterThanOrEqual(5);
    for (const r of restricted) {
      expect(r.thumbnailUrl).toBeUndefined();
    }
  });

  it('ingests Toyo Bunko DSR (pointer-only), Omeka S Kanjur (ZERO ṁ/Ṁ across ALL fields) & ERNEST WEKO3', () => {
    const dsr = DB24_JP_IIIF_MANUSCRIPTS_CORPUS.toyoBunkoDsrRecords;
    expect(dsr.length).toBeGreaterThanOrEqual(15);
    for (const r of dsr) {
      expect(r.title).not.toContain('&#39;');
      expect(r.isOpenImage).toBe(false);
      expect(r.manifestUrl).toMatch(/^https:\/\/dsr\.nii\.ac\.jp\/toyobunko\/.+\/V-\d+\/manifest\.json$/);
    }

    const kanjur = DB24_JP_IIIF_MANUSCRIPTS_CORPUS.toyoBunkoKanjurRecords;
    expect(kanjur.length).toBeGreaterThanOrEqual(110);
    expect(kanjur.some((k) => k.dergeNo === '45' || Number(k.dergeNo) >= 45)).toBe(true);
    // ZERO ṁ / Ṁ anywhere across ALL fields of every Kanjur record (incl. tb-kanjur-43159.closingTibetan!)
    expect(JSON.stringify(kanjur)).not.toMatch(/[ṁṀ]/);
    const k43159 = kanjur.find((k) => k.id === 'tb-kanjur-43159');
    expect(k43159?.closingTibetan).toBeTruthy();
    expect(k43159!.closingTibetan).not.toMatch(/[ṁṀ]/);
    for (const k of kanjur) {
      expect(k.manifestV2Url).toMatch(/^https:\/\/app\.toyobunko-lab\.jp\/iiif\/2\/\d+\/manifest$/);
    }

    expect(DB24_JP_IIIF_MANUSCRIPTS_CORPUS.toyoBunkoTaishoRecords.length).toBeGreaterThanOrEqual(120);

    const repo = DB24_JP_IIIF_MANUSCRIPTS_CORPUS.toyoBunkoRepoRecords;
    expect(repo.length).toBeGreaterThanOrEqual(35);
    expect(repo.some((r) => r.recordId === '3188')).toBe(true);
  });

  it('enforces strictly 5 link-only Ryukoku Otani portal records with zero item/IIIF mirroring', () => {
    const ryu = DB24_JP_IIIF_MANUSCRIPTS_CORPUS.ryukokuLinkOnlyRecords;
    expect(ryu).toHaveLength(5);
    const serialized = JSON.stringify(ryu);
    expect(serialized).not.toMatch(/da\.library\.ryukoku\.ac\.jp\/(?:page|iiif)\//i);
    expect(serialized).not.toContain('/page/');
    expect(serialized).not.toContain('/iiif/');

    const db24Summary = TIER5_EASTASIA_DATABASE_SUMMARIES.find((s) => s.id === 'db24_jp_iiif_manuscripts')!;
    const ryuManifest = db24Summary.sourceCoverageManifest.find((m) => m.subSource.includes('Ryukoku'));
    expect(ryuManifest?.status).toBe('partial-license-link-only');
    expect(DB24_ADAPTED_DHARANIS.every((e) => e.verses.length === 0)).toBe(true);
  });
});

describe('DB25 (`db25_koryo_tripitaka`) — Dongguk KABC + Lancaster Concordance + Haeinsa RITK Probe', () => {
  it('ingests >= 300 esoteric K-scriptures incl. K0021 (莎呵), K0296 (all 3 mantras + 3 Hangul), K0426 (all 22 Śūraṅgama blocks), K0427 & K0294', () => {
    expect(DB25_KORYO_TRIPITAKA_CORPUS.haeinsaRitkProbe.status).toBe('replaced-by-mirror');
    expect(DB25_KORYO_TRIPITAKA_CORPUS.haeinsaRitkProbe.resolvedIp).toBe('104.247.81.99');

    const db25Summary = TIER5_EASTASIA_DATABASE_SUMMARIES.find((s) => s.id === 'db25_koryo_tripitaka')!;
    const ritkManifest = db25Summary.sourceCoverageManifest.find((m) => m.subSource.includes('Haeinsa'));
    expect(ritkManifest?.status).toBe('replaced-by-mirror');

    const recs = DB25_KORYO_TRIPITAKA_CORPUS.records;
    expect(recs.length).toBeGreaterThanOrEqual(300);
    expect(DB25_KORYO_TRIPITAKA_CORPUS.stats.scripturesWithExtractedMantras).toBeGreaterThanOrEqual(150);
    expect(DB25_KORYO_TRIPITAKA_CORPUS.stats.totalMantraWitnesses).toBeGreaterThanOrEqual(500);
    expect(DB25_KORYO_TRIPITAKA_CORPUS.stats.totalHangulReadings).toBeGreaterThan(0);

    // K0021 Kumārajīva Heart Sūtra (莎呵)
    const k0021 = recs.find((r) => r.kId === 'K0021');
    expect(k0021).toBeTruthy();
    expect(k0021!.mantras.some((m) => m.classicalChinese.includes('莎呵') && m.classicalChinese.includes('竭帝'))).toBe(true);

    // K0426 Śūraṅgama (10 fascicles; fascicle 7 MUST capture all 22 consecutive paragraphs with ZERO nested-wonju leaks
    // AND exact echoed-Hanja aligned Hangul on all 22/22 paragraphs incl. m1 [0015T] & m22 [0036T]!)
    const k0426 = recs.find((r) => r.kId === 'K0426');
    expect(k0426).toBeTruthy();
    expect(k0426!.fascicleCount).toBeGreaterThanOrEqual(10);
    const k0426F7 = k0426!.mantras.filter((m) => m.fascicle === 7);
    expect(k0426F7.length).toBe(22);
    expect(k0426F7.every((m) => Boolean(m.hangulReading && m.hangulReading.length >= 6))).toBe(true);
    expect(k0426F7[0].id).toBe('K0426-f7-m1');
    expect(k0426F7[0].hangulReading?.startsWith('나모사다타소가다야')).toBe(true);
    expect(k0426F7[21].id).toBe('K0426-f7-m22');
    expect(k0426F7[21].hangulReading?.startsWith('아나례비사뎨')).toBe(true);
    for (const m of k0426F7) {
      expect(m.classicalChinese).not.toContain('佛及四果人');
      expect(m.classicalChinese).not.toContain('淨鬼');
      expect(m.classicalChinese).not.toContain('七十六');
      expect(m.classicalChinese).not.toContain('百二十一');
    }

    // Preserve authentic Buddha name 南無上音如來 on K0394-f8-m27 while stripping unwrapped 上音/去音 glosses on K0308
    const k0394 = recs.find((r) => r.kId === 'K0394');
    const k0394m27 = k0394?.mantras.find((m) => m.id === 'K0394-f8-m27');
    expect(k0394m27?.classicalChinese).toContain('南無上音如來');

    // K0427 Mahāvairocana Sūtra (7 fascicles)
    const k0427 = recs.find((r) => r.kId === 'K0427');
    expect(k0427).toBeTruthy();
    expect(k0427!.fascicleCount).toBe(7);
    expect(k0427!.mantras.length).toBeGreaterThan(10);

    // K0296 Cintāmaṇicakra (Lancaster: T20n1082 = Toh 692) — MUST have ALL 3 canonical mantras (身呪, 心呪, 心中心呪) AND exact 3/3 Hangul readings!
    const k0296 = recs.find((r) => r.kId === 'K0296');
    expect(k0296).toBeTruthy();
    expect(k0296!.taishoIds).toContain('T20n1082');
    expect(k0296!.tohokuIds).toContain('Toh 692');
    expect(k0296!.mantras.length).toBe(3);
    expect(k0296!.mantras.some((m) => m.classicalChinese.includes('唵伐囉哆鉢頭迷吽'))).toBe(true);
    expect(k0296!.mantras.every((m) => Boolean(m.hangulReading && m.hangulReading.length >= 6))).toBe(true);
    expect(k0296!.mantras[0].hangulReading).toContain('나 모아라');
    expect(k0296!.mantras[1].hangulReading).toContain('옴 바다몌');
    expect(k0296!.mantras[2].hangulReading).toContain('옴 바라 다 바다몌 훔');

    // K0294 Great Compassion (Lancaster: Toh 690)
    const k0294 = recs.find((r) => r.kId === 'K0294');
    expect(k0294).toBeTruthy();
    expect(k0294!.tohokuIds).toContain('Toh 690');
    expect(k0294!.mantras.length).toBeGreaterThan(0);

    // Verify Lancaster concordances mapped broadly
    expect(DB25_KORYO_TRIPITAKA_CORPUS.stats.lancasterTaishoMapped).toBeGreaterThan(250);
    expect(DB25_KORYO_TRIPITAKA_CORPUS.stats.lancasterTohokuMapped).toBeGreaterThan(100);
    expect(DB25_KORYO_TRIPITAKA_CORPUS.stats.lancasterSanskritMapped).toBeGreaterThan(150);
  });

  it('enforces zero Hangul, zero 원주/fanqie/tone/# leaks, zero ▼(%)/nested IDS gaiji in Chinese, and zero Korean prose/titles in hangulReading', () => {
    for (const rec of DB25_KORYO_TRIPITAKA_CORPUS.records) {
      expect(KABC_IDS_GAIJI_RE.test(rec.excerptZh), `IDS gaiji leaked into ${rec.kId} excerptZh: ${rec.excerptZh}`).toBe(false);
      for (const m of rec.mantras) {
        expect(HANGUL_RE.test(m.classicalChinese), `Hangul leaked into ${rec.kId} ${m.id}`).toBe(false);
        expect(FANQIE_TONE_PARENS_RE.test(m.classicalChinese), `Fanqie/tone leaked into ${rec.kId} ${m.id}`).toBe(false);
        expect(KABC_IDS_GAIJI_RE.test(m.classicalChinese), `IDS/paren leaked into ${rec.kId} ${m.id}: ${m.classicalChinese}`).toBe(
          false
        );
        expect(m.classicalChinese.includes('#'), `Collation # leaked into ${rec.kId} ${m.id}`).toBe(false);
        expect(
          UNWRAPPED_WONJU_RE.test(m.classicalChinese),
          `Unwrapped wonju/fanqie leaked into ${rec.kId} ${m.id}: ${m.classicalChinese}`
        ).toBe(false);

        if (m.hangulReading) {
          expect(
            KOREAN_PROSE_LEAK_RE.test(m.hangulReading),
            `Korean narrative prose/punctuation leaked into ${m.id} hangulReading: ${m.hangulReading}`
          ).toBe(false);
          expect(
            /(?:다라니경|신주경|주경|보살경|한역|번역)(?:\s*(?:상권|중권|하권))?$/.test(m.hangulReading),
            `Korean sūtra title leaked into ${m.id} hangulReading: ${m.hangulReading}`
          ).toBe(false);
          expect(/[\u4E00-\u9FFF]/.test(m.hangulReading), `Hanja leaked into ${m.id} hangulReading`).toBe(false);
        }
      }
    }
  });
});

describe('Universal Philological Purity, Provenance Separation & Data Hygiene (100% of M2)', () => {
  it('verifies zero PUA, lone surrogates, BMP compat, #CB/#SD/#RJ, residual HTML entities, and raw HTML tags across ALL JSONs & adapted entries', () => {
    const failures: string[] = [];

    for (const item of TIER5_EASTASIA_JSON_MANIFEST) {
      const parsed = JSON.parse(fs.readFileSync(item.jsonPath, 'utf8'));
      scanStringsDeep(parsed, item.jsonPath, failures, { checkHtmlAndEntities: true });
    }
    scanStringsDeep(TIER5_EASTASIA_ADAPTED_DHARANIS, 'TIER5_EASTASIA_ADAPTED_DHARANIS', failures, {
      checkHtmlAndEntities: true,
    });
    scanStringsDeep(TIER5_EASTASIA_DATABASE_SUMMARIES, 'TIER5_EASTASIA_DATABASE_SUMMARIES', failures, {
      checkHtmlAndEntities: true,
    });

    expect(failures, `Unicode / HTML hygiene failures:\n${failures.join('\n')}`).toEqual([]);
  });

  it('verifies zero fabricated Sanskrit, strict provenance flags, and zero placeholder verse meanings', () => {
    let db25MantraEntryCount = 0;

    for (const entry of TIER5_EASTASIA_ADAPTED_DHARANIS) {
      expect(hasEntryCompleteOriginalSanskrit(entry), `fabricated Sanskrit on ${entry.id}`).toBe(false);
      expect(canChantDharaniEntry(entry), `chantable flag unexpectedly true on ${entry.id}`).toBe(false);

      if (entry.provenance.databaseId === 'db25_koryo_tripitaka' && entry.verses.length > 0) {
        db25MantraEntryCount++;
        expect(isClassicalChineseOnlyEntry(entry), `expected classical-Chinese-only on ${entry.id}`).toBe(true);
      }

      for (const v of entry.verses) {
        expect(/^db2[345]-/.test(v.id), `verse id ${v.id} missing db<N>- prefix`).toBe(true);
        expect(isProvenancePlaceholderMeaning(v.meaningZh), `placeholder meaningZh on ${v.id}: ${v.meaningZh}`).toBe(false);
        expect(isProvenancePlaceholderMeaning(v.meaningEn), `placeholder meaningEn on ${v.id}: ${v.meaningEn}`).toBe(false);
        expect(v.meaningZh).not.toContain('契入本尊三昧总持');
        expect(v.meaningZh).not.toContain('梵音詞節');

        if (entry.provenance.databaseId === 'db25_koryo_tripitaka') {
          expect(v.iast).toBe('');
          expect(resolveVerseFieldOrigin(v, 'classicalTranslitZh')).toBe('db-original');
          expect(HANGUL_RE.test(v.classicalTranslitZh), `Hangul in verse.classicalTranslitZh on ${v.id}`).toBe(false);
          expect(FANQIE_TONE_PARENS_RE.test(v.classicalTranslitZh), `Fanqie in verse.classicalTranslitZh on ${v.id}`).toBe(false);
          expect(KABC_IDS_GAIJI_RE.test(v.classicalTranslitZh), `IDS gaiji in verse.classicalTranslitZh on ${v.id}`).toBe(false);
          expect(v.classicalTranslitZh.includes('#'), `Collation # in verse.classicalTranslitZh on ${v.id}`).toBe(false);
          expect(
            UNWRAPPED_WONJU_RE.test(v.classicalTranslitZh),
            `Unwrapped wonju in verse.classicalTranslitZh on ${v.id}`
          ).toBe(false);
        }

        // Guard if any non-empty IAST verse ever appears
        if (v.iast.trim().length > 0) {
          expect(STRICT_IAST_RE.test(v.iast), `invalid IAST on ${v.id}: ${v.iast}`).toBe(true);
          expect(NOTO_SANS_SIDDHAM_VALID_RE.test(iastToSiddham(v.iast)), `invalid Siddham on ${v.id}`).toBe(true);
          expect(NOTO_SANS_SIDDHAM_VALID_RE.test(iastToSiddhamUnicode(v.iast)), `invalid SiddhamUnicode on ${v.id}`).toBe(true);
        }

        for (const w of v.words) {
          expect(w.meaningZh.length).toBeGreaterThan(0);
          expect(w.meaningZh).not.toContain('契入本尊三昧总持');
          expect(w.meaningZh).not.toBe('梵音詞節');
        }
      }
    }

    expect(db25MantraEntryCount).toBeGreaterThanOrEqual(150);
  });

  it('contains zero TODO:, FIXME:, or lorem ipsum strings in new M2 src/ files', () => {
    const srcPaths = [
      'src/data/kosa-corpus/tier5-eastasia-adapter.ts',
      ...fs
        .readdirSync('src/data/generated')
        .filter((f) => /^tier5EastAsia.*\.ts$/.test(f))
        .map((f) => path.join('src/data/generated', f)),
    ];
    for (const p of srcPaths) {
      const content = fs.readFileSync(p, 'utf8');
      expect(/TODO:|FIXME:|lorem ipsum/i.test(content), `forbidden marker found in ${p}`).toBe(false);
    }
  });
});
