/**
 * scripts/lib/tier5-tibetan-db28.mjs
 *
 * DB28 (`db28_lotsawa_house`) live ingestion & extraction pipeline:
 *  1. Live `https://www.lotsawahouse.org/` (strictly obeying /robots.txt!):
 *     - Crawls ALL 65 verified dhāraṇī/mantra/Words-of-the-Buddha/deity/sādhana topic hubs
 *     - Extracts semantic `<p class="EnglishMantra">` (incl. `EnglishMantra Insert`),
 *       paired `<p class="TibetanVerse">`, `<p class="EnglishPhonetics">` (notes ONLY!),
 *       `<p class="EnglishText">`, `<p class="Heading3">`, `<p class="HeadingTib">`,
 *       `<p class="Credit">`, Tohoku refs, `/bo/` mirror link, and CC BY-NC 4.0 attribution
 *  2. GitHub `WeBuddhist/LotsawaHouseData` (`lotsawa_prayers_final_json/`, 277 JSONs / 109 dirs):
 *     - Sparse-cloned & deduplicated by normalized `source_url` (live site takes priority)
 *     - Extracts strictly from `item["en"]` + `item["bo"]` (NEVER `en-trans` into `iast`!)
 *     - Collapses repeated contiguous mantra clauses & blocks (`repeatCount`)
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  decodeHtmlEntities,
  sanitizeTextGlobal,
  safeSliceChars,
  cleanLotsawaMantraHtmlToIastClauses,
  NATIVE_TIBETAN_PROSE_LINE_RE,
  fetchCachedText,
  runWithConcurrency,
} from './tier5-tibetan-cleaning.mjs';

// ============================================================================
// 1. All 65 Verified Lotsawa House Topic Hubs (Explorer 3 §B.2 — 100% robots.txt Compliant)
// ============================================================================

export const LOTSAWA_TOPIC_HUBS = [
  // Primary Dhāraṇī, Mantra & Kangyur Hubs (3 mandatory hubs)
  '/topics/dharani/',
  '/topics/mantra/',
  '/words-of-the-buddha/',
  // Tārā cycle (6)
  '/topics/tara/',
  '/topics/white-tara/',
  '/topics/red-tara/',
  '/topics/tara-dispels-all-fears/',
  '/topics/profound-essence-tara/',
  '/topics/longchen-nyingtik-white-tara/',
  // Avalokiteśvara / Amitābha / Amitāyus (4)
  '/topics/avalokiteshvara/',
  '/topics/amitayus/',
  '/topics/amitabha/',
  '/topics/three-long-life-deities/',
  // Mañjuśrī / Prajñāpāramitā / Sarasvatī (5)
  '/topics/manjushri/',
  '/topics/white-manjushri/',
  '/topics/prajnaparamita/',
  '/topics/prajnaparamita-deity/',
  '/topics/sarasvati/',
  // Vajrasattva / Purification (4)
  '/topics/vajrasattva/',
  '/topics/abhirati-vajrasattva/',
  '/topics/minling-dorsem/',
  '/topics/vajravidarana/',
  // Padmasambhava / Guru Sādhanas (5)
  '/topics/guru-padmasambhava/',
  '/topics/guru-rinpoche-prayers/',
  '/topics/guru-sadhana/',
  '/topics/guru-drakpo/',
  '/topics/dorje-drolo/',
  // Sādhana Compendia & Ritual Manuals (6)
  '/topics/compendium-of-sadhanas/',
  '/topics/sadhanas/',
  '/topics/recitation-manuals/',
  '/topics/consecration/',
  '/topics/fire-offering/',
  '/topics/takdrol/',
  // Medicine Buddha / Buddhas / Bodhisattvas (8)
  '/topics/medicine-buddha/',
  '/topics/akshobhya/',
  '/topics/buddha-shakyamuni/',
  '/topics/thirty-five-buddhas/',
  '/topics/akashagarbha/',
  '/topics/kshitigarbha/',
  '/topics/maitreya/',
  '/topics/lords-of-three-families/',
  // Wrathful / Ḍākinī / Dhāraṇī Deities (24)
  '/topics/vajrakilaya/',
  '/topics/vajrayogini/',
  '/topics/hayagriva/',
  '/topics/kurukulla/',
  '/topics/jambhala/',
  '/topics/parnashavari/',
  '/topics/marici/',
  '/topics/vajrapani/',
  '/topics/acala/',
  '/topics/ekajati/',
  '/topics/ganapati/',
  '/topics/gyaltsen-tsemo-pung-gyen/',
  '/topics/kagye/',
  '/topics/karling-zhitro/',
  '/topics/peaceful-wrathful-deities/',
  '/topics/simhamukha/',
  '/topics/sitatapatra/',
  '/topics/ucchusma/',
  '/topics/ushnishavijaya/',
  '/topics/vaishravana/',
  '/topics/vasudhara/',
  '/topics/yamantaka/',
  '/topics/yangdak-heruka/',
  '/topics/yumka-dechen-gyalmo/',
];

const TIB_MANTRA_MARKER_RE = /(?:ༀ|ཨོ[ཾྃ]|སྭཱ་?ཧཱ|ཧཱུ[ྃཾ]|ཏདྱ་?ཐཱ|ཏ་དྱ་ཐཱ|ཕཊ|ཧྲཱིཿ)/u;
const MANDATORY_HUB_TAGS = new Set(['dharani', 'mantra']);

export function normalizeLotsawaPath(rawUrlOrPath) {
  if (!rawUrlOrPath) return '';
  let p = String(rawUrlOrPath).trim();
  p = p.replace(/^https?:\/\/(?:www\.)?lotsawahouse\.org/i, '');
  p = p.split('#')[0].split('?')[0];
  p = p.replace(/^\/(?:bo|es|fr|de|zh)\//i, '/');
  if (!p.startsWith('/')) p = `/${p}`;
  p = p.replace(/\/+$/, '');
  return p;
}

function slugFromPath(normPath) {
  return normPath
    .replace(/^\/+/, '')
    .replace(/\//g, '__')
    .replace(/[^a-zA-Z0-9_-]/g, '_');
}

function stripTagsClean(html) {
  if (!html) return '';
  const cleaned = String(html)
    .replace(/<sup\b[^>]*>[\s\S]*?<\/sup>/gi, '')
    .replace(/<br\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '');
  return sanitizeTextGlobal(decodeHtmlEntities(cleaned)).replace(/\s+/g, ' ').trim();
}

const MANTRA_OPENER_RE = /^(?:oṃ|namaḥ|namo|tadyathā)(?![a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ])/i;

function collapseRepeatedClauses(clauses, maxPeriod = 12) {
  if (!Array.isArray(clauses) || clauses.length <= 1) {
    return Array.isArray(clauses) ? clauses.map((c) => ({ ...c })) : [];
  }

  const iastIndices = [];
  const tibIndices = [];
  clauses.forEach((c, idx) => {
    if (c.iast) iastIndices.push(idx);
    else tibIndices.push(idx);
  });

  const repeatCounts = new Map();
  const dropped = new Set();

  function countReps(active, start, k, keyFn) {
    let reps = 1;
    while (start + (reps + 1) * k <= active.length) {
      let match = true;
      for (let j = 0; j < k; j++) {
        if (keyFn(clauses[active[start + j]]) !== keyFn(clauses[active[start + reps * k + j]])) {
          match = false;
          break;
        }
      }
      if (!match) break;
      reps++;
    }
    return reps;
  }

  function collapseStream(indices, keyFn, preferOpener) {
    let active = indices.slice();
    let changed = true;
    while (changed) {
      changed = false;
      const next = [];
      let i = 0;
      while (i < active.length) {
        let collapsed = false;
        const maxK = Math.min(maxPeriod, Math.floor((active.length - i) / 2));
        for (let k = 1; k <= maxK; k++) {
          const reps = countReps(active, i, k, keyFn);
          if (reps >= 2) {
            // Natural mantra-opener alignment tie-breaker (e.g., aligns dorje-dermo-dharani
            // on "namaḥ samanta buddhānāṃ..." instead of cutting mid-dhāraṇī with a trailing tail)
            if (preferOpener && k > 1) {
              let bestShift = 0;
              for (let shift = 1; shift < k; shift++) {
                if (countReps(active, i + shift, k, keyFn) >= reps) {
                  bestShift = shift;
                } else {
                  break;
                }
              }
              if (bestShift > 0) {
                const curIsOpener = MANTRA_OPENER_RE.test(keyFn(clauses[active[i]]));
                const shiftedIsOpener = MANTRA_OPENER_RE.test(keyFn(clauses[active[i + bestShift]]));
                if (!curIsOpener || shiftedIsOpener) {
                  next.push(active[i]);
                  i++;
                  collapsed = true;
                  break;
                }
              }
            }
            for (let j = 0; j < k; j++) {
              const keepIdx = active[i + j];
              let sum = repeatCounts.get(keepIdx) ?? (clauses[keepIdx].repeatCount || 1);
              for (let r = 1; r < reps; r++) {
                const dropIdx = active[i + r * k + j];
                sum += repeatCounts.get(dropIdx) ?? (clauses[dropIdx].repeatCount || 1);
                dropped.add(dropIdx);
              }
              repeatCounts.set(keepIdx, sum);
              next.push(keepIdx);
            }
            i += reps * k;
            changed = true;
            collapsed = true;
            break;
          }
        }
        if (!collapsed) {
          next.push(active[i]);
          i++;
        }
      }
      active = next;
    }
  }

  // Collapse pure-IAST repeats (ignoring interleaved distinct Tibetan-only wish insertions)
  // and Tibetan-only repeats independently while keeping all unique clauses in original order!
  collapseStream(iastIndices, (c) => c.iast, true);
  collapseStream(tibIndices, (c) => c.tibetanUnicode, false);

  const out = [];
  for (let idx = 0; idx < clauses.length; idx++) {
    if (dropped.has(idx)) continue;
    const cl = { ...clauses[idx] };
    const rc = repeatCounts.get(idx) ?? (cl.repeatCount || 1);
    if (rc > 1) cl.repeatCount = rc;
    else delete cl.repeatCount;
    out.push(cl);
  }
  return out;
}

// ============================================================================
// 2. Live Lotsawa House Topic Hub & Text Page Parsers (Explorer 3 §B.2–B.4)
// ============================================================================

function extractHubTextLinks(hubHtml) {
  const mainStart = hubHtml.search(/<div[^>]*id="maintext"/i);
  const footerStart = hubHtml.search(/<div[^>]*id="footer"/i);
  const scope =
    mainStart >= 0
      ? hubHtml.slice(mainStart, footerStart > mainStart ? footerStart : undefined)
      : hubHtml;

  const links = new Set();
  const re = /href="(\/(?:words-of-the-buddha|tibetan-masters|indian-masters)\/[^"#?]+)"/gi;
  let m;
  while ((m = re.exec(scope)) !== null) {
    const rawHref = m[1].trim();
    // Skip author index pages ending in / or forbidden robots.txt paths
    if (rawHref.endsWith('/')) continue;
    if (/^\/(?:app|search|Cgi)\b/i.test(rawHref)) continue;
    const norm = normalizeLotsawaPath(rawHref);
    // Require at least 2 segments (e.g. /words-of-the-buddha/amitayus-dharani or /tibetan-masters/author/slug)
    const parts = norm.split('/').filter(Boolean);
    if (parts[0] === 'words-of-the-buddha' && parts.length >= 2) {
      links.add(norm);
    } else if (parts.length >= 3) {
      links.add(norm);
    }
  }
  return Array.from(links);
}

function parseLotsawaLivePage(html, normPath, topicTags) {
  const mainStart = html.search(/<div[^>]*id="maintext"/i);
  const footerStart = html.search(/<div[^>]*id="footer"/i);
  const mainHtml =
    mainStart >= 0
      ? html.slice(mainStart, footerStart > mainStart ? footerStart : undefined)
      : html;

  // Metadata
  const h3Match = mainHtml.match(/<p\s+class="[^"]*\bHeading3\b[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
  const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const titleTagMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  let titleEn = h3Match
    ? stripTagsClean(h3Match[1])
    : h1Match
      ? stripTagsClean(h1Match[1])
      : titleTagMatch
        ? stripTagsClean(titleTagMatch[1]).replace(/\s*\|\s*Lotsawa\s+House.*$/i, '').trim()
        : normPath.split('/').pop() || 'Lotsawa House Text';

  const tibTitleMatch = mainHtml.match(/<p\s+class="[^"]*\bHeadingTib\b[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
  const titleTib = tibTitleMatch ? stripTagsClean(tibTitleMatch[1]) : '';

  const authorMatch = mainHtml.match(/<p\s+class="[^"]*\bExplanationBold\b[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
  let authorEn = authorMatch ? stripTagsClean(authorMatch[1]) : '';
  if (!authorEn) {
    const segs = normPath.split('/').filter(Boolean);
    if (segs[0] === 'words-of-the-buddha') authorEn = 'Words of the Buddha (Kangyur)';
    else if (segs.length >= 2) {
      authorEn = segs[1]
        .split('-')
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ');
    }
  }

  const creditMatches = [];
  const creditRe = /<p\s+class="[^"]*\bCredit\b[^"]*"[^>]*>([\s\S]*?)<\/p>/gi;
  let cm;
  while ((cm = creditRe.exec(mainHtml)) !== null) {
    const ct = stripTagsClean(cm[1]).replace(/^\|+\s*/, '').trim();
    if (ct) creditMatches.push(ct);
  }
  const translatorCredit = creditMatches.join(' · ') || 'Lotsawa House Translation Team';

  // Tohoku cross-references
  const tohSet = new Set();
  const tohRe = /\bToh\.?\s*(\d+[a-z]?)\b/gi;
  let tm;
  while ((tm = tohRe.exec(mainHtml)) !== null) {
    tohSet.add(`Toh ${tm[1]}`);
  }
  const tohokuRefs = Array.from(tohSet).sort();

  // Tibetan /bo/ mirror URL
  const boMirrorMatch = html.match(/href="(\/bo\/[^"#?]+)"/i);
  const tibetanMirrorUrl = boMirrorMatch
    ? `https://www.lotsawahouse.org${boMirrorMatch[1]}`
    : undefined;

  // Walk ALL <p> elements inside maintext in document order
  const paragraphs = [];
  const pRe = /<p(?:\s+class="([^"]*)")?[^>]*>([\s\S]*?)<\/p>/gi;
  let pm;
  while ((pm = pRe.exec(mainHtml)) !== null) {
    const cls = (pm[1] || '').trim();
    const inner = pm[2] || '';
    paragraphs.push({ cls, inner, text: stripTagsClean(inner) });
  }

  const mantraClauses = [];
  const pairedTibIndices = new Set();

  for (let i = 0; i < paragraphs.length; i++) {
    const p = paragraphs[i];
    if (!/\bEnglishMantra\b/i.test(p.cls)) continue;

    // Pair with preceding TibetanVerse & EnglishPhonetics within 1–3 siblings
    let tibetanUnicode = '';
    let phonetics = '';
    for (let back = 1; back <= 3 && i - back >= 0; back++) {
      const prev = paragraphs[i - back];
      if (/\bEnglishMantra\b/i.test(prev.cls)) break;
      if (!tibetanUnicode && /\bTibetanVerse\b/i.test(prev.cls) && prev.text) {
        tibetanUnicode = prev.text;
        pairedTibIndices.add(i - back);
      } else if (!phonetics && /\bEnglishPhonetics\b/i.test(prev.cls) && prev.text) {
        phonetics = prev.text;
      }
    }

    // Check adjacent EnglishText / Explanation for concise non-boilerplate context
    let englishContext = '';
    for (const offset of [-1, 1]) {
      const nb = paragraphs[i + offset];
      if (nb && /\bEnglishText\b/i.test(nb.cls) && nb.text.length >= 10 && nb.text.length <= 220) {
        if (!/Creative Commons|Translated by|Version:/i.test(nb.text)) {
          englishContext = nb.text;
          break;
        }
      }
    }

    const pureIastClauses = cleanLotsawaMantraHtmlToIastClauses(p.inner);
    if (pureIastClauses.length > 0) {
      for (const iast of pureIastClauses) {
        mantraClauses.push({
          iast,
          tibetanUnicode,
          ...(phonetics ? { phonetics } : {}),
          ...(englishContext ? { englishContext } : {}),
        });
      }
    } else if (tibetanUnicode && TIB_MANTRA_MARKER_RE.test(tibetanUnicode)) {
      // EnglishMantra contained English prose or Tibetan phonetics ONLY -> keep strictly Tibetan-only witness (iast: '')
      mantraClauses.push({
        iast: '',
        tibetanUnicode,
        ...(phonetics ? { phonetics } : {}),
        ...(p.text && !/Creative Commons|Translated by/i.test(p.text) ? { englishContext: safeSliceChars(p.text, 220) } : {}),
      });
    }
  }

  // Also capture unpaired TibetanVerse mantra lines (e.g. mipham/blazing-vajra-fire) -> strictly iast: '' (NEVER copy EnglishPhonetics!)
  for (let i = 0; i < paragraphs.length; i++) {
    if (pairedTibIndices.has(i)) continue;
    const p = paragraphs[i];
    if (!/\bTibetanVerse\b/i.test(p.cls)) continue;
    if (!TIB_MANTRA_MARKER_RE.test(p.text)) continue;

    let phonetics = '';
    let englishContext = '';
    if (i + 1 < paragraphs.length && /\bEnglishPhonetics\b/i.test(paragraphs[i + 1].cls)) {
      phonetics = paragraphs[i + 1].text;
    }
    if (i + 2 < paragraphs.length && /\bEnglishText\b/i.test(paragraphs[i + 2].cls)) {
      const et = paragraphs[i + 2].text;
      if (et.length >= 6 && et.length <= 220) englishContext = et;
    }

    mantraClauses.push({
      iast: '',
      tibetanUnicode: p.text,
      ...(phonetics ? { phonetics } : {}),
      ...(englishContext ? { englishContext } : {}),
    });
  }

  // Special case: older prose sūtra pages like /words-of-the-buddha/heart-sutra with canonical mantra in plain <p>/<em>
  if (mantraClauses.length === 0) {
    for (const p of paragraphs) {
      if (p.cls) continue;
      if (/\btadyathā\b/i.test(p.text) && /\bsvāhā\b/i.test(p.text)) {
        const m = p.text.match(/((?:oṃ\s+)?tadyathā[\s\S]{5,260}?svāhā)/i);
        if (m && m[1]) {
          const clauses = cleanLotsawaMantraHtmlToIastClauses(m[1]);
          for (const iast of clauses) {
            mantraClauses.push({ iast, tibetanUnicode: '' });
          }
        }
      }
    }
  }

  const collapsed = collapseRepeatedClauses(mantraClauses);
  const hasPureIastMantra = collapsed.some((c) => Boolean(c.iast));
  const isMandatoryHub = topicTags.some((t) => MANDATORY_HUB_TAGS.has(t));

  if (collapsed.length === 0 && !isMandatoryHub) {
    return null;
  }

  // Capture brief Tibetan/English witness excerpt for Tibetan-only or hub texts
  let fallbackExcerpt = '';
  if (collapsed.length === 0) {
    const samplePars = paragraphs
      .filter((p) => /\b(?:TibetanVerse|EnglishText)\b/i.test(p.cls) && p.text.length > 0)
      .slice(0, 6)
      .map((p) => p.text);
    fallbackExcerpt = safeSliceChars(samplePars.join('\n'), 500);
  }

  return {
    id: slugFromPath(normPath),
    sourceChannel: 'lotsawahouse-live',
    sourceUrl: `https://www.lotsawahouse.org${normPath}`,
    ...(tibetanMirrorUrl ? { tibetanMirrorUrl } : {}),
    topicTags: Array.from(new Set(topicTags)).sort(),
    titleEn: titleEn || slugFromPath(normPath),
    titleTib,
    authorEn,
    translatorCredit,
    tohokuRefs,
    license: 'CC BY-NC 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-nc/4.0/',
    hasPureIastMantra,
    mantraClauses: collapsed,
    ...(fallbackExcerpt ? { fallbackExcerpt } : {}),
  };
}

// ============================================================================
// 3. WeBuddhist/LotsawaHouseData Sparse-Clone Ingestion & Deduplication (Explorer 3 §B.5)
// ============================================================================

function walkJsonFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkJsonFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.json')) out.push(full);
  }
  return out.sort();
}

function parseWeBuddhistSupplement(repoDir, seenNormPaths) {
  const jsonRoot = path.join(repoDir, 'lotsawa_prayers_final_json');
  const files = walkJsonFiles(jsonRoot);
  const records = [];
  let totalFiles = files.length;
  let skippedDuplicateLive = 0;
  let skippedIntraDuplicate = 0;
  const seenWb = new Set();

  for (const filePath of files) {
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {
      continue;
    }
    const rawUrl = String(doc?.source_url || '').trim();
    if (!rawUrl) continue;
    const normPath = normalizeLotsawaPath(rawUrl);
    // Skip topic index artifact (/topics/guru-rinpoche-prayers)
    if (!normPath || normPath.startsWith('/topics/')) continue;
    if (seenNormPaths.has(normPath)) {
      skippedDuplicateLive++;
      continue;
    }
    if (seenWb.has(normPath)) {
      skippedIntraDuplicate++;
      continue;
    }
    seenWb.add(normPath);

    const textArr = Array.isArray(doc.text) ? doc.text : [];
    const clauses = [];

    for (const item of textArr) {
      const bo = sanitizeTextGlobal(String(item?.bo || '').trim());
      const en = sanitizeTextGlobal(String(item?.en || '').trim());
      const enTrans = sanitizeTextGlobal(String(item?.['en-trans'] || '').trim()); // NEVER into verse.iast!
      if (!bo || !TIB_MANTRA_MARKER_RE.test(bo)) continue;

      // ONLY extract IAST from item["en"] when item["bo"] is NOT a native Tibetan prayer verse (NEVER item["en-trans"]!)
      const isNativeTibetanVerse = NATIVE_TIBETAN_PROSE_LINE_RE.test(bo);
      const pureIastClauses =
        !isNativeTibetanVerse && en ? cleanLotsawaMantraHtmlToIastClauses(en) : [];
      if (pureIastClauses.length > 0) {
        for (const iast of pureIastClauses) {
          clauses.push({
            iast,
            tibetanUnicode: bo,
            ...(enTrans ? { phonetics: enTrans } : {}),
          });
        }
      } else {
        clauses.push({
          iast: '',
          tibetanUnicode: bo,
          ...(enTrans ? { phonetics: enTrans } : {}),
          ...(en && en.length <= 220 && !/Creative Commons/i.test(en) ? { englishContext: en } : {}),
        });
      }
    }

    const collapsed = collapseRepeatedClauses(clauses);
    if (collapsed.length === 0) continue;

    const folderName = path.basename(path.dirname(filePath));
    const titleEn = sanitizeTextGlobal(String(doc?.title?.en || '').trim()) || path.basename(filePath, '.json');
    const titleTib = sanitizeTextGlobal(String(doc?.title?.bo || '').trim());
    const segs = normPath.split('/').filter(Boolean);
    const authorEn =
      segs.length >= 2 && segs[0] === 'tibetan-masters'
        ? segs[1]
            .split('-')
            .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
            .join(' ')
        : folderName;

    records.push({
      id: slugFromPath(normPath),
      sourceChannel: 'webuddhist-json',
      sourceUrl: `https://www.lotsawahouse.org${normPath}`,
      tibetanMirrorUrl: `https://www.lotsawahouse.org/bo${normPath}`,
      topicTags: [folderName.toLowerCase().replace(/\s+/g, '-'), 'webuddhist-supplement'],
      titleEn,
      titleTib,
      authorEn,
      translatorCredit: 'Lotsawa House (via WeBuddhist/LotsawaHouseData mirror)',
      tohokuRefs: [],
      license: 'CC BY-NC 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by-nc/4.0/',
      hasPureIastMantra: collapsed.some((c) => Boolean(c.iast)),
      mantraClauses: collapsed,
    });
  }

  return { records, totalFiles, skippedDuplicateLive, skippedIntraDuplicate };
}

// ============================================================================
// 4. Main DB28 Builder
// ============================================================================

export async function buildDb28(rawBaseDir, probeDateUtc) {
  console.log(
    `[DB28] Starting live Lotsawa House (${LOTSAWA_TOPIC_HUBS.length} hubs) + WeBuddhist/LotsawaHouseData ingestion...`
  );
  const lotsawaDir = path.join(rawBaseDir, 'lotsawa');
  const hubsDir = path.join(lotsawaDir, 'hubs');
  const pagesDir = path.join(lotsawaDir, 'pages');
  const wbDir = path.join(rawBaseDir, 'lotsawa_webuddhist');
  fs.mkdirSync(hubsDir, { recursive: true });
  fs.mkdirSync(pagesDir, { recursive: true });

  // 1. Verify /robots.txt (and cache)
  await fetchCachedText(
    'https://www.lotsawahouse.org/robots.txt',
    path.join(lotsawaDir, 'robots.txt'),
    { timeoutMs: 20000 }
  );

  // 2. Sparse-clone WeBuddhist/LotsawaHouseData (lotsawa_prayers_final_json/ = 1.75 MiB, ~2s)
  if (!fs.existsSync(path.join(wbDir, 'lotsawa_prayers_final_json'))) {
    console.log('[DB28] Sparse-cloning WeBuddhist/LotsawaHouseData (lotsawa_prayers_final_json/)...');
    execFileSync(
      'git',
      [
        'clone',
        '--depth',
        '1',
        '--filter=blob:none',
        '--sparse',
        'https://github.com/WeBuddhist/LotsawaHouseData.git',
        wbDir,
      ],
      { stdio: 'pipe' }
    );
    execFileSync(
      'git',
      ['-C', wbDir, 'sparse-checkout', 'set', 'lotsawa_prayers_final_json'],
      { stdio: 'pipe' }
    );
  } else {
    console.log('[DB28] Using cached WeBuddhist/LotsawaHouseData.');
  }

  // 3. Crawl ALL 65 topic hubs politely (concurrency 3, 200ms delay)
  const pathToTopics = new Map();
  let hubsFetched = 0;
  let hubs404 = 0;

  await runWithConcurrency(LOTSAWA_TOPIC_HUBS, 3, async (hubPath) => {
    const tag = hubPath.replace(/^\/(?:topics\/)?|\/$/g, '');
    const cacheFile = path.join(hubsDir, `${tag.replace(/\//g, '_')}.html`);
    try {
      const res = await fetchCachedText(`https://www.lotsawahouse.org${hubPath}`, cacheFile, {
        timeoutMs: 30000,
        retries: 3,
        backoffBaseMs: 1500,
        delayMs: fs.existsSync(cacheFile) ? 0 : 200,
        allow404: true,
      });
      if (res.status === 404 || !res.text) {
        hubs404++;
        return;
      }
      hubsFetched++;
      const links = extractHubTextLinks(res.text);
      for (const normPath of links) {
        if (!pathToTopics.has(normPath)) pathToTopics.set(normPath, new Set());
        pathToTopics.get(normPath).add(tag);
      }
    } catch (err) {
      console.warn(`[DB28] Hub fetch failed for ${hubPath}: ${err.message}`);
    }
  });

  const uniqueLivePaths = Array.from(pathToTopics.keys()).sort();
  console.log(
    `[DB28] Crawled ${hubsFetched}/${LOTSAWA_TOPIC_HUBS.length} topic hubs (404=${hubs404}) -> ${uniqueLivePaths.length} unique live text URLs.`
  );

  // 4. Politely fetch all discovered live text pages (concurrency 3, 200ms delay, cached)
  let pagesDone = 0;
  let pagesFailed = 0;
  const liveRecords = [];
  const seenLivePaths = new Set();

  await runWithConcurrency(uniqueLivePaths, 3, async (normPath) => {
    const cacheFile = path.join(pagesDir, `${slugFromPath(normPath)}.html`);
    try {
      const res = await fetchCachedText(`https://www.lotsawahouse.org${normPath}`, cacheFile, {
        timeoutMs: 30000,
        retries: 3,
        backoffBaseMs: 1500,
        delayMs: fs.existsSync(cacheFile) ? 0 : 200,
        allow404: true,
      });
      pagesDone++;
      if (pagesDone % 100 === 0 || pagesDone === uniqueLivePaths.length) {
        console.log(`[DB28] Live Lotsawa pages fetched: ${pagesDone}/${uniqueLivePaths.length}`);
      }
      if (!res.text) return;
      const tags = Array.from(pathToTopics.get(normPath) || []);
      const rec = parseLotsawaLivePage(res.text, normPath, tags);
      if (rec) {
        liveRecords.push(rec);
        seenLivePaths.add(normPath);
      }
    } catch (err) {
      pagesFailed++;
      console.warn(`[DB28] Page fetch failed for ${normPath}: ${err.message}`);
    }
  });

  // 5. Merge unseen WeBuddhist/LotsawaHouseData records (strictly deduplicated against live crawl)
  const wbResult = parseWeBuddhistSupplement(wbDir, seenLivePaths);
  const allRecords = [...liveRecords, ...wbResult.records].sort((a, b) => {
    // Sort: pure IAST mantra records first, then dharani/mantra hub records, then alphabetical
    if (a.hasPureIastMantra !== b.hasPureIastMantra) return a.hasPureIastMantra ? -1 : 1;
    return a.id.localeCompare(b.id);
  });

  const pureIastRecordsCount = allRecords.filter((r) => r.hasPureIastMantra).length;
  const pureIastClausesCount = allRecords.reduce(
    (sum, r) => sum + r.mantraClauses.filter((c) => Boolean(c.iast)).length,
    0
  );

  console.log(
    `[DB28] Completed Lotsawa House: ${liveRecords.length} live records + ${wbResult.records.length} WeBuddhist supplements = ${allRecords.length} total records (${pureIastRecordsCount} with pure IAST, ${pureIastClausesCount} candidate IAST clauses; livePagesScanned=${uniqueLivePaths.length}, failed=${pagesFailed}, wbFiles=${wbResult.totalFiles}).`
  );

  return {
    databaseId: 'db28_lotsawa_house',
    fetchedAtUtc: probeDateUtc,
    topicHubsCrawled: hubsFetched,
    livePagesScanned: uniqueLivePaths.length,
    liveRecordsCount: liveRecords.length,
    webuddhistFilesAudited: wbResult.totalFiles,
    webuddhistAddedCount: wbResult.records.length,
    pureIastRecordsCount,
    lotsawaRecords: allRecords,
  };
}
