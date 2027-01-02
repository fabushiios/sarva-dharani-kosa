/**
 * src/core/theater/mantraVisualContent.ts
 *
 * Shared pure-script & mixed-script content resolver for BOTH the Circular Mantra Wheel (咒轮)
 * and the Full-Content 3D Conical Pagoda (全本圆锥咒塔).
 *
 * Guarantees:
 * - Default mode preserves 100% authentic single-script database fidelity (no unauthorized mixing).
 * - Explicit user selection cleanly switches between any available pure script
 *   (纯悉昙 / 纯汉字 / 纯IAST / 纯天城 / 纯藏文) or harmonic multi-script 混合 mode.
 * - Shaping-safe grapheme splitting never breaks Siddhaṃ/Devanāgarī/Tibetan vowel signs or conjuncts.
 */

import type { DharaniEntry, DharaniVerse } from '../../types/kosaTypes';
import { extractReaderDisplayTitle } from '../reader/readingPresentation';
import { iastToSiddham } from '../sanskrit/transliterator';

export type WheelOriginalScriptMode =
  | 'siddham'
  | 'iast-siddham'
  | 'devanagari'
  | 'diplomatic'
  | 'iast'
  | 'classical';

export type MantraScriptOptionId =
  | 'siddham'
  | 'han'
  | 'iast'
  | 'devanagari'
  | 'diplomatic';

export type MantraContentMode = MantraScriptOptionId | 'mixed';

export interface MantraContentSelection {
  mode: MantraContentMode;
  /** Ordered subset of scripts when `mode === 'mixed'` (defaults to all available scripts) */
  mixedScripts?: MantraScriptOptionId[];
}

export interface AvailableMantraScriptOption {
  id: MantraScriptOptionId;
  pureLabelZh: string;
  shortLabelZh: string;
  isOriginalDefault: boolean;
  verseCoverage: number;
}

export interface ResolvedMantraContentPlan {
  mode: MantraContentMode;
  activeScripts: MantraScriptOptionId[];
  originalScriptMode: WheelOriginalScriptMode;
  /** Human-readable badge label (e.g. '原典古汉', '纯悉昙', '纯汉字', '纯IAST', '混合 · 悉昙/汉字/IAST') */
  labelZh: string;
  /** Compact tag used in filenames (e.g. '纯悉昙', '纯汉字', '纯IAST', '混合') */
  fileTagZh: string;
  isMixed: boolean;
  isDefaultOriginal: boolean;
  cacheKey: string;
}

export type MantraRingScriptClass =
  | 'mw-ring-siddham'
  | 'mw-ring-han'
  | 'mw-ring-iast'
  | 'mw-ring-deva'
  | 'mw-ring-tibetan'
  | 'mw-ring-mixed';

export interface VerseClusterStreamItem {
  verseIdx: number;
  text: string;
  clusters: string[];
  emWidth: number;
}

export const SIDDHAM_RANGE_RE = /[\u{11580}-\u{115FF}]/u;
export const SIDDHAM_MARK_RE = /[\u{115AF}-\u{115C0}\u{115DC}-\u{115DD}]/u;
export const DEVANAGARI_RANGE_RE = /[\u0900-\u097F]/;
export const DEVANAGARI_MARK_RE = /[\u0900-\u0903\u093A-\u094F\u0951-\u0957\u0962-\u0963]/;
export const TIBETAN_RANGE_RE = /[\u0F00-\u0FFF]/;
export const TIBETAN_SUB_RE = /[\u0F71-\u0F84\u0F86-\u0F87\u0F90-\u0FBC]/;
export const HAN_RANGE_RE = /[\u3400-\u9FFF\uF900-\uFAFF\u{20000}-\u{323AF}]/u;
export const LATIN_SANSKRIT_RE = /[a-zA-Zāīūṛṝḷṃḥṅñṭḍṇśṣ]/;

const SCRIPT_ORDER: readonly MantraScriptOptionId[] = [
  'siddham',
  'han',
  'iast',
  'devanagari',
  'diplomatic',
];

/**
 * Splits text into shaping-safe grapheme clusters so Siddhaṃ, Devanāgarī, and Tibetan
 * combining vowel marks and virama conjuncts are NEVER severed from their base glyph.
 */
export function splitScriptGraphemes(text: string): string[] {
  const codePoints = Array.from(text);
  const clusters: string[] = [];
  for (let i = 0; i < codePoints.length; i++) {
    const ch = codePoints[i];
    const isCombining =
      SIDDHAM_MARK_RE.test(ch) || DEVANAGARI_MARK_RE.test(ch) || TIBETAN_SUB_RE.test(ch);
    if (clusters.length > 0 && isCombining) {
      clusters[clusters.length - 1] += ch;
      if (
        (ch === '\u{115BF}' || ch === '\u094D') &&
        i + 1 < codePoints.length &&
        !(/\s/.test(codePoints[i + 1]))
      ) {
        clusters[clusters.length - 1] += codePoints[i + 1];
        i++;
      }
    } else {
      clusters.push(ch);
    }
  }
  return clusters;
}

export function estimateClusterEmWidth(cluster: string): number {
  if (!cluster) return 0;
  if (/^\s+$/.test(cluster)) return 0.26;
  if (cluster === '𑗂' || cluster === '𑗃' || cluster === '।' || cluster === '།') return 0.36;
  if (cluster === '·' || cluster === '•' || cluster === '❖') return 0.42;
  if (HAN_RANGE_RE.test(cluster)) return 0.96;
  if (SIDDHAM_RANGE_RE.test(cluster)) {
    return cluster.length > 2 ? 0.68 : 0.53;
  }
  if (DEVANAGARI_RANGE_RE.test(cluster)) {
    return cluster.length > 2 ? 0.68 : 0.56;
  }
  if (TIBETAN_RANGE_RE.test(cluster)) {
    return 0.58;
  }
  if (cluster.length === 1) {
    if ('ilīıtrjfI1.,;:\'-'.includes(cluster)) return 0.34;
    if ('mwMWĀŪŌ'.includes(cluster)) return 0.72;
  }
  return 0.5;
}

export function measureClustersEmWidth(clusters: string[]): number {
  let sum = 0;
  for (let i = 0; i < clusters.length; i++) {
    sum += estimateClusterEmWidth(clusters[i]);
  }
  return sum;
}

export function safeIastToSiddham(raw: string | undefined): string {
  const candidate = (raw || '').trim();
  if (!candidate || !LATIN_SANSKRIT_RE.test(candidate)) return '';
  if (/^[A-Z]\d+n\d+/i.test(candidate)) return '';
  const cleaned = candidate
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[0-9|/:;.,!?'"~`@#$%^&*_+={}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return iastToSiddham(cleaned).replace(/\s+/g, ' ').trim();
}

export function cleanHanKeepOriginal(raw: string | undefined): string {
  const cleaned = (raw || '')
    .replace(/\([^)]*\)/g, '')
    .replace(/（[^）]*）/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(
      /[a-zA-Z\u00C0-\u024F\u1E00-\u1EFF0-9_~`@#$%^&*+=<>|\\/"'.,:;!?·\-—–，、。；：！？「」『』《》〈〉【】()[\]{}]/g,
      ''
    )
    .replace(/\s+/g, '')
    .trim();
  return HAN_RANGE_RE.test(cleaned) ? cleaned : '';
}

export function extractCenterBija(entry: DharaniEntry): string | null {
  if (!entry.bijaIast || !entry.bijaIast.trim()) return null;
  const firstBijaWord = entry.bijaIast.trim().split(/[\s,/]+/)[0] || '';
  const lower = firstBijaWord.toLowerCase();
  if (!lower || lower === 'oṃ' || lower === 'om' || lower === 'auṃ') return null;
  const sid = safeIastToSiddham(firstBijaWord);
  const clusters = splitScriptGraphemes(sid);
  return sid && clusters.length >= 1 && clusters.length <= 2 ? sid : null;
}

/**
 * Determines the SINGLE authentic original script mode for an entry strictly from its source database.
 */
export function resolveEntryOriginalScriptMode(entry: DharaniEntry): WheelOriginalScriptMode {
  const verses = entry.verses || [];
  const total = verses.length;
  if (total === 0) {
    const dbId = entry.provenance?.databaseId || '';
    const isHanDb =
      dbId === 'db1_fangshan' ||
      dbId === 'db2_taisho_ext' ||
      dbId === 'db25_koryo_tripitaka' ||
      entry.id.startsWith('canon-scripture-');
    const snip = (entry.provenance?.rawSnippet || '').trim();
    if (snip) {
      if (SIDDHAM_RANGE_RE.test(snip)) return 'siddham';
      if (DEVANAGARI_RANGE_RE.test(snip)) return 'devanagari';
      if (TIBETAN_RANGE_RE.test(snip)) return 'diplomatic';
      if (isHanDb) return 'classical';
      if (HAN_RANGE_RE.test(snip) && !LATIN_SANSKRIT_RE.test(snip.slice(0, 24))) return 'classical';
      if (LATIN_SANSKRIT_RE.test(snip)) return 'iast-siddham';
    }
    return isHanDb ? 'classical' : 'iast-siddham';
  }

  let sidOrig = 0;
  let devaOrig = 0;
  let dipOrig = 0;
  let tibDipOrig = 0;
  let iastOrig = 0;
  let hanOrig = 0;
  let anySid = 0;
  let anyDeva = 0;
  let anyHan = 0;
  let anyIast = 0;

  for (let i = 0; i < total; i++) {
    const v = verses[i];
    if (!v) continue;
    const fs = v.fieldSources;
    const hasSid = Boolean(v.siddhamOriginal && v.siddhamOriginal.trim().length > 0);
    const hasDeva = Boolean(v.devanagariOriginal && v.devanagariOriginal.trim().length > 0);
    const hasDip = Boolean(v.diplomaticOriginal && v.diplomaticOriginal.trim().length > 0);
    const hasIast = Boolean(v.iast && v.iast.trim().length > 0);
    const hasHan = Boolean(cleanHanKeepOriginal(v.classicalTranslitZh));

    if (hasSid) {
      anySid++;
      if (!fs?.siddham || fs.siddham === 'db-original') sidOrig++;
    }
    if (hasDeva) {
      anyDeva++;
      if (!fs?.devanagari || fs.devanagari === 'db-original') devaOrig++;
    }
    if (hasDip) {
      dipOrig++;
      if (TIBETAN_RANGE_RE.test(v.diplomaticOriginal!)) tibDipOrig++;
    }
    if (hasIast) {
      anyIast++;
      if (fs?.iast === 'db-original') iastOrig++;
    }
    if (hasHan) {
      anyHan++;
      if (!fs?.classicalTranslitZh || fs.classicalTranslitZh === 'db-original') hanOrig++;
    }
  }

  if (sidOrig > 0 && sidOrig >= total * 0.8) return 'siddham';
  if (tibDipOrig > 0 && tibDipOrig >= total * 0.5) return 'diplomatic';
  if (iastOrig > 0 && iastOrig >= total * 0.5) return 'iast-siddham';
  if (devaOrig > 0 && devaOrig >= total * 0.8) return 'devanagari';
  if (hanOrig > 0 && hanOrig >= total * 0.5) return 'classical';
  if (dipOrig > 0 && dipOrig >= total * 0.5) return 'diplomatic';

  if (sidOrig > 0) return 'siddham';
  if (iastOrig > 0) return 'iast-siddham';
  if (hanOrig > 0) return 'classical';
  if (devaOrig > 0) return 'devanagari';
  if (dipOrig > 0) return 'diplomatic';

  const ranked: Array<{ mode: WheelOriginalScriptMode; count: number }> = [
    { mode: 'siddham', count: anySid },
    { mode: 'iast-siddham', count: anyIast },
    { mode: 'devanagari', count: anyDeva },
    { mode: 'classical', count: anyHan },
  ];
  ranked.sort((a, b) => b.count - a.count);
  return ranked[0].count > 0 ? ranked[0].mode : 'classical';
}

export function originalModeToScriptOptionId(mode: WheelOriginalScriptMode): MantraScriptOptionId {
  switch (mode) {
    case 'siddham':
    case 'iast-siddham':
      return 'siddham';
    case 'classical':
      return 'han';
    case 'iast':
      return 'iast';
    case 'devanagari':
      return 'devanagari';
    case 'diplomatic':
      return 'diplomatic';
  }
}

export function getOriginalScriptLabel(mode: WheelOriginalScriptMode, sampleText = ''): string {
  switch (mode) {
    case 'siddham':
      return '原典悉昙';
    case 'iast-siddham':
      return '梵本悉昙';
    case 'devanagari':
      return '原典天城';
    case 'diplomatic':
      return TIBETAN_RANGE_RE.test(sampleText) ? '原典藏文' : '原典写本';
    case 'iast':
      return '原典梵文';
    case 'classical':
      return '原典古汉';
  }
}

export function getScriptOptionLabels(
  id: MantraScriptOptionId,
  sampleText = ''
): { pureLabelZh: string; shortLabelZh: string } {
  switch (id) {
    case 'siddham':
      return { pureLabelZh: '纯悉昙', shortLabelZh: '悉昙' };
    case 'han':
      return { pureLabelZh: '纯汉字', shortLabelZh: '汉字' };
    case 'iast':
      return { pureLabelZh: '纯IAST', shortLabelZh: 'IAST' };
    case 'devanagari':
      return { pureLabelZh: '纯天城', shortLabelZh: '天城' };
    case 'diplomatic':
      return TIBETAN_RANGE_RE.test(sampleText)
        ? { pureLabelZh: '纯藏文', shortLabelZh: '藏文' }
        : { pureLabelZh: '纯写本', shortLabelZh: '写本' };
  }
}

export function getRingSeparatorForScriptOption(
  scriptId: MantraScriptOptionId,
  sampleText = ''
): string {
  switch (scriptId) {
    case 'siddham':
      return ' 𑗂 ';
    case 'devanagari':
      return ' । ';
    case 'diplomatic':
      return TIBETAN_RANGE_RE.test(sampleText) ? ' ། ' : ' · ';
    case 'iast':
    case 'han':
      return ' · ';
  }
}

export function detectScriptClassForOption(
  text: string,
  scriptId?: MantraScriptOptionId
): MantraRingScriptClass {
  if (scriptId === 'siddham') {
    return SIDDHAM_RANGE_RE.test(text) ? 'mw-ring-siddham' : 'mw-ring-iast';
  }
  if (scriptId === 'han') return 'mw-ring-han';
  if (scriptId === 'iast') return 'mw-ring-iast';
  if (scriptId === 'devanagari') return 'mw-ring-deva';
  if (scriptId === 'diplomatic') {
    return TIBETAN_RANGE_RE.test(text) ? 'mw-ring-tibetan' : 'mw-ring-iast';
  }
  const hasHan = HAN_RANGE_RE.test(text);
  const hasSid = SIDDHAM_RANGE_RE.test(text);
  const hasDeva = DEVANAGARI_RANGE_RE.test(text);
  const hasTib = TIBETAN_RANGE_RE.test(text);
  if (hasSid && !hasHan) return 'mw-ring-siddham';
  if (hasDeva) return 'mw-ring-deva';
  if (hasTib) return 'mw-ring-tibetan';
  if (hasHan && hasSid) return 'mw-ring-mixed';
  if (hasHan) return 'mw-ring-han';
  if (LATIN_SANSKRIT_RE.test(text)) return 'mw-ring-iast';
  return 'mw-ring-siddham';
}

/**
 * Extracts strictly pure text for a single verse matching `scriptId` (ZERO cross-script leakage!).
 */
export function extractVerseTextForScriptOption(
  v: DharaniVerse,
  scriptId: MantraScriptOptionId,
  originalMode?: WheelOriginalScriptMode
): string {
  switch (scriptId) {
    case 'siddham': {
      if (originalMode === 'iast-siddham') {
        const sidFromIast = safeIastToSiddham(v.iast);
        if (sidFromIast) return sidFromIast;
        const sidOrig = (v.siddhamOriginal || '').replace(/\s+/g, ' ').trim();
        if (sidOrig) return sidOrig;
        return '';
      }
      const sid = (v.siddhamOriginal || '').replace(/\s+/g, ' ').trim();
      if (sid && SIDDHAM_RANGE_RE.test(sid)) return sid;
      const iastSid = safeIastToSiddham(v.iast);
      if (iastSid) return iastSid;
      return '';
    }
    case 'han': {
      const classical = cleanHanKeepOriginal(v.classicalTranslitZh);
      if (classical) return classical;
      return cleanHanKeepOriginal(v.modernPhoneticZh);
    }
    case 'iast': {
      const raw = (v.iast || '').replace(/\s+/g, ' ').trim();
      return LATIN_SANSKRIT_RE.test(raw) ? raw : '';
    }
    case 'devanagari': {
      const raw = (v.devanagariOriginal || '').replace(/\s+/g, ' ').trim();
      return DEVANAGARI_RANGE_RE.test(raw) ? raw : '';
    }
    case 'diplomatic': {
      return (v.diplomaticOriginal || '').replace(/\s+/g, ' ').trim();
    }
  }
}

/**
 * Builds fallback single-script stub item for unhydrated cloud entries (`verses.length === 0`).
 */
export function buildFallbackStubStreamItemForScript(
  entry: DharaniEntry,
  scriptId: MantraScriptOptionId,
  origMode: WheelOriginalScriptMode
): VerseClusterStreamItem {
  const rawSnip = (entry.provenance?.rawSnippet || '').replace(/\s+/g, ' ').trim();
  let chosen = '';

  if (rawSnip && rawSnip.length <= 120) {
    if (scriptId === 'han') {
      chosen = cleanHanKeepOriginal(rawSnip);
    } else if (scriptId === 'siddham') {
      if (SIDDHAM_RANGE_RE.test(rawSnip)) chosen = rawSnip;
      else chosen = safeIastToSiddham(rawSnip);
    } else if (scriptId === 'iast') {
      if (LATIN_SANSKRIT_RE.test(rawSnip)) chosen = rawSnip;
    } else if (scriptId === 'devanagari') {
      if (DEVANAGARI_RANGE_RE.test(rawSnip)) chosen = rawSnip;
    } else if (scriptId === 'diplomatic' && TIBETAN_RANGE_RE.test(rawSnip)) {
      chosen = rawSnip
        .replace(/\[V:\d+\]|\[\d+[abrv](?:\.\d+)?\]|\{D\d+(?:-\d+)?\}/gi, ' ')
        .replace(/【[^】]+】/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    } else {
      chosen = rawSnip;
    }
  } else if (scriptId === 'diplomatic' && TIBETAN_RANGE_RE.test(entry.provenance?.rawSnippet || '')) {
    const rawFull = (entry.provenance?.rawSnippet || '').replace(/\r\n?/g, '\n');
    const tibLines = rawFull
      .split('\n')
      .map((l) => l.replace(/^【(?:藏文经题|藏文题名|德格藏文原典节录|BDRC\s*Etext\s*藏文原貌)】\s*/, '').trim())
      .filter((l) => TIBETAN_RANGE_RE.test(l) && !/^【/.test(l));
    if (tibLines.length > 0) {
      chosen = tibLines[0]
        .replace(/\[V:\d+\]|\[\d+[abrv](?:\.\d+)?\]|\{D\d+(?:-\d+)?\}/gi, '')
        .replace(/\{[^,{}]+,([^}]+)\}/g, '$1')
        .trim();
    }
  }

  if (!chosen) {
    if (scriptId === 'siddham' && entry.titleSanskritIast) {
      chosen = safeIastToSiddham(entry.titleSanskritIast);
    } else if (scriptId === 'iast' && entry.titleSanskritIast) {
      chosen = entry.titleSanskritIast.trim();
    }
  }

  if (!chosen) {
    if (origMode === 'iast-siddham' && rawSnip && rawSnip.length <= 120) {
      chosen = safeIastToSiddham(rawSnip) || rawSnip;
    } else {
      const titleInfo = extractReaderDisplayTitle(entry.titleZh);
      chosen = cleanHanKeepOriginal(titleInfo.shortTitle) || titleInfo.shortTitle.trim() || '陀羅尼';
    }
  }

  const clusters = splitScriptGraphemes(chosen);
  return {
    verseIdx: 0,
    text: chosen,
    clusters,
    emWidth: measureClustersEmWidth(clusters),
  };
}

/**
 * Detects every available pure script option for a given `DharaniEntry` so the UI
 * only exposes scripts that actually have real content in the entry.
 */
export function resolveAvailableMantraScripts(entry: DharaniEntry): AvailableMantraScriptOption[] {
  const origMode = resolveEntryOriginalScriptMode(entry);
  const defaultId = originalModeToScriptOptionId(origMode);
  const verses = entry.verses || [];

  if (verses.length === 0) {
    const sample = entry.provenance?.rawSnippet || '';
    const labels = getScriptOptionLabels(defaultId, sample);
    const out: AvailableMantraScriptOption[] = [
      {
        id: defaultId,
        pureLabelZh: labels.pureLabelZh,
        shortLabelZh: labels.shortLabelZh,
        isOriginalDefault: true,
        verseCoverage: 0,
      },
    ];
    // If an unhydrated stub also has titleSanskritIast + Han title, allow switching cleanly
    const hasTitleIast = Boolean(entry.titleSanskritIast && LATIN_SANSKRIT_RE.test(entry.titleSanskritIast));
    if (hasTitleIast && defaultId === 'han') {
      out.unshift({
        id: 'siddham',
        pureLabelZh: '纯悉昙',
        shortLabelZh: '悉昙',
        isOriginalDefault: false,
        verseCoverage: 0,
      });
      out.push({
        id: 'iast',
        pureLabelZh: '纯IAST',
        shortLabelZh: 'IAST',
        isOriginalDefault: false,
        verseCoverage: 0,
      });
    }
    return out;
  }

  const counts: Record<MantraScriptOptionId, number> = {
    siddham: 0,
    han: 0,
    iast: 0,
    devanagari: 0,
    diplomatic: 0,
  };
  let diplomaticSample = '';

  for (let i = 0; i < verses.length; i++) {
    const v = verses[i];
    if (!v) continue;
    if (extractVerseTextForScriptOption(v, 'siddham', origMode)) counts.siddham++;
    if (extractVerseTextForScriptOption(v, 'han', origMode)) counts.han++;
    if (extractVerseTextForScriptOption(v, 'iast', origMode)) counts.iast++;
    if (extractVerseTextForScriptOption(v, 'devanagari', origMode)) counts.devanagari++;
    const dip = extractVerseTextForScriptOption(v, 'diplomatic', origMode);
    if (dip) {
      counts.diplomatic++;
      if (!diplomaticSample) diplomaticSample = dip;
    }
  }

  const options: AvailableMantraScriptOption[] = [];
  for (const id of SCRIPT_ORDER) {
    if (counts[id] > 0) {
      const labels = getScriptOptionLabels(id, id === 'diplomatic' ? diplomaticSample : '');
      options.push({
        id,
        pureLabelZh: labels.pureLabelZh,
        shortLabelZh: labels.shortLabelZh,
        isOriginalDefault: id === defaultId,
        verseCoverage: counts[id],
      });
    }
  }

  if (options.length === 0) {
    const labels = getScriptOptionLabels(defaultId);
    options.push({
      id: defaultId,
      pureLabelZh: labels.pureLabelZh,
      shortLabelZh: labels.shortLabelZh,
      isOriginalDefault: true,
      verseCoverage: 0,
    });
  }

  return options;
}

/**
 * Resolves a requested `MantraContentSelection` (or default `null/undefined`) into a concrete,
 * validated plan with deterministic cache key and human-readable labels.
 */
export function resolveMantraContentPlan(
  entry: DharaniEntry,
  selection?: MantraContentSelection | null
): ResolvedMantraContentPlan {
  const originalScriptMode = resolveEntryOriginalScriptMode(entry);
  const defaultId = originalModeToScriptOptionId(originalScriptMode);
  const available = resolveAvailableMantraScripts(entry);
  const availableMap = new Map(available.map((o) => [o.id, o]));
  const sampleText =
    entry.verses[0]?.diplomaticOriginal ||
    entry.verses[0]?.siddhamOriginal ||
    entry.provenance?.rawSnippet ||
    '';

  if (!selection) {
    const chosenId = availableMap.has(defaultId) ? defaultId : available[0].id;
    const opt = availableMap.get(chosenId) || available[0];
    return {
      mode: chosenId,
      activeScripts: [chosenId],
      originalScriptMode,
      labelZh: getOriginalScriptLabel(originalScriptMode, sampleText),
      fileTagZh: opt.pureLabelZh,
      isMixed: false,
      isDefaultOriginal: true,
      cacheKey: `default:${chosenId}`,
    };
  }

  if (selection.mode === 'mixed' && available.length >= 2) {
    let chosen: MantraScriptOptionId[] = [];
    if (selection.mixedScripts && selection.mixedScripts.length >= 2) {
      for (const id of SCRIPT_ORDER) {
        if (selection.mixedScripts.includes(id) && availableMap.has(id)) {
          chosen.push(id);
        }
      }
    }
    if (chosen.length < 2) {
      chosen = available.map((o) => o.id);
    }
    const shortNames = chosen.map((id) => availableMap.get(id)!.shortLabelZh);
    return {
      mode: 'mixed',
      activeScripts: chosen,
      originalScriptMode,
      labelZh: `混合 · ${shortNames.join('/')}`,
      fileTagZh: `混合_${shortNames.join('')}`,
      isMixed: true,
      isDefaultOriginal: false,
      cacheKey: `mixed:${chosen.join('+')}`,
    };
  }

  const targetId: MantraScriptOptionId =
    selection.mode !== 'mixed' && availableMap.has(selection.mode)
      ? selection.mode
      : availableMap.has(defaultId)
        ? defaultId
        : available[0].id;
  const opt = availableMap.get(targetId) || available[0];
  const isDefault = targetId === defaultId;

  return {
    mode: targetId,
    activeScripts: [targetId],
    originalScriptMode,
    labelZh: isDefault
      ? `${opt.pureLabelZh}（${getOriginalScriptLabel(originalScriptMode, sampleText)}）`
      : opt.pureLabelZh,
    fileTagZh: opt.pureLabelZh,
    isMixed: false,
    isDefaultOriginal: isDefault,
    cacheKey: `pure:${targetId}`,
  };
}

/**
 * Extracts the complete ordered verse stream (100% of all verses) for a single script option.
 */
export function buildVerseStreamForScript(
  entry: DharaniEntry,
  scriptId: MantraScriptOptionId,
  origMode: WheelOriginalScriptMode
): VerseClusterStreamItem[] {
  const items: VerseClusterStreamItem[] = [];
  for (let i = 0; i < entry.verses.length; i++) {
    const v = entry.verses[i];
    if (!v) continue;
    const raw = extractVerseTextForScriptOption(v, scriptId, origMode);
    if (!raw) continue;
    const clusters = splitScriptGraphemes(raw);
    if (clusters.length === 0) continue;
    items.push({
      verseIdx: i,
      text: raw,
      clusters,
      emWidth: measureClustersEmWidth(clusters),
    });
  }
  if (items.length === 0) {
    items.push(buildFallbackStubStreamItemForScript(entry, scriptId, origMode));
  }
  return items;
}
