/**
 * scripts/lib/tier5-eastasia-db23.mjs
 *
 * DB23 (`db23_sat_iconography_hbg`) Live Fetcher & Lossless Compiler:
 *  - F7A: SAT Taishō Zuzō IIIF DB (all 26 manifests, 13,314 canvases, 3,776 AnnotationLists, CC BY-SA 4.0)
 *  - F7B: SAT Omeka S Image Server REST API (all 1,970 public items across sets 1535, 1539, 1600 + 6 portal items)
 *  - F8:  Digital Hōbōgirin TEI P5 Authority DB (hobotei.xml — all 3,018 master <bibl xml:id="T..."> + 915 TP* translator authority <person> entries (777 directly referenced across the 3,018 master <bibl> records, out of 967 total <person> nodes), CC BY-SA 4.0)
 *  - F9:  INBUDS Indian & Buddhist Studies Treatise DB (JAIBS link-only pointer index across 6 exact-diacritic queries; ZERO article rows)
 */

import path from 'node:path';
import {
  SPLIT_THRESHOLD_BYTES,
  decodeHtmlEntities,
  fetchCachedJson,
  fetchCachedText,
  getProbeDateUtc,
  runPool,
  sleep,
  splitItemsByByteBudget,
  stripHtmlClean,
  stripPuaAndCompat,
  taishoNumberToCbetaId,
  writeCheckedJson,
  writeCheckedTsModule,
} from './tier5-eastasia-utils.mjs';

export const SAT_ZUZO_VOLS = [
  '01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12',
  '01b01', '01b02', '01b03', '01b04', '01b05', '01b06',
  '01b09', '01b10', '01b11', '01b12', '01b13', '01b14',
  '12b01', '12b02',
];

const SAT_ZUZO_PART1_VOLS = new Set([
  '01', '02', '03', '04', '05',
  '01b01', '01b02', '01b03', '01b04', '01b05', '01b06',
  '01b09', '01b10', '01b11', '01b12', '01b13', '01b14',
]);

// ============================================================================
// F7A: SAT Taishō Zuzō IIIF DB
// ============================================================================

export function extractXywh(onField) {
  if (!onField) return '';
  if (typeof onField === 'string') {
    const m = onField.match(/#?xywh=([0-9.,-]+)/);
    return m ? m[1] : '';
  }
  if (Array.isArray(onField)) {
    for (const entry of onField) {
      const found = extractXywh(entry);
      if (found) return found;
    }
    return '';
  }
  if (typeof onField === 'object') {
    const sel = onField.selector;
    const rawVal =
      sel?.default?.value ||
      sel?.value ||
      (Array.isArray(sel) ? sel[0]?.value : '') ||
      onField.full ||
      onField['@id'] ||
      '';
    const m = String(rawVal).match(/xywh=([0-9.,-]+)/);
    return m ? m[1] : '';
  }
  return '';
}

export function parseSatZuzoChars(rawChars) {
  const clean = stripPuaAndCompat(decodeHtmlEntities(String(rawChars || '')));
  const mTitle = clean.match(/<b>([\s\S]*?)<\/b>/i);
  const mCat = clean.match(/<div>\s*[（(]([^）)]+)[）)]\s*<\/div>/i);
  const name = stripHtmlClean(mTitle ? mTitle[1] : '')
    .replace(/\u3000+/g, ' ')
    .trim();
  const category = stripHtmlClean(mCat ? mCat[1] : '').trim();

  let rest = clean
    .replace(/<b>[\s\S]*?<\/b>/gi, ' ')
    .replace(/<div>[\s\S]*?<\/div>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\u00a0/g, ' ')
    .trim();

  let annotator = '';
  const mBy = rest.match(/タグ付け担当\s*[:：]\s*(.+)$/);
  if (mBy) {
    annotator = stripPuaAndCompat(mBy[1]).replace(/\s+/g, ' ').trim();
    rest = rest.slice(0, mBy.index).trim();
  }

  rest = rest
    .replace(/(?:髪部|目の数|面相|額|持物|臂数|坐法|装身具|台座|光背|眷属|顔の向き)\s*[:：]\s*null\b/g, ' ')
    .replace(/\s*,\s*(?=(?:髪部|目の数|面相|額|持物|臂数|坐法|装身具|台座|光背|眷属|顔の向き)\s*[:：]|$)/g, ' ')
    .replace(/\s*,\s*/g, ', ')
    .replace(/\s+/g, ' ')
    .replace(/^,\s*|,\s*$/g, '')
    .trim();

  // Fallback if there was no <b> tag: keep cleaned text as name ONLY when category is also absent;
  // otherwise preserve all iconographic attributes in finalAttrs even when <b></b> is empty!
  const usedRestAsName = !name && Boolean(rest && !category);
  const finalName = name || (usedRestAsName ? rest.slice(0, 120) : '');
  const finalAttrs = usedRestAsName ? '' : rest;

  return {
    name: stripPuaAndCompat(finalName),
    category: stripPuaAndCompat(category),
    attrs: stripPuaAndCompat(finalAttrs),
    annotator,
  };
}

function getLabelText(label) {
  if (!label) return '';
  if (typeof label === 'string') return stripPuaAndCompat(decodeHtmlEntities(label)).trim();
  if (Array.isArray(label)) {
    const ja = label.find((x) => x && x['@language'] === 'ja');
    return getLabelText(ja ? ja['@value'] : label[0]);
  }
  if (typeof label === 'object') {
    if (typeof label['@value'] === 'string') return getLabelText(label['@value']);
    const first = label.ja?.[0] || label.en?.[0] || Object.values(label)[0];
    return getLabelText(Array.isArray(first) ? first[0] : first);
  }
  return '';
}

const SAT_ZUZO_TS_TYPES = `export interface SatZuzoVolumeMeta {
  id: string;
  vol: string;
  label: string;
  manifestUrl: string;
  viewerUrl: string;
  totalCanvases: number;
  annotatedCanvases: number;
  annotationCount: number;
  license: string;
}

export interface SatZuzoTreatiseMeta {
  id: string;
  vol: string;
  label: string;
  canvasCount: number;
  annotatedCanvases: number;
  annotationCount: number;
  firstPage: string;
}

export interface SatZuzoAnnotationCompact {
  id: string;
  v: string;
  p: string;
  t: string;
  b: string;
  n: string;
  c: string;
  a: string;
  by?: string;
}

export interface Db23SatZuzoPartFile {
  part: number;
  totalParts: number;
  source: string;
  imageServiceBase: string;
  probeDateUtc: string;
  volumes: SatZuzoVolumeMeta[];
  treatises: SatZuzoTreatiseMeta[];
  annotations: SatZuzoAnnotationCompact[];
}`;

async function fetchSatZuzo() {
  console.log('[DB23/F7A] Fetching all 26 SAT Taishō Zuzō IIIF manifests (concurrency <= 4)...');
  const probeDateUtc = getProbeDateUtc();

  const manifests = await runPool(
    SAT_ZUZO_VOLS,
    4,
    async (vol) => {
      const url = `https://dzkimgs.l.u-tokyo.ac.jp/iiif/zuzoubu/${vol}/manifestm3.json`;
      const { data } = await fetchCachedJson(`db23/zuzo/manifests/${vol}.json`, url, {
        retries: 4,
        timeoutMs: 30000,
      });
      return { vol, url, data };
    },
    100
  );

  const volumeMetaMap = new Map();
  const treatiseMetaMap = new Map();
  const volumeTreatisesMap = new Map();
  const annListTasks = [];
  let totalCanvasesAll = 0;
  let serviceMismatches = 0;

  for (const { vol, url, data } of manifests) {
    const canvases = data?.sequences?.[0]?.canvases || [];
    totalCanvasesAll += canvases.length;

    const canvasToTreatise = new Map();
    const treatisesForVol = [];
    const structures = Array.isArray(data?.structures) ? data.structures : [];

    structures.forEach((st, idx) => {
      const stCanvases = Array.isArray(st?.canvases) ? st.canvases : [];
      if (stCanvases.length === 0) return;
      const tId = `zuzo-${vol}-r${idx + 1}`;
      const firstCanvasUri = typeof stCanvases[0] === 'string' ? stCanvases[0] : stCanvases[0]?.['@id'] || '';
      const firstSlug = firstCanvasUri.split('/').pop() || '';
      const meta = {
        id: tId,
        vol,
        label: getLabelText(st.label) || `大正図像部 巻${vol} 第${idx + 1}部`,
        canvasCount: stCanvases.length,
        annotatedCanvases: 0,
        annotationCount: 0,
        firstPage: firstSlug.replace(/^p/, ''),
      };
      treatiseMetaMap.set(tId, meta);
      treatisesForVol.push(meta);
      for (const c of stCanvases) {
        const cUri = typeof c === 'string' ? c : c?.['@id'] || '';
        if (cUri && !canvasToTreatise.has(cUri)) {
          canvasToTreatise.set(cUri, tId);
        }
      }
    });

    volumeTreatisesMap.set(vol, treatisesForVol);

    let volAnnotatedCanvases = 0;
    for (const canvas of canvases) {
      const canvasUri = canvas?.['@id'] || '';
      const canvasSlug = canvasUri.split('/').pop() || '';
      const pageStem = canvasSlug.replace(/^p/, '');

      const svcId = canvas?.images?.[0]?.resource?.service?.['@id'] || '';
      const expectedSvc = `https://dzkimgs.l.u-tokyo.ac.jp/iiifimgs/zuzoubu/${vol}/${pageStem}.tif`;
      if (svcId && svcId !== expectedSvc) {
        serviceMismatches++;
      }

      const otherContent = Array.isArray(canvas?.otherContent) ? canvas.otherContent : [];
      if (otherContent.length === 0) continue;

      volAnnotatedCanvases++;
      let tId = canvasToTreatise.get(canvasUri);
      if (!tId) {
        tId = `zuzo-${vol}-r0`;
        if (!treatiseMetaMap.has(tId)) {
          const fallbackMeta = {
            id: tId,
            vol,
            label: getLabelText(data.label) || `大正図像部 巻${vol}`,
            canvasCount: canvases.length,
            annotatedCanvases: 0,
            annotationCount: 0,
            firstPage: pageStem,
          };
          treatiseMetaMap.set(tId, fallbackMeta);
          treatisesForVol.push(fallbackMeta);
        }
      }
      const tMeta = treatiseMetaMap.get(tId);
      if (tMeta) tMeta.annotatedCanvases++;

      for (const oc of otherContent) {
        const listUrl = typeof oc === 'string' ? oc : oc?.['@id'] || '';
        if (!listUrl) continue;
        annListTasks.push({
          vol,
          pageStem,
          canvasUri,
          treatiseId: tId,
          listUrl,
        });
      }
    }

    volumeMetaMap.set(vol, {
      id: `zuzo-vol-${vol}`,
      vol,
      label: getLabelText(data.label) || `大正新脩大藏經図像部 巻${vol}`,
      manifestUrl: url,
      viewerUrl: `https://dzkimgs.l.u-tokyo.ac.jp/SATi/images.php?vol=${vol}`,
      totalCanvases: canvases.length,
      annotatedCanvases: volAnnotatedCanvases,
      annotationCount: 0,
      license: typeof data?.license === 'string' ? data.license : 'http://creativecommons.org/licenses/by-sa/4.0/',
    });
  }

  console.log(
    `[DB23/F7A] 26 manifests loaded: ${totalCanvasesAll} canvases, ${annListTasks.length} AnnotationLists, ${treatiseMetaMap.size} treatise ranges (serviceMismatches=${serviceMismatches}). Fetching AnnotationLists (concurrency=5)...`
  );

  let completedLists = 0;
  let cacheHits = 0;
  const annListsData = await runPool(
    annListTasks,
    5,
    async (task) => {
      const listFile = path.basename(new URL(task.listUrl).pathname) || `${task.pageStem}.json`;
      const cacheRel = `db23/zuzo/annlists/${task.vol}__${listFile}`;
      const { data, fromCache } = await fetchCachedJson(cacheRel, task.listUrl, {
        retries: 4,
        timeoutMs: 25000,
      });
      if (fromCache) cacheHits++;
      else await sleep(30);
      completedLists++;
      if (completedLists % 400 === 0 || completedLists === annListTasks.length) {
        console.log(
          `[DB23/F7A] AnnotationLists progress: ${completedLists}/${annListTasks.length} (cacheHits=${cacheHits})`
        );
      }
      return { task, data };
    },
    0
  );

  const seenAnnIds = new Set();
  const annotationsByVol = new Map(SAT_ZUZO_VOLS.map((v) => [v, []]));
  let totalAnnotations = 0;

  for (const { task, data } of annListsData) {
    const resources = Array.isArray(data?.resources) ? data.resources : [];
    const volList = annotationsByVol.get(task.vol);
    const volMeta = volumeMetaMap.get(task.vol);
    const tMeta = treatiseMetaMap.get(task.treatiseId);

    resources.forEach((ann, rIdx) => {
      const rawId = String(ann?.['@id'] || '');
      const tailMatch = rawId.match(/\/([^/]+)$/);
      const tail = tailMatch ? tailMatch[1].replace(/[^A-Za-z0-9_-]/g, '') : String(rIdx + 1);
      let annId = `${task.vol}_${task.pageStem}_${tail}`;
      if (seenAnnIds.has(annId)) {
        let dup = 2;
        while (seenAnnIds.has(`${annId}_${dup}`)) dup++;
        annId = `${annId}_${dup}`;
      }
      seenAnnIds.add(annId);

      const b = extractXywh(ann?.on);
      const resObj = Array.isArray(ann?.resource) ? ann.resource[0] : ann?.resource;
      const rawChars = resObj?.chars || resObj?.value || '';
      const parsed = parseSatZuzoChars(rawChars);

      const compact = {
        id: annId,
        v: task.vol,
        p: task.pageStem,
        t: task.treatiseId,
        b,
        n: parsed.name,
        c: parsed.category,
        a: parsed.attrs,
      };
      if (parsed.annotator) {
        compact.by = parsed.annotator;
      }

      volList.push(compact);
      if (volMeta) volMeta.annotationCount++;
      if (tMeta) tMeta.annotationCount++;
      totalAnnotations++;
    });
  }

  // Split SAT Zuzō into ~2.2 MiB bounded parts (well below 15 MiB split & 18 MiB hard cap, and fast for Vite/Vitest SSR)
  const ZUZO_PART_BUDGET_BYTES = Math.min(SPLIT_THRESHOLD_BYTES, 2.2 * 1024 * 1024);
  const initialGroups = [
    SAT_ZUZO_VOLS.filter((v) => SAT_ZUZO_PART1_VOLS.has(v)),
    SAT_ZUZO_VOLS.filter((v) => !SAT_ZUZO_PART1_VOLS.has(v)),
  ];

  const finalPartsPayload = [];
  for (const volGroup of initialGroups) {
    const groupVolumes = volGroup.map((v) => volumeMetaMap.get(v));
    const groupTreatises = volGroup.flatMap((v) => volumeTreatisesMap.get(v) || []);
    const groupAnnotations = volGroup.flatMap((v) => annotationsByVol.get(v) || []);

    const metaOverhead = Buffer.byteLength(
      JSON.stringify({ volumes: groupVolumes, treatises: groupTreatises }),
      'utf8'
    ) + 32 * 1024;
    const chunks = splitItemsByByteBudget(groupAnnotations, ZUZO_PART_BUDGET_BYTES, metaOverhead);

    chunks.forEach((annChunk, cIdx) => {
      finalPartsPayload.push({
        volumes: cIdx === 0 ? groupVolumes : [],
        treatises: cIdx === 0 ? groupTreatises : [],
        annotations: annChunk,
      });
    });
  }

  const emittedParts = [];
  const totalParts = finalPartsPayload.length;
  for (let i = 0; i < totalParts; i++) {
    const partNo = i + 1;
    const payload = {
      part: partNo,
      totalParts,
      source: 'SAT Taishō Zuzō IIIF DB (CC BY-SA 4.0)',
      imageServiceBase: 'https://dzkimgs.l.u-tokyo.ac.jp/iiifimgs/zuzoubu',
      probeDateUtc,
      volumes: finalPartsPayload[i].volumes,
      treatises: finalPartsPayload[i].treatises,
      annotations: finalPartsPayload[i].annotations,
    };

    const jsonFileName = `db23_sat_zuzo_p${partNo}.json`;
    const jsonRes = writeCheckedJson(jsonFileName, payload);

    const tsFileName = `tier5EastAsiaDb23ZuzoP${partNo}.ts`;
    const exportName = `DB23_SAT_ZUZO_P${partNo}`;
    const tsRes = writeCheckedTsModule({
      fileName: tsFileName,
      headerComment: `// Lossless TypeScript projection of public/data/tier5/${jsonFileName} (Part ${partNo}/${totalParts})`,
      typeDefinitions: SAT_ZUZO_TS_TYPES,
      exportName,
      typeName: 'Db23SatZuzoPartFile',
      data: jsonRes.sanitized,
    });

    console.log(
      `[DB23/F7A] Emitted ${jsonFileName} (${(jsonRes.bytes / 1048576).toFixed(2)} MiB) & ${tsFileName} (${(tsRes.bytes / 1048576).toFixed(2)} MiB) — ${payload.annotations.length} annotations`
    );

    emittedParts.push({
      part: partNo,
      jsonFileName,
      jsonRelPath: jsonRes.relPath,
      jsonBytes: jsonRes.bytes,
      tsFileName,
      tsRelPath: tsRes.relPath,
      tsBytes: tsRes.bytes,
      exportName,
      annotationCount: payload.annotations.length,
    });
  }

  return {
    totalManifests: SAT_ZUZO_VOLS.length,
    totalCanvases: totalCanvasesAll,
    totalAnnotationLists: annListTasks.length,
    totalTreatises: treatiseMetaMap.size,
    totalAnnotations,
    emittedParts,
  };
}

// ============================================================================
// F7B: SAT Omeka S REST API
// ============================================================================

function omekaVal(item, prop) {
  const arr = item?.[prop];
  if (!Array.isArray(arr) || arr.length === 0) return '';
  return arr
    .map((x) => stripPuaAndCompat(decodeHtmlEntities(String(x?.['@value'] || x?.['@id'] || x?.display_title || ''))).trim())
    .filter(Boolean)
    .join(' / ');
}

function omekaFindUrl(item, props, regex) {
  for (const prop of props) {
    const arr = item?.[prop];
    if (!Array.isArray(arr)) continue;
    for (const entry of arr) {
      const candidate = String(entry?.['@id'] || entry?.['@value'] || '').trim();
      if (candidate && regex.test(candidate)) return candidate;
    }
  }
  return '';
}

const SAT_OMEKAS_TS_TYPES = `export interface SatOmekaItemSetMeta {
  id: number;
  title: string;
  count: number;
}

export interface SatOmekaItemCompact {
  id: string;
  omekaId: number;
  itemSetId: number | null;
  collectionName: string;
  title: string;
  altTitle?: string;
  creator?: string;
  partOf?: string;
  manifestUrl?: string;
  viewerUrl?: string;
  license?: string;
  isBuddhistCore: boolean;
}

export interface Db23SatOmekaFile {
  source: string;
  endpoint: string;
  probeDateUtc: string;
  totalResults: number;
  itemSets: SatOmekaItemSetMeta[];
  items: SatOmekaItemCompact[];
}`;

async function fetchSatOmekas() {
  console.log('[DB23/F7B] Fetching SAT Omeka S item_sets & paginating all public items...');
  const probeDateUtc = getProbeDateUtc();

  const { data: rawSets } = await fetchCachedJson(
    'db23/omekas/item_sets.json',
    'https://dzkimgs.l.u-tokyo.ac.jp/omekas/api/item_sets',
    { retries: 4, timeoutMs: 25000 }
  );

  const setTitleById = new Map();
  const setCountById = new Map();
  for (const s of Array.isArray(rawSets) ? rawSets : []) {
    const id = Number(s?.['o:id']);
    if (!Number.isFinite(id)) continue;
    setTitleById.set(id, stripPuaAndCompat(decodeHtmlEntities(String(s?.['o:title'] || `Item Set ${id}`))).trim());
    setCountById.set(id, 0);
  }

  // Page 1 to get exact Omeka-S-Total-Results header
  const firstPage = await fetchCachedJson(
    'db23/omekas/items_p1.json',
    'https://dzkimgs.l.u-tokyo.ac.jp/omekas/api/items?per_page=100&page=1',
    { retries: 4, timeoutMs: 25000, saveHeaders: true }
  );

  const totalHeader = Number(firstPage.headers?.['omeka-s-total-results'] || 0);
  const perPage = 100;
  const totalPages = totalHeader > 0 ? Math.ceil(totalHeader / perPage) : 20;
  const rawItems = [...(Array.isArray(firstPage.data) ? firstPage.data : [])];

  const remainingPages = [];
  for (let p = 2; p <= totalPages; p++) remainingPages.push(p);

  const pageResults = await runPool(
    remainingPages,
    4,
    async (page) => {
      const url = `https://dzkimgs.l.u-tokyo.ac.jp/omekas/api/items?per_page=${perPage}&page=${page}`;
      const { data } = await fetchCachedJson(`db23/omekas/items_p${page}.json`, url, {
        retries: 4,
        timeoutMs: 25000,
      });
      return Array.isArray(data) ? data : [];
    },
    60
  );

  for (const batch of pageResults) {
    rawItems.push(...batch);
  }

  const BUDDHIST_RE = /佛|仏|經|経|陀羅尼|真言|眞言|悉曇|密教|密敎|禪|禅|般若|菩薩|如來|如来|觀音|観音|曼荼羅|曼陀羅|大藏|大蔵|法華|金剛|音義|儀軌|種子|呪|咒/;
  const seenIds = new Set();
  const items = [];

  for (const raw of rawItems) {
    const omekaId = Number(raw?.['o:id']);
    if (!Number.isFinite(omekaId) || seenIds.has(omekaId)) continue;
    seenIds.add(omekaId);

    const itemSetId = Array.isArray(raw?.['o:item_set']) && raw['o:item_set'][0]?.['o:id'] != null
      ? Number(raw['o:item_set'][0]['o:id'])
      : null;
    if (itemSetId !== null) {
      setCountById.set(itemSetId, (setCountById.get(itemSetId) || 0) + 1);
    }

    const collectionName =
      itemSetId !== null
        ? setTitleById.get(itemSetId) || `SAT Omeka S Set ${itemSetId}`
        : 'SAT Omeka S Portal / Uncategorized';
    const title = stripPuaAndCompat(decodeHtmlEntities(String(raw?.['o:title'] || omekaVal(raw, 'dcterms:title') || `Omeka Item ${omekaId}`))).trim();
    const altTitle = omekaVal(raw, 'dcterms:alternative') || undefined;
    const creator = omekaVal(raw, 'dcterms:creator') || undefined;
    const partOf = omekaVal(raw, 'dcterms:isPartOf') || undefined;
    const manifestUrl =
      omekaFindUrl(raw, ['dcterms:hasFormat', 'sc:hasManifest', 'bibo:uri', 'dcterms:identifier'], /manifest/i) ||
      undefined;
    const viewerUrl =
      omekaFindUrl(raw, ['bibo:uri', 'dcterms:identifier', 'dcterms:relation'], /^https?:\/\/(?!.*manifest)/i) ||
      `https://dzkimgs.l.u-tokyo.ac.jp/omekas/api/items/${omekaId}`;
    const license = omekaVal(raw, 'dcterms:license') || omekaVal(raw, 'dcterms:rights') || undefined;
    const isBuddhistCore =
      itemSetId === 1539 ||
      itemSetId === 1600 ||
      omekaId === 1 ||
      BUDDHIST_RE.test(`${title} ${altTitle || ''} ${partOf || ''}`);

    const rec = {
      id: `omeka-${omekaId}`,
      omekaId,
      itemSetId,
      collectionName,
      title,
      isBuddhistCore,
    };
    if (altTitle) rec.altTitle = altTitle;
    if (creator) rec.creator = creator;
    if (partOf) rec.partOf = partOf;
    if (manifestUrl) rec.manifestUrl = manifestUrl;
    if (viewerUrl) rec.viewerUrl = viewerUrl;
    if (license) rec.license = license;
    items.push(rec);
  }

  items.sort((a, b) => a.omekaId - b.omekaId);

  const itemSets = Array.from(setTitleById.entries())
    .map(([id, title]) => ({ id, title, count: setCountById.get(id) || 0 }))
    .sort((a, b) => a.id - b.id);

  const payload = {
    source: 'SAT Omeka S Image Server API',
    endpoint: 'https://dzkimgs.l.u-tokyo.ac.jp/omekas/api/items',
    probeDateUtc,
    totalResults: items.length,
    itemSets,
    items,
  };

  const jsonRes = writeCheckedJson('db23_sat_omekas.json', payload);
  const tsRes = writeCheckedTsModule({
    fileName: 'tier5EastAsiaDb23Omekas.ts',
    headerComment: '// Lossless TypeScript projection of public/data/tier5/db23_sat_omekas.json',
    typeDefinitions: SAT_OMEKAS_TS_TYPES,
    exportName: 'DB23_SAT_OMEKAS_CORPUS',
    typeName: 'Db23SatOmekaFile',
    data: jsonRes.sanitized,
  });

  console.log(
    `[DB23/F7B] Emitted db23_sat_omekas.json (${(jsonRes.bytes / 1048576).toFixed(2)} MiB) & tier5EastAsiaDb23Omekas.ts (${(tsRes.bytes / 1048576).toFixed(2)} MiB) — ${items.length} items`
  );

  return {
    totalItems: items.length,
    itemSets,
    jsonRelPath: jsonRes.relPath,
    jsonBytes: jsonRes.bytes,
    tsRelPath: tsRes.relPath,
    tsBytes: tsRes.bytes,
  };
}

// ============================================================================
// F8: Digital Hōbōgirin TEI P5 (hobotei.xml)
// ============================================================================

export function extractTeiCleanText(xmlFragment) {
  let decoded = decodeHtmlEntities(
    String(xmlFragment || '')
      .replace(/<choice\b[^>]*>([\s\S]*?)<\/choice>/gi, (_, inner) => {
        const mCorr = inner.match(/<corr\b[^>]*>([\s\S]*?)<\/corr>/i);
        if (mCorr) return mCorr[1];
        const mReg = inner.match(/<reg\b[^>]*>([\s\S]*?)<\/reg>/i);
        if (mReg) return mReg[1];
        return inner.replace(/<sic\b[^>]*>[\s\S]*?<\/sic>/gi, '');
      })
      .replace(/<sic\b[^>]*>[\s\S]*?<\/sic>/gi, '')
      .replace(/<[^>]+>/g, ' ')
  );

  // Unwrap/strip upstream-escaped TEI XML tags decoded from &lt;...&gt; (T1062B <title>, T2512/T2513 <siddham>)
  decoded = decoded
    .replace(/<siddham>\s*a\s*<\/siddham>/gi, '阿(a)')
    .replace(/<siddham>\s*vaM\s*<\/siddham>/gi, 'vaṃ')
    .replace(/<siddham>([\s\S]*?)<\/siddham>/gi, '$1')
    .replace(/<\/?title\b[^>]*>/gi, ' ')
    .replace(/<\/?[a-zA-Z][a-zA-Z0-9:_-]*(?:\s+[^>]*)?>/g, ' ');

  return stripPuaAndCompat(decoded)
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanHobogirinSanskritTitle(raw) {
  let s = stripPuaAndCompat(decodeHtmlEntities(String(raw || ''))).trim();
  if (!s) return { cleaned: '', status: 'attested', isJapaneseMistag: false };

  // Reject non-Sanskrit upstream TEI abbreviation/numeral mistags (e.g. T88 "An" [Anonyme], T342 "IV")
  if (/^An\.?$/i.test(s) || /^[IVXLCDM]+$/.test(s)) {
    return { cleaned: '', status: 'attested', isJapaneseMistag: false };
  }

  // Detect Japanese rōmaji mistagged as sa-Latn (e.g., T947 *Daibucchōbetsugyōhō, T1156B *Daizuiguhachiin)
  const isJaRomajiMistag =
    (/[ōŌ]/.test(s) && !/[āīūṛṃḥṇṭḍśṣ]/i.test(s)) ||
    /^[*±]?(?:Daizuiguhachiin|Daibucchōbetsugyōhō|Dai[a-z]*(?:hachiin|gyōhō|kyō)|.*(?:gyōhō|hachiin))$/i.test(s);
  if (isJaRomajiMistag) {
    return {
      cleaned: s.replace(/^[*±]+/, '').trim(),
      status: 'reconstructed',
      isJapaneseMistag: true,
    };
  }

  let status = 'attested';
  if (s.includes('±') || s.includes('*')) status = 'reconstructed';
  else if (s.includes('?')) status = 'uncertain';
  else if (s.includes('[')) status = 'partial';

  s = s
    .replace(/‰/g, 'Ṛ')
    .replace(/˙/g, 'ḥ')
    .replace(/_/g, '')
    .replace(/P°p°/g, 'Prajñāpāramitā')
    .replace(/p°p°/g, 'prajñāpāramitā')
    .replace(/A°k°/g, 'Abhidharmakośa')
    .replace(/°vijñaptimātratāsiddhi/g, 'Viṃśatikāvijñaptimātratāsiddhi')
    .replace(/°/g, '')
    .replace(/\(\s*ou\s+\*?([^)]+)\)/g, '; $1')
    .replace(/\(\?/g, '')
    .replace(/;\s*p\s*$/g, '')
    .replace(/,\s*etc\.?\s*$/g, '')
    .replace(/\[\?\]/g, '')
    .replace(/\[p\.?\s*$/i, '')
    .replace(/\[[^\]]*$/g, '')
    .replace(/[±*?[\]()]/g, '')
    .replace(/Gagaña/g, 'Gagana')
    .replace(/ṇ(?=[kg])/g, 'ṅ')
    .replace(/(?<![jJ])ñ(?![cjCJ])/g, 'ṇ')
    .replace(/\s*\.\s*$/g, '')
    .replace(/\s*([,;])\s*/g, '$1 ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,;.]+|[\s,;.]+$/g, '')
    .trim();

  // Reject any residual non-Sanskrit abbreviation, Roman numeral, or ultra-short (< 4 chars) mistag
  if (s.length < 4 || /^An\.?$/i.test(s) || /^[IVXLCDM]+$/.test(s)) {
    return { cleaned: '', status: 'attested', isJapaneseMistag: false };
  }

  return { cleaned: s, status, isJapaneseMistag: false };
}

const HOBOGIRIN_TS_TYPES = `export interface HobogirinTranslator {
  personId: string;
  nameZh: string;
  nameSa?: string;
  nameJa?: string;
  workPeriod?: string;
}

export interface HobogirinBiblRecord {
  id: string;
  taishoNo: string;
  cbetaId: string;
  titleZh: string;
  titleZhAll?: string[];
  titleJaLatn: string;
  titleZhLatn: string;
  sanskritTitleRaw?: string;
  sanskritTitleClean?: string;
  sanskritStatus?: 'attested' | 'reconstructed' | 'uncertain' | 'partial';
  sanskritIsJapaneseMistag?: boolean;
  translators: HobogirinTranslator[];
  nanjoNo?: string;
  koryoNo?: string;
  manjiRef?: string;
  crossRefs?: string[];
  note: string;
  isEsotericT18T21: boolean;
  isDharani: boolean;
  isEsotericCore: boolean;
}

export interface Db23HobogirinFile {
  source: string;
  sourceUrl: string;
  portalUrl: string;
  license: string;
  probeDateUtc: string;
  totalMasterBibls: number;
  totalPersonCrossRefs: number;
  esotericT18T21Count: number;
  dharaniCount: number;
  esotericCoreCount: number;
  records: HobogirinBiblRecord[];
}`;

async function fetchHobogirin() {
  console.log('[DB23/F8] Fetching Digital Hōbōgirin TEI P5 (hobotei.xml)...');
  const probeDateUtc = getProbeDateUtc();
  const sourceUrl = 'https://tripitaka.l.u-tokyo.ac.jp/hbgrn/hobotei.xml';

  const { text: xml } = await fetchCachedText('db23/hobogirin/hobotei.xml', sourceUrl, {
    retries: 4,
    timeoutMs: 45000,
    validate: (t) => t.includes('<TEI') && t.includes('<back'),
  });

  // 1. Parse all <person xml:id="TP..."> authority records
  const personMap = new Map();
  const personRe = /<person\b[^>]*\bxml:id="(TP[^"]+)"[^>]*>([\s\S]*?)<\/person>/g;
  let pm;
  while ((pm = personRe.exec(xml)) !== null) {
    const personId = pm[1];
    const body = pm[2];
    const mainNameMatch = body.match(/<name\b[^>]*type="main"[^>]*>([\s\S]*?)<\/name>/i);
    const nameScope = mainNameMatch ? mainNameMatch[1] : body;

    const getPersLang = (lang) => {
      const m = nameScope.match(new RegExp(`<persName\\b[^>]*xml:lang="${lang}"[^>]*>([\\s\\S]*?)<\\/persName>`, 'i'));
      return m ? extractTeiCleanText(m[1]) : '';
    };

    const nameZh = getPersLang('zh') || getPersLang('ja') || '';
    const nameSa = getPersLang('sa-Latn') || undefined;
    const nameJa = getPersLang('ja-Latn') || undefined;

    let workPeriod;
    const evMatch = body.match(/<event\b[^>]*type="work"([^>]*)>/i);
    if (evMatch) {
      const attrs = evMatch[1];
      const whenCustom = attrs.match(/when-custom="([^"]+)"/i)?.[1];
      const fromAttr = attrs.match(/from="([^"]+)"/i)?.[1];
      const toAttr = attrs.match(/to="([^"]+)"/i)?.[1];
      const whenAttr = attrs.match(/\bwhen="([^"]+)"/i)?.[1];
      if (whenCustom) workPeriod = stripPuaAndCompat(whenCustom).trim();
      else if (fromAttr && toAttr) workPeriod = `${fromAttr}-${toAttr}`;
      else if (whenAttr) workPeriod = whenAttr;
      else if (fromAttr) workPeriod = fromAttr;
    }

    const entry = { personId, nameZh: nameZh || nameJa || personId };
    if (nameSa) entry.nameSa = nameSa;
    if (nameJa) entry.nameJa = nameJa;
    if (workPeriod) entry.workPeriod = workPeriod;
    personMap.set(personId, entry);
  }

  // 2. Isolate ONLY <back> master <listBibl> so we NEVER ingest the 4,060 <person>-nested <bibl> cross-refs
  const backStart = xml.indexOf('<back');
  if (backStart === -1) {
    throw new Error('hobotei.xml missing <back> element');
  }
  const backEnd = xml.indexOf('</back>', backStart);
  const backSection = backEnd !== -1 ? xml.slice(backStart, backEnd + 7) : xml.slice(backStart);

  const ESOTERIC_KEYWORD_RE =
    /陀羅尼|陁羅尼|dhāraṇī|dharani|mantra|siddhaṃ|siddham|tantra|真言|眞言|悉曇|悉談|呪|咒|曼荼羅|曼陀羅|曼拏羅|儀軌|種子|護摩|孔雀|尊勝|大悲|準提|随求|隨求|愛染|不動|金剛頂|大日經|大毘盧遮那|蘇悉地|理趣/i;

  const records = [];
  const biblRe = /<bibl\b[^>]*\bxml:id="(T[^"]+)"[^>]*>([\s\S]*?)<\/bibl>/g;
  let bm;
  let esotericT18T21Count = 0;
  let dharaniCount = 0;
  let esotericCoreCount = 0;
  let saValidated = 0;

  const STRICT_HBG_SA_RE = /^[-a-zA-ZāīūṛṝḷḹēōṃḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ'\s,;]+$/;
  const STATUS_RANK = { attested: 0, partial: 1, uncertain: 2, reconstructed: 3 };

  while ((bm = biblRe.exec(backSection)) !== null) {
    const id = bm[1].trim(); // e.g. 'T901', 'T974A'
    const inner = bm[2];
    const taishoNo = id.replace(/^T/, '');
    const numMatch = taishoNo.match(/^(\d+)/);
    const numVal = numMatch ? parseInt(numMatch[1], 10) : 0;
    const cbetaId = taishoNumberToCbetaId(taishoNo);

    // Extract all <title xml:lang="...">
    const titlesByLang = { zh: [], 'ja-Latn': [], 'zh-Latn': [], 'sa-Latn': [] };
    const titleRe = /<title\b[^>]*xml:lang="([^"]+)"[^>]*>([\s\S]*?)<\/title>/gi;
    let tm;
    while ((tm = titleRe.exec(inner)) !== null) {
      const lang = tm[1];
      const text = extractTeiCleanText(tm[2]);
      if (!text) continue;
      if (titlesByLang[lang]) {
        if (!titlesByLang[lang].includes(text)) titlesByLang[lang].push(text);
      }
    }

    const titleZh = titlesByLang.zh[0] || id;
    const titleZhAll = titlesByLang.zh.length > 1 ? titlesByLang.zh : undefined;
    let titleJaLatn = titlesByLang['ja-Latn'].join('; ');
    const titleZhLatn = titlesByLang['zh-Latn'].join('; ');

    let sanskritTitleRaw;
    let sanskritTitleClean;
    let sanskritStatus;
    let sanskritIsJapaneseMistag;

    if (titlesByLang['sa-Latn'].length > 0) {
      sanskritTitleRaw = titlesByLang['sa-Latn'].join('; ');
      const cleanedParts = [];
      let worstStatus = 'attested';
      let allJaMistag = true;

      for (const rawSa of titlesByLang['sa-Latn']) {
        const res = cleanHobogirinSanskritTitle(rawSa);
        if (res.isJapaneseMistag) {
          sanskritIsJapaneseMistag = true;
          if (!titleJaLatn && res.cleaned) titleJaLatn = res.cleaned;
        } else {
          allJaMistag = false;
          if (res.cleaned) {
            if (!STRICT_HBG_SA_RE.test(res.cleaned)) {
              throw new Error(`Hōbōgirin sa-Latn failed strict regex on ${id}: "${rawSa}" -> "${res.cleaned}"`);
            }
            saValidated++;
            cleanedParts.push(res.cleaned);
          }
          if (STATUS_RANK[res.status] > STATUS_RANK[worstStatus]) {
            worstStatus = res.status;
          }
        }
      }

      if (!allJaMistag && cleanedParts.length > 0) {
        sanskritTitleClean = cleanedParts.join('; ');
        sanskritStatus = worstStatus;
      }
    }

    // Resolve translator cross-references (#TP...)
    const translators = [];
    const seenTp = new Set();
    const refRe = /\b(?:ref|corresp)="#(TP\d+)"/g;
    let rm;
    while ((rm = refRe.exec(inner)) !== null) {
      const tpId = rm[1];
      if (seenTp.has(tpId)) continue;
      seenTp.add(tpId);
      const person = personMap.get(tpId);
      if (person) translators.push(person);
    }

    // Extract notes & bibliographic concordances (Nj., K., 卍, Cf.)
    const noteFragments = [];
    const noteRe = /<note\b[^>]*>([\s\S]*?)<\/note>/gi;
    let nm;
    while ((nm = noteRe.exec(inner)) !== null) {
      const txt = extractTeiCleanText(nm[1]);
      if (txt) noteFragments.push(txt);
    }
    const note = noteFragments.join(' | ');

    const nanjoMatch = note.match(/\bNj\.\s*([0-9]+[a-zA-Z]?)/);
    const koryoMatch = note.match(/\bK\.\s*([0-9]+[a-zA-Z]?)/);
    const manjiMatch = note.match(/卍\s*([IVXLC0-9]+\s+[0-9a-zA-Z-]+)/);
    const crossRefsSet = new Set();
    const cfMatch = note.match(/\bCf\.\s*([^|]+)/i);
    if (cfMatch) {
      const tMatches = cfMatch[1].match(/\b(?:T\.?\s*)?(\d{1,4}[A-Za-z]?)\b/g) || [];
      for (const tRef of tMatches) {
        const norm = tRef.replace(/^T\.?\s*/, 'T');
        if (norm !== id) crossRefsSet.add(norm);
      }
    }

    const isEsotericT18T21 = numVal >= 848 && numVal <= 1420;
    const isT54Lexicon = numVal >= 2128 && numVal <= 2136;
    const isT75T79Mikkyo = numVal >= 2385 && numVal <= 2539;
    const isT84Siddham = numVal >= 2701 && numVal <= 2731;
    const combinedTitles = `${titleZh} ${(titleZhAll || []).join(' ')} ${sanskritTitleClean || ''} ${sanskritTitleRaw || ''}`;
    const isDharani = /陀羅尼|dhāraṇī/i.test(combinedTitles);
    const isEsotericCore =
      isEsotericT18T21 ||
      isT54Lexicon ||
      isT75T79Mikkyo ||
      isT84Siddham ||
      isDharani ||
      ESOTERIC_KEYWORD_RE.test(combinedTitles);

    if (isEsotericT18T21) esotericT18T21Count++;
    if (isDharani) dharaniCount++;
    if (isEsotericCore) esotericCoreCount++;

    const rec = {
      id,
      taishoNo,
      cbetaId,
      titleZh,
      titleJaLatn,
      titleZhLatn,
      translators,
      note,
      isEsotericT18T21,
      isDharani,
      isEsotericCore,
    };
    if (titleZhAll) rec.titleZhAll = titleZhAll;
    if (sanskritTitleRaw) rec.sanskritTitleRaw = sanskritTitleRaw;
    if (sanskritTitleClean) rec.sanskritTitleClean = sanskritTitleClean;
    if (sanskritStatus) rec.sanskritStatus = sanskritStatus;
    if (sanskritIsJapaneseMistag) rec.sanskritIsJapaneseMistag = true;
    if (nanjoMatch) rec.nanjoNo = `Nj. ${nanjoMatch[1]}`;
    if (koryoMatch) rec.koryoNo = `K. ${koryoMatch[1]}`;
    if (manjiMatch) rec.manjiRef = `卍 ${manjiMatch[1].trim()}`;
    if (crossRefsSet.size > 0) rec.crossRefs = Array.from(crossRefsSet);

    records.push(rec);
  }

  const payload = {
    source: 'Digital Hōbōgirin TEI P5 (CC BY-SA 4.0)',
    sourceUrl,
    portalUrl: 'https://tripitaka.l.u-tokyo.ac.jp/hbgrn/Scriptures',
    license: 'CC BY-SA 4.0',
    probeDateUtc,
    totalMasterBibls: records.length,
    totalPersonCrossRefs: personMap.size,
    esotericT18T21Count,
    dharaniCount,
    esotericCoreCount,
    records,
  };

  const jsonRes = writeCheckedJson('db23_hobogirin.json', payload);
  const tsRes = writeCheckedTsModule({
    fileName: 'tier5EastAsiaDb23Hobogirin.ts',
    headerComment: '// Lossless TypeScript projection of public/data/tier5/db23_hobogirin.json',
    typeDefinitions: HOBOGIRIN_TS_TYPES,
    exportName: 'DB23_HOBOGIRIN_CORPUS',
    typeName: 'Db23HobogirinFile',
    data: jsonRes.sanitized,
  });

  console.log(
    `[DB23/F8] Emitted db23_hobogirin.json (${(jsonRes.bytes / 1048576).toFixed(2)} MiB) & tier5EastAsiaDb23Hobogirin.ts (${(tsRes.bytes / 1048576).toFixed(2)} MiB) — ${records.length} master <bibl> (T18-T21=${esotericT18T21Count}, dhāraṇī=${dharaniCount}, core=${esotericCoreCount}, saCleanValidated=${saValidated})`
  );

  return {
    totalMasterBibls: records.length,
    totalPersonCrossRefs: personMap.size,
    esotericT18T21Count,
    dharaniCount,
    esotericCoreCount,
    jsonRelPath: jsonRes.relPath,
    jsonBytes: jsonRes.bytes,
    tsRelPath: tsRes.relPath,
    tsBytes: tsRes.bytes,
  };
}

// ============================================================================
// F9: INBUDS (JAIBS Link-Only Bibliographic Index — ZERO Article Rows)
// ============================================================================

const INBUDS_QUERIES = [
  { slug: 'dharani-zh', query: '陀羅尼', labelZh: '陀罗尼（INBUDS 日文印度学佛教学论文索引）', labelEn: 'Dhāraṇī Studies (Japanese CJK Query: 陀羅尼)' },
  { slug: 'siddham-zh', query: '悉曇', labelZh: '悉昙学（INBUDS 悉昙梵字与声明论文索引）', labelEn: 'Siddhaṃ Script & Phonetics (Japanese CJK Query: 悉曇)' },
  { slug: 'shingon-zh', query: '真言', labelZh: '真言密教（INBUDS 真言陀罗尼研究论文索引）', labelEn: 'Shingon / Mantra Studies (Japanese CJK Query: 真言)' },
  { slug: 'dharani-iast', query: 'dhāraṇī', labelZh: 'dhāraṇī（INBUDS 国际拉丁转写精确检索）', labelEn: 'Dhāraṇī Studies (Exact Diacritic IAST Query: dhāraṇī)' },
  { slug: 'mantra-en', query: 'mantra', labelZh: 'mantra（INBUDS 真言专题外文论文索引）', labelEn: 'Mantra Studies (Exact Query: mantra)' },
  { slug: 'siddham-en', query: 'siddham', labelZh: 'siddham（INBUDS 悉昙专题外文论文索引）', labelEn: 'Siddhaṃ Studies (Exact Query: siddham)' },
];

const INBUDS_TS_TYPES = `export interface InbudsQueryPointer {
  id: string;
  slug: string;
  query: string;
  labelZh: string;
  labelEn: string;
  verifiedHitCount: number;
  probeDateUtc: string;
  searchUrl: string;
  mirrorSearchUrl: string;
}

export interface Db23InbudsIndexFile {
  source: string;
  institution: string;
  portalUrl: string;
  mirrorPortalUrl: string;
  status: 'partial-license-link-only';
  licenseNoticeJa: string;
  licenseNoticeEn: string;
  probeDateUtc: string;
  totalVerifiedHitsAcrossQueries: number;
  queries: InbudsQueryPointer[];
}`;

async function fetchInbudsIndex() {
  console.log('[DB23/F9] Probing INBUDS live exact-diacritic hit counts (link-only, ZERO article rows)...');
  const probeDateUtc = getProbeDateUtc();

  const queries = [];
  for (const spec of INBUDS_QUERIES) {
    const encoded = encodeURIComponent(spec.query);
    const searchUrl = `https://21dzk.l.u-tokyo.ac.jp/INBUDS/search.php?m=sch&a=&uekey=${encoded}&ekey1=all&lim=200`;
    const mirrorSearchUrl = `https://asvin.dhii.jp/INBUDS/search.php?m=sch&a=&uekey=${encoded}&ekey1=all&lim=200`;

    const { text: html } = await fetchCachedText(`db23/inbuds/${spec.slug}.html`, searchUrl, {
      retries: 4,
      timeoutMs: 25000,
    });

    const mHit = html.match(/--\s*(\d+)\s*件ヒット/);
    const verifiedHitCount = mHit ? parseInt(mHit[1], 10) : 0;

    queries.push({
      id: `inbuds-${spec.slug}`,
      slug: spec.slug,
      query: spec.query,
      labelZh: spec.labelZh,
      labelEn: spec.labelEn,
      verifiedHitCount,
      probeDateUtc,
      searchUrl,
      mirrorSearchUrl,
    });
  }

  const totalVerifiedHitsAcrossQueries = queries.reduce((sum, q) => sum + q.verifiedHitCount, 0);

  const payload = {
    source: 'INBUDS Indian and Buddhist Studies Treatise Database (JAIBS — Link-Only Index)',
    institution: 'Japanese Association of Indian and Buddhist Studies (JAIBS) / University of Tokyo SAT',
    portalUrl: 'https://21dzk.l.u-tokyo.ac.jp/INBUDS/search.php',
    mirrorPortalUrl: 'https://asvin.dhii.jp/INBUDS/search.php',
    status: 'partial-license-link-only',
    licenseNoticeJa:
      '日本印度学仏教学会（JAIBS）利用条件に基づき、学術研究目的の検索ポインタ・件数のみを記録し、論文データ本体の複製・再配布は行いません。',
    licenseNoticeEn:
      'Strictly link-only bibliographic query pointers and verified hit counts; bulk article rows are intentionally omitted in compliance with JAIBS non-commercial and prior-written-notice redistribution terms.',
    probeDateUtc,
    totalVerifiedHitsAcrossQueries,
    queries,
  };

  const jsonRes = writeCheckedJson('db23_inbuds_index.json', payload);
  const tsRes = writeCheckedTsModule({
    fileName: 'tier5EastAsiaDb23Inbuds.ts',
    headerComment: '// Lossless TypeScript projection of public/data/tier5/db23_inbuds_index.json',
    typeDefinitions: INBUDS_TS_TYPES,
    exportName: 'DB23_INBUDS_INDEX',
    typeName: 'Db23InbudsIndexFile',
    data: jsonRes.sanitized,
  });

  console.log(
    `[DB23/F9] Emitted db23_inbuds_index.json (${jsonRes.bytes} B) — 6 link-only queries, sum=${totalVerifiedHitsAcrossQueries} hits`
  );

  return {
    queryCount: queries.length,
    totalVerifiedHitsAcrossQueries,
    queries,
    jsonRelPath: jsonRes.relPath,
    jsonBytes: jsonRes.bytes,
    tsRelPath: tsRes.relPath,
    tsBytes: tsRes.bytes,
  };
}

// ============================================================================
// Master Entrypoint for DB23
// ============================================================================

export async function runFetchDb23() {
  const zuzo = await fetchSatZuzo();
  const omekas = await fetchSatOmekas();
  const hobogirin = await fetchHobogirin();
  const inbuds = await fetchInbudsIndex();
  return { zuzo, omekas, hobogirin, inbuds };
}
