/**
 * src/core/merits/meritHighlighter.ts
 *
 * Locates, aggregates, and highlights authentic scripture merit/benefit sentences
 * (功德利益原句) directly inline inside CBETA / GRETIL / 12-DB original text paragraphs:
 *   1. Tier-1 (`verified`): punctuation- and Trad/Simp-tolerant exact span matching
 *      against the 122B/MITRA-extracted verbatim `evidenceQuotes`.
 *   2. Tier-2 (`sentence`): high-precision clause/sentence detector for all major
 *      merit passages (e.g. 十五种善生/恶死、十种利益、二十八种利益、流通分、校量功德)
 *      within scriptures confirmed `hasMerits === true`.
 */
import { normalizeLiteralSearchText } from '../search/searchEngine';
import type { ScriptureMeritProfile } from '../../services/corpus/meritsService';

export interface MeritHighlightSpan {
  start: number;
  end: number;
  kind: 'verified' | 'sentence';
}

export interface ExtractedMeritSentence {
  id: string;
  paraIndex: number;
  start: number;
  end: number;
  text: string;
  kind: 'verified' | 'sentence';
  sectionHeading?: string;
}

export interface MeritJumpTarget {
  paraIndex: number;
  start?: number;
  end?: number;
  nonce: number;
}

export interface MeritParagraphMatchResult {
  spansByPara: Map<number, MeritHighlightSpan[]>;
  orderedParaIndices: number[];
  verifiedParaIndex: number | null;
  totalSpans: number;
  sentences: ExtractedMeritSentence[];
}

const IGNORABLE_PUNCT_RE = /[\s\u3000，。、；：！？「」『』《》〈〉（）()[\]…—\-·"'‘’“”,.!?;:]/;

/**
 * Build a normalized character stream together with a mapping back to exact
 * UTF-16 indices in `rawText`, so Traditional/Simplified & punctuation
 * differences never break exact inline highlighting.
 */
function buildNormalizedIndexMap(rawText: string): { norm: string; toRaw: number[] } {
  const chars: string[] = [];
  const toRaw: number[] = [];
  for (let i = 0; i < rawText.length; ) {
    const cp = rawText.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    const step = ch.length;
    if (!IGNORABLE_PUNCT_RE.test(ch)) {
      const folded = normalizeLiteralSearchText(ch).replace(/\s+/g, '');
      for (const fch of folded) {
        chars.push(fch);
        toRaw.push(i);
      }
    }
    i += step;
  }
  return { norm: chars.join(''), toRaw };
}

/**
 * Locate a verbatim quote inside `rawText` tolerating Trad/Simp & punctuation variance.
 */
export function locateQuoteSpanInText(
  rawText: string,
  quote: string
): [number, number] | null {
  if (!rawText || !quote) return null;
  const qMap = buildNormalizedIndexMap(quote);
  if (qMap.norm.length < 6) return null;

  const tMap = buildNormalizedIndexMap(rawText);
  if (tMap.norm.length < 6) return null;

  let hitIdx = tMap.norm.indexOf(qMap.norm);
  let matchLen = qMap.norm.length;

  // Fallback: match a prefix/suffix anchor (handles quotes slightly truncated with ……)
  if (hitIdx < 0 && qMap.norm.length >= 14) {
    const headLen = Math.min(18, qMap.norm.length);
    const headHit = tMap.norm.indexOf(qMap.norm.slice(0, headLen));
    if (headHit >= 0) {
      hitIdx = headHit;
      const tailLen = Math.min(12, qMap.norm.length);
      const tailHit = tMap.norm.indexOf(qMap.norm.slice(-tailLen), headHit);
      if (tailHit >= headHit && tailHit - headHit <= qMap.norm.length + 32) {
        matchLen = tailHit - headHit + tailLen;
      } else {
        matchLen = Math.min(qMap.norm.length, tMap.norm.length - headHit);
      }
    }
  }

  if (hitIdx < 0) return null;
  const rawStart = tMap.toRaw[hitIdx];
  const lastNormIdx = Math.min(tMap.toRaw.length - 1, hitIdx + matchLen - 1);
  let rawEnd = tMap.toRaw[lastNormIdx] + 1;
  if (rawEnd < rawText.length && /[。！？；」』]/.test(rawText[rawEnd])) {
    rawEnd += 1;
  }
  return rawEnd > rawStart ? [rawStart, rawEnd] : null;
}

// High-precision Chinese Buddhist phalaśruti sentence detectors (Simplified-folded)
const STRONG_MERIT_PHRASE_RE =
  /十五种善生|十五种恶死|十种利益|二十八种利益|七种利益|五种利益|八种利益|四种利益|无量功德|无边功德|无量无边|不可思议功德|功德无量|福德果报不可思议|罪业悉灭|一切重罪|生死重罪|百千万亿劫|无量劫生死|一时消灭|一时销灭|悉皆消灭|并皆灭尽|即得除灭|破坏消灭|皆得消灭|永离恶道|不堕恶道|不堕恶趣|不堕地狱|更不受三恶道报|塞地狱门|开菩提路|往生极乐|往生净土|生极乐世界|生佛家|转生他方净土|莲华化生|随愿皆得往生|十方诸佛皆来授手|命终往生|阿弥陀佛国|往生寂静世界|常生佛前|免横死|无复横死|增寿|延寿|还得增寿|寿命百岁|延年益寿|除病|愈病|一切病苦|永离病苦|除一切恶病痛|除一切障难|无有不差|所求满愿|满其所愿|随愿成就|诸佛护念|天龙护持|鬼神拥护|常随拥护|常当拥护|番代宿卫|辟除灾障|家宅永安|土地丰壤|先亡生天|得大福德|得无量福|灭无量罪|福德无量|福报无量|十四种无畏|六根清净|八百眼功德|千二百耳功德|灭五逆|五逆重罪|破戒罪|业障消除|净除一切罪|消灾免难|离诸怖畏|一切灾厄|获大利益|得大利益|大利益三界|功德利益|常识宿命|忆持不忘|一经于耳|清净法音|救苦陀罗尼|满愿陀罗尼/;

const PRACTICE_CUE_RE =
  /受持|读诵|书写|演说|供养|礼拜|称念|忆念|持诵|诵持|闻说|听闻|右绕|安置|印写|流传|抄写|诵此|持此|闻此|诵大悲|持此咒|诵满/;

const BENEFIT_CUE_RE =
  /功德|利益|灭罪|消灭|销灭|除灭|除障|罪障|业障|恶道|恶趣|地狱|往生|净土|极乐|生天|延寿|增寿|长寿|无病|病苦|横死|灾厄|灾殃|护念|拥护|守护|满愿|所求|成就|菩提|成佛|福德|福报|无畏|安乐|吉庆|吉祥|消散|解脱|宿命|善根/;

const EXCLUDE_NOISE_RE =
  /反切|音义|切韵|翻为|此经须知|译例|校勘|卷第|大藏经|朕惟|御制|序曰|重刻/;

// Sanskrit / English phalaśruti cue detector for GRETIL & 84000 originals
const LATIN_MERIT_RE =
  /\b(puṇya|ānuśaṃs|phalaśruti|sarvapāpa|karmāvaraṇa|durgati|naraka|sukhāvatī|āyuḥ|merit|benefit|purif(?:y|ies|ied|ication)|all\s+sins|karmic\s+obscuration|lower\s+realms|rebirth\s+in\s+sukhāvatī|long\s+life|protect(?:s|ed|ion)?\s+from|pacif(?:y|ies)|free\s+from\s+(?:all\s+)?(?:disease|fear|obstacles|illness))\b/i;

function mergeSpans(spans: MeritHighlightSpan[], gapTolerance = 2): MeritHighlightSpan[] {
  if (spans.length <= 1) return spans;
  const sorted = [...spans].sort((a, b) => a.start - b.start || (a.kind === 'verified' ? -1 : 1));
  const out: MeritHighlightSpan[] = [];
  for (const sp of sorted) {
    const prev = out[out.length - 1];
    if (!prev || sp.start > prev.end + gapTolerance) {
      out.push({ ...sp });
    } else {
      prev.end = Math.max(prev.end, sp.end);
      if (sp.kind === 'verified') prev.kind = 'verified';
    }
  }
  return out;
}

/**
 * Find secondary merit sentences inside a single paragraph of a scripture
 * already known to contain merits (`hasMerits === true`).
 */
function findHeuristicMeritSentences(rawText: string): MeritHighlightSpan[] {
  if (!rawText || rawText.length < 10) return [];
  const normWhole = normalizeLiteralSearchText(rawText);
  if (EXCLUDE_NOISE_RE.test(normWhole.slice(0, 40))) return [];

  const spans: MeritHighlightSpan[] = [];
  const sentenceRe = /[^。！？\n]+[。！？]?/g;
  let m: RegExpExecArray | null;
  while ((m = sentenceRe.exec(rawText)) !== null) {
    const seg = m[0];
    const trimmed = seg.trim();
    if (trimmed.length < 10) continue;
    const norm = normalizeLiteralSearchText(trimmed);
    if (EXCLUDE_NOISE_RE.test(norm)) continue;

    let hit = false;
    if (STRONG_MERIT_PHRASE_RE.test(norm)) {
      hit = true;
    } else if (PRACTICE_CUE_RE.test(norm)) {
      const benefitMatches = norm.match(new RegExp(BENEFIT_CUE_RE.source, 'g'));
      if (benefitMatches && benefitMatches.length >= 2) {
        hit = true;
      }
    } else if (/[a-zA-Zāīūṛṃḥśṣṇṭḍñ]/.test(trimmed)) {
      const latinMatches = trimmed.match(new RegExp(LATIN_MERIT_RE.source, 'gi'));
      if (latinMatches && latinMatches.length >= 2) {
        hit = true;
      }
    }

    if (hit) {
      const leadingWs = seg.length - seg.trimStart().length;
      const start = m.index + leadingWs;
      const end = m.index + seg.trimEnd().length;
      if (end > start) {
        spans.push({ start, end, kind: 'sentence' });
      }
    }
  }
  return spans;
}

/**
 * Compute all inline merit highlight spans & aggregated sentence objects
 * across an ordered list of paragraphs.
 */
export function findMeritMatchesInParagraphs(
  paragraphs: ReadonlyArray<{ text: string; kind?: string }>,
  meritProfile: ScriptureMeritProfile | null | undefined,
  maxSecondaryParagraphs = 36
): MeritParagraphMatchResult {
  const spansByPara = new Map<number, MeritHighlightSpan[]>();
  let verifiedParaIndex: number | null = null;

  if (!meritProfile?.hasMerits || paragraphs.length === 0) {
    return {
      spansByPara,
      orderedParaIndices: [],
      verifiedParaIndex: null,
      totalSpans: 0,
      sentences: [],
    };
  }

  // 1. Locate Tier-1 verified evidence quotes first (exact paraIndex preferred, fallback full scan)
  const quotes = (meritProfile.evidenceQuotes || []).filter(
    (q) => q && q.quote && q.quote.trim().length >= 6
  );
  for (const ev of quotes) {
    let matchedIdx: number | null = null;
    let matchedSpan: [number, number] | null = null;

    if (
      typeof ev.paraIndex === 'number' &&
      ev.paraIndex >= 0 &&
      ev.paraIndex < paragraphs.length
    ) {
      const span = locateQuoteSpanInText(paragraphs[ev.paraIndex].text, ev.quote);
      if (span) {
        matchedIdx = ev.paraIndex;
        matchedSpan = span;
      }
    }

    if (matchedIdx === null) {
      for (let i = 0; i < paragraphs.length; i++) {
        if (paragraphs[i].kind === 'head' || paragraphs[i].kind === 'h') continue;
        const span = locateQuoteSpanInText(paragraphs[i].text, ev.quote);
        if (span) {
          matchedIdx = i;
          matchedSpan = span;
          break;
        }
      }
    }

    if (matchedIdx !== null && matchedSpan) {
      if (verifiedParaIndex === null) verifiedParaIndex = matchedIdx;
      const list = spansByPara.get(matchedIdx) || [];
      list.push({ start: matchedSpan[0], end: matchedSpan[1], kind: 'verified' });
      spansByPara.set(matchedIdx, list);
    } else if (
      typeof ev.paraIndex === 'number' &&
      ev.paraIndex >= 0 &&
      ev.paraIndex < paragraphs.length &&
      paragraphs[ev.paraIndex].text.trim().length > 0
    ) {
      if (verifiedParaIndex === null) verifiedParaIndex = ev.paraIndex;
      const pTxt = paragraphs[ev.paraIndex].text;
      const list = spansByPara.get(ev.paraIndex) || [];
      list.push({ start: 0, end: Math.min(pTxt.length, 160), kind: 'verified' });
      spansByPara.set(ev.paraIndex, list);
    }
  }

  // 2. Scan remaining prose paragraphs for additional high-confidence merit sentences
  let secondaryParaCount = 0;
  for (let i = 0; i < paragraphs.length; i++) {
    const p = paragraphs[i];
    if (p.kind === 'head' || p.kind === 'h' || p.kind === 'dharani' || p.kind === 'd') continue;
    const extra = findHeuristicMeritSentences(p.text);
    if (extra.length > 0) {
      const existing = spansByPara.get(i) || [];
      if (existing.length === 0) {
        if (secondaryParaCount >= maxSecondaryParagraphs) continue;
        secondaryParaCount++;
      }
      spansByPara.set(i, mergeSpans([...existing, ...extra], 0));
    }
  }

  // Track nearest preceding section heading for each paragraph
  const headingForPara: Array<string | undefined> = new Array(paragraphs.length);
  let currentHeading: string | undefined;
  for (let i = 0; i < paragraphs.length; i++) {
    const p = paragraphs[i];
    if (p.kind === 'head' || p.kind === 'h') {
      const h = p.text.trim();
      if (h) currentHeading = h;
    }
    headingForPara[i] = currentHeading;
  }

  // Final merge + build ordered aggregated sentences list
  const orderedParaIndices = [...spansByPara.keys()].sort((a, b) => a - b);
  let totalSpans = 0;
  const sentences: ExtractedMeritSentence[] = [];
  const seenTextNorm = new Set<string>();

  for (const idx of orderedParaIndices) {
    const merged = mergeSpans(spansByPara.get(idx)!, 2);
    spansByPara.set(idx, merged);
    totalSpans += merged.length;

    const rawPara = paragraphs[idx].text;
    for (const sp of merged) {
      const snippet = rawPara.slice(sp.start, sp.end).trim();
      if (snippet.length < 8) continue;
      const keyNorm = normalizeLiteralSearchText(snippet).slice(0, 60);
      if (seenTextNorm.has(keyNorm)) continue;
      seenTextNorm.add(keyNorm);
      sentences.push({
        id: `merit-s-${idx}-${sp.start}`,
        paraIndex: idx,
        start: sp.start,
        end: sp.end,
        text: snippet,
        kind: sp.kind,
        sectionHeading: headingForPara[idx],
      });
    }
  }

  return {
    spansByPara,
    orderedParaIndices,
    verifiedParaIndex,
    totalSpans,
    sentences,
  };
}
