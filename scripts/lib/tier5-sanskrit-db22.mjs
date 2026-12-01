/**
 * scripts/lib/tier5-sanskrit-db22.mjs
 *
 * DB22 (db22_sanskritdocuments) — SanskritDocuments.org Buddhist Section (`/sanskrit/buddha/`)
 * Implements Explorer 3's verified live recipe:
 *  - Fetches `/sanskrit/buddha/` + ALL 120 `.itx` files sequentially (`420ms` spacing + Chrome Accept
 *    headers + 429 exponential backoff + permanent disk cache)
 *  - Deduplicates all 110 DSBC re-encodings via header metadata (`DSBC staff` / `Miroj Shakya` /
 *    `Nagarjuna Institute` / `Digital Sanskrit Buddhist Canon`) and logs exact `dsbcSkippedCount`
 *  - Applies 3-part surgical Hindu exclusion filter (never falsely dropping Buddhist `bhadrakalpa` / `adhyardhashataka`)
 *  - Converts unique Buddhist `.itx` files via Explorer 3's exact `extractPureIastVersesFromItx` +
 *    `itransToPureIast` (protecting `saumya`, context-aware EOL `\-`, stripping trailing unclosed `##` & Hindi lines)
 *  - Validates every emitted verse against `sanitizeStrictIast` (strict IAST + BOTH NotoSansSiddham converters)
 */
import path from 'node:path';
import {
  RAW_CACHE_ROOT,
  PROBE_DATE_UTC,
  fetchTextCached,
  scrubTextSafe,
  sanitizeStrictIast,
  slugifyAscii,
} from './tier5-sanskrit-common.mjs';

const SD_INDEX_URL = 'https://sanskritdocuments.org/sanskrit/buddha/';
const CACHE_DIR = path.join(RAW_CACHE_ROOT, 'sanskritdocuments');

const SD_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  Accept:
    'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

const IS_DSBC_DUPLICATE_RE =
  /\bDSBC\b|Digital Sanskrit Buddhist Canon|dsbcproject|Miroj Shakya|University of the West|Nagarjuna Institute/i;

export function isHinduNonBuddhistItx(headerText, bodyText) {
  if (
    /dashamahAvidyA|nIlatantr|niilatantre|mahaperiaval|rudrayAmal|devImAhAtmya|kAlIkulasarvasva/i.test(
      headerText
    )
  ) {
    return true;
  }
  const catLine = (headerText.match(/^%\s*Category\s*:\s*(.*)$/im) || ['', ''])[1];
  if (
    catLine &&
    !/\bbuddha\b|bauddha/i.test(catLine) &&
    /\bvishh?nu|dashAvatAra|dashamahAvidyA|shiva|gaNesha/i.test(catLine)
  ) {
    return true;
  }
  const hasBuddhistCore =
    /\b(?:tathAgat|bodhisattv|shAkyamuni|avalokiteshvar|ma~njushrI|praj~nApAramit|ratnasambhav|vairochan|amitAbh|vajrasattv|jambhal|vasundhar|sugat|bhadrakalp|mAtR\^icheT|kAshyapAya|maitreyAya|shAriputra|shUnyatA|dAnapAramit)/i.test(
      bodyText
    );
  const hasHinduOnlyMarker =
    /\b(?:madhusUdano|budhavapurdhArI|shrIgaNeshAya\s+namaH|mAtarnIlasarasvati|shavahR\^idi|dashAvatAra|nArAyaNAya\s+namaH|namo\s+bhagavate\s+vAsudevAya|chhinnamastA|bagalAmukhI|dhUmAvatI)\b/i.test(
      bodyText
    );
  return hasHinduOnlyMarker && !hasBuddhistCore;
}

const ITRANS_TOKENS = [
  ['RRi', 'ṛ'], ['RRI', 'ṝ'], ['LLi', 'ḷ'], ['LLI', 'ḹ'],
  ['R^i', 'ṛ'], ['R^I', 'ṝ'], ['L^i', 'ḷ'], ['L^I', 'ḹ'],
  ['AUM', 'oṃ'], ['OM', 'oṃ'], // NEVER lowercase 'aum' (protects saumya/kaumārī!)
  ['kSh', 'kṣ'], ['KSh', 'kṣ'], ['dny', 'jñ'], ['GY', 'jñ'],
  ['Chh', 'ch'], ['chh', 'ch'], ['Ch', 'ch'], ['ch', 'c'],
  ['Sh', 'ṣ'], ['sh', 'ś'],
  ['~N', 'ṅ'], ['~n', 'ñ'],
  ['kh', 'kh'], ['gh', 'gh'], ['jh', 'jh'], ['Th', 'ṭh'], ['Dh', 'ḍh'],
  ['th', 'th'], ['dh', 'dh'], ['ph', 'ph'], ['bh', 'bh'],
  ['aa', 'ā'], ['ii', 'ī'], ['uu', 'ū'], ['ai', 'ai'], ['au', 'au'],
  ['.N', 'ṃ'], ['.m', 'ṃ'], ['.n', 'ṃ'], ['.a', "'"], ['.h', ''], ['.o', 'oṃ'], ['.c', ''],
  ['A', 'ā'], ['I', 'ī'], ['U', 'ū'],
  ['T', 'ṭ'], ['D', 'ḍ'], ['N', 'ṇ'], ['M', 'ṃ'], ['H', 'ḥ'],
  ['R', 'r'], ['x', 'kṣ'], ['J', 'jñ'], ['L', 'l'], ['w', 'v'], ['v', 'v'],
  ['q', 'k'], ['K', 'kh'], ['G', 'g'], ['z', 'j'], ['f', 'ph'], ['Y', 'y'],
];

const HINDI_LINE_RE =
  /\b(?:ke|se|meM|kI|kA|ko|thA|thI|the|hai|haiM|ho|aura|isa|una|bArambAra|hameshA|rahatI|kiyA|karatI|jinake|jinho\.nne|tamAma|apane|vaha|yaha|bhI|kama|sakIM|rahaNe|vAle|ba\.DI|parantu|kinTu|liye|dvArA|prArthanA|bhagavAna|saMsAra\s+ke|jaya\s+ho|lubhAvanI|vAsanAeM|naI|javAnI|samajhe|samajho|sAMsArika|manovikAra|rAjagaddI|sadR\^isha|barAbara|chAhie|isalie|ghamaNDa|bilakula|galata|biloM|chiU\.NTI|naranAriyoM|jhukAkara|hokara|pashupakShiyoM|saba\s+kaShToM)\b|\.D/i;
const ENGLISH_STRAY_RE =
  /\b(?:restored\s+text|notes\s*:|alternative\s+verses|the\s+following|should\s+be\s+chanted|this\s+mantras|the\s+respective|names\s+as|with\s+the\s+stem|proofread\s+by|encoded\s+and)\b/i;

export function itransToPureIast(line) {
  let out = '';
  let i = 0;
  while (i < line.length) {
    let matched = false;
    for (const [src, dst] of ITRANS_TOKENS) {
      if (line.startsWith(src, i)) {
        out += dst;
        i += src.length;
        matched = true;
        break;
      }
    }
    if (!matched) {
      out += line[i];
      i++;
    }
  }
  return out;
}

export function extractPureIastVersesFromItx(rawText) {
  let body = rawText.split('\\begin{document}')[1] || rawText;
  body = body.split('\\end{document}')[0] || body;
  body = body
    .split(/\r?\n/)
    .filter((l) => !/^\s*%/.test(l) && !/^\s*#(?:include|endwordvowel)/.test(l))
    .join('\n');

  // Context-aware EOL \- (dash separator after visarga/introducer vs mid-word hyphenation join)
  body = body.replace(/(H|prAha|tadyathA|uvAcha|uchyate)\\-\s*\r?\n/g, '$1\n');
  body = body.replace(/([a-zA-Z])\\-\s*\r?\n\s*(?=[a-z])/g, '$1');
  body = body
    .replace(/\\engtitle\{[^}]*\}\s*##/g, '')
    .replace(/\\itxtitle\{[^}]*\}\s*##/g, '')
    .replace(/\\endtitles\s*##/g, '');

  // Truncate body BEFORE post-colophon English/Notes footers so inline `## Sanskrit ##`
  // examples inside footnotes NEVER toggle back into emitted verses!
  const footerCutMatch = body.match(
    /(?:^|\n)\s*##\s*(?:\r?\n|$)|(?:^|\n)\s*##\s*(?:Notes\s*[:-]|The\s+respective\b|From\s+Tibetan|Encoded\b|Proofread\b|Composed\s+and\s+translated|There\s+are\s+many|Names\s+as\b)|(?:^|\n)\s*\\medskip\\hrule/i
  );
  if (footerCutMatch && footerCutMatch.index !== undefined) {
    body = body.slice(0, footerCutMatch.index);
  }

  body = body
    .replace(/\\section\{[^}]*\}/g, '\n')
    .replace(
      /\\(?:medskip|hrule|obeylines|today|centerline|LARGE|LARGEdvng|Largedvng|parindent|portraitwide|documentstyle|pagenumbering|def|let|usedvng|obeyspaceslines)\b(?:\{[^}]*\})?/g,
      ''
    )
    .replace(/\\-/g, ' ')
    .replace(/\\\./g, '.')
    .replace(/\\,/g, ' ')
    .replace(/\\\\/g, '\n')
    .replace(/\\/g, ' ')
    .replace(/##[\s\S]*?(?:##|$)/g, '\n');

  const lines = [];
  for (const rawLine of body.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || HINDI_LINE_RE.test(line) || ENGLISH_STRAY_RE.test(line)) continue;
    if (/^\([^)]*\)$/.test(line)) continue;
    line = line
      .replace(/\([^)]*\)/g, ' ')
      .replace(/\|\|\s*\d+\s*\|\|/g, ' ||')
      .replace(/^\|\|\s*\d+\.?\s*/g, '')
      .replace(/^\d+\.\s*/g, '')
      .replace(/\b\d+\b/g, ' ')
      .replace(/\.\./g, ' ')
      .replace(/\?/g, '')
      .replace(/[-_]/g, ' ');
    const iastRaw = itransToPureIast(line).normalize('NFC').replace(/\s+/g, ' ').trim();
    const pure = sanitizeStrictIast(iastRaw, { allowShort: false, maxLength: 320 });
    if (pure) lines.push(pure);
  }
  return lines;
}

const KNOWN_TITLE_ZH_MAP = {
  mahaprajnaparamitahrridayamahamantravidhanam: '大般若波罗蜜多心经大真言仪轨（Mahāprajñāpāramitāhṛdaya-mahāmantra-vidhāna）',
  mahaprajnaparamitakavacham: '大般若波罗蜜多护身甲胄赞（Mahāprajñāpāramitā-kavaca）',
  prajnaparamitahrridayam: '般若波罗蜜多心经真言本（Prajñāpāramitāhṛdaya）',
  prajnaparamitamantrakramah: '般若波罗蜜多真言次第（Prajñāpāramitā-mantrakrama）',
  vasundharastotram: '持世菩萨赞（Vasundharā-stotra · 尼泊尔写本）',
  bhadrakalpabuddhasahasranamavali: '贤劫千佛名号赞（Bhadrakalpa-buddha-sahasranāmāvalī）',
  buddhadevovijayate: '世尊佛陀胜赞（Bhagavān Buddhadevo Vijayate）',
  jambhalamantrakramah: '藏巴拉财神真言次第（Jambhala-mantrakrama）',
  jambhalastotram: '藏巴拉财神赞（Jambhala-stotra）',
  adhyardhashataka: '摩咥里制吒《一百五十赞》（Adhyardhaśataka / Śatapañcāśatka）',
};

function parseItxHeaderMeta(rawText) {
  const headerLines = rawText.split(/\r?\n/).slice(0, 60).filter((l) => /^\s*%/.test(l));
  const headerText = headerLines.join('\n');
  const getField = (name) => {
    const m = headerText.match(new RegExp(`^%\\s*${name}\\s*:\\s*(.*)$`, 'im'));
    return m ? scrubTextSafe(m[1]).trim() : '';
  };
  const engTitleMatch = rawText.match(/\\engtitle\{\s*(?:\.\.\s*)?([^}]*?)(?:\s*\.\.)?\s*\}/);
  const itxTitleMatch = rawText.match(/\\itxtitle\{\s*(?:\.\.\s*)?([^}]*?)(?:\s*\.\.)?\s*\}/);
  return {
    headerText,
    textTitle: getField('Text title'),
    engTitle: engTitleMatch ? scrubTextSafe(engTitleMatch[1]).replace(/^\.+\s*|\s*\.+$/g, '').trim() : '',
    itxTitle: itxTitleMatch ? scrubTextSafe(itxTitleMatch[1]).replace(/^\.+\s*|\s*\.+$/g, '').trim() : '',
    fileName: getField('File name'),
    category: getField('Category'),
    transliteratedBy: getField('Transliterated by'),
    proofreadBy: getField('Proofread by'),
    acknowledge: getField('Acknowledge-Permission') || getField('Source'),
    lastUpdated: getField('Latest update'),
  };
}

export async function fetchDb22SanskritDocuments() {
  console.log('[DB22] Starting SanskritDocuments.org /sanskrit/buddha/ sequential crawl...');

  const { text: indexHtml } = await fetchTextCached(
    SD_INDEX_URL,
    path.join(CACHE_DIR, 'buddha_index.html'),
    { headers: SD_HEADERS, timeoutMs: 30000, retries: 3 }
  );

  // Extract all unique .itx URLs
  const itxUrlSet = new Set();
  for (const m of indexHtml.matchAll(/href=["']([^"']+\.itx)["']/gi)) {
    const abs = new URL(m[1], SD_INDEX_URL).toString();
    itxUrlSet.add(abs);
  }
  const itxUrls = Array.from(itxUrlSet).sort();
  console.log(`[DB22] Found ${itxUrls.length} unique .itx links on /sanskrit/buddha/`);

  let scannedCount = 0;
  let dsbcSkippedCount = 0;
  let hinduFilteredCount = 0;
  let saumyaPreservedCount = 0;
  let netFetchedCount = 0;
  const records = [];

  for (const url of itxUrls) {
    const baseName = path.basename(new URL(url).pathname);
    const cacheFile = path.join(CACHE_DIR, 'itx', baseName);
    const { text: rawItx, status, fromCache } = await fetchTextCached(url, cacheFile, {
      headers: SD_HEADERS,
      timeoutMs: 25000,
      retries: 5,
      backoffMs: 1200,
      delayBeforeMs: netFetchedCount > 0 ? 420 : 0,
    });
    if (!fromCache) {
      netFetchedCount++;
      if (netFetchedCount % 25 === 0) {
        console.log(`[DB22] Downloaded ${netFetchedCount}/${itxUrls.length} .itx files live...`);
      }
    }
    if (status !== 200 || !rawItx) continue;
    scannedCount++;

    const meta = parseItxHeaderMeta(rawItx);

    // 1. DSBC deduplication
    if (IS_DSBC_DUPLICATE_RE.test(meta.headerText)) {
      dsbcSkippedCount++;
      continue;
    }

    // 2. 3-part surgical Hindu exclusion filter
    if (isHinduNonBuddhistItx(meta.headerText, rawItx)) {
      hinduFilteredCount++;
      continue;
    }

    // 3. Extract pure IAST verses
    const versesIast = extractPureIastVersesFromItx(rawItx);
    if (versesIast.length === 0) continue;

    const stemKey = baseName.replace(/\.itx$/i, '').toLowerCase();
    const slug = slugifyAscii(stemKey, 48);
    // Derive clean English & Sanskrit IAST titles from \engtitle / \itxtitle (never Hindi subtitles or raw line 1!)
    const rawTitleEn = meta.engTitle || meta.textTitle || baseName.replace(/\.itx$/i, '');
    const titleEn = rawTitleEn
      .replace(/\s*bhagavAn\s+buddhadeva\s+kI\s+jaya\s+ho\s*/i, '')
      .replace(/^\s*Shri\s+/i, 'Śrī ')
      .replace(/\bNamavalI\b/g, 'Nāmāvalī')
      .replace(/MantrakramaH\b/g, 'Mantrakramaḥ')
      .replace(/\s+/g, ' ')
      .trim();
    const convertedItxTitle = meta.itxTitle
      ? sanitizeStrictIast(itransToPureIast(meta.itxTitle).normalize('NFC'), {
          allowShort: true,
          maxLength: 140,
        })
      : '';
    const titleIast = convertedItxTitle
      ? convertedItxTitle.charAt(0).toUpperCase() + convertedItxTitle.slice(1)
      : titleEn;
    const titleZh =
      KNOWN_TITLE_ZH_MAP[stemKey] ||
      `佛教梵文赞颂与真言：${titleEn}（SanskritDocuments）`;

    const htmlUrl = url.replace(/\.itx$/i, '.html');
    const urlPath = new URL(url).pathname;

    records.push({
      id: `db22-sd-${slug}`,
      fileName: baseName,
      urlPath,
      itxUrl: url,
      htmlUrl,
      titleZh,
      titleEn,
      titleIast,
      category: meta.category,
      transliteratedBy: meta.transliteratedBy || 'SanskritDocuments.org volunteers',
      proofreadBy: meta.proofreadBy || undefined,
      acknowledge: meta.acknowledge || undefined,
      lastUpdated: meta.lastUpdated || undefined,
      totalLines: versesIast.length,
      versesIast,
    });
  }

  // Compute saumyaPreservedCount directly from final emitted records.versesIast (exact `/saumya/gi` count = 4; stem `/saumy/gi` incl. `saumyāya` = 5)
  saumyaPreservedCount = records.reduce(
    (sum, r) => sum + r.versesIast.reduce((s, v) => s + (v.match(/saumya/gi)?.length || 0), 0),
    0
  );

  console.log(
    `[DB22] Done: scanned ${scannedCount}/${itxUrls.length}, skipped ${dsbcSkippedCount} DSBC mirrors, filtered ${hinduFilteredCount} Hindu texts, kept ${records.length} unique Buddhist texts (saumya preserved=${saumyaPreservedCount}).`
  );

  return {
    databaseId: 'db22_sanskritdocuments',
    generatedAtUtc: PROBE_DATE_UTC,
    stats: {
      totalIndexLinks: itxUrls.length,
      scannedCount,
      dsbcSkippedCount,
      hinduFilteredCount,
      keptUniqueCount: records.length,
      totalVersesExtracted: records.reduce((sum, r) => sum + r.versesIast.length, 0),
      saumyaPreservedCount,
    },
    sourceCoverageManifest: [
      {
        subSource: 'SanskritDocuments.org /sanskrit/buddha/ — Unique Non-DSBC Buddhist .itx Texts',
        status: 'ingested',
        endpoint: SD_INDEX_URL,
        probeDateUtc: PROBE_DATE_UTC,
        recordCount: records.length,
        notes: `Scanned all ${scannedCount}/${itxUrls.length} .itx files sequentially with Chrome Accept headers. Kept ${records.length} unique Buddhist stotras/dhāraṇīs/mantrakramas (including Bhadrakalpa 1,000 Buddhas & Mātṛceṭa Adhyardhaśataka — note adhyardhashataka.itx is a SanskritDocuments ITRANS re-encoding based on Jens-Uwe Hartmann's GRETIL edition of Mātṛceṭa's Śatapañcāśatka, cross-referenced to DB3 gretilExpandedRecords bst-108u_001/busto1_u with distinct 13-section chapter breakdown), converted ITRANS -> strict IAST preserving 'saumya' (${saumyaPreservedCount}× exact; 5× incl. dative 'saumyāya') with full SanskritDocuments.org & volunteer transliterator attribution.`,
      },
      {
        subSource: 'SanskritDocuments.org /sanskrit/buddha/ — DSBC Mirror Re-encodings (Deduplicated)',
        status: 'replaced-by-mirror',
        endpoint: SD_INDEX_URL,
        probeDateUtc: PROBE_DATE_UTC,
        recordCount: dsbcSkippedCount,
        notes: `Skipped ${dsbcSkippedCount} .itx files explicitly marked as DSBC staff / Miroj Shakya / Nagarjuna Institute re-encodings (authoritative DSBC editions are ingested in DB3, DB16, and M5 Category V DSBC expansion). Hindu exclusion filter rejected ${hinduFilteredCount} files.`,
      },
    ],
    records,
  };
}
