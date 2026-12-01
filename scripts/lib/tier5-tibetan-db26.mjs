/**
 * scripts/lib/tier5-tibetan-db26.mjs
 *
 * DB26 (`db26_bdrc_openpecha`) live ingestion & extraction pipeline:
 *  1. CC0 `tokushige-koyasan/tibetan-corpus` — ALL 2,690 Derge Tengyur works (D1109–D3785) + D1108
 *  2. Public Domain `Esukhia/derge-tengyur` Vol 001 (001_བསྟོད་ཚོགས།_ཀ.txt) — 70 Stotra cross-check
 *  3. Live BDRC / BUDA Linked Data (`ldspdi.bdrc.io`, `purl.bdrc.io`, `iiifpres.bdrc.io`):
 *     - Instance_outline for MW21518 (500 bindings -> 497 unique nodes) & MW23703 (pageSize=500)
 *     - volumesForInstance for W23703 (213 vols -> IIIF) & W21939 (26 vols -> IIIF)
 *     - 5 targeted Etexts_chunks queries across non-Derge collections + MW*.jsonld titles
 *  4. `OpenPecha-Data/P000806` (Derge Nyingma Gyubum, 26 vols, bdr:W21939, strictly OCR-witness ONLY!)
 *  5. `OpenPecha-Data/P000800` STRICTLY EXCLUDED (never fetched; documented as replaced-by-mirror)
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  parseCsvRecords,
  sanitizeTextGlobal,
  safeSliceChars,
  tibetanUnicodeToSanskritIast,
  ewtsTitleToCleanSanskritIast,
  TIBETAN_PREFIX_CLUSTER_RE,
  fetchCachedText,
  fetchCachedJson,
  runWithConcurrency,
} from './tier5-tibetan-cleaning.mjs';

// ============================================================================
// 1. Derge Work-Boundary Slicer & Esukhia Markup Cleaner (Explorer 2 §2.2–2.3)
// ============================================================================

const NEXT_WORK_TAG_RE = /\{D\d+[a-z]?(?:\}|\s|(?=[\u0F00-\u0FFF]))/;

export function sliceExactDergeWorkBody(rawUnicode, workId) {
  let body = String(rawUnicode || '').replace(/^\uFEFF/, '');
  const escapedId = String(workId || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const ownTagRe = new RegExp(`\\{${escapedId}(?:\\}|\\s|(?=[\\u0F00-\\u0FFF]))`);
  const ownMatch = body.match(ownTagRe);
  if (ownMatch && typeof ownMatch.index === 'number') {
    body = body.slice(ownMatch.index + ownMatch[0].length);
  }
  const nextTagMatch = body.match(NEXT_WORK_TAG_RE);
  if (nextTagMatch && typeof nextTagMatch.index === 'number') {
    body = body.slice(0, nextTagMatch.index);
  }
  return body;
}

export function cleanEsukhiaDergeBody(rawSliced) {
  return sanitizeTextGlobal(rawSliced)
    .replace(/#/g, '')
    .replace(/\{[^},]+,([^}]+)\}/g, '$1')
    .replace(/\{[^}]{1,80}\}/g, '')
    .replace(/\([^),]+,([^)]+)\)/g, '$1')
    .replace(/\([^)]{1,60}\)/g, '')
    .replace(/\[V:\d+\]\s*/g, '')
    // Heal line-wrapped Tibetan tsheg across [folio.line] WITHOUT inserting a space
    .replace(/([་༌])\s*\r?\n\s*\[[0-9]+[ab](?:\.[0-9]+)?\]/g, '$1')
    .replace(/\r?\n?\[[0-9]+[ab](?:\.[0-9]+)?\]/g, ' ')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// ============================================================================
// 2. Tibetan-Script Sanskrit Mantra Span Extractor (Explorer 2 §2.4)
// ============================================================================

const TIBETAN_MANTRA_CLAUSE_RE =
  /(?:^|[ ་༌])((?:ༀ|ཨོ[ཾྃ]|ཏདྱ་?ཐཱ|ཏ་དྱ་ཐཱ|ན་མཿ|(?<![\u0F40-\u0FBC])ན་མོ་)[^།༎༑\n]{2,260}(?:སྭཱ་?ཧཱ|ཧཱུ[ྃཾ]|ཕཊ|ཧྲཱིཿ))/;

const MULTI_CLAUSE_OPEN_RE =
  /(?:^|[ ་༌])((?:ཏདྱ་?ཐཱ|ཏ་དྱ་ཐཱ|(?<![\u0F40-\u0FBC])ན་མོ་རཏྣ|(?<![\u0F40-\u0FBC])ན་མོ་བྷ་ག་ཝ|ན་མཿ་?སརྦ|ༀ|ཨོ[ཾྃ])[^།༎༑\n]{0,160})$/;

const MULTI_CLAUSE_CLOSE_RE = /(?:སྭཱ་?ཧཱ|ཧཱུ[ྃཾ]|ཕཊ|ཧྲཱིཿ)\s*$/;

export function extractMantrasFromCleanTibetan(cleanText) {
  const clauses = cleanText
    .split(/[།༎༑]+/)
    .map((c) => c.trim())
    .filter(Boolean);

  const seenTib = new Set();
  const seenIast = new Set();
  const validMantras = [];
  const rejectedTibetanOnly = [];

  const processCandidate = (rawSpan) => {
    const tibSpan = rawSpan.replace(/^[ ་༌]+|[ ་༌]+$/g, '').replace(/\s+/g, ' ').trim();
    if (!tibSpan || tibSpan.length < 4 || seenTib.has(tibSpan)) return false;
    seenTib.add(tibSpan);

    const iast = tibetanUnicodeToSanskritIast(tibSpan);
    if (iast) {
      if (!seenIast.has(iast)) {
        seenIast.add(iast);
        validMantras.push({ tibetan: tibSpan, iast });
      }
      return true;
    } else {
      rejectedTibetanOnly.push(tibSpan);
      return false;
    }
  };

  for (let i = 0; i < clauses.length; i++) {
    const clause = clauses[i];

    // Path A: single shad-delimited mantra clause
    const m = clause.match(TIBETAN_MANTRA_CLAUSE_RE);
    if (m && m[1]) {
      processCandidate(m[1]);
      continue;
    }

    // Path B: multi-clause dhāraṇī anchored on tadyathā / namo ratna / oṃ ... closing in svāhā/hūṃ/phaṭ
    const om = clause.match(MULTI_CLAUSE_OPEN_RE);
    if (om && om[1] && i + 1 < clauses.length) {
      let combined = om[1].trim();
      // Do NOT start or bridge Path-B across a Tibetan commentary clause (e.g. དྲིའིའོ། / གོ་ཆའོ། / དེའི་རྗེས་ལ།)
      if (/[\u0F40-\u0FBC]\u0F60\u0F7C/.test(combined) || TIBETAN_PREFIX_CLUSTER_RE.test(combined)) {
        continue;
      }
      for (let look = 1; look <= 3 && i + look < clauses.length; look++) {
        const nextClause = clauses[i + look];
        if (combined.length + nextClause.length > 420) break;
        if (
          /[\u0F40-\u0FBC]\u0F60\u0F7C/.test(nextClause) ||
          TIBETAN_PREFIX_CLUSTER_RE.test(nextClause)
        ) {
          break;
        }
        combined = `${combined}། ${nextClause}`;
        if (MULTI_CLAUSE_CLOSE_RE.test(nextClause)) {
          const accepted = processCandidate(combined);
          if (accepted) {
            i += look;
          }
          break;
        }
      }
    }
  }

  return { validMantras, rejectedTibetanOnly };
}

// ============================================================================
// 3. BDRC JSON-LD Label Extractor (Explorer 2 §4.1D)
// ============================================================================

function extractBdrcLabels(jsonld, targetBdrId) {
  if (!jsonld || typeof jsonld !== 'object') return [];
  const graph = Array.isArray(jsonld['@graph']) ? jsonld['@graph'] : [jsonld];
  const labels = [];
  for (const node of graph) {
    if (!node || typeof node !== 'object') continue;
    const nid = String(node['@id'] || node.id || '');
    const ntype = String(node['@type'] || node.type || '');
    if (nid === `bdr:${targetBdrId}` || /Title$/.test(ntype)) {
      for (const key of ['skos:prefLabel', 'prefLabel', 'rdfs:label', 'label']) {
        const raw = node[key];
        const arr = Array.isArray(raw) ? raw : raw ? [raw] : [];
        for (const item of arr) {
          if (item && typeof item === 'object' && '@value' in item) {
            const val = sanitizeTextGlobal(String(item['@value'] || '').trim());
            if (val) {
              labels.push({
                lang: String(item['@language'] || 'und'),
                value: val,
                nodeType: ntype,
              });
            }
          }
        }
      }
    }
  }
  return labels;
}

function groupBdrcOutlineBindings(bindings) {
  const byPart = new Map();
  for (const b of bindings || []) {
    const partUri = b?.part?.value || '';
    const partId = partUri.split('/').pop() || '';
    if (!partId) continue;
    const pix = String(b?.pix?.value || '').trim();
    const lang = String(b?.title?.['xml:lang'] || 'und').toLowerCase();
    const val = sanitizeTextGlobal(String(b?.title?.value || '').trim());
    if (!byPart.has(partId)) {
      byPart.set(partId, { partId, pix });
    }
    const rec = byPart.get(partId);
    if (!rec.pix && pix) rec.pix = pix;
    if (val) {
      if (lang === 'bo-x-ewts' || lang === 'ewts') rec.titleEwts = rec.titleEwts || val;
      else if (lang === 'bo') rec.titleBo = rec.titleBo || val;
      else if (lang === 'en') rec.titleEn = rec.titleEn || val;
      else if (!rec.titleEwts) rec.titleEwts = val;
    }
  }
  return Array.from(byPart.values());
}

// ============================================================================
// 4. OpenPecha P000806 (Nyingma Gyubum OCR Witness) Strict Parser (Explorer 2 §5)
// ============================================================================

const OCR_FORBIDDEN_CHAR_RE = /[^\u0F00\u0F0B\u0F0C\u0F40-\u0FBC ]/;
const OCR_VALID_SYLLABLE_RE =
  /^(?:ༀ|[\u0F40-\u0F6C][\u0F90-\u0FBC]{0,3}[\u0F71-\u0F83]{0,3}(?:[\u0F42\u0F44\u0F51\u0F53\u0F56\u0F58\u0F60\u0F62\u0F63\u0F66\u0F4F\u0F4A\u0F40\u0F54][\u0F84]?)?)$/;
const OCR_ANCHOR_RE =
  /(?:ཨོ[ཾྃ]|ༀ|བཛྲ|སརྦ|སཏྭ|པདྨ|རཏྣ|བུདྡྷ|དྷརྨ|མ་ཧཱ|ཧཱུ[ྃཾ]|ཕཊ|སྭཱ་?ཧཱ|ཧྲཱིཿ?|ཨཱཿ|ཏདྱ|ན་མཿ|ཀྲོ་དྷ|རུ་ལུ|ཀཱི་ལ་ཡ|མ་ཎི)/g;
const OCR_TIB_PROSE_RE =
  /(?:ཞེས|བྱ་བ|གསུངས|སྒོམ|རྒྱུད|ཐམས་ཅད|བཞུགས|རྫོགས་སོ|ཕྱག་འཚལ|སེམས་ཅན|ཀྱི|གྱི|དང|ལས|བདེ་བ|རྣམས|ཡིན|ཡོད|མེད)/;
const OCR_RAW_MARKER_RE = /(?:ༀ|ཨོ[ཾྃ]|སྭཱ་?ཧཱ|ཧཱུ[ྃཾ]|ཕཊ)/;

function parseP000806MetaVolumes(metaYmlText) {
  const volumes = [];
  const lines = metaYmlText.split(/\r?\n/);
  let current = null;
  for (const line of lines) {
    const igMatch = line.match(/^\s+image_group_id:\s*(\S+)/);
    if (igMatch) {
      if (current && current.baseFile && current.imageGroupId) volumes.push(current);
      current = { imageGroupId: igMatch[1].replace(/['"]/g, '') };
      continue;
    }
    const bfMatch = line.match(/^\s+base_file:\s*(\S+)/);
    if (bfMatch && current) {
      current.baseFile = bfMatch[1].replace(/['"]/g, '');
      continue;
    }
  }
  if (current && current.baseFile && current.imageGroupId) volumes.push(current);
  // Sort by baseFile v001..v026
  volumes.sort((a, b) => a.baseFile.localeCompare(b.baseFile));
  return volumes;
}

function parseOpenPechaPaginationYml(ymlText) {
  const spans = [];
  const lines = ymlText.split(/\r?\n/);
  let cur = null;
  for (const line of lines) {
    if (/^\s+span:\s*$/.test(line)) {
      if (cur && Number.isFinite(cur.start) && Number.isFinite(cur.end)) spans.push(cur);
      cur = { start: -1, end: -1, imgNum: undefined, pageRef: undefined };
      continue;
    }
    if (!cur) continue;
    const sm = line.match(/^\s+start:\s*(\d+)/);
    if (sm) { cur.start = Number(sm[1]); continue; }
    const em = line.match(/^\s+end:\s*(\d+)/);
    if (em) { cur.end = Number(em[1]); continue; }
    const im = line.match(/^\s+imgnum:\s*(\d+)/);
    if (im) { cur.imgNum = Number(im[1]); continue; }
    const rm = line.match(/^\s+reference:\s*['"]?([^'"\s]+)['"]?/);
    if (rm) { cur.pageRef = rm[1]; continue; }
  }
  if (cur && Number.isFinite(cur.start) && Number.isFinite(cur.end)) spans.push(cur);
  spans.sort((a, b) => a.start - b.start);
  return spans;
}

function findPaginationSpan(spans, charOffset) {
  let lo = 0;
  let hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = spans[mid];
    if (charOffset < s.start) hi = mid - 1;
    else if (charOffset > s.end) lo = mid + 1;
    else return s;
  }
  return null;
}

function scanP000806Volume(volText, paginationSpans) {
  const text = String(volText || '');
  let rawMarkerSegmentsCount = 0;
  const ocrWitnessMantras = [];
  const seen = new Set();

  // Split by shad / newline while keeping offsets for Pagination.yml lookup
  const segRe = /[^།༎༑\r\n]+/g;
  let m;
  while ((m = segRe.exec(text)) !== null) {
    const seg = m[0].replace(/\s+/g, ' ').trim();
    if (!seg || seg.length < 4) continue;
    if (!OCR_RAW_MARKER_RE.test(seg)) continue;
    rawMarkerSegmentsCount++;

    // Extract candidate sub-span from opener to closer
    const subMatch = seg.match(
      /((?:ༀ|ཨོ[ཾྃ]|ན་མཿ|ཏདྱ་?ཐཱ)[^།༎༑\n]{1,180}(?:སྭཱ་?ཧཱ|ཧཱུ[ྃཾ]|ཕཊ|ཧྲཱིཿ))/
    );
    if (!subMatch) continue;
    const cand = subMatch[1].replace(/^[་༌ ]+|[་༌ ]+$/g, '').trim();
    if (!cand || seen.has(cand)) continue;
    if (OCR_FORBIDDEN_CHAR_RE.test(cand)) continue;
    if (OCR_TIB_PROSE_RE.test(cand)) continue;

    const syls = cand.split(/[་༌ ]+/).filter(Boolean);
    if (syls.length < 2 || syls.length > 45) continue;
    if (!syls.every((s) => OCR_VALID_SYLLABLE_RE.test(s))) continue;

    const anchors = cand.match(OCR_ANCHOR_RE) || [];
    if (anchors.length < 2) continue;

    seen.add(cand);
    const offset = m.index + (subMatch.index || 0);
    const pag = findPaginationSpan(paginationSpans, offset);
    ocrWitnessMantras.push({
      tibetan: sanitizeTextGlobal(cand),
      ...(pag?.imgNum !== undefined ? { imgNum: pag.imgNum } : {}),
      ...(pag?.pageRef ? { pageRef: pag.pageRef } : {}),
    });
  }

  return { rawMarkerSegmentsCount, ocrWitnessMantras };
}

// ============================================================================
// 5. Main DB26 Builder
// ============================================================================

export async function buildDb26(rawBaseDir, probeDateUtc) {
  console.log('[DB26] Starting live BDRC / OpenPecha / Esukhia / Derge Tengyur ingestion...');
  const tibetanCorpusDir = path.join(rawBaseDir, 'tibetan-corpus');
  const esukhiaDir = path.join(rawBaseDir, 'esukhia');
  const bdrcDir = path.join(rawBaseDir, 'bdrc');
  const p000806Dir = path.join(rawBaseDir, 'P000806');

  fs.mkdirSync(esukhiaDir, { recursive: true });
  fs.mkdirSync(path.join(bdrcDir, 'jsonld'), { recursive: true });

  // 1. Shallow clone tokushige-koyasan/tibetan-corpus (CC0-1.0)
  if (!fs.existsSync(path.join(tibetanCorpusDir, 'catalog.csv'))) {
    console.log('[DB26] Cloning CC0 tokushige-koyasan/tibetan-corpus (shallow)...');
    execFileSync(
      'git',
      ['clone', '--depth', '1', 'https://github.com/tokushige-koyasan/tibetan-corpus.git', tibetanCorpusDir],
      { stdio: 'pipe' }
    );
  } else {
    console.log('[DB26] Using cached tokushige-koyasan/tibetan-corpus.');
  }

  // 2. Shallow clone OpenPecha-Data/P000806 (Nyingma Gyubum OCR witness)
  // NOTE: OpenPecha-Data/P000800 is STRICTLY EXCLUDED (raw Tengyur OCR; never cloned/fetched!)
  if (!fs.existsSync(path.join(p000806Dir, 'P000806.opf', 'meta.yml'))) {
    console.log('[DB26] Cloning OpenPecha-Data/P000806 (Nyingma Gyubum 26-vol OCR witness)...');
    execFileSync(
      'git',
      ['clone', '--depth', '1', 'https://github.com/OpenPecha-Data/P000806.git', p000806Dir],
      { stdio: 'pipe' }
    );
  } else {
    console.log('[DB26] Using cached OpenPecha-Data/P000806.');
  }

  // 3. Direct fetch Esukhia/derge-tengyur Vol 001 (Stotra cross-check, 2.43 MB)
  const esukhiaVol1Url =
    'https://raw.githubusercontent.com/Esukhia/derge-tengyur/master/text/001_%E0%BD%96%E0%BD%A6%E0%BE%9F%E0%BD%BC%E0%BD%91%E0%BC%8B%E0%BD%9A%E0%BD%BC%E0%BD%82%E0%BD%A6%E0%BC%8D_%E0%BD%80.txt';
  const esukhiaVol1Res = await fetchCachedText(
    esukhiaVol1Url,
    path.join(esukhiaDir, '001_stotra.txt'),
    { timeoutMs: 30000 }
  );
  const esukhiaStotraTags = Array.from(
    new Set((esukhiaVol1Res.text.match(/\{D\d+[a-z]?\}/g) || []).map((t) => t.slice(1, -1)))
  );
  console.log(`[DB26] Esukhia Vol 001 Stotra cross-check: ${esukhiaStotraTags.length} works verified (${esukhiaStotraTags[0]}..${esukhiaStotraTags[esukhiaStotraTags.length - 1]}).`);

  // 4. Live BDRC / BUDA APIs (Instance_outline, volumesForInstance, jsonld, Etexts_chunks)
  console.log('[DB26] Querying live BDRC / BUDA APIs (MW21518, MW23703, W23703, W21939, 5 Etexts_chunks)...');
  const [
    mw21518OutlineRes,
    mw23703OutlineRes,
    w23703VolsRes,
    w21939VolsRes,
    mw23703JsonLdRes,
    mw21518JsonLdRes,
    w21939JsonLdRes,
  ] = await Promise.all([
    fetchCachedJson(
      'https://ldspdi.bdrc.io/query/table/Instance_outline?R_id=bdr:MW21518&format=json&pageSize=500',
      path.join(bdrcDir, 'MW21518_outline.json'),
      { timeoutMs: 30000 }
    ),
    fetchCachedJson(
      'https://ldspdi.bdrc.io/query/table/Instance_outline?R_id=bdr:MW23703&format=json&pageSize=500',
      path.join(bdrcDir, 'MW23703_outline.json'),
      { timeoutMs: 30000 }
    ),
    fetchCachedJson(
      'https://ldspdi.bdrc.io/query/table/volumesForInstance?R_RES=bdr:W23703&format=json&pageSize=250',
      path.join(bdrcDir, 'W23703_vols.json'),
      { timeoutMs: 30000 }
    ),
    fetchCachedJson(
      'https://ldspdi.bdrc.io/query/table/volumesForInstance?R_RES=bdr:W21939&format=json&pageSize=250',
      path.join(bdrcDir, 'W21939_vols.json'),
      { timeoutMs: 30000 }
    ),
    fetchCachedJson(
      'https://purl.bdrc.io/resource/MW23703.jsonld',
      path.join(bdrcDir, 'jsonld', 'MW23703.jsonld'),
      { timeoutMs: 30000 }
    ),
    fetchCachedJson(
      'https://purl.bdrc.io/resource/MW21518.jsonld',
      path.join(bdrcDir, 'jsonld', 'MW21518.jsonld'),
      { timeoutMs: 30000 }
    ),
    fetchCachedJson(
      'https://purl.bdrc.io/resource/W21939.jsonld',
      path.join(bdrcDir, 'jsonld', 'W21939.jsonld'),
      { timeoutMs: 30000 }
    ),
  ]);

  const mw21518Outline = groupBdrcOutlineBindings(mw21518OutlineRes.data?.results?.bindings);
  const mw23703Outline = groupBdrcOutlineBindings(mw23703OutlineRes.data?.results?.bindings);

  // Build exact volnum -> imageGroupId maps
  const w23703VolMap = new Map();
  for (const b of w23703VolsRes.data?.results?.bindings || []) {
    const volnum = Number(b?.volnum?.value);
    const volid = String(b?.volid?.value || '').split('/').pop();
    if (Number.isFinite(volnum) && volid) w23703VolMap.set(volnum, volid);
  }
  const w21939VolMap = new Map();
  for (const b of w21939VolsRes.data?.results?.bindings || []) {
    const volnum = Number(b?.volnum?.value);
    const volid = String(b?.volid?.value || '').split('/').pop();
    if (Number.isFinite(volnum) && volid) w21939VolMap.set(volnum, volid);
  }

  const bdrcAuthorityLabels = {
    MW23703: extractBdrcLabels(mw23703JsonLdRes.data, 'MW23703').slice(0, 6),
    MW21518: extractBdrcLabels(mw21518JsonLdRes.data, 'MW21518').slice(0, 6),
    W21939: extractBdrcLabels(w21939JsonLdRes.data, 'W21939').slice(0, 6),
  };

  console.log(
    `[DB26] BDRC metadata ready: MW21518=${mw21518Outline.length} nodes, MW23703=${mw23703Outline.length} nodes, W23703 vols=${w23703VolMap.size}, W21939 vols=${w21939VolMap.size}.`
  );

  // 5 targeted Etexts_chunks queries across non-Derge collections
  const etextQueries = [
    { tag: 'om-svaha', q: '"ཨོཾ" AND "སྭཱ་ཧཱ"' },
    { tag: 'tadyatha', q: '"ཏདྱ་ཐཱ"' },
    { tag: 'gzungs-svaha', q: '"གཟུངས" AND "སྭཱ་ཧཱ"' },
    { tag: 'hum-phat', q: '"ཧཱུྃ" AND "ཕཊ"' },
    { tag: 'namo-ratna', q: '"ན་མོ" AND "རཏྣ"' },
  ];

  const etextRawBindings = [];
  for (const eq of etextQueries) {
    const url = `https://ldspdi.bdrc.io/query/table/Etexts_chunks?L_NAME=${encodeURIComponent(eq.q)}&LG_NAME=bo&LI_NAME=500&pageSize=200&format=json`;
    try {
      const res = await fetchCachedJson(url, path.join(bdrcDir, `etexts_${eq.tag}.json`), {
        timeoutMs: 30000,
      });
      const bindings = res.data?.results?.bindings || [];
      for (const b of bindings) {
        etextRawBindings.push({ queryTag: eq.tag, binding: b });
      }
      console.log(`[DB26] Etexts_chunks[${eq.tag}]: ${bindings.length} chunks.`);
    } catch (err) {
      console.warn(`[DB26] Etexts_chunks[${eq.tag}] warning: ${err.message}`);
    }
  }

  // Group non-Derge Etexts_chunks by rootCode (MW*), resolve MW*.jsonld titles, extract clean mantras
  const nonDergeByMw = new Map();
  for (const { queryTag, binding } of etextRawBindings) {
    const utId = String(binding?.txt?.value || '').split('/').pop() || '';
    if (!utId) continue;
    const rootCode = utId.replace(/^UT/, '').split('_')[0];
    // Exclude Derge Kangyur (22084) & Derge Tengyur (23703) for strict non-Derge dedup
    if (!rootCode || rootCode === '22084' || rootCode === '23703') continue;

    const mwId = `MW${rootCode}`;
    const rawLit = String(binding?.lit?.value || '');
    // CRITICAL: strip Lucene ↦/↤ highlight markers AND split on ∣ (U+2223) fragment delimiter!
    const cleanFragments = rawLit
      .replace(/[↦↤]/g, '')
      .split('\u2223')
      .map((f) => cleanEsukhiaDergeBody(f))
      .filter(Boolean);

    if (!nonDergeByMw.has(mwId)) {
      nonDergeByMw.set(mwId, {
        mwId,
        utIds: new Set(),
        queryTags: new Set(),
        fragments: [],
      });
    }
    const bucket = nonDergeByMw.get(mwId);
    bucket.utIds.add(utId);
    bucket.queryTags.add(queryTag);
    bucket.fragments.push(...cleanFragments);
  }

  // Resolve MW*.jsonld titles for each distinct non-Derge collection (~10–25 HTTP calls)
  const mwIds = Array.from(nonDergeByMw.keys()).sort();
  const mwTitleMap = new Map();
  await runWithConcurrency(mwIds, 3, async (mwId) => {
    try {
      const res = await fetchCachedJson(
        `https://purl.bdrc.io/resource/${mwId}.jsonld`,
        path.join(bdrcDir, 'jsonld', `${mwId}.jsonld`),
        { timeoutMs: 25000, allow404: true }
      );
      if (res.data) {
        const labels = extractBdrcLabels(res.data, mwId);
        const ewts = labels.find((l) => l.lang === 'bo-x-ewts')?.value || '';
        const bo = labels.find((l) => l.lang === 'bo')?.value || '';
        const en = labels.find((l) => l.lang === 'en')?.value || '';
        mwTitleMap.set(mwId, { ewts, bo, en });
      }
    } catch (err) {
      console.warn(`[DB26] MW label lookup failed for ${mwId}: ${err.message}`);
    }
  });

  const bdrcEtextRecords = [];
  for (const mwId of mwIds) {
    const bucket = nonDergeByMw.get(mwId);
    const meta = mwTitleMap.get(mwId) || {};
    const seenIast = new Set();
    const seenTib = new Set();
    const mantras = [];
    for (const frag of bucket.fragments) {
      const { validMantras } = extractMantrasFromCleanTibetan(frag);
      for (const m of validMantras) {
        if (!seenIast.has(m.iast) && !seenTib.has(m.tibetan)) {
          seenIast.add(m.iast);
          seenTib.add(m.tibetan);
          mantras.push(m);
        }
      }
    }
    const rawExcerptTib = safeSliceChars(
      bucket.fragments.slice(0, 3).join(' ། '),
      420
    );
    bdrcEtextRecords.push({
      id: Array.from(bucket.utIds)[0],
      mwId,
      utCount: bucket.utIds.size,
      collectionTitleEwts: meta.ewts || mwId,
      ...(meta.bo ? { collectionTitleBo: meta.bo } : {}),
      ...(meta.en ? { collectionTitleEn: meta.en } : {}),
      queryTags: Array.from(bucket.queryTags).sort(),
      sourceUrl: `https://library.bdrc.io/show/bdr:${mwId}`,
      mantras,
      rawExcerptTib,
    });
  }
  console.log(
    `[DB26] BDRC non-Derge Etexts_chunks: ${bdrcEtextRecords.length} collections, ${bdrcEtextRecords.reduce((s, r) => s + r.mantras.length, 0)} candidate mantras.`
  );

  // 5. Process ALL 2,690 Derge Tengyur works (D1109–D3785) + D1108 (texts/kangyur/D1108.txt)
  console.log('[DB26] Parsing catalog.csv & extracting mantras across all 2,690 Tengyur works + D1108...');
  const catalogCsv = fs.readFileSync(path.join(tibetanCorpusDir, 'catalog.csv'), 'utf8');
  const catalogRows = parseCsvRecords(catalogCsv);
  const targetRows = catalogRows.filter(
    (r) => r.section === 'tengyur' || r.id === 'D1108'
  );
  // Sort deterministically: D1108 first, then D1109..D3785
  targetRows.sort((a, b) => {
    const na = parseInt(a.id.replace(/^D/, ''), 10) || 0;
    const nb = parseInt(b.id.replace(/^D/, ''), 10) || 0;
    if (na !== nb) return na - nb;
    return a.id.localeCompare(b.id);
  });

  const esukhiaStotraSet = new Set(esukhiaStotraTags);
  const tengyurWorks = [];
  let rawTengyurMantrasTotal = 0;

  for (const row of targetRows) {
    const workId = row.id;
    const isD1108 = workId === 'D1108';
    const volStart = parseInt(row.vol_start, 10) || (isD1108 ? 101 : 0);
    const volEnd = parseInt(row.vol_end, 10) || volStart;
    const section = isD1108
      ? 'kangyur-toh1108'
      : volStart === 1
        ? 'tengyur-stotra'
        : 'tengyur-tantra';

    const txtPath = path.join(tibetanCorpusDir, 'texts', row.path);
    if (!fs.existsSync(txtPath)) {
      console.warn(`[DB26] Missing file for ${workId}: ${txtPath}`);
      continue;
    }

    const rawUnicode = fs.readFileSync(txtPath, 'utf8');
    // MANDATORY: Exact {D<id>} work-boundary slicing prevents D1599a -> D1600 overlap!
    const sliced = sliceExactDergeWorkBody(rawUnicode, workId);
    const cleanBody = cleanEsukhiaDergeBody(sliced);

    // Clean Sanskrit title from catalog.csv EWTS title_skt (never raw EWTS!)
    let titleSanskritIast = ewtsTitleToCleanSanskritIast(row.title_skt || '');
    if (!titleSanskritIast) {
      const sktLine = cleanBody.match(/རྒྱ་གར་སྐད་དུ[།༎\s]+([^།༎]{3,160})/);
      if (sktLine && sktLine[1]) {
        const conv = tibetanUnicodeToSanskritIast(sktLine[1]);
        if (conv) titleSanskritIast = conv.charAt(0).toUpperCase() + conv.slice(1);
      }
    }

    let mantras = [];
    let tibetanOnlyMantrasCount = 0;
    let rejectedSnippets = [];

    if (section === 'tengyur-tantra') {
      const extracted = extractMantrasFromCleanTibetan(cleanBody);
      mantras = extracted.validMantras;
      tibetanOnlyMantrasCount = extracted.rejectedTibetanOnly.length;
      rejectedSnippets = extracted.rejectedTibetanOnly.slice(0, 2);
      rawTengyurMantrasTotal += mantras.length;
    }

    const imageGroupId = !isD1108 ? w23703VolMap.get(volStart) : undefined;
    const iiifManifestUrl = imageGroupId
      ? `https://iiifpres.bdrc.io/v:bdr:${imageGroupId}/manifest`
      : undefined;

    // Build bounded verbatim Tibetan excerpt (opening + any Tibetan-only mantra fragments)
    let excerpt = safeSliceChars(cleanBody, 260);
    if (rejectedSnippets.length > 0 && mantras.length === 0) {
      excerpt = safeSliceChars(`${excerpt} ། ${rejectedSnippets.join(' ། ')}`, 360);
    }

    tengyurWorks.push({
      id: workId,
      section,
      volStart,
      volEnd,
      letter: row.letter || '',
      rktsId: row.rkts_id || '',
      bdrcInstanceId: isD1108 ? 'MW22084' : 'MW23703',
      ...(imageGroupId ? { bdrcImageGroupId: imageGroupId } : {}),
      ...(iiifManifestUrl ? { iiifManifestUrl } : {}),
      ...(section === 'tengyur-stotra' ? { esukhiaVol1Verified: esukhiaStotraSet.has(workId) } : {}),
      titleTib: sanitizeTextGlobal(row.title_tib || ''),
      titleWylie: sanitizeTextGlobal(row.title_wylie || ''),
      titleSanskritIast: sanitizeTextGlobal(titleSanskritIast),
      translatorEwts: sanitizeTextGlobal(row.translator || ''),
      charCount: parseInt(row.chars, 10) || cleanBody.length,
      sourceUrl: `https://raw.githubusercontent.com/tokushige-koyasan/tibetan-corpus/main/texts/${row.path}`,
      mantras,
      tibetanOnlyMantrasCount,
      tibetanExcerpt: excerpt,
    });
  }

  console.log(
    `[DB26] Processed ${tengyurWorks.length} Derge works (1 D1108 + ${tengyurWorks.filter((w) => w.section === 'tengyur-stotra').length} Stotras + ${tengyurWorks.filter((w) => w.section === 'tengyur-tantra').length} Tantra works); ${tengyurWorks.filter((w) => w.mantras.length > 0).length} mantra-bearing works, ${rawTengyurMantrasTotal} candidate mantras.`
  );

  // 6. Process OpenPecha-Data/P000806 (ALL 26 Nyingma Gyubum OCR-witness volumes; ZERO verse.iast!)
  console.log('[DB26] Scanning OpenPecha-Data/P000806 (26 Nyingma Gyubum OCR-witness volumes)...');
  const p806MetaText = fs.readFileSync(path.join(p000806Dir, 'P000806.opf', 'meta.yml'), 'utf8');
  const p806VolMeta = parseP000806MetaVolumes(p806MetaText);

  const nyingmaGyubumOcrVolumes = [];
  let totalOcrWitnessMantras = 0;

  for (let idx = 0; idx < p806VolMeta.length; idx++) {
    const vm = p806VolMeta[idx];
    const volId = vm.baseFile.replace(/\.txt$/i, ''); // 'v001'..'v026'
    const volNumber = parseInt(volId.replace(/^v/i, ''), 10) || idx + 1;
    const baseTxtPath = path.join(p000806Dir, 'P000806.opf', 'base', vm.baseFile);
    const paginationPath = path.join(
      p000806Dir,
      'P000806.opf',
      'layers',
      volId,
      'Pagination.yml'
    );

    const volText = fs.existsSync(baseTxtPath) ? fs.readFileSync(baseTxtPath, 'utf8') : '';
    const paginationSpans = fs.existsSync(paginationPath)
      ? parseOpenPechaPaginationYml(fs.readFileSync(paginationPath, 'utf8'))
      : [];

    const { rawMarkerSegmentsCount, ocrWitnessMantras } = scanP000806Volume(
      volText,
      paginationSpans
    );
    totalOcrWitnessMantras += ocrWitnessMantras.length;

    const imageGroupId = vm.imageGroupId || w21939VolMap.get(volNumber) || `I${6320 + volNumber}`;
    nyingmaGyubumOcrVolumes.push({
      id: volId,
      volNumber,
      bdrcWorkId: 'W21939',
      bdrcOutlineId: 'MW21518',
      imageGroupId,
      iiifManifestUrl: `https://iiifpres.bdrc.io/v:bdr:${imageGroupId}/manifest`,
      sourceUrl: `https://raw.githubusercontent.com/OpenPecha-Data/P000806/master/P000806.opf/base/${vm.baseFile}`,
      witnessQuality: 'ocr-witness',
      charCount: volText.length,
      rawMarkerSegmentsCount,
      ocrWitnessMantras,
    });
  }

  console.log(
    `[DB26] OpenPecha P000806: ${nyingmaGyubumOcrVolumes.length} vols scanned, ${totalOcrWitnessMantras} strictly filtered Tibetan OCR-witness mantras (ZERO emitted as verse.iast).`
  );

  return {
    databaseId: 'db26_bdrc_openpecha',
    fetchedAtUtc: probeDateUtc,
    bdrcAuthorityLabels,
    esukhiaVol1StotraCount: esukhiaStotraTags.length,
    w23703VolumeCount: w23703VolMap.size,
    w21939VolumeCount: w21939VolMap.size,
    mw23703OutlineCount: mw23703Outline.length,
    mw21518Outline,
    tengyurWorks,
    bdrcEtextRecords,
    nyingmaGyubumOcrVolumes,
  };
}
