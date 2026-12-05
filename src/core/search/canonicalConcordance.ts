/**
 * src/core/search/canonicalConcordance.ts
 *
 * Pan-Buddhist Canonical Sutra & Dhāraṇī Concordance Registry for Search Recall.
 *
 * Bridges modern colloquial Chinese / English / Sanskrit query names (e.g. "楞严咒", "大悲咒",
 * "往生咒", "准提咒", "金刚经", "法华经", "地藏经", "药师经", "大日经", "圆觉经") to authentic
 * classical canon titles, CBETA/Taishō/Fangshan IDs, and Sanskrit/Pali/Tibetan stems across all
 * 32 databases (GRETIL, CBETA 5,017 sutras, DB1–DB30), WITHOUT mutating or fabricating source texts.
 *
 * Also provides generic Buddhist genre-suffix stripping (e.g. "深沙大将咒" -> "深沙大将",
 * "伎艺天女咒" -> "伎艺天女") so long-tail sutras & dhāraṇīs outside the top clusters still match
 * cleanly in literal variant-folded mode before falling back to phonetic matching.
 */
import { stripDiacritics } from '../sanskrit/transliterator';
import { foldCjkVariant } from './cjkFold';

export interface CanonicalSearchCluster {
  id: string;
  /** User-facing canonical terms shown in search hints & related-query suggestions */
  displayTerms: string[];
  /** Unambiguous colloquial / canonical query forms that activate this cluster */
  aliases: string[];
  /** Authoritative CBETA / Taishō / Fangshan IDs (never multi-mantra anthologies like F28n1071) */
  canonIds: string[];
  /** Specific corpus entry IDs (e.g., individual dhāraṇīs inside multi-mantra anthologies) */
  entryIds?: string[];
  /** Literal CJK title keywords (Traditional/Simplified variant-folded) */
  zhTitleTerms: string[];
  /** Sanskrit / Pali / Tibetan title keywords (word-boundary guarded for short stems) */
  sktTitleTerms: string[];
}

export interface CompiledCanonicalCluster {
  id: string;
  displayTerms: string[];
  canonIdSet: Set<string>;
  canonBaseIdSet: Set<string>;
  entryIdSet: Set<string>;
  zhTitleTerms: string[];
  sktShortTerms: string[];
  sktExactRegexes: RegExp[];
  sktLongSubstrings: string[];
  /** Highlight phrases (original script + folded) for UI match highlighting */
  highlightTerms: string[];
}

const HAS_NON_ASCII_RE = /[^\x00-\x7f]/;
const HAS_BRACKET_OPEN_RE = /[(（[【〔〈<]/;
const BRACKET_HAN_RE = /[(（[【〔〈<][\p{Script=Han}]{1,4}[)）\]】〕〉>]/gu;
const HAN_SPACE_HAN_RE = /(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu;
const HAS_HAN_CHAR_RE = /\p{Script=Han}/u;

/**
 * Normalizer identical to searchEngine.normalizeLiteralSearchText for Latin & CJK strings
 * (kept self-contained here to prevent any circular import with searchEngine.ts).
 */
export function normalizeConcordanceLiteral(input: string): string {
  if (!input) return '';
  let s = input.indexOf('₍') >= 0 || input.indexOf('₎') >= 0 ? input.replace(/[₍₎]/g, '') : input;
  const hasNonAscii = HAS_NON_ASCII_RE.test(s);
  if (hasNonAscii) {
    s = stripDiacritics(s.normalize('NFKC'));
    if (HAS_BRACKET_OPEN_RE.test(s)) s = s.replace(BRACKET_HAN_RE, '');
    if (s.indexOf('\u3000') >= 0) s = s.replace(/\u3000/g, ' ');
    if (HAS_HAN_CHAR_RE.test(s) && /\s/.test(s)) s = s.replace(HAN_SPACE_HAN_RE, '');
  } else {
    s = s.toLowerCase();
  }
  if (/[a-z]/.test(s)) {
    if (s.indexOf('sh') >= 0) s = s.replace(/sh/g, 's');
    if (s.indexOf('w') >= 0) s = s.replace(/w/g, 'v');
    if (s.indexOf('ee') >= 0) s = s.replace(/ee/g, 'i');
    if (s.indexOf('oo') >= 0) s = s.replace(/oo/g, 'u');
    s = s.replace(/([a-z])\1+/g, '$1');
  }
  if (hasNonAscii) {
    s = foldCjkVariant(s);
  }
  return s.replace(/\s+/g, ' ').trim();
}

export const ANTHOLOGY_CANON_ID_SET = new Set<string>([
  'f28n1071',
  't21n1336',
  't18n0901',
  't18n0899',
  't18n0900',
  't21n1298',
]);

export const CANONICAL_SEARCH_CLUSTERS: CanonicalSearchCluster[] = [
  // =========================================================================
  // I. Major Dhāraṇīs & Four Great Mantras (楞严 / 大悲 / 尊胜 / 宝箧印 / 大随求 / 光明 / 百字明)
  // =========================================================================
  {
    id: 'sitatapatra_surangama',
    displayTerms: ['首楞嚴', '大白傘蓋', '悉怛多鉢怛囉', 'Sitātapatrā', 'Śūraṅgama'],
    aliases: [
      '楞严', '首楞严', '大佛顶首楞严',
      '楞严咒', '首楞严咒', '大佛顶首楞严咒', '大佛顶楞严咒', '楞严神咒', '楞严心咒', '楞严咒心',
      '首楞严王陀罗尼', '楞严王陀罗尼', '楞严经', '首楞严经', '大佛顶首楞严经', '大佛顶经',
      '大白伞盖', '大白伞盖咒', '大白伞盖心咒', '大白伞盖陀罗尼', '大白伞盖佛母', '大白伞盖佛母咒',
      '大白伞盖佛母心咒', '白伞盖', '白伞盖咒', '白伞盖陀罗尼', '佛顶大白伞盖',
      '悉怛多钵怛啰', '悉怛多般怛啰', '悉怛多般怛罗',
      'sitatapatra', 'shurangama', 'surangama', 'suramgama', 'usnisasitatapatra',
    ],
    canonIds: [
      'T19n0945', 'T19n0944A', 'T19n0944B', 'T19n0947',
      'T19n0976', 'T19n0977', 'F27n1048', 'F27n1063',
    ],
    entryIds: [
      'canonical-gretil-sitatapatra',
      'db1-fangshan-F28n1071_pF28p0006a1401',
      'db1-fangshan-F28n1071_pF28p0006a1301',
      'db1-fangshan-F28n1071_pF28p0003a0901',
      'db1-fangshan-F28n1071_pF28p0014b1701',
    ],
    zhTitleTerms: [
      '首楞严经', '首楞严咒', '首楞严王', '大佛顶首楞严',
      '大白伞盖', '白伞盖', '悉怛多钵怛啰', '悉怛多般怛啰', '悉怛多般怛罗', '大佛顶大陀罗尼',
    ],
    sktTitleTerms: ['sitatapatra', 'surangama', 'suramgama'],
  },
  {
    id: 'nilakantha_great_compassion',
    displayTerms: ['大悲心陀羅尼', '千手千眼', '青頸觀自在', 'Nīlakaṇṭha', 'Mahākaruṇā'],
    aliases: [
      '大悲咒', '大悲心咒', '大悲神咒', '大悲陀罗尼', '大悲心陀罗尼', '大悲心陀罗尼经',
      '千手千眼大悲咒', '千手千眼观世音菩萨大悲心陀罗尼', '千手观音咒', '青颈观音咒', '青颈观自在',
      'nilakantha', 'nilakanthaka', 'mahakarunadharani',
    ],
    canonIds: [
      'T20n1057a', 'T20n1057b', 'T20n1058', 'T20n1059', 'T20n1060', 'T20n1061',
      'T20n1062A', 'T20n1062B', 'T20n1064', 'T20n1113A', 'T20n1113B',
      'F24n0761', 'F27n1050', 'F27n1064',
    ],
    zhTitleTerms: ['大悲心陀罗尼', '大悲咒', '青颈观自在', '千手千眼观世音菩萨广大圆满无碍'],
    sktTitleTerms: ['nilakantha', 'mahakaruna'],
  },
  {
    id: 'usnisavijaya',
    displayTerms: ['佛頂尊勝陀羅尼', '尊勝陀羅尼', '淨除一切惡道', 'Uṣṇīṣavijayā'],
    aliases: [
      '尊胜咒', '尊胜神咒', '尊胜心咒', '尊胜陀罗尼', '尊胜佛顶咒', '尊胜佛顶',
      '佛顶尊胜', '佛顶尊胜咒', '佛顶尊胜陀罗尼', '佛顶尊胜陀罗尼经', '尊胜经',
      'usnisavijaya', 'ushnishavijaya',
    ],
    canonIds: [
      'T19n0967', 'T19n0968', 'T19n0969', 'T19n0970', 'T19n0971',
      'T19n0973', 'T19n0974A', 'T19n0974B', 'T19n0974C', 'T19n0974E', 'T19n0974F',
      'F27n1062',
    ],
    zhTitleTerms: ['佛顶尊胜', '尊胜陀罗尼', '尊胜佛顶', '最胜佛顶陀罗尼'],
    sktTitleTerms: ['usnisavijaya'],
  },
  {
    id: 'karandamudra',
    displayTerms: ['寶篋印陀羅尼', '一切如來心秘密全身舍利', 'Kāraṇḍamudrā'],
    aliases: [
      '宝箧印咒', '宝箧印神咒', '宝箧印心咒', '宝箧印陀罗尼', '宝箧印陀罗尼经', '宝箧印经',
      '宝箧印', '一切如来心秘密全身舍利宝箧印陀罗尼', '一切如来心秘密全身舍利',
      'karandamudra', 'guhyadhatu',
    ],
    canonIds: ['T19n1022A', 'T19n1022B', 'T19n1023'],
    zhTitleTerms: ['宝箧印', '一切如来心秘密全身舍利'],
    sktTitleTerms: ['karandamudra', 'guhyadhatu'],
  },
  {
    id: 'mahapratisara',
    displayTerms: ['大隨求陀羅尼', '普遍光明清淨熾盛', 'Mahāpratisarā'],
    aliases: [
      '大随求咒', '大随求心咒', '大随求神咒', '大随求陀罗尼', '大随求陀罗尼经', '大随求经',
      '大随求', '随求咒', '随求陀罗尼', '普遍光明清净炽盛', '五护陀罗尼',
      'mahapratisara', 'pratisara',
    ],
    canonIds: ['T20n1153', 'T20n1154', 'F27n1061'],
    zhTitleTerms: ['大随求', '随求即得', '普遍光明清净炽盛'],
    sktTitleTerms: ['mahapratisara', 'pratisara'],
  },
  {
    id: 'guangming_mantra',
    displayTerms: ['光明真言', '大灌頂光真言', '不空羂索毘盧遮那', 'Amoghapāśa'],
    aliases: [
      '光明真言', '光明咒', '毗卢遮那光明真言', '大灌顶光真言', '大灌顶光咒',
      '不空羂索毗卢遮那佛大灌顶光真言', '不空羂索咒', '不空羂索陀罗尼', '不空羂索经',
      'amoghapasa', 'amoghapasha', 'mantra of light',
    ],
    canonIds: ['T19n1002', 'T20n1092', 'T20n1093', 'T20n1094', 'T20n1095', 'T20n1096', 'T20n1097'],
    zhTitleTerms: ['光明真言', '大灌顶光', '不空羂索'],
    sktTitleTerms: ['amoghapasa'],
  },
  {
    id: 'vajrasattva_100',
    displayTerms: ['金剛薩埵百字明', '百字明', '金剛薩埵', 'Vajrasattva'],
    aliases: [
      '百字明', '百字明咒', '百字真言', '金刚萨埵百字明', '金刚萨埵心咒', '金刚萨埵咒', '金刚萨埵',
      'vajrasattva', 'sataksara',
    ],
    canonIds: ['T18n0865', 'T18n0874'],
    zhTitleTerms: ['百字明', '金刚萨埵'],
    sktTitleTerms: ['vajrasattva'],
  },

  // =========================================================================
  // II. Ten Small Mantras (十小咒) & Popular Daily Recitation Mantras
  // =========================================================================
  {
    id: 'cintamanicakra',
    displayTerms: ['如意寶輪王陀羅尼', '如意輪陀羅尼', '如意輪觀音', 'Cintāmaṇicakra'],
    aliases: [
      '如意轮咒', '如意轮心咒', '如意轮神咒', '如意轮陀罗尼', '如意宝轮王陀罗尼', '如意宝轮王咒',
      '如意轮观音咒', '如意轮观音', '如意轮经',
      'cintamanicakra',
    ],
    canonIds: ['T20n1080', 'T20n1081', 'T20n1082', 'T20n1083', 'T20n1084', 'T20n1085', 'T20n1086', 'T20n1087', 'T20n1088', 'T20n1089'],
    zhTitleTerms: ['如意轮', '如意宝轮王'],
    sktTitleTerms: ['cintamanicakra'],
  },
  {
    id: 'jvalosnisa_xiaozai',
    displayTerms: ['消災吉祥神咒', '熾盛光大威德消災吉祥陀羅尼', 'Tejorāśi'],
    aliases: [
      '消灾吉祥神咒', '消灾吉祥咒', '消灾吉祥陀罗尼', '消灾吉祥经', '消灾咒',
      '炽盛光咒', '炽盛光陀罗尼', '炽盛光大威德消灾吉祥陀罗尼', '炽盛光佛顶',
      'tejorasi', 'jvalosnisa',
    ],
    canonIds: ['T19n0963', 'T19n0964'],
    zhTitleTerms: ['消灾吉祥', '炽盛光'],
    sktTitleTerms: ['tejorasi', 'jvalosnisa'],
  },
  {
    id: 'cundi',
    displayTerms: ['七俱胝佛母準提陀羅尼', '準提神咒', 'Cundī'],
    aliases: [
      '准提咒', '准提神咒', '准提心咒', '准提陀罗尼', '准提大明陀罗尼', '准提经',
      '七俱胝佛母准提咒', '七俱胝佛母心大准提陀罗尼', '七俱胝佛母', '准提菩萨咒',
      'cundi', 'chundi', 'cunda',
    ],
    canonIds: ['T20n1075', 'T20n1076', 'T20n1077'],
    zhTitleTerms: ['准提', '七俱胝佛母', '七俱胝独部'],
    sktTitleTerms: ['cundi', 'cunda'],
  },
  {
    id: 'aparimitayur',
    displayTerms: ['聖無量壽決定光明王陀羅尼', '長壽佛心咒', 'Aparimitāyuḥ'],
    aliases: [
      '圣无量寿决定光明王陀罗尼', '圣无量寿决定光明王咒', '无量寿决定光明王陀罗尼',
      '无量寿决定光明王咒', '圣无量寿咒', '长寿佛心咒', '长寿佛咒', '长寿咒',
      'aparimitayuh', 'aparimitayur', 'aparimitayus',
    ],
    canonIds: ['T19n0936', 'T19n0937'],
    zhTitleTerms: ['无量寿决定光明王', '大乘圣无量寿决定光明王', '长寿佛'],
    sktTitleTerms: ['aparimitayu'],
  },
  {
    id: 'bhaisajyaguru',
    displayTerms: ['藥師琉璃光如來本願功德經', '藥師灌頂真言', 'Bhaiṣajyaguru'],
    aliases: [
      '药师咒', '药师心咒', '药师神咒', '药师真言', '药师灌顶真言', '药师佛心咒', '药师佛咒',
      '药师经', '药师本愿经', '药师本愿功德经', '药师琉璃光经', '药师琉璃光如来本愿功德经',
      '七佛药师经', '药师七佛经',
      'bhaisajyaguru', 'bhaishajyaguru',
    ],
    canonIds: ['T14n0449', 'T14n0450', 'T14n0451', 'T19n0922', 'T19n0924A', 'T19n0924B', 'T19n0924C'],
    zhTitleTerms: ['药师琉璃光', '药师灌顶真言', '药师如来念诵'],
    sktTitleTerms: ['bhaisajyaguru'],
  },
  {
    id: 'saptabuddha_miezui',
    displayTerms: ['七佛滅罪真言', '大方等陀羅尼經'],
    aliases: ['七佛灭罪真言', '七佛灭罪咒', '七佛灭罪', '灭罪真言'],
    canonIds: ['T21n1339', 'T24n1492'],
    zhTitleTerms: ['七佛灭罪', '大方等陀罗尼'],
    sktTitleTerms: [],
  },
  {
    id: 'sukhavati_wangsheng',
    displayTerms: ['拔一切業障根本得生淨土陀羅尼', '無量壽如來根本陀羅尼', '往生咒', 'Amitāyus'],
    aliases: [
      '往生咒', '往生神咒', '往生净土神咒', '往生广咒', '拔一切业障根本得生净土陀罗尼',
      '拔一切业障根本得生净土神咒', '无量寿如来根本陀罗尼', '阿弥陀佛根本咒',
      '阿弥陀佛心咒', '阿弥陀佛咒', '弥陀心咒', '弥陀咒',
      'amitayus', 'amitabha',
    ],
    canonIds: ['T12n0368', 'T19n0930'],
    zhTitleTerms: ['拔一切业障根本得生净土', '往生咒', '无量寿如来根本陀罗尼', '无量寿如来观行供养仪轨', '阿弥陀佛心咒'],
    sktTitleTerms: ['amitayus', 'amitabha'],
  },
  {
    id: 'mahasridevi',
    displayTerms: ['大吉祥天女十二名號經', '善女天咒', 'Śrīmahādevī'],
    aliases: [
      '大吉祥天女咒', '大吉祥天女心咒', '吉祥天女咒', '善女天咒', '善女天',
      '大吉祥天女十二名号经', '大吉祥天女经', '大吉祥天女',
      'srimahadevi', 'mahasridevi', 'mahasri',
    ],
    canonIds: ['T16n0665', 'T21n1252a', 'T21n1252b', 'T21n1253'],
    zhTitleTerms: ['大吉祥天女', '善女天'],
    sktTitleTerms: ['srimahadevi', 'mahasridevi', 'mahasri'],
  },
  {
    id: 'karandavyuha_six_syllable',
    displayTerms: ['六字大明咒', '大乘莊嚴寶王經', 'Kāraṇḍavyūha', 'Oṃ Maṇi Padme Hūṃ'],
    aliases: [
      '六字大明咒', '六字大明', '六字真言', '六字大明陀罗尼', '观音心咒', '观世音菩萨心咒',
      '观音六字真言', '嗡嘛呢叭咪吽', '唵嘛呢叭咪吽', '大乘庄严宝王经', '庄严宝王经',
      'karandavyuha', 'ommanipadmehum', 'manipadme',
    ],
    canonIds: ['T20n1050'],
    zhTitleTerms: ['六字大明', '大乘庄严宝王经', '六字真言'],
    sktTitleTerms: ['karandavyuha', 'manipadme'],
  },

  // =========================================================================
  // III. Major Mahāyāna Sutras, Pure Land, Chan, Tantras & Śāstras
  // =========================================================================
  {
    id: 'heart_sutra',
    displayTerms: ['般若波羅蜜多心經', '般若心經', 'Prajñāpāramitāhṛdaya'],
    aliases: [
      '心经', '心经咒', '般若心经', '般若波罗蜜多心经', '般若心咒', '揭谛咒',
      'heartsutra', 'prajnaparamitahrdaya',
    ],
    canonIds: ['T08n0250', 'T08n0251', 'T08n0252', 'T08n0253', 'T08n0254', 'T08n0255', 'T08n0257', 'F27n1056', 'F27n1060'],
    zhTitleTerms: ['般若波罗蜜多心经', '般若心经', '摩诃般若波罗蜜大明咒经'],
    sktTitleTerms: ['prajnaparamitahrdaya', 'heartsutra'],
  },
  {
    id: 'diamond_sutra',
    displayTerms: ['金剛般若波羅蜜經', '能斷金剛般若波羅蜜多經', 'Vajracchedikā'],
    aliases: [
      '金刚经', '金刚般若经', '金刚般若波罗蜜经', '能断金刚经', '能断金刚般若波罗蜜多经',
      'vajracchedika', 'diamondsutra',
    ],
    canonIds: ['T08n0235', 'T08n0236a', 'T08n0236b', 'T08n0237', 'T08n0238', 'T08n0239'],
    zhTitleTerms: ['金刚般若波罗蜜', '能断金刚般若'],
    sktTitleTerms: ['vajracchedika'],
  },
  {
    id: 'lotus_sutra',
    displayTerms: ['妙法蓮華經', '觀世音菩薩普門品', 'Saddharmapuṇḍarīka'],
    aliases: [
      '法华经', '妙法莲华经', '正法华经', '普门品', '观世音菩萨普门品', '观音经', '法华经陀罗尼品',
      'saddharmapundarika', 'lotussutra',
    ],
    canonIds: ['T09n0262', 'T09n0263', 'T09n0264'],
    zhTitleTerms: ['妙法莲华经', '正法华经', '普门品'],
    sktTitleTerms: ['saddharmapundarika'],
  },
  {
    id: 'avatamsaka_sutra',
    displayTerms: ['大方廣佛華嚴經', '普賢行願品', 'Avataṃsaka', 'Gaṇḍavyūha'],
    aliases: [
      '华严经', '大方广佛华严经', '八十华严', '六十华严', '四十华严', '普贤行愿品', '入法界品',
      'avatamsaka', 'gandavyuha', 'bhadracari',
    ],
    canonIds: ['T09n0278', 'T10n0279', 'T10n0293'],
    zhTitleTerms: ['大方广佛华严经', '华严经', '普贤行愿'],
    sktTitleTerms: ['avatamsaka', 'gandavyuha', 'bhadracari'],
  },
  {
    id: 'amitabha_sutra',
    displayTerms: ['佛說阿彌陀經', '稱讚淨土佛攝受經', 'Sukhāvatīvyūha'],
    aliases: ['阿弥陀经', '弥陀经', '佛说阿弥陀经', '小弥陀经', '称赞净土佛摄受经'],
    canonIds: ['T12n0366', 'T12n0367'],
    zhTitleTerms: ['阿弥陀经', '称赞净土佛摄受经'],
    sktTitleTerms: ['sukhavativyuha'],
  },
  {
    id: 'infinite_life_sutra',
    displayTerms: ['佛說無量壽經', '無量壽經', 'Sukhāvatīvyūha'],
    aliases: ['无量寿经', '佛说无量寿经', '大无量寿经'],
    canonIds: ['T12n0360', 'T12n0361', 'T12n0362', 'T12n0363', 'T12n0364'],
    zhTitleTerms: ['无量寿经', '无量清净平等觉经', '大阿弥陀经'],
    sktTitleTerms: ['sukhavativyuha'],
  },
  {
    id: 'amitayurdhyana_sutra',
    displayTerms: ['佛說觀無量壽佛經', '觀無量壽經'],
    aliases: ['观无量寿经', '观无量寿佛经', '十六观经', '观经'],
    canonIds: ['T12n0365'],
    zhTitleTerms: ['观无量寿佛经', '观无量寿经'],
    sktTitleTerms: [],
  },
  {
    id: 'ksitigarbha',
    displayTerms: ['地藏菩薩本願經', '滅定業真言', '地藏十輪經', 'Kṣitigarbha'],
    aliases: [
      '地藏经', '地藏本愿经', '地藏菩萨本愿经', '地藏菩萨经', '地藏王经', '地藏十轮经',
      '地藏咒', '地藏心咒', '地藏王咒', '地藏菩萨咒', '地藏菩萨心咒', '地藏菩萨真言',
      '灭定业真言', '地藏菩萨灭定业真言', '灭定业咒',
      'ksitigarbha', 'kshitigarbha',
    ],
    canonIds: ['T13n0411', 'T13n0412', 'T17n0839', 'T20n1158', 'T20n1159A', 'T20n1159B'],
    zhTitleTerms: ['地藏菩萨本愿经', '地藏十轮', '地藏菩萨', '灭定业'],
    sktTitleTerms: ['ksitigarbha'],
  },
  {
    id: 'yuanjue_sutra',
    displayTerms: ['大方廣圓覺修多羅了義經', '圓覺經'],
    aliases: ['圆觉经', '大方广圆觉修多罗了义经', '大方广圆觉经'],
    canonIds: ['T17n0842'],
    zhTitleTerms: ['圆觉修多罗了义经', '圆觉经'],
    sktTitleTerms: [],
  },
  {
    id: 'vimalakirti_sutra',
    displayTerms: ['維摩詰所說經', '維摩經', 'Vimalakīrtinirdeśa'],
    aliases: ['维摩诘经', '维摩经', '维摩诘所说经', 'vimalakirti'],
    canonIds: ['T14n0474', 'T14n0475', 'T14n0476'],
    zhTitleTerms: ['维摩诘所说经', '说无垢称经', '维摩诘经'],
    sktTitleTerms: ['vimalakirti'],
  },
  {
    id: 'lankavatara_sutra',
    displayTerms: ['楞伽阿跋多羅寶經', '入楞伽經', 'Laṅkāvatāra'],
    aliases: ['楞伽经', '入楞伽经', '大乘入楞伽经', '楞伽阿跋多罗宝经', 'lankavatara'],
    canonIds: ['T16n0670', 'T16n0671', 'T16n0672'],
    zhTitleTerms: ['楞伽阿跋多罗宝经', '入楞伽经', '楞伽经'],
    sktTitleTerms: ['lankavatara'],
  },
  {
    id: 'nirvana_sutra',
    displayTerms: ['大般涅槃經', 'Mahāparinirvāṇa'],
    aliases: ['涅槃经', '大般涅槃经', '大涅槃经', 'mahaparinirvana'],
    canonIds: ['T12n0374', 'T12n0375', 'T12n0376'],
    zhTitleTerms: ['大般涅槃经'],
    sktTitleTerms: ['mahaparinirvana'],
  },
  {
    id: 'samdhinirmocana_sutra',
    displayTerms: ['解深密經', 'Saṃdhinirmocana'],
    aliases: ['解深密经', '深密解脱经', 'samdhinirmocana', 'sandhinirmocana'],
    canonIds: ['T16n0675', 'T16n0676'],
    zhTitleTerms: ['解深密经', '深密解脱经'],
    sktTitleTerms: ['samdhinirmocana', 'sandhinirmocana'],
  },
  {
    id: 'srimala_sutra',
    displayTerms: ['勝鬘師子吼一乘大方便方廣經', '勝鬘經', 'Śrīmālādevī'],
    aliases: ['胜鬘经', '胜鬘师子吼一乘大方便方广经', 'srimaladevi'],
    canonIds: ['T12n0353'],
    zhTitleTerms: ['胜鬘师子吼', '胜鬘经'],
    sktTitleTerms: ['srimaladevi'],
  },
  {
    id: 'suvarnaprabhasa_sutra',
    displayTerms: ['金光明最勝王經', '金光明經', 'Suvarṇaprabhāsa'],
    aliases: ['金光明经', '金光明最胜王经', '合部金光明经', 'suvarnaprabhasa'],
    canonIds: ['T16n0663', 'T16n0664', 'T16n0665'],
    zhTitleTerms: ['金光明最胜王经', '金光明经'],
    sktTitleTerms: ['suvarnaprabhasa'],
  },
  {
    id: 'platform_sutra',
    displayTerms: ['六祖大師法寶壇經', '六祖壇經'],
    aliases: ['坛经', '六祖坛经', '六祖法宝坛经', '六祖大师法宝坛经'],
    canonIds: ['T48n2007', 'T48n2008'],
    zhTitleTerms: ['法宝坛经', '施法坛经', '六祖坛经'],
    sktTitleTerms: [],
  },
  {
    id: 'mahaprajnaparamita_sutra',
    displayTerms: ['大般若波羅蜜多經', '大般若經'],
    aliases: ['大般若经', '大般若波罗蜜多经', '摩诃般若波罗蜜经'],
    canonIds: ['T05n0220', 'T06n0220', 'T07n0220', 'T08n0223'],
    zhTitleTerms: ['大般若波罗蜜多经'],
    sktTitleTerms: ['mahaprajnaparamita'],
  },
  {
    id: 'ratnakuta_sutra',
    displayTerms: ['大寶積經', 'Ratnakūṭa'],
    aliases: ['宝积经', '大宝积经', 'ratnakuta'],
    canonIds: ['T11n0310'],
    zhTitleTerms: ['大宝积经'],
    sktTitleTerms: ['ratnakuta'],
  },
  {
    id: 'mahasamghata_sutra',
    displayTerms: ['大方等大集經', '大集經'],
    aliases: ['大集经', '大方等大集经'],
    canonIds: ['T13n0397'],
    zhTitleTerms: ['大方等大集经'],
    sktTitleTerms: [],
  },
  {
    id: 'sanghata_sutra',
    displayTerms: ['僧伽吒經', 'Saṅghāṭasūtra'],
    aliases: ['僧伽吒经', '僧伽吒', 'sanghatasutra', 'sanghata'],
    canonIds: ['T13n0423'],
    zhTitleTerms: ['僧伽吒经', '僧伽吒'],
    sktTitleTerms: ['sanghata'],
  },
  {
    id: 'brahmajala_sutra',
    displayTerms: ['梵網經', '菩薩戒本'],
    aliases: ['梵网经', '梵网菩萨戒经'],
    canonIds: ['T24n1484'],
    zhTitleTerms: ['梵网经'],
    sktTitleTerms: [],
  },
  {
    id: 'yijiao_sutra',
    displayTerms: ['佛垂般涅槃略說教誡經', '佛遺教經'],
    aliases: ['遗教经', '佛遗教经', '佛垂般涅槃略说教诫经'],
    canonIds: ['T12n0389'],
    zhTitleTerms: ['佛垂般涅槃略说教诫经', '遗教经'],
    sktTitleTerms: [],
  },
  {
    id: 'sishierzhang_sutra',
    displayTerms: ['佛說四十二章經'],
    aliases: ['四十二章经', '佛说四十二章经'],
    canonIds: ['T17n0784'],
    zhTitleTerms: ['四十二章经'],
    sktTitleTerms: [],
  },
  {
    id: 'badarenjue_sutra',
    displayTerms: ['佛說八大人覺經'],
    aliases: ['八大人觉经', '佛说八大人觉经'],
    canonIds: ['T17n0779'],
    zhTitleTerms: ['八大人觉经'],
    sktTitleTerms: [],
  },
  {
    id: 'ullambana_sutra',
    displayTerms: ['佛說盂蘭盆經'],
    aliases: ['盂兰盆经', '孟兰盆经', '佛说盂兰盆经'],
    canonIds: ['T16n0685'],
    zhTitleTerms: ['盂兰盆经'],
    sktTitleTerms: [],
  },
  {
    id: 'fumu_enzhong_sutra',
    displayTerms: ['佛說父母恩重經', '父母恩重難報經'],
    aliases: ['父母恩重难报经', '父母恩重经', '佛说父母恩重难报经', '报父母恩咒'],
    canonIds: ['T85n2887'],
    zhTitleTerms: ['父母恩重', '报父母恩'],
    sktTitleTerms: [],
  },
  {
    id: 'vairocana_sutra',
    displayTerms: ['大毘盧遮那成佛神變加持經', '大日經', 'Mahāvairocanābhisaṃbodhi'],
    aliases: ['大日经', '大毗卢遮那成佛神变加持经', '大日如来咒', '大日如来心咒', '五字明', 'mahavairocana'],
    canonIds: ['T18n0848', 'T18n0849'],
    zhTitleTerms: ['大毗卢遮那成佛神变加持经', '大日如来真言'],
    sktTitleTerms: ['mahavairocana'],
  },
  {
    id: 'vajrasekhara_sutra',
    displayTerms: ['金剛頂一切如來真實攝大乘現證大教王經', '金剛頂經', 'Sarvatathāgatatattvasaṃgraha'],
    aliases: ['金刚顶经', '金刚顶一切如来真实摄大乘现证大教王经', 'sarvatathagatatattvasamgraha'],
    canonIds: ['T18n0865', 'T18n0866', 'T18n0874'],
    zhTitleTerms: ['金刚顶一切如来真实摄', '金刚顶经'],
    sktTitleTerms: ['sarvatathagatatattvasamgraha', 'vajrasekhara'],
  },
  {
    id: 'susiddhikara_sutra',
    displayTerms: ['蘇悉地羯羅經', '蘇悉地經', 'Susiddhikara'],
    aliases: ['苏悉地经', '苏悉地羯罗经', '苏悉地', 'susiddhikara'],
    canonIds: ['T18n0893a', 'T18n0893b', 'T18n0893c'],
    zhTitleTerms: ['苏悉地羯罗', '苏悉地'],
    sktTitleTerms: ['susiddhikara'],
  },
  {
    id: 'adhyardhasatika',
    displayTerms: ['大樂金剛不空真實三麼耶經', '般若理趣經', 'Adhyardhaśatikā'],
    aliases: ['理趣经', '般若理趣经', '大乐金刚不空真实三么耶经', '一百五十颂般若', 'adhyardhasatika'],
    canonIds: ['T08n0243', 'T08n0244', 'T19n1003'],
    zhTitleTerms: ['大乐金刚不空真实三么耶', '般若理趣', '理趣经'],
    sktTitleTerms: ['adhyardhasatika', 'nayaprajnaparamita'],
  },
  {
    id: 'major_sastras_and_repentances',
    displayTerms: ['大智度論'],
    aliases: ['大智度论'],
    canonIds: ['T25n1509'],
    zhTitleTerms: ['大智度论'],
    sktTitleTerms: [],
  },
  {
    id: 'mulamadhyamakakarika',
    displayTerms: ['中論', 'Mūlamadhyamakakārikā'],
    aliases: ['中论', '中观论', '根本中论', 'mulamadhyamakakarika'],
    canonIds: ['T30n1564'],
    zhTitleTerms: ['中论'],
    sktTitleTerms: ['mulamadhyamaka'],
  },
  {
    id: 'yogacarabhumi',
    displayTerms: ['瑜伽師地論', 'Yogācārabhūmi'],
    aliases: ['瑜伽师地论', 'yogacarabhumi'],
    canonIds: ['T30n1579'],
    zhTitleTerms: ['瑜伽师地论'],
    sktTitleTerms: ['yogacarabhumi'],
  },
  {
    id: 'chengweishilun',
    displayTerms: ['成唯識論'],
    aliases: ['成唯识论'],
    canonIds: ['T31n1585'],
    zhTitleTerms: ['成唯识论'],
    sktTitleTerms: [],
  },
  {
    id: 'abhidharmakosa',
    displayTerms: ['阿毘達磨俱舍論', '俱舍論', 'Abhidharmakośa'],
    aliases: ['俱舍论', '阿毗达磨俱舍论', 'abhidharmakosa'],
    canonIds: ['T29n1558', 'T29n1559'],
    zhTitleTerms: ['阿毗达磨俱舍论', '阿毗达磨俱舍释论'],
    sktTitleTerms: ['abhidharmakosa'],
  },
  {
    id: 'qixinlun',
    displayTerms: ['大乘起信論'],
    aliases: ['起信论', '大乘起信论'],
    canonIds: ['T32n1666', 'T32n1667'],
    zhTitleTerms: ['大乘起信论'],
    sktTitleTerms: [],
  },
  {
    id: 'lianghuangchan',
    displayTerms: ['慈悲道場懺法', '梁皇寶懺'],
    aliases: ['梁皇宝忏', '梁皇忏', '慈悲道场忏法'],
    canonIds: ['T45n1909'],
    zhTitleTerms: ['慈悲道场忏法', '梁皇宝忏'],
    sktTitleTerms: [],
  },
  {
    id: 'shuichan',
    displayTerms: ['慈悲水懺法', '慈悲三昧水懺'],
    aliases: ['水忏', '慈悲水忏', '慈悲三昧水忏', '慈悲水忏法'],
    canonIds: ['T45n1910'],
    zhTitleTerms: ['慈悲水忏法', '三昧水忏'],
    sktTitleTerms: [],
  },

  // =========================================================================
  // IV. Major Bodhisattvas, Vidyārājas, Tārā, Wealth Deities & Esoteric Cycles
  // =========================================================================
  {
    id: 'acala_vidyaraja',
    displayTerms: ['不動明王', '聖無動尊', '慈救咒', '火界咒', 'Acalanātha'],
    aliases: [
      '不动明王咒', '不动明王心咒', '不动明王大咒', '不动明王真言', '不动明王',
      '圣无动尊', '慈救咒', '慈救真言', '火界咒', '火界真言', '不动尊咒',
      'acalanatha', 'acalavidyaraja', 'candamaharosa',
    ],
    canonIds: ['T21n1200', 'T21n1201', 'T21n1202', 'T21n1203', 'T21n1204', 'T21n1205'],
    zhTitleTerms: ['不动明王', '无动尊', '不动使者', '火界咒', '慈救咒'],
    sktTitleTerms: ['acala', 'acalanatha', 'acalavidyaraja', 'candamaharosa'],
  },
  {
    id: 'ucchusma',
    displayTerms: ['穢跡金剛', '烏樞沙摩明王', 'Ucchuṣma'],
    aliases: [
      '秽迹金刚咒', '秽迹金刚神咒', '秽迹金刚心咒', '秽迹金刚陀罗尼', '秽迹金刚',
      '乌枢沙摩明王咒', '乌枢沙摩明王', '乌枢沙摩', '火头金刚咒', '火头金刚',
      'ucchusma', 'ucchushma',
    ],
    canonIds: ['T21n1227', 'T21n1228', 'T21n1229'],
    zhTitleTerms: ['秽迹金刚', '乌枢沙摩', '乌枢瑟摩'],
    sktTitleTerms: ['ucchusma'],
  },
  {
    id: 'tara_devi',
    displayTerms: ['聖救度佛母', '綠度母', '白度母', '二十一度母', '多羅菩薩', 'Tārā'],
    aliases: [
      '绿度母心咒', '绿度母咒', '绿度母', '白度母心咒', '白度母咒', '白度母',
      '度母心咒', '度母咒', '二十一度母', '二十一度母礼赞', '圣救度佛母', '多罗菩萨咒', '多罗菩萨',
      'greentara', 'whitetara', 'syamatara', 'sitatara', 'tarastotra', 'tarasadhana',
    ],
    canonIds: ['T20n1101', 'T20n1102', 'T20n1108A', 'T20n1108B'],
    zhTitleTerms: ['度母', '多罗菩萨', '救度佛母'],
    sktTitleTerms: ['tara', 'syamatara', 'sitatara', 'aryatara', 'tarastotra', 'tarasadhana', 'taratantra'],
  },
  {
    id: 'manjusri',
    displayTerms: ['文殊師利', '曼殊室利', '五字真言', '八字真言', '四十二字門', 'Mañjuśrī', 'Arapacana'],
    aliases: [
      '文殊心咒', '文殊咒', '文殊菩萨心咒', '文殊菩萨咒', '文殊五字真言', '文殊五字咒',
      '文殊八字真言', '文殊八字咒', '五字真言', '八字真言', '文殊师利心咒', '曼殊室利咒',
      '四十二字门', '阿罗波遮那',
      'manjusri', 'manjushri', 'arapacana', 'manjusrimulakalpa',
    ],
    canonIds: ['T20n1171', 'T20n1172', 'T20n1173', 'T20n1184', 'T20n1185A', 'T20n1185B', 'T20n1191'],
    zhTitleTerms: ['文殊', '曼殊室利', '妙吉祥', '四十二字门', '阿罗波遮那'],
    sktTitleTerms: ['manjusri', 'arapacana'],
  },
  {
    id: 'mahamayuri',
    displayTerms: ['佛母大孔雀明王經', '孔雀明王', 'Mahāmāyūrī'],
    aliases: [
      '孔雀明王咒', '大孔雀明王咒', '孔雀明王心咒', '孔雀明王陀罗尼', '孔雀明王经', '大孔雀明王经',
      '佛母大孔雀明王', '孔雀明王', 'mahamayuri',
    ],
    canonIds: ['T19n0982', 'T19n0984', 'T19n0985', 'T19n0986', 'T19n0987', 'T19n0988'],
    zhTitleTerms: ['孔雀明王', '大孔雀', '孔雀王咒'],
    sktTitleTerms: ['mahamayuri'],
  },
  {
    id: 'vasudhara',
    displayTerms: ['雨寶陀羅尼', '持世陀羅尼', '財源天母', 'Vasudhārā'],
    aliases: [
      '雨宝陀罗尼', '雨宝咒', '雨宝陀罗尼经', '持世陀罗尼', '持世咒', '持世菩萨咒',
      '财源天母心咒', '财源天母咒', '财源天母', 'vasudhara',
    ],
    canonIds: ['T20n1162', 'T20n1163'],
    zhTitleTerms: ['雨宝', '持世', '财源天母'],
    sktTitleTerms: ['vasudhara'],
  },
  {
    id: 'mahamanivipulavimana',
    displayTerms: ['大寶廣博樓閣善住秘密陀羅尼', '廣大寶樓閣', 'Mahāmaṇivipulavimāna'],
    aliases: [
      '大宝广博楼阁', '大宝广博楼阁咒', '广大宝楼阁', '广大宝楼阁咒', '宝楼阁咒',
      '善住秘密陀罗尼', '善住秘密咒', 'mahamanivipulavimana',
    ],
    canonIds: ['T19n1005A', 'T19n1005B', 'T19n1006', 'T19n1007'],
    zhTitleTerms: ['宝楼阁', '善住秘密'],
    sktTitleTerms: ['mahamanivipulavimana'],
  },
  {
    id: 'prthivi_earth_deva',
    displayTerms: ['堅牢地天', '堅牢地神', '地天儀軌', 'Pṛthivī'],
    aliases: [
      '坚牢地天', '坚牢地天咒', '坚牢地神', '坚牢地神咒', '地天咒', '地天真言', '地天仪轨',
      'prthivi', 'prithivi', 'drdhaprthivi',
    ],
    canonIds: ['T21n1286'],
    zhTitleTerms: ['坚牢地天', '坚牢地神', '地天'],
    sktTitleTerms: ['prthivi', 'prithivi'],
  },
  {
    id: 'ekaksara_usnisa',
    displayTerms: ['一字佛頂輪王', '一字金輪', '部林咒', 'Ekākṣara'],
    aliases: [
      '一字金轮咒', '一字金轮佛顶咒', '一字金轮', '一字佛顶轮王', '一字顶轮咒',
      '部林咒', '大轮一字明王', 'ekaksara',
    ],
    canonIds: ['T19n0950', 'T19n0951', 'T19n0952', 'T19n0953', 'T19n0954A', 'T19n0954B', 'T19n0955', 'T19n0956', 'T19n0957'],
    zhTitleTerms: ['一字佛顶', '一字金轮', '一字顶轮', '轮王佛顶一字'],
    sktTitleTerms: ['ekaksara'],
  },
  {
    id: 'mahacakra_vajra',
    displayTerms: ['大輪金剛陀羅尼'],
    aliases: ['大轮金刚陀罗尼', '大轮金刚咒', '大轮金刚'],
    canonIds: ['T21n1230'],
    zhTitleTerms: ['大轮金刚'],
    sktTitleTerms: ['mahacakra'],
  },
  {
    id: 'parnasavari',
    displayTerms: ['葉衣觀自在菩薩陀羅尼', '葉衣佛母', 'Parṇaśavarī'],
    aliases: ['叶衣观音咒', '叶衣佛母心咒', '叶衣佛母咒', '叶衣陀罗尼', '叶衣观音', '叶衣观自在', 'parnasavari', 'parnashavari'],
    canonIds: ['T20n1100'],
    zhTitleTerms: ['叶衣观自在', '叶衣观音', '叶衣佛母', '叶衣'],
    sktTitleTerms: ['parnasavari'],
  },
  {
    id: 'ekadasamukha',
    displayTerms: ['十一面神咒心經', '十一面觀自在', 'Ekādaśamukha'],
    aliases: ['十一面观音咒', '十一面观音心咒', '十一面神咒', '十一面观音', '十一面观自在', 'ekadasamukha'],
    canonIds: ['T20n1070', 'T20n1071'],
    zhTitleTerms: ['十一面'],
    sktTitleTerms: ['ekadasamukha'],
  },
  {
    id: 'hayagriva',
    displayTerms: ['馬頭明王', '馬頭觀音', 'Hayagrīva'],
    aliases: ['马头明王咒', '马头明王心咒', '马头观音咒', '马头明王', '马头观音', 'hayagriva'],
    canonIds: ['T20n1072A', 'T20n1072B'],
    zhTitleTerms: ['马头明王', '马头观音', '马头观自在', '贺野纥哩嚩'],
    sktTitleTerms: ['hayagriva'],
  },
  {
    id: 'akasagarbha',
    displayTerms: ['虛空藏菩薩能滿諸願最勝心陀羅尼', '求聞持法', 'Ākāśagarbha'],
    aliases: [
      '虚空藏咒', '虚空藏心咒', '虚空藏菩萨咒', '虚空藏菩萨心咒', '虚空藏求闻持咒',
      '求闻持咒', '求闻持真言', '求闻持法', '虚空藏经', 'akasagarbha',
    ],
    canonIds: ['T20n1145', 'T20n1146', 'T20n1147', 'T20n1148', 'T20n1149'],
    zhTitleTerms: ['虚空藏', '求闻持'],
    sktTitleTerms: ['akasagarbha'],
  },
  {
    id: 'marici',
    displayTerms: ['摩利支天', '摩里支菩薩', 'Mārīcī'],
    aliases: ['摩利支天咒', '摩利支天心咒', '摩利支天陀罗尼', '摩利支天经', '摩利支天', '摩里支', 'marici'],
    canonIds: ['T21n1254', 'T21n1255a', 'T21n1255b', 'T21n1256', 'T21n1257', 'T21n1258'],
    zhTitleTerms: ['摩利支', '摩里支'],
    sktTitleTerms: ['marici'],
  },
  {
    id: 'vajravidarana',
    displayTerms: ['金剛摧碎陀羅尼', '壞相金剛', 'Vajravidāraṇa'],
    aliases: ['金刚摧碎陀罗尼', '金刚摧碎咒', '摧碎金刚咒', '坏相金刚咒', '坏相金刚', '金刚摧破', 'vajravidarana'],
    canonIds: ['T21n1222a', 'T21n1222b'],
    zhTitleTerms: ['金刚摧碎', '坏相金刚', '金刚摧破'],
    sktTitleTerms: ['vajravidarana'],
  },
  {
    id: 'ragaraja',
    displayTerms: ['愛染明王', '金剛峯樓閣一切瑜伽瑜祇經', 'Rāgarāja'],
    aliases: ['爱染明王咒', '爱染明王心咒', '爱染明王真言', '爱染明王', '爱染王咒', '爱染王', 'ragaraja'],
    canonIds: ['T18n0867'],
    zhTitleTerms: ['爱染明王', '爱染王', '金刚峰楼阁一切瑜伽瑜祇'],
    sktTitleTerms: ['ragaraja', 'maharaga'],
  },
  {
    id: 'yamantaka',
    displayTerms: ['大威德明王', '降閻魔尊', 'Yamāntaka', 'Vajrabhairava'],
    aliases: ['大威德明王咒', '大威德金刚咒', '大威德明王', '大威德金刚', '降阎魔尊', 'yamantaka', 'vajrabhairava'],
    canonIds: ['T21n1214', 'T21n1215', 'T21n1216'],
    zhTitleTerms: ['大威德明王', '降阎魔', '大威德陀罗尼'],
    sktTitleTerms: ['yamantaka', 'vajrabhairava'],
  },
  {
    id: 'mahakala',
    displayTerms: ['大黑天神', '摩訶迦羅', 'Mahākāla'],
    aliases: ['大黑天咒', '大黑天心咒', '大黑天真言', '大黑天神', '大黑天', '摩诃迦罗', 'mahakala'],
    canonIds: ['T21n1287'],
    zhTitleTerms: ['大黑天', '摩诃迦罗'],
    sktTitleTerms: ['mahakala'],
  },
  {
    id: 'jambhala_vaisravana',
    displayTerms: ['黃財神', '毘沙門天王', '多聞天王', 'Jambhala', 'Vaiśravaṇa'],
    aliases: [
      '黄财神心咒', '黄财神咒', '黄财神', '财神咒', '财宝天王咒', '财宝天王',
      '毗沙门天咒', '毗沙门天王', '多闻天王咒', '多闻天王', '瞻巴拉',
      'jambhala', 'vaisravana', 'kubera',
    ],
    canonIds: ['T21n1245', 'T21n1247', 'T21n1248', 'T21n1249'],
    zhTitleTerms: ['黄财神', '毗沙门', '多闻天', '瞻巴拉', '财宝天王'],
    sktTitleTerms: ['jambhala', 'vaisravana'],
  },
  {
    id: 'kurukulla',
    displayTerms: ['作明佛母', '咕嚕咕咧佛母', 'Kurukullā'],
    aliases: ['作明佛母心咒', '作明佛母咒', '作明佛母', '咕噜咕咧心咒', '咕噜咕咧佛母', 'kurukulla'],
    canonIds: ['T18n0892'],
    zhTitleTerms: ['作明佛母', '咕噜咕咧'],
    sktTitleTerms: ['kurukulla'],
  },
  {
    id: 'sarasvati',
    displayTerms: ['大辯才天女', '妙音天女', 'Sarasvatī'],
    aliases: ['辩才天女咒', '大辩才天女咒', '妙音天女咒', '大辩才天女', '辩才天女', 'sarasvati'],
    canonIds: ['T16n0665'],
    zhTitleTerms: ['辩才天', '妙音天'],
    sktTitleTerms: ['sarasvati'],
  },
  {
    id: 'padmasambhava',
    displayTerms: ['蓮花生大士心咒', '金剛上師心咒', 'Padmasambhava'],
    aliases: ['莲师心咒', '莲花生大士心咒', '莲花生心咒', '莲花生大士咒', '金刚上师心咒', '金刚七句', 'padmasambhava'],
    canonIds: [],
    zhTitleTerms: ['莲花生', '莲师'],
    sktTitleTerms: ['padmasambhava', 'gururinpoche'],
  },
  {
    id: 'shishi_yankou',
    displayTerms: ['救拔焰口餓鬼陀羅尼經', '變食真言', '甘露水真言', '破地獄真言'],
    aliases: [
      '变食真言', '变食咒', '甘露水真言', '甘露水咒', '破地狱真言', '破地狱咒',
      '开咽喉真言', '开咽喉咒', '施食咒', '施饿鬼咒', '蒙山施食', '瑜伽焰口', '焰口',
    ],
    canonIds: ['T21n1313', 'T21n1314', 'T21n1315', 'T21n1318', 'T21n1319', 'T21n1320'],
    zhTitleTerms: ['焰口', '施饿鬼', '变食', '甘露水', '破地狱', '开咽喉'],
    sktTitleTerms: [],
  },
  {
    id: 'ritual_purification',
    displayTerms: ['淨三業真言', '三部被甲護身法', '安土地真言', '補闕真言'],
    aliases: [
      '净三业真言', '净三业咒', '净口业真言', '净身业真言', '净意业真言',
      '净法界真言', '安土地真言', '补阙真言', '补阙圆满真言', '三昧耶戒真言',
    ],
    canonIds: ['T18n0905'],
    zhTitleTerms: ['净三业', '净口业', '净法界', '安土地', '补阙', '三昧耶戒', '三部被甲'],
    sktTitleTerms: [],
  },
  {
    id: 'hariti',
    displayTerms: ['鬼子母神', '訶利帝母', 'Hārītī'],
    aliases: ['鬼子母咒', '鬼子母真言', '鬼子母经', '鬼子母', '诃利帝母咒', '诃利帝母', 'hariti'],
    canonIds: ['T21n1260', 'T21n1261', 'T21n1262'],
    zhTitleTerms: ['鬼子母', '诃利帝母'],
    sktTitleTerms: ['hariti'],
  },
  {
    id: 'navagraha_hokuto',
    displayTerms: ['北斗七星延命經', '七曜攘災決', 'Navagraha'],
    aliases: ['北斗七星咒', '北斗七星延命咒', '北斗七星经', '九曜咒', '七曜攘灾', 'navagraha'],
    canonIds: ['T21n1305', 'T21n1306', 'T21n1307', 'T21n1308'],
    zhTitleTerms: ['北斗七星', '七曜攘灾', '九曜'],
    sktTitleTerms: ['navagraha', 'saptagraha'],
  },
  {
    id: 'kalacakra',
    displayTerms: ['時輪金剛', '十相自在', 'Kālacakra'],
    aliases: ['时轮金刚咒', '时轮金刚心咒', '时轮金刚', '时轮续', '十相自在', 'kalacakra', 'kalachakra'],
    canonIds: [],
    zhTitleTerms: ['时轮金刚', '时轮续'],
    sktTitleTerms: ['kalacakra'],
  },
  {
    id: 'guhyasamaja',
    displayTerms: ['密集金剛', '密集續', 'Guhyasamāja'],
    aliases: ['密集金刚咒', '密集金刚心咒', '密集金刚', '密集续', 'guhyasamaja'],
    canonIds: ['T18n0885'],
    zhTitleTerms: ['密集金刚', '密集续', '一切如来金刚三业最上秘密大教王'],
    sktTitleTerms: ['guhyasamaja'],
  },
  {
    id: 'cakrasamvara',
    displayTerms: ['勝樂金剛', '上樂金剛', 'Cakrasaṃvara'],
    aliases: ['胜乐金刚咒', '胜乐金刚心咒', '胜乐金刚', '上乐金刚', 'cakrasamvara', 'chakrasamvara'],
    canonIds: [],
    zhTitleTerms: ['胜乐金刚', '上乐金刚', '胜乐续'],
    sktTitleTerms: ['cakrasamvara', 'samvara'],
  },
  {
    id: 'hevajra',
    displayTerms: ['喜金剛', '大悲空智金剛', 'Hevajra'],
    aliases: ['喜金刚咒', '喜金刚心咒', '喜金刚', '大悲空智金刚', 'hevajra'],
    canonIds: ['T18n0892'],
    zhTitleTerms: ['喜金刚', '大悲空智金刚'],
    sktTitleTerms: ['hevajra'],
  },
  {
    id: 'vajrakilaya',
    displayTerms: ['普巴金剛', '金剛橛', 'Vajrakīlaya'],
    aliases: ['普巴金刚咒', '普巴金刚心咒', '普巴金刚', '金刚橛咒', '金刚橛', 'vajrakilaya', 'vajrakila'],
    canonIds: [],
    zhTitleTerms: ['普巴金刚', '金刚橛'],
    sktTitleTerms: ['vajrakilaya', 'vajrakila'],
  },
  {
    id: 'pandaravasini_white_robed',
    displayTerms: ['白衣觀音', '白衣大士神咒', '蓮華部母', 'Pāṇḍaravāsinī'],
    aliases: [
      '白衣大士神咒', '白衣神咒', '白衣大士咒', '白衣观音咒', '白衣观音心咒',
      '白衣观音大士灵感神咒', '白衣观音', '白衣大士', '白衣佛母', 'pandaravasini',
    ],
    canonIds: [],
    entryIds: ['db15-vm-pandaravasini'],
    zhTitleTerms: ['白衣观音', '白衣大士', '莲华部母', '白衣佛母'],
    sktTitleTerms: ['pandaravasini'],
  },
  {
    id: 'pratityasamutpada_hetuprabhava',
    displayTerms: ['緣起法身偈', '緣生偈', '諸法從緣起', 'Pratītyasamutpāda', 'Ye Dharmā'],
    aliases: [
      '缘起咒', '缘起心咒', '缘起法身偈', '缘起偈', '缘生偈', '法身偈', '法身舍利偈',
      '诸法从缘起', 'yedharma', 'hetuprabhava', 'pratityasamutpada',
    ],
    canonIds: ['T16n0698', 'T16n0699', 'T16n0700', 'T02n0124'],
    entryIds: ['db15-vm-dharma-hetuprabhava'],
    zhTitleTerms: ['缘起法身偈', '缘生偈', '法身偈', '造塔延命功德经', '造塔功德经', '浴佛功德经'],
    sktTitleTerms: ['hetuprabhava', 'pratityasamutpada'],
  },
  {
    id: 'paritta_pali',
    displayTerms: ['巴利護衛經', '慈經', '寶經', '吉祥經', 'Paritta'],
    aliases: ['护卫经', '巴利护卫经', '慈经', '宝经', '吉祥经', '大吉祥经', '阿吒那胝经', 'paritta'],
    canonIds: [],
    zhTitleTerms: ['护卫经', '慈经', '宝经', '吉祥经', '阿吒那胝'],
    sktTitleTerms: ['paritta', 'metta', 'ratana', 'mangala', 'atanatiya'],
  },
];

// Terms shorter than 7 ASCII letters use word-boundary matching so "tara" never matches "anuttara"
const SHORT_BOUNDARY_THRESHOLD = 7;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const COMPILED_CANONICAL_CLUSTERS: CompiledCanonicalCluster[] = CANONICAL_SEARCH_CLUSTERS.map((raw) => {
  const canonIdSet = new Set<string>();
  const canonBaseIdSet = new Set<string>();
  for (const cid of raw.canonIds) {
    const low = cid.toLowerCase();
    canonIdSet.add(low);
    const base = low.replace(/[a-z]$/, '');
    if (base && base !== low) canonBaseIdSet.add(base);
  }

  const entryIdSet = new Set<string>(raw.entryIds || []);
  const zhTitleTerms = Array.from(
    new Set(raw.zhTitleTerms.map((t) => normalizeConcordanceLiteral(t)).filter(Boolean))
  );

  const sktShortTerms: string[] = [];
  const sktExactRegexes: RegExp[] = [];
  const sktLongSubstrings: string[] = [];
  for (const rawSkt of raw.sktTitleTerms) {
    const norm = normalizeConcordanceLiteral(rawSkt).replace(/\s+/g, '');
    if (!norm) continue;
    if (norm.length < SHORT_BOUNDARY_THRESHOLD) {
      sktShortTerms.push(norm);
      sktExactRegexes.push(new RegExp(`(?:^|[^a-z])${escapeRe(norm)}(?:$|[^a-z])`, 'i'));
    } else {
      sktLongSubstrings.push(norm);
    }
  }

  const highlightTerms = Array.from(
    new Set([...raw.displayTerms, ...raw.zhTitleTerms, ...raw.sktTitleTerms].filter((t) => t.length >= 2))
  );

  return {
    id: raw.id,
    displayTerms: raw.displayTerms,
    canonIdSet,
    canonBaseIdSet,
    entryIdSet,
    zhTitleTerms,
    sktShortTerms,
    sktExactRegexes,
    sktLongSubstrings,
    highlightTerms,
  };
});

const ALIAS_TO_CLUSTERS = new Map<string, CompiledCanonicalCluster[]>();
const CLUSTER_BY_ID = new Map<string, CompiledCanonicalCluster>();

CANONICAL_SEARCH_CLUSTERS.forEach((raw, idx) => {
  const compiled = COMPILED_CANONICAL_CLUSTERS[idx];
  CLUSTER_BY_ID.set(compiled.id, compiled);
  for (const alias of raw.aliases) {
    const k1 = normalizeConcordanceLiteral(alias);
    const k2 = k1.replace(/\s+/g, '');
    for (const key of [k1, k2]) {
      if (!key) continue;
      const list = ALIAS_TO_CLUSTERS.get(key);
      if (list) {
        if (!list.includes(compiled)) list.push(compiled);
      } else {
        ALIAS_TO_CLUSTERS.set(key, [compiled]);
      }
    }
  }
});

const ALIAS_ENTRIES: Array<[string, CompiledCanonicalCluster[]]> = Array.from(
  ALIAS_TO_CLUSTERS.entries()
);

// Trailing editorial/wrapper words that users often append to a known sutra/mantra alias
const WRAPPER_SUFFIXES = [
  '全本', '全文', '原典', '梵本', '梵文', '梵音', '注音', '拼音', '读音', '念诵', '发音',
].map((s) => normalizeConcordanceLiteral(s));

// Never strip down or prefix-expand overly broad generic Buddhist words
const GENERIC_STEM_STOPWORDS = new Set(
  [
    '一切', '根本', '大乘', '小乘', '佛说', '如来', '菩萨', '佛母', '秘密', '神通',
    '大佛', '佛顶', '金刚', '般若', '妙法', '大方', '大方广', '诸佛', '圣者', '无上',
    '广大', '圆满', '清净', '大威', '大明', '大神', '真言', '陀罗尼',
  ].map((s) => normalizeConcordanceLiteral(s))
);

const PREFIX_STOPWORDS = new Set<string>([
  ...GENERIC_STEM_STOPWORDS,
  ...[
    '观音', '观世音', '明王', '天女', '心咒', '神咒', '大藏', '藏经', '房山', '石经',
    '敦煌', '大正', '密教', '悉昙', '梵文', '梵音', '地天', '大吉', '吉祥', '无量',
  ].map((s) => normalizeConcordanceLiteral(s)),
  'mantra',
  'sutra',
  'dharani',
  'buddha',
  'bodhisatva',
  'tathagata',
  'deva',
  'devi',
]);

const PURE_HAN_RE = /^\p{Script=Han}+$/u;

/**
 * Lookup canonical sutra/dhāraṇī concordance clusters for a normalized literal query:
 * 1. Exact alias match (O(1))
 * 2. Wrapper-suffix stripped exact match (e.g. "楞严咒全本", "大悲咒梵音", "金刚经全文")
 * 3. Unambiguous live-typing prefix match (e.g. "楞严", "大悲", "准提", "尊胜", "宝箧",
 *    "法华", "华严", "地藏", "圆觉", "维摩", "大白伞", "sitatap", "nilakan") guarded so
 *    generic prefixes or prefixes spanning >2 distinct clusters never over-expand!
 */
export function lookupCanonicalClustersForQuery(normLitQuery: string): CompiledCanonicalCluster[] {
  const q = normLitQuery.trim();
  if (!q) return [];
  const compact = q.replace(/\s+/g, '');
  const direct = ALIAS_TO_CLUSTERS.get(q) || ALIAS_TO_CLUSTERS.get(compact);
  if (direct) return direct;

  // Strip wrapper modifiers like "楞严咒全本", "大悲咒梵音", "金刚经全文"
  for (const w of WRAPPER_SUFFIXES) {
    if (compact.length > w.length + 1 && compact.endsWith(w)) {
      const base = compact.slice(0, -w.length);
      const hit = ALIAS_TO_CLUSTERS.get(base);
      if (hit) return hit;
    }
  }

  // Unambiguous prefix lookup for partial typing / short stems (2+ CJK chars or 4+ Latin chars)
  if (!q.includes(' ') && !PREFIX_STOPWORDS.has(compact)) {
    const isPureHan = PURE_HAN_RE.test(compact);
    const minLen = isPureHan ? 2 : 4;
    const len = isPureHan ? Array.from(compact).length : compact.length;
    if (len >= minLen) {
      const matched: CompiledCanonicalCluster[] = [];
      for (let i = 0; i < ALIAS_ENTRIES.length; i++) {
        const [aliasKey, clusters] = ALIAS_ENTRIES[i];
        if (!aliasKey.startsWith(compact)) continue;
        for (let ci = 0; ci < clusters.length; ci++) {
          if (!matched.includes(clusters[ci])) {
            matched.push(clusters[ci]);
            if (matched.length > 2) return [];
          }
        }
      }
      if (matched.length >= 1 && matched.length <= 2) {
        return matched;
      }
    }
  }

  return [];
}

/**
 * Buddhist genre suffixes sorted longest-first, pre-folded with `foldCjkVariant`.
 * Used for generic literal stem relaxation on long-tail queries not in the top concordance list
 * (e.g. "深沙大将咒" -> "深沙大将", "伎艺天女咒" -> "伎艺天女", "宝贤大将咒" -> "宝贤大将").
 */
const GENERIC_GENRE_SUFFIXES: Array<{ suffix: string; kind: 'dharani' | 'sutra' | 'ritual' }> = (
  [
    ['根本心真言', 'dharani'],
    ['心中心真言', 'dharani'],
    ['根本心咒', 'dharani'],
    ['心中心咒', 'dharani'],
    ['大明陀罗尼', 'dharani'],
    ['根本陀罗尼', 'dharani'],
    ['随心真言', 'dharani'],
    ['随心咒', 'dharani'],
    ['根本真言', 'dharani'],
    ['根本咒', 'dharani'],
    ['大神咒', 'dharani'],
    ['大明咒', 'dharani'],
    ['大心咒', 'dharani'],
    ['心真言', 'dharani'],
    ['大真言', 'dharani'],
    ['陀罗尼经', 'dharani'],
    ['陀罗尼', 'dharani'],
    ['真言', 'dharani'],
    ['神咒', 'dharani'],
    ['心咒', 'dharani'],
    ['大咒', 'dharani'],
    ['明咒', 'dharani'],
    ['咒心', 'dharani'],
    ['咒语', 'dharani'],
    ['咒', 'dharani'],
    ['念诵仪轨', 'ritual'],
    ['念诵法', 'ritual'],
    ['成就法', 'ritual'],
    ['仪轨', 'ritual'],
    ['本愿经', 'sutra'],
    ['经全文', 'sutra'],
    ['经全本', 'sutra'],
    ['经', 'sutra'],
  ] as Array<[string, 'dharani' | 'sutra' | 'ritual']>
)
  .map(([s, kind]) => ({ suffix: normalizeConcordanceLiteral(s), kind }))
  .sort((a, b) => b.suffix.length - a.suffix.length);

export function stripBuddhistGenreSuffix(
  normLitQuery: string
): { stem: string; suffixKind: 'dharani' | 'sutra' | 'ritual' } | null {
  const q = normLitQuery.trim();
  if (!q || q.includes(' ') || !PURE_HAN_RE.test(q)) return null;
  const qChars = Array.from(q);
  if (qChars.length < 3) return null;

  for (const { suffix, kind } of GENERIC_GENRE_SUFFIXES) {
    if (!q.endsWith(suffix)) continue;
    const stem = q.slice(0, q.length - suffix.length);
    const stemChars = Array.from(stem);
    if (stemChars.length < 2) continue;
    if (GENERIC_STEM_STOPWORDS.has(stem)) continue;
    return { stem, suffixKind: kind };
  }
  return null;
}

export function extractCanonicalIds(taishoNo?: string, cbetaId?: string): Set<string> {
  const out = new Set<string>();
  const combined = `${cbetaId || ''} ${taishoNo || ''}`;
  const matches = combined.match(/\b[A-Z]{1,2}\d{2,3}n\d{3,4}[A-Za-z]?\b/gi);
  if (!matches) return out;
  for (const m of matches) {
    const low = m.toLowerCase();
    if (!ANTHOLOGY_CANON_ID_SET.has(low)) {
      out.add(low);
    }
  }
  // Reject omnibus/comparative records that cite 4+ distinct sutras so they never cross-contaminate
  if (out.size > 3) {
    out.clear();
  }
  return out;
}

function canonIdMatchesCluster(cidLower: string, cluster: CompiledCanonicalCluster): boolean {
  if (cluster.canonIdSet.has(cidLower)) return true;
  if (cluster.canonBaseIdSet.has(cidLower)) return true;
  const base = cidLower.replace(/[a-z]$/, '');
  if (base && base !== cidLower && cluster.canonIdSet.has(base)) return true;
  return false;
}

export function matchesClusterAgainstEntry(
  cluster: CompiledCanonicalCluster,
  doc: { entryId: string; canonIds: Set<string>; litTitle: string; litDeity: string }
): 'exact-id' | 'title' | 'deity' | null {
  if (cluster.entryIdSet.has(doc.entryId)) return 'exact-id';
  for (const cid of doc.canonIds) {
    if (canonIdMatchesCluster(cid, cluster)) return 'exact-id';
  }
  for (let i = 0; i < cluster.zhTitleTerms.length; i++) {
    if (doc.litTitle.includes(cluster.zhTitleTerms[i])) return 'title';
  }
  for (let i = 0; i < cluster.sktLongSubstrings.length; i++) {
    if (doc.litTitle.includes(cluster.sktLongSubstrings[i])) return 'title';
  }
  for (let i = 0; i < cluster.sktExactRegexes.length; i++) {
    if (cluster.sktExactRegexes[i].test(doc.litTitle)) return 'title';
  }
  for (let i = 0; i < cluster.zhTitleTerms.length; i++) {
    if (doc.litDeity.includes(cluster.zhTitleTerms[i])) return 'deity';
  }
  return null;
}

export function matchesClusterAgainstCanonItem(
  cluster: CompiledCanonicalCluster,
  item: { normId: string; litTitle: string }
): 'exact-id' | 'title' | null {
  if (canonIdMatchesCluster(item.normId, cluster)) return 'exact-id';
  for (let i = 0; i < cluster.zhTitleTerms.length; i++) {
    if (item.litTitle.includes(cluster.zhTitleTerms[i])) return 'title';
  }
  return null;
}

export function getCanonicalDisplaySuggestions(rawQuery: string): string[] {
  const norm = normalizeConcordanceLiteral(rawQuery);
  if (!norm) return [];
  const clusters = lookupCanonicalClustersForQuery(norm);
  if (clusters.length === 0) return [];
  const out = new Set<string>();
  const rawLower = rawQuery.trim().toLowerCase();
  for (const c of clusters) {
    for (const term of c.displayTerms) {
      if (term.toLowerCase() !== rawLower && normalizeConcordanceLiteral(term) !== norm) {
        out.add(term);
      }
    }
  }
  return Array.from(out);
}
