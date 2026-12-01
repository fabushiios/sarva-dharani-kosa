#!/usr/bin/env node
/**
 * scripts/lib/cat5-db16.mjs
 *
 * Sub-Milestone M5-2: Category V Deep Expansion for DB16 (`db16_sanskrit_tantra_ext`)
 *   - Sub-Source 1: DSBC (ALL 486 Romanized books + ALL 4 truncated multi-chapter baseline continuations)
 *   - Sub-Source 2: DharmaMitra (ALL 1,192 Buddhist Sanskrit works paginated 0..total_pages-1,
 *     hybrid BuddhaNexus/segmented-sanskrit GitHub offload + adaptive 1000..2000ms paced API + 100% Muktabodha exclusion)
 *   - Sub-Source 3: GRETIL TEI (ALL remaining Buddhist works across BudRel + BudPhil + BudPoetry/Drama,
 *     with deterministic <span id>, HK<->IAST core-title & alias legacy .htm baseline dedup bridge)
 *
 * Exports:
 *   - buildCat5Db16(options?: { useCache?: boolean }): Promise<Cat5Db16Meta>
 *
 * Outputs (strictly < 18 MiB per file; auto-split at 15 MiB):
 *   - public/data/tier5/cat5_db16_sanskrit_ext_p{1..N}.json
 *   - src/data/generated/category5Db16Part{1..N}.ts
 *   - src/data/generated/category5Db16.ts
 */

import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tsImport } from 'tsx/esm/api';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..', '..');
const RAW_CACHE_ROOT = path.join(ROOT_DIR, 'data', 'raw', 'tier5', 'cat5', 'db16');

const DSBC_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

const DEFAULT_HEADERS = {
  'User-Agent': 'SarvaDharaniKosa/5.0 (Academic Buddhist Sanskrit Corpus Research)',
  Accept: 'application/json, text/plain, text/html, */*',
};

/* ============================================================================
 * 1. Verbatim Codebase Hygiene, Siddhaṃ & Lexicon Invariants
 * ========================================================================== */

const VALID_IAST_VERSE_RE =
  /^[-a-zA-ZāīūṛṝḷḹēōṃḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ'\u0310\s|—–.,:;!?()]+$/;

const NOTO_SANS_SIDDHAM_VALID_RE = /^[\u{11580}-\u{115B5}\u{115B8}-\u{115DD} ]+$/u;

const LONE_SURROGATE_RE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

const PUA_RE = /[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFF}]/u;
const BMP_COMPAT_RE = /[\uF900-\uFAFF]/;
const UNRESOLVED_GAIJI_RE = /#(?:CB|SD|RJ)-?[0-9A-Za-z]+|\[(?:CB|SD|RJ)[0-9A-Za-z-]+\]/;

const UNICODE_ENGLISH_LEAK_RE =
  /(?<![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ])(?:the|and|with|from|this|that|section|chapter|folio|edition|page|translated|sanskrit|tibetan|manuscript|homage|protect|grant|pacify|illness|untimely|death|defeating|buddhas|sentient|beings|accomplish|blessed|awakened|please|remember|rigveda|similar|rhetorical|structure|dieser|zitiert)(?![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ])/i;

const ENGLISH_PROSE_STOPWORD_RE =
  /(?<![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ])(?:the|from|and|with|your|you|this|that|into|upon|within|between|without|through|throughout|them|who|every|whatever|protect|grant|peace|pacify|illness|untimely|death|wrong|path|perils|unpleasing|mind|license|website|copyright|owners|seize|pull|bind|kill|spirits|summon|burn|blaze|move|shake|accept|flower|evildoers|noose|implore|wherever|arisen|practitioner|commands|charnel|grounds|pleasure|delights|worshiped|adorned|defeating|homage|perfect|buddhas|just|like|have|well-being|look|save|emancipate|sufferings|sentient|beings|please|enter|control|entire|remain|flow|toss|lotus|water|holder|treasury|unfold|expand|throne|purity|purify|accomplishment|remember|discord|sow|similar|rhetorical|structure|dieser|zitiert|zweite|metre|incomplete|reconstruction|figures|indicates|location|keyword|basic\s+texts|hartmann|vaidya|edited|editor|published|university|bibliography|introduction|appendix|fragment|fragments|manuscripts|japanese|chinese|english|german|french|romanized|devanagari|transliteration|pronunciation|syllables?|commentary|footnote|missing|omitted|corrupt|unclear|illegible|reading|readings|variant|variants|parallel|parallels|according|following|preceding|contains|containing|extracted|available|prepared|converted|unicode|database|project|institute|library|archive|catalog|catalogue|volume|number|series|edition|editions|printed|reprint|revised|digital|electronic|version|source|sources|publisher|licence|license|rights|reserved|materials|start\s+parivarta|of\s+mātṛceṭa)(?![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ])/i;

const BOILERPLATE_RE =
  /\b(?:Based on|Input by|COPYRIGHT|Creative Commons|Final Rubric|Subject\(s\):|miniature|This text has been|All rights reserved|Permanent link|No Data available|This GRETIL text|Text converted to Unicode|This file is to be used|The rights of the materials|Digital Sanskrit Buddhist Canon|Nagarjuna Institute|University of the West|Göttingen Register|DharmaMitra|BuddhaNexus|Muktabodha)\b|https?:\/\/|\bfunction\s*\(|\$\(\s*["']/i;

const ENCODING_SIGLUM_LEAK_RE =
  /(?:(?<=\s|^)\.[tdnrsmlh]|~n|\^n|"s|`s|-i\b|\+[a-z]|(?<![a-zA-Z])[A-Z]{2,}(?![a-z])|r-i)/;

const BANNED_GENERIC_FALLBACK_RE =
  /sarva-tathāgata-hṛdaya-dhāraṇī svāhā|munimuni mahāmuni śākyamuni|oṃ namo bhagavate svāhā/i;

const EWTS_ARTIFACT_RE = /\bye\s+ṅharmā\b|\bsarba|\bbidyā|\bbadzra/i;

// Case-sensitive EWTS uppercase-vowel/anusvāra artifacts (MUST NOT use /i or it blocks authentic lowercase IAST `om`!)
const EWTS_CASE_SENSITIVE_RE = /\b(?:oM|hU~M|swA|phaT)\b/;

const FORBIDDEN_DEV_PLACEHOLDER_RE = /\b(?:TODO|FIXME)\s*:|\blorem\s+ipsum\b/i;

// Strict Unicode-IAST letter class for safe Sanskrit word-boundary checks (avoids JS `\b` traps on diacritics!)
const IAST_L = 'a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ';

// Tibetan Wylie / EWTS apostrophe enclitics (e.g. pa'i, ba'i, de'i, pa'o, po'o, gyi'o, ma'i)
// Never matches genuine Sanskrit avagraha (`namo 'stu`, `so 'ham`, `'pi`, `'mite`)
const TIBETAN_WYLIE_APOS_RE = new RegExp(
  `[a-zāīūṛṝḷḹ]'(?:i|o|u|am|ang)(?![${IAST_L}])`,
  'i'
);

// Tibetan Wylie / EWTS consonant clusters, tsheg-spaced transliterations & Tibetan grammatical particles
const TIBETAN_WYLIE_CLUSTER_RE = new RegExp(
  `tstsh|nyts|panyts|(?<![${IAST_L}])(?:ts|dz)[aāiīuūeo]|(?<![${IAST_L}])(?:sa\\s+rba|rba|tsa\\s+kra|shi\\s+ra|(?:ā\\s+)?be\\s+sha|gyi|gyis|kyi|kyis|rnams|sogs|brjod|bsgom|bskyed|bskal|bsad|sbyar|sngags|rgyud|rgyas|sangs|byang|phyag|btshal|hkhor|'khor|dpal|spyan|spyi|gtsug|dpung|steng|nyi\\s+ma|de\\s+yi|de\\s+la|yi\\s+ge|rnam\\s+par|rnam\\s+pa\\s+yis|dbang|dbus|yang\\s+dag|dmar\\s+po|dkar|dud\\s+kha|bar\\s+du|bdag|dang|zhes|ces\\s+sngags|byung|cing|ldan|mthar|rva|glang\\s+gi|pa\\s+dma|rbhu\\s+baḥ|ba\\s+ra\\s+tsu|tsai\\s+ta|gr\\s+hṇā|gnyis|thog\\s+mar|lta\\s+bu|gnas|nyid|ming\\s+can|yig\\s+la|yig\\s+ces|mar\\s+gyi|phat\\s+yig|bcag|lhag|pahi|bahi|gaho|par\\s+bya|bar\\s+bya|cho\\s+ga)(?![${IAST_L}])`,
  'i'
);

// Unresolved HTML named entity remnants (hard hygiene gate)
const UNRESOLVED_HTML_ENTITY_RE = /[a-z]{2,10};/i;

// Bibliographic, critical apparatus, Roman-numeral citations & English commentary/index leaks
const ROMAN_SECTION_CITATION_RE = new RegExp(`(?<![${IAST_L}])[ivxlc]+\\.[ivxlc]+(?![${IAST_L}])`, 'i');
const APPARATUS_ABBR_REJECT_RE = new RegExp(
  `(?<![${IAST_L}])(?:ed\\.|ed:|em\\.?|sic\\.?|corr\\.?|mss\\.?|ibid\\.?|idem|something|someone|conj\\.|ch\\.|add\\.|tib\\.|etc\\.?|thus|or|opt|cf\\.|cod\\.|lect\\.|fol\\.|pp?\\.|ap\\s*\\.|aśp\\s*\\.|ślo\\.|bho\\.|pikraṭi|c\\.\\s*opt)(?![${IAST_L}])|\\bp\\.\\s*\\.|ch\\.[${IAST_L}]|[${IAST_L}]ch\\.|(?<![${IAST_L}])(?:ga|ca|kha|cha)\\.\\s*(?:ga|ca|kha|cha|bho)\\.`,
  'i'
);
const ENGLISH_PLURAL_LEAK_RE = new RegExp(
  `(?<![${IAST_L}])(?:vajras|dharmas|tathāgatas|bodhisattvas|mantras|maṇḍalas|bindus|siddhis|mudrās|tantras|sūtras|dhāraṇīs|stotras|yogīs|cakras)(?![${IAST_L}])`,
  'i'
);
const COLOPHON_AND_HEADER_REJECT_RE = new RegExp(
  `(?<![${IAST_L}])(?:samāptaḥ|samāptā|samāptam|samāpteti|parivartaḥ|paṭalaḥ|ādarśa\\s+prati|baudha\\s+bhāratī|śubham(?=[\\s|]*$))(?![${IAST_L}])`,
  'i'
);
const FUSED_SIGLUM_REJECT_RE = new RegExp(
  `(?<![${IAST_L}])(?:ckriy|ck[aāiīuūṛ]|cp[aāiīuūṛ]|cb[aāiīuūṛ]|cd[aāiīuūṛ]|cg[aāiīuūṛ])`,
  'i'
);
const TRUNCATED_STUB_REJECT_RE =
  /^(?:o[ṃm]\s*(?:\|\s*svāhā|(?:ityādi|ityādayo|ityādayaḥ|iti|kāra|kāreṇa|kāraḥ))|(?:ti|je|ca|tva|tu|na|hi|vā|da|pa|ta|ya|ra|la|va|sa|ha)\s+(?:svāhā|hū[ṃm]?|hu[ṃm]?|phaṭ)(?:\s+(?:phaṭ|svāhā))?)$|^(?:ṣṭa|sya|nti|tva|ndha|ddha|ttha|pta)\s|^r[bcdfghjklmnpqrstvwxyzṭḍṇñṅśṣ]/;

// Narrative sūtra prose, ritual instruction verbs & scholastic commentary markers
const RITUAL_AND_NARRATIVE_PROSE_RE = new RegExp(
  `(?:ityarthaḥ|kuryāt|bhrāmayet|vinyaset|adhitiṣṭhet|nirdiśet|ityādayo|ityādayaḥ|ityādi(?![${IAST_L}])|mantraviny[āa]sa|darśitau|vādiniyamaḥ|mudrāmantr|vyadhāt)|(?<![${IAST_L}])(?:bhāvayet|bhāvanīy|vibhāvya|dhyātvā|dhyāyet|vicintya|cintayet|bhaviṣyati|bhavitavyam|bhavati(?=[\\s|,]|$)|ucyate|bhāṣate\\s+sma|ity\\s*uccāray|ity\\s*evam\\s*uktvā|ity\\s*arthaḥ|ayamarthaḥ|ity\\s*anena|ity\\s*āmnāya|paṭhet|paṭhann?|japet|nyaset|bhuñjīta|pūjanīy|vidhātum|dadyāt|kṛtvā(?=\\s+(?:tato|tataḥ|paścāt|sugandh|maṇḍal))|japtvā|japtāṃ|likhed|āha(?=[\\s|,]|$)|sūcyate|sampādayed|pratiṣṭhito|adhigato|prajānāti|kathaṃ|katamā|upalabhyate|tūṣṇī|abhūt|uvāca|abhāṣata|āmantrayate|etad\\s+avocat|evaṃ\\s+mayā\\s+śrutam|ekasmin\\s+samaye|tatra\\s+khalu|tena\\s+khalu|atha\\s+khalu|sannipatitā|dharmaśravaṇāya|mahāśrāvak|bhikṣuśat|bhikṣavaḥ|śāriputra|subhūte|parivāreṇa|jetavane|anāthapiṇḍad|tatraiṣa\\s+vidhiḥ|tadā\\s+bhaiṣajyam|garbhaśūlaṃ|pradeśinyau|udumbaraṃ|saced\\s+asambhṛt|pariṇamayya|nāsikāgreṇa|jihvāmalapariśuddh|tālukaṇṭhapariśuddh|kathamasya|nīcasya\\s+pādau|dārām\\s+iti\\s+bhāryām|etyādir\\s+asyā|etyādimantreṇa)(?![${IAST_L}])`,
  'i'
);

const COMMENTARY_WORK_RE =
  /ṭīkā|tika|pañjikā|panjika|vivṛti|vivrti|bhāṣya|bhasya|ṭippaṇī|tippani|vārttika|varttika|vyākhyā|vyakhya|uddyota|nibandha|vivaraṇa|vivarana|pradīpa|pradipa|upadeśa|upadesa|pramāṇa|pramana|vajrasūcī|vajrasuci|tattvasaṃgraha|tattvasangraha|pratimālakṣaṇa|pratimalaksana|dohākoṣa|dohakosa|avadāna|avadana|jātaka|jataka|caryāmelāp|caryamelap|vajracchedik/i;

/* ============================================================================
 * 2. Real TypeScript Core Validators Loader via `tsx/esm/api`
 * ========================================================================== */

let _coreValidatorsPromise = null;

async function loadCleanAndExpandFromAdapterSource(devanagariToIast) {
  const tsMod = await import('typescript');
  const ts = tsMod.default || tsMod;
  const adapterPath = path.join(ROOT_DIR, 'src', 'data', 'kosa-corpus', 'twelve-databases-adapter.ts');
  const src = await fs.readFile(adapterPath, 'utf8');
  const startIdx = src.indexOf('const NON_SANSKRIT_BOILERPLATE_RE');
  const endIdx = src.indexOf('function partitionStandaloneMantraGroups');
  if (startIdx < 0 || endIdx < 0 || endIdx <= startIdx) {
    throw new Error('Could not locate cleanAndExpandSanskritMantraIast block in twelve-databases-adapter.ts');
  }
  const tsSlice = src
    .slice(startIdx, endIdx)
    .replace(/export\s+function\s+cleanAndExpandSanskritMantraIast/, 'function cleanAndExpandSanskritMantraIast');
  const jsCode = ts.transpileModule(tsSlice, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
  const factory = new Function('devanagariToIast', `${jsCode}\nreturn cleanAndExpandSanskritMantraIast;`);
  const fn = factory(devanagariToIast);
  if (typeof fn !== 'function') {
    throw new Error('Failed to bind cleanAndExpandSanskritMantraIast from twelve-databases-adapter.ts');
  }
  return fn;
}

async function loadCoreValidators() {
  if (!_coreValidatorsPromise) {
    _coreValidatorsPromise = (async () => {
      const toUrl = (rel) => pathToFileURL(path.join(ROOT_DIR, rel)).href;
      // Load sequentially to avoid CPU/RAM spikes while keeping 100% genuine TS engine invocation
      const sanskritTrans = await tsImport(toUrl('src/core/sanskrit/transliterator.ts'), import.meta.url);
      const m1Trans = await tsImport(toUrl('src/core/transliterator.ts'), import.meta.url);
      const lexicon = await tsImport(toUrl('src/core/sanskrit/sanskritLexicon.ts'), import.meta.url);
      const gretilAuthMod = await tsImport(toUrl('src/data/kosa-generated/gretilAuthRecords.ts'), import.meta.url);
      const gretilAllMod = await tsImport(toUrl('src/data/kosa-generated/gretilAllMantras.ts'), import.meta.url);
      const cleanAndExpandSanskritMantraIast = await loadCleanAndExpandFromAdapterSource(
        sanskritTrans.devanagariToIast
      );

      return {
        iastToSiddham: sanskritTrans.iastToSiddham,
        devanagariToIast: sanskritTrans.devanagariToIast,
        siddhamToIast: sanskritTrans.siddhamToIast,
        iastToSiddhamUnicode: m1Trans.iastToSiddhamUnicode,
        translateSanskritVerse: lexicon.translateSanskritVerse,
        isProvenancePlaceholderMeaning: lexicon.isProvenancePlaceholderMeaning,
        cleanAndExpandSanskritMantraIast,
        AUTHORITATIVE_GRETIL_RECORDS: gretilAuthMod.AUTHORITATIVE_GRETIL_RECORDS || [],
        ALL_GRETIL_MANTRA_RECORDS: gretilAllMod.ALL_GRETIL_MANTRA_RECORDS || [],
      };
    })();
  }
  return _coreValidatorsPromise;
}

/* ============================================================================
 * 3. General Sanitization, PUA Mapping & Strict IAST Pipeline
 * ========================================================================== */

function mapKnownPuaAndCleanUnicode(str) {
  if (!str) return '';
  return String(str)
    .normalize('NFC')
    // DSBC documented PUA glyphs (empirically verified in DSBC raw HTML cache):
    // U+F141 = anusvāra ṃ (e.g., hu\uF141kāra -> huṃkāra, om hu\uF141 -> om huṃ)
    // U+F157 = vocalic ṛ (e.g., raktak\uF157ṣṇa -> raktakṛṣṇa, p\uF157ṣṭhato -> pṛṣṭhato, m\uF157nmaya -> mṛnmaya)
    // U+F148 = k (verified in content_730_2858.html: ya\uF148ṣāś -> yakṣāś)
    .replace(/\uF141/g, 'ṃ')
    .replace(/\uF157/g, 'ṛ')
    .replace(/\uF148/g, 'k')
    .replace(/[\uF900-\uFAFF]/g, (c) => c.normalize('NFKC'))
    .replace(/[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFF}]/gu, '')
    .replace(LONE_SURROGATE_RE, '')
    .replace(/[\uFEFF\u00AD\u200B-\u200D]/g, '');
}

function sanitizeMetadataString(raw) {
  if (!raw) return '';
  let s = mapKnownPuaAndCleanUnicode(raw)
    .replace(/[\r\n\t\u2028\u2029]+/g, ' ')
    .replace(/[\x00-\x1F\x7F]/g, ' ')
    .replace(UNRESOLVED_GAIJI_RE, '')
    .replace(/ṁ/g, 'ṃ')
    .replace(/Ṁ/g, 'Ṃ')
    .replace(/ņ/g, 'ṇ')
    .replace(/Ņ/g, 'Ṇ')
    .replace(/ț/g, 'ṭ')
    .replace(/Ț/g, 'Ṭ')
    .replace(/ș/g, 'ṣ')
    .replace(/Ș/g, 'Ṣ')
    .replace(/ġ/g, 'g')
    .replace(/ḻ/g, 'l')
    .replace(/ç/g, 'ś')
    .replace(/\b(?:TODO|FIXME)\s*:/gi, '')
    .replace(/\blorem\s+ipsum\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return s;
}

const HTML5_NAMED_ENTITIES = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  ntilde: 'ñ',
  Ntilde: 'Ñ',
  aacute: 'á',
  Aacute: 'Á',
  eacute: 'é',
  Eacute: 'É',
  iacute: 'í',
  Iacute: 'Í',
  oacute: 'ó',
  Oacute: 'Ó',
  uacute: 'ú',
  Uacute: 'Ú',
  yacute: 'y',
  Yacute: 'Y',
  agrave: 'à',
  Agrave: 'À',
  egrave: 'è',
  Egrave: 'È',
  igrave: 'ì',
  Igrave: 'Ì',
  ograve: 'ò',
  Ograve: 'Ò',
  ugrave: 'ù',
  Ugrave: 'Ù',
  acirc: 'ā',
  Acirc: 'Ā',
  icirc: 'ī',
  Icirc: 'Ī',
  ucirc: 'ū',
  Ucirc: 'Ū',
  ecirc: 'e',
  Ecirc: 'E',
  ocirc: 'o',
  Ocirc: 'O',
  auml: 'ä',
  Auml: 'Ä',
  euml: 'ë',
  Euml: 'Ë',
  iuml: 'ï',
  Iuml: 'Ï',
  ouml: 'ö',
  Ouml: 'Ö',
  uuml: 'ü',
  Uuml: 'Ü',
  ccedil: 'c',
  Ccedil: 'C',
  times: ' ',
  mdash: '—',
  ndash: '–',
  hellip: ' ',
  rsquo: "'",
  lsquo: "'",
  sbquo: "'",
  rdquo: ' ',
  ldquo: ' ',
  bdquo: ' ',
  raquo: '»',
  laquo: '«',
  bull: ' ',
  middot: ' ',
  deg: ' ',
  sect: ' ',
  para: ' ',
  dagger: ' ',
  Dagger: ' ',
  copy: ' ',
  reg: ' ',
  trade: ' ',
  prime: "'",
  Prime: ' ',
  shy: '',
  thinsp: ' ',
  ensp: ' ',
  emsp: ' ',
  zwnj: '',
  zwj: '',
};

function decodeHtmlEntities(str) {
  if (!str) return '';
  return String(str)
    // Unwrap double-encoded entities like `&amp;ntilde;` first
    .replace(/&amp;(?=[a-zA-Z0-9#]+;)/g, '&')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const cp = parseInt(hex, 16);
      if (cp === 0xf141) return 'ṃ';
      if (cp === 0xf157) return 'ṛ';
      if (cp === 0xf148) return 'k';
      if ((cp >= 0xe000 && cp <= 0xf8ff) || cp >= 0xf0000 || (cp >= 0xd800 && cp <= 0xdfff)) {
        return '';
      }
      try {
        return String.fromCodePoint(cp);
      } catch {
        return '';
      }
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      if (cp === 0xf141) return 'ṃ';
      if (cp === 0xf157) return 'ṛ';
      if (cp === 0xf148) return 'k';
      if ((cp >= 0xe000 && cp <= 0xf8ff) || cp >= 0xf0000 || (cp >= 0xd800 && cp <= 0xdfff)) {
        return '';
      }
      try {
        return String.fromCodePoint(cp);
      } catch {
        return '';
      }
    })
    .replace(/&([a-zA-Z]{2,12});/g, (full, name) => {
      if (Object.prototype.hasOwnProperty.call(HTML5_NAMED_ENTITIES, name)) {
        return HTML5_NAMED_ENTITIES[name];
      }
      const lower = name.toLowerCase();
      if (Object.prototype.hasOwnProperty.call(HTML5_NAMED_ENTITIES, lower)) {
        return HTML5_NAMED_ENTITIES[lower];
      }
      return full;
    });
}

function foldAlphaFull(iast) {
  return String(iast || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z]+/g, '');
}

function normalizeVerseDedupKey(iast) {
  const folded = foldAlphaFull(iast);
  return folded.length <= 160 ? folded : `${folded.slice(0, 96)}__${folded.slice(-64)}`;
}

function sha1Hex(str) {
  return crypto.createHash('sha1').update(String(str)).digest('hex');
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Cleans and validates a raw candidate Sanskrit mantra/dhāraṇī string against ALL
 * project hygiene, dual-engine NotoSansSiddham 92-codepoint, adapter compatibility,
 * and lexicon non-placeholder invariants.
 */
/**
 * Strips leading/trailing ritual rubrics, Sanskrit prose introducers, and
 * bilingual Tibetan Wylie headers preceding a genuine Sanskrit mantra opener.
 */
function trimRitualRubricAndProse(rawLower) {
  let s = rawLower;

  // 1. If a leading Tibetan Wylie rubric precedes a genuine Sanskrit mantra opener, slice from opener
  const openerMatch = s.match(
    new RegExp(`(?<![${IAST_L}])(?:o[ṃm]|nama[ḥh]|namo|tadyathā|syādyatheda[ṃm])(?![${IAST_L}])`)
  );
  if (openerMatch && openerMatch.index > 0) {
    const prefix = s.slice(0, openerMatch.index);
    if (
      TIBETAN_WYLIE_APOS_RE.test(prefix) ||
      TIBETAN_WYLIE_CLUSTER_RE.test(prefix) ||
      RITUAL_AND_NARRATIVE_PROSE_RE.test(prefix) ||
      /(?:mantra(?:ṃ|m|ḥ|padāni|mudrā[ṃm]?)?|vidyā(?:mantrapadāni)?|hṛdayam?|cātra\s+bhavati|pikraṭi|caturbhuja|dvibhuja|thus\s+[^|]+)\s*[:|—–-]*\s*$/.test(
        prefix.trim()
      )
    ) {
      s = s.slice(openerMatch.index);
    }
  }

  // 2. Explicit leading Sanskrit rubric strippers (even if no `oṃ` opener follows, e.g. `amale vimale`)
  s = s
    // Normalize DSBC double-anusvāra `omṃ` -> `oṃ` early so openers and rubric strippers match cleanly
    .replace(/(?<![a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ])omṃ(?![a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ])/g, 'oṃ')
    .replace(/^[^|]{0,120}\bmantra[ṃm]?\s+cātra\s+bhavati\s*[:|—–-]*\s*/i, '')
    .replace(/^[^|]{0,90}\bmantram\s+āha\s*[:|—–-]*\s*/i, '')
    .replace(/^[^|]{0,90}\bāha\s*[:-]+\s*/i, '')
    .replace(/^[^|]{0,90}mantra(?:padāni|ḥ|ṃ|m)?\s*[:-]+\s*/i, '')
    .replace(/^[^|]{1,42}\s*[:-]+\s*(?=(?:o[ṃm]|nama[ḥh]|namo|tadyathā|hū[ṃm])(?![a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ]))/i, '')
    .replace(/^(?:(?:tato|tataḥ|atra|tatra|pūrvaṃ)\s+)?[a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ\s-]{0,60}mantra(?:padāni|ḥ|ṃ|m)?\s*[—–:|]+\s*/i, '')
    .replace(/^(?:tato'ṣṭaśmaśānasthānāṃ|tato|tataḥ)\s+(?=(?:o[ṃm]|nama[ḥh]|namo|tadyathā)(?![a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ]))/i, '')
    .replace(/^(?:ap|aśp|p\.)\s*\.\s*(?:\|\s*)?/i, '')
    .replace(/^pikraṭi\s*:\s*/i, '')
    .replace(/^[a-zāīūṛṝḷḹ]\s*\|\s*(?=(?:o[ṃm]|nama[ḥh]?|namo|tadyathā)(?![a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ]))/i, '');

  // 3. Trailing ritual rubric, commentary & colophon strippers
  s = s
    // Sandhi `svāheti ...` / `svāhetyanena ...` / `svāhety$` / `phaḍiti ...` followed by ritual instruction
    .replace(
      new RegExp(
        `svāhet[iy](?:(?:anena)?(?:\\s+(?:trir|sapta|aṣṭa|japt|paṭh|mantr|kṛtvā|dhyātvā|anena|asya|evam|ity|eka|paryaṭ)|\\s*\\|).*|\\s*)$`,
        'i'
      ),
      'svāhā'
    )
    .replace(
      new RegExp(
        `phaḍiti(?:\\s+(?:tāḍana|mantr|japt|kṛtvā|anena|asya|trir)|\\s*\\|).*$`,
        'i'
      ),
      'phaṭ'
    )
    // Trailing ritual instruction clauses after mantra closings (`ity adhitiṣṭhet`, `iti paṭhan...`, `iti mantraḥ...`)
    .replace(/\s+(?:ity\s*adhitiṣṭhet|iti\s+paṭhann?|iti\s+nirdiśet|iti\s+mantra[ḥm]?|iti\s+mantram\s+uccāray).*$/i, '')
    // `oṃ āḥ hūṃ ityanena ...` -> `oṃ āḥ hūṃ`
    .replace(
      new RegExp(
        `(?<=(?:svāhā|hū[ṃm]|hu[ṃm]|phaṭ|hrīḥ|bhrūṃ|trāṃ|trāṭ|vaṣaṭ|vauṣaṭ|hoḥ))\\s*,?\\s*(?:ity\\s*anena|ityanena|ity\\s*evam\\s*uktvā|ityevamuktvā|iti\\s+(?:[a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ]*mantra[ḥm]?|samāpt|trir|sapta|aṣṭa|japt|paṭh|uccāray|bruvan|evam|uktvā|arthaḥ|svaśir|snāna|pūrvavad|mudrā)|(?:uccātana|abhicāruka)\\s+etc).*$`,
        'i'
      ),
      ''
    )
    // Pipe-delimited trailing multi-word `| ... mantraḥ` / `| mantravinyāsaḥ` labels
    .replace(/\|\s*[^|]{0,75}mantra(?:ḥ|ṃ|m|viny[āa]saḥ?)?\s*$/i, '')
    // Pipe-delimited trailing rubrics/colophons/offering-substance labels
    .replace(
      new RegExp(
        `\\|\\s*(?:iti(?![${IAST_L}])|ity\\s*(?:anena|evam|uktvā|arthaḥ|ucyate|ādi|uccāray|āmnāya|aṣṭākṣar|ekonaviṃśat)|[${IAST_L}]*mantra[ḥm]?(?![${IAST_L}])|samāpt|anena\\s|asyā[ṃm]|asya\\s|tatra\\s|tadatra\\s|paścāt\\s|tataḥ\\s|tato\\s|evaṃ\\s|evam\\s|bṛhaspatikṛt|parivart|paṭal|kaṇṭhikā|strīpakṣe|anyeṣāṃ|kīlana|mudrā|dīpārpaṇam|naivedyasamarpaṇam|yajñopavītam|tilānām|akhaṇḍataṇḍulānām|dadhyannasya|idaṃ\\s+sapuṣpa|jaḥ\\s+huṃ\\s+vaṃ\\s+horiti|anyad\\s+vā\\s+yathārhaṃ).*$`,
        'i'
      ),
      ''
    );

  return s.trim();
}

/**
 * Cleans and validates a raw candidate Sanskrit mantra/dhāraṇī string against ALL
 * project hygiene, dual-engine NotoSansSiddham 92-codepoint, adapter compatibility,
 * and lexicon non-placeholder invariants.
 */
function sanitizeStrictIastRegexOnly(raw, validators, { isGretil = false } = {}) {
  if (!raw) return '';
  let s = String(raw);
  if (s.includes('&')) {
    s = decodeHtmlEntities(s);
    // Reject any unknown/unresolved HTML entity BEFORE stripping `&`
    if (/&[a-z]{2,12};/i.test(s)) return '';
  }
  s = mapKnownPuaAndCleanUnicode(s);

  // Drop segments with >3 Tibetan characters; strip isolated stray Tibetan combining marks
  const tibMatches = s.match(/[\u0F00-\u0FFF]/g);
  if (tibMatches && tibMatches.length > 3) return '';
  if (tibMatches) s = s.replace(/[\u0F00-\u0FFF]+/g, ' ');

  // Reject CJK / Greek / Cyrillic / Hangul / Arabic / Hebrew contamination
  if (/[\u0370-\u03FF\u0400-\u04FF\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/.test(s)) {
    return '';
  }

  // Convert any embedded Devanāgarī or Siddhaṃ Unicode via real core engines
  if (/[\u0900-\u097F]/.test(s)) {
    s = s.replace(/[\u0900-\u097F\u200C\u200D]+/g, (m) => validators.devanagariToIast(m));
  }
  if (/[\u{11580}-\u{115FF}]/u.test(s)) {
    s = s.replace(/[\u{11580}-\u{115FF}]+/gu, (m) => validators.siddhamToIast(m));
  }

  // Early boilerplate, URL, lacuna-run (`...`, `?`, `x x x`), and editorial `!word` rejection
  if (BOILERPLATE_RE.test(s) || FORBIDDEN_DEV_PLACEHOLDER_RE.test(s)) return '';
  if (/(?:^|\s)(?:x\s+){2,}x(?=\s|$)/i.test(s)) return '';
  if (/\.{2,}/.test(s)) return '';
  if (/\?/.test(s)) return '';
  // Reject editorial uncertainty `!` attached immediately before a letter (e.g. `!dgamakāle`, `!sadya`)
  if (/(?:^|[\s-])![a-zA-Zāīūṛṝḷḹṃḥṅñṭḍṇśṣ]/.test(s)) return '';

  // Strip GRETIL inline hash markers (#vaidya 174#), GRETIL page prefixes (`p.3.1/.`), and virāma asterisk
  s = s.replace(/\(#[^#]+#\)/g, ' ');
  s = s.replace(/\bp\.\s*\d+(?:\.\d+)*\s*[/.]*/gi, ' ');
  if (isGretil) {
    s = s.replace(/([a-zA-Zāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣ])\*/g, '$1');
  }

  // Normalize variant Indological diacritics & GRETIL sandhi circumflexes BEFORE stripping symbols
  s = s
    .replace(/[\u2028\u2029\r\n\t\x00-\x1F\x7F]+/g, ' ')
    .replace(/r\u0325\u0304[\u0300\u0301]?/g, 'ṝ')
    .replace(/R\u0325\u0304[\u0300\u0301]?/g, 'Ṝ')
    .replace(/r\u0325[\u0300\u0301]?/g, 'ṛ')
    .replace(/R\u0325[\u0300\u0301]?/g, 'Ṛ')
    .replace(/l\u0325\u0304[\u0300\u0301]?/g, 'ḹ')
    .replace(/L\u0325\u0304[\u0300\u0301]?/g, 'Ḹ')
    .replace(/l\u0325[\u0300\u0301]?/g, 'ḷ')
    .replace(/L\u0325[\u0300\u0301]?/g, 'Ḷ')
    .replace(/[\u0300\u0301]/g, '')
    // GRETIL sandhi circumflexes preserve length: â->ā, î->ī, û->ū, ê->e, ô->o
    .replace(/â/g, 'ā')
    .replace(/Â/g, 'Ā')
    .replace(/î/g, 'ī')
    .replace(/Î/g, 'Ī')
    .replace(/û/g, 'ū')
    .replace(/Û/g, 'Ū')
    .replace(/[êéèë]/g, 'e')
    .replace(/[ÊÉÈË]/g, 'E')
    .replace(/[ôóòö]/g, 'o')
    .replace(/[ÔÓÒÖ]/g, 'O')
    .replace(/[áàä]/g, 'a')
    .replace(/[ÁÀÄ]/g, 'A')
    .replace(/[íìï]/g, 'i')
    .replace(/[ÍÌÏ]/g, 'I')
    .replace(/[úùü]/g, 'u')
    .replace(/[ÚÙÜ]/g, 'U')
    .replace(/ē/g, 'e')
    .replace(/Ē/g, 'E')
    .replace(/ō/g, 'o')
    .replace(/Ō/g, 'O')
    // Non-strict IAST / Romanian cedilla / DSBC variants
    .replace(/ṁ/g, 'ṃ')
    .replace(/Ṁ/g, 'Ṃ')
    .replace(/ņ/g, 'ṇ')
    .replace(/Ņ/g, 'Ṇ')
    .replace(/ț/g, 'ṭ')
    .replace(/Ț/g, 'Ṭ')
    .replace(/ș/g, 'ṣ')
    .replace(/Ș/g, 'Ṣ')
    .replace(/ġ/g, 'g')
    .replace(/Ġ/g, 'G')
    .replace(/ḻ/g, 'l')
    .replace(/Ḻ/g, 'L')
    .replace(/ç/g, 'ś')
    .replace(/Ç/g, 'Ś')
    .replace(/ḳs/g, 'kṣ')
    .replace(/ḳ/g, 'k')
    .replace(/ạ/g, 'a')
    .replace(/\u02B0/g, 'h') // TITUS modifier letter small h -> h
    // Normalize candrabindu / anusvāra combinations cleanly
    .replace(/ḥ\u0310/g, 'ḥ')
    .replace(/[mṃṁ]\u0310/gi, 'ṃ')
    .replace(/([aāiīuūṛṝḷḹeo])\u0310/gi, '$1ṃ')
    .replace(/\u0310/g, '')
    .replace(/[’‘ʼˈ´`]/g, "'")
    .replace(/[\u00B9\u00B2\u00B3\u2070-\u2079]+/g, '')
    .replace(/[\u23D1\u23D3\u23D5\u25CA\u25C7]/g, ' ') // metrical scansion & diamond glyphs
    .replace(/॥/g, ' | ')
    .replace(/।/g, ' | ')
    .replace(/yaḥkṣa/gi, 'yakṣa')
    .replace(/(?<![\p{L}])the\s+dharmātyādi(?![\p{L}])/giu, 'ye dharmā ityādi');

  // Strip critical apparatus, reference tags, and UPPERCASE manuscript sigla BEFORE lowercasing!
  s = s
    .replace(/%[^\s|]*/g, ' ')
    .replace(/TTL<[^>]*>/g, ' ')
    .replace(/〚[^〛]*〛/g, ' ')
    .replace(/@[^@]*@@/g, ' ')
    .replace(/@\d+[ab]\b/gi, ' ')
    .replace(/\\var\{[^}]*\}/g, ' ')
    .replace(/\\[A-Za-z]+/g, ' ')
    // Unwrap pure-Sanskrit reconstruction brackets `[...]` (single- or multi-word) when
    // containing ZERO digits, colons, `=`, `?`, periods/abbreviations, English, or Tibetan;
    // strip brackets containing apparatus/editorial notes!
    .replace(/\[\s*([^\]]{2,160})\s*\]/g, (m, inner) => {
      if (/[0-9:=?.;/\\@%#]/.test(inner)) return ' ';
      if (!/^[a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂṀḤṄÑṬḌṆŚṢ\s'-]+$/.test(inner)) return ' ';
      const words = inner.trim().split(/\s+/);
      if (words.length === 1 && /^om$/i.test(words[0])) return ' ';
      for (const w of words) {
        if (
          /^(?:siddham|mantra|sic|add|corr|var|ms|mss|folio|fol|frag|lacuna|missing|blank|miniature|chapter|section|text|end|begin|start|note|notes|cf|ed|p|pp|line|lines|stanza|verse|ibid|idem|rest|lost|unclear|illegible|insert|space|or|and|the|in|of|to|for|with|from|by|see|read|reads|reading|conjecture|conj|tib|skt|ch|chin|jpn)$/i.test(
            w
          )
        ) {
          return ' ';
        }
      }
      if (ENGLISH_PROSE_STOPWORD_RE.test(inner) || UNICODE_ENGLISH_LEAK_RE.test(inner)) return ' ';
      if (TIBETAN_WYLIE_APOS_RE.test(inner) || TIBETAN_WYLIE_CLUSTER_RE.test(inner)) return ' ';
      return ` ${inner.trim()} `;
    })
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\{[^}]*\}/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    // GRETIL inline ref markers: // amsa_13.17 //, // csp_1 //, // 2 //
    .replace(/\/\/\s*[a-zA-Z0-9_.\s-]{1,28}\s*\/\//g, ' | ')
    // Folio/line & editorial parentheticals
    .replace(/\(\s*[^)]*(?:\d|\?|_|=|:|folio|fol|ms|ed|var|for|sic|om|add|corr|cf|v\.l|lacuna|missing|blank|line|p\.|pp\.|ch\.|vaidya|dutt|bagchi|hartmann|gretil|gbm|sht|nak|trip|khs|gph)[^)]*\)/gi, ' ')
    // Strip short inline editorial variant readings like ( vi ) or ( ni)
    .replace(/\(\s*[a-zA-Zāīūṛṝḷḹṃḥṅñṭḍṇśṣ-]{1,14}\s*\)/g, ' ')
    .replace(/\(\s*\)/g, ' ')
    // Strip uppercase manuscript/edition sigla WHILE STILL UPPERCASE
    .replace(
      /(?<![\p{L}])(?:Mns|NCit|Rm|AśP|AP|Ap|MBh|AVŚ|Vkn|KDA|HJm|Sitā|Gmdh|SHT|Viv|GBM|SRS|RKP|RKK|Rgs|DbSū|RBhrs|DbhP|PS|ŚsP|Pāc|DHN|KrA|CDFGH|AFGH|BD|CMP|MS|MSS|NAK|DSBC|GRETIL|CHAPTER|FOLIO)(?![\p{L}])[\s,.:0-9IVXLCa-fA-Fv()*-]*/gu,
      ' '
    )
    .replace(/\b[A-Z][A-Za-z0-9]{1,10}_\d+(?:\.\d+)*\b/g, ' ')
    .replace(/\b[IVXLC]{2,}\.(?=\s|$)/g, ' ')
    .replace(/\b\d+[abrv]\d*\s*\([^)]*\)\s*:?/gi, ' ')
    .replace(/\b\d+[rvab]\d*\)\(?/gi, ' ')
    .replace(/\b\d+,\d+\)\d+:/g, ' ')
    .replace(/(?:^|\s|\|)\d+[ab]?\)(?=\s|$|\|)/g, ' ')
    .replace(/\b(?:ab|cd)\d*:\d+\b/g, ' ')
    .replace(/\b[Vr]\d+\b/g, ' ')
    .replace(/\bñ\d+(?:\.\d+)+\b/g, ' ')
    .replace(/\bC\.\d+(?:\.\d+)*\.?/g, ' ')
    .replace(/\bpṛ0\s*\d+[a-z]*\)?\s*\|*/gi, ' ')
    // Expand Nepalese/Gilgit repetition numerals 2/3 before stripping digits
    .replace(
      /(^|[\s|—-])([a-zA-Zāīūṛṝḷḹṃḥṅñṭḍṇśṣ'-]{2,})\s+([23])(?=$|[\s|.,;!/])/g,
      (_, prefix, word, countStr) => `${prefix}${Array(Number(countStr)).fill(word).join(' ')}`
    )
    // Heal mid-word stray closing paren like "ārya)tārā" -> "āryatārā"
    .replace(/([a-zA-Zāīūṛṝḷḹṃḥṅñṭḍṇśṣ])\)([a-zA-Zāīūṛṝḷḹṃḥṅñṭḍṇśṣ])/g, '$1$2')
    // Strip remaining parens to prevent unbalanced stray '(' or ')'
    .replace(/[()]/g, ' ')
    // Slashes -> daṇḍas (/// MS break -> space, // -> |, / -> |)
    .replace(/\/\/\/+/g, ' ')
    .replace(/\/\//g, ' | ')
    .replace(/\//g, ' | ')
    // Strip remaining digits & non-IAST symbols
    .replace(/\b\d+[a-zA-Z]*\b/g, ' ')
    .replace(/[0-9@#$%^&*_+=\\"`~<>«»„“”•·∙●▪◦¦§†‡°±©®™≤…]/g, ' ');

  // Normalize DSBC Nepali-Sanskrit 'sf'/'sw'/'fullu' orthography BEFORE rejecting [fqwxz]
  s = s
    .replace(/sf/gi, 'sph')
    .replace(/sw/gi, 'sv')
    .replace(/(?<![\p{L}])faṭ(?![\p{L}])/giu, 'phaṭ')
    .replace(/full([au])/gi, 'phull$1')
    .replace(/(?<![\p{L}])fala/giu, 'phala')
    .replace(/(?<![\p{L}])furu/giu, 'phuru')
    .replace(/(?<![\p{L}])feṃ(?![\p{L}])/giu, 'pheṃ');

  // Reject case-sensitive EWTS tokens (`oM`, `hU~M`, `swA`, `phaT`) BEFORE lowercasing
  if (EWTS_CASE_SENSITIVE_RE.test(s)) return '';

  // Lowercase entire Sanskrit mantra string cleanly (standard Indological IAST, zero [A-Z]{2,} siglum leaks!)
  s = s.toLowerCase();

  // Reject any stray non-Sanskrit Latin letters [fqwxz] (English/German/Latin/HK/OCR leaks)
  if (/[fqwxz]/.test(s)) return '';

  // Reject unresolved HTML named entity remnants BEFORE normalizing semicolons
  if (/(?:^|\s)(?:ntilde|aacute|eacute|iacute|oacute|uacute|agrave|egrave|igrave|ograve|ugrave|acirc|ecirc|icirc|ocirc|ucirc|auml|euml|iuml|ouml|uuml|ccedil|nbsp|quot|apos|amp|mdash|ndash|hellip|rsquo|lsquo|rdquo|ldquo|times);/i.test(s)) {
    return '';
  }

  // Trim leading/trailing ritual rubrics, apparatus prefixes (`p. . |`, `ap .`, `pikraṭi:`) & bilingual Tibetan prefixes
  // BEFORE rejecting apparatus abbreviations, Tibetan Wylie, and prose!
  s = trimRitualRubricAndProse(s);
  if (!s) return '';

  // Reject Roman-numeral section citations (`hevajra i.v`) & apparatus/abbreviations (`ed.`, `conj.`, `ch.`, `add.`, `tib.`, etc.) BEFORE dot cleanup
  if (ROMAN_SECTION_CITATION_RE.test(s)) return '';
  if (APPARATUS_ABBR_REJECT_RE.test(s)) return '';
  if (FUSED_SIGLUM_REJECT_RE.test(s)) return '';

  // Reject OCR missing-letter word-internal dots (consonant + `.` + vowel like `gṛh.āpaya`, or single letter + `.` like `g.vajra`)
  if (/[bcdfghjklmnpqrstvwxzṭḍṇñṅśṣ]\.[aāiīuūṛṝeo]/.test(s)) return '';
  if (new RegExp(`(?<![${IAST_L}])[${IAST_L}]\\.[${IAST_L}]`).test(s)) return '';

  // Reject ANY remaining Tibetan Wylie / EWTS apostrophe enclitics or clusters/particles
  if (TIBETAN_WYLIE_APOS_RE.test(s) || TIBETAN_WYLIE_CLUSTER_RE.test(s)) return '';

  // Reject remaining narrative/ritual prose, colophons, MS headers & English plurals
  if (RITUAL_AND_NARRATIVE_PROSE_RE.test(s)) return '';
  if (COLOPHON_AND_HEADER_REJECT_RE.test(s)) return '';
  if (ENGLISH_PLURAL_LEAK_RE.test(s)) return '';

  // Normalize OCR colon-for-visarga (`ā:`, `ho:`, `kṣa:`, `a:`, `ha:`, `ra:`, `tā:`) -> `ḥ`
  s = s.replace(/(?<=[aāiīuūṛṝeo])\s*:(?=\s|$|[|,;])/g, 'ḥ');
  s = s.replace(/(?<=[aāiīuūṛṝeo]):(?=(?:hū[ṃm]|hu[ṃm]|phaṭ|svāhā|kṣa|phreṃ))/g, 'ḥ ');
  // Strip any remaining editorial label colons cleanly (zero `:` in emitted `iast`)
  s = s.replace(/\s*:\s*/g, ' ');

  // Normalize OCR `;` after `oṃ a/ā` -> `ḥ`, then replace stray editorial `;` with ` | `
  s = s.replace(/(?<=(?:^|[\s|])o[ṃm]\s+[aā])\s*;(?=\s|$|[|,])/g, 'ḥ');
  s = s.replace(/\s*;\s*/g, ' | ');

  // Fix all empirical regex traps, printed line-break hyphens, compound dots, vocative `!`, stray quotes, and collapse ALL double-pipes `||` -> `|`
  s = s
    // Normalize DSBC double-anusvāra `omṃ` -> `oṃ`
    .replace(/(?<![a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ])omṃ(?![a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ])/g, 'oṃ')
    // Heal `tadyathā- ` / `tadyathā -` introducer dash -> space
    .replace(/(?<![a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ])tadyathā\s*-\s*/g, 'tadyathā ')
    // Heal printed-page line-break hyphens (`āryāvalo- kiteśvarāya` -> `āryāvalokiteśvarāya`, `sarva- duṣṭa -jvarādīn` -> `sarvaduṣṭajvarādīn`)
    .replace(/([a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ])-\s+([a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ])/g, '$1$2')
    .replace(/([a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ])\s+-([a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ])/g, '$1 $2')
    // Trap 1: -i\b before non-ASCII diacritics (e.g. mahā-iṣṭa)
    .replace(/-i(?![a-z])/g, 'i')
    // Trap 2: r-i hyphenated compounds (e.g. catur-indriya, punar-iti)
    .replace(/r-i/g, 'ri')
    // Split clean Sanskrit compound-boundary dots (`amogha.amṛtabindu`, `śrī.vajrasattvāya`) -> space
    .replace(/([aāiīuūṛṝḷḹṃḥ])\.([a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ]{2,})/g, '$1 $2')
    // Trap 3: leading dot before letter (.t, .d, etc.) & isolated stray dots
    .replace(/(?<=\s|^|\|)\.([a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ])/g, '$1')
    .replace(/(?<=\s|^|\|)\.(?=\s|$|\|)/g, ' ')
    .replace(/([a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ])\.(?=\s|$|\|)/g, '$1')
    // Strip DSBC vocative `!` (editorial `!word` was already rejected above)
    .replace(/\s*!+\s*/g, ' ')
    // Unwrap quote-wrapped words `'word'` -> `word` and strip stray leading/trailing quotation apostrophes
    // (preserves genuine Sanskrit avagraha like `namo 'stu`, `vajrātmako 'ham`, `prathamato'nāmāṅguṣṭābhyām`)
    .replace(/'([a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ]{2,})'/g, '$1')
    .replace(/'(?=\s|$|[|,.;!?])/g, '')
    .replace(/(?:^|\|\s*)'+/g, (m) => m.replace(/'+/g, ''))
    // Trap 4: Sanskrit visarga sandhi `buddhas` before `t-`/`th-` -> padapāṭha `buddhaḥ`
    .replace(/(?<![\p{L}])buddhas(?=\s+t)/gu, 'buddhaḥ')
    // Heal spaced anusvāra/visarga
    .replace(/([aāiīuūṛṝḷḹeo])\s+([ṃḥ])(?=\s|$|[|.,;:])/g, '$1$2')
    // Collapse ALL adjacent / double / triple pipes (`||`, `| |`, `|||`) into single ` | `
    .replace(/(?:\s*\|\s*)+/g, ' | ')
    .replace(/\s*,\s*/g, ', ')
    .replace(/,,+/g, ',')
    .replace(/(?:^|\s)[-']+(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s|.,;:!?—–'-]+|[\s|.,;:!?—–'-]+$/g, '')
    .trim();

  if (!s || s.length < 6 || s.length > 420) return '';
  if (!/[a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ]{2,}/.test(s)) return '';

  // Hard structural & punctuation assertions
  if (/\|\s*\|/.test(s) || /^\||\|$/.test(s)) return '';
  if (/[:;?!]/.test(s) || /\.\./.test(s)) return '';
  if (/[a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ]\.[a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ]/.test(s)) return '';
  if (UNRESOLVED_HTML_ENTITY_RE.test(s)) return '';
  if (TRUNCATED_STUB_REJECT_RE.test(s)) return '';

  // Enforce ALL strict regex invariants
  if (LONE_SURROGATE_RE.test(s)) return '';
  if (PUA_RE.test(s) || BMP_COMPAT_RE.test(s) || UNRESOLVED_GAIJI_RE.test(s)) return '';
  if (!VALID_IAST_VERSE_RE.test(s)) return '';
  if (UNICODE_ENGLISH_LEAK_RE.test(s)) return '';
  if (ENGLISH_PROSE_STOPWORD_RE.test(s)) return '';
  if (BOILERPLATE_RE.test(s)) return '';
  if (ENCODING_SIGLUM_LEAK_RE.test(s)) return '';
  if (BANNED_GENERIC_FALLBACK_RE.test(s)) return '';
  if (EWTS_ARTIFACT_RE.test(s)) return '';
  if (TIBETAN_WYLIE_APOS_RE.test(s) || TIBETAN_WYLIE_CLUSTER_RE.test(s)) return '';
  if (RITUAL_AND_NARRATIVE_PROSE_RE.test(s)) return '';
  if (COLOPHON_AND_HEADER_REJECT_RE.test(s)) return '';
  if (ENGLISH_PLURAL_LEAK_RE.test(s)) return '';
  if (APPARATUS_ABBR_REJECT_RE.test(s) || ROMAN_SECTION_CITATION_RE.test(s)) return '';
  if (/yaḥkṣa/i.test(s) || FORBIDDEN_DEV_PLACEHOLDER_RE.test(s)) return '';

  return s;
}

const _coreVerifyMemo = new Map();

/**
 * Runs ALL 4 live TypeScript core-engine gates (dual NotoSansSiddham 92-cp,
 * twelve-databases-adapter cleanAndExpandSanskritMantraIast, and sanskritLexicon
 * non-placeholder translation), memoized by exact cleaned IAST string so repeated
 * mantras across works are validated deterministically without redundant CPU work.
 */
function verifyCleanedIastWithCoreEngines(s, validators) {
  if (!s) return false;
  const cached = _coreVerifyMemo.get(s);
  if (cached !== undefined) return cached;

  const sid1 = validators.iastToSiddham(s);
  if (!sid1 || !NOTO_SANS_SIDDHAM_VALID_RE.test(sid1)) {
    _coreVerifyMemo.set(s, false);
    return false;
  }
  const sid2 = validators.iastToSiddhamUnicode(s);
  if (!sid2 || !NOTO_SANS_SIDDHAM_VALID_RE.test(sid2)) {
    _coreVerifyMemo.set(s, false);
    return false;
  }

  const adapted = validators.cleanAndExpandSanskritMantraIast(s);
  if (
    !adapted ||
    adapted.length < 4 ||
    !VALID_IAST_VERSE_RE.test(adapted) ||
    ENCODING_SIGLUM_LEAK_RE.test(adapted) ||
    UNICODE_ENGLISH_LEAK_RE.test(adapted)
  ) {
    _coreVerifyMemo.set(s, false);
    return false;
  }

  const sem = validators.translateSanskritVerse(s);
  const ok = Boolean(
    sem &&
      !validators.isProvenancePlaceholderMeaning(sem.meaningZh) &&
      !validators.isProvenancePlaceholderMeaning(sem.meaningEn)
  );
  _coreVerifyMemo.set(s, ok);
  return ok;
}

function sanitizeAndVerifyIast(raw, validators, { isGretil = false } = {}) {
  const cleaned = sanitizeStrictIastRegexOnly(raw, validators, { isGretil });
  if (!cleaned) return '';
  return verifyCleanedIastWithCoreEngines(cleaned, validators) ? cleaned : '';
}

/* ============================================================================
 * 4. High-Precision Authentic Mantra & Dhāraṇī Extractor
 * ========================================================================== */

const ESOTERIC_WORK_RE =
  /tantra|dhāraṇ|dharani|stotra|sādhana|sadhana|kalpa|hṛdaya|hrdaya|vidyā|vidya|mantra|rakṣā|raksa|stuti|vandanā|vandana|stava|aṣṭaka|astaka|namaskāra|namaskara|nāmāṣṭottara|pūjā|puja|maṇḍala|mandala|sveṣṭadevatā/i;

const MANTRA_STRONG_CLOSING_RE =
  /(?<![a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ])(?:svāhā|hūṃ\s*hūṃ\s*phaṭ|hūṃ\s*phaṭ|huṃ\s*phaṭ|hūṃ|phaṭ|hrīḥ|bhrūṃ|trāṃ|trāṭ|klīṃ|kṣaḥ|vaṣaṭ|vauṣaṭ|jaḥ\s*hūṃ\s*vaṃ\s*hoḥ|āḥ\s*hūṃ)(?![a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ])/i;

const TADYATHA_MANTRA_MARKER_RE =
  /(?<![a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ])(?:oṃ|om|svāhā|hūṃ|huṃ|phaṭ|hrīḥ|bhrūṃ|vaṣaṭ|vauṣaṭ|trāṭ|klīṃ|kṣaḥ|namo|namaḥ|kuru\s+kuru|cala\s+cala|jvala\s+jvala|daha\s+daha|paca\s+paca|hana\s+hana|bandha\s+bandha|rakṣa\s+rakṣa|tiṣṭha\s+tiṣṭha|sphura\s+sphura|marda\s+marda|chinda\s+chinda|bhinda\s+bhinda|giri\s+giri|hili\s+hili|mili\s+mili|kili\s+kili|turu\s+turu|curu\s+curu|muru\s+muru|ruru|tāre|tuttāre|dhara\s+dhara|hara\s+hara|sara\s+sara|cara\s+cara|smara\s+smara|pūraya|viśodhaya|śāntik|sarvakarm|sarvaduṣṭ|sarvavighn|vajradhar|vajrapāṇ|mahāvidy|dhāraṇī|gate\s+gate|amṛt|bhañja|cūrṇaya|vidhvāṃsaya|mocaya)(?![a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ])/i;

const NARRATIVE_PROSE_REJECT_RE =
  /(?<![a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ])(?:sannipatitā|dharmaśravaṇāya|ity\s+evam\s+ādaya|evamādīni|parivāreṇa|mahāśrāvak|bhikṣuśat|ity\s+āha|uvāca|abhūvan|abhūvam|sthitāḥ|vācam\s*udīray|vyavalokayati|abhāṣata|āmantrayate|etad\s+avocat|bhikṣavaḥ|śāriputra|subhūte|evaṃ\s+mayā\s+śrutam|ekasmin\s+samaye|jetavane|anāthapiṇḍad|tatra\s+khalu|tena\s+khalu|atha\s+khalu|bhāṣate\s+sma)(?![a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ])/i;

// Greedy-to-final-closing explicit span matcher on pre-segmented single-mantra lines (prevents mid-mantra truncation on internal hūṃ/phaṭ!)
const EXPLICIT_SPAN_GREEDY_RE =
  /(?<![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂṀḤṄÑṬḌṆŚṢ])(?:o[ṃṁm]|nama[ḥh]|namo|tadyathā|syādyatheda[ṃṁ]|ye\s+dharmā\s+hetuprabhavā)\s+[^\n]{5,440}(?:svāhā|svāhet[iy]|hū[ṃṁ]\s*hū[ṃṁ]\s*phaṭ|hū[ṃṁ]\s*phaṭ|hu[ṃṁ]\s*phaṭ|hū[ṃṁ]|phaṭ|phaḍiti|hrī[ḥh]|bhrū[ṃṁ]|trā[ṃṁṭ]|klī[ṃṁ]|kṣa[ḥh]|vaṣaṭ|vauṣaṭ|ja[ḥh]\s*hū[ṃṁ]\s*va[ṃṁ]\s*ho[ḥh]|ā[ḥh]\s*hū[ṃṁ]|\|\|)/gi;

// Non-greedy fallback used ONLY if a greedy span on a line overshot into trailing prose and was rejected
const EXPLICIT_SPAN_LAZY_RE =
  /(?<![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂṀḤṄÑṬḌṆŚṢ])(?:o[ṃṁm]|nama[ḥh]|namo|tadyathā|syādyatheda[ṃṁ]|ye\s+dharmā\s+hetuprabhavā)\s+[^\n]{5,360}?(?:svāhā|svāhet[iy]|hū[ṃṁ]\s*hū[ṃṁ]\s*phaṭ|hū[ṃṁ]\s*phaṭ|hu[ṃṁ]\s*phaṭ|hū[ṃṁ]|phaṭ|phaḍiti|hrī[ḥh]|bhrū[ṃṁ]|trā[ṃṁṭ]|klī[ṃṁ]|kṣa[ḥh]|vaṣaṭ|vauṣaṭ|ja[ḥh]\s*hū[ṃṁ]\s*va[ṃṁ]\s*ho[ḥh]|ā[ḥh]\s*hū[ṃṁ]|\|\|)/gi;

// Fallback for explicit opener lines ending cleanly at EOL without `||` (e.g. `oṃ namo mañjunāthāya`, `namaḥ śrīvajrasattvāya`)
const EXPLICIT_OPENER_LINE_RE =
  /(?<![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂṀḤṄÑṬḌṆŚṢ])(?:o[ṃṁm]|nama[ḥh]|namo|tadyathā|syādyatheda[ṃṁ]|ye\s+dharmā\s+hetuprabhavā)\s+[^\n]{5,240}$/i;

const STANDALONE_BIJA_LINE_RE =
  /(?<![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂṀḤṄÑṬḌṆŚṢ])(?:svāhā|hū[ṃṁ]\s*phaṭ|hū[ṃṁ]\s*hū[ṃṁ]\s*phaṭ|vaṣaṭ|vauṣaṭ|ja[ḥh]\s*hū[ṃṁ]\s*va[ṃṁ]\s*ho[ḥh]|o[ṃṁ]\s+ā[ḥh]\s+hū[ṃṁ]|tāre\s+tuttāre|ye\s+dharmā\s+hetuprabhavā)(?![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂṀḤṄÑṬḌṆŚṢ])/i;

// Strictly genuine liturgical homage verbs ONLY (zero bare topic nouns like vajra/tārā/dhāraṇī/bhagavate!)
const TIER2_STOTRA_LINE_RE =
  /(?<![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂṀḤṄÑṬḌṆŚṢ])(?:vande|praṇamāmi|namāmi|namas\s*te|namas\s*tubhya[ṃṁm]|namo\s*'?stu\s*te|namas\s+tārāyai|namas\s+tathāgatāya|stumi)(?![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂṀḤṄÑṬḌṆŚṢ])/i;

const MANTRA_OPENER_START_RE =
  /^(?:o[ṃm]|nama[ḥh]|namo|tadyathā|syādyatheda[ṃm]|ye\s+dharmā)(?![a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ])/;

/**
 * Two-pass same-entry substring deduplication:
 *   Pass A drops bloated prose-wrapped / rubric-suffixed supersets (B wrapping clean shorter A).
 *   Pass B drops prefix-truncated fragments & opener-less cores (A inside clean longer B).
 * Guarantees 0 emitted mantras within an entry are prose wrappers around or prefix-truncated
 * fragments of another emitted mantra from the same entry.
 */
function deduplicateSameEntrySubstrings(results) {
  if (results.length <= 1) return results;
  const items = results.map((r, idx) => ({
    ...r,
    idx,
    f: foldAlphaFull(r.iast),
    startsOpener: MANTRA_OPENER_START_RE.test(r.iast),
    hasStrongClose: MANTRA_STRONG_CLOSING_RE.test(r.iast),
  }));
  const dropped = new Set();

  // Pass A: Drop bloated wrappers B around shorter clean A (never drops A in this pass!)
  for (let i = 0; i < items.length; i++) {
    if (dropped.has(i)) continue;
    const B = items[i];
    if (B.f.length < 13) continue;
    for (let j = 0; j < items.length; j++) {
      if (i === j || dropped.has(j)) continue;
      const A = items[j];
      if (A.f.length < 12 || A.f.length >= B.f.length) continue;
      const pos = B.f.indexOf(A.f);
      if (pos < 0) continue;

      if (pos === 0) {
        const tailApprox = B.iast.slice(Math.max(0, A.iast.length - 4));
        const tailAfterPipe = tailApprox.includes('|') ? tailApprox.slice(tailApprox.indexOf('|') + 1) : '';
        const isTrailingRubric =
          (tailAfterPipe &&
            !MANTRA_STRONG_CLOSING_RE.test(tailAfterPipe) &&
            !MANTRA_OPENER_START_RE.test(tailAfterPipe.trim())) ||
          /(?:^|[\s|,])(?:iti(?![a-zāīūṛṝḷḹ])|ity\s|mantra[ḥm]?|samāpt|vidhi|mudrā|arthaḥ)/i.test(tailApprox);
        if (isTrailingRubric) {
          dropped.add(i);
          break;
        }
      } else {
        const bEndsCleanly = pos + A.f.length === B.f.length || MANTRA_STRONG_CLOSING_RE.test(B.iast.slice(-24));
        const isGenuineOpenerExpansion = B.startsOpener && !A.startsOpener && bEndsCleanly && pos <= 28;
        if (!isGenuineOpenerExpansion) {
          dropped.add(i);
          break;
        }
      }
    }
  }

  // Pass B: Drop prefix-truncated fragments & opener-less cores A strictly embedded in surviving clean B
  for (let j = 0; j < items.length; j++) {
    if (dropped.has(j)) continue;
    const A = items[j];
    if (A.f.length < 12) continue;
    for (let i = 0; i < items.length; i++) {
      if (i === j || dropped.has(i)) continue;
      const B = items[i];
      if (B.f.length <= A.f.length) continue;
      if (B.f.includes(A.f)) {
        dropped.add(j);
        break;
      }
    }
  }

  return items
    .filter((_, idx) => !dropped.has(idx))
    .map(({ iast, chapterOrPageRef }) => {
      const out = { iast };
      if (chapterOrPageRef) out.chapterOrPageRef = chapterOrPageRef;
      return out;
    });
}

/**
 * Extracts authentic Sanskrit mantras/dhāraṇīs from an array of unit blocks:
 * `units = [{ ref: string, text: string }]`.
 * Pre-seeds deduplication against `baselineDedupSet` / `baselineFoldedTexts` (if provided)
 * so continuation works emit ONLY net-new mantras!
 */
function extractMantrasFromUnits(
  units,
  validators,
  {
    isEsotericOrStotra = false,
    isGretil = false,
    baselineDedupSet = null,
    baselineFoldedTexts = null,
    maxExplicit = 2000,
    maxTier2 = 24,
    metaCollector = null,
  } = {}
) {
  const seen = new Set(baselineDedupSet ? [...baselineDedupSet] : []);
  const seenFoldedFull = new Set();
  const baseTextsArr = Array.isArray(baselineFoldedTexts) ? baselineFoldedTexts : [];
  const results = [];
  let hitMaxExplicit = false;

  const isBaselineSubstringDup = (folded) => {
    if (folded.length < 16 || baseTextsArr.length === 0) return false;
    for (const bt of baseTextsArr) {
      if (bt.length >= folded.length && bt.includes(folded)) return true;
    }
    return false;
  };

  const tryAdd = (rawCandidate, ref, { requireMantraCheck = false, startsWithKind = '' } = {}) => {
    const cleaned = sanitizeStrictIastRegexOnly(rawCandidate, validators, { isGretil });
    if (!cleaned) return { added: false, matchedValid: false };

    if (requireMantraCheck) {
      const hasStrongClose = MANTRA_STRONG_CLOSING_RE.test(cleaned);
      if (NARRATIVE_PROSE_REJECT_RE.test(cleaned)) return { added: false, matchedValid: false };
      if (startsWithKind === 'tadyatha') {
        if (!hasStrongClose && !TADYATHA_MANTRA_MARKER_RE.test(cleaned)) {
          return { added: false, matchedValid: false };
        }
      } else if (startsWithKind === 'namo') {
        if (!hasStrongClose) {
          if (cleaned.length > 200) return { added: false, matchedValid: false };
          if (
            !/(?:āya|ebhyaḥ|ebhyo|ai|buddh|dharm|saṅgh|saṃgh|ratnatray|bhagavat|tathāgat|vajr|ārya|tār|mañju|avalokit|prajñā|śrī|guru|lokanāth|bodhisattv|devī|devāya|maitreya|amitābh|śākyamun|sarvajñ)(?![a-z])/.test(
              cleaned
            )
          ) {
            return { added: false, matchedValid: false };
          }
        }
      }
    }

    const folded = foldAlphaFull(cleaned);
    const key = normalizeVerseDedupKey(cleaned);
    if (!key || key.length < 5) return { added: false, matchedValid: false };
    // Even if already seen / in baseline, return matchedValid=true so Pass 1b NEVER re-wraps this line!
    if (seen.has(key) || seenFoldedFull.has(folded) || isBaselineSubstringDup(folded)) {
      return { added: false, matchedValid: true };
    }
    if (!verifyCleanedIastWithCoreEngines(cleaned, validators)) {
      return { added: false, matchedValid: false };
    }
    seen.add(key);
    seenFoldedFull.add(folded);
    const snippet = { iast: cleaned };
    if (ref) snippet.chapterOrPageRef = sanitizeMetadataString(ref);
    results.push(snippet);
    return { added: true, matchedValid: true };
  };

  const FAST_TRIGGER_RE =
    /(?:o[ṃṁm\uF141]|nama[ḥh]|namo|tadyathā|syādyatheda|svāhā|hū[ṃṁ\uF141]|hu[ṃṁ\uF141]|phaṭ|vaṣaṭ|vauṣaṭ|ye\s+dharmā|tāre\s+tuttāre)/i;

  const prepPage = (txt) =>
    String(txt)
      .replace(/\uF141/g, 'ṃ')
      .replace(/\r/g, '\n')
      .replace(/॥/g, ' ||\n')
      .replace(/\/\/\/+/g, ' ')
      .replace(/\/\//g, ' ||\n')
      .replace(/\|\|/g, ' ||\n')
      // Split multi-mantra lines cleanly when a strong closing marker is followed by delimiter + new mantra opener
      .replace(
        /((?:svāhā|hū[ṃṁ]\s*hū[ṃṁ]\s*phaṭ|hū[ṃṁ]\s*phaṭ|hu[ṃṁ]\s*phaṭ|vaṣaṭ|vauṣaṭ|ja[ḥh]\s*hū[ṃṁ]\s*va[ṃṁ]\s*ho[ḥh]|hrī[ḥh]|bhrū[ṃṁ]|trā[ṃṁṭ]|ja[ḥh]|ho[ḥh]|sa[ḥh])\s*(?:[|/,;]\s*|\s+))(?=(?:o[ṃṁm]|nama[ḥh]|namo|tadyathā)(?![a-zA-Zāīūṛṝḷḹṃṁḥṅñṭḍṇśṣ]))/gi,
        '$1\n'
      )
      // Also split `hūṃ | oṃ` / `phaṭ | oṃ` when separated by an explicit daṇḍa delimiter
      .replace(
        /((?:hū[ṃṁ]|hu[ṃṁ]|phaṭ)\s*[|/,;]\s*)(?=(?:o[ṃṁm]|nama[ḥh]|namo|tadyathā)(?![a-zA-Zāīūṛṝḷḹṃṁḥṅñṭḍṇśṣ]))/gi,
        '$1\n'
      );

  const HEADER_LINE_SKIP_RE =
    /^(?:#|%|source:|tibetan:|chinese:|notes?:|title:|editor:|author:|input|date:|edition:|bibliography|publisher|this file|header|copyright|http)/i;

  const PROSE_CLAUSE_SPLIT_RE =
    /\|\s*(?:iti(?![a-zāīūṛṝḷḹ])|ity\s*(?:anena|evam|uktvā|arthaḥ|ucyate|ādi)|[a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ]*mantra[ḥm]?(?![a-zāīūṛṝḷḹ])|samāpt|anena\s|asyā[ṃm]|asya\s|tatra\s|tadatra\s|paścāt\s|tataḥ\s|tato\s|atha\s+khalu|bhagavā|dhyātvā|bhāvay|vicint|kṛtvā|japtvā|paṭh|kuryāt|evam\s+uktvā|ityevam|dīpārpaṇam|tilānām|akhaṇḍataṇḍulānām|dadhyannasya)/i;

  // Pass 1 (per-line) + Pass 1b (ONLY on lines where Pass 1 matched 0 spans!)
  for (const unit of units) {
    if (results.length >= maxExplicit) {
      hitMaxExplicit = true;
      break;
    }
    if (!unit.text || !FAST_TRIGGER_RE.test(unit.text)) continue;
    const norm = prepPage(unit.text);
    const lines = norm.split(/\n+/);

    for (const rawLine of lines) {
      if (results.length >= maxExplicit) {
        hitMaxExplicit = true;
        break;
      }
      const line = rawLine.trim();
      if (line.length < 6 || HEADER_LINE_SKIP_RE.test(line)) continue;

      // Cut trailing prose/rubric clause after `|` BEFORE greedy explicit span matching
      const proseCutIdx = line.search(PROSE_CLAUSE_SPLIT_RE);
      const mantraSegment = proseCutIdx > 0 ? line.slice(0, proseCutIdx).trim() : line;

      let lineHadPass1Match = false;
      let greedySawCandidate = false;
      for (const m of mantraSegment.matchAll(EXPLICIT_SPAN_GREEDY_RE)) {
        if (results.length >= maxExplicit) {
          hitMaxExplicit = true;
          break;
        }
        greedySawCandidate = true;
        const rawSpan = m[0];
        const lowerHead = rawSpan.slice(0, 16).toLowerCase();
        let kind = 'om';
        if (/^(?:tadyathā|syādyatheda)/.test(lowerHead)) kind = 'tadyatha';
        else if (/^(?:nama|namo)/.test(lowerHead)) kind = 'namo';
        else if (/^ye\s+dharmā/.test(lowerHead)) kind = 'yedharma';

        const res = tryAdd(rawSpan, unit.ref, {
          requireMantraCheck: kind !== 'yedharma',
          startsWithKind: kind,
        });
        if (res.matchedValid) lineHadPass1Match = true;
      }

      // If greedy overshot into trailing prose containing another bīja and was rejected, retry lazy on same line
      if (!lineHadPass1Match && greedySawCandidate && results.length < maxExplicit) {
        for (const m of mantraSegment.matchAll(EXPLICIT_SPAN_LAZY_RE)) {
          if (results.length >= maxExplicit) {
            hitMaxExplicit = true;
            break;
          }
          const rawSpan = m[0];
          const lowerHead = rawSpan.slice(0, 16).toLowerCase();
          let kind = 'om';
          if (/^(?:tadyathā|syādyatheda)/.test(lowerHead)) kind = 'tadyatha';
          else if (/^(?:nama|namo)/.test(lowerHead)) kind = 'namo';
          else if (/^ye\s+dharmā/.test(lowerHead)) kind = 'yedharma';

          const res = tryAdd(rawSpan, unit.ref, {
            requireMantraCheck: kind !== 'yedharma',
            startsWithKind: kind,
          });
          if (res.matchedValid) lineHadPass1Match = true;
        }
      }

      // If greedy/lazy closing span didn't match, check clean explicit-opener lines ending at EOL (e.g. `oṃ namo mañjunāthāya`)
      if (!lineHadPass1Match && results.length < maxExplicit && mantraSegment.length <= 260) {
        const mOpen = mantraSegment.match(EXPLICIT_OPENER_LINE_RE);
        if (mOpen) {
          const rawSpan = mOpen[0];
          const lowerHead = rawSpan.slice(0, 16).toLowerCase();
          let kind = 'om';
          if (/^(?:tadyathā|syādyatheda)/.test(lowerHead)) kind = 'tadyatha';
          else if (/^(?:nama|namo)/.test(lowerHead)) kind = 'namo';
          else if (/^ye\s+dharmā/.test(lowerHead)) kind = 'yedharma';
          const res = tryAdd(rawSpan, unit.ref, {
            requireMantraCheck: kind !== 'yedharma',
            startsWithKind: kind,
          });
          if (res.matchedValid) lineHadPass1Match = true;
        }
      }

      // Pass 1b: Run ONLY on lines where Pass 1 matched 0 spans!
      if (!lineHadPass1Match && results.length < maxExplicit) {
        if (mantraSegment.length >= 8 && mantraSegment.length <= 420 && STANDALONE_BIJA_LINE_RE.test(mantraSegment)) {
          if (!NARRATIVE_PROSE_REJECT_RE.test(mantraSegment)) {
            tryAdd(mantraSegment, unit.ref, { requireMantraCheck: false });
          }
        }
      }
    }
  }

  // Pass 2: ONLY for genuine Stotra/Stuti/Tantra/Dhāraṇī works (excluding commentaries/pramāṇa/sūtra-dialogues/iconometry)
  // when Pass 1 found < 8 mantras — strictly matching liturgical homage verbs ONLY!
  if (isEsotericOrStotra && results.length < 8) {
    let tier2Added = 0;
    for (const unit of units) {
      if (results.length >= maxTier2 || tier2Added >= maxTier2) break;
      if (!unit.text) continue;
      const norm = prepPage(unit.text);
      const lines = norm.split(/\n+/);
      for (const line of lines) {
        if (results.length >= maxTier2 || tier2Added >= maxTier2) break;
        const trimmed = line.trim();
        if (trimmed.length < 14 || trimmed.length > 260) continue;
        if (HEADER_LINE_SKIP_RE.test(trimmed)) continue;
        if (!TIER2_STOTRA_LINE_RE.test(trimmed)) continue;
        if (NARRATIVE_PROSE_REJECT_RE.test(trimmed) || RITUAL_AND_NARRATIVE_PROSE_RE.test(trimmed)) continue;
        const res = tryAdd(trimmed, unit.ref, { requireMantraCheck: false });
        if (res.added) {
          tier2Added++;
        }
      }
    }
  }

  if (metaCollector && hitMaxExplicit) {
    metaCollector.hitMaxExplicit = true;
  }

  return deduplicateSameEntrySubstrings(results);
}

/* ============================================================================
 * 5. Caching, Concurrency & Rate-Limited HTTP Fetchers
 * ========================================================================== */

async function fetchCachedText(
  url,
  cacheRelPath,
  { useCache = true, headers = DEFAULT_HEADERS, timeoutMs = 25000, maxRetries = 4, allow404 = false } = {}
) {
  const cachePath = path.join(RAW_CACHE_ROOT, cacheRelPath);
  if (useCache && fsSync.existsSync(cachePath)) {
    const cached = await fs.readFile(cachePath, 'utf8');
    if (
      cached &&
      cached.length > 0 &&
      !cached.includes('Not Acceptable!') &&
      !cached.includes('Just a moment...')
    ) {
      return { text: cached, fromCache: true, status: 200 };
    }
  }
  await fs.mkdir(path.dirname(cachePath), { recursive: true });
  let lastErr;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { headers, redirect: 'follow', signal: controller.signal });
      if (res.status === 404 && allow404) {
        return { text: null, fromCache: false, status: 404 };
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} for ${url}`);
      }
      const text = await res.text();
      if (text.includes('Not Acceptable!') || text.includes('Just a moment...')) {
        throw new Error(`Blocked response for ${url}`);
      }
      await fs.writeFile(cachePath, text, 'utf8');
      return { text, fromCache: false, status: res.status };
    } catch (err) {
      lastErr = err;
      const delay = 500 * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 250);
      await sleep(delay);
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

/**
 * Serialized rate-limited POST fetcher for DharmaMitra API:
 * - Cache hits bypass the rate limiter completely (< 1ms).
 * - Live requests adaptively space between 1000..2000ms (starting at initialIntervalMs=1200ms, zero bursts).
 * - Exponential backoff (2.5s -> 5s -> 10s -> 18s -> 30s -> 45s + jitter) on 429/5xx/network errors.
 */
function createDharmaMitraPacedPoster(initialIntervalMs = 1200) {
  let curIntervalMs = initialIntervalMs;
  let consecutiveOk = 0;
  let lastLiveReqAt = 0;
  let liveRequestsCount = 0;
  let cacheHitsCount = 0;
  let retry429Count = 0;

  async function ensureCachedPage(url, bodyObj, cacheRelPath, { useCache = true, timeoutMs = 45000 } = {}) {
    const cachePath = path.join(RAW_CACHE_ROOT, cacheRelPath);
    if (useCache && fsSync.existsSync(cachePath)) {
      try {
        const st = fsSync.statSync(cachePath);
        if (st.size > 10) {
          if (bodyObj.page > 0) {
            cacheHitsCount++;
            return { ok: true, fromCache: true, status: 200, totalPages: 1 };
          }
          // Fast-path for page 0: read total_pages from first 512 bytes
          const fh = await fs.open(cachePath, 'r');
          try {
            const headBuf = Buffer.alloc(Math.min(512, st.size));
            await fh.read(headBuf, 0, headBuf.length, 0);
            const headStr = headBuf.toString('utf8');
            const m = headStr.match(/"total_pages"\s*:\s*(\d+)/);
            if (m) {
              cacheHitsCount++;
              return { ok: true, fromCache: true, status: 200, totalPages: Math.max(1, Number(m[1])) };
            }
          } finally {
            await fh.close();
          }
          const parsed = JSON.parse(await fs.readFile(cachePath, 'utf8'));
          cacheHitsCount++;
          return { ok: true, fromCache: true, status: 200, totalPages: Math.max(1, Number(parsed.total_pages || 1)) };
        }
      } catch {
        // corrupt cache -> refetch
      }
    }

    await fs.mkdir(path.dirname(cachePath), { recursive: true });
    const backoffSchedule = [2500, 5000, 10000, 18000, 30000, 45000];
    let lastErr;

    for (let attempt = 0; attempt <= backoffSchedule.length; attempt++) {
      const now = Date.now();
      const waitMs = Math.max(0, lastLiveReqAt + curIntervalMs - now);
      if (waitMs > 0) await sleep(waitMs);
      lastLiveReqAt = Date.now();
      liveRequestsCount++;

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...DEFAULT_HEADERS },
          body: JSON.stringify(bodyObj),
          signal: controller.signal,
        });

        if (res.status === 404 || res.status === 422) {
          return { ok: false, fromCache: false, status: res.status, totalPages: 0 };
        }
        if (res.status === 429) {
          retry429Count++;
          consecutiveOk = 0;
          curIntervalMs = Math.min(2000, curIntervalMs + 200);
          throw new Error(`HTTP 429 rate-limited for ${bodyObj.filename} p=${bodyObj.page} (pace->${curIntervalMs}ms)`);
        }
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} POST ${url} for ${bodyObj.filename} p=${bodyObj.page}`);
        }

        const rawText = await res.text();
        const data = JSON.parse(rawText);
        const tmpPath = `${cachePath}.tmp.${process.pid}`;
        await fs.writeFile(tmpPath, rawText, 'utf8');
        await fs.rename(tmpPath, cachePath);
        consecutiveOk++;
        if (consecutiveOk >= 15 && curIntervalMs > 1000) {
          curIntervalMs = Math.max(1000, curIntervalMs - 50);
          consecutiveOk = 0;
        }
        return {
          ok: true,
          fromCache: false,
          status: res.status,
          totalPages: Math.max(1, Number(data.total_pages || 1)),
        };
      } catch (err) {
        lastErr = err;
        if (attempt < backoffSchedule.length) {
          const delay = backoffSchedule[attempt] + Math.floor(Math.random() * 400);
          console.warn(
            `  [DM retry ${attempt + 1}/${backoffSchedule.length}] ${err.message} — sleeping ${delay}ms`
          );
          await sleep(delay);
        }
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastErr;
  }

  return {
    ensureCachedPage,
    stats: () => ({ liveRequestsCount, cacheHitsCount, retry429Count, curIntervalMs }),
  };
}

async function mapConcurrent(items, limit, worker) {
  const results = new Array(items.length);
  let idx = 0;
  async function run() {
    while (idx < items.length) {
      const cur = idx++;
      results[cur] = await worker(items[cur], cur);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, run));
  return results;
}

function getGithubAuthHeaders() {
  const headers = { ...DEFAULT_HEADERS, Accept: 'application/vnd.github+json' };
  let token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
  if (!token) {
    try {
      token = execSync('gh auth token', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      token = '';
    }
  }
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

/* ============================================================================
 * 6. Dynamic Baseline Loader (DB3 + DB5 + DB16 + Baseline GRETIL .htm)
 * ========================================================================== */

async function loadBaselineDedupState() {
  const readJson = async (rel) =>
    JSON.parse(await fs.readFile(path.join(ROOT_DIR, rel), 'utf8'));

  const [db3, db5, db16, gretilAuthJson] = await Promise.all([
    readJson('public/data/tier1/db3_dsbc_gretil.json'),
    readJson('public/data/tier1/db5_buddhanexus.json'),
    readJson('public/data/tier4/db16_sanskrit_tantra_ext.json'),
    readJson('public/data/baseline/gretil_auth_records.json'),
  ]);

  // 6A. DSBC Baseline (DB3 + DB16)
  const db3DsbcMap = new Map();
  for (const b of db3.dsbcBooks || []) {
    const dedupSet = new Set();
    for (const m of b.extractedMantras || []) {
      const k = normalizeVerseDedupKey(m);
      if (k) dedupSet.add(k);
    }
    if (b.bookId === 820) {
      for (const sec of db3.dharaniSamgrahaSections || []) {
        for (const m of sec.extractedMantras || []) {
          const k = normalizeVerseDedupKey(m);
          if (k) dedupSet.add(k);
        }
      }
    }
    db3DsbcMap.set(Number(b.bookId), {
      bookId: Number(b.bookId),
      titleIast: b.titleIast || '',
      chapterIds: new Set((b.chapterIds || []).map(Number)),
      dedupSet,
    });
  }

  const db16DsbcMap = new Map();
  for (const r of db16.dsbcExtRecords || []) {
    const dedupSet = new Set();
    for (const m of r.extractedMantrasIast || []) {
      const k = normalizeVerseDedupKey(m);
      if (k) dedupSet.add(k);
    }
    db16DsbcMap.set(Number(r.bookId), {
      bookId: Number(r.bookId),
      titleIast: r.titleIast || '',
      titleZh: r.titleZh || '',
      chapterCount: Number(r.chapterCount || 1),
      dedupSet,
    });
  }

  // 6B. DharmaMitra Baseline (DB5 + DB16)
  const db5StaticIds = new Set();
  const db5LiveContinuations = new Map();
  for (const r of db5.records || []) {
    const apiId = r.dharmaMitraApiId || '';
    if (!apiId) continue;
    const isStatic = Boolean(r.rawJsonUrl && r.rawJsonUrl.includes('BuddhaNexus/segmented-sanskrit'));
    if (isStatic) {
      db5StaticIds.add(apiId);
    } else if (Number(r.totalSegments || 0) > 100) {
      const dedupSet = new Set();
      for (const seg of r.sampleSegments || []) {
        const txt = typeof seg === 'string' ? seg : seg?.text || '';
        const k = normalizeVerseDedupKey(txt);
        if (k) dedupSet.add(k);
      }
      db5LiveContinuations.set(apiId, {
        filename: apiId,
        titleIast: r.displayName || apiId,
        totalSegments: Number(r.totalSegments || 0),
        dedupSet,
      });
    } else {
      // Single-page DB5 live work (e.g. Surūpādhāraṇī) -> already complete
      db5StaticIds.add(apiId);
    }
  }

  const db16DmCompleteSet = new Set();
  const db16DmContinuations = new Map();
  for (const r of db16.dharmaMitraRecords || []) {
    const fn = r.filename;
    if (!fn) continue;
    const dedupSet = new Set();
    for (const m of r.extractedMantrasIast || []) {
      const k = normalizeVerseDedupKey(m);
      if (k) dedupSet.add(k);
    }
    // DB16 fetched page=0 at default page_size=100; works with 100 fetched segments were truncated!
    if (Number(r.totalSegmentsFetched || 0) >= 100) {
      db16DmContinuations.set(fn, {
        filename: fn,
        titleIast: r.titleIast || '',
        titleZh: r.titleZh || '',
        dedupSet,
      });
    } else {
      db16DmCompleteSet.add(fn);
    }
  }

  // 6C. GRETIL Baseline (DB16 exact 19 sa_*.txt + ALL 4 legacy .htm sources)
  const db16GretilFiles = new Set((db16.gretilTeiRecords || []).map((r) => r.fileName));

  // Build legacy .htm index: stem -> Set<dedupKey>, stem -> Set<foldedFull>,
  // and normalized/core title keys -> Set<dedupKey> & Set<foldedFull>
  const legacyByStem = new Map();
  const legacyFoldedByStem = new Map();
  const legacyByTitle = new Map();
  const legacyFoldedByTitle = new Map();

  const addLegacyVerses = (htmFile, title, verses) => {
    const cleanFile = path.basename(String(htmFile || '').toLowerCase());
    if (!cleanFile.endsWith('.htm')) return;
    const keys = [];
    const foldedList = [];
    for (const v of verses || []) {
      if (!v) continue;
      const rawV = String(v);
      const k = normalizeVerseDedupKey(rawV);
      if (k) keys.push(k);
      const fullF = foldAlphaFull(rawV);
      if (fullF && fullF.length >= 12) foldedList.push(fullF);
      // Also index pipe/slash-separated sub-clauses for multi-mantra legacy records
      if (/[|/]/.test(rawV)) {
        for (const sub of rawV.split(/[|/]+/)) {
          const sk = normalizeVerseDedupKey(sub);
          if (sk && sk.length >= 6) keys.push(sk);
          const sf = foldAlphaFull(sub);
          if (sf && sf.length >= 12) foldedList.push(sf);
        }
      }
    }
    const baseNoExt = cleanFile.replace(/\.htm$/, '');
    const strippedStem = baseNoExt
      .replace(/(?:_?[paigdjt]?u)$/, '')
      .replace(/[^a-z0-9]/g, '');
    const rawStem = baseNoExt.replace(/[^a-z0-9]/g, '');
    for (const st of new Set([baseNoExt, rawStem, strippedStem])) {
      if (!st) continue;
      if (!legacyByStem.has(st)) legacyByStem.set(st, new Set());
      const s = legacyByStem.get(st);
      for (const k of keys) s.add(k);
      if (!legacyFoldedByStem.has(st)) legacyFoldedByStem.set(st, new Set());
      const fsSet = legacyFoldedByStem.get(st);
      for (const f of foldedList) fsSet.add(f);
    }
    for (const tk of normalizeCoreTitleKeys(title)) {
      if (!tk || tk.length < 5) continue;
      if (!legacyByTitle.has(tk)) legacyByTitle.set(tk, new Set());
      const s = legacyByTitle.get(tk);
      for (const k of keys) s.add(k);
      if (!legacyFoldedByTitle.has(tk)) legacyFoldedByTitle.set(tk, new Set());
      const fsSet = legacyFoldedByTitle.get(tk);
      for (const f of foldedList) fsSet.add(f);
    }
  };

  for (const r of db3.gretilExpandedRecords || []) {
    addLegacyVerses(r.filename, r.titleSanskrit, r.extractedMantras || []);
  }
  for (const r of db3.stotra108Records || []) {
    addLegacyVerses(r.filename || 'bst-108u.htm', r.titleSanskrit, r.extractedMantras || []);
  }
  for (const r of gretilAuthJson || []) {
    addLegacyVerses(
      r.filename || r.fileName,
      r.titleSanskrit,
      [...(r.extractedMantras || []), ...(r.mantraExcerpts || [])]
    );
  }

  return {
    db3DsbcMap,
    db16DsbcMap,
    db5StaticIds,
    db5LiveContinuations,
    db16DmCompleteSet,
    db16DmContinuations,
    db16GretilFiles,
    legacyByStem,
    legacyFoldedByStem,
    legacyByTitle,
    legacyFoldedByTitle,
    addLegacyVerses,
  };
}

function enrichBaselineWithGretilTs(baseline, validators) {
  for (const r of validators.AUTHORITATIVE_GRETIL_RECORDS || []) {
    baseline.addLegacyVerses(r.file, r.titleSanskrit, r.extractedVerses || []);
  }
  for (const r of validators.ALL_GRETIL_MANTRA_RECORDS || []) {
    if (r.gretilUrl && !r.gretilUrl.includes('/buddh/')) continue;
    baseline.addLegacyVerses(r.file, r.titleSanskrit, r.mantraVerses || []);
  }
}

function normalizeAsciiTitleKey(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/^.*:\s*/, '')
    .replace(/\([^)]*\)/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/[^a-z0-9]+/g, '');
}

function normalizeCoreTitleKeys(str) {
  const full = normalizeAsciiTitleKey(str);
  if (!full) return [];
  const keys = new Set([full]);
  let core = full
    .replace(/^(?:arya|sri|mahayana|bhagavati|bhagavan)+/, '')
    .replace(/nama(?=(?:dharani|dharini|sutra|stotra|tantra|vidya|hrdaya|kalpa|mahayana))/, '')
    .replace(/hrdaydharani/g, 'hrdayadharani')
    .replace(/dharini/g, 'dharani')
    .replace(/vajravidarani/g, 'vajravidarana')
    .replace(/tattvasangraha/g, 'tattvasamgraha')
    .replace(/namasangiti/g, 'namasamgiti')
    .replace(/(?:pancaraksha|pancaraksa|mahavidyarajni|vidyarajni|mahayanasutra|alt|gilgit|frag|comm)$/, '');
  if (core.length >= 5) keys.add(core);
  // Also index without trailing dharani/sutra when core stem >= 8 chars (e.g. mahapratisara, vasudhara)
  const stemOnly = core.replace(/(?:dharani|sutra|kalpadharani|vidyadharani|vidyavidhi)$/, '');
  if (stemOnly.length >= 8) keys.add(stemOnly);
  return [...keys];
}

function decodeGretilHkFilenameToAscii(fileName) {
  let stem = String(fileName || '')
    .replace(/^sa_/i, '')
    .replace(/\.txt$/i, '');
  // Decode Harvard-Kyoto diacritic capitals to ASCII equivalents
  stem = stem
    .replace(/z/g, 's')
    .replace(/S/g, 's')
    .replace(/J/g, 'n')
    .replace(/G/g, 'n')
    .replace(/N/g, 'n')
    .replace(/T/g, 't')
    .replace(/D/g, 'd')
    .replace(/R/g, 'r')
    .replace(/M/g, 'm')
    .replace(/H/g, 'h')
    .toLowerCase();
  const full = stem.replace(/[^a-z0-9]+/g, '');
  const afterAuthor = stem.includes('-') ? stem.split('-').slice(1).join('').replace(/[^a-z0-9]+/g, '') : full;
  const allKeys = new Set([
    ...normalizeCoreTitleKeys(full),
    ...normalizeCoreTitleKeys(afterAuthor),
  ]);
  return { full, afterAuthor, allKeys: [...allKeys] };
}

/* ============================================================================
 * 7. Sub-Source 1: DSBC (ALL 486 Romanized Books + 4 Truncated Continuations)
 * ========================================================================== */

function extractCleanDsbcBodyText(html) {
  let s = String(html || '');
  if (s.includes('<!-- end of title information -->')) {
    s = s.split('<!-- end of title information -->')[1] || '';
  }
  const endMarker1 = '<div class="callout large secondary mycallout">';
  if (s.includes(endMarker1)) {
    s = s.split(endMarker1)[0] || '';
  } else if (s.includes('The rights of the materials')) {
    s = s.split('The rights of the materials')[0] || '';
  }
  // Heal DSBC broken MS-Word `<p ... style="...<br ></p>...">` BEFORE stripping tags
  s = s.replace(/<p\b[^>]*style="[^"]*(?:<br\s*\/?>|<\/p>)+[\s\S]*?">/gi, '\n');
  s = s.replace(/normal;mso-[^">]*">/gi, '\n');
  s = s.replace(/<\/?o:p>/gi, '');
  s = s
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return decodeHtmlEntities(s);
}

const DSBC_KNOWN_CONTINUATION_ZH = {
  17: '大集譬喻王經／寶幢陀羅尼經（DSBC 第2–11品補完）',
  42: '佛說大乘莊嚴寶王經（DSBC 第5–24品補完）',
  60: '金光明最勝王經（DSBC 第5–21品補完）',
  78: '大方廣菩薩藏文殊師利根本儀軌經（DSBC 第5–55品補完）',
};

async function crawlDsbcAll(baseline, validators, { useCache = true } = {}) {
  console.log('\n[M5-2 · Sub-Source 1] Crawling DSBC (ALL 486 Romanized books + truncated baseline continuations)...');
  const t0 = Date.now();

  const browseUrl = 'https://www.dsbcproject.org/canon-text/browse-by-list/1';
  const { text: browseHtml } = await fetchCachedText(browseUrl, 'dsbc/browse_1.html', {
    useCache,
    headers: DSBC_HEADERS,
    timeoutMs: 30000,
  });

  // Parse all Romanized book entries from browse-by-list/1
  const books = [];
  const seenBookIds = new Set();
  for (const rowMatch of browseHtml.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const rowHtml = rowMatch[1];
    const linkMatch = rowHtml.match(
      /<a\b[^>]*href=["']([^"']*\/canon-text\/book\/(\d+))["'][^>]*>([\s\S]*?)<\/a>/i
    );
    if (!linkMatch) continue;
    const bookId = Number(linkMatch[2]);
    if (seenBookIds.has(bookId)) continue;
    seenBookIds.add(bookId);

    const bookUrl = linkMatch[1].startsWith('http')
      ? linkMatch[1]
      : `https://www.dsbcproject.org${linkMatch[1]}`;
    const titleSkt = sanitizeMetadataString(decodeHtmlEntities(linkMatch[3].replace(/<[^>]+>/g, ' ')));

    const crumbs = [
      ...rowHtml.matchAll(
        /<a\b[^>]*href=["'][^"']*\/canon-text\/(?:category|list)\/\d+["'][^>]*>([\s\S]*?)<\/a>/gi
      ),
    ].map((m) => sanitizeMetadataString(decodeHtmlEntities(m[1].replace(/<[^>]+>/g, ' '))));
    const topCat = crumbs[1] || 'Romanized';
    const subCat = crumbs[2] || '';

    books.push({ bookId, bookUrl, titleSkt, topCat, subCat });
  }

  console.log(`  [DSBC] Parsed ${books.length} unique Romanized books from browse-by-list/1.`);

  // Fetch ALL 486 /canon-text/book/<id> TOC pages at c=8
  let tocDone = 0;
  const bookTocs = await mapConcurrent(books, 8, async (book) => {
    const { text: bookHtml } = await fetchCachedText(
      book.bookUrl,
      `dsbc/book_${book.bookId}.html`,
      { useCache, headers: DSBC_HEADERS, timeoutMs: 25000 }
    );
    tocDone++;
    if (tocDone % 100 === 0 || tocDone === books.length) {
      console.log(`  [DSBC] Book TOCs fetched: ${tocDone}/${books.length}`);
    }

    const chapterLinks = [];
    const seenCh = new Set();
    const chRe = new RegExp(
      `(?:https?:\\/\\/www\\.dsbcproject\\.org)?\\/canon-text\\/content\\/${book.bookId}\\/(\\d+)`,
      'gi'
    );
    for (const cm of bookHtml.matchAll(chRe)) {
      const chId = Number(cm[1]);
      if (seenCh.has(chId)) continue;
      seenCh.add(chId);
      chapterLinks.push({
        chId,
        url: `https://www.dsbcproject.org/canon-text/content/${book.bookId}/${chId}`,
      });
    }
    const isEmptyUpstream = chapterLinks.length === 0;
    return { ...book, chapterLinks, isEmptyUpstream };
  });

  // Classify books: empty vs complete baseline vs truncated baseline continuation vs net-new
  const emptyBookIds = [];
  const skippedCompleteBaselineIds = [];
  const targetTasks = [];
  const truncatedExpandedLabels = [];

  for (const b of bookTocs) {
    if (b.isEmptyUpstream) {
      emptyBookIds.push(b.bookId);
      continue;
    }

    const inDb3 = baseline.db3DsbcMap.get(b.bookId);
    const inDb16 = baseline.db16DsbcMap.get(b.bookId);

    if (inDb3) {
      // Check dynamically for uncrawled chapters in DB3
      const uncrawled = b.chapterLinks
        .map((ch, idx) => ({ ...ch, chNum: idx + 1 }))
        .filter((ch) => !inDb3.chapterIds.has(ch.chId));
      if (uncrawled.length > 0) {
        const rangeLabel = `DB3 ch.${uncrawled[0].chNum}-${uncrawled[uncrawled.length - 1].chNum}/${b.chapterLinks.length}`;
        truncatedExpandedLabels.push(`book/${b.bookId}: ${b.titleSkt} (${rangeLabel})`);
        targetTasks.push({
          ...b,
          chaptersToFetch: uncrawled,
          isContinuationOfBaseline: true,
          baselineDedupSet: inDb3.dedupSet,
          titleZh: DSBC_KNOWN_CONTINUATION_ZH[b.bookId],
        });
      } else {
        skippedCompleteBaselineIds.push(b.bookId);
      }
      continue;
    }

    if (inDb16) {
      // DB16 fetched chapterLinks.slice(0, 4); check dynamically for > 4 chapters!
      if (b.chapterLinks.length > 4) {
        const uncrawled = b.chapterLinks
          .slice(4)
          .map((ch, idx) => ({ ...ch, chNum: idx + 5 }));
        const rangeLabel = `DB16 ch.5-${b.chapterLinks.length}/${b.chapterLinks.length}`;
        truncatedExpandedLabels.push(`book/${b.bookId}: ${b.titleSkt} (${rangeLabel})`);
        targetTasks.push({
          ...b,
          chaptersToFetch: uncrawled,
          isContinuationOfBaseline: true,
          baselineDedupSet: inDb16.dedupSet,
          titleZh: DSBC_KNOWN_CONTINUATION_ZH[b.bookId] || (inDb16.titleZh ? `${inDb16.titleZh}（續補）` : undefined),
        });
      } else {
        skippedCompleteBaselineIds.push(b.bookId);
      }
      continue;
    }

    // Net-new DSBC book: crawl ALL chapters (0..N-1, ZERO cap!)
    targetTasks.push({
      ...b,
      chaptersToFetch: b.chapterLinks.map((ch, idx) => ({ ...ch, chNum: idx + 1 })),
      isContinuationOfBaseline: false,
      baselineDedupSet: null,
      titleZh: undefined,
    });
  }

  const totalChaptersPlanned = targetTasks.reduce((s, t) => s + t.chaptersToFetch.length, 0);
  console.log(
    `  [DSBC] Plan: ${targetTasks.length} non-empty target books (${truncatedExpandedLabels.length} truncated baseline continuations + ${targetTasks.length - truncatedExpandedLabels.length} new books), ${totalChaptersPlanned} chapter pages to crawl; skipped ${skippedCompleteBaselineIds.length} complete baseline + ${emptyBookIds.length} upstream empty books.`
  );

  // Flatten chapter fetch jobs so c=8 stays maximally utilized even on 55-ch books
  const allChapterJobs = [];
  for (let ti = 0; ti < targetTasks.length; ti++) {
    const task = targetTasks[ti];
    for (const ch of task.chaptersToFetch) {
      allChapterJobs.push({ taskIdx: ti, bookId: task.bookId, totalCh: task.chapterLinks.length, ch });
    }
  }

  let chDone = 0;
  let chErrors = 0;
  const puaAudit = new Map();
  const chapterBodiesByTask = targetTasks.map(() => []);

  await mapConcurrent(allChapterJobs, 8, async (job) => {
    try {
      const { text: chHtml } = await fetchCachedText(
        job.ch.url,
        `dsbc/content_${job.bookId}_${job.ch.chId}.html`,
        { useCache, headers: DSBC_HEADERS, timeoutMs: 25000 }
      );
      const bodyText = extractCleanDsbcBodyText(chHtml);
      // Track any PUA codepoints seen in raw DSBC body for transparent reporting
      for (const pm of bodyText.matchAll(/[\uE000-\uF8FF]/g)) {
        const cp = `U+${pm[0].codePointAt(0).toString(16).toUpperCase()}`;
        puaAudit.set(cp, (puaAudit.get(cp) || 0) + 1);
      }
      chapterBodiesByTask[job.taskIdx].push({
        chNum: job.ch.chNum,
        chId: job.ch.chId,
        ref: `ch.${job.ch.chNum}/${job.totalCh} (id:${job.ch.chId})`,
        text: bodyText,
      });
    } catch (err) {
      chErrors++;
      console.warn(`  [DSBC warn] failed book ${job.bookId} ch ${job.ch.chId}: ${err.message}`);
    }
    chDone++;
    if (chDone % 200 === 0 || chDone === allChapterJobs.length) {
      console.log(`  [DSBC] Chapter pages fetched: ${chDone}/${allChapterJobs.length} (errors: ${chErrors})`);
    }
  });

  // Extract mantras per book
  const records = [];
  const cappedWorks = [];
  const truncatedBookIds = [];
  for (const t of targetTasks) {
    if (t.isContinuationOfBaseline) truncatedBookIds.push(t.bookId);
  }
  truncatedBookIds.sort((a, b) => a - b);

  for (let ti = 0; ti < targetTasks.length; ti++) {
    const task = targetTasks[ti];
    const units = chapterBodiesByTask[ti].sort((a, b) => a.chNum - b.chNum);
    if (units.length === 0) continue;

    const isExcludedPass2 =
      /pramāṇa|pramana|nyāya|nyaya|abhidharma|vinaya|avadāna|avadana|jātaka|jataka/i.test(task.subCat) ||
      COMMENTARY_WORK_RE.test(task.titleSkt);
    const isEsotericOrStotra =
      !isExcludedPass2 &&
      (ESOTERIC_WORK_RE.test(task.subCat) || ESOTERIC_WORK_RE.test(task.titleSkt));

    const metaCollector = { hitMaxExplicit: false };
    const mantras = extractMantrasFromUnits(units, validators, {
      isEsotericOrStotra,
      isGretil: false,
      baselineDedupSet: task.baselineDedupSet,
      maxExplicit: 2000,
      maxTier2: 24,
      metaCollector,
    });
    if (metaCollector.hitMaxExplicit) {
      cappedWorks.push(`dsbc-book-${task.bookId}`);
    }

    if (mantras.length === 0) continue;

    const rec = {
      id: task.isContinuationOfBaseline
        ? `cat5-db16-dsbc-${task.bookId}-cont`
        : `cat5-db16-dsbc-${task.bookId}`,
      subSource: 'dsbc',
      sourceWorkId: `dsbc-book-${task.bookId}`,
      titleSkt: task.titleSkt || `DSBC Book #${task.bookId}`,
      ...(task.titleZh ? { titleZh: sanitizeMetadataString(task.titleZh) } : {}),
      collectionTag: sanitizeMetadataString(
        task.subCat ? `DSBC · ${task.topCat} / ${task.subCat}` : `DSBC · ${task.topCat}`
      ),
      isContinuationOfBaseline: task.isContinuationOfBaseline,
      unitsTotal: task.chapterLinks.length,
      unitsScanned: units.length,
      sourceUrl: task.chaptersToFetch[0]?.url || task.bookUrl,
      mantras,
    };
    records.push(rec);
  }

  const elapsedSec = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(
    `  [DSBC] Done in ${elapsedSec}s: ${records.length} entries (${records.reduce((s, r) => s + r.mantras.length, 0)} mantras; capped=${cappedWorks.length}). PUA seen: ${JSON.stringify(Object.fromEntries(puaAudit))}`
  );

  return {
    records,
    stats: {
      dsbcBooksTotal: books.length,
      dsbcBooksScanned: targetTasks.length,
      dsbcTruncatedBooksExpanded: truncatedExpandedLabels,
      truncatedBookIds,
      dsbcAddedEntries: records.length,
      emptyBookIds,
      skippedCompleteBaselineCount: skippedCompleteBaselineIds.length,
      chaptersFetched: chDone - chErrors,
      chapterErrors: chErrors,
      cappedWorks,
      puaAudit: Object.fromEntries(puaAudit),
    },
  };
}

/* ============================================================================
 * 8. Sub-Source 3: GRETIL TEI (ALL 345 Remaining Buddhist Works)
 * ========================================================================== */

const GRETIL_EXTRA_BUDDHIST_FILES = [
  'sa_jJAnazrImitra-vRttamAlAstuti.txt',
  'sa_azvaghoSa-buddhacarita.txt',
  'sa_azvaghoSa-buddhacarita-alt.txt',
  'sa_azvaghoSa-saundarAnanda.txt',
  'sa_azvaghoSa-saundarAnanda-edmatsunami.txt',
  'sa_dramatic-fragments-buddhist.txt',
  'sa_vidyAkara-subhASitaratnakoza.txt',
];

function extractTopLevelLiBlocks(sectionHtml) {
  const blocks = [];
  const tokenRe = /<li\b[^>]*>|<\/li>/gi;
  let depth = 0;
  let startIdx = -1;
  for (const m of sectionHtml.matchAll(tokenRe)) {
    const tag = m[0].toLowerCase();
    if (tag.startsWith('<li')) {
      if (depth === 0) startIdx = m.index;
      depth++;
    } else {
      depth--;
      if (depth === 0 && startIdx >= 0) {
        blocks.push(sectionHtml.slice(startIdx, m.index + m[0].length));
        startIdx = -1;
      }
    }
  }
  return blocks;
}

function parseGretilBuddhistPool(gretilHtml) {
  const worksByFile = new Map();

  const parseSection = (sectionHtml, collectionTag) => {
    const liBlocks = extractTopLevelLiBlocks(sectionHtml);
    for (const block of liBlocks) {
      const headPart = block.split(/<ul\b/i)[0] || block;
      const spanMatch = headPart.match(/<span\s+id=["']([^"']+)["']\s*>/i);
      const spanId = spanMatch ? spanMatch[1].trim() : '';
      const rawTitle = sanitizeMetadataString(
        decodeHtmlEntities(headPart.replace(/<[^>]+>/g, ' '))
      );

      for (const fm of block.matchAll(
        /corpustei\/transformations\/plaintext\/(sa_[^"'\s<>]+\.txt)/gi
      )) {
        const fileName = fm[1];
        if (!worksByFile.has(fileName)) {
          worksByFile.set(fileName, {
            fileName,
            spanId,
            displayTitle: rawTitle,
            collectionTag,
          });
        }
      }
    }
  };

  // Section 1: Religious Literature > Buddhist (<h4 id="RLBuddh"> or <h4>...Buddhist</h4>)
  const rlStart = gretilHtml.search(/<h4\b[^>]*id=["']RLBuddh["'][^>]*>|<h4\b[^>]*>[^<]*Buddhist<\/h4>/i);
  if (rlStart >= 0) {
    const afterRl = gretilHtml.slice(rlStart + 10);
    const nextH = afterRl.search(/<h[234]\b/i);
    const rlSection = nextH >= 0 ? gretilHtml.slice(rlStart, rlStart + 10 + nextH) : gretilHtml.slice(rlStart);
    parseSection(rlSection, 'GRETIL TEI · Buddhist Religious Literature');
  }

  // Section 2: Sastra > Philosophy > Buddhist (<h5>...Buddhist</h5>)
  const philH4 = gretilHtml.search(/<h4\b[^>]*>[^<]*Philosophy<\/h4>/i);
  if (philH4 >= 0) {
    const afterPhil = gretilHtml.slice(philH4);
    const philBuddh = afterPhil.search(/<h5\b[^>]*>[^<]*Buddhist<\/h5>/i);
    if (philBuddh >= 0) {
      const start = philH4 + philBuddh;
      const afterStart = gretilHtml.slice(start + 10);
      const nextH = afterStart.search(/<h[2345]\b/i);
      const pbSection = nextH >= 0 ? gretilHtml.slice(start, start + 10 + nextH) : gretilHtml.slice(start);
      parseSection(pbSection, 'GRETIL TEI · Buddhist Philosophy');
    }
  }

  // Section 3: 7 verified Buddhist Sanskrit works in Poetry / Drama / Chandas / Subhāṣita
  for (const extraFile of GRETIL_EXTRA_BUDDHIST_FILES) {
    if (!worksByFile.has(extraFile) && gretilHtml.includes(extraFile)) {
      worksByFile.set(extraFile, {
        fileName: extraFile,
        spanId: '',
        displayTitle: '',
        collectionTag: 'GRETIL TEI · Buddhist Poetry & Stotra',
      });
    }
  }

  return [...worksByFile.values()];
}

// Verified GRETIL TEI filename -> legacy .htm stem twin families (covers multi-recension twins & GRETIL filename typos)
const GRETIL_TEI_LEGACY_TWINS = {
  'sa_gaNapatihRdaydhAraNI.txt': ['ganphrdu'],
  'sa_mahApratisarA-paJcarakSA.txt': ['psarkdhu', 'mahpratu', 'mpratpru', 'mprsvdhu', 'mpvv_u'],
  'sa_mahApratisarAmahAvidyArAjJI.txt': ['psarkdhu', 'mahpratu', 'mpratpru', 'mprsvdhu', 'mpvv_u'],
  'sa_mahApratisarAvidyAdhAraNI.txt': ['mprsvdhu', 'psarkdhu', 'mahpratu', 'mpratpru'],
  'sa_mahApratisarAvidyAvidhi.txt': ['mpvv_u', 'psarkdhu', 'mahpratu'],
  'sa_vasudhArAdhAraNI.txt': ['vadhdhdu', 'vadhdhgu', 'vadhdhju'],
  'sa_vasudhArAdhAraNI-alt.txt': ['vadhdhdu', 'vadhdhgu', 'vadhdhju'],
  'sa_grahamAtRkAdhAraNI.txt': ['grahmdhu'],
  'sa_vajravidAraNAdhAraNI.txt': ['vjviddhu', 'vajvidhu'],
  'sa_vajravidAraNIdhAraNI.txt': ['vjviddhu', 'vajvidhu'],
  'sa_maJjuzrInAmasaMgIti.txt': ['manjn1pu', 'manjn1au', 'manjn1iu', 'manjnsau', 'manjnsiu', 'manjnspu', 'bst-108u'],
  'sa_maJjuzrInAmasaMgIti-alt.txt': ['manjn1pu', 'manjn1au', 'manjn1iu', 'manjnsau', 'manjnsiu', 'manjnspu', 'bst-108u'],
  'sa_sukhAvatIvyUhavistaramAtRkA.txt': ['bsu033_u', 'sukhvylu'],
  'sa_sukhAvatIvyUha.txt': ['bsu033_u', 'sukhvylu'],
  'sa_sukhAvatIvyUhasaMkSiptamAtRkA.txt': ['bsu033_u', 'sukhvylu'],
  'sa_smaller-sukhAvatIvyUha.txt': ['bsu033_u', 'sukhvylu'],
  'sa_amoghapAzahRdayasUtra.txt': ['bsu002_u', 'amoghapu'],
  'sa_amoghapAzahRdayasUtra-alt.txt': ['bsu002_u', 'amoghapu'],
  'sa_108-buddhist-stotras.txt': ['bst-108u'],
  'sa_buddhist-stotras.txt': ['busto1_u'],
  'sa_dhvajAgrakeyUrAdhAriNI.txt': ['dhvajkeu', 'dhvajkdu'],
  'sa_dhvajAgrakeyUrAdhAriNI-alt.txt': ['dhvajkeu', 'dhvajkdu'],
  'sa_sitAtapatrA.txt': ['bsu004_u'],
  'sa_mahAsaMnipAtaratnaketudhAraNIsUtra.txt': ['ratnakeu', 'bsu024_u'],
  'sa_mahAsaMnipAtaratnaketudhAraNIsUtra1-610-11.txt': ['ratnakeu', 'bsu024_u'],
  'sa_prajJApAramitAhRdayasUtra.txt': ['prajnhsu', 'bsu054_u'],
  'sa_prajJApAramitAhRdayasUtrasaMkSiptamAtRkA.txt': ['prajnhsu', 'bsu054_u'],
  'sa_prajJApAramitAhRdayasUtravistaramAtRkA.txt': ['prajnhsu', 'bsu054_u'],
  'sa_aparimitAyuHsUtra.txt': ['bsu003_u'],
  'sa_bhaiSajyaguruvaidUryaprabharAjasUtra.txt': ['bsu012_u'],
  'sa_hayagrIvavidyA.txt': ['bsu017_u'],
  'sa_kAraNDavyUha.txt': ['bsu019_u'],
  'sa_guNakAraNDavyUhasUtra.txt': ['bsu062_u', 'bsu019_u'],
  'sa_suvarNaprabhAsasUtra.txt': ['bsu035_u', 'sjdh_u'],
  'sa_kauzikaprajJApAramitAsUtra.txt': ['bsu055_u'],
  'sa_zrImahAdevIvyAkaraNa.txt': ['bsu007_u'],
  'sa_mArIcInAmadhAraNI.txt': ['maricdhu'],
  'sa_mekhalAdhAraNI.txt': ['mekhdh_u'],
  'sa_mahAmAyUrIvidyArAjJI.txt': ['mmayuvru'],
  'sa_mahAmantrAnusAriNI.txt': ['mahama_u'],
  'sa_mahAdaNDadhAraNIzItavatI.txt': ['madadh_u'],
  'sa_tArAsragdharAstotra.txt': ['tarasdhu', 'tarb108u'],
  'sa_sarvatathAgatatattvasaMgraha.txt': ['sarvttsu'],
  'sa_sarvadurgatiparizodhanatantra.txt': ['sdurst_u'],
  'sa_zArdUlakarNAvadAna.txt': ['divav33u'],
  'sa_saddharmalaGkAvatArasUtra.txt': ['bsu021_u'],
  'sa_lalitavistara.txt': ['bsu022_u'],
};

function findGretilLegacyTwinDedupSet(work, titleSkt, baseline) {
  const matchedKeys = new Set();
  const matchedFolded = new Set();
  let matched = false;

  const mergeStem = (stemKey) => {
    if (!stemKey) return;
    const s = baseline.legacyByStem.get(stemKey);
    if (s) {
      matched = true;
      for (const k of s) matchedKeys.add(k);
    }
    const fsSet = baseline.legacyFoldedByStem.get(stemKey);
    if (fsSet) {
      matched = true;
      for (const f of fsSet) matchedFolded.add(f);
    }
  };

  const mergeTitle = (titleKey) => {
    if (!titleKey || titleKey.length < 5) return;
    const s = baseline.legacyByTitle.get(titleKey);
    if (s) {
      matched = true;
      for (const k of s) matchedKeys.add(k);
    }
    const fsSet = baseline.legacyFoldedByTitle.get(titleKey);
    if (fsSet) {
      matched = true;
      for (const f of fsSet) matchedFolded.add(f);
    }
  };

  // Rule 1: Explicit verified multi-twin & irregular-filename mapping table
  const explicitStems = GRETIL_TEI_LEGACY_TWINS[work.fileName];
  if (explicitStems) {
    for (const st of explicitStems) {
      mergeStem(st);
      mergeStem(st.replace(/[^a-z0-9]/g, ''));
      mergeStem(st.replace(/(?:_?[paigdjt]?u)$/, '').replace(/[^a-z0-9]/g, ''));
    }
  }

  // Rule 2: Official GRETIL <span id="..."> bridge
  if (work.spanId) {
    const sid = work.spanId;
    const mSu = sid.match(/^DSBC_Su(\d+)$/i);
    const mSa = sid.match(/^DSBC_Sa(\d+)$/i);
    const mVinv = sid.match(/^Vinv(\d+)$/i);
    if (mSu) {
      mergeStem(`bsu${mSu[1].padStart(3, '0')}`);
    } else if (mSa) {
      mergeStem(`bsa${mSa[1].padStart(3, '0')}`);
    } else if (/^DSBC_Sto_1-108$/i.test(sid)) {
      mergeStem('bst108');
      mergeStem('bst-108u');
    } else if (/^BuSto1$/i.test(sid)) {
      mergeStem('busto1');
      mergeStem('busto1_u');
    } else if (mVinv) {
      mergeStem(`vinv${mVinv[1]}`);
    } else {
      const cleanSid = sid.toLowerCase().replace(/[^a-z0-9]/g, '');
      mergeStem(cleanSid);
    }
  }

  // Rule 3: Harvard-Kyoto filename + core-stripped title keys <-> ASCII-folded baseline titles
  const hk = decodeGretilHkFilenameToAscii(work.fileName);
  for (const k of hk.allKeys) mergeTitle(k);
  for (const k of normalizeCoreTitleKeys(titleSkt)) mergeTitle(k);
  for (const k of normalizeCoreTitleKeys(work.displayTitle)) mergeTitle(k);

  return {
    hasLegacyTwin: matched,
    dedupSet: matched ? matchedKeys : null,
    foldedTexts: matched ? [...matchedFolded] : null,
  };
}

async function crawlGretilTeiAll(baseline, validators, { useCache = true } = {}) {
  console.log('\n[M5-2 · Sub-Source 3] Crawling GRETIL TEI (ALL remaining Buddhist works)...');
  const t0 = Date.now();

  const gretilIndexUrl = 'https://gretil.sub.uni-goettingen.de/gretil.html';
  const { text: gretilHtml } = await fetchCachedText(gretilIndexUrl, 'gretil_tei/gretil.html', {
    useCache,
    headers: DEFAULT_HEADERS,
    timeoutMs: 30000,
  });

  const allBuddhistWorks = parseGretilBuddhistPool(gretilHtml);
  const poolCountsByCol = {};
  for (const w of allBuddhistWorks) {
    poolCountsByCol[w.collectionTag] = (poolCountsByCol[w.collectionTag] || 0) + 1;
  }
  const candidates = allBuddhistWorks.filter((w) => !baseline.db16GretilFiles.has(w.fileName));
  const skippedDb16BaselineCount = allBuddhistWorks.length - candidates.length;

  const countsByCol = {};
  for (const w of candidates) {
    countsByCol[w.collectionTag] = (countsByCol[w.collectionTag] || 0) + 1;
  }
  console.log(
    `  [GRETIL TEI] Discovered ${allBuddhistWorks.length} Buddhist TEI works; skipped ${skippedDb16BaselineCount} DB16 baseline -> ${candidates.length} remaining candidates (${JSON.stringify(countsByCol)}).`
  );

  let done = 0;
  let errors = 0;
  const missing404Files = [];
  let legacyTwinCount = 0;
  const cappedWorks = [];
  const records = [];

  const fetched = await mapConcurrent(candidates, 10, async (work) => {
    const url = `https://gretil.sub.uni-goettingen.de/gretil/corpustei/transformations/plaintext/${work.fileName}`;
    try {
      const { text: raw, status } = await fetchCachedText(url, `gretil_tei/${work.fileName}`, {
        useCache,
        headers: DEFAULT_HEADERS,
        timeoutMs: 25000,
        allow404: true,
      });
      done++;
      if (status === 404 || raw === null) {
        errors++;
        missing404Files.push(work.fileName);
        console.warn(`  [GRETIL TEI 404] upstream missing: ${work.fileName}`);
        return null;
      }
      if (done % 50 === 0 || done === candidates.length) {
        console.log(`  [GRETIL TEI] Plaintexts fetched: ${done}/${candidates.length} (404/errors: ${errors})`);
      }
      return { work, url, raw };
    } catch (err) {
      errors++;
      done++;
      console.warn(`  [GRETIL TEI warn] failed ${work.fileName}: ${err.message}`);
      return null;
    }
  });

  for (const item of fetched) {
    if (!item || !item.raw) continue;
    const { work, url, raw } = item;

    // Extract title from line 1 before `# Header`
    const firstNonEmptyLine =
      raw
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l && !l.startsWith('#')) || '';

    const rawTitle =
      firstNonEmptyLine.length >= 4 && firstNonEmptyLine.length <= 220
        ? firstNonEmptyLine
        : work.displayTitle || work.fileName.replace(/^sa_|\.txt$/g, '');
    const titleSkt = sanitizeMetadataString(rawTitle) || work.fileName.replace(/\.txt$/, '');

    // Split STRICTLY on `/(?:^|\r?\n)# Text\r?\n/` (fixing DB16's broken `\n## \n`)
    const textMatch = raw.match(/(?:^|\r?\n)#\s*Text\s*\r?\n/);
    let body = '';
    if (textMatch) {
      body = raw.slice(textMatch.index + textMatch[0].length);
    } else {
      // Fallback: strip leading `#` metadata lines
      const lines = raw.split(/\r?\n/);
      const firstBody = lines.findIndex((l, i) => i > 3 && l.trim() && !l.trim().startsWith('#'));
      body = firstBody >= 0 ? lines.slice(firstBody).join('\n') : '';
    }
    if (!body.trim()) continue;

    // Pre-filter post-`# Text` English/German editorial note lines
    const cleanBodyLines = body.split(/\r?\n/).filter((line) => {
      const t = line.trim();
      if (!t) return false;
      if (t.startsWith('#') || t.startsWith('%')) return false;
      if (BOILERPLATE_RE.test(t)) return false;
      if (/^(?:metre:|incomplete|text reconstruction|a number of five figures|chapter\s+[ivx0-9]+\.|start\s+parivarta)/i.test(t)) {
        return false;
      }
      return true;
    });

    const { hasLegacyTwin, dedupSet, foldedTexts } = findGretilLegacyTwinDedupSet(work, titleSkt, baseline);
    if (hasLegacyTwin) legacyTwinCount++;

    const isExcludedPass2 =
      work.collectionTag.includes('Philosophy') ||
      COMMENTARY_WORK_RE.test(work.fileName) ||
      COMMENTARY_WORK_RE.test(titleSkt);
    const isEsotericOrStotra =
      !isExcludedPass2 &&
      (work.collectionTag.includes('Religious Literature') ||
        work.fileName === 'sa_jJAnazrImitra-vRttamAlAstuti.txt') &&
      (ESOTERIC_WORK_RE.test(work.fileName) || ESOTERIC_WORK_RE.test(titleSkt));

    const metaCollector = { hitMaxExplicit: false };
    const mantras = extractMantrasFromUnits(
      [{ ref: 'TEI-plaintext', text: cleanBodyLines.join('\n') }],
      validators,
      {
        isEsotericOrStotra,
        isGretil: true,
        baselineDedupSet: dedupSet,
        baselineFoldedTexts: foldedTexts,
        maxExplicit: 2000,
        maxTier2: 24,
        metaCollector,
      }
    );
    if (metaCollector.hitMaxExplicit) {
      cappedWorks.push(work.fileName);
    }

    if (mantras.length === 0) continue;

    const stem = work.fileName.replace(/\.txt$/i, '').replace(/[^a-zA-Z0-9_-]/g, '_');
    records.push({
      id: hasLegacyTwin ? `cat5-db16-gretil-${stem}-cont` : `cat5-db16-gretil-${stem}`,
      subSource: 'gretil-tei',
      sourceWorkId: work.fileName,
      titleSkt,
      collectionTag: sanitizeMetadataString(work.collectionTag),
      isContinuationOfBaseline: hasLegacyTwin,
      unitsTotal: 1,
      unitsScanned: 1,
      sourceUrl: url,
      mantras,
    });
  }

  const elapsedSec = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(
    `  [GRETIL TEI] Done in ${elapsedSec}s: ${records.length} entries (${records.reduce((s, r) => s + r.mantras.length, 0)} mantras; ${legacyTwinCount} legacy .htm twins deduplicated; capped=${cappedWorks.length}).`
  );

  return {
    records,
    stats: {
      gretilTeiPoolTotal: allBuddhistWorks.length,
      poolCountsByCol,
      skippedDb16BaselineCount,
      gretilTeiCandidatesScanned: candidates.length,
      gretilTeiAddedEntries: records.length,
      gretilLegacyTwinsMatched: legacyTwinCount,
      gretilFetchErrors: errors,
      gretilMissing404Files: missing404Files,
      cappedWorks,
      countsByCol,
    },
  };
}

/* ============================================================================
 * 9. Sub-Source 2: DharmaMitra (ALL 1,192 Buddhist Works + Hybrid GH Offload)
 * ========================================================================== */

// Pass 2 eligibility: strictly actual Tantras/Dhāraṇīs/Stotras (excludes T14 iconometry, T11 philosophy, K10 sūtra dialogues, T09 Jātakas, T17 Kāvya, and commentaries!)
const DM_ESOTERIC_CATEGORIES = new Set(['K12', 'T01', 'T02']);
const DM_PASS2_EXCLUDED_CATEGORIES = new Set(['T11', 'K10', 'T09', 'T14', 'T17']);

function isDmPass2Eligible(job) {
  if (DM_PASS2_EXCLUDED_CATEGORIES.has(job.category)) return false;
  if (COMMENTARY_WORK_RE.test(job.titleSkt) || COMMENTARY_WORK_RE.test(job.cleanFilename)) return false;
  return DM_ESOTERIC_CATEGORIES.has(job.category) || ESOTERIC_WORK_RE.test(job.titleSkt);
}

const DM_KNOWN_CONTINUATION_ZH = {
  'SA_K12_Mahākālatantra-ch1-8-Stablein1976': '大黑天密續（Stablein 校勘全頁補完）',
  'SA_K12_Āgama_Amoghapāśakalparāja-ch1-7': '不空羂索神變真言經（儀軌王全頁補完）',
  'SA_T02_ilx_hh_abhayakaragupta_vajravali': '無畏作護《金剛鬘》壇城儀軌（全頁補完）',
  'SA_T02_Kuladatta_Kriyāsaṃgrahapañjikā-partial_Tanemura_2020': '種村隆元校勘《事續儀軌總集細疏》（全頁補完）',
  'SA_K12_Āgama-Jayasena_Ḍākārṇavatantra-15-Ratnapadmarāganidhi_Sugiki_2022': '杉木恒彥校勘《空行海續》第15品（全頁補完）',
  'SA_K12_Āgama_Yoginīsaṃcāratantra': '瑜伽母行續（全頁補完）',
  'SA_K12_Āgama_Vasudhārādhāraṇī-NAK-1-1076': '持世雨寶陀羅尼（尼泊爾寫本全頁補完）',
  'SA_T02_Candrakīrti_Pradīpoddyotana-Guhyasamājatantra_Chakravarti_1984': '月稱《密集續明燈論》（Chakravarti 校勘全頁補完）',
};

const DM_META_LINE_RE =
  /^\s*(?:%|Source:|Tibetan:|Chinese:|Notes?:|Title:|Editor:|Author:|Input|Date:|Edition:|Bibliography)/i;
const DM_SPECIAL_CHARS_RE = /[țȚșȘņŅ\u0F00-\u0FFF]/;

function cleanDharmaMitraSegmentText(rawSeg) {
  if (!rawSeg) return '';
  const str = String(rawSeg);
  // Fast-path for 99.9% single-line clean segments
  if (!/[\r\n\u2028\u2029]/.test(str)) {
    const t = str.trim();
    if (!t || DM_META_LINE_RE.test(t)) return '';
    if (!DM_SPECIAL_CHARS_RE.test(t)) return t;
    const tibMatches = t.match(/[\u0F00-\u0FFF]/g);
    if (tibMatches && tibMatches.length > 3) return '';
    return t
      .replace(/[\u0F00-\u0FFF]+/g, ' ')
      .replace(/ț/g, 'ṭ')
      .replace(/Ț/g, 'Ṭ')
      .replace(/ș/g, 'ṣ')
      .replace(/Ș/g, 'Ṣ')
      .replace(/ņ/g, 'ṇ')
      .replace(/Ņ/g, 'Ṇ');
  }
  const lines = str.split(/[\r\n\u2028\u2029]+/);
  const kept = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t || DM_META_LINE_RE.test(t)) continue;
    if (!DM_SPECIAL_CHARS_RE.test(t)) {
      kept.push(t);
      continue;
    }
    const tibMatches = t.match(/[\u0F00-\u0FFF]/g);
    if (tibMatches && tibMatches.length > 3) continue;
    kept.push(
      t
        .replace(/[\u0F00-\u0FFF]+/g, ' ')
        .replace(/ț/g, 'ṭ')
        .replace(/Ț/g, 'Ṭ')
        .replace(/ș/g, 'ṣ')
        .replace(/Ș/g, 'Ṣ')
        .replace(/ņ/g, 'ṇ')
        .replace(/Ņ/g, 'Ṇ')
    );
  }
  return kept.join('\n');
}

function makeUniqueDmId(cleanFilename, isContinuation, usedIds) {
  let slug = cleanFilename
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 72);
  if (!slug) slug = sha1Hex(cleanFilename).slice(0, 12);
  const suffix = isContinuation ? '-cont' : '';
  let candidate = `cat5-db16-dm-${slug}${suffix}`;
  if (usedIds.has(candidate)) {
    candidate = `cat5-db16-dm-${slug.slice(0, 64)}-${sha1Hex(cleanFilename).slice(0, 6)}${suffix}`;
  }
  usedIds.add(candidate);
  return candidate;
}

async function crawlDharmaMitraAll(baseline, getValidators, { useCache = true } = {}) {
  console.log(
    '\n[M5-2 · Sub-Source 2] Crawling DharmaMitra (ALL 1,192 Buddhist Sanskrit works paginated + GitHub offload + strict Muktabodha exclusion)...'
  );
  const t0 = Date.now();

  // 1. Fetch live menudata/?language=sa
  const menuUrl = 'https://dharmamitra.org/api-db/menudata/?language=sa';
  const { text: menuRaw } = await fetchCachedText(menuUrl, 'dharmamitra/menudata_sa.json', {
    useCache,
    headers: DEFAULT_HEADERS,
    timeoutMs: 30000,
  });
  const menuData = JSON.parse(menuRaw);

  const muktabodhaExcludedSet = new Set();
  const buddhistWorks = [];
  const seenBuddhistFilenames = new Set();

  for (const col of menuData.menudata || []) {
    const colName = col.collection || '';
    for (const cat of col.categories || []) {
      const catCode = cat.category || '';
      const catDisplay = cat.categorydisplayname || catCode;
      for (const f of cat.files || []) {
        const rawFilename = String(f.filename || '');
        if (!rawFilename) continue;

        // STRICT Muktabodha exclusion check
        const isMuktabodha =
          colName === 'Muktabodha' ||
          catCode === 'MB' ||
          rawFilename.startsWith('SA_MB_') ||
          /muktabodha/i.test(rawFilename) ||
          /muktabodha/i.test(colName);

        if (isMuktabodha) {
          muktabodhaExcludedSet.add(rawFilename);
          continue;
        }

        // Target ALL Buddhist Sanskrit works (`Buddhist_Scriptures` + `Buddhist_Non-Scriptures`)
        if (colName !== 'Buddhist_Scriptures' && colName !== 'Buddhist_Non-Scriptures') {
          continue;
        }
        if (seenBuddhistFilenames.has(rawFilename)) continue;
        seenBuddhistFilenames.add(rawFilename);

        const cleanFilename = rawFilename.replace(/\uFEFF/g, '');
        const cleanTitle = sanitizeMetadataString(f.displayName || f.textname || cleanFilename);

        buddhistWorks.push({
          rawFilename, // PRESERVES literal \uFEFF for API POST!
          cleanFilename, // BOM-stripped for emitted fields & cache keys
          collection: colName,
          category: catCode,
          categoryDisplay: sanitizeMetadataString(catDisplay),
          titleSkt: cleanTitle || cleanFilename,
        });
      }
    }
  }

  console.log(
    `  [DharmaMitra] Menu census: ${buddhistWorks.length} Buddhist Sanskrit works; strictly excluded ${muktabodhaExcludedSet.size} Muktabodha (SA_MB_*) works.`
  );

  // 2. Fetch GitHub BuddhaNexus/segmented-sanskrit tree for byte-identical static offload
  const bnTreeMap = new Map(); // lowercase stem -> exact filename in segmented_files/
  try {
    const { text: treeRaw } = await fetchCachedText(
      'https://api.github.com/repos/BuddhaNexus/segmented-sanskrit/git/trees/master?recursive=1',
      'dharmamitra/bn_tree.json',
      { useCache, headers: getGithubAuthHeaders(), timeoutMs: 30000 }
    );
    const treeJson = JSON.parse(treeRaw);
    for (const node of treeJson.tree || []) {
      const m = String(node.path || '').match(/^segmented_files\/([^/]+)\.json$/);
      if (m) {
        bnTreeMap.set(m[1].toLowerCase(), m[1]);
      }
    }
    console.log(`  [DharmaMitra] Loaded BuddhaNexus/segmented-sanskrit GitHub tree: ${bnTreeMap.size} static JSONs.`);
  } catch (err) {
    console.warn(`  [DharmaMitra warn] Could not fetch BuddhaNexus GitHub tree (${err.message}); falling back to API.`);
  }

  // 3. Classify into: skip (36 complete baseline) vs baseline continuations (8) vs net-new (1,148)
  let skippedBaselineComplete = 0;
  const ghJobs = [];
  const apiJobs = [];

  for (const w of buddhistWorks) {
    // Hard assertion: NEVER allow Muktabodha in any job
    if (w.cleanFilename.startsWith('SA_MB_') || /muktabodha/i.test(w.cleanFilename)) {
      throw new Error(`Integrity violation: Muktabodha leaked into Buddhist pool: ${w.cleanFilename}`);
    }

    const db16Cont = baseline.db16DmContinuations.get(w.cleanFilename) || baseline.db16DmContinuations.get(w.rawFilename);
    const db5Cont = baseline.db5LiveContinuations.get(w.cleanFilename) || baseline.db5LiveContinuations.get(w.rawFilename);

    if (db16Cont || db5Cont) {
      const cont = db16Cont || db5Cont;
      apiJobs.push({
        ...w,
        isContinuationOfBaseline: true,
        skipFirstSegments: 100, // baseline DB16/DB5 page: 0 covered segments 0..99
        baselineDedupSet: cont.dedupSet,
        titleZh: DM_KNOWN_CONTINUATION_ZH[w.cleanFilename] || (cont.titleZh ? `${cont.titleZh}（全頁補完）` : undefined),
      });
      continue;
    }

    if (
      baseline.db16DmCompleteSet.has(w.cleanFilename) ||
      baseline.db16DmCompleteSet.has(w.rawFilename) ||
      baseline.db5StaticIds.has(w.cleanFilename) ||
      baseline.db5StaticIds.has(w.rawFilename)
    ) {
      skippedBaselineComplete++;
      continue;
    }

    // Check if byte-identical static JSON exists in BuddhaNexus/segmented-sanskrit
    let matchedGhId = null;
    const mSa = w.cleanFilename.match(/^SA_([A-Za-z0-9]+)_(.+)$/);
    if (mSa) {
      const cand1 = `${mSa[1]}${mSa[2]}`.toLowerCase();
      const cand2 = `${mSa[1]}x${mSa[2]}`.toLowerCase();
      matchedGhId = bnTreeMap.get(cand1) || bnTreeMap.get(cand2) || null;
    }

    if (matchedGhId) {
      ghJobs.push({
        ...w,
        ghFileId: matchedGhId,
        isContinuationOfBaseline: false,
        skipFirstSegments: 0,
        baselineDedupSet: null,
      });
    } else {
      apiJobs.push({
        ...w,
        isContinuationOfBaseline: false,
        skipFirstSegments: 0,
        baselineDedupSet: null,
      });
    }
  }

  console.log(
    `  [DharmaMitra] Plan: ${apiJobs.length} live API works (including ${apiJobs.filter((j) => j.isContinuationOfBaseline).length} baseline continuations; adaptive paced 1000..2000ms, initial 1200ms) + ${ghJobs.length} GitHub static JSONs (c=16); skipped ${skippedBaselineComplete} already-complete baseline works.`
  );

  const records = [];
  const usedIds = new Set();
  const failedWorks = [];
  const cappedWorks = [];

  // 4A. Paginate & cache ALL live DharmaMitra API works FIRST (`page_size: 1000, include_matches: false`)
  // Zero-RAM streaming cache-warm: verifies/fetches pages to disk and keeps only page counts in memory!
  const dmPoster = createDharmaMitraPacedPoster(1200);
  const apiUrl = 'https://dharmamitra.org/api-db/text-view/text-parallels/';
  let apiFetchedWorks = 0;
  let totalApiPagesFetched = 0;
  const cachedApiWorkRefs = [];

  for (const job of apiJobs) {
    const fileHash = sha1Hex(job.rawFilename).slice(0, 16);
    try {
      let totalPages = 1;
      let pagesFetched = 0;

      for (let page = 0; page < totalPages; page++) {
        const res = await dmPoster.ensureCachedPage(
          apiUrl,
          {
            filename: job.rawFilename, // PRESERVES literal \uFEFF if present!
            page,
            page_size: 1000,
            include_matches: false,
          },
          `dharmamitra/api_${fileHash}_p${page}.json`,
          { useCache, timeoutMs: 45000 }
        );

        if (!res.ok) {
          failedWorks.push(`api:${job.cleanFilename} p=${page}/${totalPages} (HTTP ${res.status})`);
          break;
        }
        if (page === 0) {
          totalPages = res.totalPages;
        }
        pagesFetched++;
        totalApiPagesFetched++;
      }

      if (pagesFetched > 0) {
        cachedApiWorkRefs.push({ job, fileHash, totalPages, pagesFetched });
      }
    } catch (err) {
      failedWorks.push(`api:${job.cleanFilename} (${err.message})`);
      console.warn(`  [DM-API warn] failed ${job.cleanFilename}: ${err.message}`);
    }

    apiFetchedWorks++;
    if (apiFetchedWorks % 50 === 0 || apiFetchedWorks === apiJobs.length) {
      const pStats = dmPoster.stats();
      const elapsed = ((Date.now() - t0) / 1000).toFixed(0);
      console.log(
        `  [DM-API fetch] Works: ${apiFetchedWorks}/${apiJobs.length} | pages=${totalApiPagesFetched} | liveReqs=${pStats.liveRequestsCount} | cacheHits=${pStats.cacheHitsCount} | 429s=${pStats.retry429Count} | pace=${pStats.curIntervalMs}ms | elapsed=${elapsed}s`
      );
    }
  }

  // Now that ALL live DM API pages are cached on disk, load the real TypeScript core validators!
  const validators = await getValidators();

  // Stream-extract mantras from disk one work at a time (keeps RAM bounded)
  let apiExtractedCount = 0;
  for (const { job, fileHash, totalPages, pagesFetched } of cachedApiWorkRefs) {
    const units = [];
    let globalSegIdx = 0;
    for (let page = 0; page < pagesFetched; page++) {
      const cachePath = path.join(RAW_CACHE_ROOT, `dharmamitra/api_${fileHash}_p${page}.json`);
      let data;
      try {
        data = JSON.parse(await fs.readFile(cachePath, 'utf8'));
      } catch (err) {
        failedWorks.push(`api-cache:${job.cleanFilename} p=${page}/${pagesFetched} (${err.message})`);
        continue;
      }
      const items = Array.isArray(data?.items) ? data.items : [];
      const lines = [];
      for (const item of items) {
        const curIdx = globalSegIdx++;
        if (curIdx < job.skipFirstSegments) continue;
        let txt = '';
        if (Array.isArray(item?.segtext)) {
          txt = item.segtext.map((s) => (typeof s === 'string' ? s : s?.text || '')).join(' ');
        } else if (typeof item?.segtext === 'string') {
          txt = item.segtext;
        } else if (typeof item?.text === 'string') {
          txt = item.text;
        }
        const cleaned = cleanDharmaMitraSegmentText(txt);
        if (cleaned) lines.push(cleaned);
      }
      if (lines.length > 0) {
        units.push({ ref: `p.${page + 1}/${totalPages}`, text: lines.join('\n') });
      }
    }
    if (units.length === 0) continue;

    const isEsotericOrStotra = isDmPass2Eligible(job);
    const metaCollector = { hitMaxExplicit: false };
    const mantras = extractMantrasFromUnits(units, validators, {
      isEsotericOrStotra,
      isGretil: false,
      baselineDedupSet: job.baselineDedupSet,
      maxExplicit: 2000,
      maxTier2: 24,
      metaCollector,
    });
    if (metaCollector.hitMaxExplicit) {
      cappedWorks.push(job.cleanFilename);
    }

    if (mantras.length > 0) {
      records.push({
        id: makeUniqueDmId(job.cleanFilename, job.isContinuationOfBaseline, usedIds),
        subSource: 'dharmamitra',
        sourceWorkId: job.cleanFilename,
        titleSkt: job.titleSkt,
        ...(job.titleZh ? { titleZh: sanitizeMetadataString(job.titleZh) } : {}),
        collectionTag: sanitizeMetadataString(
          `DharmaMitra · ${job.category} (${job.categoryDisplay})`
        ),
        isContinuationOfBaseline: job.isContinuationOfBaseline,
        unitsTotal: totalPages,
        unitsScanned: pagesFetched,
        sourceUrl: `https://dharmamitra.org/text-view?filename=${encodeURIComponent(job.cleanFilename)}`,
        mantras,
      });
    }
    apiExtractedCount++;
    if (apiExtractedCount % 150 === 0 || apiExtractedCount === cachedApiWorkRefs.length) {
      console.log(`  [DM-API extract] Works extracted: ${apiExtractedCount}/${cachedApiWorkRefs.length} -> ${records.length} entries`);
    }
  }

  // 4B. Fetch & extract GitHub static JSONs at c=16
  let ghDone = 0;
  let ghErrors = 0;
  await mapConcurrent(ghJobs, 16, async (job) => {
    const rawUrl = `https://raw.githubusercontent.com/BuddhaNexus/segmented-sanskrit/master/segmented_files/${job.ghFileId}.json`;
    try {
      const { text } = await fetchCachedText(rawUrl, `dharmamitra/gh_${job.ghFileId}.json`, {
        useCache,
        headers: DEFAULT_HEADERS,
        timeoutMs: 25000,
      });
      const segObj = JSON.parse(text);
      const entries = Object.entries(segObj);
      const totalPages = Math.max(1, Math.ceil(entries.length / 1000));

      const units = [];
      for (let p = 0; p < totalPages; p++) {
        const slice = entries.slice(p * 1000, (p + 1) * 1000);
        const lines = [];
        for (const [, val] of slice) {
          const cleaned = cleanDharmaMitraSegmentText(val);
          if (cleaned) lines.push(cleaned);
        }
        if (lines.length > 0) {
          units.push({
            ref: `p.${p + 1}/${totalPages}`,
            text: lines.join('\n'),
          });
        }
      }

      const isEsotericOrStotra = isDmPass2Eligible(job);
      const metaCollector = { hitMaxExplicit: false };
      const mantras = extractMantrasFromUnits(units, validators, {
        isEsotericOrStotra,
        isGretil: false,
        baselineDedupSet: null,
        maxExplicit: 2000,
        maxTier2: 24,
        metaCollector,
      });
      if (metaCollector.hitMaxExplicit) {
        cappedWorks.push(job.cleanFilename);
      }

      if (mantras.length > 0) {
        records.push({
          id: makeUniqueDmId(job.cleanFilename, false, usedIds),
          subSource: 'dharmamitra',
          sourceWorkId: job.cleanFilename,
          titleSkt: job.titleSkt,
          collectionTag: sanitizeMetadataString(
            `DharmaMitra · ${job.category} (${job.categoryDisplay})`
          ),
          isContinuationOfBaseline: false,
          unitsTotal: totalPages,
          unitsScanned: totalPages,
          sourceUrl: `https://dharmamitra.org/text-view?filename=${encodeURIComponent(job.cleanFilename)}`,
          mantras,
        });
      }
    } catch (err) {
      ghErrors++;
      failedWorks.push(`gh:${job.cleanFilename} (${err.message})`);
      console.warn(`  [DM-GH warn] failed ${job.cleanFilename}: ${err.message}`);
    }
    ghDone++;
    if (ghDone % 100 === 0 || ghDone === ghJobs.length) {
      console.log(`  [DM-GH] Static JSONs processed: ${ghDone}/${ghJobs.length} (errors: ${ghErrors})`);
    }
  });

  const elapsedSec = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(
    `  [DharmaMitra] Done in ${elapsedSec}s: ${records.length} entries (${records.reduce((s, r) => s + r.mantras.length, 0)} mantras; excluded ${muktabodhaExcludedSet.size} Muktabodha; failed=${failedWorks.length}; capped=${cappedWorks.length}).`
  );

  return {
    records,
    stats: {
      dharmamitraBuddhistTotal: buddhistWorks.length,
      dharmamitraCandidatesScanned: ghJobs.length + apiJobs.length,
      dharmamitraExcludedMuktabodhaCount: muktabodhaExcludedSet.size,
      dharmamitraAddedEntries: records.length,
      ghOffloadedWorks: ghJobs.length,
      apiWorksScanned: apiJobs.length,
      apiPagesFetched: totalApiPagesFetched,
      skippedBaselineComplete,
      continuationsScanned: apiJobs.filter((j) => j.isContinuationOfBaseline).length,
      continuationsEmitted: records.filter((r) => r.isContinuationOfBaseline).length,
      failedWorks,
      cappedWorks,
      posterStats: dmPoster.stats(),
    },
  };
}

/* ============================================================================
 * 10. Byte-Accurate 15 MiB Auto-Splitting Lossless JSON & TS Emitter
 * ========================================================================== */

const SPLIT_THRESHOLD_BYTES = 15 * 1024 * 1024; // 15 MiB soft split threshold
const HARD_CEILING_BYTES = 18 * 1024 * 1024; // 18 MiB hard fail ceiling
const WRAPPER_OVERHEAD_BYTES = 32 * 1024; // 32 KiB headroom for meta + TS header
const MAX_RECORDS_PER_PART = 450; // keeps TS 5.6 array literal inference strictly below TS2590 union limit
const SUBSOURCE_ORDER = { dsbc: 0, dharmamitra: 1, 'gretil-tei': 2 };

function partitionRecordsByBytes(records) {
  const sorted = [...records].sort((a, b) => {
    const ao = SUBSOURCE_ORDER[a.subSource] ?? 99;
    const bo = SUBSOURCE_ORDER[b.subSource] ?? 99;
    if (ao !== bo) return ao - bo;
    return a.id.localeCompare(b.id);
  });

  const maxChunkBytes = SPLIT_THRESHOLD_BYTES - WRAPPER_OVERHEAD_BYTES;
  const parts = [];
  let current = [];
  let currentBytes = 2; // '[]'

  for (const rec of sorted) {
    const recBytes = Buffer.byteLength(JSON.stringify(rec), 'utf8') + 1;
    if (recBytes > HARD_CEILING_BYTES - WRAPPER_OVERHEAD_BYTES) {
      throw new Error(`Single DB16 record ${rec.id} exceeds 18 MiB ceiling (${recBytes} bytes)`);
    }
    if (
      current.length > 0 &&
      (currentBytes + recBytes > maxChunkBytes || current.length >= MAX_RECORDS_PER_PART)
    ) {
      parts.push(current);
      current = [];
      currentBytes = 2;
    }
    current.push(rec);
    currentBytes += recBytes;
  }

  if (current.length > 0 || parts.length === 0) {
    parts.push(current);
  }
  return parts;
}

async function emitCat5Db16Lossless(records, baseMeta, rootDir) {
  // Final duplicate ID & Muktabodha & empty-mantra integrity assertions before writing
  const idSet = new Set();
  for (const r of records) {
    if (!r.id || !r.id.startsWith('cat5-db16-')) {
      throw new Error(`Invalid record ID prefix: ${r.id}`);
    }
    if (idSet.has(r.id)) {
      throw new Error(`Duplicate record ID detected: ${r.id}`);
    }
    idSet.add(r.id);
    if (!Array.isArray(r.mantras) || r.mantras.length === 0) {
      throw new Error(`Record ${r.id} has zero mantras`);
    }
    if (
      r.sourceWorkId.startsWith('SA_MB_') ||
      /muktabodha/i.test(r.sourceWorkId) ||
      /muktabodha/i.test(r.collectionTag)
    ) {
      throw new Error(`Muktabodha exclusion violated by record ${r.id}`);
    }
  }

  const tier5JsonDir = path.join(rootDir, 'public', 'data', 'tier5');
  const generatedTsDir = path.join(rootDir, 'src', 'data', 'generated');
  await fs.mkdir(tier5JsonDir, { recursive: true });
  await fs.mkdir(generatedTsDir, { recursive: true });

  const parts = partitionRecordsByBytes(records);
  const totalParts = parts.length;

  const sourceFiles = parts.map(
    (_, idx) => `public/data/tier5/cat5_db16_sanskrit_ext_p${idx + 1}.json`
  );

  const meta = {
    ...baseMeta,
    targetDatabaseId: 'db16_sanskrit_tantra_ext',
    addedEntriesCount: parts.reduce((sum, p) => sum + p.length, 0),
    totalVersesCount: parts.reduce(
      (sum, p) => sum + p.reduce((s, r) => s + r.mantras.length, 0),
      0
    ),
    sourceFiles,
  };

  // Clean up stale higher-numbered part files owned exclusively by DB16
  for (const fname of await fs.readdir(tier5JsonDir)) {
    const m = fname.match(/^cat5_db16_sanskrit_ext_p(\d+)\.json$/);
    if (m && Number(m[1]) > totalParts) {
      await fs.unlink(path.join(tier5JsonDir, fname));
    }
  }
  for (const fname of await fs.readdir(generatedTsDir)) {
    const m = fname.match(/^category5Db16Part(\d+)\.ts$/);
    if (m && Number(m[1]) > totalParts) {
      await fs.unlink(path.join(generatedTsDir, fname));
    }
  }

  // Write JSON parts & matching TS parts
  const writtenFiles = [];
  for (let i = 0; i < totalParts; i++) {
    const partNum = i + 1;
    const partEntries = parts[i];
    const relJsonPath = sourceFiles[i];
    const absJsonPath = path.join(rootDir, relJsonPath);
    const absTsPartPath = path.join(generatedTsDir, `category5Db16Part${partNum}.ts`);

    const jsonPayload =
      JSON.stringify({
        part: partNum,
        totalParts,
        meta,
        entries: partEntries,
      }) + '\n';

    const tsPartContent = `/* eslint-disable */
// Auto-generated by scripts/lib/cat5-db16.mjs — DO NOT EDIT MANUALLY.
// Lossless TypeScript projection of ${relJsonPath} (part ${partNum}/${totalParts})

import type { Cat5Db16Record } from './category5Db16';

export const CAT5_DB16_PART_${partNum}: Cat5Db16Record[] = ${JSON.stringify(partEntries)};
`;

    await fs.writeFile(absJsonPath, jsonPayload, 'utf8');
    await fs.writeFile(absTsPartPath, tsPartContent, 'utf8');
    writtenFiles.push(absJsonPath, absTsPartPath);
  }

  // Write thin barrel `src/data/generated/category5Db16.ts`
  const partImports = parts
    .map((_, i) => `import { CAT5_DB16_PART_${i + 1} } from './category5Db16Part${i + 1}';`)
    .join('\n');
  const partList = parts.map((_, i) => `  CAT5_DB16_PART_${i + 1},`).join('\n');
  const partSpreads = parts.map((_, i) => `  ...CAT5_DB16_PART_${i + 1},`).join('\n');
  const jsonManifest = sourceFiles.map((jsonPath) => ({ jsonPath, contentKeys: ['entries'] }));

  const barrelPath = path.join(generatedTsDir, 'category5Db16.ts');
  const barrelContent = `/* eslint-disable */
// Auto-generated by scripts/lib/cat5-db16.mjs — DO NOT EDIT MANUALLY.
// Lossless barrel re-exporting all ${totalParts} DB16 Category V deep-expansion part(s).

${partImports}

export interface Cat5Db16MantraSnippet {
  iast: string;
  chapterOrPageRef?: string;
}

export interface Cat5Db16Record {
  id: string;
  subSource: 'dsbc' | 'dharmamitra' | 'gretil-tei';
  sourceWorkId: string;
  titleSkt: string;
  titleZh?: string;
  collectionTag: string;
  isContinuationOfBaseline: boolean;
  unitsTotal: number;
  unitsScanned: number;
  sourceUrl: string;
  mantras: Cat5Db16MantraSnippet[];
}

export interface Cat5Db16Meta {
  targetDatabaseId: 'db16_sanskrit_tantra_ext';
  dsbcBooksTotal: number;
  dsbcBooksScanned: number;
  dsbcTruncatedBooksExpanded: string[];
  dsbcAddedEntries: number;
  dharmamitraCandidatesScanned: number;
  dharmamitraExcludedMuktabodhaCount: number;
  dharmamitraAddedEntries: number;
  gretilTeiCandidatesScanned: number;
  gretilTeiAddedEntries: number;
  addedEntriesCount: number;
  totalVersesCount: number;
  sourceFiles: string[];
  probeDateUtc: string;
  notes: string;
}

export const CAT5_DB16_META: Cat5Db16Meta = ${JSON.stringify(meta, null, 2)};

export const CAT5_DB16_PARTS: Cat5Db16Record[][] = [
${partList}
];

export const CAT5_DB16_ENTRIES: Cat5Db16Record[] = [
${partSpreads}
];

export const CAT5_DB16_JSON_MANIFEST: Array<{ jsonPath: string; contentKeys: string[] }> = ${JSON.stringify(jsonManifest, null, 2)};
`;

  await fs.writeFile(barrelPath, barrelContent, 'utf8');
  writtenFiles.push(barrelPath);

  // Hard post-write verification: < 18 MiB ceiling & 1:1 lossless count check
  let diskEntriesTotal = 0;
  let diskMantrasTotal = 0;
  console.log('\n[cat5-db16] Emitted files:');
  for (const f of writtenFiles) {
    const st = await fs.stat(f);
    console.log(`  - ${path.relative(rootDir, f)}: ${st.size.toLocaleString()} bytes (${(st.size / (1024 * 1024)).toFixed(2)} MiB)`);
    if (st.size >= HARD_CEILING_BYTES) {
      throw new Error(`Emitted file exceeds 18 MiB ceiling: ${f} (${st.size} bytes)`);
    }
  }
  for (const relJson of sourceFiles) {
    const parsed = JSON.parse(await fs.readFile(path.join(rootDir, relJson), 'utf8'));
    diskEntriesTotal += parsed.entries.length;
    for (const r of parsed.entries) diskMantrasTotal += r.mantras.length;
  }
  if (diskEntriesTotal !== meta.addedEntriesCount || diskMantrasTotal !== meta.totalVersesCount) {
    throw new Error(
      `Lossless check failed: entries ${diskEntriesTotal}!=${meta.addedEntriesCount}, mantras ${diskMantrasTotal}!=${meta.totalVersesCount}`
    );
  }

  return meta;
}

/* ============================================================================
 * 11. Main Exported Runner (`buildCat5Db16`) & Standalone Entrypoint
 * ========================================================================== */

export async function buildCat5Db16(options = { useCache: true }) {
  const useCache = options?.useCache !== false;
  const startTime = Date.now();
  console.log(`[cat5-db16] Starting M5-2 DB16 Deep Expansion (useCache=${useCache})...`);

  // Load lightweight JSON baselines immediately (<50ms) so live DharmaMitra API fetching starts at t=0s!
  const baseline = await loadBaselineDedupState();
  let validators = null;
  const getValidators = async () => {
    if (!validators) {
      const vt0 = Date.now();
      validators = await loadCoreValidators();
      enrichBaselineWithGretilTs(baseline, validators);
      console.log(
        `[cat5-db16] Loaded real TS core engines in ${((Date.now() - vt0) / 1000).toFixed(1)}s (legacy .htm stems=${baseline.legacyByStem.size}).`
      );
    }
    return validators;
  };

  console.log(
    `[cat5-db16] Baseline dedup sets ready (DB3 DSBC=${baseline.db3DsbcMap.size}, DB16 DSBC=${baseline.db16DsbcMap.size}, DB5 DM=${baseline.db5StaticIds.size}+${baseline.db5LiveContinuations.size}cont, DB16 DM=${baseline.db16DmCompleteSet.size}+${baseline.db16DmContinuations.size}cont, DB16 GRETIL=${baseline.db16GretilFiles.size}).`
  );

  // Execute DharmaMitra FIRST (cache-warming all live API pages immediately before TS load),
  // then DSBC and GRETIL TEI. Final deterministic sort orders dsbc -> dm -> gretil.
  const dmResult = await crawlDharmaMitraAll(baseline, getValidators, { useCache });
  const loadedValidators = await getValidators();
  const dsbcResult = await crawlDsbcAll(baseline, loadedValidators, { useCache });
  const gretilResult = await crawlGretilTeiAll(baseline, loadedValidators, { useCache });

  const allRecords = [...dsbcResult.records, ...dmResult.records, ...gretilResult.records];

  const gretilPoolBreakdown = Object.entries(gretilResult.stats.poolCountsByCol || {})
    .map(([col, cnt]) => `${cnt} ${col.replace(/^GRETIL TEI · /, '')}`)
    .join(' + ');
  const allCappedWorks = [
    ...(dsbcResult.stats.cappedWorks || []),
    ...(dmResult.stats.cappedWorks || []),
    ...(gretilResult.stats.cappedWorks || []),
  ];
  const capDisclosure =
    allCappedWorks.length > 0
      ? `Per-work explicit ceiling maxExplicit=2000 reached by ${allCappedWorks.length} work(s): [${allCappedWorks.join(', ')}].`
      : `Per-work explicit ceiling maxExplicit=2000 (0 works reached ceiling).`;

  const notes = sanitizeMetadataString(
    [
      `DSBC: ${dsbcResult.stats.dsbcBooksTotal} Romanized books probed (${dsbcResult.stats.dsbcBooksScanned} non-empty target books / ${dsbcResult.stats.chaptersFetched} chapters crawled / ${dsbcResult.stats.chapterErrors} chapter errors, ${dsbcResult.stats.dsbcTruncatedBooksExpanded.length} truncated baseline books expanded [${dsbcResult.stats.truncatedBookIds.join('/')}], ${dsbcResult.stats.skippedCompleteBaselineCount} complete baseline books skipped, ${dsbcResult.stats.emptyBookIds.length} upstream empty 'No Data available.' books skipped: [${dsbcResult.stats.emptyBookIds.join(', ')}]).`,
      `DharmaMitra: ${dmResult.stats.dharmamitraBuddhistTotal} Buddhist Sanskrit works cataloged (${dmResult.stats.dharmamitraCandidatesScanned} scanned: ${dmResult.stats.ghOffloadedWorks} via BuddhaNexus/segmented-sanskrit static JSON + ${dmResult.stats.apiWorksScanned} via paginated API [${dmResult.stats.apiPagesFetched} pages @ page_size=1000], ${dmResult.stats.continuationsScanned} truncated DB16/DB5 continuations expanded -> ${dmResult.stats.continuationsEmitted} emitted, ${dmResult.stats.skippedBaselineComplete} complete baseline works skipped; ${dmResult.stats.dharmamitraExcludedMuktabodhaCount} Muktabodha SA_MB_* works strictly excluded; ${dmResult.stats.failedWorks.length} upstream errors).`,
      `GRETIL TEI: ${gretilResult.stats.gretilTeiPoolTotal} Buddhist Sanskrit TEI works cataloged (${gretilPoolBreakdown}; ${gretilResult.stats.skippedDb16BaselineCount} DB16 baseline skipped -> ${gretilResult.stats.gretilTeiCandidatesScanned} scanned, ${gretilResult.stats.gretilLegacyTwinsMatched} legacy .htm twins deduplicated via explicit twin map + <span id> + HK/core-title bridge, ${gretilResult.stats.gretilFetchErrors} upstream 404/errors${gretilResult.stats.gretilMissing404Files.length ? ` [${gretilResult.stats.gretilMissing404Files.join(', ')}]` : ''}).`,
      capDisclosure,
    ].join(' ')
  );

  const baseMeta = {
    targetDatabaseId: 'db16_sanskrit_tantra_ext',
    dsbcBooksTotal: dsbcResult.stats.dsbcBooksTotal,
    dsbcBooksScanned: dsbcResult.stats.dsbcBooksScanned,
    dsbcTruncatedBooksExpanded: dsbcResult.stats.dsbcTruncatedBooksExpanded,
    dsbcAddedEntries: dsbcResult.stats.dsbcAddedEntries,
    dharmamitraCandidatesScanned: dmResult.stats.dharmamitraCandidatesScanned,
    dharmamitraExcludedMuktabodhaCount: dmResult.stats.dharmamitraExcludedMuktabodhaCount,
    dharmamitraAddedEntries: dmResult.stats.dharmamitraAddedEntries,
    gretilTeiCandidatesScanned: gretilResult.stats.gretilTeiCandidatesScanned,
    gretilTeiAddedEntries: gretilResult.stats.gretilTeiAddedEntries,
    probeDateUtc: new Date().toISOString(),
    notes,
  };

  const finalMeta = await emitCat5Db16Lossless(allRecords, baseMeta, ROOT_DIR);
  const totalSec = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log(
    `\n[cat5-db16] Finished in ${totalSec}s: ${finalMeta.addedEntriesCount} entries, ${finalMeta.totalVersesCount} mantras across ${finalMeta.sourceFiles.length} part(s).`
  );
  return finalMeta;
}

const isDirectRun =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === __filename;

if (isDirectRun) {
  const useCache = !process.argv.includes('--no-cache');
  buildCat5Db16({ useCache })
    .then((meta) => {
      console.log('[cat5-db16] Complete:', JSON.stringify(meta, null, 2));
    })
    .catch((err) => {
      console.error('[cat5-db16] Failed:', err);
      process.exit(1);
    });
}
