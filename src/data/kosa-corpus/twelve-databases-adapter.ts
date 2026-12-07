import type { DharaniEntry, DharaniVerse, VerseFieldSources } from '../../types/kosaTypes';
import type { CbetaInterlinearToken } from '../kosa-generated/cbetaAuthRecords';
import {
  DB1_FANGSHAN_CORPUS,
  DB2_TAISHO_EXT_CORPUS,
  DB3_DSBC_GRETIL_CORPUS,
  DB4_84000_CORPUS,
  DB5_BUDDHANEXUS_CORPUS,
  DB6_SARIT_CORPUS,
} from '../generated/tier1Databases';
import {
  DB7_CUDL_HIDAS_CORPUS,
  DB8_POLYGLOTTA_CORPUS,
  DB9_RKTS_CORPUS,
  DB10_ALL_NIBS_CORPUS,
  DB11_IDP_DUNHUANG_CORPUS,
  DB12_MUKTABODHA_OCHS_CORPUS,
} from '../generated/tier23Databases';
import {
  generateVerseChinesePhonetics,
  buildWordGlossesFromIast,
} from '../../core/sanskrit/phoneticMapper';
import { translateSanskritVerse } from '../../core/sanskrit/sanskritLexicon';
import {
  devanagariToIast,
  iastToDevanagari,
  iastToSiddham,
  siddhamToIast,
} from '../../core/sanskrit/transliterator';
import {
  extractDiplomaticSanskritCandidates,
  matchIastOriginalAksharaFlags,
} from '../../core/provenance/fieldProvenance';

const NON_SANSKRIT_BOILERPLATE_RE =
  /\b(?:no\s+data\s+available|this\s+gretil\s+text|based\s+on\s+the\s+ed|bsed\s+on\s+the\s+ed|input\s+by\s+|copyright\s+and\s+terms|creative\s+commons|all\s+rights\s+reserved|this\s+text\s+has\s+been\s+prepared|text\s+converted\s+to\s+unicode|this\s+file\s+is\s+to\s+be\s+used|pagination\s+of|sutra\s+section,\s*text\s+no|www\.uwest\.edu|gretil\.sub\.uni-goettingen\.de|permanent\s+link\s+http|permlink\.php|diacritica-help|multibyte\s+sequence|^s\.n\.\s*book\s*links|source\s*:\s*hidas|tibetan\s*:\s*d\s*\d+|nak\s+accession\s+number|^cf\.\s*nbt|^ms\s*:\s*atha\s*\?|elder,\s*g\.r\.|the\s+saṃpuṭa\s+tantra\s*:\s*edition|unpublished\s+ph\.\s*d\.|this\s+mantra\s+is\s+also\s+found\s+in|bhaiṣajya\s+vastu\s+from\s+vinaya\s+vastu|dutt\s+supplies|better\s+understand|dissolved\s+from\s+here|derived\s+from\s+rudrapriya|and\s+rigveda|ist\s+auch\s+als|zitiert\s+in|bźin\s+du\s+spyod)\b|^end\s+of\s+file$|^mpvv\s*=|^##\s*=|^§\s*=/i;

const ENGLISH_PROSE_STOPWORD_RE =
  /(?<![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ])(?:the|from|and|with|your|you|this|that|into|upon|within|between|without|through|throughout|them|who|every|whatever|protect|grant|peace|pacify|illness|untimely|death|wrong|path|perils|unpleasing|mind|license|website|copyright|owners|seize|pull|bind|kill|spirits|summon|burn|blaze|move|shake|accept|flower|evildoers|noose|implore|wherever|arisen|practitioner|commands|charnel|grounds|pleasure|delights|worshiped|adorned|defeating|homage|perfect|buddhas|just|like|have|well-being|look|save|emancipate|sufferings|sentient|beings|please|enter|control|entire|remain|flow|toss|lotus|water|holder|treasury|unfold|expand|throne|purity|purify|accomplishment|remember|discord|sow|similar|rhetorical|structure|dieser|zitiert|zweite)(?![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ])/gi;

function healRuntimeConjunctSpaces(str: string): string {
  if (!str) return '';
  let s = str
    .replace(/([a-zA-Zāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣ])\s+\d+[abrv]\d+\s+([a-zA-Zāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣ])/g, '$1$2')
    .replace(/\(\d+[rvab]\d*\)\(?/gi, '')
    .replace(/([a-zA-Zāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣ])\)([a-zA-Zāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣ])/g, '$1$2')
    // Separate hyphenated word breaks cleanly (`namas- ratna` -> `namas ratna`, NEVER `namasr atna`!)
    .replace(/([a-zA-Zāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣ])-\s+([a-zA-Zāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣ])/g, '$1 $2')
    .replace(/([aāiīuūṛṝḷḹeēoō])\s+([ṃḥ])(?=\s|$|[|.,;:])/gi, '$1$2')
    .replace(/\bsaṃ\s+skṛt/gi, 'saṃskṛt')
    .replace(/\bsi\s*ṃ\s*h\s*ā\s*san/gi, 'siṃhāsan')
    .replace(/\bsam\s+ā\s+pt([aāiīḥṃ])/gi, 'samāpt$1')
    .replace(/\bdārid\s+ry\s+ābhi/gi, 'dāridryābhi')
    .replace(/\b(ga|pra|pari|praṇi)\s+(ṇamya|ṇapati|ṇapate|ṇay[aāe]|ṇidh[aāi])/gi, '$1$2')
    .replace(/\bgha\s+(ṭākār[a-zA-Zāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣ]*)/gi, 'gha$1')
    .replace(
      /(?<![\p{L}\p{M}])(bāleṃ|sudhāviṃ|binduṃ|śāṃtirnaṃ)\s+(duś|duḥ|dī)(?![\p{L}\p{M}])/giu,
      '$1$2'
    )
    .replace(
      /(?<![\p{L}\p{M}])(āryy?ā)\s+(valokiteśvar[a-zA-Zāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣ]*)/giu,
      '$1$2'
    )
    .replace(/([a-zA-Zāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣ])-i\b/g, '$1i');

  for (let pass = 0; pass < 2; pass++) {
    s = s.replace(
      /([aāiīuūṛṝḷḹeēoō])\s+((?:r[kgcjṭḍtdnpbmyvlśṣsh]|cch|ṅ[kg]|ñ[cj]|ṇ[ṭḍ]|n[td]|m[pb]|dbh|db|dg|dm|pt|kt|bd|ḥs|ṃj|ṃk|ṃg|ṃc|ṃt|ṃd|ṃp|ṃb)[a-zA-Zāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣ']*)/g,
      '$1$2'
    );
    s = s.replace(
      /(?<![\p{L}\p{M}]ṇi)([a-zA-Zāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣ][aāiīuūṛṝḷḹeēoō])\s+(ṇ(?:i|ī|āṃ|ām|aṃ|am|ena|e|aīva|aiva|o|āya|ānāṃ|ānām))(?![\p{L}\p{M}])/gu,
      '$1$2'
    );
    s = s.replace(
      /([a-zA-Zāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣ]{2,}[aāiīuūṛṝḷḹeēoō])\s+(ṇ(?:abhūt|odh|otka|āvaraṇ|ākar)[a-zA-Zāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣ']*)/gi,
      '$1$2'
    );
    s = s.replace(
      /([aāiīuūṛṝḷḹeēoō])\s+(ṣṭ(?:iṃ|im|otka|atīrthāni))(?![\p{L}\p{M}])/gu,
      '$1$2'
    );
  }
  return s;
}

export function cleanAndExpandSanskritMantraIast(rawIast: string): string {
  if (!rawIast) return '';
  if (/\bPermanent\s+link\s+http|\$\(\s*["']#|\bfunction\s*\(/i.test(rawIast)) {
    return '';
  }
  let text = healRuntimeConjunctSpaces(
    rawIast
      .replace(/[\u00AD\u200B-\u200D\uFEFF\x00-\x08\x0B\x0C\x0E-\x1F]/g, ' ')
      .replace(/[•·∙●▪◦]/g, ' ')
      .replace(/r\u0325\u0304[\u0300\u0301]?/g, 'ṝ')
      .replace(/R\u0325\u0304[\u0300\u0301]?/g, 'Ṝ')
      .replace(/r\u0325[\u0300\u0301]?/g, 'ṛ')
      .replace(/R\u0325[\u0300\u0301]?/g, 'Ṛ')
      .replace(/l\u0325[\u0300\u0301]?/g, 'ḷ')
      .replace(/[\u0300\u0301]/g, '')
      .replace(/[áà]/g, 'a')
      .replace(/[ÁÀ]/g, 'A')
      .replace(/[íì]/g, 'i')
      .replace(/[ÍÌ]/g, 'I')
      .replace(/[úù]/g, 'u')
      .replace(/[ÚÙ]/g, 'U')
      .replace(/[éèê]/g, 'e')
      .replace(/[ÉÈÊ]/g, 'E')
      .replace(/[óòô]/g, 'o')
      .replace(/[ÓÒÔ]/g, 'O')
      .replace(/â/g, 'ā')
      .replace(/Â/g, 'Ā')
      .replace(/î/g, 'ī')
      .replace(/Î/g, 'Ī')
      .replace(/û/g, 'ū')
      .replace(/Û/g, 'Ū')
      .replace(/ulläke/gi, 'ullāke')
      .replace(/[’‘ʼˈ´æ]/g, "'")
      .replace(/[ṃṁm]\u0310/gi, 'm\u0310')
      .replace(/([aāiīuūṛṝḷḹeēoō])\u0310/gi, '$1m\u0310')
      .replace(/ṁ/g, 'ṃ')
      .replace(/ġ/g, 'g')
      .replace(/ņ/g, 'ṇ')
      .replace(/ḳs/g, 'kṣ')
      .replace(/ḳ/g, 'k')
      .replace(/ạ/g, 'a')
      .replace(/[\u00B9\u00B2\u00B3\u2070-\u2079]+/g, '')
      .replace(/\bthe\s+dharmātyādi\b/gi, 'ye dharmā ityādi')
  )
    .replace(/%[^\s|]*/g, ' ')
    .replace(/\bCHAPTER(?:\s+\d+)?\b/gi, ' ')
    .replace(/\b[A-Z]{4,}(?:-[A-Z0-9]+)+\b(?:\s+[IVXLC]+\.\d+)?/g, ' ')
    .replace(/\bChapter\s+[IVXLC]+\s*::/gi, ' ')
    .replace(/\bIntro\.\s*p\.\s*[IVXLC]+\b/gi, ' ')
    .replace(/\bTibetan\s*:\s*D\s*\d+(?:=\d+)?\b/gi, ' ')
    .replace(/-{3,}\s*\(\d+\)\s*-{3,}/g, ' | ')
    .replace(/TTL<[^>]*>/g, ' ')
    .replace(/\[\s*MISSING\s+FOLIO\s*\]/gi, ' ')
    .replace(/\bFolio\s+\d+[A-Za-z]?\b/gi, ' ')
    .replace(/\bfoll?\.\s*\d+[rvRV]\d*[^|]*/gi, ' ')
    .replace(/\bend\s+of\s+[a-zA-Zāīūṛṝḷḹṅñṭḍṇśṣṃṁḥ-]+\s+folio[^|]*/gi, ' ')
    .replace(/\bThis\s+mantra\s+is\s+also\s+found\s+[A-Za-z]+\b/gi, ' ')
    .replace(/\bBrahmāṇḍaP\s*:[^|]*/g, ' ')
    .replace(/!\s*!\s*(?:DHN|KrA)[^|]*/g, ' ')
    .replace(/\([A-Z]{2,6}\s*:[^)]*\)/g, ' ')
    .replace(/\b(?:CDFGH|AFGH|BD|KrA|DHN)\s*:[^|]*/g, ' ')
    .replace(/\bvar\s+[^|]*?\blem\s+cod\b/gi, ' ')
    .replace(/\s+\bDutt\b/g, ' ')
    .replace(/\((?:chā\.u|ī\.u|īśā|kauṣī|yajuḥ\.saṃ|bṛ\.u|mu\.u|ka\.u|tai\.u|śve\.u|ai\.u|pra\.u|mā\.u)[^)|]*[)|]?/gi, ' ')
    .replace(/PrMoSū\([^)|.]*(?:\)\s*)?(?:Pāc\.\d+\.?)?/g, ' ')
    .replace(/\(\s*ŚsP\s+[IVXLC0-9-]+\s*\)/g, ' ')
    .replace(
      /(?<![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ])(?:Mns|NCit|Rm|AP|MBh|AVŚ|Vkn|KDA|HJm|Gmdh|SHT|Viv|GBM|SRS|RKP|RKK|Rgs|DbSū|RBhrs|DbhP|PS|ŚsP|Pāc|DHN)(?![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ])(?:[\s,.:()-]*(?:[0-9]+[a-fA-Fv]?|[IVXLC]+(?![a-z])))*/g,
      ' '
    )
    .replace(
      /(?<![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ])Sitā(?=\s*[,.:]?\s*[0-9])(?:[\s,.:()-]*(?:[0-9]+[a-fA-Fv]?|[IVXLC]+(?![a-z])))*/g,
      ' '
    )
    .replace(/\bpṛ0\s*\d+[a-z]*\)?\s*\|*/gi, ' ')
    .replace(/\/\/\s*pek_\d+/gi, ' ')
    .replace(/\b\d+[abrv]\d+\s*\([^)]*\)\s*:?/gi, ' ')
    .replace(/\b\d+v\d+\)\s*\(?/gi, ' ')
    .replace(/\b\d+,\d+\)\d+:/g, ' ')
    .replace(/(?:^|\s|\|)\d+[ab]?\)(?=\s|$|\|)/g, ' ')
    .replace(/\b(?:ab|cd)\d*:\d+\b/g, ' ')
    .replace(/^(?:[a-d]{1,2}\s*:\s*)+/i, '')
    .replace(/\b[Vr]\d+\b/g, ' ')
    .replace(/(?<![\p{L}\p{M}])ñ\d+(?:\.\d+)+(?![\p{L}\p{M}])/gu, ' ')
    .replace(/\bC\.\d+(?:\.\d+)*\.?/g, ' ')
    .replace(/(?:^|\s|\|)\.[0-9]+[a-z]*\b/g, ' ')
    .replace(/(?<=\s|^)\.([a-zA-Zāīūṛṝḷḹṅñṭḍṇśṣ])/g, '$1')
    .replace(/(?<=[a-zA-Zāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣ])\.(?=[a-zA-Zāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣ])/g, ' ')
    .replace(/(?<=[a-zA-Zāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣ])0\b/g, '')
    .replace(/\bvāra\s*\d+\b/gi, 'vāra')
    .replace(/(?<=[a-zA-Zāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣ])\d+(?=[a-zA-Zāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣ'\s|.,;!?()-]|$)/g, '')
    .replace(/\b\d+[.,]\d+[a-zA-Z]*\)?:?/g, ' ')
    .replace(/\b\d+[a-zA-Z]+\d*[a-zA-Z]*\b/g, ' ')
    .replace(/(?:^|(?<=[\s|—(-]))\d+(?=[āīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ]|[a-zA-Z][a-zA-Zāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣ]{2,})/g, '')
    .replace(/(?:^|\s)-\d+-(?=\s|$)/g, ' ')
    .replace(/\b\d+-\d+\b/g, ' ')
    .replace(/\b\d+-(?=\s|$)/g, ' ')
    .replace(/\s+\b(?:MS|MSS|R)\b(?=\s*(?:\||$))/g, ' ')
    .replace(/\b[IVXLC]{2,}\.(?=\s|$)/g, ' ')
    .replace(/\[\s*(?:siddham|mantra|my|insert\s+name|the\s+rest\s+is\s+lost|\?+[^\]]*)\s*\]/gi, ' ')
    .replace(/\binsert\s+(?:woman's|man's)\s+name(?:\s+in\s+genitive)?\b/gi, ' ')
    .replace(/\bexplicit\b\.?\s*$/gi, '')
    .replace(/\bcrux\b/gi, ' ')
    .replace(/\bkṣipe\s+com\b/gi, 'kṣipe')
    .replace(/\bcom\s*\.\s*/gi, ' ')
    .replace(/\\\s*addition\s+given\s+within[^|/]*\/?/gi, ' ')
    .replace(/\(\s*!\s*\)/g, ' ')
    .replace(/\(=[^)]*\)/g, ' ')
    .replace(/\{\{[^}]*\}\}/g, ' ')
    .replace(/\{[^}]*\}/g, ' ')
    .replace(/\[\[[^\]]*\]\]/g, ' ')
    .replace(/^§\s*\d+[a-z]?\b\s*/gi, '')
    .replace(/(?:^|\|\s*)(?:Final\s+)?Rubric(?:,\s*section)?\s*:\s*(?:\[[^\]]*\])?\s*/gi, ' | ')
    .replace(/\b(?:Incipit|Explicit|Colophon)(?:,\s*section)?\s*:\s*/gi, '')
    .replace(/\[\s*space\s+left\s+blank[^\]]*\]/gi, ' ')
    .replace(/¦\s*\[\s*miniature\s*\]\s*/gi, '')
    .replace(/¦\s*miniature\s*/gi, '')
    .replace(/([a-zA-Zāīūṛṝḷḹṅñṭḍṇśṣṃṁḥ])\s+\[\s*miniature\s*\]\s+([a-zA-Zāīūṛṝḷḹṅñṭḍṇśṣṃṁḥ])/gi, '$1$2')
    .replace(/\[\s*miniature\s*\]/gi, ' ')
    .replace(/\bminiature\b/gi, '')
    .replace(/¦/g, '')
    .replace(/\[\s*final\s+file\s+input\s+by[^\]]*(?:\]|$)/gi, '')
    .replace(/\((?:MS-|PR-)[A-Z0-9-]+:[^)]*\)/g, '')
    .replace(/〚[^〛]*〛/g, '')
    .replace(/@[^@]*@@/g, '')
    .replace(/@\d+[ab]\b/gi, ' ')
    .replace(/\\\s*\d+\s*\//g, ' ')
    .replace(/\\\s*([^/\\]{1,24}?)\s*\//g, ' $1 ')
    .replace(/\\[A-Za-z]+\s*\}?/g, ' ')
    .replace(/\[\s*\d+(?:bis)?[rv]\d*\s*\]/gi, '')
    .replace(/\[\s*\d+[a-zA-Z]*\s*\]/g, ' ')
    .replace(/\(\s*\d+\s*\)/g, ' ')
    .replace(/\(\s*(?:Pkdh|Mādh|Hgv|Bagchi|Dutt|Vaidya|Svalp|Trip|MDh|GBM|Vajraṭ|GRETIL|MS|fol\.?|p\.?|pp\.?)[^)]*\)/gi, ' ')
    .replace(/\b[A-Z][A-Za-z0-9]{1,10}_\d+(?:\.\d+)*\b/g, ' ')
    .replace(/\bI\s+and\s+all\s+sentient\s+beings\b/gi, ' ')
    .replace(/\bLook\s+at\s+us,\s*save\s+us,\s*and\s+emancipate\s+us\s+from\s+all\s+sufferings\s*\.\s*/gi, ' ')
    .replace(/\bMake\s+us\s+turn\s+in\s+the\s+direction\s+of\s+all\s+collections\s+of\s+merits,?\s*/gi, ' ')
    .replace(/\bAccomplish\s+all\s+my\s+aims\s+in\s+this\s+place\s*\.\s*/gi, ' ')
    .replace(/\bProtect\s+(?:me|us|myself)(?:\s+and\s+[^|.!]+)?(?:\s+from\s+[^|.!]+)?\s*[.!]?\s*/gi, ' ')
    .replace(/\bProtect\s*\.\s*/gi, ' ')
    .replace(/\b(?:May\s+whatever|Grant\s+peace|Pacify\s+every)[^|]*?(?=\||$)/gi, ' ')
    .replace(/\bThus\s*:\s*/gi, ' | ')
    .replace(/\bS\s+Subject\(s\):[\s\S]*$/i, '')
    .replace(/([hśkṭg])ṛī/gi, '$1rī')
    .replace(/ṛī/g, 'rī');

  if (/[\u0900-\u097F]/.test(text)) {
    text = text.replace(/[\u0900-\u097F\u200c\u200d]+/g, (m) => devanagariToIast(m));
  }

  text = text
    .replace(/\/\/+/g, ' | ')
    .replace(/\s*\/\s*/g, ' | ')
    .replace(/[\[\]{}$"“”<>°*+≀◎_¯˘^≈#§@=`\\≤…&]/g, ' ')
    .replace(/,,+/g, ',')
    .replace(/\s+/g, ' ')
    .trim();

  if (!text) return '';

  if (text.includes('|')) {
    const keptClauses = text
      .split(/\s*\|\s*/)
      .map((c) => c.trim())
      .filter((c) => {
        if (!c || NON_SANSKRIT_BOILERPLATE_RE.test(c)) return false;
        const hits = c.match(ENGLISH_PROSE_STOPWORD_RE) || [];
        return hits.length === 0 && /[a-zA-Zāīūṛṝḷḹṅñṭḍṇśṣṃṁḥ]{2,}/.test(c);
      });
    text = keptClauses.join(' | ');
    if (!text) return '';
  } else {
    if (NON_SANSKRIT_BOILERPLATE_RE.test(text)) return '';
    const englishStopHits = text.match(ENGLISH_PROSE_STOPWORD_RE) || [];
    if (englishStopHits.length >= 1) {
      return '';
    }
  }

  text = text.replace(
    /(^|[\s|—-])([a-zA-Zāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣm\u0310'-]{2,})\s+([23])(?=$|[\s|.,;!/])/g,
    (_m, prefix: string, word: string, countStr: string) => {
      const count = Number(countStr);
      return `${prefix}${Array(count).fill(word).join(' ')}`;
    }
  );

  text = healRuntimeConjunctSpaces(
    text
      .replace(/(?:^|\s)\d+(?=\s|$|[|.,;:])/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[|/\s.,;:()-]+|[|/\s.,;:()-]+$/g, '')
      .trim()
  );
  if (!/[a-zA-Zāīūṛṝḷḹṅñṭḍṇśṣṃṁḥ]{2,}/.test(text)) return '';
  return text;
}

function partitionStandaloneMantraGroups<T extends { iast: string }>(items: T[]): T[][] {
  if (items.length <= 1) return items.length === 1 ? [items] : [];

  const hasClosingRe = /(?:^|[\s|—-])(?:svāhā|phaṭ|hūṃ|huṃ|hoḥ)(?=$|[\s|.,;!?—-])/i;
  const startsNewMantraRe = /^(?:oṃ|om|namo|namaḥ|nama|tadyathā)(?=$|[\s|—-])/i;
  const pureHomageOpeningRe = /^(?:oṃ\s+)?(?:namo|namaḥ|nama)(?=$|[\s|—-])/i;

  const groups: T[][] = [];
  let current: T[] = [];

  for (const item of items) {
    const trimmed = item.iast.trim();
    if (!trimmed) continue;
    const words = trimmed.split(/\s+/).filter(Boolean);

    if (words.length === 1) {
      const singleWord = words[0].replace(/[|.,;!?]+$/g, '');
      if (current.length > 0) {
        const prev = current[current.length - 1];
        const prevLower = prev.iast.trim().toLowerCase();
        if (
          /^(?:svāhā|phaṭ|hūṃ|huṃ|hoḥ)$/i.test(singleWord) &&
          !prevLower.endsWith(singleWord.toLowerCase())
        ) {
          current[current.length - 1] = {
            ...prev,
            iast: `${prev.iast.trim()} ${singleWord}`,
          };
        } else {
          // Preserve single-word bījas/mantras (e.g. hrīḥ, bhrūṃ, oṃ, vaṣaṭ) instead of dropping!
          current.push(item);
        }
        continue;
      }
      current.push(item);
      continue;
    }

    if (current.length > 0) {
      const joinedCurrent = current.map((x) => x.iast).join(' | ');
      const currentWords = joinedCurrent.split(/\s+/).filter(Boolean).length;
      const currentHasClosing = hasClosingRe.test(joinedCurrent) || currentWords >= 18;
      const currentIsOnlyOpeningHomage =
        pureHomageOpeningRe.test(joinedCurrent) &&
        !/(?:^|[\s|—-])tadyathā(?=$|[\s|—-])/i.test(joinedCurrent) &&
        !/(?:^|[\s|—-])(?:svāhā|phaṭ)(?=$|[\s|.,;!?—-])/i.test(joinedCurrent) &&
        currentWords <= 25;

      if (
        currentHasClosing &&
        !currentIsOnlyOpeningHomage &&
        startsNewMantraRe.test(trimmed)
      ) {
        groups.push(current);
        current = [item];
        continue;
      }
    }

    current.push(item);
  }

  if (current.length > 0) {
    groups.push(current);
  }

  return groups;
}

function splitIastIntoVerseLines(rawIast: string, maxWordsPerLine = 12): string[] {
  const cleaned = cleanAndExpandSanskritMantraIast(rawIast);
  if (!cleaned) {
    // Strictly zero fabricated placeholder Sanskrit when no authentic IAST exists!
    return [];
  }

  const rawClauses = cleaned
    .split(/(?:\|\||\|+|\/\/)+/)
    .map((s) => cleanAndExpandSanskritMantraIast(s))
    .filter((s) => s.length >= 2 && !/^\(?\d+\)?$/.test(s));

  const expandedLines: string[] = [];
  const sourceClauses = rawClauses.length > 0 ? rawClauses : [cleaned];

  for (const clause of sourceClauses) {
    const words = clause.split(/\s+/).filter(Boolean);
    if (words.length <= Math.ceil(maxWordsPerLine * 1.5)) {
      expandedLines.push(clause);
    } else {
      for (let i = 0; i < words.length; i += maxWordsPerLine) {
        const slice = words.slice(i, i + maxWordsPerLine).join(' ');
        if (slice && /[a-zA-Zāīūṛṝḷḹṅñṭḍṇśṣṃṁḥ]/.test(slice)) {
          expandedLines.push(slice);
        }
      }
    }
  }

  if (expandedLines.length === 1) {
    const single = expandedLines[0];
    const pivotMatch = single.match(
      /^(.{8,}?)\s+(?<![\p{L}\p{M}])(tadyathā|oṃ)(?![\p{L}\p{M}])\s+(.{6,})$/iu
    );
    if (pivotMatch) {
      return [pivotMatch[1].trim(), `${pivotMatch[2]} ${pivotMatch[3]}`.trim()];
    }
    const words = single.split(/\s+/).filter(Boolean);
    if (words.length >= 5) {
      const mid = Math.ceil(words.length / 2);
      return [words.slice(0, mid).join(' '), words.slice(mid).join(' ')];
    }
  }

  return expandedLines;
}

function splitChineseIntoVerseLines(
  rawZh: string | undefined,
  targetVerseCount: number
): string[] | undefined {
  if (!rawZh) return undefined;
  const cleaned = rawZh.replace(/\s+/g, ' ').trim();
  if (!cleaned) return undefined;
  if (targetVerseCount <= 1) return [cleaned];

  const explicitParts = cleaned
    .split(/[｜|。；;]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (explicitParts.length === targetVerseCount) {
    return explicitParts;
  }

  if (explicitParts.length > targetVerseCount) {
    const grouped: string[] = [];
    for (let b = 0; b < targetVerseCount; b++) {
      const start = Math.floor((b * explicitParts.length) / targetVerseCount);
      const end = Math.floor(((b + 1) * explicitParts.length) / targetVerseCount);
      const slice = explicitParts.slice(start, Math.max(start + 1, end)).join(' ｜ ');
      if (slice) grouped.push(slice);
    }
    return grouped;
  }

  const tokens = cleaned.replace(/[｜|]/g, ' ').split(/\s+/).filter(Boolean);
  if (tokens.length >= targetVerseCount) {
    const lines: string[] = [];
    for (let b = 0; b < targetVerseCount; b++) {
      const start = Math.floor((b * tokens.length) / targetVerseCount);
      const end = Math.floor(((b + 1) * tokens.length) / targetVerseCount);
      lines.push(tokens.slice(start, Math.max(start + 1, end)).join(' '));
    }
    return lines;
  }

  if (cleaned.length >= targetVerseCount * 2) {
    const chars = Array.from(cleaned.replace(/\s+/g, ''));
    const lines: string[] = [];
    for (let b = 0; b < targetVerseCount; b++) {
      const start = Math.floor((b * chars.length) / targetVerseCount);
      const end = Math.floor(((b + 1) * chars.length) / targetVerseCount);
      lines.push(chars.slice(start, Math.max(start + 1, end)).join('').trim());
    }
    return lines;
  }

  return [cleaned];
}

function createLazyVerse(params: {
  id: string;
  index: number;
  iast: string;
  customClassicalZh?: string;
  meaningZh: string;
  meaningEn: string;
  tangNoteZh?: string;
  fieldSources?: VerseFieldSources;
  siddhamOriginal?: string;
  devanagariOriginal?: string;
  diplomaticOriginal?: string;
  originalIastTokens?: string[];
  originalSiddhamTokens?: string[];
}): DharaniVerse {
  let cachedPhonetics: { classicalTranslitZh: string; modernPhoneticZh: string } | null = null;
  let cachedWords: DharaniVerse['words'] | null = null;
  const getPhon = () => {
    if (!cachedPhonetics) {
      cachedPhonetics = generateVerseChinesePhonetics(params.iast);
    }
    return cachedPhonetics;
  };

  const resolvedFieldSources: VerseFieldSources = {
    iast: params.fieldSources?.iast ?? 'db-original',
    siddham:
      params.fieldSources?.siddham ??
      (params.siddhamOriginal ? 'db-original' : 'derived-reference'),
    devanagari:
      params.fieldSources?.devanagari ??
      (params.devanagariOriginal ? 'db-original' : 'derived-reference'),
    classicalTranslitZh:
      params.fieldSources?.classicalTranslitZh ??
      (params.customClassicalZh ? 'db-original' : 'derived-reference'),
    modernPhoneticZh: params.fieldSources?.modernPhoneticZh ?? 'derived-reference',
    ipa: 'derived-reference',
    prosody: 'derived-reference',
    meaningZh: params.fieldSources?.meaningZh ?? 'derived-reference',
    meaningEn: params.fieldSources?.meaningEn ?? 'derived-reference',
    words: params.fieldSources?.words ?? 'derived-reference',
  };

  const verse = {
    id: params.id,
    index: params.index,
    iast: params.iast,
    meaningZh: params.meaningZh,
    meaningEn: params.meaningEn,
    tangNoteZh: params.tangNoteZh,
    fieldSources: resolvedFieldSources,
    ...(params.siddhamOriginal ? { siddhamOriginal: params.siddhamOriginal } : {}),
    ...(params.devanagariOriginal ? { devanagariOriginal: params.devanagariOriginal } : {}),
    ...(params.diplomaticOriginal ? { diplomaticOriginal: params.diplomaticOriginal } : {}),
    ...(params.originalIastTokens && params.originalIastTokens.length > 0
      ? { originalIastTokens: params.originalIastTokens }
      : {}),
    ...(params.originalSiddhamTokens && params.originalSiddhamTokens.length > 0
      ? { originalSiddhamTokens: params.originalSiddhamTokens }
      : {}),
  } as DharaniVerse;

  Object.defineProperties(verse, {
    classicalTranslitZh: params.customClassicalZh
      ? {
          enumerable: true,
          configurable: true,
          writable: true,
          value: params.customClassicalZh,
        }
      : {
          enumerable: true,
          configurable: true,
          get() {
            return '';
          },
        },
    modernPhoneticZh: {
      enumerable: true,
      configurable: true,
      get() {
        return getPhon().modernPhoneticZh;
      },
    },
    words: {
      enumerable: true,
      configurable: true,
      get() {
        if (!cachedWords) {
          cachedWords = buildWordGlossesFromIast(params.iast);
        }
        return cachedWords;
      },
    },
  });

  return verse;
}

function buildStandardVerses(
  entryId: string,
  iastLines: string[],
  meaningPrefixZh: string,
  _meaningPrefixEn: string,
  tangNoteZh?: string,
  customChineseLines?: string[],
  extraOptions?: {
    fieldSources?: VerseFieldSources;
    diplomaticOriginal?: string;
    perVerseFieldSources?: VerseFieldSources[];
    perVerseSiddhamOriginal?: Array<string | undefined>;
    perVerseDevanagariOriginal?: Array<string | undefined>;
    perVerseDiplomaticOriginal?: Array<string | undefined>;
    perVerseTangNoteZh?: Array<string | undefined>;
    perVerseOriginalIastTokens?: Array<string[] | undefined>;
    perVerseOriginalSiddhamTokens?: Array<string[] | undefined>;
  }
): DharaniVerse[] {
  return iastLines.map((line, idx) => {
    const cleanLine = line.replace(/\s+/g, ' ').trim();
    const customZh = customChineseLines?.[idx]?.trim();
    const sem = translateSanskritVerse(cleanLine);
    const resolvedDiplomatic = extraOptions?.perVerseDiplomaticOriginal
      ? extraOptions.perVerseDiplomaticOriginal[idx]
      : idx === 0
        ? extraOptions?.diplomaticOriginal
        : undefined;
    return createLazyVerse({
      id: `${entryId}-v${idx + 1}`,
      index: idx + 1,
      iast: cleanLine,
      customClassicalZh: customZh,
      meaningZh: sem.meaningZh || `${meaningPrefixZh}（第 ${idx + 1} 句）`,
      meaningEn: sem.meaningEn || `${_meaningPrefixEn} (Verse ${idx + 1})`,
      tangNoteZh:
        extraOptions?.perVerseTangNoteZh?.[idx] ||
        tangNoteZh ||
        `${meaningPrefixZh}（第 ${idx + 1} 句）`,
      fieldSources: extraOptions?.perVerseFieldSources?.[idx] ?? extraOptions?.fieldSources,
      siddhamOriginal: extraOptions?.perVerseSiddhamOriginal?.[idx],
      devanagariOriginal: extraOptions?.perVerseDevanagariOriginal?.[idx],
      diplomaticOriginal: resolvedDiplomatic,
      originalIastTokens: extraOptions?.perVerseOriginalIastTokens?.[idx],
      originalSiddhamTokens: extraOptions?.perVerseOriginalSiddhamTokens?.[idx],
    });
  });
}

// ============================================================================
// DB1: CBETA《房山石经》陀罗尼专集 (F28n1071 30卷 & 辽宋密咒)
// ============================================================================
function normStrictDb1Iast(s: string): string {
  return (s || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[ṃṁm]\u0310/gi, 'ṃ')
    .replace(/([aāiīuūṛṝḷḹeēoō])\u0310/gi, '$1ṃ')
    .replace(/[ṁँ]/g, 'ṃ')
    .replace(/ē/g, 'e')
    .replace(/ō/g, 'o')
    .replace(/[^a-zāīūṛṝḷḹeoṃḥṅñṭḍṇśṣḻ]/g, '');
}

function joinStoneSiddhamPreservingWordSpaces(
  pairs: Array<{ tok: { iast?: string; siddhamUnicode?: string } }>,
  cleanVerseIast: string
): string {
  const words = cleanVerseIast
    .split(/\s+/)
    .map((w) => normStrictDb1Iast(w))
    .filter(Boolean);
  const boundaries = new Set<number>();
  let acc = 0;
  for (let wi = 0; wi < words.length - 1; wi++) {
    acc += words[wi].length;
    boundaries.add(acc);
  }
  let out = '';
  let consumed = 0;
  for (let pi = 0; pi < pairs.length; pi++) {
    const t = pairs[pi].tok;
    const sid = t.siddhamUnicode || (t.iast ? iastToSiddham(t.iast) : '');
    out += sid;
    consumed += normStrictDb1Iast(t.iast || '').length;
    if (pi < pairs.length - 1 && boundaries.has(consumed)) {
      out += ' ';
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

function formatStoneTtItem(
  t: { iast?: string; siddhamUnicode?: string; textZh: string },
  isVariant = false
): string {
  const sid = t.siddhamUnicode || (t.iast ? iastToSiddham(t.iast) : '');
  const zhPart = isVariant ? `${t.textZh}·原刻异文` : t.textZh;
  return `${sid}(${t.iast || ''}=${zhPart})`;
}

const DB1_SIDDHAM_AKSHARA_RE =
  /[\u{11580}-\u{115AE}\u{115D8}-\u{115DB}]\u{115C0}?(?:\u{115BF}[\u{1158E}-\u{115AE}\u{115D8}-\u{115DB}]\u{115C0}?)*(?:\u{115BF}(?![\u{1158E}-\u{115AE}\u{115D8}-\u{115DB}]))?[\u{115AF}-\u{115BE}\u{115C0}\u{115DC}-\u{115DD}]*(?:[\u{1158E}-\u{115AE}]\u{115C0}?\u{115BF}(?![\u{1158E}-\u{115AE}\u{115D8}-\u{115DB}]))*/gu;

const DB1_STONE_ALT_GLYPH_RE = /[\u{115BC}\u{115D8}-\u{115DD}]/u;

function computeTokenZhRelHints(
  pairs: Array<{ tok: { textZh?: string } }>,
  verseZhLine: string
): Array<number | undefined> {
  const zhChars = Array.from((verseZhLine || '').replace(/\s+/g, ''));
  if (zhChars.length < 4 || pairs.length === 0) {
    return pairs.map(() => undefined);
  }
  const cleanZh = zhChars.join('');
  return pairs.map(({ tok }) => {
    const raw = (tok.textZh || '').replace(/\s+/g, '');
    if (!raw) return undefined;
    const first = cleanZh.indexOf(raw);
    if (first < 0) return undefined;
    const last = cleanZh.lastIndexOf(raw);
    if (first !== last) return undefined;
    const prefixLen = Array.from(cleanZh.slice(0, first)).length;
    const tokLen = Array.from(raw).length;
    const denom = Math.max(1, zhChars.length - tokLen);
    return prefixLen / denom;
  });
}

function spliceStoneSiddhamGlyphs(
  cleanVerseIast: string,
  pairs: Array<{ tok: { iast?: string; siddhamUnicode?: string } }>,
  matchedAksharaByToken: Map<number, number>,
  expectedAksharaCount: number
): string {
  const derivedSid = iastToSiddham(cleanVerseIast);
  if (matchedAksharaByToken.size === 0) return derivedSid;

  const sidMatches = [...derivedSid.matchAll(DB1_SIDDHAM_AKSHARA_RE)];
  if (sidMatches.length !== expectedAksharaCount) return derivedSid;

  const replacements = new Map<number, string>();
  for (const [tIdx, akIdx] of matchedAksharaByToken.entries()) {
    const stoneSid = pairs[tIdx]?.tok.siddhamUnicode;
    if (!stoneSid || !DB1_STONE_ALT_GLYPH_RE.test(stoneSid)) continue;
    if (akIdx < 0 || akIdx >= sidMatches.length) continue;
    const stoneMatches = [...stoneSid.matchAll(DB1_SIDDHAM_AKSHARA_RE)];
    if (stoneMatches.length !== 1 || stoneMatches[0][0] !== stoneSid) continue;
    const targetText = sidMatches[akIdx][0];
    if (normStrictDb1Iast(siddhamToIast(stoneSid)) === normStrictDb1Iast(siddhamToIast(targetText))) {
      replacements.set(akIdx, stoneSid);
    }
  }

  if (replacements.size === 0) return derivedSid;

  let out = '';
  let cursor = 0;
  for (let i = 0; i < sidMatches.length; i++) {
    const m = sidMatches[i];
    const start = m.index ?? 0;
    const end = start + m[0].length;
    out += derivedSid.slice(cursor, start);
    out += replacements.get(i) ?? m[0];
    cursor = end;
  }
  out += derivedSid.slice(cursor);
  return out;
}

const DB1_ENTRIES: DharaniEntry[] = DB1_FANGSHAN_CORPUS.records.map((rec): DharaniEntry => {
  const tokenIastJoined = rec.tokens
    .filter((t) => t.iast)
    .map((t) => t.iast)
    .join(' ');
  const iastText =
    rec.reconstructedIast && rec.reconstructedIast.trim().length >= 2
      ? rec.reconstructedIast
      : tokenIastJoined;

  const rawAlignedIastClauses = (rec.reconstructedIast || '')
    .split('|')
    .map((s) =>
      s
        .replace(/[ṃṁm]\u0310/gi, 'm\u0310')
        .replace(/([aāiīuūṛṝḷḹeēoō])\u0310/gi, '$1m\u0310')
        .replace(/ṁ/g, 'ṃ')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .filter(Boolean);
  const rawAlignedZhClauses = (rec.plainChineseText || '')
    .split(/[｜|]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const hasExactClauseAlignment =
    rawAlignedIastClauses.length > 0 &&
    rawAlignedIastClauses.length === rawAlignedZhClauses.length &&
    (!rec.clauseOrigins ||
      rec.clauseOrigins.length === 0 ||
      rawAlignedIastClauses.length === rec.clauseOrigins.length);

  const iastLines = hasExactClauseAlignment
    ? rawAlignedIastClauses
    : splitIastIntoVerseLines(iastText, 12);
  const zhLines = hasExactClauseAlignment
    ? rawAlignedZhClauses
    : splitChineseIntoVerseLines(rec.plainChineseText, iastLines.length);

  const cbTtTokens = rec.tokens.filter(
    (t) => t.tokenType === 'cb_tt' && Boolean(t.iast || t.siddhamUnicode || t.siddhamRef)
  );

  const cbetaTokens: CbetaInterlinearToken[] = cbTtTokens.map((t) => ({
    sdRefs: (t.siddhamRef || '').split('+').filter(Boolean),
    siddham: t.siddhamUnicode || (t.iast ? iastToSiddham(t.iast) : ''),
    iast: t.iast || '',
    zh: t.textZh,
    tangPronunciationNote: t.phoneticTags?.join('、') || '',
    tangMeaningGloss: `房山石经 ${rec.workId} 卷${rec.juan} 梵汉逐字对音`,
  }));

  const rawClauseOrigins: Array<'db-original' | 'mixed' | 'derived-reference'> =
    rec.clauseOrigins && rec.clauseOrigins.length > 0
      ? rec.clauseOrigins
      : [rec.ttCount > 0 && cbTtTokens.length > 0 ? 'mixed' : 'derived-reference'];

  const C = rawClauseOrigins.length;
  const V = iastLines.length;
  const baseFangshanNote = `房山石经夹注：二合 ${rec.phoneticTagCounts.erHe} · 三合 ${rec.phoneticTagCounts.sanHe} · 引 ${rec.phoneticTagCounts.yin} · 弹舌 ${rec.phoneticTagCounts.tanShe}`;

  const perVerseFieldSources: VerseFieldSources[] = [];
  const perVerseSiddhamOriginal: Array<string | undefined> = [];
  const perVerseTangNoteZh: Array<string | undefined> = [];
  const perVerseOriginalIastTokens: Array<string[] | undefined> = [];
  const perVerseOriginalSiddhamTokens: Array<string[] | undefined> = [];

  const claimedTtIndices = new Set<number>();

  for (let vIdx = 0; vIdx < V; vIdx++) {
    const cStart = C === V ? vIdx : Math.floor((vIdx * C) / V);
    const cEnd =
      C === V
        ? vIdx + 1
        : C > V
          ? Math.max(cStart + 1, Math.floor(((vIdx + 1) * C) / V))
          : cStart + 1;

    const sliceOrigins = rawClauseOrigins.slice(cStart, cEnd);
    const rawVerseOrigin: 'db-original' | 'mixed' | 'derived-reference' =
      sliceOrigins.length > 0 && sliceOrigins.every((o) => o === 'db-original')
        ? 'db-original'
        : sliceOrigins.some((o) => o === 'db-original' || o === 'mixed')
          ? 'mixed'
          : 'derived-reference';

    const cleanVerseIast = iastLines[vIdx].replace(/\s+/g, ' ').trim();
    const verseZhLine = zhLines?.[vIdx] || '';

    let candidatePairs: Array<{ idx: number; tok: (typeof cbTtTokens)[number] }> = [];
    for (let ti = 0; ti < cbTtTokens.length; ti++) {
      const t = cbTtTokens[ti];
      const inSlice =
        typeof t.clauseIndex === 'number'
          ? t.clauseIndex >= cStart && t.clauseIndex < cEnd
          : C === 1;
      if (!inSlice) continue;
      if (C < V) {
        if (claimedTtIndices.has(ti)) continue;
        if (t.textZh && verseZhLine && !verseZhLine.includes(t.textZh) && zhLines?.some((z) => z.includes(t.textZh))) {
          continue;
        }
      }
      candidatePairs.push({ idx: ti, tok: t });
    }

    const normVerseStrict = normStrictDb1Iast(cleanVerseIast);
    const normStoneStrict = normStrictDb1Iast(
      candidatePairs.map((p) => p.tok.iast || '').join('')
    );
    const hasExactFullStoneMatch =
      candidatePairs.length > 0 && normStoneStrict.length > 0 && normStoneStrict === normVerseStrict;

    let verseOrigin: 'db-original' | 'mixed' | 'derived-reference' = rawVerseOrigin;
    let verifiedPairs: Array<{ idx: number; tok: (typeof cbTtTokens)[number] }> = candidatePairs;
    let matchedIdxSet = new Set<number>(candidatePairs.map((_, i) => i));
    let partialMatchedIdxSet = new Set<number>();
    let stoneOriginalOverride: string | undefined;

    if (rawVerseOrigin === 'db-original') {
      if (hasExactFullStoneMatch) {
        // Verbatim match: preserve REAL CBETA XML stone Unicode (including alt vowels 𑗜/𑗝 & candrabindu 𑖼)
        const realStone = joinStoneSiddhamPreservingWordSpaces(candidatePairs, cleanVerseIast);
        stoneOriginalOverride = realStone || iastToSiddham(cleanVerseIast);
        verseOrigin = 'db-original';
      } else if (candidatePairs.length > 0) {
        // Stone <cb:tt> differs from philologically emended/normalized `cleanVerseIast`
        // (e.g. `lakṣma -> lakṣmī`, `svaha -> svāhā`, `rhabhyaḥ -> arhadbhyaḥ`).
        // NEVER stamp `● 原典原载` on an emended glyph! Match only verbatim-unchanged stone tokens.
        const strictMatchedCandidateIndices: number[] = [];
        let cursor = 0;
        for (let ci = 0; ci < candidatePairs.length; ci++) {
          const tokNorm = normStrictDb1Iast(candidatePairs[ci].tok.iast || '');
          if (!tokNorm) continue;
          const pos = normVerseStrict.indexOf(tokNorm, cursor);
          if (pos >= 0) {
            strictMatchedCandidateIndices.push(ci);
            cursor = pos + tokNorm.length;
          }
        }
        if (strictMatchedCandidateIndices.length > 0) {
          const strictPairs = strictMatchedCandidateIndices.map((ci) => candidatePairs[ci]);
          const strictTokens = strictPairs.map((p) => p.tok.iast || '');
          const strictHints = computeTokenZhRelHints(strictPairs, verseZhLine);
          const strictMatchRes = matchIastOriginalAksharaFlags(cleanVerseIast, strictTokens, {
            strictVerbatim: true,
            tokenRelHints: strictHints,
          });
          const allFlagged =
            strictMatchRes.aksharaFlags.length > 0 && strictMatchRes.aksharaFlags.every(Boolean);
          if (strictMatchRes.matchedTokenIndices.length > 0 && !allFlagged) {
            const matchedOriginalCis = strictMatchRes.matchedTokenIndices.map(
              (mi) => strictMatchedCandidateIndices[mi]
            );
            matchedIdxSet = new Set(matchedOriginalCis);
            verifiedPairs = matchedOriginalCis.map((ci) => candidatePairs[ci]);
            verseOrigin = 'mixed';
            stoneOriginalOverride = spliceStoneSiddhamGlyphs(
              cleanVerseIast,
              strictPairs,
              strictMatchRes.matchedAksharaByToken,
              strictMatchRes.aksharaFlags.length
            );
          } else {
            matchedIdxSet = new Set();
            verifiedPairs = [];
            verseOrigin = 'derived-reference';
          }
        } else {
          matchedIdxSet = new Set();
          verifiedPairs = [];
          verseOrigin = 'derived-reference';
        }
      } else {
        matchedIdxSet = new Set();
        verifiedPairs = [];
        verseOrigin = 'derived-reference';
      }
    } else if (rawVerseOrigin === 'mixed') {
      const candidateHints = computeTokenZhRelHints(candidatePairs, verseZhLine);
      let matchRes = matchIastOriginalAksharaFlags(
        cleanVerseIast,
        candidatePairs.map((p) => p.tok.iast || ''),
        { strictVerbatim: true, tokenRelHints: candidateHints }
      );

      if (matchRes.matchedTokenIndices.length === 0 && C !== V) {
        const winStart = Math.max(0, cStart - 8);
        const winEnd = Math.min(C, cEnd + 8);
        const windowPairs: Array<{ idx: number; tok: (typeof cbTtTokens)[number] }> = [];
        for (let ti = 0; ti < cbTtTokens.length; ti++) {
          if (claimedTtIndices.has(ti)) continue;
          const t = cbTtTokens[ti];
          if (typeof t.clauseIndex === 'number' && t.clauseIndex >= winStart && t.clauseIndex < winEnd) {
            windowPairs.push({ idx: ti, tok: t });
          }
        }
        if (windowPairs.length > 0) {
          const winHints = computeTokenZhRelHints(windowPairs, verseZhLine);
          const winRes = matchIastOriginalAksharaFlags(
            cleanVerseIast,
            windowPairs.map((p) => p.tok.iast || ''),
            { strictVerbatim: true, tokenRelHints: winHints }
          );
          if (winRes.matchedTokenIndices.length > 0) {
            candidatePairs = windowPairs;
            matchRes = winRes;
          }
        }
      }

      if (matchRes.matchedTokenIndices.length > 0) {
        matchedIdxSet = new Set(matchRes.matchedTokenIndices);
        verifiedPairs = matchRes.matchedTokenIndices.map((mi) => candidatePairs[mi]);
        for (const vp of verifiedPairs) {
          claimedTtIndices.add(vp.idx);
        }
        const allAksharasFlagged =
          matchRes.aksharaFlags.length > 0 && matchRes.aksharaFlags.every(Boolean);
        // Only upgrade `mixed -> db-original` when ALL candidate tokens matched AND verbatim stone IAST
        // equals the full verse IAST (never falsely upgrade partial 1-char codas like `phaṭ`/`traṭ` or emended vowels!)
        if (allAksharasFlagged) {
          const matchedStoneStrict = normStrictDb1Iast(
            verifiedPairs.map((p) => p.tok.iast || '').join('')
          );
          if (
            matchRes.matchedTokenIndices.length === candidatePairs.length &&
            matchedStoneStrict === normVerseStrict
          ) {
            verseOrigin = 'db-original';
            stoneOriginalOverride =
              joinStoneSiddhamPreservingWordSpaces(verifiedPairs, cleanVerseIast) ||
              iastToSiddham(cleanVerseIast);
          } else {
            // Single-akṣara partial-coda witness (e.g. `吒=ṭ` on `phaṭ`/`traṭ`): cannot split 1 akṣara
            // into red+blue and must NEVER falsely badge `癹=pha` as db-original -> honest derived-reference
            // with full stone witness preserved in `tangNoteZh` & `originalSiddhamTokens`.
            partialMatchedIdxSet = new Set(matchRes.matchedTokenIndices);
            verseOrigin = 'derived-reference';
            verifiedPairs = [];
          }
        } else {
          verseOrigin = 'mixed';
          stoneOriginalOverride = spliceStoneSiddhamGlyphs(
            cleanVerseIast,
            candidatePairs,
            matchRes.matchedAksharaByToken,
            matchRes.aksharaFlags.length
          );
        }
      } else {
        matchedIdxSet = new Set();
        verifiedPairs = [];
        verseOrigin = 'derived-reference';
      }
    }

    perVerseFieldSources.push({
      // Fangshan stone inscriptions physically carve Siddhaṃ glyphs (<cb:tt> #SD-*) + Tang Chinese,
      // never Latin letters; IAST is CBETA XML <charDecl> #SD-* table Romanization or phonetic reconstruction.
      iast: 'derived-reference',
      siddham: verseOrigin,
      classicalTranslitZh: 'db-original',
    });

    if (verseOrigin === 'db-original' || verseOrigin === 'mixed') {
      perVerseSiddhamOriginal.push(stoneOriginalOverride || iastToSiddham(cleanVerseIast));
    } else {
      perVerseSiddhamOriginal.push(undefined);
    }

    // Structured verbatim stone Siddhaṃ tokens (NEVER hide unmatched clause variants when C === V)
    const displayPairs = C === V && candidatePairs.length > 0 ? candidatePairs : verifiedPairs;
    const rawSidList = displayPairs
      .map(({ tok: t }) => t.siddhamUnicode || (t.iast ? iastToSiddham(t.iast) : ''))
      .filter(Boolean);
    perVerseOriginalSiddhamTokens.push(rawSidList.length > 0 ? rawSidList : undefined);

    if (verseOrigin === 'mixed' && verifiedPairs.length > 0) {
      perVerseOriginalIastTokens.push(
        verifiedPairs.map((p) => p.tok.iast || '').filter(Boolean)
      );
      const ttSummary = displayPairs
        .map(({ tok: t }, idx) =>
          formatStoneTtItem(t, C === V ? !matchedIdxSet.has(idx) : false)
        )
        .join(' · ');
      perVerseTangNoteZh.push(`石经原刻悉昙对音：${ttSummary} ｜ ${baseFangshanNote}`);
    } else if (verseOrigin === 'db-original' && candidatePairs.length > 0) {
      perVerseOriginalIastTokens.push(undefined);
      perVerseTangNoteZh.push(
        `石经全句原刻悉昙梵汉双行对音 (${candidatePairs.length} 组梵汉对音) ｜ ${baseFangshanNote}`
      );
    } else if (C === V && candidatePairs.length > 0) {
      // Unmatched/emended stone <cb:tt> variants (e.g. `吻=u/娑=tsa/曩=da`, `尒=je`, `底唎=tṛ`, `鄔=ba`):
      // transparently mark `·原刻异文` on non-verbatim errata (while keeping genuine partial-coda witnesses like `吒=ṭ` unmarked).
      perVerseOriginalIastTokens.push(undefined);
      const ttSummary = candidatePairs
        .map(({ tok: t }, idx) => formatStoneTtItem(t, !partialMatchedIdxSet.has(idx)))
        .join(' · ');
      perVerseTangNoteZh.push(`石经原刻悉昙对音（原刻参照）：${ttSummary} ｜ ${baseFangshanNote}`);
    } else {
      perVerseOriginalIastTokens.push(undefined);
      perVerseTangNoteZh.push(baseFangshanNote);
    }
  }

  return {
    id: `db1-fangshan-${rec.id}`,
    titleZh: `【DB1·房山石经】${rec.dharaniTitle}`,
    titleSanskritIast: `Fangshan ${rec.workId} (Juan ${rec.juan}): ${rec.dharaniTitle}`,
    titleEnglish: `Fangshan Stone Canon Dhāraṇī (${rec.workId} Roll ${rec.juan} · ${rec.xmlId})`,
    categoryId: 'global-12db-canon',
    taishoNo: `${rec.workId} · 卷${rec.juan} (${rec.lbStart})`,
    translatorZh: rec.compilerOrTranslator,
    sutraSourceZh: `CBETA《房山石经》${rec.workTitle} (${rec.workId} 卷${rec.juan})`,
    deityZh: '房山云居寺石经唐辽密藏本尊',
    bijaIast: 'bhrūṃ',
    meritsAndSummaryZh: `源自全球第 1 大数据库「CBETA《房山石经》陀罗尼专集」《${rec.workTitle}》（${rec.compilerOrTranslator}，卷 ${rec.juan}，行号 ${rec.lbStart}）。本条含 ${rec.ttCount} 组梵汉逐字对音与 ${rec.sdGlyphCount} 枚悉昙外字；原典声韵夹注统计：二合 ${rec.phoneticTagCounts.erHe} 处、三合 ${rec.phoneticTagCounts.sanHe} 处、引声 ${rec.phoneticTagCounts.yin} 处、弹舌 ${rec.phoneticTagCounts.tanShe} 处。`,
    recitationTipsZh: `原典古汉语音译：「${rec.plainChineseText}」。上方已按原卷逐句标注石刻悉昙梵字原载状态，并补全完整六体对照与声韵音法。`,
    provenance: {
      sourceType: 'GLOBAL-12DB',
      databaseId: 'db1_fangshan',
      databaseBadgeZh: `DB1 · 房山石经 ${rec.workId}`,
      cbetaId: rec.workId,
      cbetaRawXmlUrl: rec.sourceUrl,
      cbetaOnlineUrl: `https://cbetaonline.dila.edu.tw/zh/${rec.workId}`,
      editionCitation: `CBETA XML-P5 ${rec.workId} (${rec.workTitle}, Roll ${rec.juan}, xml:id=${rec.xmlId})`,
      manuscriptNotesZh: `房山云居寺石经${rec.compilerOrTranslator}《${rec.workTitle}》(${rec.workId}) 第 ${rec.juan} 卷原典对音数据。`,
      rawSnippet: rec.plainChineseText,
      cbetaInterlinearTokens: cbetaTokens.length > 0 ? cbetaTokens : undefined,
    },
    verses: buildStandardVerses(
      `db1-fangshan-${rec.id}`,
      iastLines,
      `出自《房山石经·${rec.workTitle}》卷${rec.juan}「${rec.dharaniTitle}」`,
      `From CBETA Fangshan Stone Canon ${rec.workId} (${rec.dharaniTitle})`,
      baseFangshanNote,
      zhLines,
      {
        perVerseFieldSources,
        perVerseSiddhamOriginal,
        perVerseTangNoteZh,
        perVerseOriginalIastTokens,
        perVerseOriginalSiddhamTokens,
      }
    ),
  };
});

// ============================================================================
// DB2: 大正藏悉昙部 (T84)、梵汉字书 (T54) 与古译陀罗尼 (T08–T21)
// ============================================================================
const DB2_LEXICON_BY_WORK = (() => {
  const map = new Map<string, (typeof DB2_TAISHO_EXT_CORPUS.lexiconEntries)>();
  for (const item of DB2_TAISHO_EXT_CORPUS.lexiconEntries || []) {
    const arr = map.get(item.workId) || [];
    arr.push(item);
    map.set(item.workId, arr);
  }
  return Array.from(map.entries());
})();

const DB2_ENTRIES: DharaniEntry[] = [
  ...DB2_TAISHO_EXT_CORPUS.ancientDharanis.map((rec): DharaniEntry => {
    const recExt = rec as typeof rec & { reconstructedIast?: string };
    const hasRealTtSiddham = Boolean(
      rec.ttAlignments && rec.ttAlignments.some((t) => Boolean(t.iast && t.iast.trim()))
    );
    const hasHeartSutraNoteMantra = Boolean(
      rec.sanskritOrigNotes &&
        rec.sanskritOrigNotes.some((n) => /gate\s+gate\s+pāragate/i.test(n))
    );

    const reconstructedIast =
      recExt.reconstructedIast && recExt.reconstructedIast.trim().length >= 3
        ? recExt.reconstructedIast
        : hasRealTtSiddham
          ? rec.ttAlignments!.map((t) => t.iast).join(' ')
          : '';

    const iastLines = splitIastIntoVerseLines(reconstructedIast, 10);
    const ARAPACANA_42_ZH_MAP: Record<string, string> = {
      a: '阿', ra: '羅', pa: '波', ca: '遮', na: '那', la: '邏', da: '柁', ba: '婆', ḍa: '茶', ṣa: '沙',
      va: '嚩', ta: '多', ya: '也', ṣṭa: '吒', ka: '迦', sa: '娑', ma: '麼', ga: '伽', tha: '他', ja: '闍',
      śva: '鏁', dha: '陀', śa: '奢', kha: '佉', kṣa: '叉', sta: '娑多', jña: '壤', rtha: '曷攞多', jñartha: '壤曷攞多',
      bha: '婆', cha: '車', sma: '娑麼', hva: '訶嚩', tsa: '縒', gha: '伽', ṭha: '侘', ṇa: '拏',
      pha: '頗', ska: '娑迦', ysa: '也娑', śca: '室者', ṭa: '吒', ḍha: '荼',
    };
    const zhLines =
      rec.id === 'T10n0293_arapacana_42'
        ? iastLines.map((line) =>
            line
              .replace(/\|\|?$/g, '')
              .trim()
              .split(/\s+/)
              .map((w) => ARAPACANA_42_ZH_MAP[w] || w)
              .join(' ')
          )
        : splitChineseIntoVerseLines(rec.dharaniTextZh, iastLines.length);

    const realTtItems = (rec.ttAlignments || []).filter(
      (t) => Boolean(t.iast && t.iast.trim()) && Boolean(t.siddhamUnicode && /[\u{11580}-\u{115FF}]/u.test(t.siddhamUnicode))
    );
    const ttByIast = new Map<string, string>();
    for (const t of realTtItems) {
      const k = normStrictDb1Iast(t.iast || '');
      if (k && !ttByIast.has(k)) {
        ttByIast.set(k, t.siddhamUnicode!);
      }
    }

    const perVerseFieldSources: VerseFieldSources[] = [];
    const perVerseSiddhamOriginal: Array<string | undefined> = [];
    const perVerseOriginalIastTokens: Array<string[] | undefined> = [];
    const perVerseOriginalSiddhamTokens: Array<string[] | undefined> = [];

    for (const line of iastLines) {
      const cleanLine = line.replace(/\s+/g, ' ').trim();
      if (hasRealTtSiddham && ttByIast.size > 0) {
        const words = cleanLine
          .replace(/\|\|?$/g, '')
          .trim()
          .split(/\s+/)
          .filter(Boolean);
        const matchedWords: string[] = [];
        const matchedSids: string[] = [];
        for (const w of words) {
          const sid = ttByIast.get(normStrictDb1Iast(w));
          if (sid) {
            matchedWords.push(w);
            matchedSids.push(sid);
          }
        }
        if (words.length > 0 && matchedWords.length === words.length) {
          perVerseFieldSources.push({
            iast: 'derived-reference',
            siddham: 'db-original',
            classicalTranslitZh: 'db-original',
          });
          perVerseSiddhamOriginal.push(matchedSids.join(' '));
          perVerseOriginalIastTokens.push(undefined);
          perVerseOriginalSiddhamTokens.push(matchedSids);
        } else if (matchedWords.length > 0) {
          perVerseFieldSources.push({
            iast: 'derived-reference',
            siddham: 'mixed',
            classicalTranslitZh: 'db-original',
          });
          // Keep authentic stone Unicode for matched tokens and derived Siddhaṃ for the rest
          const mixedSid = words
            .map((w) => ttByIast.get(normStrictDb1Iast(w)) || iastToSiddham(w))
            .join(' ');
          perVerseSiddhamOriginal.push(mixedSid);
          perVerseOriginalIastTokens.push(matchedWords);
          perVerseOriginalSiddhamTokens.push(matchedSids);
        } else {
          perVerseFieldSources.push({
            iast: 'derived-reference',
            siddham: 'derived-reference',
            classicalTranslitZh: 'db-original',
          });
          perVerseSiddhamOriginal.push(undefined);
          perVerseOriginalIastTokens.push(undefined);
          perVerseOriginalSiddhamTokens.push(undefined);
        }
      } else if (hasHeartSutraNoteMantra && /gate\s+gate/i.test(cleanLine)) {
        perVerseFieldSources.push({
          iast: 'db-original',
          classicalTranslitZh: 'db-original',
        });
        perVerseSiddhamOriginal.push(undefined);
        perVerseOriginalIastTokens.push(undefined);
        perVerseOriginalSiddhamTokens.push(undefined);
      } else {
        perVerseFieldSources.push({
          iast: 'derived-reference',
          classicalTranslitZh: 'db-original',
        });
        perVerseSiddhamOriginal.push(undefined);
        perVerseOriginalIastTokens.push(undefined);
        perVerseOriginalSiddhamTokens.push(undefined);
      }
    }

    const shortTranslator = (rec.translator || '').replace(/\s*\([^)]*\)\s*$/, '').trim();
    const db2TitleZh =
      rec.dharaniTitle === rec.workTitle
        ? `【DB2·大正古译】${rec.dharaniTitle}（${rec.workId}${shortTranslator ? `・${shortTranslator}` : ''}）`
        : `【DB2·大正古译】${rec.dharaniTitle}（${rec.workTitle}）`;

    return {
      id: `db2-taisho-${rec.id}`,
      titleZh: db2TitleZh,
      titleSanskritIast: `${rec.workId} ${rec.dharaniTitle}`,
      titleEnglish: `Taishō Ancient Dhāraṇī (${rec.workId} · ${rec.workTitle})`,
      categoryId: 'global-12db-canon',
      taishoNo: `${rec.workId} (卷${rec.juan})`,
      translatorZh: rec.translator,
      sutraSourceZh: `《${rec.workTitle}》(${rec.workId} 卷${rec.juan})`,
      deityZh: '显密古译经典总持本尊',
      bijaIast: 'a',
      meritsAndSummaryZh: `源自全球第 2 大数据库「大正藏悉昙部 (T84)、字书 (T54) 与古译陀罗尼库」。收录自 ${rec.translator}《${rec.workTitle}》(${rec.workId})，包含原典汉译咒文、反切音注与梵文校勘夹注。`,
      recitationTipsZh: `原典汉译咒文：「${rec.dharaniTextZh}」。附反切与原典音注：${rec.inlineNotes.slice(0, 5).join('；') || '古译正音'}。`,
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db2_taisho_ext',
        databaseBadgeZh: `DB2 · 大正藏 ${rec.workId}`,
        cbetaId: rec.workId,
        cbetaRawXmlUrl: rec.sourceUrl,
        cbetaOnlineUrl: `https://cbetaonline.dila.edu.tw/zh/${rec.workId}`,
        editionCitation: `CBETA Taishō ${rec.workId} (${rec.workTitle}, Roll ${rec.juan})`,
        manuscriptNotesZh: `大正藏经集部/法华部/华严部/宝积部早期古译陀罗尼与反切注音档案。`,
        rawSnippet: rec.dharaniTextZh,
      },
      verses: buildStandardVerses(
        `db2-taisho-${rec.id}`,
        iastLines,
        `出自《${rec.workTitle}》(${rec.workId})「${rec.dharaniTitle}」`,
        `From Taishō ${rec.workId} (${rec.workTitle})`,
        rec.inlineNotes.slice(0, 3).join(' · ') || `大正藏 ${rec.workId} 古译音注`,
        zhLines,
        {
          perVerseFieldSources,
          perVerseSiddhamOriginal,
          perVerseOriginalIastTokens,
          perVerseOriginalSiddhamTokens,
        }
      ),
    };
  }),
  ...DB2_TAISHO_EXT_CORPUS.siddhamTreatises.map((tr): DharaniEntry => {
    const iastSample =
      'a ā i ī u ū ṛ ṝ ḷ ḹ e ai o au aṃ aḥ | ka kha ga gha ṅa | ca cha ja jha ña | ṭa ṭha ḍa ḍha ṇa | ta tha da dha na | pa pha ba bha ma | ya ra la va śa ṣa sa ha kṣa';
    const matrikaLines = splitIastIntoVerseLines(iastSample, 12);
    return {
      id: `db2-siddham-${tr.taishoId}`,
      titleZh: `【DB2·悉昙部】《${tr.title}》五十字门总持（${tr.author}）`,
      titleSanskritIast: `Siddhaṃ-Mātṛkā-Pañcāśat (${tr.taishoId} / ${tr.bkkbooksRepoId})`,
      titleEnglish: `Siddhaṃ Treatise: ${tr.title} (${tr.taishoId})`,
      categoryId: 'global-12db-canon',
      taishoNo: `${tr.taishoId} (${tr.bkkbooksRepoId})`,
      translatorZh: tr.author,
      sutraSourceZh: `大正藏第84册悉昙部《${tr.title}》(${tr.taishoId})`,
      deityZh: '大日如来 · 悉昙五十字门法界体性',
      bijaIast: 'a',
      meritsAndSummaryZh: `源自全球第 2 大数据库「大正藏 T84 悉昙部」${tr.author}撰《${tr.title}》（${tr.taishoId}，共 ${tr.rolls} 卷，${tr.charCount} 字）。核心法义涵盖：${tr.keyTopics.join('、')}。原典摘要：${Array.from(tr.excerptText).slice(0, 160).join('')}…`,
      recitationTipsZh: '悉昙五十字母（摩多十六韵与体文三十四字）是一切如来真言陀罗尼之字门根本，字字皆入不可得空性。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db2_taisho_ext',
        databaseBadgeZh: `DB2 · 悉昙部 ${tr.taishoId}`,
        cbetaId: tr.taishoId,
        cbetaRawXmlUrl: tr.sourceUrl,
        cbetaOnlineUrl: `https://cbetaonline.dila.edu.tw/zh/${tr.taishoId}`,
        editionCitation: `Taishō Vol. 84 ${tr.taishoId} (${tr.title}, ${tr.author})`,
        manuscriptNotesZh: `日本东密/台密悉昙学权威原典（${tr.bkkbooksRepoId}）；下方五十字母表为通用悉昙字门参考谱。`,
        rawSnippet: Array.from(tr.excerptText).slice(0, 480).join(''),
      },
      verses: buildStandardVerses(
        `db2-siddham-${tr.taishoId}`,
        matrikaLines,
        `出自《${tr.title}》(${tr.taishoId}) 悉昙字母字门释义`,
        `From ${tr.title} (${tr.taishoId}) Siddhaṃ Mātṛkā`,
        undefined,
        undefined,
        {
          fieldSources: {
            siddham: 'derived-reference',
            iast: 'derived-reference',
          },
        }
      ),
    };
  }),
  ...DB2_LEXICON_BY_WORK.map(([workId, items]): DharaniEntry => {
    const first = items[0];
    const snippetLines = items
      .slice(0, 24)
      .map(
        (it) =>
          `${it.siddhamUnicode ? `${it.siddhamUnicode} ` : ''}${it.iast ? `${it.iast} · ` : ''}${it.phoneticZh}（义译：${it.headwordZh}）${it.fanqieOrCommentary ? `［${it.fanqieOrCommentary}］` : ''}`
      )
      .join('\n');
    return {
      id: `db2-lexicon-${workId}`,
      titleZh: `【DB2·梵汉字书】《${first.workTitle}》（${first.author} · ${workId}）`,
      titleSanskritIast: `Taishō Sanskrit-Chinese Lexicon ${workId}: ${first.workTitle}`,
      titleEnglish: `Taishō Vol. 54 Sanskrit-Chinese Lexicon: ${first.workTitle} (${workId})`,
      categoryId: 'global-12db-canon',
      taishoNo: workId,
      translatorZh: first.author,
      sutraSourceZh: `大正藏第54册事汇部《${first.workTitle}》(${workId})`,
      deityZh: first.workTitle,
      bijaIast: 'a',
      meritsAndSummaryZh: `源自全球第 2 大数据库「大正藏 T54 梵汉字书与一切经音义」${first.author}《${first.workTitle}》（${workId}，本库精选 ${items.length} 条梵汉对音与反切注音词目），可直接阅读完整 CBETA 原卷经文。`,
      recitationTipsZh: '此卷为唐代梵汉对音字书/音义专书（无独立持诵陀罗尼栏），下方直接展开原卷全文供检索与校读。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db2_taisho_ext',
        databaseBadgeZh: `DB2 · 梵汉字书 ${workId}`,
        cbetaId: workId,
        cbetaRawXmlUrl: first.sourceUrl,
        cbetaOnlineUrl: `https://cbetaonline.dila.edu.tw/zh/${workId}`,
        editionCitation: `CBETA Taishō Vol. 54 ${workId} (${first.workTitle}, ${first.author})`,
        manuscriptNotesZh: `收录词目示例：${items.slice(0, 8).map((i) => `${i.headwordZh}=${i.phoneticZh}(${i.iast})`).join('；')}`,
        rawSnippet: snippetLines,
      },
      verses: [],
    };
  }),
];

// ============================================================================
// DB3: 尼泊尔数字化梵文佛典库 (DSBC)《陀罗尼集》100品、专书与 GRETIL 扩充经典
// ============================================================================
function normDsbcMatchKey(iast: string): string {
  return (iast || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z]/g, '');
}

const DSBC_DEVANAGARI_CLAUSES: Array<{ key: string; deva: string }> = (() => {
  const out: Array<{ key: string; deva: string }> = [];
  for (const sec of DB3_DSBC_GRETIL_CORPUS.dharaniSamgrahaSections || []) {
    for (const para of sec.paragraphsDevanagari || []) {
      const parts = para
        .split(/[॥।]+/)
        .map((p) => p.replace(/[०-९()[\]]+/g, '').replace(/\s+/g, ' ').trim())
        .filter((p) => (p.match(/[\u0904-\u0939]/g) || []).length >= 5);
      for (const p of parts) {
        const key = normDsbcMatchKey(devanagariToIast(p));
        if (key.length >= 10) {
          out.push({ key, deva: p });
        }
      }
    }
  }
  return out;
})();

function findRealDsbcDevanagariForLine(lineIast: string): string | undefined {
  const lineKey = normDsbcMatchKey(lineIast);
  if (lineKey.length < 10) return undefined;
  const probe = lineKey.slice(0, Math.min(lineKey.length, 24));
  for (const item of DSBC_DEVANAGARI_CLAUSES) {
    if (item.key === lineKey) return item.deva;
    if (
      Math.abs(item.key.length - lineKey.length) <= Math.max(6, Math.floor(lineKey.length * 0.2)) &&
      (item.key.includes(probe) || lineKey.includes(item.key.slice(0, Math.min(item.key.length, 24))))
    ) {
      return item.deva;
    }
  }
  return undefined;
}

const DB3_ENTRIES: DharaniEntry[] = [
  ...DB3_DSBC_GRETIL_CORPUS.dharaniSamgrahaSections.map((sec): DharaniEntry => {
    const mantras =
      sec.extractedMantras && sec.extractedMantras.length > 0
        ? sec.extractedMantras
        : sec.paragraphsIast.slice(0, 4);
    const iastLines = splitIastIntoVerseLines(mantras.join(' | '), 11);

    const secDevaJoined = (sec.paragraphsDevanagari || []).join(' ');
    const secHasOwnDevanagari =
      (secDevaJoined.match(/[\u0904-\u0939\u093D-\u094D]/g) || []).length >= 5;

    const perVerseDevanagariOriginal: Array<string | undefined> = [];
    const perVerseFieldSources: VerseFieldSources[] = [];
    let matchedRealDevaCount = 0;

    for (const line of iastLines) {
      const cleanLine = line.replace(/\s+/g, ' ').trim();
      const realDeva = secHasOwnDevanagari
        ? findRealDsbcDevanagariForLine(cleanLine)
        : undefined;
      if (realDeva) {
        matchedRealDevaCount++;
        perVerseDevanagariOriginal.push(realDeva);
        perVerseFieldSources.push({
          iast: 'db-original',
          devanagari: 'db-original',
        });
      } else {
        perVerseDevanagariOriginal.push(undefined);
        perVerseFieldSources.push({
          iast: 'db-original',
          devanagari: 'derived-reference',
        });
      }
    }
    const hasDualDevanagariWitness = matchedRealDevaCount > 0;

    return {
      id: `db3-dsbc-sec-${sec.sectionNumber}`,
      titleZh: `【DB3·尼泊尔DSBC】《陀罗尼集》第${sec.sectionNumber}品：${sec.titleIast}`,
      titleSanskritIast: sec.titleIast,
      titleEnglish: `DSBC Dhāraṇī Saṃgraha Section ${sec.sectionNumber}: ${sec.titleIast}`,
      categoryId: 'global-12db-canon',
      taishoNo: `DSBC 820/2949 §${sec.sectionNumber}`,
      translatorZh: '尼泊尔阿闍梨传本 · 美国西来大学 (UWest) / 尼泊尔龙树佛学研究所 (NIBS · DSBC)',
      sutraSourceZh: `Digital Sanskrit Buddhist Canon (DSBC) Dhāraṇī Saṃgraha §${sec.sectionNumber}`,
      deityZh: sec.titleDevanagari || sec.titleIast,
      bijaIast: 'oṃ',
      meritsAndSummaryZh: `源自全球第 3 大数据库「尼泊尔数字化梵文佛典库 (DSBC)」《陀罗尼集 (Dhāraṇī Saṃgraha)》第 ${sec.sectionNumber} 品（罗马转写本 820/2949${hasDualDevanagariWitness ? ' 与天城文本 824/2953 双本平行' : ''}）。跋文：${sec.colophonIast || 'iti śrī-dhāraṇī-saṃgrahe samāptā'}。`,
      recitationTipsZh: '此为尼泊尔加德满都谷地世代相传之梵文《陀罗尼集》原典，每一句均已配齐天城文、悉昙梵字、现代梵音拼读与唐代古汉语音译。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db3_dsbc_gretil',
        databaseBadgeZh: `DB3 · DSBC §${sec.sectionNumber}`,
        gretilRawUrl: sec.sourceUrlIast,
        editionCitation: `DSBC Canon Text 820/2949${hasDualDevanagariWitness ? ' & 824/2953' : ''}, Section ${sec.sectionNumber} (${sec.titleIast})`,
        manuscriptNotesZh: `尼泊尔龙树佛学研究所 (NIBS) 与美国西来大学 (UWest) 数字化梵文陀罗尼集双本对勘数据。`,
        rawSnippet: sec.paragraphsIast.join('\n\n'),
      },
      verses: buildStandardVerses(
        `db3-dsbc-sec-${sec.sectionNumber}`,
        iastLines,
        `出自尼泊尔 DSBC《陀罗尼集》第 ${sec.sectionNumber} 品《${sec.titleIast}》`,
        `From Nepal DSBC Dhāraṇī Saṃgraha Section ${sec.sectionNumber} (${sec.titleIast})`,
        sec.colophonIast,
        undefined,
        {
          perVerseFieldSources,
          perVerseDevanagariOriginal,
        }
      ),
    };
  }),
  ...DB3_DSBC_GRETIL_CORPUS.dsbcBooks.map((bk): DharaniEntry => {
    const hasExplicitMantras = Boolean(bk.extractedMantras && bk.extractedMantras.length > 0);
    const isNonDharaniGenre =
      !hasExplicitMantras && (bk.category === 'Sūtra' || bk.category === 'Śāstra' || bk.category === 'Stotra');
    const hasBookText = Boolean(
      hasExplicitMantras || (bk.fullTextExcerptIast && bk.fullTextExcerptIast.trim().length >= 5)
    );
    const rawMantra = hasExplicitMantras
      ? bk.extractedMantras!.join(' | ')
      : bk.fullTextExcerptIast || '';
    return {
      id: `db3-dsbc-book-${bk.bookId}`,
      titleZh: `【DB3·DSBC专书】《${bk.titleIast}》(Book #${bk.bookId})`,
      titleSanskritIast: bk.titleIast,
      titleEnglish: `DSBC Sanskrit Canon Book #${bk.bookId}: ${bk.titleIast}`,
      categoryId: 'global-12db-canon',
      taishoNo: `DSBC Book #${bk.bookId}`,
      translatorZh: bk.inputPersonnel || 'Nagarjuna Institute of Buddhist Studies (NIBS)',
      sutraSourceZh: `DSBC ${bk.category} Collection (Book #${bk.bookId})`,
      deityZh: bk.titleDevanagari || bk.titleIast,
      bijaIast: 'oṃ',
      meritsAndSummaryZh: `源自尼泊尔数字化梵文佛典库 (DSBC) 第 #${bk.bookId} 号梵本《${bk.titleIast}》（部类：${bk.category}，录入校勘：${bk.inputPersonnel || 'Miroj Shakya'}）。`,
      recitationTipsZh: isNonDharaniGenre
        ? '本卷为尼泊尔梵文经论/赞颂原典，下方可直接查阅原卷梵文全文。'
        : '基于尼泊尔梵文写本直接转写，支持原卷全文浏览、六体汇总与 48kHz 梵音合成朗读。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db3_dsbc_gretil',
        databaseBadgeZh: `DB3 · DSBC Book #${bk.bookId}`,
        gretilRawUrl: bk.sourceUrl,
        editionCitation: `DSBC Book #${bk.bookId}: ${bk.titleIast} (${bk.supplier || 'NIBS'})`,
        manuscriptNotesZh: `尼泊尔 DSBC 梵文经卷 (#${bk.bookId})。`,
        rawSnippet: bk.fullTextExcerptIast,
      },
      verses: isNonDharaniGenre
        ? []
        : buildStandardVerses(
            `db3-dsbc-book-${bk.bookId}`,
            splitIastIntoVerseLines(rawMantra, 11),
            `出自尼泊尔 DSBC 专书 #${bk.bookId}《${bk.titleIast}》`,
            `From DSBC Book #${bk.bookId} (${bk.titleIast})`,
            undefined,
            undefined,
            {
              fieldSources: {
                iast: hasBookText ? 'db-original' : 'derived-reference',
              },
            }
          ),
    };
  }),
  ...(DB3_DSBC_GRETIL_CORPUS.gretilExpandedRecords || []).map((gr): DharaniEntry => {
    const safeId = `db3-gretil-exp-${gr.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    const cleanedMantras = (gr.extractedMantras || [])
      .map((m) => cleanAndExpandSanskritMantraIast(m).replace(/[0-9]+/g, '').replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    const hasMantras = cleanedMantras.length > 0;
    return {
      id: safeId,
      titleZh: `【DB3·GRETIL梵典】《${gr.titleSanskrit}》(${gr.filename}${gr.stotraNumber ? ` · 第${gr.stotraNumber}首` : ''})`,
      titleSanskritIast: gr.titleSanskrit,
      titleEnglish: `GRETIL ${gr.category}: ${gr.titleSanskrit} (${gr.filename})`,
      categoryId: 'global-12db-canon',
      taishoNo: `GRETIL ${gr.filename}`,
      translatorZh: gr.editorOrSource,
      sutraSourceZh: `Göttingen GRETIL Buddhist Sanskrit Corpus (${gr.filename})`,
      deityZh: gr.titleSanskrit,
      bijaIast: 'oṃ',
      meritsAndSummaryZh: `源自全球第 3 大数据库哥廷根大学 GRETIL 扩充梵文佛典库《${gr.titleSanskrit}》（文件：${gr.filename}，部类：${gr.category}，校勘来源：${gr.editorOrSource}）。`,
      recitationTipsZh: hasMantras
        ? '本篇同时收录 GRETIL 梵文原典全文与经中陀罗尼真言。'
        : '本篇为无独立咒语之梵文赞颂/经论原典，已自动隐藏陀罗尼持诵栏并直接展示原典文本。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db3_dsbc_gretil',
        databaseBadgeZh: `DB3 · GRETIL ${gr.filename}`,
        gretilFile: gr.filename,
        gretilRawUrl: gr.sourceUrl,
        editionCitation: `GRETIL ${gr.filename}: ${gr.titleSanskrit} (${gr.editorOrSource})`,
        manuscriptNotesZh: `GRETIL 部类：${gr.category}`,
        rawSnippet: gr.textExcerptIast,
      },
      verses: hasMantras
        ? buildStandardVerses(
            safeId,
            splitIastIntoVerseLines(cleanedMantras.join(' | '), 11),
            `出自 GRETIL 梵本《${gr.titleSanskrit}》(${gr.filename})`,
            `From GRETIL ${gr.filename} (${gr.titleSanskrit})`,
            undefined,
            undefined,
            {
              fieldSources: {
                iast: 'db-original',
              },
            }
          )
        : [],
    };
  }),
];

// ============================================================================
// DB4: 84000 藏文大藏经英译与梵咒平行库 (含带陀罗尼与纯经文全量经典)
// ============================================================================
const DB4_ENTRIES: DharaniEntry[] = [
  ...DB4_84000_CORPUS.records
    .filter((r) => r.mantras && r.mantras.length > 0)
    .flatMap((rec): DharaniEntry[] => {
      const tohLabel = rec.tohokuIds.join(' / ').toUpperCase();
      const cleanedRawItems: Array<{
        iast: string;
        englishTranslation?: string;
        criticalNotes?: string[];
      }> = [];

      for (const m of rec.mantras) {
        let candidateSkt = m.sanskritIast;
        let candidateEn = m.englishTranslation;

        if ((candidateSkt.match(ENGLISH_PROSE_STOPWORD_RE) || []).length >= 2) {
          const sktNotes = (m.criticalNotes || [])
            .map((n) => {
              const match = n.match(/^\s*Skt\.\s+(.+?)\s*\.?\s*$/i);
              return match ? match[1].trim() : '';
            })
            .filter(Boolean);
          if (sktNotes.length > 0) {
            candidateEn = candidateEn || candidateSkt;
            candidateSkt = sktNotes.join(' | ');
          }
        }

        const cleanLine = cleanAndExpandSanskritMantraIast(candidateSkt);
        if (!cleanLine) continue;
        cleanedRawItems.push({
          iast: cleanLine,
          englishTranslation: candidateEn,
          criticalNotes: m.criticalNotes,
        });
      }

      if (cleanedRawItems.length === 0) {
        return [];
      }
      const usedTitleFallback = false;

      const rawGroups = partitionStandaloneMantraGroups(cleanedRawItems);
      // Deduplicate identical ritual repetitions inside the same 84000 sutra (e.g. Aparimitāyurjñāna repeated 58x)
      // while preserving exact repetition count in metadata and keeping distinct mantras separate.
      const dedupGroups: Array<{ group: typeof rawGroups[number]; repeatCount: number }> = [];
      const seenGroupFp = new Map<string, number>();
      for (const grp of rawGroups) {
        const fp = grp
          .map((x) => x.iast.toLowerCase().replace(/[^a-zāīūṛṝḷḹeēoōṃḥṅñṭḍṇśṣ]/g, ''))
          .filter(Boolean)
          .join('|');
        const prevIdx = fp.length >= 16 ? seenGroupFp.get(fp) : undefined;
        if (prevIdx !== undefined) {
          dedupGroups[prevIdx].repeatCount += 1;
        } else {
          if (fp.length >= 16) seenGroupFp.set(fp, dedupGroups.length);
          dedupGroups.push({ group: grp, repeatCount: 1 });
        }
      }
      const totalGroups = dedupGroups.length;

      return dedupGroups.map(({ group, repeatCount }, gIdx): DharaniEntry => {
        const entryId =
          gIdx === 0 ? `db4-84000-${rec.utId}` : `db4-84000-${rec.utId}-m${gIdx + 1}`;
        const suffixZh =
          totalGroups > 1 ? ` · 第 ${gIdx + 1}/${totalGroups} 则独立真言` : '';
        const suffixEn =
          totalGroups > 1 ? ` — Standalone Mantra ${gIdx + 1}/${totalGroups}` : '';
        const repeatNoteZh = repeatCount > 1 ? `（原经中反复持诵共 ${repeatCount} 遍，已去重并轨）` : '';

        const expandedMantraItems: Array<{
          iast: string;
          englishTranslation?: string;
          criticalNotes?: string[];
        }> = [];

        for (const item of group) {
          const wordCount = item.iast.split(/\s+/).filter(Boolean).length;
          if ((group.length <= 2 && wordCount > 14) || (item.iast.includes('|') && wordCount > 10)) {
            const subLines = splitIastIntoVerseLines(item.iast, 12);
            for (const sub of subLines) {
              expandedMantraItems.push({
                iast: sub,
                englishTranslation: item.englishTranslation,
                criticalNotes: item.criticalNotes,
              });
            }
          } else {
            expandedMantraItems.push(item);
          }
        }

        const verses: DharaniVerse[] = expandedMantraItems.map((m, idx) => {
          const sem = translateSanskritVerse(m.iast);
          const hasDbEn = Boolean(m.englishTranslation && m.englishTranslation.trim());
          return createLazyVerse({
            id: `${entryId}-v${idx + 1}`,
            index: idx + 1,
            iast: m.iast,
            meaningZh: sem.meaningZh,
            meaningEn: hasDbEn ? m.englishTranslation!.trim() : sem.meaningEn,
            tangNoteZh:
              m.criticalNotes && m.criticalNotes.length > 0
                ? `84000 校勘注：${m.criticalNotes[0]}`
                : `德格版甘珠尔 ${rec.biblScopes[0]?.scope || tohLabel} · 藏文名：${rec.titles.boUnicode}`,
            fieldSources: {
              iast: usedTitleFallback ? 'derived-reference' : 'db-original',
              meaningEn: hasDbEn ? 'db-original' : 'derived-reference',
            },
          });
        });

        return {
          id: entryId,
          titleZh: `【DB4·84000藏密】${rec.titles.saLtn}${suffixZh} (${tohLabel} · ${rec.titles.en})`,
          titleSanskritIast: `${rec.titles.saLtnLong || rec.titles.saLtn}${totalGroups > 1 ? ` [${gIdx + 1}/${totalGroups}]` : ''}`,
          titleEnglish: `${rec.titles.en}${suffixEn} (${tohLabel})`,
          categoryId: 'global-12db-canon',
          taishoNo: `${tohLabel} (${rec.section})`,
          translatorZh: `84000: Translating the Words of the Buddha (${rec.section})`,
          sutraSourceZh: `德格版甘珠尔 (${tohLabel})《${rec.titles.boUnicode}》(${rec.titles.boLtn})`,
          deityZh: `${rec.titles.saLtn} · ${rec.titles.boUnicode}`,
          bijaIast: 'oṃ',
          meritsAndSummaryZh: `源自全球第 4 大数据库「84000 藏文大藏经开放 TEI 语料库」（${tohLabel}，部类：${rec.section}，BDRC: ${rec.bdrcWorkId || 'MW22084'}）。梵文经题：${rec.titles.saLtnLong || rec.titles.saLtn}；藏文经题：${rec.titles.boUnicode} (${rec.titles.boLtn})；英文经题：${rec.titles.en}。${totalGroups > 1 ? `本经共含 ${totalGroups} 则独立真言，此为第 ${gIdx + 1} 则独立真言（一咒一篇严格分立），` : ''}本篇共 ${verses.length} 句${repeatNoteZh}。`,
          recitationTipsZh: '84000 学者团队根据梵藏写本严格校勘还原之古典梵文真言，附有权威英译咒义、校勘记与 TEI 原卷全文。',
          provenance: {
            sourceType: 'GLOBAL-12DB',
            databaseId: 'db4_84000',
            databaseBadgeZh: `DB4 · 84000 ${tohLabel}`,
            gretilRawUrl: rec.sourceUrl,
            cbetaOnlineUrl: rec.readUrl,
            editionCitation: `84000 Open TEI Corpus ${rec.utId} (${tohLabel}: ${rec.titles.en}${suffixEn})`,
            manuscriptNotesZh: `馆藏出处：${rec.biblScopes.map((b) => b.scope).join(' | ')}`,
            rawSnippet: group.map((m) => m.iast).join('\n'),
          },
          verses,
        };
      });
    }),
  ...DB4_84000_CORPUS.records
    .filter((r) => (!r.mantras || r.mantras.length === 0) && !r.isPlaceholder)
    .map((rec): DharaniEntry => {
      const tohLabel = rec.tohokuIds.join(' / ').toUpperCase();
      const alignedPreview = [
        ...(rec.tibetanAlignedLines || []).slice(0, 6),
        ...(rec.englishAlignedLines || []).slice(0, 6),
      ].join('\n');
      return {
        id: `db4-84000-sutra-${rec.utId}`,
        titleZh: `【DB4·84000藏经】《${rec.titles.saLtn || rec.titles.en}》(${tohLabel} · ${rec.titles.en})`,
        titleSanskritIast: rec.titles.saLtnLong || rec.titles.saLtn || rec.titles.en,
        titleEnglish: `${rec.titles.en} (${tohLabel})`,
        categoryId: 'global-12db-canon',
        taishoNo: `${tohLabel} (${rec.section})`,
        translatorZh: `84000: Translating the Words of the Buddha (${rec.section})`,
        sutraSourceZh: `德格版甘珠尔 (${tohLabel})《${rec.titles.boUnicode}》(${rec.titles.boLtn})`,
        deityZh: rec.titles.boUnicode || rec.titles.en,
        bijaIast: 'a',
        meritsAndSummaryZh: `源自全球第 4 大数据库「84000 藏文大藏经开放 TEI 语料库」（${tohLabel}，部类：${rec.section}）。梵文经题：${rec.titles.saLtnLong || rec.titles.saLtn}；藏文经题：${rec.titles.boUnicode}；英文经题：${rec.titles.en}。本经为纯经论卷目（不含陀罗尼咒句），可直接在线阅读完整 84000 TEI 原文。`,
        recitationTipsZh: '本经不含独立陀罗尼咒句，页面已自动切换为纯原典经文阅读模式。',
        provenance: {
          sourceType: 'GLOBAL-12DB',
          databaseId: 'db4_84000',
          databaseBadgeZh: `DB4 · 84000 ${tohLabel}`,
          gretilRawUrl: rec.sourceUrl,
          cbetaOnlineUrl: rec.readUrl,
          editionCitation: `84000 Open TEI Corpus ${rec.utId} (${tohLabel}: ${rec.titles.en})`,
          manuscriptNotesZh: `馆藏出处：${rec.biblScopes.map((b) => b.scope).join(' | ')}`,
          rawSnippet: alignedPreview || `${rec.titles.boUnicode}\n${rec.titles.en}`,
        },
        verses: [],
      };
    }),
];

// ============================================================================
// DB5: BuddhaNexus 分词梵文与 DharmaMitra 跨语种神经平行库
// ============================================================================
const DB5_ENTRIES: DharaniEntry[] = DB5_BUDDHANEXUS_CORPUS.records.map((rec): DharaniEntry => {
  const segLines = rec.sampleSegments.map((s) => cleanAndExpandSanskritMantraIast(s.text)).filter(Boolean);
  const rawLines =
    segLines.length >= 2
      ? segLines
      : segLines[0]
        ? splitIastIntoVerseLines(segLines[0], 11)
        : [];

  return {
    id: `db5-buddhanexus-${rec.fileId}`,
    titleZh: `【DB5·BuddhaNexus】${rec.displayName} (${rec.fileId})`,
    titleSanskritIast: rec.displayName,
    titleEnglish: `BuddhaNexus Segmented Sanskrit (${rec.fileId})`,
    categoryId: 'global-12db-canon',
    taishoNo: `BuddhaNexus ${rec.fileId}`,
    translatorZh: rec.sourceCitation || 'BuddhaNexus & DharmaMitra (Tsadra / ERC)',
    sutraSourceZh: `BuddhaNexus Segmented Sanskrit (${rec.category} · ${rec.totalSegments} segments)`,
    deityZh: '梵藏汉巴跨语种同源总持本尊',
    bijaIast: 'oṃ',
    meritsAndSummaryZh: `源自全球第 5 大数据库「BuddhaNexus 分词梵文与 DharmaMitra 跨语种平行库」档案「${rec.fileId}」（全卷共 ${rec.totalSegments} 个分词句段，DharmaMitra API ID: ${rec.dharmaMitraApiId}）。${rec.colophonsExtracted?.length ? `已提取写本题跋：${rec.colophonsExtracted.slice(0, 3).join(' | ')}` : ''}`,
    recitationTipsZh: '每一句均与 BuddhaNexus 句段编号 (segnr) 严格对齐，支持原卷全文浏览、跨藏经平行检索与六体梵音拼读。',
    provenance: {
      sourceType: 'GLOBAL-12DB',
      databaseId: 'db5_buddhanexus',
      databaseBadgeZh: `DB5 · BuddhaNexus ${rec.fileId}`,
      gretilFile: rec.fileId,
      gretilRawUrl: rec.rawJsonUrl,
      editionCitation: `BuddhaNexus / DharmaMitra ${rec.fileId} (${rec.displayName})`,
      manuscriptNotesZh: `源自 github.com/BuddhaNexus/segmented-sanskrit（共 ${rec.totalSegments} 段）。`,
      rawSnippet: rec.sampleSegments.map((s) => `[${s.segnr}] ${s.text}`).join('\n'),
    },
    verses: buildStandardVerses(
      `db5-buddhanexus-${rec.fileId}`,
      rawLines,
      `出自 BuddhaNexus 分词梵本《${rec.displayName}》(${rec.fileId})`,
      `From BuddhaNexus Segmented Sanskrit ${rec.fileId}`
    ),
  };
});

// ============================================================================
// DB6: SARIT 印度学 TEI-P5 密续文献库 (《行摄集灯 Caryāmelāpakapradīpa》等)
// ============================================================================
const DB6_ENTRIES: DharaniEntry[] = DB6_SARIT_CORPUS.records.map((rec): DharaniEntry => {
  const expandedUnits: Array<{
    cleanSanskritIast: string;
    chapterOrSection: string;
    unitId: string;
    manuscriptLoci: string[];
    criticalApparatus: string[];
  }> = [];

  for (const u of rec.featuredUnits) {
    const cleanText = cleanAndExpandSanskritMantraIast(u.cleanSanskritIast);
    if (!cleanText) continue;
    if (rec.featuredUnits.length === 1) {
      const subLines = splitIastIntoVerseLines(cleanText, 12);
      subLines.forEach((sub, sIdx) => {
        expandedUnits.push({
          ...u,
          unitId: `${u.unitId}.${sIdx + 1}`,
          cleanSanskritIast: sub,
        });
      });
    } else {
      expandedUnits.push({ ...u, cleanSanskritIast: cleanText });
    }
  }

  const iastLines = expandedUnits.map((u) => u.cleanSanskritIast);
  const isPurePhilosophyWork = rec.category === 'Buddhist-Philosophy-Pramāṇa' || rec.category === 'Buddhist-Kāvya';
  const safeSaritId =
    rec.xmlId && !/XML-ID_HERE/i.test(rec.xmlId)
      ? rec.xmlId
      : rec.filename.replace(/\.xml$/i, '');

  return {
    id: `db6-sarit-${safeSaritId}`,
    titleZh: `【DB6·SARIT梵典】《${rec.titleSanskrit}》（${rec.author}）`,
    titleSanskritIast: rec.titleSanskrit,
    titleEnglish: `SARIT TEI-P5 Critical Edition: ${rec.titleSanskrit}`,
    categoryId: 'global-12db-canon',
    taishoNo: `SARIT ${rec.filename}`,
    translatorZh: `${rec.author} 造 · ${rec.editor} 校勘`,
    sutraSourceZh: `SARIT Indology TEI-P5 Corpus (${rec.filename})`,
    deityZh: '无上瑜伽部与印度梵文佛学原典',
    bijaIast: 'hūṃ',
    meritsAndSummaryZh: `源自全球第 6 大数据库「SARIT 印度学 TEI-P5 深度校勘语料库」《${rec.titleSanskrit}》（作者：${rec.author}，校勘者：${rec.editor}，部类：${rec.category}，共 ${rec.paragraphCount} 节 / ${rec.verseLineCount} 颂）。完整保留写本叶码标记与底本异文校勘记。`,
    recitationTipsZh: isPurePhilosophyWork
      ? '本卷为印度因明论书/佛教文学梵文原典，下方直接展开 SARIT TEI-P5 校勘全文。'
      : '此为无上瑜伽密续圣提婆《行摄集灯》等核心梵本，同时呈现 SARIT 原卷全文与金刚诵核心句段。',
    provenance: {
      sourceType: 'GLOBAL-12DB',
      databaseId: 'db6_sarit',
      databaseBadgeZh: `DB6 · SARIT ${rec.titleSanskrit}`,
      gretilFile: rec.filename,
      gretilRawUrl: rec.sourceUrl,
      editionCitation: `SARIT TEI-P5: ${rec.titleSanskrit} (${rec.editor})`,
      manuscriptNotesZh: `写本叶码：${rec.featuredUnits.flatMap((u) => u.manuscriptLoci).slice(0, 6).join(', ') || 'TEI-P5 Critical Apparatus'}`,
      rawSnippet: iastLines.join('\n'),
    },
    verses: isPurePhilosophyWork
      ? []
      : expandedUnits.map((u, idx) => {
          const sem = translateSanskritVerse(u.cleanSanskritIast);
          return createLazyVerse({
            id: `db6-sarit-${safeSaritId}-v${idx + 1}`,
            index: idx + 1,
            iast: u.cleanSanskritIast,
            meaningZh: sem.meaningZh,
            meaningEn: sem.meaningEn,
            tangNoteZh:
              u.criticalApparatus.length > 0
                ? `SARIT 异文校勘记 (${u.chapterOrSection} · ${u.unitId})：${u.criticalApparatus[0]}`
                : `SARIT 单元：${u.chapterOrSection} · ${u.unitId}（叶码：${u.manuscriptLoci.join(' ') || '校勘底本'}）`,
          });
        }),
  };
});

// ============================================================================
// DB7: 剑桥大学 CUDL《陀罗尼集》贝叶写本库 (69部) 与 Gergely Hidas 9部校勘本
// ============================================================================
const DB7_ENTRIES: DharaniEntry[] = [
  ...DB7_CUDL_HIDAS_CORPUS.hidasCriticalEditions.map((ed): DharaniEntry => {
    const iastLines = splitIastIntoVerseLines(
      ed.extractedMantraIast || ed.segments.map((s) => s.textIast).join(' '),
      11
    );
    return {
      id: `db7-hidas-${ed.id}`,
      titleZh: `【DB7·剑桥Hidas校勘】《${ed.titleSanskrit}》(CUDL 贝叶经校勘本)`,
      titleSanskritIast: ed.titleSanskrit,
      titleEnglish: `Cambridge CUDL / Gergely Hidas Critical Edition: ${ed.titleSanskrit}`,
      categoryId: 'global-12db-canon',
      taishoNo: `CUDL Hidas · ${ed.tibetanParallelRef}`,
      translatorZh: ed.editorCitation,
      sutraSourceZh: `剑桥大学图书馆贝叶写本 (${ed.manuscriptWitnesses.join(' / ')})`,
      deityZh: ed.titleSanskrit,
      bijaIast: 'svāhā',
      meritsAndSummaryZh: `源自全球第 7 大数据库「剑桥大学 CUDL 梵文贝叶写本与 Gergely Hidas 校勘库」《${ed.titleSanskrit}》。校勘学者：${ed.editorCitation}；所据剑桥贝叶写本底本：${ed.manuscriptWitnesses.join('、')}；藏文甘珠尔平行本：${ed.tibetanParallelRef}。`,
      recitationTipsZh: '此为牛津/剑桥梵文学者 Gergely Hidas 博士据 12–18 世纪尼泊尔贝叶写本 (CUL Add. 1326 / Add. 1680.8) 校勘定本。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db7_cudl_hidas',
        databaseBadgeZh: `DB7 · 剑桥 CUDL / Hidas`,
        gretilFile: ed.sourceApiId,
        editionCitation: ed.editorCitation,
        manuscriptNotesZh: `底本写卷：${ed.manuscriptWitnesses.join(' | ')} · 藏译对勘：${ed.tibetanParallelRef}`,
        rawSnippet: ed.segments.map((s) => `[${s.segnr}] ${s.textIast}`).join('\n') || ed.extractedMantraIast,
      },
      verses: buildStandardVerses(
        `db7-hidas-${ed.id}`,
        iastLines,
        `出自剑桥大学 CUDL 贝叶经 Hidas 校勘本《${ed.titleSanskrit}》`,
        `From Gergely Hidas Critical Edition of ${ed.titleSanskrit} (${ed.tibetanParallelRef})`,
        `剑桥写本证本：${ed.manuscriptWitnesses.join(' · ')}`
      ),
    };
  }),
  ...DB7_CUDL_HIDAS_CORPUS.manuscripts.map((ms): DharaniEntry => {
    const rawCudl = (ms.transcribedRubricsAndExcerpts || []).join(' | ');
    const cleanedCudl = cleanAndExpandSanskritMantraIast(rawCudl);
    const hasCudlText = Boolean(cleanedCudl && cleanedCudl.length >= 6);
    return {
      id: `db7-cudl-ms-${ms.cudlId}`,
      titleZh: `【DB7·剑桥贝叶经】${ms.shelfLocator}《${ms.title}》(${ms.dateDisplay})`,
      titleSanskritIast: `${ms.title} (${ms.shelfLocator})`,
      titleEnglish: `Cambridge University Library ${ms.shelfLocator}: ${ms.title} (${ms.dateDisplay})`,
      categoryId: 'global-12db-canon',
      taishoNo: `CUDL ${ms.cudlId}`,
      translatorZh: `剑桥大学数字图书馆 (CUDL) · 书体：${ms.script}`,
      sutraSourceZh: `Cambridge University Library ${ms.shelfLocator} (${ms.extent}, ${ms.numberOfPages} pages)`,
      deityZh: '剑桥馆藏尼泊尔勾头体贝叶经本尊',
      bijaIast: 'oṃ',
      meritsAndSummaryZh: `源自剑桥大学数字图书馆 (CUDL) 馆藏珍稀梵文写卷「${ms.shelfLocator}」（年代：${ms.dateDisplay}，材质：${ms.material}，共 ${ms.numberOfPages} 页）。包含子品目：${ms.sectionTitlesIast.slice(0, 6).join('、')}。支持直接调阅剑桥 CUDL 写本元数据与高清 IIIF 图版。`,
      recitationTipsZh: hasCudlText
        ? '此条目展示剑桥馆藏贝叶经外交转写（Diplomatic Transcription）原貌，保留写本叶码与书吏题记。'
        : '本条为剑桥大学数字图书馆 (CUDL) 贝叶经馆藏编目与 IIIF 图卷索引（原馆尚未公开外交转写全文，严格遵循零伪造原则不拟构诵持行），请点选「原典对照」查阅高清写本图版。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db7_cudl_hidas',
        databaseBadgeZh: `DB7 · CUDL ${ms.shelfLocator}`,
        gretilRawUrl: ms.metadataJsonUrl,
        cbetaOnlineUrl: ms.viewerUrl,
        editionCitation: `Cambridge University Digital Library (CUDL) ${ms.cudlId} (${ms.shelfLocator}, ${ms.dateDisplay})`,
        manuscriptNotesZh: `${ms.material} | IIIF Manifest: ${ms.iiifManifestUrl}`,
        rawSnippet: (ms.transcribedRubricsAndExcerpts || []).join('\n'),
      },
      verses: hasCudlText
        ? buildStandardVerses(
            `db7-cudl-ms-${ms.cudlId}`,
            splitIastIntoVerseLines(rawCudl, 12),
            `出自剑桥大学馆藏贝叶经 ${ms.shelfLocator} (${ms.dateDisplay}) 外交转写`,
            `From Cambridge CUDL Manuscript ${ms.shelfLocator} (${ms.dateDisplay})`,
            undefined,
            undefined,
            {
              fieldSources: {
                iast: 'db-original',
              },
            }
          )
        : [],
    };
  }),
];

// ============================================================================
// DB8: 奥斯陆大学 Bibliotheca Polyglotta 四语平行对勘库 (16本心经等)
// ============================================================================
const KANJUR_PRAJNAPARAMITA_RECONSTRUCTED_MANTRAS: Record<number, string[]> = {
  691: [
    'oṃ mahāsukha vajrasattva jaḥ hūṃ vaṃ hoḥ suratastvaṃ',
    'a bhrūṃ trāṃ hrīḥ āḥ hūṃ',
  ],
  689: [
    'namo bhagavatyai āryaprajñāpāramitāyai | tadyathā oṃ prajñe prajñe mahāprajñe prajñāvabhāse sarvatathāgatajñānasamanvite bhagavati svāhā',
    'tadyathā oṃ munimuni mahāmunaye svāhā',
  ],
  688: [
    'oṃ bodhicittavajra | oṃ sambhogavajra | oṃ viśvavajra | oṃ sarvavajradṛḍhacitta | oṃ sarvatathāgata',
    'oṃ svabhāvaśuddhadharmatājñānaśuddha | oṃ karmaviśodhana | oṃ niṣumbhavajriṇi phaṭ | oṃ hūṃ sarvatraga | oṃ hrīḥ | oṃ a | oṃ aṃ vaṃ hūṃ | oṃ e',
  ],
  697: [
    'namo bhagavatyai āryaprajñāpāramitāyai',
    'tadyathā oṃ gate gate pāragate pārasaṃgate bodhi svāhā',
  ],
  686: [
    'tadyathā oṃ mune mune mahāmunaye svāhā',
    'tadyathā oṃ jaya jaya padmābhe avame sarasaraṇi dhiridhiri devatānupālane buddhottāraṇi pūraya bhagavati sarvāśā mama sarvasattvānāṃ sarvakarmāvaraṇaviśodhaya buddhādhiṣṭhānena svāhā',
  ],
  685: [
    'namo bhagavatyai āryaprajñāpāramitāyai',
    'ekākṣarī mātā tadyathā — oṃ a svāhā',
  ],
  683: [
    'tadyathā oṃ prajñe prajñe mahāprajñe prajñāvabhāse prajñālokakare ajñānavidhamane',
    'siddhi susiddhi siddhyamāne bhagavati sarvāṅgasundari bhagavati vatsale prasāritahaste samāśvāsakari',
    'tiṣṭha tiṣṭha kampa kampa cala cala rāva rāva garja garja gaccha gaccha bhagavati mā vilamba svāhā',
  ],
};

const DB8_VID_COUNTS = new Map<number, number>();
for (const v of DB8_POLYGLOTTA_CORPUS.volumes) {
  DB8_VID_COUNTS.set(v.vid, (DB8_VID_COUNTS.get(v.vid) || 0) + 1);
}

const DB8_ENTRIES: DharaniEntry[] = DB8_POLYGLOTTA_CORPUS.volumes.map((vol): DharaniEntry => {
  const isMultiChapterVid = (DB8_VID_COUNTS.get(vol.vid) || 0) > 1 && Boolean(vol.cid);
  const db8IdSuffix = isMultiChapterVid ? `${vol.vid}-cid-${vol.cid}` : `${vol.vid}`;
  const validRows: Array<{
    row: (typeof vol.alignedRows)[number];
    iastLine: string;
    hasGenuineSanskritWitness: boolean;
  }> = [];

  for (const row of vol.alignedRows) {
    const sktCell = row.cells.find((c) => c.lang === 'Sanskrit');
    if (!sktCell) continue;
    if (/\bPermanent\s+link\s+http|\$\(\s*["']#|\bfunction\s*\(/i.test(sktCell.text)) {
      continue;
    }
    const cleanedSkt = cleanAndExpandSanskritMantraIast(sktCell.text);
    if (!cleanedSkt) continue;
    const isReconstructedSkt = /reconstructed/i.test(sktCell.witnessLabel || '');
    validRows.push({
      row,
      iastLine: cleanedSkt,
      hasGenuineSanskritWitness: !isReconstructedSkt,
    });
  }

  if (validRows.length === 0 && vol.alignedRows.length > 0) {
    const kanjurLines = KANJUR_PRAJNAPARAMITA_RECONSTRUCTED_MANTRAS[vol.vid] || [];
    kanjurLines.forEach((reconstructedLine, kIdx) => {
      const matchedRow = vol.alignedRows[Math.min(kIdx, vol.alignedRows.length - 1)];
      validRows.push({
        row: matchedRow,
        iastLine: reconstructedLine,
        hasGenuineSanskritWitness: false,
      });
    });
  }

  const sanitizeDb8ZhCell = (rawText?: string): string => {
    if (!rawText) return '';
    const cleaned = rawText
      // Strip inline Taishō page/line markers like (401a04), (847c8)
      .replace(/\(\d{3,4}[abc]\d{1,2}\)/g, '')
      // Strip translator bylines appended to opening title cells
      .replace(/\s*翰林學士承旨中奉大夫安藏奉\s*詔譯/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    // Reject punctuation-only / empty cells (e.g. "." on vid=483)
    if (!cleaned || !/\p{Script=Han}/u.test(cleaned)) return '';
    return cleaned;
  };

  const sanitizeDb8EnCell = (rawText?: string): string => {
    if (!rawText) return '';
    return rawText
      .replace(/^(?:eng|Eng|English)\s*:\s*/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  };

  const verses: DharaniVerse[] = validRows.map(({ row, iastLine, hasGenuineSanskritWitness }, idx) => {
    const zhCell = row.cells.find((c) => c.lang === 'Chinese');
    const tibCell = row.cells.find((c) => c.lang === 'Tibetan');
    const enCell = row.cells.find((c) => c.lang === 'English');
    const cleanZhText = sanitizeDb8ZhCell(zhCell?.text);
    const cleanEnText = sanitizeDb8EnCell(enCell?.text);
    const hasGenuineZh = Boolean(cleanZhText);
    const hasGenuineEn = Boolean(cleanEnText);
    const sem = translateSanskritVerse(iastLine);

    return createLazyVerse({
      id: `db8-polyglotta-${db8IdSuffix}-v${idx + 1}`,
      index: idx + 1,
      iast: iastLine,
      customClassicalZh: hasGenuineZh ? cleanZhText : undefined,
      meaningZh: hasGenuineZh
        ? `【奥斯陆多本对勘 ${row.sectionRef || `#${row.rowIndex}`}】${zhCell!.witnessLabel}：${cleanZhText}${tibCell ? ` | 藏本 (${tibCell.witnessLabel})：${tibCell.text}` : ''}`.trim()
        : `【奥斯陆多本对勘 ${row.sectionRef || `#${row.rowIndex}`}】梵本参考义译：${sem.meaningZh}${tibCell ? ` | 藏本 (${tibCell.witnessLabel})：${tibCell.text}` : ''}`.trim(),
      meaningEn: hasGenuineEn ? cleanEnText : sem.meaningEn,
      tangNoteZh: `参校证本 (${vol.witnesses.length} 本)：${row.cells.map((c) => c.witnessLabel).slice(0, 4).join(' · ')}`,
      diplomaticOriginal: tibCell?.text,
      fieldSources: {
        iast: hasGenuineSanskritWitness ? 'db-original' : 'derived-reference',
        classicalTranslitZh: hasGenuineZh ? 'db-original' : 'derived-reference',
        meaningZh: hasGenuineZh ? 'db-original' : 'derived-reference',
        meaningEn: hasGenuineEn ? 'db-original' : 'derived-reference',
      },
    });
  });

  const db8NoiseCellRe = /Permanent\s+link\s+http|\$\(\s*["']#|\bfunction\s*\(|HF\s+Admin\s+Pages/i;
  const fullAlignedSnippet = vol.alignedRows
    .map((r) => {
      const cleanCells = r.cells.filter((c) => !db8NoiseCellRe.test(c.text || ''));
      if (cleanCells.length === 0) return '';
      return (
        `[${r.sectionRef || `#${r.rowIndex}`}]\n` +
        cleanCells.map((c) => `  [${c.lang} · ${c.witnessLabel}] ${c.text}`).join('\n')
      );
    })
    .filter(Boolean)
    .join('\n\n');

  return {
    id: `db8-polyglotta-vid-${db8IdSuffix}`,
    titleZh: `【DB8·奥斯陆多语对勘】${vol.titleZh} (vid=${vol.vid})`,
    titleSanskritIast: vol.titleSanskrit,
    titleEnglish: `Oslo Bibliotheca Polyglotta: ${vol.titleEn} (vid=${vol.vid})`,
    categoryId: 'global-12db-canon',
    taishoNo: `Polyglotta vid=${vol.vid}${vol.cid ? ` cid=${vol.cid}` : ''}`,
    translatorZh: `挪威奥斯陆大学 Jens Braarvig 教授主编 · 共 ${vol.witnesses.length} 种梵藏汉于阗证本`,
    sutraSourceZh: `Bibliotheca Polyglotta / Thesaurus Literaturae Buddhicae (vid=${vol.vid})`,
    deityZh: vol.titleSanskrit,
    bijaIast: 'dhīḥ',
    meritsAndSummaryZh: `源自全球第 8 大数据库「挪威奥斯陆大学 Bibliotheca Polyglotta 多语种佛教文献对勘库」（vid=${vol.vid}）。本卷汇集 ${vol.witnesses.length} 种平行证本（${vol.witnesses.slice(0, 6).join('、')}），共 ${vol.totalRows} 组逐句对勘行。`,
    recitationTipsZh: '页面已同时展开奥斯陆多语平行对勘原卷全文与梵藏汉英逐句对读。',
    provenance: {
      sourceType: 'GLOBAL-12DB',
      databaseId: 'db8_polyglotta',
      databaseBadgeZh: `DB8 · Polyglotta vid=${vol.vid}`,
      cbetaOnlineUrl: vol.sourceUrl,
      editionCitation: `University of Oslo Bibliotheca Polyglotta vid=${vol.vid} (${vol.titleSanskrit})`,
      manuscriptNotesZh: `参校证本：${vol.witnesses.join(' | ')}`,
      rawSnippet: fullAlignedSnippet || verses.map((v) => v.iast).join('\n'),
    },
    verses,
  };
});

// ============================================================================
// DB9: 维也纳大学 rKTs 藏文大藏经同源库与德格版《陀罗尼集 (Zungdu, D846–D1095)》
// ============================================================================
function normalizeTibetanEwtsDerivedIast(rawIast: string, entryId: string): string {
  if (!rawIast) return rawIast;
  if (entryId === '1D_101_029') {
    return 'namo ratnatrayāya | oṃ ye dharmā hetuprabhavā hetuṃ teṣāṃ tathāgato hy avadat teṣāṃ ca yo nirodha evaṃvādī mahāśramaṇaḥ svāhā | oṃ vajrakrodha mahābala hana daha paca vidhvaṃsaya jaṭiloṃbhodhara ucchuṣmakrodha hūṃ phaṭ svāhā';
  }
  return rawIast
    .replace(/badzra|bajr/gi, 'vajr')
    .replace(/sarba/gi, 'sarva')
    .replace(/bidy/gi, 'vidy')
    .replace(/bimal/gi, 'vimal')
    .replace(/bi\s*śuddh/gi, 'viśuddh')
    .replace(/bi\s*śodha/gi, 'viśodha')
    .replace(/bidara/gi, 'vidāra')
    .replace(/bijay/gi, 'vijay')
    .replace(/bhagabate/gi, 'bhagavate')
    .replace(/bhagabāna(?![\p{L}\p{M}])/giu, 'bhagavān')
    .replace(/śrīdeb/gi, 'śrīdev')
    .replace(/nidebi(?![\p{L}\p{M}])/giu, 'ni devi')
    .replace(/(?<![\p{L}\p{M}])deb([aāiīe])(?![\p{L}\p{M}])/giu, 'dev$1')
    .replace(/prajñā\s*bardha\s*nī/gi, 'prajñāvardhanī')
    .replace(/prajñā\s*bartta\s*ni/gi, 'prajñāvartani')
    .replace(/hetupra\s*bhabā/gi, 'hetuprabhavā')
    .replace(/(?:barṇṇ?a|varṇṇla)/gi, 'varṇa')
    .replace(/āryā\s*balokite/gi, 'āryāvalokite')
    .replace(/kāyabāgamana/gi, 'kāyavāṅmana')
    .replace(/(?<![\p{L}\p{M}])dhāba(?![\p{L}\p{M}])/giu, 'dhāva')
    .replace(/ubaśama/gi, 'upaśama')
    .replace(/bratihana/gi, 'pratihana')
    .replace(/brasuru/gi, 'prasuru')
    .replace(/(?:da)?śabhūmibra\s*tiṣṭhi\s*te/gi, 'daśabhūmipratiṣṭhite')
    .replace(/biṣaṣṭī\s*ya/gi, 'viśiṣṭāya')
    .replace(/s[ao]ṃ\s*myaksaṃ\s*[bp]uddha/gi, 'samyaksaṃbuddha')
    .replace(/(?<![\p{L}\p{M}])na\s+maḥ(?![\p{L}\p{M}])/giu, 'namaḥ')
    .replace(/(?<![\p{L}\p{M}])na\s+mo(?![\p{L}\p{M}])/giu, 'namo')
    .replace(/(?<![\p{L}\p{M}])tadya\s+thā(?![\p{L}\p{M}])/giu, 'tadyathā')
    .replace(/(?<![\p{L}\p{M}])(?:svā\s+hā|swāhā|svāha)(?![\p{L}\p{M}])/giu, 'svāhā')
    .replace(/(?<![\p{L}\p{M}])phat(?![\p{L}\p{M}])/giu, 'phaṭ')
    .replace(/(?<![\p{L}\p{M}])(tathāgatā|buddhā|satvā|sattvā)\s+(nāṃ|nām)(?![\p{L}\p{M}])/giu, '$1$2')
    .replace(/(?<![\p{L}\p{M}])arha\s+te(?![\p{L}\p{M}])/giu, 'arhate')
    .replace(/([a-zāīūṛṝḷḹeēoōṃḥ])(svāhā)(?![\p{L}\p{M}])/giu, '$1 $2')
    .replace(/(?<![\p{L}\p{M}])(namaḥ)(sarva|śrī|sa)/giu, '$1 $2')
    .replace(/bhyaḥphaṭ(?![\p{L}\p{M}])/giu, 'bhyaḥ phaṭ')
    .replace(/(?<![\p{L}\p{M}])āḥhūṃ(?![\p{L}\p{M}])/giu, 'āḥ hūṃ')
    .replace(/\s+/g, ' ')
    .trim();
}

const DB9_ENTRIES: DharaniEntry[] = DB9_RKTS_CORPUS.zungduEtextEntries.map((entry): DharaniEntry => {
  const normalizedDb9Iast = normalizeTibetanEwtsDerivedIast(entry.extractedMantraIast, entry.id);
  const iastLines = splitIastIntoVerseLines(normalizedDb9Iast, 10);
  const tibParts = (entry.extractedMantraTibetan || '')
    .split(/[།༎|]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const perVerseDiplomaticOriginal: Array<string | undefined> =
    tibParts.length >= iastLines.length && iastLines.length > 1
      ? iastLines.map((_, idx) => {
          const s = Math.floor((idx * tibParts.length) / iastLines.length);
          const e = Math.max(s + 1, Math.floor(((idx + 1) * tibParts.length) / iastLines.length));
          return `${tibParts.slice(s, e).join(' ། ')} །`;
        })
      : iastLines.map((_, idx) => (idx === 0 ? entry.extractedMantraTibetan : undefined));

  return {
    id: `db9-rkts-${entry.id}`,
    titleZh: `【DB9·维也纳rKTs】德格版《陀罗尼集》${entry.dergeRef || entry.id}：${entry.sanskritTitleIast}`,
    titleSanskritIast: entry.sanskritTitleIast,
    titleEnglish: `Vienna rKTs Derge Zungdu (${entry.dergeRef || entry.volumeFile}): ${entry.sanskritTitleIast}`,
    categoryId: 'global-12db-canon',
    taishoNo: `rKTs ${entry.dergeRef || entry.id} (${entry.folioLine})`,
    translatorZh: `维也纳大学 rKTs 德格版甘珠尔《陀罗尼集 (gZungs 'dus)》(${entry.volumeFile})`,
    sutraSourceZh: `Derge Zungdu ${entry.volumeFile} · Folio ${entry.folioLine} (${entry.tibetanTitleUnicode})`,
    deityZh: entry.tibetanTitleUnicode,
    bijaIast: 'oṃ',
    meritsAndSummaryZh: `源自全球第 9 大数据库「奥地利维也纳大学 rKTs (Resources for Kanjur & Tanjur Studies)」德格版《陀罗尼集 (Zungdu, D846–D1095)》电子原典（档案：${entry.volumeFile}，叶码：${entry.folioLine}）。原典「rgya gar skad du (梵语云)」：${entry.rgyaGarSkadDuEwts}；「bod skad du (藏语云)」：${entry.tibetanTitleUnicode}。`,
    recitationTipsZh: `藏文转写原咒：${entry.extractedMantraTibetan}（EWTS: ${entry.extractedMantraEwts}）。页面已通过安全代理直连 rKTs 德格版电子原卷全文，并还原标准 IAST 梵音与六体对照。`,
    provenance: {
      sourceType: 'GLOBAL-12DB',
      databaseId: 'db9_rkts',
      databaseBadgeZh: `DB9 · rKTs ${entry.dergeRef || entry.id}`,
      gretilRawUrl: entry.sourceUrl,
      editionCitation: `University of Vienna rKTs Derge Zungdu E-Text ${entry.volumeFile} (${entry.folioLine})`,
      manuscriptNotesZh: `EWTS 原文：${entry.extractedMantraEwts} | 藏文 Unicode：${entry.extractedMantraTibetan}`,
      rawSnippet: `${entry.tibetanTitleUnicode}\n[EWTS] ${entry.extractedMantraEwts}\n[Tibetan] ${entry.extractedMantraTibetan}`,
    },
    verses: buildStandardVerses(
      `db9-rkts-${entry.id}`,
      iastLines,
      `出自维也纳 rKTs 德格版《陀罗尼集》(${entry.dergeRef || entry.folioLine})《${entry.tibetanTitleUnicode}》`,
      `From Vienna rKTs Derge Zungdu (${entry.dergeRef || entry.folioLine}: ${entry.sanskritTitleIast})`,
      `藏文音译原貌：${entry.extractedMantraTibetan}`,
      undefined,
      {
        fieldSources: {
          iast: 'derived-reference',
        },
        perVerseDiplomaticOriginal,
      }
    ),
  };
});

// ============================================================================
// DB10: ALL-NIBS 陀罗尼保护计划 (尼泊尔阿夏档案馆与瓦拉纳西梵文写本 & 尼瓦尔梵本)
// ============================================================================
function cleanNibsDiplomaticExcerpt(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw
    .replace(/@?\s*TTL<[^>]*>/g, ' ')
    .replace(/\[\s*MISSING\s+FOLIO\s*\]/gi, ' ')
    .replace(/\[\s*Elder,\s*G\.R\.[^\]]*\]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return undefined;
  if (cleaned.length <= 280) return cleaned;
  const cut = cleaned.slice(0, 280);
  const lastSp = cut.lastIndexOf(' ');
  return `${lastSp > 180 ? cut.slice(0, lastSp) : cut} …`;
}

const DB10_ENTRIES: DharaniEntry[] = [
  ...DB10_ALL_NIBS_CORPUS.newarDharaniWitnesses.map((nw): DharaniEntry => {
    const iastLines = splitIastIntoVerseLines(nw.normalizedMantraIast, 11);
    return {
      id: `db10-nibs-newar-${nw.id}`,
      titleZh: `【DB10·ALL-NIBS尼瓦尔梵本】《${nw.titleNormalizedIast}》`,
      titleSanskritIast: nw.titleNormalizedIast,
      titleEnglish: `ALL-NIBS Newar Sanskrit Witness: ${nw.titleNormalizedIast}`,
      categoryId: 'global-12db-canon',
      taishoNo: `ALL-NIBS ${nw.id}`,
      translatorZh: '尼泊尔龙树佛学研究所 (NIBS) · 阿夏档案馆尼瓦尔写本对勘',
      sutraSourceZh: `ALL-NIBS Newar Manuscript Witness (${nw.titleDiplomaticNewar})`,
      deityZh: nw.titleNormalizedIast,
      bijaIast: 'svāhā',
      meritsAndSummaryZh: `源自全球第 10 大数据库「ALL-NIBS 陀罗尼保护计划（Asian Legacy Library & Nagarjuna Institute）」。完整呈现尼泊尔尼瓦尔写本外交原貌（Diplomatic Newar：「${nw.diplomaticMantraNewar}」）与标准古典梵文校勘本（Normalized IAST）之双轨对照，并总结尼瓦尔正字法音变规律：${nw.orthographicNotes.join('；')}。`,
      recitationTipsZh: `尼瓦尔写本原貌特征：${nw.orthographicNotes.join(' · ')}。上方已按标准古典梵语还原其天城文、悉昙梵字与现代梵音拼读。`,
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db10_all_nibs',
        databaseBadgeZh: 'DB10 · ALL-NIBS 尼瓦尔梵本',
        gretilRawUrl: nw.sourceUrl,
        editionCitation: `ALL-NIBS Dharani Preservation Project: ${nw.titleNormalizedIast}`,
        manuscriptNotesZh: `尼瓦尔写本原文：${nw.diplomaticMantraNewar}`,
        rawSnippet: nw.diplomaticMantraNewar,
      },
      verses: buildStandardVerses(
        `db10-nibs-newar-${nw.id}`,
        iastLines,
        `出自 ALL-NIBS 尼泊尔写本《${nw.titleNormalizedIast}》`,
        `From ALL-NIBS Newar Sanskrit Witness (${nw.titleNormalizedIast})`,
        `尼瓦尔写本异文：${nw.diplomaticMantraNewar}`,
        undefined,
        {
          diplomaticOriginal: nw.diplomaticMantraNewar,
        }
      ),
    };
  }),
  ...DB10_ALL_NIBS_CORPUS.manuscripts.flatMap((ms): DharaniEntry[] => {
    const cleanedExtracted = (ms.extractedMantras || [])
      .map((m) => cleanAndExpandSanskritMantraIast(m))
      .filter(Boolean)
      .map((iast) => ({ iast }));

    const hasClosingRe = /(?:^|[\s|—-])(?:svāhā|phaṭ|hūṃ|huṃ|hoḥ)(?=$|[\s|.,;!?—-])/i;
    const genuineMultiGroups =
      cleanedExtracted.length > 1 && cleanedExtracted.some((x) => hasClosingRe.test(x.iast))
        ? partitionStandaloneMantraGroups(cleanedExtracted)
        : [];

    const cleanedDiplomatic = cleanNibsDiplomaticExcerpt(ms.diplomaticFolioExcerpt);

    if (genuineMultiGroups.length > 1) {
      const total = genuineMultiGroups.length;
      return genuineMultiGroups.map((grp, gIdx): DharaniEntry => {
        const entryId =
          gIdx === 0
            ? `db10-nibs-ms-${ms.resourceId}`
            : `db10-nibs-ms-${ms.resourceId}-m${gIdx + 1}`;
        const grpIast = grp.map((x) => x.iast).join(' | ');
        return {
          id: entryId,
          titleZh: `【DB10·ALL-NIBS写本】${ms.resourceId}《${ms.titleIast}》· 第 ${gIdx + 1}/${total} 则独立真言`,
          titleSanskritIast: `${ms.titleIast} [${gIdx + 1}/${total}]`,
          titleEnglish: `ALL-NIBS Sanskrit Manuscript ${ms.resourceId}: ${ms.titleIast} (Standalone Mantra ${gIdx + 1}/${total})`,
          categoryId: 'global-12db-canon',
          taishoNo: `ALL-NIBS ${ms.resourceId} (${ms.catalogCode || 'MS'})`,
          translatorZh: `${ms.sourceInstitution} (${ms.manuscriptArchiveRef || ms.resourceId})`,
          sutraSourceZh: `Asian Legacy Library Public API (${ms.resourceId})`,
          deityZh: ms.titleIast,
          bijaIast: 'oṃ',
          meritsAndSummaryZh: `源自全球第 10 大数据库「ALL-NIBS 梵文写本库」编号 ${ms.resourceId}（馆藏代码：${ms.catalogCode || 'NIBS'}，底本档案馆：${ms.manuscriptArchiveRef || 'Kathmandu / Varanasi'}，总字数：${ms.totalChars || 0} 字符）。本写卷共提取 ${total} 则独立真言，此为第 ${gIdx + 1} 则独立真言（一咒一篇严格分立）。`,
          recitationTipsZh: '源自加德满都阿夏档案馆 (Asha Archives) 与瓦拉纳西保护中心数字化之梵文贝叶写卷。',
          provenance: {
            sourceType: 'GLOBAL-12DB',
            databaseId: 'db10_all_nibs',
            databaseBadgeZh: `DB10 · ALL-NIBS ${ms.resourceId}`,
            gretilRawUrl: ms.apiUrl,
            editionCitation: `ALL-NIBS ${ms.resourceId} (${ms.titleIast}, Mantra ${gIdx + 1}/${total})`,
            manuscriptNotesZh: `写本叶码摘录：${ms.diplomaticFolioExcerpt.slice(0, 200)}`,
            rawSnippet: ms.diplomaticFolioExcerpt,
          },
          verses: buildStandardVerses(
            entryId,
            splitIastIntoVerseLines(grpIast, 11),
            `出自 ALL-NIBS 梵文写本 ${ms.resourceId}《${ms.titleIast}》第 ${gIdx + 1} 则真言`,
            `From ALL-NIBS Sanskrit Manuscript ${ms.resourceId} (${ms.titleIast})`,
            `馆藏写本：${ms.manuscriptArchiveRef || ms.resourceId}`,
            undefined,
            {
              fieldSources: {
                iast: 'db-original',
              },
              diplomaticOriginal: cleanedDiplomatic,
            }
          ),
        };
      });
    }

    const isPureSutraOrCommentary =
      cleanedExtracted.length === 0 && (ms.category === 'Sūtra' || ms.category === 'Ṭīkā' || ms.category === 'Stotra');
    const rawNibsCandidate =
      ms.extractedMantras && ms.extractedMantras.length > 1
        ? ms.extractedMantras.join(' | ')
        : ms.normalizedIastExcerpt || ms.extractedMantras?.[0] || '';
    const hasNibsText = Boolean(cleanAndExpandSanskritMantraIast(rawNibsCandidate));
    const iastText = rawNibsCandidate;

    return [
      {
        id: `db10-nibs-ms-${ms.resourceId}`,
        titleZh: `【DB10·ALL-NIBS写本】${ms.resourceId}《${ms.titleIast}》`,
        titleSanskritIast: ms.titleIast,
        titleEnglish: `ALL-NIBS Sanskrit Manuscript ${ms.resourceId}: ${ms.titleIast}`,
        categoryId: 'global-12db-canon',
        taishoNo: `ALL-NIBS ${ms.resourceId} (${ms.catalogCode || 'MS'})`,
        translatorZh: `${ms.sourceInstitution} (${ms.manuscriptArchiveRef || ms.resourceId})`,
        sutraSourceZh: `Asian Legacy Library Public API (${ms.resourceId})`,
        deityZh: ms.titleIast,
        bijaIast: 'oṃ',
        meritsAndSummaryZh: `源自全球第 10 大数据库「ALL-NIBS 梵文写本库」编号 ${ms.resourceId}（馆藏代码：${ms.catalogCode || 'NIBS'}，底本档案馆：${ms.manuscriptArchiveRef || 'Kathmandu / Varanasi'}，部类：${ms.category}，总字数：${ms.totalChars || 0} 字符）。保留写本叶码标记 (@1a, @1b...) 外交转写与标准梵文校勘本。`,
        recitationTipsZh: isPureSutraOrCommentary
          ? '本写卷为梵文经疏/赞颂原典，已直接展开叶码外交转写与校勘全文。'
          : '源自加德满都阿夏档案馆 (Asha Archives) 与瓦拉纳西保护中心数字化之梵文贝叶写卷。',
        provenance: {
          sourceType: 'GLOBAL-12DB',
          databaseId: 'db10_all_nibs',
          databaseBadgeZh: `DB10 · ALL-NIBS ${ms.resourceId}`,
          gretilRawUrl: ms.apiUrl,
          editionCitation: `ALL-NIBS ${ms.resourceId} (${ms.titleIast}, ${ms.manuscriptArchiveRef || ''})`,
          manuscriptNotesZh: `写本叶码摘录：${ms.diplomaticFolioExcerpt.slice(0, 200)}`,
          rawSnippet: `${ms.diplomaticFolioExcerpt}\n\n[Normalized IAST]\n${ms.normalizedIastExcerpt}`,
        },
        verses: isPureSutraOrCommentary
          ? []
          : buildStandardVerses(
              `db10-nibs-ms-${ms.resourceId}`,
              splitIastIntoVerseLines(iastText, 11),
              `出自 ALL-NIBS 梵文写本 ${ms.resourceId}《${ms.titleIast}》`,
              `From ALL-NIBS Sanskrit Manuscript ${ms.resourceId} (${ms.titleIast})`,
              `馆藏写本：${ms.manuscriptArchiveRef || ms.resourceId}`,
              undefined,
              {
                fieldSources: {
                  iast: hasNibsText ? 'db-original' : 'derived-reference',
                },
                diplomaticOriginal: cleanedDiplomatic,
              }
            ),
      },
    ];
  }),
];

// ============================================================================
// DB11: 柏林 IDP、法国国家图书馆 Pelliot / CEToM 与敦煌西域丝路文献 (T85 & ZW)
// ============================================================================
const DB11_ENTRIES: DharaniEntry[] = [
  ...DB11_IDP_DUNHUANG_CORPUS.idpRecords.map((rec): DharaniEntry => {
    const rawCandidate = (rec.normalizedMantraIast || '').trim();
    const cleanedCandidate = cleanAndExpandSanskritMantraIast(rawCandidate);
    const hasAuthenticMantra = Boolean(
      cleanedCandidate &&
        cleanedCandidate.length >= 12 &&
        !/^l\.\d+:\s*Section:/i.test(rawCandidate)
    );
    return {
      id: `db11-idp-${rec.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
      titleZh: `【DB11·IDP西域写卷】${rec.pressmark}《${rec.title}》`,
      titleSanskritIast: `${rec.title} (${rec.pressmark})`,
      titleEnglish: `IDP Silk Road Manuscript ${rec.pressmark}: ${rec.title}`,
      categoryId: 'global-12db-canon',
      taishoNo: `IDP ${rec.pressmark}`,
      translatorZh: `${rec.collectionSite} · 书体：${rec.scriptAndLanguage}`,
      sutraSourceZh: `International Dunhuang Project (IDP) Catalog (${rec.catalogShortref})`,
      deityZh: '丝绸之路西域婆罗谜字/古藏文写卷本尊',
      bijaIast: 'oṃ',
      meritsAndSummaryZh: `源自全球第 11 大数据库「国际敦煌项目 (IDP Berlin/BL) 与西域丝路写卷库」馆藏编号「${rec.pressmark}」（出土地/馆藏：${rec.collectionSite}，文字：${rec.scriptAndLanguage}，著录目录：${rec.catalogShortref}）。${rec.description}`,
      recitationTipsZh: hasAuthenticMantra
        ? `丝路写本外交转写：「${rec.diplomaticTransliteration || rawCandidate}」。系统已接入原卷 XML 目录全文与标准梵音对照。`
        : `本条为国际敦煌项目 (IDP) 西域写卷编目与残片外交转写档案（尚未提供完整梵文陀罗尼转写，严格遵循零伪造原则不拟构诵持行）。${rec.diplomaticTransliteration ? `残卷外交转写：「${rec.diplomaticTransliteration.slice(0, 180)}」` : ''}`,
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db11_idp_dunhuang',
        databaseBadgeZh: `DB11 · IDP ${rec.pressmark}`,
        gretilRawUrl: rec.sourceXmlUrl,
        editionCitation: `IDP Catalog ${rec.catalogShortref}: ${rec.pressmark} (${rec.title})`,
        manuscriptNotesZh: `${rec.collectionSite} | ${rec.scriptAndLanguage}`,
        rawSnippet: [rec.diplomaticTransliteration, rec.description].filter(Boolean).join('\n\n'),
      },
      verses: hasAuthenticMantra
        ? buildStandardVerses(
            `db11-idp-${rec.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
            splitIastIntoVerseLines(rawCandidate, 10),
            `出自西域丝路写本 ${rec.pressmark}《${rec.title}》`,
            `From IDP Silk Road Manuscript ${rec.pressmark} (${rec.title})`,
            `西域婆罗谜写卷外交转写：${rec.diplomaticTransliteration || '见原卷'}`,
            undefined,
            {
              fieldSources: {
                iast: 'db-original',
              },
              diplomaticOriginal: rec.diplomaticTransliteration || undefined,
            }
          )
        : [],
    };
  }),
  ...DB11_IDP_DUNHUANG_CORPUS.cetomRecords.map((cet): DharaniEntry => {
    const cetExt = cet as typeof cet & { normalizedIastLines?: string[] };
    const normLines = (cetExt.normalizedIastLines || [])
      .map((l) => cleanAndExpandSanskritMantraIast(l))
      .filter((s) => s.length >= 3);
    const rawLines =
      normLines.length > 0
        ? normLines
        : cet.diplomaticLines
            .map((l) => cleanAndExpandSanskritMantraIast(l.transliteration))
            .filter((s) => s.length >= 3);
    const hasCetomLines = rawLines.length > 0;
    const isStotraOrPureSutra = !/dhāraṇī|dharani|mantra/i.test(cet.genreAndSubject) && normLines.length === 0;
    const iastLines =
      rawLines.length >= 2
        ? rawLines
        : rawLines[0]
          ? splitIastIntoVerseLines(rawLines[0], 8)
          : [];

    const D = cet.diplomaticLines.length;
    const V = iastLines.length;
    const perVerseDiplomaticOriginal: Array<string | undefined> = [];
    const perVerseFieldSources: VerseFieldSources[] = [];
    const perVerseOriginalIastTokens: Array<string[] | undefined> = [];

    for (let vIdx = 0; vIdx < V; vIdx++) {
      if (!hasCetomLines || D === 0) {
        perVerseDiplomaticOriginal.push(undefined);
        perVerseFieldSources.push({ iast: 'derived-reference' });
        perVerseOriginalIastTokens.push(undefined);
        continue;
      }
      const dStart = D >= V ? Math.floor((vIdx * D) / V) : vIdx;
      const dEnd =
        D >= V ? Math.max(dStart + 1, Math.floor(((vIdx + 1) * D) / V)) : dStart + 1;
      const bucketLines =
        D >= V
          ? cet.diplomaticLines.slice(dStart, dEnd)
          : cet.diplomaticLines[vIdx]
            ? [cet.diplomaticLines[vIdx]]
            : [];
      const dipText = bucketLines.map((l) => `[${l.lineNum}] ${l.transliteration}`).join(' ');
      perVerseDiplomaticOriginal.push(dipText || undefined);

      if (normLines.length === 0) {
        perVerseFieldSources.push({ iast: 'db-original' });
        perVerseOriginalIastTokens.push(undefined);
        continue;
      }

      const cleanVerseIast = iastLines[vIdx].replace(/\s+/g, ' ').trim();
      const dipCandidates = extractDiplomaticSanskritCandidates(dipText);
      const matchRes = matchIastOriginalAksharaFlags(cleanVerseIast, dipCandidates);
      const hasLacunaOrRestoration = bucketLines.some((l) =>
        /\/\/\/|\.\.|[\[\]()]/.test(l.transliteration)
      );

      if (matchRes.aksharaFlags.length > 0 && matchRes.aksharaFlags.every(Boolean) && !hasLacunaOrRestoration) {
        perVerseFieldSources.push({ iast: 'db-original' });
        perVerseOriginalIastTokens.push(undefined);
      } else if (matchRes.matchedTokenIndices.length > 0 && matchRes.aksharaFlags.some(Boolean)) {
        const matchedTokens = Array.from(
          new Set(matchRes.matchedTokenIndices.map((mi) => dipCandidates[mi]).filter(Boolean))
        );
        perVerseFieldSources.push({ iast: 'mixed' });
        perVerseOriginalIastTokens.push(matchedTokens);
      } else {
        perVerseFieldSources.push({ iast: 'derived-reference' });
        perVerseOriginalIastTokens.push(undefined);
      }
    }

    return {
      id: `db11-cetom-${cet.cetomId}`,
      titleZh: `【DB11·CEToM龟兹梵本】${cet.shelfmark}（${cet.findspot}出土·${cet.genreAndSubject}）`,
      titleSanskritIast: `CEToM ${cet.shelfmark} (${cet.genreAndSubject})`,
      titleEnglish: `CEToM Silk Road Brāhmī Manuscript: ${cet.shelfmark} (${cet.findspot})`,
      categoryId: 'global-12db-canon',
      taishoNo: `CEToM ${cet.cetomId}`,
      translatorZh: `${cet.repository} · 出土地：${cet.findspot} (${cet.script})`,
      sutraSourceZh: `University of Vienna CEToM (${cet.shelfmark})`,
      deityZh: cet.genreAndSubject,
      bijaIast: 'hrīḥ',
      meritsAndSummaryZh: `源自维也纳大学 CEToM 西域写本库「${cet.shelfmark}」（馆藏：${cet.repository}，出土地：新疆${cet.findspot}石窟，书体：${cet.script}）。`,
      recitationTipsZh: '此为西域北道婆罗谜字（North Turkestan Brāhmī）考古出土残叶之逐行外交释读，可直接查阅写卷全文。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db11_idp_dunhuang',
        databaseBadgeZh: `DB11 · CEToM ${cet.cetomId}`,
        cbetaOnlineUrl: cet.sourceUrl,
        editionCitation: `CEToM ${cet.cetomId}: ${cet.shelfmark} (${cet.findspot}, ${cet.script})`,
        manuscriptNotesZh: cet.diplomaticLines.map((l) => `[${l.lineNum}] ${l.transliteration}`).join(' | '),
        rawSnippet: cet.diplomaticLines.map((l) => `[${l.lineNum}] ${l.transliteration}`).join('\n'),
      },
      verses: isStotraOrPureSutra
        ? []
        : buildStandardVerses(
            `db11-cetom-${cet.cetomId}`,
            iastLines,
            `出自西域${cet.findspot}出土婆罗谜写卷 ${cet.shelfmark}`,
            `From CEToM Manuscript ${cet.shelfmark} (${cet.findspot})`,
            cet.diplomaticLines[0] ? `写卷残叶原貌 [${cet.diplomaticLines[0].lineNum}]: ${cet.diplomaticLines[0].transliteration}` : undefined,
            undefined,
            {
              perVerseFieldSources,
              perVerseDiplomaticOriginal,
              perVerseOriginalIastTokens,
            }
          ),
    };
  }),
  ...(DB11_IDP_DUNHUANG_CORPUS.cbetaDunhuangRecords || []).map((rec): DharaniEntry => {
    const excerpts = (rec.dharaniExcerptsZh || []).map((s) => s.trim()).filter(Boolean);
    const hasDharanis = excerpts.length > 0;
    const entryId = `db11-dunhuang-${rec.xmlId}`;
    return {
      id: entryId,
      titleZh: `【DB11·敦煌遗书】《${rec.title}》(${rec.xmlId})`,
      titleSanskritIast: `Dunhuang ${rec.xmlId}: ${rec.title}`,
      titleEnglish: `CBETA Dunhuang Scripture ${rec.xmlId}: ${rec.title} (${rec.collection})`,
      categoryId: 'global-12db-canon',
      taishoNo: rec.xmlId,
      translatorZh: `${rec.collection} · 写卷证本：${rec.manuscriptWitnesses.join('、') || '敦煌遗书'}`,
      sutraSourceZh: `${rec.collection}《${rec.title}》(${rec.xmlId})`,
      deityZh: rec.title,
      bijaIast: 'oṃ',
      meritsAndSummaryZh: `源自全球第 11 大数据库「CBETA 敦煌古逸部 (T85) 与藏外佛教文献 (ZW)」《${rec.title}》（${rec.xmlId}，所据敦煌写卷：${rec.manuscriptWitnesses.join('、') || '原卷校录'}）。${hasDharanis ? `本卷同时包含原典全文与 ${excerpts.length} 段陀罗尼咒文。` : '本卷为敦煌纯经文写本，已直接开启原卷全文阅读。'}`,
      recitationTipsZh: hasDharanis
        ? `原卷汉译陀罗尼摘录：「${excerpts[0]}」。下方同时展示完整 CBETA 敦煌经文原文与咒语栏。`
        : '本卷不含独立陀罗尼咒句，页面已自动隐藏陀罗尼栏目并直接展开敦煌经文全文。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db11_idp_dunhuang',
        databaseBadgeZh: `DB11 · 敦煌 ${rec.xmlId}`,
        cbetaId: rec.xmlId,
        cbetaRawXmlUrl: rec.sourceUrl,
        cbetaOnlineUrl: `https://cbetaonline.dila.edu.tw/zh/${rec.xmlId}`,
        editionCitation: `CBETA ${rec.collection} ${rec.xmlId}《${rec.title}》`,
        manuscriptNotesZh: `敦煌/藏外写卷证本：${rec.manuscriptWitnesses.join(' | ') || rec.xmlId}`,
        rawSnippet: excerpts.join('\n') || rec.inlineNotes.join('\n') || `《${rec.title}》(${rec.xmlId})`,
      },
      verses: hasDharanis
        ? excerpts.map((zhText, idx) => ({
            id: `${entryId}-v${idx + 1}`,
            index: idx + 1,
            iast: '',
            classicalTranslitZh: zhText,
            modernPhoneticZh: '',
            meaningZh: `CBETA 敦煌/藏外写本《${rec.title}》（${rec.xmlId}）古汉语音译陀罗尼原载（本典未附梵文母本，谨依原卷汉译示现，零伪造梵文）。`,
            meaningEn: `Classical Chinese phonetic dhāraṇī from CBETA Dunhuang manuscript ${rec.xmlId} (${rec.title}); no Sanskrit witness attached.`,
            tangNoteZh:
              rec.inlineNotes[idx] ||
              rec.inlineNotes[0] ||
              `敦煌写本《${rec.title}》(${rec.xmlId})：${rec.manuscriptWitnesses.join('、')}`,
            words: [],
            fieldSources: {
              iast: 'derived-reference' as const,
              siddham: 'derived-reference' as const,
              devanagari: 'derived-reference' as const,
              classicalTranslitZh: 'db-original' as const,
              modernPhoneticZh: 'derived-reference' as const,
              ipa: 'derived-reference' as const,
              prosody: 'derived-reference' as const,
              meaningZh: 'derived-reference' as const,
              meaningEn: 'derived-reference' as const,
              words: 'derived-reference' as const,
            },
          }))
        : [],
    };
  }),
];

// ============================================================================
// DB12: Muktabodha 密续电子库、ERC DHARMA《金刚顶经》校勘本与牛津 OCHS 种子字辞典
// ============================================================================
const DB12_ENTRIES: DharaniEntry[] = [
  ...DB12_MUKTABODHA_OCHS_CORPUS.dharmaEditions.flatMap((ed): DharaniEntry[] => {
    const narrativeProseRe =
      /(?<![\p{L}\p{M}])(?:evam\s+āha|āsur\s+iti|sthāpayet|sthāpyaḥ|māvartayet|abhiṣiktaḥ|aibhiṣiktaḥ)(?![\p{L}\p{M}])/iu;
    const seenNormalized = new Set<string>();
    const standaloneMantras: string[] = [];

    for (const rawM of ed.extractedMantrasIast || []) {
      const stripped = rawM
        .replace(/m\s*īty\s+anena\b[\s\S]*$/i, 'mi')
        .replace(/\s*\bity\s+anena\b[\s\S]*$/i, '')
        .replace(/\s*\|\s*iti\s*$/i, '')
        .replace(/\s+\biti\s*$/i, '')
        .trim();
      if (!stripped || narrativeProseRe.test(stripped)) continue;
      if (!/^(?:oṃ|om|namo|namaḥ|nama)(?![\p{L}\p{M}])/iu.test(stripped)) continue;
      const clean = cleanAndExpandSanskritMantraIast(stripped);
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seenNormalized.has(key)) continue;
      seenNormalized.add(key);
      standaloneMantras.push(clean);
    }

    if (standaloneMantras.length === 0) {
      const fallbackRaw = [ed.extractedMantrasIast?.[0], ed.textExcerptIast]
        .filter(Boolean)
        .join(' | ');
      const cleanedFallback = cleanAndExpandSanskritMantraIast(fallbackRaw);
      if (cleanedFallback) standaloneMantras.push(cleanedFallback);
    }

    const isStts = ed.id === 'stts_crited';
    const total = standaloneMantras.length;
    return standaloneMantras.map((mantraText, mIdx): DharaniEntry => {
      const entryId =
        mIdx === 0 ? `db12-dharma-${ed.id}` : `db12-dharma-${ed.id}-m${mIdx + 1}`;
      const hasDharmaText = Boolean(cleanAndExpandSanskritMantraIast(mantraText));
      const iastLines = splitIastIntoVerseLines(mantraText, 11);
      const suffixZh = total > 1 ? ` · 第 ${mIdx + 1}/${total} 则独立真言` : '';
      return {
        id: entryId,
        titleZh: `【DB12·DHARMA密续校勘】《${ed.titleSanskrit}》${suffixZh}（${ed.editors}）`,
        titleSanskritIast: `${ed.titleSanskrit}${total > 1 ? ` [${mIdx + 1}/${total}]` : ''}`,
        titleEnglish: `ERC DHARMA Critical Edition: ${ed.titleSanskrit}${total > 1 ? ` (Mantra ${mIdx + 1}/${total})` : ''}`,
        categoryId: 'global-12db-canon',
        taishoNo: isStts
          ? `DHARMA ${ed.id} · 对勘 T18n0865/0866`
          : `DHARMA ${ed.id} · 阿难陀蘖婆曼荼罗仪轨`,
        translatorZh: `ERC DHARMA 校勘本 (${ed.editors})`,
        sutraSourceZh: `ERC DHARMA Tantric Critical Editions (${ed.titleSanskrit})`,
        deityZh: isStts ? '金刚界大曼荼罗五部如来总持' : '一切金刚出现曼荼罗仪轨诸尊总持',
        bijaIast: 'hūṃ',
        meritsAndSummaryZh: isStts
          ? `源自全球第 12 大数据库「ERC DHARMA 密续校勘库」《${ed.titleSanskrit}》（校勘学者：${ed.editors}，全本 ${ed.charCount.toLocaleString()} 字符）。《一切如来真实摄大乘现证三昧大教王经 (Sarvatathāgatatattvasaṅgraha, STTS)》即唐代不空、金刚智所译《金刚顶经》(T18n0865/0866) 之核心梵文母本。${total > 1 ? `此为本经第 ${mIdx + 1}/${total} 则独立心印真言（一咒一篇严格分立）。` : ''}`
          : `源自全球第 12 大数据库「ERC DHARMA 密续校勘库」《${ed.titleSanskrit}》（阿难陀蘖婆 Ānandagarbha 撰，校勘学者：${ed.editors}，全本 ${ed.charCount.toLocaleString()} 字符），为瑜伽部金刚界大曼荼罗修法仪轨权威梵文校勘本。${total > 1 ? `此为本仪轨第 ${mIdx + 1}/${total} 则独立心印真言（一咒一篇严格分立）。` : ''}`,
        recitationTipsZh: isStts
          ? '此为瑜伽部根本大教王《金刚顶经 (STTS)》梵文原典心印真言，可直接在页面内调阅全书梵文校勘母本。'
          : '此为阿难陀蘖婆《一切金刚出现曼荼罗仪轨 (Sarvavajrodayā)》梵文原典心印真言，可直接在页面内调阅全书梵文校勘母本。',
        provenance: {
          sourceType: 'GLOBAL-12DB',
          databaseId: 'db12_muktabodha_ochs',
          databaseBadgeZh: `DB12 · DHARMA ${ed.id}`,
          gretilRawUrl: ed.rawTextUrl,
          editionCitation: `ERC DHARMA Critical Edition: ${ed.titleSanskrit} (ed. ${ed.editors})`,
          manuscriptNotesZh: `全书共 ${ed.charCount.toLocaleString()} 字符，已按一咒一篇独立收录原典真言并支持原卷直读。`,
          rawSnippet: ed.textExcerptIast || mantraText,
        },
        verses: buildStandardVerses(
          entryId,
          iastLines,
          `出自 ERC DHARMA 校勘本《${ed.titleSanskrit}》`,
          `From ERC DHARMA Critical Edition of ${ed.titleSanskrit} (${ed.editors})`,
          undefined,
          undefined,
          {
            fieldSources: {
              iast: hasDharmaText ? 'db-original' : 'derived-reference',
            },
          }
        ),
      };
    });
  }),
  ...DB12_MUKTABODHA_OCHS_CORPUS.ochsLexiconManuscripts.map((ochs): DharaniEntry => {
    const validOchsVerses = ochs.verses
      .map((v) => ({
        raw: v,
        cleanLine: cleanAndExpandSanskritMantraIast(v.sanskritIast),
      }))
      .filter((x) => Boolean(x.cleanLine));
    return {
      id: `db12-ochs-${ochs.slug}`,
      titleZh: `【DB12·牛津OCHS辞典】《${ochs.titleSanskrit}》(OCHS #${ochs.ochsNumber} · 种子字隐语辞书全本 ${validOchsVerses.length} 颂)`,
      titleSanskritIast: `${ochs.titleSanskrit} (OCHS #${ochs.ochsNumber})`,
      titleEnglish: `Oxford OCHS Tantric Bīja Lexicon #${ochs.ochsNumber}: ${ochs.titleSanskrit}`,
      categoryId: 'global-12db-canon',
      taishoNo: `Oxford OCHS #${ochs.ochsNumber}`,
      translatorZh: '英国牛津大学印度学研究中心 (OCHS) 密续写本库',
      sutraSourceZh: `Oxford Centre for Hindu Studies (OCHS) Manuscript #${ochs.ochsNumber} (${validOchsVerses.length} verses)`,
      deityZh: '密续种子字 (Bīja) 隐语破译总持',
      bijaIast: ochs.verses[0]?.targetBijaSyllables?.[0] || 'hrīṃ',
      meritsAndSummaryZh: `源自全球第 12 大数据库「英国牛津大学 OCHS 密续种子字辞典写本库」第 #${ochs.ochsNumber} 号《${ochs.titleSanskrit}》（全本完整收录 ${validOchsVerses.length} 颂，零截断）。专门破译梵文密咒中单字种子字（Ekākṣara / Bīja）与密码隐语（Uddhāra）。`,
      recitationTipsZh: '页面内嵌原卷全文面板已收录牛津 OCHS 全本梵文颂词与种子字对应标注。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db12_muktabodha_ochs',
        databaseBadgeZh: `DB12 · 牛津 OCHS #${ochs.ochsNumber}`,
        cbetaOnlineUrl: ochs.sourceUrl,
        editionCitation: `Oxford Centre for Hindu Studies (OCHS) #${ochs.ochsNumber}: ${ochs.titleSanskrit}`,
        manuscriptNotesZh: `涵盖核心种子字：${Array.from(new Set(ochs.verses.flatMap((v) => v.targetBijaSyllables))).join(', ')}`,
        rawSnippet: ochs.verses
          .map(
            (v) =>
              `[Verse ${v.verseNumber}${v.targetBijaSyllables.length ? ` · ${v.targetBijaSyllables.join(', ')}` : ''}] ${v.sanskritIast}`
          )
          .join('\n'),
      },
      verses: validOchsVerses.map(({ raw: v, cleanLine }, idx) => {
        const sem = translateSanskritVerse(cleanLine);
        const bijaBadge =
          v.targetBijaSyllables.length > 0
            ? `【所释种子字：${v.targetBijaSyllables.join('、')}】`
            : '';
        return createLazyVerse({
          id: `db12-ochs-${ochs.slug}-v${idx + 1}`,
          index: idx + 1,
          iast: cleanLine,
          meaningZh: `${bijaBadge}${sem.meaningZh}`,
          meaningEn: sem.meaningEn,
          tangNoteZh: `牛津 OCHS #${ochs.ochsNumber}《${ochs.titleSanskrit}》第 ${v.verseNumber} 颂 (${v.chapterOrSection || `Verse ${v.verseNumber}`})`,
        });
      }),
    };
  }),
  ...DB12_MUKTABODHA_OCHS_CORPUS.muktabodhaTexts.map((mb): DharaniEntry => {
    const rawMb =
      mb.extractedSeedDefinitions && mb.extractedSeedDefinitions.length >= 2
        ? mb.extractedSeedDefinitions.join(' | ')
        : [mb.extractedSeedDefinitions?.[0], mb.textExcerptIast].filter(Boolean).join(' | ');
    const hasMbText = Boolean(cleanAndExpandSanskritMantraIast(rawMb));
    const iastLines = splitIastIntoVerseLines(rawMb, 11);
    const isBuddhistMb = mb.tradition === 'Vajrayāna-Buddhist';
    const isSaivaMb = mb.tradition === 'Śaiva-Siddhānta';
    const mbBija = isBuddhistMb ? 'hūṃ' : isSaivaMb ? 'oṃ' : 'krīṃ';
    return {
      id: `db12-muktabodha-${mb.catalogNo}`,
      titleZh: `【DB12·Muktabodha密续】《${mb.uniformTitle}》(${mb.catalogNo} · ${mb.author || '古印阿闍梨'})`,
      titleSanskritIast: `${mb.uniformTitle} (${mb.mainTitle})`,
      titleEnglish: `Muktabodha Digital Library ${mb.catalogNo}: ${mb.uniformTitle}`,
      categoryId: 'global-12db-canon',
      taishoNo: `Muktabodha ${mb.catalogNo}`,
      translatorZh: `${mb.author || '古印度密续论师'} 撰 · Muktabodha 数字化`,
      sutraSourceZh: `Muktabodha Indological Research Institute (${mb.catalogNo} · ${mb.tradition})`,
      deityZh: mb.uniformTitle,
      bijaIast: mbBija,
      meritsAndSummaryZh: `源自全球第 12 大数据库「Muktabodha 密续电子文献库（外部总目 499 部，本库精选全文收录 10 部）」馆藏编号 ${mb.catalogNo}《${mb.uniformTitle}》（传承：${mb.tradition}，共 ${mb.charCount.toLocaleString()} 字符）。`,
      recitationTipsZh: isBuddhistMb
        ? '此为古印度佛教金刚乘原典（Advayavajrasaṃgraha），支持直接查阅全本梵文原文。'
        : '此为古印度比较密续传统（湿婆派 / 性力派 / 种子字辞典，供语音与种子字比较考证）原典，支持直接查阅全本梵文原文。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db12_muktabodha_ochs',
        databaseBadgeZh: `DB12 · Muktabodha ${mb.catalogNo}`,
        gretilRawUrl: mb.rawTextUrl,
        editionCitation: `Muktabodha Digital Library ${mb.catalogNo}: ${mb.uniformTitle} (${mb.author || 'Anon.'})`,
        manuscriptNotesZh: `传承流派：${mb.tradition} | 全本字数：${mb.charCount.toLocaleString()} 字符`,
        rawSnippet: mb.textExcerptIast,
      },
      verses: buildStandardVerses(
        `db12-muktabodha-${mb.catalogNo}`,
        iastLines,
        `出自 Muktabodha 密续文库 ${mb.catalogNo}《${mb.uniformTitle}》`,
        `From Muktabodha Digital Library ${mb.catalogNo} (${mb.uniformTitle})`,
        undefined,
        undefined,
        {
          fieldSources: {
            iast: hasMbText ? 'db-original' : 'derived-reference',
          },
        }
      ),
    };
  }),
];

export const TWELVE_DATABASES_ADAPTED_DHARANIS: DharaniEntry[] = [
  ...DB1_ENTRIES,
  ...DB2_ENTRIES,
  ...DB3_ENTRIES,
  ...DB4_ENTRIES,
  ...DB5_ENTRIES,
  ...DB6_ENTRIES,
  ...DB7_ENTRIES,
  ...DB8_ENTRIES,
  ...DB9_ENTRIES,
  ...DB10_ENTRIES,
  ...DB11_ENTRIES,
  ...DB12_ENTRIES,
];
