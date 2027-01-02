/**
 * src/core/tibetan/tibetanTextCleaner.ts
 *
 * Canonical Tibetan Unicode normalizer, Esukhia/Derge apparatus cleaner,
 * work-boundary slicer (`{D1108}` .. next `{D...}`), and rhythmic clause segmenter.
 */

export const TIBETAN_CHAR_RE = /[\u0F00-\u0FFF]/;
const TIBETAN_LETTER_GLOBAL_RE = /[\u0F40-\u0FBC]/g;
const HAN_CHAR_GLOBAL_RE = /[\u3400-\u9FFF\uF900-\uFAFF\u{20000}-\u{323AF}]/gu;
const LATIN_LETTER_GLOBAL_RE = /[A-Za-zÀ-ÖØ-öø-ÿĀ-žḀ-ỿ]/g;

/**
 * Deprecated precomposed Tibetan NFC codepoints decomposed strictly into canonical
 * Unicode sequences recommended for proper OpenType HarfBuzz stacking.
 */
const DEPRECATED_TIBETAN_MAP: ReadonlyArray<[RegExp, string]> = [
  [/\u0F43/g, '\u0F42\u0FB7'], // GHA -> GA + subjoined HA
  [/\u0F4D/g, '\u0F4C\u0FB7'], // DDHA -> DDA + subjoined HA
  [/\u0F52/g, '\u0F51\u0FB7'], // DHA -> DA + subjoined HA
  [/\u0F57/g, '\u0F56\u0FB7'], // BHA -> BA + subjoined HA
  [/\u0F5C/g, '\u0F5B\u0FB7'], // DZHA -> DZA + subjoined HA
  [/\u0F69/g, '\u0F40\u0FB5'], // KSSA -> KA + subjoined SSA
  [/\u0F73/g, '\u0F71\u0F72'], // II -> AA + I
  [/\u0F75/g, '\u0F71\u0F74'], // UU -> AA + U
  [/\u0F77/g, '\u0FB2\u0F71\u0F80'], // VOCALIC RR
  [/\u0F79/g, '\u0FB3\u0F71\u0F80'], // VOCALIC LL
  [/\u0F81/g, '\u0F71\u0F80'], // REVERSED II
  [/\u0F93/g, '\u0F92\u0FB7'], // subjoined GHA
  [/\u0F9D/g, '\u0F9C\u0FB7'], // subjoined DDHA
  [/\u0FA2/g, '\u0FA1\u0FB7'], // subjoined DHA
  [/\u0FA7/g, '\u0FA6\u0FB7'], // subjoined BHA
  [/\u0FAC/g, '\u0FAB\u0FB7'], // subjoined DZHA
  [/\u0FB9/g, '\u0F90\u0FB5'], // subjoined KSSA
];

export function normalizeTibetanUnicode(raw: string): string {
  if (!raw) return '';
  let s = raw.replace(/\uFEFF|\u200B|\u200C|\u200D/g, '');
  if (!TIBETAN_CHAR_RE.test(s)) return s;
  for (let i = 0; i < DEPRECATED_TIBETAN_MAP.length; i++) {
    const [re, rep] = DEPRECATED_TIBETAN_MAP[i];
    s = s.replace(re, rep);
  }
  // Normalize double-shad glyph U+0F0E / ornamental tsheg variants softly
  s = s.replace(/\u0F0C/g, '\u0F0B'); // non-breaking tsheg -> standard tsheg
  return s;
}

/**
 * Returns true when a snippet is primarily Tibetan Unicode (or carries >= 4 Tibetan letters
 * without being overshadowed by Classical Chinese prose).
 */
export function isTibetanDominantText(text: string): boolean {
  if (!text || !TIBETAN_CHAR_RE.test(text)) return false;
  const tibCount = (text.match(TIBETAN_LETTER_GLOBAL_RE) || []).length;
  if (tibCount === 0) return false;
  const hanCount = (text.match(HAN_CHAR_GLOBAL_RE) || []).length;
  const latinCount = (text.match(LATIN_LETTER_GLOBAL_RE) || []).length;
  if (tibCount >= hanCount && tibCount >= latinCount) return true;
  if (tibCount >= 4 && hanCount < tibCount * 1.5 && latinCount < tibCount * 2) return true;
  return false;
}

/**
 * Extracts a Derge work id (e.g. `D1108`, `D1109`) from a DB26 entry id when present.
 */
export function extractWorkIdFromEntryId(entryId: string | undefined | null): string | null {
  if (!entryId) return null;
  const m = entryId.match(/^db26-tengyur-(D\d+)$/i);
  return m ? m[1].toUpperCase() : null;
}

/**
 * Resolves the canonical `tokushige-koyasan/tibetan-corpus` raw text URL for a DB26 Derge work.
 */
export function resolveDergeCorpusTextUrl(workId: string): string {
  const upper = workId.toUpperCase();
  const subdir = upper === 'D1108' ? 'kangyur' : 'tengyur';
  return `https://raw.githubusercontent.com/tokushige-koyasan/tibetan-corpus/main/texts/${subdir}/${upper}.txt`;
}

function resolveApparatusBrace(inner: string): string {
  const trimmed = inner.trim();
  if (!trimmed) return '';
  // Pure work boundary tag already stripped earlier, guard again
  if (/^D\d+(?:-\d+)?$/i.test(trimmed)) return '';
  // Standard Esukhia `{variant,preferred}` apparatus
  if (!trimmed.includes(':')) {
    const parts = trimmed
      .split(',')
      .map((p) => p.trim())
      .filter((p) => p.length > 0 && !/^[A-Za-z0-9._-]+$/.test(p));
    if (parts.length > 0) return parts[parts.length - 1];
    const allParts = trimmed
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    return allParts.length > 0 ? allParts[allParts.length - 1] : '';
  }
  // Colon-annotated apparatus (e.g. `{note:reading}` or `{reading:variant}`): prefer Tibetan segment
  const segs = trimmed
    .split(/[:,]/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && TIBETAN_CHAR_RE.test(p));
  return segs.length > 0 ? segs[segs.length - 1] : '';
}

function endsWithTibetanShadOrSpace(s: string): boolean {
  const t = s.trimEnd();
  if (!t) return true;
  return /[།༎༏༐༑༔\s]$/.test(t);
}

/**
 * Cleans raw Esukhia / BDRC / tokushige-koyasan Tibetan corpus texts:
 * 1. Slices strictly to `[workIdHint]` boundaries when `{D1108}` .. next `{D...}` exists.
 * 2. Strips volume/folio markers (`[V:101]`, `[278a.2]`, `[3b]`), work tags (`{D1108}`, `{D845-1}`),
 *    XML/HTML tags, and editorial sigils (`↦`, `↤`, `∣`, `#`, `§`).
 * 3. Resolves critical apparatus braces (`{སྷོ,སོ}` -> `སོ`).
 * 4. Rejoins Tibetan words/sentences broken across folio line wraps cleanly without stray spaces.
 */
export function cleanEsukhiaTibetanSource(rawText: string, workIdHint?: string | null): string {
  if (!rawText) return '';
  let text = rawText.replace(/\r\n?/g, '\n');

  // 1. Slice strictly to the requested work id boundary if present
  const normalizedHint = workIdHint ? workIdHint.trim().toUpperCase() : null;
  if (normalizedHint) {
    const startTagRe = new RegExp(`\\{${normalizedHint}(?:-\\d+)?\\}`, 'i');
    const startMatch = startTagRe.exec(text);
    if (startMatch) {
      let afterStart = text.slice(startMatch.index + startMatch[0].length);
      // Skip any immediately adjacent sub-tags for the same work (e.g. `{D845}{D845-1}`)
      const adjSubRe = new RegExp(`^(?:\\s*\\{${normalizedHint}(?:-\\d+)?\\})+`, 'i');
      afterStart = afterStart.replace(adjSubRe, '');
      // Cut strictly before the next distinct `{D<digits>}` work tag
      const nextWorkRe = /\{D(\d+)(?:-\d+)?\}/gi;
      const hintNum = normalizedHint.replace(/^D/i, '');
      let cutIdx = -1;
      let m: RegExpExecArray | null;
      while ((m = nextWorkRe.exec(afterStart)) !== null) {
        if (m[1] !== hintNum) {
          cutIdx = m.index;
          break;
        }
      }
      if (cutIdx >= 0) {
        afterStart = afterStart.slice(0, cutIdx);
      }
      text = afterStart;
    }
  }

  // Drop trailing volume/folio title lines belonging to the NEXT work after a colophon
  // (e.g. `\n\n[V:102]\n[1a]\n[1a.1]༄༅། །དྲི་མེད་འོད་ཤྲཱི་བཞུགས་སོ།།`)
  if (/\n\s*\[V:\d+\]/.test(text)) {
    const nextVolIdx = text.search(/\n\s*\[V:\d+\]/);
    if (nextVolIdx > 0) {
      text = text.slice(0, nextVolIdx);
    }
  }

  // Remove HTML/XML tags and editorial wrapper tokens
  text = text
    .replace(/<[^>]+>/g, '')
    .replace(/\[V:\d+\]/gi, '\n')
    .replace(/\[\d+[abrv](?:\.\d+)?\]/gi, '')
    .replace(/\{D\d+(?:-\d+)?\}/gi, '')
    .replace(/[↦↤∣#§]/g, '')
    .replace(/\{([^{}]+)\}/g, (_all, inner: string) => resolveApparatusBrace(inner));

  // Normalize stray half-open braces if any survived nested syntax
  text = text.replace(/[{}]/g, '');

  // Strip stray non-Tibetan metadata lines if mixed
  const rawLines = text.split('\n');
  const rejoinedParts: string[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i].replace(/[ \t]+/g, ' ').trim();
    if (!line) continue;
    // Skip pure folio/index artifacts left over (e.g. `(278a.2)` or `---`)
    if (/^[\[\]()0-9.:/\\\-–—_]+$/.test(line)) continue;
    if (rejoinedParts.length === 0) {
      rejoinedParts.push(line);
      continue;
    }
    const prev = rejoinedParts[rejoinedParts.length - 1];
    const prevEndsTib = /[\u0F00-\u0FFF]$/.test(prev);
    const currStartsTib = /^[\u0F00-\u0FFF]/.test(line);
    if (prevEndsTib && currStartsTib && !endsWithTibetanShadOrSpace(prev)) {
      // Mid-word / mid-sentence folio wrap: join directly with zero space
      rejoinedParts[rejoinedParts.length - 1] = `${prev}${line}`;
    } else if (prevEndsTib && currStartsTib && /།$/.test(prev)) {
      // After a shad, join with a single space for clean canonical punctuation
      rejoinedParts[rejoinedParts.length - 1] = `${prev} ${line}`;
    } else {
      rejoinedParts.push(line);
    }
  }

  let cleaned = rejoinedParts.join(' ');
  // Tidy tsheg/shad spacing
  cleaned = cleaned
    .replace(/་\s+།/g, '་།')
    .replace(/།\s*།\s*།\s*།/g, '།། །།')
    .replace(/\s{2,}/g, ' ')
    .trim();

  // Strip any leading punctuation-only artifacts like `།། ` left after cutting a preceding work
  cleaned = cleaned.replace(/^(?:[\s།༎༏༐་])+/, '').trim();

  return normalizeTibetanUnicode(cleaned);
}

const METADATA_HEADER_PREFIX_RE =
  /^【(?:藏文经题|威利转写|还原梵题|译师跋记|BDRC\s*IIIF|BDRC\s*资源号|EWTS\s*题名|英文题名|检索词簇|造论\/传承|译者署名|授权协议|原文链接|藏文镜像|德格目录对照|主题分类|敦煌古藏文编号|OTDO\s*英文编目|OTDO\s*严密拉丁转写|OTDO\s*归类|古藏文\s*Unicode\s*原貌|写本考证附注|OTDO\s*IIIF\s*浏览|BnF\s*Gallica|馆藏\s*IIIF|IIIF\s*影印页段|学术参考文献|典籍|BDRC\s*编号|OpenPecha\s*源文本)】/;

/**
 * Extracts only the authentic Tibetan scripture text from a DB26/DB27/DB28 `rawSnippet`,
 * discarding Chinese/English bibliographic headers so they never appear on the Theater stage.
 */
export function extractCleanTibetanFromRawSnippet(
  rawSnippet: string | undefined | null,
  workIdHint?: string | null
): string {
  if (!rawSnippet) return '';
  const lines = rawSnippet.replace(/\r\n?/g, '\n').split('\n');
  const excerptLines: string[] = [];
  let titleTibLine = '';

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^【藏文经题】/.test(line) || /^【藏文题名】/.test(line)) {
      titleTibLine = line.replace(/^【[^】]+】\s*/, '').trim();
      continue;
    }
    if (/^【(?:德格藏文原典节录|BDRC\s*Etext\s*藏文原貌)】/.test(line)) {
      const body = line.replace(/^【[^】]+】\s*/, '').trim();
      if (body && TIBETAN_CHAR_RE.test(body)) excerptLines.push(body);
      continue;
    }
    if (/^藏文原貌\s*[:：]/.test(line)) {
      const body = line.replace(/^藏文原貌\s*[:：]\s*/, '').trim();
      if (body && TIBETAN_CHAR_RE.test(body)) excerptLines.push(body);
      continue;
    }
    if (/^\[藏文\]/.test(line)) {
      const body = line.replace(/^\[藏文\]\s*/, '').trim();
      if (body && TIBETAN_CHAR_RE.test(body)) excerptLines.push(body);
      continue;
    }
    if (METADATA_HEADER_PREFIX_RE.test(line)) continue;
    if (/^---/.test(line)) continue;
    if (isTibetanDominantText(line) && !/^\[(?:OCR|梵文|藏音|英文)/.test(line)) {
      excerptLines.push(line);
    }
  }

  const chosen = excerptLines.length > 0 ? excerptLines.join('\n') : titleTibLine;
  return cleanEsukhiaTibetanSource(chosen, workIdHint);
}

const PURE_TIB_PUNCT_RE = /^[\s༄༅༆༇༈༉༊་༌།༎༏༐༑༒༔\p{P}]+$/u;
const OPENING_YIG_MGO_RE = /^([༄༅༆༇༈༉༊]+[\s།༎་]*)\s*/;

/**
 * Counts approximate Tibetan tsheg-delimited syllables in a string.
 */
export function countTibetanSyllables(text: string): number {
  const parts = text
    .split(/[་༌།༎༏༐\s]+/)
    .map((p) => p.trim())
    .filter((p) => /[\u0F40-\u0FBC]/.test(p));
  return parts.length;
}

/**
 * Splits a cleaned Tibetan clause exceeding `maxSyllables` cleanly on tsheg `་` boundaries
 * into balanced single-line chunks while keeping tsheg/shad intact.
 */
function splitLongTibetanClause(clause: string, maxSyllables: number): string[] {
  const sylCount = countTibetanSyllables(clause);
  if (sylCount <= maxSyllables) return [clause];

  const trailingMatch = clause.match(/([།༎༏༐\s]+)$/);
  const trailing = trailingMatch ? trailingMatch[1].trim() : '';
  const body = trailingMatch ? clause.slice(0, trailingMatch.index).trim() : clause.trim();

  const rawUnits = body.split(/(?<=[་༌])/).filter((u) => u.trim().length > 0);
  if (rawUnits.length <= 1) return [clause];

  const targetChunks = Math.max(2, Math.ceil(sylCount / maxSyllables));
  const targetPerChunk = Math.ceil(rawUnits.length / targetChunks);

  const chunks: string[] = [];
  let acc = '';
  let accCount = 0;
  for (let i = 0; i < rawUnits.length; i++) {
    const unit = rawUnits[i];
    const remaining = rawUnits.length - i;
    if (acc && (accCount >= maxSyllables || (accCount >= targetPerChunk && remaining >= 3))) {
      chunks.push(acc.replace(/[་༌]+$/, '').trim());
      acc = '';
      accCount = 0;
    }
    acc += unit;
    if (/[\u0F40-\u0FBC]/.test(unit)) accCount++;
  }
  if (acc.trim()) {
    const tail = trailing ? `${acc.replace(/[་༌]+$/, '')}${trailing}` : acc.trim();
    chunks.push(tail);
  }
  return chunks.filter((c) => c && !PURE_TIB_PUNCT_RE.test(c));
}

/**
 * Segments cleaned Tibetan scripture text into crisp, rhythmic poetic lines/clauses
 * suitable for BOTH the immersive Theater focal line AND the structured `原典` reader.
 */
export function segmentTibetanIntoClauses(cleanText: string, maxSyllables = 11): string[] {
  const text = normalizeTibetanUnicode(cleanText || '').trim();
  if (!text) return [];

  // Capture leading ornamental yig-mgo (e.g. `༄༅། །`) so it attaches cleanly to the first clause
  let leadingYig = '';
  let body = text;
  const yigMatch = text.match(OPENING_YIG_MGO_RE);
  if (yigMatch && yigMatch[1]) {
    leadingYig = yigMatch[1].trim();
    body = text.slice(yigMatch[0].length).trim();
  }

  // Split on shad delimiters while preserving trailing shad on each clause
  const rawSegments = body
    .split(/(?<=།།|༎|།\s+།|།|༏|༐)\s*/)
    .map((s) => s.trim())
    .filter(Boolean);

  const merged: string[] = [];
  for (const seg of rawSegments) {
    if (PURE_TIB_PUNCT_RE.test(seg)) {
      if (merged.length > 0) {
        merged[merged.length - 1] = `${merged[merged.length - 1]}${seg}`;
      } else {
        leadingYig = leadingYig ? `${leadingYig} ${seg}` : seg;
      }
      continue;
    }
    merged.push(seg);
  }

  // Normalize consecutive double-shad spacing and merge short intro markers
  // (e.g. `རྒྱ་གར་སྐད་དུ།` + `རཏྣ་ཏྲི་སྭ་སྟི་གཱ་ཐཱ།`)
  const combined: string[] = [];
  for (let i = 0; i < merged.length; i++) {
    let cur = merged[i].replace(/\s+/g, ' ').trim();
    if (!cur) continue;
    const isIntroCue =
      /(?:རྒྱ་གར་སྐད་དུ|བོད་སྐད་དུ|ལེགས་སྦྱར་སྐད་དུ)[།\s]*$/.test(cur) && i + 1 < merged.length;
    if (isIntroCue) {
      const next = merged[i + 1].replace(/\s+/g, ' ').trim();
      if (next && countTibetanSyllables(cur) + countTibetanSyllables(next) <= maxSyllables) {
        cur = `${cur} ${next}`;
        i++;
      }
    }
    combined.push(cur);
  }

  if (leadingYig && combined.length > 0) {
    combined[0] = `${leadingYig}${combined[0]}`;
  }

  const finalClauses: string[] = [];
  for (const c of combined) {
    finalClauses.push(...splitLongTibetanClause(c, maxSyllables));
  }
  return finalClauses;
}

/**
 * Groups segmented Tibetan clauses into readable 4-line stanzas / paragraphs for the `原典` panel.
 */
export function groupTibetanClausesIntoParagraphs(
  clauses: readonly string[],
  linesPerParagraph = 4
): Array<{ kind: 'head' | 'text' | 'dharani'; text: string }> {
  const out: Array<{ kind: 'head' | 'text' | 'dharani'; text: string }> = [];
  const MANTRA_TIB_RE = /ཨོཾ|ཨོྃ|སྭཱ་?ཧཱ|ཧཱུྃ|ཧཱུཾ|ཕཊ|ཏདྱ་?ཐཱ|ན་?མོ/;
  for (let i = 0; i < clauses.length; i++) {
    const c = clauses[i].trim();
    if (!c) continue;
    if (
      i < 2 &&
      /(?:རྒྱ་གར་སྐད་དུ|བོད་སྐད་དུ|༄༅)/.test(c)
    ) {
      out.push({ kind: 'head', text: c });
      continue;
    }
    if (MANTRA_TIB_RE.test(c)) {
      out.push({ kind: 'dharani', text: c });
      continue;
    }
    // Check if we can pack short verse lines cleanly or keep each stanza readable
    if (
      out.length > 0 &&
      out[out.length - 1].kind === 'text' &&
      (out[out.length - 1].text.match(/།/g) || []).length < linesPerParagraph
    ) {
      out[out.length - 1].text = `${out[out.length - 1].text} ${c}`;
    } else {
      out.push({ kind: 'text', text: c });
    }
  }
  return out;
}
