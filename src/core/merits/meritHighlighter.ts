/**
 * src/core/merits/meritHighlighter.ts
 *
 * Zero-heuristic inline merit highlighter & verified sentence aggregator (`MERIT-SPEC v2.0`).
 *
 * Strictly locates and highlights ONLY LLM-extracted, verbatim-verified `evidenceQuotes[]`
 * from `meritProfile` whose `sourceRef`, `sourceLang`, script, and paragraph kind match
 * canonical body prose of the currently displayed scripture.
 *
 * All client-side heuristic sentence fabrication and blind `0..160` char fallbacks are
 * intentionally forbidden to guarantee 0% false-positive leakage on Nidāna (`序品`),
 * imperial prefaces (`御製序`), dedication verses (`回向偈`), dhāraṇī blocks (`d`), and curses.
 */
import { normalizeLiteralSearchText } from '../search/searchEngine';
import { getCjkVariantFoldBmp } from '../search/cjkFold';
import type {
  MeritArchetype,
  MeritSourceLang,
  MeritTargetObject,
  ScriptureMeritProfile,
} from '../../services/corpus/meritsService';

export const MERIT_ARCHETYPE_LABELS: Record<MeritArchetype, string> = {
  DIRECT_ANUSAMSA: '直接功德',
  ENUMERATED_LIST: '列举利益',
  COMPARATIVE_MERIT: '校量功德',
  PROTECTION_VOW: '护法誓愿',
  CONTACT_EFFICACY: '闻佩感应',
  BODHISATTVA_VOW_BENEFIT: '本愿功德',
  PRAISE_EXCELLENCE: '殊胜赞叹',
  RARITY_EXHORTATION: '难遭劝修',
  TRANSFORMATION_SPIRITUAL: '转业证悟',
};

export const MERIT_TARGET_OBJECT_LABELS: Record<MeritTargetObject, string> = {
  SUTRA: '赞叹经典',
  DHARANI: '赞叹陀罗尼',
  BUDDHA_NAME: '称念名号',
  PRACTICE_OFFERING: '修法供养',
  RELIC_IMAGE: '舍利圣像',
  GENERAL_DHARMA: '综合法门',
};

export const MERIT_TARGET_OBJECT_SHORT_LABELS: Record<MeritTargetObject, string> = {
  SUTRA: '经典',
  DHARANI: '陀罗尼',
  BUDDHA_NAME: '名号',
  PRACTICE_OFFERING: '修法',
  RELIC_IMAGE: '圣像',
  GENERAL_DHARMA: '法门',
};

export function formatMeritArchetypeLabel(
  archetype?: MeritArchetype | string
): string | undefined {
  if (
    typeof archetype !== 'string' ||
    !archetype ||
    !Object.prototype.hasOwnProperty.call(MERIT_ARCHETYPE_LABELS, archetype)
  ) {
    return undefined;
  }
  return MERIT_ARCHETYPE_LABELS[archetype as MeritArchetype];
}

export function formatMeritTargetObjectLabel(
  targetObject?: MeritTargetObject | string,
  short = false
): string | undefined {
  if (
    typeof targetObject !== 'string' ||
    !targetObject ||
    !Object.prototype.hasOwnProperty.call(MERIT_TARGET_OBJECT_LABELS, targetObject)
  ) {
    return undefined;
  }
  return short
    ? MERIT_TARGET_OBJECT_SHORT_LABELS[targetObject as MeritTargetObject]
    : MERIT_TARGET_OBJECT_LABELS[targetObject as MeritTargetObject];
}

export interface MeritHighlightSpan {
  start: number;
  end: number;
  kind: 'verified';
  archetype?: MeritArchetype;
  archetypeLabelZh?: string;
  targetObject?: MeritTargetObject;
  targetObjectLabelZh?: string;
  targetObjectShortLabelZh?: string;
  targetNameZh?: string;
}

export interface ExtractedMeritSentence {
  id: string;
  paraIndex: number;
  start: number;
  end: number;
  text: string;
  kind: 'verified';
  sectionHeading?: string;
  archetype?: MeritArchetype;
  archetypeLabelZh?: string;
  targetObject?: MeritTargetObject;
  targetObjectLabelZh?: string;
  targetObjectShortLabelZh?: string;
  targetNameZh?: string;
  sourceRef?: string;
  sourceLang?: MeritSourceLang;
}

export interface MeritJumpTarget {
  paraIndex: number;
  start?: number;
  end?: number;
  nonce: number;
}

export interface FindMeritMatchesOptions {
  /** Active scripture/source identifier currently displayed (e.g. "T20n1153", "mahpratu.htm") */
  sourceId?: string;
  /** Active source language currently displayed (e.g. "lzh", "zh-Hant", "sa-Latn", "bo", "en") */
  sourceLang?: string;
  /** Bounded outward nearby canonical prose search radius on exact paraIndex miss (default: 8; 0 disables) */
  maxFallbackRadius?: number;
}

export interface MeritParagraphMatchResult {
  spansByPara: Map<number, MeritHighlightSpan[]>;
  orderedParaIndices: number[];
  verifiedParaIndex: number | null;
  totalSpans: number;
  matchedParagraphCount: number;
  sentences: ExtractedMeritSentence[];
}

export type NormalizedMeritLang = MeritSourceLang | 'multi';

const IGNORABLE_PUNCT_RE =
  /[\s\u3000，。、；：！？「」『』《》〈〉【】〔〕（）()[\]…—\-–·・～／"'‘’“”,.!?;:]/;

const CBETA_ID_TOKEN_RE = /(?<![A-Za-z0-9])([A-Z]{1,2}\d{2,3}n\d{4}[A-Za-z]?)(?![A-Za-z0-9])/i;

/**
 * Normalize a source reference / active source ID into a comparable canonical token.
 * E.g. `canon:T20n1153`, `canon-scripture-T20n1153`, and `T20n1153` all normalize to `t20n1153`;
 * `gretil:mahpratu`, `gretil-mahpratu-htm`, and `mahpratu.htm` all normalize to `mahpratu`.
 */
export function normalizeMeritSourceRef(raw?: string | null): string {
  if (!raw) return '';
  let s = raw.trim();
  if (!s) return '';
  if (s.includes('/')) {
    const tail = s.split('/').pop();
    if (tail) s = tail;
  }
  s = s
    .replace(/^(?:canon-scripture-|canonical-gretil-|canon:|cbeta:|gretil:|dsbc:|84000:|rkts:)/i, '')
    .replace(/^(?:gretil|cbeta)-/i, '')
    .replace(/\.(?:xml|json(?:\.gz)?|htm|html|txt|ya?ml)$/i, '')
    .replace(/-(?:htm|html|yaml|kanripo|witness)$/i, '')
    .replace(/_/g, '-')
    .trim()
    .toLowerCase();
  return s;
}

function areSourceRefsCompatible(quoteSourceRef?: string, activeSourceId?: string): boolean {
  const qNorm = normalizeMeritSourceRef(quoteSourceRef);
  const aNorm = normalizeMeritSourceRef(activeSourceId);
  if (!qNorm || !aNorm) return true;
  if (qNorm === aNorm) return true;
  const qCbeta = qNorm.match(CBETA_ID_TOKEN_RE)?.[1]?.toLowerCase();
  const aCbeta = aNorm.match(CBETA_ID_TOKEN_RE)?.[1]?.toLowerCase();
  if (qCbeta && aCbeta) {
    return qCbeta === aCbeta;
  }
  return false;
}

/**
 * Normalize language tags across CBETA / UniversalLoadedSource / Contract 1 v2.
 */
export function normalizeMeritSourceLang(raw?: string | null): NormalizedMeritLang | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (s === 'lzh' || s === 'zh' || s.startsWith('zh-')) return 'lzh';
  if (s === 'sa' || s.startsWith('sa-') || s === 'iast' || s === 'pi' || s === 'pali') {
    return 'sa-Latn';
  }
  if (s === 'bo' || s.startsWith('bo-') || s === 'tib' || s === 'tibetan') return 'bo';
  if (s === 'en' || s.startsWith('en-')) return 'en';
  if (s === 'multi') return 'multi';
  return null;
}

type DominantScript = 'han' | 'latin' | 'tibetan' | 'devanagari' | 'unknown';

function detectDominantScript(text: string): DominantScript {
  let han = 0;
  let latin = 0;
  let tibetan = 0;
  let devanagari = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (
      (cp >= 0x3400 && cp <= 0x4dbf) ||
      (cp >= 0x4e00 && cp <= 0x9fff) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0x20000 && cp <= 0x323af)
    ) {
      han++;
    } else if (
      (cp >= 0x0041 && cp <= 0x005a) ||
      (cp >= 0x0061 && cp <= 0x007a) ||
      (cp >= 0x00c0 && cp <= 0x024f) ||
      (cp >= 0x1e00 && cp <= 0x1eff)
    ) {
      latin++;
    } else if (cp >= 0x0f00 && cp <= 0x0fff) {
      tibetan++;
    } else if (cp >= 0x0900 && cp <= 0x097f) {
      devanagari++;
    }
  }
  const total = han + latin + tibetan + devanagari;
  if (total < 3) return 'unknown';
  const max = Math.max(han, latin, tibetan, devanagari);
  if (max / total < 0.5) return 'unknown';
  if (han === max) return 'han';
  if (latin === max) return 'latin';
  if (tibetan === max) return 'tibetan';
  return 'devanagari';
}

function isScriptCompatibleWithLang(script: DominantScript, lang: NormalizedMeritLang): boolean {
  if (script === 'unknown' || lang === 'multi') return true;
  switch (lang) {
    case 'lzh':
      return script === 'han';
    case 'sa-Latn':
      return script === 'latin' || script === 'devanagari';
    case 'en':
      return script === 'latin';
    case 'bo':
      return script === 'tibetan' || script === 'latin';
    default:
      return true;
  }
}

function areScriptsCompatible(a: DominantScript, b: DominantScript): boolean {
  if (a === 'unknown' || b === 'unknown') return true;
  return a === b;
}

const NUMBERED_HEADING_PREFIX_RE =
  /^(?:第[一二三四五六七八九十百千零〇0-9]+|(?!四明)[一二三四五六七八九十]+(?:明|中|科|門|门|章|條|条|者)|[甲乙丙丁戊己庚辛壬癸][一二三四五六七八九十]+|[○△◎●□■]|[〔(（]?[一二三四五六七八九十甲乙丙丁戊己庚辛壬癸0-9]+[、.．　 ]|〔[錄录]文|附[錄录]|重刊|No\.\s*\d)/;

const REAL_HEADING_SUFFIX_RE =
  /(?:品(?:第[一二三四五六七八九十百千零〇0-9]+)?|卷[上中下前後前后末]?|卷第[一二三四五六七八九十百千零〇0-9]+[前後前后末]?|一卷|(?<![譯译])[經经]|(?<!造|本)[論论]|律|儀軌|仪轨|序|序文|并序|並序|并敘|並敘|目錄|目录|廣釋|广释|分第[一二三四五六七八九十百千零〇0-9]+|會第[一二三四五六七八九十百千零〇0-9]+|会第[一二三四五六七八九十百千零〇0-9]+|之碑|碑銘|碑铭|碑文|塔銘|塔铭|行狀|行状|別傳|别传|小傳|小传|感應傳|感应传|神力傳|神力传|讚|赞|(?<![譯译]重|[譯译]偈|造)[頌颂]|(?:語|语|拾遺|拾遗|新異|新异|內典|内典|因明|碑表記|附|後|后|外|會|会|諸|诸|日|別|别|簡要|简要|系|行|自行|行業|實|实|受戒|雜|杂|質疑|质疑|奏對|奏对|傳鉢|传钵|陞座|顯應|显应|釋教|释教|記集|记集)[錄录]|(?:諸山|募緣|齋|齋忌|斋忌|忌|諱日|讳日|生日|影堂|塔院|殿|募|說法|说法|經題|经题|入都|全錄|全录|全集|會|懺|墖|塔|出處|像|藏|請|戒|講|願|捨身|語錄|寺|造)疏|(?:事|緣|缘|偈|頌|颂|讚|赞|義|义|著|偶|行|簡|简)述|(?:品|玄義|玄义|文句|定解|鈔|钞|䟽|疏|[一二三四五六七八九十百]+)科|(?:雙對|對|挽章|拾遺|五明|賢聖|羅剎|會|續|詩|诗|文|語|语|雜|杂|頌古|颂古|釋疑|释疑|記|记|結|结|要)集|(?:序|玄贊|科|淺|浅)[釋释]|(?:廣|广|勝|胜)解|雜著|杂著|摘鈔|摘钞|文鈔|文钞|外編|外编|修造|殿撰|無著)$/;

const COMMENTARY_TITLE_SUFFIX_RE =
  /(?:(?<!依(?:諸大乘)?)(?:[經经論论律]|陀羅尼|陀罗尼|儀軌|仪轨)(?:[（(][^()（）]{1,12}[)）])?(?:(?:菩薩|菩萨|比丘尼?|大乘|小乘)?戒(?:本|相表記|儀式|疏)?|比丘尼|[頌颂])?|(?:菩薩|菩萨|比丘尼?)戒(?:本|相表記|儀式|羯磨文|疏)?|羯磨文|頌古|五位頌|[《〈][^》〉]{1,20}[》〉])(?:義|义|略|廣|广|要|淺|浅|懸|悬|挾|挟|玄|科|私|集|合|纂|會|会|句|直|總|总|別|别|節|节|音|文|還源|还原|箋|笺|校|講|讲|疏|鈔|钞)?(?:[註注](?:解)?|疏(?:[鈔钞註注])?|[釋释](?:要)?|解|觧|述(?:[記记])?|纂|鈔|钞|科|[記记]|[錄录]|集)$/;

const CATALOG_DIVISION_TRANSLATION_RE =
  /(?:[經经論论律部])(?:單|单|一|合|重單|重单|重|異|异|別|别|新|古|舊|旧)+[譯译]$/;

const NON_BYLINE_TRANSLATION_SUFFIX_RE =
  /(?:單|单|一|合|重|異|异|別|别|新|古|舊|旧)[譯译]$/;

const LOST_TRANSLATOR_BYLINE_RE =
  /^(?:失[譯译]|(?:.*(?:失[譯译]|闕[譯译]|缺[譯译]|不載[譯译]人|未詳(?:撰|作|[譯译])者|拾遺|古典經)[^\n]*?(?:(?:今?[，,]?附|出|在)[^\n]{1,8}[錄录]|人名?))|(?:附|在)(?:吳魏二|東晉|西晉|後漢|北涼|梁|秦|宋|隋|唐|漢)[^\n]{0,4}[錄录]|.*代[譯译]失三藏名)$/;

const IMPERIAL_OR_OFFICIAL_BYLINE_RE =
  /(?:(?:開府儀同三司|开府仪同三司|西天[譯译][經经]三藏|內閣掌[譯译]|内阁掌[译])[^\n]*(?:[譯译]|撰|述|集|解|[釋释]|註|注)|奉[詔诏制敕勅](?:同|重)?(?:[譯译]|翻[譯译]|解[釋释]|[釋释]|註|注|撰|修|定|集|述|[編编])|[譯译][詔诏]$|親承筆授[^\n]*傳流$|筆受$|依諸大乘經集$|佐[譯译]校[釋释]$|同校$)/;

const DYNASTY_PREFIX_RE =
  /^(?:大|皇|後|后|前|東|东|西|南|北|劉|刘|蕭|萧|高|曹|姚|符|苻)?(?:唐|宋|元|明|清|民國|民国|隋|陳|陈|梁|齊|齐|周|魏|晉|晋|秦|漢|汉|吳|吴|涼|凉|天啟|天启)/;

const GEO_OR_DYNASTY_RE =
  /(?:大唐|大宋|大明|皇明|大清|大周|民國|民国|高齊|高齐|北齊|北齐|蕭齊|萧齐|北周|後周|后周|元魏|後魏|后魏|北魏|曹魏|東晉|东晋|西晉|西晋|姚秦|後秦|后秦|前秦|符秦|苻秦|北涼|北凉|西秦|後漢|后汉|東漢|东汉|劉宋|刘宋|天啟|天启|罽賓|罽宾|于闐|于阗|龜茲|龟兹|天竺|西天|摩竭提|安息|月氏|月支|康居|烏長|乌长|終南山|终南山|青龍寺|青龙寺|大興善寺|大兴善寺|五臺山|五台山|翻經院|翻经院|無錫|无锡|汝水|慈雲寺|慈云寺|雲棲|云栖)/;

const EXPLICIT_AUTHOR_ROLE_RE =
  /(?:(?<!出)三藏(?!法師[\u3400-\u9FFF]{3,}[錄录]$)|沙門|沙门|沙彌(?!尼?離戒|學?戒)|沙弥(?!尼?离戒|学?戒)|苾蒭|苾芻|苾刍|阿闍梨|阿阇梨|上座|住持|婆羅門|婆罗门|長者|长者|居士(?!部|生西)|優婆塞|优婆塞|優婆夷|优婆夷|清信士|比丘(?!尼?(?:受戒|戒(?:[本經经疏鈔钞註注相儀仪]|羯磨)|鈔|钞)|與|与)|弟子(?!品|受記|受记)|後學|后学|晚學|晚学|門人|门人|侍者|參學|参学|小師|小师|法孫|法孙|嗣法|行人|行者|道人|山人|釋子|释子|求寂|朝議大夫|朝散大夫|正議大夫|光祿大夫|平章事|開國侯|儀賓|仪宾|大廣智|大广智|翻經院|翻经院|達喇嘛|博士|帝師|帝师|雲棲|云栖|(?:寶藏|婆羅門|臣\)?|\)|[寺山院])僧|(?:^|[、，,．·\s])釋(?![迦鑑門教四分無著金剛])|(?<!開)(?:^|[、，,．·\s])(?:大|皇|後|后|前|東|东|西|南|北|劉|刘|蕭|萧|高|曹|姚|符|苻)?(?:唐|宋|元|明|清|梁|齊|齐|秦|魏|漢|汉|晉|晋)釋(?![迦鑑門教四分無著])|[山菴庵寺林溪谿江湖洲州陽城杭棲益浪紫丘安都]釋(?![迦鑑門教四分無著]))/;

const HONORIFIC_ROLE_RE =
  /(?:法師|法师|禪師|禅师|大師|大师|祖師|祖师|律師|律师|國師|国师|尊者|菩薩|菩萨|阿羅漢|阿罗汉|皇帝|帝君)/;

const STRONG_ATTRIBUTION_END_RE =
  /(?:(?:重|舊|旧|補|补|密|翻|重翻|別|别)?[譯译](?:[經经]|出|[語语]|漢|汉|[詔诏]|[長长]行|重[頌颂]|偈[頌颂]|訖|讫|纂|抄之?|并解述)?|等?造(?:本?[論论]|[頌颂])?|奉[詔诏制敕勅](?:同|重)?(?:[譯译]|翻[譯译]|解[釋释]|[釋释]|註|注|撰|修|定|集|述|[編编])|撰述|撰集|集撰|集[記记]|述[記记]|[錄录][記记]|述疏|纂述|纂[註注]|入[註注]|科[註注]|淺[註注]|箋[註注]|[註注]解|句解|直解|解[釋释]|會[釋释]|續[釋释]|會[編编]|重[編编]|[編编]訂|[編编]修|[編编]次|[編编][輯辑]|會[輯辑]|略[輯辑]|補[輯辑]|校[輯辑]|校刊|較正|校正|校閱敬刊|補像較梓|較訂|較刻|參訂|參校|重訂|重較|重集|續法集|和南訂|治定|詮次|鑒定|謄[錄录]|同[錄录]|同[註注]|同校|仝較|仝校|仝述|拔出|筆受|傳流|科會|發隱|會句并記入於經文|著并[釋释]|撰|[箋笺]|再治|讎校)$/;

const WEAK_ATTRIBUTION_END_RE =
  /(?:述|著|纂|[編编]|[輯辑]|[註注]|疏|[釋释]|解|觧|集|[錄录]|校|較|訂|鈔|科)$/;

const DIRECT_HONORIFIC_WEAK_ATTR_RE =
  /(?:法師|法师|禪師|禅师|大師|大师|祖師|祖师|律師|律师|國師|国师|尊者|菩薩|菩萨|皇帝|帝君)(?:原|略|新|立|乩|直|所)?(?:述|著|纂|[編编]|[輯辑]|[註注]|疏|[釋释]|解|觧|集|校|較|訂|鈔|科)$/;

const FRAMED_HONORIFIC_WEAK_ATTR_RE =
  /(?:法師|法师|禪師|禅师|大師|大师|祖師|祖师|律師|律师|國師|国师|尊者)[\u3400-\u9FFF]{2,4}(?:述|著|纂|[編编]|[輯辑]|[註注]|疏|[釋释]|解|觧|集|校|較|訂|鈔)$/;

const SHORT_MONK_TRANSLATOR_RE = /^[\u3400-\u9FFF]{2,8}[譯译]$/;
const SHORT_AUTHOR_BYLINE_RE =
  /^(?:基撰|釋(?!迦)[\u3400-\u9FFF]{2,6}(?:[譯译撰述造註注疏解集編编輯辑校訂订著])|[\u3400-\u9FFF]{2,5}(?:撰|述|造|校[輯辑]|箋[註注]|[註注]解|撰集))$/;

/**
 * Identify CBETA translator / author attribution lines tagged as `'h'` / `'head'`
 * (e.g. `開府儀同三司…不空奉詔譯`, `姚秦三藏法師鳩摩羅什譯長行`, `失譯`, `失譯人名今附秦錄`,
 * `摩竭提國三藏沙門法月重譯`, `慧琳撰`, `基撰`) while never filtering real chapter,
 * fascicle, stele, commentary, or scripture title headings (e.g. `序品`, `法師功德品第十九`,
 * `法師功德品科`, `第九明傳譯`, `第十四四偈述`, `…三藏和上之碑`, `開元釋教錄`, `大乘經單譯`).
 */
export function isTranslatorBylineHeading(heading: string): boolean {
  const trimmed = heading.trim();
  if (!trimmed) return false;
  const core = trimmed
    .replace(/[：:。.]+$/, '')
    .replace(/\s*[（(][^（）()]*[）)]\s*$/, '')
    .replace(/[：:。.]+$/, '')
    .trim();
  if (core.length < 2) return false;

  if (NUMBERED_HEADING_PREFIX_RE.test(core)) return false;
  if (LOST_TRANSLATOR_BYLINE_RE.test(core)) return true;
  if (REAL_HEADING_SUFFIX_RE.test(core)) return false;
  if (COMMENTARY_TITLE_SUFFIX_RE.test(core)) return false;
  if (CATALOG_DIVISION_TRANSLATION_RE.test(core)) return false;

  if (IMPERIAL_OR_OFFICIAL_BYLINE_RE.test(core)) return true;

  const hasExplicitAuthorRole = EXPLICIT_AUTHOR_ROLE_RE.test(core);
  const hasAnyRole = hasExplicitAuthorRole || HONORIFIC_ROLE_RE.test(core);
  const hasDynastyOrGeo = DYNASTY_PREFIX_RE.test(core) || GEO_OR_DYNASTY_RE.test(core);

  if (STRONG_ATTRIBUTION_END_RE.test(core) && (hasAnyRole || hasDynastyOrGeo)) {
    return true;
  }
  if (/(?:沙門|沙门)[\u3400-\u9FFF]{2,4}[說说]$/.test(core)) {
    return true;
  }
  if (WEAK_ATTRIBUTION_END_RE.test(core)) {
    if (hasExplicitAuthorRole) {
      return true;
    }
    if (
      DIRECT_HONORIFIC_WEAK_ATTR_RE.test(core) &&
      !/(?<!講)[經经論论律]|[品卷序咒呪]/.test(core)
    ) {
      return true;
    }
    if (
      /^尊者[\u3400-\u9FFF]{2,3}(?:述|著|纂|[編编]|[輯辑]|[註注]|疏|[釋释]|解|觧|集|校|較|訂|鈔)$/.test(
        core
      ) ||
      ((hasDynastyOrGeo || /[寺院菴庵]/.test(core)) && FRAMED_HONORIFIC_WEAK_ATTR_RE.test(core))
    ) {
      return true;
    }
  }
  if (/[譯译](?:出|[語语]|漢|汉|[長长]行|重[頌颂]|偈[頌颂]|抄之?)$/.test(core)) return true;

  if (NON_BYLINE_TRANSLATION_SUFFIX_RE.test(core)) return false;

  if (
    SHORT_MONK_TRANSLATOR_RE.test(core) &&
    !/[經经論论律品卷序咒呪門门分會会章節节傳传]/.test(core)
  ) {
    return true;
  }
  if (
    SHORT_AUTHOR_BYLINE_RE.test(core) &&
    core !== '公孫述' &&
    !/[經经論论律品卷序咒呪門门分會会章節节義义略廣广總总別别正重自御寄示題贈]/.test(core)
  ) {
    return true;
  }

  return false;
}

const CBETA_INLINE_EDITORIAL_GLOSS_RE =
  /[（(](?:[一二三四五六七八九十百]+|(?:二|三|四)合(?:[去上入平]?引?)?|引|去|上|入|平|去引|上引|入引|平引|長|重|輕|鼻音|反|切|反切|音[^()（）]{1,2}|音[^()（）]{1,3}[反切])[)）]/g;

function sliceCodePoints(text: string, start: number, end?: number): string {
  const len = text.length;
  if (len === 0) return '';
  // Fast BMP check: if no surrogates exist, UTF-16 indices equal codepoint indices!
  let hasSurrogate = false;
  for (let i = 0; i < len; i++) {
    const cu = text.charCodeAt(i);
    if (cu >= 0xd800 && cu <= 0xdfff) {
      hasSurrogate = true;
      break;
    }
  }
  if (!hasSurrogate) {
    return text.slice(start, end);
  }
  const cpLen = codePointLength(text);
  const s = start < 0 ? Math.max(0, cpLen + start) : Math.min(cpLen, start);
  const e =
    end === undefined
      ? cpLen
      : end < 0
        ? Math.max(0, cpLen + end)
        : Math.min(cpLen, end);
  if (e <= s) return '';
  let cpIdx = 0;
  let uStart = 0;
  let uEnd = len;
  for (let i = 0; i < len; ) {
    if (cpIdx === s) uStart = i;
    if (cpIdx === e) {
      uEnd = i;
      break;
    }
    const cu = text.charCodeAt(i);
    i += cu >= 0xd800 && cu <= 0xdbff && i + 1 < len ? 2 : 1;
    cpIdx++;
  }
  return text.slice(uStart, uEnd);
}

function codePointLength(text: string): number {
  const len = text.length;
  let count = 0;
  for (let i = 0; i < len; i++) {
    const cu = text.charCodeAt(i);
    if (cu >= 0xd800 && cu <= 0xdbff && i + 1 < len) {
      const lo = text.charCodeAt(i + 1);
      if (lo >= 0xdc00 && lo <= 0xdfff) i++;
    }
    count++;
  }
  return count;
}

interface NormalizedIndexMap {
  norm: string;
  toRawStart: number[];
  toRawEnd: number[];
}

// Fast ASCII 0..127 single-char merit fold table (0 = ignorable punct/space, else output ASCII code)
let meritAsciiTable: Uint8Array | null = null;
const meritRareBmpCharCache = new Map<number, string>();

function getMeritAsciiTable(): Uint8Array {
  if (meritAsciiTable) return meritAsciiTable;
  const tbl = new Uint8Array(128);
  for (let c = 0; c < 128; c++) {
    const ch = String.fromCharCode(c);
    if (IGNORABLE_PUNCT_RE.test(ch)) {
      tbl[c] = 0;
    } else {
      const f = normalizeLiteralSearchText(ch).replace(/\s+/g, '');
      tbl[c] = f.length === 1 ? f.charCodeAt(0) : 0;
    }
  }
  meritAsciiTable = tbl;
  return tbl;
}

function foldRareBmpChar(cp: number): string {
  const hit = meritRareBmpCharCache.get(cp);
  if (hit !== undefined) return hit;
  const ch = String.fromCharCode(cp);
  const folded = IGNORABLE_PUNCT_RE.test(ch) ? '' : normalizeLiteralSearchText(ch).replace(/\s+/g, '');
  if (meritRareBmpCharCache.size < 8192) {
    meritRareBmpCharCache.set(cp, folded);
  }
  return folded;
}

const MERIT_EMIT_CHUNK = 4096;
const MERIT_EMIT_ARR = new Array<number>(MERIT_EMIT_CHUNK);

function emitMeritCodes(codes: number[]): string {
  const len = codes.length;
  if (len === 0) return '';
  if (len <= MERIT_EMIT_CHUNK) {
    return String.fromCharCode.apply(null, codes);
  }
  let out = '';
  for (let start = 0; start < len; start += MERIT_EMIT_CHUNK) {
    const end = start + MERIT_EMIT_CHUNK < len ? start + MERIT_EMIT_CHUNK : len;
    const sz = end - start;
    for (let j = 0; j < sz; j++) MERIT_EMIT_ARR[j] = codes[start + j];
    MERIT_EMIT_ARR.length = sz;
    out += String.fromCharCode.apply(null, MERIT_EMIT_ARR);
  }
  MERIT_EMIT_ARR.length = MERIT_EMIT_CHUNK;
  return out;
}

/**
 * Build a normalized character stream together with per-UTF-16-code-unit start/end maps
 * back into `rawText`, so Traditional/Simplified variants, punctuation, AND astral
 * UTF-16 surrogate pairs (e.g. CJK Extension B) map to exact, unbroken slices.
 */
function buildNormalizedIndexMap(
  rawText: string,
  options?: { stripInlineGloss?: boolean }
): NormalizedIndexMap {
  let skipRanges: Array<[number, number]> | null = null;
  if (options?.stripInlineGloss && /[（(]/.test(rawText)) {
    CBETA_INLINE_EDITORIAL_GLOSS_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = CBETA_INLINE_EDITORIAL_GLOSS_RE.exec(rawText)) !== null) {
      if (!skipRanges) skipRanges = [];
      skipRanges.push([m.index, m.index + m[0].length]);
    }
  }

  const variantBmp = getCjkVariantFoldBmp();
  const asciiTbl = getMeritAsciiTable();
  const codes: number[] = [];
  const toRawStart: number[] = [];
  const toRawEnd: number[] = [];
  let rangeIdx = 0;
  const rawLen = rawText.length;

  for (let i = 0; i < rawLen; ) {
    if (skipRanges) {
      while (rangeIdx < skipRanges.length && skipRanges[rangeIdx][1] <= i) {
        rangeIdx++;
      }
      if (
        rangeIdx < skipRanges.length &&
        i >= skipRanges[rangeIdx][0] &&
        i < skipRanges[rangeIdx][1]
      ) {
        i = skipRanges[rangeIdx][1];
        continue;
      }
    }

    const cu = rawText.charCodeAt(i);
    // Fast path 1: BMP CJK Unified Ideographs (95%+ of CBETA prose — never ignorable punct/space)
    if (cu >= 0x3400 && cu <= 0x9fff) {
      const mapped = variantBmp[cu];
      codes.push(mapped || cu);
      toRawStart.push(i);
      toRawEnd.push(i + 1);
      i++;
      continue;
    }

    // Fast path 2: ASCII 0..127
    if (cu < 128) {
      const mapped = asciiTbl[cu];
      if (mapped !== 0) {
        codes.push(mapped);
        toRawStart.push(i);
        toRawEnd.push(i + 1);
      }
      i++;
      continue;
    }

    // Fast path 3: Surrogate pairs (astral CJK Ext-B..I / Siddhaṃ)
    if (cu >= 0xd800 && cu <= 0xdbff && i + 1 < rawLen) {
      const ch = rawText.slice(i, i + 2);
      if (!IGNORABLE_PUNCT_RE.test(ch)) {
        const folded = normalizeLiteralSearchText(ch).replace(/\s+/g, '');
        for (let k = 0; k < folded.length; k++) {
          codes.push(folded.charCodeAt(k));
          toRawStart.push(i);
          toRawEnd.push(i + 2);
        }
      }
      i += 2;
      continue;
    }

    // Fast path 4: Other BMP chars (CJK punct 3000..303F, fullwidth, IAST diacritics) via memo cache
    const folded = foldRareBmpChar(cu);
    for (let k = 0; k < folded.length; k++) {
      codes.push(folded.charCodeAt(k));
      toRawStart.push(i);
      toRawEnd.push(i + 1);
    }
    i++;
  }

  return { norm: emitMeritCodes(codes), toRawStart, toRawEnd };
}

function locateQuoteSpanInNormalizedMap(
  rawText: string,
  quote: string,
  qMap: { norm: string; toRawStart: number[]; toRawEnd: number[] },
  qCpLen: number,
  tMap: { norm: string; toRawStart: number[]; toRawEnd: number[] }
): [number, number] | null {
  if (codePointLength(tMap.norm) < 6) return null;

  let hitIdx = tMap.norm.indexOf(qMap.norm);
  let matchLen = qMap.norm.length;

  // Bounded head+tail anchor match (supports internal `……` / `...` ellipses; requires BOTH head AND tail)
  const hasEllipsis = /[…⋯]|\.{3,}/.test(quote);
  if (hitIdx < 0 && (qCpLen >= 16 || (hasEllipsis && qCpLen >= 10))) {
    let usedEllipsisParts = false;
    let hasInternalEllipsis = false;
    let firstSeg = '';
    let middleSegs: string[] = [];
    let headNeedle = '';
    let tailNeedle = '';
    let minAnchorCp = 6;

    if (hasEllipsis) {
      const parts = quote
        .split(/[…⋯]+|\.{3,}/)
        .map((seg) => buildNormalizedIndexMap(seg).norm)
        .filter((seg) => seg.length > 0);
      if (parts.length >= 2) {
        hasInternalEllipsis = true;
        const first = parts[0];
        const last = parts[parts.length - 1];
        const firstCp = codePointLength(first);
        const lastCp = codePointLength(last);
        if (firstCp >= 4 && lastCp >= 4 && firstCp + lastCp >= 10) {
          usedEllipsisParts = true;
          firstSeg = first;
          middleSegs = parts.slice(1, -1);
          headNeedle = sliceCodePoints(first, 0, 18);
          tailNeedle = sliceCodePoints(last, -12);
          minAnchorCp = 4;
        }
      }
    }

    if ((!headNeedle || !tailNeedle) && !hasInternalEllipsis && qCpLen >= 16) {
      const qChars = Array.from(qMap.norm);
      const half = Math.floor(qChars.length / 2);
      const headCp = Math.min(18, half);
      const tailCp = Math.min(12, half);
      if (headCp >= 6 && tailCp >= 6) {
        headNeedle = qChars.slice(0, headCp).join('');
        tailNeedle = qChars.slice(-tailCp).join('');
        minAnchorCp = 6;
      }
    }

    const maxSlack = usedEllipsisParts ? 450 : 32;
    if (
      codePointLength(headNeedle) >= minAnchorCp &&
      codePointLength(tailNeedle) >= minAnchorCp
    ) {
      let bestHit = -1;
      let bestLen = Infinity;
      let searchFrom = 0;

      while (searchFrom < tMap.norm.length) {
        const headHit = tMap.norm.indexOf(headNeedle, searchFrom);
        if (headHit < 0) break;

        let cursor =
          firstSeg && tMap.norm.startsWith(firstSeg, headHit)
            ? headHit + firstSeg.length
            : headHit + headNeedle.length;

        let middleOk = true;
        for (const mid of middleSegs) {
          const midHit = tMap.norm.indexOf(mid, cursor);
          if (midHit >= 0) {
            cursor = midHit + mid.length;
            continue;
          }
          if (codePointLength(mid) > 18) {
            const midHead = sliceCodePoints(mid, 0, 12);
            const midTail = sliceCodePoints(mid, -12);
            const mh = tMap.norm.indexOf(midHead, cursor);
            if (mh >= 0) {
              const mt = tMap.norm.indexOf(midTail, mh + midHead.length);
              if (mt >= mh + midHead.length && mt + midTail.length - mh <= mid.length + 32) {
                cursor = mt + midTail.length;
                continue;
              }
            }
          }
          middleOk = false;
          break;
        }

        if (middleOk) {
          const tailHit = tMap.norm.indexOf(tailNeedle, cursor);
          if (tailHit >= cursor) {
            const candidateLen = tailHit + tailNeedle.length - headHit;
            if (candidateLen <= qMap.norm.length + maxSlack && candidateLen < bestLen) {
              bestHit = headHit;
              bestLen = candidateLen;
              if (bestLen === qMap.norm.length) break;
            }
          }
        }
        searchFrom = headHit + 1;
      }

      if (bestHit >= 0) {
        hitIdx = bestHit;
        matchLen = bestLen;
      }
    }
  }

  if (hitIdx < 0) return null;
  const rawStart = tMap.toRawStart[hitIdx];
  const lastNormIdx = Math.min(tMap.toRawEnd.length - 1, hitIdx + matchLen - 1);
  let rawEnd = tMap.toRawEnd[lastNormIdx];
  if (rawEnd < rawText.length && /[。！？；」』]/.test(rawText[rawEnd])) {
    rawEnd += 1;
  }
  return rawEnd > rawStart ? [rawStart, rawEnd] : null;
}

/**
 * Locate a verbatim quote inside `rawText` tolerating Trad/Simp & punctuation variance.
 * Requires either an exact normalized substring match OR (when `norm` is long enough)
 * BOTH a matching head anchor AND a matching tail anchor (plus ordered middle anchors
 * for multi-ellipsis quotes) within a bounded span. If the primary pass misses and
 * `rawText` contains short CBETA inline pronunciation/numbering annotations (e.g. `(二合)`, `(一)`),
 * runs a secondary verbatim pass skipping only those inline glosses while preserving exact raw indices.
 * Never accepts a head-only prefix match when the tail does not match.
 */
export function locateQuoteSpanInText(
  rawText: string,
  quote: string
): [number, number] | null {
  if (!rawText || !quote) return null;
  const qMap = buildNormalizedIndexMap(quote);
  const qCpLen = codePointLength(qMap.norm);
  if (qCpLen < 6) return null;

  const primaryMap = buildNormalizedIndexMap(rawText);
  const primaryHit = locateQuoteSpanInNormalizedMap(rawText, quote, qMap, qCpLen, primaryMap);
  if (primaryHit) return primaryHit;

  if (/[（(]/.test(rawText)) {
    CBETA_INLINE_EDITORIAL_GLOSS_RE.lastIndex = 0;
    if (CBETA_INLINE_EDITORIAL_GLOSS_RE.test(rawText)) {
      const glossFreeMap = buildNormalizedIndexMap(rawText, { stripInlineGloss: true });
      if (glossFreeMap.norm.length !== primaryMap.norm.length) {
        return locateQuoteSpanInNormalizedMap(rawText, quote, qMap, qCpLen, glossFreeMap);
      }
    }
  }

  return null;
}

function isCanonicalProseKind(kind?: string): boolean {
  if (!kind) return true;
  const k = kind.toLowerCase();
  return k !== 'h' && k !== 'head' && k !== 'd' && k !== 'dharani';
}

function mergeOverlappingSpans(spans: MeritHighlightSpan[]): MeritHighlightSpan[] {
  if (spans.length <= 1) return spans;
  const sorted = [...spans].sort((a, b) => a.start - b.start || b.end - a.end);
  const out: MeritHighlightSpan[] = [];
  for (const sp of sorted) {
    const prev = out[out.length - 1];
    if (!prev || sp.start >= prev.end) {
      out.push({ ...sp });
    } else {
      prev.end = Math.max(prev.end, sp.end);
      if (!prev.archetype && sp.archetype) {
        prev.archetype = sp.archetype;
        prev.archetypeLabelZh = sp.archetypeLabelZh;
      }
      if (!prev.targetObject && sp.targetObject) {
        prev.targetObject = sp.targetObject;
        prev.targetObjectLabelZh = sp.targetObjectLabelZh;
        prev.targetObjectShortLabelZh = sp.targetObjectShortLabelZh;
        prev.targetNameZh = sp.targetNameZh;
      }
    }
  }
  return out;
}

/**
 * Compute all strictly verified inline merit highlight spans & ordered sentence records
 * across an ordered list of paragraphs. Zero client-side heuristics, zero blind `0..160` fallback.
 */
export function findMeritMatchesInParagraphs(
  paragraphs: ReadonlyArray<{ text: string; kind?: string }>,
  meritProfile: ScriptureMeritProfile | null | undefined,
  options?: FindMeritMatchesOptions
): MeritParagraphMatchResult {
  const spansByPara = new Map<number, MeritHighlightSpan[]>();

  if (
    !meritProfile?.hasMerits ||
    paragraphs.length === 0 ||
    !Array.isArray(meritProfile.evidenceQuotes) ||
    meritProfile.evidenceQuotes.length === 0
  ) {
    return {
      spansByPara,
      orderedParaIndices: [],
      verifiedParaIndex: null,
      totalSpans: 0,
      matchedParagraphCount: 0,
      sentences: [],
    };
  }

  // Track nearest preceding valid (non-byline) section heading for each paragraph
  const headingForPara: Array<string | undefined> = new Array(paragraphs.length);
  let currentHeading: string | undefined;
  for (let i = 0; i < paragraphs.length; i++) {
    const p = paragraphs[i];
    const kindLower = (p.kind || '').toLowerCase();
    if (kindLower === 'head' || kindLower === 'h') {
      const h = p.text.trim();
      if (h && !isTranslatorBylineHeading(h)) {
        currentHeading = h;
      }
    }
    headingForPara[i] = currentHeading;
  }

  const activeSourceId = options?.sourceId;
  const activeLang = normalizeMeritSourceLang(options?.sourceLang);
  const rawRadius = options?.maxFallbackRadius;
  const maxFallbackRadius =
    typeof rawRadius === 'number' && Number.isFinite(rawRadius)
      ? Math.max(0, Math.floor(rawRadius))
      : 8;

  interface MatchedCandidate {
    paraIndex: number;
    start: number;
    end: number;
    text: string;
    archetype?: MeritArchetype;
    archetypeLabelZh?: string;
    targetObject?: MeritTargetObject;
    targetObjectLabelZh?: string;
    targetObjectShortLabelZh?: string;
    targetNameZh?: string;
    sectionHeading?: string;
    sourceRef?: string;
    sourceLang?: MeritSourceLang;
  }

  const candidates: MatchedCandidate[] = [];

  // Per-call caches eliminate O(Q * (2R+1)) redundant paragraph normalizations & script detections!
  const paraScriptCache = new Map<number, DominantScript>();
  const paraPrimaryMapCache = new Map<number, NormalizedIndexMap>();
  const paraGlossFreeMapCache = new Map<number, NormalizedIndexMap | null>();

  const getParaScript = (idx: number, text: string): DominantScript => {
    let sc = paraScriptCache.get(idx);
    if (sc === undefined) {
      sc = detectDominantScript(text);
      paraScriptCache.set(idx, sc);
    }
    return sc;
  };

  const getParaPrimaryMap = (idx: number, text: string): NormalizedIndexMap => {
    let mp = paraPrimaryMapCache.get(idx);
    if (!mp) {
      mp = buildNormalizedIndexMap(text);
      paraPrimaryMapCache.set(idx, mp);
    }
    return mp;
  };

  const getParaGlossFreeMap = (idx: number, text: string, primaryLen: number): NormalizedIndexMap | null => {
    if (paraGlossFreeMapCache.has(idx)) return paraGlossFreeMapCache.get(idx)!;
    let res: NormalizedIndexMap | null = null;
    if (/[（(]/.test(text)) {
      CBETA_INLINE_EDITORIAL_GLOSS_RE.lastIndex = 0;
      if (CBETA_INLINE_EDITORIAL_GLOSS_RE.test(text)) {
        const gf = buildNormalizedIndexMap(text, { stripInlineGloss: true });
        if (gf.norm.length !== primaryLen) res = gf;
      }
    }
    paraGlossFreeMapCache.set(idx, res);
    return res;
  };

  for (const ev of meritProfile.evidenceQuotes) {
    // Stage 2: strict quote eligibility (verified === true, non-negative integer paraIndex, non-empty quote)
    if (!ev || ev.verified !== true) continue;
    if (
      typeof ev.paraIndex !== 'number' ||
      !Number.isInteger(ev.paraIndex) ||
      ev.paraIndex < 0
    ) {
      continue;
    }
    if (typeof ev.quote !== 'string' || ev.quote.trim().length < 6) continue;

    // Stage 3: sourceRef compatibility
    if (!areSourceRefsCompatible(ev.sourceRef, activeSourceId)) continue;

    // Stage 4: sourceLang + dominant-script defense-in-depth
    const evLang = normalizeMeritSourceLang(ev.sourceLang);
    if (
      evLang &&
      activeLang &&
      evLang !== 'multi' &&
      activeLang !== 'multi' &&
      evLang !== activeLang
    ) {
      continue;
    }
    const quoteScript = detectDominantScript(ev.quote);
    if (evLang && !isScriptCompatibleWithLang(quoteScript, evLang)) continue;
    if (activeLang && !isScriptCompatibleWithLang(quoteScript, activeLang)) continue;

    // Pre-build quote NormalizedIndexMap ONCE instead of up to 17 times across fallback paragraphs!
    const qMap = buildNormalizedIndexMap(ev.quote);
    const qCpLen = codePointLength(qMap.norm);
    if (qCpLen < 6) continue;

    // Stage 5: canonical prose exact paraIndex match -> bounded nearby prose fallback -> else SKIP
    const tryMatchAt = (idx: number): [number, number] | null => {
      if (idx < 0 || idx >= paragraphs.length) return null;
      const p = paragraphs[idx];
      if (!p || !p.text || !isCanonicalProseKind(p.kind)) return null;
      const paraScript = getParaScript(idx, p.text);
      if (!areScriptsCompatible(quoteScript, paraScript)) return null;
      const primaryMap = getParaPrimaryMap(idx, p.text);
      const primaryHit = locateQuoteSpanInNormalizedMap(p.text, ev.quote, qMap, qCpLen, primaryMap);
      if (primaryHit) return primaryHit;
      const glossFreeMap = getParaGlossFreeMap(idx, p.text, primaryMap.norm.length);
      if (glossFreeMap) {
        return locateQuoteSpanInNormalizedMap(p.text, ev.quote, qMap, qCpLen, glossFreeMap);
      }
      return null;
    };

    let matchedIdx: number | null = null;
    let matchedSpan: [number, number] | null = tryMatchAt(ev.paraIndex);
    if (matchedSpan) {
      matchedIdx = ev.paraIndex;
    } else if (maxFallbackRadius > 0) {
      for (let d = 1; d <= maxFallbackRadius; d++) {
        const before = ev.paraIndex - d;
        const beforeSpan = tryMatchAt(before);
        if (beforeSpan) {
          matchedIdx = before;
          matchedSpan = beforeSpan;
          break;
        }
        const after = ev.paraIndex + d;
        const afterSpan = tryMatchAt(after);
        if (afterSpan) {
          matchedIdx = after;
          matchedSpan = afterSpan;
          break;
        }
      }
    }

    if (matchedIdx === null || !matchedSpan) {
      continue;
    }

    // Stage 6: clean sectionHeading & candidate assembly
    const snippet = paragraphs[matchedIdx].text.slice(matchedSpan[0], matchedSpan[1]).trim();
    if (snippet.length < 6) continue;

    const rawEvHeading = typeof ev.sectionHeading === 'string' ? ev.sectionHeading.trim() : '';
    const resolvedHeading =
      rawEvHeading && !isTranslatorBylineHeading(rawEvHeading)
        ? rawEvHeading
        : headingForPara[matchedIdx];
    const archetypeLabelZh = formatMeritArchetypeLabel(ev.archetype);
    const targetObjectLabelZh = formatMeritTargetObjectLabel(ev.targetObject, false);
    const targetObjectShortLabelZh = formatMeritTargetObjectLabel(ev.targetObject, true);
    const targetNameZh =
      typeof ev.targetNameZh === 'string' && ev.targetNameZh.trim()
        ? ev.targetNameZh.trim()
        : undefined;

    candidates.push({
      paraIndex: matchedIdx,
      start: matchedSpan[0],
      end: matchedSpan[1],
      text: snippet,
      archetype: archetypeLabelZh ? ev.archetype : undefined,
      archetypeLabelZh,
      targetObject: targetObjectLabelZh ? ev.targetObject : undefined,
      targetObjectLabelZh,
      targetObjectShortLabelZh,
      targetNameZh,
      sectionHeading: resolvedHeading,
      sourceRef: ev.sourceRef,
      sourceLang: ev.sourceLang,
    });
  }

  // Deterministic ascending sort: (paraIndex ASC, start ASC, span length DESC)
  candidates.sort(
    (a, b) =>
      a.paraIndex - b.paraIndex ||
      a.start - b.start ||
      (b.end - b.start) - (a.end - a.start)
  );

  // Deduplicate exact/contained spans & normalized duplicates within the same paragraph
  const sentences: ExtractedMeritSentence[] = [];
  const rawSpansByPara = new Map<number, MeritHighlightSpan[]>();
  const keptByPara = new Map<number, Array<{ start: number; end: number }>>();
  const seenParaNorm = new Set<string>();

  for (const cand of candidates) {
    const existingRanges = keptByPara.get(cand.paraIndex) || [];
    const isCovered = existingRanges.some(
      (r) => cand.start >= r.start && cand.end <= r.end
    );
    if (isCovered) continue;

    const normKey = `${cand.paraIndex}:${normalizeLiteralSearchText(cand.text).slice(0, 80)}`;
    if (seenParaNorm.has(normKey)) continue;
    seenParaNorm.add(normKey);

    existingRanges.push({ start: cand.start, end: cand.end });
    keptByPara.set(cand.paraIndex, existingRanges);

    const spanList = rawSpansByPara.get(cand.paraIndex) || [];
    spanList.push({
      start: cand.start,
      end: cand.end,
      kind: 'verified',
      ...(cand.archetype ? { archetype: cand.archetype } : {}),
      ...(cand.archetypeLabelZh ? { archetypeLabelZh: cand.archetypeLabelZh } : {}),
      ...(cand.targetObject ? { targetObject: cand.targetObject } : {}),
      ...(cand.targetObjectLabelZh ? { targetObjectLabelZh: cand.targetObjectLabelZh } : {}),
      ...(cand.targetObjectShortLabelZh ? { targetObjectShortLabelZh: cand.targetObjectShortLabelZh } : {}),
      ...(cand.targetNameZh ? { targetNameZh: cand.targetNameZh } : {}),
    });
    rawSpansByPara.set(cand.paraIndex, spanList);

    sentences.push({
      id: `merit-s-${cand.paraIndex}-${cand.start}`,
      paraIndex: cand.paraIndex,
      start: cand.start,
      end: cand.end,
      text: cand.text,
      kind: 'verified',
      ...(cand.sectionHeading ? { sectionHeading: cand.sectionHeading } : {}),
      ...(cand.archetype ? { archetype: cand.archetype } : {}),
      ...(cand.archetypeLabelZh ? { archetypeLabelZh: cand.archetypeLabelZh } : {}),
      ...(cand.targetObject ? { targetObject: cand.targetObject } : {}),
      ...(cand.targetObjectLabelZh ? { targetObjectLabelZh: cand.targetObjectLabelZh } : {}),
      ...(cand.targetObjectShortLabelZh ? { targetObjectShortLabelZh: cand.targetObjectShortLabelZh } : {}),
      ...(cand.targetNameZh ? { targetNameZh: cand.targetNameZh } : {}),
      ...(cand.sourceRef ? { sourceRef: cand.sourceRef } : {}),
      ...(cand.sourceLang ? { sourceLang: cand.sourceLang } : {}),
    });
  }

  const orderedParaIndices = [...rawSpansByPara.keys()].sort((a, b) => a - b);
  let totalSpans = 0;
  for (const idx of orderedParaIndices) {
    const merged = mergeOverlappingSpans(rawSpansByPara.get(idx)!);
    spansByPara.set(idx, merged);
    totalSpans += merged.length;
  }

  const verifiedParaIndex = orderedParaIndices.length > 0 ? orderedParaIndices[0] : null;

  return {
    spansByPara,
    orderedParaIndices,
    verifiedParaIndex,
    totalSpans,
    matchedParagraphCount: orderedParaIndices.length,
    sentences,
  };
}
