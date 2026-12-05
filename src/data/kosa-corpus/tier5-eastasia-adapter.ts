/**
 * src/data/kosa-corpus/tier5-eastasia-adapter.ts
 *
 * Tier 5 Milestone M2 Adapter — Category II: Japanese Mikkyō, SAT Iconography /
 * Digital Hōbōgirin / INBUDS, Japanese IIIF Manuscript Archives & Tripitaka Koreana (`DB23`–`DB25`).
 *
 * Strictly adheres to PROJECT.md Interface Contracts §2–§3:
 *  - Compiles cleanly under `npx tsc --noEmit -p .` with ZERO edits to shared `src/types/` files.
 *  - ZERO fabricated Sanskrit:
 *      * DB23 & DB24 (iconography, concordance, catalog, IIIF, link-only): `verses: []` on EVERY entry.
 *      * DB25 (Tripitaka Koreana): authentic woodblock Classical Chinese mantras emitted with
 *        `iast: ''`, `classicalTranslitZh: 'db-original'`, `words: []`, isolated Hangul/wonju in `tangNoteZh`,
 *        and non-placeholder scholarly meanings; non-mantra K-scriptures emit `verses: []`.
 *  - 100% lossless manifest declaration via `TIER5_EASTASIA_JSON_MANIFEST`.
 *  - Deduplicated external host list via `TIER5_EASTASIA_PROXY_HOSTS` for M6 dual-proxy sync.
 */

import type { DharaniEntry, DharaniVerse } from '../../types/kosaTypes';
import {
  DB23_HOBOGIRIN_CORPUS,
  DB23_INBUDS_INDEX,
  DB23_SAT_OMEKAS_CORPUS,
  DB23_SAT_ZUZO_PARTS,
  DB23_SAT_ZUZO_PART_FILES,
  DB24_JP_IIIF_MANUSCRIPTS_CORPUS,
  DB25_KORYO_TRIPITAKA_CORPUS,
  type Db23SatZuzoPartFile,
  type SatZuzoAnnotationCompact,
  type SatZuzoTreatiseMeta,
  type SatZuzoVolumeMeta,
} from '../generated/tier5EastAsiaDatabases';

export interface Tier5DatabaseSummaryContract {
  id: string;
  numericId: number;
  priorityTier: 5;
  nameZh: string;
  nameEn: string;
  institution: string;
  websiteUrl: string;
  primaryLanguage: 'sanskrit' | 'chinese' | 'tibetan' | 'pali' | 'gandhari' | 'multilingual';
  licenseSummary: string;
  dataStatus: 'live-ingested' | 'live-catalog-iiif' | 'live-hybrid-with-gaps';
  totalRecordsCount: number;
  mantraEntriesCount: number;
  sourceFiles: string[];
  sourceCoverageManifest: Array<{
    subSource: string;
    status: 'ingested' | 'partial-license-link-only' | 'replaced-by-mirror' | 'offline-or-pending';
    endpoint: string;
    probeDateUtc: string;
    recordCount: number;
    notes: string;
  }>;
}

// ============================================================================
// Shared Hygiene & Helper Functions
// ============================================================================

const FANQIE_TONE_PARENS_RE =
  /[（(][^）)]*(?:切|反|去聲|去声|上聲|上声|平聲|平声|入聲|入声|二合|三合|引)[）)]/g;
const HANGUL_RE = /[\uAC00-\uD7A3\u1100-\u11FF\u3130-\u318F]/g;

const NON_NFKC_CJK_COMPAT_MAP: Record<string, string> = {
  '\uFA0E': '娀',
  '\uFA0F': '祐',
  '\uFA11': '崎',
  '\uFA13': '槇',
  '\uFA14': '欅',
  '\uFA1F': '臈',
  '\uFA21': '德',
  '\uFA23': '埆',
  '\uFA24': '枩',
  '\uFA27': '鍄',
  '\uFA28': '鈩',
  '\uFA29': '鮗',
};

const SAT_CBETA_GAIJI_MAP: Record<string, string> = {
  M048697: '\u{2A628}',
  T075586: '颰',
  M067838: '辯',
  M067301: '\u{2DBA8}',
  'I-CB01261': '胝',
  'I-CB02338': '\u{2848C}',
  'I-CB01524': '肥',
};

function cleanText(raw: string | undefined | null): string {
  if (!raw) return '';
  return String(raw)
    .replace(/&(I-CB\d+|MT\d+|HNG[0-9-]+|T\d{4,}|M\d{4,})[;；]?/g, (_, code: string) =>
      Object.prototype.hasOwnProperty.call(SAT_CBETA_GAIJI_MAP, code) ? SAT_CBETA_GAIJI_MAP[code] : '□'
    )
    .replace(/HD-IB-[0-9A-F]{4}/g, '□')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .replace(/[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFF}]/gu, '')
    .replace(/[\uFEFF\u00AD\u200B-\u200D]/g, '')
    .replace(/#(?:CB|SD|RJ)-?[0-9A-Za-z]+|\[(?:CB|SD|RJ)[0-9A-Za-z-]+\]/g, '')
    .replace(/[\uF900-\uFAFF]/g, (c) => NON_NFKC_CJK_COMPAT_MAP[c] || c.normalize('NFKC'))
    .normalize('NFC')
    .replace(/[\uF900-\uFAFF]/g, (c) => NON_NFKC_CJK_COMPAT_MAP[c] || c.normalize('NFKC'))
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanClassicalChineseVerseText(raw: string): string {
  let s = cleanText(raw);
  // Defense-in-depth balanced/unbalanced removal for any KABC ▼(...) or %(...) IDS gaiji
  for (let pass = 0; pass < 4 && /[▼%]\(/.test(s); pass++) {
    s = s.replace(/[▼%]\([^()]*\)/g, '');
  }
  return s
    .replace(/[▼%]\([^)\s]*\)?/g, '')
    .replace(FANQIE_TONE_PARENS_RE, '')
    .replace(HANGUL_RE, '')
    .replace(/#/g, '')
    .replace(/[「」『』\[\]{}｛｝“”‘’"'()（）]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Construct verified HTTP 200 SAT Zuzō IIIF Image API crop URLs.
 * Uses `/300,/0/default.jpg` (thumbnails) and `/full/0/default.jpg` (full-res crops)
 * so oversized 20,000px extra plates never time out.
 */
export function buildSatZuzoCropUrl(
  ann: Pick<SatZuzoAnnotationCompact, 'v' | 'p' | 'b'>,
  size: '300,' | 'full' = '300,'
): string {
  const region = ann.b && /^\d+(?:\.\d+)?,\d+(?:\.\d+)?,\d+(?:\.\d+)?,\d+(?:\.\d+)?$/.test(ann.b) ? ann.b : 'full';
  return `https://dzkimgs.l.u-tokyo.ac.jp/iiifimgs/zuzoubu/${ann.v}/${ann.p}.tif/${region}/${size}/0/default.jpg`;
}

export function buildSatZuzoManifestUrl(vol: string): string {
  return `https://dzkimgs.l.u-tokyo.ac.jp/iiif/zuzoubu/${vol}/manifestm3.json`;
}

// ============================================================================
// Lossless Aggregated Views of DB23 SAT Zuzō Split Parts
// ============================================================================

export const DB23_ALL_SAT_ZUZO_VOLUMES: SatZuzoVolumeMeta[] = (
  DB23_SAT_ZUZO_PARTS as readonly Db23SatZuzoPartFile[]
).flatMap((p) => p.volumes);

export const DB23_ALL_SAT_ZUZO_TREATISES: SatZuzoTreatiseMeta[] = (
  DB23_SAT_ZUZO_PARTS as readonly Db23SatZuzoPartFile[]
).flatMap((p) => p.treatises);

export const DB23_ALL_SAT_ZUZO_ANNOTATIONS: SatZuzoAnnotationCompact[] = (
  DB23_SAT_ZUZO_PARTS as readonly Db23SatZuzoPartFile[]
).flatMap((p) => p.annotations);

// ============================================================================
// DB23 Adapter (`db23_sat_iconography_hbg`) — STRICTLY `verses: []`
// ============================================================================

function buildDb23Entries(): DharaniEntry[] {
  const entries: DharaniEntry[] = [];

  // 1. F7A: SAT Taishō Zuzō (grouped by annotated treatise range)
  const annsByTreatise = new Map<string, SatZuzoAnnotationCompact[]>();
  for (const ann of DB23_ALL_SAT_ZUZO_ANNOTATIONS) {
    let bucket = annsByTreatise.get(ann.t);
    if (!bucket) {
      bucket = [];
      annsByTreatise.set(ann.t, bucket);
    }
    bucket.push(ann);
  }

  const seenTreatises = new Set<string>();
  for (const treatise of DB23_ALL_SAT_ZUZO_TREATISES) {
    if (seenTreatises.has(treatise.id)) continue;
    seenTreatises.add(treatise.id);

    const anns = annsByTreatise.get(treatise.id) || [];
    if (anns.length === 0) continue; // skip bare cover/TOC/colophon ranges with 0 annotations

    const catCounts = new Map<string, number>();
    const uniqueNames: string[] = [];
    const seenNames = new Set<string>();
    const honkokuSamples: string[] = [];

    for (const a of anns) {
      const cat = cleanText(a.c || '未分類');
      catCounts.set(cat, (catCounts.get(cat) || 0) + 1);
      const name = cleanText(a.n);
      if (name && !seenNames.has(name) && uniqueNames.length < 18) {
        seenNames.add(name);
        uniqueNames.push(name);
      }
      if (cat === '翻刻' && name && honkokuSamples.length < 4) {
        honkokuSamples.push(name.slice(0, 120));
      }
    }

    const topCats = Array.from(catCounts.entries())
      .sort((x, y) => y[1] - x[1])
      .slice(0, 6)
      .map(([k, v]) => `${k}(${v})`)
      .join('、');

    const titleClean = cleanText(treatise.label);
    const manifestUrl = buildSatZuzoManifestUrl(treatise.vol);
    const viewerUrl = `https://dzkimgs.l.u-tokyo.ac.jp/SATi/images.php?vol=${treatise.vol}`;

    const snippetLines = [
      `【SAT大正图像部 巻${treatise.vol}】${titleClean}`,
      `标注总数：${anns.length} 条（分布于 ${treatise.annotatedCanvases}/${treatise.canvasCount} 幅图版）｜分类：${topCats}`,
      uniqueNames.length > 0 ? `代表诸尊/图目：${uniqueNames.join('、')}` : '',
      honkokuSamples.length > 0 ? `【翻刻种子/三摩耶形】${honkokuSamples.join(' ／ ')}` : '',
    ].filter(Boolean);

    entries.push({
      id: `db23-zuzo-${treatise.id}`,
      titleZh: `${titleClean}（SAT大正图像部 巻${treatise.vol}）`,
      titleSanskritIast: '',
      titleEnglish: `SAT Taishō Zuzō Vol. ${treatise.vol} — ${titleClean} (${anns.length} Iconographic Annotations)`,
      categoryId: 'global-12db-canon',
      taishoNo: `SAT-Zuzō-${treatise.vol}`,
      translatorZh: '大藏出版 / 东京大学 SAT 大藏经研究会（CC BY-SA 4.0）',
      sutraSourceZh: `大正新脩大藏经图像部 巻${treatise.vol} · ${titleClean}`,
      deityZh: uniqueNames.slice(0, 3).join('、') || '密教诸尊图像',
      meritsAndSummaryZh: cleanText(
        `收录东京大学 SAT《大正新脩大藏经图像部》巻${treatise.vol}《${titleClean}》全部 ${anns.length} 条细粒度 IIIF 诸尊/曼荼罗/种子/三昧耶形坐标标注（涵盖 ${topCats}），支持高清原版图版与逐尊裁切预览。`
      ),
      recitationTipsZh:
        '本条目为密教图像标注与种子/三昧耶形图谱档案（CC BY-SA 4.0），无拟构梵文念诵行，请直接浏览上方高清图版裁切与逐条图相特征说明。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db23_sat_iconography_hbg',
        databaseBadgeZh: 'DB23 · SAT 大正图像部 IIIF 标注库',
        cbetaOnlineUrl: viewerUrl,
        gretilRawUrl: manifestUrl,
        editionCitation: `SAT Taishō Zuzō IIIF Vol. ${treatise.vol} (${treatise.id}), ${anns.length} annotations, CC BY-SA 4.0`,
        manuscriptNotesZh: cleanText(
          `源自 SAT IIIF Manifest (${manifestUrl})；本典籍覆盖 ${treatise.canvasCount} 幅图版、${treatise.annotatedCanvases} 幅含标注、共 ${anns.length} 条坐标标注；完整逐条图相特征与高清图版裁切已于本页实时加载展示。`
        ),
        rawSnippet: cleanText(snippetLines.join('\n')).slice(0, 1400),
      },
      verses: [],
    });
  }

  // 2. F7B: SAT Omeka S Buddhist Core Items (set 1539 grouped + set 1600 esoteric + id=1 + set 1535 summary)
  const omekaItems = DB23_SAT_OMEKAS_CORPUS.items;
  const huilinItems = omekaItems.filter((it) => it.itemSetId === 1539 && /一切經音義|一切経音義/.test(it.title));
  const otherSet1539 = omekaItems.filter((it) => it.itemSetId === 1539 && !/一切經音義|一切経音義/.test(it.title));
  const set1600Esoteric = omekaItems.filter(
    (it) =>
      it.itemSetId === 1600 &&
      /陀羅尼|真言|眞言|密|呪|咒|曼荼羅|悉曇|般若|觀音|觀世音|大悲|孔雀|尊勝|準提|金剛|毘盧遮那|音義|儀軌/.test(
        `${it.title} ${it.partOf || ''}`
      )
  );
  const item1 = omekaItems.find((it) => it.omekaId === 1);

  if (item1) {
    entries.push({
      id: `db23-omeka-${item1.omekaId}`,
      titleZh: cleanText(`${item1.title}（SAT Omeka S）`),
      titleSanskritIast: '',
      titleEnglish: `SAT Omeka S Item #${item1.omekaId} — ${cleanText(item1.title)}`,
      categoryId: 'global-12db-canon',
      taishoNo: 'SAT-Omeka-1',
      translatorZh: cleanText(item1.creator || '东京大学 SAT 图像服务器'),
      sutraSourceZh: 'SAT Omeka S 佛教曼荼罗特藏',
      deityZh: '胎藏界曼荼罗诸尊',
      meritsAndSummaryZh: cleanText(
        `东京大学 SAT Omeka S 图像档案核心条目《${item1.title}》，关联子岛寺藏本胎藏曼荼罗 IIIF 清单。`
      ),
      recitationTipsZh: '本条目为 IIIF 古曼荼罗图像编目档案，不拟构梵文诵持行。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db23_sat_iconography_hbg',
        databaseBadgeZh: 'DB23 · SAT Omeka S 佛典图像库',
        cbetaOnlineUrl: item1.viewerUrl || 'https://dzkimgs.l.u-tokyo.ac.jp/omekas/api/items/1',
        gretilRawUrl: item1.manifestUrl,
        editionCitation: `SAT Omeka S API item #${item1.omekaId}`,
        manuscriptNotesZh: cleanText(`Omeka S ID: ${item1.omekaId}${item1.manifestUrl ? `；IIIF Manifest: ${item1.manifestUrl}` : ''}`),
        rawSnippet: cleanText(`${item1.title} | ${item1.collectionName} | ${item1.manifestUrl || ''}`),
      },
      verses: [],
    });
  }

  if (huilinItems.length > 0) {
    entries.push({
      id: 'db23-omeka-set1539-huilin-yinyi',
      titleZh: `慧琳《一切經音義》东京大学・SAT 善本全集（${huilinItems.length}册 IIIF）`,
      titleSanskritIast: '',
      titleEnglish: `Huilin Yiqiejing Yinyi — UTokyo & SAT Buddhist Books Collection (${huilinItems.length} IIIF Volumes)`,
      categoryId: 'global-12db-canon',
      taishoNo: 'T54n2128',
      translatorZh: '唐 慧琳撰 / 东京大学图书馆・SAT（CC BY 4.0）',
      sutraSourceZh: 'SAT Omeka S Set 1539（东京大学图书馆・SAT 佛教书收藏）',
      deityZh: '佛典音义与悉昙梵音考证',
      meritsAndSummaryZh: cleanText(
        `聚合 SAT Omeka S Set 1539 所收唐慧琳《一切經音義》全部 ${huilinItems.length} 册高精 IIIF 善本（CC BY 4.0），为唐代陀罗尼反切音注与悉昙字音对勘之核心古本。`
      ),
      recitationTipsZh: '本条目为音义古籍 IIIF 图录索引，无拟构梵文念诵行。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db23_sat_iconography_hbg',
        databaseBadgeZh: 'DB23 · SAT Omeka S 东大佛教善本',
        cbetaId: 'T54n2128',
        cbetaOnlineUrl: huilinItems[0].viewerUrl || 'https://dzkimgs.l.u-tokyo.ac.jp/omekas/api/items?item_set_id=1539',
        gretilRawUrl: huilinItems[0].manifestUrl,
        editionCitation: `SAT Omeka S Set 1539 (${huilinItems.length} Huilin Yinyi IIIF items), CC BY 4.0`,
        manuscriptNotesZh: cleanText(
          `收录 Omeka S IDs: ${huilinItems.slice(0, 8).map((x) => x.omekaId).join(', ')}...（共 ${huilinItems.length} 册，全部具备 IIIF Manifest）。`
        ),
        rawSnippet: cleanText(
          huilinItems
            .slice(0, 12)
            .map((x) => `${x.title} [${x.manifestUrl || x.viewerUrl || ''}]`)
            .join('\n')
        ),
      },
      verses: [],
    });
  }

  const omekaCombined = [...otherSet1539, ...set1600Esoteric];
  const omekaTitleCounts = new Map<string, number>();
  for (const it of omekaCombined) {
    const tc = cleanText(it.title);
    omekaTitleCounts.set(tc, (omekaTitleCounts.get(tc) || 0) + 1);
  }
  for (const it of omekaCombined) {
    const titleClean = cleanText(it.title);
    const hasDup = (omekaTitleCounts.get(titleClean) || 0) > 1;
    entries.push({
      id: `db23-omeka-${it.omekaId}`,
      titleZh: hasDup
        ? `${titleClean}（SAT Omeka S · #${it.omekaId}）`
        : `${titleClean}（SAT Omeka S）`,
      titleSanskritIast: '',
      titleEnglish: `SAT Omeka S #${it.omekaId} — ${titleClean}`,
      categoryId: 'global-12db-canon',
      taishoNo: `SAT-Omeka-${it.omekaId}`,
      translatorZh: cleanText(it.creator || it.collectionName),
      sutraSourceZh: cleanText(it.partOf ? `${it.collectionName} · ${it.partOf}` : it.collectionName),
      deityZh: '佛典古刻与密教善本',
      meritsAndSummaryZh: cleanText(
        `东京大学 SAT Omeka S 图像库（${it.collectionName}）收录善本《${titleClean}》${it.partOf ? `（部类：${it.partOf}）` : ''}，附完整 IIIF Manifest 链接。`
      ),
      recitationTipsZh: '本条目为古籍 IIIF 书目档案，无拟构梵文诵持行。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db23_sat_iconography_hbg',
        databaseBadgeZh: 'DB23 · SAT Omeka S 佛典图像库',
        cbetaOnlineUrl: it.viewerUrl || `https://dzkimgs.l.u-tokyo.ac.jp/omekas/api/items/${it.omekaId}`,
        gretilRawUrl: it.manifestUrl,
        editionCitation: `SAT Omeka S Set ${it.itemSetId ?? 'portal'} item #${it.omekaId}`,
        manuscriptNotesZh: cleanText(
          `藏本：${it.collectionName}${it.license ? `；授权：${it.license}` : ''}${it.manifestUrl ? `；IIIF：${it.manifestUrl}` : ''}`
        ),
        rawSnippet: cleanText(`${titleClean}${it.altTitle ? ` / ${it.altTitle}` : ''} | ${it.partOf || ''} | ${it.manifestUrl || ''}`),
      },
      verses: [],
    });
  }

  // 3. F8: Digital Hōbōgirin TEI P5 Authority DB (all 868 esotericCore records)
  const hbgStatusBadge: Record<string, string> = {
    attested: '【法宝义林实证梵题】',
    reconstructed: '【法宝义林拟构梵题 ±】',
    uncertain: '【法宝义林存疑梵题 ?】',
    partial: '【法宝义林部分梵题】',
  };

  const canonicalizeTaishoId = (raw?: string): string | undefined => {
    if (!raw) return undefined;
    if (/^T\d{2}n\d{4}[A-Za-z]?$/.test(raw)) return raw;
    const m = raw.match(/^T0*(\d+)([A-Za-z]?)$/);
    if (!m) return undefined;
    const num = Number(m[1]);
    const suf = m[2] || '';
    const volRanges: Array<[number, number, number]> = [
      [1, 1, 99], [2, 100, 151], [3, 152, 191], [4, 192, 219], [5, 220, 220],
      [6, 220, 220], [7, 220, 220], [8, 221, 261], [9, 262, 278], [10, 279, 309],
      [11, 310, 320], [12, 321, 396], [13, 397, 424], [14, 425, 584], [15, 585, 655],
      [16, 656, 720], [17, 721, 847], [18, 848, 917], [19, 918, 1029], [20, 1030, 1198],
      [21, 1199, 1420], [22, 1421, 1434], [23, 1435, 1447], [24, 1448, 1504],
      [25, 1505, 1509], [26, 1510, 1544], [27, 1545, 1545], [28, 1546, 1557],
      [29, 1558, 1563], [30, 1564, 1584], [31, 1585, 1627], [32, 1628, 1692],
      [33, 1693, 1717], [34, 1718, 1730], [35, 1731, 1735], [36, 1736, 1743],
      [37, 1744, 1764], [38, 1765, 1782], [39, 1783, 1803], [40, 1804, 1820],
      [41, 1821, 1823], [42, 1824, 1828], [43, 1829, 1834], [44, 1835, 1851],
      [45, 1852, 1910], [46, 1911, 1956], [47, 1957, 2000], [48, 2001, 2025],
      [49, 2026, 2039], [50, 2040, 2065], [51, 2066, 2101], [52, 2102, 2120],
      [53, 2121, 2122], [54, 2123, 2144], [55, 2145, 2184], [56, 2185, 2200],
      [57, 2201, 2210], [58, 2211, 2215], [59, 2216, 2217], [60, 2218, 2220],
      [61, 2221, 2245], [62, 2246, 2248], [63, 2249, 2254], [64, 2255, 2260],
      [65, 2261, 2262], [66, 2263, 2265], [67, 2266, 2269], [68, 2270, 2284],
      [69, 2285, 2295], [70, 2296, 2308], [71, 2309, 2325], [72, 2326, 2340],
      [73, 2341, 2355], [74, 2356, 2384], [75, 2385, 2408], [76, 2409, 2410],
      [77, 2411, 2460], [78, 2461, 2509], [79, 2510, 2542], [80, 2543, 2561],
      [81, 2562, 2579], [82, 2580, 2607], [83, 2608, 2679], [84, 2680, 2731],
      [85, 2732, 2920],
    ];
    for (const [v, lo, hi] of volRanges) {
      if (num >= lo && num <= hi) {
        return `T${String(v).padStart(2, '0')}n${String(num).padStart(4, '0')}${suf}`;
      }
    }
    return undefined;
  };

  for (const rec of DB23_HOBOGIRIN_CORPUS.records) {
    if (!rec.isEsotericCore) continue;
    const statusBadge = rec.sanskritStatus ? hbgStatusBadge[rec.sanskritStatus] || '' : '';
    const canonCbetaId = canonicalizeTaishoId(rec.cbetaId) || canonicalizeTaishoId(rec.id);
    const translatorStr =
      rec.translators.length > 0
        ? rec.translators
            .map((t) => `${t.nameZh}${t.nameSa ? ` (${t.nameSa})` : ''}${t.workPeriod ? ` [${t.workPeriod}]` : ''}`)
            .join('；')
        : '法宝义林编目未署译者';
    const concParts = [
      canonCbetaId ? `Taishō ${canonCbetaId}` : `Taishō ${rec.id}`,
      rec.nanjoNo || '',
      rec.koryoNo || '',
      rec.manjiRef || '',
      rec.crossRefs && rec.crossRefs.length > 0 ? `Cf. ${rec.crossRefs.join(', ')}` : '',
    ].filter(Boolean);

    const titleCleanZh = cleanText(rec.titleZh);
    // STRICTLY genuine cleaned Sanskrit title ONLY — NEVER place Japanese rōmaji (titleJaLatn) into titleSanskritIast!
    const titleSanskritIast = cleanText(rec.sanskritTitleClean || '');
    const titleEn = rec.sanskritTitleClean
      ? `${rec.sanskritTitleClean} (${rec.id} · Hōbōgirin)`
      : `${rec.titleJaLatn || rec.titleZhLatn || rec.id} (${rec.id} · Hōbōgirin)`;

    const rawSnippet = cleanText(
      [
        `【数字法宝义林 TEI P5】${rec.id} (${canonCbetaId || rec.cbetaId}) · ${titleCleanZh}`,
        rec.titleJaLatn ? `日文读音：${rec.titleJaLatn}` : '',
        rec.titleZhLatn ? `汉语拼音：${rec.titleZhLatn}` : '',
        rec.sanskritTitleClean
          ? `梵题对勘：${statusBadge}${rec.sanskritTitleClean}（原TEI：${rec.sanskritTitleRaw || rec.sanskritTitleClean}）`
          : rec.sanskritIsJapaneseMistag
            ? `原TEI误标日文罗马音：${rec.sanskritTitleRaw || ''}（已校正归入日文读音）`
            : '',
        `译者：${translatorStr}`,
        concParts.length > 0 ? `藏经对照：${concParts.join(' · ')}` : '',
        rec.note ? `法宝义林书目考证：${rec.note}` : '',
      ]
        .filter(Boolean)
        .join('\n')
    );

    entries.push({
      id: `db23-hbg-${rec.id}`,
      titleZh: `${titleCleanZh}（法宝义林 ${rec.id}）`,
      titleSanskritIast,
      titleEnglish: cleanText(titleEn),
      categoryId: 'global-12db-canon',
      taishoNo: canonCbetaId || rec.cbetaId || rec.id,
      translatorZh: cleanText(translatorStr),
      sutraSourceZh: `数字《法宝义林》(Digital Hōbōgirin TEI P5 · ${rec.id})`,
      deityZh: rec.isDharani ? '陀罗尼与密教经典书目权威对勘' : '大正藏密教/悉昙典籍权威对勘',
      meritsAndSummaryZh: cleanText(
        `法国远东学院与东京大学数字《法宝义林》TEI P5 权威规范档（${rec.id} / ${canonCbetaId || rec.cbetaId}）${statusBadge ? `，${statusBadge}` : ''}；完整收录汉译题名、日/汉读音、译者年代及 ${concParts.join(' / ')} 多藏编号对勘。`
      ),
      recitationTipsZh:
        '本条目为《法宝义林》汉-日-法-梵书目规范档（CC BY-SA 4.0），所载梵题多属学术拟构（±/*），严格不作陀罗尼真言诵持行。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db23_sat_iconography_hbg',
        databaseBadgeZh: 'DB23 · 数字法宝义林 TEI 规范档',
        cbetaId: canonCbetaId,
        cbetaOnlineUrl: `https://tripitaka.l.u-tokyo.ac.jp/hbgrn/Scriptures#${rec.id}`,
        gretilRawUrl: 'https://tripitaka.l.u-tokyo.ac.jp/hbgrn/hobotei.xml',
        editionCitation: `Digital Hōbōgirin TEI P5 (${rec.id}), Demiéville / Durt / SAT, CC BY-SA 4.0`,
        manuscriptNotesZh: cleanText(
          `${statusBadge || '【法宝义林权威编目】'} 对照：${concParts.join(' · ')}；全库共 3,018 条主文献规范记录（已剔除人名节点内 4,060 条重复引用并解析 TEI 校改异文）。`
        ),
        rawSnippet: rawSnippet.slice(0, 1400),
      },
      verses: [],
    });
  }

  // 4. F9: INBUDS Link-Only Bibliographic Pointers (6 exact-diacritic queries, ZERO article rows)
  for (const q of DB23_INBUDS_INDEX.queries) {
    entries.push({
      id: `db23-inbuds-${q.slug}`,
      titleZh: cleanText(q.labelZh),
      titleSanskritIast: /^[a-zāīūṛṃḥṇṭḍśṣ]+$/i.test(q.query) ? q.query : '',
      titleEnglish: cleanText(`INBUDS Link-Only Pointer — ${q.labelEn} (${q.verifiedHitCount} verified hits)`),
      categoryId: 'global-12db-canon',
      taishoNo: `INBUDS-${q.slug}`,
      translatorZh: '日本印度学佛教学会（JAIBS）/ 东京大学 SAT',
      sutraSourceZh: 'INBUDS 印度学佛教学论文数据库（严格外链指针）',
      deityZh: '印度学与佛教学术文献索引',
      meritsAndSummaryZh: cleanText(
        `INBUDS 印度学佛教学论文库精确检索词「${q.query}」实测命中 ${q.verifiedHitCount} 篇学术论文（探测日期：${q.probeDateUtc}）。依据 JAIBS 利用条件仅提供权威外链与实测命中数，不复制再分发论文条目数据。`
      ),
      recitationTipsZh:
        '本条目为 JAIBS INBUDS 学术论文外链指针（partial-license-link-only），请点击外部链接直达官方检索页查阅论文清单。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db23_sat_iconography_hbg',
        databaseBadgeZh: 'DB23 · INBUDS 论文外链索引',
        cbetaOnlineUrl: q.searchUrl,
        gretilRawUrl: q.mirrorSearchUrl,
        editionCitation: `JAIBS INBUDS exact query "${q.query}" (${q.verifiedHitCount} hits, ${q.probeDateUtc}) — Link-Only`,
        manuscriptNotesZh: cleanText(`${DB23_INBUDS_INDEX.licenseNoticeJa} 主检索：${q.searchUrl}；镜像：${q.mirrorSearchUrl}`),
        rawSnippet: cleanText(
          `Query: ${q.query} | Verified hits: ${q.verifiedHitCount} (${q.probeDateUtc})\nPrimary: ${q.searchUrl}\nMirror: ${q.mirrorSearchUrl}\nPolicy: ${DB23_INBUDS_INDEX.licenseNoticeEn}`
        ),
      },
      verses: [],
    });
  }

  return entries;
}

// ============================================================================
// DB24 Adapter (`db24_jp_iiif_manuscripts`) — STRICTLY `verses: []`
// ============================================================================

function buildDb24Entries(): DharaniEntry[] {
  const entries: DharaniEntry[] = [];

  // 1. F10: Kokusho DB — Individual digitized/parent-imaged primary-esoteric MSS
  const catalogGrouped = new Map<string, typeof DB24_JP_IIIF_MANUSCRIPTS_CORPUS.kokushoRecords>();

  for (const rec of DB24_JP_IIIF_MANUSCRIPTS_CORPUS.kokushoRecords) {
    if ((rec.hasDirectImage || rec.hasParentImage) && rec.isPrimaryEsoteric) {
      const inst = cleanText(rec.institutionJa || rec.collection || '国书数据库合作藏馆');
      const editionDesc = rec.kansha === '写' ? '古写本' : rec.kansha === '刊' ? '古刊本' : rec.kansha || '典籍';
      const imgDesc = rec.hasDirectImage
        ? `直接含 IIIF 影像${rec.canvasCount ? `（${rec.canvasCount} 幅）` : ''}`
        : `关联母记录 ${rec.parentBiblioId || ''} IIIF 影像`;

      entries.push({
        id: `db24-kokusho-${rec.bid}`,
        titleZh: cleanText(`${rec.titleJa}（国书DB ${rec.bid}）`),
        titleSanskritIast: '',
        titleEnglish: cleanText(
          `${rec.titleRomaji || rec.uniformTitleJa || rec.titleJa} — Kokusho DB #${rec.bid} (${rec.institutionEn || inst})`
        ),
        categoryId: 'global-12db-canon',
        taishoNo: `NIJL-${rec.bid}`,
        translatorZh: cleanText(rec.author.join('、') || inst),
        sutraSourceZh: cleanText(`日本国文学研究资料馆·国书数据库（${inst} · ${editionDesc}）`),
        deityZh: cleanText(rec.matchedKeywords.join('・') || '日本密教古写本'),
        meritsAndSummaryZh: cleanText(
          `日本国书数据库（Kokusho DB）收录${inst}所藏${editionDesc}《${rec.titleJa}》（索书号：${rec.callNumber || '未详'}，${rec.satsu || '卷册未详'}），${imgDesc}；单件授权状态：${rec.licenseLabel}。`
        ),
        recitationTipsZh:
          '本条目为日本古写本/古刊本 IIIF 书目见证，不拟构梵文诵持行，请通过原馆 IIIF 浏览器查验写本原貌。',
        provenance: {
          sourceType: 'GLOBAL-12DB',
          databaseId: 'db24_jp_iiif_manuscripts',
          databaseBadgeZh: 'DB24 · 日本国书数据库 IIIF',
          cbetaOnlineUrl: rec.viewerUrl,
          gretilRawUrl: rec.manifestUrl,
          editionCitation: `NIJL Kokusho DB bid=${rec.bid} (${inst}, ${rec.licenseLabel})`,
          manuscriptNotesZh: cleanText(
            [
              `统一书名：${rec.uniformTitleJa}`,
              rec.readingKana ? `假名：${rec.readingKana}` : '',
              rec.year ? `年代：${rec.year}` : '',
              rec.doi ? `DOI：${rec.doi}` : '',
              rec.parentBiblioName ? `母记录：${rec.parentBiblioName} (${rec.parentBiblioId})` : '',
              `授权：${rec.licenseLabel}${rec.licenseUrl ? ` (${rec.licenseUrl})` : ''}`,
              rec.notes ? `注记：${rec.notes}` : '',
            ]
              .filter(Boolean)
              .join('；')
          ),
          rawSnippet: cleanText(
            [
              `書名：${rec.titleJa}（統一書名：${rec.uniformTitleJa}）`,
              `所蔵：${inst}${rec.institutionEn ? ` (${rec.institutionEn})` : ''}｜請求記号：${rec.callNumber || '-'}｜刊写：${rec.kansha || '-'}｜冊数：${rec.satsu || '-'}`,
              `ライセンス：${rec.licenseLabel}｜IIIF：${rec.manifestUrl || rec.viewerUrl}`,
              rec.publishInfo ? `出版・書写：${rec.publishInfo}` : '',
              rec.provenanceNote ? `伝来：${rec.provenanceNote}` : '',
            ]
              .filter(Boolean)
              .join('\n')
          ),
        },
        verses: [],
      });
    } else {
      const primaryKw = rec.matchedKeywords[0] || '其他';
      const bucket = catalogGrouped.get(primaryKw) || [];
      bucket.push(rec);
      catalogGrouped.set(primaryKw, bucket);
    }
  }

  // Grouped union-catalog index entries for non-digitized / catalog-only Kokusho records
  const kwSlugMap: Record<string, string> = {
    陀羅尼: 'dharani',
    真言: 'shingon',
    悉曇: 'siddham',
    梵字: 'bonji',
    儀軌: 'giki',
  };
  for (const [kw, list] of catalogGrouped.entries()) {
    const slug = kwSlugMap[kw] || 'other';
    const sampleLines = list
      .slice(0, 20)
      .map((r) => `${r.titleJa}（${r.collection || r.institutionJa || '联合目录'} · bid=${r.bid} · ${r.kansha || '-'}）`)
      .join('\n');
    entries.push({
      id: `db24-kokusho-catalog-${slug}`,
      titleZh: `日本国书数据库「${kw}」联合书目索引（未数字化/非主密教 ${list.length} 件）`,
      titleSanskritIast: '',
      titleEnglish: `NIJL Kokusho DB Union Catalogue Index — "${kw}" (${list.length} non-digitized/auxiliary records)`,
      categoryId: 'global-12db-canon',
      taishoNo: `NIJL-CAT-${slug}`,
      translatorZh: '日本国文学研究资料馆（NIJL）国书数据库联合目录',
      sutraSourceZh: `国书数据库联合书目（关键词：${kw}）`,
      deityZh: `${kw}古籍联合目录`,
      meritsAndSummaryZh: cleanText(
        `汇集日本国书数据库检索词「${kw}」下其余 ${list.length} 件联合书目记录（主要为未上线数字影像的古籍总目录或江户文学旁涉条目），全部完整保留于 DB24 无损 JSON/TS 语料中。`
      ),
      recitationTipsZh: '本条目为联合书目聚合索引，无拟构梵文诵持行。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db24_jp_iiif_manuscripts',
        databaseBadgeZh: 'DB24 · 国书DB 联合书目索引',
        cbetaOnlineUrl: `https://kokusho.nijl.ac.jp/biblio/search/list?keyword=${encodeURIComponent(kw)}`,
        editionCitation: `NIJL Kokusho DB union catalog slice for "${kw}" (${list.length} records)`,
        manuscriptNotesZh: `共聚合 ${list.length} 条联合目录书目，完整逐条字段见 DB24_JP_IIIF_MANUSCRIPTS_CORPUS.kokushoRecords。`,
        rawSnippet: cleanText(sampleLines),
      },
      verses: [],
    });
  }

  // 2. F11a: Kyoto Univ RMDA — ALL 111 open free-license MSS individually + 1 grouped CSEAS rights-reserved pointer
  const rmdaRestricted = [];
  for (const rec of DB24_JP_IIIF_MANUSCRIPTS_CORPUS.kyotoRmdaRecords) {
    if (!rec.isOpenLicense) {
      rmdaRestricted.push(rec);
      continue;
    }
    entries.push({
      id: `db24-rmda-${rec.rbId}`,
      titleZh: cleanText(`${rec.titleJa}（京大 RMDA ${rec.rbId}）`),
      titleSanskritIast: '',
      titleEnglish: cleanText(`${rec.titleRomaji || rec.titleJa} — Kyoto Univ. RMDA ${rec.rbId}`),
      categoryId: 'global-12db-canon',
      taishoNo: rec.rbId,
      translatorZh: cleanText(rec.author || rec.attribution),
      sutraSourceZh: cleanText(`京都大学贵重资料数字档案库（${rec.collection}）`),
      deityZh: cleanText(rec.matchedKeywords.join('・') || '京大古写经与悉昙珍本'),
      meritsAndSummaryZh: cleanText(
        `京都大学附属图书馆 RMDA 开放授权珍本《${rec.titleJa}》（${rec.rbId}，${rec.collection}${rec.callNumber ? `，索书号：${rec.callNumber}` : ''}），含 ${rec.canvasCount} 幅 IIIF Presentation v3 高清图版；依京大开放利用条款标注出处可自由研究使用。`
      ),
      recitationTipsZh: '本条目为京都大学开放 IIIF v3 写本档案，无拟构梵文诵持行。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db24_jp_iiif_manuscripts',
        databaseBadgeZh: 'DB24 · 京都大学 RMDA IIIF v3',
        cbetaOnlineUrl: rec.itemUrl,
        gretilRawUrl: rec.manifestUrl,
        editionCitation: `Kyoto University RMDA ${rec.rbId} (${rec.collection}, ${rec.canvasCount} canvases, open free-license)`,
        manuscriptNotesZh: cleanText(
          [
            `出处标注：${rec.attribution}`,
            `授权：${rec.rightsUrl}`,
            rec.titleKana ? `假名：${rec.titleKana}` : '',
            rec.editionType ? `刊写：${rec.editionType}` : '',
            rec.note ? `注记：${rec.note}` : '',
            `Mirador 浏览：${rec.viewerUrl}`,
          ]
            .filter(Boolean)
            .join('；')
        ),
        rawSnippet: cleanText(
          `${rec.titleJa}${rec.titleRomaji ? ` (${rec.titleRomaji})` : ''}\nCollection: ${rec.collection}${rec.callNumber ? ` | Call No: ${rec.callNumber}` : ''}\nIIIF v3: ${rec.manifestUrl}\nAttribution: ${rec.attribution}`
        ),
      },
      verses: [],
    });
  }

  if (rmdaRestricted.length > 0) {
    entries.push({
      id: 'db24-rmda-cseas-rights-reserved',
      titleZh: `京都大学 RMDA 版权保留藏品外链目录（东南アジア研 ${rmdaRestricted.length} 件）`,
      titleSanskritIast: '',
      titleEnglish: `Kyoto Univ. RMDA Rights-Reserved Holdings Pointer Index (${rmdaRestricted.length} CSEAS items)`,
      categoryId: 'global-12db-canon',
      taishoNo: 'RMDA-RIGHTS-RESERVED',
      translatorZh: '京都大学东南亚地域研究研究所（CSEAS）',
      sutraSourceZh: '京都大学贵重资料数字档案库（版权保留外链指针）',
      deityZh: '版权保留古写本外链',
      meritsAndSummaryZh: cleanText(
        `收录京都大学 RMDA 中标注 rights-reserved（版权保留）的 ${rmdaRestricted.length} 件藏品外链指针，严格遵循原馆授权不抓取缩略图或图像，仅提供官方条目直链。`
      ),
      recitationTipsZh: '本条目为版权保留馆藏纯外链索引，请至京都大学 RMDA 原站查阅授权说明。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db24_jp_iiif_manuscripts',
        databaseBadgeZh: 'DB24 · 京大 RMDA 版权保留外链',
        cbetaOnlineUrl: 'https://rmda.kulib.kyoto-u.ac.jp/reuse',
        editionCitation: `Kyoto Univ. RMDA Rights-Reserved CSEAS Holdings (${rmdaRestricted.length} items, pointer-only)`,
        manuscriptNotesZh: cleanText(
          rmdaRestricted.map((r) => `${r.rbId}《${r.titleJa}》(${r.itemUrl})`).join('；')
        ),
        rawSnippet: cleanText(
          rmdaRestricted.map((r) => `${r.rbId}: ${r.titleJa} -> ${r.itemUrl}`).join('\n')
        ),
      },
      verses: [],
    });
  }

  // 3. F11b-1: Toyo Bunko NII DSR (ALL 17 volumes — catalog & IIIF pointers ONLY per /toyobunko/license/)
  for (const rec of DB24_JP_IIIF_MANUSCRIPTS_CORPUS.toyoBunkoDsrRecords) {
    entries.push({
      id: `db24-tb-dsr-${rec.shelfmark}-${rec.volume}`,
      titleZh: cleanText(`${rec.title}（东洋文库 DSR ${rec.shelfmark} ${rec.volume}）`),
      titleSanskritIast: '',
      titleEnglish: cleanText(`${rec.title} — Toyo Bunko NII DSR (${rec.shelfmark} ${rec.volume})`),
      categoryId: 'global-12db-canon',
      taishoNo: `DSR-${rec.shelfmark}-${rec.volume}`,
      translatorZh: cleanText(rec.creatorJa || rec.creatorEn || '东洋文库 / 国立情报学研究所 NII DSR'),
      sutraSourceZh: '东洋文库・国立情报学研究所（NII Digital Silk Road）',
      deityZh: cleanText(rec.matchedKeywords.join('・') || '西域与东亚佛典善本'),
      meritsAndSummaryZh: cleanText(
        `东洋文库 NII Digital Silk Road 珍稀藏本《${rec.title}》（${rec.shelfmark} / ${rec.volume}，${rec.canvasCount} 幅图版）。依 /toyobunko/license/ 版权条款，仅收录轻量书目与 IIIF 2.0 指针，不复制图像或 OCR 片段。`
      ),
      recitationTipsZh: '本条目为 NII DSR 书目与 IIIF 指针（禁止转载图像/OCR），请直达官方阅览页查验。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db24_jp_iiif_manuscripts',
        databaseBadgeZh: 'DB24 · 东洋文库 NII DSR 指针',
        cbetaOnlineUrl: rec.viewerUrl,
        gretilRawUrl: rec.manifestUrl,
        editionCitation: `Toyo Bunko / NII DSR ${rec.shelfmark} ${rec.volume} (${rec.canvasCount} canvases; pointer-only per /toyobunko/license/)`,
        manuscriptNotesZh: cleanText(
          `授权页：${rec.licenseUrl}；示例命中页：${rec.samplePageUrl}${rec.issuedYear ? `；年代：${rec.issuedYear}` : ''}${rec.extent ? `；形制：${rec.extent}` : ''}`
        ),
        rawSnippet: cleanText(
          `${rec.title} [${rec.shelfmark} ${rec.volume}]\nCanvases: ${rec.canvasCount} | Keywords: ${rec.matchedKeywords.join(', ')}\nViewer: ${rec.viewerUrl}\nIIIF 2.0: ${rec.manifestUrl}\nLicense: ${rec.licenseUrl}`
        ),
      },
      verses: [],
    });
  }

  // 4. F11b-2: Toyo Bunko Omeka S Manuscript Kanjur (ALL 115 items)
  const tbKanjurBaseCounts = new Map<string, number>();
  for (const rec of DB24_JP_IIIF_MANUSCRIPTS_CORPUS.toyoBunkoKanjurRecords) {
    const base = cleanText(
      `东洋文库写本甘珠尔·${rec.titleSanskrit}${rec.dergeNo ? `（Toh ${rec.dergeNo}）` : ''}`
    );
    tbKanjurBaseCounts.set(base, (tbKanjurBaseCounts.get(base) || 0) + 1);
  }
  for (const rec of DB24_JP_IIIF_MANUSCRIPTS_CORPUS.toyoBunkoKanjurRecords) {
    const conc = [
      rec.dergeNo ? `Toh ${rec.dergeNo}` : '',
      rec.pekingNo ? `Peking ${rec.pekingNo}` : '',
      rec.saitoNo ? `Saito ${rec.saitoNo}` : '',
      rec.lhasaNo ? `Lhasa ${rec.lhasaNo}` : '',
    ].filter(Boolean);
    const baseTitle = cleanText(
      `东洋文库写本甘珠尔·${rec.titleSanskrit}${rec.dergeNo ? `（Toh ${rec.dergeNo}）` : ''}`
    );
    const hasDup = (tbKanjurBaseCounts.get(baseTitle) || 0) > 1;

    entries.push({
      id: `db24-tb-kanjur-${rec.omekaId}`,
      titleZh: hasDup
        ? cleanText(`${baseTitle}（#${rec.omekaId}${rec.location ? ` · ${rec.location}` : ''}）`)
        : baseTitle,
      titleSanskritIast: cleanText(rec.titleSanskrit),
      titleEnglish: cleanText(
        `${rec.titleSanskrit} — Toyo Bunko Manuscript Kanjur #${rec.omekaId}${conc.length ? ` (${conc.join(', ')})` : ''}`
      ),
      categoryId: 'global-12db-canon',
      taishoNo: rec.dergeNo ? `Toh-${rec.dergeNo}` : `TB-Kanjur-${rec.omekaId}`,
      translatorZh: cleanText(rec.translators.join('；') || '东洋文库 / 莱顿大学 / 维也纳 rKTs 合作编目'),
      sutraSourceZh: `东洋文库写本甘珠尔（${rec.section === 'ratnakuta' ? '大宝积部 Ratnakūṭa' : rec.section === 'buddhavatamsaka' ? '华严部 Buddhāvataṃsaka' : '总目'}）`,
      deityZh: '写本甘珠尔藏梵对勘写本',
      meritsAndSummaryZh: cleanText(
        `东洋文库 Omeka S《写本甘珠尔》档案（Omeka #${rec.omekaId}，${conc.join(' / ') || rec.section}），收录 ${rec.mediaCount} 幅写本贝叶影像及 IIIF v2/v3 清单${rec.location ? `，位置：${rec.location}` : ''}。`
      ),
      recitationTipsZh: '本条目为藏文写本甘珠尔编目与 IIIF 档案，不拟构梵文诵持行。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db24_jp_iiif_manuscripts',
        databaseBadgeZh: 'DB24 · 东洋文库写本甘珠尔 IIIF',
        cbetaOnlineUrl: rec.viewerUrl,
        gretilRawUrl: rec.manifestV2Url,
        editionCitation: `Toyo Bunko Manuscript Kanjur Omeka #${rec.omekaId}${conc.length ? ` (${conc.join(', ')})` : ''}`,
        manuscriptNotesZh: cleanText(
          [
            `IIIF v2: ${rec.manifestV2Url}`,
            `IIIF v3: ${rec.manifestV3Url}`,
            rec.titleTibetan ? `藏文题名：${rec.titleTibetan}` : '',
            rec.titleWylie ? `Wylie：${rec.titleWylie}` : '',
            rec.colophon ? `跋文：${rec.colophon}` : '',
          ]
            .filter(Boolean)
            .join('；')
        ),
        rawSnippet: cleanText(
          [
            `Sanskrit Title: ${rec.titleSanskrit}`,
            rec.titleTibetan ? `Tibetan: ${rec.titleTibetan}` : '',
            conc.length ? `Concordance: ${conc.join(' | ')}` : '',
            rec.openingTibetan ? `Opening: ${rec.openingTibetan}` : '',
            rec.colophon ? `Colophon: ${rec.colophon}` : '',
          ]
            .filter(Boolean)
            .join('\n')
        ),
      },
      verses: [],
    });
  }

  // 5. F11b-3: Toyo Bunko Omeka S Zojo-ji Hōonzō Taishō Canon (ALL 126 items)
  const tbTaishoCounts = new Map<string, number>();
  for (const rec of DB24_JP_IIIF_MANUSCRIPTS_CORPUS.toyoBunkoTaishoRecords) {
    const t = cleanText(rec.titleJa);
    tbTaishoCounts.set(t, (tbTaishoCounts.get(t) || 0) + 1);
  }
  for (const rec of DB24_JP_IIIF_MANUSCRIPTS_CORPUS.toyoBunkoTaishoRecords) {
    const tClean = cleanText(rec.titleJa);
    const hasDup = (tbTaishoCounts.get(tClean) || 0) > 1;
    entries.push({
      id: `db24-tb-taisho-${rec.omekaId}`,
      titleZh: hasDup
        ? cleanText(`${tClean}（东洋文库増上寺报恩藏本 · #${rec.omekaId}）`)
        : cleanText(`${tClean}（东洋文库増上寺报恩藏本）`),
      titleSanskritIast: '',
      titleEnglish: cleanText(`${rec.titleJa} — Toyo Bunko Zojo-ji Hōonzō Canon #${rec.omekaId}`),
      categoryId: 'global-12db-canon',
      taishoNo: cleanText(rec.biboIdentifier || `TB-Taisho-${rec.omekaId}`),
      translatorZh: cleanText(rec.creator || '东洋文库増上寺报恩藏本数据库'),
      sutraSourceZh: '东洋文库 Omeka S · 増上寺报恩藏本大藏经',
      deityZh: rec.isEsotericRelevant ? '密教仪轨与陀罗尼古藏本' : '増上寺报恩藏本珍稀佛典',
      meritsAndSummaryZh: cleanText(
        `东洋文库 Omeka S《増上寺报恩藏本》收录古藏经《${rec.titleJa}》（Omeka #${rec.omekaId}，影像 ${rec.mediaCount} 幅）${rec.description ? `；${rec.description}` : ''}。`
      ),
      recitationTipsZh: '本条目为増上寺报恩藏古本编目档案，无拟构梵文诵持行。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db24_jp_iiif_manuscripts',
        databaseBadgeZh: 'DB24 · 东洋文库増上寺报恩藏',
        cbetaOnlineUrl: rec.viewerUrl,
        editionCitation: `Toyo Bunko Omeka S Zojo-ji Hōonzō item #${rec.omekaId}`,
        manuscriptNotesZh: cleanText(
          [rec.identifier ? `识别号：${rec.identifier}` : '', rec.issued ? `年代：${rec.issued}` : '', rec.description || '']
            .filter(Boolean)
            .join('；')
        ),
        rawSnippet: cleanText(`${rec.titleJa}\n${rec.description || ''}\n${rec.viewerUrl}`),
      },
      verses: [],
    });
  }

  // 6. F11b-4: Toyo Bunko ERNEST WEKO3 Institutional Repository
  for (const rec of DB24_JP_IIIF_MANUSCRIPTS_CORPUS.toyoBunkoRepoRecords) {
    const safePdfUrl = rec.pdfUrl ? rec.pdfUrl.replace(/ /g, '%20') : undefined;
    entries.push({
      id: `db24-tb-repo-${rec.recordId}`,
      titleZh: cleanText(`${rec.titleJa}（东洋文库 ERNEST）`),
      titleSanskritIast: '',
      titleEnglish: cleanText(rec.titleEn || `${rec.titleJa} — Toyo Bunko ERNEST #${rec.recordId}`),
      categoryId: 'global-12db-canon',
      taishoNo: `ERNEST-${rec.recordId}`,
      translatorZh: cleanText(rec.creators.join('、') || '东洋文库学术机构库 ERNEST'),
      sutraSourceZh: '东洋文库 ERNEST 开放获取学术库（WEKO3 / OAI-PMH）',
      deityZh: '梵文写本编目与悉昙/藏经研究文献',
      meritsAndSummaryZh: cleanText(
        `东洋文库 ERNEST 学术机构库（WEKO3）收录佛典/梵文写本/悉昙研究文献《${rec.titleJa}》${rec.creators.length ? `（著者：${rec.creators.join('、')}）` : ''}${safePdfUrl ? '，附官方开放 PDF 链接' : ''}。`
      ),
      recitationTipsZh: '本条目为学术编目与开放论文档案，无拟构梵文诵持行。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db24_jp_iiif_manuscripts',
        databaseBadgeZh: 'DB24 · 东洋文库 ERNEST 机构库',
        cbetaOnlineUrl: rec.recordUrl,
        gretilRawUrl: safePdfUrl,
        editionCitation: `Toyo Bunko ERNEST WEKO3 record #${rec.recordId}${rec.oaiId ? ` (${rec.oaiId})` : ''}`,
        manuscriptNotesZh: cleanText(
          [rec.oaiId ? `OAI-PMH: ${rec.oaiId}` : '', rec.citation || '', safePdfUrl ? `PDF: ${safePdfUrl}` : '']
            .filter(Boolean)
            .join('；')
        ),
        rawSnippet: cleanText(
          `${rec.titleJa}${rec.titleEn ? `\n${rec.titleEn}` : ''}\nCreators: ${rec.creators.join(', ')}\nURL: ${rec.recordUrl}${safePdfUrl ? `\nPDF: ${safePdfUrl}` : ''}`
        ),
      },
      verses: [],
    });
  }

  // 7. F11c: Ryukoku Univ DA (Otani Collection — STRICTLY 5 link-only portal entries)
  for (const rec of DB24_JP_IIIF_MANUSCRIPTS_CORPUS.ryukokuLinkOnlyRecords) {
    entries.push({
      id: `db24-${rec.id}`,
      titleZh: cleanText(rec.titleZh),
      titleSanskritIast: '',
      titleEnglish: cleanText(`${rec.titleEn} (${rec.verifiedHitCount} verified hits)`),
      categoryId: 'global-12db-canon',
      taishoNo: `RYUKOKU-${rec.id.toUpperCase()}`,
      translatorZh: '龙谷大学大宫图书馆（大谷探险队藏品）',
      sutraSourceZh: '龙谷大学贵重资料画像数据库（严格外链模式）',
      deityZh: `大谷藏品・${rec.keyword}主题外链`,
      meritsAndSummaryZh: cleanText(
        `${rec.titleZh}：实测检索词「${rec.keyword}」命中 ${rec.verifiedHitCount} 件珍贵写本/古籍（探测日期：${rec.probeDateUtc}）。${rec.restrictionSummaryZh}`
      ),
      recitationTipsZh:
        '本条目依据龙谷大学 /support2.html 二次利用许可政策采用纯外链入口，请直达官方门户检索查阅。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db24_jp_iiif_manuscripts',
        databaseBadgeZh: 'DB24 · 龙谷大学大谷藏品（外链）',
        cbetaOnlineUrl: rec.portalUrl,
        editionCitation: `Ryukoku Univ. DA Link-Only Portal ("${rec.keyword}": ${rec.verifiedHitCount} hits, ${rec.probeDateUtc})`,
        manuscriptNotesZh: cleanText(
          `佛典分类入口：${rec.categoryUrl}；授权条款：${rec.licensePolicyUrl}；${rec.restrictionSummaryEn}`
        ),
        rawSnippet: cleanText(
          `Portal: ${rec.portalUrl}\nCategory: ${rec.categoryUrl}\nLicense Policy: ${rec.licensePolicyUrl}\nKeyword: ${rec.keyword} (${rec.verifiedHitCount} live POST hits on ${rec.probeDateUtc})`
        ),
      },
      verses: [],
    });
  }

  return entries;
}

// ============================================================================
// DB25 Adapter (`db25_koryo_tripitaka`) — Verbatim Classical Chinese Woodblock
// ============================================================================

function createChineseOnlyKoryoVerse(params: {
  id: string;
  index: number;
  classicalTranslitZh: string;
  tangNoteZh: string;
  meaningZh: string;
  meaningEn: string;
}): DharaniVerse {
  return {
    id: params.id,
    index: params.index,
    iast: '', // ZERO fabricated Sanskrit!
    classicalTranslitZh: params.classicalTranslitZh,
    modernPhoneticZh: '',
    meaningZh: params.meaningZh,
    meaningEn: params.meaningEn,
    tangNoteZh: params.tangNoteZh,
    words: [], // ZERO fabricated Sanskrit word glosses!
    fieldSources: {
      classicalTranslitZh: 'db-original',
      iast: 'derived-reference',
      siddham: 'derived-reference',
      devanagari: 'derived-reference',
      modernPhoneticZh: 'derived-reference',
      ipa: 'derived-reference',
      prosody: 'derived-reference',
      meaningZh: 'derived-reference',
      meaningEn: 'derived-reference',
      words: 'derived-reference',
    },
  };
}

function buildDb25Entries(): DharaniEntry[] {
  const entries: DharaniEntry[] = [];

  for (const rec of DB25_KORYO_TRIPITAKA_CORPUS.records) {
    const cleanTitleZh = cleanText(rec.titleZh);
    const primaryTaisho = rec.taishoIds[0] || '';
    const concList = [...rec.taishoIds, ...rec.tohokuIds, ...rec.nanjioIds];

    const verses: DharaniVerse[] = [];
    rec.mantras.forEach((m) => {
      const cleanedZh = cleanClassicalChineseVerseText(m.classicalChinese);
      if (cleanedZh.length < 4) return;
      const vIdx = verses.length + 1;

      const noteParts = [
        `高丽再雕藏 ${rec.kId} 第${m.fascicle}卷（${m.dataId} / ${m.paranum || '原刻段落'}）`,
        rec.woodblockRange ? `海印寺木刻经板：${rec.woodblockRange}` : '',
        m.wonjuNotes.length > 0 ? `原刻夹注（원주）：${cleanText(m.wonjuNotes.join('、'))}` : '',
        m.hangulReading ? `高丽藏韩文音读（Hangul）：${cleanText(m.hangulReading)}` : '',
      ].filter(Boolean);

      verses.push(
        createChineseOnlyKoryoVerse({
          id: `db25-${rec.kId}-v${vIdx}`,
          index: vIdx,
          classicalTranslitZh: cleanedZh,
          tangNoteZh: cleanText(noteParts.join(' ｜ ')),
          meaningZh: cleanText(
            `高丽大藏经再雕本《${cleanTitleZh}》（${rec.kId}，第${m.fascicle}卷）所载古汉语音译陀罗尼真言，依海印寺木刻原典古汉音诵持，存原刻夹注音韵。`
          ),
          meaningEn: cleanText(
            `Classical Chinese phonetic dhāraṇī witness preserved in Tripitaka Koreana ${rec.kId} fascicle ${m.fascicle} (${rec.sanskritTitle || cleanTitleZh}); authentic woodblock CJK transliteration without fabricated Sanskrit.`
          ),
        })
      );
    });

    const rawSnippet = cleanText(
      [
        `【高丽大藏经再雕本】${rec.kId} · ${cleanTitleZh}（韩题：${rec.titleKo}）`,
        rec.sanskritTitle ? `Lancaster 梵题参考：${rec.sanskritTitle}` : '',
        concList.length > 0 ? `多藏对勘：${concList.join(' · ')}` : '',
        rec.woodblockRange ? `海印寺经板号：${rec.woodblockRange}（共 ${rec.fasciclesFetched}/${rec.fascicleCount} 卷）` : '',
        verses.length > 0
          ? `已提取古汉音译陀罗尼真言 ${verses.length} 段（保留原刻双行夹注与隔离韩文读音）`
          : rec.excerptZh
            ? `原典开卷摘录：${rec.excerptZh}`
            : '',
      ]
        .filter(Boolean)
        .join('\n')
    );

    entries.push({
      id: `db25-${rec.kId}`,
      titleZh: `${cleanTitleZh}（高丽大藏经 ${rec.kId}）`,
      titleSanskritIast: cleanText(rec.sanskritTitle || ''),
      titleEnglish: cleanText(
        `${rec.sanskritTitle || cleanTitleZh} — Tripitaka Koreana ${rec.kId}${primaryTaisho ? ` (${primaryTaisho})` : ''}`
      ),
      categoryId: 'global-12db-canon',
      taishoNo: primaryTaisho || rec.kId,
      translatorZh: cleanText(rec.translatorZh),
      sutraSourceZh: cleanText(
        `高丽大藏经再雕本（东国大学 KABC ${rec.kId} · ${rec.fascicleCount}卷）${primaryTaisho ? ` / ${primaryTaisho}` : ''}`
      ),
      deityZh: verses.length > 0 ? '高丽大藏经木刻古汉音陀罗尼' : '高丽大藏经密教部原典',
      meritsAndSummaryZh: cleanText(
        `源自韩国东国大学佛教文化研究院 KABC 高丽大藏经再雕本（${rec.kId}，共 ${rec.fascicleCount} 卷${rec.woodblockRange ? `，经板 ${rec.woodblockRange}` : ''}），联合 Lancaster《高丽大藏经解题目录》完成 ${concList.join(' / ') || rec.kId} 跨藏对勘${verses.length > 0 ? `，实提取 ${verses.length} 段原刻古汉音陀罗尼与夹注音韵` : ''}。`
      ),
      recitationTipsZh:
        verses.length > 0
          ? '本条目保留高丽大藏经木刻原典古汉音译真言及原刻双行夹注（원주）与韩文音读参考，绝不伪造梵文拉丁转写。'
          : '本条目为高丽大藏经密教典籍原典编目与卷首见证，未提取独立真言段，绝不伪造梵文转写。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db25_koryo_tripitaka',
        databaseBadgeZh: `DB25 · 高丽大藏经 ${rec.kId}`,
        cbetaId: primaryTaisho
          ? (/^T\d{2}n\d{4}[A-Za-z]?$/.test(primaryTaisho)
              ? primaryTaisho
              : primaryTaisho === 'T1967'
                ? 'T47n1967'
                : primaryTaisho === 'T1683'
                  ? 'T32n1683'
                  : primaryTaisho === 'T1665'
                    ? 'T32n1665'
                    : primaryTaisho === 'T1658'
                      ? 'T32n1658'
                      : undefined)
          : undefined,
        cbetaOnlineUrl: rec.kabcViewUrl,
        gretilRawUrl: rec.woodblockViewerUrl,
        editionCitation: `Tripitaka Koreana (Dongguk KABC ${rec.kId}${primaryTaisho ? ` = ${primaryTaisho}` : ''}; Lancaster Catalogue ${rec.lancasterUrl})`,
        manuscriptNotesZh: cleanText(
          `经板区间：${rec.woodblockRange || '未标注'}；对勘：${concList.join(' · ') || '无'}；Lancaster 目录：${rec.lancasterUrl}；海印寺原域 kb.sutra.re.kr 已停泊（104.247.81.99），由东国大学 KABC 权威替代。`
        ),
        rawSnippet: rawSnippet.slice(0, 1400),
      },
      verses,
    });
  }

  return entries;
}

// ============================================================================
// Materialized Adapted Entries, Summaries, JSON Manifest & Proxy Hosts
// ============================================================================

export const DB23_ADAPTED_DHARANIS: DharaniEntry[] = buildDb23Entries();
export const DB24_ADAPTED_DHARANIS: DharaniEntry[] = buildDb24Entries();
export const DB25_ADAPTED_DHARANIS: DharaniEntry[] = buildDb25Entries();

export const TIER5_EASTASIA_ADAPTED_DHARANIS: DharaniEntry[] = [
  ...DB23_ADAPTED_DHARANIS,
  ...DB24_ADAPTED_DHARANIS,
  ...DB25_ADAPTED_DHARANIS,
];

const DB23_TOTAL_RECORDS =
  DB23_ALL_SAT_ZUZO_ANNOTATIONS.length +
  DB23_SAT_OMEKAS_CORPUS.items.length +
  DB23_HOBOGIRIN_CORPUS.records.length +
  DB23_INBUDS_INDEX.queries.length;

export const TIER5_EASTASIA_DATABASE_SUMMARIES: Tier5DatabaseSummaryContract[] = [
  {
    id: 'db23_sat_iconography_hbg',
    numericId: 23,
    priorityTier: 5,
    nameZh: 'DB23 · SAT 大正图像标注库・法宝义林 TEI 与 INBUDS 索引',
    nameEn: 'SAT Taishō Zuzō Iconography, Digital Hōbōgirin TEI P5 & INBUDS Index',
    institution: 'University of Tokyo SAT / Digital Hōbōgirin (EFEO-SAT) / JAIBS INBUDS',
    websiteUrl: 'https://dzkimgs.l.u-tokyo.ac.jp/SATi/images.php',
    primaryLanguage: 'multilingual',
    licenseSummary:
      'CC BY-SA 4.0 (SAT Zuzō & Digital Hōbōgirin TEI) · CC BY 4.0 (UTokyo SAT Omeka S) · Link-Only (INBUDS JAIBS)',
    dataStatus: 'live-hybrid-with-gaps',
    totalRecordsCount: DB23_TOTAL_RECORDS,
    mantraEntriesCount: DB23_ADAPTED_DHARANIS.length,
    sourceFiles: [
      ...DB23_SAT_ZUZO_PART_FILES,
      'db23_sat_omekas.json',
      'db23_hobogirin.json',
      'db23_inbuds_index.json',
    ],
    sourceCoverageManifest: [
      {
        subSource: 'SAT Taishō Zuzō IIIF DB (26 manifests, 3,776 AnnotationLists)',
        status: 'ingested',
        endpoint: 'https://dzkimgs.l.u-tokyo.ac.jp/iiif/zuzoubu/01/manifestm3.json',
        probeDateUtc: DB23_SAT_ZUZO_PARTS[0]?.probeDateUtc || '2026-12-01',
        recordCount: DB23_ALL_SAT_ZUZO_ANNOTATIONS.length,
        notes: `All ${DB23_ALL_SAT_ZUZO_VOLUMES.length} IIIF manifests (12 main vols + 14 extra plates) and all static sc:AnnotationList JSONs ingested losslessly with oa:SpecificResource xywh crop coordinates & NFKC-cleaned treatise labels (CC BY-SA 4.0).`,
      },
      {
        subSource: 'SAT Omeka S Image Server API (Sets 1535, 1539, 1600)',
        status: 'ingested',
        endpoint: 'https://dzkimgs.l.u-tokyo.ac.jp/omekas/api/items',
        probeDateUtc: DB23_SAT_OMEKAS_CORPUS.probeDateUtc,
        recordCount: DB23_SAT_OMEKAS_CORPUS.items.length,
        notes: `All ${DB23_SAT_OMEKAS_CORPUS.items.length} public Omeka S items indexed across Sets 1535 (VNPF Nôm), 1539 (UTokyo/SAT Buddhist Books incl. Huilin Yiqiejing Yinyi), 1600 (Yurenja Jiaxing Canon), and 6 portal items.`,
      },
      {
        subSource: 'Digital Hōbōgirin TEI P5 Authority DB (hobotei.xml)',
        status: 'ingested',
        endpoint: 'https://tripitaka.l.u-tokyo.ac.jp/hbgrn/hobotei.xml',
        probeDateUtc: DB23_HOBOGIRIN_CORPUS.probeDateUtc,
        recordCount: DB23_HOBOGIRIN_CORPUS.totalMasterBibls,
        notes: `All ${DB23_HOBOGIRIN_CORPUS.totalMasterBibls} master Taishō <bibl xml:id="T..."> records inside <back><listBibl> (${DB23_HOBOGIRIN_CORPUS.esotericT18T21Count} unique T18-T21 + ${DB23_HOBOGIRIN_CORPUS.dharaniCount} dhāraṇī + ${DB23_HOBOGIRIN_CORPUS.esotericCoreCount} esoteric core; 4,060 <person>-nested duplicate <bibl> cross-refs excluded) + ${DB23_HOBOGIRIN_CORPUS.totalPersonCrossRefs} TP* translator authority <person> entries (777 directly referenced across the 3,018 master <bibl> records, out of 967 total <person> nodes) with <choice><corr> resolution and cleaned sa-Latn titles (CC BY-SA 4.0).`,
      },
      {
        subSource: 'INBUDS Indian & Buddhist Studies Treatise DB (JAIBS)',
        status: 'partial-license-link-only',
        endpoint: 'https://21dzk.l.u-tokyo.ac.jp/INBUDS/search.php',
        probeDateUtc: DB23_INBUDS_INDEX.probeDateUtc,
        recordCount: DB23_INBUDS_INDEX.totalVerifiedHitsAcrossQueries,
        notes: `Strictly link-only pointer index across ${DB23_INBUDS_INDEX.queries.length} exact-diacritic queries (${DB23_INBUDS_INDEX.queries.map((q) => `${q.query}:${q.verifiedHitCount}`).join(', ')}; sum ${DB23_INBUDS_INDEX.totalVerifiedHitsAcrossQueries} hits). Zero article rows mirrored per JAIBS academic non-commercial & prior-written-notice redistribution policy.`,
      },
    ],
  },
  {
    id: 'db24_jp_iiif_manuscripts',
    numericId: 24,
    priorityTier: 5,
    nameZh: 'DB24 · 日本古写本与珍稀佛典 IIIF 联合库（国书DB・京大RMDA・东洋文库・龙谷大谷）',
    nameEn: 'Japanese IIIF Manuscript & Rare Buddhist Archives (Kokusho DB, Kyoto RMDA, Toyo Bunko & Ryukoku Otani)',
    institution: 'NIJL / Kyoto University Library / Toyo Bunko & NII DSR / Ryukoku University Library',
    websiteUrl: 'https://kokusho.nijl.ac.jp/',
    primaryLanguage: 'multilingual',
    licenseSummary:
      'Per-item open PDM 1.0 / CC BY-SA 4.0 / Kyoto free-license / Toyo Bunko Omeka S research portal; partner All-Rights-Reserved & NII DSR catalog-pointer only; Ryukoku Otani strictly link-only per /support2.html',
    dataStatus: 'live-catalog-iiif',
    totalRecordsCount: DB24_JP_IIIF_MANUSCRIPTS_CORPUS.stats.totalCatalogRecords,
    mantraEntriesCount: DB24_ADAPTED_DHARANIS.length,
    sourceFiles: ['db24_jp_iiif_manuscripts.json'],
    sourceCoverageManifest: [
      {
        subSource: 'Kokusho DB (NIJL) Union Catalogue & IIIF 2.0',
        status: 'ingested',
        endpoint: 'https://kokusho.nijl.ac.jp/api/biblioSimpleSearch',
        probeDateUtc: DB24_JP_IIIF_MANUSCRIPTS_CORPUS.generatedAtUtc.slice(0, 10),
        recordCount: DB24_JP_IIIF_MANUSCRIPTS_CORPUS.stats.kokushoUniqueBids,
        notes: `All 36 search pages across 5 keywords deduplicated to ${DB24_JP_IIIF_MANUSCRIPTS_CORPUS.stats.kokushoUniqueBids} unique bids (${DB24_JP_IIIF_MANUSCRIPTS_CORPUS.stats.kokushoImageDirectCount} direct image + ${DB24_JP_IIIF_MANUSCRIPTS_CORPUS.stats.kokushoParentImageOnlyCount} parent-imaged enriched via /api/biblioDetail/{bid} & parent IIIF manifests with per-item license regime & federated IIIF detection; /api/fulltextSearch probed and verified non-dhāraṇī Edo fiction only).`,
      },
      {
        subSource: 'Kyoto Univ Rare Materials Digital Archive (RMDA)',
        status: 'ingested',
        endpoint: 'https://rmda.kulib.kyoto-u.ac.jp/search?keys=',
        probeDateUtc: DB24_JP_IIIF_MANUSCRIPTS_CORPUS.generatedAtUtc.slice(0, 10),
        recordCount: DB24_JP_IIIF_MANUSCRIPTS_CORPUS.stats.kyotoRmdaTotalUnique,
        notes: `All ${DB24_JP_IIIF_MANUSCRIPTS_CORPUS.stats.kyotoRmdaTotalUnique} unique RB* IIIF v3 manifests (${DB24_JP_IIIF_MANUSCRIPTS_CORPUS.stats.kyotoRmdaTotalCanvases} canvases) & /en/item/ pages harvested: ${DB24_JP_IIIF_MANUSCRIPTS_CORPUS.stats.kyotoRmdaOpenFreeLicenseCount} open free-license (legacy internal IPv4 normalized) + ${DB24_JP_IIIF_MANUSCRIPTS_CORPUS.stats.kyotoRmdaRightsReservedCount} CSEAS rights-reserved pointer-only without thumbnails.`,
      },
      {
        subSource: 'Toyo Bunko NII Digital Silk Road (DSR)',
        status: 'ingested',
        endpoint: 'https://dsr.nii.ac.jp/toyobunko/search/?lang=en&size=100&q=',
        probeDateUtc: DB24_JP_IIIF_MANUSCRIPTS_CORPUS.generatedAtUtc.slice(0, 10),
        recordCount: DB24_JP_IIIF_MANUSCRIPTS_CORPUS.stats.toyoBunkoDsrUniqueVolumes,
        notes: `All ${DB24_JP_IIIF_MANUSCRIPTS_CORPUS.stats.toyoBunkoDsrUniqueVolumes} unique shelfmark/volume IIIF 2.0 catalog pointers (${DB24_JP_IIIF_MANUSCRIPTS_CORPUS.stats.toyoBunkoDsrTotalCanvases} canvases); zero OCR snippets or image mirroring per /toyobunko/license/.`,
      },
      {
        subSource: 'Toyo Bunko Omeka S (Manuscript Kanjur & Zojo-ji Taishō)',
        status: 'ingested',
        endpoint: 'https://app.toyobunko-lab.jp/api/items',
        probeDateUtc: DB24_JP_IIIF_MANUSCRIPTS_CORPUS.generatedAtUtc.slice(0, 10),
        recordCount:
          DB24_JP_IIIF_MANUSCRIPTS_CORPUS.stats.toyoBunkoKanjurCount +
          DB24_JP_IIIF_MANUSCRIPTS_CORPUS.stats.toyoBunkoTaishoCount,
        notes: `${DB24_JP_IIIF_MANUSCRIPTS_CORPUS.stats.toyoBunkoKanjurCount} Manuscript Kanjur (set 42960, IIIF v2/v3, ṁ->ṃ normalized across all fields) + ${DB24_JP_IIIF_MANUSCRIPTS_CORPUS.stats.toyoBunkoTaishoCount} Zojo-ji Hōonzō Taishō Canon (set 10) items indexed without raw o:media arrays.`,
      },
      {
        subSource: 'Toyo Bunko ERNEST Institutional Repository (WEKO3 / OAI-PMH)',
        status: 'ingested',
        endpoint: 'https://toyo-bunko.repo.nii.ac.jp/api/records/',
        probeDateUtc: DB24_JP_IIIF_MANUSCRIPTS_CORPUS.generatedAtUtc.slice(0, 10),
        recordCount: DB24_JP_IIIF_MANUSCRIPTS_CORPUS.stats.toyoBunkoRepoCount,
        notes: `OAI-PMH Identify verified (${DB24_JP_IIIF_MANUSCRIPTS_CORPUS.ernestOaiTotalRecords} total records); ${DB24_JP_IIIF_MANUSCRIPTS_CORPUS.stats.toyoBunkoRepoCount} high-precision metadata-gated Buddhist/Sanskrit/Siddhaṃ/Kanjur records incl. Kaneko-Matsunami-Saito 1979 Sanskrit MSS Catalogue (id=3188).`,
      },
      {
        subSource: 'Ryukoku Univ Digital Archive (Otani Collection)',
        status: 'partial-license-link-only',
        endpoint: 'https://da.library.ryukoku.ac.jp/search',
        probeDateUtc: DB24_JP_IIIF_MANUSCRIPTS_CORPUS.generatedAtUtc.slice(0, 10),
        recordCount: DB24_JP_IIIF_MANUSCRIPTS_CORPUS.stats.ryukokuLinkOnlyPortalCount,
        notes: `Strictly ${DB24_JP_IIIF_MANUSCRIPTS_CORPUS.stats.ryukokuLinkOnlyPortalCount} link-only portal records per /support2.html (prior written application required for secondary data/image use; zero individual item pages or IIIF manifests mirrored). Live POST counts: ${DB24_JP_IIIF_MANUSCRIPTS_CORPUS.ryukokuLinkOnlyRecords.map((r) => `${r.keyword}:${r.verifiedHitCount}`).join(', ')}.`,
      },
    ],
  },
  {
    id: 'db25_koryo_tripitaka',
    numericId: 25,
    priorityTier: 5,
    nameZh: 'DB25 · 高丽大藏经再雕本密教与陀罗尼原典库（东国大学 KABC + Lancaster）',
    nameEn: 'Tripitaka Koreana Second Edition Esoteric & Dhāraṇī Corpus (Dongguk KABC + Lancaster Catalogue)',
    institution: 'Dongguk University Academy of Buddhist Studies (KABC) / Lewis Lancaster Descriptive Catalogue',
    websiteUrl: 'https://kabc.dongguk.edu/content/list?itemId=ABC_IT',
    primaryLanguage: 'chinese',
    licenseSummary:
      'Dongguk University KABC Digital Tripitaka Koreana Scholarly Archive + Lancaster Descriptive Catalogue (ACMuller) — Verbatim Classical Chinese Woodblock Witness',
    dataStatus: 'live-ingested',
    totalRecordsCount: DB25_KORYO_TRIPITAKA_CORPUS.records.length,
    mantraEntriesCount: DB25_ADAPTED_DHARANIS.length,
    sourceFiles: ['db25_koryo_tripitaka.json'],
    sourceCoverageManifest: [
      {
        subSource: 'Haeinsa RITK Tripitaka Koreana Portal (kb.sutra.re.kr)',
        status: 'replaced-by-mirror',
        endpoint: 'https://kb.sutra.re.kr/',
        probeDateUtc: DB25_KORYO_TRIPITAKA_CORPUS.haeinsaRitkProbe.probeDateUtc,
        recordCount: 0,
        notes: DB25_KORYO_TRIPITAKA_CORPUS.haeinsaRitkProbe.notes,
      },
      {
        subSource: 'Dongguk Univ. KABC Digital Tripitaka Koreana (ABC_IT)',
        status: 'ingested',
        endpoint: 'https://kabc.dongguk.edu/content/list?itemId=ABC_IT',
        probeDateUtc: DB25_KORYO_TRIPITAKA_CORPUS.probeDateUtc,
        recordCount: DB25_KORYO_TRIPITAKA_CORPUS.records.length,
        notes: `Enumerated all ${DB25_KORYO_TRIPITAKA_CORPUS.stats.totalKabcCanonScriptures} K-scriptures + ${DB25_KORYO_TRIPITAKA_CORPUS.stats.esotericSubjectNodesCount} esoteric subject taxonomy nodes; fetched ${DB25_KORYO_TRIPITAKA_CORPUS.stats.totalFasciclesFetched} multi-fascicle HTML pages across ${DB25_KORYO_TRIPITAKA_CORPUS.records.length} esoteric K-scriptures, yielding ${DB25_KORYO_TRIPITAKA_CORPUS.stats.totalMantraWitnesses} verbatim woodblock dhāraṇīs (${DB25_KORYO_TRIPITAKA_CORPUS.stats.scripturesWithExtractedMantras} scriptures) + ${DB25_KORYO_TRIPITAKA_CORPUS.stats.totalHangulReadings} isolated Hangul readings with 원주/PUA/compat/IDS cleaned.`,
      },
      {
        subSource: 'Lancaster Descriptive Catalogue of the Korean Buddhist Canon',
        status: 'ingested',
        endpoint: 'http://www.acmuller.net/descriptive_catalogue/indexes/',
        probeDateUtc: DB25_KORYO_TRIPITAKA_CORPUS.probeDateUtc,
        recordCount: DB25_KORYO_TRIPITAKA_CORPUS.stats.lancasterTaishoMapped,
        notes: `All 4 static concordance indices (Taishō, Tohoku, Nanjō, Sanskrit titles) mapped across K0001-K1514: ${DB25_KORYO_TRIPITAKA_CORPUS.stats.lancasterTaishoMapped} Taishō, ${DB25_KORYO_TRIPITAKA_CORPUS.stats.lancasterTohokuMapped} Tohoku, and ${DB25_KORYO_TRIPITAKA_CORPUS.stats.lancasterSanskritMapped} cleaned Sanskrit metadata titles linked to DB25 records.`,
      },
    ],
  },
];

export const TIER5_EASTASIA_JSON_MANIFEST: Array<{ jsonPath: string; contentKeys: string[] }> = [
  ...DB23_SAT_ZUZO_PART_FILES.map((fileName) => ({
    jsonPath: `public/data/tier5/${fileName}`,
    contentKeys: ['volumes', 'treatises', 'annotations'],
  })),
  {
    jsonPath: 'public/data/tier5/db23_sat_omekas.json',
    contentKeys: ['items'],
  },
  {
    jsonPath: 'public/data/tier5/db23_hobogirin.json',
    contentKeys: ['records'],
  },
  {
    jsonPath: 'public/data/tier5/db23_inbuds_index.json',
    contentKeys: ['queries'],
  },
  {
    jsonPath: 'public/data/tier5/db24_jp_iiif_manuscripts.json',
    contentKeys: [
      'kokushoRecords',
      'kyotoRmdaRecords',
      'toyoBunkoDsrRecords',
      'toyoBunkoKanjurRecords',
      'toyoBunkoTaishoRecords',
      'toyoBunkoRepoRecords',
      'ryukokuLinkOnlyRecords',
    ],
  },
  {
    jsonPath: 'public/data/tier5/db25_koryo_tripitaka.json',
    contentKeys: ['records'],
  },
];

export const TIER5_EASTASIA_PROXY_HOSTS: string[] = [
  'dzkimgs.l.u-tokyo.ac.jp',
  'imgsrv.dhii.jp',
  '21dzk.l.u-tokyo.ac.jp',
  'tripitaka.l.u-tokyo.ac.jp',
  'asvin.dhii.jp',
  'iiif.dl.itc.u-tokyo.ac.jp',
  'da.dl.itc.u-tokyo.ac.jp',
  'kokusho.nijl.ac.jp',
  'www.dl.ndl.go.jp',
  'dl.ndl.go.jp',
  'rmda.kulib.kyoto-u.ac.jp',
  'dsr.nii.ac.jp',
  'app.toyobunko-lab.jp',
  'toyo-bunko.repo.nii.ac.jp',
  'da.library.ryukoku.ac.jp',
  'kabc.dongguk.edu',
  'www.acmuller.net',
];
