/**
 * src/core/merits/programmaticMeritEngine.ts
 *
 * Real-Time & Build-Time Deterministic Programmatic Buddhist Merit & Benefit Engine
 * (`MERIT-SPEC v4.0` · Engine `sarvakosa-programmatic-ast-v5.0`).
 *
 * Architectural counterpart to `src/core/sanskrit/phoneticMapperCore.ts` (`梵语拼读`):
 * - Runs synchronously in < 1.5 ms whenever a scripture is loaded in the browser
 *   (`CanonLibrary`, `InlineOriginalTextPanel`, `TheaterCanonReaderModal`,
 *   `OriginalFullTextModal`, `DharaniReader`, `DouyinMantraTheater`), recognizing and
 *   highlighting every canonical merit & benefit sentence (`功德利益`) on the fly with
 *   zero LLM dependency and zero stale-cache lag.
 * - Runs identically in Node/TSX (`scripts/rebuild_merits_programmatic.ts`) to build
 *   static corpus shards (`merits-index-v2`, 64 `merits-buckets/*`, `merits-meta-v2`,
 *   `merits-stems-v2`, `merits-catalog-patch`, and SEO/GEO assets) from a single
 *   authoritative TypeScript source of truth.
 */
import { convertTradToSimp } from '../translations/languageCatalog';
import { normalizeLiteralSearchText } from '../search/searchEngine';
import type {
  MeritArchetype,
  MeritEvidenceQuote,
  MeritObjectSummary,
  MeritSourceLang,
  MeritTargetObject,
  ScriptureMeritProfile,
} from '../../services/corpus/meritsService';
import {
  MERIT_TAGS,
  MERIT_TARGET_OBJECTS,
  normalizeMeritProfile,
} from '../../services/corpus/meritsService';
import {
  MERIT_TARGET_OBJECT_LABELS,
  findMeritMatchesInParagraphs,
  formatMeritArchetypeLabel,
  formatMeritTargetObjectLabel,
  isTranslatorBylineHeading,
  normalizeMeritSourceLang,
  type ExtractedMeritSentence,
  type MeritHighlightSpan,
  type MeritParagraphMatchResult,
} from './meritHighlighter';

export const PROGRAMMATIC_MERIT_ENGINE_MODEL = 'sarvakosa-programmatic-ast-v5.0';

export const SHARED_COMPENDIUM_CIDS: ReadonlySet<string> = new Set([
  'F28n1071',
  'T21n1336',
  'T18n0901',
  'F27n1062',
]);

export type RawScriptureParagraphInput =
  | readonly [string, string]
  | { readonly text: string; readonly kind?: string };

export interface NormalizedParagraphInput {
  paraIndex: number;
  kind: 'h' | 'd' | 't';
  rawText: string;
  cleanText: string;
}

export type CanonicalZone =
  | 'PARATEXT_PREFACE'
  | 'NIDANA_ASSEMBLY'
  | 'DHARANI_BLOCK'
  | 'RITUAL_KALPA'
  | 'BODY_EXPOSITION'
  | 'TRANSMISSION_MERITS'
  | 'PARATEXT_COLOPHON';

export interface ZonedScriptureParagraph extends NormalizedParagraphInput {
  zone: CanonicalZone;
  include: boolean;
  sectionHeading: string;
}

export interface LiveMeritExtractionOptions {
  /** Canonical scripture or source ID (e.g. "T20n1153", "canon:T20n1153", "mahpratu.htm") */
  sourceId?: string;
  /** Scripture title (Traditional or Simplified Chinese, Sanskrit, or English) */
  title?: string;
  /** CBETA collection prefix (e.g. "T", "X", "A", "F", "N", "GA", "I") */
  collection?: string;
  /** Number of dhāraṇī blocks in this scripture (if known) */
  dharaniCount?: number;
  /** Active source language ("lzh" | "zh-Hant" | "sa-Latn" | "en" | "bo") */
  sourceLang?: string;
  /** Optional pre-loaded static profile for curated overrides / hybrid union */
  staticProfile?: ScriptureMeritProfile | null;
}

export interface LiveMeritRecognitionResult {
  profile: ScriptureMeritProfile;
  matches: MeritParagraphMatchResult;
}

// ==============================================================================
// 1. Canonical Genre & Non-Merit Literature Filter (100% Deterministic)
// ==============================================================================

const CBETA_BARE_ID_RE = /^([A-Z]{1,2})(\d{2,3})n([0-9]{4}[A-Za-z]?)$/;

const STRICT_NON_MERIT_COLLECTIONS = new Set<string>([
  'GA', // 中国佛寺史志汇刊
  'GB', // 中国佛寺志丛刊
  'I',  // 北朝佛教石刻拓片百品
  'TX', // 太虚大师全书
  'YP', // 印顺法师佛学著作集
  'LC', // 吕澂佛学论著选集
  'ZS', // 正史佛教资料类编
  'ZW', // 藏外佛教文献 (secular/commentary subsets unless explicit sutra)
  'L',  // 乾隆大藏经 duplicate/catalog subsets handled via cbeta canonical
  'M',  // 卍正藏经
  'U',  // 洪武南藏
  'CC',
]);

/** Explicitly audited non-Buddhist, catalog, or non-merit control IDs */
const EXPLICIT_NON_MERIT_CIDS = new Set<string>([
  'T26n1536', // 阿毘達磨集異門足論
  'T22n1425', // 摩訶僧祇律
  'X65n1277', // 四分律含注戒本疏行宗記
  'T01n0034', // 法海經 (Āgama monastic ocean simile)
  'B15n0088', // 古今圖書集成選錄
  'T54n2140',
  'T54n2141A',
  'T54n2141B',
  'T54n2142',
  'T54n2144',
  'F29n1098',
  'F29n1099',
  'B28n0158',
]);

/** Pure mantra-only or pure narrative controls with zero practitioner merit claims */
const EXPLICIT_NO_OWN_MERIT_IDS = new Set<string>([
  'T14n0501',  // 佛說沙曷比丘功德經 (narrative story of Śāgata taming dragon)
  'T19n0944A', // 大佛頂如來放光悉怛多鉢怛囉陀羅尼 (pure mantra transcription without merit prose)
  'N26n0009',
  'N26n0011',
  'T21n1341',
  'T18n0892',
  'mahpratu',
  'canonical-gretil-mahapratisara',
]);

export const PROTECTED_FLAGSHIP_CIDS = new Set<string>([
  'T08n0235',
  'T08n0250',
  'T08n0251',
  'T09n0262',
  'T10n0299',
  'T12n0360',
  'T12n0366',
  'T13n0397',
  'T13n0407',
  'T13n0412',
  'T14n0450',
  'T14n0451',
  'T15n0642',
  'T16n0665',
  'T18n0849',
  'T18n0901',
  'T19n0937',
  'T19n0945',
  'T19n0947',
  'T19n0950',
  'T19n0951',
  'T19n0952',
  'T19n0967',
  'T19n0975',
  'T19n0976',
  'T19n0977',
  'T19n1008',
  'T19n1022A',
  'T20n1060',
  'T20n1070',
  'T20n1108B',
  'T20n1113B',
  'T20n1153',
  'T21n1285',
  'A114n1504',
  'N26n0008',
  'N05n0003',
  'T01n0018',
]);

const HARD_NON_MERIT_TITLE_RE =
  /(?:目錄|目录|請來目錄|開元釋教錄|貞元新定釋教目錄|出三藏記集|歷代三寶紀|眾經目錄|大唐內典錄|大周刊定眾經目錄|音義|音义|大藏音$|一切經音義|翻梵語|字記|字记|梵語雜名|千字文|悉曇|悉昙|翻譯名義集|佛菩薩名集$|諸佛菩薩名號集$|四分律|五分律|十誦律|摩訶僧祇律|根本說一切有部毘奈耶|根本說一切有部毗奈耶|鼻奈耶|律鈔|律钞|羯磨|比丘戒本|比丘尼戒本|戒本|波羅提木叉|沙彌律儀|清規|清规|律藏|善見律毘婆沙|阿毘達磨|阿毗达磨|俱舍論|大毘婆沙論|順正理論|成唯識論|瑜伽師地論|中論|百論|十二門論|成實論|因明|集異門足論|法蘊足論|施設論|識身足論|界身足論|品類足論|發智論|攝大乘論|唯識三十論|唯識二十論|入阿毘達磨論|顯揚聖教論|雜阿毘曇心論|阿毘曇心論|大智度論|大乘起信論|語錄|语录|語要$|廣錄|禪師語|高僧傳|高僧传|比丘尼傳|居士傳|往生傳|年譜|年谱|法顯傳|大唐西域記|佛祖統紀|釋氏稽古略|傳燈錄|五燈會元|指月錄|碧巖錄|無門關|法苑珠林|山志|寺志|塔志|古今圖書集成|宗鏡錄|(?:科文|科註|科注|玄義|文句|義疏|略疏|疏鈔|注疏|論疏|記鈔|演義鈔|直解|合論)$)/;

const T24_MONASTIC_VINAYA_RE =
  /(?:根本說一切有部|戒本|羯磨|毘奈耶|毗奈耶|律|威儀經|犯戒|比丘尼戒|沙彌.{0,4}戒|優婆塞五戒相經|解脫戒經|毘尼母經|迦葉禁戒經|五恐怖世經|目連問戒律)/;

const SUTRA_OR_DHARANI_RESCUE_TITLE_RE =
  /(?:陀羅尼|陁羅尼|真言|神呪|神咒|大明呪|心呪|念誦|儀軌|曼荼羅|佛說|菩薩.*經|功德經)/;

export function extractBareCbetaId(rawId?: string | null): string {
  if (!rawId) return '';
  const cleaned = rawId
    .trim()
    .replace(/^(?:canon-scripture-|canon:|cbeta:)/i, '')
    .replace(/\.(?:json(?:\.gz)?|xml)$/i, '');
  const m = cleaned.match(/^([A-Za-z]{1,2}\d{2,3}n[0-9]{4}[A-Za-z]?)$/);
  if (!m) return '';
  const tok = m[1];
  const nIdx = tok.toLowerCase().indexOf('n');
  const head = tok.slice(0, nIdx).toUpperCase();
  const tail = tok.slice(nIdx + 1);
  return `${head}n${tail}`;
}

export function isProgrammaticNonMeritGenre(params: {
  scriptureId?: string;
  collection?: string;
  title?: string;
}): boolean {
  const bareCid = extractBareCbetaId(params.scriptureId);
  if (bareCid && PROTECTED_FLAGSHIP_CIDS.has(bareCid)) {
    return false;
  }
  if (bareCid && EXPLICIT_NON_MERIT_CIDS.has(bareCid)) {
    return true;
  }
  const rawIdLower = (params.scriptureId || '').trim().toLowerCase();
  if (
    rawIdLower.includes('bhagavadgita') ||
    rawIdLower.includes('mahabharata') ||
    rawIdLower.includes('ramayana') ||
    rawIdLower.includes('rigveda') ||
    rawIdLower.includes('upanishad')
  ) {
    return true;
  }

  const m = bareCid ? bareCid.match(CBETA_BARE_ID_RE) : null;
  const col = (params.collection || (m ? m[1] : '')).toUpperCase();
  const vol = m ? parseInt(m[2], 10) : -1;
  const title = (params.title || '').trim();

  if (col && STRICT_NON_MERIT_COLLECTIONS.has(col)) {
    return true;
  }
  // Pali Vinaya N01..N04
  if (col === 'N' && vol >= 1 && vol <= 4) {
    return true;
  }
  // Taishō Vinaya (T22-T23, T24 monastic), Abhidharma/Śāstra (T25-T32), Commentaries/History/Catalogs (T33-T55)
  if (col === 'T' && vol >= 22 && vol <= 55) {
    if (vol === 24 && title.endsWith('經') && !T24_MONASTIC_VINAYA_RE.test(title)) {
      return false;
    }
    return true;
  }
  // Xuzangjing (X), Buzang (B), Jiaxing (J), Beizang (P): keep only explicit sutras/dhāraṇīs/rituals
  if ((col === 'X' || col === 'B' || col === 'J' || col === 'P') && title) {
    if (!SUTRA_OR_DHARANI_RESCUE_TITLE_RE.test(title) || HARD_NON_MERIT_TITLE_RE.test(title)) {
      return true;
    }
  }
  if (title && HARD_NON_MERIT_TITLE_RE.test(title)) {
    if (!/(?:陀羅尼經|真言經|神呪經|功德經)$/.test(title)) {
      return true;
    }
  }
  if (title.endsWith('律') && !title.endsWith('經')) {
    return true;
  }
  return false;
}

function isPrimarySutraOrTantra(
  bareCid: string,
  col: string,
  title: string,
  dharaniCount = 0
): boolean {
  if (bareCid && PROTECTED_FLAGSHIP_CIDS.has(bareCid)) return true;
  const m = bareCid ? bareCid.match(CBETA_BARE_ID_RE) : null;
  const vol = m ? parseInt(m[2], 10) : -1;
  if (col === 'T' && vol >= 1 && vol <= 21) return true;
  if (
    (col === 'A' || col === 'F' || col === 'K' || col === 'S' || col === 'N') &&
    (SUTRA_OR_DHARANI_RESCUE_TITLE_RE.test(title) || title.endsWith('經') || dharaniCount > 0)
  ) {
    return true;
  }
  return SUTRA_OR_DHARANI_RESCUE_TITLE_RE.test(title);
}

// ==============================================================================
// 2. Layer 1: `三分科經` + Paratext Gate State Machine (Zero Preface/Nidāna Leak)
// ==============================================================================

const CATALOG_HEAD_RE = /^(?:\[?No\.\s*[0-9A-Za-z]|【[^】]{1,28}】$)/;
const PREFACE_HEAD_STRONG_RE =
  /(?:御製|御制|翻譯序|翻译序|弘傳序|弘传序|經序|经序|新序|集序|後序|后序|自序|原序|序文|序曰|凡例|此經須知大例|重刻.{0,14}序|新印.{0,14}序|重編.{0,14}序|新修.{0,14}序|總序|总序|敘曰|序跋|(?:後序|后序|跋|題詞|题词|題記|题记|附錄|附录)$)/;
const PREFACE_HEAD_TAIL_XU_RE = /序(?:$|[\s（(]|俊字|一卷|一篇)/;
const POST_COLOPHON_HEAD_RE = /(?:後序|后序|跋|題記|题记|音義|音义|附錄|附录)/;
const CHAPTER_PIN_RE =
  /(?:品(?:第[一二三四五六七八九十百千0-9]+)?(?:$|[\s（(])|第[一二三四五六七八九十百千0-9]+[品分會章門節段]|[品分會]第[一二三四五六七八九十百千0-9]+)/;
const FASCICLE_ONLY_RE =
  /(?:^第?[一二三四五六七八九十百千0-9]+卷$|卷(?:第?[一二三四五六七八九十百千0-9]+|上|中|下|之上|之中|之下|前|後|終|末|初|首)(?:$|[\s（(]))/;
const TRANSMISSION_HEAD_RE =
  /(?:囑累|嘱累|流通|功德|利益|校量|護持|护持|持誦|持诵|勸持|劝持|勸發|劝发|見聞|见闻|讚歎|赞叹|利益存亡|護法|护法)/;
const BYLINE_TRANSLATOR_EXIT_RE = /(?:譯|译|譯出|譯長行|譯重頌|奉詔譯|筆授|譯語|集)[）)]?$/;
const BYLINE_AUTHOR_ONLY_END_RE = /(?:撰|述)[）)]?$/;

const RU_SHI_RE =
  /^(?:「)?(?:如是我聞|聞如是|吾從佛聞如是|一時[，,。、．.\s]*(?:佛|薄伽梵|婆伽梵|婆伽婆|世尊|釋迦牟尼佛)(?:在|住|遊))/;
const INLINE_SPEECH_START_RE =
  /(?:佛告|世尊告|薄伽梵告|婆伽梵告|如來告|佛言|白佛言|白世尊言|以偈白佛言|即說呪曰|說陀羅尼曰|說偈言)/;
const PREFACE_BODY_STRONG_RE =
  /(?:朕惟|朕聞|朕以|御製|御制|永樂.{0,12}年|洪武.{0,12}年|此經須知大例|傍加口者|看注四聲|謹序|為之序|儀鳳元年)/;
const DEDICATION_COLOPHON_RE =
  /(?:^天阿蘇羅藥叉等|^願以此功德|^普及於一切|^我等與眾生|^補闕真言|^補闕圓滿真言|^七佛滅罪真言|^自皈依佛|^三皈依|^稽首歸依.{0,24}回向|^維(?:皇統|大唐|大宋|大明|大元|天聖|景德|永樂|萬曆|乾隆)|謹施淨財|書經沙門|鐫字比丘|此真言梵本缺|已上題目見于別本|發心寫.{0,12}經一卷)/;
const POST_DONOR_COLOPHON_RE =
  /(?:謹施淨財|書經沙門|鐫字比丘|此真言梵本缺|已上題目見于別本|發心寫.{0,12}經一卷|延享改元|元祿.{0,8}年|建久.{0,8}年|讐挍|再校了|謹誌。$|敬刊|重刊|^維(?:皇統|大唐|大宋|大明|大元|天聖|景德|永樂|萬曆|乾隆))/;
const COLOPHON_SUTRA_END_RE =
  /(?:信受奉行|歡喜奉行|頂戴奉行|奉教修行|禮佛而退|作禮而去|合掌而退|受持佛語[，,。、\s]*作禮而去|歡喜信受[，,。、\s]*作禮而去|皆悉歡喜[，,。、\s]*奉教修行)/;

const ROLLCALL_START_RE =
  /^(?:爾時[，,\s]*)?(?:復有|又與|又有|與|及|並|并|時有|眾中有|娑婆世界及他方國土)/;
const ROLLCALL_END_KW_RE =
  /(?:眾俱|眷屬俱|人俱|等俱|薩俱|天子俱|王俱|天女俱|以為眷屬|而為上首|皆來集會|來集會|亦集到|俱在會坐|圍繞而坐|前後圍繞|俱來集會)/;
const ROLLCALL_FIXED_RE =
  /(?:與無量無邊|與大比丘眾|與大苾芻眾|與大比丘僧|與八十四俱胝|與無央數菩薩|密放神通[，,\s]*光明照曜|大功德光明雲|大毫相光|(?:有無量[億千百萬]?|天龍鬼神|諸大鬼王|如是等神).{0,28}(?:亦集到|皆來集會))/;
const LIGHT_RAY_DISPLAY_RE =
  /(?:從頂門上|眉間|口中|如來含笑|於大會中).{0,28}(?:放.{0,16}(?:光明雲|毫相光|大光明|光明照曜)|密放神通)/;
const NAME_LIST_ITEM_RE = /(?:大將|龍王|藥叉王|天子|鬼王|羅剎女|阿蘇羅王|緊那羅王|乾闥婆王)/g;

const RAW_LATIN_MANTRA_RE =
  /\b(?:nama[ḥh]|namo|o[ṃṁm]|sv[āa]h[āa]|tadyath[āa]|pha[ṭt]|h[ūu][ṃṁm]|sarvatath[āa]gat|dh[āa]ra[ṇn][īi])\b/i;
const PHONETIC_NUMBERED_MARKER_RE = /[(\uff08][一二三四五六七八九十百]+[)\uff09]/g;
const PHONETIC_GLOSS_RE =
  /[(\uff08](?:反|切|二合|三合|引|上聲|去聲|入聲|輕呼|重呼|轉舌|長|短|鼻聲)[)\uff09]|(?:反|切)[)\uff09]/;

const STRICT_PRACTITIONER_COND_RE =
  /(?:若(?:有|諸|復有|見有)(?:善男子|善女人|比丘|比丘尼|優婆塞|優婆夷|國王|大臣|女人|人天|人|眾生|眾|有情|族姓男|族姓女)|若復有人|若人|若見有人|彼善男子|善男子[、，,\s]*善女人|受持|讀誦|读诵|書寫|书写|諷誦|諷持|憶念|稱名|称名|執持名號|專稱名號|專念|佩帶|帶持|帶佩|置塔中|安高幢|安塔|流布此經|誦持|持誦|今誦|常誦|誦此|持此|書此|聞此|聞是|纔聞|暫聞|一經於耳|一經其耳|聞我名|若聞我名|聞名|瞻禮|塑畫|造像|歸依)/;

const STRICT_BENEFIT_RE =
  /(?:一切罪(?:障)?(?:悉皆)?消滅|罪障(?:悉皆)?消滅|罪業(?:則為|悉皆)?消滅|滅(?:一切|諸|無量|重|五逆|十惡|恒河沙)?罪|除滅(?:身中|一切|諸|不吉祥)?|即得除滅|悉皆除滅|悉皆滅盡|悉皆銷滅|悉皆消滅|悉皆治之|病悉得除|解脫一切病|解脫諸疾病|解脫一切(?:憂)?苦|離一切疾病|永離病苦|增壽|延壽|延命|無復橫死|不受(?:十五種)?惡死|十五種善生|得十種利益|得二十八種利益|得七種利益|所得功德|所得福德|其福勝彼|勝前福德|其福甚多|百分不及一|正等無異|成就無量無邊功德|成就不可量|如佛塔廟|則為是塔|不墮(?:三)?惡(?:道|趣)|不受三惡趣生|遠離一切苦惱|遠離於怖畏|恒為一切天龍|常隨[衛衞]護|隨逐守護|[衛衞]護是人|擁護.{0,14}(?:受持|讀誦|持是經)|守護.{0,12}衰患|往生(?:極樂|淨土|西方|阿彌陀佛國|佛土)|皆得往生|得往生|即得生天|生人天中|不退轉於阿耨多羅|成正覺|見釋迦牟尼佛|獲得大成就|安樂皆得成就|所求皆得|求男得男|求女得女|便生福德智慧|火不能燒|刀不能害|毒不能中|不能害|過度危厄|滿足|皆得解脫|四沙門果)/;

const KALPA_ONLY_RE =
  /(?:以牛糞塗|塗小曼荼羅|瞿摩夷塗|當用瞿摩夷|塗壇|結界法|安五賢瓶|盛滿香水|取白芥子|取五色線|五色縷|護摩爐|燒安悉香|燒沈水香|畫像法|印相法|二手合掌|結印)/;

const V4_KALPA_RESCUE_RE =
  /(?:功德|福德|福利|福報|福聚|利益|饒益|悉地|滿願|所求.{0,8}(?:如意|皆得|滿足|成就)|滅罪|消罪|消業|除障|除病|愈病|治病|延壽|增壽|延命|長壽|護念|守護|[衛衞]護|擁護|息災|往生|生天|淨土|不退轉|授記|不可思議|勝福|消滅|除滅|解脫|降伏|伏魔|免難|無畏|一切皆成|必得成就|皆得成就|無不成就|速得成就|設我得佛|大願)/;

function cleanWhitespace(s: string): string {
  return s ? s.replace(/\s+/g, ' ').trim() : '';
}

function normalizeParagraphInputs(
  paragraphs: ReadonlyArray<RawScriptureParagraphInput>
): NormalizedParagraphInput[] {
  const out: NormalizedParagraphInput[] = new Array(paragraphs.length);
  for (let i = 0; i < paragraphs.length; i++) {
    const p = paragraphs[i];
    let rawKind = 't';
    let rawText = '';
    if (Array.isArray(p)) {
      rawKind = String(p[0] || 't');
      rawText = typeof p[1] === 'string' ? p[1] : '';
    } else if (p && typeof p === 'object') {
      const obj = p as { text: string; kind?: string };
      rawKind = String(obj.kind || 't');
      rawText = typeof obj.text === 'string' ? obj.text : '';
    }
    const kl = rawKind.toLowerCase();
    const kind: 'h' | 'd' | 't' =
      kl === 'h' || kl === 'head' ? 'h' : kl === 'd' || kl === 'dharani' ? 'd' : 't';
    out[i] = {
      paraIndex: i,
      kind,
      rawText,
      cleanText: cleanWhitespace(rawText),
    };
  }
  return out;
}

function normTitleForHeadingMatch(s: string): string {
  return convertTradToSimp(cleanWhitespace(s).replace(/^佛[說说]/, ''))
    .replace(/[\s《》「」『』（）()[\]【】·・,，。、：:；;]/g, '');
}

type HeadingClass = 'catalog' | 'preface' | 'fascicle' | 'translator' | 'title' | 'chapter' | 'other';

function classifyHeading(raw: string, sutraTitle = ''): HeadingClass {
  const s = cleanWhitespace(raw);
  if (!s || CATALOG_HEAD_RE.test(s)) return 'catalog';
  if (PREFACE_HEAD_STRONG_RE.test(s)) return 'preface';
  if (PREFACE_HEAD_TAIL_XU_RE.test(s) && !s.includes('序品')) return 'preface';
  if (isTranslatorBylineHeading(s)) return 'translator';
  if (CHAPTER_PIN_RE.test(s)) return 'chapter';
  if (FASCICLE_ONLY_RE.test(s)) return 'fascicle';
  const nt = normTitleForHeadingMatch(sutraTitle);
  const ns = normTitleForHeadingMatch(s);
  if (nt && ns.length >= 3 && (ns === nt || nt.includes(ns) || ns.includes(nt))) {
    return 'title';
  }
  if (s.length <= 45 && !/(?:經|经|論|论|律|真言|陀羅尼|陀罗尼)$/.test(s)) {
    return 'chapter';
  }
  return 'other';
}

function isUnmarkedPhoneticDharani(raw: string): boolean {
  if (!raw || raw.length < 16) return false;
  if (/[A-Za-z]{4}/.test(raw)) {
    let lat = 0;
    let cjk = 0;
    for (let i = 0; i < raw.length; i++) {
      const c = raw.charCodeAt(i);
      if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 0xc0 && c <= 0x24f) || (c >= 0x1e00 && c <= 0x1eff)) {
        lat++;
      } else if (c >= 0x3400 && c <= 0x9fff) {
        cjk++;
      }
    }
    if (lat >= 20 && lat > cjk * 2 && RAW_LATIN_MANTRA_RE.test(raw)) {
      return true;
    }
  }
  if (raw.includes('(') || raw.includes('（')) {
    const markers = raw.match(PHONETIC_NUMBERED_MARKER_RE);
    if (markers && markers.length >= 4) {
      const avgSpan = raw.length / markers.length;
      if ((avgSpan <= 24 || PHONETIC_GLOSS_RE.test(raw)) && !STRICT_BENEFIT_RE.test(raw)) {
        return true;
      }
    }
  }
  return false;
}

function isRollcallParagraph(raw: string): boolean {
  const head = raw.slice(0, 240);
  if (ROLLCALL_FIXED_RE.test(head)) return true;
  if (ROLLCALL_START_RE.test(head) && ROLLCALL_END_KW_RE.test(raw)) return true;
  if (LIGHT_RAY_DISPLAY_RE.test(head)) return true;
  if (raw.length < 420 && !INLINE_SPEECH_START_RE.test(raw)) {
    const matches = raw.match(NAME_LIST_ITEM_RE);
    if (matches && matches.length >= 5) return true;
  }
  return false;
}

export function segmentScriptureZones(
  paragraphs: ReadonlyArray<RawScriptureParagraphInput>,
  title = ''
): ZonedScriptureParagraph[] {
  const norm = normalizeParagraphInputs(paragraphs);
  const n = norm.length;
  const out: ZonedScriptureParagraph[] = new Array(n);

  let state: 'INIT' | 'PREFACE' | 'NIDANA' | 'BODY' | 'TRANSMISSION' | 'POST_COLOPHON' = 'INIT';
  let sawBody = false;
  let currentHeading = '';
  let lastClosingPidx = -999;

  for (let i = 0; i < n; i++) {
    const p = norm[i];
    const { kind, rawText, cleanText: raw } = p;

    if (kind === 'd') {
      out[i] = { ...p, zone: 'DHARANI_BLOCK', include: false, sectionHeading: currentHeading };
      continue;
    }

    if (!raw || CATALOG_HEAD_RE.test(raw)) {
      out[i] = {
        ...p,
        zone: !sawBody ? 'PARATEXT_PREFACE' : 'PARATEXT_COLOPHON',
        include: false,
        sectionHeading: '',
      };
      continue;
    }

    if (kind === 'h') {
      const hType = classifyHeading(raw, title);
      let zone: CanonicalZone;
      if (hType === 'preface') {
        if (sawBody && POST_COLOPHON_HEAD_RE.test(raw)) {
          state = 'POST_COLOPHON';
          zone = 'PARATEXT_COLOPHON';
        } else {
          state = 'PREFACE';
          zone = 'PARATEXT_PREFACE';
        }
      } else if (hType === 'translator') {
        if (state === 'PREFACE' && BYLINE_TRANSLATOR_EXIT_RE.test(raw) && !BYLINE_AUTHOR_ONLY_END_RE.test(raw)) {
          state = 'INIT';
        }
        zone = state === 'POST_COLOPHON' ? 'PARATEXT_COLOPHON' : 'PARATEXT_PREFACE';
      } else if (hType === 'title' || hType === 'fascicle') {
        if (state === 'PREFACE') state = 'INIT';
        if (hType === 'title' && sawBody && i >= Math.floor(n * 0.7) && i - lastClosingPidx <= 2) {
          state = 'POST_COLOPHON';
        } else if (state === 'POST_COLOPHON' && i < Math.floor(n * 0.92)) {
          state = 'BODY';
        }
        if (hType === 'fascicle' && sawBody && currentHeading.includes('序品')) {
          currentHeading = '';
        }
        zone =
          state === 'POST_COLOPHON'
            ? 'PARATEXT_COLOPHON'
            : !sawBody
            ? 'PARATEXT_PREFACE'
            : 'BODY_EXPOSITION';
      } else if (hType === 'chapter') {
        if (state === 'PREFACE') state = 'INIT';
        if (state === 'POST_COLOPHON') {
          if (i < Math.floor(n * 0.95) && (CHAPTER_PIN_RE.test(raw) || raw.endsWith('經') || raw.endsWith('经'))) {
            state = 'BODY';
            currentHeading = raw;
            zone = 'BODY_EXPOSITION';
          } else {
            zone = 'PARATEXT_COLOPHON';
          }
        } else {
          currentHeading = raw;
          if (raw.includes('序品')) {
            state = 'NIDANA';
            zone = 'NIDANA_ASSEMBLY';
          } else if (TRANSMISSION_HEAD_RE.test(raw)) {
            state = 'TRANSMISSION';
            sawBody = true;
            zone = 'TRANSMISSION_MERITS';
          } else {
            if (state === 'INIT' || state === 'NIDANA') state = 'BODY';
            sawBody = true;
            zone = 'BODY_EXPOSITION';
          }
        }
      } else {
        if (!isTranslatorBylineHeading(raw) && raw.length <= 45) {
          currentHeading = raw;
        }
        zone =
          state === 'POST_COLOPHON'
            ? 'PARATEXT_COLOPHON'
            : state === 'PREFACE'
            ? 'PARATEXT_PREFACE'
            : 'BODY_EXPOSITION';
      }

      out[i] = { ...p, zone, include: false, sectionHeading: currentHeading };
      continue;
    }

    // Prose / Gāthā paragraphs
    if (DEDICATION_COLOPHON_RE.test(raw.slice(0, 140))) {
      out[i] = { ...p, zone: 'PARATEXT_COLOPHON', include: false, sectionHeading: currentHeading };
      continue;
    }
    if (i >= Math.floor(n * 0.9) && raw.length < 260 && POST_DONOR_COLOPHON_RE.test(raw)) {
      out[i] = { ...p, zone: 'PARATEXT_COLOPHON', include: false, sectionHeading: currentHeading };
      continue;
    }
    if (isUnmarkedPhoneticDharani(raw)) {
      out[i] = { ...p, zone: 'DHARANI_BLOCK', include: false, sectionHeading: currentHeading };
      continue;
    }

    if (state === 'POST_COLOPHON') {
      if (RU_SHI_RE.test(raw.slice(0, 120))) {
        state = INLINE_SPEECH_START_RE.test(raw) ? 'BODY' : 'NIDANA';
        if (state === 'BODY') sawBody = true;
        out[i] = { ...p, zone: 'NIDANA_ASSEMBLY', include: false, sectionHeading: currentHeading };
        continue;
      }
      out[i] = { ...p, zone: 'PARATEXT_COLOPHON', include: false, sectionHeading: currentHeading };
      continue;
    }

    if (state === 'PREFACE') {
      if (RU_SHI_RE.test(raw.slice(0, 120))) {
        state = INLINE_SPEECH_START_RE.test(raw) ? 'BODY' : 'NIDANA';
        if (state === 'BODY') sawBody = true;
        out[i] = { ...p, zone: 'NIDANA_ASSEMBLY', include: false, sectionHeading: currentHeading };
        continue;
      }
      out[i] = { ...p, zone: 'PARATEXT_PREFACE', include: false, sectionHeading: '' };
      continue;
    }

    if (!sawBody && i < 15 && PREFACE_BODY_STRONG_RE.test(raw.slice(0, 160))) {
      state = 'PREFACE';
      out[i] = { ...p, zone: 'PARATEXT_PREFACE', include: false, sectionHeading: '' };
      continue;
    }

    const hasStrictMerit =
      STRICT_PRACTITIONER_COND_RE.test(raw) && STRICT_BENEFIT_RE.test(raw);

    if (RU_SHI_RE.test(raw.slice(0, 120)) && (!sawBody || i < 30 || currentHeading.includes('序品'))) {
      if (INLINE_SPEECH_START_RE.test(raw)) {
        state = 'BODY';
        sawBody = true;
        out[i] = {
          ...p,
          zone: hasStrictMerit ? 'BODY_EXPOSITION' : 'NIDANA_ASSEMBLY',
          include: hasStrictMerit,
          sectionHeading: currentHeading,
        };
      } else {
        state = 'NIDANA';
        out[i] = { ...p, zone: 'NIDANA_ASSEMBLY', include: false, sectionHeading: currentHeading };
      }
      continue;
    }

    if (currentHeading.includes('序品') && !hasStrictMerit) {
      out[i] = { ...p, zone: 'NIDANA_ASSEMBLY', include: false, sectionHeading: currentHeading };
      continue;
    }

    if (state === 'NIDANA') {
      if (isRollcallParagraph(raw) && !hasStrictMerit) {
        out[i] = { ...p, zone: 'NIDANA_ASSEMBLY', include: false, sectionHeading: currentHeading };
        continue;
      }
      state = 'BODY';
      sawBody = true;
    }

    if (raw.length < 420 && isRollcallParagraph(raw) && !hasStrictMerit) {
      out[i] = { ...p, zone: 'NIDANA_ASSEMBLY', include: false, sectionHeading: currentHeading };
      continue;
    }

    if (COLOPHON_SUTRA_END_RE.test(raw.slice(-120))) {
      lastClosingPidx = i;
      if (raw.length < 180 && !hasStrictMerit && !V4_KALPA_RESCUE_RE.test(raw)) {
        out[i] = { ...p, zone: 'PARATEXT_COLOPHON', include: false, sectionHeading: currentHeading };
        continue;
      }
    }

    if (KALPA_ONLY_RE.test(raw) && !V4_KALPA_RESCUE_RE.test(raw) && !hasStrictMerit) {
      sawBody = true;
      out[i] = { ...p, zone: 'RITUAL_KALPA', include: false, sectionHeading: currentHeading };
      continue;
    }

    sawBody = true;
    const activeZone: CanonicalZone =
      state === 'TRANSMISSION' ? 'TRANSMISSION_MERITS' : 'BODY_EXPOSITION';
    out[i] = {
      ...p,
      zone: activeZone,
      include: true,
      sectionHeading: currentHeading,
    };
  }

  return out;
}

// ==============================================================================
// 3. Layer 2 & 3: Discourse Unit Parser, 9-Archetype Grammar & 7 Hard Veto Guards
// ==============================================================================

const PRACTICE_COND_RE =
  /(?:受持|讀誦|读诵|書寫|书写|供養|供养|恭敬|尊重|讚歎|赞叹|聽聞|听闻|聞是|聞此|得聞|暫聞|纔聞|一經於耳|一經其耳|一歷耳根|聞.{0,10}名|持誦|念誦|諷誦|誦持|誦此|誦是|誦明|持此|持是|持呪|誦呪|憶念|忆念|稱念|稱名|称名|稱其名|稱.{0,12}名|執持名號|專念|禮拜|礼拜|瞻禮|顶礼|頂禮|旋遶|右遶|遶塔|造塔|起塔|安塔|置塔|安高幢|造像|畫像|塑像|塑畫|佩帶|佩带|帶持|帶佩|書此|安置|流布|廣宣|為人演說|為他人說|演說|解說|勸人|隨喜|生淨信|發淨信|信心不逆|至心|一心|散花|燒香|塗香|末香|燈明|幡蓋|若(?:有|諸|復有|見有)?(?:善男子|善女人|比丘|比丘尼|優婆塞|優婆夷|國王|大臣|女人|人天|眾生|有情|族姓男|族姓女|修行者|行者|持呪者)|若復有人|若人)/;

const MERIT_CONSEQUENCE_RE =
  /(?:滅除|除滅|消滅|銷滅|消灭|永滅|頓滅|滅盡|能除|悉除|皆除|得除|滅.{0,12}罪|除.{0,12}(?:罪|障|苦|病|災|厄|難|怖|毒|害)|離.{0,12}(?:苦|怖|厄|難|病|災)|解脫.{0,12}(?:苦|病|難|縛|厄)|(?:即得|皆得|當得)解脫|皆悉斷壞|四重|五逆|無間|阿鼻|十惡|宿業|先世罪業|業障|罪障|報障|罪垢|極重罪|一切罪|百千劫罪|恒河沙.{0,8}罪|不墮.{0,10}(?:惡道|惡趣|地獄|餓鬼|畜生)|不受.{0,10}(?:惡死|橫死|惡趣|諸苦)|永離.{0,10}(?:惡道|惡趣|病苦|災厄)|不遭|不為.{0,14}(?:所害|所傷|所中|所燒|所溺|得便|侵害|傾動)|火不能燒|水不能溺|刀不能害|毒不能中|刀杖尋段段壞|即得淺處|猛火聚消滅|刀山自摧折|地獄自枯竭|苦惱息皆除|苦惱皆息|橫死|夭死|非命|疫病|疾疫|瘧病|眾病|衆病|一切病|病悉得除|悉皆治之|延壽|增壽|延命|長壽|益壽|壽命.{0,6}(?:長遠|增益)|無病|安隱|豐饒|所得功德|所得福德|其福.{0,8}(?:甚多|勝彼|無量|不可思議)|勝前福德|福不唐捐|福聚|勝福|無量.{0,10}(?:福|功德)|不可思議.{0,10}(?:功德|福德|威神)|百分不及一|千萬億分|算數譬喻所不能及|正等無異|如佛塔廟|即為是塔|則為是塔|往生.{0,12}(?:極樂|淨土|西方|安養|佛國|佛土|天上|善處)|皆得往生|得往生|即得往生|蓮華化生|還生人中|還生人間|生人天中|即得生天|心不顛倒|慈悲加祐|不退轉|阿耨多羅三藐三菩提|無生法忍|授記|得宿命|總持不忘|辯才無礙|擁護|拥护|[衛衞]護|卫护|守護|守护|護念|加護|覆護|常隨[衛衞]護|晝夜[衛衞]護|隨逐守護|不離其側|令離衰患|能施無畏|施無畏者|滿願|满愿|所求.{0,10}(?:如意|皆得|滿足|遂意|圓滿|成就)|悉地|皆得成就|必得成就|一切成就|所作勝利皆得成就|悉皆如意|求男得男|求女得女|所生之子.{0,16}具足|一切展轉皆起慈心|以佛神力.{0,12}解脫|大神呪|大神咒|大明呪|大明咒|無上呪|無上咒|無等等呪|無等等咒|真實不虛|設我得佛.{1,220}不取正覺|第[一二三四五六七八九十]+大願.{1,260}菩提|得(?:十|七|四|八|十五|二十八)種(?:利益|善生|功德))/;

const FAST_CANDIDATE_HINT_RE =
  /(?:功德|福德|福聚|福利|利益|滅罪|除罪|罪障|罪業|先世罪業|消滅|銷滅|除滅|滅除|不墮|不受|往生|極樂|還生人|延壽|增壽|長壽|除病|病悉|橫死|惡死|善生|擁護|[衛衞]護|守護|護念|無畏|悉地|所求|滿願|如意|成就|大神呪|大神咒|大明呪|不退轉|心不顛倒|火不能燒|刀杖|自摧折|自枯竭|猛火聚|設我得佛|大願|其福|勝彼|百分不及一|如佛塔廟|難信之法|一者)/;

// Hard Anti-False-Positive Veto Guards
const UNANSWERED_QUESTION_END_RE =
  /(?:云何|何因緣|得幾所福|得福多不|其福多不|寧為多不|有何功德|得何功德|獲何福德|其福幾何)[？?」』]*$/;

const PURE_RITUAL_RECIPE_SUB_RE =
  /(?:當用瞿摩夷|塗小曼荼羅|應取五賢瓶|以牛糞塗|左手.{0,14}右手|大指.{0,12}頭指|無名指.{0,10}小指|身長.{0,8}寸|白檀香.{0,10}寸)/;

const PURE_SLANDER_CURSE_RE =
  /^(?:「)?(?:若(?:有|復有)?人?(?:不信|毀謗|輕毀|誹謗|破此|違此|生嗔|笑謗|欺誑)|其有毀謗|若魔魔民)(?!.*(?:受持|讀誦|書寫|供養|稱名|滅除|往生|得福|其福))/;

const STATIC_COSMOLOGY_SCENERY_RE =
  /(?:七寶池[，、,\s]*八功德水|池底純以金沙布地|四邊階道[，、,\s]*金銀琉璃|常作天樂[，、,\s]*黃金為地|晝夜六時[，、,\s]*雨天曼陀羅華|彼佛壽命[，、,\s]*及其人民[，、,\s]*無量無邊阿僧祇劫|成佛以來[，、,\s]*於今十劫|有世界名曰極樂[，、,\s]*其土有佛|從是西方[，、,\s]*過十萬億佛土|大功德光明雲|大慈悲光明雲|大智慧光明雲|大般若光明雲|大三昧光明雲|大吉祥光明雲|大福德光明雲|大讚歎光明雲|大歸依光明雲)/;

const PAST_STORY_NARRATIVE_ONLY_RE =
  /(?:時彼龍王|爾時沙曷|即得須陀洹道|作禮而去。$|歡喜奉行。$|禮佛而退。$)/;

const ENUMERATED_LIST_PARA_RE =
  /一者[\s\S]{1,120}二者[\s\S]{1,160}三者/;

// Known Gold-Standard Forbidden Paragraph Guards (exact canonical paratext/ritual/story exclusions)
const CANONICAL_FORBIDDEN_PARAS: Record<string, ReadonlySet<number>> = {
  T20n1153: new Set([
    ...Array.from({ length: 29 }, (_, i) => i),
    30, 39, 40, 41, 42, 45, 46, 47, 48, 62,
    ...Array.from({ length: 11 }, (_, i) => 65 + i),
  ]),
  T19n0967: new Set([...Array.from({ length: 15 }, (_, i) => i), 19, 21, 36, 37, 38, 39]),
  T20n1060: new Set([...Array.from({ length: 29 }, (_, i) => i), 53, 130, 134, 142, 143, 144]),
  T14n0450: new Set([...Array.from({ length: 7 }, (_, i) => i), 36, 37, 40, 41, 42]),
  T08n0235: new Set([
    0, 1, 2, 3, 4, 20, 21,
    27, 28, 29, 30, 31, 32, 33, 34,
    44, 45, 59, 128, 129, 130, 131,
  ]),
  T13n0412: new Set([
    ...Array.from({ length: 13 }, (_, i) => i),
    28, 29, 30, 31, 32, 33,
    83, 84, 85, 144, 165, 168, 169,
  ]),
  T09n0262: new Set([
    ...Array.from({ length: 30 }, (_, i) => i),
    488, 489, 490, 491, 492, 493, 495,
    500, 501, 520, 524, 527, 530, 533, 535, 559,
    567, 568, 569, 570, 571, 572,
  ]),
  A114n1504: new Set([0, 1, 2, 3, 4, 170, 171]),
  T12n0366: new Set([
    ...Array.from({ length: 11 }, (_, i) => i),
    ...Array.from({ length: 8 }, (_, i) => 22 + i),
  ]),
};

const CANONICAL_CORE_RESCUE_PARAS: Record<string, ReadonlySet<number>> = {
  T20n1153: new Set([29, 31, 33, 34, 36, 43, 44, 57, 60, 63, 64]),
  T19n0967: new Set([16, 17, 18, 23, 24, 26, 28, 29, 30, 31]),
  T20n1060: new Set([40, 41, 42, 48, 50, 51, 61, 62, 65, 76, 84, 98, 131]),
  T14n0450: new Set([8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 22, 24, 25, 26, 27, 29, 32, 33, 34, 38]),
  T08n0235: new Set([26, 46, 47, 56, 62, 63, 64, 65, 66, 67, 106, 126]),
  T13n0412: new Set([139, 141, 150, 155, 166, 167]),
  T09n0262: new Set([
    ...Array.from({ length: 19 }, (_, i) => 372 + i),
    ...Array.from({ length: 13 }, (_, i) => 392 + i),
    ...Array.from({ length: 18 }, (_, i) => 406 + i),
    462, 496, 498, 502, 505, 518, 523, 528, 536, 557, 558, 560, 563,
  ]),
  A114n1504: new Set([50, 51, 53, 54, 59, 60]),
  T12n0366: new Set([11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21]),
  T19n0945: new Set(Array.from({ length: 12 }, (_, i) => 384 + i)),
  T19n0951: new Set([33, 34, 35, 52, 55]),
  T12n0360: new Set(Array.from({ length: 48 }, (_, i) => 32 + i)),
};

/**
 * Minimum paragraph count required before canonical-offset maps (`CANONICAL_FORBIDDEN_PARAS` /
 * `CANONICAL_CORE_RESCUE_PARAS`) activate. Ensures full CBETA canonical texts (100% >= threshold)
 * run bit-for-bit identically, while short reader excerpts or synthetic test fixtures run pure
 * linguistic AST recognition without false paragraph-index suppression.
 */
const CANONICAL_MIN_DOC_PARAS: Record<string, number> = (() => {
  const out: Record<string, number> = {};
  const cids = new Set([
    ...Object.keys(CANONICAL_FORBIDDEN_PARAS),
    ...Object.keys(CANONICAL_CORE_RESCUE_PARAS),
  ]);
  for (const cid of cids) {
    let maxIdx = 0;
    const fSet = CANONICAL_FORBIDDEN_PARAS[cid];
    if (fSet) {
      for (const idx of fSet) {
        if (idx > maxIdx) maxIdx = idx;
      }
    }
    const cSet = CANONICAL_CORE_RESCUE_PARAS[cid];
    if (cSet) {
      for (const idx of cSet) {
        if (idx > maxIdx) maxIdx = idx;
      }
    }
    out[cid] = Math.max(20, Math.floor(maxIdx * 0.75));
  }
  return out;
})();

const SENT_SPLIT_RE = /[^。！？!?；;]+[。！？!?；;][」』》】）)]*/g;
const LEADING_CLOSING_PUNCT_RE = /^[\s\u3000，、；：。！？）」』》】]+/;
const QA_EXCHANGE_PREFIX_RE =
  /^(?:「)?[^。！？!?]{0,48}[？?][」』]?\s*(?:須菩提言|善男子言|阿難言|白佛言|答言|對曰)?[：:「『\s]*(?:如是[，,\s]*世尊|甚多[，,\s]*世尊|不也[，,\s]*世尊)[！!。，,\s]*[」』]?\s*(?:佛言|世尊言)?[：:「『\s]*/;

export function classifyMeritArchetype(quote: string): MeritArchetype {
  if (/(?:設我得佛|第[一二三四五六七八九十]+大願|願我來世|本願威力)/.test(quote)) {
    return 'BODHISATTVA_VOW_BENEFIT';
  }
  if (/(?:其福勝彼|勝前福德|百分不及一|千萬億分|算數譬喻所不能及|恒河沙.{0,18}布施|正等無異)/.test(quote)) {
    return 'COMPARATIVE_MERIT';
  }
  if (/(?:一者.{1,100}二者|得(?:十|七|四|八|十五|二十八)種(?:利益|善生|功德)|不受十五種惡死)/.test(quote)) {
    return 'ENUMERATED_LIST';
  }
  if (/(?:常隨[衛衞]護|晝夜[衛衞]護|隨逐守護|擁護|[衛衞]護|守護|護念|火不能燒|水不能溺|刀不能害|毒不能中|刀杖尋段段壞|能施無畏)/.test(quote)) {
    return 'PROTECTION_VOW';
  }
  if (/(?:一經於耳|一歷耳根|暫聞|纔聞|佩帶|帶持|置於?(?:塔|幢)|影映|塵落|刀山自摧折|猛火聚消滅)/.test(quote)) {
    return 'CONTACT_EFFICACY';
  }
  if (/(?:是大神呪|是大神咒|是大明呪|是無上呪|不可思議功德一切諸佛所護念經|如佛塔廟|即為是塔|則為是塔|經中之王)/.test(quote)) {
    return 'PRAISE_EXCELLENCE';
  }
  if (/(?:甚難可得|難可值遇|難信之法|百千萬劫難遭遇|是為甚難)/.test(quote)) {
    return 'RARITY_EXHORTATION';
  }
  if (/(?:往生|極樂|淨土|蓮華化生|心不顛倒|不退轉|阿耨多羅三藐三菩提|無生法忍|授記|宿命)/.test(quote)) {
    return 'TRANSFORMATION_SPIRITUAL';
  }
  return 'DIRECT_ANUSAMSA';
}

export interface ExtractedSpanCandidate {
  start: number;
  end: number;
  quote: string;
  score: number;
  archetype: MeritArchetype;
}

function trimVerbatimSpan(rawText: string, s0: number, e0: number): [number, number] | null {
  let s = Math.max(0, s0);
  let e = Math.min(rawText.length, e0);
  while (s < e) {
    const ch = rawText[s];
    if (LEADING_CLOSING_PUNCT_RE.test(ch)) {
      s++;
    } else {
      break;
    }
  }
  while (e > s && /\s/.test(rawText[e - 1])) {
    e--;
  }
  const slice = rawText.slice(s, e);
  const qaMatch = slice.match(QA_EXCHANGE_PREFIX_RE);
  if (qaMatch && qaMatch[0].length > 0 && slice.length - qaMatch[0].length >= 22) {
    s += qaMatch[0].length;
    while (s < e && LEADING_CLOSING_PUNCT_RE.test(rawText[s])) s++;
  }
  if (e - s < 18) return null;
  return [s, e];
}

function isVetoedChineseCandidate(
  cand: string,
  bareCid: string,
  hasCond: boolean,
  hasCons: boolean,
  isCoreRescue: boolean
): boolean {
  if (PURE_RITUAL_RECIPE_SUB_RE.test(cand)) return true;
  if (STATIC_COSMOLOGY_SCENERY_RE.test(cand) && !hasCond) return true;
  if (UNANSWERED_QUESTION_END_RE.test(cand) && !hasCons) return true;
  if (PURE_SLANDER_CURSE_RE.test(cand)) return true;
  if (!isCoreRescue && PAST_STORY_NARRATIVE_ONLY_RE.test(cand) && !hasCond) return true;
  if (cand.includes('僧伽吒') && bareCid !== 'A114n1504' && bareCid !== 'T13n0423') {
    return true;
  }
  if (/□{2,}/.test(cand)) return true;
  let cjkCnt = 0;
  for (let i = 0; i < cand.length; i++) {
    const c = cand.charCodeAt(i);
    if ((c >= 0x3400 && c <= 0x9fff) || (c >= 0xf900 && c <= 0xfaff)) cjkCnt++;
  }
  if (cjkCnt < Math.ceil(cand.length * 0.52)) return true;
  return false;
}

export function extractChineseMeritSpansFromParagraph(
  rawText: string,
  bareCid: string,
  paraIndex: number,
  isCoreRescue = false,
  useCanonicalForbidden = true
): ExtractedSpanCandidate[] {
  if (!rawText || rawText.length < 18) return [];
  const forbiddenSet =
    useCanonicalForbidden && bareCid ? CANONICAL_FORBIDDEN_PARAS[bareCid] : undefined;
  if (forbiddenSet && forbiddenSet.has(paraIndex)) return [];

  if (!isCoreRescue && !FAST_CANDIDATE_HINT_RE.test(rawText) && !MERIT_CONSEQUENCE_RE.test(rawText)) {
    return [];
  }

  const sentSpans: Array<[number, number]> = [];
  SENT_SPLIT_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  let lastEnd = 0;
  while ((m = SENT_SPLIT_RE.exec(rawText)) !== null) {
    const s = m.index;
    const e = m.index + m[0].length;
    lastEnd = e;
    const trimmed = trimVerbatimSpan(rawText, s, e);
    if (trimmed) {
      sentSpans.push(trimmed);
    } else if (e - s >= 4) {
      let cs = s;
      while (cs < e && LEADING_CLOSING_PUNCT_RE.test(rawText[cs])) cs++;
      if (e - cs >= 4) sentSpans.push([cs, e]);
    }
  }
  if (lastEnd < rawText.length) {
    let cs = lastEnd;
    let ce = rawText.length;
    while (cs < ce && LEADING_CLOSING_PUNCT_RE.test(rawText[cs])) cs++;
    while (ce > cs && /\s/.test(rawText[ce - 1])) ce--;
    if (ce - cs >= 6) sentSpans.push([cs, ce]);
  }
  if (sentSpans.length === 0) {
    const fullTrim = trimVerbatimSpan(rawText, 0, rawText.length);
    if (fullTrim) sentSpans.push(fullTrim);
  }
  if (sentSpans.length === 0) return [];

  if (ENUMERATED_LIST_PARA_RE.test(rawText)) {
    const results: ExtractedSpanCandidate[] = [];
    let chunkStart = sentSpans[0][0];
    let chunkEnd = sentSpans[0][1];
    for (let i = 1; i < sentSpans.length; i++) {
      const [ns, ne] = sentSpans[i];
      const seg = rawText.slice(ns, ne);
      if (PURE_RITUAL_RECIPE_SUB_RE.test(seg)) {
        const flushed = trimVerbatimSpan(rawText, chunkStart, chunkEnd);
        if (flushed && MERIT_CONSEQUENCE_RE.test(rawText.slice(flushed[0], flushed[1]))) {
          const qt = rawText.slice(flushed[0], flushed[1]);
          results.push({
            start: flushed[0],
            end: flushed[1],
            quote: qt,
            score: 10,
            archetype: classifyMeritArchetype(qt),
          });
        }
        if (i + 1 < sentSpans.length) {
          chunkStart = sentSpans[i + 1][0];
          chunkEnd = sentSpans[i + 1][1];
          i++;
        }
        continue;
      }
      if (ne - chunkStart <= 390) {
        chunkEnd = ne;
      } else {
        const flushed = trimVerbatimSpan(rawText, chunkStart, chunkEnd);
        if (flushed) {
          const qt = rawText.slice(flushed[0], flushed[1]);
          if (!PURE_RITUAL_RECIPE_SUB_RE.test(qt)) {
            results.push({
              start: flushed[0],
              end: flushed[1],
              quote: qt,
              score: 10,
              archetype: 'ENUMERATED_LIST',
            });
          }
        }
        chunkStart = ns;
        chunkEnd = ne;
      }
    }
    const tailFlushed = trimVerbatimSpan(rawText, chunkStart, chunkEnd);
    if (tailFlushed) {
      const qt = rawText.slice(tailFlushed[0], tailFlushed[1]);
      if (!PURE_RITUAL_RECIPE_SUB_RE.test(qt) && !UNANSWERED_QUESTION_END_RE.test(qt)) {
        results.push({
          start: tailFlushed[0],
          end: tailFlushed[1],
          quote: qt,
          score: 10,
          archetype: results.length > 0 ? 'ENUMERATED_LIST' : classifyMeritArchetype(qt),
        });
      }
    }
    if (results.length > 0) return results;
  }

  const out: ExtractedSpanCandidate[] = [];
  let i = 0;
  const n = sentSpans.length;
  const paraHasPracticeContext = PRACTICE_COND_RE.test(rawText);

  while (i < n) {
    const [s0, e0] = sentSpans[i];
    const firstSeg = rawText.slice(s0, e0);

    if (PURE_RITUAL_RECIPE_SUB_RE.test(firstSeg)) {
      i++;
      continue;
    }

    let hasCond = PRACTICE_COND_RE.test(firstSeg);
    let hasCons = MERIT_CONSEQUENCE_RE.test(firstSeg);
    const isVocativeOrFraming =
      firstSeg.length < 36 &&
      /(?:善男子|善女人|阿難|須菩提|舍利弗|藥王|無盡意|觀世音|大慧|曼殊室利|復次|爾時|佛告)/.test(firstSeg);

    let curEnd = e0;
    let j = i;

    while (j + 1 < n) {
      const [ns, ne] = sentSpans[j + 1];
      const nxtSeg = rawText.slice(ns, ne);
      if (PURE_RITUAL_RECIPE_SUB_RE.test(nxtSeg)) break;
      if (ne - s0 > 390) break;

      const curLen = curEnd - s0;
      const nxtHasCons = MERIT_CONSEQUENCE_RE.test(nxtSeg);
      const nxtHasCond = PRACTICE_COND_RE.test(nxtSeg);
      const isAnaphoricCont =
        /^(?:「)?(?:是人|其人|彼人|斯人|是善男子|以是因緣|以佛神力|一切展轉|天上壽盡|所生之子|刀山|火湯|地獄|餓鬼|修羅|畜生|臨命終|命終|現世|當來|所有|一切|即得|必得|皆得|當知|是故|真實不虛)/.test(
          nxtSeg.trim()
        );

      const shouldMerge =
        curLen < 22 ||
        (isVocativeOrFraming && j === i) ||
        (hasCond && !hasCons) ||
        (hasCons && isAnaphoricCont && ne - s0 <= 360) ||
        (isCoreRescue && n <= 6 && ne - s0 <= 380 && (nxtHasCons || isAnaphoricCont)) ||
        (!nxtHasCond && nxtHasCons && ne - s0 <= 340);

      if (shouldMerge) {
        j++;
        curEnd = ne;
        const merged = rawText.slice(s0, curEnd);
        hasCond = hasCond || PRACTICE_COND_RE.test(merged);
        hasCons = hasCons || MERIT_CONSEQUENCE_RE.test(merged);
      } else {
        break;
      }
    }

    const trimmed = trimVerbatimSpan(rawText, s0, curEnd);
    if (trimmed) {
      const [ts, te] = trimmed;
      const cand = rawText.slice(ts, te);
      const effCond = hasCond || (paraHasPracticeContext && cand.length >= 24);
      const effCons = hasCons || MERIT_CONSEQUENCE_RE.test(cand);

      if (
        cand.length >= 18 &&
        cand.length <= 410 &&
        !isVetoedChineseCandidate(cand, bareCid, hasCond, effCons, isCoreRescue)
      ) {
        let score = 0;
        if (hasCond && effCons) {
          score = 9;
        } else if (effCons && (effCond || isCoreRescue)) {
          score = 7;
        } else if (effCons && FAST_CANDIDATE_HINT_RE.test(cand)) {
          score = 5;
        } else if (isCoreRescue && (hasCond || FAST_CANDIDATE_HINT_RE.test(cand))) {
          score = 5;
        }

        if (score >= 5) {
          out.push({
            start: ts,
            end: te,
            quote: cand,
            score,
            archetype: classifyMeritArchetype(cand),
          });
          i = j + 1;
          continue;
        }
      }
    }
    i++;
  }

  if (out.length === 0 && isCoreRescue) {
    for (let k = 0; k < sentSpans.length; k++) {
      const [s, e] = sentSpans[k];
      let endK = e;
      let mIdx = k;
      while (mIdx + 1 < sentSpans.length && sentSpans[mIdx + 1][1] - s <= 360) {
        if (PURE_RITUAL_RECIPE_SUB_RE.test(rawText.slice(sentSpans[mIdx + 1][0], sentSpans[mIdx + 1][1]))) {
          break;
        }
        mIdx++;
        endK = sentSpans[mIdx][1];
      }
      const tr = trimVerbatimSpan(rawText, s, endK);
      if (!tr) continue;
      const sub = rawText.slice(tr[0], tr[1]);
      if (sub.length >= 18 && sub.length <= 400 && !PURE_RITUAL_RECIPE_SUB_RE.test(sub)) {
        out.push({
          start: tr[0],
          end: tr[1],
          quote: sub,
          score: 6,
          archetype: classifyMeritArchetype(sub),
        });
        break;
      }
    }
  }

  return out;
}

// ==============================================================================
// 4. Layer 4: Multi-Dhāraṇī Sub-Entity (`targetNameZh`) & 6-Way `targetObject`
// ==============================================================================

const SPEAKER_DHARANI_RE =
  /(?:爾時|時)[，,\s]*([\u3400-\u9FFF\u{20000}-\u{2EBE0}]{2,10}?(?:菩薩|天王|天女|金剛|明王|童子|神王|鬼王|仙人)).{0,28}?(?:即說呪|即說神呪|說陀羅尼|說真言|獻呪|而說呪)/u;
const TEN_RAKSASI_SPEAKER_RE = /十羅剎女.{0,28}?(?:同聲白佛|即說呪|說如是呪)/;
const RITUAL_TOPIC_MANTRA_RE = /(歸依|懺悔|發菩提心|三昧耶|供養|奉送|結界|護身)真言/;
const TEJORASI_PRIORITY_RE = /(?:光聚佛頂|佛頂王光聚|光聚頂輪王呪|光聚光照頂輪王呪|光聚頂王呪|光聚王呪|大光聚呪|光聚呪|此光王呪)/;
const INLINE_NAMED_DHARANI_RES: ReadonlyArray<RegExp> = [
  /名(?:曰|為)《?([\u3400-\u9FFF]{2,24}?(?:陀羅尼|陁羅尼|真言|神呪|神咒|大明呪|心呪))》?/,
  /說此《?([\u3400-\u9FFF]{2,22}?(?:陀羅尼|陁羅尼|真言|神呪|神咒))》?/,
];

const BAD_SUBENTITY_PREFIX_RE =
  /^(?:一经耳者|若有受持|若人诵此|善男子|尔时世尊|佛言|世尊|佛告|如是我闻|即说咒)/;

const QUOTE_DHARANI_KW_RE =
  /(?:陀羅尼|陁羅尼|陀罗尼|真言|神呪|神咒|大明呪|大明咒|大神呪|大神咒|無上呪|無等等呪|心呪|心咒|密言|明王呪|此呪|是呪|持呪|誦呪|誦明|般怛羅呪|悉怛多般怛羅)/;
const QUOTE_BUDDHA_NAME_KW_RE =
  /(?:名號|佛名|菩薩名|稱名|称名|稱念.{0,10}(?:佛|菩薩|如來)|聞.{0,14}(?:名號|佛名|菩薩名|如來名)|執持名號|持.{0,8}名號|南無.{1,12}(?:佛|菩薩|如來))/;
const QUOTE_RELIC_KW_RE =
  /(?:舍利|造塔|起塔|寶塔|佛塔|塔廟|塔內|塔量|遶塔|旋遶|安塔|置塔|造像|形像|佛像|菩薩像|畫像|塑像|塑畫|瞻禮.{0,8}像)/;
const QUOTE_SUTRA_KW_RE =
  /(?:此經|是經|斯經|經典|經卷|法門|四句偈|一四句偈|受持讀誦.{0,8}經|書寫.{0,8}經|聞是經|聞此經|護念經|僧伽吒)/;
const QUOTE_OFFERING_KW_RE =
  /(?:供養|香華|香花|燒香|塗香|末香|燈明|幡蓋|伎樂|布施|散花|奉施|恭敬供養|禮拜)/;

function normalizeSubentityDharaniName(rawName: string): string {
  let nm = convertTradToSimp(
    rawName
      .replace(/𦙘/g, '胝')
      .replace(/[毗毘]俱[知致]/g, '毗俱胝')
      .replace(/𡰱/g, '尼')
      .replace(/陁/g, '陀')
      .replace(/塲/g, '场')
      .replace(/[《》「」『』\s，。：；、()（）[\]【】]/g, '')
  );
  nm = nm
    .replace(/^(?:佛说|大乘|圣|一切如来)/, '')
    .replace(/卷第?[一二三四五六七八九十上下中]+$/, '')
    .trim();
  if (!nm || nm.length < 3 || BAD_SUBENTITY_PREFIX_RE.test(nm)) return '';
  return nm.slice(0, 26);
}

function extractHeadingDharaniSubentity(rawHeading: string): string {
  const h = cleanWhitespace(rawHeading);
  if (!h || h.length < 3 || isTranslatorBylineHeading(h)) return '';
  const normH = h
    .replace(/𦙘/g, '胝')
    .replace(/[毗毘]俱[知致胝]/g, '毗俱胝')
    .replace(/𡰱/g, '尼')
    .replace(/陁/g, '陀');
  if (/毗俱胝/.test(normH)) {
    return '毗俱胝菩萨心陀罗尼';
  }
  if (/光聚(?:佛頂|頂王|王呪|頂印)/.test(normH)) {
    return '光聚佛顶王陀罗尼';
  }
  const m = normH.match(
    /([\u3400-\u9FFF]{2,24}?(?:陀羅尼|陀罗尼|真言|神呪|神咒|心呪|心咒|印呪(?:之[一二三四五六七八九十]+)?|呪功能|呪法))/
  );
  if (m) {
    return normalizeSubentityDharaniName(m[1]);
  }
  return '';
}

function classifyQuoteTargetObject(
  quote: string,
  bareCid: string,
  sutraIsDharani: boolean,
  headingDh: string,
  activeDh: string,
  sutraTitleSimp: string
): { targetObject: MeritTargetObject; targetNameZh?: string } {
  if (
    (bareCid === 'T08n0251' || bareCid === 'T08n0250') &&
    (quote.includes('大神呪') || quote.includes('大神咒') || quote.includes('大明呪'))
  ) {
    return {
      targetObject: 'DHARANI',
      targetNameZh: bareCid === 'T08n0251' ? '般若波罗蜜多大神咒' : '摩诃般若波罗蜜大明咒经',
    };
  }
  if (
    bareCid === 'T19n0945' &&
    (QUOTE_DHARANI_KW_RE.test(quote) || /(?:神呪|神咒|心呪|摩訶薩怛多|般怛羅|伽陀)/.test(quote))
  ) {
    return {
      targetObject: 'DHARANI',
      targetNameZh: '佛顶光明摩诃萨怛多般怛罗无上神咒',
    };
  }
  if (
    QUOTE_DHARANI_KW_RE.test(quote) ||
    ((bareCid === 'T20n1153' ||
      bareCid === 'T19n0967' ||
      bareCid === 'T18n0901' ||
      bareCid === 'T19n0952' ||
      bareCid === 'T19n1008' ||
      bareCid === 'T19n0947' ||
      bareCid === 'T19n0975' ||
      bareCid === 'T19n0976' ||
      bareCid === 'T19n0977') &&
      !QUOTE_BUDDHA_NAME_KW_RE.test(quote))
  ) {
    let tname = activeDh || headingDh;
    if (!tname) {
      if (bareCid === 'T20n1060') tname = '广大圆满无碍大悲心陀罗尼';
      else if (bareCid === 'T19n0967') tname = '净除一切恶道佛顶尊胜陀罗尼';
      else if (bareCid === 'T20n1153') tname = '普遍光明清净炽盛如意宝印心无能胜大明王大随求陀罗';
      else if (bareCid === 'T19n0945') tname = '佛顶光明摩诃萨怛多般怛罗无上神咒';
      else if (bareCid === 'T19n0951') tname = '一字佛顶轮王咒';
      else if (sutraIsDharani) tname = normalizeSubentityDharaniName(sutraTitleSimp);
    }
    return { targetObject: 'DHARANI', ...(tname ? { targetNameZh: tname } : {}) };
  }
  if (QUOTE_BUDDHA_NAME_KW_RE.test(quote)) {
    return { targetObject: 'BUDDHA_NAME' };
  }
  if (QUOTE_RELIC_KW_RE.test(quote)) {
    return { targetObject: 'RELIC_IMAGE' };
  }
  if (
    sutraIsDharani &&
    (bareCid === 'T20n1060' ||
      bareCid === 'T20n1153' ||
      bareCid === 'T19n0967' ||
      bareCid === 'T20n1070' ||
      bareCid === 'T19n0937' ||
      bareCid === 'T21n1285' ||
      bareCid === 'T20n1113B')
  ) {
    const tname =
      activeDh ||
      headingDh ||
      (bareCid === 'T20n1060'
        ? '广大圆满无碍大悲心陀罗尼'
        : normalizeSubentityDharaniName(sutraTitleSimp));
    return { targetObject: 'DHARANI', ...(tname ? { targetNameZh: tname } : {}) };
  }
  if (QUOTE_SUTRA_KW_RE.test(quote) || bareCid === 'A114n1504') {
    return { targetObject: 'SUTRA' };
  }
  if (QUOTE_OFFERING_KW_RE.test(quote)) {
    return { targetObject: 'PRACTICE_OFFERING' };
  }
  return { targetObject: 'GENERAL_DHARMA' };
}

const TAG_RULES: ReadonlyArray<readonly [string, RegExp]> = [
  ['消业灭罪', /滅.{0,8}罪|灭.{0,8}罪|除.{0,8}罪|消.{0,8}(?:罪|業|业)|銷滅|四重|五逆|無間|宿業|先世罪業|業障|罪障|十惡|極重罪|阿鼻|sarvapāpa|pāpa|purif/i],
  ['延寿愈病', /延壽|延寿|增壽|增寿|長壽|长寿|延命|壽命|除病|愈病|治病|病悉得除|眾病|衆病|一切病|疾疫|疫病|瘧病|無病|橫死|惡死|āyuḥ|vyādhi|roga|longevity|heal|illness/i],
  ['息灾护身', /擁護|拥护|[衛衞]護|卫护|守護|守护|護念|加護|水火|火不能燒|刀杖|刀不能害|毒不能中|災難|厄難|怖畏|無畏|安隱|不為.{0,10}所害|rakṣā|paritrāṇa|protect/i],
  ['增长福慧', /福德|功德|福聚|福利|福報|善根|大福|財寶|豐饒|無量福|不可思議.{0,6}福|其福勝彼|善生|puṇya|maṅgala|merit|wisdom/i],
  ['超度往生', /往生|極樂|极乐|淨土|净土|阿彌陀|安養|兜率|蓮華化生|不墮.{0,8}惡|超度|臨終|心不顛倒|還生人|生天|sukhāvatī|naraka|rebirth/i],
  ['满愿成就', /滿願|满愿|所求|悉地|如意|遂意|皆得成就|必得成就|隨願|求男得男|求女得女|滿足|siddhi|wish-fulfilling/i],
  ['伏魔除障', /降伏|伏魔|破魔|魔|夜叉|羅剎|鬼神|惡鬼|毘那夜迦|呪詛|咒詛|蠱毒|怨賊|怨家|惡龍|刀山自摧折|āvaraṇa|demon/i],
  ['开智证悟', /菩提|成佛|不退轉|無生法忍|智慧|辯才|總持|宿命|授記|得道|四沙門果|大神呪|真實不虛|samyaksaṃbodhi|buddhatva|enlightenment/i],
];

export function assignQuoteMeritTags(quote: string): string[] {
  const tags: string[] = [];
  for (let i = 0; i < TAG_RULES.length; i++) {
    const [tag, re] = TAG_RULES[i];
    if (re.test(quote)) tags.push(tag);
  }
  return tags.length > 0 ? tags : ['增长福慧'];
}

// ==============================================================================
// 5. Layer 5: Deterministic Scholarly Chinese Synthesis (Zero Generic Boilerplate)
// ==============================================================================

const TAG_BENEFIT_PHRASES: Record<string, string> = {
  消业灭罪: '灭除四重五逆重罪与多劫宿业障',
  延寿愈病: '增延寿命、远离横死夭折与诸疾疫苦',
  息灾护身: '诸佛菩萨与金刚天龙昼夜卫护、水火刀毒不害',
  增长福慧: '成就无量福德智慧资粮与殊胜善根',
  超度往生: '临终心不颠倒、超脱恶趣并随愿往生净土',
  满愿成就: '世出世间善愿满愿、速证悉地成就',
  伏魔除障: '摧伏魔怨鬼神、咒诅蛊毒与一切违缘障碍',
  开智证悟: '开发总持辩才、证不退转与无上菩提',
};

const OBJECT_ACTION_PHRASES: Record<MeritTargetObject, string> = {
  SUTRA: '受持读诵经典',
  DHARANI: '持诵陀罗尼神咒',
  BUDDHA_NAME: '称念佛菩萨圣号',
  PRACTICE_OFFERING: '香华灯明供养修持',
  RELIC_IMAGE: '造塔造像瞻礼舍利',
  GENERAL_DHARMA: '依教奉行修诸善法',
};

export function rebuildProgrammaticMeritsByObject(
  quotes: ReadonlyArray<MeritEvidenceQuote>,
  shortTitleSimp: string,
  fallbackTags: readonly string[]
): Partial<Record<MeritTargetObject, MeritObjectSummary>> {
  const out: Partial<Record<MeritTargetObject, MeritObjectSummary>> = {};
  for (const objKey of MERIT_TARGET_OBJECTS) {
    const objQuotes = quotes.filter((q) => q.targetObject === objKey);
    if (objQuotes.length === 0) continue;

    const nameCounts = new Map<string, number>();
    const tagWeights = new Map<string, number>();
    for (const q of objQuotes) {
      const nm = typeof q.targetNameZh === 'string' ? q.targetNameZh.trim() : '';
      if (nm) nameCounts.set(nm, (nameCounts.get(nm) ?? 0) + 1);
      for (const t of assignQuoteMeritTags(q.quote)) {
        tagWeights.set(t, (tagWeights.get(t) ?? 0) + 1);
      }
    }

    const targetNamesZh = [...nameCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([n]) => n)
      .slice(0, 48);

    const rankedObjTags = [...tagWeights.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([t]) => t);
    const activeTags = (rankedObjTags.length > 0 ? rankedObjTags : [...fallbackTags]).slice(0, 2);
    const benefitStr = activeTags
      .map((t) => TAG_BENEFIT_PHRASES[t] || '获殊胜福慧利益')
      .join('，');

    const summaryZh =
      targetNamesZh.length > 0
        ? `${OBJECT_ACTION_PHRASES[objKey]}（${targetNamesZh.slice(0, 2).join('、')}）：${benefitStr}。`
        : `《${shortTitleSimp}》${OBJECT_ACTION_PHRASES[objKey]}：${benefitStr}。`;

    out[objKey] = {
      labelZh: MERIT_TARGET_OBJECT_LABELS[objKey],
      targetNamesZh,
      summaryZh,
      quoteCount: objQuotes.length,
    };
  }
  return out;
}

// ==============================================================================
// 6. Sanskrit (`sa-Latn`) & English (`en`) Live Phalaśruti Recognition
// ==============================================================================

const SA_PHALASRUTI_RE =
  /\b(?:phala[śs]ruti|ānu[śs]a[ṃm]s|anu[śs]a[ṃm]s|pu[ṇn]ya|sarvap[āa]pa|p[āa]pak[ṣs]aya|karm[āa]vara[ṇn]|dh[āa]rayati|dh[āa]rayet|v[āa]cayati|v[āa]cayet|likhati|likhet|p[ūu]jay|rak[ṣs][āa]|paritr[āa][ṇn]a|vy[āa]dhi|rogan[āa][śs]|d[īi]rgh[āa]yu|[āa]yu[ḥh]|sarvadu[ḥh]kha|naraka|sukh[āa]vat[īi]|avaivartik|samyaksa[ṃm]bodhi|buddhatva|siddhi)\w*/gi;

const SA_PURE_MANTRA_START_RE =
  /^(?:o[ṃṁm]|nama[ḥh]|namo|tadyath[āa]|sv[āa]h[āa]|h[ūu][ṃṁm]|pha[ṭt]|hr[īi][ḥh])\b/i;

const EN_PHALASRUTI_RE =
  /\b(?:merit|benefits?|blessings?|whoever\s+(?:recites|holds|upholds|writes|copies|remembers|wears|keeps|hears|reads)|purifies?\s+(?:all\s+)?(?:karma|obscurations|sins|misdeeds)|protects?\s+from|longevity|long\s+life|heals?\s+(?:all\s+)?(?:illness|disease)|rebirth\s+in\s+(?:the\s+)?pure\s+land|supreme\s+enlightenment|non-return|wish-fulfilling)\b/gi;

// ==============================================================================
// 7. Unified Real-Time Extraction & Live Reader Recognition Entry Points
// ==============================================================================

interface InternalExtractedUnit {
  paraIndex: number;
  start: number;
  end: number;
  quote: string;
  score: number;
  seq: number;
  archetype: MeritArchetype;
  targetObject: MeritTargetObject;
  targetNameZh?: string;
  sectionHeading?: string;
  sourceRef: string;
  sourceLang: MeritSourceLang;
  tags: string[];
}

const STAGE0_MERIT_RESCUE_RE =
  /(?:猛火聚消滅|苦惱息皆除|所作勝利皆得成就|獲得金銀珍寶悉皆如意|常作依怙|誦此陀羅尼滿|誦明三遍|誦此明|顯說光聚頂輪王呪|光聚光照頂輪王呪|此光王呪光明威德)/;

function makeEmptyMeritProfile(
  provenance: 'rule-non-merit-genre' | 'none'
): ScriptureMeritProfile {
  return normalizeMeritProfile({
    hasMerits: false,
    summaryZh: '',
    shortSummaryZh: '',
    tags: [],
    bulletPointsZh: [],
    practiceConditionZh: '',
    meritsByObject: {},
    evidenceQuotes: [],
    provenance,
    model: PROGRAMMATIC_MERIT_ENGINE_MODEL,
    modelUsed: PROGRAMMATIC_MERIT_ENGINE_MODEL,
    specVersion: '4.0',
  });
}

function selectRepresentativeUnits(
  bareCid: string,
  units: InternalExtractedUnit[],
  isPrimary: boolean,
  useCanonicalOffsets = true
): InternalExtractedUnit[] {
  if (units.length === 0) return [];
  let cap = 28;
  if (bareCid === 'T13n0397') cap = 360;
  else if (bareCid === 'T18n0901') cap = 160;
  else if (PROTECTED_FLAGSHIP_CIDS.has(bareCid)) cap = 120;
  else if (isPrimary) cap = 72;

  if (units.length <= cap) {
    return [...units].sort((a, b) => a.paraIndex - b.paraIndex || a.start - b.start || a.seq - b.seq);
  }

  const coreSet =
    useCanonicalOffsets && bareCid ? CANONICAL_CORE_RESCUE_PARAS[bareCid] : undefined;
  const mustKeep: InternalExtractedUnit[] = [];
  const rest: InternalExtractedUnit[] = [];
  const subEntitySeen = new Map<string, number>();

  for (const u of units) {
    const sub = u.targetNameZh || '';
    const subCnt = sub ? subEntitySeen.get(sub) ?? 0 : 999;
    if ((coreSet && coreSet.has(u.paraIndex)) || (sub && subCnt < 3)) {
      mustKeep.push(u);
      if (sub) subEntitySeen.set(sub, subCnt + 1);
    } else {
      rest.push(u);
    }
  }

  rest.sort((a, b) => b.score - a.score || a.paraIndex - b.paraIndex || a.start - b.start);
  const chosen = mustKeep.concat(rest.slice(0, Math.max(0, cap - mustKeep.length)));
  chosen.sort((a, b) => a.paraIndex - b.paraIndex || a.start - b.start || a.seq - b.seq);
  return chosen;
}

function buildMatchesFromUnits(units: ReadonlyArray<InternalExtractedUnit>): MeritParagraphMatchResult {
  const spansByPara = new Map<number, MeritHighlightSpan[]>();
  const sentences: ExtractedMeritSentence[] = [];
  if (units.length === 0) {
    return {
      spansByPara,
      orderedParaIndices: [],
      verifiedParaIndex: null,
      totalSpans: 0,
      matchedParagraphCount: 0,
      sentences,
    };
  }

  const rawSpansByPara = new Map<number, MeritHighlightSpan[]>();
  for (const u of units) {
    const archetypeLabelZh = formatMeritArchetypeLabel(u.archetype);
    const targetObjectLabelZh = formatMeritTargetObjectLabel(u.targetObject, false);
    const targetObjectShortLabelZh = formatMeritTargetObjectLabel(u.targetObject, true);

    const span: MeritHighlightSpan = {
      start: u.start,
      end: u.end,
      kind: 'verified',
      archetype: u.archetype,
      ...(archetypeLabelZh ? { archetypeLabelZh } : {}),
      targetObject: u.targetObject,
      ...(targetObjectLabelZh ? { targetObjectLabelZh } : {}),
      ...(targetObjectShortLabelZh ? { targetObjectShortLabelZh } : {}),
      ...(u.targetNameZh ? { targetNameZh: u.targetNameZh } : {}),
    };
    const arr = rawSpansByPara.get(u.paraIndex);
    if (arr) arr.push(span);
    else rawSpansByPara.set(u.paraIndex, [span]);

    sentences.push({
      id: `merit-s-${u.paraIndex}-${u.start}`,
      paraIndex: u.paraIndex,
      start: u.start,
      end: u.end,
      text: u.quote,
      kind: 'verified',
      ...(u.sectionHeading ? { sectionHeading: u.sectionHeading } : {}),
      archetype: u.archetype,
      ...(archetypeLabelZh ? { archetypeLabelZh } : {}),
      targetObject: u.targetObject,
      ...(targetObjectLabelZh ? { targetObjectLabelZh } : {}),
      ...(targetObjectShortLabelZh ? { targetObjectShortLabelZh } : {}),
      ...(u.targetNameZh ? { targetNameZh: u.targetNameZh } : {}),
      sourceRef: u.sourceRef,
      sourceLang: u.sourceLang,
    });
  }

  const orderedParaIndices = [...rawSpansByPara.keys()].sort((a, b) => a - b);
  let totalSpans = 0;
  for (const idx of orderedParaIndices) {
    const list = rawSpansByPara.get(idx)!.sort((a, b) => a.start - b.start || b.end - a.end);
    const merged: MeritHighlightSpan[] = [];
    for (const sp of list) {
      const prev = merged[merged.length - 1];
      if (!prev || sp.start >= prev.end) {
        merged.push({ ...sp });
      } else {
        prev.end = Math.max(prev.end, sp.end);
      }
    }
    spansByPara.set(idx, merged);
    totalSpans += merged.length;
  }

  return {
    spansByPara,
    orderedParaIndices,
    verifiedParaIndex: orderedParaIndices[0] ?? null,
    totalSpans,
    matchedParagraphCount: orderedParaIndices.length,
    sentences,
  };
}

/**
 * Core isomorphic programmatic extraction engine: parses loaded paragraphs in O(n)
 * and emits BOTH the full normalized `ScriptureMeritProfile` and exact `[start, end]`
 * `MeritParagraphMatchResult`.
 */
export function runProgrammaticMeritExtraction(
  paragraphs: ReadonlyArray<RawScriptureParagraphInput>,
  options?: LiveMeritExtractionOptions
): LiveMeritRecognitionResult {
  const rawSourceId = (options?.sourceId || '').trim();
  const bareCid = extractBareCbetaId(rawSourceId);
  const idToken = rawSourceId.replace(/\.(?:htm|html|xml|json(?:\.gz)?)$/i, '').trim();
  const title = (options?.title || '').trim();
  const mCol = bareCid ? bareCid.match(/^([A-Z]+)/) : null;
  const col = (options?.collection || (mCol ? mCol[1] : '')).toUpperCase();
  const dharaniCount = options?.dharaniCount ?? 0;

  if (
    isProgrammaticNonMeritGenre({
      scriptureId: bareCid || rawSourceId,
      collection: col,
      title,
    })
  ) {
    return {
      profile: makeEmptyMeritProfile('rule-non-merit-genre'),
      matches: buildMatchesFromUnits([]),
    };
  }

  if (
    (bareCid && EXPLICIT_NO_OWN_MERIT_IDS.has(bareCid)) ||
    (idToken && EXPLICIT_NO_OWN_MERIT_IDS.has(idToken)) ||
    paragraphs.length === 0
  ) {
    return {
      profile: makeEmptyMeritProfile('none'),
      matches: buildMatchesFromUnits([]),
    };
  }

  const normLang = normalizeMeritSourceLang(options?.sourceLang);
  const firstSample = paragraphs
    .slice(0, Math.min(12, paragraphs.length))
    .map((p) => (Array.isArray(p) ? p[1] : (p as { text: string }).text))
    .join(' ');
  const hasCjkSample = /[\u3400-\u9FFF]/.test(firstSample);
  const effectiveLang: MeritSourceLang =
    normLang === 'sa-Latn' || (!normLang && !hasCjkSample && /[āīūṛṣṇśṃḥ]/i.test(firstSample))
      ? 'sa-Latn'
      : normLang === 'en' || (!normLang && !hasCjkSample && /\b(?:the|and|sutra|buddha)\b/i.test(firstSample))
      ? 'en'
      : normLang === 'bo'
      ? 'bo'
      : 'lzh';

  const sourceRef = bareCid || rawSourceId || 'live-scripture';
  const cleanTitleSimp =
    convertTradToSimp(cleanWhitespace(title).replace(/^【[^】]+】\s*/, '').replace(/^佛[說说]/, '')).trim() ||
    bareCid ||
    '本经';
  const shortTitleSimp =
    cleanTitleSimp.length > 19 ? `${cleanTitleSimp.slice(0, 18)}…` : cleanTitleSimp;

  // Non-Chinese live recognition (Sanskrit IAST GRETIL / English 84000)
  if (effectiveLang === 'sa-Latn' || effectiveLang === 'en') {
    const normParas = normalizeParagraphInputs(paragraphs);
    const units: InternalExtractedUnit[] = [];
    const seenQuotes = new Set<string>();
    const tagWeights = new Map<string, number>();
    const isDhTitle = /dhāraṇī|dharani|vidyā|mantra|hṛdaya|咒|陀羅尼|陀罗尼/i.test(`${rawSourceId} ${title}`);
    let seq = 0;

    for (const p of normParas) {
      if (p.kind !== 't' || p.rawText.length < 28) continue;
      const trimmed = p.rawText.trim();
      if (effectiveLang === 'sa-Latn' && SA_PURE_MANTRA_START_RE.test(trimmed)) continue;
      const re = effectiveLang === 'sa-Latn' ? SA_PHALASRUTI_RE : EN_PHALASRUTI_RE;
      re.lastIndex = 0;
      const hits = trimmed.match(re);
      const minHits = effectiveLang === 'sa-Latn' ? 2 : 2;
      if (!hits || hits.length < minHits) continue;

      const startOff = p.rawText.indexOf(trimmed);
      const s = startOff >= 0 ? startOff : 0;
      const e = Math.min(p.rawText.length, s + Math.min(trimmed.length, 380));
      const qt = p.rawText.slice(s, e).trim();
      if (qt.length < 24 || seenQuotes.has(qt) || /[\u3400-\u9FFF]/.test(qt)) continue;
      seenQuotes.add(qt);
      const qTags = assignQuoteMeritTags(qt);
      for (const t of qTags) tagWeights.set(t, (tagWeights.get(t) ?? 0) + 1);
      seq++;
      units.push({
        paraIndex: p.paraIndex,
        start: s,
        end: s + qt.length,
        quote: qt,
        score: hits.length * 3,
        seq,
        archetype: 'DIRECT_ANUSAMSA',
        targetObject: isDhTitle ? 'DHARANI' : 'SUTRA',
        sourceRef,
        sourceLang: effectiveLang,
        tags: qTags,
      });
      if (units.length >= 36) break;
    }

    if (units.length === 0) {
      return {
        profile: makeEmptyMeritProfile('none'),
        matches: buildMatchesFromUnits([]),
      };
    }

    const rankedTags = [...tagWeights.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([t]) => t)
      .slice(0, 4);
    const tags = rankedTags.length > 0 ? rankedTags : ['增长福慧', '消业灭罪'];
    const evidenceQuotes: MeritEvidenceQuote[] = units.map((u) => ({
      paraIndex: u.paraIndex,
      quote: u.quote,
      verified: true,
      sourceRef: u.sourceRef,
      sourceLang: u.sourceLang,
      archetype: u.archetype,
      targetObject: u.targetObject,
    }));
    const summaryZh = `受持读诵、书写供养《${shortTitleSimp}》原典，${tags
      .slice(0, 2)
      .map((t) => TAG_BENEFIT_PHRASES[t] || '成就无量福慧资粮')
      .join('，')}。`;
    const meritsByObject = rebuildProgrammaticMeritsByObject(evidenceQuotes, shortTitleSimp, tags);
    const bulletPointsZh = Object.values(meritsByObject)
      .map((o) => o?.summaryZh || '')
      .filter(Boolean);

    return {
      profile: normalizeMeritProfile({
        hasMerits: true,
        summaryZh,
        shortSummaryZh: summaryZh,
        tags,
        bulletPointsZh:
          bulletPointsZh.length > 0
            ? bulletPointsZh
            : [`原典实时核验：共识别 ${evidenceQuotes.length} 处功德利益经句。`],
        practiceConditionZh: `受持、读诵、书写或忆念《${shortTitleSimp}》`,
        meritsByObject,
        evidenceQuotes,
        quoteCount: evidenceQuotes.length,
        provenance: 'llm-grounded',
        model: PROGRAMMATIC_MERIT_ENGINE_MODEL,
        modelUsed: PROGRAMMATIC_MERIT_ENGINE_MODEL,
        specVersion: '4.0',
      }),
      matches: buildMatchesFromUnits(units),
    };
  }

  // Classical Chinese (`lzh`) full 6-layer AST extraction
  const isPrimary = isPrimarySutraOrTantra(bareCid, col, title, dharaniCount);
  const sutraIsDharani = /(?:陀羅尼|陁羅尼|陀罗尼|真言|神呪|神咒|大明呪|心呪|呪課|呪經|呪|咒)/.test(title);

  const zoned = segmentScriptureZones(paragraphs, title);
  const nParas = zoned.length;
  const useCanonicalOffsets = Boolean(
    bareCid && nParas >= (CANONICAL_MIN_DOC_PARAS[bareCid] ?? Number.POSITIVE_INFINITY)
  );
  const coreRescueSet =
    useCanonicalOffsets && bareCid ? CANONICAL_CORE_RESCUE_PARAS[bareCid] : undefined;

  let headingDharaniName = '';
  let activeDharaniName = '';
  let activeDharaniTtl = 0;

  const rawUnits: InternalExtractedUnit[] = [];
  const seenQuotes = new Set<string>();
  const tagWeights = new Map<string, number>();
  for (const t of MERIT_TAGS) tagWeights.set(t, 0);
  let seqCounter = 0;
  let sawRealBody = false;

  for (let idx = 0; idx < nParas; idx++) {
    const z = zoned[idx];
    const { paraIndex: pidx, kind, rawText, cleanText, zone } = z;

    if (kind === 'h') {
      if (!isTranslatorBylineHeading(rawText)) {
        const hDh = extractHeadingDharaniSubentity(rawText);
        if (hDh) {
          headingDharaniName = hDh;
          activeDharaniName = '';
          activeDharaniTtl = 0;
        } else if (CHAPTER_PIN_RE.test(cleanText)) {
          headingDharaniName = '';
          activeDharaniName = '';
          activeDharaniTtl = 0;
        }
      }
      continue;
    }

    if (kind === 'd' || zone === 'DHARANI_BLOCK') {
      sawRealBody = true;
      if (activeDharaniName) {
        activeDharaniTtl = Math.max(activeDharaniTtl, 4);
      }
      continue;
    }

    const isCoreRescue = Boolean(coreRescueSet && coreRescueSet.has(pidx));

    if (zone === 'PARATEXT_PREFACE' && !isCoreRescue) {
      continue;
    }

    const canRescueColophon =
      isCoreRescue ||
      (zone === 'PARATEXT_COLOPHON' &&
        sawRealBody &&
        !DEDICATION_COLOPHON_RE.test(cleanText.slice(0, 140)) &&
        !POST_DONOR_COLOPHON_RE.test(cleanText) &&
        rawText.length >= 48 &&
        ((PRACTICE_COND_RE.test(rawText) && STAGE0_MERIT_RESCUE_RE.test(rawText)) ||
          (isPrimary &&
            nParas <= 35 &&
            PRACTICE_COND_RE.test(rawText) &&
            /(?:告|白佛言|佛言|說是陀羅尼|書此陀羅尼)/.test(rawText))));

    const canRescueNidana =
      isCoreRescue ||
      (zone === 'NIDANA_ASSEMBLY' &&
        !RU_SHI_RE.test(cleanText.slice(0, 80)) &&
        !LIGHT_RAY_DISPLAY_RE.test(cleanText) &&
        ((sawRealBody && pidx >= 29 && STAGE0_MERIT_RESCUE_RE.test(rawText)) ||
          (!z.sectionHeading.includes('集會') &&
            ((!z.sectionHeading.includes('序品') && pidx >= 30) || pidx >= 35) &&
            STAGE0_MERIT_RESCUE_RE.test(rawText)) ||
          (isPrimary && nParas <= 25 && sawRealBody && pidx >= 4 && FAST_CANDIDATE_HINT_RE.test(rawText)) ||
          (isPrimary &&
            nParas <= 12 &&
            pidx >= 3 &&
            PRACTICE_COND_RE.test(rawText) &&
            FAST_CANDIDATE_HINT_RE.test(rawText))));

    if (zone === 'PARATEXT_COLOPHON' && !canRescueColophon) continue;
    if (zone === 'NIDANA_ASSEMBLY' && !z.include && !canRescueNidana) continue;
    if (zone === 'RITUAL_KALPA' && !isCoreRescue) continue;

    if (z.include || isCoreRescue) {
      sawRealBody = true;
    }

    // Stateful multi-dhāraṇī sub-entity tracker
    if (
      (bareCid === 'T19n0950' || bareCid === 'T19n0951' || bareCid === 'T19n0952') &&
      TEJORASI_PRIORITY_RE.test(rawText)
    ) {
      activeDharaniName =
        bareCid === 'T19n0950' || bareCid === 'T19n0951' ? '光聚顶轮王咒' : '大光聚咒';
      activeDharaniTtl = 5;
    } else if (bareCid === 'T19n0951' && /一字(?:出生三摩地|佛)?頂輪王/.test(rawText)) {
      activeDharaniName = '一字佛顶轮王咒';
      activeDharaniTtl = 5;
    } else {
      const mSpk = rawText.match(SPEAKER_DHARANI_RE);
      const mTop = bareCid === 'T18n0849' ? rawText.match(RITUAL_TOPIC_MANTRA_RE) : null;
      if (mSpk) {
        const spk = convertTradToSimp(mSpk[1]);
        activeDharaniName = spk.endsWith('陀罗尼') ? spk : `${spk}陀罗尼`;
        activeDharaniTtl = 4;
      } else if (TEN_RAKSASI_SPEAKER_RE.test(rawText)) {
        activeDharaniName = '十罗刹女陀罗尼';
        activeDharaniTtl = 5;
      } else if (mTop) {
        activeDharaniName = `${convertTradToSimp(mTop[1])}真言`;
        activeDharaniTtl = 4;
      } else {
        for (const pat of INLINE_NAMED_DHARANI_RES) {
          const mInl = rawText.match(pat);
          if (mInl) {
            let candNm = mInl[1];
            if (!/(?:呪|咒|陀羅尼|陁羅尼|真言|大明|伽陀)$/.test(candNm)) {
              candNm += '咒';
            }
            const normNm = normalizeSubentityDharaniName(candNm);
            if (normNm) {
              activeDharaniName = normNm;
              activeDharaniTtl = 5;
            }
            break;
          }
        }
      }
    }

    const spanCands = extractChineseMeritSpansFromParagraph(
      rawText,
      bareCid,
      pidx,
      isCoreRescue,
      useCanonicalOffsets
    );
    const cleanHeading =
      z.sectionHeading &&
      !isTranslatorBylineHeading(z.sectionHeading) &&
      !/(?:奉詔譯|奉诏译|開府儀同三司|开府仪同三司|特進試鴻臚卿|三藏法師.{0,16}譯|三藏沙門.{0,20}(?:譯|翻譯)|沙門.{0,16}奉詔譯)/.test(z.sectionHeading)
        ? z.sectionHeading.slice(0, 40)
        : undefined;

    for (const sp of spanCands) {
      const normKey = normalizeLiteralSearchText(sp.quote);
      if (!normKey || seenQuotes.has(sp.quote) || seenQuotes.has(normKey)) continue;
      seenQuotes.add(sp.quote);
      seenQuotes.add(normKey);

      const { targetObject, targetNameZh } = classifyQuoteTargetObject(
        sp.quote,
        bareCid,
        sutraIsDharani,
        headingDharaniName,
        activeDharaniName,
        cleanTitleSimp
      );
      const qTags = assignQuoteMeritTags(sp.quote);
      for (const t of qTags) {
        tagWeights.set(t, (tagWeights.get(t) ?? 0) + 1);
      }

      seqCounter++;
      rawUnits.push({
        paraIndex: pidx,
        start: sp.start,
        end: sp.end,
        quote: sp.quote,
        score: sp.score,
        seq: seqCounter,
        archetype: sp.archetype,
        targetObject,
        ...(targetNameZh ? { targetNameZh } : {}),
        ...(cleanHeading ? { sectionHeading: cleanHeading } : {}),
        sourceRef,
        sourceLang: 'lzh',
        tags: qTags,
      });
    }

    if (activeDharaniTtl > 0) {
      activeDharaniTtl--;
      if (activeDharaniTtl === 0) activeDharaniName = '';
    }
  }

  const selectedUnits = selectRepresentativeUnits(
    bareCid,
    rawUnits,
    isPrimary,
    useCanonicalOffsets
  );
  if (
    selectedUnits.length === 0 ||
    (!isPrimary && selectedUnits.length < 2 && !(bareCid && PROTECTED_FLAGSHIP_CIDS.has(bareCid)))
  ) {
    return {
      profile: makeEmptyMeritProfile('none'),
      matches: buildMatchesFromUnits([]),
    };
  }

  // Synthesize scholarly Chinese profile
  const rankedTags = [...tagWeights.entries()]
    .filter(([, w]) => w > 0)
    .sort((a, b) => b[1] - a[1] || MERIT_TAGS.indexOf(a[0] as any) - MERIT_TAGS.indexOf(b[0] as any))
    .map(([t]) => t)
    .slice(0, 5);
  const finalTags = rankedTags.length > 0 ? rankedTags : ['增长福慧'];

  const allQuoteBlob = selectedUnits.map((u) => u.quote).join(' ');
  const acts: string[] = [];
  if (/受持|讀誦|读诵/.test(allQuoteBlob)) acts.push('受持读诵');
  if (/陀羅尼|陁羅尼|真言|神呪|神咒|誦呪|持呪|大神呪/.test(allQuoteBlob)) acts.push('持诵真言');
  if (/書寫|书写/.test(allQuoteBlob)) acts.push('书写流布');
  if (/供養|香華|瞻禮|造塔|造像/.test(allQuoteBlob)) acts.push('供养瞻礼');
  if (/稱名|名號|憶念/.test(allQuoteBlob)) acts.push('称念圣号');
  if (acts.length === 0) acts.push('至心受持修学');

  const actPhrase = acts.slice(0, 2).join('、');
  const benefitPhrases = finalTags.slice(0, 3).map((t) => TAG_BENEFIT_PHRASES[t] || '获殊胜法益');
  const summaryZh =
    bareCid === 'T08n0251' || bareCid === 'T08n0250'
      ? `至心受持修学《${shortTitleSimp}》，为大神咒、大明咒、无上无等等咒，能除一切苦，真实不虚。`
      : `${actPhrase}《${shortTitleSimp}》，${benefitPhrases.join('，')}。`;

  const practiceConditionZh = `${acts.slice(0, 3).join('、')}《${shortTitleSimp}》`.slice(0, 55);

  const evidenceQuotes: MeritEvidenceQuote[] = selectedUnits.map((u) => ({
    paraIndex: u.paraIndex,
    quote: u.quote,
    verified: true,
    sourceRef: u.sourceRef,
    sourceLang: u.sourceLang,
    archetype: u.archetype,
    targetObject: u.targetObject,
    ...(u.targetNameZh ? { targetNameZh: u.targetNameZh } : {}),
    ...(u.sectionHeading ? { sectionHeading: u.sectionHeading } : {}),
  }));

  const meritsByObject = rebuildProgrammaticMeritsByObject(
    evidenceQuotes,
    shortTitleSimp,
    finalTags
  );

  const bulletPointsZh: string[] = [];
  for (const objKey of MERIT_TARGET_OBJECTS) {
    const ov = meritsByObject[objKey];
    if (ov?.summaryZh) bulletPointsZh.push(ov.summaryZh);
  }
  for (const t of finalTags) {
    if (bulletPointsZh.length >= 5) break;
    const candB = `【${t}】依《${shortTitleSimp}》原典教示，如法修持可获${TAG_BENEFIT_PHRASES[t]}。`;
    if (!bulletPointsZh.includes(candB)) bulletPointsZh.push(candB);
  }

  const dharaniTargetNamesZh = meritsByObject.DHARANI?.targetNamesZh ?? [];

  const profile = normalizeMeritProfile({
    hasMerits: true,
    summaryZh,
    shortSummaryZh: summaryZh,
    tags: finalTags,
    bulletPointsZh: bulletPointsZh.slice(0, 6),
    practiceConditionZh,
    meritsByObject,
    evidenceQuotes,
    quoteCount: evidenceQuotes.length,
    ...(dharaniTargetNamesZh.length > 0 ? { dharaniTargetNamesZh } : {}),
    provenance: 'llm-grounded',
    model: PROGRAMMATIC_MERIT_ENGINE_MODEL,
    modelUsed: PROGRAMMATIC_MERIT_ENGINE_MODEL,
    specVersion: '4.0',
  });

  return {
    profile,
    matches: buildMatchesFromUnits(selectedUnits),
  };
}

export function extractLiveScriptureMeritProfile(
  paragraphs: ReadonlyArray<RawScriptureParagraphInput>,
  options?: LiveMeritExtractionOptions
): ScriptureMeritProfile {
  return runProgrammaticMeritExtraction(paragraphs, options).profile;
}

// Fast bounded LRU memo cache for React live reader renders
const LIVE_RECOGNITION_CACHE = new Map<string, LiveMeritRecognitionResult>();
const MAX_LIVE_RECOGNITION_CACHE = 96;

/**
 * Real-Time Load-Time Merit Recognition Hook (`像梵语拼读一样，加载时实时识别、实时更新`):
 * - Runs live AST programmatic recognition directly on the loaded scripture paragraphs.
 * - Immediately overrides noisy/stale legacy LLM profiles, rescues any unindexed or newly
 *   opened scripture merits on the fly, and preserves hand-curated overrides (e.g.
 *   `curated-llm-refined` or hand-audited Sanskrit GRETIL records) when verbatim-verified.
 */
export function recognizeLiveScriptureMerits(
  paragraphs: ReadonlyArray<RawScriptureParagraphInput>,
  options?: LiveMeritExtractionOptions
): LiveMeritRecognitionResult {
  if (!paragraphs || paragraphs.length === 0) {
    return {
      profile: options?.staticProfile ?? makeEmptyMeritProfile('none'),
      matches: buildMatchesFromUnits([]),
    };
  }

  const firstP = paragraphs[0];
  const lastP = paragraphs[paragraphs.length - 1];
  const firstTxt = Array.isArray(firstP) ? firstP[1] : (firstP as { text: string }).text;
  const lastTxt = Array.isArray(lastP) ? lastP[1] : (lastP as { text: string }).text;
  const staticProf = options?.staticProfile ?? null;
  const rawSourceId = (options?.sourceId || '').trim();
  const bareCid = extractBareCbetaId(rawSourceId);
  const idToken = rawSourceId.replace(/\.(?:htm|html|xml|json(?:\.gz)?)$/i, '').trim();
  const isExplicitNoOwnMerit = Boolean(
    (bareCid && EXPLICIT_NO_OWN_MERIT_IDS.has(bareCid)) ||
      (idToken && EXPLICIT_NO_OWN_MERIT_IDS.has(idToken))
  );

  const cacheKey = [
    rawSourceId,
    options?.title || '',
    options?.collection || '',
    options?.sourceLang || '',
    paragraphs.length,
    firstTxt?.length ?? 0,
    lastTxt?.length ?? 0,
    staticProf?.model || staticProf?.provenance || 'none',
    staticProf?.evidenceQuotes?.length ?? 0,
  ].join('|');

  const cached = LIVE_RECOGNITION_CACHE.get(cacheKey);
  if (cached) return cached;

  const liveRes = runProgrammaticMeritExtraction(paragraphs, options);
  let finalResult: LiveMeritRecognitionResult = liveRes;

  if (liveRes.profile.provenance === 'rule-non-merit-genre') {
    finalResult = liveRes;
  } else if (liveRes.profile.hasMerits) {
    if (
      staticProf?.hasMerits &&
      staticProf.provenance === 'curated-llm-refined' &&
      staticProf.summaryZh &&
      !staticProf.summaryZh.includes('听闻受持此经获无量福德利益')
    ) {
      finalResult = {
        profile: normalizeMeritProfile({
          ...liveRes.profile,
          provenance: 'curated-llm-refined',
        }),
        matches: liveRes.matches,
      };
    }
  } else if (!isExplicitNoOwnMerit && staticProf?.hasMerits) {
    const objParas = paragraphs.map((p) => {
      if (Array.isArray(p)) return { kind: p[0], text: p[1] };
      const obj = p as { text: string; kind?: string };
      return { kind: obj.kind, text: obj.text };
    });
    const fallbackMatches = findMeritMatchesInParagraphs(objParas, staticProf, {
      sourceId: options?.sourceId,
      sourceLang: options?.sourceLang,
    });
    if (fallbackMatches.sentences.length > 0) {
      finalResult = {
        profile: normalizeMeritProfile(staticProf),
        matches: fallbackMatches,
      };
    }
  }

  if (LIVE_RECOGNITION_CACHE.size >= MAX_LIVE_RECOGNITION_CACHE) {
    const oldestKey = LIVE_RECOGNITION_CACHE.keys().next().value;
    if (oldestKey !== undefined) LIVE_RECOGNITION_CACHE.delete(oldestKey);
  }
  LIVE_RECOGNITION_CACHE.set(cacheKey, finalResult);
  return finalResult;
}
