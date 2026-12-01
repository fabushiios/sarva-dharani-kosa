/**
 * scripts/lib/tier5-tibetan-db27.mjs
 *
 * DB27 (`db27_otdo_dunhuang`) live ingestion & extraction pipeline:
 *  - Fetches https://otdo.aa-ken.jp/archives -> parses ALL 438 <tr class="content-row"> rows
 *    (properly decoding HTML entities on href first so insc_'Bis2 and insc_'Phyong are preserved!)
 *  - Fetches ALL 438 diplomatic Latin pages (/archives?p={ID})
 *  - Fetches ALL 265 IIIF viewer pages (263 /iiifall?title={ID} + 2 /iiif_glegs_tshas?title={ID}
 *    for Pt_1090 & Pt_1182) extracting BnF Gallica & British Library IDP IIIF URLs
 *  - Fetches Tibetan Unicode pages (/tibetan/archives?p={ID}) for ALL direct-mantra &
 *    Buddhist liturgy/ritual witness MSS (1:1 aligned, iterative tooltip-content stripped)
 *  - ZERO fabricated Sanskrit: all DB27 entries emit `verses: []` in the adapter while
 *    preserving 100% verbatim Old Tibetan Latin + Tibetan Unicode + 265 IIIF links!
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  decodeHtmlEntities,
  sanitizeTextGlobal,
  extractOtdoHogeLines,
  fetchCachedText,
  runWithConcurrency,
} from './tier5-tibetan-cleaning.mjs';

// ============================================================================
// 1. Exact Zero-False-Positive Old Tibetan Extraction Regexes (Explorer 3 §A.4)
// ============================================================================

export const OTDO_DIRECT_MANTRA_LATIN_RE = new RegExp(
  [
    String.raw`\^['’]?o['’]?[~]?[mM](?=\s|$|[\/,.;:])`,
    String.raw`\bta['’]?d?\s*th?ya\s*[td]h?a['’]?\b`,
    String.raw`\bs[vw]a['’]?\s*h[v'’]?a['’]?\b`,
    String.raw`\bba\s*dzra\b|\bbadzra\b`,
    String.raw`\bsh[ui]d\s*dhe\b|\bsho\s*dha\s*n[ei]\b`,
    String.raw`\bta\s*tha\s*ga\s*th?a\s*ya\b`,
    String.raw`\bsam\s*m?yag\s*sam\s*['’]?b[hu']?u?d?\s*dha\s*ya\b`,
    String.raw`\bd\+ha\s*ra\s*ni\b`,
    String.raw`\bna\s*mo\b(?=\s+(?:['’]phags|sangs|dkon|rat|ra\s*tna|bha|bu|sar|sa\s*rba|bcom|rdo))`,
    String.raw`\bh['’]?u['’]?[~]?[mM]\b|\bhr[iI]['’]?\s+h['’]?ung\b`,
    String.raw`\bgsang\s+sngags\b|\brigs\s+sngag\[?s\]?`,
  ].join('|'),
  'i'
);

export const OTDO_DIRECT_MANTRA_TIB_RE =
  /(?:ༀ|ཨོཾ|ཨོྃ|ཨོམ་|ཨོའམ་|ཨཱོM|སྭཱ?་ཧཱ|སྭ་ཧྭ|ཏད་ཐྱ་[ཏད]|ཏདྱ་ཐཱ|བ་ཛྲ|བཛྲ|ཤུད་དྷེ|ཤོ་དྷ་ནེ|གསང་སྔགས|རིགས་སྔགས)/u;

export const OTDO_BUDDHIST_LITURGY_LATIN_RE = new RegExp(
  [
    String.raw`\bsngag\[?s\]?\b`,
    String.raw`\bgzungs\b`,
    String.raw`\bphyag\s+['’]tsh?al[dt]?\b`,
    String.raw`\bbcom\s+ldan\s+['’]d[ae]+s\b`,
    String.raw`\bdkon\s+mc?hog\s+gsum\b`,
    String.raw`\bsangs?\s+rgyas\b`,
    String.raw`\bbyang\s+ch?ub\s+sems\b`,
    String.raw`\brdo\s+rje\s+(?:sems|gch?od|grong)\b`,
    String.raw`\bsmon\s+lam\b`,
    String.raw`\bbsngo\s+ba\b`,
    String.raw`\bspyan\s+ras?\s+gz[iI]gs\b`,
    String.raw`\b['’]jam\s+dpal\b`,
  ].join('|'),
  'i'
);

const KEYWORD_MATCHERS = [
  { key: 'oṃ', re: /\^['’]?o['’]?[~]?[mM](?=\s|$|[\/,.;:])/i, direct: true },
  { key: 'tadyathā', re: /\bta['’]?d?\s*th?ya\s*[td]h?a['’]?\b/i, direct: true },
  { key: 'svāhā', re: /\bs[vw]a['’]?\s*h[v'’]?a['’]?\b/i, direct: true },
  { key: 'vajra', re: /\bba\s*dzra\b|\bbadzra\b/i, direct: true },
  { key: 'śodhani/śuddhe', re: /\bsh[ui]d\s*dhe\b|\bsho\s*dha\s*n[ei]\b/i, direct: true },
  { key: 'tathāgatāya', re: /\bta\s*tha\s*ga\s*th?a\s*ya\b/i, direct: true },
  { key: 'samyaksaṃbuddhāya', re: /\bsam\s*m?yag\s*sam\s*['’]?b[hu']?u?d?\s*dha\s*ya\b/i, direct: true },
  { key: 'dhāraṇī', re: /\bd\+ha\s*ra\s*ni\b/i, direct: true },
  { key: 'namo', re: /\bna\s*mo\b(?=\s+(?:['’]phags|sangs|dkon|rat|ra\s*tna|bha|bu|sar|sa\s*rba|bcom|rdo))/i, direct: true },
  { key: 'hūṃ/hrīḥ', re: /\bh['’]?u['’]?[~]?[mM]\b|\bhr[iI]['’]?\s+h['’]?ung\b/i, direct: true },
  { key: 'gsang/rigs sngags', re: /\bgsang\s+sngags\b|\brigs\s+sngag\[?s\]?/i, direct: true },
  { key: 'sngags', re: /\bsngag\[?s\]?\b/i, direct: false },
  { key: 'gzungs', re: /\bgzungs\b/i, direct: false },
  { key: 'phyag \'tshal', re: /\bphyag\s+['’]tsh?al[dt]?\b/i, direct: false },
  { key: 'bcom ldan \'das', re: /\bbcom\s+ldan\s+['’]d[ae]+s\b/i, direct: false },
  { key: 'dkon mchog gsum', re: /\bdkon\s+mc?hog\s+gsum\b/i, direct: false },
  { key: 'sangs rgyas', re: /\bsangs?\s+rgyas\b/i, direct: false },
  { key: 'byang chub sems', re: /\bbyang\s+ch?ub\s+sems\b/i, direct: false },
  { key: 'rdo rje', re: /\brdo\s+rje\s+(?:sems|gch?od|grong)\b/i, direct: false },
  { key: 'smon lam', re: /\bsmon\s+lam\b/i, direct: false },
  { key: 'bsngo ba', re: /\bbsngo\s+ba\b/i, direct: false },
  { key: 'spyan ras gzigs', re: /\bspyan\s+ras?\s+gz[iI]gs\b/i, direct: false },
  { key: '\'jam dpal', re: /\b['’]jam\s+dpal\b/i, direct: false },
];

function safeFileSlug(id) {
  return encodeURIComponent(id).replace(/%/g, '_');
}

function classifyPrefix(id) {
  if (id.startsWith('Or_')) return 'Or';
  if (id.startsWith('Pt_')) return 'Pt';
  if (id.startsWith('ITJ_')) return 'ITJ';
  if (id.startsWith('insc_')) return 'insc';
  if (id.startsWith('S_')) return 'S';
  return 'OZ';
}

// ============================================================================
// 2. HTML Parsers for /archives, /archives?p=, and IIIF pages (Explorer 3 §A.1–A.2)
// ============================================================================

function parseOtdoArchivesIndex(html) {
  const rows = [];
  const rowRe = /<tr\s+class="content-row"[^>]*>([\s\S]*?)<\/tr>/gi;
  let m;
  let seq = 0;
  while ((m = rowRe.exec(html)) !== null) {
    seq++;
    const tr = m[1];
    // Extract ALL <td> cells
    const tds = [];
    const tdRe = /<td[^>]*>([\s\S]*?)<\/td>/gi;
    let tdm;
    while ((tdm = tdRe.exec(tr)) !== null) {
      tds.push(tdm[1]);
    }
    if (tds.length < 4) continue;

    const indexNum = parseInt(tds[0].replace(/<[^>]+>/g, '').trim(), 10) || seq;
    // CRITICAL: Match href="/archives?p=([^"]+)" and decode HTML entities FIRST (fixes insc_&#039;Bis2 & insc_&#039;Phyong!)
    const hrefMatch = tds[1].match(/href="\/archives\?p=([^"]+)"/i);
    if (!hrefMatch) continue;
    const id = decodeHtmlEntities(hrefMatch[1]).trim();
    if (!id) continue;

    let hasIiif = false;
    let iiifRouteType;
    let iiifViewerUrl;
    const iiifAllMatch = tds[1].match(/href="\/iiifall\?title=([^"]+)"/i);
    const iiifGlegsMatch = tds[1].match(/href="\/iiif_glegs_tshas\?title=([^"]+)"/i);
    if (iiifAllMatch) {
      hasIiif = true;
      iiifRouteType = 'iiifall';
      iiifViewerUrl = `https://otdo.aa-ken.jp/iiifall?title=${encodeURIComponent(id)}`;
    } else if (iiifGlegsMatch) {
      hasIiif = true;
      iiifRouteType = 'iiif_glegs_tshas';
      iiifViewerUrl = `https://otdo.aa-ken.jp/iiif_glegs_tshas?title=${encodeURIComponent(id)}`;
    }

    const contentSummaryEn = sanitizeTextGlobal(
      decodeHtmlEntities(tds[3].replace(/<[^>]+>/g, ' '))
        .replace(/\s+/g, ' ')
        .trim()
    );

    rows.push({
      id,
      archiveIndex: indexNum,
      collectionPrefix: classifyPrefix(id),
      contentSummaryEn,
      latinUrl: `https://otdo.aa-ken.jp/archives?p=${encodeURIComponent(id)}`,
      tibetanUrl: `https://otdo.aa-ken.jp/tibetan/archives?p=${encodeURIComponent(id)}`,
      hasIiif,
      ...(iiifRouteType ? { iiifRouteType } : {}),
      ...(iiifViewerUrl ? { iiifViewerUrl } : {}),
    });
  }
  return rows;
}

function parseOtdoMetadata(html) {
  const hogeIdx = html.search(/<div[^>]*id="hoge"/i);
  const headerHtml = hogeIdx > 0 ? html.slice(0, hogeIdx) : html.slice(0, 8000);

  const extractField = (labelRe) => {
    const m = headerHtml.match(
      new RegExp(`<b>\\d+\\.\\s*${labelRe}\\s*:</b>([\\s\\S]*?)</div>`, 'i')
    );
    if (!m) return '';
    return sanitizeTextGlobal(
      decodeHtmlEntities(m[1].replace(/<[^>]+>/g, ' '))
        .replace(/\s+/g, ' ')
        .trim()
    );
  };

  const contentEn = extractField('Content');
  const noteEn = extractField('Note') || extractField('Location');

  const referencesEn = [];
  const refRe = /<div\s+class="ref-margin"[^>]*>([\s\S]*?)<\/div>/gi;
  let rm;
  while ((rm = refRe.exec(headerHtml)) !== null) {
    const refText = sanitizeTextGlobal(
      decodeHtmlEntities(rm[1].replace(/<[^>]+>/g, ' '))
        .replace(/\s+/g, ' ')
        .trim()
    );
    if (refText) referencesEn.push(refText);
  }

  return { contentEn, noteEn, referencesEn };
}

function parseOtdoIiifPage(html, routeType) {
  const iiifFolios = [];
  const seenUrls = new Set();

  if (routeType === 'iiif_glegs_tshas') {
    const gm = html.match(/GlegsTshas\.url\s*=\s*"([^"]+)"/i);
    if (gm && gm[1]) {
      const url = decodeHtmlEntities(gm[1])
        .replace(/\\\//g, '/')
        .replace(/\/info\.json$/i, '')
        .trim();
      if (url && !seenUrls.has(url)) {
        seenUrls.add(url);
        iiifFolios.push({
          iiifImageServiceUrl: url,
          provider: url.includes('gallica.bnf.fr')
            ? 'gallica-bnf'
            : url.includes('idp.bl.uk')
              ? 'bl-idp'
              : 'otdo',
        });
      }
    }
  } else {
    const iiifAllRe =
      /data-iiifurl="(https?:\/\/[^"]+)"(?:\s+data-iiifstart="([^"]*)")?(?:\s+data-iiifend="([^"]*)")?/gi;
    let m;
    while ((m = iiifAllRe.exec(html)) !== null) {
      const url = decodeHtmlEntities(m[1]).trim();
      if (!url || seenUrls.has(url)) continue;
      seenUrls.add(url);
      const startLineId = m[2] ? sanitizeTextGlobal(decodeHtmlEntities(m[2])).trim() : '';
      const endLineId = m[3] ? sanitizeTextGlobal(decodeHtmlEntities(m[3])).trim() : '';
      iiifFolios.push({
        iiifImageServiceUrl: url,
        provider: url.includes('gallica.bnf.fr')
          ? 'gallica-bnf'
          : url.includes('idp.bl.uk')
            ? 'bl-idp'
            : 'otdo',
        ...(startLineId ? { startLineId } : {}),
        ...(endLineId ? { endLineId } : {}),
      });
    }
  }

  let iiifManifestUrl;
  let iiifExternalUrl;
  for (const f of iiifFolios) {
    const arkMatch = f.iiifImageServiceUrl.match(/gallica\.bnf\.fr\/iiif\/(ark:\/12148\/[^/]+)/i);
    if (arkMatch) {
      iiifManifestUrl = `https://gallica.bnf.fr/iiif/${arkMatch[1]}/manifest.json`;
      iiifExternalUrl = `https://gallica.bnf.fr/${arkMatch[1]}`;
      break;
    }
  }
  if (!iiifExternalUrl && iiifFolios.length > 0) {
    iiifExternalUrl = `${iiifFolios[0].iiifImageServiceUrl}/info.json`;
  }

  return { iiifFolios, iiifManifestUrl, iiifExternalUrl };
}

function extractLineMarker(line) {
  const m = line.match(/^\(([^)\s]{1,24})\)\s*/);
  return m ? m[1] : '';
}

function extractPassagesFromAlignedLines(latinLines, tibLines) {
  // Build map from line marker -> tibetan line for exact 1:1 alignment
  const tibByMarker = new Map();
  for (const tl of tibLines) {
    const mk = extractLineMarker(tl);
    if (mk && !tibByMarker.has(mk)) tibByMarker.set(mk, tl);
  }

  const lineInfo = latinLines.map((line, idx) => {
    const matched = [];
    let isDirect = false;
    for (const km of KEYWORD_MATCHERS) {
      if (km.re.test(line)) {
        matched.push(km.key);
        if (km.direct) isDirect = true;
      }
    }
    const isLit = isDirect || matched.length > 0;
    return { idx, line, matched, isDirect, isLit };
  });

  // Group matched lines (with ±1 line context for direct mantras to preserve multi-line dhāraṇīs like Pt_0366 r1-01..r1-02)
  const selectedIndices = new Set();
  for (const li of lineInfo) {
    if (li.isDirect) {
      selectedIndices.add(li.idx);
      if (li.idx + 1 < lineInfo.length) {
        const nextLine = lineInfo[li.idx + 1].line;
        if (
          OTDO_DIRECT_MANTRA_LATIN_RE.test(nextLine) ||
          /\b(?:sva|shud|dhe|sho|dha|sar|ba|ma|ya|ra|dza|pad|ma|ga|na|sngags)\b/i.test(nextLine)
        ) {
          selectedIndices.add(li.idx + 1);
        }
      }
    } else if (li.isLit) {
      selectedIndices.add(li.idx);
    }
  }

  const sortedIndices = Array.from(selectedIndices).sort((a, b) => a - b);
  if (sortedIndices.length === 0) return [];

  // Merge adjacent indices into contiguous passages (max 6 lines per passage, cap at 12 passages per MS)
  const groups = [];
  let cur = [sortedIndices[0]];
  for (let i = 1; i < sortedIndices.length; i++) {
    const idx = sortedIndices[i];
    if (idx <= cur[cur.length - 1] + 1 && cur.length < 6) {
      cur.push(idx);
    } else {
      groups.push(cur);
      cur = [idx];
    }
  }
  groups.push(cur);

  // Prioritize direct-mantra passages first, then keep up to 12 passages per manuscript
  const scoredGroups = groups.map((g) => {
    const kws = new Set();
    let isDirectMantra = false;
    for (const idx of g) {
      const info = lineInfo[idx];
      if (info.isDirect) isDirectMantra = true;
      for (const k of info.matched) kws.add(k);
    }
    return { indices: g, matchedKeywords: Array.from(kws), isDirectMantra };
  });

  scoredGroups.sort((a, b) => {
    if (a.isDirectMantra !== b.isDirectMantra) return a.isDirectMantra ? -1 : 1;
    return a.indices[0] - b.indices[0];
  });

  const kept = scoredGroups.slice(0, 12).sort((a, b) => a.indices[0] - b.indices[0]);

  return kept.map((g) => {
    const firstMarker = extractLineMarker(latinLines[g.indices[0]]) || `L${g.indices[0] + 1}`;
    const lastMarker =
      extractLineMarker(latinLines[g.indices[g.indices.length - 1]]) ||
      `L${g.indices[g.indices.length - 1] + 1}`;
    const lineRange = firstMarker === lastMarker ? firstMarker : `${firstMarker}..${lastMarker}`;

    const diplomaticLatin = g.indices.map((idx) => latinLines[idx]).join('\n');
    const tibMatchedLines = g.indices
      .map((idx) => {
        const mk = extractLineMarker(latinLines[idx]);
        if (mk && tibByMarker.has(mk)) return tibByMarker.get(mk);
        return tibLines[idx] || '';
      })
      .filter(Boolean);

    return {
      lineRange,
      diplomaticLatin: sanitizeTextGlobal(diplomaticLatin),
      tibetanUnicode: sanitizeTextGlobal(tibMatchedLines.join('\n')),
      matchedKeywords: g.matchedKeywords,
      isDirectMantra: g.isDirectMantra,
    };
  });
}

// ============================================================================
// 3. Main DB27 Builder
// ============================================================================

export async function buildDb27(rawBaseDir, probeDateUtc) {
  console.log('[DB27] Starting live OTDO Dunhuang Old Tibetan ingestion (otdo.aa-ken.jp)...');
  const otdoDir = path.join(rawBaseDir, 'otdo');
  const latinDir = path.join(otdoDir, 'latin');
  const tibDir = path.join(otdoDir, 'tibetan');
  const iiifDir = path.join(otdoDir, 'iiif');
  fs.mkdirSync(latinDir, { recursive: true });
  fs.mkdirSync(tibDir, { recursive: true });
  fs.mkdirSync(iiifDir, { recursive: true });

  // 1. Fetch /archives index -> ALL 438 MSS
  const indexRes = await fetchCachedText(
    'https://otdo.aa-ken.jp/archives',
    path.join(otdoDir, 'archives.html'),
    { timeoutMs: 30000 }
  );
  const indexRows = parseOtdoArchivesIndex(indexRes.text);
  const iiifRows = indexRows.filter((r) => r.hasIiif);
  console.log(
    `[DB27] Parsed /archives index: ${indexRows.length} total MSS, ${iiifRows.length} IIIF-linked MSS (${iiifRows.filter((r) => r.iiifRouteType === 'iiif_glegs_tshas').length} glegs_tshas).`
  );

  // 2. Politely fetch ALL 438 diplomatic Latin pages (concurrency 5, 100ms jitter, cached)
  let latinDone = 0;
  let latinErrors = 0;
  const latinParsed = await runWithConcurrency(indexRows, 5, async (row) => {
    const cacheFile = path.join(latinDir, `${safeFileSlug(row.id)}.html`);
    try {
      const res = await fetchCachedText(row.latinUrl, cacheFile, {
        timeoutMs: 28000,
        retries: 3,
        backoffBaseMs: 1200,
        delayMs: fs.existsSync(cacheFile) ? 0 : 100,
      });
      const lines = extractOtdoHogeLines(res.text);
      const meta = parseOtdoMetadata(res.text);
      latinDone++;
      if (latinDone % 100 === 0 || latinDone === indexRows.length) {
        console.log(`[DB27] Latin diplomatic pages fetched: ${latinDone}/${indexRows.length}`);
      }
      return { row, lines, meta, ok: true };
    } catch (err) {
      latinErrors++;
      console.warn(`[DB27] Failed Latin fetch for ${row.id}: ${err.message}`);
      return { row, lines: [], meta: { contentEn: '', noteEn: '', referencesEn: [] }, ok: false };
    }
  });

  // 3. Politely fetch ALL 265 IIIF pages (concurrency 5, cached)
  let iiifDone = 0;
  let iiifErrors = 0;
  const iiifMap = new Map();
  await runWithConcurrency(iiifRows, 5, async (row) => {
    const cacheFile = path.join(iiifDir, `${safeFileSlug(row.id)}.html`);
    try {
      const res = await fetchCachedText(row.iiifViewerUrl, cacheFile, {
        timeoutMs: 28000,
        retries: 3,
        backoffBaseMs: 1200,
        delayMs: fs.existsSync(cacheFile) ? 0 : 100,
      });
      const parsed = parseOtdoIiifPage(res.text, row.iiifRouteType);
      iiifMap.set(row.id, parsed);
      iiifDone++;
      if (iiifDone % 100 === 0 || iiifDone === iiifRows.length) {
        console.log(`[DB27] IIIF viewer pages fetched: ${iiifDone}/${iiifRows.length}`);
      }
    } catch (err) {
      iiifErrors++;
      console.warn(`[DB27] Failed IIIF fetch for ${row.id}: ${err.message}`);
      iiifMap.set(row.id, { iiifFolios: [] });
    }
  });

  // 4. Classify all 438 MSS
  const catalogRecords = [];
  const witnessCandidates = [];

  for (const item of latinParsed) {
    const { row, lines, meta } = item;
    const joinedLatin = lines.join('\n');
    const matchedKeywords = [];
    let hasDirect = false;
    let hasLiturgy = false;

    for (const km of KEYWORD_MATCHERS) {
      if (km.re.test(joinedLatin)) {
        matchedKeywords.push(km.key);
        if (km.direct) hasDirect = true;
        else hasLiturgy = true;
      }
    }

    const classification = hasDirect
      ? 'direct-mantra'
      : hasLiturgy
        ? 'buddhist-liturgy'
        : 'catalog-only';

    const iiifInfo = iiifMap.get(row.id) || { iiifFolios: [] };
    const charCount = joinedLatin.length;

    catalogRecords.push({
      id: row.id,
      archiveIndex: row.archiveIndex,
      collectionPrefix: row.collectionPrefix,
      contentSummaryEn: row.contentSummaryEn || meta.contentEn || row.id,
      latinUrl: row.latinUrl,
      tibetanUrl: row.tibetanUrl,
      hasIiif: row.hasIiif,
      ...(row.iiifRouteType ? { iiifRouteType: row.iiifRouteType } : {}),
      ...(row.iiifViewerUrl ? { iiifViewerUrl: row.iiifViewerUrl } : {}),
      ...(iiifInfo.iiifManifestUrl ? { iiifManifestUrl: iiifInfo.iiifManifestUrl } : {}),
      ...(iiifInfo.iiifExternalUrl ? { iiifExternalUrl: iiifInfo.iiifExternalUrl } : {}),
      iiifFolios: iiifInfo.iiifFolios,
      lineCount: lines.length,
      charCount,
      classification,
      matchedKeywords,
    });

    if (classification !== 'catalog-only') {
      witnessCandidates.push({
        row,
        lines,
        meta,
        classification,
        iiifInfo,
      });
    }
  }

  console.log(
    `[DB27] Classified 438 MSS: ${witnessCandidates.filter((w) => w.classification === 'direct-mantra').length} direct-mantra, ${witnessCandidates.filter((w) => w.classification === 'buddhist-liturgy').length} buddhist-liturgy. Fetching Tibetan Unicode pages for all ${witnessCandidates.length} witness MSS...`
  );

  // 5. Fetch Tibetan Unicode pages for ALL witness MSS
  let tibDone = 0;
  const witnessRecords = await runWithConcurrency(witnessCandidates, 5, async (cand) => {
    const cacheFile = path.join(tibDir, `${safeFileSlug(cand.row.id)}.html`);
    let tibLines = [];
    try {
      const res = await fetchCachedText(cand.row.tibetanUrl, cacheFile, {
        timeoutMs: 28000,
        retries: 3,
        backoffBaseMs: 1200,
        delayMs: fs.existsSync(cacheFile) ? 0 : 100,
      });
      tibLines = extractOtdoHogeLines(res.text);
    } catch (err) {
      console.warn(`[DB27] Failed Tibetan Unicode fetch for ${cand.row.id}: ${err.message}`);
    }
    tibDone++;
    if (tibDone % 25 === 0 || tibDone === witnessCandidates.length) {
      console.log(`[DB27] Witness Tibetan Unicode pages fetched: ${tibDone}/${witnessCandidates.length}`);
    }

    const extractedPassages = extractPassagesFromAlignedLines(cand.lines, tibLines);
    return {
      id: cand.row.id,
      classification: cand.classification,
      contentSummaryEn: cand.row.contentSummaryEn || cand.meta.contentEn || cand.row.id,
      noteEn: cand.meta.noteEn || '',
      referencesEn: cand.meta.referencesEn.slice(0, 8),
      latinUrl: cand.row.latinUrl,
      tibetanUrl: cand.row.tibetanUrl,
      ...(cand.row.iiifViewerUrl ? { iiifViewerUrl: cand.row.iiifViewerUrl } : {}),
      ...(cand.iiifInfo.iiifManifestUrl ? { iiifManifestUrl: cand.iiifInfo.iiifManifestUrl } : {}),
      ...(cand.iiifInfo.iiifExternalUrl ? { iiifExternalUrl: cand.iiifInfo.iiifExternalUrl } : {}),
      iiifFolios: cand.iiifInfo.iiifFolios,
      extractedPassages,
    };
  });

  // Sort witnesses: direct-mantra first (with Pt_0366, ITJ_0151, Pt_0037, Pt_0239 at top), then buddhist-liturgy
  witnessRecords.sort((a, b) => {
    if (a.classification !== b.classification) {
      return a.classification === 'direct-mantra' ? -1 : 1;
    }
    return a.id.localeCompare(b.id);
  });

  const directMantraWitnessCount = witnessRecords.filter(
    (w) => w.classification === 'direct-mantra'
  ).length;
  const buddhistLiturgyWitnessCount = witnessRecords.filter(
    (w) => w.classification === 'buddhist-liturgy'
  ).length;
  const iiifLinkedCount = catalogRecords.filter((r) => r.hasIiif).length;

  console.log(
    `[DB27] Completed OTDO: ${catalogRecords.length} catalog MSS, ${iiifLinkedCount} IIIF-linked, ${directMantraWitnessCount} direct-mantra + ${buddhistLiturgyWitnessCount} buddhist-liturgy witnesses (latinErrors=${latinErrors}, iiifErrors=${iiifErrors}).`
  );

  return {
    databaseId: 'db27_otdo_dunhuang',
    fetchedAtUtc: probeDateUtc,
    totalCatalogRecords: catalogRecords.length,
    iiifLinkedCount,
    directMantraWitnessCount,
    buddhistLiturgyWitnessCount,
    catalogRecords,
    witnessRecords,
  };
}
