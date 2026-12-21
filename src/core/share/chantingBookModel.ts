/**
 * src/core/share/chantingBookModel.ts
 *
 * Shared Ren Hui Cao Tang (仁慧草堂) Scholarly Chanting Book Document Compiler.
 * Compiles any `DharaniEntry` (Classical Chinese CBETA sutra OR multi-script Sanskrit dhāraṇī)
 * OR raw CBETA scripture paragraphs into a single normalized `ChantingBookDocument` consumed by:
 *   - `docxBookExporter.ts` (True native Microsoft Word / WPS `.docx` with `<w:ruby>` phonetic guides)
 *   - `pdfBookExporter.ts`  (Direct downloadable A4 `.pdf` + instant vector A4 Print-to-PDF sheet)
 *
 * Guarantees:
 *   - 100% consistent Ren Hui Cao Tang Buddhist & Tang Esoteric Mantra審音 (`analyzeBuddhistChineseG2p`)
 *   - Inline *割註* (`(一)(二)`, `(二合)`, `(引)`, `(上聲下同)`, `(呼憾反)`) are NEVER given Ruby pinyin
 *   - Smart paragraph merging so single-line Douyin Theater clauses flow cleanly into book paragraphs
 *   - Automatic deduplicated 「本经佛经审音正读表」 appendix
 */

import type { DharaniEntry, DharaniVerse } from '../../types/kosaTypes';
import {
  analyzeBuddhistChineseG2p,
  ensureUnihanPinyinLoaded,
  sanitizeSutraTextForRecitation,
  type HanSyllableToken,
} from '../chinese/buddhistG2p';
import {
  isClassicalChineseOnlyEntry,
  isFangshanReconstructedChantableEntry,
  resolveEffectiveVerseFields,
} from '../provenance/fieldProvenance';
import { sanitizePosterFileBaseName } from './filenameSanitizer';

export type ChantingBookRubyMode = 'all' | 'overrides' | 'off';

export interface ChantingBookLayerFlags {
  showSiddham?: boolean;
  showModernPhoneticZh?: boolean;
  showIast?: boolean;
  showDevanagari?: boolean;
  showClassicalZh?: boolean;
  showMeaningZh?: boolean;
  showMeaningEn?: boolean;
  showIpa?: boolean;
}

export interface ChantingBookHanParagraphBlock {
  type: 'han-paragraph';
  kind: 'head' | 'text' | 'dharani';
  text: string;
  tokens: HanSyllableToken[];
  isMantraContext: boolean;
}

export interface ChantingBookSanskritVerseBlock {
  type: 'sanskrit-verse';
  verseNumber: number;
  siddham?: string;
  devanagari?: string;
  iast?: string;
  modernPhoneticZh?: string;
  classicalText?: string;
  classicalTokens?: HanSyllableToken[];
  meaningZh?: string;
  meaningEn?: string;
  ipa?: string;
}

export type ChantingBookBlock = ChantingBookHanParagraphBlock | ChantingBookSanskritVerseBlock;

export interface ChantingBookAuditEntry {
  text: string;
  pinyinMarked: string;
  note?: string;
}

export interface ChantingBookDocument {
  title: string;
  subtitle: string;
  provenanceBadge: string;
  isClassicalChineseBook: boolean;
  rubyMode: ChantingBookRubyMode;
  qrUrl: string;
  officialSiteUrl: string;
  totalClauseCount: number;
  totalSpokenHanCount: number;
  blocks: ChantingBookBlock[];
  auditGlossary: ChantingBookAuditEntry[];
  fileBaseName: string;
}

export interface HanBookParagraphInput {
  index?: number;
  text: string;
  kind: 'head' | 'text' | 'dharani';
}

const RARE_CJK_BOOK_RE = /[\u3400-\u4DBF\u{20000}-\u{323AF}]/u;

/**
 * Unified Ruby visibility rule shared identically across `.docx`, `.pdf`, vector print HTML,
 * and mobile share posters:
 *   - Inline *割註* (`tok.isGloss`) NEVER receives Ruby pinyin.
 *   - `'all'`: every spoken Han character receives tone-marked Pinyin above it (Ren Hui Cao Tang full chanting book).
 *   - `'overrides'`: Buddhist审音 overrides & rare CJK Ext-A..I characters receive Pinyin.
 *   - `'off'`: clean un-annotated text (still preserves *割註* small styling).
 */
export function shouldAnnotateHanToken(
  tok: HanSyllableToken,
  rubyMode: ChantingBookRubyMode
): boolean {
  if (rubyMode === 'off') return false;
  if (tok.isGloss || !tok.isHan || !tok.pinyinMarked) return false;
  if (rubyMode === 'all') return true;
  return Boolean(tok.isBuddhistOverride || RARE_CJK_BOOK_RE.test(tok.char));
}

function cleanDisplayTitle(raw: string): string {
  return String(raw || '佛经念诵本')
    .replace(/^[《「『【]+|[》」』】]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildChantingBookFileName(
  title: string,
  rubyMode: ChantingBookRubyMode,
  ext: 'pdf' | 'docx' | 'html'
): string {
  const safe = sanitizePosterFileBaseName(cleanDisplayTitle(title), 36);
  const modeSuffix =
    rubyMode === 'all' ? '仁慧草堂注音念诵本' : rubyMode === 'overrides' ? '佛经审音念诵本' : '经文念诵本';
  return `${safe}_${modeSuffix}.${ext}`;
}

function collectHighlights(
  highlights: ReadonlyArray<{ text: string; pinyinMarked: string; note?: string }>,
  seen: Set<string>,
  out: ChantingBookAuditEntry[]
): void {
  for (const h of highlights) {
    if (!h.text || !h.pinyinMarked) continue;
    const key = `${h.text}|${h.pinyinMarked}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ text: h.text, pinyinMarked: h.pinyinMarked, note: h.note });
  }
}

/**
 * Reconstructs natural Ren Hui Cao Tang book paragraphs from single-line Theater clauses so
 * long sutras (e.g. 3,525-clause T19n1006) flow cleanly on A4 pages instead of breaking every 10 chars.
 */
function mergeTheaterHanClausesIntoBookParagraphs(
  verses: ReadonlyArray<DharaniVerse>
): Array<{ kind: 'head' | 'text' | 'dharani'; text: string }> {
  const out: Array<{ kind: 'head' | 'text' | 'dharani'; text: string }> = [];
  if (verses.length === 0) return out;

  // Keep short selections (<= 8 verses) crisp & close to original line breaks
  const compactMode = verses.length <= 8;

  let bufKind: 'head' | 'text' | 'dharani' | null = null;
  let bufParts: string[] = [];
  let bufChars = 0;
  let bufCount = 0;

  const flush = () => {
    if (!bufKind || bufParts.length === 0) {
      bufKind = null;
      bufParts = [];
      bufChars = 0;
      bufCount = 0;
      return;
    }
    const joiner = bufKind === 'dharani' ? ' ' : '';
    const merged = bufParts.join(joiner).replace(/[ \t]{2,}/g, ' ').trim();
    if (merged) {
      out.push({ kind: bufKind, text: merged });
    }
    bufKind = null;
    bufParts = [];
    bufChars = 0;
    bufCount = 0;
  };

  for (const v of verses) {
    const raw = (v.classicalTranslitZh || '').trim();
    if (!raw) continue;
    const kind: 'head' | 'text' | 'dharani' = v.hanClauseKind ?? 'text';

    if (kind === 'head') {
      flush();
      out.push({ kind: 'head', text: raw });
      continue;
    }

    if (compactMode) {
      flush();
      out.push({ kind, text: raw });
      continue;
    }

    if (bufKind !== null && bufKind !== kind) {
      flush();
    }

    bufKind = kind;
    bufParts.push(raw);
    bufChars += Array.from(raw).length;
    bufCount++;

    if (kind === 'dharani') {
      // Group numbered mantra phrases cleanly (~8–10 phrases per breathing paragraph, or on terminal stop)
      if (bufCount >= 10 || bufChars >= 95 || /[。！？]$/.test(raw)) {
        flush();
      }
    } else {
      // Classical prose: flush cleanly on full stop once paragraph reaches comfortable book length
      const endsSentence = /[。！？？」』]$/.test(raw);
      if ((endsSentence && bufChars >= 105) || bufChars >= 210) {
        flush();
      }
    }
  }
  flush();
  return out;
}

/**
 * Compiles a `DharaniEntry` (Classical Chinese sutra OR Sanskrit/multi-script dhāraṇī)
 * into a structured `ChantingBookDocument`. Ensure `ensureUnihanPinyinLoaded()` is awaited first
 * in async browser flows for full 44,692-char CJK coverage.
 */
export function buildChantingBookFromEntry(opts: {
  entry: DharaniEntry;
  selectedVerseIndices?: readonly number[];
  layers?: ChantingBookLayerFlags;
  rubyMode?: ChantingBookRubyMode;
  qrUrl?: string;
  officialSiteUrl?: string;
}): ChantingBookDocument {
  const {
    entry,
    selectedVerseIndices,
    layers,
    rubyMode = 'all',
    qrUrl = 'https://sarvakosa.com',
    officialSiteUrl = 'https://sarvakosa.com',
  } = opts;

  const isStrictChineseOnly =
    isClassicalChineseOnlyEntry(entry) && !isFangshanReconstructedChantableEntry(entry);

  const activeVerses: DharaniVerse[] =
    selectedVerseIndices && selectedVerseIndices.length > 0
      ? selectedVerseIndices
          .filter((i) => i >= 0 && i < entry.verses.length)
          .map((i) => entry.verses[i])
      : entry.verses;

  const title = cleanDisplayTitle(entry.titleZh || entry.titleSanskritIast || '佛经念诵本');
  const subtitleParts: string[] = [];
  if (entry.translatorZh?.trim()) subtitleParts.push(entry.translatorZh.trim());
  if (entry.provenance?.cbetaId?.trim()) {
    subtitleParts.push(`CBETA ${entry.provenance.cbetaId.trim()}`);
  } else if (entry.taishoNo?.trim()) {
    subtitleParts.push(entry.taishoNo.trim());
  } else if (entry.provenance?.databaseBadgeZh?.trim()) {
    subtitleParts.push(entry.provenance.databaseBadgeZh.trim());
  }
  const subtitle = subtitleParts.join(' · ') || '梵音宝典 · 传统佛经正音念诵本';
  const provenanceBadge =
    entry.provenance?.cbetaId?.trim() ||
    entry.taishoNo?.trim() ||
    entry.provenance?.databaseBadgeZh?.trim() ||
    '梵音宝典';

  const blocks: ChantingBookBlock[] = [];
  const auditGlossary: ChantingBookAuditEntry[] = [];
  const seenAudit = new Set<string>();
  let totalSpokenHanCount = 0;

  if (isStrictChineseOnly) {
    const mergedParas = mergeTheaterHanClausesIntoBookParagraphs(activeVerses);
    for (const para of mergedParas) {
      const cleaned = sanitizeSutraTextForRecitation(para.text);
      if (!cleaned) continue;
      const g2p = analyzeBuddhistChineseG2p(
        cleaned,
        para.kind === 'dharani' ? { isMantraContext: true } : undefined
      );
      totalSpokenHanCount += g2p.tokens.filter((t) => t.isHan).length;
      collectHighlights(g2p.highlights, seenAudit, auditGlossary);
      blocks.push({
        type: 'han-paragraph',
        kind: para.kind,
        text: cleaned,
        tokens: g2p.tokens,
        isMantraContext: g2p.isMantraContext,
      });
    }
  } else {
    const showSiddham = layers?.showSiddham ?? true;
    const showDevanagari = layers?.showDevanagari ?? false;
    const showIast = layers?.showIast ?? true;
    const showModernPhoneticZh = layers?.showModernPhoneticZh ?? true;
    const showClassicalZh = layers?.showClassicalZh ?? true;
    const showMeaningZh = layers?.showMeaningZh ?? false;
    const showMeaningEn = layers?.showMeaningEn ?? false;
    const showIpa = layers?.showIpa ?? false;

    for (const verse of activeVerses) {
      const eff = resolveEffectiveVerseFields(verse, false);
      const siddham =
        showSiddham && eff.siddhamText.trim() ? eff.siddhamText.trim() : undefined;
      const devanagari =
        showDevanagari && eff.devanagariText.trim() ? eff.devanagariText.trim() : undefined;
      const iast = showIast && eff.iastText.trim() ? eff.iastText.trim() : undefined;
      const modernPhoneticZh =
        showModernPhoneticZh && eff.modernPhoneticZh.trim()
          ? eff.modernPhoneticZh.trim()
          : undefined;
      const classicalText =
        showClassicalZh &&
        eff.classicalTranslitOrigin !== 'derived-reference' &&
        eff.classicalTranslitZh.trim()
          ? sanitizeSutraTextForRecitation(eff.classicalTranslitZh.trim())
          : undefined;

      let classicalTokens: HanSyllableToken[] | undefined;
      if (classicalText) {
        const g2p = analyzeBuddhistChineseG2p(classicalText, { isMantraContext: true });
        classicalTokens = g2p.tokens;
        totalSpokenHanCount += g2p.tokens.filter((t) => t.isHan).length;
        collectHighlights(g2p.highlights, seenAudit, auditGlossary);
      }

      const meaningZh = showMeaningZh && eff.meaningZh.trim() ? eff.meaningZh.trim() : undefined;
      const meaningEn = showMeaningEn && eff.meaningEn.trim() ? eff.meaningEn.trim() : undefined;
      const ipa = showIpa && eff.ipaText.trim() ? eff.ipaText.trim() : undefined;

      if (
        !siddham &&
        !devanagari &&
        !iast &&
        !modernPhoneticZh &&
        !classicalText &&
        !meaningZh &&
        !meaningEn &&
        !ipa
      ) {
        continue;
      }

      blocks.push({
        type: 'sanskrit-verse',
        verseNumber: verse.index,
        siddham,
        devanagari,
        iast,
        modernPhoneticZh,
        classicalText,
        classicalTokens,
        meaningZh,
        meaningEn,
        ipa,
      });
    }
  }

  return {
    title,
    subtitle,
    provenanceBadge,
    isClassicalChineseBook: isStrictChineseOnly,
    rubyMode,
    qrUrl,
    officialSiteUrl,
    totalClauseCount: activeVerses.length,
    totalSpokenHanCount,
    blocks,
    auditGlossary: auditGlossary.slice(0, 80),
    fileBaseName: sanitizePosterFileBaseName(title, 36),
  };
}

/**
 * Compiles raw CBETA / Canon Reader paragraphs directly into a Ren Hui Cao Tang Chanting Book,
 * preserving authentic paragraph breaks (`head` / `text` / `dharani`) 1-to-1.
 */
export function buildChantingBookFromHanParagraphs(opts: {
  title: string;
  subtitle?: string;
  provenanceBadge?: string;
  paragraphs: ReadonlyArray<HanBookParagraphInput>;
  rubyMode?: ChantingBookRubyMode;
  qrUrl?: string;
  officialSiteUrl?: string;
}): ChantingBookDocument {
  const {
    paragraphs,
    rubyMode = 'all',
    qrUrl = 'https://sarvakosa.com',
    officialSiteUrl = 'https://sarvakosa.com',
  } = opts;
  const title = cleanDisplayTitle(opts.title);
  const subtitle = (opts.subtitle || '梵音宝典 · 仁慧草堂式佛经注音念诵本').trim();
  const provenanceBadge = (opts.provenanceBadge || 'CBETA 汉文大藏经').trim();

  const blocks: ChantingBookBlock[] = [];
  const auditGlossary: ChantingBookAuditEntry[] = [];
  const seenAudit = new Set<string>();
  let totalSpokenHanCount = 0;

  for (const para of paragraphs) {
    const cleaned = sanitizeSutraTextForRecitation(para.text);
    if (!cleaned) continue;
    const g2p = analyzeBuddhistChineseG2p(
      cleaned,
      para.kind === 'dharani' ? { isMantraContext: true } : undefined
    );
    totalSpokenHanCount += g2p.tokens.filter((t) => t.isHan).length;
    collectHighlights(g2p.highlights, seenAudit, auditGlossary);
    blocks.push({
      type: 'han-paragraph',
      kind: para.kind,
      text: cleaned,
      tokens: g2p.tokens,
      isMantraContext: g2p.isMantraContext,
    });
  }

  return {
    title,
    subtitle,
    provenanceBadge,
    isClassicalChineseBook: true,
    rubyMode,
    qrUrl,
    officialSiteUrl,
    totalClauseCount: blocks.length,
    totalSpokenHanCount,
    blocks,
    auditGlossary: auditGlossary.slice(0, 80),
    fileBaseName: sanitizePosterFileBaseName(title, 36),
  };
}

export async function prepareChantingBookFromEntry(
  opts: Parameters<typeof buildChantingBookFromEntry>[0]
): Promise<ChantingBookDocument> {
  await ensureUnihanPinyinLoaded();
  return buildChantingBookFromEntry(opts);
}

export async function prepareChantingBookFromHanParagraphs(
  opts: Parameters<typeof buildChantingBookFromHanParagraphs>[0]
): Promise<ChantingBookDocument> {
  await ensureUnihanPinyinLoaded();
  return buildChantingBookFromHanParagraphs(opts);
}
