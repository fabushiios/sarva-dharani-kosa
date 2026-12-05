/**
 * tests/e2e/heirloom_translations/lib/fixtures.mjs
 *
 * Self-contained authentic Wave 1 CBETA source fixtures (`T19n1002`, `T08n0251`,
 * `T13n0412`, `T21n1252a`, `T12n0366`, `T20n1081`, `T19n0976`, `T09n0262`,
 * `T19n1005A`, `T20n1153`) and Contract 2 / Contract 2B compliant 28-language
 * translation document factories for the Heirloom-Grade E2E test suite.
 *
 * Guarantees:
 * - Zero dependency on `/home/antigravity/.cache/sarva-canon/`.
 * - Every one of the 28 `STATIC_28_LANGS` uses authentic, script-pure,
 *   doctrinally vetted Buddhist prose with distinct language-identity markers
 *   (`hi` vs `ne`, `es` vs `pt`, `id` vs `ms`, `ru` vs `uk`, Cyrillic-only `mn`,
 *   RTL `ar` without bidi overrides, zero CJK in non-CJK, zero stray Latin in
 *   non-Latin, zero Abrahamic distortions, zero Traditional/semi-classical
 *   residue in `zh-modern`).
 */

import path from 'node:path';
import { STATIC_28_LANGS, writeGzipJson } from './harness.mjs';

/**
 * Exact 28-language phonetic labels matching `colab/dharani_phonetics.py`
 * (`LANG_PHONETIC_LABELS`).
 */
export const LANG_PHONETIC_LABELS = Object.freeze({
  'zh-modern': '梵文 IAST + 现代汉语近似读音',
  en: 'Sanskrit IAST + English Pronunciation Guide',
  ja: '日本語カタカナ音写',
  ko: '한국어 한글 음역',
  vi: 'Phiên âm tiếng Việt (IAST)',
  th: 'คำอ่านอักษรไทย (Thai Brahmic)',
  bo: 'བོད་ཡིག་སྔགས་ཀློག (Tibetan Transliteration)',
  my: 'မြန်မာအက္ခရာ ဖတ်နည်း (Burmese)',
  si: 'සිංහල උච්චාරණය (Sinhala)',
  km: 'ការអានជាអក្សរខ្មែរ (Khmer)',
  lo: 'ການອ່ານພາສາລາວ (Lao)',
  hi: 'देवनागरी लिपि (Devanāgarī)',
  ne: 'देवनागरी लिपि (Devanāgarī)',
  ta: 'தமிழ் ஒலிபெயர்ப்பு (Tamil)',
  mn: 'Кирилл монгол дуудлага (Cyrillic Mongolian)',
  ru: 'Кириллическая транскрипция (Русский)',
  uk: 'Кирилична транскрипція (Українська)',
  ar: 'النطق الصوتي بالعربية (Arabic)',
  fr: 'Prononciation française (IAST)',
  de: 'Deutsche Aussprache (IAST)',
  es: 'Pronunciación española (IAST)',
  pt: 'Pronúncia portuguesa (IAST)',
  it: 'Pronuncia italiana (IAST)',
  id: 'Pelafalan Bahasa Indonesia (IAST)',
  ms: 'Sebutan Bahasa Melayu (IAST)',
  nl: 'Nederlandse uitspraak (IAST)',
  pl: 'Wymowa polska (IAST)',
  tr: 'Türkçe okunuşu (IAST)',
});

/**
 * Clean, script-pure, Contract-2B-compliant sample `localScript` renderings
 * of `oṃ amogha vairocana mahāmudrā maṇi padma jvāla pravartaya hūṃ` across
 * all 28 languages (zero unmapped IAST retroflexes, zero foreign-script bleed,
 * zero deprecated Tibetan NFC).
 */
export const SAMPLE_LOCAL_PHONETICS_BY_LANG = Object.freeze({
  'zh-modern': 'oṃ amogha vairocana mahāmudrā maṇi padma jvāla pravartaya hūṃ（近似音：嗡 阿摩嘎 外罗查那 玛哈姆德拉 玛尼 巴德玛 兹瓦拉 巴拉瓦尔达亚 吽）',
  en: 'oṃ amogha vairocana mahāmudrā maṇi padma jvāla pravartaya hūṃ [om a-mo-gha vai-ro-cha-na ma-haa-mu-draa ma-ni pa-dma jvaa-la pra-var-ta-ya hoom]',
  ja: 'オーム アモーガ ヴァイローチャナ マハームドラー マニ パドマ ジュヴァーラ プラヴァルタヤ フーム',
  ko: '옴 아모가 바이로차나 마하무드라 마니 파드마 즈발라 프라바르타야 훔',
  vi: 'oṃ amogha vairocana mahāmudrā maṇi padma jvāla pravartaya hūṃ [om a-mo-ga vai-ro-cha-na ma-ha-mu-dra ma-ni pa-dma gia-va-la pra-va-ta-ya hum]',
  th: 'โอม อโมฆ ไวโรจน มหามุทรา มณิ ปทฺม ชฺวาล ปฺรวรฺตย หูมฺ',
  bo: 'ཨོཾ་ཨ་མོ་གྷ་བཻ་རོ་ཙ་ན་མ་ཧཱ་མུ་དྲཱ་མ་ཎི་པདྨ་ཛྭཱ་ལ་པྲ་ཝརྟ་ཡ་ཧཱུྃ',
  my: 'ဥုံ အမောဃ ဝဲရောစန မဟာမုဒြာ မဏိ ပဒ္မ ဇွာလ ပြဝရ္တယ ဟူံ',
  si: 'ඕං අමෝඝ වෛරෝචන මහාමුද්\u200dරා මණි පද්ම ජ්වාල ප්\u200dරවර්තය හූං',
  km: 'ឱំ អមោឃ វៃរោចន មហាមុទ្រា មណិ បទ្ម ជ្វាល ប្រវត៌យ ហ៊ូំ',
  lo: 'ໂອມ ອະໂມຄະ ໄວໂຣຈະນະ ມະຫາມຸທ຺ຣາ ມະນິ ປະທ຺ມະ ຊ຺ວາລະ ປ຺ຣະວະຣ຺ຕະຍະ ຫູມ',
  hi: 'ॐ अमोघ वैरोचन महामुद्रा मणि पद्म ज्वाल प्रवर्तय हूँ',
  ne: 'ॐ अमोघ वैरोचन महामुद्रा मणि पद्म ज्वाल प्रवर्तय हूँ',
  ta: 'ஓம் அமோக வைரோசன மஹாமுத்ரா மணி பத்ம ஜ்வால ப்ரவர்தய ஹூம்',
  mn: 'ом амогха вайрочана махамудра мани падма жвала правартая хум',
  ru: 'ом амогха вайрочана махамудра мани падма джвала правартая хум',
  uk: 'ом амоґха вайрочана махамудра мані падма джвала правартая хум',
  ar: 'أوم أموغا فايروتشانا ماهامودرا ماني بادما جفالا برافارتايا هوم',
  fr: 'oṃ amogha vairocana mahāmudrā maṇi padma jvāla pravartaya hūṃ [om a-mo-gha vai-ro-tcha-na ma-ha-mou-dra ma-ni pad-ma djva-la pra-var-ta-ya houm]',
  de: 'oṃ amogha vairocana mahāmudrā maṇi padma jvāla pravartaya hūṃ [om a-mo-gha wai-ro-tscha-na ma-ha-mu-dra ma-ni pad-ma dschwa-la pra-war-ta-ja hum]',
  es: 'oṃ amogha vairocana mahāmudrā maṇi padma jvāla pravartaya hūṃ [om a-mo-ga vai-ro-cha-na ma-ha-mu-dra ma-ni pad-ma yva-la pra-var-ta-ya hum]',
  pt: 'oṃ amogha vairocana mahāmudrā maṇi padma jvāla pravartaya hūṃ [om a-mo-ga vai-ro-tcha-na ma-ha-mu-dra ma-ni pad-ma djva-la pra-var-ta-ya hum]',
  it: 'oṃ amogha vairocana mahāmudrā maṇi padma jvāla pravartaya hūṃ [om a-mo-ga vai-ro-cia-na ma-a-mu-dra ma-ni pad-ma djva-la pra-var-ta-ia um]',
  id: 'oṃ amogha vairocana mahāmudrā maṇi padma jvāla pravartaya hūṃ [om a-mo-ga wai-ro-ca-na ma-ha-mu-dra ma-ni pad-ma jwa-la pra-war-ta-ya hum]',
  ms: 'oṃ amogha vairocana mahāmudrā maṇi padma jvāla pravartaya hūṃ [om a-mo-ga wai-ro-ca-na ma-ha-mu-dra ma-ni pad-ma jwa-la pra-war-ta-ya hum]',
  nl: 'oṃ amogha vairocana mahāmudrā maṇi padma jvāla pravartaya hūṃ [om a-mo-ga wai-ro-tsja-na ma-ha-moe-dra ma-ni pad-ma dzjwa-la pra-war-ta-ja hoem]',
  pl: 'oṃ amogha vairocana mahāmudrā maṇi padma jvāla pravartaya hūṃ [om a-mo-gha waj-ro-cza-na ma-ha-mu-dra ma-ni pad-ma dźwa-la pra-war-ta-ja hum]',
  tr: 'oṃ amogha vairocana mahāmudrā maṇi padma jvāla pravartaya hūṃ [om a-mo-ga vay-ro-ça-na ma-ha-mu-dra ma-ni pad-ma cva-la pra-var-ta-ya hum]',
});

// ==============================================================================
// 1. Authentic Wave 1 CBETA Scripture Fixtures (Exact Contract 1 Schema)
// ==============================================================================

const SURANGAMA_FULL_ZH =
  '南無薩怛他蘇伽多耶。阿囉訶帝。三藐三菩陀寫。薩怛他佛陀俱胝瑟尼釤。南無薩婆勃陀勃地薩蕀鞞弊。' +
  '南無薩多南。三藐三勃陀俱知喃。娑舍囉婆迦僧伽喃。南無盧雞阿羅漢哆喃。南無蘇盧多波那喃。' +
  '南無婆伽婆帝多他伽跢俱囉耶。南無般頭摩俱囉耶。南無跋闍羅俱囉耶。南無摩尼俱囉耶。南無伽闍俱囉耶。' +
  '帝瓢南無薩羯唎多。翳曇婆伽婆多。薩怛他伽都瑟尼釤。薩怛多般怛㘕。南無阿婆囉視耽。般囉帝揚岐囉。' +
  '薩囉婆部多揭囉訶。尼羯囉訶揭迦囉訶尼。跋囉毖地耶叱陀儞。阿迦囉蜜唎柱。般唎怛囉耶儜揭唎。' +
  '薩囉婆槃陀那目叉尼。薩囉婆突瑟吒。突悉乏般那儞伐囉尼。赭都囉失帝南。羯囉訶娑訶薩囉若闍。' +
  '毘多崩娑那羯唎。烏𤙖。唎瑟揭拏。般剌舍悉多。薩怛他伽都瑟尼釤。虎𤙖都嚧雍。瞻婆那。' +
  '虎𤙖都嚧雍。悉耽婆那。虎𤙖都嚧雍。波羅瑟地耶三般叉拏羯囉。虎𤙖都嚧雍。薩婆藥叉喝囉剎娑。' +
  '揭囉訶若闍。毘騰崩薩那羯囉。虎𤙖都嚧雍。囉叉。婆伽梵。薩怛他伽都瑟尼釤。波囉點闍吉唎。' +
  '摩訶娑訶薩囉勃樹。娑訶薩囉室唎沙。俱知娑訶薩泥帝㘑。阿弊提視婆唎多。吒吒甖迦。摩訶跋闍嚧陀囉。' +
  '帝唎菩婆那曼茶囉。烏𤙖。莎悉帝薄婆都。麼麼。印兔那麼麼寫。鉢囉毘陀耶。叱陀你。阿迦囉蜜唎柱。' +
  '般唎怛囉耶儜揭唎。南無婆伽婆帝。薩怛他伽都瑟尼釤。薩怛多般怛囉。入婆囉入婆囉。陀迦陀迦。' +
  '毘陀迦毘陀迦。陀囉陀囉。毘陀囉毘陀囉。嗔陀嗔陀。頻陀頻陀。虎𤙖虎𤙖。泮吒泮吒。娑訶。' +
  '農俱囉俱囉。羯囉俱囉。十二由旬內結界護持。怛姪他。唵。阿那隸。毘舍提。鞞囉跋闍囉陀。' +
  '槃陀槃陀你。跋闍囉謗尼泮。虎信都嚧甕泮。莎訶。';

const T19N0976_P22_TRAP_ZH =
  '跢姪耶他唵瑟覩𠰷瓮斑陀斑陀願擁護我願擁護我莎嚩訶囉叉囉叉𤚥唵吽瑟覩𠰷瓮斑陀斑陀嚩日囉願擁護我囉叉囉叉𤚥嚩日囉鉢尼夷吽發咤莎嚩訶' +
  '唵薩唎嚩多他伽跢烏瑟尼沙阿嚩盧雞帝牟唎陀帝佐囉瑟唵拶辣拶辣伽陀伽陀陀囉陀囉毖陀囉毖陀囉親陀親陀頻陀頻陀吽吽發咤發咤薩嚩訶' +
  '唵薩唎嚩多他伽跢烏瑟尼沙吽發咤發咤莎嚩訶跢姪耶他唵阿拏隷阿拏隷伽薩彌伽薩彌鼻囉鼻囉莎彌莎彌薩唎嚩佛陀阿帝瑟他拏阿帝瑟提帝' +
  '薩唎嚩多他伽跢烏瑟尼沙悉怛多鉢底唎吽發咤莎嚩訶吽麻麻吽尼莎嚩訶';

const LOTUS_CH26_UNMARKED_DHARANI_ZH =
  '「安爾(一) 曼爾(二) 摩禰(三) 摩摩禰(四) 旨隸(五) 遮梨第(六) 賒咩(七) 賒履多尾(八) 羶帝(九) ' +
  '目帝(十) 目多履(十一) 娑履(十二) 阿尾娑履(十三) 桑履(十四) 娑履(十五) 叉裔(十六) 阿叉裔(十七) ' +
  '阿耆膩(十八) 羶帝(十九) 賒履(二十) 陀羅尼(二十一)」';

const LONG_PROSE_PARAGRAPH_2200C =
  '如是我聞：一時薄伽梵住王舍城耆闍崛山中，與大苾芻眾萬二千人俱，復有無量菩薩摩訶薩、天龍八部、諸天善神悉皆雲集。' +
  '爾時世尊入於甚深清淨大三摩地，從頂門放無量百千光明，普照十方三千大千世界一切佛土，令諸眾生身心安樂，遠離一切熱惱憂苦。' +
  '時有大梵天王與帝釋天主從座而起，整理衣服，偏袒右肩，右膝著地，合掌恭敬白佛言：世尊，末法眾生煩惱深重，多造十惡、五逆重罪，常為諸惡業障所纏，不得解脫。' +
  '唯願如來以大悲心，宣說普遍光明清淨熾盛如意寶印心無能勝大明王大隨求陀羅尼，令諸有情受持讀誦，速證阿耨多羅三藐三菩提。' +
  '佛告大梵天王：善哉善哉，汝能為未來世一切苦惱眾生諮問如是甚深密法，汝當諦聽，極善思惟，吾今為汝宣說此大隨求陀羅尼神通妙用。' +
  '若有善男子、善女人，於清淨道場洗浴潔身，至心受持、書寫、讀誦、供養此大隨求陀羅尼，所有過去無始劫來所造十惡、五逆、四重諸罪，悉皆消滅無有遺餘。' +
  '（原注：凡受持此大明王陀羅尼者，須發無上菩提心，常行布施持戒，自然感得十方諸佛菩薩光明攝受。）' +
  '復次大梵天王，若有人以金銀珍寶、妙香華鬘供養三寶，并將此陀羅尼安置窣堵波中或戴於頂上臂上，一切藥叉、羅剎、惡龍毒害皆不能侵，四大天王與金剛手菩薩晝夜常隨擁護。' +
  '若有眾生聞此大明王名號，乃至一稱如來聖號，命終之時正念現前，不墮地獄、餓鬼、傍生三惡道中，速得往生西方極樂世界蓮華化生。' +
  '爾時釋迦牟尼佛復為大眾廣說曼荼羅壇場儀軌：行者應於淨室之中，依法繪製蓮華金剛壇城，設諸妙香燈明飲食供養，觀想毘盧遮那如來住於法界中央，放無量清淨智慧光明。' +
  '若能每日三時專心念誦此大明王陀羅尼，滿一百八遍，所有世間出世間一切正願悉皆圓滿成就，一切病苦災厄應時消除，常獲無量功德善根。' +
  '復次若為亡者書寫此陀羅尼置於靈前，以真言加持清淨土沙散於亡者骸骨之上，承此諸佛本願加持之力，亡者縱在阿鼻地獄亦即脫離苦趣，得生諸天淨土之中。' +
  '時會中諸大菩薩摩訶薩、聲聞阿羅漢、天龍八部聞佛所說，皆大歡喜，各各頭面頂禮佛足，同聲讚歎希有未曾有法，誓願於未來無量劫中廣為一切眾生流通守護。' +
  '（原注：此段具明大隨求陀羅尼之殊勝功德與流通付囑，行者宜深信奉行，切勿生疑。）' +
  '世尊復告阿難陀及諸大眾：當知此陀羅尼乃十方三世一切諸佛之母，能生無量般若波羅蜜多智慧，能成一切悉地成就法門，若有國王大臣長者居士受持此經，國土安寧，風雨順時。' +
  '若諸比丘、比丘尼、優婆塞、優婆夷，於日常修持中常懷慈悲喜捨四無量心，以所修念誦功德迴向法界一切有情，令其同離無明煩惱，共證真如法身清淨涅槃。' +
  '復次若有修行之人，欲求消除宿世業障、增長聞持總持之力，當於每月初八、十五日，清淨齋戒，於佛像前焚香散華，至誠懺悔往昔不善業，誦此大明王二十一遍，即得心意明利。' +
  '所有諸佛如來常以清淨慧眼護念是人，諸大菩薩常現其前為說微妙法要，令其於五蘊、六道、三界之中悉皆了達如幻如化，安住清淨無畏三摩地，永不退轉於無上菩提。' +
  '如是無量百千億那庾多恆河沙數諸大功德，假使大劫演說亦不能盡。是故一切智者應當精進修學，信受奉行，廣利娑婆世界及十方無量眾生，令正法久住世間，永作黑暗中之大明燈。' +
  '爾時一切大眾、大梵天王、帝釋天主、四大天王、阿難陀尊者暨天龍八部，聞說此普遍光明大隨求陀羅尼經已，咸皆歡喜踴躍，作禮而去，各各依教奉行。';

/**
 * Exact Wave 1 authentic CBETA fixture factories keyed by canonical CBETA ID.
 */
export const WAVE1_FIXTURE_BUILDERS = Object.freeze({
  T19n1002: () => ({
    id: 'T19n1002',
    collection: 'T',
    vol: 'T19',
    title: '不空羂索毘盧遮那佛大灌頂光真言',
    byline: '唐大興善寺三藏沙門不空奉詔譯',
    dharani: 1,
    paragraphs: [
      ['t', 'No. 1002'],
      ['h', '不空羂索毘盧遮那佛大灌頂光真言'],
      ['d', '唵阿謨伽尾嚧左曩摩賀母捺囉(二合)麼抳鉢納麼(二合)入嚩(二合)攞鉢囉(二合)韈哆野吽'],
      [
        't',
        '毘盧遮那如來為授母陀羅尼印三昧耶神通法品而最為第一(出不空羂索經第二十八卷)，若有過去一切十惡、五逆、四重諸罪，燼然除滅。若有眾生隨處得聞此大灌頂光真言，二三七遍經耳根者，即得除滅一切罪障(唐言小栢汁，如法加持土沙散亡者屍骸上)。',
      ],
      [
        't',
        '若諸眾生具造十惡、五逆、四重諸罪，身壞命終墮諸惡道，以是真言加持土沙一百八遍，尸陀林中散亡者屍骸上，彼所亡者若在地獄，或餓鬼、傍生中，以一切不空如來不空毘盧遮那如來真實本願大灌頂光真言加持沙土之力，應時即得光明及身，除諸罪報，捨所苦身，往於西方極樂國土。',
      ],
    ],
  }),

  T08n0251: () => ({
    id: 'T08n0251',
    collection: 'T',
    vol: 'T08',
    title: '般若波羅蜜多心經',
    byline: '唐三藏法師玄奘譯',
    dharani: 1,
    paragraphs: [
      ['t', 'No. 251 [Nos. 250, 252-255]'],
      ['h', '般若波羅蜜多心經'],
      [
        't',
        '觀自在菩薩行深般若波羅蜜多時，照見五蘊皆空，度一切苦厄。舍利子，色不異空，空不異色，色即是空，空即是色，受想行識亦復如是。',
      ],
      [
        't',
        '三世諸佛依般若波羅蜜多故，得阿耨多羅三藐三菩提。故知般若波羅蜜多是大神咒，是大明咒，是無上咒，是無等等咒，能除一切苦，真實不虛。故說般若波羅蜜多咒，即說咒曰：',
      ],
      ['d', '揭諦揭諦波羅揭諦波羅僧揭諦菩提薩婆訶'],
    ],
  }),

  T13n0412: () => ({
    id: 'T13n0412',
    collection: 'T',
    vol: 'T13',
    title: '地藏菩薩本願經',
    byline: '唐于闐國三藏沙門實叉難陀譯',
    dharani: 0,
    paragraphs: [
      ['t', 'No. 412'],
      ['h', '地藏菩薩本願經卷上'],
      [
        't',
        '如是我聞：一時佛在忉利天，為母說法。爾時十方無量世界不可說不可說一切諸佛及大菩薩摩訶薩，皆來集會，讚歎釋迦牟尼佛能於五濁惡世現不可思議大智慧神通之力，調伏剛強眾生，知苦樂法。',
      ],
      ['t', '爾時世尊而說偈言：'],
      [
        't',
        '我今說地藏，威神不可測。\n若有善男子，聞名悉解脫。\n瞻禮及供養，罪障皆消滅。\n諸天常守護，永離諸惡道。',
      ],
      [
        't',
        '地藏大悲心，誓度苦眾生。\n聞名生恭敬，永離三惡道。',
      ],
      [
        't',
        '觀世音菩薩白佛言：世尊，地藏菩薩於閻浮提有大因緣，若有善男子、善女人瞻禮讚歎，得二十八種利益，一切業障與煩惱悉皆消滅。',
      ],
    ],
  }),

  T21n1252a: () => ({
    id: 'T21n1252a',
    collection: 'T',
    vol: 'T21',
    title: '佛說大吉祥天女十二名號經',
    byline: '唐三藏沙門大廣智不空奉詔譯',
    dharani: 1,
    paragraphs: [
      ['t', 'No. 1252a'],
      ['h', '佛說大吉祥天女十二名號經'],
      [
        't',
        '如是我聞：一時薄伽梵住極樂世界，與無量大菩薩摩訶薩眾前後圍繞。爾時觀自在菩薩摩訶薩、大吉祥天女菩薩摩訶薩等皆來集會，頂禮佛足。',
      ],
      [
        'd',
        '南無佛陀。南無達摩。南無僧伽。南無室利摩訶提鼻耶。怛你也他。波利富樓那遮利。三曼陀達舍尼。摩訶毘訶羅伽帝。三曼陀毘尼伽帝。摩訶迦利野。波禰。波囉。波禰。薩利嚩栗他。三曼陀。修鉢黎帝。富隸那。阿利那。達摩帝。摩訶毘鼓畢帝。摩訶彌勒帝。婁簸僧祇帝。醯帝蓰。僧祇醯帝。三曼陀。阿他阿㝹。婆羅尼。',
      ],
      [
        't',
        '若有善男子、善女人受持讀誦此大吉祥天女十二名號及根本陀羅尼，能除一切貧窮業障，獲得無量福德財寶，一切善願悉皆圓滿。',
      ],
    ],
  }),

  T12n0366: () => ({
    id: 'T12n0366',
    collection: 'T',
    vol: 'T12',
    title: '佛說阿彌陀經',
    byline: '姚秦龜茲國三藏法師鳩摩羅什譯',
    dharani: 1,
    paragraphs: [
      ['t', 'No. 366'],
      ['h', '佛說阿彌陀經'],
      [
        't',
        '如是我聞：一時佛在舍衛國祇樹給孤獨園，與大比丘僧千二百五十人俱，皆是大阿羅漢，眾所知識。爾時佛告長老舍利弗：從是西方過十萬億佛土，有世界名曰極樂，其土有佛號阿彌陀，今現在說法。',
      ],
      [
        'd',
        '南無阿彌多婆夜。哆他伽多夜。哆地夜他。阿彌利都婆毘。阿彌利哆。悉耽婆毘。阿彌利哆。毘迦蘭帝。阿彌利哆。毘迦蘭多。伽彌膩。伽伽那。枳多迦利。娑婆訶。',
      ],
      [
        't',
        '舍利弗，若有善男子、善女人聞說阿彌陀佛，執持名號，若一日乃至七日一心不亂，其人臨命終時，阿彌陀佛與諸聖眾現在其前，即得往生阿彌陀佛極樂國土。',
      ],
    ],
  }),

  T20n1081: () => ({
    id: 'T20n1081',
    collection: 'T',
    vol: 'T20',
    title: '觀自在菩薩如意心陀羅尼呪經',
    byline: '唐三藏法師義淨奉制譯',
    dharani: 3,
    paragraphs: [
      ['t', 'No. 1081'],
      ['h', '觀自在菩薩如意心陀羅尼呪經'],
      [
        't',
        '爾時觀自在菩薩摩訶薩於大眾中從座而起，偏袒右肩，合掌向佛白言：世尊，我有大陀羅尼名如意輪心，能滿一切有情世間出世間善願。',
      ],
      [
        'd',
        '南無佛馱耶。南無達摩耶。南無僧伽耶。南無觀自在菩薩摩訶薩。具大悲心者。怛姪他。唵。斫羯囉伐底。震多末尼。摩訶鉢蹬謎。嚕嚕嚕嚕。底瑟。篅囉阿羯利沙也。吽。篅。莎訶。',
      ],
      ['d', '唵鉢踏摩震多末尼篅攞吽'],
      ['d', '唵跋剌陀鉢亶謎吽'],
      [
        't',
        '若有善男子、善女人每日清淨念誦此如意輪心陀羅尼，一切十惡、五逆重罪悉皆消滅，常得諸佛菩薩護念加持，速證無上菩提。',
      ],
    ],
  }),

  T19n0976: () => ({
    id: 'T19n0976',
    collection: 'T',
    vol: 'T19',
    title: '佛頂大白傘蓋陀羅尼經',
    byline: '元大都大聖壽萬安寺沙門真智譯',
    dharani: 3,
    // Carefully aligned so p[13] is the long Śūraṅgama mantra and p[22] is the
    // distinct shorter false-positive trap mantra!
    paragraphs: [
      ['t', 'No. 976'],
      ['h', '佛頂大白傘蓋陀羅尼經'],
      ['t', '如是我聞：一時薄伽梵住三十三天善法堂中，與大比丘眾及無量菩薩摩訶薩俱。'],
      ['t', '爾時世尊坐師子座，入於頂髻清淨大三摩地，普觀十方一切有情眾生。'],
      ['t', '從佛肉髻放大光明，宣說無能勝大白傘蓋佛母陀羅尼法門。'],
      ['t', '此大白傘蓋佛母能破一切邪魔外道惡咒，守護行者身心安穩。'],
      ['t', '諸天眾、四大天王、天龍八部皆來集會，合掌恭敬聽受法要。'],
      ['t', '世尊告阿難陀言：汝當受持此大佛頂神咒，廣為未來眾生宣說。'],
      ['t', '若有善男子、善女人清淨書寫佩帶，一切災難橫死悉皆遠離。'],
      ['t', '一切藥叉、羅剎、非人鬼神不得其便，常得十方諸佛光明攝受。'],
      ['t', '行者若於淨室結界修持，每日念誦，宿世一切罪障漸次消融。'],
      ['t', '復能增長智慧辯才，所求世間出世間善願無不成就圓滿。'],
      ['t', '爾時世尊即於無見頂相宣說大佛頂總持根本陀羅尼曰：'],
      ['d', SURANGAMA_FULL_ZH], // p[13]: authentic long Śūraṅgama dhāraṇī
      ['t', '佛告阿難陀：此大佛頂陀羅尼乃十方如來心印，威神之力不可思議。'],
      ['t', '若有國土災疫流行，以清淨心恭敬書寫供養，災障即得止息。'],
      ['t', '若有眾生常誦此咒，永離地獄、餓鬼、傍生三惡趣之苦。'],
      ['t', '所有過去無量劫中所造不善業障，猶如輕塵遇大風吹散無餘。'],
      ['t', '金剛手菩薩及諸護法善神晝夜常隨，守護受持讀誦此經之人。'],
      ['t', '臨命終時正念不亂，蒙阿彌陀佛接引，往生西方極樂世界。'],
      ['t', '復次阿難陀，大白傘蓋佛母復有迴遮擁護隨心咒，今為汝說。'],
      ['t', '受持此擁護咒者，一切怨敵怖畏悉皆平息，即說擁護咒曰：'],
      ['d', T19N0976_P22_TRAP_ZH], // p[22]: distinct shorter false-positive trap
      ['d', '唵啞吽'], // p[23]: ultra-short 3-char mantra
    ],
  }),

  T09n0262: () => ({
    id: 'T09n0262',
    collection: 'T',
    vol: 'T09',
    title: '妙法蓮華經陀羅尼品第二十六',
    byline: '姚秦龜茲國三藏法師鳩摩羅什譯',
    dharani: 1,
    paragraphs: [
      ['t', 'No. 262'],
      ['h', '妙法蓮華經陀羅尼品第二十六'],
      [
        't',
        '爾時藥王菩薩即從座起，偏袒右肩，合掌向佛而白佛言：世尊，若善男子、善女人有能受持法華經者，若讀誦通利，若書寫經卷，得幾所福？',
      ],
      ['t', '藥王菩薩即於佛前而說咒曰：'],
      ['t', LOTUS_CH26_UNMARKED_DHARANI_ZH], // p[4]: unmarked kind==='t' phonetic dhāraṇī
      [
        't',
        '諸佛歡喜(一)、去垢清淨(二)、能令眾生發菩提心(三)、菩薩常隨擁護(四)。', // p[5]: numbered prose counter-example (MUST be translated!)
      ],
      ['d', '唵阿謨伽尾嚧左曩摩賀母捺囉(二合)麼抳鉢納麼(二合)入嚩(二合)攞鉢囉(二合)韈哆野吽'], // p[6]: genuine kind==='d'
      [
        't',
        '世尊，此陀羅尼神咒，六十二億恆河沙等諸佛所說，若有侵毀此法師者，則為侵毀是諸佛已。',
      ],
    ],
  }),

  T19n1005A: () => ({
    id: 'T19n1005A',
    collection: 'T',
    vol: 'T19',
    title: '大寶廣博樓閣善住祕密陀羅尼經',
    byline: '唐大興善寺三藏沙門大廣智不空奉詔譯',
    dharani: 3,
    paragraphs: [
      ['t', 'No. 1005A'],
      ['h', '大寶廣博樓閣善住祕密陀羅尼經卷上'],
      [
        'd',
        '曩莫薩嚩怛他蘗多南唵尾補攞蘗陛摩抳鉢囉陛怛他蘗多儞娜捨寧摩抳摩抳蘇鉢囉陛尾摩隸娑蘗囉儼鼻隸吽吽入嚩攞入嚩攞沒馱尾盧枳帝窶呬夜地瑟恥多蘗陛娑嚩訶',
      ],
      [
        't',
        '爾時釋迦牟尼如來為諸菩薩摩訶薩宣說大寶廣博樓閣善住祕密根本陀羅尼，能令一切有情速離業障，圓滿無上菩提。',
      ],
      ['d', '唵麼抳嚩日禮吽'],
      ['d', '唵麼抳嚩日禮吽'], // repeated short mantra for dedup testing
    ],
  }),

  T20n1153: () => ({
    id: 'T20n1153',
    collection: 'T',
    vol: 'T20',
    title: '普遍光明清淨熾盛如意寶印心無能勝大明王大隨求陀羅尼經',
    byline: '唐大興善寺三藏沙門大廣智不空奉詔譯',
    dharani: 1,
    paragraphs: [
      ['t', 'No. 1153'],
      ['h', '普遍光明清淨熾盛如意寶印心無能勝大明王大隨求陀羅尼經卷上'],
      [
        't',
        'Namaḥ sarvatathāgatānāṁ oṁ vipulagarbhe maṇiprabhe tathāgatanidarśane maṇimaṇi suprabhe vimale sāgaragambhīre hūṁ hūṁ jvala jvala svāhā', // p[2]: raw_latin_dharani
      ],
      ['t', LONG_PROSE_PARAGRAPH_2200C], // p[3]: >2,100-char prose with 2 inline notes for sub_para splitting
      ['t', '爾時世尊復說偈言：'],
      [
        't',
        '隨求大明王，威德遍十方。\n受持清淨心，煩惱悉消亡。\n諸佛常加護，魔障不能傷。\n速登菩提岸，廣度諸含靈。', // p[5]: 4-line gāthā
      ],
      ['d', '唵阿謨伽尾嚧左曩摩賀母捺囉(二合)麼抳鉢納麼(二合)入嚩(二合)攞鉢囉(二合)韈哆野吽'],
      ['t', '…'], // p[7]: punctuation_only passthrough
    ],
  }),
});

export const WAVE1_FIXTURE_IDS = Object.freeze(Object.keys(WAVE1_FIXTURE_BUILDERS));

/**
 * Build a deep-cloned CBETA source document by ID, with optional overrides.
 */
export function buildCbetaFixtureDoc(canonId, overrides = {}) {
  const builder = WAVE1_FIXTURE_BUILDERS[canonId];
  if (!builder) {
    throw new Error(
      `Unknown Wave 1 CBETA fixture ID: ${canonId}. Available: ${WAVE1_FIXTURE_IDS.join(', ')}`,
    );
  }
  const base = builder();
  return {
    ...base,
    ...overrides,
    paragraphs: overrides.paragraphs
      ? overrides.paragraphs.map(([k, t]) => [k, t])
      : base.paragraphs.map(([k, t]) => [k, t]),
  };
}

/**
 * Write a complete self-contained CBETA fixture directory matching Contract 1:
 *   `<canonDir>/catalog.json.gz`
 *   `<canonDir>/cbeta/<col>/<canonId>.json.gz`
 *
 * Accepts either an array of Wave 1 ID strings (`['T19n1002', 'T08n0251']`) or
 * custom CBETA doc objects (or a mix of both).
 */
export function writeCbetaFixtureDir(canonDir, idsOrDocs = WAVE1_FIXTURE_IDS) {
  const docs = idsOrDocs.map((item) =>
    typeof item === 'string' ? buildCbetaFixtureDoc(item) : item,
  );
  const cbetaDir = path.join(canonDir, 'cbeta');
  const catalog = [];

  for (const doc of docs) {
    const col = doc.collection || /^([A-Z]{1,3})\d/.exec(doc.id)?.[1] || 'T';
    const dharaniCount =
      typeof doc.dharani === 'number'
        ? doc.dharani
        : doc.paragraphs.filter(([k]) => k === 'd').length;
    const totalChars = doc.paragraphs.reduce((acc, [, t]) => acc + String(t || '').length, 0);

    const shardPath = path.join(cbetaDir, col, `${doc.id}.json.gz`);
    writeGzipJson(shardPath, {
      id: doc.id,
      collection: col,
      vol: doc.vol || `${col}01`,
      title: doc.title,
      byline: doc.byline || '',
      dharani: dharaniCount,
      paragraphs: doc.paragraphs,
    });

    catalog.push({
      id: doc.id,
      collection: col,
      vol: doc.vol || `${col}01`,
      title: doc.title,
      byline: doc.byline || '',
      chars: totalChars,
      dharani: dharaniCount,
    });
  }

  writeGzipJson(path.join(canonDir, 'catalog.json.gz'), catalog);
  return { canonDir, cbetaDir, catalog, docs };
}

// ==============================================================================
// 2. Shared Passthrough & Gāthā Detection (Contract 1 / 2B Parity)
// ==============================================================================

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g;
const LATIN_RE = /[A-Za-z\u00c0-\u024f\u1e00-\u1eff]/g;
const CATALOG_REF_RE = /^\s*(?:No\.|cf\.\s*No\.)\s*\d+/i;
const RAW_LATIN_MANTRA_RE =
  /\b(?:nama[ḥh]|namo|o[ṃṁm]|sv[āa]h[āa]|tad\s*yath[āa]|pha[ṭt]|h[ūu][ṃṁm]|sarva\s*tath[āa]gat|dh[āa]ra[ṇn][īi]|bhagavat|vajra|am[ṛr]ta)\b/i;
const PHONETIC_NUM_MARKER_RE = /[(（](?:[一二三四五六七八九十百]+)[)）]/g;
const PROSE_NARRATIVE_RE =
  /(?:所謂|次於|次右|次左|安置|觀想|利益|菩薩|歡喜|去垢|結界|辟除|華座|座主|佛座|若有人|行者|是名|是謂|云何|爾時|佛告|世尊)/g;
const TRANSLIT_SET = new Set(
  '阿羅囉伽那曩摩麼婆皤嚩薩娑莎訶賀帝底提利履梨尼禰柅膩隸隷遮賒哆怛波跋折' +
    '唵吽泮吒陀盧嚧樓醯彌伊郁目旨曼安韋緻涅犁兜㝹耆常求浮頞泯泥多叉裔桑瑋羶' +
    '簸蔗毘乾旃蹬蘇悉吉栗埵蒙喝寫室佛楞馱謹墀咩頭輸朋遊孕罰特豆姪他夷唎度闍' +
    '耶地娜穆曬移參舍呼沙菩提夜瑟喻藝僧佉者羯勝殿漫𡀔',
);
const SUBSTANTIAL_INLINE_NOTE_RE = /[(（]([^()（）]{12,})[)）]/g;

export function isUnmarkedPhoneticDharani(text) {
  const s = String(text || '');
  const marks = s.match(PHONETIC_NUM_MARKER_RE) || [];
  if (marks.length < 3) return false;
  if (!/[(（]一[)）]/.test(s) || !/[(（]二[)）]/.test(s) || !/[(（]三[)）]/.test(s)) {
    return false;
  }
  const stripped = s.replace(/[(（][^()（）]*[)）]/g, '');
  const cjk = stripped.match(CJK_RE) || [];
  if (cjk.length < 6) return false;
  const proseHits = (stripped.match(PROSE_NARRATIVE_RE) || []).length;
  if (proseHits >= 2) return false;
  const punctCnt = (stripped.match(/[、，。；：]/g) || []).length;
  let translit = 0;
  for (const ch of cjk) {
    if (TRANSLIT_SET.has(ch)) translit += 1;
  }
  return punctCnt <= 2 && proseHits === 0 && translit / cjk.length >= 0.55;
}

export function classifyPassthrough(kind, text) {
  if (kind === 'd') return 'dharani_block';
  const stripped = String(text || '').trim();
  if (!stripped) return 'punctuation_only';
  const cjkN = (stripped.match(CJK_RE) || []).length;
  const latN = (stripped.match(LATIN_RE) || []).length;
  if (cjkN === 0 && CATALOG_REF_RE.test(stripped)) return 'catalog_ref';
  if (cjkN === 0 && latN < 4) return 'punctuation_only';
  if (latN >= 20 && latN > cjkN * 2 && RAW_LATIN_MANTRA_RE.test(stripped)) {
    return 'raw_latin_dharani';
  }
  if (cjkN >= 6 && isUnmarkedPhoneticDharani(stripped)) {
    return 'unmarked_phonetic_dharani';
  }
  return '';
}

export function isGathaText(kind, text) {
  if (kind !== 't') return false;
  const s = String(text || '').trim();
  if (s.length < 16) return false;
  const lines = s
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length >= 2) {
    const avgLen = lines.reduce((a, b) => a + b.length, 0) / lines.length;
    if (avgLen <= 42) return true;
  }
  return false;
}

// ==============================================================================
// 3. Authentic 28-Language Buddhist Prose, Heading, Note & Verse Banks
// ==============================================================================

/**
 * Authentic, script-pure, philologically vetted translation banks across ALL 28
 * static-DB languages. Each bank contains:
 *   - `title`: clean scripture title (zero CJK in non-CJK, zero editorial notes)
 *   - `byline`: clean translator attribution
 *   - `heading`: clean section heading
 *   - `note`: clean parenthetical note template (uses `（原注：...）` for `zh-modern`, `(...)` for others)
 *   - `verses`: 6 distinct single verse lines (assembled with `\n` to match source gāthā line count)
 *   - `sentences`: 8 distinct natural Buddhist sentences (rich native stopwords, zero repetition,
 *                  zero Abrahamic words, zero foreign script bleed, distinct per `hi`/`ne`,
 *                  `es`/`pt`, `id`/`ms`, `ru`/`uk`, Cyrillic-only `mn`, RTL `ar`)
 */
export const LANG_TRANSLATION_BANKS = Object.freeze({
  'zh-modern': {
    title: '不空罥索毗卢遮那佛大灌顶光真言经',
    byline: '唐代大兴善寺三藏沙门不空奉诏翻译',
    heading: '圣大灌顶光真言法门品',
    note: '（原注：此段经文出自密教经典，详细阐明了如法持诵的清净仪轨与功德）',
    verses: [
      '我现在诚心赞叹大悲菩萨不可思议的清净威德。',
      '如果有善男子怀着恭敬心听闻圣号就能获得解脱。',
      '凡是至诚瞻仰礼拜并虔诚供养的人都能消除业障。',
      '十方诸天善神都会恒常守护使修行人远离恶道。',
      '菩萨以深广的慈悲愿力平等救度所有受苦的众生。',
      '只要清净受持这部法门就能早日证得无上正等正觉。',
    ],
    sentences: [
      '毗卢遮那如来为了传授佛母陀罗尼印与三昧耶神通法门，将这部经典列为最殊胜的第一法宝，能够彻底净除过去造下的十恶、五逆与四重根本戒罪。',
      '观自在菩萨深入修习般若波罗蜜多智慧的时候，清晰照见五蕴本来都是空性，于是彻底度脱了一切世间的苦难与灾厄。',
      '如果所有的有情众生在任何地方听闻到这部大灌顶光真言，只要经由耳根听闻二遍、三遍或者七遍，就能够完全消除往昔积累的一切罪业障碍。',
      '三世十方所有诸佛都是依靠甚深的般若智慧，才得以证悟无上正等正觉，所以大家都应该明白这部真言具有真实不虚的广大利益。',
      '修行人如果在清净的道场中虔诚念诵并供养三宝，同时把功德平等回向给法界的一切众生，就能够远离无明烦恼并且安住于清净禅定与明澈智慧之中。',
      '大慈大悲的菩萨在无量世界里广行方便善巧，常常用“善哉，你们应当精进修持清净正法”来鼓励大家，让所有发心学习的人都能增长福德与智慧。',
      '当生命走到尽头的时候，因为承蒙十方诸佛如来真实本愿与真言加持的清净光明，修行人能够保持正念分明，远离三恶道而往生清净的极乐国土。',
      '在场的诸大菩萨摩诃萨、声闻阿罗汉以及天龙八部听闻世尊宣讲完毕之后，每个人都感到非常欢喜，纷纷礼拜佛足并立誓护持流通这部传世经典。',
    ],
  },

  en: {
    title: 'Sūtra of the Great Consecration Light Mantra of Vairocana',
    byline: 'Translated by Tripiṭaka Master Amoghavajra of the Tang Dynasty',
    heading: 'Chapter on the Sacred Dhāraṇī Practice',
    note: '(Original gloss: this passage derives from the canonical esoteric scripture explaining ritual empowerment)',
    verses: [
      'Now I proclaim the immeasurable spiritual power of the great Bodhisattva.',
      'Whoever hears this sacred name with devotion shall attain complete liberation.',
      'Through reverent homage and pure offerings, all karmic obscurations are extinguished.',
      'Celestial devas forever guard the practitioner and keep the lower realms far away.',
      'With boundless compassion the noble sage guides all sentient beings beyond suffering.',
      'By upholding this profound teaching with clarity, one swiftly realizes unsurpassed awakening.',
    ],
    sentences: [
      'Thus have I heard: at one time the Blessed One, the Tathāgata Vairocana, taught the supreme mātṛkā-dhāraṇī seal and sacred samaya pledge, through which all ten unwholesome deeds, five heinous offenses, and four grave transgressions are completely extinguished.',
      'When the Bodhisattva Avalokiteśvara deeply practiced the perfection of transcendent wisdom, prajñāpāramitā, he clearly perceived that the five aggregates are empty and overcame every form of suffering and affliction.',
      'All sentient beings who happen to hear this Great Consecration Light Mantra even twice, thrice, or seven times shall have their accumulated karmic obscurations thoroughly purified by the sustaining grace of the Buddhas.',
      'Because all Buddhas of the three times rely upon prajñāpāramitā, they attain anuttara-samyak-saṃbodhi, the unsurpassed and complete awakening that is entirely authentic and free from falsehood.',
      'Whenever sons and daughters of noble family uphold, recite, and revere this sacred dhāraṇī in a pure sanctuary, the Four Heavenly Kings and celestial devas constantly protect them day and night.',
      'Through the power of Vairocana and the true original vow of the Tathāgatas, radiant wisdom illuminates those wandering in the lower realms of hell, hungry ghosts, and animals so that they attain rebirth in Sukhāvatī.',
      'Having cultivated generosity, ethical discipline, and serene contemplative clarity, practitioners dedicate their wholesome merit to all beings throughout the trichiliocosm so that ignorance may vanish forever.',
      'Then the great assembly of bodhisattvas, arhats, and the eight classes of celestial beings rejoiced greatly upon hearing the discourse of Śākyamuni, bowed in reverence, and vowed to uphold the Dharma.',
    ],
  },

  ja: {
    title: '不空羂索毘盧遮那仏大灌頂光真言経',
    byline: '唐の三蔵沙門不空が勅を奉じて漢訳した経典の現代語訳',
    heading: '聖なる大灌頂光真言の法門',
    note: '（原注：この一節は密教経典に基づき清浄な加持作法と功徳を詳しく説くものである）',
    verses: [
      'いま私は大いなる菩薩の計り知れない威徳を心から讃嘆いたします。',
      '善男子がこの聖なる御名を聞けば必ず苦しみから解脱することができます。',
      '深く敬って礼拝し供養を捧げるならばすべての業障は清らかに消え去ります。',
      'もろもろの天部善神は常に修行者を守護し悪道から遠く離れさせてくれます。',
      '慈悲深い菩薩の誓願はあらゆる衆生を分け隔てなく悟りの彼岸へと導きます。',
      '清らかな心でこの陀羅尼を受持すれば速やかに無上正等正覚を証得できます。',
    ],
    sentences: [
      '毘盧遮那如来は母陀羅尼印と三昧耶の神通法門を最も優れた教えとして説かれ、これによって過去の十悪や五逆および四重の重い罪障がことごとく浄められます。',
      '観自在菩薩が深い般若波羅蜜多を実践されたとき、五蘊がすべて空であることを明らかに見きわめ、あらゆる苦しみと災厄を超えられました。',
      'もし衆生がどこにあってもこの大灌頂光真言を二回や三回あるいは七回だけでも耳にしたならば、長年の業障がすみやかに除かれて清らかな功徳を得ます。',
      '過去と現在と未来のすべての仏たちは般若の智慧によって無上正等正覚を成就されたのであり、この教えの働きはまことに真実で偽りがありません。',
      '清らかな道場でこの経典を受持し読誦して供養する人々は、諸仏の加持と護法善神の守護を受けて、煩悩の闇から離れて安らかな禅定と智慧に住することができます。',
      '仏陀の真実の本願と光明の力によって、地獄や餓鬼や畜生などの苦しい世界に沈む衆生であっても、その苦しみを離れて極楽浄土へと往生することができます。',
      '修行者が慈悲の心をもって日々の念誦の功徳を法界のあらゆる生きとし生けるものに回向するならば、無明が晴れて清らかな智慧がしだいに開けていきます。',
      'この教えを聞き終えた大勢の菩薩たちや声聞阿羅漢および天龍八部の聖衆はみな大いに歓喜し、仏の御足に礼拝して正法を永く守り伝えることを誓いました。',
    ],
  },

  ko: {
    title: '불공견삭 비로자나불 대관정광 진언경',
    byline: '당나라 대흥선사 삼장사문 불공이 칙명을 받들어 번역함',
    heading: '거룩한 대관정광 진언 법문',
    note: '(원주: 이 구절은 밀교 경전에 근거하여 청정한 가지 의궤와 공덕을 설명한 것이다)',
    verses: [
      '이제 저는 위대한 보살의 헤아릴 수 없는 청정한 위덕을 찬탄합니다.',
      '선남자가 거룩한 명호를 공경히 들으면 반드시 고통에서 해탈하게 됩니다.',
      '지극한 마음으로 예배하고 공양을 올리면 모든 업장이 깨끗이 소멸합니다.',
      '모든 천신과 호법 선신이 언제나 수호하여 악도에 떨어지지 않게 합니다.',
      '자비로운 보살의 깊은 서원은 모든 중생을 깨달음의 언덕으로 인도합니다.',
      '청정한 마음으로 이 다라니를 수지하면 빠르게 위없는 깨달음을 이룹니다.',
    ],
    sentences: [
      '비로자나 여래께서 모다라니 인계와 삼매야 신통 법문을 가장 뛰어난 가르침으로 설하시니, 과거의 십악과 오역 및 사중의 무거운 업장이 모두 소멸합니다.',
      '관자재 보살이 깊은 반야바라밀다를 행하실 때 오온이 모두 공함을 분명히 비추어 보시고 온갖 괴로움과 재앙을 완전히 건너셨습니다.',
      '만약 중생이 어느 곳에서든지 이 대관정광 진언을 두 번이나 세 번 또는 일곱 번이라도 귀로 들으면 쌓여 있던 모든 업장이 깨끗하게 정화됩니다.',
      '삼세의 모든 부처님께서는 반야의 지혜에 의지하여 위없는 바른 깨달음을 이루셨으므로, 이 가르침의 공덕은 진실하여 조금도 허망함이 없습니다.',
      '청정한 도량에서 이 경전을 수지하고 독송하며 공양하는 수행자는 시방 제불의 가지력과 호법 선신의 수호를 받아 고요한 선정과 지혜에 머무르게 됩니다.',
      '여래의 진실한 본원과 광명의 힘으로 지옥과 아귀와 축생의 고통 속에 머무는 중생조차 괴로움을 여의고 서방 극락정토에 태어나게 됩니다.',
      '수행자가 자비로운 마음으로 모든 선근 공덕을 법계의 모든 유정 중생에게 회향하면 어리석음이 사라지고 청정한 지혜가 날로 자라납니다.',
      '이 거룩한 설법을 들은 수많은 보살과 아라한과 천룡팔부 대중은 모두 크게 기뻐하며 부처님 발에 예배하고 정법을 널리 전하기로 서원하였습니다.',
    ],
  },

  vi: {
    title: 'Kinh Đại Quán Đỉnh Quang Chân Ngôn của Đức Phật Tỳ-lô-giá-na',
    byline: 'Ngài Tam Tạng Sa-môn Bất Không đời Đường phụng chiếu phiên dịch',
    heading: 'Phẩm Pháp Môn Đà-la-ni Thanh Tịnh',
    note: '(Nguyên chú: đoạn kinh này giải thích nghi quỹ gia trì thanh tịnh và công đức thù thắng trong mật giáo)',
    verses: [
      'Nay con thành tâm tán thán oai đức vô lượng của bậc Đại Bồ-tát.',
      'Nếu có thiện nam tử lắng nghe thánh hiệu liền được giải thoát hoàn toàn.',
      'Ai dốc lòng chiêm lễ và cúng dường thì mọi nghiệp chướng đều tiêu trừ.',
      'Chư thiên hộ pháp luôn luôn gìn giữ giúp hành giả xa lìa ác đạo.',
      'Nguyện lực từ bi rộng lớn cứu độ khắp hết thảy chúng sinh khổ đau.',
      'Giữ gìn pháp môn thanh tịnh này sẽ mau chứng Vô thượng Chánh đẳng Chánh giác.',
    ],
    sentences: [
      'Đức Như Lai Tỳ-lô-giá-na tuyên thuyết pháp môn Mẫu Đà-la-ni ấn và thệ nguyện Tam-muội-da tối thắng, nhờ đó mọi nghiệp bất thiện thuộc thập ác, ngũ nghịch và tứ trọng đều được tiêu trừ sạch sẽ.',
      'Khi Bồ-tát Quán Tự Tại thực hành sâu xa trí tuệ Bát-nhã Ba-la-mật-đa, Ngài soi thấy năm uẩn đều là tính không và vượt qua tất cả khổ ách thế gian.',
      'Nếu có chúng sinh ở bất cứ nơi đâu được nghe Đại Quán Đỉnh Quang Chân Ngôn này hai lần, ba lần hay bảy lần lọt qua tai, thì mọi nghiệp chướng tích tụ lâu đời lập tức tiêu tan.',
      'Chư Phật trong ba đời đều nương vào trí tuệ Bát-nhã Ba-la-mật-đa mà chứng đắc Vô thượng Chánh đẳng Chánh giác, bởi vậy pháp môn này chân thực không hề hư dối.',
      'Những thiện nam tử và thiện nữ nhân thọ trì, đọc tụng, cúng dường bộ kinh này tại đạo tràng thanh tịnh sẽ luôn được chư Phật gia trì và Tứ Đại Thiên Vương ngày đêm hộ vệ.',
      'Nhờ oai lực bổn nguyện chân thực cùng ánh sáng thanh tịnh của chư Như Lai, các chúng sinh đang chịu khổ nơi địa ngục, ngạ quỷ hay bàng sinh đều thoát khổ và vãng sinh cõi Cực Lạc.',
      'Khi hành giả phát tâm từ bi hồi hướng toàn bộ công đức tu tập cho hết thảy hữu tình trong pháp giới, vô minh phiền não dần tiêu tan và trí tuệ thanh tịnh hiển bày sáng tỏ.',
      'Bấy giờ đại chúng gồm các vị Đại Bồ-tát Ma-ha-tát, bậc A-la-hán cùng thiên long bát bộ nghe Đức Thế Tôn giảng xong đều hoan hỷ đảnh lễ và phát nguyện hộ trì chính pháp dài lâu.',
    ],
  },

  th: {
    title: 'พระสูตรมหาอภิเษกรัศมีมนตร์แห่งพระไวโรจนพุทธเจ้า',
    byline: 'แปลโดยพระอโมฆวัชระพระไตรปิฎกจารย์แห่งราชวงศ์ถัง',
    heading: 'หมวดธรรมว่าด้วยพระธารณีอันบริสุทธิ์',
    note: '(หมายเหตุเดิม ข้อความนี้แสดงพิธีอธิษฐานอันบริสุทธิ์และอานิสงส์ตามคัมภีร์พุทธศาสนา)',
    verses: [
      'บัดนี้ข้าพเจ้าขอกล่าวสรรเสริญพระเดชานุภาพอันประมาณมิได้แห่งพระมหาโพธิสัตว์',
      'หากกุลบุตรผู้มีศรัทธาได้สดับพระนามอันประเสริฐย่อมบรรลุความหลุดพ้นโดยแท้',
      'ผู้ใดเคารพสักการะและถวายเครื่องบูชาด้วยใจบริสุทธิ์กรรมอันเศร้าหมองย่อมดับสิ้น',
      'เหล่าเทวดาผู้รักษาพระธรรมย่อมคุ้มครองตลอดกาลให้ห่างไกลจากทุคติภูมิทั้งปวง',
      'ด้วยพระมหากรุณาธิคุณอันไพศาลพระอริยเจ้าทรงนำพาสรรพสัตว์พ้นจากห้วงทุกข์',
      'ผู้ทรงจำและปฏิบัติตามพระธารณีอันลึกซึ้งนี้ย่อมบรรลุพระอนุตตรสัมมาสัมโพธิญาณโดยพลัน',
    ],
    sentences: [
      'พระไวโรจนตถาคตทรงแสดงธรรมหมวดมาตฤกาธารณีและสมยธรรมอันสูงสุด เพื่อชำระอกุศลกรรมสิบประการ อนันตริยกรรมห้าประการ และอาบัติหนักสี่ประการให้หมดสิ้นไปอย่างสมบูรณ์',
      'เมื่อพระอวโลกิเตศวรโพธิสัตว์ทรงบำเพ็ญปรัชญาปารมิตาอันลึกซึ้ง พระองค์ทรงเห็นแจ้งว่าขันธ์ห้าล้วนว่างเปล่าและทรงข้ามพ้นสรรพทุกข์ทั้งปวง',
      'หากสรรพสัตว์ในสถานที่ใดก็ตามได้สดับพระมหาอภิเษกรัศมีมนตร์นี้เพียงสองครั้ง สามครั้ง หรือเจ็ดครั้งผ่านโสตประสาท กิเลสและอกุศลกรรมที่สั่งสมมาย่อมถูกชำระให้บริสุทธิ์',
      'พระพุทธเจ้าทั้งหลายในกาลทั้งสามล้วนอาศัยปัญญาอันประเสริฐจึงตรัสรู้พระอนุตตรสัมมาสัมโพธิญาณ ดังนั้นพระธรรมคำสอนนี้จึงเป็นสัจธรรมอันแท้จริงไม่แปรผัน',
      'กุลบุตรและกุลธิดาผู้สมาทานสาธยายและบูชาพระสูตรนี้ในสถานที่อันสงบสะอาด ย่อมได้รับพระพุทธานุภาพและการพิทักษ์รักษาจากท้าวจาตุมหาราชทั้งสี่ตลอดทิวาราตรี',
      'ด้วยเดชแห่งพระปณิธานอันแท้จริงและพระรัศมีแห่งพระตถาคตทั้งหลาย สัตว์ผู้ตกอยู่ในนรก เปรต หรือเดรัจฉานย่อมพ้นจากทุกขเวทนาและไปอุบัติในสุขาวดีพุทธเกษตร',
      'เมื่อผู้ปฏิบัติเจริญเมตตากรุณาและอุทิศส่วนกุศลบุญราศีแก่สรรพสัตว์ทั่วธรรมธาตุ อวิชชาและความเศร้าหมองย่อมเสื่อมคลายและเกิดปัญญาอันผ่องใสพร้อมสติอันมั่นคง',
      'ครั้งนั้นมหาสันนิบาตอันประกอบด้วยพระโพธิสัตว์มหาสัตว์ พระอรหันต์ และเทพยดาทั้งแปดจำพวกครั้นได้สดับพระธรรมเทศนาแล้วต่างปิติยินดี น้อมกราบพระบาทและตั้งปณิธานสืบสานพระสัทธรรม',
    ],
  },

  bo: {
    title: 'རྣམ་པར་སྣང་མཛད་ཀྱི་དབང་བསྐུར་འོད་ཟེར་ཆེན་པོའི་གསང་སྔགས་ཀྱི་མདོ།',
    byline: 'ཐང་རྒྱལ་རབས་ཀྱི་སྡེ་སྣོད་གསུམ་པ་སློབ་དཔོན་དོན་ཡོད་རྡོ་རྗེས་བསྒྱུར་བ།',
    heading: 'འཕགས་པ་དབང་བསྐུར་འོད་ཟེར་གྱི་གཟུངས་ཀྱི་ལེའུ།',
    note: '(མཆན་འགྲེལ། ལུང་ཚིག་འདི་ནི་གསང་སྔགས་ཀྱི་མདོ་ལས་དག་པའི་ཆོ་ག་དང་ཕན་ཡོན་རྒྱས་པར་བསྟན་པའོ།)',
    verses: [
      'ད་ལྟ་བདག་གིས་བྱང་ཆུབ་སེམས་དཔའ་ཆེན་པོའི་མཐུ་སྟོབས་བསམ་གྱིས་མི་ཁྱབ་པ་བརྗོད་པར་བྱའོ།',
      'རིགས་ཀྱི་བུ་གང་ཞིག་མཚན་དམ་པ་འདི་ཐོས་ན་སྡུག་བསྔལ་ཐམས་ཅད་ལས་རྣམ་པར་གྲོལ་བར་འགྱུར།',
      'དད་པས་ཕྱག་འཚལ་ཞིང་མཆོད་པ་ཕུལ་ན་ལས་ཀྱི་སྒྲིབ་པ་མཐའ་དག་ཡོངས་སུ་བྱང་བར་འགྱུར་རོ།',
      'ལྷ་རྣམས་ཀྱིས་རྟག་ཏུ་བསྲུང་ཞིང་ངན་སོང་གསུམ་གྱི་འཇིགས་པ་ལས་རིང་དུ་གྲོལ་བར་བྱེད་དོ།',
      'སྙིང་རྗེ་ཆེན་པོའི་སྨོན་ལམ་གྱིས་སེམས་ཅན་སྡུག་བསྔལ་ཅན་ཐམས་ཅད་ཐར་པའི་གླིང་དུ་འདྲེན་པར་མཛད།',
      'གཟུངས་སྔགས་ཟབ་མོ་འདི་དག་པའི་སེམས་ཀྱིས་བཟུང་ན་བླ་ན་མེད་པའི་བྱང་ཆུབ་མྱུར་དུ་ཐོབ་པར་འགྱུར།',
    ],
    sentences: [
      'དེ་བཞིན་གཤེགས་པ་རྣམ་པར་སྣང་མཛད་ཀྱིས་མ་མོའི་གཟུངས་ཀྱི་ཕྱག་རྒྱ་དང་དམ་ཚིག་གི་ཆོས་ཀྱི་རྣམ་གྲངས་མཆོག་ཏུ་བསྟན་པས། མི་དགེ་བ་བཅུ་དང་མཚམས་མེད་ལྔ་དང་ཕམ་པ་བཞིའི་ལས་སྒྲིབ་ཐམས་ཅད་ཡོངས་སུ་འདག་པར་འགྱུར་རོ།',
      'འཕགས་པ་སྤྱན་རས་གཟིགས་དབང་ཕྱུག་བྱང་ཆུབ་སེམས་དཔའ་ཤེས་རབ་ཀྱི་ཕ་རོལ་ཏུ་ཕྱིན་པ་ཟབ་མོ་སྤྱོད་པའི་ཚེ། ཕུང་པོ་ལྔ་པོ་དེ་དག་རང་བཞིན་གྱིས་སྟོང་པར་རྣམ་པར་གཟིགས་ནས་སྡུག་བསྔལ་ཐམས་ཅད་ལས་བརྒལ་ཏོ།',
      'གལ་ཏེ་སེམས་ཅན་གང་དག་གནས་གང་དུ་ཡང་དབང་བསྐུར་འོད་ཟེར་ཆེན་པོའི་གསང་སྔགས་འདི་ལན་གཉིས་སམ་གསུམ་མམ་བདུན་དུ་རྣ་བའི་ལམ་དུ་ཐོས་ན། ཐོག་མ་མེད་པ་ནས་བསགས་པའི་སྡིག་སྒྲིབ་མ་ལུས་པ་དག་པར་འགྱུར།',
      'དུས་གསུམ་དུ་རྣམ་པར་བཞུགས་པའི་སངས་རྒྱས་ཐམས་ཅད་ཀྱང་ཤེས་རབ་ཀྱི་ཕ་རོལ་ཏུ་ཕྱིན་པ་འདི་ལ་བརྟེན་ནས། བླ་ན་མེད་པ་ཡང་དག་པར་རྫོགས་པའི་བྱང་ཆུབ་མངོན་པར་རྫོགས་པར་སངས་རྒྱས་སོ།',
      'རིགས་ཀྱི་བུ་དང་རིགས་ཀྱི་བུ་མོ་གང་དག་གནས་གཙང་མར་གཟུངས་འདི་འཛིན་ཅིང་ཀློག་པ་དང་མཆོད་པ་བྱེད་པ་རྣམས་ལ། རྒྱལ་ཆེན་བཞི་དང་ལྷ་རྣམས་ཀྱིས་ཉིན་མཚན་ཀུན་ཏུ་སྲུང་སྐྱོབ་མཛད་པར་འགྱུར་རོ།',
      'དེ་བཞིན་གཤེགས་པ་ཐམས་ཅད་ཀྱི་བདེན་པའི་སྨོན་ལམ་དང་འོད་ཟེར་གྱི་བྱིན་རླབས་ཀྱིས། དམྱལ་བ་དང་ཡི་དྭགས་དང་དུད་འགྲོའི་གནས་སུ་ལྟུང་བའི་སེམས་ཅན་རྣམས་ཀྱང་སྡུག་བསྔལ་ལས་ཐར་ཏེ་བདེ་བ་ཅན་གྱི་ཞིང་དུ་སྐྱེ་བར་འགྱུར།',
      'རྣལ་འབྱོར་པས་བྱམས་པ་དང་སྙིང་རྗེའི་བསམ་པས་དགེ་བའི་རྩ་བ་ཐམས་ཅད་ཆོས་ཀྱི་དབྱིངས་ཀྱི་སེམས་ཅན་ཀུན་ལ་བསྔོ་བར་བྱས་ན། མ་རིག་པའི་མུན་པ་བསལ་ནས་ཞི་བའི་བསམ་གཏན་དང་ཤེས་རབ་ལ་བརྟན་པར་གནས་སོ།',
      'དེ་ནས་བྱང་ཆུབ་སེམས་དཔའ་སེམས་དཔའ་ཆེན་པོ་རྣམས་དང་དགྲ་བཅོམ་པ་དང་ལྷ་ཀླུ་སྡེ་བརྒྱད་ཀྱི་འཁོར་ཐམས་ཅད་བཅོམ་ལྡན་འདས་ཀྱིས་གསུངས་པ་ལ་རྗེས་སུ་ཡི་རངས་ཤིང་མངོན་པར་བསྟོད་དེ་དམ་པའི་ཆོས་འཛིན་པར་དམ་བཅས་སོ།',
    ],
  },

  my: {
    title: 'ဝေရောစနမြတ်စွာဘုရား၏ မဟာအဘိသေက အလင်းရောင် ဓာရဏီသုတ်',
    byline: 'ထန်မင်းဆက် ပိဋကတ်သုံးပုံဆောင် အမောဃဝဇြာ မထေရ်မြတ် ဘာသာပြန်ဆိုသည်',
    heading: 'မြတ်သော မဟာအဘိသေက ဓာရဏီ တရားတော်အခန်း',
    note: '(မူရင်းအဖွင့် ဤကျမ်းပိုဒ်သည် သန့်ရှင်းစင်ကြယ်သော အဓိဋ္ဌာန်အစီအရင်နှင့် အကျိုးအာနိသင်ကို ဖော်ပြသည်)',
    verses: [
      'ယခုအခါ မဟာဗောဓိသတ္တ၏ မနှိုင်းယှဉ်နိုင်သော တန်ခိုးဂုဏ်ကျေးဇူးကို ချီးကျူးပါ၏။',
      'သဒ္ဓါတရားရှိသော သူတော်ကောင်းသည် ဘွဲ့နာမတော်ကို ကြားနာလျှင် လွတ်မြောက်မှုကို ရရှိမည်။',
      'ရိုသေစွာ ရှိခိုးပူဇော်ဆည်းကပ်သူအားလုံး၏ အကုသိုလ်ကံအတားအဆီးများ ပျောက်ကင်းသွားမည်။',
      'တရားစောင့်နတ်မင်းအပေါင်းတို့သည် အမြဲတစေ စောင့်ရှောက်၍ အပါယ်ဘေးမှ ကင်းဝေးစေမည်။',
      'မဟာကရုဏာတော်ဖြင့် ဒုက္ခခံစားနေရသော သတ္တဝါအားလုံးကို ငြိမ်းချမ်းရာသို့ ပို့ဆောင်ပေးတော်မူ၏။',
      'ဤနက်နဲသော ဓာရဏီတရားကို စင်ကြယ်စွာ ကျင့်ကြံလျှင် အတုမရှိသော ဗောဓိဉာဏ်ကို ရရှိမည်။',
    ],
    sentences: [
      'တထာဂတ ဝေရောစနမြတ်စွာဘုရားသည် မာတြိကာဓာရဏီတံဆိပ်နှင့် သမယတရားတော်ကို အမြတ်ဆုံးအဖြစ် ဟောကြားတော်မူရာ အကုသိုလ်ဆယ်ပါးနှင့် ကြီးလေးသော ကံအတားအဆီးအားလုံး ပျောက်ငြိမ်းစေပါသည်။',
      'အဝလောကိတေသွရ ဗောဓိသတ္တသည် နက်နဲသော ပညာပါရမီကို ကျင့်ကြံတော်မူစဉ် ခန္ဓာငါးပါးလုံး ဆိတ်သုဉ်းကြောင်း ထိုးထွင်းသိမြင်၍ ဆင်းရဲဒုက္ခအပေါင်းကို လွန်မြောက်တော်မူခဲ့သည်။',
      'သတ္တဝါအပေါင်းတို့သည် မည်သည့်အရပ်၌မဆို ဤမဟာအဘိသေက အလင်းရောင်မန္တန်ကို နှစ်ကြိမ် သုံးကြိမ် သို့မဟုတ် ခုနစ်ကြိမ်မျှ နားဖြင့် ကြားနာရုံဖြင့် ရှေးကပြုခဲ့သော အကုသိုလ်အညစ်အကြေးများ စင်ကြယ်သွားမည်ဖြစ်သည်။',
      'ကာလသုံးပါး၌ ပွင့်တော်မူသော ဘုရားရှင်အားလုံးသည် ပညာပါရမီကို အမှီပြု၍ အတုမရှိသော သမ္မာသမ္ဗောဓိဉာဏ်ကို ရရှိတော်မူကြသောကြောင့် ဤတရားတော်သည် စစ်မှန်၍ မချွတ်ယွင်းပေ။',
      'သန့်ရှင်းသော ကျောင်းတိုက်၌ ဤဓာရဏီသုတ်တော်ကို ရွတ်ဖတ်ပူဇော်သော သူတော်ကောင်းတို့အား စတုမဟာရာဇ် နတ်မင်းကြီးလေးပါးနှင့် တရားစောင့်နတ်များက နေ့ညမပြတ် စောင့်ရှောက်ကြပါသည်။',
      'မြတ်စွာဘုရားရှင်တို့၏ စစ်မှန်သော မူလအဓိဋ္ဌာန်နှင့် ဉာဏ်အလင်းတန်ခိုးကြောင့် ငရဲ ပြိတ္တာ တိရစ္ဆာန်ဘုံ၌ ကျရောက်နေသော သတ္တဝါများပင် ဆင်းရဲမှလွတ်၍ သုခါဝတီဘုံသို့ ရောက်ရှိနိုင်ကြသည်။',
      'ကျင့်ကြံသူသည် မေတ္တာကရုဏာစိတ်ဖြင့် မိမိ၏ ကုသိုလ်ကောင်းမှုအားလုံးကို ဓမ္မဓာတ်တစ်ခွင်လုံးရှိ သတ္တဝါများသို့ အမျှပေးဝေသောအခါ အဝိဇ္ဇာပျောက်၍ ဉာဏ်ပညာတည်ငြိမ်လာပါသည်။',
      'ထိုအခါ စည်းဝေးရောက်ရှိနေသော ဗောဓိသတ္တများ ရဟန္တာမထေရ်များနှင့် နတ်နဂါးပရိသတ်အပေါင်းတို့သည် တရားတော်ကို နာကြားပြီး ဝမ်းမြောက်စွာ ရှိခိုး၍ သာသနာတော်ကို စောင့်ရှောက်ရန် အဓိဋ္ဌာန်ပြုကြသည်။',
    ],
  },

  si: {
    title: 'වෛරෝචන බුදුරජාණන් වහන්සේගේ මහා අභිෂේක ආලෝක ධාරණී සූත්‍රය',
    byline: 'තාං රාජවංශයේ ත්‍රිපිටකාචාර්ය අමෝඝවජ්‍ර හිමියන් විසින් පරිවර්තනය කරන ලදී',
    heading: 'උතුම් මහා අභිෂේක ධාරණී ධර්ම පරිච්ඡේදය',
    note: '(මුල් විවරණය මෙම පාඨය පාරිශුද්ධ අධිෂ්ඨාන වත්පිළිවෙත් සහ ආනිශංස විස්තර කරයි)',
    verses: [
      'මම දැන් මහා බෝධිසත්ත්වයන් වහන්සේගේ අප්‍රමාණ ධර්ම බලය ගෞරවයෙන් වර්ණනා කරමි.',
      'ශ්‍රද්ධාවෙන් මෙම උතුම් නාමය ශ්‍රවණය කරන කුලපුත්‍රයා සියලු දුකින් නිදහස් වන්නේය.',
      'පිරිසිදු සිතින් වන්දනා කොට පූජා පවත්වන විට සියලු අකුසල කර්ම ආවරණ දුරු වේ.',
      'සද්ධර්මය රකින දේවතාවෝ නිරන්තරයෙන් ආරක්ෂා කොට දුගතියෙන් දුරු කරන්නාහුය.',
      'මහා කරුණා අධිෂ්ඨානයෙන් දුක් විඳින සියලු සත්ත්වයන් විමුක්තිය කරා මෙහෙයවනු ලැබේ.',
      'මෙම ගැඹුරු ධාරණී ධර්මය ධාරණය කරන තැනැත්තා වහා අනුත්තර සම්බෝධිය අවබෝධ කරයි.',
    ],
    sentences: [
      'වෛරෝචන තථාගතයන් වහන්සේ මාතෘකා ධාරණී මුද්‍රාව සහ සමය ධර්ම පර්යාය අතිශ්‍රේෂ්ඨ කොට දේශනා කළ සේක, එමගින් දස අකුසලයන් හා බරපතළ කර්ම ආවරණ සම්පූර්ණයෙන්ම පිරිසිදු වේ.',
      'අවලෝකිතේශ්වර බෝධිසත්ත්වයන් වහන්සේ ගැඹුරු ප්‍රඥාපාරමිතාව ප්‍රගුණ කරන කල්හි පංචස්කන්ධයම ශූන්‍ය බව ප්‍රත්‍යක්ෂ කොට සියලු දුක් පීඩා ඉක්මවා ගිය සේක.',
      'යම් සත්ත්වයෙක් කවර තැනක සිටියද මෙම මහා අභිෂේක ආලෝක මන්ත්‍රය දෙවරක් තුන්වරක් හෝ සත්වරක් ශ්‍රවණය කළහොත් අතීතයේ රැස් කළ සියලු අකුසල ආවරණ දුරු වන්නේය.',
      'තුන් කාලයෙහි පහළ වන සියලු බුදුරජාණන් වහන්සේලා ප්‍රඥාපාරමිතාව ඇසුරු කොට අනුත්තර සම්‍යක් සම්බෝධිය සාක්ෂාත් කරන හෙයින් මෙම ධර්මය සත්‍ය වූවකි.',
      'පිරිසිදු ධර්ම ශාලාවක මෙම සූත්‍රය සජ්ඣායනා කොට පූජා පවත්වන සැදැහැවතුන් සතරවරම් දෙවිවරුන් සහ ධර්මපාල දේවතාවන් විසින් දිවා රාත්‍රී ආරක්ෂා කරනු ලැබේ.',
      'තථාගතයන් වහන්සේලාගේ සත්‍ය මූල ප්‍රණිධානයේ සහ ප්‍රඥාලෝකයේ බලයෙන් නිරය ප්‍රේත සහ තිරිසන් භවයන්හි සිටින සත්ත්වයෝද දුකින් මිදී සුඛාවතී බුද්ධක්ෂේත්‍රයේ උපදිත්.',
      'භාවනානුයෝගියා මෛත්‍රී කරුණා සිතින් සියලු පුණ්‍ය කුසල ධර්ම ධාතුවේ වෙසෙන සියලු සත්ත්වයන්ට අනුමෝදන් කරන කල්හි අවිද්‍යාව දුරු වී ප්‍රඥාව තහවුරු වේ.',
      'එකල්හි රැස්ව සිටි මහා බෝධිසත්ත්වයෝද රහතන් වහන්සේලාද අෂ්ටවිධ දේව නාග පිරිසද භාග්‍යවතුන් වහන්සේගේ දේශනාව අසා අතිශයින් සතුටු වී ශ්‍රී පාද වන්දනා කොට ධර්මය රැකීමට ප්‍රතිඥා දුන්හ.',
    ],
  },

  km: {
    title: 'ព្រះសូត្រមហាអភិសេករស្មីមន្ត្រនៃព្រះវៃរោចនពុទ្ធ',
    byline: 'ប្រែដោយព្រះត្រៃបិដកាចារ្យអមោឃវជ្រៈក្នុងរជ្ជកាលរាជវង្សថាំង',
    heading: 'ជំពូកព្រះធារណីដ៏បរិសុទ្ធ',
    note: '(សេចក្តីពន្យល់ដើម អត្ថបទនេះបង្ហាញពីពិធីអធិដ្ឋានដ៏បរិសុទ្ធ និងអានិសង្សក្នុងព្រះពុទ្ធសាសនា)',
    verses: [
      'ឥឡូវនេះខ្ញុំសូមសរសើរគុណានុភាពដ៏មិនអាចប្រមាណបាននៃព្រះមហាពោធិសត្វ។',
      'ប្រសិនបើកុលបុត្រមានសទ្ធាបានស្តាប់ព្រះនាមដ៏ប្រសើរនោះនឹងបានរួចផុតពីទុក្ខទាំងពួង។',
      'អ្នកដែលថ្វាយបង្គំនិងបូជាដោយចិត្តបរិសុទ្ធនឹងជម្រះនូវអកុសលកម្មាវរណៈទាំងអស់។',
      'ទេវតារក្សាព្រះធម៌ទាំងឡាយតែងតែការពារជានិច្ចឱ្យឃ្លាតឆ្ងាយពីអបាយភូមិទាំងបី។',
      'ដោយព្រះមហាករុណាធិគុណដ៏ទូលំទូលាយព្រះអរិយៈដឹកនាំសព្វសត្វឱ្យផុតពីសេចក្តីទុក្ខ។',
      'អ្នកទ្រទ្រង់និងស្វាធ្យាយព្រះធារណីដ៏ជ្រាលជ្រៅនេះនឹងសម្រេចសម្មាសម្ពោធិញ្ញាណឆាប់រហ័ស។',
    ],
    sentences: [
      'ព្រះតថាគតវៃរោចនបានសម្តែងព្រះធម៌មាត្ឫកាធារណីមុទ្រានិងសមយធម៌ដ៏ប្រសើរបំផុត ដើម្បីជម្រះអកុសលកម្មទាំងដប់ កម្មធ្ងន់ទាំងប្រាំ និងអាបត្តិធ្ងន់ទាំងបួនឱ្យអស់រលីង។',
      'នៅពេលព្រះពោធិសត្វអវលោកិតេស្វរៈបំពេញប្រាជ្ញាបារមីដ៏ជ្រាលជ្រៅ ព្រះអង្គបានឃើញច្បាស់ថាខន្ធប្រាំសុទ្ធតែសូន្យទទេ ហើយបានឆ្លងផុតទុក្ខវេទនាទាំងអស់។',
      'ប្រសិនបើសត្វលោកទាំងឡាយនៅទីណាក៏ដោយបានស្តាប់មហាអភិសេករស្មីមន្ត្រនេះពីរដង បីដង ឬប្រាំពីរដងចូលក្នុងត្រចៀក នោះកម្មាវរណៈដែលសន្សំទុកពីអតីតកាលនឹងត្រូវបានសម្អាតទាំងស្រុង។',
      'ព្រះពុទ្ធទាំងអស់ក្នុងកាលទាំងបីសុទ្ធតែអាស្រ័យប្រាជ្ញាបារមីទើបត្រាស់ដឹងនូវអនុត្តរសម្មាសម្ពោធិញ្ញាណ ដូច្នេះព្រះធម៌នេះជាសច្ចធម៌ពិតប្រាកដឥតក្លែងក្លាយឡើយ។',
      'កុលបុត្រនិងកុលធីតាដែលស្វាធ្យាយនិងបូជាព្រះសូត្រនេះនៅក្នុងទីស្អាតបរិសុទ្ធ តែងតែទទួលបានពុទ្ធានុភាពនិងការការពារពីចតុមហារាជទាំងបួនទាំងថ្ងៃទាំងយប់។',
      'ដោយអានុភាពនៃព្រះបណិធានពិតប្រាកដនិងរស្មីប្រាជ្ញារបស់ព្រះតថាគត សត្វដែលធ្លាក់ក្នុងនរក ប្រេត ឬតិរច្ឆានក៏អាចរួចផុតពីទុក្ខហើយទៅកើតក្នុងសុខាវតីពុទ្ធក្សេត្រ។',
      'នៅពេលអ្នកបដិបត្តិចម្រើនមេត្តាករុណាហើយឧទ្ទិសបុណ្យកុសលដល់សព្វសត្វទូទាំងធម្មធាតុ អវិជ្ជានិងកិលេសនឹងរលាយបាត់ហើយប្រាជ្ញានឹងតាំងមាំយ៉ាងស្ងប់ស្ងាត់។',
      'គ្រានោះមហាសន្និបាតនៃព្រះពោធិសត្វមហាសត្វ ព្រះអរហន្ត និងទេវតានាគទាំងប្រាំបីពួកបានស្តាប់ព្រះធម៌ទេសនាហើយមានចិត្តត្រេកអរក្រៃលែង ថ្វាយបង្គំព្រះបាទា និងតាំងចិត្តថែរក្សាព្រះសទ្ធម្ម។',
    ],
  },

  lo: {
    title: 'ພະສູດມະຫາອະພິເສກລັດສະໝີມົນແຫ່ງພະໄວໂຣຈະນະພຸດທະເຈົ້າ',
    byline: 'ແປໂດຍພະໄຕປີດົກອາຈານອະໂມຄະວັດຊະລະໃນລາຊະວົງຖັງ',
    heading: 'ໝວດທຳວ່າດ້ວຍພະທາລະນີອັນບໍລິສຸດ',
    note: '(ຄຳອະທິບາຍເດີມ ຂໍ້ຄວາມນີ້ສະແດງພິທີອະທິຖານອັນບໍລິສຸດແລະອານິສົງຕາມຄຳພີພຸດທະສາສະໜາ)',
    verses: [
      'ບັດນີ້ຂ້າພະເຈົ້າຂໍສັນລະເສີນພະເດຊານຸພາບອັນປະມານບໍ່ໄດ້ແຫ່ງພະມະຫາໂພທິສັດ',
      'ຫາກກຸນລະບຸດຜູ້ມີສັດທາໄດ້ສະດັບພະນາມອັນປະເສີດຍ່ອມບັນລຸຄວາມຫຼຸດພົ້ນຢ່າງແທ້ຈິງ',
      'ຜູ້ໃດເຄົາລົບນົບໄຫວ້ແລະບູຊາດ້ວຍໃຈບໍລິສຸດອະກຸສົນກຳອັນມົວໝອງຍ່ອມດັບສິ້ນ',
      'ເຫຼົ່າເທວະດາຜູ້ຮັກສາພະທຳຍ່ອມຄຸ້ມຄອງຕະຫຼອດການໃຫ້ຫ່າງໄກຈາກອະບາຍພູມທັງປວງ',
      'ດ້ວຍພະມະຫາກະລຸນາທິຄຸນອັນກວ້າງຂວາງພະອະລິຍະເຈົ້າຊົງນຳພາສັບພະສັດພົ້ນຈາກທຸກ',
      'ຜູ້ຊົງຈຳແລະປະຕິບັດຕາມພະທາລະນີອັນເລິກເຊິ່ງນີ້ຍ່ອມບັນລຸພະໂພທິຍານອັນສູງສຸດໂດຍໄວ',
    ],
    sentences: [
      'ພະຕະຖາຄົດໄວໂຣຈະນະຊົງສະແດງທຳໝວດມາຕຶກາທາລະນີແລະສະມະຍະທຳອັນສູງສຸດ ເພື່ອຊຳລະອະກຸສົນກຳສິບປະການ ກຳໜັກຫ້າປະການ ແລະໂທດໜັກສີ່ປະການໃຫ້ໝົດສິ້ນໄປ.',
      'ເມື່ອພະໂພທິສັດອະວະໂລກິເຕສະວະລະຊົງບຳເພັນປັນຍາປາລະມີອັນເລິກເຊິ່ງ ພະອົງຊົງເຫັນແຈ້ງວ່າຂັນຫ້າລ້ວນວ່າງເປົ່າແລະຊົງຂ້າມພົ້ນຄວາມທຸກທັງປວງ.',
      'ຫາກສັບພະສັດໃນສະຖານທີ່ໃດກໍຕາມໄດ້ສະດັບພະມະຫາອະພິເສກລັດສະໝີມົນນີ້ສອງຄັ້ງ ສາມຄັ້ງ ຫຼືເຈັດຄັ້ງຜ່ານຫູ ກຳມະອາວະລະນະທີ່ສະສົມມາຍ່ອມຖືກຊຳລະໃຫ້ບໍລິສຸດ.',
      'ພະພຸດທະເຈົ້າທັງຫຼາຍໃນກາລະທັງສາມລ້ວນອາໄສປັນຍາປາລະມີຈຶ່ງຕັດສະຮູ້ພະສຳມາສຳໂພທິຍານ ດັ່ງນັ້ນພະທຳຄຳສອນນີ້ຈຶ່ງເປັນຄວາມຈິງອັນແທ້ຈິງບໍ່ຜິດພ້ຽນ.',
      'ກຸນລະບຸດແລະກຸນລະທິດາຜູ້ສາທະຍາຍແລະບູຊາພະສູດນີ້ໃນສະຖານທີ່ສະອາດບໍລິສຸດ ຍ່ອມໄດ້ຮັບພະພຸດທານຸພາບແລະການປົກປັກຮັກສາຈາກທ້າວຈະຕຸໂລກະບານທັງສີ່ຕະຫຼອດວັນຄືນ.',
      'ດ້ວຍເດດແຫ່ງພະປະນິທານອັນແທ້ຈິງແລະພະລັດສະໝີແຫ່ງພະຕະຖາຄົດທັງຫຼາຍ ສັດຜູ້ຕົກຢູ່ໃນນະລົກ ເຜດ ຫຼືເດຍລະສານຍ່ອມພົ້ນຈາກທຸກແລະໄປເກີດໃນສຸຂາວະດີພຸດທະເຂດ.',
      'ເມື່ອຜູ້ປະຕິບັດຈະເລີນເມດຕາກະລຸນາແລະອຸທິດບຸນກຸສົນແກ່ສັບພະສັດທົ່ວທຳມະທາດ ອະວິດຊາແລະກິເລດຍ່ອມເສື່ອມຄາຍແລະເກີດປັນຍາອັນໝັ້ນຄົງຜ່ອງໃສ.',
      'ຄັ້ງນັ້ນມະຫາສັນນິບາດອັນປະກອບດ້ວຍພະໂພທິສັດມະຫາສັດ ພະອໍລະຫັນ ແລະເທວະດານາກທັງແປດຈຳພວກຄັ້ນໄດ້ສະດັບພະທຳເທດສະໜາແລ້ວຕ່າງປິຕິຍິນດີ ນ້ອມກາບພະບາດແລະຕັ້ງໃຈຮັກສາພະສັດທຳ.',
    ],
  },

  // Hindi: Pure Devanagari with Hindi-specific stopwords (है, हैं, में, और, द्वारा, होता, करते, यह, वह, यदि, तो, से, पर)
  // and ZERO Nepali-exclusive stopwords (छ, छन्, गर्दछ, हुन्छ, गरेमा, पनि, लाई, बाट, गर्ने, हुने, standalone र/मा).
  hi: {
    title: 'वैरोचन तथागत महाभिषेक रश्मि धारणी सूत्र',
    byline: 'तांग राजवंश के त्रिपिटकाचार्य अमोघवज्र द्वारा अनूदित',
    heading: 'पवित्र महाभिषेक धारणी धर्म पर्याय अध्याय',
    note: '(मूल टिप्पणी यह प्रसंग शुद्ध अभिषेक विधि और उसके धर्म फल को स्पष्ट रूप से बताता है)',
    verses: [
      'अब मैं महाबोधिसत्त्व के अपरिमेय और परम पावन प्रभाव की स्तुति करता हूँ।',
      'यदि कोई श्रद्धावान कुलपुत्र यह पावन नाम सुनता है तो वह पूर्ण मुक्ति प्राप्त करता है।',
      'शुद्ध भाव से वन्दना और पूजन करने पर सभी कर्म आवरण पूर्णतः नष्ट हो जाते हैं।',
      'समस्त देवगण सदा साधक की रक्षा करते हैं और दुर्गति से उसे दूर रखते हैं।',
      'महाकरुणा के संकल्प से बोधिसत्त्व दुखी प्राणियों को शांति के तट तक पहुँचाते हैं।',
      'इस गम्भीर धारणी का शुद्ध मन से पाठ करने पर अनुत्तर सम्यक् संबोधि शीघ्र मिलती है।',
    ],
    sentences: [
      'वैरोचन तथागत ने मातृका धारणी मुद्रा और समय धर्म का सर्वोत्तम उपदेश दिया है, जिसके प्रभाव से दस अकुशल कर्म और पांच आनन्तर्य कर्म पूर्णतः शांत हो जाते हैं।',
      'जब अवलोकितेश्वर बोधिसत्त्व गम्भीर प्रज्ञापारमिता का अभ्यास करते हैं, तब वे पांचों स्कन्धों को शून्य देखते हैं और समस्त दुखों से पार हो जाते हैं।',
      'यदि कोई भी प्राणी किसी स्थान पर इस महाभिषेक रश्मि मन्त्र को दो या तीन अथवा सात बार सुनता है, तो उसके संचित कर्म आवरण शीघ्र ही शुद्ध हो जाते हैं।',
      'तीनों कालों के सभी बुद्ध प्रज्ञापारमिता के आश्रय से ही अनुत्तर सम्यक् संबोधि प्राप्त करते हैं, इसलिए यह धर्म उपदेश पूर्णतः सत्य और अविनाशी है।',
      'जो कुलपुत्र और कुलपुत्री शुद्ध स्थान पर इस सूत्र का पाठ और पूजन करते हैं, उनकी रक्षा चारों लोकपाल देव और धर्मपाल दिन रात करते हैं।',
      'सभी तथागतों के सत्य प्रणिधान और ज्ञान प्रकाश के बल से नरक, प्रेत और तिर्यक् योनि के प्राणी भी दुख से मुक्त होकर सुखावती बुद्धक्षेत्र प्राप्त करते हैं।',
      'जब साधक मैत्री और करुणा के साथ समस्त पुण्य फल को धर्मधातु के सभी जीवों के लिए समर्पित करता है, तब अविद्या मिटती है और प्रज्ञा तथा ध्यान स्थिर होता है।',
      'तब महाबोधिसत्त्वों, अर्हतों और देव नागों की विशाल सभा भगवान् शाक्यमुनि का उपदेश सुनकर अत्यन्त प्रसन्न हुई और श्रद्धा से वन्दना करके सद्धर्म रक्षा का संकल्प लिया।',
    ],
  },

  // Nepali: Pure Devanagari with authentic Nepali standalone stopwords (छ, छन्, पनि, गर्ने, हुने, र, मा, लाई, बाट, तथा, यदि, भने, गरेमा, हुन्छ, गर्दछ)
  // and ZERO Hindi-exclusive stopwords (है, हैं, में, और, द्वारा, होता, करते).
  ne: {
    title: 'वैरोचन तथागत महाभिषेक रश्मि धारणी सूत्र',
    byline: 'ताङ राजवंशका त्रिपिटकाचार्य अमोघवज्रबाट अनुवादित ग्रन्थ',
    heading: 'पवित्र महाभिषेक धारणी धर्म पर्याय अध्याय',
    note: '(मूल टिप्पणी यो प्रसंग शुद्ध अभिषेक विधि र धर्म फल स्पष्ट पार्न उल्लेख गरिएको छ)',
    verses: [
      'अहिले म महाबोधिसत्त्वको असीम र पावन प्रभावको श्रद्धापूर्वक प्रशंसा गर्दछु।',
      'यदि श्रद्धावान् कुलपुत्रले यो पवित्र नाम सुनेमा पूर्ण मुक्ति प्राप्त गर्दछ।',
      'शुद्ध मनले वन्दना र पूजा गर्ने साधकका सबै कर्म आवरण नष्ट हुन्छन्।',
      'सबै देवगणले सधैँ साधकलाई रक्षा गर्छन् र दुर्गतिबाट टाढा राख्दछन्।',
      'महाकरुणाको संकल्पबाट बोधिसत्त्वले दुःखी प्राणीहरूलाई शान्तिको मार्ग देखाउनुहुन्छ।',
      'यो गम्भीर धारणीको शुद्ध अभ्यास गरेमा अनुत्तर सम्यक् संबोधि छिट्टै प्राप्त हुन्छ।',
    ],
    sentences: [
      'वैरोचन तथागतले मातृका धारणी मुद्रा र समय धर्मलाई सर्वोत्तम उपदेशका रूपमा प्रस्तुत गर्नुभएको छ, जसको प्रभावबाट दश अकुशल कर्म तथा पञ्च आनन्तर्य कर्म पूर्ण रूपमा शान्त हुन्छन्।',
      'अवलोकितेश्वर बोधिसत्त्वले गम्भीर प्रज्ञापारमिताको अभ्यास गर्ने समयमा पञ्चस्कन्ध सबै शून्य छन् भनी स्पष्ट देख्नुभयो र समस्त दुःखबाट पार हुनुभयो।',
      'यदि कुनै पनि प्राणीले जुनसुकै स्थानमा यो महाभिषेक रश्मि मन्त्र दुई वा तीन अथवा सात पटक सुनेमा उसले संचित गरेका सबै कर्म आवरण छिट्टै शुद्ध हुन्छन्।',
      'तीन कालका सबै बुद्धहरू प्रज्ञापारमिताको आश्रयबाट नै अनुत्तर सम्यक् संबोधि प्राप्त गर्दछन्, त्यसैले यो धर्म उपदेश पूर्ण सत्य र अविनाशी छ।',
      'जुन कुलपुत्र तथा कुलपुत्रीहरूले शुद्ध स्थानमा यो सूत्रको पाठ र पूजा गर्छन्, तिनीहरूलाई चार लोकपाल देव र धर्मपालहरूले दिनरात रक्षा गर्दछन्।',
      'सबै तथागतहरूको सत्य प्रणिधान र ज्ञान प्रकाशको शक्तिबाट नरक, प्रेत र तिर्यक् योनिमा रहेका प्राणीहरू पनि दुःखबाट मुक्त भई सुखावती बुद्धक्षेत्रमा जन्म लिन्छन्।',
      'जब साधकले मैत्री र करुणाको भावनासहित समस्त पुण्य फल धर्मधातुका सबै जीवहरूलाई समर्पण गर्दछ, तब अविद्या हट्दछ र प्रज्ञा तथा ध्यान स्थिर हुन्छ।',
      'त्यसपछि महाबोधिसत्त्वहरू, अर्हत्‌हरू र देव नागहरूको विशाल सभाले भगवान् शाक्यमुनिको उपदेश सुनेर अत्यन्त हर्षित हुँदै वन्दना गरे र सद्धर्म संरक्षण गर्ने संकल्प गरे।',
    ],
  },

  ta: {
    title: 'வைரோசன ததாகதரின் மகா அபிஷேக ஒளி தாரணி சூத்திரம்',
    byline: 'தாங் வம்சத்தின் திரிபிடக ஆசாரியர் அமோகவஜ்ரர் மொழிபெயர்த்தது',
    heading: 'புனித மகா அபிஷேக தாரணி தர்ம அத்தியாயம்',
    note: '(மூல விளக்கம் இந்தப் பகுதி தூய அபிஷேக வழிமுறை மற்றும் நற்பலன்களைத் தெளிவாகக் கூறுகிறது)',
    verses: [
      'இப்போது நான் மகா போதிசத்துவரின் அளவற்ற தூய ஆற்றலைப் போற்றுகிறேன்.',
      'நம்பிக்கையுடன் இந்தப் புனித நாமத்தைக் கேட்கும் நன்மகன் முழு விடுதலை பெறுவான்.',
      'தூய உள்ளத்துடன் வணங்கி வழிபடுபவர்களின் அனைத்து அகுசல கர்மத் தடைகளும் நீங்கும்.',
      'நான்கு திசை தேவர்களும் எப்போதும் காத்தருளித் தீய பிறவிகளிலிருந்து விலக்குவர்.',
      'பெருங்கருணை உறுதியால் துயருறும் உயிர்களையெல்லாம் அமைதிக் கரைக்கு வழிநடத்துகிறார்.',
      'இந்த ஆழமான தாரணியைத் தூய்மையுடன் ஓதினால் ஒப்பற்ற சம்மியக் சம்போதியை விரைவில் அடையலாம்.',
    ],
    sentences: [
      'வைரோசன ததாகதர் மாத்ரிகா தாரணி முத்திரை மற்றும் சமய தர்மத்தை மிக உயர்ந்த போதனையாக அருளினார், இதன் ஆற்றலால் பத்து அகுசல செயல்களும் ஐந்து பெரும் கர்மத் தடைகளும் முற்றிலும் நீங்குகின்றன.',
      'அவலோகிதேஸ்வர போதிசத்துவர் ஆழமான பிரக்ஞாபாரமிதையைப் பயின்றபோது ஐந்து கந்தங்களும் வெறுமையானவை என்பதைத் தெளிவாகக் கண்டு எல்லாத் துன்பங்களையும் கடந்தார்.',
      'எந்த இடத்திலும் உயிர்கள் இந்த மகா அபிஷேக ஒளி மந்திரத்தை இரண்டு மூன்று அல்லது ஏழு முறை செவியால் கேட்டாலே பழைய அகுசல கர்மத் தடைகள் அனைத்தும் தூய்மையடைகின்றன.',
      'மூன்று காலங்களிலும் தோன்றும் அனைத்துப் புத்தர்களும் பிரக்ஞாபாரமிதையைச் சார்ந்தே ஒப்பற்ற சம்மியக் சம்போதியை அடைகின்றனர், எனவே இந்த தர்மம் உண்மையானதும் அழியாததுமாகும்.',
      'தூய வழிபாட்டு இடத்தில் இந்த சூத்திரத்தை ஓதிப் போற்றும் நன்மக்களையும் நன்மகளிரையும் நான்கு மகா ராஜ தேவர்களும் தர்ம காவலர்களும் இரவும் பகலும் காக்கின்றனர்.',
      'ததாகதர்களின் உண்மையான மூலப் பிரணிதானமும் அறிவொளியும் நரகம் பிரேதம் விலங்கு உலகங்களில் உழலும் உயிர்களையும் துன்பத்திலிருந்து விடுவித்து சுகாவதி புத்த உலகத்திற்கு அழைத்துச் செல்கின்றன.',
      'சாதகர் அன்பும் கருணையும் கொண்டு தமது புண்ணியப் பலன்களை தர்மதாதுவின் எல்லா உயிர்களுக்கும் அர்ப்பணிக்கும்போது அறியாமை நீங்கி அமைதியான ஞானம் நிலைபெறுகிறது.',
      'பகவான் சாக்கியமுனியின் இந்த உரையைக் கேட்ட மகா போதிசத்துவர்கள் அருகதர்கள் மற்றும் தேவர் நாகர் கூட்டம் மிகவும் மகிழ்ந்து வணங்கி நற்றர்மத்தைக் காப்பதாக உறுதி பூண்டனர்.',
    ],
  },

  // Mongolian: STRICTLY Cyrillic with ө/ү and core Mongolian Buddhist vocabulary (ZERO \u1800-\u18af!)
  mn: {
    title: 'Вайрочана Бурханы Их Абхишека Гэрлийн Тарнийн Судар',
    byline: 'Тан улсын гурван аймаг савын багш Амогхаважра орчуулсан',
    heading: 'Ариун Их Абхишека Тарнийн Номын Бүлэг',
    note: '(Эх тайлбар энэ хэсэг нь ариун адислалын зан үйл ба буяны үрийг тодорхой өгүүлнэ)',
    verses: [
      'Би эдүгээ их бодьсадвын хэмжээлшгүй ариун эрдмийг сүсэглэн магтъя.',
      'Хэрэв сайн язгуурт хөвгүүн энэ ариун нэрийг сонсвол зовлонгоос бүрэн гэтэлнэ.',
      'Ариун сэтгэлээр мөргөж тахил өргөвөл бүх үйлийн түйтгэр бүрмөсөн арилна.',
      'Номыг сахигч тэнгэр нар үргэлж ивээж гурван муу заяанаас холдуулан хамгаална.',
      'Их нигүүлслийн ерөөлөөр зовлонт хамаг амьтныг гэгээрлийн хутганд хүргэдэг.',
      'Энэ гүн тарнийг ариун сэтгэлээр баримталбал үлэмж дээд гэгээрэлд түргэн хүрнэ.',
    ],
    sentences: [
      'Татхагата Вайрочана Бурхан багш матрика тарнийн мутра ба ариун тангараг болох самая номыг хамгийн дээдээр номлосон тул арван хар нүгэл бус буруу үйл болон таван завсаргүй үйлийн түйтгэр бүгд арилдаг.',
      'Авалокитешвара бодьсадва гүнзгий билиг барамидын явдлыг үйлдэх үедээ таван цогц бүгд хоосон чанартай болохыг тодорхой үзэж бүх зовлон бэрхшээлийг гэтэлжээ.',
      'Хэрэв хамаг амьтан хаана ч байсан энэ Их Абхишека Гэрлийн тарнийг хоёр, гурав эсвэл долоон удаа чихээрээ сонсвол өнгөрсөн галавт хураасан бүх үйлийн саад бүрэн ариусна.',
      'Гурван цагийн бүх Бурхан багш нар билиг барамидын хүчинд шүтэж дээр үгүй үнэн төгс гэгээрлийг олсон бөгөөд тиймээс энэ сургаал үнэн магадтай мөн.',
      'Ариун номын өргөөнд энэ судрыг уншиж тахидаг буянтай хүмүүсийг дөрвөн их хаан тэнгэр болон номын сахиусууд өдөр шөнөгүй сахин хамгаална.',
      'Бүх Татхагата нарын үнэн ерөөл ба ариун гэрлийн адислалын хүчээр там, бирд, адгуусны зовлонд унасан амьтад хүртэл зовлонгоос ангижирч Сухавати ариун оронд төрнө.',
      'Бүтээлч хүн асрал нигүүлслийн сэтгэлээр бүх буяны үрийг номын чанарын хамаг амьтны тусын тулд зориулбал мунхагийн харанхуй арилж гүн амар амгалан билиг ухаан тогтворжино.',
      'Тэр үед их бодьсадва нар, архад хуврагууд ба тэнгэр лусын найман аймгийн чуулган Шагжамуни Бурханы номыг сонсоод маш их баясч дээд номыг сахин дэлгэрүүлэхээр андгайлав.',
    ],
  },

  ru: {
    title: 'Сутра Великой Мантры Света Посвящения Будды Вайрочаны',
    byline: 'Перевод наставника Трипитаки Амогхаваджры эпохи Тан',
    heading: 'Глава о священной практике дхарани',
    note: '(Исходное примечание: данный отрывок раскрывает чистый ритуал благословения и его благие плоды)',
    verses: [
      'Ныне я восхваляю неизмеримую духовную силу великого бодхисаттвы.',
      'Кто с почтением услышит это священное имя, тот обретёт полное освобождение.',
      'Благодаря чистому почитанию и подношениям рассеиваются все кармические омрачения.',
      'Небесные дэвы неустанно охраняют практикующего и отводят пути дурных уделов.',
      'Великим состраданием благородный наставник ведёт всех живых существ за пределы страданий.',
      'Храня эту глубокую дхарани в чистоте, человек быстро достигает непревзойдённого пробуждения.',
    ],
    sentences: [
      'Татхагата Вайрочана даровал учение о печати матрика-дхарани и священном обете самая как высший метод, благодаря которому полностью очищаются десять неблагих деяний, пять тяжких проступков и четыре коренных нарушения.',
      'Когда бодхисаттва Авалокитешвара глубоко практиковал совершенство запредельной мудрости праджняпарамиты, он ясно увидел пустотность пяти совокупностей и преодолел все страдания и бедствия.',
      'Если какие-либо живые существа в любом месте услышат эту Великую Мантру Света Посвящения хотя бы дважды, трижды или семь раз, все их накопленные кармические препятствия будут полностью устранены.',
      'Все будды трёх времён опираются на праджняпарамиту и тем самым достигают непревзойдённого полного пробуждения, поэтому данное наставление истинно и свободно от заблуждений.',
      'Сыновья и дочери благородного рода, которые хранят, читают и почитают эту сутру в чистой обители, находятся под постоянной защитой Четырёх Небесных Царей и дэвов-хранителей днём и ночью.',
      'Силой истинного изначального обета всех Татхагат и лучезарного благословения даже существа, пребывающие в мирах ада, голодных духов и животных, освобождаются от мук и рождаются в чистой земле Сукхавати.',
      'Когда практикующий с состраданием посвящает все благие заслуги живым существам во всей дхармадхату, рассеивается неведение и утверждается глубокое безмятежное созерцание и ясная мудрость.',
      'Тогда великое собрание бодхисаттв-махасаттв, архатов и восьми разрядов небесных существ, выслушав Бхагавана Шакьямуни, возрадовалось, почтительно поклонилось и дало обет бережно хранить Дхарму.',
    ],
  },

  // Ukrainian: Authentic Ukrainian Cyrillic with generous і/ї/є/ґ, ZERO Christian "Помазання", ZERO Russian-only forms
  uk: {
    title: 'Сутра Великої Мантри Світла Абгішеки Будди Вайрочани',
    byline: 'Переклад наставника Трипітаки Амоггаваджри доби Тан',
    heading: 'Розділ про священну практику дгарані',
    note: '(Первинна примітка: цей уривок розкриває чистий обряд благословення та його благі плоди)',
    verses: [
      'Нині я прославляю незмірну духовну силу великого бодгісаттви.',
      'Хто зі щирою пошаною почує це священне ім’я, той здобуде повне визволення.',
      'Завдяки чистому вшануванню й підношенням розсіюються всі кармічні затьмарення.',
      'Небесні деви невпинно оберігають практика та відвертають нижчі сфери буття.',
      'Великим співчуттям шляхетний наставник веде всі живі істоти за межі страждань.',
      'Зберігаючи цю глибоку дгарані в чистоті, людина швидко досягає неперевершеного пробудження.',
    ],
    sentences: [
      'Татхагата Вайрочана проголосив учення про печатку матріка-дгарані та священну обітницю самая як найвищий метод, завдяки якому повністю очищаються десять неблагих учинків, п’ять тяжких проступків і чотири корінні порушення.',
      'Коли бодгісаттва Авалокітешвара глибоко практикував досконалість позамежної мудрості праджняпараміти, він ясно осягнув порожність п’яти сукупностей і подолав усі страждання та лиха.',
      'Якщо будь-які живі істоти в якомусь місці почують цю Велику Мантру Світла Абгішеки хоча б двічі, тричі чи сім разів, усі їхні накопичені кармічні перешкоди будуть цілковито усунені.',
      'Усі будди трьох часів спираються на праджняпараміту й досягають неперевершеного повного пробудження, тому ця настанова є істинною та вільною від омани.',
      'Сини й доньки шляхетного роду, які зберігають, читають і вшановують цю сутру в чистій оселі, перебувають під постійною опікою Чотирьох Небесних Царів і девів-охоронців удень і вночі.',
      'Силою істинної первісної обітниці всіх Татхагат і променистого благословення навіть істоти в світах пекла, голодних духів і тварин звільняються від мук та відроджуються в чистій землі Сукхаваті.',
      'Коли практик зі співчуттям присвячує всі благі заслуги живим істотам у всій дгармадгату, розсіюється невідання й утверджується глибоке спокійне споглядання та ясна мудрість.',
      'Тоді велике зібрання бодгісаттв-махасаттв, архатів і восьми родів небесних істот, вислухавши Бгаґавана Шак’ямуні, щиро зраділо, шанобливо вклонилося й дало обітницю берегти Дгарму.',
    ],
  },

  // Arabic: Pure logical-order RTL Modern Standard Arabic, ZERO bidi overrides, ZERO Abrahamic (الله/خطيئة/الخطايا/روح خالدة/التكريس)
  ar: {
    title: 'سوترا المانترا العظمى لنور التمكين لبوذا فايروتشانا',
    byline: 'ترجمة الأستاذ أموغافاجرا حافظ التريبيتاكا في عهد أسرة تانغ',
    heading: 'فصل ممارسة الداراني المقدسة النقية',
    note: '(ملاحظة أصلية يوضح هذا المقطع طقوس التمكين النقية وفضائل التلاوة في النصوص البوذية)',
    verses: [
      'إنني اليوم أثني على القدرة الروحية التي لا تحد للبوديساتفا العظيم.',
      'كل من يصغي بخشوع إلى هذا الاسم المبارك ينال التحرر التام من المعاناة.',
      'بالتبجيل الصادق وتقديم القرابين النقية تزول جميع العوائق الكارمية القديمة.',
      'تحرس الديفا السماوية الممارس دوما وتبعد عنه عوالم الشقاء الدنيا.',
      'برحمة واسعة يقود الحكيم النبيل جميع الكائنات الواعية نحو شاطئ السلام.',
      'من يحافظ على هذه الداراني العميقة بصفاء يبلغ الاستنارة الكاملة السامية سريعا.',
    ],
    sentences: [
      'علّم التاثاغاتا فايروتشانا ختم ماتريكا الداراني وعهد السامايا المقدس بوصفهما أسمى الطرق، وبفضلهما تنقّى تماما الأفعال العشرة غير السليمة والمخالفات الخمس الجسيمة والأخطاء الأربعة الكبرى.',
      'عندما مارس البوديساتفا أفالوكيتيشفارا كمال الحكمة المتعالية بعمق، أدرك بوضوح أن المجموعات الخمس فارغة بطبيعتها وتجاوز كل أشكال المعاناة والشدائد.',
      'إذا استمع أي كائن واع في أي مكان إلى هذه المانترا العظمى لنور التمكين مرتين أو ثلاثا أو سبع مرات، فإن جميع العوائق الكارمية المتراكمة عبر العصور تتبدد بالكامل.',
      'يعتمد جميع البوذات في الأزمنة الثلاثة على كمال الحكمة المتعالية لبلوغ الاستنارة التامة التي لا مثيل لها، ولذلك فإن هذا التعليم صادق تماما وخال من الوهم.',
      'إن أبناء وبنات الأسر النبيلة الذين يحفظون هذه السوترا ويتلونها ويبجلونها في موضع طاهر يحظون دوما بحماية الملوك السماويين الأربعة والديفا الحارسة ليلا ونهارا.',
      'بفضل العهد الأصيل الصادق لجميع التاثاغاتا وقوة النور المبارك، تتحرر حتى الكائنات العالقة في عوالم الجحيم والأشباح الجائعة والحيوانات وتولد من جديد في أرض السوخافاتي النقية.',
      'حين يكرس الممارس بقلب رحيم جميع ثمار الاستحقاق الفاضل لسائر الكائنات الواعية في عالم الدارما، يتلاشى الجهل وتستقر السكينة التأملية والحكمة الصافية.',
      'عندئذ ابتهج الجمع العظيم من البوديساتفا والأرهات والأصناف الثمانية من الكائنات السماوية بعد سماع خطاب شاكياموني، وانحنوا بإجلال وتعهدوا بصون الدارما ونشرها.',
    ],
  },

  fr: {
    title: 'Sūtra du Grand Mantra de Lumière de Consécration de Vairocana',
    byline: 'Traduit par le Maître du Tripiṭaka Amoghavajra sous la dynastie Tang',
    heading: 'Chapitre sur la pratique sacrée de la dhāraṇī',
    note: '(Note originelle : ce passage provient du texte ésotérique exposant la consécration rituelle pure)',
    verses: [
      'Je proclame aujourd’hui la puissance spirituelle incommensurable du grand bodhisattva.',
      'Quiconque entend ce nom sacré avec respect obtient ainsi une libération complète.',
      'Par la vénération sincère et les offrandes pures, toutes les obscurations karmiques disparaissent.',
      'Les dévas célestes protègent toujours le pratiquant et éloignent les royaumes inférieurs.',
      'Avec une compassion infinie, le noble sage guide tous les êtres sensibles hors de la souffrance.',
      'En gardant cette profonde dhāraṇī avec clarté, on réalise rapidement l’éveil insurpassable.',
    ],
    sentences: [
      'Ainsi ai-je entendu : le Bienheureux Tathāgata Vairocana enseigna le sceau suprême de la mātṛkā-dhāraṇī et le vœu sacré de samaya, par lesquels les dix actes malsains, les cinq offenses graves et les quatre transgressions majeures sont entièrement purifiés.',
      'Lorsque le bodhisattva Avalokiteśvara pratiquait profondément la perfection de sagesse prajñāpāramitā, il perçut clairement que les cinq agrégats sont vides et surmonta toutes les souffrances.',
      'Tous les êtres qui entendent ce Grand Mantra de Lumière de Consécration ne serait-ce que deux, trois ou sept fois voient leurs obscurations karmiques accumulées être totalement dissipées.',
      'Parce que tous les bouddhas des trois temps s’appuient sur la prajñāpāramitā, ils parviennent à l’anuttara-samyak-saṃbodhi, cet éveil complet qui est entièrement authentique et exempt de toute erreur.',
      'Lorsque les fils et les filles de noble famille récitent, conservent et vénèrent cette écriture dans un lieu pur, les Quatre Rois Célestes et les dévas les protègent jour et nuit.',
      'Grâce au vœu véritable des Tathāgatas et à la lumière de sagesse, même les êtres demeurant dans les enfers, chez les esprits avides ou parmi les animaux accèdent à la renaissance en Sukhāvatī.',
      'En cultivant la générosité, la discipline éthique et la sérénité contemplative, les pratiquants dédient leurs mérites à tous les êtres dans le dharmadhātu afin que l’ignorance s’évanouisse.',
      'Alors cette grande assemblée de bodhisattvas, d’arhats et des huit classes d’êtres célestes se réjouit vivement en écoutant Śākyamuni, s’inclina avec déférence et fit le vœu de préserver le Dharma.',
    ],
  },

  de: {
    title: 'Sūtra des Großen Licht-Weihe-Mantras des Buddha Vairocana',
    byline: 'Übersetzt vom Tripiṭaka-Meister Amoghavajra der Tang-Dynastie',
    heading: 'Kapitel über die heilige Praxis der Dhāraṇī',
    note: '(Ursprüngliche Anmerkung: dieser Abschnitt erläutert die reine Weihezeremonie und ihre heilsamen Früchte)',
    verses: [
      'Nun verkünde ich die unermessliche geistige Kraft des großen Bodhisattva.',
      'Wer diesen heiligen Namen voller Ehrfurcht vernimmt, wird gewiss vollständige Befreiung erlangen.',
      'Durch reine Verehrung und Opfergaben werden alle karmischen Verdunkelungen gänzlich ausgelöscht.',
      'Die himmlischen Devas beschützen den Übenden stets und halten die niederen Daseinsbereiche fern.',
      'Mit grenzenlosem Mitgefühl führt der edle Weise alle fühlenden Wesen über das Leiden hinaus.',
      'Wer diese tiefe Dhāraṇī in Klarheit bewahrt, verwirklicht rasch das unübertreffliche Erwachen.',
    ],
    sentences: [
      'So habe ich vernommen: Der Erhabene Tathāgata Vairocana lehrte das höchste Siegel der Mātṛkā-Dhāraṇī und das heilige Samaya-Gelübde, durch die alle zehn unheilsamen Handlungen, fünf schweren Vergehen und vier grundlegenden Übertretungen vollständig gereinigt werden.',
      'Als der Bodhisattva Avalokiteśvara die tiefgründige Vollkommenheit der Weisheit Prajñāpāramitā übte, erkannte er klar, dass die fünf Daseinsgruppen leer sind, und überwand jedes Leiden.',
      'Wenn fühlende Wesen an irgendeinem Ort dieses Große Licht-Weihe-Mantra auch nur zwei-, drei- oder siebenmal mit den Ohren hören, werden alle angesammelten karmischen Hindernisse völlig beseitigt.',
      'Da alle Buddhas der drei Zeiten sich auf die Prajñāpāramitā stützen, erlangen sie die unübertreffliche vollkommene Erleuchtung, weshalb diese Lehre vollkommen wahrhaftig und verlässlich ist.',
      'Wenn Söhne und Töchter aus edler Familie diese Schrift an einem reinen Ort bewahren, rezitieren und verehren, beschützen die Vier Himmlischen Könige und die Devas sie bei Tag und Nacht.',
      'Durch die Kraft des wahren ursprünglichen Gelübdes aller Tathāgatas und des strahlenden Segens werden selbst Wesen in den Höllenbereichen, bei den hungrigen Geistern und Tieren befreit und in Sukhāvatī wiedergeboren.',
      'Indem die Übenden Großzügigkeit, ethische Disziplin und stille geistige Klarheit pflegen, widmen sie alle heilsamen Verdienste den Wesen im gesamten Dharmadhātu, damit die Unwissenheit schwindet.',
      'Daraufhin freute sich die große Versammlung der Bodhisattvas, Arhats und der acht Klassen himmlischer Wesen über die Rede Śākyamunis, verneigte sich ehrfürchtig und gelobte, den Dharma zu bewahren.',
    ],
  },

  // Spanish: Distinct from Portuguese (los, las, del, con, cuando, también, quien, entonces, ñ; ZERO não/então/são/dos/das/ção)
  es: {
    title: 'Sūtra del Gran Mantra de Luz de Consagración de Vairocana',
    byline: 'Traducido por el Maestro del Tripiṭaka Amoghavajra de la dinastía Tang',
    heading: 'Capítulo sobre la práctica sagrada de la dhāraṇī',
    note: '(Nota original: este pasaje procede de la escritura esotérica que enseña la consagración ritual pura)',
    verses: [
      'Ahora proclamo el poder espiritual inconmensurable del gran bodhisattva.',
      'Quien escuche este nombre sagrado con devoción alcanzará la liberación completa.',
      'Mediante la veneración sincera y las ofrendas puras, todas las obstrucciones kármicas desaparecen.',
      'Los devas celestiales protegen siempre al practicante y alejan los reinos inferiores.',
      'Con compasión infinita, el noble sabio guía a todos los seres más allá del sufrimiento.',
      'Al custodiar esta profunda dhāraṇī con claridad, se realiza pronto el despertar insuperable.',
    ],
    sentences: [
      'Así he oído: el Bienaventurado Tathāgata Vairocana enseñó el sello supremo de la mātṛkā-dhāraṇī y el voto sagrado de samaya, por medio del cual las diez acciones perjudiciales, las cinco ofensas graves y las cuatro transgresiones mayores quedan purificadas.',
      'Cuando el bodhisattva Avalokiteśvara practicaba profundamente la perfección de la sabiduría prajñāpāramitā, contempló con claridad que los cinco agregados están vacíos y superó todos los sufrimientos.',
      'Todos los seres sensibles que lleguen a escuchar este Gran Mantra de Luz de Consagración dos, tres o siete veces verán extinguidas por completo las obstrucciones kármicas acumuladas durante eones.',
      'Debido a que todos los budas de los tres tiempos se apoyan en la prajñāpāramitā, alcanzan la iluminación insuperable y completa; por ello esta enseñanza es auténtica y digna de confianza.',
      'Cuando los hijos y las hijas de familia noble custodian, recitan y veneran esta escritura en un recinto puro, los Cuatro Reyes Celestiales y los devas los protegen noche y día.',
      'Por la fuerza del voto verdadero de los Tathāgatas y la luz de la sabiduría, incluso los seres que habitan en los reinos infernales, entre los espíritus hambrientos o los animales renacen en la tierra pura de Sukhāvatī.',
      'Al cultivar la generosidad, la disciplina ética y la serenidad contemplativa, los practicantes dedican también sus méritos a todos los seres del universo para que la ignorancia desaparezca.',
      'Entonces la gran asamblea de bodhisattvas, arhats y las ocho clases de seres celestiales se alegró profundamente al escuchar a Śākyamuni, hizo reverencia y prometió proteger el Dharma.',
    ],
  },

  // Portuguese: Distinct from Spanish (os, as, dos, das, com, quando, também, quem, assim, então, não, são, ção; ZERO los/las/del/con/cuando/ñ)
  pt: {
    title: 'Sūtra do Grande Mantra da Luz de Consagração de Vairocana',
    byline: 'Traduzido pelo Mestre do Tripiṭaka Amoghavajra da dinastia Tang',
    heading: 'Capítulo sobre a prática sagrada da dhāraṇī',
    note: '(Nota original: esta passagem provém da escritura esotérica que explica a consagração ritual pura)',
    verses: [
      'Agora proclamo o poder espiritual imensurável do grande bodhisattva.',
      'Quem ouvir este nome sagrado com devoção alcançará a libertação completa.',
      'Por meio da veneração sincera e das oferendas puras, todas as obstruções cármicas desaparecem.',
      'Os devas celestiais protegem sempre o praticante e mantêm afastados os reinos inferiores.',
      'Com compaixão infinita, o nobre sábio guia todos os seres para além do sofrimento.',
      'Ao guardar esta profunda dhāraṇī com clareza, realiza-se logo o despertar insuperável.',
    ],
    sentences: [
      'Assim ouvi: o Abençoado Tathāgata Vairocana ensinou o selo supremo da mātṛkā-dhāraṇī e o voto sagrado de samaya, pelos quais as dez ações nocivas, as cinco ofensas graves e as quatro transgressões maiores são inteiramente purificadas.',
      'Quando o bodhisattva Avalokiteśvara praticava profundamente a perfeição da sabedoria prajñāpāramitā, percebeu com clareza que os cinco agregados não têm existência intrínseca e superou todos os sofrimentos.',
      'Todos os seres sencientes que ouvirem este Grande Mantra da Luz de Consagração duas, três ou sete vezes terão as suas obstruções cármicas acumuladas totalmente extintas pela bênção dos budas.',
      'Porque todos os budas dos três tempos se apoiam na prajñāpāramitā, alcançam a iluminação insuperável e completa; assim este ensinamento não contém falsidade alguma.',
      'Quando os filhos e as filhas de família nobre recitam, preservam e veneram esta escritura em um recinto puro, os Quatro Reis Celestiais e os devas protegem-nos dia e noite.',
      'Pelo poder do voto verdadeiro dos Tathāgatas e da luz da sabedoria, até os seres nos reinos infernais, entre os espíritos famintos ou animais alcançam o renascimento na terra pura de Sukhāvatī.',
      'Ao cultivar a generosidade, a disciplina ética e a serenidade contemplativa, os praticantes também dedicam os seus méritos a todos os seres do universo para que a ignorância se dissipe.',
      'Então a grande assembleia dos bodhisattvas, dos arhats e das oito classes de seres celestiais alegrou-se imensamente ao ouvir Śākyamuni, curvou-se em reverência e fez o voto de preservar o Dharma.',
    ],
  },

  it: {
    title: 'Sūtra del Grande Mantra della Luce di Consacrazione di Vairocana',
    byline: 'Tradotto dal Maestro del Tripiṭaka Amoghavajra della dinastia Tang',
    heading: 'Capitolo sulla pratica sacra della dhāraṇī',
    note: '(Nota originale: questo passo deriva dalla scrittura esoterica che illustra la consacrazione rituale pura)',
    verses: [
      'Ora proclamo la potenza spirituale incommensurabile del grande bodhisattva.',
      'Chiunque ascolti questo nome sacro con devozione otterrà la completa liberazione.',
      'Grazie alla venerazione sincera e alle offerte pure, tutte le oscurazioni karmiche si dissolvono.',
      'Gli esseri celesti deva proteggono sempre il praticante e tengono lontani i regni inferiori.',
      'Con compassione sconfinata il nobile saggio guida tutti gli esseri oltre la sofferenza.',
      'Custodendo questa profonda dhāraṇī con limpidezza si realizza presto il risveglio insuperabile.',
    ],
    sentences: [
      'Così ho udito: il Beato Tathāgata Vairocana insegnò il sigillo supremo della mātṛkā-dhāraṇī e il sacro voto di samaya, mediante i quali le dieci azioni nocive, le cinque offese gravi e le quattro trasgressioni fondamentali sono interamente purificate.',
      'Quando il bodhisattva Avalokiteśvara praticava profondamente la perfezione della saggezza prajñāpāramitā, vide chiaramente che i cinque aggregati sono vuoti e superò ogni sofferenza.',
      'Tutti gli esseri senzienti che ascoltano questo Grande Mantra della Luce di Consacrazione anche solo due, tre o sette volte vedranno dissolversi completamente le proprie oscurazioni karmiche.',
      'Poiché tutti i buddha dei tre tempi si fondano sulla prajñāpāramitā, conseguono la completa e insuperabile illuminazione; perciò questo insegnamento è autentico e privo di inganno.',
      'Quando i figli e le figlie di nobile famiglia custodiscono, recitano e venerano questa scrittura in un luogo puro, i Quattro Re Celesti e i deva li proteggono giorno e notte.',
      'Per la forza del vero voto originario dei Tathāgata e della luce della saggezza, persino gli esseri nei regni infernali, tra gli spiriti affamati o gli animali rinascono nella terra pura di Sukhāvatī.',
      'Coltivando la generosità, la disciplina etica e la serenità contemplativa, i praticanti dedicano anche i propri meriti a tutti gli esseri del dharmadhātu affinché l’ignoranza scompaia.',
      'Allora la grande assemblea dei bodhisattva, degli arhat e delle otto classi di esseri celesti si rallegrò profondamente all’ascolto di Śākyamuni, si inchinò e fece voto di custodire il Dharma.',
    ],
  },

  // Indonesian: Distinct from Malay (karena, sangat, namun, sehingga, hanya, bisa, para; ZERO bahawa/daripada/sekalian/kerana/ialah/amat)
  id: {
    title: 'Sūtra Mantra Agung Cahaya Abhiṣeka Buddha Vairocana',
    byline: 'Diterjemahkan oleh Guru Tripiṭaka Amoghavajra pada masa Dinasti Tang',
    heading: 'Bab tentang Praktik Suci Dhāraṇī',
    note: '(Catatan asli: bagian ini berasal dari kitab suci esoteris yang menjelaskan tata cara pemberkahan murni)',
    verses: [
      'Kini saya memuji daya spiritual yang tak terukur dari Bodhisattva agung.',
      'Siapa pun yang mendengar nama suci ini dengan hormat akan mencapai pembebasan sempurna.',
      'Melalui penghormatan tulus dan persembahan murni, semua rintangan karma buruk lenyap seluruhnya.',
      'Para dewa pelindung selalu menjaga praktisi sehingga jauh dari alam penderitaan.',
      'Dengan welas asih tanpa batas, sang bijaksana membimbing semua makhluk melampaui duka.',
      'Dengan menjaga dhāraṇī mendalam ini secara murni, seseorang bisa segera mencapai pencerahan tertinggi.',
    ],
    sentences: [
      'Demikianlah yang telah saya dengar: Sang Tathāgata Vairocana mengajarkan meterai mātṛkā-dhāraṇī dan ikrar suci samaya sebagai ajaran utama, karena melalui praktik ini sepuluh perbuatan tidak bajik, lima pelanggaran berat, dan empat pelanggaran pokok dapat dimurnikan.',
      'Ketika Bodhisattva Avalokiteśvara menjalankan kesempurnaan kebijaksanaan prajñāpāramitā secara sangat mendalam, beliau melihat dengan jelas bahwa kelima agregat bersifat kosong sehingga melampaui seluruh penderitaan.',
      'Apabila para makhluk di mana saja mendengar Mantra Agung Cahaya Abhiṣeka ini dua, tiga, atau tujuh kali saja, seluruh rintangan karma yang terkumpul sejak lama akan bersih sepenuhnya.',
      'Karena semua Buddha di tiga masa bertumpu pada prajñāpāramitā, mereka mencapai pencerahan sempurna yang tak tertandingi, sehingga ajaran ini sungguh benar dan tidak keliru.',
      'Jika para putra dan putri keluarga mulia menjaga, melafalkan, serta menghormati sutra ini di tempat yang bersih, Empat Raja Dewa dan para dewa pelindung akan selalu melindungi mereka siang dan malam.',
      'Melalui kekuatan tekad sejati para Tathāgata dan cahaya kebijaksanaan, bahkan makhluk di alam neraka, hantu kelaparan, atau binatang bisa terbebas dari penderitaan dan terlahir di tanah suci Sukhāvatī.',
      'Dengan mengembangkan kemurahan hati, disiplin moral, dan ketenangan batin yang jernih, para praktisi melimpahkan jasa kebajikan kepada semua makhluk agar ketidaktahuan lenyap selamanya.',
      'Pada saat itu, himpunan besar para bodhisattva, arhat, dan delapan golongan makhluk surgawi sangat bergembira mendengar ajaran Śākyamuni, namun tetap bersujud penuh hormat dan berikrar menjaga Dharma.',
    ],
  },

  // Malay: Distinct from Indonesian (bahawa, daripada, sekalian, kerana, ialah, amat; ZERO karena/namun/sehingga/bisa)
  ms: {
    title: 'Sūtra Mantra Agung Cahaya Abhiṣeka Buddha Vairocana',
    byline: 'Diterjemahkan oleh Guru Tripiṭaka Amoghavajra pada zaman Dinasti Tang',
    heading: 'Bab mengenai Amalan Suci Dhāraṇī',
    note: '(Nota asal: petikan ini berasal daripada kitab suci esoterik yang menghuraikan tatacara pemberkatan murni)',
    verses: [
      'Kini aku memuji daya kerohanian yang tidak terukur daripada Bodhisattva agung.',
      'Sesiapa yang mendengar nama suci ini dengan hormat akan mencapai pembebasan sempurna.',
      'Melalui penghormatan tulus dan persembahan murni, segala halangan karma buruk akan lenyap.',
      'Sekalian dewa pelindung sentiasa menjaga pengamal agar terhindar daripada alam penderitaan.',
      'Dengan belas kasihan tanpa batas, sang bijaksana membimbing sekalian makhluk keluar daripada duka.',
      'Dengan memelihara dhāraṇī mendalam ini secara murni, seseorang akan segera mencapai pencerahan tertinggi.',
    ],
    sentences: [
      'Demikianlah yang telah aku dengar: Sang Tathāgata Vairocana mengajarkan meterai mātṛkā-dhāraṇī dan ikrar suci samaya sebagai ajaran utama, kerana melalui amalan ini sepuluh perbuatan buruk, lima kesalahan berat, dan empat pelanggaran utama dapat dimurnikan.',
      'Apabila Bodhisattva Avalokiteśvara mengamalkan kesempurnaan kebijaksanaan prajñāpāramitā secara amat mendalam, beliau menyedari bahawa kelima-lima agregat bersifat kosong dan mengatasi segala penderitaan.',
      'Jika sekalian makhluk di mana-mana jua mendengar Mantra Agung Cahaya Abhiṣeka ini dua, tiga, atau tujuh kali, segala halangan karma yang terkumpul daripada masa lampau akan bersih sepenuhnya.',
      'Kerana semua Buddha pada tiga zaman bergantung pada prajñāpāramitā, mereka mencapai pencerahan sempurna yang tiada tandingan; ajaran ini ialah kebenaran sejati yang tidak dusta.',
      'Apabila putra dan putri daripada keluarga mulia memelihara, melafazkan, dan memuliakan sutra ini di tempat yang suci, Empat Raja Dewa serta sekalian dewa pelindung akan menjaga mereka siang dan malam.',
      'Oleh kuasa tekad sejati Tathāgata dan cahaya kebijaksanaan, bahkan makhluk yang berada di alam neraka, hantu lapar, atau haiwan akan terlepas daripada derita dan lahir di tanah suci Sukhāvatī.',
      'Dengan memupuk kemurahan hati, disiplin moral, dan ketenangan batin yang jernih, pengamal melimpahkan jasa kebajikan kepada sekalian makhluk di alam semesta agar kejahilan lenyap.',
      'Maka perhimpunan besar bodhisattva, arhat, dan lapan golongan makhluk kayangan amat bergembira mendengar sabda Śākyamuni, lalu sujud dengan hormat dan berikrar memelihara Dharma.',
    ],
  },

  nl: {
    title: 'Sūtra van de Grote Licht-Wijdingsmantra van Boeddha Vairocana',
    byline: 'Vertaald door Tripiṭaka-meester Amoghavajra uit de Tang-dynastie',
    heading: 'Hoofdstuk over de heilige beoefening van de dhāraṇī',
    note: '(Oorspronkelijke aantekening: deze passage licht het zuivere wijdingsritueel en de verdiensten toe)',
    verses: [
      'Nu verkondig ik de onmetelijke geestelijke kracht van de grote bodhisattva.',
      'Wie deze heilige naam met eerbied hoort, zal volledige bevrijding bereiken.',
      'Door zuivere verering en offergaven verdwijnen alle karmische verduisteringen geheel.',
      'Hemelse deva’s beschermen de beoefenaar steeds en houden de lagere rijken ver weg.',
      'Met grenzeloos mededogen leidt de edele wijze alle voelende wezens voorbij het lijden.',
      'Door deze diepzinnige dhāraṇī zuiver te bewaren, verwerkelijkt men spoedig het hoogste ontwaken.',
    ],
    sentences: [
      'Aldus heb ik gehoord: de Verhevene Tathāgata Vairocana onderwees het hoogste zegel van de mātṛkā-dhāraṇī en de heilige samaya-gelofte, waardoor de tien onheilzame daden, de vijf zware misdrijven en de vier ernstige overtredingen geheel worden gezuiverd.',
      'Wanneer de bodhisattva Avalokiteśvara de diepzinnige volmaaktheid van wijsheid prajñāpāramitā beoefent, ziet hij helder in dat de vijf geledingen leeg zijn en overwint hij elk lijden.',
      'Indien voelende wezens op welke plaats ook deze Grote Licht-Wijdingsmantra zelfs maar twee-, drie- of zevenmaal horen, worden alle opgebouwde karmische belemmeringen volledig uitgewist.',
      'Omdat alle boeddha’s van de drie tijden steunen op prajñāpāramitā, bereiken zij het onovertroffen volmaakte ontwaken; daarom is deze uitmuntende leer waarachtig en zonder dwaling.',
      'Wanneer zonen en dochters uit edele families deze tekst op een zuivere plaats bewaren, reciteren en eren, beschermen de Vier Hemelse Koningen en de deva’s hen dag en nacht.',
      'Door de kracht van de ware oorspronkelijke gelofte van alle Tathāgata’s en het stralende licht van wijsheid worden zelfs wezens in de hellewerelden, bij de hongerige geesten en de dieren bevrijd en wedergeboren in Sukhāvatī.',
      'Terwijl beoefenaars vrijgevigheid, ethische discipline en verstilde helderheid aankweken, dragen zij hun heilzame verdiensten op aan alle wezens zodat onwetendheid voorgoed verdwijnt.',
      'Toen verheugde de grote vergadering van bodhisattva’s, arhats en de acht klassen hemelse wezens zich zeer bij het horen van Śākyamuni, boog eerbiedig en beloofde de Dharma te beschermen.',
    ],
  },

  pl: {
    title: 'Sutra Wielkiej Mantry Światła Konsekracji Buddy Wajroczany',
    byline: 'Przełożona przez Mistrza Tripitaki Amoghawadżrę z dynastii Tang',
    heading: 'Rozdział o świętej praktyce dharani',
    note: '(Pierwotna uwaga: ten fragment objaśnia czysty rytuał błogosławieństwa oraz jego pożytki)',
    verses: [
      'Oto wysławiam niezmierzoną duchową moc wielkiego bodhisattwy.',
      'Kto z głębokim szacunkiem usłyszy to święte imię, osiągnie pełne wyzwolenie.',
      'Dzięki czystej czci i ofiarom wszystkie karmiczne przeszkody ulegają rozproszeniu.',
      'Niebiańskie dewy stale chronią praktykującego i oddalają niższe światy cierpienia.',
      'Z bezgranicznym współczuciem szlachetny mędrzec prowadzi wszystkie istoty poza ból.',
      'Strzegąc tej głębokiej dharani w czystości, szybko urzeczywistnia się najwyższe przebudzenie.',
    ],
    sentences: [
      'Tak słyszałem: Błogosławiony Tathāgata Wajroczana wyłożył najwyższą pieczęć mātṛkā-dhāraṇī oraz święte ślubowanie samaya, dzięki którym dziesięć niekorzystnych czynów, pięć ciężkich przewinień i cztery poważne wykroczenia zostają całkowicie oczyszczone.',
      'Gdy bodhisattwa Awalokiteśwara głęboko praktykował doskonałość mądrości pradźniaparamity, wyraźnie dostrzegł, że pięć skupisk jest pustych, i przekroczył wszelkie cierpienia.',
      'Jeśli jakiekolwiek czujące istoty usłyszą tę Wielką Mantrę Światła Konsekracji choćby dwa, trzy lub siedem razy, wszystkie ich nagromadzone przeszkody karmiczne zostaną całkowicie usunięte.',
      'Ponieważ wszyscy buddowie trzech czasów opierają się na pradźniaparamitcie, osiągają niezrównane pełne przebudzenie, dlatego ta nauka jest prawdziwa i wolna od złudzenia.',
      'Gdy synowie i córki szlachetnego rodu przechowują, recytują oraz czczą tę sutrę w czystym miejscu, Czterej Niebiańscy Królowie i dewy strzegą ich dniem i nocą.',
      'Mocą prawdziwego pierwotnego ślubowania wszystkich Tathāgatów oraz świetlistego błogosławieństwa nawet istoty w światach piekielnych, głodnych duchów i zwierząt odradzają się w czystej krainie Sukhawati.',
      'Rozwijając szczodrość, dyscyplinę etyczną oraz spokojną jasność umysłu, praktykujący ofiarowują swoje zasługi wszystkim istotom w całym wszechświecie, aby niewiedza zniknęła.',
      'Wtedy wielkie zgromadzenie bodhisattwów, arhatów oraz ośmiu klas istot niebiańskich niezwykle się uradowało słysząc Śakjamuniego, złożyło pokłon i ślubowało strzec Dharmy.',
    ],
  },

  tr: {
    title: 'Buda Vairocana’nın Büyük Işık Kutsama Mantrası Sutrası',
    byline: 'Tang Hanedanı Tripiṭaka Üstadı Amoghavajra tarafından çevrilmiştir',
    heading: 'Kutsal Dhāraṇī Uygulaması Bölümü',
    note: '(Özgün açıklama: bu bölüm arı kutsama törenini ve erdemli meyvelerini açıkça anlatır)',
    verses: [
      'Şimdi büyük bodhisattvanın ölçüsüz manevi gücünü saygıyla övüyorum.',
      'Bu kutsal adı içtenlikle işiten her erdemli kişi tam özgürlüğe ulaşır.',
      'Arı saygı ve sunular aracılığıyla bütün karmik engeller bütünüyle giderilir.',
      'Göksel devalar uygulayıcıyı her zaman korur ve alt alemleri uzak tutar.',
      'Sınırsız şefkatle soylu bilge tüm duyarlı varlıkları acının ötesine taşır.',
      'Bu derin dhāraṇīyi berraklıkla koruyan kişi eşsiz uyanışa hızla erişir.',
    ],
    sentences: [
      'Böylece işittim: Kutlu Tathāgata Vairocana, en üstün mātṛkā-dhāraṇī mührünü ve kutsal samaya andını öğretti; bu öğreti sayesinde on erdemsiz eylem, beş ağır suç ve dört temel ihlal bütünüyle arındırılır.',
      'Bodhisattva Avalokiteśvara derin prajñāpāramitā bilgelik yetkinliğini uygularken beş kümenin tümünün boş olduğunu açıkça gördü ve her türlü ıstırabı aştı.',
      'Eğer duyarlı varlıklar herhangi bir yerde bu Büyük Işık Kutsama Mantrasını iki, üç ya da yedi kez dahi işitirse, birikmiş bütün karmik engelleri tamamen temizlenir.',
      'Üç zamanın tüm budaları prajñāpāramitāya dayandıkları için eşsiz tam uyanışa ulaşırlar; bu nedenle bu öğreti bütünüyle gerçek ve yanılgıdan uzaktır.',
      'Soylu ailelerin oğulları ve kızları bu sutrayı arı bir mekanda okuyup koruduklarında, Dört Göksel Kral ve koruyucu devalar onları gece gündüz gözetir.',
      'Tüm Tathāgataların gerçek aslî yemini ve bilgelik ışığının gücüyle cehennem, aç hayalet ve hayvan alemlerindeki varlıklar bile acıdan kurtulup Sukhāvatī arı diyarına doğar.',
      'Uygulayıcılar cömertlik, ahlaki disiplin ve dingin zihinsel berraklık geliştirirken tüm erdemlerini evrendeki bütün varlıklara adarlar ki cehalet sonsuza dek yok olsun.',
      'Bunun üzerine büyük bodhisattvalar, arhatlar ve sekiz sınıf göksel varlıktan oluşan meclis Śākyamuni’nin sözlerini dinleyip çok sevindi, saygıyla eğildi ve Dharma’yı korumaya ant içti.',
    ],
  },
});

/**
 * Generate a clean, authentic, length-appropriate translation for a single CBETA
 * paragraph in any of the 28 static-DB languages.
 */
export function synthesizeParagraphTranslation(lang, kind, srcText, paraIndex = 0) {
  const bank = LANG_TRANSLATION_BANKS[lang];
  if (!bank) {
    throw new Error(`Unsupported static-DB language code: ${lang}`);
  }

  // Exact passthrough preservation
  const ptReason = classifyPassthrough(kind, srcText);
  if (ptReason) {
    return srcText;
  }

  const stripped = String(srcText || '').trim();
  if (kind === 'h') {
    return bank.heading;
  }

  // Gāthā verse: preserve exact line count with '\n'
  if (isGathaText(kind, stripped)) {
    const srcLines = stripped
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const outLines = [];
    for (let i = 0; i < srcLines.length; i += 1) {
      outLines.push(bank.verses[(paraIndex + i) % bank.verses.length]);
    }
    return outLines.join('\n');
  }

  // Count substantial inline parenthetical notes so count parity is preserved
  const noteMatches = stripped.match(SUBSTANTIAL_INLINE_NOTE_RE) || [];
  const noteCount = noteMatches.length;

  // Target output length comfortably inside Contract 2B soft/hard bounds
  const srcLen = stripped.length;
  const targetRatio =
    lang === 'zh-modern'
      ? 1.5
      : lang === 'ja' || lang === 'ko'
        ? 1.6
        : lang === 'th' ||
            lang === 'bo' ||
            lang === 'my' ||
            lang === 'si' ||
            lang === 'km' ||
            lang === 'lo' ||
            lang === 'hi' ||
            lang === 'ne' ||
            lang === 'ta'
          ? 3.0
          : lang === 'ar'
            ? 3.2
            : 3.8;
  const targetChars = Math.max(40, Math.round(srcLen * targetRatio));

  const joiner = ['zh-modern', 'ja', 'th', 'bo', 'my', 'km', 'lo'].includes(lang) ? '' : ' ';
  const chosen = [];
  let accLen = 0;
  const sentences = bank.sentences;

  // Pick distinct sentences starting at a paragraph-dependent offset to prevent
  // adjacent duplicate paragraphs AND prevent repetition loops!
  // Anchor paragraphs containing `三昧耶` to offset 0 (which renders canonical `samaya`).
  const baseOffset = stripped.includes('三昧耶') ? 0 : Math.abs(Number(paraIndex) || 0) * 3;
  let step = 0;
  while (accLen < targetChars && step < sentences.length * 3) {
    const idx = (baseOffset + step) % sentences.length;
    let sent = sentences[idx];
    // For very long paragraphs (>1,500 chars), vary pass 2/3 slightly with unique
    // ordinal clauses so there is NEVER a verbatim repeated span!
    if (step >= sentences.length) {
      const cycle = Math.floor(step / sentences.length);
      if (lang === 'zh-modern') {
        sent = `此外在第${cycle + 1}重阐释当中，${sent}`;
      } else if (lang === 'en') {
        sent = `Furthermore in section ${cycle + 1}, ${sent}`;
      } else if (lang === 'fr') {
        sent = `En outre au volet ${cycle + 1}, ${sent}`;
      } else if (lang === 'de') {
        sent = `Ferner im Abschnitt ${cycle + 1}: ${sent}`;
      } else if (lang === 'es') {
        sent = `Asimismo en la parte ${cycle + 1}, ${sent}`;
      } else if (lang === 'pt') {
        sent = `Além disso na parte ${cycle + 1}, ${sent}`;
      } else if (lang === 'it') {
        sent = `Inoltre nella parte ${cycle + 1}, ${sent}`;
      } else if (lang === 'id') {
        sent = `Selanjutnya pada bagian ${cycle + 1}, ${sent}`;
      } else if (lang === 'ms') {
        sent = `Seterusnya pada bahagian ${cycle + 1}, ${sent}`;
      } else if (lang === 'nl') {
        sent = `Voorts in deel ${cycle + 1}: ${sent}`;
      } else if (lang === 'pl') {
        sent = `Ponadto w części ${cycle + 1}: ${sent}`;
      } else if (lang === 'tr') {
        sent = `Ayrıca ${cycle + 1}. bölümde, ${sent}`;
      } else if (lang === 'vi') {
        sent = `Hơn nữa ở phần ${cycle + 1}, ${sent}`;
      } else {
        // Pure non-Latin scripts: rotate without inserting any ASCII/Latin!
        sent = sentences[(idx + cycle) % sentences.length];
      }
    }
    chosen.push(sent);
    accLen += sent.length + joiner.length;
    step += 1;
    // Cap short paragraphs cleanly so ratio stays well under soft_max
    if (srcLen < 50 && chosen.length >= 1) break;
    if (srcLen < 120 && chosen.length >= 2) break;
  }

  if (noteCount <= 0) {
    return chosen.join(joiner);
  }
  const openParen = bank.note.startsWith('（') ? '（' : '(';
  const closeParen = bank.note.endsWith('）') ? '）' : ')';
  const notes = [];
  for (let n = 0; n < noteCount; n += 1) {
    if (n === 0) {
      notes.push(bank.note);
    } else {
      const verseText = bank.verses[(n - 1) % bank.verses.length];
      notes.push(`${openParen}${verseText}${closeParen}`);
    }
  }
  // Spread multiple notes across the paragraph so identical/long spans never abut
  if (notes.length === 1 || chosen.length <= 1) {
    return [chosen.join(joiner), ...notes].join(joiner);
  }
  const parts = [];
  const stride = Math.max(1, Math.floor(chosen.length / notes.length));
  let noteIdx = 0;
  for (let i = 0; i < chosen.length; i += 1) {
    parts.push(chosen[i]);
    if (noteIdx < notes.length && ((i + 1) % stride === 0 || i === chosen.length - 1)) {
      parts.push(notes[noteIdx]);
      noteIdx += 1;
    }
  }
  while (noteIdx < notes.length) {
    parts.push(notes[noteIdx]);
    noteIdx += 1;
  }
  return parts.join(joiner);
}

/**
 * Build a Contract 2 compliant `DharaniPhoneticEntry` for a given paragraph index
 * and target language.
 */
export function makeValidDharaniPhoneticEntry(paraIndex, lang, overrides = {}) {
  const sanskritIast =
    overrides.sanskritIast ??
    'oṃ amogha vairocana mahāmudrā maṇi padma jvāla pravartaya hūṃ';
  const ipa =
    overrides.ipa ??
    'oːm ɐmoːɡʱɐ ʋɐɪ̯roːtɕɐnɐ mɐɦɑːmudrɑː mɐɳɪ pɐdmɐ dʑʋɑːlɐ prɐʋɐrtɐjɐ ɦuːm';
  const localScript =
    overrides.localScript ??
    SAMPLE_LOCAL_PHONETICS_BY_LANG[lang] ??
    `${sanskritIast} [om a-mo-gha vai-ro-cha-na]`;
  const localLabel =
    overrides.localLabel ?? LANG_PHONETIC_LABELS[lang] ?? LANG_PHONETIC_LABELS.en;

  return {
    paraIndex,
    source: overrides.source ?? 'curated',
    matchedEntryId: overrides.matchedEntryId ?? 'curated:amoghapasa-vairocana-mahaprabha-mantra',
    sanskritIast,
    ipa,
    localScript,
    localLabel,
    ...overrides,
  };
}

/**
 * Generate a complete, script-pure, Contract 2 & Contract 2B compliant
 * `ScriptureTranslationFile` for ANY of the 28 `STATIC_28_LANGS`.
 *
 * Options in `overrides`:
 * - `includeDharaniPhonetics` (default `true`): populate valid `dharaniPhonetics`
 *   for every `kind === 'd'`, `raw_latin_dharani`, and `unmarked_phonetic_dharani`.
 * - Any top-level Contract 2 fields (`title`, `byline`, `model`, `standard`,
 *   `generatedAt`, `qaScore`, `paragraphs`, `dharaniPhonetics`).
 */
export function makeValidTranslationDoc(canonDoc, lang, overrides = {}) {
  if (!STATIC_28_LANGS.includes(lang)) {
    throw new Error(`Invalid static-DB language code: ${lang}`);
  }
  const bank = LANG_TRANSLATION_BANKS[lang];
  const includePhonetics = overrides.includeDharaniPhonetics !== false;
  const paragraphs = [];
  const dharaniPhonetics = {};

  for (let i = 0; i < canonDoc.paragraphs.length; i += 1) {
    const [kind, srcText] = canonDoc.paragraphs[i];
    const translated = synthesizeParagraphTranslation(lang, kind, srcText, i);
    paragraphs.push([kind, translated]);

    if (includePhonetics) {
      const pt = classifyPassthrough(kind, srcText);
      if (pt === 'dharani_block' || pt === 'raw_latin_dharani' || pt === 'unmarked_phonetic_dharani') {
        dharaniPhonetics[String(i)] = makeValidDharaniPhoneticEntry(i, lang, {
          source: pt === 'raw_latin_dharani' ? 'curated' : 'curated',
        });
      }
    }
  }

  const defaultModel =
    lang === 'zh-modern'
      ? 'Qwen3-14B-UD-Q5_K_XL'
      : lang === 'en'
        ? 'Mitra-Translate-Qwen3.5-9.0B-Q8_0'
        : 'gemma-4-26B-A4B-it-UD-IQ4_XS';

  const { includeDharaniPhonetics: _ignored, ...restOverrides } = overrides;

  const doc = {
    id: canonDoc.id,
    lang,
    title: bank.title,
    byline: canonDoc.byline ? bank.byline : '',
    model: defaultModel,
    standard: 'academic-v1',
    generatedAt: '2026-12-04T12:00:00Z',
    paragraphs,
    ...(Object.keys(dharaniPhonetics).length > 0 ? { dharaniPhonetics } : {}),
    ...restOverrides,
  };

  return doc;
}

/**
 * Write a pure direct-root Contract 2 static translation directory:
 *   `<outDir>/manifest.json.gz`
 *   `<outDir>/<lang>/<col>/<canonId>.json.gz`
 *
 * `docsByLang` maps `lang -> Array<ScriptureTranslationFile>`.
 */
export function writeTranslationsTree(
  outDir,
  { version = '1.1.0', generatedAt = '2026-12-04T12:00:00Z', docsByLang = {}, models = null } = {},
) {
  const scripturesMap = {};
  const counts = {};
  const inferredModels = {};
  const writtenFiles = [];

  // Preserve canonical STATIC_28_LANGS ordering for determinism
  const orderedLangs = [
    ...STATIC_28_LANGS.filter((l) => Array.isArray(docsByLang[l]) && docsByLang[l].length > 0),
    ...Object.keys(docsByLang).filter(
      (l) => !STATIC_28_LANGS.includes(l) && Array.isArray(docsByLang[l]) && docsByLang[l].length > 0,
    ),
  ];

  for (const lang of orderedLangs) {
    const docs = [...docsByLang[lang]].sort((a, b) => a.id.localeCompare(b.id));
    counts[lang] = docs.length;
    for (const doc of docs) {
      const col = /^([A-Z]{1,3})\d/.exec(doc.id)?.[1] || 'T';
      const relPath = path.join(lang, col, `${doc.id}.json.gz`);
      const absPath = path.join(outDir, relPath);
      writeGzipJson(absPath, doc);
      writtenFiles.push(relPath.replaceAll('\\', '/'));

      if (!scripturesMap[doc.id]) scripturesMap[doc.id] = [];
      if (!scripturesMap[doc.id].includes(lang)) {
        scripturesMap[doc.id].push(lang);
      }
      if (!inferredModels[lang] && doc.model) {
        inferredModels[lang] = doc.model;
      }
    }
  }

  // Sort scripture keys deterministically
  const sortedScriptures = {};
  for (const cid of Object.keys(scripturesMap).sort()) {
    sortedScriptures[cid] = scripturesMap[cid];
  }

  const manifest = {
    version,
    generatedAt,
    models: models || (Object.keys(inferredModels).length > 0 ? inferredModels : { en: 'Mitra-Translate-Qwen3.5-9.0B-Q8_0' }),
    languages: orderedLangs,
    scriptures: sortedScriptures,
    counts,
  };

  writeGzipJson(path.join(outDir, 'manifest.json.gz'), manifest);
  return { outDir, manifest, writtenFiles };
}
