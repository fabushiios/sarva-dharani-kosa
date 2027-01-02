/**
 * src/core/chanting/chantingAlignmentEngine.ts
 *
 * Dual-script (Sanskrit IAST + Modern Mandarin Phonetic + Classical Chinese Transliteration)
 * monotone fuzzy speech-to-mantra alignment engine for Chanting Mode ("念诵模式").
 *
 * Key properties:
 * 1. Zero extra bundle weight: lazily parses the existing 44,355-char Unihan `CJK_PHONETIC_GROUPS`
 *    table into an O(1) BMP+astral Mandarin pinyin lookup, augmented with Buddhist Dhāraṇī
 *    polyphone readings (e.g. 南无 -> na/mo & nan/wu, 没 -> mo/mei, 般若 -> bo/re, 伽 -> qie/jia/ga,
 *    阿 -> a/e, 唵 -> ong/om/an, 吽 -> hong/hum, 哆 -> duo/du/ta, 啰 -> la/luo, 嚩 -> wa/po).
 * 2. Subscript-aware matching: treats `₍...₎` vowelless phonetic subscripts (e.g. `玛₍赫₎`, `萨₍普₎`)
 *    as optional intra-syllable attachments so chanting either `拿玛萨达南` or `拿玛赫萨普达南`
 *    tracks 1-to-1 without over-advancing or stalling.
 * 3. Multi-column parity: whether the user reads the 拼读 column (`萨姆呀克桑布达`), the 古汉
 *    column (`三藐三没驮`), or Sanskrit IAST (`samyaksambuddha`), every spoken syllable resolves
 *    to the exact same 1-based syllable index across all active script columns.
 * 4. Monotone guarded forward DP: advances cleanly syllable-by-syllable, never jumps backward on
 *    repetitions, prevents wild false jumps from single noise characters, and returns the exact
 *    consumed transcript offset so continuous speech flows cleanly across auto-advanced lines.
 */

import { CJK_PHONETIC_GROUPS } from '../search/generated/cjkPhoneticFold';
import { foldCjkVariant } from '../search/cjkFold';
import {
  PHONETIC_SUB_CLOSE,
  PHONETIC_SUB_OPEN,
  stripPhoneticSubscriptMarkers,
} from '../sanskrit/phoneticMapperCore';
import {
  getLayerDisplayText,
  type TheaterScriptLayerId,
  type TheaterVerseSegment,
} from '../theater/theaterInterlinear';
import { resolvePlanAksharaPhoneticMap } from '../theater/unifiedGlyphBlocks';
import {
  analyzeBuddhistChineseG2p,
  getLoadedUnihanTonelessPinyin,
  stripInlineGlosses,
} from '../chinese/buddhistG2p';
import { analyzeTibetanSyllables } from '../tibetan/tibetanPhonology';
import { isTibetanDominantText } from '../tibetan/tibetanTextCleaner';

export type ChantingEnginePreference = 'auto' | 'asr-zh' | 'asr-sa' | 'acoustic';
export type ChantingRecognitionMode = 'programmatic' | 'model';
export type ChantingSensitivity = 'gentle' | 'balanced' | 'sensitive';
export type ChantingPronunciationStandard =
  | 'auto'
  | 'any-column'
  | 'sanskrit-strict'
  | 'iast'
  | 'modern'
  | 'classical';
export type ChantingPracticeMode = 'flow' | 'coach';
export type ChantingNoiseDefenseMode = 'auto' | 'quiet';
export type ChantingColorThemeId = 'vermilion-indigo' | 'jade-slate' | 'gold-cobalt';
export type ChantingVideoAspect = '16:9' | '9:16';

export interface ChantingSettings {
  engine: ChantingEnginePreference;
  /** 'programmatic' = instant zero-download DSP formant/burst recognizer; 'model' = on-device neural ONNX */
  recognitionMode?: ChantingRecognitionMode;
  sensitivity: ChantingSensitivity;
  pronunciationStandard: ChantingPronunciationStandard;
  /** 'flow' = forgiving smooth chanting; 'coach' = strict pronunciation coaching */
  practiceMode?: ChantingPracticeMode;
  /** 'auto' = speaker + near-field RMS defense; 'quiet' = solo quiet room (no speaker/RMS gating) */
  noiseDefense?: ChantingNoiseDefenseMode;
  colorTheme: ChantingColorThemeId;
  videoAspect: ChantingVideoAspect;
  autoAdvance: boolean;
}

export const DEFAULT_CHANTING_SETTINGS: ChantingSettings = {
  engine: 'auto',
  recognitionMode: 'programmatic',
  sensitivity: 'balanced',
  pronunciationStandard: 'auto',
  practiceMode: 'flow',
  noiseDefense: 'auto',
  colorTheme: 'vermilion-indigo',
  videoAspect: '16:9',
  autoAdvance: true,
};

export interface ChantingColorPaletteSpec {
  id: ChantingColorThemeId;
  labelZh: string;
  doneLabelZh: string;
  pendingLabelZh: string;
  light: {
    doneColor: string;
    currentColor: string;
    currentBg: string;
    currentBorder: string;
    pendingColor: string;
  };
  dark: {
    doneColor: string;
    currentColor: string;
    currentBg: string;
    currentBorder: string;
    pendingColor: string;
  };
}

export const CHANTING_COLOR_PALETTES: readonly ChantingColorPaletteSpec[] = [
  {
    id: 'vermilion-indigo',
    labelZh: '朱砂 · 青黛',
    doneLabelZh: '已念',
    pendingLabelZh: '未念',
    light: {
      doneColor: '#c42622',
      currentColor: '#991b1b',
      currentBg: 'rgba(217, 119, 6, 0.22)',
      currentBorder: '#d97706',
      pendingColor: '#1d3659',
    },
    dark: {
      doneColor: '#f5cc6c',
      currentColor: '#fff8dc',
      currentBg: 'rgba(243, 201, 107, 0.30)',
      currentBorder: '#f6d47d',
      pendingColor: '#ceddf0',
    },
  },
  {
    id: 'jade-slate',
    labelZh: '翠玉 · 烟墨',
    doneLabelZh: '已念',
    pendingLabelZh: '未念',
    light: {
      doneColor: '#0e786e',
      currentColor: '#065f46',
      currentBg: 'rgba(16, 185, 129, 0.20)',
      currentBorder: '#059669',
      pendingColor: '#2c241d',
    },
    dark: {
      doneColor: '#5eead4',
      currentColor: '#e6fffb',
      currentBg: 'rgba(45, 212, 191, 0.28)',
      currentBorder: '#5eead4',
      pendingColor: '#d7cfc4',
    },
  },
  {
    id: 'gold-cobalt',
    labelZh: '琥珀 · 靛蓝',
    doneLabelZh: '已念',
    pendingLabelZh: '未念',
    light: {
      doneColor: '#bd5a0a',
      currentColor: '#92400e',
      currentBg: 'rgba(245, 158, 11, 0.24)',
      currentBorder: '#d97706',
      pendingColor: '#1b3b75',
    },
    dark: {
      doneColor: '#fbbf24',
      currentColor: '#fef9c3',
      currentBg: 'rgba(251, 191, 36, 0.28)',
      currentBorder: '#fbbf24',
      pendingColor: '#c2daf9',
    },
  },
] as const;

export function getChantingColorPalette(id: ChantingColorThemeId): ChantingColorPaletteSpec {
  return (
    CHANTING_COLOR_PALETTES.find((p) => p.id === id) ?? CHANTING_COLOR_PALETTES[0]
  );
}

/**
 * Buddhist Dhāraṇī & Sūtra traditional polyphone readings (supplementing Unihan default kMandarin).
 * Ensures ASR outputs matching traditional temple chanting pronunciation align at full score.
 */
const BUDDHIST_EXTRA_PINYINS: Record<string, readonly string[]> = {
  南: ['na', 'nan'],
  无: ['mo', 'wu', 'mu'],
  無: ['mo', 'wu', 'mu'],
  阿: ['a', 'e', 'o'],
  没: ['mo', 'mei', 'mu'],
  沒: ['mo', 'mei', 'mu'],
  般: ['bo', 'ban', 'ba'],
  若: ['re', 'ruo', 'ra'],
  伽: ['qie', 'jia', 'ga'],
  哆: ['duo', 'du', 'ta', 'da'],
  啰: ['la', 'luo'],
  囉: ['la', 'luo'],
  罗: ['luo', 'la'],
  羅: ['luo', 'la'],
  婆: ['po', 'wa', 'ba'],
  嚩: ['wa', 'ba', 'po', 'fu'],
  缚: ['fu', 'wa', 'ba'],
  縛: ['fu', 'wa', 'ba'],
  诃: ['he', 'ha'],
  訶: ['he', 'ha'],
  喝: ['he', 'ha'],
  耶: ['ye', 'ya'],
  夜: ['ye', 'ya'],
  曳: ['ye', 'yi'],
  驮: ['tuo', 'duo', 'da'],
  馱: ['tuo', 'duo', 'da'],
  陀: ['tuo', 'duo', 'da'],
  怛: ['da', 'dan', 'ta'],
  姪: ['ju', 'zhi'],
  吒: ['zha', 'ta', 'cha'],
  唵: ['an', 'ong', 'weng', 'om'],
  塞: ['se', 'sai'],
  訖: ['qi'],
  讫: ['qi'],
  曷: ['he', 'ge'],
  誐: ['e', 'ga', 'qie'],
  弭: ['mi'],
  尒: ['er', 'ji', 'ni'],
  攞: ['luo', 'la'],
  膩: ['ni'],
  腻: ['ni'],
  寅: ['yin'],
  嗡: ['weng', 'ong', 'om'],
  吽: ['hong', 'hou', 'hum'],
  揭: ['jie', 'ge', 'ga'],
  谛: ['di', 'ti'],
  諦: ['di', 'ti'],
  波: ['bo', 'ba', 'pa'],
  僧: ['seng', 'sang'],
  菩: ['pu', 'bu', 'bo'],
  提: ['ti', 'di'],
  萨: ['sa'],
  薩: ['sa'],
  藐: ['miao', 'mo', 'myak'],
  曩: ['nang', 'na'],
  莫: ['mo', 'ma'],
  飒: ['sa'],
  颯: ['sa'],
  句: ['ju', 'gou', 'gu'],
  致: ['zhi', 'di'],
  室: ['shi', 'sa'],
  悉: ['xi', 'si'],
  地: ['di', 'ti'],
  利: ['li', 'ri'],
  哩: ['li', 'ri'],
  唎: ['li', 'ri'],
  醯: ['xi', 'hai'],
  嚧: ['lu', 'ru'],
  卢: ['lu', 'ru'],
  盧: ['lu', 'ru'],
  羯: ['jie', 'ge', 'ka'],
  帝: ['di', 'ti'],
  娑: ['suo', 'sa'],
  嚤: ['mo', 'ma'],
  摩: ['mo', 'ma'],
  麼: ['mo', 'me'],
  么: ['mo', 'me'],
  他: ['ta', 'tuo'],
  難: ['nan', 'na'],
  难: ['nan', 'na'],
  擔: ['dan'],
  担: ['dan'],
  跛: ['bo', 'ba', 'po'],
  載: ['zai'],
  载: ['zai'],
  给: ['gei', 'ji'],
  玛: ['ma'],
  瑪: ['ma'],
  姆: ['mu', 'mo', 'm'],
  母: ['mu', 'mo'],
  布: ['bu', 'pu'],
  达: ['da', 'ta'],
  達: ['da', 'ta'],
  桑: ['sang', 'san'],
  呀: ['ya', 'ye'],
  克: ['ke', 'ge'],
  特: ['te', 'de'],
  赫: ['he', 'ha'],
  普: ['pu', 'bu'],
  威: ['wei', 'vi'],
  比: ['bi', 'pi'],
  嘎: ['ga', 'ka', 'ge'],
  叠: ['die', 'de', 'te'],
  巴: ['ba', 'pa'],
  啦: ['la'],
  博: ['bo', 'bu'],
  瓦: ['wa', 'va'],
  哈: ['ha', 'he'],
  弥: ['mi', 'ni'],
  彌: ['mi', 'ni'],
  呢: ['ni', 'ne'],
  叭: ['ba', 'pa'],
  咪: ['mi', 'mei'],
  嘛: ['ma'],
  准: ['zhun'],
  胝: ['zhi', 'di'],
  俱: ['ju', 'gu'],
  钵: ['bo', 'ba'],
  鉢: ['bo', 'ba'],
  涅: ['nie'],
  槃: ['pan'],
  磐: ['pan'],
  度: ['du', 'duo', 'tu'],
  药: ['yao', 'ya'],
  藥: ['yao', 'ya'],
  师: ['shi'],
  師: ['shi'],
  佛: ['fo', 'fu', 'bu'],
  顶: ['ding'],
  頂: ['ding'],
  伞: ['san'],
  傘: ['san'],
  盖: ['gai'],
  蓋: ['gai'],
  冒: ['mao', 'bo'],
  吠: ['fei', 'vai', 'wei'],
  吡: ['bi', 'pi'],
  藥叉: ['yao'],
  // Classical Chinese Buddhist sutra polyphones (keeps voice chanting 100% aligned with Buddhist审音)
  藏: ['zang', 'cang'],
  剎: ['cha', 'sha'],
  刹: ['cha', 'sha'],
  薄: ['bo', 'bao'],
  率: ['shuai', 'lv'],
  彈: ['tan', 'dan'],
  弹: ['tan', 'dan'],
  調: ['tiao', 'diao'],
  调: ['tiao', 'diao'],
  長: ['chang', 'zhang'],
  长: ['chang', 'zhang'],
  校: ['jiao', 'xiao'],
  了: ['liao', 'le'],
  著: ['zhuo', 'zhu', 'zhe'],
  着: ['zhuo', 'zhe', 'zhu'],
  還: ['huan', 'hai'],
  还: ['huan', 'hai'],
  乘: ['sheng', 'cheng'],
  降: ['xiang', 'jiang'],
  重: ['chong', 'zhong'],
  樂: ['le', 'yue', 'yao'],
  乐: ['le', 'yue', 'yao'],
  什: ['shi', 'shen'],
  葉: ['she', 'ye'],
  叶: ['she', 'ye'],
  行: ['xing', 'hang', 'heng'],
  省: ['xing', 'sheng'],
  宿: ['su', 'xiu'],
  數: ['shu', 'shuo'],
  数: ['shu', 'shuo'],
  惡: ['e', 'wu'],
  恶: ['e', 'wu'],
  說: ['shuo', 'yue'],
  说: ['shuo', 'yue'],
  見: ['jian', 'xian'],
  见: ['jian', 'xian'],
  差: ['cha', 'ci', 'chai'],
  參: ['can', 'cen', 'shen'],
  参: ['can', 'cen', 'shen'],
  傳: ['chuan', 'zhuan'],
  传: ['chuan', 'zhuan'],
  祇: ['qi', 'zhi'],
  給: ['ji', 'gei'],
  繫: ['xi', 'ji'],
  系: ['xi', 'ji'],
  禪: ['chan', 'shan'],
  禅: ['chan', 'shan'],
  // Tang Esoteric & Classical Buddhist rare / ancient characters (sync 0ms coverage before Unihan hydrates)
  闍: ['she', 'du'],
  阇: ['she', 'du'],
  鞞: ['pi', 'bi'],
  儞: ['ni'],
  抳: ['ni'],
  柅: ['ni'],
  罽: ['ji'],
  佉: ['qie', 'qu'],
  呿: ['qie', 'qu'],
  閦: ['chu'],
  憍: ['jiao'],
  蕅: ['ou'],
  顗: ['yi'],
  '𤙖': ['hong', 'hum'],
  '㧊': ['pan'],
  '㗚': ['li', 'ri'],
  '𡀔': ['lu'],
  鑁: ['wan', 'van'],
  鏺: ['po', 'bo'],
  麌: ['yu', 'gu'],
  羝: ['di'],
  皤: ['po', 'bo'],
  枳: ['zhi'],
  覩: ['du'],
  紇: ['he', 'ge'],
  纥: ['he', 'ge'],
  咥: ['die', 'xi'],
  蘖: ['nie', 'bo'],
  蘗: ['nie', 'bo'],
  糝: ['san'],
  毘: ['pi', 'bi'],
  毗: ['pi', 'bi'],
  呾: ['da', 'dan'],
  陁: ['tuo', 'duo'],
  駄: ['tuo', 'duo'],
  泮: ['pan'],
  勃: ['bo'],
  拔: ['ba'],
  跋: ['ba'],
  賽: ['sai'],
  赛: ['sai'],
  臘: ['la'],
  腊: ['la'],
  賀: ['he', 'ha'],
  贺: ['he', 'ha'],
  尾: ['wei', 'vi'],
  底: ['di'],
  瑟: ['se'],
  設: ['she'],
  设: ['she'],
  莎: ['suo', 'sha'],
  謨: ['mo'],
  谟: ['mo'],
  慕: ['mu', 'mo'],
  幢: ['chuang'],
  忉: ['dao'],
  耨: ['nou'],
  睺: ['hou'],
  犍: ['jian'],
  旃: ['zhan'],
  栴: ['zhan'],
  闥: ['ta'],
  闼: ['ta'],
  荼: ['tu'],
  瞋: ['chen'],
  諂: ['chan'],
  谄: ['chan'],
  慳: ['qian'],
  悭: ['qian'],
  楯: ['shun', 'dun'],
  瀑: ['pu', 'bao'],
  嚕: ['lu', 'ru'],
  噜: ['lu', 'ru'],
  咤: ['zha', 'ta'],
  // High-frequency CBETA Tang Esoteric Ext-B..G ancient glyphs lacking Unihan kMandarin
  '𤚥': ['mo', 'ma', 'mang'],
  '𭋸': ['la', 'luo'],
  '𦴭': ['miao', 'mo'],
  '𡃤': ['la', 'luo'],
  '𫬠': ['la', 'luo'],
  '𢈔': ['yu', 'you'],
  '𠰢': ['pan', 'fa', 'po'],
  '𠕀': ['wa', 'po'],
  '𥠖': ['li', 'le'],
  '𡛥': ['zha', 'ta'],
  '𭣱': ['sha', 'sa'],
  '𠯆': ['du', 'liu'],
  '𢅴': ['mo', 'ma'],
  '𡦗': ['re', 'zha', 'she'],
  '𮧬': ['wa', 'po'],
  '𭌆': ['he', 'ha'],
  '𡁠': ['zhe', 'zha', 'ji'],
  '𠸪': ['la', 'luo'],
  '𭼒': ['he', 'ha'],
  '𠰷': ['lu', 'ru'],
  '㘃': ['hu', 'he', 'hong'],
  偈: ['ji', 'jie'],
  卷: ['juan'],
};

// Lazy BMP + astral CJK character -> Mandarin pinyin string index built from CJK_PHONETIC_GROUPS
let pinyinByBmpIdx: Uint16Array | null = null;
let pinyinSyllableList: string[] = [];
let pinyinByAstralCp: Map<number, string> | null = null;

function ensurePinyinLookup(): {
  bmpIdx: Uint16Array;
  syllables: string[];
  astral: Map<number, string>;
} {
  if (pinyinByBmpIdx && pinyinByAstralCp) {
    return {
      bmpIdx: pinyinByBmpIdx,
      syllables: pinyinSyllableList,
      astral: pinyinByAstralCp,
    };
  }

  const bmpIdx = new Uint16Array(65536);
  const syllables: string[] = ['']; // 1-based index into syllables
  const astral = new Map<number, string>();
  const src = CJK_PHONETIC_GROUPS;
  const len = src.length;
  let i = 0;

  while (i < len) {
    const lineStart = i;
    while (i < len && src.charCodeAt(i) !== 58 /* ':' */ && src.charCodeAt(i) !== 10) {
      i++;
    }
    if (i >= len) break;
    if (src.charCodeAt(i) === 10) {
      i++;
      continue;
    }
    const syl = src.slice(lineStart, i);
    const sylId = syllables.length;
    syllables.push(syl);
    i++; // skip ':'

    while (i < len) {
      const cu = src.charCodeAt(i);
      if (cu === 10) {
        i++;
        break;
      }
      if (cu >= 0xd800 && cu <= 0xdbff && i + 1 < len) {
        const cp = src.codePointAt(i)!;
        if (!astral.has(cp)) {
          astral.set(cp, syl);
        }
        i += 2;
      } else {
        if (bmpIdx[cu] === 0) {
          bmpIdx[cu] = sylId;
        }
        i++;
      }
    }
  }

  pinyinByBmpIdx = bmpIdx;
  pinyinSyllableList = syllables;
  pinyinByAstralCp = astral;
  return { bmpIdx, syllables, astral };
}

/**
 * Returns all valid toneless Mandarin pinyin readings for a single CJK character
 * (Buddhist chanting polyphone readings + Unihan kMandarin base + hydrated Unihan Ext-A..I fallback).
 */
export function getMandarinPinyinsForChar(ch: string): string[] {
  if (!ch) return [];
  const { bmpIdx, syllables, astral } = ensurePinyinLookup();
  const out: string[] = [];
  const pushUnique = (py: string | undefined) => {
    if (py && !out.includes(py)) out.push(py);
  };

  // Resolve CJK Compatibility Ideographs (`你` -> `你`, `秫` -> `秫`, `嬾` -> `嬾`) via NFC
  const nfc = ch.normalize('NFC');

  const extraDirect = BUDDHIST_EXTRA_PINYINS[ch];
  if (extraDirect) {
    for (const p of extraDirect) pushUnique(p);
  }
  if (nfc !== ch) {
    const extraNfc = BUDDHIST_EXTRA_PINYINS[nfc];
    if (extraNfc) {
      for (const p of extraNfc) pushUnique(p);
    }
  }

  const folded = foldCjkVariant(nfc);
  if (folded !== ch && folded !== nfc) {
    const extraFolded = BUDDHIST_EXTRA_PINYINS[folded];
    if (extraFolded) {
      for (const p of extraFolded) pushUnique(p);
    }
  }

  const lookupBase = (c: string): string => {
    const c0 = c.charCodeAt(0);
    if (c0 < 0x2e80) return '';
    if (c0 >= 0xd800 && c0 <= 0xdbff && c.length >= 2) {
      return astral.get(c.codePointAt(0)!) ?? '';
    }
    const id = bmpIdx[c0];
    return id > 0 ? syllables[id] : '';
  };

  pushUnique(lookupBase(ch));
  if (nfc !== ch) pushUnique(lookupBase(nfc));
  if (folded !== ch && folded !== nfc) pushUnique(lookupBase(folded));

  // Hydrated full 44,692-char Unihan table covers the remaining 332 Ext-B..I ancient characters
  pushUnique(getLoadedUnihanTonelessPinyin(ch));
  if (nfc !== ch) pushUnique(getLoadedUnihanTonelessPinyin(nfc));
  if (folded !== ch && folded !== nfc) pushUnique(getLoadedUnihanTonelessPinyin(folded));

  return out;
}

const PINYIN_INITIALS = [
  'zh',
  'ch',
  'sh',
  'b',
  'p',
  'm',
  'f',
  'd',
  't',
  'n',
  'l',
  'g',
  'k',
  'h',
  'j',
  'q',
  'x',
  'z',
  'c',
  's',
  'r',
  'y',
  'w',
  'v',
] as const;

export interface ParsedPinyin {
  raw: string;
  initial: string;
  final: string;
}

export function parsePinyinParts(raw: string): ParsedPinyin {
  const clean = (raw || '').toLowerCase().replace(/[^a-z]/g, '');
  if (!clean) return { raw: '', initial: '', final: '' };
  for (const ini of PINYIN_INITIALS) {
    if (clean.startsWith(ini)) {
      return { raw: clean, initial: ini, final: clean.slice(ini.length) };
    }
  }
  return { raw: clean, initial: '', final: clean };
}

/**
 * Broad phonetic articulation class for consonant initials across Mandarin + Sanskrit chanting.
 * Maps voicing/aspiration/retroflexion confusions common in Chinese ASR (e.g. b/p, d/t, z/zh/s/sh, l/n/r).
 */
function initialArticulationGroup(ini: string): string {
  switch (ini) {
    case 'b':
    case 'p':
      return 'LAB_STOP';
    case 'm':
      return 'LAB_NASAL';
    case 'f':
    case 'w':
    case 'v':
      return 'LAB_CONT';
    case 'd':
    case 't':
      return 'COR_STOP';
    case 'n':
    case 'l':
    case 'r':
      return 'COR_SON';
    case 'g':
    case 'k':
      return 'VEL_STOP';
    case 'h':
      return 'GLOT_FRIC';
    case 'j':
    case 'q':
    case 'x':
      return 'PAL_SIB';
    case 'z':
    case 'c':
    case 's':
    case 'zh':
    case 'ch':
    case 'sh':
      return 'COR_SIB';
    case 'y':
    case '':
      return 'VOWEL_ONSET';
    default:
      return ini;
  }
}

/**
 * Coarse vowel-nucleus class for Mandarin/Sanskrit finals so ASR slips like
 * `san`/`sang`, `mu`/`mo`, `ya`/`ye`, `bu`/`bo`, `da`/`de`, `om`/`ong`/`an` still score well.
 */
function finalNucleusGroup(fin: string): string {
  if (!fin) return 'V_EMPTY';
  if (/^(a|ia|ua)$/.test(fin)) return 'V_A';
  if (/^(an|ang|am|ian|iang|uan|uang)$/.test(fin)) return 'V_AN';
  if (/^(e|ie|ue|ve|er|ei)$/.test(fin)) return 'V_E';
  if (/^(en|eng|in|ing|un|vn)$/.test(fin)) return 'V_EN';
  if (/^(i|yi|ui)$/.test(fin)) return 'V_I';
  if (/^(o|uo|ou|ao|iao|iu)$/.test(fin)) return 'V_O';
  if (/^(ong|iong|om|um)$/.test(fin)) return 'V_ONG';
  if (/^(u|v|wu)$/.test(fin)) return 'V_U';
  if (/^(ai|uai)$/.test(fin)) return 'V_AI';
  return `V_${fin[0]}`;
}

/**
 * Scores phonetic similarity between two toneless Mandarin / Sanskrit-romanized syllables in `[0, 1]`.
 */
export function scorePinyinSimilarity(pyA: string, pyB: string): number {
  const a = parsePinyinParts(pyA);
  const b = parsePinyinParts(pyB);
  if (!a.raw || !b.raw) return 0;
  if (a.raw === b.raw) return 0.96;

  // Common whole-syllable chanting equivalences (e.g. weng/ong/om, mu/mo, sa/suo, ge/ga, ye/ya, na/nan)
  const pairKey = a.raw < b.raw ? `${a.raw}|${b.raw}` : `${b.raw}|${a.raw}`;
  if (
    pairKey === 'om|ong' ||
    pairKey === 'om|weng' ||
    pairKey === 'ong|weng' ||
    pairKey === 'an|om' ||
    pairKey === 'an|ong' ||
    pairKey === 'hong|hum' ||
    pairKey === 'hong|hou' ||
    pairKey === 'mo|mu' ||
    pairKey === 'ma|mo' ||
    pairKey === 'ma|mu' ||
    pairKey === 'bo|bu' ||
    pairKey === 'bo|pu' ||
    pairKey === 'ba|bo' ||
    pairKey === 'ba|wa' ||
    pairKey === 'po|wa' ||
    pairKey === 'sa|suo' ||
    pairKey === 'sa|sha' ||
    pairKey === 'ga|ge' ||
    pairKey === 'ga|jia' ||
    pairKey === 'ge|jie' ||
    pairKey === 'ya|ye' ||
    pairKey === 'na|nan' ||
    pairKey === 'la|luo' ||
    pairKey === 'ha|he' ||
    pairKey === 'da|de' ||
    pairKey === 'da|dao' ||
    pairKey === 'da|duo' ||
    pairKey === 'da|tuo' ||
    pairKey === 'de|die' ||
    pairKey === 'de|di' ||
    pairKey === 'te|ti' ||
    pairKey === 'di|ti' ||
    pairKey === 'di|zhi' ||
    pairKey === 'san|sang' ||
    pairKey === 'seng|sang' ||
    pairKey === 'mi|ni' ||
    pairKey === 'wa|wei' ||
    pairKey === 'fu|wa' ||
    pairKey === 'guo|ko' ||
    pairKey === 'guo|kuo' ||
    pairKey === 'ga|guo' ||
    pairKey === 'ka|ke' ||
    pairKey === 'lan|nan' ||
    pairKey === 'nan|nang' ||
    pairKey === 'nan|ne' ||
    pairKey === 'la|na' ||
    pairKey === 'luo|nuo' ||
    pairKey === 'li|ni' ||
    pairKey === 'li|ri' ||
    pairKey === 'bu|pu' ||
    pairKey === 'duo|tuo' ||
    pairKey === 'sa|za' ||
    pairKey === 'shi|si' ||
    pairKey === 'a|ha'
  ) {
    return 0.84;
  }

  const sameInitExact = a.initial === b.initial;
  const initGroupA = initialArticulationGroup(a.initial);
  const initGroupB = initialArticulationGroup(b.initial);
  const sameInitGroup = initGroupA === initGroupB;

  const sameFinExact = a.final === b.final;
  const finGroupA = finalNucleusGroup(a.final);
  const finGroupB = finalNucleusGroup(b.final);
  const sameFinGroup = finGroupA === finGroupB;

  // Cross-group soft similarities: PAL_SIB <-> COR_SIB (xi/si, qi/ci, ji/zi), PAL_SIB <-> VEL_STOP (jie/ge, jia/ga)
  const softInitMatch =
    sameInitGroup ||
    (initGroupA === 'PAL_SIB' && (initGroupB === 'COR_SIB' || initGroupB === 'VEL_STOP')) ||
    (initGroupB === 'PAL_SIB' && (initGroupA === 'COR_SIB' || initGroupA === 'VEL_STOP')) ||
    (initGroupA === 'LAB_STOP' && initGroupB === 'LAB_CONT') ||
    (initGroupB === 'LAB_STOP' && initGroupA === 'LAB_CONT') ||
    (initGroupA === 'LAB_NASAL' && initGroupB === 'COR_SON') ||
    (initGroupB === 'LAB_NASAL' && initGroupA === 'COR_SON');

  // Soft vowel adjacencies: V_A <-> V_O / V_AN / V_E / V_AI, V_U <-> V_O, V_I <-> V_E / V_AI
  const softFinMatch =
    sameFinGroup ||
    (finGroupA === 'V_A' &&
      (finGroupB === 'V_AN' || finGroupB === 'V_E' || finGroupB === 'V_O' || finGroupB === 'V_AI')) ||
    (finGroupB === 'V_A' &&
      (finGroupA === 'V_AN' || finGroupA === 'V_E' || finGroupA === 'V_O' || finGroupA === 'V_AI')) ||
    (finGroupA === 'V_U' && (finGroupB === 'V_O' || finGroupB === 'V_ONG')) ||
    (finGroupB === 'V_U' && (finGroupA === 'V_O' || finGroupA === 'V_ONG')) ||
    (finGroupA === 'V_I' && (finGroupB === 'V_E' || finGroupB === 'V_AI')) ||
    (finGroupB === 'V_I' && (finGroupA === 'V_E' || finGroupA === 'V_AI')) ||
    (finGroupA === 'V_AN' && (finGroupB === 'V_EN' || finGroupB === 'V_ONG')) ||
    (finGroupB === 'V_AN' && (finGroupA === 'V_EN' || finGroupA === 'V_ONG'));

  if (sameInitExact && sameFinGroup) return 0.84;
  if (sameInitGroup && sameFinExact) return 0.82;
  if (sameInitGroup && sameFinGroup) return 0.74;
  if (sameInitExact && softFinMatch) return 0.68;
  if (softInitMatch && sameFinExact) return 0.72;
  if (softInitMatch && sameFinGroup) return 0.64;
  if (sameInitGroup && softFinMatch) return 0.58;
  if (sameFinExact && a.final.length >= 2) return 0.34;
  if (softInitMatch && softFinMatch) return 0.46;
  return 0;
}

/**
 * Strips Sanskrit diacritics & simplifies aspirates/sibilants for fuzzy Latin/IAST matching.
 */
export function normalizeLatinPhonetic(raw: string): string {
  if (!raw) return '';
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z]/g, '')
    .replace(/sh/g, 's')
    .replace(/ch/g, 'c')
    .replace(/bh/g, 'b')
    .replace(/dh/g, 'd')
    .replace(/th/g, 't')
    .replace(/kh/g, 'k')
    .replace(/gh/g, 'g')
    .replace(/ph/g, 'p')
    .replace(/jh/g, 'j')
    .replace(/v/g, 'w')
    .replace(/y/g, 'y');
}

function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
}

export function scoreLatinSimilarity(spokenLatin: string, targetIast: string): number {
  const a = normalizeLatinPhonetic(spokenLatin);
  const b = normalizeLatinPhonetic(targetIast);
  if (!a || !b) return 0;
  if (a === b) return 0.98;
  if (a.length >= 2 && b.length >= 2 && (a.startsWith(b) || b.startsWith(a))) {
    const ratio = Math.min(a.length, b.length) / Math.max(a.length, b.length);
    return Math.max(0.65, ratio * 0.92);
  }
  const dist = levenshteinDistance(a, b);
  const maxLen = Math.max(a.length, b.length);
  const sim = 1 - dist / maxLen;
  if (sim >= 0.55) return sim * 0.88;
  return scorePinyinSimilarity(a, b) * 0.9;
}

const CJK_CHAR_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\u{20000}-\u{323AF}]/u;
const PUNCT_OR_SPACE_RE = /^[\s\p{P}⋯⋮─═~～|`^°○●◎■□◆◇★☆※▲△▼▽\u200B-\u200D\uFEFF]+$/u;

export function isCjkChar(ch: string): boolean {
  return Boolean(ch) && CJK_CHAR_RE.test(ch);
}

/**
 * Splits a single syllable's `modernZh` string (e.g. `₍斯₎瓦`, `玛₍赫₎`, `萨`) into
 * full-sized core characters and optional subscript characters.
 */
export function splitModernPhoneticCoreAndSub(rawModernZh: string): {
  coreChars: string[];
  subChars: string[];
} {
  const coreChars: string[] = [];
  const subChars: string[] = [];
  if (!rawModernZh) return { coreChars, subChars };

  // Strip parenthesized IAST annotations like `(namaḥ)` if ever present
  const withoutIast = rawModernZh.replace(/\([^)]*\)/g, '');
  let inSub = false;
  for (const ch of Array.from(withoutIast)) {
    if (ch === PHONETIC_SUB_OPEN) {
      inSub = true;
      continue;
    }
    if (ch === PHONETIC_SUB_CLOSE) {
      inSub = false;
      continue;
    }
    if (PUNCT_OR_SPACE_RE.test(ch)) continue;
    if (inSub) {
      subChars.push(ch);
    } else {
      coreChars.push(ch);
    }
  }
  return { coreChars, subChars };
}

export interface ChantingSyllableTarget {
  /** 0-based ordinal within the current line */
  ordinal: number;
  /** 1-based prosodic syllable index matching `data-syl-index` in TheaterLiveFocalVerse (or 1-based char index for non-IAST lines) */
  sylIndex: number;
  /** Full-sized modern phonetic characters (e.g. ['玛']) */
  modernCoreChars: string[];
  /** Optional vowelless subscript characters (e.g. ['赫']) */
  modernSubChars: string[];
  /** Aligned Classical Chinese characters for this syllable (e.g. ['三']) */
  classicalChars: string[];
  /** Optional context-disambiguated Buddhist G2P toneless pinyins parallel to classicalChars */
  classicalPinyins?: string[];
  /** Precomputed Mandarin pinyins for core modern + classical characters */
  corePinyins: string[];
  /** Precomputed Mandarin pinyins for optional subscript characters */
  subPinyins: string[];
  /** Normalized diacritic-free Latin/IAST syllable */
  iastNorm: string;
  /** Original IAST text */
  iastRaw: string;
  /** Display texts per script layer (for synchronized canvas video rendering!) */
  displayByLayer: Record<TheaterScriptLayerId, string>;
  /** Prosodic weight for acoustic dwell gating */
  weight: 'guru' | 'laghu';
}

export interface ChantingLineTarget {
  segmentKey: string;
  verseIdx: number;
  segmentIdx: number;
  segmentCount: number;
  /** 'syllable' for IAST-aligned Sanskrit/Pāli lines; 'char' for non-IAST pure Chinese/Tibetan lines */
  trackingMode: 'syllable' | 'char';
  units: ChantingSyllableTarget[];
  /** Primary non-IAST layer id when trackingMode === 'char' */
  charPrimaryLayer?: TheaterScriptLayerId;
}

/**
 * Extracts a clean 1-to-1 ordered sequence of chantable targets from any `TheaterVerseSegment`.
 * Supports BOTH IAST-aligned Sanskrit/Pāli mantras AND pure Chinese/Tibetan entries.
 */
export function buildChantingLineTarget(segment: TheaterVerseSegment): ChantingLineTarget {
  const { plan, display } = segment;

  // Path A: IAST-aligned prosodic syllables (covers 95%+ of all dhāraṇī entries)
  if (plan.enrichedSyllables.length > 0) {
    const classicalBySyl = new Map<number, string[]>();
    const siddhamBySyl = new Map<number, string>();
    const devaBySyl = new Map<number, string>();
    const modernFallbackBySyl = new Map<number, string>();
    const meaningBySyl = new Map<number, string>();

    for (const unit of plan.units) {
      if (unit.classicalTokens && unit.classicalTokens.length > 0) {
        for (const tok of unit.classicalTokens) {
          if (tok.kind !== 'token') continue;
          const cleanClassicalText = stripInlineGlosses(tok.text);
          const chars = Array.from(cleanClassicalText).filter((c) => !PUNCT_OR_SPACE_RE.test(c));
          if (chars.length === 0) continue;
          const spanCount = Math.max(1, tok.lastSylIndex - tok.firstSylIndex + 1);
          if (spanCount === 1) {
            const prev = classicalBySyl.get(tok.firstSylIndex) ?? [];
            classicalBySyl.set(tok.firstSylIndex, [...prev, ...chars]);
          } else {
            // Distribute evenly across the covered syllables
            for (let offset = 0; offset < spanCount; offset++) {
              const sIdx = tok.firstSylIndex + offset;
              const start = Math.floor((offset * chars.length) / spanCount);
              const end = Math.max(start + 1, Math.floor(((offset + 1) * chars.length) / spanCount));
              const slice = chars.slice(start, Math.min(chars.length, end));
              if (slice.length > 0) {
                const prev = classicalBySyl.get(sIdx) ?? [];
                classicalBySyl.set(sIdx, [...prev, ...slice]);
              }
            }
          }
        }
      }

      if (unit.originalSiddhamTokens && unit.originalSiddhamTokens.length > 0) {
        for (const tok of unit.originalSiddhamTokens) {
          if (tok.kind !== 'token') continue;
          const cur = siddhamBySyl.get(tok.firstSylIndex) ?? '';
          siddhamBySyl.set(tok.firstSylIndex, cur + tok.text);
        }
      } else if (unit.siddhamAksharaTokens && unit.siddhamAksharaTokens.length > 0) {
        for (const tok of unit.siddhamAksharaTokens) {
          const cur = siddhamBySyl.get(tok.sylIndex) ?? '';
          siddhamBySyl.set(tok.sylIndex, cur + tok.siddham);
        }
      }

      if (unit.devanagariAksharaTokens && unit.devanagariAksharaTokens.length > 0) {
        for (const tok of unit.devanagariAksharaTokens) {
          const cur = devaBySyl.get(tok.sylIndex) ?? '';
          devaBySyl.set(tok.sylIndex, cur + tok.devanagari);
        }
      }

      if (!plan.canUseInlineModernSyllables && unit.fallbackModernTokens) {
        for (const tok of unit.fallbackModernTokens) {
          if (tok.kind !== 'token') continue;
          const cur = modernFallbackBySyl.get(tok.firstSylIndex) ?? '';
          modernFallbackBySyl.set(tok.firstSylIndex, cur + tok.text);
        }
      }
    }

    for (const mTok of plan.meaningTokens) {
      if (mTok.kind !== 'token') continue;
      const cur = meaningBySyl.get(mTok.firstSylIndex) ?? '';
      meaningBySyl.set(mTok.firstSylIndex, cur + mTok.text);
    }

    // Context-aware Buddhist审音 G2P across the full aligned 古汉 column of Path A lines
    // (e.g. `南無 -> na mo`, `般若 -> bo re`, `縛 -> wa`, `鞞 -> pi`, `沒 -> mo`, `什 -> shi`).
    const orderedClassicalChars: string[] = [];
    for (const syl of plan.enrichedSyllables) {
      const cList = classicalBySyl.get(syl.index);
      if (cList && cList.length > 0) {
        for (const c of cList) orderedClassicalChars.push(c);
      }
    }
    const classicalG2pToneless: string[] = [];
    if (orderedClassicalChars.length > 0) {
      const g2pRes = analyzeBuddhistChineseG2p(orderedClassicalChars.join(''), {
        isMantraContext: true,
      });
      for (const tok of g2pRes.tokens) {
        if (tok.isGloss) continue;
        const clean = (tok.char || '').replace(/[₍₎]/g, '');
        if (!clean || PUNCT_OR_SPACE_RE.test(clean)) continue;
        const toneless = tok.isHan
          ? (tok.pinyinNumbered || '').toLowerCase().replace(/[1-5]$/, '').replace(/u:|ü/g, 'v')
          : '';
        classicalG2pToneless.push(toneless);
      }
    }
    let classicalG2pOffset = 0;

    // When Siddhaṃ or Devanāgarī is active on screen, align chanting targets, pronunciation
    // feedback labels (`u.iastRaw`), and chanting video export layers (`displayByLayer`)
    // directly to the displayed orthographic akṣaras (`tyu / ₍蒂₎尤`, `tpa / ₍特₎巴`, `nne / ₍恩₎内`).
    const orthographicAnchor: 'siddham' | 'devanagari' | null = plan.activeAlignedLayers.includes(
      'siddham'
    )
      ? 'siddham'
      : plan.activeAlignedLayers.includes('devanagari')
        ? 'devanagari'
        : null;
    const akPhoneticMap = orthographicAnchor
      ? resolvePlanAksharaPhoneticMap(plan, orthographicAnchor)
      : null;

    const units: ChantingSyllableTarget[] = plan.enrichedSyllables.map((syl, ordinal) => {
      const ak = akPhoneticMap?.get(syl.index);
      const effectiveIast = ak?.iast || syl.iast;
      const modernRaw = plan.canUseInlineModernSyllables
        ? ak?.modernZh || syl.modernZh || ''
        : modernFallbackBySyl.get(syl.index) || syl.modernZh || '';
      const { coreChars, subChars } = splitModernPhoneticCoreAndSub(modernRaw);
      const classicalChars = classicalBySyl.get(syl.index) ?? [];
      const classicalPinyins: string[] = [];
      for (let ci = 0; ci < classicalChars.length; ci++) {
        classicalPinyins.push(classicalG2pToneless[classicalG2pOffset++] || '');
      }
      const hasClassicalPinyins = classicalPinyins.some((p) => p.length > 0);

      const corePinyins: string[] = [];
      const addPy = (list: string[], py: string) => {
        if (py && !list.includes(py)) list.push(py);
      };
      for (const c of coreChars) {
        for (const py of getMandarinPinyinsForChar(c)) addPy(corePinyins, py);
      }
      for (let ci = 0; ci < classicalChars.length; ci++) {
        if (classicalPinyins[ci]) addPy(corePinyins, classicalPinyins[ci]);
        for (const py of getMandarinPinyinsForChar(classicalChars[ci])) addPy(corePinyins, py);
      }
      const iastNorm = normalizeLatinPhonetic(effectiveIast);
      if (iastNorm) addPy(corePinyins, iastNorm);
      // Retain prosodic syllable Latin reading as secondary Web Speech ASR key so continuous
      // Latin ASR word-splits (`samyak sambuddha` -> `sam`/`yak`/`sam`/`bud`/`dha`) still match.
      const prosodicIastNorm = normalizeLatinPhonetic(syl.iast);
      if (prosodicIastNorm && prosodicIastNorm !== iastNorm) {
        addPy(corePinyins, prosodicIastNorm);
      }

      const subPinyins: string[] = [];
      for (const c of subChars) {
        for (const py of getMandarinPinyinsForChar(c)) addPy(subPinyins, py);
      }

      const prevSyl = ordinal > 0 ? plan.enrichedSyllables[ordinal - 1] : null;
      const needsGap = Boolean(prevSyl && syl.wordIndex !== prevSyl.wordIndex);
      const gap = needsGap ? ' ' : '';

      return {
        ordinal,
        sylIndex: syl.index,
        modernCoreChars: coreChars,
        modernSubChars: subChars,
        classicalChars,
        ...(hasClassicalPinyins ? { classicalPinyins } : {}),
        corePinyins,
        subPinyins,
        iastNorm,
        iastRaw: effectiveIast,
        displayByLayer: {
          siddham: (gap && (siddhamBySyl.get(syl.index) || '') ? gap : '') + (siddhamBySyl.get(syl.index) || ''),
          tibetan: '',
          phonetic: gap + modernRaw,
          iast: gap + (syl.hyphenBefore ? '-' : '') + effectiveIast,
          classical: classicalChars.join(''),
          devanagari: (gap && (devaBySyl.get(syl.index) || '') ? gap : '') + (devaBySyl.get(syl.index) || ''),
          meaning: meaningBySyl.get(syl.index) || '',
        },
        weight: syl.weight === 'guru' ? 'guru' : 'laghu',
      };
    });

    return {
      segmentKey: segment.key,
      verseIdx: segment.verseIdx,
      segmentIdx: segment.segmentIdx,
      segmentCount: segment.segmentCount,
      trackingMode: 'syllable',
      units,
    };
  }

  // Path A2: Tibetan syllable-by-syllable alignment (1-to-1 with rainbow stage, romanization, ZH phonetics & EWTS)
  if (display.tibetan && isTibetanDominantText(display.tibetan)) {
    const tibSyls = analyzeTibetanSyllables(display.tibetan);
    if (tibSyls.length > 0) {
      const units: ChantingSyllableTarget[] = tibSyls.map((syl, ordinal) => {
        const modernCoreChars = Array.from(syl.phoneticZh || '').filter(
          (ch) => !PUNCT_OR_SPACE_RE.test(ch)
        );
        const corePinyinSet = new Set<string>();
        for (const ch of modernCoreChars) {
          if (isCjkChar(ch)) {
            for (const py of getMandarinPinyinsForChar(ch)) corePinyinSet.add(py);
          }
        }
        const latinNorm = normalizeLatinPhonetic(syl.phoneticLatin || '');
        const ttsNorm = normalizeLatinPhonetic(syl.ttsIast || '');
        if (latinNorm) corePinyinSet.add(latinNorm);
        if (ttsNorm) corePinyinSet.add(ttsNorm);

        return {
          ordinal,
          sylIndex: syl.index,
          modernCoreChars,
          modernSubChars: [],
          classicalChars: [],
          corePinyins: Array.from(corePinyinSet),
          subPinyins: [],
          iastNorm: latinNorm || ttsNorm,
          iastRaw: syl.phoneticLatin || syl.wylie,
          displayByLayer: {
            siddham: `${syl.leadingMark}${syl.tibetan}${syl.trailingMark}`.trim(),
            tibetan: `${syl.leadingMark}${syl.tibetan}${syl.trailingMark}`.trim(),
            phonetic: syl.phoneticZh,
            iast: syl.phoneticLatin,
            classical: '',
            devanagari: syl.wylie,
            meaning: '',
          },
          weight: 'laghu',
        };
      });

      return {
        segmentKey: segment.key,
        verseIdx: segment.verseIdx,
        segmentIdx: segment.segmentIdx,
        segmentCount: segment.segmentCount,
        trackingMode: 'syllable',
        units,
      };
    }
  }

  // Path B: Non-IAST pure Chinese / Tibetan / diplomatic line (character-by-character tracking)
  const primaryLayer: TheaterScriptLayerId =
    (['classical', 'phonetic', 'siddham', 'devanagari', 'meaning'] as const).find(
      (id) => getLayerDisplayText(display, id).trim().length > 0
    ) || 'classical';
  const layerRaw = getLayerDisplayText(display, primaryLayer);
  const isHanClassical =
    primaryLayer === 'classical' && /[\u3400-\u9FFF\uF900-\uFAFF\u{20000}-\u{323AF}]/u.test(layerRaw);
  const withoutInlineGlosses = isHanClassical ? stripInlineGlosses(layerRaw) : layerRaw;
  const rawText = stripPhoneticSubscriptMarkers(withoutInlineGlosses);
  const rawChars = Array.from(rawText).filter((ch) => !PUNCT_OR_SPACE_RE.test(ch));

  // Single-source-of-truth Buddhist审音 alignment: extract exact context-disambiguated toneless
  // pinyins from `analyzeBuddhistChineseG2p` (e.g. `卷 -> juan`, `什 -> shi` in `鳩摩羅什`,
  // `藏 -> zang` in `三藏`, `著 -> zhuo` in `執著`, `還 -> huan` in `還歸`, `沒 -> mo` in `出沒`)
  // so Ruby display, Matcha TTS, and voice chanting recognition NEVER disagree.
  const g2pTonelessByOrdinal: string[] = [];
  if (isHanClassical) {
    const g2pRes = analyzeBuddhistChineseG2p(
      layerRaw,
      segment.verse.hanClauseKind === 'dharani' ? { isMantraContext: true } : undefined
    );
    for (const tok of g2pRes.tokens) {
      if (tok.isGloss) continue;
      const clean = (tok.char || '').replace(/[₍₎]/g, '');
      if (!clean || PUNCT_OR_SPACE_RE.test(clean)) continue;
      const toneless = tok.isHan
        ? (tok.pinyinNumbered || '').toLowerCase().replace(/[1-5]$/, '').replace(/u:|ü/g, 'v')
        : '';
      g2pTonelessByOrdinal.push(toneless);
    }
  }

  const units: ChantingSyllableTarget[] = rawChars.map((ch, ordinal) => {
    const basePys = isCjkChar(ch) ? getMandarinPinyinsForChar(ch) : [];
    const ctxPy = isCjkChar(ch) ? (g2pTonelessByOrdinal[ordinal] || '') : '';
    const pys = ctxPy ? [ctxPy, ...basePys.filter((p) => p !== ctxPy)] : basePys;
    const latin = !isCjkChar(ch) ? normalizeLatinPhonetic(ch) : '';
    const corePinyins = latin ? [...pys, latin] : pys;
    return {
      ordinal,
      sylIndex: ordinal + 1,
      modernCoreChars: primaryLayer === 'phonetic' ? [ch] : [],
      modernSubChars: [],
      classicalChars: primaryLayer === 'classical' ? [ch] : [ch],
      ...(ctxPy ? { classicalPinyins: [ctxPy] } : {}),
      corePinyins,
      subPinyins: [],
      iastNorm: latin,
      iastRaw: latin || ch,
      displayByLayer: {
        siddham: primaryLayer === 'siddham' ? ch : '',
        tibetan: '',
        phonetic: primaryLayer === 'phonetic' ? ch : '',
        iast: '',
        classical: primaryLayer === 'classical' ? ch : '',
        devanagari: primaryLayer === 'devanagari' ? ch : '',
        meaning: primaryLayer === 'meaning' ? ch : '',
      },
      weight: 'laghu',
    };
  });

  return {
    segmentKey: segment.key,
    verseIdx: segment.verseIdx,
    segmentIdx: segment.segmentIdx,
    segmentCount: segment.segmentCount,
    trackingMode: 'char',
    charPrimaryLayer: primaryLayer,
    units,
  };
}

export interface SpokenToken {
  kind: 'cjk' | 'latin';
  text: string;
  pinyins: string[];
  latinNorm: string;
  /** End character index (exclusive) inside the input transcript string */
  endCharOffset: number;
}

/**
 * Tokenizes a raw ASR transcript into an ordered stream of CJK characters and Latin/Pinyin words,
 * tracking exact end-character offsets for seamless cross-line transcript carryover.
 */
export function tokenizeSpokenTranscript(transcript: string): SpokenToken[] {
  if (!transcript) return [];
  const tokens: SpokenToken[] = [];
  let i = 0;
  const len = transcript.length;

  while (i < len) {
    const cp = transcript.codePointAt(i)!;
    const step = cp > 0xffff ? 2 : 1;
    const ch = transcript.slice(i, i + step);

    if (isCjkChar(ch)) {
      tokens.push({
        kind: 'cjk',
        text: ch,
        pinyins: getMandarinPinyinsForChar(ch),
        latinNorm: '',
        endCharOffset: i + step,
      });
      i += step;
      continue;
    }

    if (/[A-Za-z\u00C0-\u024F\u1E00-\u1EFF]/.test(ch)) {
      const start = i;
      i += step;
      while (i < len) {
        const nextCp = transcript.codePointAt(i)!;
        const nextStep = nextCp > 0xffff ? 2 : 1;
        const nextCh = transcript.slice(i, i + nextStep);
        if (/[A-Za-z\u00C0-\u024F\u1E00-\u1EFF]/.test(nextCh)) {
          i += nextStep;
        } else {
          break;
        }
      }
      const word = transcript.slice(start, i);
      const norm = normalizeLatinPhonetic(word);
      if (norm) {
        // Split longer Latin/English ASR words (e.g. "paragate" -> "pa","ra","ga","te") into approximate vowel syllables
        const approxSyls = splitLatinWordIntoApproxSyllables(norm);
        for (let s = 0; s < approxSyls.length; s++) {
          const piece = approxSyls[s];
          tokens.push({
            kind: 'latin',
            text: piece,
            pinyins: [piece],
            latinNorm: piece,
            endCharOffset: s === approxSyls.length - 1 ? i : start + Math.max(1, Math.round(((s + 1) / approxSyls.length) * (i - start))),
          });
        }
      }
      continue;
    }

    i += step;
  }

  return tokens;
}

function splitLatinWordIntoApproxSyllables(norm: string): string[] {
  if (norm.length <= 3) return [norm];
  const parts: string[] = [];
  const matches = norm.match(/[^aeiou]*[aeiou]+(?:[^aeiou](?![aeiou]))?/g);
  if (!matches || matches.length === 0) return [norm];
  let covered = 0;
  for (const m of matches) {
    parts.push(m);
    covered += m.length;
  }
  if (covered < norm.length && parts.length > 0) {
    parts[parts.length - 1] += norm.slice(covered);
  }
  return parts;
}

/**
 * Computes match score in `[0, 1]` between one spoken token and one target syllable.
 */
export function scoreSpokenTokenAgainstTarget(
  token: SpokenToken,
  target: ChantingSyllableTarget
): { score: number; isSubscriptOnly: boolean } {
  if (token.kind === 'cjk') {
    const foldedSpoken = foldCjkVariant(token.text);

    // 1. Exact character match against modern core or classical Han
    for (const c of target.modernCoreChars) {
      if (c === token.text || foldCjkVariant(c) === foldedSpoken) {
        return { score: 1.0, isSubscriptOnly: false };
      }
    }
    for (const c of target.classicalChars) {
      if (c === token.text || foldCjkVariant(c) === foldedSpoken) {
        return { score: 1.0, isSubscriptOnly: false };
      }
    }

    // 2. Mandarin Pinyin homophone / phonetic similarity against core target
    let bestCore = 0;
    for (const sPy of token.pinyins) {
      for (const tPy of target.corePinyins) {
        const s = scorePinyinSimilarity(sPy, tPy);
        if (s > bestCore) bestCore = s;
      }
      if (target.iastNorm) {
        const sIast = scoreLatinSimilarity(sPy, target.iastNorm);
        if (sIast > bestCore) bestCore = sIast;
      }
    }

    // 3. Check optional subscript attachment (e.g. spoken `赫` after `玛` in `玛₍赫₎`)
    let bestSub = 0;
    for (const subCh of target.modernSubChars) {
      if (subCh === token.text || foldCjkVariant(subCh) === foldedSpoken) {
        bestSub = 0.92;
        break;
      }
    }
    if (bestSub < 0.92 && target.subPinyins.length > 0) {
      for (const sPy of token.pinyins) {
        for (const subPy of target.subPinyins) {
          const s = scorePinyinSimilarity(sPy, subPy);
          if (s > bestSub) bestSub = s;
        }
      }
    }

    if (bestCore >= 0.52) {
      return { score: bestCore, isSubscriptOnly: false };
    }
    if (bestSub >= 0.65 && bestSub > bestCore) {
      return { score: bestSub, isSubscriptOnly: true };
    }
    return { score: bestCore, isSubscriptOnly: false };
  }

  // Latin spoken token vs IAST / core pinyins
  let best = 0;
  if (target.iastNorm) {
    best = Math.max(best, scoreLatinSimilarity(token.latinNorm, target.iastNorm));
  }
  for (const tPy of target.corePinyins) {
    best = Math.max(best, scorePinyinSimilarity(token.latinNorm, tPy));
  }
  return { score: best, isSubscriptOnly: false };
}

export interface ChantingLineProgressState {
  /** Optional segmentKey binding this progress snapshot to its exact active stage line */
  segmentKey?: string;
  /** Highlight cursor count (`0..target.units.length`, includes currently voicing syllable) */
  completedCount: number;
  /** Strictly confirmed syllable count (`0..target.units.length`, excludes unconfirmed voicing syllable) */
  confirmedCount?: number;
  /** Highest 1-based syllable index already chanted (for IAST lines) */
  chantedUpToSylIndex: number;
  /** Active highlighted 1-based syllable index (`null` before first spoken syllable) */
  activeSylIndex: number | null;
  /** Highest 1-based char index already chanted (for non-IAST lines) */
  chantedUpToCharIndex: number;
  /** Active highlighted 1-based char index (`null` before first spoken char) */
  activeCharIndex: number | null;
  /** Smooth karaoke left-to-right sweep progress [0, 1] on the currently active syllable */
  activeSyllableFill: number;
  /** True when the user has finished chanting this entire line */
  lineCompleted: boolean;
  /** Character offset in the supplied transcript consumed up to the best match */
  consumedChars: number;
  /** Match confidence in `[0, 1]` */
  confidence: number;
  /** Matched spoken snippet for visual feedback */
  matchedSnippet: string;
}

export function createInitialLineProgress(segmentKey?: string): ChantingLineProgressState {
  return {
    ...(segmentKey ? { segmentKey } : {}),
    completedCount: 0,
    confirmedCount: 0,
    chantedUpToSylIndex: 0,
    activeSylIndex: null,
    chantedUpToCharIndex: 0,
    activeCharIndex: null,
    activeSyllableFill: 0,
    lineCompleted: false,
    consumedChars: 0,
    confidence: 0,
    matchedSnippet: '',
  };
}

/**
 * Builds a `ChantingLineProgressState` directly from a target count (used by acoustic engine
 * and manual click-to-sync so all progress sources produce identical highlight coordinates!).
 */
export function buildProgressFromCount(
  target: ChantingLineTarget,
  completedCount: number,
  extra?: Partial<
    Pick<
      ChantingLineProgressState,
      'confirmedCount' | 'consumedChars' | 'confidence' | 'matchedSnippet' | 'activeSyllableFill'
    >
  >
): ChantingLineProgressState {
  const total = target.units.length;
  const clamped = Math.max(0, Math.min(total, Math.round(completedCount)));
  const confirmed =
    extra?.confirmedCount !== undefined
      ? Math.max(0, Math.min(total, Math.round(extra.confirmedCount)))
      : clamped;
  if (total === 0 || clamped === 0) {
    return {
      ...createInitialLineProgress(target.segmentKey),
      confirmedCount: confirmed,
      activeSyllableFill: extra?.activeSyllableFill ?? 0,
      consumedChars: extra?.consumedChars ?? 0,
      confidence: extra?.confidence ?? 0,
      matchedSnippet: extra?.matchedSnippet ?? '',
    };
  }

  const lastDoneUnit = target.units[clamped - 1];
  const lineCompleted = clamped >= total;
  const currentUnit = lastDoneUnit;
  const fill =
    extra?.activeSyllableFill !== undefined
      ? Math.max(0, Math.min(1, extra.activeSyllableFill))
      : lineCompleted
        ? 1
        : 0.92;

  if (target.trackingMode === 'syllable') {
    return {
      segmentKey: target.segmentKey,
      completedCount: clamped,
      confirmedCount: confirmed,
      chantedUpToSylIndex: lastDoneUnit.sylIndex,
      activeSylIndex: currentUnit.sylIndex,
      chantedUpToCharIndex: 0,
      activeCharIndex: null,
      activeSyllableFill: fill,
      lineCompleted,
      consumedChars: extra?.consumedChars ?? 0,
      confidence: extra?.confidence ?? 1,
      matchedSnippet: extra?.matchedSnippet ?? '',
    };
  }

  return {
    segmentKey: target.segmentKey,
    completedCount: clamped,
    confirmedCount: confirmed,
    chantedUpToSylIndex: 0,
    activeSylIndex: null,
    chantedUpToCharIndex: lastDoneUnit.sylIndex,
    activeCharIndex: currentUnit.sylIndex,
    activeSyllableFill: fill,
    lineCompleted,
    consumedChars: extra?.consumedChars ?? 0,
    confidence: extra?.confidence ?? 1,
    matchedSnippet: extra?.matchedSnippet ?? '',
  };
}

/**
 * Pure monotonic visual progress reducer for both `model` and `programmatic` streaming updates.
 * Guarantees zero backward jumps in `completedCount`, `activeSylIndex`, and intra-syllable
 * `activeSyllableFill` across junction blanks, stop closures, and sliding-window revisions:
 *  - Tentative syllable `confirmedCount + 1` lights up only on genuine voiced evidence (`isVoiced && activeFill >= 0.22`).
 *  - Once visual `completedCount` reaches `M` on `target.segmentKey`, it never drops below `M`,
 *    and intra-syllable `activeSyllableFill` on syllable `M` is monotonically latched until `M` confirms (`fill = 1`)
 *    or `M + 1` begins.
 */
export function advanceMonotonicChantingProgress(
  target: ChantingLineTarget,
  prev: ChantingLineProgressState,
  update: { completedInLine: number; activeFill: number; isVoiced: boolean },
  matchedSnippet = ''
): ChantingLineProgressState {
  const total = target.units.length;
  if (total === 0) return createInitialLineProgress(target.segmentKey);

  const sameLine = !prev.segmentKey || prev.segmentKey === target.segmentKey;
  const prevConfirmed = sameLine ? Math.max(0, Math.min(total, prev.confirmedCount ?? 0)) : 0;
  const prevCount = sameLine ? Math.max(prevConfirmed, Math.min(total, prev.completedCount)) : 0;
  const prevFill = sameLine ? Math.max(0, Math.min(1, prev.activeSyllableFill)) : 0;

  const confirmedCount = Math.max(
    prevConfirmed,
    Math.min(total, Math.max(0, Math.round(update.completedInLine)))
  );
  const canEnterNextActive =
    update.isVoiced && update.activeFill >= 0.22 && confirmedCount < total;
  const rawCount = canEnterNextActive ? Math.min(total, confirmedCount + 1) : confirmedCount;
  const count = Math.min(total, Math.max(prevCount, rawCount));

  let fill = 0;
  if (count === 0) {
    fill = 0;
  } else if (count <= confirmedCount) {
    fill = 1;
  } else if (count > prevCount) {
    fill = Math.min(0.95, Math.max(0.22, update.activeFill));
  } else {
    const candidate =
      update.activeFill > 0.05 ? Math.min(0.95, Math.max(0.22, update.activeFill)) : prevFill;
    fill = Math.min(0.95, Math.max(0.22, prevFill, candidate));
  }

  return {
    ...buildProgressFromCount(target, count, {
      confirmedCount,
      activeSyllableFill: fill,
      matchedSnippet,
    }),
    lineCompleted: false,
  };
}

export interface AlignTranscriptOptions {
  sensitivity?: ChantingSensitivity;
  /** True when Web Speech API marked this transcript final (or user paused speaking briefly) */
  isFinalOrPause?: boolean;
}

/**
 * Aligns one or more ASR transcript candidates against `target`, advancing monotonically from
 * `prev.completedCount` toward the end of the line.
 */
export function alignTranscriptToChantingLine(
  target: ChantingLineTarget,
  spokenCandidates: readonly string[],
  prev: ChantingLineProgressState,
  opts: AlignTranscriptOptions = {}
): ChantingLineProgressState {
  const total = target.units.length;
  if (total === 0 || prev.lineCompleted) return prev;

  const sensitivity = opts.sensitivity ?? 'balanced';
  const matchThreshold =
    sensitivity === 'sensitive' ? 0.44 : sensitivity === 'gentle' ? 0.60 : 0.50;
  const skipPenalty =
    sensitivity === 'sensitive' ? 0.48 : sensitivity === 'gentle' ? 0.68 : 0.58;

  let bestState = prev;
  let bestScore = -1;

  for (const rawCandidate of spokenCandidates) {
    const trimmed = (rawCandidate || '').trim();
    if (!trimmed) continue;
    const tokens = tokenizeSpokenTranscript(trimmed);
    if (tokens.length === 0) continue;

    const evaluated = alignSingleTokenStream(
      target,
      tokens,
      trimmed,
      prev.completedCount,
      matchThreshold,
      skipPenalty,
      Boolean(opts.isFinalOrPause)
    );

    const improvedCount = evaluated.completedCount > bestState.completedCount;
    const improvedComplete = evaluated.forceLineComplete && !bestState.lineCompleted;
    const tiedBetterScore =
      evaluated.completedCount === bestState.completedCount &&
      evaluated.score > bestScore &&
      evaluated.completedCount > prev.completedCount;

    if (improvedCount || improvedComplete || tiedBetterScore) {
      bestScore = evaluated.score;
      bestState = buildProgressFromCount(target, evaluated.completedCount, {
        consumedChars: evaluated.consumedChars,
        confidence: evaluated.confidence,
        matchedSnippet: trimmed.slice(0, evaluated.consumedChars || trimmed.length),
      });
      if (evaluated.forceLineComplete) {
        bestState = {
          ...buildProgressFromCount(target, total, {
            consumedChars: evaluated.consumedChars,
            confidence: evaluated.confidence,
            matchedSnippet: trimmed.slice(0, evaluated.consumedChars || trimmed.length),
            activeSyllableFill: 1,
          }),
          lineCompleted: true,
        };
      }
    }
  }

  return bestState;
}

interface SingleStreamAlignment {
  completedCount: number;
  consumedChars: number;
  score: number;
  confidence: number;
  forceLineComplete: boolean;
}

function alignSingleTokenStream(
  target: ChantingLineTarget,
  tokens: readonly SpokenToken[],
  rawText: string,
  startCompleted: number,
  matchThreshold: number,
  skipPenalty: number,
  isFinalOrPause: boolean
): SingleStreamAlignment {
  const total = target.units.length;
  let cursor = startCompleted;
  let matchedUnits = 0;
  let totalMatchScore = 0;
  let lastConsumedOffset = 0;
  let consecutiveMisses = 0;

  const runs: number[] = startCompleted > 0 ? [0, startCompleted] : [0];
  let bestResult: SingleStreamAlignment = {
    completedCount: startCompleted,
    consumedChars: 0,
    score: 0,
    confidence: 0,
    forceLineComplete: false,
  };
  let run0Meta: { cursor: number; matchedUnits: number; score: number } | null = null;

  for (const initialCursor of runs) {
    cursor = initialCursor;
    matchedUnits = 0;
    totalMatchScore = 0;
    lastConsumedOffset = 0;
    consecutiveMisses = 0;
    let lastMatchedFinalUnit = false;

    for (let t = 0; t < tokens.length && cursor < total; t++) {
      const tok = tokens[t];

      if (cursor > initialCursor) {
        const prevUnit = target.units[cursor - 1];
        const prevEval = scoreSpokenTokenAgainstTarget(tok, prevUnit);
        const curEval = scoreSpokenTokenAgainstTarget(tok, target.units[cursor]);

        const prevCanAbsorbExtra =
          prevEval.isSubscriptOnly ||
          prevUnit.modernCoreChars.length > 1 ||
          prevUnit.classicalChars.length > 1;
        if (
          prevCanAbsorbExtra &&
          prevEval.score >= matchThreshold &&
          prevEval.score > curEval.score + 0.08
        ) {
          lastConsumedOffset = tok.endCharOffset;
          consecutiveMisses = 0;
          continue;
        }
      }

      const direct = scoreSpokenTokenAgainstTarget(tok, target.units[cursor]);
      if (!direct.isSubscriptOnly && direct.score >= matchThreshold) {
        cursor += 1;
        matchedUnits += 1;
        totalMatchScore += direct.score;
        lastConsumedOffset = tok.endCharOffset;
        consecutiveMisses = 0;
        if (cursor === total) {
          lastMatchedFinalUnit = true;
        }
        continue;
      }

      if (direct.isSubscriptOnly && direct.score >= matchThreshold) {
        // Absorb optional leading subscript of the current unit (e.g. `普` before `达` in
        // `₍普₎达`, `特` before `巴` in `₍特₎巴`, or `普` before `啦` in `₍普₎啦`) without
        // prematurely advancing past the core syllable or incrementing consecutiveMisses.
        lastConsumedOffset = tok.endCharOffset;
        consecutiveMisses = 0;
        continue;
      }

      let jumped = false;
      const maxJump = Math.min(2, total - 1 - cursor);
      for (let jump = 1; jump <= maxJump; jump++) {
        const candIdx = cursor + jump;
        const candEval = scoreSpokenTokenAgainstTarget(tok, target.units[candIdx]);
        if (candEval.isSubscriptOnly || candEval.score < matchThreshold + 0.08) {
          continue;
        }

        let confirmed = false;
        if (t + 1 < tokens.length && candIdx + 1 < total) {
          const nextTokEval = scoreSpokenTokenAgainstTarget(tokens[t + 1], target.units[candIdx + 1]);
          if (!nextTokEval.isSubscriptOnly && nextTokEval.score >= matchThreshold) {
            confirmed = true;
          }
        }
        if (
          !confirmed &&
          jump === 1 &&
          candEval.score >= 0.80 &&
          (matchedUnits >= 1 || (consecutiveMisses <= 1 && tokens.length <= 2))
        ) {
          confirmed = true;
        } else if (
          !confirmed &&
          jump === 1 &&
          candIdx === total - 1 &&
          candEval.score >= matchThreshold + 0.12 &&
          (matchedUnits >= Math.max(1, Math.floor(total * 0.4)) ||
            (isFinalOrPause && consecutiveMisses <= 1))
        ) {
          confirmed = true;
        }

        if (confirmed) {
          cursor = candIdx + 1;
          matchedUnits += 1;
          totalMatchScore += Math.max(0.2, candEval.score - jump * skipPenalty * 0.35);
          lastConsumedOffset = tok.endCharOffset;
          consecutiveMisses = 0;
          jumped = true;
          if (cursor === total) {
            lastMatchedFinalUnit = true;
          }
          break;
        }
      }

      if (!jumped) {
        consecutiveMisses += 1;
        if (
          consecutiveMisses >= 2 &&
          matchedUnits >= 2 &&
          t + 1 < tokens.length &&
          cursor + 1 < total
        ) {
          const lookNext = scoreSpokenTokenAgainstTarget(tokens[t + 1], target.units[cursor + 1]);
          if (!lookNext.isSubscriptOnly && lookNext.score >= matchThreshold) {
            cursor += 1;
            consecutiveMisses = 0;
          }
        }
      }
    }

    if (initialCursor === 0) {
      run0Meta = { cursor, matchedUnits, score: totalMatchScore };
    } else if (
      run0Meta &&
      run0Meta.cursor <= startCompleted &&
      run0Meta.matchedUnits >= tokens.length &&
      run0Meta.matchedUnits >= matchedUnits &&
      run0Meta.score >= totalMatchScore + 0.15
    ) {
      continue;
    }

    const effectiveCompleted = Math.max(startCompleted, cursor);
    const avgConf = matchedUnits > 0 ? Math.min(1, totalMatchScore / matchedUnits) : 0;

    const shortLinePauseFinish =
      isFinalOrPause &&
      matchedUnits >= 1 &&
      ((total === 2 && cursor >= 1 && tokens.length >= 2) ||
        (total === 3 && cursor >= 2) ||
        (total >= 4 &&
          matchedUnits >= 2 &&
          (cursor >= total - 1 ||
            (cursor >= Math.ceil(total * 0.72) && tokens.length >= total - 1))));

    const nearEndComplete =
      effectiveCompleted >= total || lastMatchedFinalUnit || shortLinePauseFinish;

    const candidateResult: SingleStreamAlignment = {
      completedCount: effectiveCompleted,
      consumedChars: lastConsumedOffset || (nearEndComplete ? rawText.length : 0),
      score: totalMatchScore,
      confidence: avgConf,
      forceLineComplete: nearEndComplete,
    };

    if (
      candidateResult.completedCount > bestResult.completedCount ||
      (candidateResult.forceLineComplete && !bestResult.forceLineComplete) ||
      (candidateResult.completedCount === bestResult.completedCount &&
        candidateResult.score > bestResult.score)
    ) {
      bestResult = candidateResult;
    }
  }

  return bestResult;
}

/**
 * Counts how many Chinese/Latin syllable tokens appear in a spoken ASR transcript snippet.
 */
export function countSpokenSyllableTokens(rawText: string): number {
  const trimmed = (rawText || '').trim();
  if (!trimmed) return 0;
  return tokenizeSpokenTranscript(trimmed).length;
}

export interface NextLineLookaheadMatch {
  matched: boolean;
  /** Number of opening syllables matched on `nextTarget` */
  matchedCount: number;
  /** Transcript slice that belongs to `nextTarget` (carryover) */
  carryoverTranscript: string;
  /** Average match confidence in `[0, 1]` */
  confidence: number;
}

export function matchNextLineLookahead(
  nextTarget: ChantingLineTarget | null,
  spokenCandidates: readonly string[],
  sensitivity: ChantingSensitivity = 'balanced'
): NextLineLookaheadMatch {
  const none: NextLineLookaheadMatch = {
    matched: false,
    matchedCount: 0,
    carryoverTranscript: '',
    confidence: 0,
  };
  if (!nextTarget || nextTarget.units.length === 0) return none;

  const minMatchesNeeded = nextTarget.units.length >= 2 ? 2 : 1;
  const minAvgScore =
    sensitivity === 'sensitive' ? 0.62 : sensitivity === 'gentle' ? 0.76 : 0.68;
  const tokenThreshold =
    sensitivity === 'sensitive' ? 0.52 : sensitivity === 'gentle' ? 0.66 : 0.58;

  let best: NextLineLookaheadMatch = none;

  for (const raw of spokenCandidates) {
    const trimmed = (raw || '').trim();
    if (!trimmed) continue;
    const tokens = tokenizeSpokenTranscript(trimmed);
    if (tokens.length < minMatchesNeeded) continue;

    for (let startTok = 0; startTok <= tokens.length - minMatchesNeeded; startTok++) {
      let cursor = 0;
      let matched = 0;
      let scoreSum = 0;
      let misses = 0;

      for (let t = startTok; t < tokens.length && cursor < nextTarget.units.length; t++) {
        const tok = tokens[t];
        const direct = scoreSpokenTokenAgainstTarget(tok, nextTarget.units[cursor]);
        if (!direct.isSubscriptOnly && direct.score >= tokenThreshold) {
          cursor += 1;
          matched += 1;
          scoreSum += direct.score;
          misses = 0;
          continue;
        }
        if (cursor > 0) {
          const prevEval = scoreSpokenTokenAgainstTarget(tok, nextTarget.units[cursor - 1]);
          if (
            (prevEval.isSubscriptOnly || nextTarget.units[cursor - 1].modernCoreChars.length > 1) &&
            prevEval.score >= tokenThreshold
          ) {
            continue;
          }
        }
        misses += 1;
        if (misses >= 2) break;
      }

      if (matched >= minMatchesNeeded) {
        const avg = scoreSum / matched;
        const passesSingle = nextTarget.units.length === 1 ? avg >= 0.86 : avg >= minAvgScore;
        if (passesSingle && (matched > best.matchedCount || avg > best.confidence)) {
          const startOffset =
            startTok === 0 ? 0 : tokens[startTok - 1].endCharOffset;
          best = {
            matched: true,
            matchedCount: cursor,
            carryoverTranscript: trimmed.slice(startOffset).trim(),
            confidence: avg,
          };
        }
      }
    }
  }

  return best;
}

export interface MultiLineLookaheadMatch {
  matched: boolean;
  /** Number of lines to advance (`1..3`, indexing into `upcomingTargets`) */
  lineOffset: number;
  /** Number of syllables already matched on `upcomingTargets[lineOffset]` */
  matchedCount: number;
  /** Transcript slice starting from `upcomingTargets[lineOffset]` (carryover) */
  carryoverTranscript: string;
  /** Average phonetic confidence in `[0, 1]` */
  confidence: number;
}

const COMMON_BUDDHIST_OPENING_PREFIXES = [
  'namo',
  'nama',
  'sarva',
  'maha',
  'svaha',
  'tadyatha',
  'buddha',
  'dharma',
  'sangha',
  'vajra',
  'padma',
  'arya',
];

function normalizeUnitIastPrefix(target: ChantingLineTarget, count: number): string {
  return target.units
    .slice(0, count)
    .map((u) => (u.iastNorm || '').toLowerCase().replace(/[^a-z]/g, ''))
    .join('');
}

function hasSharedOrLiturgicalOpening(
  currentTarget: ChantingLineTarget | undefined,
  candidateTarget: ChantingLineTarget
): boolean {
  if (candidateTarget.units.length < 2) return false;
  const candPrefix2 = normalizeUnitIastPrefix(candidateTarget, 2);
  if (candPrefix2.length >= 3) {
    for (const common of COMMON_BUDDHIST_OPENING_PREFIXES) {
      if (candPrefix2.startsWith(common.slice(0, Math.min(4, common.length)))) {
        return true;
      }
    }
  }
  if (currentTarget && currentTarget.units.length >= 2) {
    const curPrefix2 = normalizeUnitIastPrefix(currentTarget, 2);
    if (
      curPrefix2.length >= 3 &&
      candPrefix2.length >= 3 &&
      curPrefix2.slice(0, 3) === candPrefix2.slice(0, 3)
    ) {
      return true;
    }
    const curChars = currentTarget.units
      .slice(0, 2)
      .flatMap((u) => u.modernCoreChars)
      .join('');
    const candChars = candidateTarget.units
      .slice(0, 2)
      .flatMap((u) => u.modernCoreChars)
      .join('');
    if (curChars && candChars && curChars === candChars) {
      return true;
    }
  }
  return false;
}

export function findMultiLineLookaheadMatch(
  upcomingTargets: readonly ChantingLineTarget[],
  spokenCandidates: readonly string[],
  sensitivity: ChantingSensitivity = 'balanced'
): MultiLineLookaheadMatch {
  const none: MultiLineLookaheadMatch = {
    matched: false,
    lineOffset: 0,
    matchedCount: 0,
    carryoverTranscript: '',
    confidence: 0,
  };
  if (upcomingTargets.length < 2) return none;

  const currentTarget = upcomingTargets[0];
  const maxOffset = Math.min(3, upcomingTargets.length - 1);
  let best: MultiLineLookaheadMatch = none;
  let bestRankScore = -1;

  for (let offset = 1; offset <= maxOffset; offset++) {
    const target = upcomingTargets[offset];
    if (!target || target.units.length === 0) continue;

    const hit = matchNextLineLookahead(target, spokenCandidates, sensitivity);
    if (!hit.matched) continue;

    const repetitiveOpening = hasSharedOrLiturgicalOpening(currentTarget, target);

    if (offset === 1) {
      const minSyls =
        repetitiveOpening && target.units.length >= 3
          ? Math.min(target.units.length, 3)
          : target.units.length >= 2
            ? 2
            : 1;
      const minConf =
        sensitivity === 'sensitive' ? 0.64 : sensitivity === 'gentle' ? 0.76 : 0.70;
      if (hit.matchedCount < minSyls || hit.confidence < minConf) {
        continue;
      }
    } else {
      const minSyls = Math.min(target.units.length, repetitiveOpening ? 4 : 3);
      const minConf =
        sensitivity === 'sensitive' ? 0.70 : sensitivity === 'gentle' ? 0.80 : 0.74;
      if (hit.matchedCount < minSyls || hit.confidence < minConf) {
        continue;
      }
    }

    if (currentTarget && hit.carryoverTranscript) {
      const curCheck = matchNextLineLookahead(
        currentTarget,
        [hit.carryoverTranscript],
        sensitivity
      );
      if (
        curCheck.matched &&
        (curCheck.matchedCount >= hit.matchedCount ||
          (curCheck.matchedCount === hit.matchedCount - 1 &&
            curCheck.confidence >= hit.confidence + 0.05))
      ) {
        continue;
      }
    }

    const coverageRatio = hit.matchedCount / Math.max(1, target.units.length);
    const rankScore = hit.matchedCount * hit.confidence + coverageRatio * 0.65 + offset * 0.04;

    if (rankScore > bestRankScore) {
      bestRankScore = rankScore;
      best = {
        matched: true,
        lineOffset: offset,
        matchedCount: hit.matchedCount,
        carryoverTranscript: hit.carryoverTranscript,
        confidence: hit.confidence,
      };
    }
  }

  return best;
}
