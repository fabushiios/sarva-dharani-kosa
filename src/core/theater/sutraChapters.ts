/**
 * src/core/theater/sutraChapters.ts
 *
 * Canonical Chapter & Fascicle (品 / 卷 / 章 / 分) Extractor for Ultra-Long Buddhist Scriptures.
 *
 * Parses authentic structural headings (`hanClauseKind === 'head'` or canonical multilingual
 * chapter headers) into contiguous, non-overlapping `SutraChapter[]` covering 100% of verses
 * with ZERO truncation:
 *  - Recognizes canonical `品` chapters (e.g.《华严经》39 品,《法华经》28 品,《地藏经》13 品,
 *    《维摩诘经》14 品,《大般涅槃经》13 品,《金光明最胜王经》31 品), collapsing multi-fascicle
 *    continuations (`品第一之一`..`之五`, `入法界品第三十九之一`..`之二十一`) into their canonical
 *    chapter while preserving per-fascicle `subSections` for instant fascicle jumping!
 *  - Recognizes classic numbered chapters without `品` (e.g.《六祖坛经》`行由第一`..`付嘱第十`).
 *  - Falls back to canonical opening `卷` fascicles for sutras divided by fascicle without `品`
 *    (e.g.《楞严经》`卷第一`..`卷第十`), accurately ignoring closing fascicle colophons and bylines.
 *  - Groups front matter (`序`/`目录`/`赞`) and back matter (`后序`/`附录`) cleanly.
 *  - For ultra-long headingless scriptures (>= 240 verses, e.g.《金刚经》801 clauses or long
 *    Sanskrit/Tibetan/Pali prose), creates balanced paragraph-aligned reading sections while
 *    leaving short/medium dhāraṇīs untouched (`[]`).
 */

import type { DharaniVerse } from '../../types/kosaTypes';
import {
  analyzeSutraProseProfile,
  extractRawMantraSpans,
  extractSanskritColophonChapters,
  isSanskritForwardChapterHeading,
  type RawMantraSpan,
} from './sutraChapterMantras';

export type SutraChapterKind = 'preface' | 'pin' | 'juan' | 'section' | 'mantra' | 'appendix';

export interface SutraChapterSubSection {
  readonly id: string;
  readonly index: number;
  readonly label: string;
  readonly shortLabel: string;
  readonly juanLabel?: string;
  readonly startVerseIdx: number;
  readonly endVerseIdx: number;
  readonly verseCount: number;
  readonly excerpt: string;
}

export interface SutraChapterMantra {
  readonly id: string;
  /** 0-based index within the parent chapter */
  readonly index: number;
  /** 0-based global index across all mantras in the entire scripture */
  readonly globalIndex: number;
  /** Compact ordinal badge (e.g. "咒1", "咒2") */
  readonly ordinalLabel: string;
  /** Authentic mantra name from preceding sutra intro / heading / mudrā label, or clean incipit */
  readonly title: string;
  /** Compact title for bottom dock / chips */
  readonly shortTitle: string;
  /** Inclusive global 0-based start verse index */
  readonly startVerseIdx: number;
  /** Inclusive global 0-based end verse index */
  readonly endVerseIdx: number;
  readonly verseCount: number;
  /** Authentic opening mantra text excerpt (NEVER fabricated) */
  readonly excerpt: string;
}

export interface FlattenedSutraMantra {
  readonly id: string;
  readonly globalIndex: number;
  readonly chapterIndex: number;
  readonly chapterOrdinalLabel: string;
  readonly chapterTitle: string;
  /** 0-based index within `chapter.mantras`, or -1 when this mantra is itself a top-level `kind === 'mantra'` chapter */
  readonly mantraIndexInChapter: number;
  readonly ordinalLabel: string;
  readonly title: string;
  readonly shortTitle: string;
  readonly startVerseIdx: number;
  readonly endVerseIdx: number;
  readonly verseCount: number;
  readonly excerpt: string;
}

export interface SutraChapter {
  readonly id: string;
  readonly index: number;
  /** Compact ordinal badge (e.g. "序", "第1章", "第2章", "卷一", "咒1", "后序") */
  readonly ordinalLabel: string;
  /** Full canonical chapter title (e.g. "世主妙嚴品第一", "大周新譯大方廣佛華嚴經序") */
  readonly title: string;
  /** Compact title for bottom dock pill (e.g. "世主妙嚴品第一") */
  readonly shortTitle: string;
  /** Optional fascicle span badge (e.g. "卷一–五", "卷第六", "卷六十–八十") */
  readonly juanRangeLabel?: string;
  readonly kind: SutraChapterKind;
  /** Inclusive global 0-based start verse index */
  readonly startVerseIdx: number;
  /** Inclusive global 0-based end verse index */
  readonly endVerseIdx: number;
  /** Exact inclusive end verse index of the mantra itself when `kind === 'mantra'` and trailing prose follows */
  readonly mantraEndVerseIdx?: number;
  readonly verseCount: number;
  /** Fast precomputed character weight for proportional chapter scrubber rendering */
  readonly charCount: number;
  /** Authentic opening scripture excerpt (NEVER fabricated) */
  readonly excerpt: string;
  /** Per-fascicle / sub-part jump points when a canonical chapter spans multiple fascicles */
  readonly subSections?: readonly SutraChapterSubSection[];
  /** Embedded dhāraṇīs / mantras located inside this chapter (level-2 headings) */
  readonly mantras?: readonly SutraChapterMantra[];
}

export interface ExtractSutraChaptersOptions {
  /** Optional scripture title used to strip redundant sutra-name prefixes from chapter headings */
  sutraTitle?: string;
  /** Minimum verse count to synthesize balanced sections when a long text lacks canonical headings */
  syntheticSectionThreshold?: number;
}

interface ReconstructedHeading {
  text: string;
  startVerseIdx: number;
  endVerseIdx: number;
  paraIndex: number | null;
}

const CJK_NUM_CLASS = '一二三四五六七八九十百千萬兩两零〇0-9';

const JUAN_EXTRACT_RE = new RegExp(
  `(?:卷第([${CJK_NUM_CLASS}]+)|卷([上中下])|([上中下])卷)(?!.*卷第)`
);

const EXPLICIT_CLOSING_RE = /(?:\(終\)|（終）|卷終|經終|品終|本經終|終)$/;

const BYLINE_END_RE = /(?:譯出|奉[詔制]?譯|譯語|筆授|譯|译|撰|述|製|制|編|编|注|疏|校勘|重校|刪定|集解)$/;
const BYLINE_EXCLUDE_RE = /(?:品|卷|序|經|经|論|论|律|儀軌|仪轨|附錄|附录|目錄|目录|真言|呪|咒|偈|讚|赞|品第.+|卷第.+)$/;
const BYLINE_ROLE_RE = /(?:三藏|沙門|比丘|法師|皇帝|居士|菩薩戒|推官|道宣|僧叡|鳩摩羅什|實叉難陀|玄奘|義淨|不空|曇無讖|般剌蜜帝|佛馱跋陀羅|迦葉摩騰|宗寶|德異|契嵩|房融|彌伽釋迦)/;

const PIN_HEAD_RE = new RegExp(
  `^(.+?品第[${CJK_NUM_CLASS}]+)(之[${CJK_NUM_CLASS}]+)?$`
);
const ORDINAL_PIN_HEAD_RE = new RegExp(
  `^(第[${CJK_NUM_CLASS}]+品[^。，！？]*?)(之[${CJK_NUM_CLASS}]+)?$`
);
const FEN_HEAD_RE = new RegExp(
  `^(第[${CJK_NUM_CLASS}]+[^\\s。，！？]{0,18}分)(之[${CJK_NUM_CLASS}]+)?$`
);
const CHAPTER_HEAD_RE = new RegExp(
  `^(第[${CJK_NUM_CLASS}]+(?:章|會|会|篇|門|门|回|節|节)[^。，！？]{0,24}?)(之[${CJK_NUM_CLASS}]+)?$`
);
const ALTAR_STYLE_CHAPTER_RE = new RegExp(
  `^([\\u3400-\\u9FFF]{2,8}第[${CJK_NUM_CLASS}]+)(之[${CJK_NUM_CLASS}]+)?$`
);
const SUB_DI_HEAD_RE = new RegExp(`^第[${CJK_NUM_CLASS}]+(?:地|住|行|迴向|回向|波羅蜜)$`);

const MULTILINGUAL_CHAPTER_RE =
  /^(?:Chapter|Parivarta|Varga|Section|Sarga|Paṭala|Patala|Kāṇḍa|Kanda|Sutta|Adhyāya|Adhyaya)\s+[0-9IVXLCDM]+(?:[\s:：.—–-].*)?$/i;

const PREFACE_HEAD_RE = /(?:^序$|經序|論序|御製.*序|弘傳序|聖教序|新譯.*序|目錄|目录|經贊|经赞|贊$|讚$|緣起$|引$)/;
const APPENDIX_HEAD_RE = /(?:後序|后序|附錄|附录|跋$|外紀|真言$|心呪$|親心呪$|心咒$|陀羅尼$)/;

function cleanHeadingText(raw: string): string {
  return raw
    .replace(/\s+/g, ' ')
    .replace(/[「」『』]/g, '')
    .trim();
}

function stripParentheticalNotes(raw: string): string {
  return raw.replace(/[（(][^）)]{1,48}[）)]/g, '').trim();
}

function isBylineHeading(raw: string): boolean {
  const clean = stripParentheticalNotes(cleanHeadingText(raw));
  if (!clean) return false;
  if (BYLINE_EXCLUDE_RE.test(clean)) return false;
  if (BYLINE_END_RE.test(clean)) return true;
  if (clean.length <= 36 && BYLINE_ROLE_RE.test(clean) && /[譯译撰述製制編编授語]/.test(clean)) {
    return true;
  }
  return false;
}

interface ParsedJuan {
  key: string;
  label: string;
  shortLabel: string;
  numToken: string;
}

function parseJuanHeading(raw: string): ParsedJuan | null {
  const clean = cleanHeadingText(raw);
  if (!clean || clean.length > 72) return null;
  // Don't mistake a Pin heading that happens to mention 卷 for a juan heading
  if (PIN_HEAD_RE.test(stripParentheticalNotes(clean))) return null;
  const m = clean.match(JUAN_EXTRACT_RE);
  if (!m) return null;
  if (m[1]) {
    const num = m[1];
    return {
      key: `卷${num}`,
      label: `卷第${num}`,
      shortLabel: `卷${num}`,
      numToken: num,
    };
  }
  const pos = m[2] || m[3];
  if (pos) {
    return {
      key: `卷${pos}`,
      label: `卷${pos}`,
      shortLabel: `卷${pos}`,
      numToken: pos,
    };
  }
  return null;
}

function stripSutraTitlePrefix(heading: string, sutraTitleHint?: string): string {
  let out = heading.trim();
  if (!out) return out;
  if (sutraTitleHint) {
    const cleanSutra = sutraTitleHint
      .replace(/^[《「【]|[》」】]$/g, '')
      .replace(/[（(][^）)]*[）)]/g, '')
      .trim();
    if (cleanSutra.length >= 3 && out.startsWith(cleanSutra) && out.length > cleanSutra.length + 2) {
      out = out.slice(cleanSutra.length).trim();
    }
  }
  // Also strip common canonical sutra prefix when followed immediately by a Pin name
  // e.g. "妙法蓮華經方便品第二" -> "方便品第二", "大般涅槃經金剛身品第二" -> "金剛身品第二"
  const jingIdx = out.indexOf('經');
  if (
    jingIdx >= 2 &&
    jingIdx <= 14 &&
    out.length - (jingIdx + 1) >= 4 &&
    /品第/.test(out.slice(jingIdx + 1))
  ) {
    out = out.slice(jingIdx + 1).trim();
  }
  return out;
}

interface ParsedChapterHead {
  baseKey: string;
  baseTitle: string;
  subPart?: string;
  isPinStyle: boolean;
}

function parsePinOrChapterHeading(raw: string, sutraTitleHint?: string): ParsedChapterHead | null {
  const clean = stripParentheticalNotes(cleanHeadingText(raw));
  const maxLen = /[\u3400-\u9FFF]/.test(clean) ? 48 : 108;
  if (!clean || clean.length < 3 || clean.length > maxLen) return null;
  if (isBylineHeading(clean)) return null;
  if (SUB_DI_HEAD_RE.test(clean)) return null;

  // 1. Canonical `...品第X(之Y)?`
  const pinMatch = clean.match(PIN_HEAD_RE);
  if (pinMatch) {
    const baseTitle = stripSutraTitlePrefix(pinMatch[1], sutraTitleHint);
    return {
      baseKey: baseTitle,
      baseTitle,
      subPart: pinMatch[2] || undefined,
      isPinStyle: true,
    };
  }

  // 2. `第X品...(之Y)?`
  const ordPinMatch = clean.match(ORDINAL_PIN_HEAD_RE);
  if (ordPinMatch) {
    const baseTitle = ordPinMatch[1].trim();
    return {
      baseKey: baseTitle,
      baseTitle,
      subPart: ordPinMatch[2] || undefined,
      isPinStyle: true,
    };
  }

  // 3. `第X...分(之Y)?` (e.g. 大般若經 第十六般若波羅蜜多分之一)
  const fenMatch = clean.match(FEN_HEAD_RE);
  if (fenMatch) {
    const baseTitle = fenMatch[1].trim();
    return {
      baseKey: baseTitle,
      baseTitle,
      subPart: fenMatch[2] || undefined,
      isPinStyle: true,
    };
  }

  // 4. `第X章 / 會 / 篇 / 門`
  const chapMatch = clean.match(CHAPTER_HEAD_RE);
  if (chapMatch) {
    const baseTitle = chapMatch[1].trim();
    return {
      baseKey: baseTitle,
      baseTitle,
      subPart: chapMatch[2] || undefined,
      isPinStyle: true,
    };
  }

  // 5. Platform Sutra style `行由第一`, `般若第二` (strictly exclude `卷第...`)
  const altarMatch = clean.match(ALTAR_STYLE_CHAPTER_RE);
  if (altarMatch && !clean.includes('卷第') && !clean.endsWith('卷')) {
    const baseTitle = altarMatch[1].trim();
    return {
      baseKey: baseTitle,
      baseTitle,
      subPart: altarMatch[2] || undefined,
      isPinStyle: false,
    };
  }

  // 6. Multilingual `Chapter 1`, `Parivarta II`, etc.
  if (MULTILINGUAL_CHAPTER_RE.test(clean)) {
    return {
      baseKey: clean.toLowerCase(),
      baseTitle: clean,
      isPinStyle: false,
    };
  }

  // 7. Standalone Sanskrit forward chapter headers (e.g. `Tathāgatāyuḥpramāṇanirdeśaparivartaḥ`)
  if (isSanskritForwardChapterHeading(clean)) {
    return {
      baseKey: clean.toLowerCase(),
      baseTitle: clean.charAt(0).toUpperCase() + clean.slice(1),
      isPinStyle: false,
    };
  }

  return null;
}

function getVerseDisplayText(v: DharaniVerse | undefined): string {
  if (!v) return '';
  return (
    v.classicalTranslitZh ||
    v.iast ||
    v.diplomaticOriginal ||
    v.tibetanPhoneticLatin ||
    v.modernPhoneticZh ||
    v.siddhamOriginal ||
    v.devanagariOriginal ||
    ''
  ).trim();
}

function reconstructHeadingParagraphs(verses: readonly DharaniVerse[]): ReconstructedHeading[] {
  const headings: ReconstructedHeading[] = [];
  const hasExplicitHeadKind = verses.some((v) => v?.hanClauseKind === 'head');

  if (hasExplicitHeadKind) {
    let i = 0;
    while (i < verses.length) {
      const v = verses[i];
      if (!v || v.hanClauseKind !== 'head') {
        i++;
        continue;
      }
      const start = i;
      const paraIdx = typeof v.sourceParaIndex === 'number' ? v.sourceParaIndex : null;
      const parts: string[] = [getVerseDisplayText(v)];
      let end = i;
      if (paraIdx !== null) {
        while (
          end + 1 < verses.length &&
          verses[end + 1]?.hanClauseKind === 'head' &&
          verses[end + 1]?.sourceParaIndex === paraIdx
        ) {
          end++;
          parts.push(getVerseDisplayText(verses[end]));
        }
      }
      const fullText = cleanHeadingText(parts.join(''));
      if (fullText) {
        headings.push({
          text: fullText,
          startVerseIdx: start,
          endVerseIdx: end,
          paraIndex: paraIdx,
        });
      }
      i = end + 1;
    }
    return headings;
  }

  // Non-CBETA fallback: detect explicit chapter headers in plain verse lists (including Sanskrit)
  for (let i = 0; i < verses.length; i++) {
    const text = cleanHeadingText(getVerseDisplayText(verses[i]));
    if (!text || text.length > 108) continue;
    if (
      parsePinOrChapterHeading(text) !== null ||
      parseJuanHeading(text) !== null ||
      MULTILINGUAL_CHAPTER_RE.test(text) ||
      isSanskritForwardChapterHeading(text)
    ) {
      headings.push({
        text,
        startVerseIdx: i,
        endVerseIdx: i,
        paraIndex: typeof verses[i]?.sourceParaIndex === 'number' ? verses[i].sourceParaIndex! : null,
      });
    }
  }
  return headings;
}

function extractExcerptForRange(
  verses: readonly DharaniVerse[],
  startIdx: number,
  endIdx: number,
  maxChars = 54
): string {
  const parts: string[] = [];
  let charTotal = 0;
  // Prefer body prose ('text'/'dharani') over heading/byline lines
  for (let i = startIdx; i <= endIdx && i < verses.length; i++) {
    const v = verses[i];
    if (!v) continue;
    if (v.hanClauseKind === 'head') continue;
    const t = getVerseDisplayText(v);
    if (!t) continue;
    parts.push(t);
    charTotal += t.length;
    if (charTotal >= maxChars) break;
  }
  // Fallback to any text in range if the entire range consists of headings
  if (parts.length === 0) {
    for (let i = startIdx; i <= endIdx && i < verses.length; i++) {
      const t = getVerseDisplayText(verses[i]);
      if (!t) continue;
      parts.push(t);
      charTotal += t.length;
      if (charTotal >= maxChars) break;
    }
  }
  const hasHan = parts.some((p) => /[\u3400-\u9FFF]/.test(p));
  const joined = parts.join(hasHan ? '' : ' ').replace(/\s+/g, ' ').trim();
  const chars = Array.from(joined);
  if (chars.length <= maxChars) return joined;
  return `${chars.slice(0, maxChars).join('').trimEnd()}…`;
}

function computePrefixCharCounts(verses: readonly DharaniVerse[]): Int32Array {
  const prefix = new Int32Array(verses.length + 1);
  for (let i = 0; i < verses.length; i++) {
    const v = verses[i];
    const len = v
      ? (v.classicalTranslitZh?.length ||
          v.iast?.length ||
          v.diplomaticOriginal?.length ||
          v.modernPhoneticZh?.length ||
          4)
      : 4;
    prefix[i + 1] = prefix[i] + Math.max(2, len);
  }
  return prefix;
}

/**
 * Strips a redundant leading `第 N 节 ·` / `第 N 章 ·` prefix when the caller
 * already renders `ordinalLabel` beside the title (prevents `第1节 第 1 节 · ...`).
 */
export function stripRedundantChapterOrdinalPrefix(
  title: string,
  ordinalLabel: string
): string {
  const trimmedTitle = (title || '').trim();
  const trimmedOrd = (ordinalLabel || '').trim();
  if (!trimmedTitle || !trimmedOrd) return trimmedTitle;
  const normalizedOrd = trimmedOrd.replace(/\s+/g, '');
  const m = trimmedTitle.match(/^(第\s*\d+\s*[节章卷品分])\s*(?:[·•:：\-—]\s*)?(.*)$/);
  if (m && m[1].replace(/\s+/g, '') === normalizedOrd) {
    const rest = (m[2] || '').trim();
    return rest || trimmedTitle;
  }
  return trimmedTitle;
}

function formatShortTitle(title: string, maxChars = 14): string {
  const cleaned = title.trim();
  const chars = Array.from(cleaned);
  if (chars.length <= maxChars) return cleaned;
  const sliced = chars
    .slice(0, maxChars - 1)
    .join('')
    .replace(/[\s,，、·•;；:：\-—]+$/u, '');
  return `${sliced || chars.slice(0, maxChars - 1).join('')}…`;
}

function formatJuanRange(juans: string[]): string | undefined {
  if (juans.length === 0) return undefined;
  const unique: string[] = [];
  for (const j of juans) {
    if (unique[unique.length - 1] !== j) unique.push(j);
  }
  if (unique.length === 1) return unique[0];
  const first = unique[0];
  const last = unique[unique.length - 1].replace(/^卷/, '');
  return `${first}–${last}`;
}

interface RawChapterBuilder {
  kind: SutraChapterKind;
  baseKey: string;
  title: string;
  startVerseIdx: number;
  juans: string[];
  ordinalLabelOverride?: string;
  mantraEndVerseIdx?: number;
  excerptOverride?: string;
  subAnchors: Array<{
    label: string;
    shortLabel: string;
    juanLabel?: string;
    startVerseIdx: number;
  }>;
}

function hasBodyVersesBetween(
  verses: readonly DharaniVerse[],
  fromExclusive: number,
  toExclusive: number
): boolean {
  for (let i = fromExclusive + 1; i < toExclusive; i++) {
    const k = verses[i]?.hanClauseKind;
    if (k !== 'head') return true;
  }
  return false;
}

function finalizeChapters(
  rawList: RawChapterBuilder[],
  verses: readonly DharaniVerse[],
  prefixChars: Int32Array
): SutraChapter[] {
  if (rawList.length === 0 || verses.length === 0) return [];

  // Sort & deduplicate by startVerseIdx strictly ascending
  const sorted = [...rawList].sort((a, b) => a.startVerseIdx - b.startVerseIdx);
  const deduped: RawChapterBuilder[] = [];
  for (const item of sorted) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.startVerseIdx === item.startVerseIdx) {
      // Keep the more specific one (pin > juan > mantra > preface)
      if (item.kind === 'pin' && prev.kind !== 'pin') {
        deduped[deduped.length - 1] = item;
      }
      continue;
    }
    deduped.push(item);
  }

  // Ensure coverage starts cleanly at 0
  if (deduped[0].startVerseIdx > 0) {
    const leadCount = deduped[0].startVerseIdx;
    if (leadCount <= 5) {
      deduped[0] = { ...deduped[0], startVerseIdx: 0 };
    } else {
      deduped.unshift({
        kind: 'preface',
        baseKey: '__lead_preface__',
        title: deduped[0].kind === 'mantra' ? '经文前分' : '经序',
        ordinalLabelOverride: deduped[0].kind === 'mantra' ? '经文' : undefined,
        startVerseIdx: 0,
        juans: [],
        subAnchors: [],
      });
    }
  }

  let mainCounter = 0;
  let mantraCounter = 0;
  let appendixCounter = 0;

  return deduped.map((item, idx) => {
    const startVerseIdx = item.startVerseIdx;
    const endVerseIdx =
      idx + 1 < deduped.length ? deduped[idx + 1].startVerseIdx - 1 : verses.length - 1;
    const safeEnd = Math.max(startVerseIdx, Math.min(verses.length - 1, endVerseIdx));
    const verseCount = safeEnd - startVerseIdx + 1;
    const charCount = Math.max(1, prefixChars[safeEnd + 1] - prefixChars[startVerseIdx]);

    let ordinalLabel: string;
    if (item.ordinalLabelOverride) {
      ordinalLabel = item.ordinalLabelOverride;
    } else if (item.kind === 'preface') {
      ordinalLabel = '序';
    } else if (item.kind === 'appendix') {
      appendixCounter++;
      ordinalLabel = item.title.includes('後序') || item.title.includes('后序')
        ? '后序'
        : appendixCounter === 1
          ? '附录'
          : `附录${appendixCounter}`;
    } else if (item.kind === 'mantra') {
      mantraCounter++;
      ordinalLabel = `咒${mantraCounter}`;
    } else if (item.kind === 'section') {
      mainCounter++;
      ordinalLabel = `第${mainCounter}节`;
    } else {
      mainCounter++;
      ordinalLabel = `第${mainCounter}章`;
    }

    let subSections: SutraChapterSubSection[] | undefined;
    if (item.subAnchors.length > 1) {
      const validSubs = item.subAnchors
        .filter((sa) => sa.startVerseIdx >= startVerseIdx && sa.startVerseIdx <= safeEnd)
        .sort((a, b) => a.startVerseIdx - b.startVerseIdx);
      const uniqueSubs: typeof validSubs = [];
      for (const sa of validSubs) {
        if (uniqueSubs.length === 0 || uniqueSubs[uniqueSubs.length - 1].startVerseIdx < sa.startVerseIdx) {
          uniqueSubs.push(sa);
        }
      }
      if (uniqueSubs.length > 1) {
        // Ensure first sub-section starts at chapter startVerseIdx
        uniqueSubs[0] = { ...uniqueSubs[0], startVerseIdx };
        subSections = uniqueSubs.map((sa, sIdx) => {
          const sStart = sa.startVerseIdx;
          const sEnd =
            sIdx + 1 < uniqueSubs.length ? uniqueSubs[sIdx + 1].startVerseIdx - 1 : safeEnd;
          const safeSEnd = Math.max(sStart, Math.min(safeEnd, sEnd));
          return {
            id: `ch-${idx}-sub-${sIdx}`,
            index: sIdx,
            label: sa.label,
            shortLabel: sa.shortLabel,
            juanLabel: sa.juanLabel,
            startVerseIdx: sStart,
            endVerseIdx: safeSEnd,
            verseCount: safeSEnd - sStart + 1,
            excerpt: extractExcerptForRange(verses, sStart, safeSEnd, 42),
          };
        });
      }
    }

    const safeMantraEnd =
      item.kind === 'mantra' && typeof item.mantraEndVerseIdx === 'number'
        ? Math.max(startVerseIdx, Math.min(safeEnd, item.mantraEndVerseIdx))
        : undefined;

    return {
      id: `chapter-${idx}`,
      index: idx,
      ordinalLabel,
      title: item.title,
      shortTitle: formatShortTitle(
        stripRedundantChapterOrdinalPrefix(item.title, ordinalLabel),
        16
      ),
      juanRangeLabel: formatJuanRange(item.juans),
      kind: item.kind,
      startVerseIdx,
      endVerseIdx: safeEnd,
      ...(safeMantraEnd !== undefined ? { mantraEndVerseIdx: safeMantraEnd } : {}),
      verseCount,
      charCount,
      excerpt: item.excerptOverride || extractExcerptForRange(verses, startVerseIdx, safeEnd, 54),
      ...(subSections ? { subSections } : {}),
    };
  });
}

function attachMantrasToChapters(
  chapters: SutraChapter[],
  rawMantras: readonly RawMantraSpan[]
): SutraChapter[] {
  if (chapters.length === 0 || rawMantras.length === 0) return chapters;

  const grouped = new Map<number, SutraChapterMantra[]>();
  let globalIndex = 0;

  for (const m of rawMantras) {
    const chIdx = findChapterIndexForVerse(chapters, m.startVerseIdx);
    if (chIdx < 0) continue;
    const ch = chapters[chIdx];
    if (!ch || ch.kind === 'mantra') continue;

    const clampedStart = Math.max(ch.startVerseIdx, Math.min(ch.endVerseIdx, m.startVerseIdx));
    const clampedEnd = Math.max(clampedStart, Math.min(ch.endVerseIdx, m.endVerseIdx));
    let list = grouped.get(chIdx);
    if (!list) {
      list = [];
      grouped.set(chIdx, list);
    }
    const localIdx = list.length;
    const ord = `咒${globalIndex + 1}`;
    list.push({
      id: `ch-${chIdx}-mantra-${localIdx}`,
      index: localIdx,
      globalIndex,
      ordinalLabel: ord,
      title: m.title,
      shortTitle: formatShortTitle(m.title, 16),
      startVerseIdx: clampedStart,
      endVerseIdx: clampedEnd,
      verseCount: clampedEnd - clampedStart + 1,
      excerpt: m.excerpt,
    });
    globalIndex++;
  }

  if (grouped.size === 0) return chapters;

  return chapters.map((ch, idx) => {
    const mantras = grouped.get(idx);
    if (!mantras || mantras.length === 0) return ch;
    return {
      ...ch,
      mantras,
    };
  });
}

function isIndexSplittingMantraSpan(
  idx: number,
  rawMantras: readonly RawMantraSpan[]
): boolean {
  for (let i = 0; i < rawMantras.length; i++) {
    const m = rawMantras[i];
    if (m.startVerseIdx < idx && idx <= m.endVerseIdx) {
      return true;
    }
    if (m.startVerseIdx >= idx) break;
  }
  return false;
}

function isIndexInsideMantraSpan(
  idx: number,
  rawMantras: readonly RawMantraSpan[]
): boolean {
  for (let i = 0; i < rawMantras.length; i++) {
    const m = rawMantras[i];
    if (m.startVerseIdx <= idx && idx <= m.endVerseIdx) {
      return true;
    }
    if (m.startVerseIdx > idx) break;
  }
  return false;
}

const EVAM_MAYA_SECTION_RE =
  /(?:^|\b)(?:evaṃ\s+mayā\s+śrutam|evaṃ\s+me\s+sutaṃ|śrutaṃ\s+mayā)/i;

function buildSyntheticReadingSections(
  verses: readonly DharaniVerse[],
  prefixChars: Int32Array,
  rawMantras: readonly RawMantraSpan[] = []
): SutraChapter[] {
  const total = verses.length;
  if (total < 24) return [];

  const isMostlyLatin = !/[\u3400-\u9FFF]/.test(
    verses
      .slice(0, 6)
      .map((v) => getVerseDisplayText(v))
      .join('')
  );

  // Detect authentic Sanskrit/Pali opening preface/invocation preceding `evaṃ mayā śrutam`
  // (e.g. Mahāmāyūrī's 16-verse opening homage & 启请法 right before `evaṃ mayā śrutam` at v[16],
  // mirroring Amoghavajra's Chinese T19n0982 `序 · 读诵前启请法` -> `卷上 · 如是我闻`).
  let prefaceEndBeforeEvam = -1;
  if (isMostlyLatin && total >= 40) {
    const scanHi = Math.min(48, Math.floor(total * 0.25));
    for (let i = 6; i <= scanHi; i++) {
      if (
        EVAM_MAYA_SECTION_RE.test(getVerseDisplayText(verses[i])) &&
        !isIndexSplittingMantraSpan(i, rawMantras)
      ) {
        prefaceEndBeforeEvam = i;
        break;
      }
    }
  }

  const bodyStart = prefaceEndBeforeEvam > 0 ? prefaceEndBeforeEvam : 0;
  const bodyLen = total - bodyStart;

  // Choose balanced section count so short/medium sutras get 2–4 clean sections and
  // ultra-long sutras get 4–18 sections (~140–220 verses per section) with zero truncation.
  const targetBodySections =
    bodyLen < 120
      ? Math.max(2, Math.min(3, Math.round(bodyLen / 48)))
      : bodyLen < 480
        ? Math.max(2, Math.min(4, Math.round(bodyLen / 140)))
        : Math.max(4, Math.min(18, Math.round(bodyLen / 180)));
  const idealStep = bodyLen / targetBodySections;
  const minGap = bodyLen < 120 ? 10 : 16;

  const isCleanProseStart = (i: number): boolean => {
    if (isIndexSplittingMantraSpan(i, rawMantras)) return false;
    if (isIndexInsideMantraSpan(i, rawMantras)) return false;
    const t = getVerseDisplayText(verses[i]);
    if (!t || /^tadyathāḥ?(?:\s|$|[,.:;])/i.test(t) || /^svāhā(?:\s|$|[,.:;])/i.test(t)) return false;
    return true;
  };

  const bodyStarts: number[] = [bodyStart];
  for (let s = 1; s < targetBodySections; s++) {
    const ideal = Math.round(bodyStart + s * idealStep);
    const prevStart = bodyStarts[bodyStarts.length - 1];
    const lo = Math.max(prevStart + minGap, ideal - Math.min(40, Math.floor(idealStep * 0.4)));
    const hi = Math.min(total - minGap, ideal + Math.min(40, Math.floor(idealStep * 0.4)));

    let chosen = -1;
    // 1. Prefer paragraph boundary (`sourceParaIndex` transition) on a clean prose line
    const hasParaIdx = typeof verses[ideal]?.sourceParaIndex === 'number';
    if (hasParaIdx) {
      let bestOffset = Number.POSITIVE_INFINITY;
      for (let i = lo; i <= hi; i++) {
        if (
          verses[i]?.sourceParaIndex !== verses[i - 1]?.sourceParaIndex &&
          isCleanProseStart(i)
        ) {
          const d = Math.abs(i - ideal);
          if (d < bestOffset) {
            bestOffset = d;
            chosen = i;
          }
        }
      }
    }

    // 2. Prefer clean prose start (not inside any mantra and not starting with bare `tadyathā`)
    if (chosen < 0) {
      let bestOffset = Number.POSITIVE_INFINITY;
      for (let i = lo; i <= hi; i++) {
        if (!isCleanProseStart(i)) continue;
        const d = Math.abs(i - ideal);
        if (d < bestOffset) {
          bestOffset = d;
          chosen = i;
        }
      }
    }

    // 3. Fallback: widen across `[prevStart + minGap, total - minGap]` for a clean prose boundary
    //    (prevents starting a section on `tadyathā` or inside a long litany mantra)
    if (chosen < 0) {
      const wideLo = prevStart + minGap;
      const wideHi = total - minGap;
      let bestOffset = Number.POSITIVE_INFINITY;
      for (let i = wideLo; i <= wideHi; i++) {
        if (!isCleanProseStart(i)) continue;
        const d = Math.abs(i - ideal);
        if (d < bestOffset) {
          bestOffset = d;
          chosen = i;
        }
      }
    }

    // 4. Last resort: any index outside a split mantra span
    if (chosen < 0) {
      const wideLo = prevStart + minGap;
      const wideHi = total - minGap;
      let bestOffset = Number.POSITIVE_INFINITY;
      for (let i = wideLo; i <= wideHi; i++) {
        if (isIndexSplittingMantraSpan(i, rawMantras)) continue;
        const d = Math.abs(i - ideal);
        if (d < bestOffset) {
          bestOffset = d;
          chosen = i;
        }
      }
    }

    if (chosen > prevStart + Math.max(8, Math.floor(minGap * 0.7)) && chosen < total - 8) {
      bodyStarts.push(chosen);
    }
  }

  const allStarts = prefaceEndBeforeEvam > 0 ? [0, ...bodyStarts] : bodyStarts;
  if (allStarts.length < 2) return [];

  const leadExcerptLimit = isMostlyLatin ? 28 : 12;

  const builders: RawChapterBuilder[] = [];
  if (prefaceEndBeforeEvam > 0) {
    const prefLead = extractExcerptForRange(verses, 0, prefaceEndBeforeEvam - 1, leadExcerptLimit);
    builders.push({
      kind: 'preface',
      baseKey: 'skt-preface',
      title: prefLead ? `开经归敬与启请 · ${prefLead}` : '开经归敬与启请',
      startVerseIdx: 0,
      juans: [],
      subAnchors: [],
    });
  }

  for (let idx = 0; idx < bodyStarts.length; idx++) {
    const startIdx = bodyStarts[idx];
    const endIdx = idx + 1 < bodyStarts.length ? bodyStarts[idx + 1] - 1 : total - 1;
    const leadLine = extractExcerptForRange(verses, startIdx, endIdx, leadExcerptLimit);
    const isEvamOpening =
      idx === 0 &&
      prefaceEndBeforeEvam > 0 &&
      EVAM_MAYA_SECTION_RE.test(getVerseDisplayText(verses[startIdx]));
    const title = isEvamOpening
      ? `第 1 节 · 如是我闻（Evaṃ mayā śrutam）`
      : leadLine
        ? `第 ${idx + 1} 节 · ${leadLine}`
        : `第 ${idx + 1} 节`;
    builders.push({
      kind: 'section',
      baseKey: `sec-${idx + 1}`,
      title,
      startVerseIdx: startIdx,
      juans: [],
      subAnchors: [],
    });
  }

  return finalizeChapters(builders, verses, prefixChars);
}

function resolveChapterlessOrColophonChapters(
  verses: readonly DharaniVerse[],
  rawMantras: readonly RawMantraSpan[],
  prefixChars: Int32Array,
  syntheticThreshold: number
): SutraChapter[] {
  // Strategy 2b: Sanskrit colophon-style chapters (e.g. `Paṭala III` / `Parivarta I` ending colophons)
  const sktColophons = extractSanskritColophonChapters(verses);
  if (sktColophons.length >= 2) {
    const builders: RawChapterBuilder[] = sktColophons.map((c, idx) => ({
      kind: 'pin',
      baseKey: `skt-col-${idx}`,
      title: c.title,
      startVerseIdx: c.startVerseIdx,
      juans: [],
      subAnchors: [],
    }));
    return attachMantrasToChapters(finalizeChapters(builders, verses, prefixChars), rawMantras);
  }

  // Unified Sutra Policy:
  // Every scripture with framing sutra prose (Chinese, Sanskrit, Tibetan, Pali, or multilingual)
  // ALWAYS uses Chapters/Reading Sections covering 100% of verses `[0 .. N-1]` with all embedded
  // mantras annotated INSIDE their parent chapters (`ch.mantras`), NEVER collapsing a sutra into
  // a mantra-only list or omitting surrounding prose. Pure standalone continuous dhāraṇīs stay
  // chapterless (`[]`).
  const proseProfile = analyzeSutraProseProfile(verses, rawMantras);
  if (!proseProfile.hasSutraProseFraming) {
    return [];
  }

  // Strategy 3: Chapterless sutra WITH embedded mantras (Chinese, Sanskrit, Tibetan, Pali, etc.) ->
  // organize the complete sutra into mantra-safe reading sections and annotate every mantra inside its section.
  if (rawMantras.length >= 1 && verses.length >= 24) {
    const sections = buildSyntheticReadingSections(verses, prefixChars, rawMantras);
    if (sections.length >= 2) {
      return attachMantrasToChapters(sections, rawMantras);
    }
  }

  // Strategy 4: Long headingless prose sutra without embedded mantras (e.g.《金刚经》, Sanskrit《药师经》)
  if (verses.length >= syntheticThreshold) {
    return buildSyntheticReadingSections(verses, prefixChars, rawMantras);
  }

  return [];
}

/**
 * Extracts canonical chapters (`品` / `卷` / `章` / `分` / Sanskrit `Parivarta`/`Paṭala`/`Prakaraṇa`
 * + `序` / `后序`) AND embedded level-2 mantras (`咒语`) from any scripture's `DharaniVerse[]` list.
 * For chapterless sutras with framing prose (Chinese, Sanskrit, Tibetan, Pali, or multilingual),
 * builds balanced mantra-safe reading sections covering 100% of verses `[0 .. N-1]` with all
 * embedded mantras annotated inside their parent sections (`ch.mantras`).
 * Leaves pure standalone continuous dhāraṇīs untouched (`[]`).
 */
export function extractSutraChapters(
  verses: readonly DharaniVerse[],
  options?: ExtractSutraChaptersOptions
): SutraChapter[] {
  if (!verses || verses.length < 6) return [];

  const syntheticThreshold = options?.syntheticSectionThreshold ?? 160;
  const sutraTitleHint = options?.sutraTitle;
  const headings = reconstructHeadingParagraphs(verses);
  const prefixChars = computePrefixCharCounts(verses);
  const rawMantras = extractRawMantraSpans(verses);

  if (headings.length === 0) {
    return resolveChapterlessOrColophonChapters(
      verses,
      rawMantras,
      prefixChars,
      syntheticThreshold
    );
  }

  // Classify every heading into: opening juan, closing juan, pin/chapter, preface, appendix, or byline
  const seenOpeningJuans = new Set<string>();
  interface ClassifiedHeading {
    head: ReconstructedHeading;
    role: 'pin' | 'juan-open' | 'juan-close' | 'preface' | 'appendix' | 'byline' | 'other';
    pin?: ParsedChapterHead;
    juan?: ParsedJuan;
  }

  const classified: ClassifiedHeading[] = [];
  for (let i = 0; i < headings.length; i++) {
    const h = headings[i];
    const clean = cleanHeadingText(h.text);
    if (isBylineHeading(clean)) {
      classified.push({ head: h, role: 'byline' });
      continue;
    }
    if (EXPLICIT_CLOSING_RE.test(clean)) {
      classified.push({ head: h, role: 'juan-close' });
      continue;
    }
    const pin = parsePinOrChapterHeading(clean, sutraTitleHint);
    if (pin) {
      classified.push({ head: h, role: 'pin', pin });
      continue;
    }
    const juan = parseJuanHeading(clean);
    if (juan) {
      const isClosing = seenOpeningJuans.has(juan.key);
      if (!isClosing) {
        seenOpeningJuans.add(juan.key);
        classified.push({ head: h, role: 'juan-open', juan });
      } else {
        classified.push({ head: h, role: 'juan-close', juan });
      }
      continue;
    }
    if (APPENDIX_HEAD_RE.test(clean)) {
      classified.push({ head: h, role: 'appendix' });
      continue;
    }
    if (PREFACE_HEAD_RE.test(clean)) {
      classified.push({ head: h, role: 'preface' });
      continue;
    }
    classified.push({ head: h, role: 'other' });
  }

  // Count distinct canonical pin/chapter bases vs opening juans
  const distinctPinBases = new Set<string>();
  let openingJuanCount = 0;
  for (const c of classified) {
    if (c.role === 'pin' && c.pin) distinctPinBases.add(c.pin.baseKey);
    if (c.role === 'juan-open') openingJuanCount++;
  }

  // Helper: find whether a chapter heading immediately follows an opening juan with no body verses between
  const findLeadingJuanAnchor = (
    cIdx: number
  ): { startVerseIdx: number; juan: ParsedJuan } | null => {
    const targetStart = classified[cIdx].head.startVerseIdx;
    for (let j = cIdx - 1; j >= 0 && cIdx - j <= 4; j--) {
      const prev = classified[j];
      if (hasBodyVersesBetween(verses, prev.head.endVerseIdx, targetStart)) {
        return null;
      }
      if (prev.role === 'juan-open' && prev.juan) {
        return { startVerseIdx: prev.head.startVerseIdx, juan: prev.juan };
      }
      if (prev.role === 'pin' || prev.role === 'juan-close') {
        return null;
      }
    }
    return null;
  };

  // Strategy 1: Canonical `品` / `章` / `分` chapters (>= 2 distinct chapters)
  if (distinctPinBases.size >= 2) {
    const builders: RawChapterBuilder[] = [];
    let currentJuan: ParsedJuan | null = null;
    let firstMainStart = -1;
    let firstPrefaceTitle = '';
    let seenAnyMain = false;

    for (let i = 0; i < classified.length; i++) {
      const c = classified[i];
      if (c.role === 'juan-open' && c.juan) {
        currentJuan = c.juan;
        continue;
      }

      if (!seenAnyMain && c.role === 'preface' && !firstPrefaceTitle) {
        firstPrefaceTitle = stripParentheticalNotes(cleanHeadingText(c.head.text));
        continue;
      }

      if (c.role === 'pin' && c.pin) {
        const leadingJuan = findLeadingJuanAnchor(i);
        const anchorStart = leadingJuan ? leadingJuan.startVerseIdx : c.head.startVerseIdx;
        const activeJuan = leadingJuan?.juan ?? currentJuan;

        if (!seenAnyMain) {
          seenAnyMain = true;
          firstMainStart = anchorStart;
        }

        const prevBuilder = builders[builders.length - 1];
        if (prevBuilder && prevBuilder.kind === 'pin' && prevBuilder.baseKey === c.pin.baseKey) {
          // Multi-fascicle continuation of the same canonical chapter (e.g. 入法界品第三十九之二..二十一)
          if (activeJuan) prevBuilder.juans.push(activeJuan.shortLabel);
          const subShort = activeJuan
            ? c.pin.subPart
              ? `${activeJuan.shortLabel}·${c.pin.subPart}`
              : activeJuan.shortLabel
            : c.pin.subPart || `第${prevBuilder.subAnchors.length + 1}分`;
          const subLabel = activeJuan
            ? c.pin.subPart
              ? `${activeJuan.label} · ${c.pin.baseTitle}${c.pin.subPart}`
              : `${activeJuan.label} · ${c.pin.baseTitle}`
            : `${c.pin.baseTitle}${c.pin.subPart || ''}`;
          prevBuilder.subAnchors.push({
            label: subLabel,
            shortLabel: subShort,
            juanLabel: activeJuan?.shortLabel,
            startVerseIdx: anchorStart,
          });
        } else {
          const juans = activeJuan ? [activeJuan.shortLabel] : [];
          const subShort = activeJuan
            ? c.pin.subPart
              ? `${activeJuan.shortLabel}·${c.pin.subPart}`
              : activeJuan.shortLabel
            : c.pin.subPart || '之一';
          const subLabel = activeJuan
            ? c.pin.subPart
              ? `${activeJuan.label} · ${c.pin.baseTitle}${c.pin.subPart}`
              : `${activeJuan.label} · ${c.pin.baseTitle}`
            : `${c.pin.baseTitle}${c.pin.subPart || ''}`;
          builders.push({
            kind: 'pin',
            baseKey: c.pin.baseKey,
            title: c.pin.baseTitle,
            startVerseIdx: anchorStart,
            juans,
            subAnchors: [
              {
                label: subLabel,
                shortLabel: subShort,
                juanLabel: activeJuan?.shortLabel,
                startVerseIdx: anchorStart,
              },
            ],
          });
        }
        continue;
      }

      // Appendix / Afterword appearing strictly AFTER the last main chapter's closing jhead
      if (seenAnyMain && c.role === 'appendix') {
        const prev = i > 0 ? classified[i - 1] : null;
        const afterClose = prev?.role === 'juan-close' || c.head.startVerseIdx > verses.length * 0.85;
        if (afterClose && verses.length - c.head.startVerseIdx >= 2) {
          const lastBuilder = builders[builders.length - 1];
          if (!lastBuilder || lastBuilder.kind !== 'appendix') {
            builders.push({
              kind: 'appendix',
              baseKey: `appendix-${c.head.startVerseIdx}`,
              title: stripParentheticalNotes(cleanHeadingText(c.head.text)) || '附录',
              startVerseIdx: c.head.startVerseIdx,
              juans: [],
              subAnchors: [],
            });
          }
        }
      }
    }

    if (firstMainStart >= 2 && (Boolean(firstPrefaceTitle) || firstMainStart >= 4)) {
      builders.unshift({
        kind: 'preface',
        baseKey: '__preface__',
        title: firstPrefaceTitle || '经序',
        startVerseIdx: 0,
        juans: [],
        subAnchors: [],
      });
    }

    return attachMantrasToChapters(finalizeChapters(builders, verses, prefixChars), rawMantras);
  }

  // Strategy 2: Canonical multi-fascicle `卷` chapters (e.g.《楞严经》卷第一..卷第十)
  if (openingJuanCount >= 2) {
    const builders: RawChapterBuilder[] = [];
    let firstMainStart = -1;
    let firstPrefaceTitle = '';
    let seenAnyJuan = false;

    for (let i = 0; i < classified.length; i++) {
      const c = classified[i];
      if (!seenAnyJuan && c.role === 'preface' && !firstPrefaceTitle) {
        firstPrefaceTitle = stripParentheticalNotes(cleanHeadingText(c.head.text));
        continue;
      }
      if (c.role === 'juan-open' && c.juan) {
        if (!seenAnyJuan) {
          seenAnyJuan = true;
          firstMainStart = c.head.startVerseIdx;
        }
        builders.push({
          kind: 'juan',
          baseKey: c.juan.key,
          title: c.juan.label,
          startVerseIdx: c.head.startVerseIdx,
          juans: [c.juan.shortLabel],
          subAnchors: [],
        });
        continue;
      }
      if (seenAnyJuan && c.role === 'appendix') {
        const prev = i > 0 ? classified[i - 1] : null;
        if (
          (prev?.role === 'juan-close' || c.head.startVerseIdx > verses.length * 0.85) &&
          verses.length - c.head.startVerseIdx >= 2
        ) {
          const lastBuilder = builders[builders.length - 1];
          if (!lastBuilder || lastBuilder.kind !== 'appendix') {
            builders.push({
              kind: 'appendix',
              baseKey: `appendix-${c.head.startVerseIdx}`,
              title: stripParentheticalNotes(cleanHeadingText(c.head.text)) || '附录',
              startVerseIdx: c.head.startVerseIdx,
              juans: [],
              subAnchors: [],
            });
          }
        }
      }
    }

    if (firstMainStart >= 2 && (Boolean(firstPrefaceTitle) || firstMainStart >= 4)) {
      builders.unshift({
        kind: 'preface',
        baseKey: '__preface__',
        title: firstPrefaceTitle || '经序',
        startVerseIdx: 0,
        juans: [],
        subAnchors: [],
      });
    }

    return attachMantrasToChapters(finalizeChapters(builders, verses, prefixChars), rawMantras);
  }

  // Fallback Strategies 2b / 3 / 4: Sanskrit colophon chapters, or balanced reading sections with embedded mantras
  return resolveChapterlessOrColophonChapters(
    verses,
    rawMantras,
    prefixChars,
    syntheticThreshold
  );
}

/**
 * Binary-search O(log C) lookup of the chapter index containing `verseIdx`.
 */
export function findChapterIndexForVerse(
  chapters: readonly SutraChapter[],
  verseIdx: number
): number {
  if (chapters.length === 0) return -1;
  const clamped = Math.max(0, Math.floor(verseIdx || 0));
  let lo = 0;
  let hi = chapters.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const ch = chapters[mid];
    if (clamped < ch.startVerseIdx) {
      hi = mid - 1;
    } else if (clamped > ch.endVerseIdx) {
      lo = mid + 1;
    } else {
      return mid;
    }
  }
  return clamped < chapters[0].startVerseIdx ? 0 : chapters.length - 1;
}

/**
 * Finds the active sub-section index (if any) inside a multi-fascicle chapter.
 */
export function findSubSectionIndexForVerse(
  chapter: SutraChapter | null | undefined,
  verseIdx: number
): number {
  const subs = chapter?.subSections;
  if (!subs || subs.length === 0) return -1;
  const clamped = Math.max(0, Math.floor(verseIdx || 0));
  for (let i = 0; i < subs.length; i++) {
    if (clamped >= subs[i].startVerseIdx && clamped <= subs[i].endVerseIdx) {
      return i;
    }
  }
  return 0;
}

/**
 * Finds the active level-2 mantra index inside a chapter when `verseIdx` falls inside that mantra's span
 * (returns `-1` when outside any mantra inside the chapter).
 */
export function findMantraIndexForVerse(
  chapter: SutraChapter | null | undefined,
  verseIdx: number
): number {
  const mantras = chapter?.mantras;
  if (!mantras || mantras.length === 0) return -1;
  const clamped = Math.max(0, Math.floor(verseIdx || 0));
  for (let i = 0; i < mantras.length; i++) {
    if (clamped >= mantras[i].startVerseIdx && clamped <= mantras[i].endVerseIdx) {
      return i;
    }
  }
  return -1;
}

/**
 * Collects every mantra across the entire scripture in reading order — both level-2 mantras
 * nested inside chapters AND top-level `kind === 'mantra'` entries for chapterless scriptures.
 */
export function collectAllSutraMantras(
  chapters: readonly SutraChapter[]
): FlattenedSutraMantra[] {
  const out: FlattenedSutraMantra[] = [];
  for (let chIdx = 0; chIdx < chapters.length; chIdx++) {
    const ch = chapters[chIdx];
    if (ch.kind === 'mantra') {
      const mEnd = ch.mantraEndVerseIdx ?? ch.endVerseIdx;
      out.push({
        id: ch.id,
        globalIndex: out.length,
        chapterIndex: chIdx,
        chapterOrdinalLabel: ch.ordinalLabel,
        chapterTitle: ch.title,
        mantraIndexInChapter: -1,
        ordinalLabel: ch.ordinalLabel,
        title: ch.title,
        shortTitle: ch.shortTitle,
        startVerseIdx: ch.startVerseIdx,
        endVerseIdx: mEnd,
        verseCount: Math.max(1, mEnd - ch.startVerseIdx + 1),
        excerpt: ch.excerpt,
      });
    } else if (ch.mantras && ch.mantras.length > 0) {
      for (let mIdx = 0; mIdx < ch.mantras.length; mIdx++) {
        const m = ch.mantras[mIdx];
        out.push({
          id: m.id,
          globalIndex: out.length,
          chapterIndex: chIdx,
          chapterOrdinalLabel: ch.ordinalLabel,
          chapterTitle: ch.title,
          mantraIndexInChapter: mIdx,
          ordinalLabel: m.ordinalLabel,
          title: m.title,
          shortTitle: m.shortTitle,
          startVerseIdx: m.startVerseIdx,
          endVerseIdx: m.endVerseIdx,
          verseCount: m.verseCount,
          excerpt: m.excerpt,
        });
      }
    }
  }
  return out;
}

/**
 * Finds the index inside `collectAllSutraMantras(chapters)` containing `verseIdx`, or `-1` if outside any mantra.
 */
export function findActiveFlattenedMantraIndex(
  mantras: readonly FlattenedSutraMantra[],
  verseIdx: number
): number {
  if (mantras.length === 0) return -1;
  const clamped = Math.max(0, Math.floor(verseIdx || 0));
  for (let i = 0; i < mantras.length; i++) {
    if (clamped >= mantras[i].startVerseIdx && clamped <= mantras[i].endVerseIdx) {
      return i;
    }
  }
  return -1;
}

/**
 * Returns `true` when the chapter list is mantra-driven (no canonical `品`/`卷`/`章`/`节`,
 * only top-level `mantra` entries with optional leading prose `preface`).
 */
export function isMantraDrivenChapterList(chapters: readonly SutraChapter[]): boolean {
  if (chapters.length === 0) return false;
  let mantraCount = 0;
  for (const ch of chapters) {
    if (ch.kind === 'mantra') {
      mantraCount++;
    } else if (ch.kind !== 'preface' && ch.kind !== 'appendix') {
      return false;
    }
  }
  return mantraCount > 0;
}

/**
 * Formats large verse counts compactly for narrow mobile / right-rail badges.
 * e.g. 84 -> "84句", 3600 -> "3600句", 76014 -> "7.6万句"
 */
export function formatCompactVerseCountLabel(count: number): string {
  if (count <= 0) return '原典';
  if (count >= 10000) {
    const wan = Math.round((count / 10000) * 10) / 10;
    return `${wan}万句`;
  }
  return `${count}句`;
}
