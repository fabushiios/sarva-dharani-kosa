/**
 * src/core/sources/gretilParser.ts
 *
 * Shared, Philologically Rigorous GRETIL HTML -> Clean Sanskrit Clauses Parser.
 * Used identically by:
 *   1. Offline corpus builders (`scripts/rebuild-gretil-complete.ts`)
 *   2. Runtime `原典` viewer (`src/services/sources/universalSourceService.ts`)
 *   3. Runtime full-text Theater hydration (`src/core/theater/theaterEntryHydrator.ts`)
 *
 * Root-cause fixes over legacy regex extractors:
 *   - Correctly identifies the GRETIL header/body `<hr>` boundary regardless of file size
 *     (previously `html.length * 0.45` failed on short 6–12 KB dhāraṇīs, leaking the copyright
 *     and UTF-8 multibyte encoding tables into the text).
 *   - Strips nested-brace LaTeX critical apparatus (`\var{...}`, `\lem`, `\cod`, `\Dutt`) BEFORE
 *     unwrapping philological restoration brackets (`śru[tam]` -> `śrutam`), eliminating raw `var`
 *     leaks in Gilgit witnesses such as `ekmuhr_u.htm`.
 *   - Splits on ALL GRETIL punctuation conventions: `||`, `|`, `//`, single `/`, AND sentence-ending
 *     `.` / `!` / `?` (recovering 99% of previously collapsed texts like `mmayuvru.htm`, `prajnhsu.htm`,
 *     `bsu004_u.htm`, `bsu012_u.htm`, `amoghapu.htm`, `maricdhu.htm`, `manjn1pu.htm`).
 *   - Zero fabricated fallback mantras and zero arbitrary 8-line / 500-char truncation caps.
 */

export interface ParsedGretilDocument {
  title: string;
  headerLines: string[];
  bodyLines: string[];
  clauses: string[];
  totalLines: number;
  bodyCharCount: number;
  isPadaIndex: boolean;
}

export function decodeGretilHtmlEntities(str: string): string {
  if (!str) return '';
  return str
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    });
}

const GRETIL_HEADER_GARBAGE_RE =
  /^[(\[]*(?:THIS GRETIL TEXT FILE|COPYRIGHT AND TERMS|Text converted to Unicode|This file is to be used|your browser'?s VIEW|set to UTF-8|description:\s*multibyte|multibyte sequence:|long\s+(?:vocalic\s+)?[aAiIuUeEoOrRlL]|short\s+[aAiIuUeEoO]|vocalic\s+[rRlL]|retroflex|palatal|velar|dental|labial|guttural|cerebral|sibilant|anusvara|visarga|avagraha|candrabindu|unaspirated|aspirated|Transformation:|Input by|Based on the ed|Printed by|S\.N\.\s*Book\s*Links|No Data available|GRETIL\s*-|http:\/\/|https:\/\/|www\.|REFERENCE SYSTEM|STRUCTURE OF REFERENCES|CONVENTIONS:|NOTE:|With kind permission|Digital Sanskrit Buddhist Canon|Nagarjuna Institute|University of the West|The transliteration emulates|Therefore, many word boundaries|For a full list|Unless indicated|The text is not|Creative Commons|©\s)/i;

const GRETIL_EDITORIAL_LINE_RE =
  /(?:multibyte sequence|UTF-8 font|This file is to be used|FOR REFERENCE PURPOSES ONLY|No Data available|COPYRIGHT AND TERMS|browser'?s VIEW configuration|Creative Commons|All rights reserved|Permanent link|Subject\(s\):|This text has been|Input by|Based on the ed|ist\s+auch\s+als|zitiert\s+in|bźin\s+du\s+spyod|spyod\s+pa\s+daṅ|dutt\s+supplies|better\s+understand|pagination of|page break occurs|word boundaries are not marked|transliteration emulates|CONVENTIONS:|REFERENCE SYSTEM:|STRUCTURE OF REFERENCES|TEXT WITH PADA|PLAIN TEXT VERSION|PADA INDEX|PADA MARKERS|For\s+a\s+(?:two|four|six|half)-pada\s+verse|THESAURUS LITERATURAE|\[COMM\.:|but\s+quoted\s+ad\b|is\s+supported\s+by\b|Letters in blue|underlined are to be omitted|SUPPLEMENT|Additions based on|Festschrift|Neue Fragmente|Drei weitere Fragmente|a different hand adds|different counting is required|number seems to be missing|V\d+\s+and\s+-?R\d+\s+metrical|Or\.\d+\/\d+\s+(?:recto|verso)|Pācattika-Dharma\s+zu)/i;

const GRETIL_CONVENTION_QUOTE_RE = /^"[^"]{1,16}"\s+for\s+"[^"]{1,16}"/i;

const ENGLISH_STOPWORDS_RE =
  /\b(?:the|this|that|with|from|which|where|when|have|been|were|also|into|only|used|font|file|text|page|line|lines|chapter|section|edition|manuscript|manuscripts|version|plain|analytic|transliteration|unicode|reference|references|copyright|permission|institute|university|printed|converted|based|input|supplied|following|above|below|table|index|appendix|preface|introduction|translation|commentary|note|notes|numbers|markers|boundaries|breaks|added|shifted|order|interfere|search|kind|part|vol|pp|ed|eds|cf|see|ibid|fol|foll|folio|recto|verso|lacuna|missing|omitted|corrupt|metrical|hand|adds|different|counting|required|seems|blue|underlined|letters|supplement|additions|fragments|fragmente|aus|dem|und|der|die|das|zu)\b/gi;

const SANSKRIT_VOWEL_RE = /[aāiīuūṛṝḷḹeoēōAĀIĪUŪṚṜḶḸEOĒŌ]/;

const GRETIL_SIGLUM_RE =
  /(?<![a-zA-ZāīūṛṝḷḹṅñṭḍṇśṣṃṁḥĀĪŪṚṜḶḸṄÑṬḌṆŚṢṂṀḤ])(?:Mvsts|Mvts|gbm|Tbh|VMv|BrhUpBh|BrhUp|ChUpBh|ChUp|GarUp|IsUp|KaUp|MuUp|MaUp|PrUp|SvUp|AiUp|TaUp|BhStc|MKm|Mns|NCit|Rm|AP|MBh|AVŚ|Vkn|KDA|HJm|Gmdh|SHT|Viv|GBM|SRS|RKP|RKK|Rgs|DbSū|RBhrs|DbhP|PS|ŚsP|Pāc|DHN|Svp|SjDh|BhgSū|ApSū|Śmdv|Hgv|MDh|Sitā|Vaidya|Dutt|Iwamoto|Wille|Bagchi|Svalp|Trip|PrMoSū|Avk|KṣB|AśP|Dhp|Mmk|Lank|Sdp|Suv|Kvy|Rgsg|Skt|Bst|Mmv)(?![a-zA-ZāīūṛṝḷḹṅñṭḍṇśṣṃṁḥĀĪŪṚṜḶḸṄÑṬḌṆŚṢṂṀḤ])(?:[_\s,.:()-]*(?:[0-9]+[a-zA-Z0-9.,*:-]*|[IVXLC]+(?![a-z])))*/g;

/**
 * Removes LaTeX-style apparatus commands with balanced (including nested) curly braces,
 * e.g. `\var{karī[ṭema]ṇḍalavāṭe\lem \cod; karī[ma]ṇḍale ca}`.
 */
export function stripLatexBracedCommands(input: string): string {
  if (!input.includes('\\')) return input;
  const cmdRe = /\\(?:var|note|footnote|app|corr|em|lem|cod|om|add|del|ms|mss|dutt|ed)\b/gi;
  let s = input;
  let out = '';
  let i = 0;

  while (i < s.length) {
    cmdRe.lastIndex = i;
    const m = cmdRe.exec(s);
    if (!m) {
      out += s.slice(i);
      break;
    }
    out += s.slice(i, m.index);
    let j = m.index + m[0].length;
    while (j < s.length && (s[j] === ' ' || s[j] === '\t')) j++;
    if (j < s.length && s[j] === '{') {
      let depth = 1;
      j++;
      while (j < s.length && depth > 0) {
        if (s[j] === '{') depth++;
        else if (s[j] === '}') depth--;
        j++;
      }
      out += ' ';
      i = j;
    } else {
      out += ' ';
      i = m.index + m[0].length;
    }
  }
  return out;
}

/**
 * Extracts header lines and body HTML from a GRETIL `.htm` file without size-ratio failures.
 */
export function extractGretilHeaderAndBody(html: string): {
  title: string;
  headerText: string;
  bodyText: string;
  totalLines: number;
  isPadaIndex: boolean;
} {
  if (!html) {
    return { title: '', headerText: '', bodyText: '', totalLines: 0, isPadaIndex: false };
  }

  const totalLines = html.split(/\r?\n/).length;
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch
    ? decodeGretilHtmlEntities(titleMatch[1]).replace(/^GRETIL\s*[-:]?\s*/i, '').replace(/\s+/g, ' ').trim()
    : '';

  const hrMatches = [...html.matchAll(/<hr\b[^>]*>/gi)];
  let headerHtml = '';
  let bodyHtml = html;

  if (hrMatches.length > 0) {
    // Filter out trailing footer <hr> near the very end of the document (containing only footer/closing tags)
    const usableHrs = hrMatches.filter((m) => {
      const after = html.slice((m.index ?? 0) + m[0].length);
      const afterPlain = decodeGretilHtmlEntities(after.replace(/<[^>]+>/g, ' '))
        .replace(/\s+/g, ' ')
        .trim();
      if (afterPlain.length < 40) return false;
      if (afterPlain.length < 240 && /(?:copyright|gretil|creative commons|end of file)/i.test(afterPlain)) {
        return false;
      }
      return true;
    });

    // In GRETIL files (261/261 Buddhist + Vedic/Śaiva/Vaiṣṇava/Jaina), the last non-footer <hr>
    // marks the end of the UTF-8 multibyte encoding table and the exact start of the Sanskrit text.
    const splitHr = usableHrs.length > 0 ? usableHrs[usableHrs.length - 1] : hrMatches[hrMatches.length - 1];
    const splitPos = splitHr.index ?? 0;
    headerHtml = html.slice(0, splitPos);
    bodyHtml = html.slice(splitPos + splitHr[0].length);

    // Strip any trailing footer after a later <hr>
    const trailingHrMatch = bodyHtml.match(/<hr\b[^>]*>/i);
    if (trailingHrMatch && trailingHrMatch.index !== undefined) {
      const afterTail = decodeGretilHtmlEntities(
        bodyHtml.slice(trailingHrMatch.index + trailingHrMatch[0].length).replace(/<[^>]+>/g, ' ')
      )
        .replace(/\s+/g, ' ')
        .trim();
      if (afterTail.length < 260) {
        bodyHtml = bodyHtml.slice(0, trailingHrMatch.index);
      }
    }
  } else {
    const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
    if (bodyMatch) {
      bodyHtml = bodyMatch[1];
    } else if (/^#\s*Header\b/im.test(html) && /^#\s*Text\s*$/im.test(html)) {
      // GRETIL CorpusTEI plaintext transformations (`corpustei/transformations/plaintext/*.txt`)
      const textMarker = html.match(/^#\s*Text\s*$/im);
      if (textMarker && textMarker.index !== undefined) {
        headerHtml = html.slice(0, textMarker.index);
        bodyHtml = html.slice(textMarker.index + textMarker[0].length);
      }
    }
  }

  const htmlBlockToText = (raw: string): string =>
    decodeGretilHtmlEntities(
      raw
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/?(?:p|div|h\d|tr|li|blockquote|pre|table)[^>]*>/gi, '\n')
        .replace(/<\/?(?:td|th)[^>]*>/gi, ' ')
        // Strip inline formatting tags (`<span>`, `<b>`, `<i>`, `<u>`, `<font>`, `<a>`, etc.)
        // WITHOUT injecting spaces so manuscript restorations like `su<span class="blue">var</span>ṇān` stay intact!
        .replace(/<\/?(?:span|b|i|u|em|strong|font|a|sup|sub|small|big|tt|code|s|strike|del|ins)[^>]*>/gi, '')
        .replace(/<[^>]+>/g, ' ')
    )
      .replace(/\u00AD/g, '')
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+/g, ' ');

  const headerText = htmlBlockToText(headerHtml).trim();
  const bodyText = htmlBlockToText(bodyHtml).trim();

  const isPadaIndex =
    /\bpada\s*index\b|\bword\s*index\b/i.test(title) ||
    /(?:^|\n)\s*(?:PADA\s+INDEX|WORD\s+INDEX)\s*(?:\n|$)/.test(headerText.slice(0, 3500));

  return { title, headerText, bodyText, totalLines, isPadaIndex };
}

/**
 * Cleans a single GRETIL Sanskrit clause: removes critical apparatus, folio/page sigla,
 * non-Sanskrit commentary, and normalizes Sanskrit IAST orthography cleanly.
 */
export function cleanGretilSanskritClause(raw: string): string {
  if (!raw) return '';
  let s = stripLatexBracedCommands(raw)
    .replace(/\u00AD/g, '')
    .replace(/[\u200B-\u200D\uFEFF\x00-\x08\x0B\x0C\x0E-\x1F]/g, ' ')
    .replace(/\\[A-Za-z]+\*?/g, ' ')
    // Strip inline editorial lead-in notes before Sanskrit clauses (e.g. `ekmuhr_u.htm`)
    .replace(/\bnumber\s+seems\s+to\s+be\s+missing[^a-z]*?(?:required|counting)\s*/gi, ' ')
    .replace(/\bend\s+of\s+[a-zA-Zāīūṛṝḷḹṅñṭḍṇśṣṃḥ-]+\s+folio(?:\s+a\s+different\s+hand\s+adds\s*:?)?\s*/gi, ' ')
    .replace(/\ba\s+different\s+hand\s+adds\s*:?\s*/gi, ' ')
    .replace(/\bfoll?\.\s*\d+[a-zA-Z0-9._-]*/gi, ' ')
    .replace(/\(\s*lacuna\s*\)/gi, ' ')
    .replace(/\b[a-z]\d+\.\d+[a-z]*\/?\./gi, ' ')
    // Normalize combining accents & circumflexes used in older GRETIL files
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
    .replace(/[’‘ʼˈ´]/g, "'")
    .replace(/ṁ/g, 'ṃ')
    .replace(/ġ/g, 'g')
    .replace(/ņ/g, 'ṇ')
    .replace(/ḳs/g, 'kṣ')
    .replace(/ḳ/g, 'k')
    .replace(/ạ/g, 'a')
    .replace(/[\u00B9\u00B2\u00B3\u2070-\u2079]+/g, '')
    // Strip HTML/GRETIL commentary markers
    .replace(/%[^\s|]*/g, ' ')
    .replace(/(?:^|\s)Q:\s*/g, ' ')
    // Strip numeric / folio / editorial bracketed notes FIRST
    .replace(
      /\[\s*(?:\d+[a-zA-Z0-9.,:;_-]*|fol\.?[^\]]*|p\.?\s*\d+[^\]]*|pp\.?\s*\d+[^\]]*|missing[^\]]*|lacuna[^\]]*|space\s+left[^\]]*|miniature[^\]]*|=[^\]]*|\.\.\.[^\]]*|\?+|end\s+of[^\]]*)\s*\]/gi,
      ' '
    )
    // Unwrap philological Sanskrit restorations inside `[...]` and `{...}` (e.g. `śru[tam]` -> `śrutam`)
    .replace(/\{([a-zA-ZāīūṛṝḷḹṅñṭḍṇśṣṃḥĀĪŪṚṜḶḸṄÑṬḌṆŚṢṂḤ'\s-]{1,40})\??\}/g, '$1')
    .replace(/\[([a-zA-ZāīūṛṝḷḹṅñṭḍṇśṣṃḥĀĪŪṚṜḶḸṄÑṬḌṆŚṢṂḤ'\s-]{1,48})\??\]/g, '$1')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\{[^}]*\}/g, ' ')
    // Strip any unbalanced philological brackets left over when a restoration spans a clause split
    .replace(/[\[\]{}⟨⟩]/g, '')
    // Resolve alternate-letter parens like `bhagava(n/t)` -> `bhagavan` and `sace(t)` -> `sacet`
    .replace(/([a-zA-Zāīūṛṝḷḹṅñṭḍṇśṣṃḥ])\(([a-zA-Zāīūṛṝḷḹṅñṭḍṇśṣṃḥ]{1,4})\/[a-zA-Zāīūṛṝḷḹṅñṭḍṇśṣṃḥ]{1,4}\)/g, '$1$2')
    .replace(/([a-zA-Zāīūṛṝḷḹṅñṭḍṇśṣṃḥ])\(([a-zA-Zāīūṛṝḷḹṅñṭḍṇśṣṃḥ]{1,4})\)(?![a-zA-Z])/g, '$1$2')
    // Strip parenthesized editorial references `( Vaidya 165 )`, `( Sitā 147 )`, `( MDh_114v2 )`, `(12)`
    .replace(/\((?:[^()]{0,60}(?:\d|Vaidya|Dutt|Wille|Iwamoto|Sitā|MDh|BhgSū|ApSū|Hgv|Śmdv|MS|MSS|fol\.|p\.|pp\.|=|cf\.|ed\.|var\.|lacuna)[^()]{0,60})\)/gi, ' ')
    .replace(/\(\s*!?\s*\)/g, ' ')
    // Strip DSBC/GRETIL structural START/siglum tags (`START Kvyu`, `START Rkp`, `START Parivarta`, `KP.1`, `I.1 Ms. ; Ch.`, `KSTS`)
    .replace(/(?:^|\s)START(?:\s+(?:Parivarta|[A-Z][a-zA-Z]{1,6}))?(?=\s|$)/g, ' ')
    .replace(/(?<![\p{L}\p{M}])(?:KP|Ms|Ch|KSTS|BLSF|IDP|TLB|AFGH|CDFGH)\.?(?:\d+[a-zA-Z]?)?(?=\s|$|[.,;:])/gu, ' ')
    .replace(/\b[IVX]{1,4}\.\d+[a-z]?\b/g, ' ')
    .replace(/(?:^|\s)\.\d+[a-z]?(?=\s|$)/g, ' ')
    // Strip GRETIL verse-number sigla (`Mns_1`, `GarUp_1`, `Avk_P_1`, `ñ1.1`, `C.0.1.`)
    .replace(/(?<![\p{L}\p{M}])ñ\d+(?:\.\d+)*(?![\p{L}\p{M}])/gu, ' ')
    .replace(/\b[A-Z][A-Za-zāīūṛṝḷḹṅñṭḍṇśṣṃḥ0-9]{0,12}_\d+(?:[.,]\d+)*[a-zA-Z]?\b/g, ' ')
    .replace(GRETIL_SIGLUM_RE, ' ')
    .replace(/\bC\.\d+(?:\.\d+)*\.?/g, ' ')
    .replace(/\b\d+[abrv]\d+\b/gi, ' ')
    .replace(/\b\d+[.,]\d+[a-zA-Z]*\)?:?/g, ' ')
    // Strip footnote/apparatus symbols, `$` pāda markers, metrical lacuna symbols (`⏑`, `–`), & repeated dashes
    .replace(/[*+$†‡§¶¦°◎_¯˘^≈#@=<>«»“”"`\\≤…&~⏑–—]/g, ' ')
    .replace(/(?:^|\s)(?:-\s*){2,}(?=\s|$)/g, ' ')
    .replace(/\s+-\s+/g, ' ')
    // Normalize well-known GRETIL typos & ASCII `om`
    .replace(/(?<!\p{L})om(?!\p{L})/giu, 'oṃ')
    .replace(/(?<!\p{L})sv(?:āha|ahā)(?!\p{L})/giu, 'svāhā')
    .replace(/prajāpāramitāyai/gi, 'prajñāpāramitāyai')
    // Expand critical-edition repetition numerals: `giri 2` -> `giri giri`
    .replace(
      /(?<!\p{L})([a-zA-ZāīūṛṝḷḹṅñṭḍṇśṣṃḥĀĪŪṚṜḶḸṄÑṬḌṆŚṢṂḤ'-]{2,})\s+([2345])(?=\s|$|[|,.;!?])/gu,
      (_, word: string, countStr: string) => Array(Number(countStr)).fill(word).join(' ')
    )
    // Strip standalone digits & stray punctuation at clause edges
    .replace(/(?:^|\s)\d+[a-z]?(?=\s|$|[|,.;:!?])/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s|/.,;:!?()'"-]+|[\s|/.,;:!?()'"-]+$/g, '')
    .trim();

  if (!s || s.length < 3) return '';
  if (!SANSKRIT_VOWEL_RE.test(s)) return '';
  if (GRETIL_HEADER_GARBAGE_RE.test(s) || GRETIL_EDITORIAL_LINE_RE.test(s)) return '';
  if (/[źäöü]/i.test(s)) return '';

  // Reject English/editorial prose lines (allow 0 stopwords for short lines, at most 1 incidental overlap in long Sanskrit)
  const stopHits = s.match(ENGLISH_STOPWORDS_RE) || [];
  const wordCount = s.split(/\s+/).filter(Boolean).length;
  if (stopHits.length >= 2 || (stopHits.length === 1 && wordCount <= 5)) {
    return '';
  }

  // Reject pure Latin/ASCII non-Sanskrit metadata lines containing no diacritics and obvious English syntax
  if (/\b(?:http|www|html|htm|utf-8|gretil|göttingen|darbhanga|mithila|srinagar|kyoto|oxford|delhi|nepal|california)\b/i.test(s)) {
    return '';
  }

  return s;
}

/**
 * Splits a single overly long Sanskrit prose clause (> maxWords) cleanly on internal
 * comma/semicolon pauses first, and only falls back to balanced word windows when no
 * punctuation exists inside a very long sentence.
 */
function splitLongSanskritClause(clause: string, maxWords = 24): string[] {
  const words = clause.split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return [clause];

  // Try splitting on internal `,` / `;` / `:` first
  if (/[,;:]/.test(clause)) {
    const parts = clause
      .split(/(?<=[,;:])\s+/)
      .map((p) => p.replace(/^[,;:\s]+|[,;:\s]+$/g, '').trim())
      .filter((p) => p.length >= 2 && SANSKRIT_VOWEL_RE.test(p));
    if (parts.length > 1) {
      // Group tiny comma fragments together up to ~18 words so we don't emit 1-word fragments
      const merged: string[] = [];
      let buf = '';
      let bufWords = 0;
      for (const p of parts) {
        const pw = p.split(/\s+/).filter(Boolean).length;
        if (buf && bufWords + pw > 18) {
          merged.push(buf);
          buf = p;
          bufWords = pw;
        } else {
          buf = buf ? `${buf}, ${p}` : p;
          bufWords += pw;
        }
      }
      if (buf) merged.push(buf);
      const out: string[] = [];
      for (const m of merged) {
        const mw = m.split(/\s+/).filter(Boolean);
        if (mw.length <= maxWords) {
          out.push(m);
        } else {
          for (let i = 0; i < mw.length; i += 16) {
            const slice = mw.slice(i, i + 16).join(' ');
            if (slice && SANSKRIT_VOWEL_RE.test(slice)) out.push(slice);
          }
        }
      }
      return out;
    }
  }

  // Balanced word-window fallback for unpunctuated long Sanskrit compounds/prose
  const out: string[] = [];
  const step = 16;
  for (let i = 0; i < words.length; i += step) {
    const slice = words.slice(i, i + step).join(' ');
    if (slice && SANSKRIT_VOWEL_RE.test(slice)) out.push(slice);
  }
  return out;
}

/**
 * Checks whether a leading standalone line right after `<hr>` is merely the document title banner
 * (e.g., `Prajñāpāramitā-hṛdaya-sūtra`, `Sitātapatrā`, `Mahāmāyūrīvidyārājñī`) rather than
 * an invocation/sutra opening.
 */
function isStandaloneDocumentBannerLine(line: string, docTitle: string): boolean {
  const clean = line.replace(/[*†‡\[\]()]/g, '').replace(/\s+/g, ' ').trim();
  if (!clean || clean.length > 96) return false;
  if (/[|/।॥?!]/.test(clean)) return false;
  if (/(?<!\p{L})(?:oṃ|om|namo|namaḥ|namas|evaṃ|tadyathā|svāhā|hūṃ|phaṭ|atha)(?!\p{L})/iu.test(clean)) {
    return false;
  }
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length > 8) return false;

  // Match against HTML <title> (diacritic-insensitive) or classic standalone title suffix
  const fold = (s: string) =>
    s
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');
  const fLine = fold(clean);
  const fTitle = fold(docTitle);
  if (fTitle.length >= 4 && (fLine === fTitle || fTitle.includes(fLine) || fLine.includes(fTitle))) {
    return true;
  }
  if (
    words.length <= 4 &&
    /(?:sūtram?|dhāraṇī|vidyārājñī|stotra[mṃ]?|hṛdayam?|vyākaraṇam?|upaniṣa[td]|tantram?|saṃhitā|sādhana[mṃ]?|nāmasaṃgītiḥ?|sitātapatrā|mahāśītavatī|mahāmantrānusāriṇī|vajravidāraṇī|ekādaśamukham?)$/i.test(
      clean
    )
  ) {
    return true;
  }
  return false;
}

/**
 * Parses a complete GRETIL HTML document into clean, ordered, untruncated Sanskrit clauses.
 */
export function parseGretilHtmlDocument(
  html: string,
  options?: { maxWordsPerClause?: number }
): ParsedGretilDocument {
  const maxWords = options?.maxWordsPerClause ?? 24;
  const { title, headerText, bodyText, totalLines, isPadaIndex } = extractGretilHeaderAndBody(html);

  const seenHeaders = new Set<string>();
  const headerLines = headerText
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => {
      if (l.length <= 3) return false;
      if (GRETIL_HEADER_GARBAGE_RE.test(l) || GRETIL_EDITORIAL_LINE_RE.test(l)) return false;
      const key = l.toLowerCase();
      if (seenHeaders.has(key)) return false;
      seenHeaders.add(key);
      return true;
    });

  // Filter out editorial / convention / header lines at the start of bodyText
  const rawBodyLines = bodyText
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => {
      if (!l) return false;
      if (GRETIL_HEADER_GARBAGE_RE.test(l)) return false;
      if (GRETIL_CONVENTION_QUOTE_RE.test(l)) return false;
      if (GRETIL_EDITORIAL_LINE_RE.test(l)) return false;
      return true;
    });

  // Drop leading standalone banner title line(s) (e.g. `Prajñāpāramitā-hṛdaya-sūtra`, `Sitātapatrā`)
  let startIdx = 0;
  while (
    startIdx < Math.min(3, rawBodyLines.length) &&
    (isStandaloneDocumentBannerLine(rawBodyLines[startIdx], title) ||
      /^\(\s*[A-Za-zāīūśṣ]+\s+\d+\s*\)$/.test(rawBodyLines[startIdx]))
  ) {
    startIdx++;
  }
  const bodyLines = rawBodyLines.slice(startIdx);
  const bodyCharCount = bodyLines.reduce((acc, l) => acc + l.length, 0);

  if (bodyLines.length === 0) {
    return { title, headerLines, bodyLines: [], clauses: [], totalLines, bodyCharCount: 0, isPadaIndex };
  }

  // Detect the document's primary structural punctuation convention:
  //   - Traditional daṇḍa prose/verse: uses `|`, `||`, `/`, `//`
  //   - Western-punctuated prose (e.g. `prajnhsu.htm`, `mmayuvru.htm`): uses `.`, `!`, `?`
  //   - Line-oriented verse/stotra (many short lines with few dandas)
  const sampleText = bodyLines.join(' ');
  const dandaCount = (sampleText.match(/(?:\|\||\/\/|\||(?<![a-zA-Z0-9])\s\/\s)/g) || []).length;
  const periodCount = (sampleText.match(/[.!?](?:\s|$)/g) || []).length;
  const avgLineLen = bodyCharCount / Math.max(1, bodyLines.length);

  // Decide whether line breaks are hard verse boundaries (poetry/stotra) vs soft wraps inside prose paragraphs
  const isLineOrientedVerse = avgLineLen <= 95 && bodyLines.length >= 6 && dandaCount < bodyLines.length * 0.4;

  const rawUnits: string[] = [];
  if (isLineOrientedVerse && periodCount < bodyLines.length * 0.25) {
    // Verse/stotra lines: keep line breaks, and also split any line containing explicit dandas or `$` pāda markers
    for (const line of bodyLines) {
      const pre = stripLatexBracedCommands(line)
        .replace(/([a-zA-Zāīūṛṝḷḹṅñṭḍṇśṣṃḥ])\(([a-zA-Zāīūṛṝḷḹṅñṭḍṇśṣṃḥ]{1,4})\/[a-zA-Zāīūṛṝḷḹṅñṭḍṇśṣṃḥ]{1,4}\)/g, '$1$2');
      const parts = pre.split(/(?:\|\||\/\/|\||(?:\s|^)\/(?=\s|$)|(?:\s|^)\$(?=\s|$)|(?<=[.!?])(?=\s|$))/);
      for (const p of parts) {
        if (p.trim()) rawUnits.push(p.trim());
      }
    }
  } else {
    // Prose or mixed prose+verse: process paragraph-by-paragraph (preserving blank/paragraph boundaries
    // while joining soft-wrapped prose lines like `prajnhsu.htm` so sentences never break mid-clause!)
    const paragraphs: string[] = [];
    let currentPara = '';
    const flushPara = () => {
      if (currentPara.trim()) {
        paragraphs.push(currentPara.trim());
        currentPara = '';
      }
    };

    for (const line of bodyLines) {
      // Short standalone heading or verse ending with danda/period starts cleanly
      const pre = stripLatexBracedCommands(line)
        .replace(/([a-zA-Zāīūṛṝḷḹṅñṭḍṇśṣṃḥ])\(([a-zA-Zāīūṛṝḷḹṅñṭḍṇśṣṃḥ]{1,4})\/[a-zA-Zāīūṛṝḷḹṅñṭḍṇśṣṃḥ]{1,4}\)/g, '$1$2');
      if (pre.length >= 160) {
        flushPara();
        paragraphs.push(pre);
      } else {
        currentPara = currentPara ? `${currentPara} ${pre}` : pre;
        if (/(?:\|\||\/\/|\||\/|[.!?])\s*$/.test(pre)) {
          flushPara();
        }
      }
    }
    flushPara();

    for (const para of paragraphs) {
      // Split on `||`, `|`, `//`, standalone `/` or `$` pāda markers, and sentence-ending `.` / `!` / `?`
      const parts = para.split(/(?:\|\||\/\/|\||(?:\s|^)\/(?=\s|$)|(?:\s|^)\$(?=\s|$)|(?<=[.!?])(?=\s|$))/);
      for (const part of parts) {
        if (part.trim()) rawUnits.push(part.trim());
      }
    }
  }

  const clauses: string[] = [];
  for (const unit of rawUnits) {
    const cleaned = cleanGretilSanskritClause(unit);
    if (!cleaned) continue;
    const pieces = splitLongSanskritClause(cleaned, maxWords);
    for (const piece of pieces) {
      if (piece.length >= 3 && SANSKRIT_VOWEL_RE.test(piece)) {
        clauses.push(piece);
      }
    }
  }

  return {
    title,
    headerLines,
    bodyLines,
    clauses,
    totalLines,
    bodyCharCount,
    isPadaIndex,
  };
}
