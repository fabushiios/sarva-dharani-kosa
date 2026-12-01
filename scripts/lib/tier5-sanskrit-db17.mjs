/**
 * scripts/lib/tier5-sanskrit-db17.mjs
 *
 * DB17 (db17_sadhanamala) — Sādhanamālā (All 312 Sādhanas)
 * Primary live source: DharmaMitra API (`SA_MB_sadhanamala1IHK` 67p + `SA_MB_saadhanamaalaa-IIHK` 49p)
 * Cross-referenced to GOS No. XXVI (1925, Vol. I pp. 1–342, #1–#170),
 * GOS No. XLI (1928, Vol. II pp. 343–599, #171–#312), and DB10 ALL-NIBS SA00028.001 (TSK-03400).
 *
 * Copyright-safe F1 extraction: emits ONLY canonical short mantras/dhāraṇīs/bījas (<= 320 chars),
 * sādhana numbers, deity titles, authors, colophons, and bibliographic cross-references
 * (NO full ritual prose redistribution!).
 */
import path from 'node:path';
import {
  RAW_CACHE_ROOT,
  PROBE_DATE_UTC,
  postJsonCached,
  sanitizeStrictIast,
  scrubTextSafe,
} from './tier5-sanskrit-common.mjs';

const DHARMAMITRA_URL = 'https://dharmamitra.org/api-db/text-view/text-parallels/';
const CACHE_DIR = path.join(RAW_CACHE_ROOT, 'sadhanamala');

const VOLUMES = [
  {
    volume: 1,
    filename: 'SA_MB_sadhanamala1IHK',
    expectedPages: 67,
    muktabodhaCat: 'M00342',
    gosNumber: 'GOS No. XXVI (Baroda, 1925)',
    gosYear: 1925,
    archiveUrl: 'https://archive.org/details/in.ernet.dli.2015.344679',
    allNibsRef: 'SA00028.001 (TSK-03400)',
    pageMin: 1,
    pageMax: 342,
  },
  {
    volume: 2,
    filename: 'SA_MB_saadhanamaalaa-IIHK',
    expectedPages: 49,
    muktabodhaCat: 'M00343',
    gosNumber: 'GOS No. XLI (Baroda, 1928)',
    gosYear: 1928,
    archiveUrl: 'https://archive.org/details/in.ernet.dli.2015.181794',
    allNibsRef: null,
    pageMin: 343,
    pageMax: 599,
  },
];

const PAGE_MARKER_RE = /^(?:(?:pdf|p\.)\s*\d+,\s*)?p\.\s*(\d+)\)\s*$/i;
const MUKTABODHA_FOOTER_RE = /MUKTABODHA\s+INDOLOGICAL\s+RESEARCH|end\s+of\s+volume\s+(?:one|two)/i;

function extractSegText(item) {
  if (Array.isArray(item?.segtext)) {
    return item.segtext.map((s) => (typeof s === 'string' ? s : s?.text || '')).join('');
  }
  return String(item?.segtext || '');
}

async function fetchVolumeSegments(vol) {
  const allItems = [];
  let totalPages = vol.expectedPages;
  let fetchedNetwork = 0;

  for (let page = 0; page < totalPages; page++) {
    const cacheFile = path.join(
      CACHE_DIR,
      `${vol.filename}_p${String(page).padStart(3, '0')}.json`
    );
    const payload = {
      filename: vol.filename,
      page,
      filters: { par_length: 1000, score: 100, languages: ['sa'] },
    };
    const { data, fromCache } = await postJsonCached(DHARMAMITRA_URL, payload, cacheFile, {
      delayBeforeMs: fetchedNetwork > 0 ? 2100 : 0,
      retries: 6,
      backoffMs: 2500,
    });
    if (!fromCache) {
      fetchedNetwork++;
      if (fetchedNetwork % 15 === 0 || page === totalPages - 1) {
        console.log(
          `[DB17] Vol.${vol.volume} (${vol.filename}): fetched page ${page + 1}/${totalPages} live`
        );
      }
    }
    if (typeof data.total_pages === 'number' && data.total_pages > 0) {
      totalPages = data.total_pages;
    }
    if (Array.isArray(data.items)) {
      for (const item of data.items) {
        allItems.push({
          segnr: String(item.segnr || ''),
          text: extractSegText(item),
        });
      }
    }
  }
  return { totalPages, items: allItems };
}

/**
 * Explorer 2's battle-tested bounded apparatus stripper handling all 10 malformed brackets
 * across Vol. 1 & Vol. 2 while preserving exact segment indices.
 */
function stripSadhanamalaApparatus(bodySegs, startOffset = 11) {
  const joined = bodySegs
    .map((s, i) => `\x01${i + startOffset}\x02${s.text}`)
    .join('\n');

  // 1. Well-formed [...] spans up to 360 chars (no nested '[')
  let out = joined.replace(/\[[^\[\]]{1,360}\]/g, (m) => {
    const markers = m.match(/\x01\d+\x02/g) || [];
    return markers.length ? `\n${markers.join('\n')} ` : ' ';
  });
  // 2. Explicit longer [chāyā ...] Apabhraṃśa glosses up to 700 chars
  out = out.replace(/\[chāyā[\s\S]{1,700}?\]/g, (m) => {
    const markers = m.match(/\x01\d+\x02/g) || [];
    return markers.length ? `\n${markers.join('\n')} ` : ' ';
  });
  // 3. Unclosed broken apparatus `[k, ...` up to next `|` or newline (max 200 chars)
  out = out.replace(/\[[^\[\]\n|]{0,200}(?=[\n|]|$)/g, ' ');
  // 4. Stray continuation `...]` at segment start
  out = out.replace(/(\x01\d+\x02)[^\[\]\n|]{0,140}\]/g, '$1 ');
  // 5. Any residual stray bracket
  out = out.replace(/[\[\]]/g, ' ');

  // Re-split back to per-segment records preserving exact segment numbers
  const result = [];
  const re = /\x01(\d+)\x02([\s\S]*?)(?=\x01\d+\x02|$)/g;
  let m;
  while ((m = re.exec(out)) !== null) {
    result.push({
      segIdx: Number(m[1]),
      text: m[2].replace(/\n+/g, ' ').trim(),
    });
  }
  return result;
}

function normalizeSadhanamalaRawText(raw) {
  return scrubTextSafe(raw)
    .replace(/([ṃṁ])&/gi, 'ṃ')
    .replace(/&/g, 'ṃ')
    .replace(/##-\s*/g, '')
    .replace(/##/g, '')
    .replace(/tri"araṇa/gi, 'triśaraṇa')
    .replace(/"([ṇn]k|g)/gi, 'ṅ$1')
    .replace(/"/g, '')
    .replace(/ma~j/gi, 'mañj')
    .replace(/~/g, '')
    .replace(/`n/g, 'ñ')
    .replace(/`/g, '')
    .replace(/∋/g, '')
    .replace(/yaḥkṣa/gi, 'yakṣa')
    .replace(/ṁ/g, 'ṃ')
    .replace(/\s+/g, ' ')
    .trim();
}

const AUTHOR_COLOPHON_RE =
  /^\|\|\s*(?:kṛti(?:riya[ṃm]|ḥ)|āryanāgārjunapādaiḥ\s+bhoṭeṣu)/i;

const INTERNAL_SUBHEADING_COLOPHON_RE =
  /^\|\|\s*bhagavatyā\s+mālāmantraḥ\s*\|\|$/i;

const EXPLICIT_BARE_COLOPHON_RE =
  /^(?:trisamayarājasādhanam\s*\||iti\s+visamayarājakalpoktā\s+vajradharasaṃgītā\s+stutiḥ\s*\||ṣaḍakṣarīsādhanam\s*$|kiñcid\s+vistaraṃ\s+śrīkhasarpaṇalokeśvarasādhanaṃ\s+samāptam\s*\||iti\s+siṃhanādalokeśvarasādhanaṃ\s+samāptam\s*\|\||āryatārābhaṭṭārikāyāḥ\s+kalpaḥ\s+samāptaḥ\s*\||iti\s+mahāśrītāriṇyāḥ\s+sādhanaṃ\s+samāptam\s*$|prajñāpāramitāsādhanaṃ\s+samāptam\s*\|\||vaśībhūtamāraktavarṇaṃ\s+dhyāyāditi\s+vaśyavidhiḥ\s*\||āryayamārisādhanaṃ\s+samāptam\s*\|)/i;

const OPENING_SLOKA_VERB_RE =
  /(?:^|[^a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ])(?:vakṣye|pravakṣyāmi|likhyate|saṃlikhyate|likhāmi|natvā|praṇamya|homakarmavidhānena)(?=$|[^a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ])/i;

function isAuthorLine(text) {
  return AUTHOR_COLOPHON_RE.test(text);
}

function segmentVolumeSadhanas(vol, rawItems) {
  // Skip header segs 0..10 and Muktabodha footer
  const bodySegs = [];
  for (let i = 11; i < rawItems.length; i++) {
    const txt = rawItems[i].text.trim();
    if (!txt || MUKTABODHA_FOOTER_RE.test(txt)) continue;
    bodySegs.push({ origIdx: i, text: txt });
  }

  const stripped = stripSadhanamalaApparatus(bodySegs, 11);

  // Track GOS print pages, merge line-end `##-` hyphenations (NEVER across a `||` colophon!),
  // and merge 2- or 3-line split colophons (e.g. Vol. 2 p.439 `|| śrī / oḍiyāna... / samāpatam ||`
  // and p.524 `|| saṃkṣiptasampūrṇa... / sakalasattvo... / samāptā ||`).
  let currentPage = vol.pageMin;
  const cleanLines = [];
  for (let i = 0; i < stripped.length; i++) {
    const seg = stripped[i];
    const pm = seg.text.match(PAGE_MARKER_RE);
    if (pm) {
      const p = Number(pm[1]);
      // Guard Muktabodha Vol.2 typo `p. 347)` at ~p. 437
      if (p >= currentPage && p <= vol.pageMax && p - currentPage <= 25) {
        currentPage = p;
      } else if (p >= vol.pageMin && p <= vol.pageMax && currentPage === vol.pageMin) {
        currentPage = p;
      }
      continue;
    }
    if (/^sādhanamālā\s*\|*$/i.test(seg.text)) continue;
    if (MUKTABODHA_FOOTER_RE.test(seg.text)) continue;

    let text = seg.text;

    // Merge line-end `##-` hyphenations, strictly refusing to pull a following `||` colophon onto body verse!
    while (
      /##-\s*$/.test(text) &&
      i + 1 < stripped.length &&
      !PAGE_MARKER_RE.test(stripped[i + 1].text) &&
      !/^\s*\|\|/.test(stripped[i + 1].text)
    ) {
      text = text.replace(/##-\s*$/, '') + stripped[i + 1].text;
      i++;
    }

    // Merge 2- or 3-line split `|| ...` colophons up to closing `||`
    if (/^\|\|\s*[^|]+$/.test(text) && text.length < 150) {
      let merged = text;
      let step = 0;
      while (step < 2 && i + step + 1 < stripped.length) {
        const nxt = stripped[i + step + 1].text.trim();
        if (PAGE_MARKER_RE.test(nxt) || (/^\|\|/.test(nxt) && nxt !== '||')) break;
        if (merged.length + nxt.length > 240) break;
        const nxtCloses = /\|\|\s*$/.test(nxt);
        const nxt2Closes =
          i + step + 2 < stripped.length &&
          /\|\|\s*$/.test(stripped[i + step + 2].text.trim()) &&
          !PAGE_MARKER_RE.test(stripped[i + step + 2].text.trim());
        if (nxtCloses || (step === 0 && nxt2Closes && nxt.length < 120)) {
          merged = `${merged} ${nxt}`;
          step++;
          if (nxtCloses) break;
        } else {
          break;
        }
      }
      if (step > 0) {
        text = merged;
        i += step;
      }
    }

    // Merge 2-line bare colophons lacking leading `||` (Vol.1 p.63 Siṃhanāda & p.244 Tārākalpa)
    if (
      i + 1 < stripped.length &&
      !PAGE_MARKER_RE.test(stripped[i + 1].text) &&
      ((/^iti\s+[^|]{5,80}sādhana[ṃm]?\s*$/i.test(text) &&
        /^samāpt/i.test(stripped[i + 1].text.trim())) ||
        (/^āryatārābhaṭṭārikāyāḥ\s*$/i.test(text) &&
          /^kalpaḥ\s+samāptaḥ/i.test(stripped[i + 1].text.trim())))
    ) {
      text = `${text} ${stripped[i + 1].text.trim()}`;
      i++;
    }

    const norm = normalizeSadhanamalaRawText(text);
    if (!norm) continue;
    cleanLines.push({ segIdx: seg.segIdx, page: currentPage, text: norm });
  }

  // Group into exact canonical GOS sādhanas (Vol.1 = 170 [#1–#170], Vol.2 = 142 [#171–#312], Total = 312)
  const sadhanas = [];
  let buf = [];
  let lastColophonLineIdx = -999;

  for (let idx = 0; idx < cleanLines.length; idx++) {
    const line = cleanLines[idx];
    const t = line.text;
    if (t === '||' || t === '|') continue;

    // 1. Author colophons (`|| kṛtiriyaṃ ... ||` / `|| āryanāgārjunapādaiḥ bhoṭeṣu ... ||`):
    //    Attach to preceding sādhana if within 6 lines; otherwise buffer as pending author
    //    for the current sādhana (e.g., Śubhākaragupta on p. 150 preceding `vaśyādhikāramañjuśrīsādhanam`).
    if (isAuthorLine(t)) {
      const cleanedAuthor = t.replace(/^\|+\s*/, '').replace(/\s*\|+\s*$/, '').trim();
      if (sadhanas.length > 0 && idx - lastColophonLineIdx <= 6 && buf.length <= 4) {
        const prev = sadhanas[sadhanas.length - 1];
        prev.authorRaw = prev.authorRaw ? `${prev.authorRaw}; ${cleanedAuthor}` : cleanedAuthor;
        prev.endPage = Math.max(prev.endPage, line.page);
        buf = [];
        lastColophonLineIdx = idx;
      } else {
        buf.push({ ...line, isPendingAuthor: cleanedAuthor });
      }
      continue;
    }

    // 2. Internal mālāmantra subheading (`|| bhagavatyā mālāmantraḥ ||` pp. 596-597):
    //    Attach directly to preceding #311 Pīṭhatārāsādhanam instead of splitting!
    if (INTERNAL_SUBHEADING_COLOPHON_RE.test(t)) {
      if (sadhanas.length > 0) {
        const prev = sadhanas[sadhanas.length - 1];
        prev.lines.push(...buf.filter((x) => !x.isPendingAuthor));
        prev.endPage = Math.max(prev.endPage, line.page);
        buf = [];
        lastColophonLineIdx = idx;
      }
      continue;
    }

    // 3. Canonical `|| ...` colophon OR explicit bare colophon (strictly rejecting opening ślokas!)
    const isDoubleBarColophon =
      /^\|\|/.test(t) && t.length <= 240 && !OPENING_SLOKA_VERB_RE.test(t);
    const isBareColophon = EXPLICIT_BARE_COLOPHON_RE.test(t);

    if (isDoubleBarColophon || isBareColophon) {
      // Skip consecutive duplicate colophons (e.g., Jambhala p. 568 printed twice on adjacent lines)
      if (idx - lastColophonLineIdx <= 2 && buf.length === 0) {
        lastColophonLineIdx = idx;
        continue;
      }

      let colophonRaw = t.replace(/^\|+\s*/, '').replace(/\s*\|+\s*$/, '').trim();
      let authorRaw = '';

      // Split inline `kṛtiriyaṃ ...` merged into same colophon line (e.g. #1 Trisamayarāja)
      const inlineAuth = colophonRaw.match(/\s+(kṛti(?:riya[ṃm]|ḥ)[\s\S]+)$/i);
      if (inlineAuth) {
        authorRaw = inlineAuth[1].trim();
        colophonRaw = colophonRaw.slice(0, inlineAuth.index).trim();
      }
      const pendingAuth = buf
        .filter((x) => x.isPendingAuthor)
        .map((x) => x.isPendingAuthor)
        .join('; ');
      if (pendingAuth) {
        authorRaw = authorRaw ? `${pendingAuth}; ${authorRaw}` : pendingAuth;
      }

      const contentLines = buf.filter((x) => !x.isPendingAuthor);
      sadhanas.push({
        volume: vol.volume,
        startPage: contentLines.length > 0 ? contentLines[0].page : line.page,
        endPage: line.page,
        colophonRaw,
        authorRaw,
        lines: contentLines,
        colophonLine: line,
      });
      buf = [];
      lastColophonLineIdx = idx;
      continue;
    }

    buf.push(line);
  }

  // Handle Volume 2 #312 (Ṣoḍaśabhuja-Mahākālasādhana, pp. 597-599) which lacks a closing `|| ... ||` colophon
  const tailLines = buf.filter((x) => !x.isPendingAuthor);
  if (tailLines.length >= 5) {
    const joinedTail = tailLines.map((l) => l.text).join(' ');
    const isMahakala312 = /ṣoḍaśabhuja|mahākālāya|balimantraḥ/i.test(joinedTail);
    sadhanas.push({
      volume: vol.volume,
      startPage: tailLines[0].page,
      endPage: tailLines[tailLines.length - 1].page,
      colophonRaw: isMahakala312
        ? 'ṣoḍaśabhujamahākālasādhanam (balimantraḥ)'
        : `sādhanaṃ (Vol. ${vol.volume} final)`,
      authorRaw: '',
      lines: tailLines,
      colophonLine: tailLines[tailLines.length - 1],
    });
  }

  return sadhanas;
}

const AUTHENTIC_TANTRIC_BIJA_SET = new Set([
  'oṃ', 'āḥ', 'hūṃ', 'huṃ', 'hrīḥ', 'hrīṃ', 'tāṃ', 'trāṃ', 'dhīḥ', 'bhṛṃ',
  'vaṃ', 'jaḥ', 'hoḥ', 'haṃ', 'khaṃ', 'maṃ', 'paṃ', 'raṃ', 'yaṃ', 'laṃ',
  'bhrūṃ', 'kṣiṃ', 'strīṃ', 'praṃ', 'dhrīṃ', 'jluṃ', 'hāṃ', 'aḥ', 'phaṭ',
  'krīṃ', 'śrīṃ', 'aiṃ', 'klīṃ', 'gaṃ', 'jaṃ', 'trīṃ', 'māṃ', 'vuṃ',
  'kṣaṃ', 'bhaṃ', 'aṃ', 'suṃ', 'dhuṃ', 'tuṃ', 'guṃ', 'caṃ', 'ṭaṃ', 'ḍaṃ',
  'ṇaṃ', 'taṃ', 'daṃ', 'naṃ', 'baṃ', 'śaṃ', 'ṣaṃ', 'saṃ', 'skaṃ', 'jiṃ',
  'truṃ', 'traṃ', 'dhvaṃ', 'kṣīṃ', 'muṃ', 'muḥ', 'meṃ', 'moṃ', 'heṃ',
  'hīṃ', 'hīḥ', 'jhaṃ', 'bhrīṃ', 'prāṃ', 'vāṃ', 'rāṃ', 'lāṃ', 'yāṃ',
  'pāṃ', 'kāṃ', 'khāṃ', 'gāṃ', 'cāṃ', 'jāṃ', 'ṭāṃ', 'ḍāṃ', 'tāḥ', 'dāṃ',
  'nāṃ', 'bāṃ', 'bhāṃ', 'śāṃ', 'ṣāṃ', 'sāṃ', 'buṃ', 'bluṃ', 'loṃ', 'maiṃ',
]);

const IAST_LETTER = 'a-zA-ZāīūṛṝḷḹēōṃḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ';

function extractBijasFromText(text) {
  const found = new Set();
  const lower = String(text || '').toLowerCase();

  // 1. Standalone authentic single-syllable bīja + kāra/bīja suffix (Unicode-safe left boundary! NEVER matches -ākāra!)
  const directRe = new RegExp(
    `(?<![${IAST_LETTER}])([a-zāīūṛṝḷḹēōṅñṭḍṇśṣṃḥ]{1,6})(?:kāra(?:ja|bīja|pariṇat|niṣpann|sa[mṃ]bhūt|sa[mṃ]bhav|odbhav|ākṣar|akṣar)?|bīja(?:ja|pariṇat|sa[mṃ]bhūt|niṣpann|odbhav)?)`,
    'g'
  );
  let m;
  while ((m = directRe.exec(lower)) !== null) {
    const rawSyl = m[1];
    if (AUTHENTIC_TANTRIC_BIJA_SET.has(rawSyl)) {
      const clean = sanitizeStrictIast(rawSyl, { allowShort: true, maxLength: 10 });
      if (clean && AUTHENTIC_TANTRIC_BIJA_SET.has(clean)) found.add(clean);
    }
  }

  // 2. Color-prefixed authentic bīja compounds (e.g., śuklahrīḥkāra -> hrīḥ, pītamuḥkāra -> muḥ, haritatāṃkāra -> tāṃ)
  const colorBijaRe = new RegExp(
    `(?<![${IAST_LETTER}])(?:śukla|rakta|pīta|nīla|kṛṣṇa|śyāma|harita|sita|gaura|aruṇa|suvarṇa|kanaka|śveta)([a-zāīūṛṝḷḹēōṅñṭḍṇśṣṃḥ]{1,6})(?:kāra|bīja)`,
    'g'
  );
  while ((m = colorBijaRe.exec(lower)) !== null) {
    const rawSyl = m[1];
    if (AUTHENTIC_TANTRIC_BIJA_SET.has(rawSyl)) {
      const clean = sanitizeStrictIast(rawSyl, { allowShort: true, maxLength: 10 });
      if (clean && AUTHENTIC_TANTRIC_BIJA_SET.has(clean)) found.add(clean);
    }
  }

  return Array.from(found).slice(0, 12);
}

const U_L = `(?<![${IAST_LETTER}])`;
const U_R = `(?![${IAST_LETTER}])`;

const TRAILING_PROSE_TRIM_RE = new RegExp(
  `\\s+(?:` +
    `ityanena${U_R}|` +
    `ityuccārya${U_R}|ityuccārayan\\w*|ityuccārayet${U_R}|` +
    `ityādinā${U_R}|ityādimantraiḥ${U_R}|ityādimantreṇ\\w*|` +
    `ityakṣara\\w*|ityadhimucya${U_R}|ityadhiṣṭhāya${U_R}|ityadhiṣṭhānamantrarāj\\w*|` +
    `ityarpayet${U_R}|ityadhitiṣṭhet${U_R}|ityadhitiṭhet${U_R}|ityahaṅkāraṃ${U_R}|` +
    `ityanenā\\w*|ityamunā${U_R}|ityarthānugamena${U_R}|` +
    `iti\\s+(?:mantr|hṛday|upahṛday|mūla|bali|vidyā|dhāraṇī|pūjā|karma|rakṣā|parama|caturakṣar|jā?pa|japy?a|argha|āvāhana|dīpa|śikhā|adhorddhva|puṣpa|sarvadharma|viśva|śūnyat|sṛṣṭikrameṇa|vāratrayam|vajrajihvāṃ|vajrātmaka|bījaṃ|punaśca|sarva|tatra|anena|evam|bāl|etā|sva|tāmājñāpayati|prathamataḥ)|` +
    `krameṇa\\s+śirasi|anena\\s+(?:mantreṇa|sarva)|asya\\s+lakṣa|punaḥ\\s+yasya|vāyuvaruṇa|bhagavatyātmako\\s+mantrī|krodhamuṣṭiṃ|` +
    `mantreṇa${U_R}|etaṃ\\s+mantraṃ|imam?\\s+mantraṃ|` +
    `tato${U_R}|tataḥ${U_R}|paścāt${U_R}|atha${U_R}|evaṃ${U_R}|tadanu${U_R}|tadanantara[ṃm]?${U_R}|pūrvavat${U_R}|` +
    `vibhāvya${U_R}|vibhāvayet${U_R}|dhyātvā${U_R}|samālikhya${U_R}|paṭhan${U_R}|paṭhitvā${U_R}|paṭhet${U_R}|` +
    `dadyāt${U_R}|mudrayet${U_R}|visarjj?ayet${U_R}|visarjayed\\w*|praveśayet${U_R}|prapūjayet${U_R}|` +
    `bhāvayet${U_R}|dhyāyet${U_R}|japet${U_R}|japed${U_R}|kuryāt${U_R}|dṛḍhīkuryāt${U_R}|` +
    `uccārya${U_R}|uccārayan\\w*|uccārayet${U_R}|vinyaset${U_R}|vinyasya${U_R}|vinyasyātmānaṃ|vidhāya${U_R}|cintayet${U_R}|vicintayet${U_R}|dṛṣṭvā${U_R}|` +
    `(?:-\\s*)?(?:maṇḍala|bhāvanā|samayādhiṣṭhāna|āsanādhiṣṭhāna|bhūmiparigraha|sarvapūjāḍhaukana|vajrātmaka|jā?pa|japy?a|bali|argha|āvāhana|hṛdaya|upahṛdaya|mūla|mālā|dīpa|śikhābandha|adhorddhva|udakaculukadāna)mantraḥ?${U_R}` +
  `).*$`,
  'i'
);

const RESIDUAL_RITUAL_PROSE_RE = new RegExp(
  `(?:ityanena|mantreṇa|mantramuccārayan|svāhāntena|gāthāmuccārya|hūṃkāramarpayet|pādayornyasyet|nābhau[\\s\\S]*hṛdi[\\s\\S]*vaktre|śirasi\\s+āḥ\\s+kaṇṭhe|vajrasattvetyādi|pūjetyādi|svāhākāraṃ|oṃkāraṃ|māyābījaṃ|svāhākṛtiṃ|svāhāśabdam)|` +
  `${U_L}(?:` +
    `tadanu|tadanantara[ṃm]?|pūrvavat|vibhāvya|vibhāvayet|dhyātvā|dadyāt|mudrayet|visarjj?ayet|visarjayed\\w*|` +
    `praveśayet|prapūjayet|prapūjyam|bhāvayet|dhyāyet|dhyeyāḥ|paṭhan|paṭhitvā|paṭhet|paṭhaṃśca|paribhāvya|` +
    `samālikhya|mālikhet|japet|japed|kuryāt|dṛḍhīkuryāt|kṛtvā|vidhāya|` +
    `uccārya|uccārayan\\w*|uccārayet|vinyaset|vinyasya|vinyasyātmānaṃ|nyaset|nyasyet|cintayet|vicintayet|` +
    `paśyet|bhavet|bhavati|viharet|āvāhya|supyāt|arpayet|dṛṣṭvā|adhitiṣṭhet|adhitiṭhet|muñcediti|` +
    `mantrī|sādhakaḥ|yogī|dattvā|deyāni|ityanantaraṃ|etasmāccaramaṃ|pravidarbhya|` +
    `mantreṇ|kavitvādibhūḥ|niścalacittavṛttiḥ|pāpadeśanā|triśaraṇagamanaṃ|` +
    `śūnyatājñānādikaṃ|śūnyādikagāthayā|śūnyatādivaramantrapadena|ityādi|` +
    `tuttāre\\s+syāt\\s+ture|svapna\\s+ityadhimucya|` +
    `jā?pamantraḥ?|japy?amantraḥ?|balimantraḥ?|arghamantraḥ?|āvāhanamantraḥ?|hṛdayamantraḥ?|upahṛdayamantraḥ?|dīpamantraḥ?|maṇḍalamantraḥ?|bhāvanāmantraḥ?|samayādhiṣṭhānamantraḥ?|` +
    `prathamaṃ\\s+tāvat|ādau\\s+tāvat|sukhāsanopaviṣṭa|pratimāyā|vaktrakuhare|svahṛdaye|vidhumaṇḍal|sahaikīkṛtya|sahasrajāpena|lakṣajāp|puṣpaṃ\\s+dadyāt` +
  `)${U_R}`,
  'i'
);

/**
 * Clean inline editorial parentheses & strip any unmatched `(` / `)` in DB17 mantras.
 */
function cleanMantraParens(str) {
  let s = String(str || '')
    // Unwrap short restored syllables inside parens like `(yau)`, `(aḥ)`, `(sa)`
    .replace(/\(([a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ']{1,12})\)/g, '$1')
    // Strip any residual parentheses so zero unmatched `(` or `)` ever survive
    .replace(/[()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s;
}

/**
 * Extract ONLY canonical short mantras, dhāraṇīs, and homage formulas (<= 320 chars)
 * per F1 copyright-safe policy — zero full ritual prose!
 */
function extractShortMantrasFromSadhana(sadhana) {
  const fullText = sadhana.lines.map((l) => l.text).join(' ');
  const clauses = fullText
    .split(/\s*\|+\s*/)
    .map((c) => c.trim())
    .filter(Boolean);

  const mantras = [];
  const seen = new Set();

  const tryAdd = (rawClause, maxLen = 320) => {
    let trimmed = String(rawClause || '').trim();

    // ALWAYS slice starting from the canonical mantra anchor regardless of leading prose offset!
    // Skip prose `tadyathā` ("for example...") such as `tadyathā svapna ityadhimucya ... oṃ ...` so we anchor on `oṃ`!
    const mantraAnchor = trimmed.match(
      new RegExp(
        `${U_L}((?:oṃ\\s+namaḥ\\s+|oṃ\\s+namo\\s+|namaḥ\\s+samanta(?:buddhānā[ṃm]|vajrāṇā[ṃm])\\s+|tadyathā\\s+(?!(?:svapna${U_R}|pāpadeśanā${U_R}|'?ligupta))|oṃ\\s+)[\\s\\S]+)$`,
        'i'
      )
    );
    if (mantraAnchor && mantraAnchor.index !== undefined) {
      trimmed = mantraAnchor[1].trim();
    }

    // Strip editorial dash labels (`#196 - śatākṣaramantraḥ`, `#227 - nābhau...`, `#245 - dharmamudrā`, `#252 - etairmantrair...`)
    // and convert sandhi mantra-endings cleanly BEFORE trimming!
    trimmed = trimmed
      .replace(/\s+[-–—]\s+[\s\S]*$/, '')
      .replace(new RegExp(`svāh[eo]t(?:i|y\\w*)${U_R}[\\s\\S]*$`, 'i'), 'svāhā')
      .replace(new RegExp(`phaḍit(?:i|y\\w*)${U_R}[\\s\\S]*$`, 'i'), 'phaṭ')
      .replace(
        new RegExp(
          `('ha)(?:m|bh|s)it(?:y(?:uccārya|uccārayan\\w*|uccārayet|adhitiṣṭhet|adhitiṭhet|ahaṅkāraṃ|anena|amunā|arthānugamena|ādi)|i)${U_R}[\\s\\S]*$`,
          'i'
        ),
        '$1m'
      )
      .replace(new RegExp(`('haṃ)n?\\s+iti${U_R}[\\s\\S]*$`, 'i'), '$1')
      .replace(
        /('ha[ṃm])\s+(?:trivajralakṣaṇaṃ|vajrābjadhavanibhir|ity[\s\S]*$)[\s\S]*$/i,
        '$1'
      )
      .replace(new RegExp(`murit(?:i|yanena)${U_R}[\\s\\S]*$`, 'i'), 'muḥ')
      .replace(/(mā)miti\s+mantram[\s\S]*$/i, '$1ṃ')
      .replace(new RegExp(`(h[ūu]ṃ)\\s+iti${U_R}[\\s\\S]*$`, 'i'), '$1')
      .replace(
        /(svāhā|phaṭ)\s*[-–—]?\s*(?:iti|ity\w*|anena|mantreṇa|jā?pa|bali|argha|āvāhana|hṛdaya|mūla|dīpa|śikhā|adhorddhva|puṣpa|tato|tataḥ|tadanu|paṭhan|dadyāt|mudrayet|japet|bhāvayet|vibhāvayet|dhyāyet|visarjj?ayet|visarjayed|praveśayet|kuryāt|dṛḍhīkuryāt|vinyaset|cintayet|uccārya|uccāray\w*)[\s\S]*$/i,
        '$1'
      )
      .replace(/(svāhā|hūṃ\s+phaṭ|huṃ\s+phaṭ)\s+[^|]*$/i, '$1')
      .replace(TRAILING_PROSE_TRIM_RE, '')
      .trim();

    // Clean any inline/unmatched editorial parens
    trimmed = cleanMantraParens(trimmed);

    // Reject any residual mid-word dot encoding typos (e.g., `samayama.ḍala`)
    if (/\./.test(trimmed)) return;

    // Reject bare `tadyathā` introducer or prose `tadyathā` lacking a genuine mantra/dhāraṇī marker
    if (/^tadyathā$/i.test(trimmed)) return;
    if (
      new RegExp(`^tadyathā${U_R}`, 'i').test(trimmed) &&
      !new RegExp(
        `${U_L}(?:oṃ|svāhā|hūṃ|huṃ|phaṭ|namaḥ|namo|nama|tāre|gate|hriḥ|hrīḥ)${U_R}|a\\s+ā\\s+i\\s+ī`,
        'i'
      ).test(trimmed)
    ) {
      return;
    }

    // Reject if any residual Sanskrit ritual-prose / visualization / nyāsa instructions remain!
    if (RESIDUAL_RITUAL_PROSE_RE.test(trimmed)) return;

    // Also reject prose quotes of `...iti`
    if (
      new RegExp(`${U_L}iti\\s*$`, 'i').test(trimmed) &&
      !/svāhā|hūṃ|huṃ|phaṭ|namaḥ|namo/i.test(trimmed)
    ) {
      return;
    }
    trimmed = trimmed.replace(new RegExp(`\\s+iti\\s*$`, 'i'), '').trim();

    const clean = sanitizeStrictIast(trimmed, { allowShort: false, maxLength: maxLen });
    if (!clean || clean.length < 6) return;
    if (/\./.test(clean)) return;
    if (RESIDUAL_RITUAL_PROSE_RE.test(clean)) return;

    // Reject narrative clauses that merely mention `oṃ` in passing without mantra structure
    if (
      clean.length > 200 &&
      !/(?:svāhā|hūṃ|huṃ|phaṭ|namaḥ|namo|tadyathā|oṃ\s+[a-zāīūṛṃḥ]+\s+[a-zāīūṛṃḥ]+)/i.test(clean)
    ) {
      return;
    }

    const key = clean.toLowerCase().replace(/[^a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ]+/g, ' ').trim();
    if (!key || seen.has(key)) return;
    seen.add(key);
    mantras.push(clean);
  };

  for (const clause of clauses) {
    if (mantras.length >= 12) break;

    // 1. Clauses with explicit `oṃ` invocation (now safely sliced from anchor regardless of leading prose length!)
    if (new RegExp(`${U_L}oṃ\\s+`, 'i').test(clause)) {
      tryAdd(clause, 320);
      continue;
    }

    // 2. Dhāraṇī clauses with `tadyathā` (requiring real mantra payload, never bare `tadyathā` or visualization prose)
    if (new RegExp(`${U_L}tadyathā${U_R}`, 'i').test(clause)) {
      tryAdd(clause, 320);
      continue;
    }

    // 3. Explicit mantra ending (`svāhā`, `hūṃ phaṭ`, `huṃ phaṭ`, `svāheti`) with Unicode-safe right boundary!
    //    (NEVER matches `svāhākāraṃ`, `svāhāntaḥ`, `svāhānvita`, `svāhākṛtiṃ`, `svāhāśabdam`!)
    if (
      new RegExp(`(?:svāhā|svāheti|svāhety\\w*|svāhoti|hūṃ\\s+phaṭ|huṃ\\s+phaṭ)${U_R}`, 'i').test(
        clause
      ) &&
      clause.length <= 360
    ) {
      tryAdd(clause, 320);
      continue;
    }

    // 4. Short opening homage (`namaḥ ...`, `namo ...`, `namas ...`) <= 140 chars
    if (/^nam(?:o|aḥ|as)\s+/i.test(clause) && clause.length <= 140) {
      tryAdd(clause, 140);
    }
  }

  return mantras;
}

function parseDeityFromColophon(colophonIast, fallbackIdx) {
  if (/^vaśībhūtamāraktavarṇaṃ/i.test(colophonIast)) {
    return 'Tārodbhavakurukullā (vaśyavidhi)';
  }
  let d = String(colophonIast || '')
    .replace(/\|+/g, ' ')
    .replace(/\s+kṛti(?:riya[ṃm]|ḥ)[\s\S]*$/i, '')
    .replace(/^iti\s+/i, '')
    .replace(/^ity(?=(?:ārya|uṣṇīṣa|ekajaṭā|ucchuṣma|aparimit))/i, '')
    .replace(/^itimahā/i, 'mahā')
    .replace(
      new RegExp(
        `(?<![${IAST_LETTER}])(?:parisamāpt[aoā][ṃmḥh]?|samāpt[aoā][ṃmḥh]?n?|samapt[aoā][ṃmḥh]?|samāpat[aoā][ṃmḥh]?|samāapt[aoā][ṃmḥh]?|satpāptam|samāptamiti|samāptaḥ|samāptā)(?![${IAST_LETTER}])`,
        'gi'
      ),
      ' '
    )
    // Strip standalone `sādhanaṃ`/`sādhanam`/`sādhana`/`nāma`/`iti` using Unicode-safe boundaries
    .replace(
      new RegExp(
        `(?<![${IAST_LETTER}])(?:sādhana[ṃm]?n?|sādhanā|sādhanopāyikā|nāma|iti)(?![${IAST_LETTER}])`,
        'gi'
      ),
      ' '
    )
    // Strip compound suffix `-sādhanaṃ`/`-sādhanam`/`-sādhanopāyikā` cleanly when stem has >= 3 chars
    .replace(
      new RegExp(
        `([${IAST_LETTER}]{3,})(?:sādhanopāyikā|sādhana[ṃm]?n?|sādhanā)(?![${IAST_LETTER}])`,
        'gi'
      ),
      '$1'
    )
    .replace(/\s+/g, ' ')
    .replace(/^[\s.,;:\-]+|[\s.,;:\-]+$/g, '')
    .trim();

  // Never leave a trailing standalone anusvāra/visarga artifact (`ṃ` / `ḥ`)
  d = d.replace(/\s+[ṃḥ]$/g, '').trim();

  if (!d || d.length < 3) {
    d = `Sādhana #${fallbackIdx}`;
  }
  return d.charAt(0).toUpperCase() + d.slice(1);
}

function parseAuthorClean(authorRaw) {
  if (!authorRaw) return '';
  return scrubTextSafe(
    authorRaw
      .replace(/^\|+\s*/, '')
      .replace(/\s*\|+\s*$/, '')
      .replace(/^kṛtiriya[ṃm]\s*/i, '')
      .replace(/^kṛtiḥ\s*/i, '')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

export async function fetchDb17Sadhanamala() {
  console.log('[DB17] Starting Sādhanamālā full 116-page ingestion (Vol. I & II)...');
  const volResults = [];
  for (const vol of VOLUMES) {
    const res = await fetchVolumeSegments(vol);
    const sadhanas = segmentVolumeSadhanas(vol, res.items);
    console.log(
      `[DB17] Vol.${vol.volume} (${vol.filename}): ${res.totalPages} pages, ${res.items.length} segments -> ${sadhanas.length} segmented sādhanas`
    );
    volResults.push({ vol, totalPages: res.totalPages, totalSegments: res.items.length, sadhanas });
  }

  const allRawSadhanas = [...volResults[0].sadhanas, ...volResults[1].sadhanas];
  const records = [];
  let totalMantras = 0;
  let sadhanasWithMantras = 0;
  let sadhanasWithBijas = 0;

  for (let i = 0; i < allRawSadhanas.length; i++) {
    const s = allRawSadhanas[i];
    const sadhanaNumber = i + 1;
    const volMeta = VOLUMES[s.volume - 1];
    const colophonClean =
      sanitizeStrictIast(s.colophonRaw, { allowShort: true, maxLength: 220 }) ||
      scrubTextSafe(s.colophonRaw).slice(0, 220);
    const deityIast = parseDeityFromColophon(colophonClean, sadhanaNumber);
    const authorIast = parseAuthorClean(s.authorRaw);
    const fullText = s.lines.map((l) => l.text).join(' ');
    const bijas = extractBijasFromText(fullText);
    const mantras = extractShortMantrasFromSadhana(s);

    if (mantras.length > 0) sadhanasWithMantras++;
    if (bijas.length > 0) sadhanasWithBijas++;
    totalMantras += mantras.length;

    const gosPages =
      s.startPage === s.endPage ? `p. ${s.startPage}` : `pp. ${s.startPage}–${s.endPage}`;

    records.push({
      id: `db17-s${String(sadhanaNumber).padStart(3, '0')}`,
      sadhanaNumber,
      volume: s.volume,
      gosNumber: volMeta.gosNumber,
      gosPages,
      startPage: s.startPage,
      endPage: s.endPage,
      dharmaMitraFilename: volMeta.filename,
      muktabodhaCat: volMeta.muktabodhaCat,
      archiveUrl: volMeta.archiveUrl,
      allNibsRef: volMeta.allNibsRef,
      deityIast,
      colophonIast: colophonClean,
      authorIast: authorIast || undefined,
      bijas,
      mantras,
    });
  }

  const vol1Count = volResults[0].sadhanas.length;
  const vol2Count = volResults[1].sadhanas.length;

  console.log(
    `[DB17] Done: ${records.length} sādhanas (Vol.1=${vol1Count}, Vol.2=${vol2Count}), ${sadhanasWithMantras} with explicit mantras (${totalMantras} canonical short mantras), ${sadhanasWithBijas} with bīja syllables.`
  );

  const payload = {
    databaseId: 'db17_sadhanamala',
    generatedAtUtc: PROBE_DATE_UTC,
    editionInfo: {
      vol1: 'Benoytosh Bhattacharyya (ed.), Sādhanamālā Vol. I, GOS No. XXVI, Baroda 1925 (pp. 1–342); cross-ref ALL-NIBS SA00028.001 (TSK-03400)',
      vol2: 'Benoytosh Bhattacharyya (ed.), Sādhanamālā Vol. II, GOS No. XLI, Baroda 1928 (pp. 343–599)',
      extractionPolicy:
        'Canonical short mantras/dhāraṇīs/bījas (<= 320 chars) + sādhana numbers + deity titles + colophons + authors only; full ritual prose is NOT redistributed.',
    },
    stats: {
      totalPagesFetched: volResults[0].totalPages + volResults[1].totalPages,
      totalSegmentsScanned: volResults[0].totalSegments + volResults[1].totalSegments,
      vol1Sadhanas: vol1Count,
      vol2Sadhanas: vol2Count,
      totalSadhanas: records.length,
      sadhanasWithMantras,
      sadhanasWithBijas,
      totalMantras,
      gosPageRange: `1–${records[records.length - 1]?.endPage ?? 599}`,
    },
    sourceCoverageManifest: [
      {
        subSource: 'Sādhanamālā Vol. I (DharmaMitra SA_MB_sadhanamala1IHK / GOS XXVI 1925 / ALL-NIBS SA00028.001)',
        status: 'ingested',
        endpoint: 'https://dharmamitra.org/api-db/text-view/text-parallels/',
        probeDateUtc: PROBE_DATE_UTC,
        recordCount: vol1Count,
        notes: `All ${volResults[0].totalPages} pages (${volResults[0].totalSegments} segments, GOS pp. 1–342) fetched live; short mantras/bījas/colophons only (no ritual prose redistribution).`,
      },
      {
        subSource: 'Sādhanamālā Vol. II (DharmaMitra SA_MB_saadhanamaalaa-IIHK / GOS XLI 1928)',
        status: 'ingested',
        endpoint: 'https://dharmamitra.org/api-db/text-view/text-parallels/',
        probeDateUtc: PROBE_DATE_UTC,
        recordCount: vol2Count,
        notes: `All ${volResults[1].totalPages} pages (${volResults[1].totalSegments} segments, GOS pp. 343–599, ending at #${records.length} Ṣoḍaśabhuja-Mahākālasādhana) fetched live; short mantras/bījas/colophons only.`,
      },
    ],
    records,
  };

  return payload;
}
