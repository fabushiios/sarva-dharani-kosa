/**
 * src/core/sanskrit/sanskritLexicon.ts
 *
 * Authoritative Multi-Layer Sanskrit-Chinese-English Lexicon, Pāṇinian Stemmer,
 * Dynamic-Programming Samāsa/Sandhi Compound Decomposer, 50 Siddhaṃ Akṣara-Mukha Engine,
 * and Full-Verse / Full-Dhāraṇī Semantic Translator.
 *
 * Lexical Sources Unified:
 * 1. DILA / DDBC《翻譯名義大集》(Mahāvyutpatti, 9,379 canonical Buddhist entries)
 * 2. Fo Guang / Soothill-Hodous / Karashima Buddhist Sanskrit-Chinese-English Dictionaries
 * 3. CBETA Taishō Vol. 54 Sanskrit-Chinese Lexicons (《梵語千字文》《梵語雜名》《翻梵語》《唐梵文字》)
 * 4. Franklin Edgerton's Buddhist Hybrid Sanskrit Dictionary (BHSD) & Cappeller's Sanskrit Dictionary
 * 5. Kūkai T84n2701《梵字悉曇字母并釋義》& Mahāvairocana-sūtra 50 Siddhaṃ Akṣara-mukha Gates
 */

import { SANSKRIT_CORE_LEXICON } from '../../data/generated/sanskritCoreLexicon';
import { cleanEditorialIast } from './transliterator';
import { tokenizeWordPhonemes } from './prosody';

export interface SanskritWordAnalysis {
  surface: string;
  normalized: string;
  stem: string;
  grammar: string;
  meaningZh: string;
  meaningEn: string;
  sourceLayer: 'lexicon' | 'inflected' | 'compound' | 'bija_aksara' | 'dhatu_mantra';
  components?: string[];
}

export interface VerseSemanticTranslation {
  meaningZh: string;
  meaningEn: string;
}

type LexiconTuple = [string, string?, string?];

/**
 * High-precision supplemental entries covering Six-Dynasties/Tang dhāraṇī mantra-padas,
 * Prakrit imperatives, Vedic/Upaniṣadic/Śaiva/Jaina canonical mantras, and common dhātus.
 */
const SUPPLEMENTAL_DHARANI_LEXICON: Record<string, LexiconTuple> = {
  // Praṇava, Mantra Seals & Connectors
  om: ['三身总持圣音（法报化三身摄受）', 'sacred Praṇava syllable embodying Trikāya', 'Praṇava · 圣音'],
  'oṃ': ['三身总持圣音（法报化三身摄受）', 'sacred Praṇava syllable embodying Trikāya', 'Praṇava · 圣音'],
  namo: ['归命、顶礼', 'homage, reverent salutation', 'Indecl. · 归敬词'],
  'namaḥ': ['归命、顶礼', 'homage, reverent salutation', 'Indecl. · 归敬词'],
  namas: ['归命、顶礼', 'homage, reverent salutation', 'Indecl. · 归敬词'],
  nama: ['归命、敬礼', 'homage, salutation', 'Indecl. · 归敬词'],
  'tadyathā': ['即说咒曰、所谓', 'namely, thus goes the mantra', 'Adv. · 咒引词'],
  'svāhā': ['圆满吉祥成就', 'hail! may auspicious accomplishment be sealed', 'Indecl. · 结印词'],
  svaha: ['圆满吉祥成就', 'auspicious accomplishment', 'Indecl. · 结印词'],
  'hūṃ': ['金刚不坏菩提心印、摧破诸障', 'adamantine bodhicitta seed syllable', 'Bīja · 金刚种子字'],
  hum: ['金刚不坏菩提心印', 'adamantine bodhicitta seed syllable', 'Bīja · 金刚种子字'],
  'phaṭ': ['顿断魔障、摧破无明', 'shatter obstacles and ignorance!', 'Bīja · 摧破音'],
  phat: ['顿断魔障、摧破无明', 'shatter obstacles!', 'Bīja · 摧破音'],
  'hrīḥ': ['莲华部心印（清净惭愧·弥陀观音种子）', 'Lotus-family seed of Amitābha & Avalokiteśvara', 'Bīja · 莲华种子字'],
  'dhīḥ': ['文殊般若心印（甚深智慧总持）', 'Mañjuśrī wisdom seed syllable (prajñā)', 'Bīja · 般若种子字'],
  'śrīṃ': ['吉祥宝部心印（福德庄严总持）', 'auspicious Lakṣmī/Ratna-family seed syllable', 'Bīja · 吉祥种子字'],
  'klīṃ': ['金刚钩召敬爱心印', 'magnetizing seed syllable of attraction & compassion', 'Bīja · 敬爱种子字'],
  'aiṃ': ['妙音辩才智慧心印', 'Sarasvatī eloquence & wisdom seed syllable', 'Bīja · 辩才种子字'],
  'krīṃ': ['威猛智火断障心印', 'fierce transformative wisdom seed syllable', 'Bīja · 智火种子字'],
  'strīṃ': ['救度母速疾拔济心印', 'Tārā swift-liberation seed syllable', 'Bīja · 救度种子字'],
  'bhrūṃ': ['一字顶轮王与尊胜佛顶最上心印', 'Uṣṇīṣa-cakravartin & Vijayā crown seed syllable', 'Bīja · 佛顶种子字'],
  'drūṃ': ['佛顶庄严结界心印', 'adamantine Uṣṇīṣa protection seed syllable', 'Bīja · 佛顶种子字'],
  'ṭrūṃ': ['金刚顶护身结界心印', 'vajra-armor protection seed syllable', 'Bīja · 结界种子字'],
  'trūṃ': ['大白伞盖佛顶金刚结界心印', 'Sitātapatrā Uṣṇīṣa vajra-protection seed syllable Trūṃ', 'Bīja · 佛顶种子字'],
  'trāṃ': ['宝生如来宝部灌顶种子字', 'Ratnasaṃbhava jewel-family seed syllable Trāṃ', 'Bīja · 宝部种子字'],
  'trāḥ': ['宝生如来与虚空藏菩萨宝部种子字', 'Ratnasaṃbhava & Ākāśagarbha jewel-family seed syllable Trāḥ', 'Bīja · 宝部种子字'],
  'vaṃ': ['金刚界大日智法身水轮甘露种子', 'Vajradhātu Mahāvairocana ambrosia seed syllable', 'Bīja · 智法身种子'],
  'raṃ': ['火大清净智火种子（焚尽罪垢）', 'Agni wisdom-fire purifying seed syllable', 'Bīja · 火大种子'],
  'laṃ': ['地大金刚坚固种子（出生万德）', 'Pṛthivī earth-mandala stability seed syllable', 'Bīja · 地大种子'],
  'yaṃ': ['风大自在除障种子', 'Vāyu wind-mandala swiftness seed syllable', 'Bīja · 风大种子'],
  'haṃ': ['不动明王种子字（汉密五大属风大，藏密五大属空大）', 'Acala Vidyārāja seed syllable Haṃ (wind/vāyu in Shingon; space/ākāśa in Indo-Tibetan)', 'Bīja · 明王种子'],
  'hāṃ': ['不动尊威猛降魔心印', 'Acala Vidyārāja wrathful compassion seed syllable', 'Bīja · 明王种子'],
  'khaṃ': ['大空无碍法界虚空种子', 'boundless Dharmadhātu sky seed syllable', 'Bīja · 虚空种子'],
  'gaṃ': ['欢喜天除障通达种子', 'Gaṇapati obstacle-removing seed syllable', 'Bīja · 除障种子'],
  'duṃ': ['难近母摧伏魔怨护法种子', 'Durgā protective victory seed syllable', 'Bīja · 护法种子'],
  'glauṃ': ['宝生大地坚固福聚种子', 'radiant earth-jewel abundance seed syllable', 'Bīja · 宝生种子'],
  'kṣauṃ': ['狮面威神破障种子', 'Narasimha/Simhamukhā lion-roar protection seed', 'Bīja · 威神种子'],
  'sauḥ': ['清净法性常乐种子', 'pure transcendent consciousness seed syllable', 'Bīja · 心性种子'],
  'jaḥ': ['金刚钩召摄引入坛种子', 'Vajra-hook summoning seed syllable (ākarṣaṇa)', 'Bīja · 四摄种子'],
  'hoḥ': ['金刚欢喜三昧耶融摄种子', 'Vajra-joy samaya-union seed syllable', 'Bīja · 四摄种子'],
  'hiḥ': ['威神遣除破障声印', 'wrathful dispelling seed exclamation', 'Bīja · 遣障音'],
  he: ['咄！圣尊！', 'O! Hail!', 'Interj. · 呼请叹词'],
  ho: ['呼请垂听！', 'Ho! O Blessed One!', 'Interj. · 呼请叹词'],
  bho: ['仁者圣众！', 'O Venerable Ones!', 'Interj. · 呼请叹词'],
  'bhoḥ': ['圣者垂鉴！', 'O Noble Ones!', 'Interj. · 呼请叹词'],

  // Canonical Sitātapatrā / Fangshan Shurangama Terms (eliminates noisy compound splits like sarveṣāṃ->湖相)
  'sarveṣāṃ': ['一切之、彼等一切众生之', 'of all, for all', 'Pron.Gen.Pl. · 一切属格复数'],
  'sarvaṅga': ['一切支分、周身百骸', 'all limbs, the whole body (sarvāṅga)', 'Noun · 全身支分'],
  'sarvāṅga': ['一切支分、周身百骸', 'all limbs, the whole body', 'Noun · 全身支分'],
  'mahāghorāṃ': ['大威怖尊、大可畏降魔母', 'greatly formidable protective goddess (Acc.Sg.F.)', 'Adj./Noun · 大威怖'],
  'duḥsvapna': ['恶梦、不祥梦境', 'evil dream, nightmare', 'Noun · 恶梦'],
  'duḥsvapnanāṃ': ['诸恶梦之', 'of evil dreams (duḥsvapnānāṃ)', 'Noun.Gen.Pl. · 恶梦'],
  'vajrādaṇḍīṃ': ['持金刚棒母、金刚杖大明母', 'Vajradaṇḍī (vajra-staff protective goddess, Acc.Sg.)', 'Prop.Noun · 金刚杖母'],
  'vajradaṇḍīṃ': ['持金刚棒母、金刚杖大明母', 'Vajradaṇḍī (vajra-staff protective goddess, Acc.Sg.)', 'Prop.Noun · 金刚杖母'],
  'narāyaṇa': ['那罗延天（遍入天、金刚大力护法）', 'Nārāyaṇa (Viṣṇu as Dharma protector)', 'Prop.Noun · 那罗延天'],
  'nārāyaṇa': ['那罗延天（遍入天、金刚大力护法）', 'Nārāyaṇa (Viṣṇu as Dharma protector)', 'Prop.Noun · 那罗延天'],
  'paṃcamahāmudra': ['五大手印', 'five great mudrās (pañcamahāmudrā)', 'Noun · 五大手印'],
  'garudebhyaḥ': ['向诸迦楼罗（金翅鸟王众）', 'to Garuḍas (golden-winged mythic birds)', 'Noun.Dat.Pl. · 迦楼罗众'],
  'garuḍebhyaḥ': ['向诸迦楼罗（金翅鸟王众）', 'to Garuḍas', 'Noun.Dat.Pl. · 迦楼罗众'],
  'agniye': ['向火天女（阿耆尼护法天母）', 'to Āgneyī (fire-deity consort, Dat.Sg.F.)', 'Prop.Noun · 火天母'],
  'kālādaṇḍīye': ['向黑杖天女（大黑天持杖母）', 'to Kāladaṇḍī (fierce black-staff goddess, Dat.Sg.F.)', 'Prop.Noun · 黑杖母'],
  'raudriye': ['向大自在天女（暴恶降魔天母）', 'to Raudrī (fierce consort of Rudra, Dat.Sg.F.)', 'Prop.Noun · 暴恶天母'],
  'adhimuktaka': ['阿地目多迦（胜解尸林名）', 'Adhimuktaka (sacred charnel ground)', 'Prop.Noun · 尸林名'],
  'śmaśanavāsiniye': ['向住尸林天母', 'to the charnel-ground dwelling goddess (śmaśānavāsinyai)', 'Prop.Noun · 尸林住母'],
  'śmaśānavasine': ['向住尸林者（寒林修行尊）', 'to the charnel-ground dweller (śmaśānavāsine)', 'Noun.Dat.Sg. · 住尸林者'],
  'gandhāhārā': ['食香鬼、啖香精气鬼神', 'fragrance-eating spirit (gandha + āhāra)', 'Noun · 食香鬼'],
  'ḍākaḍākinī': ['荼迦与荼吉尼（男女空行神众）', 'Ḍākas and Ḍākinīs (male & female sky-going spirits)', 'Noun · 荼迦空行众'],
  'ḍākaḍakinī': ['荼迦与荼吉尼（男女空行神众）', 'Ḍākas and Ḍākinīs', 'Noun · 荼迦空行众'],

  // Six-Dynasties / Tang Dhāraṇī Terms (including T21n1336 Seven Buddhas Dhāraṇī!)
  'paṭu': ['敏锐神验、善巧威灵', 'keen, skillful, efficacious in spiritual power', 'Adj. · 形容词'],
  'cipaṭu': ['集智敏锐、觉察神验', 'keen in gathering wisdom & mindfulness', 'Mantra-pada · 真言妙句'],
  'hunupaṭu': ['护摩遣障神验、献供除厄', 'efficacious in sacred oblation & dispelling harm', 'Mantra-pada · 真言妙句'],
  'ājñāpaṭu': ['如来教敕威令神验', 'efficacious in awakened command & authority', 'Tatpuruṣa · 依主释复合词'],
  'jñapaṭu': ['圣智觉了敏锐神验', 'keen and efficacious in gnosis', 'Karmadhāraya · 持业释'],
  'tuhunapaṭu': ['勇猛护摩除障神验', 'swift and efficacious in protective oblation', 'Mantra-pada · 真言妙句'],
  'śamanapaṭu': ['寂静息灾神验善巧', 'skillful and efficacious in pacifying afflictions', 'Tatpuruṣa · 依主释复合词'],
  'śamanu': ['寂静调伏、息灭灾患', 'pacifying, calming all disturbances', 'Nom./Adj. · 寂静义'],
  'suśruta': ['妙闻具足、善闻佛法', 'well-heard, auspiciously learned in Dharma', 'Adj. · 过去分词'],
  'suśrutena': ['借由善妙多闻之力', 'through auspicious hearing of the Dharma', 'Inst. Sg. · 具格单数'],
  'mṛgīhunapaṭu': ['寻伺观照护摩神验', 'keen in contemplative inquiry & oblation', 'Mantra-pada · 真言妙句'],
  ihutena: ['借由此处至诚献供之力', 'by this sacred offering & invocation here', 'Inst. Sg. · 具格单数'],
  'miligīte': ['和合梵呗妙音赞咏中', 'in harmonious sacred chant and union', 'Loc./Voc. · 处格/呼格'],
  sajñate: ['正知正觉相应成就', 'endowed with clear right perception', 'Loc./3rd Sg. · 正知义'],
  'vijñāna': ['圣智了别、清净心识', 'discerning consciousness, clear cognition', 'Noun · 名词'],
  'vijñānena': ['借由清明圣智了别之力', 'through discerning spiritual consciousness', 'Inst. Sg. · 具格单数'],
  uccatutena: ['借由高广超胜称扬之力', 'through exalted proclamation & ascension', 'Inst. Sg. · 具格单数'],
  ucatu: ['高显超胜、称扬妙法', 'may it rise exalted and resound', 'Impv. · 祈使式'],
  tena: ['借由彼力、以是因缘', 'by that truth, thereby, through that power', 'Pron. Inst. · 代词具格'],

  // Canonical Esoteric Mantra-Padas (Amoghavajra, Śubhakarasimha, Zhiyi & Dhāraṇī-saṃgraha)
  hili: ['定慧摄持、心无散乱（希利）', 'meditative absorption & steadfast mindfulness', 'Mantra-pada · 陀罗尼密语'],
  mili: ['契合本尊三昧、慈悲冥合（弥利）', 'intimate union with the deity samādhi', 'Mantra-pada · 陀罗尼密语'],
  kili: ['金刚橛威神警觉、摧伏魔军（吉栗）', 'vajra-kīla transfixing obstacles & awakening', 'Mantra-pada · 陀罗尼密语'],
  cili: ['积集一切白净善法功德（唧哩）', 'gathering pure Dharmic merits & radiance', 'Mantra-pada · 陀罗尼密语'],
  siri: ['吉祥福德流注庄严（悉哩/室利）', 'auspicious Śrī fortune & sacred grace', 'Mantra-pada · 吉祥密语'],
  ciri: ['久远常恒护持不退（唧哩）', 'enduring steadfast protection & mindfulness', 'Mantra-pada · 陀罗尼密语'],
  miri: ['慈愍覆护一切有情（弭哩）', 'compassionate shelter & soothing grace', 'Mantra-pada · 陀罗尼密语'],
  ghiri: ['金刚山坚固任持不动（拟哩）', 'mountain-firm immovable protection', 'Mantra-pada · 陀罗尼密语'],
  giri: ['宝山王安住不动、高胜摄护', 'steadfast sacred mountain peak', 'Noun/Mantra · 名词/密语'],
  gamari: ['无碍周遍通行十方（誐么哩）', 'unobstructed traversal across realms', 'Mantra-pada · 陀罗尼密语'],
  gaha: ['摄持容受甚深法藏', 'grasping & retaining profound Dharma', 'Mantra-pada · 陀罗尼密语'],
  'gargāri': ['雷音震吼破除诸障', 'thundering roar dispelling hindrances', 'Mantra-pada · 陀罗尼密语'],
  gagari: ['虚空周遍清净自在', 'pervading boundless sky-like purity', 'Mantra-pada · 陀罗尼密语'],
  gambhari: ['甚深法海渊广难测', 'profound ocean-like Dharma depth', 'Voc. Fem. · 呼格阴性'],
  gabhi: ['甚深胎藏秘要安住', 'abiding in deep matrix mystery', 'Mantra-pada · 陀罗尼密语'],
  gahi: ['深密摄受护念不失', 'holding & safeguarding esoteric grace', 'Mantra-pada · 陀罗尼密语'],
  gamani: ['自在趣入菩提胜道', 'guiding swiftly onto the path of awakening', 'Voc. Fem. · 呼格阴性'],
  gare: ['除毒清凉护命尊', 'neutralizing poison & granting vitality', 'Voc. Fem. · 呼格阴性'],
  guha: ['秘密藏护持尊', 'guardian of the esoteric secret treasury', 'Voc./Impv. · 秘密守护'],
  guhani: ['秘密总持摄护佛母', 'goddess who conceals & guards from all harm', 'Voc. Fem. · 呼格阴性'],
  mucile: ['速疾解脱系缚尊（亩唧隶）', 'O Liberator who loosens every bond!', 'Voc. Fem. · 呼格阴性'],
  huru: ['疾速拔济除障（虎噜）', 'swiftly rescue and dispel all afflictions!', 'Mantra-Impv. · 速疾祈请'],
  curu: ['速疾运转妙法加持（祖噜）', 'swiftly set sacred blessings in motion!', 'Mantra-Impv. · 速疾祈请'],
  muru: ['速疾摧碎烦恼结缚（亩噜）', 'swiftly dissolve karmic knots & obstacles!', 'Mantra-Impv. · 速疾祈请'],
  suru: ['甘露妙流普润群生（素噜）', 'stream forth auspicious ambrosia!', 'Mantra-Impv. · 甘露祈请'],
  turu: ['迅疾度脱一切危厄（都噜）', 'swiftly ferry across all perils!', 'Mantra-Impv. · 速疾度脱'],
  dhuru: ['坚固任持总持法印（度噜）', 'firmly uphold the dhāraṇī seal!', 'Mantra-Impv. · 任持祈请'],
  kuru: ['祈请成办羯磨事业（俱噜）', 'accomplish & enact this sacred work!', 'Impv. 2nd Sg. · 祈使式'],
  hulu: ['威猛速疾摄护除灾（呼嚧）', 'swiftly protect and sweep away calamity!', 'Mantra-Impv. · 速疾祈请'],
  culu: ['鼓动法水涤除罪垢（主嚧）', 'stir the purifying waters of compassion!', 'Mantra-Impv. · 清净祈请'],
  mulu: ['拔除无明根本惑障（穆嚧）', 'uproot fundamental ignorance & harm!', 'Mantra-Impv. · 拔除祈请'],
  sulu: ['妙善安隐顺成胜愿（苏嚧）', 'grant smooth auspicious fulfillment!', 'Mantra-Impv. · 吉祥祈请'],
  ili: ['法界平等摄持心印（伊利）', 'primordial Dharma-realm equipoise', 'Mantra-pada · 陀罗尼密语'],
  meli: ['大悲和合融通无碍（迷利）', 'harmonious union of wisdom & compassion', 'Mantra-pada · 陀罗尼密语'],
  dhiri: ['禅定坚固总持不失（地利）', 'steadfast meditative retention (dhṛti)', 'Mantra-pada · 禅定总持'],
  bhiri: ['无畏威神震伏魔怨（毗利）', 'fearless spiritual majesty', 'Mantra-pada · 无畏密语'],
  sara: ['流注周遍、速行护念（萨啰）', 'flow forth and pervade with blessing!', 'Impv. 2nd Sg. · 祈使式'],
  cara: ['行持妙道、周游救护（左啰）', 'move forth in compassionate activity!', 'Impv. 2nd Sg. · 祈使式'],
  cala: ['震动警觉、破除昏沉（左攞）', 'stir awake and shake off delusion!', 'Impv. 2nd Sg. · 祈使式'],
  jvala: ['炽燃光明、放光普照（入嚩攞）', 'blaze forth with wisdom radiance!', 'Impv. 2nd Sg. · 祈使式'],
  paca: ['成熟善根、烧尽业障（跛左）', 'ripen merit and burn away karmic obstructions!', 'Impv. 2nd Sg. · 祈使式'],
  matha: ['摧碎魔军与我慢烦恼（末他）', 'churn and crush demonic hindrances!', 'Impv. 2nd Sg. · 祈使式'],
  marda: ['调伏摧碾一切恶障（末娜）', 'subdue and pulverize all evil forces!', 'Impv. 2nd Sg. · 祈使式'],
  hana: ['击破怨魔与无明惑（贺曩）', 'strike down afflictions and mara-forces!', 'Impv. 2nd Sg. · 祈使式'],
  daha: ['智火焚净一切罪垢（娜贺）', 'incinerate all defilements with wisdom-fire!', 'Impv. 2nd Sg. · 祈使式'],
  bandha: ['结界系缚邪魔外障（满驮）', 'bind obstructive spirits & seal the boundary!', 'Impv. 2nd Sg. · 祈使式'],
  chinda: ['断除烦恼结使缠缚（嗔陀）', 'sever every fetter and hostile spell!', 'Impv. 2nd Sg. · 祈使式'],
  bhinda: ['劈破无明坚固执障（牝陀）', 'cleave asunder stubborn ignorance!', 'Impv. 2nd Sg. · 祈使式'],
  'rakṣa': ['拥护、守护', 'protect, guard and shelter!', 'Impv. 2nd Sg. · 祈使守护'],
  gopaya: ['护念、摄护周全', 'guard, cherish and watch over!', 'Impv. 2nd Sg. · 祈使守护'],
  'tiṣṭha': ['祈请安住加持', 'abide steadfastly & bestow grace!', 'Impv. 2nd Sg. · 祈使安住'],
  smara: ['祈请忆念本誓', 'remember Your primordial vow!', 'Impv. 2nd Sg. · 祈使忆念'],
  anusmara: ['随念本昔弘誓大愿', 'recall Your ancient compassionate vow!', 'Impv. 2nd Sg. · 祈使随念'],
  ehi: ['善来降临坛场（翳呬）', 'come forth, O Blessed One!', 'Impv. 2nd Sg. · 奉请降临'],
  'ehyehi': ['祈请速疾降临道场（翳呬翳呬）', 'come, come swiftly to this sanctuary!', 'Impv. · 再三奉请'],
  'lakṣmī': ['大吉祥天女 / 功德吉祥相', 'Lakṣmī; supreme auspiciousness and spiritual splendor', 'Noun Fem. · 吉祥本尊'],
  'śrīlakṣmī': ['大吉祥天女（室哩洛乞讖弭）', 'Śrī-Lakṣmī, Goddess of Supreme Auspiciousness', 'Noun Fem. · 大吉祥本尊'],
  'vidhvaṃsana': ['摧破、毁灭恶障', 'destruction and shattering of obstacles', 'Noun Neut. · 摧破除障'],
  'prasādana': ['澄净安抚、调伏欢喜', 'pacification, purification, bringing serenity', 'Noun Neut. · 澄净安抚'],
  'utsādana': ['拔除、荡除恶障', 'uprooting and eradicating hindrances', 'Noun Neut. · 拔除除障'],
  'karī': ['能作尊', 'accomplisher, maker (fem.)', 'Noun Fem. · 能作末支'],
  'karīṃ': ['能作尊', 'her who accomplishes (fem. acc.)', 'Acc. Fem. · 业格阴性'],
  'kara': ['能作者', 'maker, accomplisher', 'Noun/Suffix · 能作末支'],
  'karaṇī': ['能作尊', 'enactor, accomplisher (fem.)', 'Noun Fem. · 能作末支'],
  'nāśanī': ['能灭除者', 'destroyer, dispeller (fem.)', 'Noun Fem. · 能灭除尊'],
  'nivāraṇī': ['能遮止者', 'averter, warder-off (fem.)', 'Noun Fem. · 能遮止尊'],
  'mokṣaṇī': ['能解脱者', 'liberator (fem.)', 'Noun Fem. · 能解脱尊'],
  'chedanī': ['能斩断破除者', 'severer, cutter (fem.)', 'Noun Fem. · 能斩断尊'],
  'paritrāṇa': ['救护、救度', 'protection, rescue, deliverance', 'Noun Neut. · 救护'],
  'tārā': ['圣救度佛母（度母）', 'Tārā, Saviouress Bodhisattva', 'Noun Fem. · 救度本尊'],
  'tāre': ['圣救度佛母！（呼格）', 'O Tārā, Saviouress!', 'Voc. Fem. · 呼格本尊'],
  'tuttāre': ['救苦度母（拔除八难恐惧）', 'O Tuttāre, Deliverer from all fears!', 'Voc. Fem. · 呼格本尊'],
  'ture': ['疾速救度母（速成一切胜愿）', 'O Ture, Swift Accomplisher!', 'Voc. Fem. · 呼格本尊'],

  // High-frequency Pronouns, Particles, Numerals & Vedic/Upaniṣadic/Jaina Core Vocabulary
  'māṃ': ['我（受持行者）', 'me (the practitioner)', 'Pron. Acc. · 第一人称业格'],
  mama: ['我之（行者所有）', 'my, of me (the practitioner)', 'Pron. Gen. · 第一人称属格'],
  me: ['于我、为我', 'to me, my', 'Pron. Dat./Gen. · 第一人称'],
  aham: ['我、吾身', 'I, myself', 'Pron. Nom. · 第一人称主格'],
  'ahaṃ': ['我、真我自性', 'I, the awakened self', 'Pron. Nom. · 第一人称主格'],
  tvam: ['汝、尊者您', 'Thou, You', 'Pron. Nom. · 第二人称主格'],
  'tvaṃ': ['汝、圣尊您', 'Thou, You', 'Pron. Nom. · 第二人称主格'],
  te: ['向汝、彼等', 'to Thee / they', 'Pron. · 代词'],
  'naḥ': ['我等、吾辈', 'us, our, to us', 'Pron. Pl. · 第一人称复数'],
  tat: ['彼、真如彼岸', 'That (ultimate reality)', 'Pron. Neut. · 指示代词'],
  tad: ['彼、如是真实', 'that, thus', 'Pron. Neut. · 指示代词'],
  idam: ['此、此妙法', 'this, this sacred Dharma', 'Pron. Neut. · 近指代词'],
  'idaṃ': ['此、此法门', 'this, here', 'Pron. Neut. · 近指代词'],
  ayam: ['此尊、此法', 'this one', 'Pron. Masc. · 近指代词'],
  'adaḥ': ['彼圆满法界', 'that transcendent fullness', 'Pron. Neut. · 远指代词'],
  yaḥ: ['凡彼…者', 'whoever, he who', 'Rel. Pron. · 关系代词'],
  yo: ['凡彼圣尊、能…者', 'who, whichever', 'Rel. Pron. · 关系代词'],
  yat: ['凡所…者', 'whatever, that which', 'Rel. Pron. · 关系代词'],
  yena: ['借由彼因缘', 'by which, whereby', 'Rel. Inst. · 关系代词具格'],
  tatra: ['于彼处、其中', 'there, therein', 'Adv. · 处所副词'],
  atra: ['于此处、今此', 'here, in this place', 'Adv. · 处所副词'],
  sarvatra: ['一切处、普皆周遍', 'everywhere, at all times & places', 'Adv. · 普遍副词'],
  'samantāt': ['周遍十方一切处', 'all around, in all ten directions', 'Adv. Abl. · 普周副词'],
  sadā: ['恒常、一切时', 'always, evermore', 'Adv. · 时间副词'],
  ca: ['及、与、并', 'and, also', 'Conj. · 连词'],
  vā: ['或、抑或', 'or', 'Conj. · 选择连词'],
  na: ['不、非、无', 'not, non-', 'Adv. · 否定词'],
  mā: ['勿、莫令', 'do not, let not', 'Prohib. · 禁止词'],
  eva: ['唯、正是、决定', 'indeed, verily, alone', 'Part. · 强调助词'],
  api: ['亦、虽、乃至', 'even, also', 'Part. · 助词'],
  iva: ['犹如、如同', 'like, just as', 'Part. · 比喻助词'],
  iti: ['如是（结句印定）', 'thus, so it is stated', 'Part. · 引用结词'],
  atha: ['尔时、次复吉祥启白', 'now, thereupon, auspiciously', 'Adv. · 发端词'],
  punar: ['复次、再三', 'again, furthermore', 'Adv. · 副词'],
  saha: ['俱共、与…同在', 'together with', 'Prep. · 俱格词'],
  vinā: ['远离、除却', 'without, free from', 'Prep. · 离格词'],
  asi: ['汝即是（当体即是）', 'Thou art', 'Verb 2nd Sg. · 系动词'],
  asti: ['有、真实安住', 'is, truly exists', 'Verb 3rd Sg. · 存在动词'],
  bhavati: ['成办、生起、安住', 'becomes, arises, is', 'Verb 3rd Sg. · 动词现在式'],
  bhavatu: ['愿成就、愿悉吉祥', 'may it be, let there be!', 'Impv. 3rd Sg. · 祈愿式'],
  bhavantu: ['愿一切皆得安乐成就', 'may all be blessed & accomplished!', 'Impv. 3rd Pl. · 祈愿复数'],
  santu: ['愿诸吉祥恒安住', 'may they all abide in peace!', 'Impv. 3rd Pl. · 祈愿复数'],
  syāt: ['愿得成就、当如是', 'may it be so', 'Opt. 3rd Sg. · 愿乐式'],
  siddhyantu: ['愿诸真言章句悉皆成就', 'may the mantra words be fully accomplished!', 'Impv. 3rd Pl. · 成就祈愿'],
  sidhyantu: ['愿诸真言章句悉皆成就', 'may all mantra-padas succeed!', 'Impv. 3rd Pl. · 成就祈愿'],
  mantrapadāni: ['一切真言秘密章句', 'sacred mantra words and phrases', 'Nom. Pl. · 主格复数'],
  mantrapada: ['真言章句、密咒句义', 'sacred mantra phrase', 'Tatpuruṣa · 复合名词'],
  astu: ['愿得成就、当如是', 'may it be so, let it be!', 'Impv. 3rd Sg. · 祈愿式'],
  'rātana': ['三宝珍宝（俗语 ratna）', 'precious jewel, Three Jewels (ratna)', 'Noun · 俗语名词'],
  'saṃmanta': ['普皆周遍（samanta）', 'all-pervading, universal', 'Adj./Adv. · 普周义'],
  'āha': ['如是宣说、佛言', 'spoke, declared thus', 'Perf. 3rd Sg. · 过去完成式'],
  'punaḥ': ['复次、再三', 'again, furthermore', 'Adv. · 副词'],
  'svāter': ['亢宿/善行吉祥星宿之', 'of the auspicious Svātī constellation (Arcturus)', 'Gen. Sg. · 属格单数'],
  'bhañja': ['摧碎破除一切魔障', 'shatter and break all obstacles!', 'Impv. 2nd Sg. · 祈使式'],
  'ciṭi': ['觉知警策妙音（唧置）', 'awakening mindfulness mantra-pada', 'Mantra-pada · 陀罗尼密语'],
  'bhagavāṃ': ['世尊、薄伽梵（具六德尊）', 'the Blessed One, Bhagavān', 'Nom. Sg. · 主格单数'],
  caiva: ['以及、亦复如是（ca + eva）', 'and indeed, likewise', 'Conj. · 连词合音'],
  avocat: ['宣说、开示教敕', 'spoke, proclaimed', 'Aor. 3rd Sg. · 不定过去式'],
  'tadīya': ['彼尊所属之、彼之', 'belonging to That One, His/Her', 'Poss. Adj. · 领属形容词'],
  // High-frequency corpus & liturgical stems
  padme: ['莲华尊、于清净莲华中', 'O Lotus / in the pure lotus', 'Voc./Loc. · 莲华尊'],
  samudgate: ['普皆升进、究竟涌现彼岸尊', 'O One completely risen / gone forth to awakening', 'Voc. Fem. · 普皆升进'],
  'gṛhṇa': ['请执持、摄受擒伏！', 'seize! grasp! take hold!', 'Impv. 2nd Sg. · 执持擒伏'],
  'gṛhṇā': ['执持、摄取', 'seize, hold, take', 'Verb · 执持'],
  'ātma': ['自身、本性真我', 'self, own nature, essence (ātman)', 'Noun · 自身/本性'],
  'yāvad': ['乃至、尽于、凡所及', 'as far as, until, as much as', 'Indecl. · 乃至'],
  'pratīccha': ['请纳受、慈悲领受供养！', 'accept! receive graciously!', 'Impv. 2nd Sg. · 纳受祈请'],
  ucyate: ['名为、说为、所宣说', 'is called, is declared, is spoken of', 'Pass. 3rd Sg. · 宣说'],
  'ānaya': ['请迎请、摄召降临！', 'bring forth! summon hither!', 'Impv. 2nd Sg. · 迎请摄召'],
  vande: ['我今敬礼、稽首顶礼', 'I salute, I bow in homage', 'Pres. 1st Sg. · 顶礼'],
  'pūja': ['供养、礼敬承事', 'worship, offering, veneration (pūjā)', 'Noun · 供养'],
  marma: ['要害、命门关节', 'vital spot, mortal point', 'Noun · 要害'],
  'śūla': ['刺痛、病痛、金刚三股戟', 'sharp pain, ache; spear, trident', 'Noun · 刺痛/矛戟'],
  'śūlam': ['刺痛、病痛、尖矛', 'sharp pain, ache; spear', 'Noun · 刺痛/矛戟'],
  guru: ['上师、尊师、重音节', 'spiritual teacher, guru; venerable', 'Noun/Adj. · 上师'],
  para: ['最胜、彼岸、他方', 'supreme, transcendent; other', 'Adj. · 最胜/他方'],
  mara: ['死厄、魔障', 'death, mortal peril', 'Noun · 死厄'],
  so: ['彼尊（连音式 saḥ）', 'he, that one (sandhi of saḥ)', 'Pron. Nom. · 指示代词'],
  ko: ['何者（连音式 kaḥ）', 'who, which (sandhi of kaḥ)', 'Pron. Interr. · 疑问代词'],
  soaham: ['彼即是我、心佛不二（so ’ham）', 'I am That (so ’ham)', 'Mantra-pada · 不二法句'],
  teapi: ['彼等亦然（te ’pi）', 'they also (te ’pi)', 'Pron.+Part. · 彼等亦'],
  koapi: ['任何一者（ko ’pi）', 'anyone, whosoever (ko ’pi)', 'Pron. Indef. · 不定代词'],

  // Famous Vedic / Upaniṣadic / Jaina Canonical Mantras in GRETIL
  bhūr: ['地界（初禅大地光明）', 'Earth realm (Bhūr-loka)', 'Vyāhṛti · 三界圣音'],
  'bhuvaḥ': ['空界（中空生命气息）', 'Atmosphere realm (Bhuvar-loka)', 'Vyāhṛti · 三界圣音'],
  svar: ['天界（光明智慧天界）', 'Heavenly light realm (Svar-loka)', 'Vyāhṛti · 三界圣音'],
  'svaḥ': ['天界（光明智慧天界）', 'Heavenly light realm (Svar-loka)', 'Vyāhṛti · 三界圣音'],
  'suvaḥ': ['大光明界', 'Celestial realm of light', 'Vyāhṛti · 圣音'],
  'savituḥ': ['大日生主光明尊之', 'of Savitṛ, the divine Solar Creator', 'Gen. Sg. · 属格单数'],
  vareṇyam: ['最胜堪受礼赞之', 'most supreme and adorable', 'Adj. Acc. · 形容词'],
  bhargo: ['清净除暗大光明', 'effulgent spiritual radiance', 'Noun · 名词'],
  bhargaḥ: ['清净除暗大光明', 'effulgent spiritual radiance', 'Noun · 名词'],
  dhīmahi: ['我等至心禅思观照', 'we meditate upon and contemplate', 'Opt. 1st Pl. · 禅观动词'],
  dhiyaḥ: ['清净般若心智', 'illuminated thoughts and intellects', 'Acc. Pl. · 复数'],
  dhiyo: ['清净般若心智', 'illuminated thoughts and intellects', 'Acc. Pl. · 复数'],
  pracodayāt: ['愿启发引导向善觉', 'may He inspire and awaken!', 'Opt. Caus. · 祈愿使动'],
  tryambakam: ['三目遍知大自在慈父', 'Three-eyed Lord Tryambaka', 'Acc. Sg. · 业格单数'],
  yajāmahe: ['我等虔诚礼敬献供', 'we worship and revere', 'Verb 1st Pl. · 礼赞动词'],
  sugandhim: ['妙香普熏功德具足', 'fragrant with divine virtue', 'Adj. Acc. · 形容词'],
  puṣṭivardhanam: ['滋养善根福慧增长尊', 'nourisher of spiritual fullness & vitality', 'Tatpuruṣa · 复合词'],
  urvārukam: ['成熟甘瓜（自然蒂落）', 'ripened cucumber/melon freed from its vine', 'Acc. Sg. · 比喻名词'],
  bandhanān: ['从生死轮回系缚中', 'from the bondage of mortality', 'Abl. Sg. · 从格'],
  mṛtyor: ['从死亡怖畏中', 'from death and impermanence', 'Abl. Sg. · 从格'],
  mukṣīya: ['愿令我解脱超度', 'may I be liberated!', 'Benedictive · 解脱祈愿'],
  māmṛtāt: ['永不退失甘露不死理体', 'never parted from immortality (amṛta)', 'Neg. + Abl. · 不离甘露'],
  asato: ['从虚妄不实中', 'from the unreal and illusory', 'Abl. Sg. · 从格'],
  sad: ['真实谛理（妙有实相）', 'Truth and ultimate Reality (Sat)', 'Noun · 实相义'],
  gamaya: ['祈请导引趣入', 'lead and guide me!', 'Impv. Caus. · 祈使引导'],
  tamaso: ['从无明暗冥中', 'from the darkness of ignorance', 'Abl. Sg. · 从格'],
  jyotir: ['智慧大光明', 'the supreme Light of wisdom', 'Noun · 光明义'],
  pūrṇam: ['圆满无缺法界体', 'infinite Wholeness, complete Perfection', 'Adj./Noun · 圆满义'],
  pūrṇāt: ['从圆满法界中', 'from infinite Wholeness', 'Abl. Sg. · 从格'],
  udacyate: ['流现升起', 'arises and manifests forth', 'Verb Pass. · 显现义'],
  ādāya: ['摄取受用已', 'having taken forth', 'Gerund · 连续体'],
  avaśiṣyate: ['依然圆满安住无减', 'Wholeness alone remains undiminished', 'Verb Pass. · 常住义'],
  arihantāṇaṃ: ['一切应供阿罗汉圣者（俗语属格复数）', 'to the Arhats, Conquerors of inner foes', 'Prakrit Gen. Pl. · 耆那圣号'],
  siddhāṇaṃ: ['一切究竟成就解脱圣者', 'to the liberated Siddhas', 'Prakrit Gen. Pl. · 成就圣众'],
  āyariyāṇaṃ: ['一切轨范阿阇梨导师', 'to the Ācārya spiritual masters', 'Prakrit Gen. Pl. · 轨范师'],
  uvajjhāyāṇaṃ: ['一切亲教师和尚', 'to the Upādhyāya scripture preceptors', 'Prakrit Gen. Pl. · 亲教师'],
  loe: ['于一切世间中（俗语 loke）', 'in the entire cosmos (loke)', 'Prakrit Loc. · 世间处格'],
  savvasāhūṇaṃ: ['一切清净修行沙门圣僧', 'to all pure Sādhus and mendicants', 'Prakrit Gen. Pl. · 一切贤圣'],

  // Wave-2A Authoritative Sitātapatrā / Śūraṅgama, Heart Sūtra & Top-55 Overrides
  bhagavate: ['向世尊（薄伽梵）', 'to the Blessed One (Bhagavān)', 'Dat.Sg. · 世尊为格'],
  bhagavata: ['世尊（薄伽梵）', 'Blessed One (Bhagavān)', 'Noun · 世尊'],
  'bhagavatā': ['由世尊（薄伽梵）', 'by the Blessed One (Bhagavān)', 'Inst.Sg. · 世尊具格'],
  'bhagavaṃstathāgatoṣṇīṣa': ['世尊如来大佛顶', 'O Blessed Tathāgata-Uṣṇīṣa', 'Samāsa · 佛顶尊号'],
  'stathāgatoṣṇīṣaṃ': ['如来大佛顶', 'the Tathāgata-Uṣṇīṣa', 'Samāsa · 佛顶尊号'],
  'tathāgatāyārhate': ['向如来、应供（阿罗汉）', 'to the Tathāgata, the Worthy One (Arhat)', 'Sandhi · 佛号为格'],
  'sugatāyārhate': ['向善逝、应供（阿罗汉）', 'to the Well-Gone One (Sugata), the Worthy One (Arhat)', 'Sandhi · 佛号为格'],
  'saptānāṃ': ['七（俱胝）之', 'of seven', 'Num.Gen.Pl. · 数词属格'],
  loke: ['于世间', 'in the world', 'Loc.Sg. · 处格单数'],
  sarve: ['一切诸尊', 'all (of them)', 'Pron.Nom.Pl. · 主格复数'],
  'arhatāṃ': ['诸阿罗汉（应供圣者）之', 'of the Arhats (Worthy Ones)', 'Gen.Pl. · 阿罗汉属格'],
  arhanta: ['阿罗汉（应供者）', 'Arhat, Worthy One', 'Noun · 阿罗汉'],
  'srotāpannānāṃ': ['诸须陀洹（预流圣者）之', 'of the Stream-Enterers (Srotāpannas)', 'Gen.Pl. · 预流果'],
  'sakṛdāgāmināṃ': ['诸斯陀含（一来圣者）之', 'of the Once-Returners (Sakṛdāgāmins)', 'Gen.Pl. · 一来果'],
  'anāgāmināṃ': ['诸阿那含（不还圣者）之', 'of the Non-Returners (Anāgāmins)', 'Gen.Pl. · 不还果'],
  'samyaggatānāṃ': ['诸正行正至圣者之', 'of those who have gone rightly', 'Gen.Pl. · 正至圣众'],
  'samyakpratipannānāṃ': ['诸正行正入圣者之', 'of those who have entered the right path', 'Gen.Pl. · 正行圣众'],
  samyak: ['正、如理、究竟圆满', 'right, proper, completely, rightly', 'Adv./Adj. · 如理正行'],
  srotas: ['水流、溪流、圣道法流', 'stream, current, river, spiritual stream', 'Noun · 法流'],
  'devarṣiṇāṃ': ['诸天仙圣者之', 'of the divine ṛṣis (seers)', 'Gen.Pl. · 天仙属格'],
  'siddhavidyādhārarṣiṇāṃ': ['诸成就持明仙人之', 'of the accomplished vidyādhara ṛṣis', 'Gen.Pl. · 持明仙众'],
  'śāpānugraha': ['咒诅与摄益（奖惩自在）', 'cursing and bestowing grace', 'Samāsa · 咒摄'],
  'samarthanāṃ': ['堪能自在者之', 'of those capable and empowered', 'Gen.Pl. · 堪能属格'],
  'samarthānāṃ': ['堪能自在者之', 'of those capable and empowered', 'Gen.Pl. · 堪能属格'],
  'brahmaṇe': ['向大梵天王', 'to Brahmā', 'Dat.Sg. · 大梵天'],
  indraya: ['向帝释天主（因陀罗）', 'to Indra, King of the Gods', 'Dat.Sg. · 帝释天'],
  'indrāya': ['向帝释天主（因陀罗）', 'to Indra, King of the Gods', 'Dat.Sg. · 帝释天'],
  rudra: ['噜捺罗天（暴恶大自在天）', 'Rudra (Śiva, fierce storm deity)', 'Prop.Noun · 暴恶天'],
  'rudrāya': ['向噜捺罗天（暴恶大自在天）', 'to Rudra (Śiva)', 'Dat.Sg. · 暴恶天'],
  'umāpati': ['乌摩天主（大自在天）', 'Umāpati (Lord of Umā, Śiva)', 'Prop.Noun · 大自在天'],
  'nārayaṇāya': ['向那罗延天（遍入天）', 'to Nārāyaṇa (Viṣṇu)', 'Dat.Sg. · 那罗延天'],
  'nārāyaṇāya': ['向那罗延天（遍入天）', 'to Nārāyaṇa (Viṣṇu)', 'Dat.Sg. · 那罗延天'],
  'pañcamahāmudrā': ['五大手印', 'five great mudrās (pañcamahāmudrā)', 'Samāsa · 五大手印'],
  'namaskṛtāya': ['向为诸尊所顶礼敬奉者', 'to the one revered and worshiped', 'Dat.Sg. · 敬礼为格'],
  'kāla': ['大黑天（迦罗）、时、青黑', 'Kāla (Mahākāla); time; dark-blue', 'Noun · 迦罗/时'],
  'kalāya': ['向大黑天（迦罗天）', 'to Kāla (Mahākāla)', 'Dat.Sg. · 大黑天'],
  'kālāya': ['向大黑天（迦罗天）', 'to Kāla (Mahākāla)', 'Dat.Sg. · 大黑天'],
  'tṛpura': ['三城（底哩补罗魔城）', 'Tripura (the Triple City)', 'Prop.Noun · 三城'],
  tripura: ['三城（底哩补罗魔城）', 'Tripura (the Triple City)', 'Prop.Noun · 三城'],
  'vidrapaṇā': ['摧破驱散', 'routing, putting to flight (vidrāpaṇa)', 'Noun · 摧破驱散'],
  'vidrāpaṇa': ['摧破驱散', 'routing, putting to flight', 'Noun · 摧破驱散'],
  vidrapaka: ['能摧破驱散者', 'router, one who puts to flight (vidrāpaka)', 'Agent · 能驱散者'],
  'vidrāpaka': ['能摧破驱散者', 'router, one who puts to flight', 'Agent · 能驱散者'],
  'matṛgaṇa': ['诸天母众（摩怛里伽拏）', 'host of Mātṛkā goddesses (mātṛgaṇa)', 'Samāsa · 天母众'],
  'matṛgaṇā': ['诸天母众（摩怛里伽拏）', 'host of Mātṛkā goddesses (mātṛgaṇa)', 'Samāsa · 天母众'],
  'mātṛgaṇa': ['诸天母众（摩怛里伽拏）', 'host of Mātṛkā goddesses', 'Samāsa · 天母众'],
  'kulāya': ['向部族（圣尊部众）', 'to the sacred family/lineage (kula)', 'Dat.Sg. · 部族为格'],
  'gajjakulāya': ['向象部（伽惹部族）', 'to the Elephant family (Gajakula)', 'Dat.Sg. · 象部为格'],
  'gajakulāya': ['向象部（伽惹部族）', 'to the Elephant family (Gajakula)', 'Dat.Sg. · 象部为格'],
  'śūrasena': ['勇猛军众', 'heroic host, valiant army', 'Samāsa · 勇猛军'],
  'rājaya': ['向王（法王）', 'to/for king, sovereign', 'Dat.Sg. · 王为格'],
  'bhaiṣajyaguruvaiḍūrya': ['药师琉璃光', 'Bhaiṣajyaguru Vaiḍūrya (Medicine Master of Lapis Lazuli)', 'Prop.Noun · 药师佛号'],
  prabha: ['光明、清净毫光', 'light, radiance, splendor', 'Noun · 光明'],
  salendra: ['娑罗树王', 'King of the Śāla Trees (Śālendra)', 'Prop.Noun · 娑罗树王'],
  'sālendra': ['娑罗树王', 'King of the Śāla Trees (Śālendra)', 'Prop.Noun · 娑罗树王'],
  'śālendra': ['娑罗树王', 'King of the Śāla Trees (Śālendra)', 'Prop.Noun · 娑罗树王'],
  'imāṃbhagavatastathāgatoṣṇīṣaṃ': ['此世尊如来大佛顶', 'this Tathāgata-Uṣṇīṣa of the Blessed One', 'Clause · 佛顶咒体'],
  'nāmāparājitaṃ': ['名号无能胜', 'named the Invincible (Aparājita)', 'Sandhi · 名无能胜'],
  'nāmāparājitāṃ': ['名号无能胜母', 'named the Invincible Goddess (Aparājitā)', 'Sandhi · 名无能胜母'],
  'sarvabhūta': ['一切部多鬼神（及诸生类）', 'all bhūtas (spirits and living beings)', 'Samāsa · 一切部多'],
  'paravidyācchedanīṃ': ['能斩断他方恶咒者', 'severer of hostile spells (paravidyā)', 'Acc.Sg.F. · 断恶咒母'],
  'mṛtyuparitrāṇākarīṃ': ['能救护令离死厄者', 'protector and rescuer from death', 'Acc.Sg.F. · 救死母'],
  'mṛtyuparitrāṇakarīṃ': ['能救护令离死厄者', 'protector and rescuer from death', 'Acc.Sg.F. · 救死母'],
  'caturaśītīnāṃ': ['诸八十四之', 'of eighty-four', 'Num.Gen.Pl. · 八十四'],
  'caturāśītīnāṃ': ['诸八十四之', 'of eighty-four', 'Num.Gen.Pl. · 八十四'],
  'grahasahasraṇāṃ': ['诸千类曜执鬼魅之', 'of thousands of seizing spirits (grahas)', 'Gen.Pl. · 千曜执'],
  'grahasahasrāṇāṃ': ['诸千类曜执鬼魅之', 'of thousands of seizing spirits (grahas)', 'Gen.Pl. · 千曜执'],
  'aṣṭanāṃ': ['诸八之', 'of eight', 'Num.Gen.Pl. · 八'],
  'aṣṭānāṃ': ['诸八之', 'of eight', 'Num.Gen.Pl. · 八'],
  'mahāgrahāṇāṃ': ['诸大曜执（八大恶星曜）之', 'of the great planetary grahas', 'Gen.Pl. · 大曜执'],
  'uttaraṇīṃ': ['能救渡令脱（灾难）者', 'rescuer, deliverer (fem.)', 'Acc.Sg.F. · 救渡母'],
  teja: ['威光、炽盛光明', 'splendor, radiance, fiery spiritual energy', 'Noun · 威光'],
  'āryatārā': ['圣救度佛母（圣多罗菩萨）', 'Noble Tārā, Saviouress Bodhisattva', 'Prop.Noun · 圣度母'],
  'āryatāra': ['圣救度佛母（圣多罗）', 'Noble Tārā', 'Prop.Noun · 圣度母'],
  vajramaleti: ['名号为“金刚鬘”', 'known as Vajramālā (Vajra-Garland)', 'Sandhi · 金刚鬘名'],
  'vajramāleti': ['名号为“金刚鬘”', 'known as Vajramālā (Vajra-Garland)', 'Sandhi · 金刚鬘名'],
  'padmāṃkaṃ': ['莲华标帜相（具莲华印记者）', 'marked with the lotus emblem (Padmāṅkā)', 'Acc.Sg. · 莲华印记'],
  'padmāṅkaṃ': ['莲华标帜相（具莲华印记者）', 'marked with the lotus emblem (Padmāṅkā)', 'Acc.Sg. · 莲华印记'],
  'caśantavai': ['且寂静安稳', 'and truly peaceful (ca śāntā vai)', 'Sandhi · 寂静安稳'],
  'saumyarūpāṃ': ['寂静慈柔妙相尊', 'of gentle, serene appearance', 'Acc.Sg.F. · 寂静相'],
  'śaṅkalā': ['宝锁链（商羯罗）', 'sacred chain (śṛṅkhalā)', 'Noun · 宝锁链'],
  'vajraśaṅkalāya': ['向金刚锁链母', 'to Vajraśṛṅkhalā (Vajra-Chain Goddess)', 'Dat.Sg. · 金刚锁链'],
  'śrāvaka': ['声闻（闻法圣弟子）', 'Śrāvaka, hearer/disciple of the Buddha', 'Noun · 声闻'],
  'saśrāvaka': ['兼及声闻众', 'together with the śrāvakas', 'Samāsa · 兼及声闻'],
  'pañcama': ['第五、第五位', 'fifth', 'Num.Ord. · 第五'],
  caturbhagini: ['四姊妹天女', 'the Four Sisters (Caturbhaginī)', 'Samāsa · 四姊妹'],
  'mṛtyubhayā': ['横死怖畏（死难怖畏）', 'fear or peril of death', 'Samāsa · 死难怖畏'],
  'grahanigrahakaraṇīṃ': ['能制伏曜执鬼魅者', 'subduer of seizing spirits (grahas)', 'Acc.Sg.F. · 制伏曜执母'],
  phala: ['果实、圣果', 'fruit, result, karmic fruition', 'Noun · 果实'],
  'vajrakaumārikulāndharī': ['金刚童女持族母', 'Vajrakaumārī, upholder of the vajra lineage', 'Prop.Noun · 金刚童女母'],
  'vajrakaumārikulandhari': ['金刚童女持族母尊', 'O Vajrakaumārī, upholder of the vajra lineage', 'Voc.F. · 金刚童女母'],
  'vajrakaumārī': ['金刚童女母（金刚娇摩哩）', 'Vajrakaumārī (Vajra-Maiden Goddess)', 'Prop.Noun · 金刚童女母'],
  'kulandharī': ['持族母（护持佛部种姓者）', 'upholder of the sacred lineage (kulandharī)', 'Noun · 持族母'],
  'vajrahastāca': ['以及持金刚手母', 'and Vajrahastā (Vajra-in-Hand Goddess)', 'Sandhi · 金刚手母'],
  'vajrahastā': ['持金刚手母', 'Vajrahastā (Vajra-in-Hand Goddess)', 'Prop.Noun · 金刚手母'],
  'kāṃcanamālikā': ['真金宝鬘母（金鬘明妃）', 'Kāñcanamālikā (Golden-Garland Goddess)', 'Prop.Noun · 金鬘母'],
  'kāñcanamālikā': ['真金宝鬘母（金鬘明妃）', 'Kāñcanamālikā (Golden-Garland Goddess)', 'Prop.Noun · 金鬘母'],
  'kusuṃbhāratnacaiva': ['以及红花珍宝母', 'and indeed Kusumbharatnā (Safflower-Jewel Goddess)', 'Sandhi · 红花宝母'],
  'kusumbharatnā': ['红花珍宝母（俱逊婆宝母）', 'Kusumbharatnā (Safflower-Jewel Goddess)', 'Prop.Noun · 红花宝母'],
  'verocanā': ['毗卢遮那（大日遍照佛母）', 'Vairocana / Vairocanā (Illuminator)', 'Prop.Noun · 毗卢遮那'],
  'vairocanā': ['毗卢遮那（大日遍照佛母）', 'Vairocanā (Illuminator Goddess)', 'Prop.Noun · 毗卢遮那'],
  'kulārthadāṃ': ['赐予部族义利者', 'bestower of the fulfillment of the Buddha-family', 'Acc.Sg.F. · 赐部利母'],
  'vijṛṃbhamāṇāca': ['以及奋迅示现母', 'and Vijṛmbhamāṇā (dynamically manifesting goddess)', 'Sandhi · 奋迅母'],
  'vijṛmbhamāṇā': ['奋迅示现母（毗日啉婆摩拏）', 'Vijṛmbhamāṇā (dynamically manifesting goddess)', 'Prop.Noun · 奋迅母'],
  savajra: ['具金刚、持金刚', 'endowed with the vajra', 'Bahuvrīhi · 具金刚'],
  'vajrātuṇḍīṃca': ['以及金刚喙母（金刚顿腻母）', 'and Vajratuṇḍī (Vajra-Beak/Navel Goddess)', 'Sandhi · 金刚喙母'],
  'vajratuṇḍī': ['金刚喙母（金刚顿腻母）', 'Vajratuṇḍī (Vajra-Beak/Navel Goddess)', 'Prop.Noun · 金刚喙母'],
  'śvetāca': ['以及大白清净母', 'and Śvetā (the Pure White Goddess)', 'Sandhi · 大白母'],
  'śaśī': ['皎月、清凉月轮', 'moon, lunar radiance (śaśin)', 'Noun · 月轮'],
  'śaśiprabhāṃ': ['皎月光明母', 'Moon-Radiant Goddess (Śaśiprabhā)', 'Acc.Sg.F. · 月光母'],
  ityete: ['如是此等（诸尊）', 'thus these (iti + ete)', 'Sandhi · 如是此等'],
  'nāṃca': ['（属格复数）以及', 'of … and (-ānāṃ ca)', 'Suffix · 属格连词'],
  'praśasta': ['所赞叹、称扬殊胜', 'praised, extolled, lauded', 'Part. · 赞叹'],
  'jaṃbhanakara': ['能摧伏镇压（魔怨）者', 'destroyer and crusher of obstacles', 'Agent · 摧伏者'],
  jambhanakara: ['能摧伏镇压（魔怨）者', 'destroyer and crusher of obstacles', 'Agent · 摧伏者'],
  'staṃbhanakara': ['能定住禁制（恶障）者', 'paralyzer and immobilizer of evil forces', 'Agent · 定住者'],
  stambhanakara: ['能定住禁制（恶障）者', 'paralyzer and immobilizer of evil forces', 'Agent · 定住者'],
  mohana: ['迷闷昏伏（魔怨）', 'bewildering and subduing hostile forces', 'Noun · 迷闷伏魔'],
  marthanakara: ['能磨碎摧灭（魔障）者', 'crusher and pulverizer of obstacles', 'Agent · 磨碎者'],
  mathanakara: ['能磨碎摧灭（魔障）者', 'crusher and pulverizer of obstacles', 'Agent · 磨碎者'],
  vidya: ['明咒、真言明术', 'sacred spell, vidyā (var. of vidyā)', 'Noun · 明咒'],
  'saṃbhakṣaṇa': ['吞噬消融（他方恶咒）', 'devouring, consuming (hostile spells)', 'Noun · 吞噬消融'],
  'rakṣarakṣamāṃ': ['祈请再三守护于我！', 'protect, protect me!', 'Clause · 祈请守护'],
  'koṭī': ['俱胝（千万/亿数）', 'ten million, myriad (koṭi)', 'Num. · 俱胝'],
  'śatasahasra': ['百千（十万）', 'a hundred thousand', 'Num. · 百千'],
  netrai: ['慧眼、千眼尊', 'O One with eyes (netre)', 'Voc.F. · 慧眼尊'],
  netre: ['慧眼、千眼尊', 'O One with eyes (netre)', 'Voc.F. · 慧眼尊'],
  abhede: ['不可破坏、金刚不坏尊', 'O Indestructible One (abhedye)', 'Voc.F. · 不坏尊'],
  abhedye: ['不可破坏、金刚不坏尊', 'O Indestructible One (abhedye)', 'Voc.F. · 不坏尊'],
  'taṭaka': ['庄严炽盛标帜相', 'blazing ornaments and features (taṭaṅka/naṭanaka)', 'Noun · 炽盛标帜'],
  'vajrodāra': ['金刚广大崇高尊', 'exalted and noble vajra (vajra + udāra)', 'Samāsa · 金刚广大'],
  'tṛbhuvana': ['三界（欲色无色三有）', 'the three worlds (tribhuvana)', 'Samāsa · 三界'],
  svastirbhavatu: ['愿悉吉祥安隐成就！', 'may auspiciousness and well-being prevail!', 'Clause · 吉祥愿句'],
  'māṃmama': ['于我及我所属', 'to me and mine', 'Pron. · 我及所属'],
  'bhayā': ['怖畏、灾厄危难', 'fear, peril, danger (bhaya)', 'Noun · 怖畏灾厄'],
  'durbhikṣa': ['饥馑、荒年灾厄', 'famine, dearth', 'Noun · 饥馑'],
  'aśani': ['霹雳雷电、雷击', 'thunderbolt, lightning strike', 'Noun · 霹雳'],
  'dhāraṇi': ['大地（或总持）', 'earth (dharaṇī) / Dhāraṇī', 'Noun · 大地/总持'],
  'bhūmikaṃpābhayā': ['大地震动怖畏', 'peril of earthquakes', 'Samāsa · 地震怖畏'],
  'bhūmikampā': ['大地震动', 'earthquake', 'Samāsa · 地震'],
  'ulkāpāta': ['星坠（流星陨落灾变）', 'falling meteors, celestial omens', 'Samāsa · 星坠'],
  'suparṇi': ['金翅鸟（妙翅迦楼罗）', 'Suparṇa (Garuḍa, golden-winged bird)', 'Noun · 金翅鸟'],
  'vidyurbhayā': ['闪电霹雳怖畏', 'peril of lightning strikes (vidyud-bhaya)', 'Samāsa · 闪电怖畏'],
  'kuṃbhāṇḍagrahā': ['鸠槃荼（瓮形鬼）执魅', 'Kumbhāṇḍa seizing spirits', 'Samāsa · 鸠槃荼执'],
  'kumbhāṇḍa': ['鸠槃荼（瓮形鬼）', 'Kumbhāṇḍa (pot-bellied spirit)', 'Noun · 鸠槃荼'],
  'pūtana': ['富单那（热病臭饿鬼）', 'Pūtana (fever-causing spirit)', 'Noun · 富单那'],
  'kaṭapūtana': ['迦吒富单那（奇臭饿鬼）', 'Kaṭapūtana (fierce pestilential spirit)', 'Noun · 迦吒富单那'],
  skanda: ['塞建陀（童子魅鬼）', 'Skanda (child-afflicting seizing spirit)', 'Noun · 塞建陀'],
  'apasmāra': ['阿波娑摩罗（癫痫失念鬼）', 'Apasmāra (epilepsy-causing spirit)', 'Noun · 癫痫鬼'],
  'utmādagrahā': ['温怛摩陀（狂乱鬼）执魅', 'Unmāda (madness-causing) seizing spirits', 'Samāsa · 狂乱鬼执'],
  'utmādagraha': ['温怛摩陀（狂乱鬼）执魅', 'Unmāda (madness-causing) seizing spirit', 'Samāsa · 狂乱鬼执'],
  'utmādebhyaḥ': ['向诸狂乱鬼魅（温怛摩陀）', 'to all Unmāda (madness-causing) spirits', 'Dat.Pl. · 狂乱鬼'],
  'cchāyā': ['影魅（遮影作祟鬼）', 'Chāyā (shadow-spirit)', 'Noun · 影魅'],
  cchaya: ['影魅（遮影作祟鬼）', 'Chāyā (shadow-spirit)', 'Noun · 影魅'],
  'revātigrahā': ['离婆底（害童星曜鬼母）执魅', 'Revatī seizing spirits', 'Samāsa · 离婆底执'],
  revatigraha: ['离婆底（害童星曜鬼母）执魅', 'Revatī seizing spirit', 'Samāsa · 离婆底执'],
  'revatī': ['离婆底（害童星曜鬼母）', 'Revatī (child-afflicting yakṣiṇī)', 'Prop.Noun · 离婆底母'],
  'jamikagrahā': ['惹弭迦（夜叉女鬼魅）执魅', 'Jāmikā seizing spirits', 'Samāsa · 惹弭迦执'],
  jamikagraha: ['惹弭迦（夜叉女鬼魅）执魅', 'Jāmikā seizing spirit', 'Samāsa · 惹弭迦执'],
  'kaṇṭhakamini': ['建姹迦弭尼（喉魅女鬼）', 'Kaṇṭhakāminī (throat-afflicting demoness)', 'Prop.Noun · 喉魅女鬼'],
  'kaṇṭhakāminī': ['建姹迦弭尼（喉魅女鬼）', 'Kaṇṭhakāminī (throat-afflicting demoness)', 'Prop.Noun · 喉魅女鬼'],
  'hariṇya': ['夺取精气鬼母（食…者）', 'spirit-stealer, devourer (hāriṇī, pl.)', 'Noun.Pl.F. · 夺精鬼母'],
  'ujāhariṇya': ['夺精气鬼母（食威光精气者）', 'vitality-stealing demonesses (ojohāriṇī)', 'Samāsa · 夺精鬼母'],
  'ojohāriṇyā': ['夺精气鬼母（食威光精气者）', 'vitality-stealing demonesses (ojohāriṇī)', 'Samāsa · 夺精鬼母'],
  'garbhāhariṇyā': ['食胎鬼母', 'fetus-consuming demonesses (garbhāhāriṇī)', 'Samāsa · 食胎鬼母'],
  'garbhāhāriṇyā': ['食胎鬼母', 'fetus-consuming demonesses (garbhāhāriṇī)', 'Samāsa · 食胎鬼母'],
  'jātāhariṇyā': ['食初生儿鬼母', 'newborn-consuming demonesses (jātāhāriṇī)', 'Samāsa · 食初生鬼母'],
  'jātāhāriṇyā': ['食初生儿鬼母', 'newborn-consuming demonesses (jātāhāriṇī)', 'Samāsa · 食初生鬼母'],
  'jīvitāhāriṇyā': ['夺寿命鬼母', 'life-stealing demonesses (jīvitāhāriṇī)', 'Samāsa · 夺寿鬼母'],
  'rudhirāhāriṇyā': ['饮血鬼母', 'blood-drinking demonesses (rudhirāhāriṇī)', 'Samāsa · 饮血鬼母'],
  'vasāhāriṇya': ['食脂膏鬼母', 'fat-consuming demonesses (vasāhāriṇī)', 'Samāsa · 食膏鬼母'],
  'vasāhāriṇyā': ['食脂膏鬼母', 'fat-consuming demonesses (vasāhāriṇī)', 'Samāsa · 食膏鬼母'],
  'māṃsahariṇyā': ['食肉鬼母', 'flesh-consuming demonesses (māṃsāhāriṇī)', 'Samāsa · 食肉鬼母'],
  'māṃsāhāriṇyā': ['食肉鬼母', 'flesh-consuming demonesses (māṃsāhāriṇī)', 'Samāsa · 食肉鬼母'],
  'medāhariṇya': ['食脂肪鬼母', 'grease-consuming demonesses (medohāriṇī)', 'Samāsa · 食脂鬼母'],
  'medāhāriṇyā': ['食脂肪鬼母', 'grease-consuming demonesses (medohāriṇī)', 'Samāsa · 食脂鬼母'],
  'majjahariṇyā': ['食骨髓鬼母', 'marrow-consuming demonesses (majjāhāriṇī)', 'Samāsa · 食髓鬼母'],
  'majjāhāriṇyā': ['食骨髓鬼母', 'marrow-consuming demonesses (majjāhāriṇī)', 'Samāsa · 食髓鬼母'],
  'vantahariṇyā': ['食吐物鬼母', 'vomit-consuming demonesses (vāntāhāriṇī)', 'Samāsa · 食吐鬼母'],
  'vāntāhāriṇyā': ['食吐物鬼母', 'vomit-consuming demonesses (vāntāhāriṇī)', 'Samāsa · 食吐鬼母'],
  'aśucyahariṇyā': ['食不净物鬼母', 'filth-consuming demonesses (aśucyāhāriṇī)', 'Samāsa · 食不净鬼母'],
  'aśucyāhāriṇyā': ['食不净物鬼母', 'filth-consuming demonesses (aśucyāhāriṇī)', 'Samāsa · 食不净鬼母'],
  'ciccahariṇyā': ['夺心识鬼母', 'mind-stealing demonesses (cittahāriṇī)', 'Samāsa · 夺心鬼母'],
  'ciccāhāriṇyā': ['夺心识鬼母', 'mind-stealing demonesses (cittahāriṇī)', 'Samāsa · 夺心鬼母'],
  'cittāhāriṇyā': ['夺心识鬼母', 'mind-stealing demonesses (cittahāriṇī)', 'Samāsa · 夺心鬼母'],
  'vidyāṃcchindayāmi': ['我今斩断其恶咒', 'I sever their hostile spell', 'Clause · 断恶咒'],
  'paribrajāka': ['游方外道行者（波哩没啰惹迦）', 'wandering mendicant ascetic (parivrājaka)', 'Noun · 游方外道'],
  'parivrājaka': ['游方外道行者（波哩没啰惹迦）', 'wandering mendicant ascetic (parivrājaka)', 'Noun · 游方外道'],
  'kṛtāṃ': ['所作（之恶咒）', 'performed, made (fem. acc. of kṛta)', 'Part.Acc.F. · 所作'],
  'ḍākaḍākīnī': ['荼迦与荼吉尼（男女空行鬼魅）', 'Ḍākas and Ḍākinīs', 'Samāsa · 荼迦空行众'],
  'paśupati': ['兽主大自在天（帕舒帕蒂）', 'Paśupati (Lord of Creatures, Śiva)', 'Prop.Noun · 兽主天'],
  'tatvagaruḍa': ['真实大鹏金翅鸟', 'the True Garuḍa (Tattvagaruḍa)', 'Prop.Noun · 真金翅鸟'],
  'kāpālika': ['骷髅外道（迦波理迦持髑髅师）', 'Kāpālika (skull-bearing ascetic)', 'Noun · 骷髅外道'],
  jayakara: ['胜作神（惹野迦罗天）', 'Jayakara (victory-making spell-deity)', 'Prop.Noun · 胜作神'],
  madhukara: ['蜜作神（摩度迦罗天）', 'Madhukara (honey-making spell-deity)', 'Prop.Noun · 蜜作神'],
  'bhratṛ': ['兄长（兄弟）', 'brother (bhrātṛ)', 'Noun · 兄长'],
  'bhrātṛ': ['兄长（兄弟）', 'brother (bhrātṛ)', 'Noun · 兄长'],
  'bhṛṅgiriṭika': ['勃陵儗哩致迦（大自在天侍从神）', 'Bhṛṅgiriṭi (attendant deity of Śiva)', 'Prop.Noun · 侍从神'],
  'nandikeśvara': ['欢喜自在天（难提计湿伐罗）', 'Nandikeśvara (lord of Śiva’s attendants)', 'Prop.Noun · 欢喜自在天'],
  'gaṇapati': ['大圣欢喜天（象头神伽那钵底）', 'Gaṇapati (Gaṇeśa, Lord of Hosts)', 'Prop.Noun · 欢喜天'],
  'guhyakādhipati': ['秘密主（密迹金刚主）', 'Lord of the Guhyakas (Guhyakādhipati)', 'Prop.Noun · 秘密主'],
  stute: ['愿归于汝（astu te）', 'be to Thee (astu te)', 'Sandhi · 归敬于汝'],
  asita: ['威猛黑曜（阿枲跢）', 'dark, fierce, irresistible (asita)', 'Adj. · 威猛'],
  nalarka: ['劫火与烈日（analārka）', 'fire and sun (anala + arka)', 'Samāsa · 火日'],
  'asitānalārka': ['威猛炽盛如劫火与烈日', 'fierce and blazing like fire and the sun', 'Samāsa · 火日炽耀'],
  'vikasitātapatre': ['广博舒展之大白伞盖佛母尊', 'O widely unfurled White Parasol Goddess', 'Voc.F. · 广舒白伞盖'],
  dhaka: ['焚毁烧除（一切恶障）！', 'burn and consume (obstacles)! (var. of daha)', 'Impv. · 焚毁'],
  vidhaka: ['彻底焚灭（一切魔障）！', 'utterly burn and destroy! (var. of vidaha)', 'Impv. · 彻底焚灭'],
  dara: ['撕裂摧破（一切魔障）！', 'tear apart, rend asunder!', 'Impv. · 撕裂摧破'],
  vidara: ['彻底撕裂粉碎！', 'utterly rend and shatter!', 'Impv. · 彻底撕裂'],
  'dāra': ['劈裂、摧破', 'rending, cleaving, splitting', 'Noun · 劈裂'],
  'gāndhavebhyaḥ': ['向诸乾闼婆（香神乐神众）', 'to all Gandharvas (celestial musicians)', 'Dat.Pl. · 乾闼婆'],
  'gandharvebhyaḥ': ['向诸乾闼婆（香神乐神众）', 'to all Gandharvas (celestial musicians)', 'Dat.Pl. · 乾闼婆'],
  'sarvakindarebhyaḥ': ['向一切紧那罗（歌神众）', 'to all Kinnaras (celestial song-spirits)', 'Dat.Pl. · 紧那罗'],
  'kindarebhyaḥ': ['向诸紧那罗（歌神众）', 'to all Kinnaras (celestial song-spirits)', 'Dat.Pl. · 紧那罗'],
  'manuṣa': ['人类、人众', 'human being, mankind', 'Noun · 人类'],
  'amanuṣebhyaḥ': ['向诸非人鬼神众', 'to all non-human beings', 'Dat.Pl. · 非人众'],
  'kumbhaṇḍebhyaḥ': ['向诸鸠槃荼（瓮形鬼众）', 'to all Kumbhāṇḍas', 'Dat.Pl. · 鸠槃荼'],
  'kumbhāṇḍebhyaḥ': ['向诸鸠槃荼（瓮形鬼众）', 'to all Kumbhāṇḍas', 'Dat.Pl. · 鸠槃荼'],
  'durlaṅghita': ['违越侵犯（恶咒障难）', 'hostile violation, transgression, attack', 'Noun · 违越障难'],
  'duṣprekṣita': ['恶眼邪视（邪视灾障）', 'evil eye, malevolent gaze', 'Noun · 恶眼邪视'],
  jvara: ['热病、疟疾', 'fever, febrile illness', 'Noun · 热病'],
  'tirthikebhyaḥ': ['向诸外道邪师众', 'to all rival non-Buddhist sects (tīrthikas)', 'Dat.Pl. · 外道众'],
  'tīrthikebhyaḥ': ['向诸外道邪师众', 'to all rival non-Buddhist sects (tīrthikas)', 'Dat.Pl. · 外道众'],
  'vidyācaryebhyaḥ': ['向诸明咒阿阇梨（持明咒师众）', 'to all spell-masters (vidyācāryas)', 'Dat.Pl. · 持明咒师'],
  'vidyācāryebhyaḥ': ['向诸明咒阿阇梨（持明咒师众）', 'to all spell-masters (vidyācāryas)', 'Dat.Pl. · 持明咒师'],
  'caturbhagnībhyaḥ': ['向四姊妹天女众', 'to the Four Sisters (Caturbhaginīs)', 'Dat.Pl. · 四姊妹'],
  'caturbhaginībhyaḥ': ['向四姊妹天女众', 'to the Four Sisters (Caturbhaginīs)', 'Dat.Pl. · 四姊妹'],
  'vidyārajebhyo': ['向诸明王众（明咒王）', 'to all Kings of Spells (Vidyārājas)', 'Dat.Pl. · 明王众'],
  'vidyārājebhyo': ['向诸明王众（明咒王）', 'to all Kings of Spells (Vidyārājas)', 'Dat.Pl. · 明王众'],
  'mahāpratyaṅgirebhyaḥ': ['向诸大回遮母众', 'to all Great Averting Deities (Mahāpratyaṅgirās)', 'Dat.Pl. · 大回遮母'],
  'mahāpratyaṅgirarājāya': ['向大回遮明王尊', 'to the Great Averting King (Mahāpratyaṅgirārāja)', 'Dat.Sg. · 大回遮王'],
  'mahāpratyaṅgirārājāya': ['向大回遮明王尊', 'to the Great Averting King (Mahāpratyaṅgirārāja)', 'Dat.Sg. · 大回遮王'],
  'veṣṇuvīye': ['向毗湿奴天女（遍入天母）', 'to Vaiṣṇavī (consort of Viṣṇu)', 'Dat.Sg.F. · 遍入天母'],
  'vaiṣṇavīye': ['向毗湿奴天女（遍入天母）', 'to Vaiṣṇavī (consort of Viṣṇu)', 'Dat.Sg.F. · 遍入天母'],
  'brahmaṇiye': ['向大梵天女（梵天母）', 'to Brahmāṇī (consort of Brahmā)', 'Dat.Sg.F. · 大梵天母'],
  'brahmāṇīye': ['向大梵天女（梵天母）', 'to Brahmāṇī (consort of Brahmā)', 'Dat.Sg.F. · 大梵天母'],
  'kālīye': ['向大黑天女（迦利天母）', 'to Kālī (fierce protective goddess)', 'Dat.Sg.F. · 大黑天母'],
  indriye: ['向帝释天女（因陀罗天母）', 'to Aindrī (Indra’s consort)', 'Dat.Sg.F. · 帝释天母'],
  'cāmuṇḍīye': ['向遮文荼天女（降魔天母）', 'to Cāmuṇḍī (fierce mātṛkā goddess)', 'Dat.Sg.F. · 遮文荼母'],
  'kālarātrīye': ['向黑夜天女（迦罗啰底唎母）', 'to Kālarātrī (Dark-Night Goddess)', 'Dat.Sg.F. · 黑夜天母'],
  'kāpālīye': ['向持骷髅天女（迦波利母）', 'to Kāpālī (Skull-Bearing Goddess)', 'Dat.Sg.F. · 骷髅天母'],
  'śmaśānavāsinīye': ['向住尸林天母', 'to the charnel-ground dwelling goddess', 'Dat.Sg.F. · 尸林住母'],
  'śmaśānavāsine': ['向住尸林者（寒林修行尊）', 'to the charnel-ground dweller', 'Dat.Sg. · 住尸林者'],
  'duṣṭacitta': ['怀毒恶心者', 'wicked-minded, malicious', 'Bahuvrīhi · 毒恶心'],
  raudracitta: ['怀暴恶残害心者', 'fierce-minded, wrathful', 'Bahuvrīhi · 暴恶心'],
  amaitracitta: ['无慈心者（不具慈爱之心）', 'devoid of loving-kindness, unfriendly-minded', 'Bahuvrīhi · 无慈心'],
  'vidveṣa': ['怨憎瞋恨', 'hatred, malice, hostility', 'Noun · 怨憎'],
  'utpādayanti': ['起心动念造作（恶害）', 'they generate/produce (harmful intent)', 'Pres.3.Pl. · 起造'],
  'kīlayaṃti': ['施作钉镇厌魅', 'they cast pinning/binding spells', 'Pres.3.Pl. · 钉镇'],
  'kīlayanti': ['施作钉镇厌魅', 'they cast pinning/binding spells', 'Pres.3.Pl. · 钉镇'],
  'mantrayaṃti': ['诵作恶咒诅术', 'they utter hostile incantations', 'Pres.3.Pl. · 诵恶咒'],
  mantrayanti: ['诵作恶咒诅术', 'they utter hostile incantations', 'Pres.3.Pl. · 诵恶咒'],
  japanti: ['默念咒诅（诵恶明术）', 'they mutter hostile spells', 'Pres.3.Pl. · 默诵'],
  japa: ['持诵、默念真言', 'recitation, muttered prayer/mantra', 'Noun · 持诵'],
  'ūjohāra': ['夺精气鬼（食威光精气者）', 'vitality-stealing spirit (ojohāra)', 'Samāsa · 夺精鬼'],
  'ojohāra': ['夺精气鬼（食威光精气者）', 'vitality-stealing spirit (ojohāra)', 'Samāsa · 夺精鬼'],
  'garbhāhārā': ['食胎鬼', 'fetus-devouring spirit', 'Samāsa · 食胎鬼'],
  'rudhirāhārā': ['饮血鬼', 'blood-drinking spirit', 'Samāsa · 饮血鬼'],
  'vasāhārā': ['食脂膏鬼', 'fat-devouring spirit', 'Samāsa · 食膏鬼'],
  'majjāhārā': ['食骨髓鬼', 'marrow-devouring spirit', 'Samāsa · 食髓鬼'],
  'jātāhārā': ['食初生儿鬼', 'newborn-devouring spirit', 'Samāsa · 食初生鬼'],
  'jīvitāhārā': ['夺寿命鬼', 'life-stealing spirit', 'Samāsa · 夺寿鬼'],
  'mālyāhārā': ['食花鬘鬼', 'garland-devouring spirit', 'Samāsa · 食花鬘鬼'],
  'puṣpāhārā': ['食妙华鬼', 'flower-devouring spirit', 'Samāsa · 食华鬼'],
  'phalāhārā': ['食果鬼', 'fruit-devouring spirit', 'Samāsa · 食果鬼'],
  'sasyāhārā': ['食五谷鬼', 'grain-devouring spirit', 'Samāsa · 食谷鬼'],
  'hāra': ['夺取者、食（精气）鬼魅', 'taker, stealer, devourer (in dhāraṇīs)', 'Agent · 夺取食者'],
  'śakunigraha': ['烁矩尼（鸟形鬼魅）执魅', 'Śakuni (bird-shaped seizing spirit)', 'Samāsa · 鸟形鬼魅'],
  mantranandikagraha: ['满怛啰难提迦（母欢喜鬼魅）执魅', 'Mantranandika / Mātṛnandika seizing spirit', 'Samāsa · 欢喜鬼魅'],
  lamvikagraha: ['蓝尾迦（垂腹女鬼）执魅', 'Lambikā seizing spirit', 'Samāsa · 垂腹鬼魅'],
  'pāṇigraha': ['执手鬼魅（执颌喉手诸魅）', 'hand-seizing spirit (in dhāraṇī graha lists)', 'Samāsa · 执手鬼魅'],
  dvetiyaka: ['隔日疟（二日热病）', 'tertian fever (recurring every second day)', 'Adj. · 隔日疟'],
  'dvaitīyaka': ['隔日疟（二日热病）', 'tertian fever (recurring every second day)', 'Adj. · 隔日疟'],
  'straitīyaka': ['三日疟（隔二日热病）', 'fever recurring every third day (traitīyaka)', 'Adj. · 三日疟'],
  'traitīyaka': ['三日疟（隔二日热病）', 'fever recurring every third day (traitīyaka)', 'Adj. · 三日疟'],
  nityajvara: ['恒常热病（日日发热）', 'continuous/chronic fever', 'Samāsa · 常热病'],
  'viṣamajvara': ['不定时热病（间歇恶疟）', 'irregular/intermittent fever', 'Samāsa · 间歇热病'],
  'vatikā': ['风病热（风大失调热病）', 'wind-induced (vāta) fever', 'Adj. · 风热病'],
  'vātika': ['风病热（风大失调热病）', 'wind-induced (vāta) fever', 'Adj. · 风热病'],
  paitika: ['胆病热（胆火失调热病）', 'bile-induced (pitta) fever', 'Adj. · 胆热病'],
  paittika: ['胆病热（胆火失调热病）', 'bile-induced (pitta) fever', 'Adj. · 胆热病'],
  'śreṣmika': ['痰病热（痰饮失调热病）', 'phlegm-induced (śleṣman/kapha) fever', 'Adj. · 痰热病'],
  'ślaiṣmika': ['痰病热（痰饮失调热病）', 'phlegm-induced (śleṣman/kapha) fever', 'Adj. · 痰热病'],
  'sānnipātika': ['三合热病（风胆痰并发之热病）', 'fever from combined disturbance of all three humors', 'Adj. · 三合热病'],
  sanni: ['三合并发（sānnipātika 前部）', 'combined three humors (sānnipātika)', 'Medical · 三合病'],
  patika: ['并发热病（sānnipātika 后部）', 'pertaining to combined-humor fever (sānnipātika)', 'Medical · 三合热病'],
  'śirortti': ['头痛（头部剧痛疾）', 'headache, head affliction (śirorti)', 'Samāsa · 头痛'],
  'śirorti': ['头痛（头部剧痛疾）', 'headache, head affliction', 'Samāsa · 头痛'],
  ardhavabhedaka: ['偏头痛（半头痛疾）', 'migraine, unilateral splitting headache', 'Noun · 偏头痛'],
  'ardhāvabhedaka': ['偏头痛（半头痛疾）', 'migraine, unilateral splitting headache', 'Noun · 偏头痛'],
  arocaka: ['厌食症（不思饮食）', 'loss of appetite, aversion to food', 'Noun · 厌食症'],
  'nasarogaṃ': ['鼻病（鼻疾）', 'disease of the nose (nāsāroga)', 'Samāsa · 鼻疾'],
  'nāsārogaṃ': ['鼻病（鼻疾）', 'disease of the nose (nāsāroga)', 'Samāsa · 鼻疾'],
  'hṛdrogaṃ': ['心疾（心脏病痛）', 'heart disease', 'Samāsa · 心疾'],
  'hṛd': ['心、心脏', 'heart', 'Noun · 心'],
  'karṇa': ['耳、耳根', 'ear', 'Noun · 耳'],
  'pārśva': ['胁肋、体侧', 'side, flank, ribs', 'Noun · 胁肋'],
  'pṛṣṭha': ['背部、脊背', 'back, spine', 'Noun · 背部'],
  'kaṇṭīśūlaṃ': ['腰胯刺痛', 'pain in the waist/hips (kaṭīśūla)', 'Samāsa · 腰胯痛'],
  'kaṭīśūlaṃ': ['腰胯刺痛', 'pain in the waist/hips (kaṭīśūla)', 'Samāsa · 腰胯痛'],
  vasti: ['膀胱、下腹', 'bladder, lower abdomen', 'Noun · 膀胱'],
  'jāṅgha': ['小腿、胫部', 'calf, shin (jaṅghā)', 'Noun · 小腿'],
  'jaṅghā': ['小腿、胫部', 'calf, shin', 'Noun · 小腿'],
  'jaṅghāśūlaṃ': ['小腿（胫部）刺痛', 'calf / shin pain', 'Samāsa · 胫痛'],
  'śulaṃ': ['刺痛、剧痛（śūlaṃ）', 'sharp pain, ache (śūlam)', 'Noun · 刺痛'],
  'vetāḍa': ['起尸鬼（毗陀罗鬼）', 'vetāla (corpse-animating spirit)', 'Noun · 起尸鬼'],
  dadru: ['癣疮（皮肤癣病）', 'ringworm, herpes skin eruption (dadru)', 'Noun · 癣疮'],
  'kāṇḍu': ['疥痒、皮肤瘙痒', 'pruritus, itching skin disease (kaṇḍū)', 'Noun · 疥痒'],
  'kaṇḍū': ['疥痒、皮肤瘙痒', 'pruritus, itching skin disease', 'Noun · 疥痒'],
  'kiṭibha': ['顽癣疮（疥癣皮肤病）', 'scaly skin disease, psoriasis (kiṭibha)', 'Noun · 顽癣'],
  'lūtavai': ['毒蛛疮（及丹毒前音）', 'spider-bite sores (lūtā) & (vai-sarpa)', 'Medical · 毒蛛疮'],
  'lūtā': ['毒蛛疮（毒蜘蛛咬疮）', 'spider, spider-bite skin sore (lūtā)', 'Noun · 毒蛛疮'],
  'sarpaluhāliṅga': ['丹毒流火疮与赤毒大痈', 'erysipelas (vaisarpa) and carbuncles (lohaliṅga)', 'Medical · 丹毒赤痈'],
  vaisarpa: ['丹毒流火疮', 'erysipelas (spreading skin inflammation)', 'Noun · 丹毒'],
  'lohaliṅga': ['赤毒大痈（罗诃陵伽）', 'carbuncle, blood-boil ulcer (lohaliṅga)', 'Noun · 赤毒痈'],
  'luhāliṅga': ['赤毒大痈（罗诃陵伽）', 'carbuncle, blood-boil ulcer (lohaliṅga)', 'Noun · 赤毒痈'],
  'śūṣatra': ['消瘦痨瘵（及惊怖前音）', 'emaciation/consumption (śoṣa) & terror (trāsa)', 'Medical · 痨瘵'],
  'śoṣa': ['消瘦痨瘵（肺痨枯竭）', 'emaciation, consumption, wasting disease', 'Noun · 痨瘵'],
  'trāsa': ['惊悸怖畏', 'terror, alarm, fright', 'Noun · 惊怖'],
  sagara: ['蛊毒、合毒（及惊怖）', 'compounded poison (gara / sagara)', 'Noun · 蛊毒'],
  gara: ['蛊毒、合成毒药', 'artificial/compounded poison, toxic brew', 'Noun · 蛊毒'],
  paravera: ['怨敌仇害（paravaira）', 'enemy hostility (paravaira)', 'Samāsa · 怨敌仇害'],
  paravaira: ['怨敌仇害', 'enemy hostility, enmity of adversaries', 'Samāsa · 怨敌仇害'],
  traibuka: ['毒蝇（怛囒穆迦毒虫）', 'Tryambuka venomous fly/insect', 'Noun · 毒蝇'],
  'trailaṭaka': ['毒虫（怛囒攞吒迦毒蝇）', 'Trailāṭaka venomous insect', 'Noun · 毒虫'],
  sarpa: ['毒蛇、蛇类', 'snake, serpent', 'Noun · 毒蛇'],
  nakula: ['鼬鼠、獴', 'mongoose (ichneumon)', 'Noun · 鼬鼠'],
  'siṃghavyāghra': ['狮子与猛虎', 'lions and tigers (siṃha-vyāghra)', 'Dvandva · 狮虎'],
  'rikṣa': ['熊、熊罴（ṛkṣa）', 'bear (ṛkṣa)', 'Noun · 熊'],
  'ṛkṣa': ['熊、熊罴', 'bear', 'Noun · 熊'],
  'tarakṣu': ['豺狼、鬣狗', 'hyena, wolf', 'Noun · 豺狼'],
  svaparajiva: ['自他众生命（夺命诸恶兽）', 'one’s own and others’ lives (sva-para-jīva)', 'Samāsa · 自他命'],
  'svaparajīva': ['自他众生命（夺命诸恶兽）', 'one’s own and others’ lives', 'Samāsa · 自他命'],
  'pratyaṃgiraṃ': ['大回遮母（般罗底扬吉罗）', 'Pratyaṅgirā (invincible averting goddess)', 'Prop.Noun · 回遮母'],
  'pratyaṅgiraṃ': ['大回遮母（般罗底扬吉罗）', 'Pratyaṅgirā (invincible averting goddess)', 'Prop.Noun · 回遮母'],
  'yāvadvadaśayojānabhyantareḍa': ['乃至十二由旬范围之内', 'within a perimeter of twelve yojanas', 'Clause · 十二由旬内'],
  'yāvaddvādaśayojanābhyantareṇa': ['乃至十二由旬范围之内', 'within a perimeter of twelve yojanas', 'Clause · 十二由旬内'],
  'simābandhaṅkaromi': ['我今作界限结界', 'I establish the boundary-seal (sīmābandha)', 'Clause · 结界'],
  'sīmābandhaṃ': ['界限结界（结大界）', 'boundary-seal (sīmābandha)', 'Samāsa · 结大界'],
  'diśabandhaṅkaromi': ['我今作十方结界', 'I seal all directions (diśābandha)', 'Clause · 结十方界'],
  'diśābandhaṃ': ['十方结界', 'sealing all directions (diśābandha)', 'Samāsa · 十方结界'],
  'tejobandhaṃkarumi': ['我今作威光结界', 'I establish the radiance-seal (tejobandha)', 'Clause · 结威光界'],
  'tejobandhaṃ': ['威光结界（结缚恶威势）', 'radiance-seal / binding energy (tejobandha)', 'Samāsa · 威光结界'],
  karomi: ['我今作（成办结界）', 'I perform / enact (1st sg. pres. √kṛ)', 'Pres.1.Sg. · 我今作'],
  'viśada': ['清净明澈、无垢皎洁', 'pure, clear, spotless, bright', 'Adj. · 清净明澈'],
  vera: ['大勇猛尊（vīra / vaira）', 'O Heroic One (vīra)', 'Adj. · 勇猛'],
  vajradhare: ['金刚总持佛母尊', 'O Vajra-Bearer (Vajradhara/Vajradharī)', 'Voc. · 金刚持尊'],
  'vajradhāre': ['金刚总持佛母尊', 'O Vajra-Bearer (Vajradhara/Vajradharī)', 'Voc. · 金刚持尊'],
  bandhani: ['能结界缚魔母尊', 'O Binder (of all obstacles, fem. voc.)', 'Voc.F. · 缚魔母'],
  'chāriputra': ['舍利子（舍利弗尊者）', 'O Śāriputra', 'Prop.Noun · 舍利子'],
  'śrāvastyāṃ': ['于舍卫国（室罗伐悉底城）', 'in Śrāvastī', 'Loc.Sg. · 舍卫国'],
  'mahatā': ['以广大威德（大）', 'by/with great, mighty', 'Inst.Sg. · 广大具格'],
  'vajrapāṇe': ['金刚手菩萨尊', 'O Vajrapāṇi', 'Voc.Sg. · 金刚手'],
  'āvāhayāmi': ['我今至心奉请（召请）', 'I invoke, I summon', 'Pres.1.Sg. · 奉请'],
  'pāra': ['他方、彼岸', 'other side, beyond; other/hostile (var. of para)', 'Noun/Adj. · 彼岸/他方'],
  // Wave-2B live Shurangama post-#19 follow-up overrides
  bhagavatas: ['世尊之（薄伽梵之）', 'of the Blessed One (Bhagavān, Gen.Sg.)', 'Gen.Sg. · 世尊属格'],
  'bhagavaṃs': ['世尊（薄伽梵）', 'O Blessed One (Bhagavān, Sandhi)', 'Voc./Nom. · 世尊'],
  'kusumbhāratna': ['红花珍宝母（俱逊婆宝明妃）', 'Kusumbharatnā (Safflower-Jewel Goddess)', 'Prop.Noun · 红花宝母'],
  'vajrātuṇḍīṃ': ['金刚喙母（金刚顿腻母）', 'Vajratuṇḍī (Vajra-Beak/Navel Goddess, Acc.Sg.)', 'Acc.Sg.F. · 金刚喙母'],
  'ujāhāriṇyā': ['夺精气鬼母（食威光精气者）', 'vitality-stealing demonesses (ojohāriṇī)', 'Samāsa · 夺精鬼母'],
  'jīvitahariṇya': ['夺寿命鬼母', 'life-stealing demonesses (jīvitāhāriṇī)', 'Samāsa · 夺寿鬼母'],
  'rudhirāhariṇya': ['饮血鬼母', 'blood-drinking demonesses (rudhirāhāriṇī)', 'Samāsa · 饮血鬼母'],
  'cchindayāmi': ['我今断除、斩断（一切恶咒）', 'I sever, I cut off (cchindayāmi)', 'Pres.1.Sg. · 断除结界'],
  'cchāya': ['影魅（遮影作祟鬼）', 'Chāyā (shadow-spirit)', 'Noun · 影魅'],
  lamvika: ['蓝毗迦（垂腹女鬼魅）', 'Lambika / Lambikā (afflicting spirit)', 'Prop.Noun · 蓝毗迦鬼'],
  lambika: ['蓝毗迦（垂腹女鬼魅）', 'Lambika / Lambikā (afflicting spirit)', 'Prop.Noun · 蓝毗迦鬼'],
  mantranandika: ['满怛啰难提迦（母欢喜鬼魅）', 'Mantranandika / Mātṛnandika (afflicting spirit)', 'Prop.Noun · 欢喜鬼魅'],
  'śakuni': ['沙孤尼（恶鸟形鬼魅）', 'Śakuni (bird-shaped child-afflicting graha)', 'Noun · 鸟形鬼魅'],
  vai: ['诚然、实为（强调助词）', 'verily, indeed (emphatic particle)', 'Indecl. · 强调助词'],
  'āhāra': ['食物、资粮、啖食精气者', 'food, nourishment; devourer, consumer (in dhāraṇīs)', 'Noun · 资粮/食者'],
  'garbhāhāra': ['食胎鬼（啖胎精气鬼神）', 'fetus-devouring spirit (garbhāhāra)', 'Samāsa · 食胎鬼'],
  'rudhirāhāra': ['饮血鬼（啖血精气鬼神）', 'blood-drinking spirit (rudhirāhāra)', 'Samāsa · 饮血鬼'],
  'vasāhāra': ['食脂膏鬼（啖膏精气鬼神）', 'fat-devouring spirit (vasāhāra)', 'Samāsa · 食膏鬼'],
  'majjāhāra': ['食骨髓鬼（啖髓精气鬼神）', 'marrow-devouring spirit (majjāhāra)', 'Samāsa · 食髓鬼'],
  'jātāhāra': ['食初生儿鬼（啖生精气鬼神）', 'newborn-devouring spirit (jātāhāra)', 'Samāsa · 食初生鬼'],
  'jīvitāhāra': ['夺寿命鬼（夺命精气鬼神）', 'life-stealing spirit (jīvitāhāra)', 'Samāsa · 夺寿鬼'],
  'mālyāhāra': ['食花鬘鬼（啖鬘精气鬼神）', 'garland-devouring spirit (mālyāhāra)', 'Samāsa · 食花鬘鬼'],
  'puṣpāhāra': ['食妙华鬼（啖华精气鬼神）', 'flower-devouring spirit (puṣpāhāra)', 'Samāsa · 食华鬼'],
  'phalāhāra': ['食果鬼（啖果精气鬼神）', 'fruit-devouring spirit (phalāhāra)', 'Samāsa · 食果鬼'],
  'sasyāhāra': ['食五谷鬼（啖谷精气鬼神）', 'grain-devouring spirit (sasyāhāra)', 'Samāsa · 食谷鬼'],
  'gandhāhāra': ['食香鬼（啖香精气鬼神）', 'fragrance-eating spirit (gandhāhāra)', 'Samāsa · 食香鬼'],
  'paravidyā': ['他方恶咒（外道明术）', 'hostile spells, spells of adversaries (paravidyā)', 'Samāsa · 他方恶咒'],
};

/**
 * Kūkai T84n2701《梵字悉曇字母并釋義》&《大日經》《大般若經》50 Siddhaṃ Akṣara-Mukha Gates.
 * Provides authentic esoteric phoneme-gate meanings for every single Sanskrit consonant & vowel.
 */
const AKSARA_MUKHA_CONSONANTS: Record<string, { gateZh: string; dharmaZh: string; dharmaEn: string }> = {
  k: { gateZh: '迦字门', dharmaZh: '造作离相（kārya）', dharmaEn: 'freedom from karmic agency (kārya)' },
  kh: { gateZh: '佉字门', dharmaZh: '等虚空无碍（kha）', dharmaEn: 'space-like boundlessness (kha)' },
  g: { gateZh: '誐字门', dharmaZh: '妙行趣入（gati）', dharmaEn: 'awakened spiritual movement (gati)' },
  gh: { gateZh: '伽字门', dharmaZh: '破暗合集（ghana）', dharmaEn: 'dissolving dense ignorance (ghana)' },
  'ṅ': { gateZh: '仰字门', dharmaZh: '支分寂静（aṅga）', dharmaEn: 'quiescence of perceptual limbs (aṅga)' },
  c: { gateZh: '左字门', dharmaZh: '妙行迁变空（caryā）', dharmaEn: 'awakened conduct beyond flux (caryā)' },
  ch: { gateZh: '车字门', dharmaZh: '离覆障清凉（chāyā）', dharmaEn: 'coolness free of obscuration (chāyā)' },
  j: { gateZh: '惹字门', dharmaZh: '生起不可得·尊胜（jāti/jaya）', dharmaEn: 'transcending birth & victorious (jaya)' },
  jh: { gateZh: '酇字门', dharmaZh: '除灭灾患（jhamara）', dharmaEn: 'quelling calamity & affliction' },
  'ñ': { gateZh: '孃字门', dharmaZh: '圣智通达（jñāna）', dharmaEn: 'non-dual wisdom awareness (jñāna)' },
  'ṭ': { gateZh: '吒字门', dharmaZh: '断除憍慢执障（ṭaṅka）', dharmaEn: 'cutting rigid pride (ṭaṅka)' },
  'ṭh': { gateZh: '姹字门', dharmaZh: '远离虚妄安立（viṭhapana）', dharmaEn: 'beyond conceptual fabrication' },
  'ḍ': { gateZh: '荼字门', dharmaZh: '息灭诤怨（ḍamara）', dharmaEn: 'pacifying conflict & turmoil' },
  'ḍh': { gateZh: '茶字门', dharmaZh: '法鼓觉悟（ḍhakkā）', dharmaEn: 'awakening Dharma-drum resonance' },
  'ṇ': { gateZh: '拏字门', dharmaZh: '离诸诤论无诤（araṇa）', dharmaEn: 'conflict-free peace (araṇa)' },
  t: { gateZh: '多字门', dharmaZh: '真如实际（tathatā）', dharmaEn: 'immutable Suchness (tathatā)' },
  th: { gateZh: '他字门', dharmaZh: '无住安立（sthāna）', dharmaEn: 'non-abiding equipoise (sthāna)' },
  d: { gateZh: '陀字门', dharmaZh: '施度调伏（dāna/dama）', dharmaEn: 'generosity & self-mastery (dāna)' },
  dh: { gateZh: '驮字门', dharmaZh: '法界总持任持（dhātu/dhāraṇā）', dharmaEn: 'Dharma-realm retention (dhātu)' },
  n: { gateZh: '曩字门', dharmaZh: '离名相假立（nāma）', dharmaEn: 'beyond nominal designation (nāma)' },
  p: { gateZh: '跛字门', dharmaZh: '第一义谛（paramārtha）', dharmaEn: 'ultimate truth (paramārtha)' },
  ph: { gateZh: '颇字门', dharmaZh: '妙果圆成（phala）', dharmaEn: 'fruition of enlightenment (phala)' },
  b: { gateZh: '跋字门', dharmaZh: '解脱系缚大力（bala/bandha）', dharmaEn: 'spiritual strength freeing bonds (bala)' },
  bh: { gateZh: '婆字门', dharmaZh: '破有相福德光（bhava/bhaga）', dharmaEn: 'blessedness transcending existence (bhaga)' },
  m: { gateZh: '摩字门', dharmaZh: '无我大慈三昧（mahāmaitrī）', dharmaEn: 'selfless great loving-kindness' },
  y: { gateZh: '耶字门', dharmaZh: '一乘如实之道（yāna）', dharmaEn: 'supreme vehicle of awakening (yāna)' },
  r: { gateZh: '啰字门', dharmaZh: '清净离诸尘垢（rajas）', dharmaEn: 'stainless purity free from dust (rajas)' },
  l: { gateZh: '攞字门', dharmaZh: '离一切相无相（lakṣaṇa）', dharmaEn: 'freedom from conditioned marks (lakṣaṇa)' },
  v: { gateZh: '嚩字门', dharmaZh: '最上真言离言说（vāk/vara）', dharmaEn: 'supreme ineffable speech (vāk)' },
  'ś': { gateZh: '奢字门', dharmaZh: '本性寂静止息（śānti）', dharmaEn: 'primordial tranquil peace (śānti)' },
  'ṣ': { gateZh: '沙字门', dharmaZh: '六度满行清净（ṣaṭpāramitā）', dharmaEn: 'perfection of the six pāramitās' },
  s: { gateZh: '娑字门', dharmaZh: '一切诸谛圆满（sarvasatya）', dharmaEn: 'all-pervading truth & auspiciousness (satya)' },
  h: { gateZh: '贺字门', dharmaZh: '因缘空寂大乐（hetu/harṣa）', dharmaEn: 'causal emptiness & spiritual joy (hetu)' },
  'kṣ': { gateZh: '乞洒字门', dharmaZh: '尽诸漏障究竟寂灭（kṣaya）', dharmaEn: 'exhaustion of all karmic outflows (kṣaya)' },
  jñ: { gateZh: '若字门', dharmaZh: '般若无分别圣智（jñāna）', dharmaEn: 'non-dual prajñā gnosis (jñāna)' },
};

const AKSARA_VOWEL_NUANCE: Record<string, { zh: string; en: string }> = {
  a: { zh: '本不生体性', en: 'primordial non-arising' },
  'ā': { zh: '远离寂静周遍', en: 'expansive quiescence' },
  i: { zh: '诸根清净自在', en: 'purified faculties' },
  'ī': { zh: '禅定三昧总持', en: 'deep samādhi retention' },
  u: { zh: '损减除灭忧苦', en: 'dispelling sorrow' },
  'ū': { zh: '威神增益圆满', en: 'perfected spiritual vigor' },
  'ṛ': { zh: '神变善巧应化', en: 'miraculous skillful manifestation' },
  'ṝ': { zh: '安住真实不动', en: 'steadfastness in reality' },
  'ḷ': { zh: '清净无染调柔', en: 'gentle stainlessness' },
  'ḹ': { zh: '究竟任持不退', en: 'irreversible retention' },
  e: { zh: '钩召发起三昧', en: 'samādhi invocation' },
  ai: { zh: '大自在威德统摄', en: 'sovereign spiritual mastery' },
  o: { zh: '摄受法流灌顶', en: 'consecrating Dharma-stream' },
  au: { zh: '最上大悲化导', en: 'supreme compassionate guidance' },
};

/**
 * Sanskrit Verbal Roots (Dhātu) & Prefix Morphemes for rare mantra-pada sub-root decipherment.
 */
const SANSKRIT_DHATU_MORPHEMES: Array<[string, string, string]> = [
  ['pravart', '转起妙法', 'turning forth'],
  ['viśodh', '净治清净', 'purifying'],
  ['śodh', '清净除垢', 'cleansing'],
  ['rakṣ', '拥护守护', 'protecting'],
  ['moc', '解脱释放', 'liberating'],
  ['mokṣ', '究竟解脱', 'emancipating'],
  ['nāś', '摧灭除遣', 'destroying obstacles'],
  ['śam', '息灾寂静', 'pacifying'],
  ['vardh', '增长福慧', 'increasing'],
  ['sādh', '成办悉地', 'accomplishing'],
  ['siddh', '悉地成就', 'perfected'],
  ['buddh', '觉悟正觉', 'awakened'],
  ['bodh', '菩提觉知', 'awakening'],
  ['jñā', '圣智了知', 'knowing'],
  ['vijñ', '明了觉识', 'discerning'],
  ['śru', '谛听妙闻', 'hearing'],
  ['smṛ', '忆念护持', 'remembering'],
  ['smar', '忆念本誓', 'recalling'],
  ['jval', '炽燃放光', 'blazing'],
  ['sphur', '光明遍满', 'radiating'],
  ['ākṛṣ', '钩召摄引', 'magnetizing'],
  ['karṣ', '钩召摄受', 'drawing in'],
  ['stambh', '镇伏止息', 'immobilizing harm'],
  ['moh', '摧破愚痴', 'dispelling delusion'],
  ['math', '摧伏魔怨', 'crushing hindrances'],
  ['mard', '调伏碾碎', 'subduing'],
  ['bhind', '劈破执障', 'cleaving'],
  ['chind', '斩断结缚', 'severing'],
  ['bandh', '结界系缚', 'binding obstacles'],
  ['dhār', '总持任持', 'upholding'],
  ['dhar', '持守摄受', 'bearing'],
  ['pāl', '守护养育', 'guarding'],
  ['tār', '救度超脱', 'ferrying across'],
  ['jay', '尊胜降伏', 'conquering'],
  ['pūj', '供养礼赞', 'worshipping'],
  ['vand', '礼敬赞叹', 'venerating'],
  ['nam', '归命敬礼', 'bowing'],
  ['bhāṣ', '宣说演畅', 'speaking'],
  ['vac', '真言宣演', 'uttering'],
  ['gam', '趣入通行', 'going toward'],
  ['car', '妙行流布', 'practicing'],
  ['cal', '警觉震动', 'stirring'],
  ['kur', '成办作持', 'enacting'],
  ['kar', '能作成办', 'making'],
  ['dad', '施予饶益', 'granting'],
  ['pūr', '圆满充盈', 'fulfilling'],
  ['tuṣ', '欢喜悦泽', 'delighting'],
  ['puṣ', '滋养增益', 'nourishing'],
  ['jīv', '长寿护命', 'vitalizing'],
  ['mṛg', '观照寻伺', 'contemplating'],
  ['mil', '冥合融摄', 'uniting'],
  ['hun', '护摩献供', 'offering oblation'],
  ['hut', '火供净施', 'sacred offering'],
  ['ucc', '高显超胜', 'exalting'],
  ['mah', '广大殊胜', 'great'],
  ['śubh', '清净吉祥', 'auspicious'],
  ['sukh', '安乐妙善', 'blissful'],
  ['śrī', '吉祥庄严', 'glorious'],
  ['hrī', '清净惭愧', 'modest purity'],
  ['dhī', '禅智观照', 'meditative wisdom'],
];

// ============================================================================
// Runtime Lexicon Store + Node Auto-Loader + Browser Hydration
// ============================================================================

const unifiedLexiconMap = new Map<string, LexiconTuple>();

function initializeBaseLexicon(): void {
  if (unifiedLexiconMap.size > 0) return;
  for (const [k, v] of Object.entries(SANSKRIT_CORE_LEXICON)) {
    unifiedLexiconMap.set(k, v);
  }
  for (const [k, v] of Object.entries(SUPPLEMENTAL_DHARANI_LEXICON)) {
    unifiedLexiconMap.set(k, v);
  }

  // In Node.js (CLI corpus build & Vitest unit tests), synchronously load the extended 37,000+ stem JSON
  // via Node 24's built-in `process.getBuiltinModule` with zero bundler-visible `node:fs` imports.
  try {
    const proc = (globalThis as unknown as {
      process?: {
        versions?: { node?: string };
        cwd?: () => string;
        getBuiltinModule?: (id: string) => {
          existsSync: (p: string) => boolean;
          readFileSync: (p: string, enc: string) => string;
        };
      };
    }).process;
    if (proc?.versions?.node && typeof proc.getBuiltinModule === 'function' && typeof proc.cwd === 'function') {
      const fsMod = proc.getBuiltinModule('fs');
      const extPath = `${proc.cwd()}/public/corpus/sanskrit-lexicon-v1.json`;
      if (fsMod && fsMod.existsSync(extPath)) {
        const parsed = JSON.parse(fsMod.readFileSync(extPath, 'utf-8')) as Record<string, LexiconTuple>;
        for (const [k, v] of Object.entries(parsed)) {
          const normKey = k.replace(/-/g, '');
          if (normKey && !unifiedLexiconMap.has(normKey)) {
            unifiedLexiconMap.set(normKey, v);
          }
        }
      }
    }
  } catch {
    // Browser environment — extended lexicon is hydrated asynchronously via `hydrateExtendedSanskritLexicon`.
  }
}

initializeBaseLexicon();

const wordAnalysisCache = new Map<string, SanskritWordAnalysis>();
const verseTranslationCache = new Map<string, VerseSemanticTranslation>();
let lexiconPrefixIndexDirty = true;
let bhsFoldedIndexDirty = true;

/**
 * Hydrates the extended 37,000+ stem Sanskrit-Chinese-English dictionary in browser runtime.
 */
export function hydrateExtendedSanskritLexicon(
  extDict: Record<string, [string, string?, string?]>
): void {
  let added = 0;
  for (const [k, v] of Object.entries(extDict)) {
    const normKey = k.replace(/-/g, '');
    if (normKey && !unifiedLexiconMap.has(normKey)) {
      unifiedLexiconMap.set(normKey, v);
      added++;
    }
  }
  if (added > 0) {
    lexiconPrefixIndexDirty = true;
    bhsFoldedIndexDirty = true;
    wordAnalysisCache.clear();
    verseTranslationCache.clear();
  }
}

export function getLoadedSanskritLexiconSize(): number {
  return unifiedLexiconMap.size;
}

// ============================================================================
// Layer 1: Orthographic & Manuscript Normalization
// ============================================================================

const GEMINATE_AFTER_R_RE = /r(?:kk|gg|cc|jj|ṭṭ|ḍḍ|ṇṇ|tt|dd|nn|pp|bb|mm|yy|vv|śś|ṣṣ|ss)/;
const COLLAPSE_HOMORGANIC_RE = /[ṅñṇm][kgcjṭḍpb]/;
const IMPOSSIBLE_NASAL_RE = /jṇ|[ṇn][cj]|ṅ[hśṣs]/;

export function normalizeSanskritToken(raw: string): string {
  let s = raw
    .toLowerCase()
    .replace(/m\u0310|ṃ\u0310|\u0310/g, 'ṃ')
    .replace(/[ṁ]/g, 'ṃ')
    .replace(/^'+/, 'a') // Initial avagraha ('mitābhāya -> amitābhāya)
    .replace(/'/g, 'a')
    .replace(/[^a-zāīūṛṝḷḹḻṅñṭḍṇśṣṃḥ]/g, '');

  if (!s) return '';

  // Normalize phonotactically impossible nasal clusters from CBETA/manuscript transcription (jṇ->jñ, ṇc/nc->ñc, ṅh/ṅś/ṅs->ṃh/ṃś/ṃs)
  if (IMPOSSIBLE_NASAL_RE.test(s)) {
    s = s
      .replace(/jṇ/g, 'jñ')
      .replace(/[ṇn]([cj])/g, 'ñ$1')
      .replace(/ṅ([hśṣs])/g, 'ṃ$1');
  }

  // Pāṇini 8.4.46: optional gemination of a consonant immediately after r (sarvva -> sarva, dharmma -> dharma, kīrtti -> kīrti, durgga -> durga)
  if (s.indexOf('r') !== -1 && GEMINATE_AFTER_R_RE.test(s)) {
    s = s.replace(/r([kgcjṭḍṇtdnpbmyvśṣs])\1/g, 'r$1');
  }

  return s;
}

function expandHomorganicNasals(s: string): string {
  return s
    .replace(/ṃ(?=[kg])/g, 'ṅ')
    .replace(/ṃ(?=[cj])/g, 'ñ')
    .replace(/ṃ(?=[ṭḍ])/g, 'ṇ')
    .replace(/ṃ(?=[td])/g, 'n')
    .replace(/ṃ(?=[pb])/g, 'm');
}

function collapseHomorganicNasals(s: string): string {
  return s
    .replace(/ṅ(?=[kg])/g, 'ṃ')
    .replace(/ñ(?=[cj])/g, 'ṃ')
    .replace(/ṇ(?=[ṭḍ])/g, 'ṃ')
    .replace(/m(?=[pb])/g, 'ṃ');
}

function lookupDirectOrOrtho(
  cand: string,
  variantMask: number
): { key: string; tuple: LexiconTuple } | null {
  const direct = unifiedLexiconMap.get(cand);
  if (direct) return { key: cand, tuple: direct };
  if (variantMask === 0) return null;

  // Manuscript anusvāra <-> homorganic class nasal equivalence (ṃp<->mp, ṃc<->ñc, ṃg<->ṅg, ṃt<->nt, ṃbh<->mbh)
  if ((variantMask & 1) !== 0 && cand.indexOf('ṃ') !== -1) {
    const exp = expandHomorganicNasals(cand);
    if (exp !== cand) {
      const hit = unifiedLexiconMap.get(exp);
      if (hit) return { key: exp, tuple: hit };
    }
  }
  if ((variantMask & 2) !== 0 && COLLAPSE_HOMORGANIC_RE.test(cand)) {
    const col = collapseHomorganicNasals(cand);
    if (col !== cand) {
      const hit = unifiedLexiconMap.get(col);
      if (hit) return { key: col, tuple: hit };
    }
  }

  // Manuscript ttv <-> tv equivalence (satva <-> sattva, tatva <-> tattva)
  if ((variantMask & 4) !== 0 && cand.indexOf('tv') !== -1) {
    if (cand.indexOf('ttv') === -1) {
      const gem = cand.replace(/tv/g, 'ttv');
      const hit = unifiedLexiconMap.get(gem);
      if (hit) return { key: gem, tuple: hit };
    } else {
      const simp = cand.replace(/ttv/g, 'tv');
      const hit = unifiedLexiconMap.get(simp);
      if (hit) return { key: simp, tuple: hit };
    }
  }
  return null;
}

function lookupStemVariants(
  base: string,
  allowTrailingRStrip = true,
  allowTrailingOToA = true,
  variantMask = 7
): { key: string; tuple: LexiconTuple } | null {
  const len = base.length;
  if (len === 0) return null;
  const hit0 = lookupDirectOrOrtho(base, variantMask);
  if (hit0) return hit0;

  // Final anusvāra / m / n / visarga / s equivalences (with orthographic variants so bodhisatvo -> bodhisattva!)
  if (len > 2) {
    const lastCode = base.charCodeAt(len - 1);
    if (lastCode === 109 /* 'm' */) {
      const mHit = lookupDirectOrOrtho(base.slice(0, -1) + 'ṃ', variantMask);
      if (mHit) return mHit;
    } else if (lastCode === 0x1e43 /* 'ṃ' */) {
      const mHit = lookupDirectOrOrtho(base.slice(0, -1) + 'm', variantMask);
      if (mHit) return mHit;
    } else if (lastCode === 111 /* 'o' */) {
      const stem = base.slice(0, -1);
      let h = lookupDirectOrOrtho(stem + 'aḥ', variantMask);
      if (h) return h;
      h = lookupDirectOrOrtho(stem + 'as', variantMask);
      if (h) return h;
      if (allowTrailingOToA) {
        h = lookupDirectOrOrtho(stem + 'a', variantMask);
        if (h) return h;
      }
    } else if (lastCode === 114 /* 'r' */ && len > 3) {
      const stem = base.slice(0, -1);
      let h = lookupDirectOrOrtho(stem + 'ḥ', variantMask);
      if (h) return h;
      h = lookupDirectOrOrtho(stem + 's', variantMask);
      if (h) return h;
      if (allowTrailingRStrip) {
        h = lookupDirectOrOrtho(stem, variantMask);
        if (h) return h;
      }
    }
  }
  return null;
}

// ============================================================================
// Layer 2: Pāṇinian Inflectional & Secondary Derivative Stemmer
// ============================================================================

interface InflectionRule {
  suffix: string;
  addBack: string[];
  grammar: string;
  formatZh: (zh: string) => string;
  formatEn: (en: string) => string;
  minRootLen?: number;
  guard?: (norm: string, hit: { key: string; tuple: LexiconTuple }) => boolean;
}

const INFLECTION_RULES: InflectionRule[] = [
  // Dative Plural & Dual
  {
    suffix: 'ebhyaḥ',
    addBack: ['a', 'ā', 'ī', ''],
    grammar: 'Dat./Abl. Pl. · 为格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `向${z}` : `向诸${z}`),
    formatEn: (e) => (/^all\b/i.test(e) ? `to ${e}` : `to all ${e}`),
  },
  {
    suffix: 'ebhyo',
    addBack: ['a', 'ā', 'ī', ''],
    grammar: 'Dat./Abl. Pl. · 为格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `向${z}` : `向诸${z}`),
    formatEn: (e) => (/^all\b/i.test(e) ? `to ${e}` : `to all ${e}`),
  },
  {
    suffix: 'ābhyaḥ',
    addBack: ['ā', 'a'],
    grammar: 'Dat./Abl. Pl. · 为格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `向${z}` : `向诸${z}`),
    formatEn: (e) => (/^all\b/i.test(e) ? `to ${e}` : `to all ${e}`),
  },
  {
    suffix: 'ībhyaḥ',
    addBack: ['ī', 'i', 'inī'],
    grammar: 'Dat./Abl. Pl. Fem. · 为格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `向${z}` : `向诸${z}`),
    formatEn: (e) => (/^all\b/i.test(e) ? `to ${e}` : `to all ${e}`),
  },
  {
    suffix: 'ibhyaḥ',
    addBack: ['i', 'ī', 'inī'],
    grammar: 'Dat./Abl. Pl. · 为格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `向${z}` : `向诸${z}`),
    formatEn: (e) => (/^all\b/i.test(e) ? `to ${e}` : `to all ${e}`),
  },
  {
    suffix: 'adbhyaḥ',
    addBack: ['at', 'ant'],
    grammar: 'Dat./Abl. Pl. · 辅音词干为格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `向${z}` : `向诸${z}`),
    formatEn: (e) => (/^all\b/i.test(e) ? `to ${e}` : `to all ${e}`),
    minRootLen: 2,
  },
  {
    suffix: 'adbhyo',
    addBack: ['at', 'ant'],
    grammar: 'Dat./Abl. Pl. · 辅音词干为格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `向${z}` : `向诸${z}`),
    formatEn: (e) => (/^all\b/i.test(e) ? `to ${e}` : `to all ${e}`),
    minRootLen: 2,
  },
  {
    suffix: 'bhyaḥ',
    addBack: ['', 'a', 't', 's'],
    grammar: 'Dat./Abl. Pl. · 为格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `向${z}` : `向诸${z}`),
    formatEn: (e) => `to/from ${e}`,
  },
  {
    suffix: 'bhyo',
    addBack: ['', 'a'],
    grammar: 'Dat./Abl. Pl. · 为格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `向${z}` : `向诸${z}`),
    formatEn: (e) => `to/from ${e}`,
  },
  // Genitive Plural
  {
    suffix: 'ānām',
    addBack: ['a', 'ā', ''],
    grammar: 'Gen. Pl. · 属格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `${z}之` : `诸${z}之`),
    formatEn: (e) => (/^all\b/i.test(e) ? `of ${e}` : `of all ${e}`),
  },
  {
    suffix: 'ānāṃ',
    addBack: ['a', 'ā', ''],
    grammar: 'Gen. Pl. · 属格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `${z}之` : `诸${z}之`),
    formatEn: (e) => (/^all\b/i.test(e) ? `of ${e}` : `of all ${e}`),
  },
  {
    suffix: 'īnām',
    addBack: ['i', 'ī', 'in'],
    grammar: 'Gen. Pl. · 属格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `${z}之` : `诸${z}之`),
    formatEn: (e) => `of ${e}`,
  },
  {
    suffix: 'īnāṃ',
    addBack: ['i', 'ī', 'in'],
    grammar: 'Gen. Pl. · 属格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `${z}之` : `诸${z}之`),
    formatEn: (e) => `of ${e}`,
  },
  {
    suffix: 'īṇām',
    addBack: ['i', 'ī', 'in'],
    grammar: 'Gen. Pl. · 属格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `${z}之` : `诸${z}之`),
    formatEn: (e) => `of ${e}`,
  },
  {
    suffix: 'īṇāṃ',
    addBack: ['i', 'ī', 'in'],
    grammar: 'Gen. Pl. · 属格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `${z}之` : `诸${z}之`),
    formatEn: (e) => `of ${e}`,
  },
  {
    suffix: 'inām',
    addBack: ['in', 'i', 'ī'],
    grammar: 'Gen. Pl. · 属格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `${z}之` : `诸${z}之`),
    formatEn: (e) => `of ${e}`,
    minRootLen: 3,
  },
  {
    suffix: 'ināṃ',
    addBack: ['in', 'i', 'ī'],
    grammar: 'Gen. Pl. · 属格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `${z}之` : `诸${z}之`),
    formatEn: (e) => `of ${e}`,
    minRootLen: 3,
  },
  {
    suffix: 'iṇām',
    addBack: ['in', 'i', 'ī'],
    grammar: 'Gen. Pl. · 属格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `${z}之` : `诸${z}之`),
    formatEn: (e) => `of ${e}`,
    minRootLen: 3,
  },
  {
    suffix: 'iṇāṃ',
    addBack: ['in', 'i', 'ī'],
    grammar: 'Gen. Pl. · 属格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `${z}之` : `诸${z}之`),
    formatEn: (e) => `of ${e}`,
    minRootLen: 3,
  },
  {
    suffix: 'ūnām',
    addBack: ['u', 'ū'],
    grammar: 'Gen. Pl. · 属格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `${z}之` : `诸${z}之`),
    formatEn: (e) => `of ${e}`,
  },
  {
    suffix: 'ūnāṃ',
    addBack: ['u', 'ū'],
    grammar: 'Gen. Pl. · 属格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `${z}之` : `诸${z}之`),
    formatEn: (e) => `of ${e}`,
  },
  {
    suffix: 'ūṇām',
    addBack: ['u', 'ū'],
    grammar: 'Gen. Pl. · 属格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `${z}之` : `诸${z}之`),
    formatEn: (e) => `of ${e}`,
  },
  {
    suffix: 'ūṇāṃ',
    addBack: ['u', 'ū'],
    grammar: 'Gen. Pl. · 属格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `${z}之` : `诸${z}之`),
    formatEn: (e) => `of ${e}`,
  },
  {
    suffix: 'unām',
    addBack: ['u', 'ū'],
    grammar: 'Gen. Pl. (BHS) · 属格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `${z}之` : `诸${z}之`),
    formatEn: (e) => `of ${e}`,
    minRootLen: 3,
  },
  {
    suffix: 'unāṃ',
    addBack: ['u', 'ū'],
    grammar: 'Gen. Pl. (BHS) · 属格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `${z}之` : `诸${z}之`),
    formatEn: (e) => `of ${e}`,
    minRootLen: 3,
  },
  {
    suffix: 'uṇām',
    addBack: ['u', 'ū'],
    grammar: 'Gen. Pl. (BHS) · 属格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `${z}之` : `诸${z}之`),
    formatEn: (e) => `of ${e}`,
    minRootLen: 3,
  },
  {
    suffix: 'uṇāṃ',
    addBack: ['u', 'ū'],
    grammar: 'Gen. Pl. (BHS) · 属格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `${z}之` : `诸${z}之`),
    formatEn: (e) => `of ${e}`,
    minRootLen: 3,
  },
  {
    suffix: 'ṝṇām',
    addBack: ['ṛ', 'ṝ'],
    grammar: 'Gen. Pl. · 属格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `${z}之` : `诸${z}之`),
    formatEn: (e) => `of ${e}`,
  },
  {
    suffix: 'ṝṇāṃ',
    addBack: ['ṛ', 'ṝ'],
    grammar: 'Gen. Pl. · 属格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `${z}之` : `诸${z}之`),
    formatEn: (e) => `of ${e}`,
  },
  {
    suffix: 'āṇām',
    addBack: ['a', 'ā', ''],
    grammar: 'Gen. Pl. · 属格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `${z}之` : `诸${z}之`),
    formatEn: (e) => `of ${e}`,
  },
  {
    suffix: 'āṇāṃ',
    addBack: ['a', 'ā', ''],
    grammar: 'Gen. Pl. · 属格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `${z}之` : `诸${z}之`),
    formatEn: (e) => `of ${e}`,
  },
  {
    suffix: 'atām',
    addBack: ['at', 'ant'],
    grammar: 'Gen. Pl. · 属格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `${z}之` : `诸${z}之`),
    formatEn: (e) => `of ${e}`,
    minRootLen: 2,
  },
  {
    suffix: 'atāṃ',
    addBack: ['at', 'ant'],
    grammar: 'Gen. Pl. · 属格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `${z}之` : `诸${z}之`),
    formatEn: (e) => `of ${e}`,
    minRootLen: 2,
  },
  {
    suffix: 'anāṃ',
    addBack: ['a', 'an'],
    grammar: 'BHS Gen. Pl. · 属格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `${z}之` : `诸${z}之`),
    formatEn: (e) => `of ${e}`,
    minRootLen: 3,
    guard: (norm) => !lookupStemVariants(norm.slice(0, -1) + 'a', false),
  },
  {
    suffix: 'aṇāṃ',
    addBack: ['a', 'an'],
    grammar: 'BHS Gen. Pl. · 属格复数',
    formatZh: (z) => (/^(?:一切|诸)/.test(z) ? `${z}之` : `诸${z}之`),
    formatEn: (e) => `of ${e}`,
    minRootLen: 3,
    guard: (norm) => !lookupStemVariants(norm.slice(0, -1) + 'a', false),
  },
  // Dative Singular
  {
    suffix: 'āya',
    addBack: ['a', 'ā', ''],
    grammar: 'Dat. Sg. · 为格单数',
    formatZh: (z) => `向${z}`,
    formatEn: (e) => `to/for ${e}`,
  },
  {
    suffix: 'aye',
    addBack: ['i', 'a'],
    grammar: 'Dat. Sg. · 为格单数',
    formatZh: (z) => `向${z}`,
    formatEn: (e) => `to ${e}`,
  },
  {
    suffix: 'ave',
    addBack: ['u'],
    grammar: 'Dat. Sg. · 为格单数',
    formatZh: (z) => `向${z}`,
    formatEn: (e) => `to ${e}`,
  },
  {
    suffix: 'asyai',
    addBack: ['a', 'ā'],
    grammar: 'Dat. Sg. Fem. · 为格阴性',
    formatZh: (z) => `向${z}`,
    formatEn: (e) => `to ${e}`,
  },
  {
    suffix: 'āyai',
    addBack: ['ā', 'a', ''],
    grammar: 'Dat. Sg. Fem. · 为格阴性',
    formatZh: (z) => `向${z}`,
    formatEn: (e) => `to ${e}`,
  },
  {
    suffix: 'yai',
    addBack: ['', 'ī', 'i', 'ā'],
    grammar: 'Dat. Sg. Fem. · 为格阴性',
    formatZh: (z) => `向${z}`,
    formatEn: (e) => `to ${e}`,
  },
  {
    suffix: 'īye',
    addBack: ['ī', 'i', 'a', 'ā'],
    grammar: 'BHS Dat. Sg. Fem. · 佛母为格单数',
    formatZh: (z) => `向${z}`,
    formatEn: (e) => `to ${e}`,
    minRootLen: 2,
  },
  {
    suffix: 'iye',
    addBack: ['ī', 'i', 'inī', 'a', 'ā'],
    grammar: 'BHS Dat. Sg. Fem. · 佛母为格单数',
    formatZh: (z) => `向${z}`,
    formatEn: (e) => `to ${e}`,
    minRootLen: 3,
  },
  {
    suffix: 'aṇe',
    addBack: ['an'],
    grammar: 'Dat. Sg. · 辅音词干为格',
    formatZh: (z) => `向${z}`,
    formatEn: (e) => `to ${e}`,
    minRootLen: 3,
  },
  {
    suffix: 'ane',
    addBack: ['an'],
    grammar: 'Dat. Sg. · 辅音词干为格',
    formatZh: (z) => `向${z}`,
    formatEn: (e) => `to ${e}`,
    minRootLen: 3,
  },
  // Genitive Singular
  {
    suffix: 'asya',
    addBack: ['a', ''],
    grammar: 'Gen. Sg. · 属格单数',
    formatZh: (z) => `${z}之`,
    formatEn: (e) => `of ${e}`,
  },
  {
    suffix: 'āyāḥ',
    addBack: ['ā', 'a'],
    grammar: 'Gen./Abl. Fem. · 属格阴性',
    formatZh: (z) => `${z}之`,
    formatEn: (e) => `of ${e}`,
  },
  {
    suffix: 'yāḥ',
    addBack: ['ī', 'i', 'ā'],
    grammar: 'Gen./Abl. Fem. · 属格阴性',
    formatZh: (z) => `${z}之`,
    formatEn: (e) => `of ${e}`,
  },
  {
    suffix: 'oḥ',
    addBack: ['u'],
    grammar: 'Gen./Abl. Sg. · 属格单数',
    formatZh: (z) => `${z}之`,
    formatEn: (e) => `of ${e}`,
  },
  {
    suffix: 'or',
    addBack: ['u'],
    grammar: 'Gen./Abl. Sg. · 属格连音',
    formatZh: (z) => `${z}之`,
    formatEn: (e) => `of ${e}`,
    minRootLen: 3,
  },
  {
    suffix: 'eḥ',
    addBack: ['i'],
    grammar: 'Gen./Abl. Sg. · 属格单数',
    formatZh: (z) => `${z}之`,
    formatEn: (e) => `of ${e}`,
  },
  {
    suffix: 'er',
    addBack: ['i'],
    grammar: 'Gen./Abl. Sg. · 属格连音',
    formatZh: (z) => `${z}之`,
    formatEn: (e) => `of ${e}`,
    minRootLen: 3,
  },
  // Instrumental Singular & Plural
  {
    suffix: 'ena',
    addBack: ['a', ''],
    grammar: 'Inst. Sg. · 具格单数',
    formatZh: (z) => `以${z}`,
    formatEn: (e) => `by/through ${e}`,
  },
  {
    suffix: 'eṇa',
    addBack: ['a', ''],
    grammar: 'Inst. Sg. · 具格单数',
    formatZh: (z) => `以${z}`,
    formatEn: (e) => `by/through ${e}`,
  },
  {
    suffix: 'ayā',
    addBack: ['ā', 'a'],
    grammar: 'Inst. Sg. Fem. · 具格阴性',
    formatZh: (z) => `以${z}`,
    formatEn: (e) => `with/by ${e}`,
    minRootLen: 3,
    guard: (norm) => !lookupStemVariants(norm.slice(0, -1) + 'a', false),
  },
  {
    suffix: 'yā',
    addBack: ['ī', 'i'],
    grammar: 'Inst. Sg. Fem. · 具格阴性',
    formatZh: (z) => `以${z}`,
    formatEn: (e) => `with/by ${e}`,
    minRootLen: 3,
  },
  {
    suffix: 'inā',
    addBack: ['i', 'in'],
    grammar: 'Inst. Sg. · 具格单数',
    formatZh: (z) => `以${z}`,
    formatEn: (e) => `by ${e}`,
  },
  {
    suffix: 'iṇā',
    addBack: ['i', 'in'],
    grammar: 'Inst. Sg. (ṇatva) · 具格单数',
    formatZh: (z) => `以${z}`,
    formatEn: (e) => `by ${e}`,
  },
  {
    suffix: 'unā',
    addBack: ['u'],
    grammar: 'Inst. Sg. · 具格单数',
    formatZh: (z) => `以${z}`,
    formatEn: (e) => `by ${e}`,
  },
  {
    suffix: 'uṇā',
    addBack: ['u'],
    grammar: 'Inst. Sg. (ṇatva) · 具格单数',
    formatZh: (z) => `以${z}`,
    formatEn: (e) => `by ${e}`,
  },
  {
    suffix: 'ebhiḥ',
    addBack: ['a'],
    grammar: 'Inst. Pl. · 具格复数',
    formatZh: (z) => `以诸${z}`,
    formatEn: (e) => `with ${e}`,
  },
  {
    suffix: 'bhiḥ',
    addBack: ['', 'a', 'i', 'u'],
    grammar: 'Inst. Pl. · 具格复数',
    formatZh: (z) => `以诸${z}`,
    formatEn: (e) => `with ${e}`,
  },
  {
    suffix: 'ebhir',
    addBack: ['a'],
    grammar: 'Inst. Pl. (Sandhi) · 具格复数连音',
    formatZh: (z) => `以诸${z}`,
    formatEn: (e) => `with ${e}`,
  },
  {
    suffix: 'bhir',
    addBack: ['', 'a', 'i', 'u'],
    grammar: 'Inst. Pl. (Sandhi) · 具格复数连音',
    formatZh: (z) => `以诸${z}`,
    formatEn: (e) => `with ${e}`,
    minRootLen: 3,
  },
  {
    suffix: 'aiḥ',
    addBack: ['a'],
    grammar: 'Inst. Pl. · 具格复数',
    formatZh: (z) => `以诸${z}`,
    formatEn: (e) => `by/with ${e}`,
    minRootLen: 2,
  },
  {
    suffix: 'air',
    addBack: ['a'],
    grammar: 'Inst. Pl. (Sandhi) · 具格复数连音',
    formatZh: (z) => `以诸${z}`,
    formatEn: (e) => `by/with ${e}`,
    minRootLen: 3,
  },
  // Locative Plural & Singular
  {
    suffix: 'eṣu',
    addBack: ['a', ''],
    grammar: 'Loc. Pl. · 处格复数',
    formatZh: (z) => `于诸${z}中`,
    formatEn: (e) => `among/in ${e}`,
  },
  {
    suffix: 'eṣv',
    addBack: ['a', ''],
    grammar: 'Loc. Pl. (Sandhi) · 处格复数连音',
    formatZh: (z) => `于诸${z}中`,
    formatEn: (e) => `among/in ${e}`,
    minRootLen: 3,
  },
  {
    suffix: 'āsu',
    addBack: ['ā', 'a'],
    grammar: 'Loc. Pl. Fem. · 处格复数',
    formatZh: (z) => `于诸${z}中`,
    formatEn: (e) => `in ${e}`,
  },
  {
    suffix: 'āsv',
    addBack: ['ā', 'a'],
    grammar: 'Loc. Pl. Fem. (Sandhi) · 处格复数连音',
    formatZh: (z) => `于诸${z}中`,
    formatEn: (e) => `in ${e}`,
    minRootLen: 3,
  },
  {
    suffix: 'iṣu',
    addBack: ['i', 'is'],
    grammar: 'Loc. Pl. · 处格复数',
    formatZh: (z) => `于诸${z}中`,
    formatEn: (e) => `in ${e}`,
  },
  {
    suffix: 'iṣv',
    addBack: ['i', 'is'],
    grammar: 'Loc. Pl. (Sandhi) · 处格复数连音',
    formatZh: (z) => `于诸${z}中`,
    formatEn: (e) => `in ${e}`,
    minRootLen: 3,
  },
  {
    suffix: 'uṣu',
    addBack: ['u', 'us'],
    grammar: 'Loc. Pl. · 处格复数',
    formatZh: (z) => `于诸${z}中`,
    formatEn: (e) => `in ${e}`,
  },
  {
    suffix: 'uṣv',
    addBack: ['u', 'us'],
    grammar: 'Loc. Pl. (Sandhi) · 处格复数连音',
    formatZh: (z) => `于诸${z}中`,
    formatEn: (e) => `in ${e}`,
    minRootLen: 3,
  },
  {
    suffix: 'su',
    addBack: ['n', 'an', ''],
    grammar: 'Loc. Pl. · 处格复数',
    formatZh: (z) => `于诸${z}中`,
    formatEn: (e) => `among/in ${e}`,
    minRootLen: 4,
  },
  {
    suffix: 'āyām',
    addBack: ['ā', 'a'],
    grammar: 'Loc. Sg. Fem. · 处格阴性',
    formatZh: (z) => `于${z}中`,
    formatEn: (e) => `in ${e}`,
  },
  {
    suffix: 'āyāṃ',
    addBack: ['ā', 'a'],
    grammar: 'Loc. Sg. Fem. · 处格阴性',
    formatZh: (z) => `于${z}中`,
    formatEn: (e) => `in ${e}`,
  },
  // Ablative
  {
    suffix: 'āt',
    addBack: ['a', ''],
    grammar: 'Abl. Sg. · 从格单数',
    formatZh: (z) => `从${z}`,
    formatEn: (e) => `from ${e}`,
    minRootLen: 2,
  },
  {
    suffix: 'ād',
    addBack: ['a', ''],
    grammar: 'Abl. Sg. (Sandhi) · 从格单数连音',
    formatZh: (z) => `从${z}`,
    formatEn: (e) => `from ${e}`,
    minRootLen: 3,
  },
  {
    suffix: 'taḥ',
    addBack: ['', 'a'],
    grammar: 'Abl. Adv. · 从格副词',
    formatZh: (z) => `由${z}`,
    formatEn: (e) => `from ${e}`,
    minRootLen: 2,
  },
  // Causative & Mantra Imperatives / Verbal Inflections
  {
    suffix: 'āpaya',
    addBack: ['a', ''],
    grammar: 'Caus. Impv. · 使动祈使式',
    formatZh: (z) => `祈请令${z}`,
    formatEn: (e) => `cause to ${e}!`,
  },
  {
    suffix: 'aya',
    addBack: ['a', 'i', ''],
    grammar: 'Impv. 2nd Sg. · 祈使式',
    formatZh: (z) => `祈请${z}`,
    formatEn: (e) => `may You ${e}!`,
    minRootLen: 3,
    guard: (_norm, hit) => {
      const pos = hit.tuple[2] || '';
      if (/\b(?:Noun|Prop\.Noun|Adj\.|Samāsa)\b/i.test(pos)) return false;
      return true;
    },
  },
  {
    suffix: 'aya',
    addBack: ['a'],
    grammar: 'BHS Dat. Sg. · 为格单数',
    formatZh: (z) => `向${z}`,
    formatEn: (e) => `to/for ${e}`,
    minRootLen: 3,
    guard: (_norm, hit) => /\b(?:Noun|Prop\.Noun|Samāsa)\b/i.test(hit.tuple[2] || ''),
  },
  {
    suffix: 'antu',
    addBack: ['a', ''],
    grammar: 'Impv. 3rd Pl. · 祈愿复数',
    formatZh: (z) => `愿悉${z}`,
    formatEn: (e) => `may they ${e}!`,
  },
  {
    suffix: 'atu',
    addBack: ['a', ''],
    grammar: 'Impv. 3rd Sg. · 祈愿单数',
    formatZh: (z) => `愿${z}`,
    formatEn: (e) => `may it ${e}!`,
  },
  {
    suffix: 'ayiṣyāmi',
    addBack: ['a', 'i', ''],
    grammar: 'Caus. Fut. 1st Sg. · 未来式第一人称',
    formatZh: (z) => `我当${z.replace(/[！!]+$/, '')}`,
    formatEn: (e) => `I shall ${e.replace(/!+$/, '')}`,
    minRootLen: 3,
  },
  {
    suffix: 'ayiṣyami',
    addBack: ['a', 'i', ''],
    grammar: 'Caus. Fut. 1st Sg. · 未来式第一人称',
    formatZh: (z) => `我当${z.replace(/[！!]+$/, '')}`,
    formatEn: (e) => `I shall ${e.replace(/!+$/, '')}`,
    minRootLen: 3,
  },
  {
    suffix: 'iṣyāmi',
    addBack: ['a', ''],
    grammar: 'Fut. 1st Sg. · 未来式第一人称',
    formatZh: (z) => `我当${z.replace(/[！!]+$/, '')}`,
    formatEn: (e) => `I shall ${e.replace(/!+$/, '')}`,
  },
  {
    suffix: 'iṣyami',
    addBack: ['a', ''],
    grammar: 'Fut. 1st Sg. · 未来式第一人称',
    formatZh: (z) => `我当${z.replace(/[！!]+$/, '')}`,
    formatEn: (e) => `I shall ${e.replace(/!+$/, '')}`,
  },
  {
    suffix: 'ayiṣyati',
    addBack: ['a', 'i', ''],
    grammar: 'Caus. Fut. 3rd Sg. · 使动未来式单数',
    formatZh: (z) => `将令${z.replace(/[！!]+$/, '')}`,
    formatEn: (e) => `will cause to ${e.replace(/!+$/, '')}`,
    minRootLen: 3,
  },
  {
    suffix: 'ayiṣyanti',
    addBack: ['a', 'i', ''],
    grammar: 'Caus. Fut. 3rd Pl. · 使动未来式复数',
    formatZh: (z) => `将悉令${z.replace(/[！!]+$/, '')}`,
    formatEn: (e) => `they will cause to ${e.replace(/!+$/, '')}`,
    minRootLen: 3,
  },
  {
    suffix: 'ayiṣyāmaḥ',
    addBack: ['a', 'i', ''],
    grammar: 'Caus. Fut. 1st Pl. · 使动未来式复数',
    formatZh: (z) => `我等当${z.replace(/[！!]+$/, '')}`,
    formatEn: (e) => `we shall ${e.replace(/!+$/, '')}`,
    minRootLen: 3,
  },
  {
    suffix: 'ayiṣyāma',
    addBack: ['a', 'i', ''],
    grammar: 'Caus. Fut. 1st Pl. · 使动未来式复数',
    formatZh: (z) => `我等当${z.replace(/[！!]+$/, '')}`,
    formatEn: (e) => `we shall ${e.replace(/!+$/, '')}`,
    minRootLen: 3,
  },
  {
    suffix: 'iṣyati',
    addBack: ['a', ''],
    grammar: 'Fut. 3rd Sg. · 未来式第三人称单数',
    formatZh: (z) => `当${z.replace(/[！!]+$/, '')}`,
    formatEn: (e) => `will ${e.replace(/!+$/, '')}`,
    minRootLen: 2,
  },
  {
    suffix: 'iṣyanti',
    addBack: ['a', ''],
    grammar: 'Fut. 3rd Pl. · 未来式第三人称复数',
    formatZh: (z) => `皆当${z.replace(/[！!]+$/, '')}`,
    formatEn: (e) => `they will ${e.replace(/!+$/, '')}`,
    minRootLen: 2,
  },
  {
    suffix: 'iṣyāmaḥ',
    addBack: ['a', ''],
    grammar: 'Fut. 1st Pl. · 未来式第一人称复数',
    formatZh: (z) => `我等当${z.replace(/[！!]+$/, '')}`,
    formatEn: (e) => `we shall ${e.replace(/!+$/, '')}`,
    minRootLen: 2,
  },
  {
    suffix: 'iṣyāma',
    addBack: ['a', ''],
    grammar: 'Fut. 1st Pl. · 未来式第一人称复数',
    formatZh: (z) => `我等当${z.replace(/[！!]+$/, '')}`,
    formatEn: (e) => `we shall ${e.replace(/!+$/, '')}`,
    minRootLen: 2,
  },
  {
    suffix: 'mantaḥ',
    addBack: ['mant', 'mat'],
    grammar: 'Nom./Voc. Pl. · -mat 词干复数',
    formatZh: (z) => `诸${z}`,
    formatEn: (e) => `${e} (plural)`,
    minRootLen: 2,
  },
  {
    suffix: 'manto',
    addBack: ['mant', 'mat'],
    grammar: 'Nom./Voc. Pl. · -mat 词干复数',
    formatZh: (z) => `诸${z}`,
    formatEn: (e) => `${e} (plural)`,
    minRootLen: 2,
  },
  {
    suffix: 'āmi',
    addBack: ['a', ''],
    grammar: 'Pres. 1st Sg. · 现在式第一人称',
    formatZh: (z) => `我${z.replace(/[！!]+$/, '')}`,
    formatEn: (e) => `I ${e.replace(/!+$/, '')}`,
  },
  {
    suffix: 'āmaḥ',
    addBack: ['a', ''],
    grammar: 'Pres. 1st Pl. · 现在式复数',
    formatZh: (z) => `我等${z.replace(/[！!]+$/, '')}`,
    formatEn: (e) => `we ${e.replace(/!+$/, '')}`,
  },
  {
    suffix: 'ayanti',
    addBack: ['a', 'i', ''],
    grammar: 'Caus. Pres. 3rd Pl. · 现在式复数',
    formatZh: (z) => `${z}`,
    formatEn: (e) => `they ${e}`,
    minRootLen: 3,
  },
  {
    suffix: 'ayaṃti',
    addBack: ['a', 'i', ''],
    grammar: 'Caus. Pres. 3rd Pl. · 现在式复数',
    formatZh: (z) => `${z}`,
    formatEn: (e) => `they ${e}`,
    minRootLen: 3,
  },
  {
    suffix: 'anti',
    addBack: ['a', ''],
    grammar: 'Pres. 3rd Pl. · 现在式复数',
    formatZh: (z) => `${z}`,
    formatEn: (e) => `they ${e}`,
  },
  {
    suffix: 'aṃti',
    addBack: ['a', ''],
    grammar: 'Pres. 3rd Pl. · 现在式复数',
    formatZh: (z) => `${z}`,
    formatEn: (e) => `they ${e}`,
  },
  {
    suffix: 'ati',
    addBack: ['a', ''],
    grammar: 'Pres. 3rd Sg. · 现在式单数',
    formatZh: (z) => `${z}`,
    formatEn: (e) => `${e}`,
    minRootLen: 3,
  },
  {
    suffix: 'yante',
    addBack: ['a', ''],
    grammar: 'Pass./Mid. 3rd Pl. · 被动/为自言复数',
    formatZh: (z) => `皆被${z}`,
    formatEn: (e) => `are ${e}`,
    minRootLen: 3,
    guard: (norm, hit) =>
      !lookupStemVariants(norm.slice(0, -1) + 'a', false) &&
      !/\bProp\.Noun\b/i.test(hit.tuple[2] || ''),
  },
  {
    suffix: 'yate',
    addBack: ['a', ''],
    grammar: 'Pass./Mid. 3rd Sg. · 被动/为自言单数',
    formatZh: (z) => `被${z}`,
    formatEn: (e) => `is ${e}`,
    minRootLen: 3,
    guard: (norm, hit) =>
      !lookupStemVariants(norm.slice(0, -1) + 'a', false) &&
      !/\bProp\.Noun\b/i.test(hit.tuple[2] || ''),
  },
  {
    suffix: 'ante',
    addBack: ['a', ''],
    grammar: 'Ātmanepada 3rd Pl. · 为自言复数',
    formatZh: (z) => `悉${z}`,
    formatEn: (e) => `they ${e}`,
    minRootLen: 3,
    guard: (norm, hit) =>
      !lookupStemVariants(norm.slice(0, -1) + 'a', false) &&
      !/\bProp\.Noun\b/i.test(hit.tuple[2] || ''),
  },
  {
    suffix: 'aṃte',
    addBack: ['a', ''],
    grammar: 'Ātmanepada 3rd Pl. · 为自言复数',
    formatZh: (z) => `悉${z}`,
    formatEn: (e) => `they ${e}`,
    minRootLen: 3,
    guard: (norm, hit) =>
      !lookupStemVariants(norm.slice(0, -1) + 'a', false) &&
      !/\bProp\.Noun\b/i.test(hit.tuple[2] || ''),
  },
  {
    suffix: 'ate',
    addBack: ['a', ''],
    grammar: 'Ātmanepada 3rd Sg. · 为自言单数',
    formatZh: (z) => `${z}`,
    formatEn: (e) => `${e}`,
    minRootLen: 3,
    guard: (norm, hit) => {
      if (/(?:gate|bhagavate|arhate|namaste)$/.test(norm)) return false;
      // If replacing final -e with -a matches a known noun/participle stem (e.g. samudgata, tathāgata), defer to Voc./Loc. -e rule
      if (lookupStemVariants(norm.slice(0, -1) + 'a', false)) return false;
      const pos = hit.tuple[2] || '';
      if (/\b(?:Noun|Prop\.Noun|Adj\.|Samāsa)\b/i.test(pos)) return false;
      return true;
    },
  },
  {
    suffix: 'ayet',
    addBack: ['a', 'i', ''],
    grammar: 'Caus. Opt. 3rd Sg. · 使动祈愿式',
    formatZh: (z) => `愿令${z.replace(/[！!]+$/, '')}`,
    formatEn: (e) => `should cause to ${e.replace(/!+$/, '')}`,
    minRootLen: 3,
  },
  {
    suffix: 'ayed',
    addBack: ['a', 'i', ''],
    grammar: 'Caus. Opt. 3rd Sg. (Sandhi) · 使动祈愿式连音',
    formatZh: (z) => `愿令${z.replace(/[！!]+$/, '')}`,
    formatEn: (e) => `should cause to ${e.replace(/!+$/, '')}`,
    minRootLen: 3,
  },
  {
    suffix: 'et',
    addBack: ['a', ''],
    grammar: 'Opt. 3rd Sg. · 祈愿式第三人称',
    formatZh: (z) => `应当${z.replace(/[！!]+$/, '')}`,
    formatEn: (e) => `should / may ${e.replace(/!+$/, '')}`,
    minRootLen: 3,
    guard: (_norm, hit) => !/\bProp\.Noun\b/i.test(hit.tuple[2] || ''),
  },
  {
    suffix: 'ed',
    addBack: ['a', ''],
    grammar: 'Opt. 3rd Sg. (Sandhi) · 祈愿式连音',
    formatZh: (z) => `应当${z.replace(/[！!]+$/, '')}`,
    formatEn: (e) => `should / may ${e.replace(/!+$/, '')}`,
    minRootLen: 3,
    guard: (_norm, hit) => !/\bProp\.Noun\b/i.test(hit.tuple[2] || ''),
  },
  {
    suffix: 'itavyaṃ',
    addBack: ['itavya', 'ita', 'a', ''],
    grammar: 'Gerundive · 应当式（未来被动分词）',
    formatZh: (z) => (/^应当/.test(z) ? z : `应当${z.replace(/[！!]+$/, '')}`),
    formatEn: (e) => (/^to be\b/i.test(e) ? e : `to be ${e.replace(/!+$/, '')}`),
    minRootLen: 3,
  },
  {
    suffix: 'itavyam',
    addBack: ['itavya', 'ita', 'a', ''],
    grammar: 'Gerundive · 应当式（未来被动分词）',
    formatZh: (z) => (/^应当/.test(z) ? z : `应当${z.replace(/[！!]+$/, '')}`),
    formatEn: (e) => (/^to be\b/i.test(e) ? e : `to be ${e.replace(/!+$/, '')}`),
    minRootLen: 3,
  },
  {
    suffix: 'tavyaṃ',
    addBack: ['tavya', 'a', ''],
    grammar: 'Gerundive · 应当式（未来被动分词）',
    formatZh: (z) => (/^应当/.test(z) ? z : `应当${z.replace(/[！!]+$/, '')}`),
    formatEn: (e) => (/^to be\b/i.test(e) ? e : `to be ${e.replace(/!+$/, '')}`),
    minRootLen: 3,
  },
  {
    suffix: 'tavyam',
    addBack: ['tavya', 'a', ''],
    grammar: 'Gerundive · 应当式（未来被动分词）',
    formatZh: (z) => (/^应当/.test(z) ? z : `应当${z.replace(/[！!]+$/, '')}`),
    formatEn: (e) => (/^to be\b/i.test(e) ? e : `to be ${e.replace(/!+$/, '')}`),
    minRootLen: 3,
  },
  {
    suffix: 'tavyaḥ',
    addBack: ['tavya', 'a', ''],
    grammar: 'Gerundive Masc. · 应当式阳性',
    formatZh: (z) => (/^应当/.test(z) ? z : `应当${z.replace(/[！!]+$/, '')}`),
    formatEn: (e) => (/^to be\b/i.test(e) ? e : `to be ${e.replace(/!+$/, '')}`),
    minRootLen: 3,
  },
  {
    suffix: 'tavyā',
    addBack: ['tavya', 'a', ''],
    grammar: 'Gerundive Fem. · 应当式阴性',
    formatZh: (z) => (/^应当/.test(z) ? z : `应当${z.replace(/[！!]+$/, '')}`),
    formatEn: (e) => (/^to be\b/i.test(e) ? e : `to be ${e.replace(/!+$/, '')}`),
    minRootLen: 3,
  },
  {
    suffix: 'tvā',
    addBack: ['', 'a', 'i'],
    grammar: 'Gerund · 连续体（…已）',
    formatZh: (z) => `${z}已`,
    formatEn: (e) => `having ${e}`,
  },
  // Secondary Derivative Suffixes (Taddhita / Kṛt)
  {
    suffix: 'viśodhanī',
    addBack: ['a', ''],
    grammar: 'Fem. Agent · 能净治尊',
    formatZh: (z) => `能净治${z}佛母`,
    formatEn: (e) => `purifier of ${e}`,
  },
  {
    suffix: 'viśodhane',
    addBack: ['a', ''],
    grammar: 'Voc. Fem. · 能净除尊',
    formatZh: (z) => `能净治${z}尊`,
    formatEn: (e) => `O purifier of ${e}`,
  },
  {
    suffix: 'vināśanī',
    addBack: ['a', ''],
    grammar: 'Fem. Agent · 能摧灭尊',
    formatZh: (z) => `能灭除${z}尊`,
    formatEn: (e) => `destroyer of ${e}`,
  },
  {
    suffix: 'vināśani',
    addBack: ['a', ''],
    grammar: 'Voc. Fem. · 能摧灭尊',
    formatZh: (z) => `能灭除${z}尊`,
    formatEn: (e) => `O destroyer of ${e}`,
  },
  {
    suffix: 'vidāriṇī',
    addBack: ['a', ''],
    grammar: 'Fem. Agent · 能撕裂破除尊',
    formatZh: (z) => `能摧破${z}尊`,
    formatEn: (e) => `cleaver and destroyer of ${e}`,
  },
  {
    suffix: 'vidāriṇi',
    addBack: ['a', ''],
    grammar: 'Voc. Fem. · 能撕裂破除尊',
    formatZh: (z) => `能摧破${z}尊`,
    formatEn: (e) => `O cleaver and destroyer of ${e}`,
  },
  {
    suffix: 'nivāraṇī',
    addBack: ['a', ''],
    grammar: 'Fem. Agent · 能遮止尊',
    formatZh: (z) => `能遮止${z}尊`,
    formatEn: (e) => `averter of ${e}`,
  },
  {
    suffix: 'pramathanī',
    addBack: ['a', ''],
    grammar: 'Fem. Agent · 能摧伏尊',
    formatZh: (z) => `能摧伏${z}尊`,
    formatEn: (e) => `crusher of ${e}`,
  },
  {
    suffix: 'pramathani',
    addBack: ['a', ''],
    grammar: 'Voc. Fem. · 能摧伏尊',
    formatZh: (z) => `能摧伏${z}尊`,
    formatEn: (e) => `O crusher of ${e}`,
  },
  {
    suffix: 'mocanī',
    addBack: ['a', ''],
    grammar: 'Fem. Agent · 能解脱尊',
    formatZh: (z) => `能解脱${z}尊`,
    formatEn: (e) => `liberator from ${e}`,
  },
  {
    suffix: 'mokṣaṇī',
    addBack: ['a', ''],
    grammar: 'Fem. Agent · 能解脱尊',
    formatZh: (z) => `能解脱${z}尊`,
    formatEn: (e) => `releaser from ${e}`,
  },
  {
    suffix: 'dhāriṇī',
    addBack: ['a', 'ā', ''],
    grammar: 'Fem. Agent · 总持执持尊',
    formatZh: (z) => `执持${z}尊`,
    formatEn: (e) => `holder of ${e}`,
  },
  {
    suffix: 'dhāriṇi',
    addBack: ['a', 'ā', ''],
    grammar: 'Voc. Fem. · 执持尊',
    formatZh: (z) => `执持${z}尊`,
    formatEn: (e) => `O holder of ${e}`,
  },
  {
    suffix: 'dhari',
    addBack: ['a', 'ā', ''],
    grammar: 'Voc. Fem. · 持受尊',
    formatZh: (z) => `持${z}尊`,
    formatEn: (e) => `O bearer of ${e}`,
  },
  {
    suffix: 'dhara',
    addBack: ['a', 'ā', ''],
    grammar: 'Agent · 执持尊',
    formatZh: (z) => `持${z}尊`,
    formatEn: (e) => `holder of ${e}`,
  },
  {
    suffix: 'karī',
    addBack: ['a', ''],
    grammar: 'Fem. Agent · 能作尊',
    formatZh: (z) => `能作${z}尊`,
    formatEn: (e) => `maker of ${e}`,
  },
  {
    suffix: 'kara',
    addBack: ['a', ''],
    grammar: 'Agent · 能作者',
    formatZh: (z) => `能作${z}者`,
    formatEn: (e) => `accomplisher of ${e}`,
  },
  {
    suffix: 'vatī',
    addBack: ['a', 'ā', ''],
    grammar: 'Poss. Fem. · 具足尊',
    formatZh: (z) => `具足${z}尊`,
    formatEn: (e) => `endowed with ${e}`,
  },
  {
    suffix: 'vati',
    addBack: ['a', 'ā', ''],
    grammar: 'Voc. Fem. · 具足尊',
    formatZh: (z) => `具足${z}尊`,
    formatEn: (e) => `O one endowed with ${e}`,
  },
  {
    suffix: 'iṇī',
    addBack: ['a', ''],
    grammar: 'Poss. Fem. · 具德佛母',
    formatZh: (z) => `具${z}佛母`,
    formatEn: (e) => `goddess possessing ${e}`,
  },
  {
    suffix: 'iṇi',
    addBack: ['a', ''],
    grammar: 'Voc. Fem. · 具德尊',
    formatZh: (z) => `具${z}尊`,
    formatEn: (e) => `O bearer of ${e}`,
  },
  {
    suffix: 'inī',
    addBack: ['a', ''],
    grammar: 'Poss. Fem. · 具德佛母',
    formatZh: (z) => `具${z}佛母`,
    formatEn: (e) => `possessing ${e}`,
  },
  {
    suffix: 'maya',
    addBack: ['a', ''],
    grammar: 'Adj. · 以…为体',
    formatZh: (z) => `${z}所成`,
    formatEn: (e) => `made of ${e}`,
  },
  {
    suffix: 'tva',
    addBack: ['a', ''],
    grammar: 'Abstr. Neut. · 体性名词',
    formatZh: (z) => `${z}性`,
    formatEn: (e) => `state of ${e}`,
  },
  {
    suffix: 'tama',
    addBack: ['a', ''],
    grammar: 'Superl. · 最胜级',
    formatZh: (z) => `最极${z}`,
    formatEn: (e) => `most ${e}`,
  },
  // Nominative / Accusative / Vocative Short Endings (checked last!)
  {
    suffix: 'āni',
    addBack: ['a', ''],
    grammar: 'Nom./Acc. Pl. Neut. · 复数中性',
    formatZh: (z) => `一切${z}`,
    formatEn: (e) => `${e} (plural)`,
  },
  {
    suffix: 'āṇi',
    addBack: ['a', ''],
    grammar: 'Nom./Acc. Pl. Neut. · 复数中性',
    formatZh: (z) => `一切${z}`,
    formatEn: (e) => `${e} (plural)`,
  },
  {
    suffix: 'ani',
    addBack: ['a'],
    grammar: 'Nom./Acc. Pl. Neut. (BHS) · 复数中性',
    formatZh: (z) => `一切${z}`,
    formatEn: (e) => `${e} (plural)`,
    minRootLen: 4,
  },
  {
    suffix: 'aṇi',
    addBack: ['a'],
    grammar: 'Nom./Acc. Pl. Neut. (BHS) · 复数中性',
    formatZh: (z) => `一切${z}`,
    formatEn: (e) => `${e} (plural)`,
    minRootLen: 4,
  },
  {
    suffix: 'avaḥ',
    addBack: ['u'],
    grammar: 'Nom./Voc. Pl. (-u stem) · -u 词干复数',
    formatZh: (z) => `诸${z}`,
    formatEn: (e) => `${e} (plural)`,
    minRootLen: 3,
  },
  {
    suffix: 'avaś',
    addBack: ['u'],
    grammar: 'Nom./Voc. Pl. (-u stem Sandhi) · -u 词干复数连音',
    formatZh: (z) => `诸${z}`,
    formatEn: (e) => `${e} (plural)`,
    minRootLen: 3,
  },
  {
    suffix: 'avas',
    addBack: ['u'],
    grammar: 'Nom./Voc. Pl. (-u stem Sandhi) · -u 词干复数连音',
    formatZh: (z) => `诸${z}`,
    formatEn: (e) => `${e} (plural)`,
    minRootLen: 3,
  },
  {
    suffix: 'avo',
    addBack: ['u'],
    grammar: 'Nom./Voc. Pl. (-u stem Sandhi) · -u 词干复数连音',
    formatZh: (z) => `诸${z}`,
    formatEn: (e) => `${e} (plural)`,
    minRootLen: 3,
  },
  {
    suffix: 'au',
    addBack: ['u', 'a', 'ā'],
    grammar: 'Dual / Loc. Sg. (-u stem) · 双数/处格',
    formatZh: (z) => z,
    formatEn: (e) => e,
    minRootLen: 3,
  },
  {
    suffix: 'aḥ',
    addBack: ['a', ''],
    grammar: 'Nom. Sg. · 主格单数',
    formatZh: (z) => z,
    formatEn: (e) => e,
  },
  {
    suffix: 'iḥ',
    addBack: ['i'],
    grammar: 'Nom. Sg. · 主格单数',
    formatZh: (z) => z,
    formatEn: (e) => e,
  },
  {
    suffix: 'uḥ',
    addBack: ['u'],
    grammar: 'Nom. Sg. · 主格单数',
    formatZh: (z) => z,
    formatEn: (e) => e,
  },
  {
    suffix: 'āḥ',
    addBack: ['a', 'ā', ''],
    grammar: 'Nom. Pl. · 主格复数',
    formatZh: (z) => `诸${z}`,
    formatEn: (e) => `${e} (plural)`,
  },
  {
    suffix: 'āṃś',
    addBack: ['a'],
    grammar: 'Acc. Pl. · 业格复数连音',
    formatZh: (z) => `诸${z}`,
    formatEn: (e) => `${e}`,
  },
  {
    suffix: 'āṃs',
    addBack: ['a'],
    grammar: 'Acc. Pl. · 业格复数连音',
    formatZh: (z) => `诸${z}`,
    formatEn: (e) => `${e}`,
  },
  {
    suffix: 'ān',
    addBack: ['a', 'at', 'an'],
    grammar: 'Acc. Pl. / Nom. Sg. · 业格复数/主格',
    formatZh: (z) => `${z}`,
    formatEn: (e) => `${e}`,
  },
  {
    suffix: 'ūn',
    addBack: ['u'],
    grammar: 'Acc. Pl. (-u stem) · 业格复数',
    formatZh: (z) => `诸${z}`,
    formatEn: (e) => `${e} (plural)`,
    minRootLen: 3,
  },
  {
    suffix: 'īn',
    addBack: ['i', 'ī', 'in'],
    grammar: 'Acc. Pl. (-i stem) · 业格复数',
    formatZh: (z) => `诸${z}`,
    formatEn: (e) => `${e} (plural)`,
    minRootLen: 3,
  },
  {
    suffix: 'ām',
    addBack: ['ā', 'a'],
    grammar: 'Acc. Sg. Fem. · 业格阴性',
    formatZh: (z) => z,
    formatEn: (e) => e,
  },
  {
    suffix: 'āṃ',
    addBack: ['ā', 'a'],
    grammar: 'Acc. Sg. Fem. · 业格阴性',
    formatZh: (z) => z,
    formatEn: (e) => e,
  },
  {
    suffix: 'īm',
    addBack: ['ī', 'i'],
    grammar: 'Acc. Sg. Fem. · 业格阴性',
    formatZh: (z) => z,
    formatEn: (e) => e,
  },
  {
    suffix: 'īṃ',
    addBack: ['ī', 'i'],
    grammar: 'Acc. Sg. Fem. · 业格阴性',
    formatZh: (z) => z,
    formatEn: (e) => e,
  },
  {
    suffix: 'am',
    addBack: ['a', ''],
    grammar: 'Acc./Nom. Sg. · 业格/主格单数',
    formatZh: (z) => z,
    formatEn: (e) => e,
  },
  {
    suffix: 'aṃ',
    addBack: ['a', ''],
    grammar: 'Acc./Nom. Sg. · 业格/主格单数',
    formatZh: (z) => z,
    formatEn: (e) => e,
  },
  {
    suffix: 'im',
    addBack: ['i'],
    grammar: 'Acc. Sg. · 业格单数',
    formatZh: (z) => z,
    formatEn: (e) => e,
  },
  {
    suffix: 'iṃ',
    addBack: ['i'],
    grammar: 'Acc. Sg. · 业格单数',
    formatZh: (z) => z,
    formatEn: (e) => e,
  },
  {
    suffix: 'um',
    addBack: ['u'],
    grammar: 'Acc. Sg. · 业格单数',
    formatZh: (z) => z,
    formatEn: (e) => e,
  },
  {
    suffix: 'uṃ',
    addBack: ['u'],
    grammar: 'Acc. Sg. · 业格单数',
    formatZh: (z) => z,
    formatEn: (e) => e,
  },
  {
    suffix: 'e',
    addBack: ['a', 'ā', 'ī'],
    grammar: 'Voc. Fem. / Loc. Sg. · 呼格佛母/处格',
    formatZh: (z) => (z.endsWith('尊') ? z : `${z}尊`),
    formatEn: (e) => `O ${e} / in ${e}`,
    minRootLen: 2,
  },
  {
    suffix: 'i',
    addBack: ['ī', 'in', 'a'],
    grammar: 'Voc. Fem. / Loc. · 呼格/处格',
    formatZh: (z) => (z.endsWith('尊') ? z : `${z}尊`),
    formatEn: (e) => `O ${e}`,
    minRootLen: 3,
  },
  {
    suffix: 'ā',
    addBack: ['a'],
    grammar: 'Nom. Sg. Fem. · 主格阴性',
    formatZh: (z) => z,
    formatEn: (e) => e,
    minRootLen: 3,
  },
  {
    suffix: 'ī',
    addBack: ['in'],
    grammar: 'Nom. Sg. Masc. · -in 词干主格',
    formatZh: (z) => z,
    formatEn: (e) => e,
    minRootLen: 3,
  },
  {
    suffix: 'ī',
    addBack: ['a'],
    grammar: 'Nom. Sg. Fem. · 阴性尊号',
    formatZh: (z) => (z.endsWith('母') ? z : `${z}佛母`),
    formatEn: (e) => `${e} (feminine)`,
    minRootLen: 3,
  },
  {
    suffix: 'o',
    addBack: ['a', 'as', 'u'],
    grammar: 'Nom. Sg. Masc. (Sandhi) · 主格单数连音',
    formatZh: (z) => z,
    formatEn: (e) => e,
    minRootLen: 3,
  },
];

// Bucket INFLECTION_RULES by trailing 1-2 chars while preserving 100% exact rule priority order.
// All 2+-char suffix rules precede the 5 trailing 1-char suffix rules in INFLECTION_RULES;
// verify at module init and fall back to priority-merged buckets if order ever changes.
const INFLECTION_RULES_BY_2CHAR = new Map<string, InflectionRule[]>();
const INFLECTION_RULES_BY_1CHAR = new Map<string, InflectionRule[]>();
let allSingleCharRulesAtEnd = true;
{
  let seenSingleChar = false;
  for (let i = 0; i < INFLECTION_RULES.length; i++) {
    const rule = INFLECTION_RULES[i];
    if (rule.suffix.length === 1) {
      seenSingleChar = true;
      let b1 = INFLECTION_RULES_BY_1CHAR.get(rule.suffix);
      if (!b1) {
        b1 = [];
        INFLECTION_RULES_BY_1CHAR.set(rule.suffix, b1);
      }
      b1.push(rule);
    } else {
      if (seenSingleChar) allSingleCharRulesAtEnd = false;
      const tail2 = rule.suffix.slice(-2);
      let b2 = INFLECTION_RULES_BY_2CHAR.get(tail2);
      if (!b2) {
        b2 = [];
        INFLECTION_RULES_BY_2CHAR.set(tail2, b2);
      }
      b2.push(rule);
    }
  }
}

function matchInflectionRuleBucketed(
  norm: string
): { rule: InflectionRule; hit: { key: string; tuple: LexiconTuple } } | null {
  const len = norm.length;
  if (len < 3) return null;

  if (!allSingleCharRulesAtEnd) {
    for (let i = 0; i < INFLECTION_RULES.length; i++) {
      const rule = INFLECTION_RULES[i];
      const minRoot = rule.minRootLen ?? 2;
      if (len - rule.suffix.length >= minRoot && norm.endsWith(rule.suffix)) {
        const rootPart = norm.slice(0, len - rule.suffix.length);
        for (let a = 0; a < rule.addBack.length; a++) {
          const hit = lookupStemVariants(rootPart + rule.addBack[a]);
          if (hit && (!rule.guard || rule.guard(norm, hit))) {
            return { rule, hit };
          }
        }
      }
    }
    return null;
  }

  const b2 = INFLECTION_RULES_BY_2CHAR.get(norm.slice(len - 2));
  if (b2) {
    for (let i = 0; i < b2.length; i++) {
      const rule = b2[i];
      const sLen = rule.suffix.length;
      const minRoot = rule.minRootLen ?? 2;
      if (len - sLen >= minRoot && norm.endsWith(rule.suffix)) {
        const rootPart = norm.slice(0, len - sLen);
        for (let a = 0; a < rule.addBack.length; a++) {
          const hit = lookupStemVariants(rootPart + rule.addBack[a]);
          if (hit && (!rule.guard || rule.guard(norm, hit))) {
            return { rule, hit };
          }
        }
      }
    }
  }

  const b1 = INFLECTION_RULES_BY_1CHAR.get(norm[len - 1]);
  if (b1) {
    for (let i = 0; i < b1.length; i++) {
      const rule = b1[i];
      const minRoot = rule.minRootLen ?? 2;
      if (len - 1 >= minRoot) {
        const rootPart = norm.slice(0, len - 1);
        for (let a = 0; a < rule.addBack.length; a++) {
          const hit = lookupStemVariants(rootPart + rule.addBack[a]);
          if (hit && (!rule.guard || rule.guard(norm, hit))) {
            return { rule, hit };
          }
        }
      }
    }
  }

  return null;
}

const INHERENT_CA_ENDING_WORDS = new Set([
  'marīca', 'piśāca', 'kaca', 'vāca', 'pañca', 'prāca', 'avāca', 'apāca', 'arvāca', 'sañca', 'muñca', 'siñca', 'kāca', 'pāca', 'vaca', 'yāca', 'roca', 'śoca',
]);

const ENCLITIC_CA_RULES = [
  ['caiva', '', '以及', 'and indeed'],
  ['śca', 'ḥ', '及', 'and'],
  ['ṣca', 'ḥ', '及', 'and'],
  ['sca', 'ḥ', '及', 'and'],
  ['ṃca', 'ṃ', '以及', 'and'],
  ['ca', '', '以及', 'and'],
] as const;

function applyPrivativeWrapper(
  restZh: string,
  restEn: string,
  prefixZh: '无' | '非',
  prefixEn: 'un-' | 'non-'
): { meaningZh: string; meaningEn: string } {
  // Keep grammatical case prepositions OUTSIDE the negation (`向诸非人` / `to all non-human`, never `无向诸那罗`!)
  const zhCase = restZh.match(/^(向诸|向|以诸|以|于诸|于|从|由)(.+)$/);
  const cleanZh = zhCase
    ? `${zhCase[1]}${prefixZh}${zhCase[2].replace(/尊$/, '')}`
    : `${prefixZh}${restZh.replace(/尊$/, '')}`;

  let cleanEn = '';
  if (restEn) {
    const enCase = restEn.match(/^(to\/for|to\/from|to all|to|of all|of|by\/through|with\/by|by\/with|among\/in|with|by|in|from)\s+(.+)$/i);
    cleanEn = enCase ? `${enCase[1]} ${prefixEn}${enCase[2]}` : `${prefixEn}${restEn}`;
  } else {
    cleanEn = prefixEn === 'un-' ? 'unobstructed / non-' : 'free from';
  }
  return { meaningZh: cleanZh, meaningEn: cleanEn };
}

function analyzeInflectedSingleStem(norm: string): SanskritWordAnalysis | null {
  // Handle enclitic -ca / -śca / -ṃca / -caiva attached via Sandhi (e.g., buddhaśca, śvetāca, vajrātuṇḍīṃca)
  if (norm.endsWith('a')) {
    for (let i = 0; i < ENCLITIC_CA_RULES.length; i++) {
      const [enc, restore, encZh, encEn] = ENCLITIC_CA_RULES[i];
      if (enc === 'ca' && (norm.length < 6 || INHERENT_CA_ENDING_WORDS.has(norm))) continue;
      if (norm.endsWith(enc) && norm.length > enc.length + 2) {
        const baseStr = norm.slice(0, -enc.length) + restore;
        const baseRes = analyzeSanskritWordInternal(baseStr, baseStr);
        if (baseRes.sourceLayer !== 'dhatu_mantra' && baseRes.sourceLayer !== 'bija_aksara') {
          return {
            surface: norm,
            normalized: norm,
            stem: baseRes.stem,
            grammar: `${baseRes.grammar} + ${enc === 'caiva' ? 'caiva' : 'ca'}`,
            meaningZh: `${baseRes.meaningZh}${encZh}`,
            meaningEn: `${baseRes.meaningEn} ${encEn}`,
            sourceLayer: 'inflected',
          };
        }
      }
    }
  }

  const matchedRule = matchInflectionRuleBucketed(norm);
  if (matchedRule) {
    const { rule, hit } = matchedRule;
    const [zh, en = '', pos = ''] = hit.tuple;
    return {
      surface: norm,
      normalized: norm,
      stem: hit.key,
      grammar: pos ? `${pos} · ${rule.grammar}` : rule.grammar,
      meaningZh: rule.formatZh(zh),
      meaningEn: en ? rule.formatEn(en) : '',
      sourceLayer: 'inflected',
    };
  }

  // Enclitic -o'ham / -o'haṃ (normalized via avagraha -> 'a' as ...oaham / ...oahaṃ, e.g. svabhāvaśuddho'ham)
  if (norm.length >= 8 && (norm.endsWith('oaham') || norm.endsWith('oahaṃ'))) {
    const baseStr = norm.slice(0, -4); // keeps trailing -o
    const baseRes = analyzeSanskritWordInternal(baseStr, baseStr);
    if (baseRes.sourceLayer !== 'dhatu_mantra' && baseRes.sourceLayer !== 'bija_aksara') {
      return {
        surface: norm,
        normalized: norm,
        stem: baseRes.stem,
        grammar: `${baseRes.grammar} + aham`,
        meaningZh: `我即${baseRes.meaningZh}`,
        meaningEn: `I am ${baseRes.meaningEn}`,
        sourceLayer: 'inflected',
      };
    }
  }

  // Enclitic quotative sandhi -īti (-i + iti, e.g. kariṣyāmīti, bhaviṣyatīti) and -eti/-ety (-a + iti, e.g. bhadantety)
  if (norm.length >= 7) {
    let itiBases: string[] | null = null;
    if (norm.endsWith('īti')) {
      const prefix = norm.slice(0, -3);
      itiBases = [`${prefix}i`, `${prefix}ī`];
    } else if (norm.endsWith('eti') || norm.endsWith('ety')) {
      const prefix = norm.slice(0, -3);
      itiBases = [`${prefix}a`, `${prefix}ā`];
    }
    if (itiBases) {
      for (const baseStr of itiBases) {
        const baseRes = analyzeSanskritWordInternal(baseStr, baseStr);
        if (baseRes.sourceLayer !== 'dhatu_mantra' && baseRes.sourceLayer !== 'bija_aksara') {
          return {
            surface: norm,
            normalized: norm,
            stem: baseRes.stem,
            grammar: `${baseRes.grammar} + iti`,
            meaningZh: `“${baseRes.meaningZh}”如是`,
            meaningEn: `"${baseRes.meaningEn}" (thus)`,
            sourceLayer: 'inflected',
          };
        }
      }
    }
  }

  // Privative prefix a- / an- + stem or inflected form (e.g., aparājite -> a + parājite, amanuṣebhyaḥ -> 向诸非人)
  if (norm.startsWith('an') && norm.length >= 6 && 'aāiīuūṛṝeo'.includes(norm[2])) {
    const restHit = analyzeInflectedSingleStemSimple(norm.slice(2));
    if (restHit) {
      const wrapped = applyPrivativeWrapper(restHit.meaningZh, restHit.meaningEn, '无', 'un-');
      return {
        surface: norm,
        normalized: norm,
        stem: `an-${restHit.stem}`,
        grammar: `Nañ-Tatpuruṣa · 否定复合词 (${restHit.grammar})`,
        meaningZh: wrapped.meaningZh,
        meaningEn: wrapped.meaningEn,
        sourceLayer: 'inflected',
      };
    }
  } else if (norm.startsWith('a') && norm.length >= 6 && !'aāiīuūṛṝeo'.includes(norm[1])) {
    const restHit = analyzeInflectedSingleStemSimple(norm.slice(1));
    if (
      restHit &&
      !norm.startsWith('ava') &&
      !norm.startsWith('anu') &&
      !norm.startsWith('abhi') &&
      !norm.startsWith('adhi') &&
      !norm.startsWith('asura')
    ) {
      const isBeing = /人|天|修罗|神/.test(restHit.meaningZh);
      const wrapped = applyPrivativeWrapper(restHit.meaningZh, restHit.meaningEn, isBeing ? '非' : '无', 'non-');
      return {
        surface: norm,
        normalized: norm,
        stem: `a-${restHit.stem}`,
        grammar: `Nañ-Tatpuruṣa · 否定复合词`,
        meaningZh: wrapped.meaningZh,
        meaningEn: wrapped.meaningEn,
        sourceLayer: 'inflected',
      };
    }
  }

  return null;
}

function analyzeInflectedSingleStemSimple(
  norm: string,
  precomputedDirect?: { key: string; tuple: LexiconTuple } | null
): { stem: string; grammar: string; meaningZh: string; meaningEn: string } | null {
  const direct = precomputedDirect !== undefined ? precomputedDirect : lookupStemVariants(norm);
  if (direct) {
    return {
      stem: direct.key,
      grammar: direct.tuple[2] || 'Stem · 词干',
      meaningZh: direct.tuple[0],
      meaningEn: direct.tuple[1] || '',
    };
  }
  const matchedRule = matchInflectionRuleBucketed(norm);
  if (matchedRule) {
    const { rule, hit } = matchedRule;
    return {
      stem: hit.key,
      grammar: rule.grammar,
      meaningZh: rule.formatZh(hit.tuple[0]),
      meaningEn: hit.tuple[1] ? rule.formatEn(hit.tuple[1]) : '',
    };
  }
  return null;
}

// ============================================================================
// Layer 3: Dynamic-Programming Samāsa & Sandhi Compound Decomposer
// ============================================================================

const ALLOWED_SHORT_PREFIX_STEMS = new Set([
  'su', 'vi', 'ni', 'sa', 'ku', 'om', 'oṃ', 'na', 'mā', 'go', 'bhū', 'kha', 'khā', 'dhī', 'śrī', 'hrī',
  'so', 'te', 'ko', 'yo', 'no', 'me', 'tu', 'ca', 'vā', 'hi',
]);

// Noisy short stems, bare verbal roots, and Cappeller homographs that must NEVER serve as compound pieces
const COMPOUND_BANNED_INTERNAL_STEMS = new Set([
  'aka', 'iya', 'ibhya', 'vika', 'reva', 'śrāva', 'maha', 'dāra', 'sala', 'īti', 'ala',
  'pad', 'kam', 'arh', 'vata', 'taṭ', 'vidh', 'rap', 'lam', 'tṛp', 'ura', 'svap', 'parava',
  'īra', 'anā', 'aga', 'amina', 'raja', 'sahas', 'raṇa', 'vid', 'yaka', 'dva', 'iḍa',
  'bhyas', 'āya', 'can', 'kal', 'cur', 'man', 'grah', 'bhañj', 'tāṃ', 'avi', 'bha', 'gha',
  'ina', 'asu', 'oḍa', 'proti', 'pratha', 'ruma', 'sarpi', 'kela', 'tva', 'pāṇa', 'cha',
  'styā', 'atas', 'rudh', 'irā',
]);

// Canonical Sanskrit upasarga / Bahuvrīhi prefixes inside compounds (so `saśrāvaka` -> `具声闻`, `suyodhana` -> `善妙作战`)
const COMPOUND_PREFIX_GLOSSES: Record<string, [string, string]> = {
  sa: ['具', 'with'],
  su: ['善妙', 'auspicious'],
  vi: ['极', 'thoroughly'],
  pra: ['胜', 'supreme'],
  ni: ['深', 'deeply'],
  ku: ['恶', 'ill'],
  dur: ['恶', 'ill'],
  'duḥ': ['恶', 'ill'],
  'duṣ': ['恶', 'ill'],
};

interface CompoundPiece {
  stem: string;
  meaningZh: string;
  meaningEn: string;
  grammar?: string;
  penalty?: number;
}

/**
 * Splits a string ONLY at separator characters outside balanced `（...）` and `(...)`
 * parentheses, returning the first top-level segment. Prevents slicing mid-parenthesis
 * on glosses like `六（六度/六神通）` -> `六（六度`.
 */
function firstTopLevelSegment(raw: string, sepChars: string): string {
  let depth = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '（' || ch === '(') {
      depth++;
    } else if (ch === '）' || ch === ')') {
      if (depth > 0) depth--;
    } else if (depth === 0 && sepChars.includes(ch)) {
      return raw.slice(0, i).trim();
    }
  }
  return raw.trim();
}

function balanceParensZh(s: string): string {
  let out = s.trim();
  if (!out) return out;
  const openCn = (out.match(/（/g) || []).length;
  const closeCn = (out.match(/）/g) || []).length;
  if (openCn > closeCn) {
    const idx = out.lastIndexOf('（');
    if (idx !== -1 && !out.slice(idx).includes('）')) {
      out = out.slice(0, idx).replace(/[、，/；·\s]+$/, '').trim();
    }
  } else if (closeCn > openCn) {
    let excess = closeCn - openCn;
    while (excess-- > 0) out = out.replace('）', '');
  }
  const openEn = (out.match(/\(/g) || []).length;
  const closeEn = (out.match(/\)/g) || []).length;
  if (openEn > closeEn) {
    const idx = out.lastIndexOf('(');
    if (idx !== -1 && !out.slice(idx).includes(')')) {
      out = out.slice(0, idx).replace(/[、，/；·\s]+$/, '').trim();
    }
  } else if (closeEn > openEn) {
    let excess = closeEn - openEn;
    while (excess-- > 0) out = out.replace(')', '');
  }
  return out;
}

function headGlossZh(rawZh: string): string {
  const stripped = rawZh.replace(/（[^（）]*）|\([^()]*\)/g, '').replace(/（[^（）]*）|\([^()]*\)/g, '').trim();
  const first = firstTopLevelSegment(stripped, '、，/；·');
  return balanceParensZh(first || firstTopLevelSegment(rawZh, '/'));
}

function headGlossEn(rawEn: string): string {
  if (!rawEn) return '';
  const stripped = rawEn.replace(/\([^()]*\)/g, '').trim();
  // Preserve leading prepositional slash-templates (e.g. `to/for king, sovereign`, `by/with sin, evil`)
  // so final inflected compound heads are never truncated down to just `"to"` or `"by"`.
  const prepPrefix = stripped.match(/^(to\/for|to\/from|by\/through|with\/by|by\/with|among\/in)\s+(.+)$/i);
  if (prepPrefix) {
    const headRest = firstTopLevelSegment(prepPrefix[2], ',;/');
    return headRest ? `${prepPrefix[1]} ${headRest}` : prepPrefix[1];
  }
  return firstTopLevelSegment(stripped, ',;/');
}

function isBannedCompoundStem(key: string, tuple: LexiconTuple): boolean {
  if (COMPOUND_BANNED_INTERNAL_STEMS.has(key)) return true;
  const pos = tuple[2] || '';
  if (key.length <= 4 && /\b(?:VERB|Root)\b/i.test(pos)) return true;
  return false;
}

// Lazy integer-keyed 2-char & 4-char prefix max-length tables + consonant-stem fallback map.
// Built on first `decomposeSanskritCompound` call (~6ms) and rebuilt only if `hydrateExtendedSanskritLexicon` adds stems.
const prefix2MaxLen = new Map<number, number>();
const prefix4MaxLen = new Map<string, number>();
const consonantStemFallbackMap = new Map<string, { key: string; tuple: LexiconTuple }>();
const CLASS_NASAL_CODES = [0x1e45, 0x00f1, 0x1e47, 110, 109] as const; // ṅ, ñ, ṇ, n, m

function isClassNasalCode(c: number): boolean {
  return c === 0x1e45 || c === 0x00f1 || c === 0x1e47 || c === 110 || c === 109;
}

function recordMaxInt(code: number, val: number): void {
  const prev = prefix2MaxLen.get(code);
  if (prev === undefined || val > prev) {
    prefix2MaxLen.set(code, val);
  }
}

function recordStemPrefixes(k: string): void {
  const kLen = k.length;
  if (kLen < 2) return;
  // +1 covers `cch` (`rawLeft.slice(0, -1)`), +2 covers `ttv -> tv` simplification in `lookupStemVariants`
  const maxRawLen = Math.min(20, kLen + 1 + (k.indexOf('tv') !== -1 ? 2 : 0));

  const c0 = k.charCodeAt(0);
  const c1 = k.charCodeAt(1);
  recordMaxInt((c0 << 16) | c1, maxRawLen);

  if (c1 === 0x1e43 /* 'ṃ' */) {
    const hi = c0 << 16;
    for (let j = 0; j < 5; j++) recordMaxInt(hi | CLASS_NASAL_CODES[j], maxRawLen);
  } else if (isClassNasalCode(c1)) {
    recordMaxInt((c0 << 16) | 0x1e43, maxRawLen);
  }
  if (c0 === 0x1e43 /* 'ṃ' */) {
    for (let j = 0; j < 5; j++) recordMaxInt((CLASS_NASAL_CODES[j] << 16) | c1, maxRawLen);
  } else if (isClassNasalCode(c0)) {
    recordMaxInt((0x1e43 << 16) | c1, maxRawLen);
  }
  if (c0 === 116 /* 't' */ && c1 === 118 /* 'v' */) {
    recordMaxInt((116 << 16) | 116, maxRawLen); // 'tt'
  } else if (kLen >= 3 && c0 === 116 && c1 === 116 && k.charCodeAt(2) === 118) {
    recordMaxInt((116 << 16) | 118, maxRawLen); // 'tv'
  }

  if (kLen >= 4) {
    const p4 = k.slice(0, 4);
    const prev4 = prefix4MaxLen.get(p4);
    if (prev4 === undefined || maxRawLen > prev4) {
      prefix4MaxLen.set(p4, maxRawLen);
    }
  }
}

function ensureLexiconPrefixIndex(): void {
  if (!lexiconPrefixIndexDirty) return;
  lexiconPrefixIndexDirty = false;
  prefix2MaxLen.clear();
  prefix4MaxLen.clear();
  consonantStemFallbackMap.clear();

  // Record stems + precompute consonant-stem (+as/+at/+an) fallback map in priority order as > at > an
  const atCandidates: Array<{ base: string; key: string; tuple: LexiconTuple }> = [];
  const anCandidates: Array<{ base: string; key: string; tuple: LexiconTuple }> = [];

  unifiedLexiconMap.forEach((tuple, k) => {
    const kLen = k.length;
    if (kLen < 2) return;
    recordStemPrefixes(k);
    if (kLen >= 6 && k.charCodeAt(kLen - 2) === 97 /* 'a' */) {
      const last = k.charCodeAt(kLen - 1);
      if (last === 115 /* 's' */ || last === 116 /* 't' */ || last === 110 /* 'n' */) {
        // kLen >= 6 so isBannedCompoundStem simplifies to COMPOUND_BANNED_INTERNAL_STEMS.has(k)
        if (!COMPOUND_BANNED_INTERNAL_STEMS.has(k)) {
          const base = k.slice(0, kLen - 2);
          if (last === 115) {
            consonantStemFallbackMap.set(base, { key: k, tuple });
          } else if (last === 116) {
            atCandidates.push({ base, key: k, tuple });
          } else {
            anCandidates.push({ base, key: k, tuple });
          }
        }
      }
    }
  });
  for (let i = 0; i < atCandidates.length; i++) {
    const item = atCandidates[i];
    if (!consonantStemFallbackMap.has(item.base)) {
      consonantStemFallbackMap.set(item.base, { key: item.key, tuple: item.tuple });
    }
  }
  for (let i = 0; i < anCandidates.length; i++) {
    const item = anCandidates[i];
    if (!consonantStemFallbackMap.has(item.base)) {
      consonantStemFallbackMap.set(item.base, { key: item.key, tuple: item.tuple });
    }
  }
  for (const k of Object.keys(COMPOUND_PREFIX_GLOSSES)) {
    recordStemPrefixes(k);
  }
}

const PREFIX4_UNSAFE_RE = /[ṃ]|[ṅñṇnm][kgcjṭḍtdpb]|tv|tt/;

const VPREFIX_STR = ['', 'a', 'ā', 'i', 'ī', 'u', 'ū'] as const;
// VPrefix IDs: 0='', 1='a', 2='ā', 3='i', 4='ī', 5='u', 6='ū'
const POW_215 = new Float64Array(70);
const POW_210 = new Float64Array(70);
const POW_208 = new Float64Array(70);
const POW_206 = new Float64Array(70);
const POW_205 = new Float64Array(70);
for (let i = 0; i < 70; i++) {
  POW_215[i] = Math.pow(i, 2.15);
  POW_210[i] = Math.pow(i, 2.1);
  POW_208[i] = Math.pow(i, 2.08);
  POW_206[i] = Math.pow(i, 2.06);
  POW_205[i] = Math.pow(i, 2.05);
}

function matchFinalSegment(seg: string, variantMask = 7): CompoundPiece | null {
  if (seg.length < 2) return null;
  if (COMPOUND_BANNED_INTERNAL_STEMS.has(seg)) return null;
  if (seg.length === 2 && !ALLOWED_SHORT_PREFIX_STEMS.has(seg)) {
    const exact2 = unifiedLexiconMap.get(seg);
    if (!exact2 || !SUPPLEMENTAL_DHARANI_LEXICON[seg]) return null;
  }
  const direct = lookupStemVariants(seg, true, true, variantMask);
  if (
    direct &&
    !isBannedCompoundStem(direct.key, direct.tuple) &&
    (seg.length > 3 || direct.tuple[2] || SUPPLEMENTAL_DHARANI_LEXICON[seg])
  ) {
    return {
      stem: direct.key,
      meaningZh: headGlossZh(direct.tuple[0]),
      meaningEn: headGlossEn(direct.tuple[1] || ''),
      grammar: direct.tuple[2] || 'Samāsa · 复合词末支',
    };
  }
  const infl = analyzeInflectedSingleStemSimple(seg, direct);
  if (infl && !COMPOUND_BANNED_INTERNAL_STEMS.has(infl.stem)) {
    return {
      stem: infl.stem,
      meaningZh: headGlossZh(infl.meaningZh),
      meaningEn: headGlossEn(infl.meaningEn),
      grammar: infl.grammar,
    };
  }
  if (direct && !isBannedCompoundStem(direct.key, direct.tuple)) {
    return {
      stem: direct.key,
      meaningZh: headGlossZh(direct.tuple[0]),
      meaningEn: headGlossEn(direct.tuple[1] || ''),
      grammar: direct.tuple[2] || 'Samāsa · 复合词末支',
    };
  }
  return null;
}

function isVowelEndingCode(c: number): boolean {
  return (
    c === 97 /* a */ ||
    c === 0x0101 /* ā */ ||
    c === 105 /* i */ ||
    c === 0x012b /* ī */ ||
    c === 117 /* u */ ||
    c === 0x016b /* ū */ ||
    c === 0x1e5b /* ṛ */ ||
    c === 0x1e5d /* ṝ */ ||
    c === 101 /* e */ ||
    c === 111 /* o */
  );
}

function matchInternalStem(
  seg: string,
  isInitial = false,
  variantMask = 7
): CompoundPiece | null {
  const segLen = seg.length;
  if (segLen < 2) return null;
  if (COMPOUND_BANNED_INTERNAL_STEMS.has(seg)) return null;
  if (isInitial && COMPOUND_PREFIX_GLOSSES[seg]) {
    const [pZh, pEn] = COMPOUND_PREFIX_GLOSSES[seg];
    return { stem: seg, meaningZh: pZh, meaningEn: pEn };
  }
  if (segLen === 2 && !ALLOWED_SHORT_PREFIX_STEMS.has(seg)) return null;
  // Direct lookup first: disallow trailing-r stripping AND disallow blind `-o -> -a` (which drops `u-` in `vajrodāra`!)
  const directHit = lookupStemVariants(seg, false, false, variantMask);
  if (directHit && !isBannedCompoundStem(directHit.key, directHit.tuple)) {
    return {
      stem: directHit.key,
      meaningZh: headGlossZh(directHit.tuple[0]),
      meaningEn: headGlossEn(directHit.tuple[1] || ''),
    };
  }
  // Penalized consonant-stem fallback (`+as/+at/+an`) so `para-vidyā` never becomes `paras + avidyā`
  if (segLen >= 4 && !isVowelEndingCode(seg.charCodeAt(segLen - 1))) {
    const fastConsHit = consonantStemFallbackMap.get(seg);
    if (fastConsHit) {
      return {
        stem: fastConsHit.key,
        meaningZh: headGlossZh(fastConsHit.tuple[0]),
        meaningEn: headGlossEn(fastConsHit.tuple[1] || ''),
        penalty: 4.5,
      };
    }
    if (
      variantMask !== 0 &&
      (((variantMask & 1) !== 0 && seg.indexOf('ṃ') !== -1) ||
        ((variantMask & 4) !== 0 && seg.indexOf('tv') !== -1) ||
        ((variantMask & 2) !== 0 && COLLAPSE_HOMORGANIC_RE.test(seg)))
    ) {
      for (const suf of ['as', 'at', 'an'] as const) {
        const hit = lookupStemVariants(seg + suf, false, false, variantMask);
        if (hit && !isBannedCompoundStem(hit.key, hit.tuple)) {
          return {
            stem: hit.key,
            meaningZh: headGlossZh(hit.tuple[0]),
            meaningEn: headGlossEn(hit.tuple[1] || ''),
            penalty: 4.5,
          };
        }
      }
    }
  }
  return null;
}

/**
 * Decomposes multi-stem Sanskrit compounds (Tatpuruṣa, Karmadhāraya, Bahuvrīhi, Dvandva)
 * with Sandhi vowel coalescence & visarga/consonant restoration (`ā -> a+a/ā`, `e -> a+i`, `o -> a+u / as+...`).
 */
export function decomposeSanskritCompound(norm: string): SanskritWordAnalysis | null {
  const n = norm.length;
  if (n < 5 || n > 68) return null;

  ensureLexiconPrefixIndex();

  const variantMask =
    (norm.indexOf('ṃ') !== -1 ? 1 : 0) |
    (COLLAPSE_HOMORGANIC_RE.test(norm) ? 2 : 0) |
    (norm.indexOf('tv') !== -1 ? 4 : 0);

  type SolveResult = { score: number; pieces: CompoundPiece[] } | null;
  const memo = new Array<SolveResult | undefined>((n + 1) * 8);

  function solve(idx: number, vPrefixId: number, depth: number): SolveResult {
    if (depth > 9) return null;
    const stateIdx = (idx << 3) | vPrefixId;
    const cached = memo[stateIdx];
    if (cached !== undefined) return cached;

    const vPrefix = VPREFIX_STR[vPrefixId];
    const effective = vPrefixId === 0 ? norm.slice(idx) : vPrefix + norm.slice(idx);
    const effLen = effective.length;
    if (effLen === 0) {
      const empty: SolveResult = { score: 0, pieces: [] };
      memo[stateIdx] = empty;
      return empty;
    }

    // O(1) integer-keyed 2-char prefix pruning: if no lexicon stem/variant starts with effective[0..2), prune immediately!
    const p2Max =
      effLen >= 2
        ? (prefix2MaxLen.get((effective.charCodeAt(0) << 16) | effective.charCodeAt(1)) ?? 0)
        : 0;
    if (p2Max === 0) {
      memo[stateIdx] = null;
      return null;
    }

    let best: SolveResult = null;
    const realRemainingLen = n - idx;

    // Option A: Entire remaining substring is the final (possibly inflected) member of the compound
    if (depth >= 1) {
      const fin = matchFinalSegment(effective, variantMask);
      if (fin) {
        best = { score: POW_215[realRemainingLen] + 4, pieces: [fin] };
      }
    }

    // Option B: Split at length L within `effective`
    let maxL = Math.min(20, effLen - 2, p2Max);
    if (maxL >= 5 && effLen >= 5) {
      const head5 = effective.slice(0, 5);
      if (!PREFIX4_UNSAFE_RE.test(head5)) {
        const p4Max = prefix4MaxLen.get(head5.slice(0, 4)) ?? 0;
        const clamped = p4Max < 4 ? 4 : p4Max;
        if (clamped < maxL) maxL = clamped;
      }
    }

    const isInitial = idx === 0 && vPrefixId === 0;
    const vPrefixLen = vPrefix.length;

    const considerEdge = (
      nextIdx: number,
      nextVPrefixId: number,
      piece: CompoundPiece,
      edgeScore: number
    ) => {
      const tail = solve(nextIdx, nextVPrefixId, depth + 1);
      if (tail) {
        const total = edgeScore + tail.score - 2.5;
        if (!best || total > best.score) {
          best = { score: total, pieces: [piece, ...tail.pieces] };
        }
      }
    };

    for (let len = maxL; len >= 2; len--) {
      const consumedInNorm = idx + len - vPrefixLen;
      if (consumedInNorm <= idx || consumedInNorm >= n) continue;
      const realSpan = consumedInNorm - idx;
      const rawLeft = effective.slice(0, len);

      // 1. Direct boundary without vowel coalescence
      const directLeft = matchInternalStem(rawLeft, isInitial, variantMask);
      if (directLeft) {
        considerEdge(
          consumedInNorm,
          0,
          directLeft,
          POW_210[realSpan] + 1.5 - (directLeft.penalty || 0)
        );
      }

      // 2. Vowel & Visarga Sandhi splits at the end of `rawLeft`
      if (len >= 3) {
        const lastCode = rawLeft.charCodeAt(len - 1);
        if (lastCode === 0x0101 /* 'ā' */) {
          const stemBase = rawLeft.slice(0, -1);
          const pLeft =
            matchInternalStem(stemBase + 'a', isInitial, variantMask) ||
            matchInternalStem(stemBase + 'ā', isInitial, variantMask);
          if (pLeft) {
            const sc = POW_208[realSpan] - (pLeft.penalty || 0);
            considerEdge(consumedInNorm, 2 /* 'ā' */, pLeft, sc);
            considerEdge(consumedInNorm, 1 /* 'a' */, pLeft, sc);
          }
        } else if (lastCode === 101 /* 'e' */) {
          const stemBase = rawLeft.slice(0, -1);
          const pLeft =
            matchInternalStem(stemBase + 'a', isInitial, variantMask) ||
            matchInternalStem(stemBase + 'ā', isInitial, variantMask);
          if (pLeft) {
            const sc = POW_208[realSpan] - (pLeft.penalty || 0);
            considerEdge(consumedInNorm, 4 /* 'ī' */, pLeft, sc);
            considerEdge(consumedInNorm, 3 /* 'i' */, pLeft, sc);
          }
        } else if (lastCode === 111 /* 'o' */) {
          const stemBase = rawLeft.slice(0, -1);
          const pAs =
            matchInternalStem(stemBase + 'as', isInitial, variantMask) ||
            matchInternalStem(stemBase + 'aḥ', isInitial, variantMask);
          if (pAs) {
            considerEdge(
              consumedInNorm,
              0,
              pAs,
              POW_210[realSpan] + 1.0 - (pAs.penalty || 0)
            );
          }
          const pLeft =
            matchInternalStem(stemBase + 'a', isInitial, variantMask) ||
            matchInternalStem(stemBase + 'ā', isInitial, variantMask);
          if (pLeft) {
            const sc = POW_206[realSpan] - (pLeft.penalty || 0);
            considerEdge(consumedInNorm, 5 /* 'u' */, pLeft, sc);
            considerEdge(consumedInNorm, 6 /* 'ū' */, pLeft, sc);
          }
        } else if (lastCode === 0x012b /* 'ī' */) {
          const stemBase = rawLeft.slice(0, -1);
          const pLeft =
            matchInternalStem(stemBase + 'i', isInitial, variantMask) ||
            matchInternalStem(stemBase + 'ī', isInitial, variantMask);
          if (pLeft) {
            considerEdge(
              consumedInNorm,
              3 /* 'i' */,
              pLeft,
              POW_205[realSpan] - (pLeft.penalty || 0)
            );
          }
        } else if (lastCode === 0x016b /* 'ū' */) {
          const stemBase = rawLeft.slice(0, -1);
          const pLeft =
            matchInternalStem(stemBase + 'u', isInitial, variantMask) ||
            matchInternalStem(stemBase + 'ū', isInitial, variantMask);
          if (pLeft) {
            considerEdge(
              consumedInNorm,
              5 /* 'u' */,
              pLeft,
              POW_205[realSpan] - (pLeft.penalty || 0)
            );
          }
        }
      }

      // 3. Consonant Sandhi: `cch` -> left + `ch` (e.g., vidyācchedanī -> vidyā + chedanī)
      if (
        rawLeft.charCodeAt(len - 1) === 99 /* 'c' */ &&
        consumedInNorm + 1 < n &&
        norm.charCodeAt(consumedInNorm) === 99 /* 'c' */ &&
        norm.charCodeAt(consumedInNorm + 1) === 104 /* 'h' */
      ) {
        const pLeft = matchInternalStem(rawLeft.slice(0, -1), isInitial, variantMask);
        if (pLeft) {
          considerEdge(
            consumedInNorm,
            0,
            pLeft,
            POW_208[realSpan] - (pLeft.penalty || 0)
          );
        }
      }
    }

    memo[stateIdx] = best;
    return best;
  }

  const res = solve(0, 0, 0);
  if (!res || res.pieces.length < 2) return null;
  // Reject over-fragmented low-confidence splits dominated by tiny 2-3 char chunks
  if (res.pieces.length >= 4 && norm.length / res.pieces.length < 3.6) return null;

  const stems = res.pieces.map((p) => p.stem);
  const zhParts = res.pieces.map((p) => p.meaningZh);
  const enParts = res.pieces.map((p) => p.meaningEn).filter(Boolean);
  const lastGrammar = res.pieces[res.pieces.length - 1].grammar || 'Samāsa · 复合词';

  // Join compound parts cleanly; if last piece has prefix wrapper (`向诸X` or `能净治X尊`), wrap the whole compound naturally!
  let joinedZh = '';
  const lastZh = zhParts[zhParts.length - 1];
  const initZh = zhParts.slice(0, -1).join(zhParts.length > 3 ? '·' : '');
  const agentMatch = lastZh.match(/^(能(?:净治|灭除|遮止|摧伏|解脱|作|生)|执持|具足|向诸|向|以诸|以|于诸)(.+)$/);
  if (agentMatch) {
    const [, rolePrefix, tailCore] = agentMatch;
    if (rolePrefix.startsWith('向') || rolePrefix.startsWith('以') || rolePrefix.startsWith('于')) {
      const cleanPrefix =
        rolePrefix.endsWith('诸') && /^(?:一切|诸)/.test(initZh)
          ? rolePrefix.slice(0, -1)
          : rolePrefix;
      joinedZh = `${cleanPrefix}${initZh}${zhParts.length > 3 ? '·' : ''}${tailCore}`;
    } else {
      joinedZh = `${rolePrefix}${initZh}${tailCore}`;
    }
  } else {
    joinedZh = zhParts.length <= 2 ? zhParts.join('') : zhParts.join('·');
  }
  joinedZh = balanceParensZh(joinedZh);

  // Join English compound parts cleanly without raw '+' joiners, lifting trailing preposition to front
  let joinedEn = '';
  if (enParts.length > 0) {
    const lastEn = enParts[enParts.length - 1];
    const initEn = enParts.slice(0, -1);
    const prepMatch = lastEn.match(/^(to\/for|to\/from|to all|to|of all|of|with\/by|with|in|from)\s+(.+)$/i);
    if (prepMatch && initEn.length > 0) {
      let [, prep, tailEn] = prepMatch;
      if (/^(?:to|of)\s+all$/i.test(prep) && /^all\b/i.test(initEn[0])) {
        prep = prep.replace(/\s+all$/i, '');
      }
      joinedEn = `${prep} ${[...initEn, tailEn].join(' ')}`;
    } else {
      joinedEn = enParts.join(', ');
    }
    joinedEn = joinedEn.replace(/\b(of|to)\s+all\s+all\b/gi, '$1 all').replace(/\s+/g, ' ').trim();
  }

  return {
    surface: norm,
    normalized: norm,
    stem: stems.join('-'),
    grammar: lastGrammar.includes('Samāsa') ? lastGrammar : `Samāsa · 复合词 (${lastGrammar})`,
    meaningZh: joinedZh,
    meaningEn: joinedEn,
    sourceLayer: 'compound',
    components: stems,
  };
}

// ============================================================================
// Layer 4: 50 Siddhaṃ Akṣara-Mukha & Sub-Root Mantra-Pada Decipherer
// ============================================================================

function decipherBijaOrMantraPada(surface: string, norm: string): SanskritWordAnalysis {
  const phonemes = tokenizeWordPhonemes(norm);
  const hasBindu = phonemes.some((p) => p.type === 'M' && (p.val === 'ṃ' || p.val === 'm\u0310'));
  const hasVisarga = phonemes.some((p) => p.type === 'M' && p.val === 'ḥ');
  const vowels = phonemes.filter((p) => p.type === 'V').map((p) => p.val);
  const consonants = phonemes.filter((p) => p.type === 'C').map((p) => p.val);

  // Case A: Single-syllable Siddhaṃ Bīja / Akṣara-mukha Gate (<= 1 vowel)
  if (vowels.length <= 1) {
    const v = vowels[0] || 'a';
    const vInfo = AKSARA_VOWEL_NUANCE[v] || AKSARA_VOWEL_NUANCE.a;
    const clusterKey = consonants.join('');
    // In Siddhaṃ Akṣara-mukha analysis, recognized conjunct gates (`kṣ`, `jñ`) take precedence,
    // followed by the primary root consonant (`consonants[0]`, mūlākṣara) so `stem` and `leadCons` always agree.
    const leadKey = AKSARA_MUKHA_CONSONANTS[clusterKey]
      ? clusterKey
      : consonants.find((c) => Boolean(AKSARA_MUKHA_CONSONANTS[c])) || '';
    const leadCons = leadKey ? AKSARA_MUKHA_CONSONANTS[leadKey] : undefined;

    const modZh = hasBindu
      ? '·大空菩提点摄持'
      : hasVisarga
      ? '·涅槃除障点证入'
      : '';
    const modEn = hasBindu
      ? ' sealed with bodhicitta bindu'
      : hasVisarga
      ? ' with nirvāṇic visarga release'
      : '';

    if (!leadCons) {
      return {
        surface,
        normalized: norm,
        stem: norm,
        grammar: 'Akṣara-mukha · 悉昙母韵字门',
        meaningZh: `悉昙「${norm}」韵字门：${vInfo.zh}${modZh}`,
        meaningEn: `Siddhaṃ vowel-gate '${norm}': ${vInfo.en}${modEn}`,
        sourceLayer: 'bija_aksara',
      };
    }

    return {
      surface,
      normalized: norm,
      stem: `${leadKey}a`,
      grammar: hasBindu || hasVisarga ? 'Bīja-mantra · 悉昙种子字' : `Akṣara-mukha · ${leadCons.gateZh}`,
      meaningZh: `${leadCons.gateZh}（${leadCons.dharmaZh}·${vInfo.zh}${modZh}）`,
      meaningEn: `${leadCons.dharmaEn} — ${vInfo.en}${modEn}`,
      sourceLayer: 'bija_aksara',
    };
  }

  // Case B: Multi-syllable Mantra-Pada — extract embedded Dhātu roots (only at onset boundaries with >=45% coverage!) + Akṣara-mukha synthesis
  const matchedRootsZh: string[] = [];
  const matchedRootsEn: string[] = [];
  const matchedStems: string[] = [];
  let matchedChars = 0;

  let cursor = 0;
  while (cursor < norm.length && matchedRootsZh.length < 3) {
    let found = false;
    const prevCh = cursor > 0 ? norm[cursor - 1] : '';
    const atOnsetBoundary = cursor === 0 || 'aāiīuūṛṝḷḹeoṃḥ'.includes(prevCh);
    if (atOnsetBoundary) {
      for (const [dhatu, dzh, den] of SANSKRIT_DHATU_MORPHEMES) {
        if (norm.startsWith(dhatu, cursor)) {
          if (!matchedRootsZh.includes(dzh)) {
            matchedRootsZh.push(dzh);
            matchedRootsEn.push(den);
            matchedStems.push(`√${dhatu}`);
          }
          matchedChars += dhatu.length;
          cursor += dhatu.length;
          found = true;
          break;
        }
      }
    }
    if (!found) cursor++;
  }

  const gatePiecesZh: string[] = [];
  const gatePiecesEn: string[] = [];
  const seenCons = new Set<string>();
  for (const c of consonants) {
    if (seenCons.has(c)) continue;
    seenCons.add(c);
    const gate = AKSARA_MUKHA_CONSONANTS[c];
    if (gate) {
      gatePiecesZh.push(gate.dharmaZh.replace(/（[^）]*）/g, ''));
      gatePiecesEn.push(gate.dharmaEn.replace(/\s*\([^)]*\)/g, ''));
      if (gatePiecesZh.length >= 3) break;
    }
  }

  let endingRoleZh = '';
  let endingRoleEn = '';
  let grammarTag = 'Mantra-pada · 陀罗尼字门合释';
  if (/(?:āya|aye)$/.test(norm)) {
    endingRoleZh = '（归敬施与）';
    endingRoleEn = ' (reverent offering)';
    grammarTag = 'Mantra Dat. · 真言为格句';
  } else if (/(?:ena|eṇa)$/.test(norm)) {
    endingRoleZh = '（威神力用）';
    endingRoleEn = ' (by spiritual power)';
    grammarTag = 'Mantra Inst. · 真言具格句';
  } else if (/(?:e|i)$/.test(norm) && !/(?:mi|nti|ṃti|ati|iti)$/.test(norm)) {
    endingRoleZh = '（呼请加持）';
    endingRoleEn = ' (vocative invocation)';
    grammarTag = 'Mantra Voc. · 真言呼请句';
  } else if (/(?:u|tu|hi)$/.test(norm)) {
    endingRoleZh = '（警策成就）';
    endingRoleEn = ' (imperative seal)';
    grammarTag = 'Mantra Impv. · 真言警策句';
  }

  if (matchedRootsZh.length > 0 && matchedChars >= Math.ceil(norm.length * 0.45)) {
    const combinedZh = `${matchedRootsZh.join('·')}${endingRoleZh}`;
    const combinedEn = matchedRootsEn.join(', ') + endingRoleEn;
    return {
      surface,
      normalized: norm,
      stem: matchedStems.join('+'),
      grammar: grammarTag,
      meaningZh: combinedZh,
      meaningEn: combinedEn,
      sourceLayer: 'dhatu_mantra',
    };
  }

  const fallbackZh =
    gatePiecesZh.length > 0
      ? `${gatePiecesZh.slice(0, 2).join('·')}${endingRoleZh}`
      : `${AKSARA_VOWEL_NUANCE[vowels[0] || 'a']?.zh || '本不生清净法界'}${endingRoleZh}`;
  const fallbackEn =
    gatePiecesEn.length > 0
      ? `${gatePiecesEn.slice(0, 2).join(' & ')}${endingRoleEn}`
      : `primordial Dharma-gate resonance${endingRoleEn}`;

  return {
    surface,
    normalized: norm,
    stem: consonants.length > 0 ? consonants.slice(0, 3).map((c) => `${c}a`).join('-') : norm,
    grammar: grammarTag,
    meaningZh: fallbackZh,
    meaningEn: fallbackEn,
    sourceLayer: 'dhatu_mantra',
  };
}

// ============================================================================
// Layer 5.5: Siddhaṃ / BHS Orthographic & Folded Variant Resolution
// ============================================================================

const bhsFoldedStemMap = new Map<
  string,
  { key: string; tuple: LexiconTuple; curated: boolean } | null
>();

function foldBhsOrthography(s: string): string {
  return s
    .replace(/ā/g, 'a')
    .replace(/ī/g, 'i')
    .replace(/ū/g, 'u')
    .replace(/ṝ/g, 'ṛ')
    .replace(/ṇ/g, 'n')
    .replace(/[śṣ]/g, 's');
}

function ensureBhsFoldedIndex(): void {
  if (!bhsFoldedIndexDirty) return;
  bhsFoldedIndexDirty = false;
  bhsFoldedStemMap.clear();

  unifiedLexiconMap.forEach((tuple, k) => {
    if (k.length < 5 || COMPOUND_BANNED_INTERNAL_STEMS.has(k)) return;
    const folded = foldBhsOrthography(k);
    const curated = Boolean(tuple[2]) || Boolean(SUPPLEMENTAL_DHARANI_LEXICON[k]);
    const existing = bhsFoldedStemMap.get(folded);
    if (existing === undefined) {
      bhsFoldedStemMap.set(folded, { key: k, tuple, curated });
    } else if (existing !== null) {
      if (curated && !existing.curated) {
        bhsFoldedStemMap.set(folded, { key: k, tuple, curated });
      } else if (!curated && existing.curated) {
        // Keep curated Buddhist stem
      } else if (existing.tuple[0] !== tuple[0]) {
        bhsFoldedStemMap.set(folded, null); // Ambiguous collision: never guess
      }
    }
  });
}

function lookupFoldedBhsStem(candidate: string): { key: string; tuple: LexiconTuple } | null {
  if (candidate.length < 5) return null;
  const hit = bhsFoldedStemMap.get(foldBhsOrthography(candidate));
  if (hit) return { key: hit.key, tuple: hit.tuple };
  if (candidate.includes('ṃ')) {
    const exp = expandHomorganicNasals(candidate);
    if (exp !== candidate) {
      const expHit = bhsFoldedStemMap.get(foldBhsOrthography(exp));
      if (expHit) return { key: expHit.key, tuple: expHit.tuple };
    }
  }
  return null;
}

function matchFoldedInflection(
  norm: string
): { rule: InflectionRule; hit: { key: string; tuple: LexiconTuple } } | null {
  const len = norm.length;
  if (len < 6) return null;

  const tryRules = (rules: InflectionRule[] | undefined) => {
    if (!rules) return null;
    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i];
      const sLen = rule.suffix.length;
      const minRoot = Math.max(4, rule.minRootLen ?? 2);
      if (len - sLen >= minRoot && norm.endsWith(rule.suffix)) {
        const rootPart = norm.slice(0, len - sLen);
        for (let a = 0; a < rule.addBack.length; a++) {
          const hit = lookupFoldedBhsStem(rootPart + rule.addBack[a]);
          if (hit && (!rule.guard || rule.guard(norm, hit))) {
            return { rule, hit };
          }
        }
      }
    }
    return null;
  };

  return (
    tryRules(INFLECTION_RULES_BY_2CHAR.get(norm.slice(len - 2))) ||
    tryRules(INFLECTION_RULES_BY_1CHAR.get(norm[len - 1]))
  );
}

const BHS_COMPOUND_PREFIXES: ReadonlyArray<[string, string, string, string]> = [
  ['sarvatathāgatā', 'sarva-tathāgata', '一切如来', 'all Tathāgatas'],
  ['sarvatathāgata', 'sarva-tathāgata', '一切如来', 'all Tathāgatas'],
  ['sarvatathagatā', 'sarva-tathāgata', '一切如来', 'all Tathāgatas'],
  ['sarvatathagata', 'sarva-tathāgata', '一切如来', 'all Tathāgatas'],
  ['tathāgatā', 'tathāgata', '如来', 'Tathāgata'],
  ['tathāgata', 'tathāgata', '如来', 'Tathāgata'],
  ['tathagatā', 'tathāgata', '如来', 'Tathāgata'],
  ['tathagata', 'tathāgata', '如来', 'Tathāgata'],
  ['samantā', 'samanta', '普遍', 'universal'],
  ['samanta', 'samanta', '普遍', 'universal'],
  ['sahasra', 'sahasra', '千', 'thousand'],
  ['sarvā', 'sarva', '一切', 'all'],
  ['sarva', 'sarva', '一切', 'all'],
  ['buddhā', 'buddha', '佛', 'Buddha'],
  ['buddha', 'buddha', '佛', 'Buddha'],
  ['dharmā', 'dharma', '正法', 'Dharma'],
  ['dharma', 'dharma', '正法', 'Dharma'],
  ['vajrā', 'vajra', '金刚', 'vajra'],
  ['vajra', 'vajra', '金刚', 'vajra'],
  ['ratna', 'ratna', '珍宝', 'jewel'],
  ['padma', 'padma', '莲华', 'lotus'],
  ['guhyā', 'guhya', '秘密', 'secret'],
  ['guhya', 'guhya', '秘密', 'secret'],
  ['parama', 'parama', '最胜', 'supreme'],
  ['mahā', 'mahā', '大', 'great'],
  ['maha', 'mahā', '大', 'great'],
  ['viśva', 'viśva', '一切', 'universal'],
  ['loka', 'loka', '世间', 'world'],
  ['deva', 'deva', '诸天', 'deva'],
  ['abhi', 'abhi', '最胜', 'supreme'],
  ['adhi', 'adhi', '增上', 'supreme'],
  ['anu', 'anu', '随顺', 'following'],
  ['ati', 'ati', '超胜', 'transcendent'],
  ['pra', 'pra', '胜', 'supreme'],
  ['su', 'su', '善妙', 'auspicious'],
  ['vi', 'vi', '极', 'thoroughly'],
];

function analyzeOrthographicAndBhsVariant(
  surface: string,
  norm: string,
  allowPrefixSplit = true
): SanskritWordAnalysis | null {
  if (norm.length < 5) return null;

  // 5.5a Regular Siddhaṃ / Pāṇini / BHS orthographic & external sandhi normalizations
  let ortho = norm
    .replace(/ttr/g, 'tr')
    .replace(/^cch/, 'ch')
    .replace(/ddhy/g, 'dhy')
    .replace(/avilok/g, 'avalok')
    .replace(/veśrama[ṇn]/g, 'vaiśramaṇ')
    .replace(/cūday/g, 'coday')
    .replace(/vajar/g, 'vajr')
    .replace(/tṛbhuv/g, 'tribhuv')
    .replace(/^(?:māryā|nāryā)/, 'āryā')
    .replace(/ed$/, 'et')
    .replace(/ñ$/, 'ṃ')
    .replace(/[śṣs]$/, 'ḥ')
    .replace(/d$/, 't')
    .replace(/g$/, 'k')
    .replace(/c$/, 't')
    .replace(/nn$/, 'n')
    .replace(/ty$/, 'ti')
    .replace(/ṇy$/, 'ṇi')
    .replace(/ny$/, 'ni');
  if (ortho.startsWith('māvart')) {
    ortho = ortho.slice(1); // sandhi m + āvartayiṣyāmi -> āvartayiṣyāmi
  }

  if (ortho !== norm) {
    const orthoRes = analyzeSanskritWordInternal(surface, ortho, false);
    if (orthoRes.sourceLayer !== 'dhatu_mantra' && orthoRes.sourceLayer !== 'bija_aksara') {
      return { ...orthoRes, surface, normalized: norm };
    }
  }

  // 5.5b Controlled BHS vowel-length / retroflex-nasal / sibilant folded lookup (len >= 5)
  ensureBhsFoldedIndex();
  const baseForFold = ortho !== norm ? ortho : norm;
  const directFolded = lookupFoldedBhsStem(baseForFold);
  if (directFolded) {
    const [zh, en = '', pos = ''] = directFolded.tuple;
    return {
      surface,
      normalized: norm,
      stem: directFolded.key,
      grammar: pos || inferDefaultPosLabel(norm),
      meaningZh: zh,
      meaningEn: en,
      sourceLayer: 'lexicon',
    };
  }

  const inflFolded = matchFoldedInflection(baseForFold);
  if (inflFolded) {
    const { rule, hit } = inflFolded;
    const [zh, en = '', pos = ''] = hit.tuple;
    return {
      surface,
      normalized: norm,
      stem: hit.key,
      grammar: pos ? `${pos} · ${rule.grammar}` : rule.grammar,
      meaningZh: rule.formatZh(zh),
      meaningEn: en ? rule.formatEn(en) : '',
      sourceLayer: 'inflected',
    };
  }

  // 5.5c Controlled 2-piece BHS compound fallback for long compounds (len >= 9)
  if (allowPrefixSplit && baseForFold.length >= 9) {
    for (let i = 0; i < BHS_COMPOUND_PREFIXES.length; i++) {
      const [pfx, pfxStem, pfxZh, pfxEn] = BHS_COMPOUND_PREFIXES[i];
      if (!baseForFold.startsWith(pfx)) continue;
      const tailRaw = baseForFold.slice(pfx.length);
      if (tailRaw.length < 5) continue;

      const tailCandidates = pfx.endsWith('ā') ? [`a${tailRaw}`, tailRaw] : [tailRaw];
      for (const tailCand of tailCandidates) {
        const directTail = analyzeSanskritWordInternal(tailCand, tailCand, false);
        const resolvedTail =
          directTail.sourceLayer !== 'dhatu_mantra' && directTail.sourceLayer !== 'bija_aksara'
            ? directTail
            : analyzeOrthographicAndBhsVariant(tailCand, tailCand, false);
        if (
          resolvedTail &&
          resolvedTail.sourceLayer !== 'dhatu_mantra' &&
          resolvedTail.sourceLayer !== 'bija_aksara'
        ) {
          const tailZh = headGlossZh(resolvedTail.meaningZh);
          const tailEn = headGlossEn(resolvedTail.meaningEn);
          const agentMatch = tailZh.match(/^(向诸|向|以诸|以|于诸|能(?:净治|灭除|遮止|摧伏|解脱|作|生))(.+)$/);
          const joinedZh = agentMatch
            ? `${agentMatch[1]}${pfxZh}${agentMatch[2]}`
            : `${pfxZh}${tailZh}`;
          const joinedEn = tailEn ? `${pfxEn} ${tailEn}` : pfxEn;
          return {
            surface,
            normalized: norm,
            stem: `${pfxStem}-${resolvedTail.stem}`,
            grammar: resolvedTail.grammar.includes('Samāsa')
              ? resolvedTail.grammar
              : `Samāsa · 复合词 (${resolvedTail.grammar})`,
            meaningZh: balanceParensZh(joinedZh),
            meaningEn: joinedEn,
            sourceLayer: 'compound',
            components: [pfxStem, resolvedTail.stem],
          };
        }
      }
    }
  }

  return null;
}

// ============================================================================
// Public Word Analysis API
// ============================================================================

function analyzeSanskritWordInternal(
  surface: string,
  norm: string,
  allowVariantFallback = true
): SanskritWordAnalysis {
  if (!norm) {
    return {
      surface,
      normalized: '',
      stem: surface,
      grammar: 'Punct. · 句读',
      meaningZh: '句读分界',
      meaningEn: 'clause pause',
      sourceLayer: 'lexicon',
    };
  }

  // 1. Curated Supplemental Dhāraṇī/Particle/Bīja Lexicon (highest precision for short tokens like `ca`, `oṃ`, `hūṃ`)
  const supp = SUPPLEMENTAL_DHARANI_LEXICON[norm];
  if (supp) {
    return {
      surface,
      normalized: norm,
      stem: norm,
      grammar: supp[2] || inferDefaultPosLabel(norm),
      meaningZh: supp[0],
      meaningEn: supp[1] || '',
      sourceLayer: 'lexicon',
    };
  }

  // 2. Single-Syllable Siddhaṃ Akṣara-Mukha Gates (e.g., `a`, `ka`, `kha`, `ga`, `ha`, `kṣa` -> T84n2701 gates,
  // unless curated MASTER_BUDDHIST_LEXICON explicitly annotated POS like `śrī`, `dhī`, `sva`)
  const vowelMatches = norm.match(/[aāiīuūṛṝḷḹeo]/g);
  const direct = lookupStemVariants(norm);
  if ((vowelMatches?.length ?? 0) <= 1 && norm.length <= 4) {
    if (direct && direct.tuple[2]) {
      return {
        surface,
        normalized: norm,
        stem: direct.key,
        grammar: direct.tuple[2],
        meaningZh: direct.tuple[0],
        meaningEn: direct.tuple[1] || '',
        sourceLayer: 'lexicon',
      };
    }
    return decipherBijaOrMantraPada(surface, norm);
  }

  // 3. Direct Multi-Syllable Lexicon Lookup
  if (direct) {
    const [zh, en = '', pos = ''] = direct.tuple;
    return {
      surface,
      normalized: norm,
      stem: direct.key,
      grammar: pos || inferDefaultPosLabel(norm),
      meaningZh: zh,
      meaningEn: en,
      sourceLayer: 'lexicon',
    };
  }

  // 4. Pāṇinian Inflectional Stemmer (try both raw form and homorganic-nasal normalized form)
  const nasalExpanded = norm.includes('ṃ') ? expandHomorganicNasals(norm) : norm;
  const inflected =
    analyzeInflectedSingleStem(norm) ||
    (nasalExpanded !== norm ? analyzeInflectedSingleStem(nasalExpanded) : null);
  if (inflected) {
    return { ...inflected, surface };
  }

  // 5. Dynamic-Programming Samāsa & Sandhi Compound Decomposer
  const compound =
    decomposeSanskritCompound(norm) ||
    (nasalExpanded !== norm ? decomposeSanskritCompound(nasalExpanded) : null);
  if (compound) {
    return { ...compound, surface };
  }

  // 5.5. Controlled Siddhaṃ / BHS Orthographic & Folded Variant Resolution (before Akṣara-Mukha fallback)
  if (allowVariantFallback) {
    const bhsVariant = analyzeOrthographicAndBhsVariant(surface, norm);
    if (bhsVariant) {
      return bhsVariant;
    }
  }

  // 6. Multi-Syllable Dhātu + Siddhaṃ Akṣara-Mukha Synthesis
  return decipherBijaOrMantraPada(surface, norm);
}

function inferDefaultPosLabel(norm: string): string {
  if (/^(?:oṃ|hūṃ|hrīḥ|dhīḥ|bhrūṃ|phaṭ|vaṃ|raṃ|haṃ|laṃ|yaṃ)$/.test(norm)) {
    return 'Bīja · 种子字';
  }
  if (/(?:āya|aye|ave|yai)$/.test(norm)) return 'Dat. Sg. · 为格单数';
  if (/(?:ebhyaḥ|bhyaḥ)$/.test(norm)) return 'Dat. Pl. · 为格复数';
  if (/(?:ānām|ānāṃ|īnām|ūnām)$/.test(norm)) return 'Gen. Pl. · 属格复数';
  if (/asya$/.test(norm)) return 'Gen. Sg. · 属格单数';
  if (/(?:ena|eṇa)$/.test(norm)) return 'Inst. Sg. · 具格单数';
  // Only tag unambiguous finite imperative endings — never noun-colliding -aya/-uru/-ara/-ala!
  if (/(?:atu|antu|asva|dhvam)$/.test(norm)) return 'Impv. · 祈使加持';
  return 'Lexeme · 梵语词义';
}

export function analyzeSanskritWord(rawWord: string): SanskritWordAnalysis {
  const trimmed = rawWord.trim();
  const cached = wordAnalysisCache.get(trimmed);
  if (cached) return cached;

  const norm = normalizeSanskritToken(trimmed);
  const result = analyzeSanskritWordInternal(trimmed, norm);
  if (wordAnalysisCache.size > 60000) {
    wordAnalysisCache.clear();
  }
  wordAnalysisCache.set(trimmed, result);
  return result;
}

// ============================================================================
// Layer 5: Deterministic Verse & Full-Dhāraṇī Semantic Translation Engine
// ============================================================================

const PROVENANCE_PLACEHOLDER_RE =
  /^(?:出自|【GRETIL|【84000\s*权威咒义对译】|【第[一二三四五六七八九十]+.*品.*牛津大学\s*Gergely\s*Hidas|《.*》原典陀罗尼第\s*\d+\s*段|From\s+(?:CBETA|Taishō|Nepal\s+DSBC|DSBC|BuddhaNexus|SARIT|Gergely\s+Hidas|Cambridge|Vienna|ALL-NIBS|IDP|CEToM|ERC\s+DHARMA|Oxford\s+OCHS|Muktabodha|[^\n]*\(Verse\s+\d+\))|Extracted\s+directly\s+from|Sanskrit\s+mantra\/verse\s+extracted\s+from|Mantra\s+\d+\s+from\s+84000|Bibliotheca\s+Polyglotta\s*\(vid=|\[\s*Section\s+\d+.*Critical\s+Sanskrit\s+edition|Taishō\s+T\d+.*Dhāraṇī\s+Segment)/i;

export function isProvenancePlaceholderMeaning(meaning: string | undefined): boolean {
  if (!meaning || !meaning.trim()) return true;
  return PROVENANCE_PLACEHOLDER_RE.test(meaning.trim());
}

function conciseGlossZh(meaningZh: string): string {
  // Parenthetical-aware split on top-level `/` so glosses like `六（六度/六神通）` never break mid-paren
  const firstSlash = firstTopLevelSegment(meaningZh, '/');
  return balanceParensZh(
    firstSlash.replace(/（(?:归敬施与|威神力用|呼请加持|警策成就|受持行者)）/g, '').trim()
  );
}

function conciseGlossEn(meaningEn: string, fallbackIast: string): string {
  if (!meaningEn) return fallbackIast;
  return firstTopLevelSegment(meaningEn, ';')
    .replace(/\b(of|to)\s+all\s+all\b/gi, '$1 all')
    .trim();
}

function translateSingleClause(rawClause: string): VerseSemanticTranslation {
  const cleaned = cleanEditorialIast(rawClause);
  const tokens = cleaned
    .split(/[\s\-—–,.;!?/()[\]:]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && /[a-zāīūṛṝḷḹḻṅñṭḍṇśṣṃṁḥ]/i.test(t));

  if (tokens.length === 0) {
    return { meaningZh: '', meaningEn: '' };
  }

  const analyses = tokens.map((tok) => analyzeSanskritWord(tok));

  const isSingleSylAksara = (norm: string): boolean => {
    if (!norm || norm.length > 5) return false;
    return tokenizeWordPhonemes(norm).filter((p) => p.type === 'V').length <= 1;
  };

  // Detect pure Siddhaṃ Mātṛkā / Arapacana alphabet rows (including Mañjuśrī `oṃ a ra pa ca na dhīḥ`)
  // OR syllable-spaced DB13 <cb:tt> mantra rows (>= 5 tokens where >= 75% are 1-syllable Akṣara/Bīja tokens).
  const singleSylAksaraCount = analyses.filter(
    (a) =>
      (a.sourceLayer === 'bija_aksara' && a.normalized.length <= 4) ||
      (isSingleSylAksara(a.normalized) &&
        (/Bīja|Praṇava|Akṣara/i.test(a.grammar) ||
          /^(?:a|ā|i|ī|u|ū|ṛ|ṝ|ḷ|ḹ|e|ai|o|au|ca|na|va|ra|pa|la|ya|ha|sa|ta|da|ma|ga|ka|ja|ba|śa|ṣa)$/.test(
            a.normalized
          )))
  ).length;
  const isArapacanaSequence =
    analyses.length >= 5 &&
    /(?:^|\s)a\s+ra\s+pa\s+ca\s+na(?:\s|$)/.test(analyses.map((a) => a.normalized).join(' '));
  if (
    analyses.length >= 5 &&
    (isArapacanaSequence ||
      singleSylAksaraCount === analyses.length ||
      singleSylAksaraCount / analyses.length >= 0.75)
  ) {
    const maxItems = 12;
    const shown = analyses.slice(0, maxItems);
    const itemsZh = shown.map((a) => {
      // In Arapacana / Mātṛkā sequences, render grammatical homographs (`ca`, `na`, `va`, etc.)
      // via their esoteric Siddhaṃ Akṣara-mukha gates rather than prose `"以及"` / `"不、非、无"`.
      const effective =
        a.sourceLayer !== 'bija_aksara' &&
        !/Bīja|Praṇava/i.test(a.grammar) &&
        isSingleSylAksara(a.normalized)
          ? decipherBijaOrMantraPada(a.surface, a.normalized)
          : a;
      if (effective.sourceLayer !== 'bija_aksara') {
        return `${effective.surface}(${conciseGlossZh(effective.meaningZh)})`;
      }
      const shortGate = balanceParensZh(
        effective.meaningZh
          .replace(/^悉昙「[^」]+」韵字门：/, '')
          .replace(/^[^（]+（([^·）]+).*$/, '$1')
      );
      return `${effective.surface}(${shortGate})`;
    });
    const itemsEn = shown.map((a) => {
      const effective =
        a.sourceLayer !== 'bija_aksara' &&
        !/Bīja|Praṇava/i.test(a.grammar) &&
        isSingleSylAksara(a.normalized)
          ? decipherBijaOrMantraPada(a.surface, a.normalized)
          : a;
      return `${effective.surface} (${conciseGlossEn(effective.meaningEn, effective.surface).split('—')[0].trim()})`;
    });
    const suffixZh = analyses.length > maxItems ? ` 等共 ${analyses.length} 悉昙音节` : '';
    const suffixEn = analyses.length > maxItems ? ` ... (${analyses.length} syllables total)` : '';
    return {
      meaningZh: `悉昙字门总持：${itemsZh.join('、')}${suffixZh}`,
      meaningEn: `Siddhaṃ Akṣara-mukha gates: ${itemsEn.join('; ')}${suffixEn}`,
    };
  }

  // Collapse immediate reduplications (`rakṣa rakṣa`, `cipaṭu cipaṭu`, `hūṃ hūṃ`, `phaṭ phaṭ`)
  interface GroupedItem {
    analysis: SanskritWordAnalysis;
    count: number;
  }
  const grouped: GroupedItem[] = [];
  for (const a of analyses) {
    const prev = grouped[grouped.length - 1];
    if (prev && prev.analysis.normalized === a.normalized && a.normalized.length > 0) {
      prev.count++;
    } else {
      grouped.push({ analysis: a, count: 1 });
    }
  }

  // Special Clause Pattern 1: Pure Homage Clause (`namo / namaḥ ...`)
  if (
    grouped.length >= 2 &&
    /^(?:namo|namaḥ|namas|nama)$/.test(grouped[0].analysis.normalized) &&
    !grouped.some((g) => g.analysis.normalized === 'oṃ' || g.analysis.normalized === 'svāhā' || g.analysis.normalized === 'tadyathā')
  ) {
    if (grouped.length === 2 && grouped[1].analysis.normalized === 'stute') {
      return {
        meaningZh: '归命敬礼于汝！',
        meaningEn: 'Homage be to Thee!',
      };
    }
    const targetsZh: string[] = [];
    const targetsEn: string[] = [];
    for (let i = 1; i < grouped.length; i++) {
      const g = grouped[i];
      const n = g.analysis.normalized;
      if (/^(?:namo|namaḥ|namas|nama)$/.test(n)) continue;
      if (n === 'ca') {
        targetsZh.push('及');
        targetsEn.push('and');
        continue;
      }
      const cleanTargetZh = conciseGlossZh(g.analysis.meaningZh)
        .replace(/^向诸(?=一切)/, '')
        .replace(/^诸(?=一切)/, '')
        .replace(/^向诸/, '一切')
        .replace(/^向/, '')
        .replace(/致敬$/, '')
        .replace(/之$/, '');
      const cleanTargetEn = conciseGlossEn(g.analysis.meaningEn, g.analysis.surface)
        .replace(/^(?:to\/for|to\/from|to all|to|of all|of)\s+/i, '')
        .replace(/\+\s*to all\s+/gi, '+ ');
      targetsZh.push(cleanTargetZh);
      targetsEn.push(cleanTargetEn);
    }
    const prefixZh = grouped[0].count > 1 ? '再三归命顶礼' : '归命顶礼';
    return {
      meaningZh: `${prefixZh}${targetsZh.join('·').replace(/·及·/g, '与')}！`,
      meaningEn: `Homage to ${targetsEn.join(', ').replace(/\s*\+\s*/g, ', ').replace(/,\s*and,\s*/g, ' and ')}!`,
    };
  }

  // General syntactic rendering across Mantra, Invocation, and Sūtra clauses
  const zhOut: string[] = [];
  const enOut: string[] = [];

  for (let i = 0; i < grouped.length; i++) {
    const { analysis: a, count } = grouped[i];
    const n = a.normalized;
    const nextItem = grouped[i + 1];

    if (n === 'tadyathā') {
      zhOut.push('即说咒曰：');
      enOut.push('Thus goes the mantra:');
      continue;
    }
    if (n === 'oṃ' || n === 'om') {
      zhOut.push(grouped.length <= 3 ? '嗡（三身总持圣音）！' : '嗡！');
      enOut.push('Oṃ!');
      continue;
    }
    if (n === 'svāhā' || n === 'svaha') {
      zhOut.push('圆满吉祥成就（娑嚩诃）！');
      enOut.push('Svāhā (may auspicious accomplishment be sealed)!');
      continue;
    }
    if (n === 'hūṃ' || n === 'hum') {
      zhOut.push(count > 1 ? '吽吽（金刚不坏心印）！' : '吽（金刚心印）！');
      enOut.push(count > 1 ? 'Hūṃ Hūṃ (adamantine bodhicitta seal)!' : 'Hūṃ!');
      continue;
    }
    if (n === 'phaṭ' || n === 'phat') {
      zhOut.push(count > 1 ? '泮吒泮吒（顿断一切魔障）！' : '泮吒（摧破魔障）！');
      enOut.push(count > 1 ? 'Phaṭ Phaṭ (shatter all obstacles)!' : 'Phaṭ!');
      continue;
    }
    if (/^(?:namo|namaḥ|namas|nama)$/.test(n)) {
      if (i === grouped.length - 1) {
        zhOut.push('至心归命礼！');
        enOut.push('reverent homage!');
      } else {
        zhOut.push('归命');
        enOut.push('homage to');
      }
      continue;
    }

    // Coalesce `sarva` + Dat.Pl. (`sarva devebhyaḥ` -> `向一切诸天人…`)
    if (n === 'sarva' && count === 1 && nextItem) {
      const nextZhRaw = conciseGlossZh(nextItem.analysis.meaningZh);
      const nextEnRaw = conciseGlossEn(nextItem.analysis.meaningEn, nextItem.analysis.surface);
      if (/^向诸/.test(nextZhRaw)) {
        zhOut.push(nextZhRaw.replace(/^向诸/, '向一切诸'));
        enOut.push(/^to\s+all\b/i.test(nextEnRaw) ? nextEnRaw : nextEnRaw.replace(/^to\s+/i, 'to all '));
        i++;
        continue;
      }
    }

    // Canonical Sitātapatrā / Ayurvedic 2-token idioms
    if (nextItem && count === 1 && nextItem.count === 1) {
      const nn = nextItem.analysis.normalized;
      if (n === 'gala' && (nn === 'grahaṃ' || nn === 'graham')) {
        zhOut.push('喉痹（咽喉肿塞症）');
        enOut.push('throat constriction, laryngitis (galagraha)');
        i++;
        continue;
      }
      if (n === 'sanni' && nn === 'patika') {
        zhOut.push('三合热病（风胆痰并发热病）');
        enOut.push('fever from combined three humors (sānnipātika)');
        i++;
        continue;
      }
      if ((n === 'pāra' || n === 'para') && (nn === 'vidyā' || nn === 'vidya')) {
        zhOut.push('他方恶咒（明术）');
        enOut.push('hostile spells (paravidyā)');
        i++;
        continue;
      }
      if (n === 'rāja' && nn === 'daṇḍa') {
        zhOut.push('王法刑罚');
        enOut.push('royal punishment, legal penalty');
        i++;
        continue;
      }
      if (n === 'viṣa' && nn === 'yoga') {
        zhOut.push('毒药方术（诸毒和合）');
        enOut.push('poisoning, toxic concoctions (viṣayoga)');
        i++;
        continue;
      }
      if ((nn === 'hāra' || nn === 'hārā') && /^(?:garbhā|rudhirā|vasā|marjā|jātā|jīvitā|mālyā|puṣpā|phalā|sasya)$/.test(n)) {
        const haraMap: Record<string, [string, string]> = {
          'garbhā': ['食胎鬼（啖胎精气鬼神）', 'fetus-devouring spirit (garbhāhāra)'],
          'rudhirā': ['饮血鬼（啖血精气鬼神）', 'blood-drinking spirit (rudhirāhāra)'],
          'vasā': ['食脂膏鬼（啖膏精气鬼神）', 'fat-devouring spirit (vasāhāra)'],
          'marjā': ['食骨髓鬼（啖髓精气鬼神）', 'marrow-devouring spirit (majjāhāra)'],
          'jātā': ['食初生儿鬼（啖生精气鬼神）', 'newborn-devouring spirit (jātāhāra)'],
          'jīvitā': ['夺寿命鬼（夺命精气鬼神）', 'life-stealing spirit (jīvitāhāra)'],
          'mālyā': ['食花鬘鬼（啖鬘精气鬼神）', 'garland-devouring spirit (mālyāhāra)'],
          'puṣpā': ['食妙华鬼（啖华精气鬼神）', 'flower-devouring spirit (puṣpāhāra)'],
          'phalā': ['食果鬼（啖果精气鬼神）', 'fruit-devouring spirit (phalāhāra)'],
          sasya: ['食五谷鬼（啖谷精气鬼神）', 'grain-devouring spirit (sasyāhāra)'],
        };
        const pair = haraMap[n];
        if (pair) {
          zhOut.push(pair[0]);
          enOut.push(pair[1]);
          i++;
          continue;
        }
      }
      if (nn === 'nāṃca') {
        const stemZh = conciseGlossZh(a.meaningZh);
        const stemEn = conciseGlossEn(a.meaningEn, a.surface);
        zhOut.push(`以及${stemZh}之`);
        enOut.push(`and of ${stemEn}`);
        i++;
        continue;
      }
    }

    // Instrumental + `paṭu` idiom (`suśrutena paṭu`, `tena paṭu`, `vijñānena paṭu`)
    if (nextItem && nextItem.analysis.normalized === 'paṭu' && /(?:ena|eṇa)$/.test(n)) {
      const instZh = conciseGlossZh(a.meaningZh).replace(/^以/, '借由');
      const instEn = conciseGlossEn(a.meaningEn, a.surface);
      zhOut.push(`${instZh}令威神敏锐成就`);
      enOut.push(`efficacious ${instEn}`);
      i++; // consume `paṭu`
      continue;
    }

    // Imperative verb + `māṃ` (`rakṣa rakṣa māṃ`, `parimocaya māṃ`)
    if (nextItem && nextItem.analysis.normalized === 'māṃ' && a.grammar.includes('Impv.')) {
      const verbZh = conciseGlossZh(a.meaningZh);
      const verbEn = conciseGlossEn(a.meaningEn, a.surface).replace(/!$/, '');
      zhOut.push(count > 1 ? `祈请再三${verbZh.replace(/^祈请/, '')}于我` : `${verbZh}于我`);
      enOut.push(count > 1 ? `evermore ${verbEn} me` : `${verbEn} me`);
      i++; // consume `māṃ`
      continue;
    }

    if (n === 'ca') {
      if (count === 1 && zhOut.length > 0) {
        zhOut[zhOut.length - 1] = `${zhOut[zhOut.length - 1]}以及`;
        enOut[enOut.length - 1] = `${enOut[enOut.length - 1]} and`;
        continue;
      }
      const caGate = decipherBijaOrMantraPada(a.surface, 'ca');
      zhOut.push(count > 1 ? `再三称念${caGate.meaningZh}` : caGate.meaningZh);
      enOut.push(count > 1 ? `${caGate.meaningEn} (${count}x)` : caGate.meaningEn);
      continue;
    }

    const baseZh = conciseGlossZh(a.meaningZh);
    const baseEn = conciseGlossEn(a.meaningEn, a.surface);
    if (count > 1) {
      zhOut.push(`再三${baseZh.replace(/^祈请/, '')}`);
      enOut.push(`${baseEn} again and again`);
    } else {
      zhOut.push(baseZh);
      enOut.push(baseEn);
    }
  }

  // Smoothly join segments without awkward punctuation collisions
  let finalZh = '';
  for (const seg of zhOut) {
    if (!seg) continue;
    if (!finalZh) {
      finalZh = seg;
    } else if (/[：！，；与及]$/.test(finalZh) || /^归命$/.test(finalZh)) {
      finalZh += seg;
    } else if (/^[！，。；]/.test(seg)) {
      finalZh += seg;
    } else {
      finalZh += `，${seg}`;
    }
  }

  const finalEn = enOut
    .filter(Boolean)
    .join(', ')
    .replace(/:\s*,\s*/g, ': ')
    .replace(/!\s*,\s*/g, '! ')
    .replace(/\bhomage to,\s*to(?:\/for)?\s+/gi, 'homage to ')
    .replace(/\bhomage to,\s*/g, 'homage to ')
    .replace(/\band,\s*/g, 'and ');

  return {
    meaningZh: finalZh,
    meaningEn: finalEn ? finalEn.charAt(0).toUpperCase() + finalEn.slice(1) : '',
  };
}

/**
 * Deterministically translates a Sanskrit IAST verse (with one or more danda-separated clauses)
 * into fluent scholarly Buddhist Chinese (`meaningZh`) and English (`meaningEn`).
 */
export function translateSanskritVerse(iastVerse: string): VerseSemanticTranslation {
  const key = iastVerse.trim();
  if (!key) return { meaningZh: '', meaningEn: '' };
  const hit = verseTranslationCache.get(key);
  if (hit) return hit;

  const rawClauses = key
    .replace(/\|\|/g, '|')
    .replace(/[॥।]/g, '|')
    .split('|')
    .map((c) => c.trim())
    .filter(Boolean);

  const translatedClauses = (rawClauses.length > 0 ? rawClauses : [key])
    .map((cl) => translateSingleClause(cl))
    .filter((t) => t.meaningZh.length > 0);

  const meaningZh = translatedClauses
    .map((t) => t.meaningZh)
    .join('；')
    .replace(/！；/g, '！')
    .replace(/：；/g, '：');
  const meaningEn = translatedClauses
    .map((t) => t.meaningEn)
    .filter(Boolean)
    .join(' ');

  const res = { meaningZh, meaningEn };
  if (verseTranslationCache.size > 45000) {
    verseTranslationCache.clear();
  }
  verseTranslationCache.set(key, res);
  return res;
}

/**
 * Resolves the effective semantic Chinese & English translation for a `DharaniVerse`,
 * preserving human-curated translations while dynamically translating provenance-only verses.
 */
export function resolveEffectiveVerseMeaning(verse: {
  iast: string;
  meaningZh?: string;
  meaningEn?: string;
}): VerseSemanticTranslation {
  const hasRealZh = !isProvenancePlaceholderMeaning(verse.meaningZh);
  const hasRealEn =
    Boolean(verse.meaningEn?.trim()) && !PROVENANCE_PLACEHOLDER_RE.test(verse.meaningEn!.trim());

  if (hasRealZh && hasRealEn) {
    return {
      meaningZh: verse.meaningZh!.trim(),
      meaningEn: verse.meaningEn!.trim(),
    };
  }
  const auto = translateSanskritVerse(verse.iast);
  return {
    meaningZh: hasRealZh ? verse.meaningZh!.trim() : auto.meaningZh,
    meaningEn: hasRealEn ? verse.meaningEn!.trim() : auto.meaningEn,
  };
}

/**
 * Produces a cohesive whole-dhāraṇī semantic translation across all verses.
 */
export function translateFullDharani(
  verses: Array<{ iast: string; meaningZh?: string; meaningEn?: string }>
): { fullMeaningZh: string; fullMeaningEn: string; perVerseZh: string[]; perVerseEn: string[] } {
  const perVerseZh: string[] = [];
  const perVerseEn: string[] = [];

  for (const v of verses) {
    const resolved = resolveEffectiveVerseMeaning(v);
    perVerseZh.push(resolved.meaningZh);
    perVerseEn.push(resolved.meaningEn);
  }

  return {
    fullMeaningZh: perVerseZh.filter(Boolean).join(' ｜ '),
    fullMeaningEn: perVerseEn.filter(Boolean).join(' | '),
    perVerseZh,
    perVerseEn,
  };
}
