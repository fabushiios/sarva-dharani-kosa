/**
 * src/core/links/meritCoreStem.ts
 *
 * Lightweight standalone helper for Buddhist stone-variant orthography folding and
 * Chinese dhāraṇī/sūtra core lexical stem normalization (`normalizeMeritCoreStem`).
 * Kept separate from the 88 KiB `meritWikiLinkEngine.ts` so `smartDirectoryFacets.ts`
 * does not pull `meritWikiLinkEngine.ts` into the eager browser bundle.
 */
import { foldCjkVariant } from '../search/cjkFold';

const MERIT_SINGLE_CHAR_MAP: Record<string, string> = {
  '陁': '陀',
  '𡰱': '尼',
  '𦙘': '胝',
  '𢙣': '恶',
  '㝵': '碍',
  '尒': '尔',
  '塲': '场',
  '摠': '总',
  '呪': '咒',
  '毘': '毗',
  '祕': '秘',
  '蔵': '藏',
};

const MERIT_SINGLE_CHAR_RE = /[陁㝵尒塲摠呪毘祕蔵]|𡰱|𦙘|𢙣/gu;

const MERIT_MULTI_PHRASE_MAP: Record<string, string> = {
  '軍茶利': '军吒利',
  '军茶利': '军吒利',
  '馬首': '马头',
  '马首': '马头',
  '觀世音': '观自在',
  '观世音': '观自在',
  '毗俱知': '毗俱胝',
  '末利支': '摩利支',
  '摩里支': '摩利支',
  '烏芻澁麼': '乌枢沙摩',
  '乌刍涩么': '乌枢沙摩',
  '烏樞瑟摩': '乌枢沙摩',
  '乌枢瑟摩': '乌枢沙摩',
  '阿吒婆𤘽': '阿吒薄俱',
  '阿吒婆拘': '阿吒薄俱',
  '頻那夜迦': '毗那夜迦',
  '频那夜迦': '毗那夜迦',
  '蘘麌哩曳': '穰麌梨',
  '常瞿利': '穰麌梨',
  '曼殊室利': '文殊师利',
};

const MERIT_MULTI_PHRASE_RE =
  /悉怛多般怛[羅罗囉啰]|悉怛多鉢怛[羅罗囉啰]|薩怛多般怛[羅罗囉啰]|萨怛多般怛[羅罗囉啰]|軍茶利|军茶利|馬首|马首|觀世音|观世音|毗俱知|末利支|摩里支|烏芻澁麼|乌刍涩么|烏樞瑟摩|乌枢瑟摩|阿吒婆𤘽|阿吒婆拘|頻那夜迦|频那夜迦|蘘麌哩曳|常瞿利|曼殊室利/gu;

export function foldBuddhistZh(raw: string): string {
  if (!raw) return '';
  let s = foldCjkVariant(raw.normalize('NFKC'));
  if (MERIT_SINGLE_CHAR_RE.test(s)) {
    MERIT_SINGLE_CHAR_RE.lastIndex = 0;
    s = s.replace(MERIT_SINGLE_CHAR_RE, (m) => MERIT_SINGLE_CHAR_MAP[m] ?? m);
  }
  if (MERIT_MULTI_PHRASE_RE.test(s)) {
    MERIT_MULTI_PHRASE_RE.lastIndex = 0;
    s = s.replace(MERIT_MULTI_PHRASE_RE, (m) => MERIT_MULTI_PHRASE_MAP[m] ?? '悉怛多钵怛啰');
  }
  return s;
}

const WRAPPER_PREFIX_RE =
  /^(?:佛说|圣|大乘|别译|重译|又|唐|宋|隋|元|明|清|西天译经三藏|三藏[^译]*译)+/;
const TRANSLATOR_SUFFIX_RE = /(?:三藏[^译]*译|奉诏译|沙门[^译]*译|法师[^译]*译)$/;
const DHARANI_GENRE_SUFFIX_RE =
  /(?:大陀罗尼经|总持陀罗尼经|陀罗尼神咒经|陀罗尼咒经|陀罗尼经|神咒心经|神咒经|真言经|念诵仪轨法|念诵仪轨|修行仪轨|成就仪轨|仪轨经|念诵法|仪轨|大陀罗尼|根本陀罗尼|随心陀罗尼|大心陀罗尼|小心陀罗尼|心陀罗尼|陀罗尼咒|陀罗尼|根本真言|随心真言|大心真言|心真言|大真言|真言王|真言|大神咒|大明咒|神咒|大心咒|心咒|大咒|明咒|咒王|咒心|咒|大明妃|明妃|大明|法要|经)$/;

/**
 * Normalizes a Chinese dhāraṇī or sūtra title into its distinctive core lexical stem
 * (e.g. `【DB1·房山石经】菩提塲莊嚴・心陁羅尼` -> `菩提场庄严`).
 */
export function normalizeMeritCoreStem(raw: string): string {
  if (!raw) return '';
  let s = raw
    .replace(/【[^】]+】/g, '')
    .replace(/^[A-Z]{1,2}\d{2,3}n[0-9A-Za-z]+\s*/g, '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/[《》「」『』〈〉·・\s\-—:：,，。；;、/]+/g, '');
  s = foldBuddhistZh(s);
  s = s.replace(TRANSLATOR_SUFFIX_RE, '');
  s = s.replace(WRAPPER_PREFIX_RE, '');
  // Peel up to 2 layered genre suffixes (e.g. "陀罗尼经" -> "", "心陀罗尼" -> "")
  for (let i = 0; i < 2; i++) {
    const next = s.replace(DHARANI_GENRE_SUFFIX_RE, '');
    if (next === s || Array.from(next).length < 2) break;
    s = next;
  }
  return s.trim();
}
