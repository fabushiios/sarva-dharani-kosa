/**
 * scripts/lib/tier5-sanskrit-db18.mjs
 *
 * DB18 (db18_ngmcp) — NGMCP Nepal-German Manuscript Cataloguing Project
 * Primary Source 1: CC0-1.0 `INDOLOGY/NGMCP-Descriptive-Catalogue` (15,834 HTMLs -> ~1,100 authentic Buddhist MSS)
 * Primary Source 2: Live Hamburg University Solr (`buddhist:1 OR subject_Label:Dhāraṇī` = 10,986 docs + 155,013 global facets)
 *
 * Implements Explorer 2's verified recipes:
 *  - 2-tier Buddhist vs Hindu discriminator
 *  - Dual excerpt header parser (`<h3>` and `<b>«...»</b>`)
 *  - Greek ῑ (U+1FD1) -> Latin ī, ṁ -> ṃ, ʼ -> ', MS ornaments strip
 *  - Strict Newari isolation (Newari-only MSS emit zero Sanskrit verses; bilingual Sanskrit+Newari isolates Sanskrit clauses only)
 *  - Double-encoded Hamburg archive URL + CC0 GitHub raw URL + MyCoRe `/receive/<id>` join by Reel No.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  RAW_CACHE_ROOT,
  PROBE_DATE_UTC,
  ensureDir,
  fetchHttpsInsecureJsonCached,
  decodeHtmlEntities,
  scrubTextSafe,
  sanitizeStrictIast,
} from './tier5-sanskrit-common.mjs';

const REPO_URL = 'https://github.com/INDOLOGY/NGMCP-Descriptive-Catalogue.git';
const CLONE_DIR = path.join(RAW_CACHE_ROOT, 'ngmcp_catalogue');
const SOLR_CACHE_DIR = path.join(RAW_CACHE_ROOT, 'ngmcp_solr');
const SOLR_BASE = 'https://catalogue.ngmcp.uni-hamburg.de/servlets/solr/select';

const IAST_CHAR = 'a-zA-ZāīūṛṝḷḹēōṃḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ';
const U_LEFT = `(?<![${IAST_CHAR}])`;
const U_RIGHT = `(?![${IAST_CHAR}])`;

const PRIMARY_BUDDHIST_SUBJ_RE = new RegExp(
  `${U_LEFT}(?:bauddha|buddhist|dhāraṇī|dharani|avadāna|prajñāpāramitā|bodhisattva|vajrayāna|mahāyāna|jātaka)${U_RIGHT}`,
  'i'
);
const PRIMARY_BUDDHIST_CAT_RE = /(?:bauddha|dhāraṇī|dharani|avadāna)/i;

// Unicode-safe boundary so Śaivatantra / Śaiva / Śākta / Āyurveda / Vedānta / Jyotiṣa / Dharmaśāstra / Nyāya / Nīti ACTUALLY match!
const HINDU_EXCLUSION_SUBJ_RE = new RegExp(
  `${U_LEFT}(?:śaiva|saiva|śākta|sakta|vaiṣṇava|vaisnava|jyotiṣa|jyautiṣa|āyurveda|vedānta|vedanta|purāṇa|pūrāṇa|nyāya|mīmāṃsā|sāṃkhya|dharmaśāstra|mahābhārata|rāmāyaṇa|upaniṣad|veda|vyākaraṇa|itihāsa|nīti|ratnaśāstra|śilpaśāstra)`,
  'i'
);

const HINDU_DEFINITE_CONTENT_RE =
  /(?:śrīīśvara\s+uvāca|īśvarovāca|śrīpārvaty\s+uvāca|caṇḍikādevyai\s+namaḥ|bhavānītārā|bhavānīrahasiprītyā|haragaurīsa[ṃm]vād|kṛṣṇarjunasa[ṃm]vād|śā[ṃṅ]khāyanatantr|o[ṃṁ]\s+namaḥ\s+śivāyaḥ?|śivāya\s+namaḥ|ity\s+āha\s+bhagavān\s+śivaḥ|viṣṇave\s+namaḥ|o[ṃṁ]\s+namo\s+bhagavate\s+vāsudevāya|viṣṇuṃ\s+śaraṇaṃ\s+prapadye|vedāṃtaśāstram|śivaśakti|śrītripuraharāya\s+nama|oṃ\s+namo\s+bhagavate\s+rudrāya|oṃ\s+namo\s+maheśvarāya|ācamya\s+prāṇānāyamya|horāvidāṃ|ketubhāvaphal|śūdrakakailāśa|baudhāyanokta|āhitāmner\s+maraṇa|nirvikalpakajñānasya|praṇamyeśapadā[ṃm]bhojaṃ\s+mahādevena|purākailāsa[^|]{0,20}śikhare|skandapurāṇe|sakaṃdapuāṇe|datātrayataṃtre|īśvarapārvavatīsamvāde|ādivarāhapurāṇe|varāhapurāṇe|nepālamahātmye|śrīvarāha\s+uvā?ca|sūta\s+uvāca|śivodirītān|nīlakaṇṭhāṣṭaka|cāmu[ṃṇ]ḍe\s+mu[ṃṇ]ḍamālini|gaṇapatiṃ\s+ca\s+herambaṃ|saptasatyās|buddhicānake|śucipiṇḍavidhi|rasasaṃskāram)/i;

const HINDU_DEFINITE_TITLE_RE =
  /(?:ātmabodha|ātmatattvajātivicāra|yogārṇavādi|kulasarvasva|aṣṭākṣarīvidhi|dhāraṇāsarasvatīmantra|āhitāgnimaraṇa|mahāsa[ṅṇ]grāmaratnakaraṇḍaka|ratnakaraṇḍaka|jñānamālā|nirvikalpavāda|nirvikalpakatvavāda|mātṛkāgaṇeśapūjāvidhi|ratnamālāvṛtti|ratnaparīkṣāṭīkā|agastyasaṃhitā|kārīrīprayoga|baudhāyana|maheśvarasahasranāma|paramārthasāra|mokṣasopāna|kālīkulapañcaśataka|kālīkula|dattātreyatantra|mahāsaṃsāradīpaka|vajrayoginīnīlakaṇṭhamāhātmya|nīlakaṇṭhamāhātmya|guhyakālīsudhādhārā|guhyakālī|paśupatiguhyakālī|nīlakaṇṭhāṣṭaka|navarātrapūjā|bhaumapūjā|cā[nṇ]akyanīti|daśāhavidhi|ekādaśāhavidhi|amṛtīkaraṇa)/i;

// Authenticated Nepalese Buddhist MSS that carry non-Buddhist Subject tags or a Newar scribal `śrīgaṇeśāya namaḥ`
const AUTHENTIC_BUDDHIST_EXCEPTION_TITLE_RE =
  /(?:svaya[ṃm]bhū|śatasāhasrikā|prajñāpāramitā|catuḥpīṭha|ḍākārṇava|bhadrakalpāvadāna|mahāvastvavadāna|lalitavistara|saundarananda|kālacakrānusārigaṇita|caryāgīta|pañcabuddha|bauddhacitra|devatāpratimālakṣaṇa|caityamāhātmya|pāpaparimocana|yamāripūjā|sragdharāstotra|saṅkṣepajapapaddhati|adbhutakuladīpaka)/i;

const SECONDARY_BUDDHIST_OPENING_RE =
  /(?:oṃ\s+namo\s+ratnatrayāya|namo\s+ratnatrayāya|oṃ\s+namo\s+buddhāya|namo\s+buddhāya|namaḥ\s+sarvabuddhabodhisattvebhyaḥ|oṃ\s+namaḥ\s+śrīsarvabuddh|namaḥ\s+śrīvajrayoginyai|oṃ\s+namo\s+jñānaḍākinyai|oṃ\s+namo\s+bhagavatyai\s+ārya(?:tār|vasudh|prajñ)|ye\s+dharmā\s+hetuprabhavā)/i;

const EXCLUSIVE_BUDDHIST_TITLE_RE =
  /(?:dhāraṇī|prajñāpāramitā|saddharmapuṇḍarīka|suvarṇaprabhāsa|laṅkāvatārasūtra|gaṇḍavyūha|samādhirāja|daśabhūmika|lalitavistara|guhyasamāja|hevajra|cakrasaṃvara|saṃvarodaya|vajravārāhī|vajrayoginī|caṇḍamahāroṣaṇa|mañjuśrīmūlakalpa|nāmasaṅgīti|pañcarakṣā|mahāpratisarā|mahāmāyūrī|mahāsāhasra|mahāmantrānusāriṇī|mahāśītavatī|uṣṇīṣavijayā|sitātapatrā|aparimitāyu|vasudhārā|vasundharā|avalokiteśvara|lokeśvara|kāraṇḍavyūha|svayambhūpurāṇa|bodhicaryāvatāra|sādhanamālā|sādhanasamuccaya|niṣpannayogāvalī|kriyāsamuccaya|vajrāvalī|kālacakratantra|vimalaprabhā|abhisamayālaṅkāra|tattvasaṅgraha|advayavajra|heruka|yamāri|yamāntaka|kurukullā|mārīcī|parṇaśavarī|bhṛkuṭī|jāṅgulī|sragdharāstotra|āryatārā|tārābhaṭṭārikā|bhaiṣajyaguru|amitābha|amitāyus|amoghapāśa|durgatipariśodhana)/i;

// Unconditional Newari colophon & prose detector (runs on ALL DB18 clauses regardless of Language tag!)
const NEWARI_CLAUSE_RE = new RegExp(
  `${U_LEFT}(?:thva\\s+ku(?:hn|nh)u|kuhnu|kunhu|thva|thvaṃ|juro|julo|julaṃ|jula|juyāo|juyā|juyāva|juko|dhālasā|siddhayakā|sidhayakā|siddhayāṅā|yāṅā|yāña|yāya|yāye|yānāo|yānā|yāta|yāka|coyā|coya|coseṃ|cosyaṃ|cose\\s+tayā|dvayakā|thutiyā|thama\\s+svārtha|nimittina|dhuṃkā|dhuṃkāo|dhuṃkāva|dhūna|validhūna|thyaṃ|kāva|sihna|hnāpā|yāgu|ākhara|vijyāka|vījyāka|savijyānāva|hītayānāva|dhāyakā|uddhārayānā|parameśvarayā|mahāyānayā|jajamānayā|tolavahināyā|saovāhā|coṅāverasa|jusyaṃ|vayāo|bāhāracche|laṃkha|thuyāḍo|kaumāḍo|thāyāvaṃ|jinaṃkanyatpanā|vaṃthu|kvathyāka|gathiṃhmā|bhimasenyā\\s+ke\\s+pā|viyājuhā|sāla\\s+miti|miti\\s+[a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ]+\\s+śu\\s*di|roja\\s+(?:śubh|mā)|chagu|nigu|sogu|dāyā|dayāo|chāyā|chāya|nvāyā|bvayā|conā|cona|syāta|mhayā|mha|vaṃsā|thvayā|thvatena|khao|thukā|khyo|khe|sādhana\\s+yāya|bāhālayā|mahāvihārayā|padhiṣṭhāyāṅā|ālaṃbhayāña|vyākhyānayā|cakāva)${U_RIGHT}|bāhālayā|mahāvihārayā|bāhāracche|cosyaṃ|viyājuhā|siddhayakā|sidhayakā|siddhayāṅā|hnāpā|yāgu|sihna|vījyāka|savijyānāva|hītayānāva|uddhārayānā|parameśvarayā|mahāyānayā|jajamānayā|tolavahināyā|coṅāverasa|thuyāḍo|kaumāḍo|thāyāvaṃ|jinaṃkanyatpanā|kvathyāka`,
  'i'
);

const DB18_EDITORIAL_LEAK_RE = new RegExp(
  `${U_LEFT}(?:ref\\s+name|ref\\s+read|ref\\s+for|ref\\s+ac|ref\\s+pāda|ftn|illegible|unmetrical|unmetric|hypometrical|hypometric|stanza|metre|meter|pāda\\s+[a-d]\\s+is|case-ending|missing|usually|possibly|according\\s+to|colophon|beginning|sub-?colophons?|sic|corrupt|damaged|unclear|omitted|inserted|deleted|marginal|folio|etc)${U_RIGHT}|\\b(?:Line|End|Beginning|Colophons?|Sub-?Colophons?)\\s*:|['"]\\s*(?:End|Beginning|Colophon|Line)\\s*['"]|^[rv]\\s*[–-]\\s*[rv]?\\s*:|\\bRead\\s+[a-zāīūṛ]|\\bref\\s*$|\\bFor\\s+[a-zāīūṛ]`,
  'i'
);

const EXCERPT_HDR_RE =
  /(?:<h3[^>]*>[\s\S]*?<span[^>]*>([^<]+)<\/span>[\s\S]*?<\/h3>|<b>\s*«([^»]+)»\s*<\/b>)/gi;

function ensureNgmcpClone() {
  const docsDir = path.join(CLONE_DIR, 'docs');
  if (fs.existsSync(docsDir) && fs.readdirSync(docsDir).length > 1000) {
    console.log('[DB18] Using cached INDOLOGY/NGMCP-Descriptive-Catalogue clone');
    return docsDir;
  }
  ensureDir(path.dirname(CLONE_DIR));
  if (fs.existsSync(CLONE_DIR)) {
    fs.rmSync(CLONE_DIR, { recursive: true, force: true });
  }
  console.log('[DB18] Shallow-cloning INDOLOGY/NGMCP-Descriptive-Catalogue (CC0-1.0)...');
  execFileSync('git', ['clone', '--depth', '1', REPO_URL, CLONE_DIR], {
    stdio: 'pipe',
    timeout: 180000,
  });
  return docsDir;
}

function stripHtmlClean(html) {
  // CRITICAL: Strip MediaWiki <ref>...</ref> (BOTH raw AND HTML-entity-encoded `&lt;ref...&gt;...&lt;/ref&gt;`)
  // TOGETHER WITH THEIR INNER EDITORIAL FOOTNOTE TEXT before stripping remaining HTML tags!
  let s = String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<sup[^>]*class=["'][^"']*reference[^"']*["'][^>]*>[\s\S]*?<\/sup>/gi, ' ')
    .replace(/<ref\b[^>]*>[\s\S]*?<\/ref>/gi, ' ')
    .replace(/<ref\b[^>]*\/\s*>/gi, ' ')
    .replace(/&lt;ref\b[\s\S]*?&lt;\/ref&gt;/gi, ' ')
    .replace(/&lt;ref\b[^&]*\/&gt;/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');

  // Decode HTML entities, then sweep any decoded <ref>...</ref> or residual tags a second time
  s = decodeHtmlEntities(s)
    .replace(/<ref\b[^>]*>[\s\S]*?<\/ref>/gi, ' ')
    .replace(/<ref\b[^>]*\/\s*>/gi, ' ')
    .replace(/<\/?ref\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');

  // Normalize Greek ῑ (U+1FD1) / Ῑ (U+1FD9) -> Latin ī / Ī GLOBALLY across ALL DB18 fields!
  return scrubTextSafe(s)
    .replace(/\u1FD1/g, 'ī')
    .replace(/\u1FD9/g, 'Ī')
    .replace(/\s+/g, ' ')
    .trim();
}

function sanitizeNgmcpSanskritRaw(raw) {
  let s = scrubTextSafe(raw)
    .replace(/\u1FD1/g, 'ī')
    .replace(/\u1FD9/g, 'Ī')
    .replace(/<ref\b[^>]*>[\s\S]*?<\/ref>/gi, ' ')
    .replace(/<\/?ref\b[^>]*>/gi, ' ')
    .replace(/ṁ/g, 'ṃ')
    .replace(/Ṁ/g, 'Ṃ')
    .replace(/[ʼ’‘]/g, "'")
    .replace(/\u00AD/g, '')
    .replace(/\(!\)/g, '')
    .replace(/\(\?\)/g, '')
    // Strip catalog section prefixes & inline line/folio markers (`Beginning:`, `Sub-Colophons:`, `' End '`, `r – v :`, `Line :`, `etc.`)
    .replace(
      new RegExp(`${U_LEFT}(?:Beginning|End|Colophons?|Sub-?colophons?)\\s*(?:of\\s+[^:|]{1,60})?\\s*:\\s*`, 'gi'),
      ' '
    )
    .replace(/['"]\s*(?:End|Beginning|Colophon|Line)\s*['"]/gi, ' ')
    .replace(new RegExp(`${U_LEFT}Line\\s*:\\s*`, 'gi'), ' ')
    .replace(/(?:^|\|\s*)[rv]\s*[–-]\s*[rv]?\s*:\s*/gi, ' ')
    .replace(/(?:^|\s)etc\.\s*/gi, ' ')
    // Strip English parenthetical editorial notes & folio/exposure citations (`(fo. 1r–2v)`, `(x. 1:2–3)`, `(fol. 1v)`)
    .replace(
      /\([^)]*(?:syllable|stanza|metre|meter|metric|unmetric|missing|illegible|case-ending|pāda|read\b|error\b|for\s+[a-z]|according\s+to|usually|possibly|hypometric|omitted|corrupt|damaged|unclear|margin|fol\.?|fo\.?|exp\.?|line|l\.?)[^)]*\)/gi,
      ' '
    )
    .replace(/\(\s*(?:fo\.?|x\.?)\s*[^)]{0,32}\)/gi, ' ')
    .replace(/\(\d+[rvab]?\d*(?:[–-]\d+[rvab]?\d*)?\)/gi, ' ')
    // Strip raw lacuna dot groups, stray colons, mid-word OCR dots, isolated dots & double commas
    .replace(/\(\s*(?:\.\s*)+\)/g, ' ')
    .replace(/\.{2,}/g, ' ')
    .replace(new RegExp(`([${IAST_CHAR}])\\.([${IAST_CHAR}])`, 'g'), '$1$2')
    .replace(/\s*\.\s*/g, ' ')
    .replace(/\s*:\s*/g, ' ')
    .replace(/,{2,}/g, ',')
    .replace(/[❁❖۞※〇○‥…†‡°º•]/g, ' ')
    .replace(/[⟨⟩〈〉⁅⁆⟪⟫⌠⌡\[\]{}«»]/g, '')
    .replace(/‒/g, '-')
    .replace(/[0-9]+/g, ' ');

  // Unwrap diplomatic restoration parens cleanly (`a(dbhe)n` -> `adbhen`, `pha(ṭ)` -> `phaṭ`, `ci(tta-)` -> `citta`, `(ā huṃ )` -> `ā huṃ`)
  for (let pass = 0; pass < 3; pass++) {
    s = s
      .replace(
        new RegExp(`([${IAST_CHAR}])\\(([${IAST_CHAR}'\\-!\\s]{1,36})\\)`, 'g'),
        (_, a, b) => a + b.replace(/[!]/g, '').trim()
      )
      .replace(
        new RegExp(`(?<=\\s|^)\\(([${IAST_CHAR}'!]{1,20})\\)([${IAST_CHAR}])`, 'g'),
        (_, a, b) => a.replace(/[!]/g, '').trim() + b
      );
  }
  // Remove any remaining empty/editorial parentheses so zero stray or unbalanced parens survive in DB18 verses
  s = s.replace(/[()]/g, ' ');

  return s.replace(/\s+/g, ' ').trim();
}

function toHamburgArchiveUrl(githubFilename) {
  const underscored = githubFilename.replace(/ /g, '_');
  const once = encodeURIComponent(underscored).replace(
    /[()]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()
  );
  const twice = once.replace(/%/g, '%25');
  return `https://www-archiv.fdm.uni-hamburg.de/ngmcp/${twice}`;
}

function toGithubRawUrl(githubFilename) {
  return `https://raw.githubusercontent.com/INDOLOGY/NGMCP-Descriptive-Catalogue/main/docs/${encodeURIComponent(
    githubFilename
  )}`;
}

function normalizeReelKey(reel) {
  return String(reel || '')
    .replace(/\s+/g, ' ')
    .replace(/([A-Z])\s+(\d)/, '$1 $2')
    .trim()
    .toUpperCase();
}

function parseNgmcpHtmlFile(filename, html) {
  const startIdx = html.indexOf('<div class="mw-parser-output">');
  if (startIdx < 0) return null;
  let endIdx = html.indexOf('<!-- NewPP', startIdx);
  if (endIdx < 0) endIdx = html.indexOf('<div class="printfooter">', startIdx);
  const body = endIdx > startIdx ? html.slice(startIdx, endIdx) : html.slice(startIdx);

  // Extract metadata <p><b>Key</b> Value</p>
  const fields = {};
  for (const m of body.matchAll(
    /<p>(?:<br\s*\/?>\s*)?<b>([^<]{2,40})<\/b>:?\s*([\s\S]*?)<\/p>/gi
  )) {
    const key = m[1].replace(/[:\s]+$/, '').trim();
    const val = stripHtmlClean(m[2]);
    if (val && !fields[key]) fields[key] = val;
  }

  // Categories
  const categories = [];
  const catSet = new Set();
  for (const m of html.matchAll(/Category:([^"<#]+)/g)) {
    const c = decodeURIComponent(m[1].replace(/_/g, ' ')).trim();
    if (c && !catSet.has(c)) {
      catSet.add(c);
      categories.push(c);
    }
  }

  // Manuscript Features notes
  let featuresNote = '';
  const featMatch = body.match(
    /<h2[^>]*>[\s\S]*?id="Manuscript_Features"[\s\S]*?<\/h2>([\s\S]*?)(?=<h2|$)/i
  );
  if (featMatch) {
    featuresNote = stripHtmlClean(featMatch[1]).slice(0, 600);
  }

  // Excerpts section
  const excerpts = {
    beginning: '',
    end: '',
    colophon: '',
    completeTranscript: '',
  };
  const excMatch = body.match(
    /<h2[^>]*>[\s\S]*?id="Excerpts"[\s\S]*?<\/h2>([\s\S]*?)(?=<h2[^>]*>[\s\S]*?id="(?:Microfilm_Details|Bibliography|Notes)"|<h2|$)/i
  );
  if (excMatch) {
    const excBody = excMatch[1];
    const headers = [];
    EXCERPT_HDR_RE.lastIndex = 0;
    let hm;
    while ((hm = EXCERPT_HDR_RE.exec(excBody)) !== null) {
      headers.push({
        label: (hm[1] || hm[2] || '').trim(),
        start: hm.index,
        contentStart: hm.index + hm[0].length,
      });
    }
    for (let i = 0; i < headers.length; i++) {
      const h = headers[i];
      const nextStart = i + 1 < headers.length ? headers[i + 1].start : excBody.length;
      const chunkText = stripHtmlClean(excBody.slice(h.contentStart, nextStart));
      if (!chunkText) continue;
      const low = h.label.toLowerCase();
      if (low.includes('complete transcript') && !excerpts.completeTranscript) {
        excerpts.completeTranscript = chunkText.slice(0, 1000);
      } else if (low.includes('beginning') && !excerpts.beginning) {
        excerpts.beginning = chunkText.slice(0, 1000);
      } else if (low.includes('colophon') && !excerpts.colophon) {
        excerpts.colophon = chunkText.slice(0, 1000);
      } else if (low.includes('end') && !excerpts.end) {
        excerpts.end = chunkText.slice(0, 1000);
      }
    }
  }

  const title = fields['Title'] || filename.replace(/\.html$/i, '');
  const subject = fields['Subject'] || '';
  const language = fields['Language'] || '';
  const excerptCombined = [
    excerpts.beginning,
    excerpts.end,
    excerpts.colophon,
    excerpts.completeTranscript,
  ]
    .filter(Boolean)
    .join('\n');

  // 2-tier Buddhist vs Hindu discriminator (strictly excluding Hindu/Āyurveda MSS BEFORE EXCLUSIVE_BUDDHIST_TITLE_RE!)
  const isAuthBuddhistException = AUTHENTIC_BUDDHIST_EXCEPTION_TITLE_RE.test(title);
  const isAyurvedaSubject = /āyurveda|ayurveda/i.test(subject) && !/\b(?:bauddha|buddhist)\b/i.test(subject);
  const isHinduSubject =
    HINDU_EXCLUSION_SUBJ_RE.test(subject) && !/\b(?:bauddha|buddhist)\b/i.test(subject);
  const isHinduContent = HINDU_DEFINITE_CONTENT_RE.test(excerptCombined);
  const isHinduTitle = HINDU_DEFINITE_TITLE_RE.test(title);
  const isHinduMedicalLankavatara =
    /laṅkāvatāra/i.test(title) && (/āyurveda/i.test(subject) || /rudrāya|maheśvarāya|cikitsit/i.test(excerptCombined));
  const isHinduMahakalaTantra =
    /mahākālatantra/i.test(title) && /śaiva/i.test(subject);

  if (
    isHinduMedicalLankavatara ||
    isHinduMahakalaTantra ||
    (isAyurvedaSubject && !isAuthBuddhistException) ||
    (isHinduTitle && !isAuthBuddhistException) ||
    (isHinduContent && !isAuthBuddhistException)
  ) {
    return null;
  }
  if (isHinduSubject && !isAuthBuddhistException) {
    // Allow ONLY authentic Buddhist texts mis-tagged under Jyautiṣa/Kathā that explicitly invoke Buddha/Ratnatraya
    const hasExplicitBuddhaHomage =
      /(?:oṃ\s+namo\s+buddhāya|namo\s+buddhāya|oṃ\s+namo\s+ratnatrayāya|oṃ\s+namaḥ\s+śrīsarvabuddh)/i.test(
        excerptCombined
      );
    if (!hasExplicitBuddhaHomage) return null;
  }

  const isPrimary =
    PRIMARY_BUDDHIST_SUBJ_RE.test(subject) ||
    categories.some((c) => PRIMARY_BUDDHIST_CAT_RE.test(c));
  if (!isPrimary) {
    if (
      !SECONDARY_BUDDHIST_OPENING_RE.test(excerptCombined) &&
      !EXCLUSIVE_BUDDHIST_TITLE_RE.test(title)
    ) {
      return null;
    }
  }

  // Classify language safety
  const hasSanskritLang = /sanskrit|saskrit/i.test(language);
  const hasNewariOrVernacular = /newari|nepali|hindi|maithili|apabhraṃśa|tibetan/i.test(language);
  const isPureNewariOrNonSkt = !hasSanskritLang && hasNewariOrVernacular;

  // Extract validated strict-IAST Sanskrit clauses (strictly isolating Newari & editorial notes!)
  const extractedMantrasIast = [];
  const seenIast = new Set();

  if (!isPureNewariOrNonSkt) {
    const rawBlocks = [
      excerpts.completeTranscript,
      excerpts.beginning,
      excerpts.colophon,
      excerpts.end,
    ].filter(Boolean);

    for (const block of rawBlocks) {
      const cleanedBlock = sanitizeNgmcpSanskritRaw(block);
      const clauses = cleanedBlock
        .split(/\s*\|+\s*/)
        .map((c) => c.trim())
        .filter(Boolean);

      for (const clause of clauses) {
        if (extractedMantrasIast.length >= 6) break;
        // UNCONDITIONAL Newari & editorial-note filters (regardless of Language metadata tag!)
        if (NEWARI_CLAUSE_RE.test(clause)) continue;
        if (DB18_EDITORIAL_LEAK_RE.test(clause)) continue;
        if (/\.{2,}|,,/.test(clause)) continue;
        // For bilingual Sanskrit+Newari, only keep recognizable Sanskrit mantra/homage/colophon clauses
        if (
          hasNewariOrVernacular &&
          !/^(?:oṃ|namaḥ|namo|namas|tadyathā|ye\s+dharmā|iti\s+|śrī|ārya|bhagav)/i.test(clause) &&
          !/(?:svāhā|hūṃ|phaṭ|samāpt|namaḥ)$/i.test(clause)
        ) {
          continue;
        }
        // Skip very long narrative chunks; split at word boundary if > 260 chars
        let candidate = clause;
        if (candidate.length > 260) {
          const words = candidate.split(/\s+/);
          candidate = words.slice(0, 22).join(' ');
        }
        const pure = sanitizeStrictIast(candidate, { allowShort: false, maxLength: 280 });
        if (!pure || pure.length < 8) continue;
        if (NEWARI_CLAUSE_RE.test(pure) || DB18_EDITORIAL_LEAK_RE.test(pure)) continue;
        // Reject single-word non-mantra fragments (e.g., stray editorial tokens)
        const words = pure.split(/\s+/).filter(Boolean);
        if (words.length < 2 && pure.length < 14 && !/^(?:svāhā|namaḥ|namo|oṃ|hūṃ|phaṭ)$/i.test(pure)) {
          continue;
        }
        const key = pure.toLowerCase();
        if (seenIast.has(key)) continue;
        seenIast.add(key);
        extractedMantrasIast.push(pure);
      }
    }
  }

  const displayFilename = scrubTextSafe(filename)
    .replace(/\u1FD1/g, 'ī')
    .replace(/\u1FD9/g, 'Ī');
  const reelNo = fields['Reel No.'] || '';
  const msSlug = filename
    .replace(/\.html$/i, '')
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);

  return {
    id: `db18-ms-${msSlug}`,
    filename: displayFilename,
    reelNo,
    title: title.replace(/\u1FD1/g, 'ī').replace(/\u1FD9/g, 'Ī'),
    subject,
    language: language || 'Unspecified',
    script: fields['Script'] || '',
    material: fields['Material'] || '',
    folios: fields['Folios'] || '',
    state: fields['State'] || '',
    author: fields['Author'] || '',
    dateOfCopying: fields['Date of Copying'] || '',
    accessionNo: fields['Accession No.'] || '',
    placeOfDeposit: fields['Place of Deposit'] || '',
    categories,
    isPrimaryBuddhist: isPrimary,
    isPureNonSanskrit: isPureNewariOrNonSkt,
    featuresNote: featuresNote || undefined,
    beginningExcerpt: excerpts.beginning || undefined,
    endExcerpt: excerpts.end || undefined,
    colophonExcerpt: excerpts.colophon || undefined,
    completeTranscript: excerpts.completeTranscript || undefined,
    extractedMantrasIast,
    // Keep original raw filename bytes percent-encoded (%E1%BF%91) in live archive/GitHub URLs so HTTP 200 resolves!
    archiveUrl: toHamburgArchiveUrl(filename),
    githubUrl: toGithubRawUrl(filename),
    solrId: undefined,
    receiveUrl: undefined,
  };
}

async function fetchLiveHamburgSolr() {
  ensureDir(SOLR_CACHE_DIR);

  // 1. Global facet summary
  const facetUrl =
    `${SOLR_BASE}?q=*:*&wt=json&rows=0&facet=true` +
    `&facet.field=objectType&facet.field=buddhist&facet.field=subject_Label&facet.limit=25`;
  const { data: facetData } = await fetchHttpsInsecureJsonCached(
    facetUrl,
    path.join(SOLR_CACHE_DIR, 'global_facets.json')
  );

  const parseFacetList = (arr) => {
    const map = {};
    if (!Array.isArray(arr)) return map;
    for (let i = 0; i < arr.length; i += 2) {
      map[String(arr[i])] = Number(arr[i + 1] || 0);
    }
    return map;
  };
  const objectTypes = parseFacetList(facetData?.facet_counts?.facet_fields?.objectType);
  const buddhistFlags = parseFacetList(facetData?.facet_counts?.facet_fields?.buddhist);
  const subjectCounts = parseFacetList(facetData?.facet_counts?.facet_fields?.subject_Label);

  // 2. Paginate ALL `buddhist:1 OR subject_Label:Dhāraṇī` via cursorMark=*
  const q = encodeURIComponent('buddhist:1 OR subject_Label:Dhāraṇī');
  const fl =
    'id,title,buddhist,subject_Label,language_Label,script_Label,material_Label,folio_count,microfilm_series,microfilm_reel,microfilm_entry,acc1,acc2,manuscript_id';

  let cursor = '*';
  let pageIdx = 0;
  let numFound = 0;
  const solrRecords = [];
  const seenIds = new Set();

  while (true) {
    const url = `${SOLR_BASE}?q=${q}&wt=json&rows=1000&sort=id+asc&fl=${fl}&cursorMark=${encodeURIComponent(
      cursor
    )}`;
    const cacheFile = path.join(SOLR_CACHE_DIR, `buddhist_dharani_p${String(pageIdx).padStart(2, '0')}.json`);
    const { data, fromCache } = await fetchHttpsInsecureJsonCached(url, cacheFile);
    if (pageIdx === 0) {
      numFound = Number(data?.response?.numFound || 0);
    }
    const docs = Array.isArray(data?.response?.docs) ? data.response.docs : [];
    for (const d of docs) {
      const id = String(d.id || '');
      if (!id || seenIds.has(id)) continue;
      seenIds.add(id);
      const reelParts = [d.microfilm_series, d.microfilm_reel].filter(Boolean).join(' ');
      const reel = d.microfilm_entry ? `${reelParts}-${d.microfilm_entry}` : reelParts;
      const title = Array.isArray(d.title) ? String(d.title[0] || '') : String(d.title || '');
      const cleanSolrStr = (v) =>
        scrubTextSafe(v).replace(/\u1FD1/g, 'ī').replace(/\u1FD9/g, 'Ī');
      solrRecords.push({
        id,
        title: cleanSolrStr(title),
        buddhist: Number(d.buddhist || 0),
        subjects: Array.isArray(d.subject_Label) ? d.subject_Label.map(cleanSolrStr) : [],
        languages: Array.isArray(d.language_Label) ? d.language_Label.map(cleanSolrStr) : [],
        scripts: Array.isArray(d.script_Label) ? d.script_Label.map(cleanSolrStr) : [],
        material: Array.isArray(d.material_Label) ? cleanSolrStr(d.material_Label[0] || '') : '',
        folios: d.folio_count != null ? String(d.folio_count) : '',
        reel: cleanSolrStr(reel),
        acc: [d.acc1, d.acc2, d.manuscript_id].filter(Boolean).map(cleanSolrStr).join(' / '),
        receiveUrl: `https://catalogue.ngmcp.uni-hamburg.de/receive/${encodeURIComponent(id)}`,
      });
    }
    if (!fromCache) {
      console.log(
        `[DB18] Hamburg Solr page ${pageIdx + 1}: collected ${solrRecords.length}/${numFound} docs`
      );
    }
    const nextCursor = data?.nextCursorMark;
    if (!nextCursor || nextCursor === cursor || docs.length === 0) break;
    cursor = nextCursor;
    pageIdx++;
    if (pageIdx > 30) break;
  }

  return {
    globalStats: {
      totalCatalogDocs: Number(facetData?.response?.numFound || 0),
      indicDocs: objectTypes['ngmcpdocument'] || 0,
      tibetanDocs: objectTypes['tbtdocument'] || 0,
      buddhistFlagCount:
        buddhistFlags['1.0'] || buddhistFlags['1'] || buddhistFlags['true'] || 0,
      dharaniSubjectCount: subjectCounts['Dhāraṇī'] || 0,
      buddhistOrDharaniCount: numFound,
      subjectFacets: subjectCounts,
    },
    solrRecords,
  };
}

export async function fetchDb18Ngmcp() {
  console.log('[DB18] Starting NGMCP Descriptive Catalogue (CC0) + Live Hamburg Solr ingestion...');
  const docsDir = ensureNgmcpClone();
  const solr = await fetchLiveHamburgSolr();

  // Build reel lookup from Solr to enrich Descriptive Catalogue MSS with live `/receive/<id>` links
  const solrByReel = new Map();
  for (const s of solr.solrRecords) {
    if (s.reel) {
      const k = normalizeReelKey(s.reel);
      if (!solrByReel.has(k)) solrByReel.set(k, s);
    }
  }

  const files = fs.readdirSync(docsDir).filter((f) => f.endsWith('.html')).sort();
  const records = [];
  let greekIotaFixed = 0;
  let withSanskritExcerpts = 0;
  let totalExtractedClauses = 0;
  let pureNonSanskritCount = 0;

  for (const filename of files) {
    const html = fs.readFileSync(path.join(docsDir, filename), 'utf8');
    if (/[\u1FD1\u1FD9]/.test(html) || /[\u1FD1\u1FD9]/.test(filename)) greekIotaFixed++;
    const rec = parseNgmcpHtmlFile(filename, html);
    if (!rec) continue;
    const match = rec.reelNo ? solrByReel.get(normalizeReelKey(rec.reelNo)) : null;
    if (match) {
      rec.solrId = match.id;
      rec.receiveUrl = match.receiveUrl;
    }
    if (rec.extractedMantrasIast.length > 0) {
      withSanskritExcerpts++;
      totalExtractedClauses += rec.extractedMantrasIast.length;
    }
    if (rec.isPureNonSanskrit) pureNonSanskritCount++;
    records.push(rec);
  }

  // Deduplicate upstream NGMCP alias/draft HTML files describing the exact same manuscript & excerpt
  // (e.g. C 19-2(4)..(8) all describing MTM 110235, A 128-7 vs A 129-3, A 916-6 vs A 916/6, B 106-44 vs draft B 107-1)
  const normExcerpt = (s) =>
    String(s || '')
      .replace(/[⟪⟫〈〉<>[\]().:,;\s]+/g, '')
      .toLowerCase()
      .slice(0, 120);
  const dedupedByKey = new Map();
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
      const existingUnchecked = (existing.categories || []).some((c) => /unchecked|needing revisions/i.test(c));
      const candidateUnchecked = (r.categories || []).some((c) => /unchecked|needing revisions/i.test(c));
      if (existingUnchecked && !candidateUnchecked) {
        dedupedByKey.set(sig, r);
      }
    }
  }
  const uniqueRecords = Array.from(dedupedByKey.values());
  records.length = 0;
  records.push(...uniqueRecords);
  withSanskritExcerpts = records.filter((r) => r.extractedMantrasIast.length > 0).length;
  totalExtractedClauses = records.reduce((s, r) => s + r.extractedMantrasIast.length, 0);
  pureNonSanskritCount = records.filter((r) => r.isPureNonSanskrit).length;

  // Ensure unique IDs across all records
  const idCount = new Map();
  for (const r of records) {
    const c = (idCount.get(r.id) || 0) + 1;
    idCount.set(r.id, c);
    if (c > 1) r.id = `${r.id}-${c}`;
  }

  console.log(
    `[DB18] Done: scanned ${files.length} CC0 HTMLs -> ${records.length} authentic Buddhist MSS (${withSanskritExcerpts} with strict-IAST Sanskrit excerpts, ${totalExtractedClauses} clauses, ${pureNonSanskritCount} Newari/vernacular-only isolated) + ${solr.solrRecords.length} live Hamburg Solr Buddhist/Dhāraṇī docs (out of ${solr.globalStats.totalCatalogDocs} total catalog docs).`
  );

  const mainPayload = {
    databaseId: 'db18_ngmcp',
    generatedAtUtc: PROBE_DATE_UTC,
    summary: {
      totalHtmlScanned: files.length,
      descriptiveBuddhistCount: records.length,
      withSanskritExcerpts,
      totalExtractedClauses,
      pureNonSanskritCount,
      greekIotaFilesNormalized: greekIotaFixed,
      ...solr.globalStats,
    },
    sourceCoverageManifest: [
      {
        subSource: 'INDOLOGY/NGMCP-Descriptive-Catalogue (GitHub CC0-1.0, 15,834 HTMLs)',
        status: 'ingested',
        endpoint: 'https://github.com/INDOLOGY/NGMCP-Descriptive-Catalogue',
        probeDateUtc: PROBE_DATE_UTC,
        recordCount: records.length,
        notes: `Scanned all ${files.length} HTML files with 2-tier Buddhist/Hindu discriminator; extracted ${records.length} authentic Buddhist MSS (${withSanskritExcerpts} with verified Sanskrit IAST excerpts, ${pureNonSanskritCount} Newari/vernacular MSS strictly isolated from Sanskrit verses). Normalized Greek U+1FD1/U+1FD9 -> Latin ī/Ī.`,
      },
      {
        subSource: 'Hamburg University NGMCP Live Solr (buddhist:1 OR subject_Label:Dhāraṇī)',
        status: 'ingested',
        endpoint: 'https://catalogue.ngmcp.uni-hamburg.de/servlets/solr/select',
        probeDateUtc: PROBE_DATE_UTC,
        recordCount: solr.solrRecords.length,
        notes: `Global catalog holds ${solr.globalStats.totalCatalogDocs} docs (${solr.globalStats.indicDocs} Indic + ${solr.globalStats.tibetanDocs} Tibetan). Paginated ALL ${solr.solrRecords.length} Buddhist & Dhāraṇī MSS (combining buddhist:1 [9,505] OR subject_Label:Dhāraṇī [1,501], capturing 1,481 Dhāraṇī MSS whose buddhist flag is 0).`,
      },
    ],
    records,
  };

  const solrPayload = {
    databaseId: 'db18_ngmcp_solr',
    generatedAtUtc: PROBE_DATE_UTC,
    query: 'buddhist:1 OR subject_Label:Dhāraṇī',
    globalStats: solr.globalStats,
    solrRecords: solr.solrRecords,
  };

  return { mainPayload, solrPayload };
}
