import type { DharaniEntry, ScriptVisibilityConfig } from '../../types/kosaTypes';
import { normalizeRareCharsForOsFilename } from '../share/filenameSanitizer';

export type ReadingMode = 'chant' | 'study' | 'philology';
export type ReaderViewLayout = 'flow' | 'cards';
export type CompanionTab = 'merits' | 'original' | 'links' | 'ai';

export interface ReadingModeDescriptor {
  id: ReadingMode;
  labelZh: string;
  shortLabelZh: string;
  taglineZh: string;
}

export const READING_MODES: readonly ReadingModeDescriptor[] = [
  {
    id: 'chant',
    labelZh: '持诵境',
    shortLabelZh: '持诵',
    taglineZh: '清净经卷：专注梵音拼读、古音与悉昙，隐去繁复校勘杂讯',
  },
  {
    id: 'study',
    labelZh: '修学境',
    shortLabelZh: '修学',
    taglineZh: '对照修学：展开四体梵文、汉文义译，并开启右侧伴读抽屉',
  },
  {
    id: 'philology',
    labelZh: '校勘境',
    shortLabelZh: '校勘',
    taglineZh: '学术全览：开启原载/拟构双色溯源、轻重音律、IPA 与逐词词根',
  },
] as const;

export const MODE_SCRIPT_PRESETS: Record<
  ReadingMode,
  Omit<ScriptVisibilityConfig, 'hideDerivedReference' | 'showRainbowLineGuide' | 'showPhoneticIastBracket'>
> = {
  chant: {
    showFullCombinedSummary: true,
    showSiddham: true,
    showDevanagari: false,
    showIast: true,
    showModernPhoneticZh: true,
    showClassicalZh: true,
    showIpa: false,
    showProsodyMeter: false,
    showMeaningZh: false,
    showMeaningEn: false,
    showWordGloss: false,
  },
  study: {
    showFullCombinedSummary: true,
    showSiddham: true,
    showDevanagari: true,
    showIast: true,
    showModernPhoneticZh: true,
    showClassicalZh: true,
    showIpa: false,
    showProsodyMeter: false,
    showMeaningZh: true,
    showMeaningEn: false,
    showWordGloss: false,
  },
  philology: {
    showFullCombinedSummary: true,
    showSiddham: true,
    showDevanagari: true,
    showIast: true,
    showModernPhoneticZh: true,
    showClassicalZh: true,
    showIpa: true,
    showProsodyMeter: true,
    showMeaningZh: true,
    showMeaningEn: true,
    showWordGloss: true,
  },
};

/**
 * Compute the effective script visibility configuration for the active ReadingMode.
 * Preserves user-explicit toggles (`overrides`) when toggled manually in 排版微调.
 */
export function resolveEffectiveScriptConfig(
  mode: ReadingMode,
  baseConfig: ScriptVisibilityConfig,
  chantSoftGuide: boolean,
  manualOverrides?: Partial<ScriptVisibilityConfig>
): ScriptVisibilityConfig {
  const preset = MODE_SCRIPT_PRESETS[mode];
  const defaultGuide = mode === 'chant' ? chantSoftGuide : mode === 'study' ? chantSoftGuide : Boolean(baseConfig.showRainbowLineGuide);

  return {
    ...baseConfig,
    ...preset,
    showRainbowLineGuide: defaultGuide,
    hideDerivedReference: Boolean(baseConfig.hideDerivedReference),
    showPhoneticIastBracket: Boolean(baseConfig.showPhoneticIastBracket),
    ...(manualOverrides || {}),
  };
}

export interface DisplayTitleResult {
  /** Dignified concise title rendered as primary <h1> */
  shortTitle: string;
  /** Original full title without database prefix, when longer than shortTitle */
  fullClassicalTitle: string | null;
  /** Cleaned raw title without 【DBx·...】 prefix */
  cleanTitle: string;
}

const KNOWN_LONG_TITLE_SHORTCUTS: Array<{ pattern: RegExp; shortZh: string }> = [
  { pattern: /大佛頂如來廣放光明聚現大白傘[盖蓋]/, shortZh: '大佛顶大白伞盖总持陀罗尼' },
  { pattern: /千手千眼[觀观]世音菩薩廣大圓滿無礙大悲心陀[羅罗]尼/, shortZh: '千手千眼大悲心陀罗尼' },
  { pattern: /佛頂尊勝陀[羅罗]尼/, shortZh: '佛顶尊胜陀罗尼' },
  { pattern: /一切如來心秘密全身舍利[寶宝]篋印陀[羅罗]尼/, shortZh: '一切如来心秘密宝箧印陀罗尼' },
  { pattern: /不空羂索[神變毗盧遮那佛大灌頂光]/, shortZh: '不空羂索真言陀罗尼' },
  { pattern: /藥師琉璃光如來本願功德經暨灌頂真言/, shortZh: '药师琉璃光如来灌顶真言' },
  { pattern: /聖無量壽決定光明王陀[羅罗]尼/, shortZh: '无量寿决定光明王陀罗尼' },
  { pattern: /般若波[羅罗]蜜多心經/, shortZh: '般若波罗蜜多心经' },
];

/**
 * Extracts a clean, editorial primary title for the Reader Masthead while preserving
 * the full classical scroll title as a subtle collapsible subtitle when overly long.
 */
export function extractReaderDisplayTitle(titleZh: string): DisplayTitleResult {
  const normalizedRaw = normalizeRareCharsForOsFilename(titleZh || '', {
    normalizeExtA: true,
  });
  let cleanTitle =
    normalizedRaw.replace(/^【[^】]+】\s*/, '').trim() || normalizedRaw || '';
  // Deduplicate redundant DB2 trailing parenthetical work title:
  // e.g. `藥師琉璃光七佛本願功德經（第 1 呪）（藥師琉璃光七佛本願功德經）` -> `藥師琉璃光七佛本願功德經（第 1 呪）`
  const dupTrailingMatch = cleanTitle.match(/^(.+?)\s*（(第\s*\d+\s*[呪咒段首品卷])）\s*（([^（）]+)）$/);
  if (dupTrailingMatch && dupTrailingMatch[1].trim() === dupTrailingMatch[3].trim()) {
    cleanTitle = `${dupTrailingMatch[1].trim()}（${dupTrailingMatch[2].trim()}）`;
  }
  const cps = Array.from(cleanTitle);
  if (cps.length <= 32) {
    return { shortTitle: cleanTitle, fullClassicalTitle: null, cleanTitle };
  }

  // Preserve mantra ordinal suffix like `（第 1 呪）` even when shortening overly long titles
  const ordinalSuffixMatch = cleanTitle.match(/（(第\s*\d+\s*[呪咒段首])）/);
  const ordinalSuffix = ordinalSuffixMatch ? `（${ordinalSuffixMatch[1].trim()}）` : '';

  for (const rule of KNOWN_LONG_TITLE_SHORTCUTS) {
    if (rule.pattern.test(cleanTitle)) {
      const shortWithOrdinal =
        ordinalSuffix && !rule.shortZh.includes(ordinalSuffix)
          ? `${rule.shortZh}${ordinalSuffix}`
          : rule.shortZh;
      return {
        shortTitle: shortWithOrdinal,
        fullClassicalTitle: cleanTitle,
        cleanTitle,
      };
    }
  }

  // Try splitting cleanly at subtitle separators like "（", "(", "：", "——"
  const sepMatch = cleanTitle.match(/^(.{6,30}?)(?:[（(:：—]|(?:\s+-\s+))/);
  if (sepMatch && sepMatch[1]) {
    const base = sepMatch[1].trim();
    const shortWithOrdinal =
      ordinalSuffix && !base.includes(ordinalSuffix) ? `${base}${ordinalSuffix}` : base;
    return {
      shortTitle: shortWithOrdinal,
      fullClassicalTitle: cleanTitle,
      cleanTitle,
    };
  }

  return {
    shortTitle: `${cps.slice(0, 26).join('')}…${ordinalSuffix}`,
    fullClassicalTitle: cleanTitle,
    cleanTitle,
  };
}

export interface CuratedClassicSpec {
  id: string;
  labelZh: string;
  subZh: string;
  matchEntry: (entry: DharaniEntry) => boolean;
}

export const CURATED_CLASSIC_SPECS: readonly CuratedClassicSpec[] = [
  {
    id: 'classic-heart',
    labelZh: '心经陀罗尼',
    subZh: 'GRETIL 梵本',
    matchEntry: (e) => e.id === 'canonical-gretil-prajnaparamita-hrdaya',
  },
  {
    id: 'classic-shurangama-fs',
    labelZh: '大白伞盖 · 房山石经',
    subZh: 'F28n1071 · 575原刻悉昙',
    matchEntry: (e) => e.id === 'db1-fangshan-F28n1071_pF28p0006a1401',
  },
  {
    id: 'classic-dabei',
    labelZh: '大悲心陀罗尼',
    subZh: '千手观音根本咒',
    matchEntry: (e) =>
      e.id === 'db15-vm-nilakantha-dharani' ||
      e.id === 'db16-dm-ext-SA_K12__gama_N_laka__hadh_ra__' ||
      /大悲心陀[羅罗]尼|Nīlakaṇṭha/i.test(e.titleZh),
  },
  {
    id: 'classic-usnisa',
    labelZh: '佛顶尊胜陀罗尼',
    subZh: '梵本原典',
    matchEntry: (e) =>
      e.id.includes('usnisavijaya') ||
      e.id.includes('uṣṇīṣavijaya') ||
      /尊勝陀[羅罗]尼|Uṣṇīṣavijaya/i.test(e.titleZh),
  },
  {
    id: 'classic-amitayus',
    labelZh: '无量寿决定光明王',
    subZh: 'DSBC / GRETIL 梵本',
    matchEntry: (e) => e.id === 'canonical-gretil-aparimitayuh-sutra',
  },
  {
    id: 'classic-bhaisajya',
    labelZh: '药师灌顶真言',
    subZh: 'Vaidya 梵本',
    matchEntry: (e) => e.id === 'canonical-gretil-bhaisajyaguru',
  },
  {
    id: 'classic-sitatapatra-skt',
    labelZh: '大白伞盖佛母梵本',
    subZh: 'DSBC No.4',
    matchEntry: (e) => e.id === 'canonical-gretil-sitatapatra',
  },
  {
    id: 'classic-srimahadevi',
    labelZh: '善女天咒 · 大吉祥天女',
    subZh: 'DSBC No.7',
    matchEntry: (e) => e.id === 'canonical-gretil-srimahadevi',
  },
];

export interface ResolvedClassicPick {
  specId: string;
  labelZh: string;
  subZh: string;
  entry: DharaniEntry;
}

const CURATED_PICKS_CACHE = new WeakMap<DharaniEntry[], ResolvedClassicPick[]>();

export function resolveCuratedClassicPicks(allEntries: DharaniEntry[]): ResolvedClassicPick[] {
  const cached = CURATED_PICKS_CACHE.get(allEntries);
  if (cached) return cached;
  const out: ResolvedClassicPick[] = [];
  const seen = new Set<string>();
  for (const spec of CURATED_CLASSIC_SPECS) {
    const found = allEntries.find((e) => !seen.has(e.id) && spec.matchEntry(e));
    if (found) {
      seen.add(found.id);
      out.push({
        specId: spec.id,
        labelZh: spec.labelZh,
        subZh: spec.subZh,
        entry: found,
      });
    }
  }
  CURATED_PICKS_CACHE.set(allEntries, out);
  return out;
}
