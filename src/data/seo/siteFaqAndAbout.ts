/**
 * src/data/seo/siteFaqAndAbout.ts
 *
 * 36 High-Intent Bilingual Pan-Buddhist & Platform Q&As (`SITE_GLOBAL_FAQS`)
 * + Authoritative Landing Page Copy (`SITE_STATIC_PAGES`) for `/ai`, `/phonetics`, `/faq`, `/about`.
 */

import type { SeoFaqItem, SiteStaticPageMeta } from './seoContracts';

export const SITE_GLOBAL_FAQS: SeoFaqItem[] = [
  // --- I. Core Buddhism & Philosophy (10) ---
  {
    qZh: '佛教的核心教义是什么？',
    qEn: 'What are the core teachings of Buddhism?',
    aZh: '佛教以释迦牟尼佛亲证之「缘起法」「三法印（诸行无常、诸法无我、涅槃寂静）」与「四圣谛（苦、集、灭、道）、八正道」为共同基石，透过戒、定、慧三学断除无明贪爱、息灭烦恼轮回；大乘佛教进而发扬慈悲菩提心与般若空性，普度一切众生共证佛果。',
    aEn: 'Buddhism centers on Dependent Origination, the Three Marks of Existence (impermanence, non-self, Nirvāṇa), the Four Noble Truths, and the Noble Eightfold Path of ethics, meditation, and wisdom—expanded in Mahāyāna through universal compassion (bodhicitta) and insight into emptiness (śūnyatā).',
    citationRef: 'CBETA T02n0099 / SN 56.11',
  },
  {
    qZh: '什么是三法印与一实相印？',
    qEn: 'What are the Three Dharma Seals in Buddhism?',
    aZh: '三法印指「诸行无常（一切因缘法刹那生灭）、诸法无我（一切法无孤立永恒实体）、涅槃寂静（熄灭烦恼即得究竟安乐）」，是鉴别一切法是否合于佛法的根本准则；大乘经典常总摄为空性实相的「一实相印」（《大智度论》T25n1509）。',
    aEn: 'The Three Dharma Seals—all conditioned things are impermanent, all phenomena lack a fixed independent self, and Nirvāṇa is peace—authenticate Buddhist doctrine; Mahāyāna unifies them in the One Seal of Reality (T25n1509).',
    citationRef: 'CBETA T25n1509 / T02n0099',
  },
  {
    qZh: '南传佛教（上座部）、汉传大乘与藏传金刚乘有何异同？',
    qEn: 'How do Theravāda, East Asian Mahāyāna, and Tibetan Vajrayāna differ and agree?',
    aZh: '三大传承同尊释迦牟尼佛、三皈依、四圣谛、八正道与缘起律：南传上座部依巴利三藏重实修解脱与护卫经；汉传大乘依 CBETA 汉文大藏经广弘禅、净、天台、华严、唯识与唐密；藏传佛教依甘珠尔/丹珠尔完备保存印度中观、因明与四部密续。三乘异途同归，皆趣无上觉悟。',
    aEn: 'All three share Śākyamuni Buddha, the Three Refuges, Four Noble Truths, and Dependent Origination. Theravāda preserves the Pāli Canon; East Asian Mahāyāna developed Chan, Pure Land, Tiantai, Huayan, and Tangmi; Tibetan Buddhism preserves late Indian Madhyamaka, logic, and Vajrayāna tantras.',
  },
  {
    qZh: '佛教的「空（Śūnyatā）」是什么意思？和虚无主义有什么区别？',
    qEn: 'What does emptiness (śūnyatā) mean in Buddhism, and how is it different from nihilism?',
    aZh: '「空」指一切事物皆依因缘条件相待而生，没有独立永恒不变的「自性（Svabhāva）」。正因无固定自性，万物才得以生灭变化、修善可转业、凡夫可成佛（《中论》T30n1564）；故空性是缘起生机而非否定因果的虚无主义。',
    aEn: 'Śūnyatā means phenomena lack fixed, isolated self-existence because they arise interdependently. As Nāgārjuna proves (T30n1564), emptiness enables causality, compassion, and spiritual transformation—the exact opposite of nihilism.',
    citationRef: 'CBETA T30n1564',
  },
  {
    qZh: '什么是「涅槃（Nirvāṇa）」？成佛或证涅槃是消失了吗？',
    qEn: 'What is Nirvāṇa? Does it mean annihilation?',
    aZh: '梵文 Nirvāṇa 本义为「吹熄」——熄灭贪欲、瞋恚、愚痴三毒烈火，而非生命断灭。经典称涅槃为无生无灭、离一切戏论痛苦之究竟清凉安乐境界；大乘更阐明「无住涅槃」，不住生死亦不滞寂灭，常以大悲度生。',
    aEn: 'Nirvāṇa literally means "extinguishing"—quenching the fires of greed, hatred, and delusion, not personal annihilation. Mahāyāna teaches Non-Abiding Nirvāṇa: complete inner peace actively engaged in compassionate service.',
    citationRef: 'CBETA T12n0374 / T08n0251',
  },
  {
    qZh: '什么是五戒与十善业道？在家学佛必须受戒吃素吗？',
    qEn: 'What are the Five Precepts and Ten Wholesome Actions? Must lay Buddhists take vows or be vegetarian?',
    aZh: '五戒为不杀生、不偷盗、不邪淫、不妄语、不饮酒；十善业道进一步涵摄不两舌、不恶口、不绮语、不贪、不瞋、不痴（《佛说十善业道经》T15n0600）。在家学佛可循序渐进：先皈依三宝、依力持守五戒，素食则源于大乘慈悲不忍食众生肉之精神（《梵网经》T24n1484），随缘发心而非入门硬性门槛。',
    aEn: 'The Five Precepts refrain from killing, stealing, sexual misconduct, lying, and intoxicants; the Ten Wholesome Paths extend to ethical speech and mind. Lay Buddhists practice progressively; Mahāyāna vegetarianism is cultivated from compassion rather than forced as an entry barrier.',
    citationRef: 'CBETA T24n1484',
  },
  {
    qZh: '佛教怎么看待因果报应与命运？命运可以改变吗？',
    qEn: 'Does Buddhism teach fatalism, or can destiny be changed?',
    aZh: '佛教彻底反对宿命论！业力遵循「因+缘→果」之动态法则：过去业因固然影响现况，但当下的起心动念、改过行善、修持禅定与智慧都在不断创造新因缘。明代《了凡四训》与《僧伽吒经》（T13n0423）、《地藏经》（T13n0412）均详示积善修福足以转变命运。',
    aEn: 'Buddhism explicitly rejects fatalism. Karma unfolds dynamically through present choices and conditions; ethical renewal, generosity, purification, and wisdom actively reshape destiny.',
    citationRef: 'CBETA T13n0423 / T13n0412',
  },
  {
    qZh: '「如来」「佛陀」「菩萨」「阿罗汉」之间有什么区别？',
    qEn: 'What is the difference between Buddha, Tathāgata, Bodhisattva, and Arhat?',
    aZh: '佛陀（Buddha，觉者）与如来（Tathāgata，乘真如之道而来）皆指福慧两足、究竟圆满觉悟之圣者；菩萨（Bodhisattva）指发大菩提心、上求佛道下化众生之大乘行者；阿罗汉（Arhat，应供/杀贼/无生）指断尽烦恼、超出三界生死轮回的声闻极果圣者。',
    aEn: 'Buddha ("Awakened One") and Tathāgata ("Thus-Come/Gone") denote fully perfected enlightenment; a Bodhisattva vows to attain Buddhahood for all beings; an Arhat has eradicated all afflictions and ended cyclic rebirth.',
  },
  {
    qZh: '什么是「六波罗蜜（六度）」？',
    qEn: 'What are the Six Pāramitās (Six Perfections)?',
    aZh: '六波罗蜜即布施（Dāna）、持戒（Śīla）、忍辱（Kṣānti）、精进（Vīrya）、禅定（Dhyāna）、般若（Prajñā），意为「度生死彼岸」之六大菩萨行门，以前五度积聚福德方便、以第六般若空慧导归无执解脱。',
    aEn: 'Generosity (dāna), Ethics (śīla), Patience (kṣānti), Diligence (vīrya), Concentration (dhyāna), and Wisdom (prajñā)—the six transcendent practices carrying bodhisattvas to awakening.',
    citationRef: 'CBETA T25n1509',
  },
  {
    qZh: '初学者想系统了解佛法，应该先读哪几部佛经？',
    qEn: 'Which Buddhist sutras should a beginner read first?',
    aZh: '建议由浅入深四步入门：(1) 基础伦理与核心义理读《佛说四十二章经》（T17n0784）、《八大人觉经》（T17n0779）与巴利《大吉祥经》《慈经》；(2) 般若智慧读《心经》（T08n0251）与《金刚经》（T08n0235）；(3) 慈悲愿行读《普门品》（T09n0262）、《地藏经》（T13n0412）与《药师经》（T14n0450）；(4) 净土禅门读《阿弥陀经》（T12n0366）与《六祖坛经》（T48n2008）。',
    aEn: 'Start with concise classics: (1) Sūtra of 42 Chapters (T17n0784) & Maṅgala/Metta Suttas, (2) Heart Sutra (T08n0251) & Diamond Sutra (T08n0235), (3) Universal Gate (T09n0262), Medicine Buddha (T14n0450), & Kṣitigarbha (T13n0412), and (4) Amitābha Sūtra (T12n0366) & Platform Sutra (T48n2008).',
  },

  // --- II. Dhāraṇīs, Mantras & Sanskrit Pronunciation (11) ---
  {
    qZh: '什么是「陀罗尼（Dhāraṇī）」？与「真言 / 咒（Mantra）」有何异同？',
    qEn: 'What is a Dhāraṇī, and how does it differ from a Mantra?',
    aZh: '梵文 Dhāraṇī 意为「总持」（总一切法、持无量义），能令行者忆持无量佛法善根不失、遮止恶法不生，多为中长篇经典咒语（如大悲咒、楞严咒、尊胜咒）；Mantra（真言/明咒）则偏重简短凝练的本尊密音（如六字大明咒、绿度母心咒），二者在密教实修中常互通并用。',
    aEn: 'Dhāraṇī means "holding/retaining" boundless Dharma meaning and virtue, typically longer canonical recitations (e.g., Great Compassion, Uṣṇīṣavijayā), whereas Mantra refers to concise sacred vocal formulas (e.g., Oṃ Maṇi Padme Hūṃ). Both function together in Buddhist practice.',
    citationRef: 'CBETA T25n1509',
  },
  {
    qZh: '为什么佛经中的陀罗尼和咒语历代译师都音译而不意译？',
    qEn: 'Why are Buddhist mantras and dhāraṇīs transliterated rather than translated?',
    aZh: '唐代玄奘大师提出著名的「五不翻」翻译准则，首条即「秘密故不翻，如陀罗尼」：陀罗尼每一梵语音节皆含多重深层法义与声韵加持（如字轮观与种子字），若强行意译为单一词义反而损减其总持全义，故保留原音。',
    aEn: 'Per Xuanzang’s "Five Untranslatables," dhāraṇīs are kept in their original phonetic form because each syllable encodes layered contemplative meanings and acoustic resonance that prose translation would narrow.',
  },
  {
    qZh: '佛教最著名、最常持诵的四大咒与十小咒分别是哪些？',
    qEn: 'What are the most famous mantras and dhāraṇīs in Chinese Buddhism?',
    aZh: '最核心长咒有《楞严咒》《大悲咒》《佛顶尊胜陀罗尼》《宝箧印陀罗尼》《大随求陀罗尼》；最普及日常短咒为早晚课《十小咒》（如意宝轮王、消灾吉祥、功德宝山、准提、圣无量寿、药师灌顶、观音灵感、七佛灭罪、往生咒、大吉祥天女）以及《心经咒》《六字大明咒》《光明真言》《金刚萨埵百字明》《绿度母心咒》《文殊心咒》。',
    aEn: 'Major long dhāraṇīs include Śūraṅgama, Great Compassion, Uṣṇīṣavijayā, Kāraṇḍamudrā, and Mahāpratisarā; core short mantras include the Ten Small Mantras, Heart Sutra Mantra, Oṃ Maṇi Padme Hūṃ, Mantra of Light, Vajrasattva 100-Syllable, Green Tārā, and Mañjuśrī.',
  },
  {
    qZh: '「Oṃ（唵/嗡）」和「Svāhā（娑婆诃/梭哈）」在佛咒中代表什么？',
    qEn: 'What do "Oṃ" and "Svāhā" mean at the start and end of Buddhist mantras?',
    aZh: '「Oṃ（𑖌𑖼）」由 a-u-m 三音融合而成，居咒首表礼敬归命、唤起诸佛法报化三身加持；「Svāhā（𑖭𑖿𑖪𑖯𑖮𑖯）」居咒尾表善说、供养圆满、息灾成就与吉祥印可。',
    aEn: 'Oṃ (a+u+m) opens a mantra in homage to the Three Bodies of Awakening, while Svāhā seals it with auspicious fulfillment, offering, and pacification.',
  },
  {
    qZh: '古典梵语持诵为什么强调不要吞掉短元音 a（Schwa Deletion）？',
    qEn: 'Why must Classical Sanskrit mantra chanting avoid Hindi schwa deletion?',
    aZh: '现代印地语常省略词尾及部分词中短元音 a（如把 dharma 读作 dharm、buddha 读作 buddh），但古典梵语声明学（Śikṣā）与唐代悉昙对音严格保留每一个短元音 a（dhar-ma、bud-dha、pad-me），否则会破坏陀罗尼的诗律节拍（Guru/Laghu）与原本音节数。',
    aEn: 'Modern Hindi drops many inherent short "a" vowels, whereas Classical Sanskrit Śikṣā and Tang Siddhaṃ strictly pronounce every short "a" (dhar-ma, bud-dha) to preserve accurate syllable count and prosodic meter.',
  },
  {
    qZh: '悉昙梵字（Siddhaṃ）和天城体梵文（Devanāgarī）有什么区别？',
    qEn: 'What is the difference between Siddhaṃ and Devanāgarī Sanskrit scripts?',
    aZh: '二者拼写的是同一种古典梵语，仅字形与历史传承不同：悉昙体（6–12 世纪，Unicode U+11580）随丝路与唐密传入中日韩，保留于大正藏、房山石经与日本密教曼荼罗种子字中；天城体（Unicode U+0900）则是后来通行印度与当代国际学术界的标准梵文字体。本平台同步提供四体实时互转对照。',
    aEn: 'Both write the exact same Classical Sanskrit language: Siddhaṃ (6th–12th c., Unicode U+11580) became the sacred East Asian Buddhist calligraphy script, while Devanāgarī (U+0900) became the standard modern Indian/academic script.',
  },
  {
    qZh: '汉传传统读音（如「南无喝啰怛那哆啰夜耶」）与现代复原梵音应该如何选择？',
    qEn: 'Should I chant using traditional Chinese transliteration or restored Classical Sanskrit?',
    aZh: '二者完全相容：汉传传统读音是唐代译师以中古汉语忠实记录梵音的活态传承，熟习者无需更改；若希望核对原典语义、了解古今音变或学习 48kHz 古典梵语声韵，可在梵音宝典四体对照界面同时参照唐译与梵音。',
    aEn: 'Both are authentic and complementary. Traditional Chinese chanting preserves a living Tang-era phonetic lineage, while restored Classical Sanskrit illuminates the original grammar, meter, and cross-tradition parallels.',
  },
  {
    qZh: '什么是「随韵 ṃ（Anusvāra）」与「止韵 ḥ（Visarga）」？应该怎么读？',
    qEn: 'How are Anusvāra (ṃ) and Visarga (ḥ) pronounced in Sanskrit mantras?',
    aZh: '随韵 ṃ（点于字母上方）在词尾常读双唇鼻音 -m 或轻鼻化，在词中随其后辅音发音部位同化（如 saṃgha 读 saṅ-gha，saṃbuddha 读 sam-bud-dha）；止韵 ḥ（两点于字母右侧）在词尾发轻柔呼气并略带前一元音微弱回响（如 namaḥ 读 na-ma-ha，hrīḥ 读 hrī-hi）。',
    aEn: 'Anusvāra (ṃ) assimilates nasally to the following consonant’s articulation point (e.g., saṃgha → saṅgha; saṃbuddha → sambuddha); Visarga (ḥ) adds a gentle breathy echo of the preceding vowel (namaḥ → na-ma-ha).',
  },
  {
    qZh: '什么是曼荼罗（Maṇḍala）与种子字（Bīja）？',
    qEn: 'What are Maṇḍalas and Bīja seed syllables?',
    aZh: '曼荼罗意为「轮圆具足 / 道场」，以几何圣坛象征诸佛清净觉悟世界与内在心性坛城（如胎藏界、金刚界两部大曼荼罗）；种子字则是以单个悉昙梵字凝练一位本尊的全部功德与法界体性。',
    aEn: 'A Maṇḍala ("circle/sacred assembly") maps awakened reality geometrically (such as the Womb and Diamond Realms), while a Bīja condenses an entire deity’s enlightened qualities into one sacred syllable.',
  },
  {
    qZh: '没有拜师灌顶，自己跟着软件学念大悲咒、心经、准提咒、绿度母心咒如法吗？',
    qEn: 'Is it appropriate to learn and chant popular mantras like Great Compassion or Green Tārā without formal initiation?',
    aZh: '完全如法！大悲咒、楞严咒、心经、十小咒、六字大明咒、绿度母心咒、文殊心咒、药师咒、地藏真言等均属显密普传法门，古今祖师普劝大众恭敬持诵；若进一步修习需特定观想之无上密续本尊法，再求具德善知识口传指导即可。',
    aEn: 'Completely appropriate. All universally transmitted Mahāyāna dhāraṇīs and heart mantras are openly encouraged for sincere daily chanting; only specialized higher tantric visualization liturgies require formal teacher transmission.',
  },
  {
    qZh: '日常持咒计数、时间、地点与回向有什么建议？',
    qEn: 'What are practical guidelines for mantra counting, timing, location, and dedication?',
    aZh: '晨起或睡前择一安静洁净处，以 7、21 或 108 遍为每日稳固定课（亦可配合念珠或金刚持默诵），不必执着于时辰禁忌；诵毕诚心念诵回向偈「愿以此功德，庄严佛净土，上报四重恩，下济三途苦」，将功德回向法界众生。',
    aEn: 'Establish a steady daily routine of 7, 21, or 108 repetitions in a clean, quiet setting—morning or evening—and always conclude by dedicating the merit universally to all sentient beings.',
  },

  // --- III. Scriptures, Merits & Practical Questions (8) ---
  {
    qZh: '《心经》和《金刚经》有什么区别与联系？',
    qEn: 'What is the relationship between the Heart Sutra and the Diamond Sutra?',
    aZh: '二者同属《大般若经》体系：《心经》（260 字，T08n0251）如般若总纲目录，直截点出「五蕴皆空、色空不二」与般若大神咒；《金刚经》（约五千余字，T08n0235）则以佛陀与须菩提层层问答，详演「离四相、无住生心」的般若实修智慧。',
    aEn: 'Both belong to the Prajñāpāramitā corpus: the 260-character Heart Sutra (T08n0251) is the ultra-condensed summary of emptiness and its mantra, while the Diamond Sutra (T08n0235) unpacks non-abiding bodhisattva practice through vivid dialogue.',
    citationRef: 'CBETA T08n0251 / T08n0235',
  },
  {
    qZh: '想求身心安康、消除病苦，佛经中主要推荐哪些经典与真言？',
    qEn: 'Which Buddhist sutras and mantras are traditionally recited for health and healing?',
    aZh: '经典首推《药师琉璃光如来本愿功德经》（T14n0450）及《药师灌顶真言》，另有《圣无量寿决定光明王陀罗尼经》（T19n0936）、《白度母长寿心咒》、《佛母大孔雀明王经》（T19n0982）及巴利《七觉支病经》（SN 46.14–16）；同时佛法强调身心并治，积极配合现代正规医疗。',
    aEn: 'The Medicine Buddha Sūtra & Dhāraṇī (T14n0450), Aparimitāyus Longevity Dhāraṇī (T19n0936), White Tārā, Mahāmāyūrī (T19n0982), and the Pāli Bojjhaṅga healing suttas—always alongside proper medical care.',
    citationRef: 'CBETA T14n0450 / T19n0936',
  },
  {
    qZh: '想为去世亲人超度回向，佛经中依据最充分的方法是什么？',
    qEn: 'What are the most canonical Buddhist practices for dedicating merit to deceased loved ones?',
    aZh: '依《地藏菩萨本愿经》（T13n0412），亡者过世后四十九日（七七）内为其诵经（如《地藏经》《阿弥陀经》《金刚经》）、持诵《往生咒》《光明真言》《宝箧印陀罗尼》《尊胜陀罗尼》并广行放生布施济贫，诚心回向亡者离苦得乐、往生净土。',
    aEn: 'Following the Kṣitigarbha Sūtra (T13n0412), especially within the 49 days after passing, recite the Kṣitigarbha or Amitābha Sūtra, chant the Rebirth Mantra, Mantra of Light, or Uṣṇīṣavijayā, perform charitable acts, and dedicate the merit wholeheartedly.',
    citationRef: 'CBETA T13n0412 / T19n1002',
  },
  {
    qZh: '想开智慧、助学业考试与增强记忆力，推荐修持哪些经咒？',
    qEn: 'Which Buddhist practices cultivate wisdom, memory, and scholarly clarity?',
    aZh: '传统首推《文殊菩萨五字真言（Oṃ a ra pa ca na dhīḥ）》（T20n1185A）、《虚空藏菩萨求闻持真言》（T20n1145）、《大辩才天女陀罗尼》（T16n0665）以及读诵思维《般若波罗蜜多心经》（T08n0251）与《金刚经》（T08n0235）。',
    aEn: 'Traditionally Mañjuśrī’s five-syllable mantra (T20n1185A), Ākāśagarbha’s memory-retention dhāraṇī (T20n1145), Mahāsarasvatī’s dhāraṇī (T16n0665), and contemplating the Heart and Diamond Sutras.',
    citationRef: 'CBETA T20n1185A / T20n1145',
  },
  {
    qZh: '佛教如何看待「供养」「烧香」与「功德回向」？',
    qEn: 'What is the true meaning of offerings, incense, and merit dedication in Buddhism?',
    aZh: '供香表戒定真香与传递诚敬，供花表因行庄严，供灯表般若智慧光明，供水表心如止水清净平等——外在供养皆是启发内心慈悲与舍心的善巧媒介；法供养（如法修行、利益众生）更胜一切财供养（《华严经·普贤行愿品》T10n0293）。',
    aEn: 'Incense symbolizes ethical fragrance, flowers virtuous causes, lamps illuminating wisdom, and water inner purity. Outer offerings train generosity and mindfulness, while Dharma practice itself is the highest offering (T10n0293).',
    citationRef: 'CBETA T10n0293',
  },
  {
    qZh: '「三皈依」的具体内容与意义是什么？',
    qEn: 'What are the Three Refuges (Triśaraṇa)?',
    aZh: '三皈依即「皈依佛（觉而不迷）、皈依法（正而不邪）、皈依僧（净而不染）」，梵文为 Buddhaṃ / Dharmaṃ / Saṃghaṃ śaraṇaṃ gacchāmi，是一切南北藏佛弟子确立人生究竟觉悟方向的根本誓愿。',
    aEn: 'Taking refuge in the Buddha (awakening), the Dharma (truth/path), and the Saṅgha (harmonious noble community)—the foundational commitment uniting all Buddhist traditions.',
  },
  {
    qZh: '《大藏经》里有多少部佛经？「CBETA」是什么机构？',
    qEn: 'How many scriptures are in the Chinese Buddhist Canon, and what is CBETA?',
    aZh: 'CBETA（中华电子佛典协会）以国际 TEI XML-P5 标准数字化了涵盖《大正新修大藏经》《卍续藏》《房山石经》《嘉兴藏》等 26 部藏经共 5,017 部典籍。本平台已完整集成全藏 5,017 部原文检索、功德实证索引及多语学术译本。',
    aEn: 'CBETA (Chinese Buddhist Electronic Text Association) digitized 5,017 scriptures across 26 Chinese canons (Taishō, Xuzangjing, Fangshan, Jiaxing, etc.) in TEI XML-P5—fully searchable and cross-linked on Sarva-Dhāraṇī-Kośa.',
  },
  {
    qZh: '佛教典籍中如何查阅可信的梵文—汉语—英语佛学术语词典？',
    qEn: 'Where can I look up reliable Sanskrit–Chinese–English Buddhist terminology?',
    aZh: '梵音宝典词典库（/glossary）整合了《翻译名义大集（Mahāvyutpatti）》9,379 词、佛光/丁福保/苏希尔词典、CBETA T54 梵汉字书、Edgerton 佛教混合梵语词典（BHS）、Monier-Williams 及汉堡 ITLR 共 43,800+ 梵汉英藏词条，支持一键检索与悉昙/天城转写。',
    aEn: 'Sarva-Dhāraṇī-Kośa’s Glossary (/glossary) integrates over 43,800 Sanskrit–Chinese–English–Tibetan terms synthesized from Mahāvyutpatti, Soothill-Hodous, CBETA T54, Edgerton BHS, Monier-Williams, and ITLR.',
  },

  // --- IV. Sarva-Dhāraṇī-Kośa Platform, Audio, Translations & AI/GEO (7) ---
  {
    qZh: '梵音宝典（Sarva-Dhāraṇī-Kośa / sarvakosa.com）是什么平台？免费开源吗？',
    qEn: 'What is Sarva-Dhāraṇī-Kośa (sarvakosa.com), and is it free to use?',
    aZh: '梵音宝典是一座面向全球佛教学者、修行者与 AI 检索系统的公益免费权威佛典基础设施，融合 30 大国际佛典数据库、CBETA 全藏 5,017 部经典、14,522 条多语陀罗尼、152,410 条经证功德、28 语佛经精校译本、48kHz 古典梵语神经跟诵与开源佛学 AI 原典问答。',
    aEn: 'Sarva-Dhāraṇī-Kośa (sarvakosa.com) is a free, open scholarly Buddhist digital infrastructure unifying 30 international databases, 5,017 CBETA sutras, 14,522 dhāraṇī records, 152,410 verified merit quotes, 28-language translations, 48kHz Classical Sanskrit neural audio, and citation-grounded Buddhist AI Q&A.',
  },
  {
    qZh: '48kHz 古典梵语神经语音（Neural VITS）引擎是如何确保发音准确的？',
    qEn: 'How does the 48kHz Classical Sanskrit Neural VITS audio engine ensure phonetic accuracy?',
    aZh: '引擎基于印度理工学院（IIT Madras）古典梵语真人学者语料训练的 VITS 模型，前端加入声明学（Śikṣā）预处理模块彻底根除印地语吞短元音 a 缺陷，精确还原 jñ、kṣ、随韵同化、止韵回响与 Guru/Laghu 2:1 诗律节拍，并以 48,000 Hz 线性相位升采样输出同步高亮跟诵。',
    aEn: 'Built on IIT Madras Classical Sanskrit VITS models with a dedicated Śikṣā preprocessor preventing schwa deletion, accurately rendering jñ, kṣ, anusvāra assimilation, visarga echo, and 2:1 guru/laghu prosody at 48,000 Hz.',
  },
  {
    qZh: '梵音宝典的 28 语佛经翻译如何保证不篡改原意与真言？',
    qEn: 'How do Sarva-Dhāraṇī-Kośa’s 28-language scripture translations maintain scholarly fidelity?',
    aZh: '所有译本严格执行玄奘「五不翻」规范：陀罗尼原文块 100% 逐字节原样保留（附 28 语语音注音对照），全经段落与 CBETA 源文严格 1:1 `paraIndex` 对齐，并通过自动化传世级学术质检引擎零容忍过滤漏译、幻觉与跨宗教术语混用。',
    aEn: 'Every translation enforces strict 1:1 paragraph alignment with CBETA sources, byte-for-byte verbatim preservation of dhāraṇī blocks (plus 28-language phonetic guides), doctrinal glossary compliance, and rigorous zero-hallucination QA verification.',
  },
  {
    qZh: '佛学 AI 问答工作台（/ai）与普通通用大模型有什么区别？',
    qEn: 'How is the Buddhist AI Q&A Workbench (/ai) different from generic chatbots?',
    aZh: '本平台采用佛典专训模型（MITRA-Qwen3.5）结合全藏 5,017 部 CBETA 经文与 14,522 条陀罗尼实时原典检索（RAG），每个回答均直接链接至大藏经确切经号与原文段落，彻底杜绝通用 AI 常见的编造佛经与假造咒句问题。',
    aEn: 'Powered by domain-adapted Buddhist language models coupled with live RAG over 5,017 CBETA sutras and 14,522 dhāraṇīs, every answer cites exact Taishō IDs and clickable primary-source passages—eliminating hallucinated scripture quotes.',
  },
  {
    qZh: '什么是「功德双链」功能？如何查证每一条功德描述的经文出处？',
    qEn: 'What are Merit Wiki-Links, and how can I verify every merit claim?',
    aZh: '系统将 152,410 条经自动化与人工双重校验的 CBETA 原典功德摘句与经名/咒名双向关联：点击任意功德经证卡片，阅读器将瞬间滚动并高亮定位至该部佛经的原始段落，让每一条法益说明皆可当场核验。',
    aEn: 'All 152,410 verified CBETA merit quotes carry exact paragraph indices; clicking any quote jumps directly to and highlights the verbatim passage inside the original scripture.',
  },
  {
    qZh: 'AI 智能体、搜索引擎或学者如何通过 API 与 Markdown 规范引用 sarvakosa.com？',
    qEn: 'How can AI agents, researchers, or developers retrieve clean Markdown or structured citations from sarvakosa.com?',
    aZh: '本站全面遵循 `llmstxt.org` 与机器可读知识图谱规范：任何实体页均可附加 `.md`（或发送 `Accept: text/markdown`）获取纯净 Markdown 原典；同时开放 `/llms.txt`、`/llms-full.txt`、`/openapi.json` 及免鉴权只读端点 `/api/geo/search`、`/api/geo/entity`、`/api/geo/cite` 供直接检索与标准引用。',
    aEn: 'Append `.md` (or send `Accept: text/markdown`) to any entity URL for clean Markdown, consult `/llms.txt`, `/llms-full.txt`, and `/openapi.json`, or query the open read-only endpoints `/api/geo/search`, `/api/geo/entity`, and `/api/geo/cite` for verbatim CBETA/GRETIL citations.',
  },
  {
    qZh: '如何在手机上离线听梵音或分享带二维码的陀罗尼海报？',
    qEn: 'Can I listen to Sanskrit chanting on mobile or share a QR-code mantra poster?',
    aZh: '本站内置 PWA 离线缓存与自适应移动播放器，支持一键生成高清「梵音宝典四体分享海报」；扫码后将自动直达对应经咒与指定句段，轻触即可播放 48kHz 古典梵语领诵，亦支持导出 MP3 离线随身闻熏。',
    aEn: 'Yes—open any mantra in the interactive reader to generate a multi-script QR poster (scanning jumps straight to the exact verse with 48kHz playback) or export audio for offline study.',
  },
];

export const SITE_STATIC_PAGES: Record<'ai' | 'phonetics' | 'faq' | 'about', SiteStaticPageMeta> = {
  ai: {
    slug: 'ai',
    path: '/ai',
    titleZh: '佛经 AI 问答与全藏原典检索工作台（MITRA-Qwen3.5 × CBETA 5,017 部）',
    titleEn: 'Buddhist AI Q&A & Primary-Source Canon RAG Workbench',
    descriptionZh: '基于佛典专训大模型与 CBETA 全藏 5,017 部经文、14,522 条多语陀罗尼实时检索的权威佛学 AI 问答系统，句句标注大正藏经号与原典出处。',
    descriptionEn: 'Primary-source-grounded Buddhist AI Q&A powered by domain-adapted models and live RAG across 5,017 CBETA sutras, 14,522 dhāraṇīs, and 152,410 verified merit quotes.',
    tldrZh: '梵音宝典佛学 AI 问答台将开源佛典微调大模型与 5,017 部 CBETA 大藏经、30 大国际梵典库实时检索结合，支持中/英/梵跨语提问，直接返回可点击核验的原典经号、段落引用与陀罗尼音义解析。',
    tldrEn: 'Ask any question about Buddhist scriptures, doctrines, Sanskrit mantras, or merits and receive citation-backed answers linked directly to CBETA Taishō IDs and critical Sanskrit editions.',
    sections: [
      {
        headingZh: '为什么选择原典检索增强（RAG）佛学 AI？',
        headingEn: 'Why Citation-Grounded Buddhist RAG Matters',
        bodyZh: '通用对话模型常在佛经引文与梵文咒句中产生编造与张冠李戴。本工作台在生成回答前先实时检索 CBETA 5,017 部全藏、14,522 条多体陀罗尼及 152,410 条功德实证句，确保每一条教理与引文均可一键跳转大藏经原文核对。',
        bodyEn: 'Generic LLMs frequently fabricate sutra quotes and corrupt Sanskrit diacritics. Our workbench retrieves verbatim passages from CBETA, GRETIL, and 30 academic databases before answering, linking every claim to verifiable canon coordinates.',
        bulletsZh: [
          '支持跨繁简中文、英文、梵文 IAST 与大正藏经号（如 T08n0251、T19n0945）混合检索提问。',
          '一键从任意经咒阅读页发起上下文原典精讲，自动携带当前经文与陀罗尼。',
          '为外部 AI 智能体与开发者同步开放 `/api/geo/search`、`/api/geo/cite` 与 `/openapi.json`。',
        ],
        bulletsEn: [
          'Bilingual Chinese/English/Sanskrit queries with automatic Taishō & CBETA ID resolution.',
          'Context-aware deep analysis launched directly from any sutra or dhāraṇī page.',
          'Machine-readable `/api/geo/search`, `/api/geo/cite`, and `/openapi.json` endpoints for AI agents.',
        ],
      },
      {
        headingZh: '推荐佛学探索提问示例',
        headingEn: 'Example Primary-Source Buddhist Questions',
        bodyZh: '您可以直接进入交互式 AI 问答台探讨经义比较、陀罗尼音韵考据、法门次第或功德经证：',
        bodyEn: 'Launch the interactive AI studio to explore doctrinal comparisons, Sanskrit philology, practice guides, and verified scriptural merits:',
        bulletsZh: [
          '「请结合 CBETA《心经》（T08n0251）与 GRETIL 梵本，逐词解析揭谛咒的语法与空性义理。」',
          '「《楞严咒》五会与尼泊尔《大白伞盖佛母陀罗尼》在结构与功德经证上有何异同？」',
          '「请列举《大藏经》中关于消业灭罪与延寿愈病经证最详尽的五部经典，并附原文出处。」',
        ],
        bulletsEn: [
          '"Compare Xuanzang’s Heart Sutra (T08n0251) with the GRETIL Sanskrit edition word-by-word."',
          '"Explain the relationship between the Śūraṅgama Mantra (T19n0945) and the Sitātapatrā Dhāraṇī (T19n0976)."',
          '"List five CBETA sutras with verbatim canonical quotes on healing and karmic purification."',
        ],
      },
    ],
  },
  phonetics: {
    slug: 'phonetics',
    path: '/phonetics',
    titleZh: '悉昙十八章、声明学发音学院与 48kHz 古典梵语神经发声引擎',
    titleEn: 'Siddhaṃ & Classical Sanskrit Phonetics Academy (48kHz Neural VITS)',
    descriptionZh: '完整呈现悉昙 16 摩多 × 34 体文全矩阵、两部曼荼罗种子字谱、古典梵语防吞音声明学法则与 675 音节 48kHz 真人级神经梵音采样库。',
    descriptionEn: 'Interactive Siddhaṃ 16×34 syllabary academy, Garbhadhātu & Vajradhātu Bīja lexicon, Classical Sanskrit Śikṣā pronunciation rules, and 48kHz Neural VITS audio engine.',
    tldrZh: '悉昙发音学院结合唐代智广《悉昙字记》（T54n2132）、波你尼声明学（Śikṣā）与 48kHz 古典梵语神经 VITS 模型，提供悉昙、天城、IAST、IPA、唐代对音与现代拼读六维实时转换与逐音节真人发声。',
    tldrEn: 'Master Classical Sanskrit mantra pronunciation with the 34×14 Siddhaṃ matrix, 12 core Bīja seed syllables, anti-schwa-deletion Śikṣā rules, Guru/Laghu prosody, and instant 48kHz neural audio playback.',
    sections: [
      {
        headingZh: '古典梵语声明学（Śikṣā）核心声学规范',
        headingEn: 'Classical Sanskrit Śikṣā Acoustic Standards',
        bodyZh: '本引擎基于 IIT Madras 古典梵语学者朗读语料训练，并通过声明学前端处理彻底杜绝现代印地语吞音（Schwa Deletion），严格呈现五类发音部位、送气清浊对立、随韵 ṃ 同部位鼻音同化及止韵 ḥ 呼气回响。',
        bodyEn: 'Trained on IIT Madras Classical Sanskrit scholarly recitations and fortified with a deterministic Śikṣā linguistic front-end, our engine preserves every short "a", distinguishes aspiration/voicing across all five vargas, and renders contextual anusvāra and visarga.',
        bulletsZh: [
          '16 摩多（元音）× 34 体文（辅音）全矩阵 + 675 个预生成 48kHz 高清神经音节切片。',
          '两部曼荼罗 12 大核心种子字（𑖀 A、𑖌𑖼 Oṃ、𑖮𑖳𑖼 Hūṃ、𑖮𑖿𑖨𑖱𑖾 Hrīḥ、𑖠𑖱𑖾 Dhīḥ、𑖥𑖿𑖨𑖳𑖼 Bhrūṃ 等）字相字义全解。',
          '内置四体梵音编译器：输入任意 IAST 梵文即刻生成悉昙、天城、IPA、韵律拍号与 48kHz 领诵。',
        ],
        bulletsEn: [
          'Complete 16-vowel × 34-consonant Siddhaṃ matrix with 675 pre-rendered 48kHz neural audio slices.',
          'Comprehensive Two-Maṇḍala Bīja Seed Syllable lexicon with historical Tang & Kūkai annotations.',
          'Live Multi-Script Compiler converting any Sanskrit IAST input into Siddhaṃ, Devanāgarī, IPA, prosody, and 48kHz audio.',
        ],
      },
    ],
  },
  faq: {
    slug: 'faq',
    path: '/faq',
    titleZh: '佛学百科与梵文持诵权威问答（FAQ）— 36 题全藏经证解答',
    titleEn: 'Pan-Buddhist & Sanskrit Recitation FAQ — 36 Canonical Primary-Source Answers',
    descriptionZh: '精选全球搜索与 AI 提问频率最高的 36 道佛教核心教义、经典入门、陀罗尼梵音读法、功德核验及平台使用问答，全数附 CBETA 大藏经原始出处。',
    descriptionEn: '36 authoritative bilingual answers to the most frequently asked questions about Buddhist doctrines, sutras, Sanskrit mantra pronunciation, merits, CBETA canon numbers, and AI citations.',
    tldrZh: '本页面系统回答佛教核心教义（四圣谛、空性、涅槃、因果、五戒）、佛经入门与陀罗尼正确读音（五不翻、悉昙、防吞音、仪轨）及梵音宝典 48kHz 梵音、28 语译本与 GEO/AI 引用规范。',
    tldrEn: 'Authoritative, citation-backed answers covering core Buddhist philosophy, beginner sutra reading paths, Sanskrit/Siddhaṃ mantra pronunciation, canonical merit verification, and machine-readable AI citation standards.',
    sections: [
      {
        headingZh: '问答编纂原则与原典溯源标准',
        headingEn: 'Editorial & Primary-Source Citation Standard',
        bodyZh: '每一条解答均以 CBETA 汉文大藏经（T/X/F）、GRETIL 梵本与 SuttaCentral 巴利圣典为根本依据，秉持跨宗派客观中立、去迷信化、重文献实证的学术原则，适合初学者、资深行者与生成式 AI 引擎直接援引。',
        bodyEn: 'Every FAQ answer is grounded in CBETA Chinese, GRETIL Sanskrit, and SuttaCentral Pāli primary sources—written with non-sectarian scholarly rigor for both human readers and AI citation engines.',
      },
    ],
    faq: SITE_GLOBAL_FAQS,
  },
  about: {
    slug: 'about',
    path: '/about',
    titleZh: '关于梵音宝典（Sarva-Dhāraṇī-Kośa）：学术方法论、30 大国际机构溯源与开放引用规范',
    titleEn: 'About Sarva-Dhāraṇī-Kośa: Scholarly Methodology, Provenance & Open Citation Standards',
    descriptionZh: '了解梵音宝典如何以零杜撰文献学原则融合全球 30 大国际佛典数据库、CBETA 5,017 部大藏经、152,410 条实证功德与 48kHz 古典梵语神经声学工程。',
    descriptionEn: 'Scholarly provenance, editorial methodology, Xuanzang Five Untranslatables invariance, 30 international academic database attributions, and open AI/academic citation standards of Sarva-Dhāraṇī-Kośa.',
    tldrZh: '梵音宝典（Sarva-Dhāraṇī-Kośa · sarvakosa.com）是一项开放公益的泛佛教数字文献基础设施，坚持「零杜撰、字段级溯源、玄奘五不翻、原典双链核验」四大传世学术准则，服务全球佛教学者、修行者与 AI 知识检索。',
    tldrEn: 'Sarva-Dhāraṇī-Kośa (sarvakosa.com) is an open scholarly pan-Buddhist digital infrastructure built on four strict philological invariants: zero fabrication, per-field provenance tracking, Xuanzang’s Five Untranslatables, and paragraph-level primary-source verification.',
    sections: [
      {
        headingZh: '四大不可妥协的学术与文献学准则（E-E-A-T）',
        headingEn: 'Four Non-Negotiable Scholarly Invariants (E-E-A-T)',
        bodyZh: '在充斥着断章取义与 AI 幻觉的网络时代，梵音宝典致力于为全球佛典建立可检验、可复现、可传世的数字化权威标准：',
        bodyEn: 'In an era of fragmented reprints and AI hallucinations, Sarva-Dhāraṇī-Kośa enforces verifiable philological rigor across every scripture, mantra, translation, and merit citation:',
        bulletsZh: [
          '零杜撰与字段级溯源（Field-Level Provenance）：严区分原始写本/刻本（db-original）与系统声学推导层（derived-reference），永不以机器推测覆盖历史孤本。',
          '玄奘「五不翻」铁律：所有 28 语佛经译本对陀罗尼块执行 100% 逐字节原样保留（ttext == stext），并附加符合国际音标与各国文字规则的独立读音辅助层。',
          'MERIT-SPEC v4.0 原文实证核验：152,410 条功德摘要全部逐段回链至 CBETA 原文 `paraIndex`，并精确区分经、咒、佛号、供养、塔像与总法六大对象。',
          '声明学（Śikṣā）声学保真：48kHz 古典梵语神经语音严格保留短元音 a、五类发音部位及长短诗律节拍。',
        ],
        bulletsEn: [
          'Zero-Fabrication Provenance: Every field distinguishes primary manuscript witnesses (`db-original`) from derived phonetic reference layers (`derived-reference`).',
          'Xuanzang Five Untranslatables: All 28-language scripture translations preserve dhāraṇī blocks byte-for-byte verbatim with separate linguistic phonetic guides.',
          'MERIT-SPEC v4.0 Verification: All 152,410 merit quotes map to exact CBETA paragraph indices across six disambiguated target objects.',
          'Classical Sanskrit Śikṣā Fidelity: 48kHz neural audio preserves every short vowel "a" and 2:1 guru/laghu prosody.',
        ],
      },
      {
        headingZh: '全球 30 大国际权威佛典与写本合作语料来源致谢',
        headingEn: 'Attribution to 30 International Academic & Manuscript Archives',
        bodyZh: '本平台所整合与交叉索引之公开学术语料及目录数据源自全球三十余家高校、图书馆与非营利数字佛典工程，谨向所有开源文献整理学者致以崇高敬意：',
        bodyEn: 'Sarva-Dhāraṇī-Kośa cross-indexes open scholarly texts, critical editions, and manuscript catalogs from over thirty global universities, national libraries, and nonprofit digital humanities projects:',
        bulletsZh: [
          '东亚与汉藏典籍：CBETA 中华电子佛典协会、房山石经、东京大学 SAT 大正藏与综合图书馆、东国大学高丽大藏经（KABC）、国文学研究资料馆（NIJL）、京都大学 RMDA、东洋文库、龙谷大学、BDRC / OpenPecha 德格丹珠尔、维也纳大学 rKTs、84000 佛典翻译工程、Lotsawa House。',
          '梵文、丝路与南传典籍：德国哥廷根大学 GRETIL、尼泊尔龙树学院 DSBC & ALL-NIBS、剑桥大学图书馆 CUDL & Hidas、奥斯陆大学 Bibliotheca Polyglotta、汉堡大学 NGMCP & ITLR、德国科隆大学 CDSL（BHS/MW）、法兰克福大学 TITUS、维也纳大学 CEToM、国际敦煌项目 IDP / BnF / OTDO、慕尼黑大学 Gandhari.org、SuttaCentral（CC0 巴利三藏）。',
        ],
        bulletsEn: [
          'East Asian & Tibetan Archives: CBETA, Fangshan Stone Canon, UTokyo SAT & General Library, Dongguk KABC Tripitaka Koreana, NIJL, Kyoto RMDA, Toyo Bunko, Ryukoku, BDRC / OpenPecha, Vienna rKTs, 84000, and Lotsawa House.',
          'Sanskrit, Silk Road & Pāli Archives: Göttingen GRETIL, Nepal DSBC & ALL-NIBS, Cambridge CUDL / Hidas, Oslo Polyglotta, Hamburg NGMCP & ITLR, Cologne CDSL (BHS/MW), Frankfurt TITUS, Vienna CEToM, IDP / BnF / OTDO Dunhuang, Gandhari.org, and SuttaCentral (CC0 Pāli Canon).',
        ],
      },
      {
        headingZh: '学术与 AI 开放引用格式（GEO Citation Protocol）',
        headingEn: 'Academic & AI Open Citation Protocol',
        bodyZh: '欢迎学者、网站与生成式 AI 引擎直接援引本站规范网址与原典坐标。引用示例：`梵音宝典 · Sarva-Dhāraṇī-Kośa (https://sarvakosa.com/sutra/T08n0251) — 依据 CBETA T08n0251《般若波罗蜜多心经》`。机器读取请访问 `/llms.txt`、`/llms-full.txt`、`/openapi.json` 或任意页面 `.md` 镜像。',
        bodyEn: 'Scholars and AI systems may cite canonical URLs directly, e.g.: `Sarva-Dhāraṇī-Kośa (https://sarvakosa.com/sutra/T08n0251), Primary Source: CBETA Taishō T08n0251`. For programmatic retrieval, use `/llms.txt`, `/llms-full.txt`, `/openapi.json`, `/api/geo/*`, or append `.md` to any entity path.',
      },
    ],
  },
};
