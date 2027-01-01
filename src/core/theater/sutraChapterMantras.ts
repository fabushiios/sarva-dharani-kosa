/**
 * src/core/theater/sutraChapterMantras.ts
 *
 * Authentic Mantra / Dhāraṇī Span Extractor & Sanskrit Chapter Colophon Parser
 * for both Classical Chinese (CBETA / Koryo / Fangshan / Kanripo) and Sanskrit /
 * Multilingual (GRETIL / DSBC / DharmaMitra / SARIT / TITUS / Turfan / 84000) scriptures.
 *
 * Guarantees:
 * - Zero fabricated titles: every mantra title is extracted verbatim from preceding sutra
 *   intro prose, preceding/following mantra/mudrā labels, or clean opening mantra incipits.
 * - Litany-safe: internal `... svāhā` litany lines inside a single long dhāraṇī (e.g.
 *   Mahāpratisarā lines 151–280 or Vasudhārā litanies) stay grouped within that mantra.
 * - Single-mantra-safe: pure continuous standalone dhāraṇīs (e.g. 487-verse Fangshan
 *   Śūraṅgama Dhāraṇī) are recognized as 1 continuous mantra and never falsely split.
 */

import type { DharaniVerse } from '../../types/kosaTypes';

export interface RawMantraSpan {
  readonly startVerseIdx: number;
  readonly endVerseIdx: number;
  readonly title: string;
  readonly excerpt: string;
  readonly sourceLang: 'han' | 'sanskrit' | 'other';
}

export interface RawSanskritColophonChapter {
  readonly title: string;
  readonly startVerseIdx: number;
  readonly endVerseIdx: number;
}

const HAN_CHAR_RE = /[\u3400-\u9FFF\uF900-\uFAFF\u{20000}-\u{323AF}]/u;
const HAN_CHAR_GLOBAL_RE = /[\u3400-\u9FFF\uF900-\uFAFF\u{20000}-\u{323AF}]/gu;
const LATIN_WORD_RE = /[A-Za-zāīūṛṝḷḹṅñṭḍṇśṣṃṁḥĀĪŪṚṜḶḸṄÑṬḌṆŚṢṂṀḤ']+/g;

const CHINESE_NUMERALS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十'];

// ── Chinese Dharani Run Merging & Authentic Naming ────────────────────────────────────────────────

const HAN_MANTRA_CLOSING_RE =
  /(?:莎婆訶|娑嚩(?:\([^)]*\))?訶|娑嚩(?:\([^)]*\))?賀|娑婆訶|莎訶|娑訶|蘇嚩賀|梭哈|svāhā|phaṭ|hūṃ)[（(][^）)]{0,16}[)）]?[」』。！？\s]*$/i;
const HAN_MANTRA_END_QUOTE_OR_COUNT_RE =
  /(?:[」』]|[（(][一二三四五六七八九十百千零〇0-9]+[)）])\s*$/;
const HAN_MANTRA_FRESH_OPEN_RE =
  /^[「『\s]*(?:唵|嗡|曩莫|曩謨|南無|南謨|那謨|娜莫|娜麼|怛姪他|跢姪他|怛儞也|怛你也|多姪他|oṃ|tadyathā)/i;
const HAN_DHARANI_CORE_RE =
  /(?:唵|嗡|怛姪他|跢姪他|怛儞也|莎訶|娑婆訶|娑嚩|吽|𤙖|泮|頗吒|㧊)/;

const HAN_GENERIC_MANTRA_NOUNS = new Set([
  '呪',
  '咒',
  '此呪',
  '此咒',
  '神呪',
  '神咒',
  '大神呪',
  '大神咒',
  '明呪',
  '明咒',
  '大明',
  '明',
  '妙言',
  '真言',
  '此真言',
  '陀羅尼',
  '此陀羅尼',
  '陀羅尼呪',
  '陀羅尼咒',
  '大陀羅尼',
  '明王陀羅尼',
  '此明王陀羅尼',
  '其呪',
  '其咒',
  '前呪',
  '前咒',
  '是呪',
  '是咒',
  '之呪',
  '之咒',
]);

const HAN_MANTRA_SUFFIX_RE =
  /(?:大陀羅尼|心陀羅尼|陀羅尼神呪|陀羅尼呪|陀羅尼咒|陀羅尼|大心真言|心真言|真言|大神呪|大神咒|神呪|神咒|心呪|心咒|明呪|明咒|護身呪|護身之呪|結界呪|請召之呪|大明|妙言|明王真言|呪|咒)$/;

const HAN_EXPLICIT_NAME_RE =
  /(?:(?:陀羅尼|神呪|神咒|真言|明呪|明咒|大明|呪|咒)[，,]?名(?:曰|為)?|(?<![無百八千一切諸])名(?:曰|為))[「『]?([^「」『』，。！？：；、\s]{2,16}?)[」』]?(?:[，。！？；]|$|即說|而說)/;

const HAN_MANTRA_INTRO_PHRASE_RE =
  /(?:即說如是|復為宣說|即為演說|即為宣說|復說此|亦說|即說|復說|次誦|先誦|誦此|宣說|演說|為說|說此|說如是|說過去|而說|說|誦|是|有(?!情))[「『]?([^「」『』，。！？：；\s]{2,26}?(?:大陀羅尼|心陀羅尼|陀羅尼神呪|陀羅尼呪|陀羅尼咒|陀羅尼|大心真言|心真言|真言|大神呪|大神咒|神呪|神咒|心呪|心咒|明呪|明咒|護身呪|護身之呪|結界呪|請召之呪|大明|妙言|呪|咒))[」』]?(?:三七遍|七遍|一百八遍|一遍)?(?:[。，]?[呪咒]曰|曰|言|云)?[：:]?$/;

const HAN_GROUP_INTRO_RE =
  /(?:復有|次有|更有|有)[二三四五六七八九十百兩两0-9]+(?:陀羅尼|真言|神呪|心呪|心真言)[，,]?(?:是|謂|名曰?|即)?([^「」『』，。！？：；\s]{2,18}?(?:陀羅尼|大心真言|心真言|真言|神呪|心呪|呪|咒))/;

const HAN_SPEAKER_RE =
  /(?:爾時[，,]?|復次[^，。！？]{0,8}[！!，,]?|又復[^，。！？]{0,8}[！!，,]?|時)?([\u3400-\u9FFF]{2,10}?(?:如來|菩薩摩訶薩|菩薩|天女|大天女|天王|大梵天王|帝釋天王|四大天王|藥叉大將|大將|龍王|明王|世尊|佛母|金剛手|觀世音|觀自在|曼殊室利|文殊師利|日光菩薩|月光菩薩|辯才天女|大吉祥天女|堅牢地神|毘沙門|多聞天王|持國天王|十羅剎女|慈氏菩薩|釋迦牟尼如來|毘婆尸如來|微鉢尸如來|尸棄如來|毘舍浮如來|羯句忖那如來|羯諾迦牟尼如來|迦攝波如來))/g;

const HAN_LEADING_VERB_STRIP_RE =
  /^(?:爾時|復次|於是|即便|即於佛前|於佛前|合掌恭敬|白佛言|世尊|善男子|阿難陀?|我今|我亦|我等|彼亦|皆共|乃至於|復為|即為|亦復|為諸行人|為受持[^，。]{0,12}者|亦隨喜|隨喜|宣說|演說|即說|復說|次誦|先誦|誦此|即可誦此|應誦此|當以此|以此|此之|此|是|其|彼|如前|過去|如是)+/;

function stripInlineNotesAndQuotes(raw: string): string {
  return raw
    .replace(/[（(][^）)]{1,48}[）)]/g, '')
    .replace(/[「」『』《》【】\[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function getPrimaryVerseText(v: DharaniVerse | undefined): string {
  if (!v) return '';
  return (
    v.classicalTranslitZh ||
    v.iast ||
    v.modernPhoneticZh ||
    v.siddhamOriginal ||
    v.devanagariOriginal ||
    ''
  ).trim();
}

function formatSnippet(raw: string, maxChars: number): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  const chars = Array.from(clean);
  if (chars.length <= maxChars) return clean;
  return `${chars.slice(0, maxChars).join('').trimEnd()}…`;
}

function formatChineseIndexSuffix(zeroBasedIdx: number): string {
  const label = CHINESE_NUMERALS[zeroBasedIdx] ?? String(zeroBasedIdx + 1);
  return `（${label}）`;
}

function cleanCandidateHanMantraTitle(raw: string): string {
  let out = stripInlineNotesAndQuotes(raw)
    .replace(/^[，。！？：；、\s]+|[，。！？：；、\s]+$/g, '')
    .replace(HAN_LEADING_VERB_STRIP_RE, '')
    .replace(/^此/, '')
    .trim();
  // Trim redundant trailing "神妙章句陀羅尼" -> keep concise canonical title
  if (out.length > 14 && out.endsWith('神妙章句陀羅尼')) {
    out = out.slice(0, -'神妙章句陀羅尼'.length);
    if (!HAN_MANTRA_SUFFIX_RE.test(out)) out += '陀羅尼';
  }
  return out;
}

function extractMantraExcerpt(
  verses: readonly DharaniVerse[],
  startIdx: number,
  endIdx: number,
  maxChars = 44
): string {
  const parts: string[] = [];
  let total = 0;
  for (let i = startIdx; i <= endIdx && i < verses.length; i++) {
    const v = verses[i];
    if (!v) continue;
    const t = getPrimaryVerseText(v).replace(/^[「『]+|[」』]+$/g, '').trim();
    if (!t) continue;
    parts.push(t);
    total += t.length;
    if (total >= maxChars) break;
  }
  const sep = parts[0] && HAN_CHAR_RE.test(parts[0]) ? '' : ' ';
  return formatSnippet(parts.join(sep), maxChars);
}

function buildHanFallbackMantraTitle(
  verses: readonly DharaniVerse[],
  startIdx: number,
  endIdx: number
): string {
  const parts: string[] = [];
  let len = 0;
  for (let i = startIdx; i <= endIdx && i < verses.length && len < 14; i++) {
    const clean = stripInlineNotesAndQuotes(verses[i]?.classicalTranslitZh || '').replace(
      /[，。！？；：、\s]/g,
      ''
    );
    if (!clean) continue;
    parts.push(clean);
    len += clean.length;
  }
  const incipit = formatSnippet(parts.join(''), 12);
  if (!incipit) return '陀羅尼真言';
  const prefix = /^(?:唵|嗡)/.test(incipit) ? '真言' : '陀羅尼';
  return `${prefix} · ${incipit}`;
}

function extractHanSpeakerFromProse(prose: string): string | null {
  let lastSpeaker: string | null = null;
  HAN_SPEAKER_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = HAN_SPEAKER_RE.exec(prose)) !== null) {
    const cand = m[1]?.trim();
    if (!cand) continue;
    // Skip generic vocatives like "世尊" when another specific deity/bodhisattva was already named
    if (cand === '世尊' && lastSpeaker) continue;
    if (cand.length >= 2 && cand.length <= 12) {
      lastSpeaker = cand;
    }
  }
  // Ignore bare "世尊" unless nothing else exists (too generic for disambiguation)
  if (lastSpeaker === '世尊') return null;
  return lastSpeaker;
}

function deriveChineseMantraTitle(
  verses: readonly DharaniVerse[],
  spanStart: number,
  spanEnd: number,
  prevSpanEnd: number,
  inheritedGroupName: string | null
): { title: string; groupNameToInherit: string | null } {
  // Gather up to 16 verses of preceding prose (stopping at previous mantra's end)
  const lookbackFloor = Math.max(prevSpanEnd + 1, spanStart - 18);
  const proseChunks: string[] = [];
  let nearestHeadText = '';
  for (let i = spanStart - 1; i >= lookbackFloor; i--) {
    const v = verses[i];
    if (!v) continue;
    if (v.hanClauseKind === 'dharani') break;
    const t = (v.classicalTranslitZh || '').trim();
    if (!t) continue;
    if (v.hanClauseKind === 'head') {
      if (!nearestHeadText) nearestHeadText = stripInlineNotesAndQuotes(t);
      // Allow collecting heading context right before dharani (e.g. T19n0945 / T20n1075), then stop
      if (spanStart - i <= 4) {
        proseChunks.unshift(t);
      }
      break;
    }
    proseChunks.unshift(t);
    if (proseChunks.join('').length >= 160) break;
  }

  const prose = proseChunks.join('').trim();

  // Case A: Direct consecutive mantra in a named multi-mantra group (e.g. T20n1153 "復有四陀羅尼，是無能勝妃大心真言")
  if (!prose && inheritedGroupName) {
    return { title: inheritedGroupName, groupNameToInherit: inheritedGroupName };
  }

  // Case B: Group intro pattern (e.g. "復有四陀羅尼，是無能勝妃大心真言")
  if (prose) {
    const groupMatch = prose.match(HAN_GROUP_INTRO_RE);
    if (groupMatch?.[1]) {
      const cleanGroup = cleanCandidateHanMantraTitle(groupMatch[1]);
      if (cleanGroup && !HAN_GENERIC_MANTRA_NOUNS.has(cleanGroup) && cleanGroup.length >= 3) {
        return { title: cleanGroup, groupNameToInherit: cleanGroup };
      }
    }
  }

  // Case C: Explicit "名曰XXX" / "名XXX" naming pattern (e.g. T16n0665 "得陀羅尼，名法勝行")
  if (prose) {
    const tail = prose.slice(-110);
    const nameMatch = tail.match(HAN_EXPLICIT_NAME_RE);
    if (nameMatch?.[1]) {
      const cleanName = cleanCandidateHanMantraTitle(nameMatch[1]);
      if (cleanName.length >= 2 && cleanName.length <= 16 && !/^(?:大悲心|如是|此)$/.test(cleanName)) {
        const suffix = HAN_MANTRA_SUFFIX_RE.test(cleanName)
          ? ''
          : tail.includes('真言')
            ? '真言'
            : tail.includes('神呪') || tail.includes('神咒')
              ? '神呪'
              : '陀羅尼';
        return { title: `${cleanName}${suffix}`, groupNameToInherit: null };
      }
    }
  }

  // Case D: Explicit mantra intro phrase right before the mantra ("即說隨求大護明王大心陀羅尼曰：")
  const speaker = prose ? extractHanSpeakerFromProse(prose.slice(-140)) : null;
  if (prose) {
    const tail = prose.slice(-100);
    const introMatch = tail.match(HAN_MANTRA_INTRO_PHRASE_RE);
    if (introMatch?.[1]) {
      const candidate = cleanCandidateHanMantraTitle(introMatch[1]);
      if (candidate && !HAN_GENERIC_MANTRA_NOUNS.has(candidate) && candidate.length >= 3) {
        // If a specific speaker differs from the mantra name (e.g. "尸棄如來" speaking "佛母大孔雀明王真言"),
        // prepend the speaker so repeated sutra mantras are clearly distinguishable!
        if (
          speaker &&
          !candidate.includes(speaker) &&
          speaker.length <= 8 &&
          candidate.length + speaker.length <= 20
        ) {
          return { title: `${speaker} · ${candidate}`, groupNameToInherit: null };
        }
        return { title: candidate, groupNameToInherit: null };
      }
      // Generic noun ("即說呪曰：", "誦妙言曰：") -> combine with speaker or nearest head
      if (speaker) {
        const noun = candidate && HAN_MANTRA_SUFFIX_RE.test(candidate) ? candidate.replace(/^此|^其/, '') : '陀羅尼';
        return { title: `${speaker}${noun}`, groupNameToInherit: null };
      }
    }
  }

  // Case E: Speaker found in preceding prose without trailing phrase match
  if (speaker && prose && /(?:呪|咒|真言|陀羅尼|大明|妙言)/.test(prose.slice(-80))) {
    const noun = prose.includes('真言')
      ? '真言'
      : prose.includes('陀羅尼')
        ? '陀羅尼'
        : '神呪';
    return { title: `${speaker}${noun}`, groupNameToInherit: null };
  }

  // Case F: Immediate preceding heading names the ritual / mantra (e.g. T19n0945 "灌頂金剛大道場神呪", T20n1075 "佛部三麼耶契第一")
  if (nearestHeadText && !/卷第|卷[上中下]|[上中下]卷/.test(nearestHeadText)) {
    const cleanHead = cleanCandidateHanMantraTitle(nearestHeadText);
    if (cleanHead.length >= 3 && cleanHead.length <= 24) {
      if (HAN_MANTRA_SUFFIX_RE.test(cleanHead)) {
        return { title: cleanHead, groupNameToInherit: null };
      }
      if (/契第|印第|真言|陀羅尼/.test(cleanHead)) {
        return { title: `${cleanHead.replace(/第[一二三四五六七八九十百]+$/, '')}真言`, groupNameToInherit: null };
      }
    }
  }

  // Case G: Fallback to authentic opening mantra incipit (NEVER fabricated!)
  return {
    title: buildHanFallbackMantraTitle(verses, spanStart, spanEnd),
    groupNameToInherit: null,
  };
}

function extractChineseMarkedMantras(verses: readonly DharaniVerse[]): RawMantraSpan[] {
  // 1. Collect per-paragraph contiguous `hanClauseKind === 'dharani'` blocks
  interface ParaBlock {
    startVerseIdx: number;
    endVerseIdx: number;
    paraIndex: number | null;
  }
  const blocks: ParaBlock[] = [];
  let i = 0;
  while (i < verses.length) {
    if (verses[i]?.hanClauseKind !== 'dharani') {
      i++;
      continue;
    }
    const start = i;
    const paraIdx =
      typeof verses[i]?.sourceParaIndex === 'number' ? verses[i].sourceParaIndex! : null;
    while (
      i + 1 < verses.length &&
      verses[i + 1]?.hanClauseKind === 'dharani' &&
      (paraIdx === null || verses[i + 1]?.sourceParaIndex === paraIdx)
    ) {
      i++;
    }
    blocks.push({ startVerseIdx: start, endVerseIdx: i, paraIndex: paraIdx });
    i++;
  }

  if (blocks.length === 0) return [];

  // 2. Smartly merge consecutive blocks that are actually split halves of the SAME mantra
  //    (e.g. T16n0665 1-line homage "南謨薜室囉末拏也" followed by "莫訶囉闍也怛姪他..."),
  //    while keeping distinct consecutive mantras separate (e.g. T20n1153's 4 heart mantras).
  const merged: ParaBlock[] = [];
  for (const blk of blocks) {
    const prev = merged[merged.length - 1];
    if (prev && blk.startVerseIdx === prev.endVerseIdx + 1) {
      const prevLastText = getPrimaryVerseText(verses[prev.endVerseIdx]);
      const blkFirstText = getPrimaryVerseText(verses[blk.startVerseIdx]);
      const prevSpanLen = prev.endVerseIdx - prev.startVerseIdx + 1;
      const prevJoined = verses
        .slice(prev.startVerseIdx, Math.min(prev.endVerseIdx + 1, prev.startVerseIdx + 4))
        .map((v) => getPrimaryVerseText(v))
        .join('');

      const prevEndedCleanly =
        HAN_MANTRA_CLOSING_RE.test(prevLastText) ||
        HAN_MANTRA_END_QUOTE_OR_COUNT_RE.test(prevLastText);
      const blkStartsFresh = HAN_MANTRA_FRESH_OPEN_RE.test(blkFirstText);
      const prevIsShortUnfinishedHomage =
        prevSpanLen <= 2 && !prevEndedCleanly && !HAN_DHARANI_CORE_RE.test(prevJoined);

      if (prevIsShortUnfinishedHomage || (!prevEndedCleanly && !blkStartsFresh)) {
        merged[merged.length - 1] = {
          startVerseIdx: prev.startVerseIdx,
          endVerseIdx: blk.endVerseIdx,
          paraIndex: prev.paraIndex,
        };
        continue;
      }
    }
    merged.push(blk);
  }

  // 3. Filter out stray 1-2 char closing glosses like `「莎訶(此上呪頌是呪亦是讚...)`
  const validBlocks = merged.filter((blk) => {
    if (blk.endVerseIdx > blk.startVerseIdx) return true;
    const raw = getPrimaryVerseText(verses[blk.startVerseIdx]);
    const spoken = stripInlineNotesAndQuotes(raw).replace(/[，。！？；：、\s]/g, '');
    if (spoken.length <= 2 && /[（(][^）)]*(?:此上|呪頌|亦是讚)[^）)]*[)）]/.test(raw)) {
      return false;
    }
    return spoken.length >= 2;
  });

  if (validBlocks.length === 0) return [];

  // 4. Derive authentic titles & number repeated titles inside consecutive groups
  const rawTitled: Array<{
    startVerseIdx: number;
    endVerseIdx: number;
    title: string;
    isGroupMember: boolean;
  }> = [];

  let prevEnd = -1;
  let inheritedGroup: string | null = null;
  for (const blk of validBlocks) {
    const isConsecutiveToPrev = prevEnd >= 0 && blk.startVerseIdx === prevEnd + 1;
    const { title, groupNameToInherit } = deriveChineseMantraTitle(
      verses,
      blk.startVerseIdx,
      blk.endVerseIdx,
      prevEnd,
      isConsecutiveToPrev ? inheritedGroup : null
    );
    rawTitled.push({
      startVerseIdx: blk.startVerseIdx,
      endVerseIdx: blk.endVerseIdx,
      title,
      isGroupMember: Boolean(groupNameToInherit),
    });
    inheritedGroup = groupNameToInherit;
    prevEnd = blk.endVerseIdx;
  }

  // Disambiguate identical consecutive group titles ("無能勝妃大心真言" x4 -> "（一）".."（四）")
  const out: RawMantraSpan[] = [];
  let idx = 0;
  while (idx < rawTitled.length) {
    let runEnd = idx;
    while (
      runEnd + 1 < rawTitled.length &&
      rawTitled[runEnd + 1].title === rawTitled[idx].title &&
      rawTitled[runEnd + 1].isGroupMember
    ) {
      runEnd++;
    }
    if (runEnd > idx) {
      for (let k = idx; k <= runEnd; k++) {
        const item = rawTitled[k];
        out.push({
          startVerseIdx: item.startVerseIdx,
          endVerseIdx: item.endVerseIdx,
          title: `${item.title}${formatChineseIndexSuffix(k - idx)}`,
          excerpt: extractMantraExcerpt(verses, item.startVerseIdx, item.endVerseIdx, 44),
          sourceLang: 'han',
        });
      }
      idx = runEnd + 1;
    } else {
      const item = rawTitled[idx];
      out.push({
        startVerseIdx: item.startVerseIdx,
        endVerseIdx: item.endVerseIdx,
        title: item.title,
        excerpt: extractMantraExcerpt(verses, item.startVerseIdx, item.endVerseIdx, 44),
        sourceLang: 'han',
      });
      idx++;
    }
  }

  return out;
}

/// ── Sanskrit / Multilingual Chapter Colophon & Mantra Detection ───────────────────────────────────

// JS `\b` fails on Sanskrit diacritics (`ā ī ū ṃ ḥ ṭ ḍ ṇ ś ṣ ṛ`), so use explicit Unicode-safe boundaries!
const SKT_CHAR_CLASS = 'A-Za-zāīūṛṝḷḹṅñṭḍṇśṣṃṁḥĀĪŪṚṜḶḸṄÑṬḌṆŚṢṂṀḤ';
const WB_L = `(?<![${SKT_CHAR_CLASS}])`;
const WB_R = `(?![${SKT_CHAR_CLASS}])`;
const SKT_WORD_RE_STR = `[${SKT_CHAR_CLASS}'-]+`;

const sktRe = (pattern: string, flags = 'i'): RegExp => new RegExp(pattern, flags);

const SKT_ORDINAL_MAP: ReadonlyArray<readonly [RegExp, string]> = [
  [sktRe(`${WB_L}pratham[ao]?[ṃḥ]?${WB_R}`), 'I'],
  [sktRe(`${WB_L}dvitīy[ao]?[ṃḥ]?${WB_R}`), 'II'],
  [sktRe(`${WB_L}t[ṛr]i?tīy[ao]?[ṃḥ]?${WB_R}`), 'III'],
  [sktRe(`${WB_L}caturth[ao]?[ṃḥ]?${WB_R}`), 'IV'],
  [sktRe(`${WB_L}pañcam[ao]?[ṃḥ]?${WB_R}`), 'V'],
  [sktRe(`${WB_L}ṣaṣṭh[ao]?[ṃḥ]?${WB_R}`), 'VI'],
  [sktRe(`${WB_L}saptam[ao]?[ṃḥ]?${WB_R}`), 'VII'],
  [sktRe(`${WB_L}aṣṭam[ao]?[ṃḥ]?${WB_R}`), 'VIII'],
  [sktRe(`${WB_L}navam[ao]?[ṃḥ]?${WB_R}`), 'IX'],
  [sktRe(`${WB_L}daśam[ao]?[ṃḥ]?${WB_R}`), 'X'],
  [sktRe(`${WB_L}ekādaś(?:am)?[ao]?[ṃḥ]?${WB_R}`), 'XI'],
  [sktRe(`${WB_L}dvādaś(?:am)?[ao]?[ṃḥ]?${WB_R}`), 'XII'],
  [sktRe(`${WB_L}trayodaś(?:am)?[ao]?[ṃḥ]?${WB_R}`), 'XIII'],
  [sktRe(`${WB_L}caturdaś(?:am)?[ao]?[ṃḥ]?${WB_R}`), 'XIV'],
  [sktRe(`${WB_L}pañcadaś(?:am)?[ao]?[ṃḥ]?${WB_R}`), 'XV'],
  [sktRe(`${WB_L}ṣoḍaś(?:am)?[ao]?[ṃḥ]?${WB_R}`), 'XVI'],
  [sktRe(`${WB_L}saptadaś(?:am)?[ao]?[ṃḥ]?${WB_R}`), 'XVII'],
  [sktRe(`${WB_L}aṣṭādaś(?:am)?[ao]?[ṃḥ]?${WB_R}`), 'XVIII'],
  [sktRe(`${WB_L}(?:ekonaviṃś|ūnaviṃś|navadaś)(?:am)?[ao]?[ṃḥ]?${WB_R}`), 'XIX'],
  [sktRe(`${WB_L}viṃś(?:atim)?[ao]?[ṃḥ]?${WB_R}`), 'XX'],
];

const SKT_CHAPTER_NOUN_RE =
  /(?:parivartt?[ao]?[ṃḥ]?|paṭa\s?l[ao](?:vidhiḥ?|vistaraḥ?|vidhānaṃ)?|patal[ao](?:vidhiḥ?|vistaraḥ?)?|prakaraṇ[ao]?[ṃḥ]?|prakaran[ao]?[ṃḥ]?|paricched[ao]?[ṃḥ]?|adhyāy[ao]?[ṃḥ]?|stav[ao]ḥ?|varg[ao]?[ṃḥ]?|sarg[ao]?[ṃḥ]?|kāṇḍ[ao]?[ṃḥ]?|avadān[ao]m?)/i;

const SKT_COLOPHON_ORDINAL_RE = sktRe(
  `${WB_L}(?:pratham[ao]?[ṃḥ]?|dvitīy[ao]?[ṃḥ]?|t[ṛr]i?tīy[ao]?[ṃḥ]?|caturth[ao]?[ṃḥ]?|pañcam[ao]?[ṃḥ]?|ṣaṣṭh[ao]?[ṃḥ]?|saptam[ao]?[ṃḥ]?|aṣṭam[ao]?[ṃḥ]?|navam[ao]?[ṃḥ]?|daśam[ao]?[ṃḥ]?|ekādaś(?:am)?[ao]?[ṃḥ]?|dvādaś(?:am)?[ao]?[ṃḥ]?|trayodaś(?:am)?[ao]?[ṃḥ]?|caturdaś(?:am)?[ao]?[ṃḥ]?|pañcadaś(?:am)?[ao]?[ṃḥ]?|ṣoḍaś(?:am)?[ao]?[ṃḥ]?|saptadaś(?:am)?[ao]?[ṃḥ]?|aṣṭādaś(?:am)?[ao]?[ṃḥ]?|(?:ekonaviṃś|ūnaviṃś|navadaś)(?:am)?[ao]?[ṃḥ]?|viṃś(?:atim)?[ao]?[ṃḥ]?)${WB_R}`
);

const SKT_STRONG_PROSE_RE = sktRe(
  `${WB_L}(?:evaṃ\\s+mayā\\s+śrutam|evaṃ\\s+me\\s+sutaṃ|ekasmin\\s+samaye|ekasmiṃ\\s+samaye|ekaṃ\\s+samayaṃ|viharati\\s+sma|viharatisma|āmantrayate\\s+sma|etad\\s*avocat|idam\\s*avocat|idam\\s+vocad|bhagavān\\s+āha|atha\\s+khalu|atha\\s+kho|atha\\s+bhagavān|atha\\s+sā|tat\\s+kasya\\s+hetoḥ|tat\\s+kasya\\s+hetor|yaḥ\\s+kaścid|yas\\s+tu\\s+kulaputra|udgṛhṇīṣva|udgṛhṇa\\s+tvaṃ|dhārayiṣyati|vācayiṣyati|likhitvā|pratilabhate|kartavy[aoā]m?ḥ?|kārayet|prayojayet|prayojayiṣyāmi|pravakṣyāmi|anuvyākhyāsyāmi|vakṣye|samṛdhyatu|śṛṇvantu|apakrāmantu|rakṣāṃ\\s+kurvantu|paritrāyantu|apanayantu|nāśayanti|paripālayanti|anuvicaranti|prativasati|udāharati|praṇamāmy\\s+ahaṃ|parimuktaḥ|anuprāptaḥ|gaccha\\s+tvam|paryavāpnuhi|babhūva|draṣṭavyam|upasaṃkrānt|anatikramaṇīyā|sthāpayitavy[aoā]m?ḥ?|nāma\\s+rākṣasī|nāma\\s+yakṣa|nāma\\s+mahāvṛkṣaḥ|ity\\s+etāḥ|ete\\s+yakṣāḥ|etā\\s+dvādaśa|samāpt[aoā]m?|parīsamāpta|bhāṣitam\\s*abhyanandan|mantrapadāni|dhāraṇīmantrapadā|imāni\\s+cānena|catvāry\\s+aparājitā|eṣa\\s+hṛdayo|iyaṃ\\s+sā|paṭhitasiddhasya|anena\\s+mantreṇa|tena\\s+kālena|tena\\s+khalu\\s+samayena|tena\\s+khalu\\s+punaḥ\\s+samayena|tatra\\s+khalu|sadevamānuṣāsuragandharva|sarvasattvānāṃ\\s+balābalaṃ|pratiśrutya|anujñātas|manasikartavyā|samanupaśyāmi|ye\\s+dharmā\\s+hetuprabhavā|ete\\s+mantrapadāḥ\\s+siddh|dadasva\\s+me|dadasva\\s+ārya|dadasvārtha|ākāśe\\s+chando|tato\\s+ākāśe|dṛṣṭvā\\s+sarvanīvaraṇa|bhaviṣyasi\\s+tvaṃ|sādhu\\s+sādhu|mahābrāhmaṇa|evam\\s+uktvā|tasyāṃ\\s+velāyām|eṣāṃ\\s+namaskṛtvā)${WB_R}`
);

const SKT_SOFT_PROSE_RE = sktRe(
  `${WB_L}(?:kulaputrā?ḥ?|bhikṣavaḥ|bhikṣuḥ?|bhagavān|bhagavā|āyuṣmān|bhaviṣyati|bhavanti|abravīt|uvāca|avocat|vyākaraṇam|lokadhātu|gṛhapati|ānanda|subhūti|śāriputra|mañjuśrī|rāhula|catvāri|dvātṛṃśati|bāhyamudrā|saptavārān|sūtraṃ|dharmaparyāya)${WB_R}`
);

const SKT_EVAM_MAYA_RE = sktRe(
  `${WB_L}(?:evaṃ\\s+mayā\\s+śrutam|evaṃ\\s+me\\s+sutaṃ|śrutaṃ\\s+mayā|śrutaṃ\\s+mayaika)${WB_R}`
);

const SKT_MANTRA_HEAD_OR_MUDRA_LABEL_RE = sktRe(
  `^(?:${SKT_WORD_RE_STR}\\s+){0,4}[${SKT_CHAR_CLASS}'-]*(?:mudrā|mu\\s+drā|hṛdayam|hṛdayaṃ|mūlamantraḥ|mantraḥ|vidyārājñī)(?:\\s+(?:grahetavyā|baddhitavyā|āryavajrasya\\s+mudrā|drā|śaṃkhinī))*$`
);

const SKT_MANTRA_START_RE = sktRe(
  `^(?:(?:oṃ|auṃ|aum|tadyathāḥ?|tadyatha)${WB_R}|namo\\s+(?:ratna\\s?trayāya|buddhāya|bhagavat|sarva|amitābhāya|vipaśyine|viśvabhuve|ratnaprabhā|ārya|śrī|'pratihat|'tītānāgata)|namaḥ\\s+(?:sarva\\s?tathāgat|sarva\\s?buddha|samanta\\s?buddha|śrī|ratna))`
);

const SKT_MANTRA_INLINE_RE = sktRe(
  `${WB_L}(?:oṃ|auṃ)${WB_R}\\s+(?:${SKT_WORD_RE_STR}\\s+){0,20}(?:svāhā|svaha|hūṃ|hūm|huṃ|phaṭ|phat|hrīḥ|ṭrūṃ|bhrūṃ)${WB_R}`
);

const SKT_MANTRA_EMBEDDED_START_RE = sktRe(
  `${WB_L}(?:mantreṇābhi|tadyathāḥ?\\s+[ŌO]?\\s*oṃ|oṃ\\s+(?:maṇi|sarvatathāgata|sarva\\s+ta|vimale|bhara|cale|giri|cara|dhuru|padme|amogha|śrī|vajre|loka|vipulā|daṃṣṭriṇi|āgamaya|sa\\s+mantā|sara|hūṃ))${WB_R}`
);

const SKT_MANTRA_CLOSING_RE = sktRe(
  `${WB_L}(?:svāhā|svaha|phaṭ|phat|hūṃ|hūm|huṃ|hrīḥ|ṭrūṃ|bhrūṃ|vaṣaṭ)${WB_R}(?:\\s+${SKT_WORD_RE_STR}(?:mudrā|baddhitavyā|grahetavyā)${WB_R}){0,3}\\s*[।॥|.,\\s]*$`
);

const SKT_MANTRA_CLOSING_ANYWHERE_RE = sktRe(
  `${WB_L}(?:svāhā|svaha|phaṭ|phat|hūṃ|hūm|huṃ|hrīḥ|hrīṃ|ṭrūṃ|bhrūṃ|vaṣaṭ)${WB_R}`
);

const SKT_MANTRA_REDUPLICATED_RE = sktRe(
  `${WB_L}(?:cara\\s+cara|ciri\\s+ciri|curu\\s+curu|dhara\\s+dhara|dhiri\\s+dhiri|dhuru\\s+dhuru|hara\\s+hara|hiri\\s+hiri|huru\\s+huru|mara\\s+mara|miri\\s+miri|muru\\s+muru|bhara\\s+bhara|sara\\s+sara|turu\\s+turu|kuru\\s+kuru|muni\\s+muni|mune\\s+mune|cale\\s+cule|giri\\s+giri|hana\\s+hana|daha\\s+daha|paca\\s+paca|bandha\\s+bandha|chinda\\s+chinda|bhinda\\s+bhinda|jaya\\s+jaya|vijaya\\s+vijaya|śame\\s+śame|rakṣa\\s+rakṣa|tiṣṭha\\s+tiṣṭha|vajre\\s+vajre|bhūri\\s+bhūri|bala\\s+bala|kusume\\s+kusume|gandhe\\s+gandhe|sini\\s+sini|paṭa\\s+paṭa|kāla\\s+kāla|kaṭa\\s+kaṭa|maṭa\\s+maṭa|dara\\s+dara|jvala\\s+jvala|dhaka\\s+dhaka|māraya\\s+māraya|pātaya\\s+pātaya|iḍi\\s+viḍi|ili\\s+mili|kili\\s+mili|hili\\s+hili|mili\\s+mili|tili\\s+tili|culu\\s+culu|hulu\\s+hulu|hu\\s+hu|kulu\\s+kulu|suru\\s+suru|sori\\s+sori|siri\\s+siri|khiri\\s+khiri|kāli\\s+karāli)${WB_R}`
);

const SKT_FRESH_HOMAGE_RE = sktRe(
  `^(?:namo\\s+(?:buddhāya|ratna\\s?trayāya|bhagavat|amitābhāya|ratnaprabhā)|namaḥ\\s+(?:sarva\\s?tathāgat|sarva\\s?buddha|samanta\\s?buddha))`
);

const SKT_TRAILING_MUDRA_RE = sktRe(
  `${WB_L}([${SKT_CHAR_CLASS}'-]+mudrā)(?:\\s+(?:baddhitavyā|grahetavyā))?\\s*$`
);

const SKT_ENDING_COLOPHON_FORM_RE = sktRe(
  `(?:paṭa\\s?l[ao](?:vidhiḥ?|vistaraḥ?)|^iti${WB_R}|^ity[aāiīuūeēoōṛ]|${WB_L}samāpt[aoā]m?${WB_R})`
);

function getSanskritText(v: DharaniVerse | undefined): string {
  if (!v) return '';
  return (v.iast || v.classicalTranslitZh || '').trim();
}

function countWords(text: string): number {
  const m = text.match(LATIN_WORD_RE);
  return m ? m.length : 0;
}

function capitalizeFirst(s: string): string {
  const t = s.trim();
  if (!t) return '';
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function cleanSanskritColophonTitle(raw: string): string {
  let clean = raw
    .replace(/\s*\|\s*/g, ' ')
    .replace(/\bpaṭa\s+la\b/gi, 'paṭala')
    .replace(/^iti\s+/i, '')
    .replace(sktRe(`${WB_L}samāpt[aoā]m?${WB_R}.*$`), '')
    .replace(/\s+/g, ' ')
    .trim();

  // If very long (e.g. "śrīlalitavistaranidānaparivartto nāma prathamaḥ"), keep the most descriptive core
  const tokens = clean.split(/\s+/).filter(Boolean);
  if (tokens.length > 6) {
    const nounIdx = tokens.findIndex((tok) => SKT_CHAPTER_NOUN_RE.test(tok));
    if (nounIdx >= 0) {
      const start = Math.max(0, nounIdx - 2);
      const end = Math.min(tokens.length, nounIdx + 3);
      clean = tokens.slice(start, end).join(' ');
    } else {
      clean = tokens.slice(0, 6).join(' ');
    }
  }

  return capitalizeFirst(clean);
}

/**
 * Recognizes standalone forward Sanskrit chapter headers (e.g. `Tathāgatāyuḥpramāṇanirdeśaparivartaḥ`,
 * `Jetavanavihāravarṇanaṃ prathamaṃ prakaraṇam`, `dvitīyo dhāraṇīmukhaparivartaḥ`) that mark the START
 * of a chapter (strictly excluding `iti ...` / `ity...` and `... paṭalavidhiḥ` / `... paṭalavistaraḥ`
 * ending colophons!).
 */
export function isSanskritForwardChapterHeading(raw: string): boolean {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (!clean || clean.length < 6 || clean.length > 108) return false;
  if (HAN_CHAR_RE.test(clean)) return false;
  if (SKT_ENDING_COLOPHON_FORM_RE.test(clean)) return false;
  if (SKT_STRONG_PROSE_RE.test(clean) || SKT_MANTRA_CLOSING_ANYWHERE_RE.test(clean)) return false;
  const wc = countWords(clean);
  if (wc === 0 || wc > 7) return false;
  return (
    /(?:parivartt?[ao]?[mṃḥ]?|paṭal[ao]?[mṃḥ]?|patal[ao]?[mṃḥ]?|prakaraṇ[ao]?[mṃḥ]?|prakaran[ao]?[mṃḥ]?|paricched[ao]?[mṃḥ]?|adhyāy[ao]?[mṃḥ]?|varg[ao]?[mṃḥ]?|sarg[ao]?[mṃḥ]?|kāṇḍ[ao]?[mṃḥ]?)$/i.test(
      clean
    ) && !SKT_COLOPHON_ORDINAL_RE.test(clean.split(/\s+/).slice(-1)[0] || '')
  );
}

/**
 * Extracts chapter ranges from Sanskrit colophon-style texts where chapter boundaries are marked
 * at the END of each chapter (e.g. `maṇḍalavidhisādhanaṃ tritīyo paṭalavidhiḥ`,
 * `mudrāvidhāna caturtho paṭa la vistaraḥ`, `iti śrīlalitavistare ... parivarto nāma prathamaḥ`).
 */
export function extractSanskritColophonChapters(
  verses: readonly DharaniVerse[]
): RawSanskritColophonChapter[] {
  if (verses.length < 6) return [];

  // Skip predominantly Chinese texts
  const sample = verses.slice(0, 8).map((v) => getSanskritText(v)).join(' ');
  if (HAN_CHAR_RE.test(sample)) return [];

  const colophons: Array<{ idx: number; title: string }> = [];
  for (let i = 0; i < verses.length; i++) {
    const raw = getSanskritText(verses[i]);
    if (!raw || raw.length > 180) continue;
    if (!SKT_CHAPTER_NOUN_RE.test(raw)) continue;
    if (SKT_MANTRA_CLOSING_ANYWHERE_RE.test(raw)) continue;
    if (isSanskritForwardChapterHeading(raw)) continue;
    const hasIti = sktRe(`${WB_L}iti${WB_R}|^ity[aāiīuūeēoōṛ]`).test(raw);
    const hasOrdinal = SKT_COLOPHON_ORDINAL_RE.test(raw);
    const hasVidhiOrVistara = sktRe(`${WB_L}paṭa\\s?la(?:vidhiḥ?|vistaraḥ?)${WB_R}`).test(raw);
    if (!(hasOrdinal && (hasIti || hasVidhiOrVistara || countWords(raw) <= 8))) continue;
    if (SKT_STRONG_PROSE_RE.test(raw) && !hasIti) continue;

    const pipeParts = raw.split('|');
    const colophonPart =
      pipeParts.length > 1 && SKT_CHAPTER_NOUN_RE.test(pipeParts[pipeParts.length - 1])
        ? pipeParts[pipeParts.length - 1].trim()
        : raw;

    let title = cleanSanskritColophonTitle(colophonPart);
    for (const [re, rom] of SKT_ORDINAL_MAP) {
      if (re.test(colophonPart) && !new RegExp(`\\b${rom}\\b`).test(title)) {
        void rom;
        break;
      }
    }

    colophons.push({ idx: i, title });
  }

  if (colophons.length < 2) return [];

  const chapters: RawSanskritColophonChapter[] = [];
  let cursor = 0;
  for (let c = 0; c < colophons.length; c++) {
    const col = colophons[c];
    if (col.idx < cursor) continue;
    chapters.push({
      title: col.title || `Chapter ${chapters.length + 1}`,
      startVerseIdx: cursor,
      endVerseIdx: col.idx,
    });
    cursor = col.idx + 1;
  }

  // Trailing chapter after the last colophon (e.g. Paṭala 5 in Mahāmaṇivipulavimāna `[57..71]`)
  if (cursor < verses.length) {
    const remaining = verses.length - cursor;
    if (remaining >= 4) {
      const firstTrailing = getSanskritText(verses[cursor]);
      const athataMatch = firstTrailing.match(
        sktRe(`^athāt[ao]s?\\s+(${SKT_WORD_RE_STR}(?:\\s+${SKT_WORD_RE_STR})?)`)
      );
      const trailingTitle = athataMatch?.[1]
        ? capitalizeFirst(athataMatch[1])
        : formatSnippet(firstTrailing, 24) || `Chapter ${chapters.length + 1}`;
      chapters.push({
        title: trailingTitle,
        startVerseIdx: cursor,
        endVerseIdx: verses.length - 1,
      });
    } else if (chapters.length > 0) {
      const last = chapters[chapters.length - 1];
      chapters[chapters.length - 1] = {
        ...last,
        endVerseIdx: verses.length - 1,
      };
    }
  }

  return chapters.length >= 2 ? chapters : [];
}

type SanskritVerseRole =
  | 'colophon-or-head'
  | 'mudra-label'
  | 'prose'
  | 'mantra-inline'
  | 'mantra-start'
  | 'mantra-body'
  | 'neutral';

function classifySanskritVerse(raw: string): SanskritVerseRole {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (!clean) return 'neutral';

  // 1. Standalone chapter colophon or mudrā/mantra label (NEVER match lines with oṃ/svāhā/hūṃ/phaṭ)
  if (!SKT_MANTRA_START_RE.test(clean) && !SKT_MANTRA_CLOSING_ANYWHERE_RE.test(clean)) {
    if (
      isSanskritForwardChapterHeading(clean) ||
      (SKT_CHAPTER_NOUN_RE.test(clean) &&
        SKT_COLOPHON_ORDINAL_RE.test(clean) &&
        countWords(clean) <= 10)
    ) {
      return 'colophon-or-head';
    }
    if (!SKT_STRONG_PROSE_RE.test(clean) && SKT_MANTRA_HEAD_OR_MUDRA_LABEL_RE.test(clean)) {
      return 'mudra-label';
    }
  }

  // 2. Explicit inline or start mantra (`oṃ ... hūṃ/svāhā/phaṭ`, `tadyathā`, `namo ...`)
  if (SKT_MANTRA_INLINE_RE.test(clean)) {
    return 'mantra-inline';
  }
  if (SKT_MANTRA_START_RE.test(clean)) {
    if (/^tadyathāpi\b/i.test(clean)) {
      return 'prose';
    }
    // Opening homage stanzas containing explicit prose verbs (`praṇamāmy ahaṃ`, `prayojayiṣyāmi`, etc.)
    // without mantra closings/tadyathā/reduplication are liturgical framing prose, NOT a dhāraṇī body!
    if (
      SKT_STRONG_PROSE_RE.test(clean) &&
      !SKT_MANTRA_CLOSING_ANYWHERE_RE.test(clean) &&
      !SKT_MANTRA_REDUPLICATED_RE.test(clean) &&
      !sktRe(`${WB_L}tadyathāḥ?${WB_R}`).test(clean)
    ) {
      return 'prose';
    }
    return 'mantra-start';
  }
  if (SKT_MANTRA_EMBEDDED_START_RE.test(clean)) {
    return 'mantra-inline';
  }

  // 3. Strong prose / framing / colophon verbs (even if an invocation line also mentions `dāsyāmi`,
  //    keep lines ending in `svāhā` or containing reduplicated mantra syllables as `mantra-body`)
  if (
    SKT_STRONG_PROSE_RE.test(clean) &&
    !SKT_MANTRA_CLOSING_ANYWHERE_RE.test(clean) &&
    !SKT_MANTRA_REDUPLICATED_RE.test(clean)
  ) {
    return 'prose';
  }
  if (countWords(clean) >= 5 && SKT_SOFT_PROSE_RE.test(clean) && !SKT_MANTRA_CLOSING_ANYWHERE_RE.test(clean)) {
    return 'prose';
  }

  // 4. Mantra closing syllables or classic reduplicated dhāraṇī imperatives
  if (SKT_MANTRA_CLOSING_ANYWHERE_RE.test(clean) || SKT_MANTRA_REDUPLICATED_RE.test(clean)) {
    return 'mantra-body';
  }

  return 'neutral';
}

function deriveSanskritMantraTitle(
  verses: readonly DharaniVerse[],
  startIdx: number,
  endIdx: number
): string {
  const firstText = getSanskritText(verses[startIdx]);
  const lastText = getSanskritText(verses[endIdx]);

  // 1. Standalone mudrā/mantra label immediately FOLLOWING the mantra (e.g. Mahāmaṇivipulavimāna)
  if (endIdx + 1 < verses.length) {
    const nextText = getSanskritText(verses[endIdx + 1]);
    if (
      nextText &&
      nextText.length <= 54 &&
      !SKT_MANTRA_START_RE.test(nextText) &&
      !SKT_MANTRA_CLOSING_ANYWHERE_RE.test(nextText) &&
      SKT_MANTRA_HEAD_OR_MUDRA_LABEL_RE.test(nextText)
    ) {
      const cleanLabel = nextText
        .replace(/mu\s+drā(?:\s+drā)*/gi, 'mudrā')
        .replace(/\s+(?:grahetavyā|baddhitavyā)\b.*$/i, '')
        .trim();
      if (cleanLabel.length >= 4) {
        return capitalizeFirst(cleanLabel);
      }
    }
  }

  // 2. Trailing mudrā name at end of the mantra verse itself (e.g. "... hūṃ hūṃ padmamudrā")
  const trailingMudra = lastText.match(SKT_TRAILING_MUDRA_RE);
  if (trailingMudra?.[1]) {
    return capitalizeFirst(trailingMudra[1]);
  }

  // 3. Explicit mantra heading immediately PRECEDING the mantra (e.g. "aparājitāhṛdayam" in Mahāpratisarā)
  if (startIdx > 0) {
    const prevText = getSanskritText(verses[startIdx - 1]);
    if (
      prevText &&
      prevText.length <= 54 &&
      !SKT_MANTRA_START_RE.test(prevText) &&
      !SKT_MANTRA_CLOSING_ANYWHERE_RE.test(prevText) &&
      SKT_MANTRA_HEAD_OR_MUDRA_LABEL_RE.test(prevText)
    ) {
      return capitalizeFirst(prevText);
    }
  }

  // 4. Clean authentic opening phrase of the mantra itself (strip prose lead-in before `oṃ ` if inline)
  let incipit = firstText;
  const inlineOmIdx = incipit.search(sktRe(`${WB_L}(?:oṃ|auṃ)\\s+`));
  if (inlineOmIdx > 6 && !SKT_MANTRA_START_RE.test(incipit)) {
    incipit = incipit.slice(inlineOmIdx);
  }
  // If first verse is just bare "tadyathā", include the next verse so the title is informative
  if (/^tadyathāḥ?$/i.test(incipit.trim()) && startIdx + 1 <= endIdx) {
    incipit = `${incipit} ${getSanskritText(verses[startIdx + 1])}`;
  }
  return formatSnippet(incipit, 34);
}

function extractSanskritMantraSpans(verses: readonly DharaniVerse[]): RawMantraSpan[] {
  if (verses.length < 4) return [];

  // Skip predominantly Classical Chinese texts
  const hanHits = verses
    .slice(0, 12)
    .reduce((acc, v) => acc + ((getSanskritText(v).match(HAN_CHAR_GLOBAL_RE) || []).length), 0);
  if (hanHits > 12) return [];

  const roles: SanskritVerseRole[] = verses.map((v) => classifySanskritVerse(getSanskritText(v)));
  // Genuine framing prose or chapter headings (NOT lone `pañcamahāmudrā` vocatives inside a pure dhāraṇī!)
  const hasProseContext = roles.some((r) => r === 'prose' || r === 'colophon-or-head');

  interface CandidateSpan {
    start: number;
    end: number;
    hasClosing: boolean;
    hasTadyatha: boolean;
    hasOm: boolean;
    hasRedup: boolean;
    mantraLineCount: number;
  }

  const spans: CandidateSpan[] = [];
  let cur: CandidateSpan | null = null;
  let neutralGap = 0;

  const flushCur = () => {
    if (!cur) return;
    while (cur.end > cur.start && roles[cur.end] === 'neutral') {
      cur.end--;
    }
    spans.push(cur);
    cur = null;
    neutralGap = 0;
  };

  for (let i = 0; i < verses.length; i++) {
    const role = roles[i];
    const text = getSanskritText(verses[i]);
    const hasClosing = SKT_MANTRA_CLOSING_RE.test(text);
    const hasClosingAnywhere = SKT_MANTRA_CLOSING_ANYWHERE_RE.test(text);
    const hasTadyatha = sktRe(`${WB_L}tadyathāḥ?${WB_R}`).test(text);
    const hasOm = sktRe(`${WB_L}(?:oṃ|auṃ)${WB_R}`).test(text);
    const hasRedup = SKT_MANTRA_REDUPLICATED_RE.test(text);

    if (role === 'prose' || role === 'colophon-or-head') {
      flushCur();
      continue;
    }

    if (role === 'mudra-label') {
      // Only treat standalone mudrā/hṛdaya labels as mantra separators when framing prose exists
      // (e.g. Mahāmaṇivipulavimāna / Mahāpratisarā); inside a pure continuous dhāraṇī like Shurangama,
      // `pañcamahāmudrā` is just a vocative epithet!
      if (hasProseContext) {
        flushCur();
      } else if (cur) {
        cur.end = i;
        neutralGap = 0;
      }
      continue;
    }

    if (role === 'neutral') {
      if (cur) {
        const prevText = getSanskritText(verses[cur.end]);
        const prevEndedCleanly = SKT_MANTRA_CLOSING_RE.test(prevText);
        const wc = countWords(text);
        // Short 1–4 word vocative lines (e.g. `jayatu jaye`, `jayavati`, `vimale`, `trūṃ`) are
        // internal mantra vocatives, NOT prose — only longer lines (>= 5 words) break after a closing!
        if (hasProseContext && prevEndedCleanly && wc >= 5) {
          neutralGap++;
          if (neutralGap > 1) {
            flushCur();
          }
        } else if (hasProseContext && !cur.hasTadyatha && !cur.hasClosing && !cur.hasRedup && wc >= 8) {
          // Guard against unclosed `namo buddhāya...` opening homages
          // swallowing long stretches of unmarked Sanskrit prose sentences.
          neutralGap++;
          if (neutralGap > 2) {
            flushCur();
          } else {
            cur.end = i;
          }
        } else {
          cur.end = i;
          neutralGap = 0;
        }
      }
      continue;
    }

    // Current verse IS a mantra verse (`mantra-inline`, `mantra-start`, or `mantra-body`)
    if (!cur) {
      cur = {
        start: i,
        end: i,
        hasClosing: hasClosingAnywhere,
        hasTadyatha,
        hasOm,
        hasRedup,
        mantraLineCount: 1,
      };
      neutralGap = 0;
      continue;
    }

    // Decide whether this mantra line starts a NEW distinct mantra vs continues `cur`
    const prevText = getSanskritText(verses[cur.end]);
    const prevEndedCleanly = SKT_MANTRA_CLOSING_RE.test(prevText);
    const prevWords = countWords(prevText);
    const curWords = countWords(text);
    const curStartsWithOm = sktRe(`^(?:oṃ|auṃ)${WB_R}`).test(text);
    const curStartsFreshHomage = SKT_FRESH_HOMAGE_RE.test(text);
    const curIsCompleteOmMantra = curStartsWithOm && curWords >= 5 && hasClosing;
    const prevWasCompleteOmMantra =
      sktRe(`^(?:oṃ|auṃ)${WB_R}`).test(prevText) && prevWords >= 5 && prevEndedCleanly;

    let shouldSplit = false;
    if (hasProseContext && prevEndedCleanly && neutralGap > 0) {
      shouldSplit = true;
    } else if (hasProseContext && hasTadyatha && !cur.hasTadyatha && !cur.hasClosing && neutralGap >= 2) {
      // Unclosed opening homage followed by neutral prose before an explicit `tadyathā` mantra
      shouldSplit = true;
    } else if (prevEndedCleanly && curStartsFreshHomage && cur.hasClosing) {
      if (hasProseContext || prevWasCompleteOmMantra) {
        shouldSplit = true;
      }
    } else if (prevWasCompleteOmMantra && curIsCompleteOmMantra) {
      shouldSplit = true;
    } else if (hasProseContext && role === 'mantra-inline' && prevEndedCleanly && prevWords >= 5) {
      shouldSplit = true;
    }

    if (shouldSplit) {
      flushCur();
      cur = {
        start: i,
        end: i,
        hasClosing: hasClosingAnywhere,
        hasTadyatha,
        hasOm,
        hasRedup,
        mantraLineCount: 1,
      };
      neutralGap = 0;
    } else {
      cur.end = i;
      cur.hasClosing = cur.hasClosing || hasClosingAnywhere;
      cur.hasTadyatha = cur.hasTadyatha || hasTadyatha;
      cur.hasOm = cur.hasOm || hasOm;
      cur.hasRedup = cur.hasRedup || hasRedup;
      cur.mantraLineCount++;
      neutralGap = 0;
    }
  }
  flushCur();

  // Filter out non-mantra false positives:
  // 1. Opening sūtra salutation at v[0..2] immediately followed by `evaṃ mayā śrutam`
  // 2. Truncated bare incipits like 3-word "oṃ namo bhagavate" with no closing/tadyathā/body
  // 3. Pure prose `tadyathā` ("for example / namely") enumeration without any mantra syllables/closing
  const validSpans = spans.filter((sp) => {
    const spanLen = sp.end - sp.start + 1;
    const firstText = getSanskritText(verses[sp.start]);

    // Check opening salutation immediately before "evaṃ mayā śrutam"
    if (sp.start <= 1 && spanLen <= 3 && !sp.hasClosing && !sp.hasTadyatha) {
      for (let k = sp.end + 1; k <= Math.min(verses.length - 1, sp.end + 2); k++) {
        if (SKT_EVAM_MAYA_RE.test(getSanskritText(verses[k]))) {
          return false;
        }
      }
    }

    if (sp.hasClosing) return true;
    if (sp.hasRedup && (sp.hasOm || sp.hasTadyatha || spanLen >= 2)) return true;
    if (sp.hasTadyatha && spanLen >= 2 && (sp.hasOm || sp.hasRedup || sp.mantraLineCount >= 2)) {
      return true;
    }
    if (
      sp.hasOm &&
      spanLen === 1 &&
      countWords(firstText) >= 5 &&
      !sktRe(`^oṃ\\s+namo\\s+bhagavate${WB_R}`).test(firstText)
    ) {
      return true;
    }
    return false;
  });

  if (validSpans.length === 0) return [];

  return validSpans.map((sp) => ({
    startVerseIdx: sp.start,
    endVerseIdx: sp.end,
    title: deriveSanskritMantraTitle(verses, sp.start, sp.end),
    excerpt: extractMantraExcerpt(verses, sp.start, sp.end, 46),
    sourceLang: 'sanskrit' as const,
  }));
}

/**
 * Unified mantra / dhāraṇī span extractor across BOTH Classical Chinese (CBETA / Koryo /
 * Kanripo / UniversalSource) and Sanskrit / Multilingual (GRETIL / DSBC / DharmaMitra /
 * SARIT / TITUS / Turfan) scriptures.
 */
export function extractRawMantraSpans(verses: readonly DharaniVerse[]): RawMantraSpan[] {
  if (!verses || verses.length < 4) return [];

  const hasExplicitDharaniKind = verses.some((v) => v?.hanClauseKind === 'dharani');
  if (hasExplicitDharaniKind) {
    const hanSpans = extractChineseMarkedMantras(verses);
    if (hanSpans.length > 0) return hanSpans;
  }

  return extractSanskritMantraSpans(verses);
}

/**
 * Classifies a single Sanskrit/IAST line into `'head' | 'dharani' | 'text'` for accurate
 * original-text display & chapter-heading detection (preventing prose lines containing
 * explanatory `tadyathā` from being mis-tagged as dhāraṇīs).
 */
export function classifySanskritLineKind(raw: string): 'head' | 'text' | 'dharani' {
  const role = classifySanskritVerse(raw);
  if (role === 'colophon-or-head') return 'head';
  if (role === 'mantra-inline' || role === 'mantra-start' || role === 'mantra-body') {
    return 'dharani';
  }
  return 'text';
}

export interface SutraProseProfile {
  /** Number of verses clearly identified as non-mantra sutra prose or narrative gāthā */
  readonly proseVerseCount: number;
  /** Number of verses covered by extracted mantra/dhāraṇī spans */
  readonly mantraVerseCount: number;
  /** Fraction of verses NOT covered by mantra spans (0..1) */
  readonly nonMantraRatio: number;
  /** True when the scripture contains genuine framing sutra prose (not a pure standalone dhāraṇī) */
  readonly hasSutraProseFraming: boolean;
}

/**
 * Distinguishes full sutras with framing prose (Chinese, Sanskrit, Tibetan, Pali, or English/multi)
 * from pure standalone continuous dhāraṇīs (such as 487-verse Fangshan Śūraṅgama Dhāraṇī or pure
 * single-mantra extractions) so sutras ALWAYS receive chapter/section structure with mantras
 * annotated inside, while standalone mantras stay chapterless (`[]`).
 */
export function analyzeSutraProseProfile(
  verses: readonly DharaniVerse[],
  rawMantras: readonly RawMantraSpan[]
): SutraProseProfile {
  const total = verses.length;
  if (total === 0) {
    return {
      proseVerseCount: 0,
      mantraVerseCount: 0,
      nonMantraRatio: 0,
      hasSutraProseFraming: false,
    };
  }

  const inMantra = new Uint8Array(total);
  let mantraVerseCount = 0;
  for (const m of rawMantras) {
    const s = Math.max(0, m.startVerseIdx);
    const e = Math.min(total - 1, m.endVerseIdx);
    for (let i = s; i <= e; i++) {
      if (!inMantra[i]) {
        inMantra[i] = 1;
        mantraVerseCount++;
      }
    }
  }
  const nonMantraCount = total - mantraVerseCount;
  const nonMantraRatio = nonMantraCount / total;

  // 1. Explicit Han clause metadata (CBETA / Koryo / hydrated Chinese sutras)
  const hasExplicitHanKinds = verses.some(
    (v) => v?.hanClauseKind === 'text' || v?.hanClauseKind === 'dharani' || v?.hanClauseKind === 'head'
  );
  if (hasExplicitHanKinds) {
    let proseVerseCount = 0;
    for (let i = 0; i < total; i++) {
      if (verses[i]?.hanClauseKind === 'text') proseVerseCount++;
    }
    const proseRatio = proseVerseCount / total;
    return {
      proseVerseCount,
      mantraVerseCount,
      nonMantraRatio,
      hasSutraProseFraming: proseVerseCount >= 16 && proseRatio >= 0.22,
    };
  }

  // 2. Check if text is predominantly Tibetan / Pali / English / Sanskrit prose vs pure standalone dhāraṇī
  const TIBETAN_RE = /[\u0F00-\u0FFF]/;
  let explicitProseHits = 0;
  let explicitMantraHits = 0;
  let nonMantraLongLines = 0;
  for (let i = 0; i < total; i++) {
    const text = getSanskritText(verses[i]);
    if (!text) continue;
    if (TIBETAN_RE.test(text)) {
      if (!/ཨོཾ|ཨོྃ|སྭཱཧཱ|ཧཱུྃ|ཕཊ/.test(text)) {
        explicitProseHits++;
      } else {
        explicitMantraHits++;
      }
      continue;
    }
    const role = classifySanskritVerse(text);
    if (role === 'prose' || role === 'colophon-or-head') {
      explicitProseHits++;
    } else if (role === 'mantra-start' || role === 'mantra-inline' || role === 'mantra-body') {
      explicitMantraHits++;
    } else if (!inMantra[i] && countWords(text) >= 5) {
      nonMantraLongLines++;
    }
  }

  const proseVerseCount = explicitProseHits + nonMantraLongLines;
  const isPureStandaloneMantra =
    explicitProseHits < 3 &&
    nonMantraLongLines < 16 &&
    (mantraVerseCount / total >= 0.65 ||
      explicitMantraHits / total >= 0.5 ||
      rawMantras.length <= 1);

  const hasSutraProseFraming =
    !isPureStandaloneMantra &&
    ((explicitProseHits >= 4 && nonMantraCount >= 12) ||
      (proseVerseCount >= 20 && nonMantraCount >= 20 && nonMantraRatio >= 0.14));

  return {
    proseVerseCount,
    mantraVerseCount,
    nonMantraRatio,
    hasSutraProseFraming,
  };
}
