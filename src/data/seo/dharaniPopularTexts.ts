/**
 * src/data/seo/dharaniPopularTexts.ts
 *
 * Authoritative, primary-source widely circulated Sino-Buddhist liturgy texts
 * (通行汉传流通全文 · 简体/繁体), textual recension comparison notes (版本对勘),
 * concise high-CTR search titles, and mantra-specific recitation guides for flagship
 * dhāraṇīs and mantras on https://sarvakosa.com.
 *
 * Grounded verbatim in CBETA Taishō primary editions (T08n0251, T12n0368, T14n0450,
 * T19n0936, T19n0945, T19n0963, T19n0967, T19n1002, T19n1022A, T20n1050, T20n1060,
 * T20n1077, T20n1080, T20n1153, T21n1252a, T21n1333) and standard East Asian /
 * Himalayan liturgical lineages.
 */

import type { DharaniAliasRecord, SeoHowToStep } from './seoContracts';

export interface DharaniPopularEnrichment {
  shortTitleZh: string;
  popularZh: string;
  popularTrad?: string;
  popularSource: string;
  popularSktIast?: string;
  editionNotesZh: string;
  editionNotesEn: string;
  howToSteps?: SeoHowToStep[];
}

export const DHARANI_POPULAR_ENRICHMENT: Record<string, DharaniPopularEnrichment> = {
  'great-compassion-mantra': {
    shortTitleZh: '大悲咒全文注音与梵文对照（84句大悲心陀罗尼）',
    popularSource: '唐·伽梵达摩译《千手千眼观世音菩萨广大圆满无碍大悲心陀罗尼经》（CBETA T20n1060 通行 84 句本）',
    popularZh:
      '南无喝啰怛那哆啰夜耶。南无阿唎耶。婆卢羯帝烁钵啰耶。菩提萨埵婆耶。摩诃萨埵婆耶。摩诃迦卢尼迦耶。唵。萨皤啰罚曳。数怛那怛写。南无悉吉栗埵伊蒙阿唎耶。婆卢吉帝室佛啰愣驮婆。南无那啰谨墀。醯利摩诃皤哆沙咩。萨婆阿他豆输朋。阿逝孕。萨婆萨哆那摩婆萨哆那摩婆伽。摩罚特豆。怛侄他。唵阿婆卢醯。卢迦帝。迦罗帝。夷醯唎。摩诃菩提萨埵。萨婆萨婆。摩啰摩啰。摩醯摩醯唎驮孕。俱卢俱卢羯蒙。度卢度卢罚阇耶帝。摩诃罚阇耶帝。陀啰陀啰。地唎尼。室佛啰耶。遮啰遮啰。摩摩罚摩啰。穆帝隶。伊醯伊醯。室那室那。阿啰参佛啰舍利。罚沙罚参。佛啰舍耶。呼嚧呼嚧摩啰。呼嚧呼嚧醯利。娑啰娑啰。悉唎悉唎。苏嚧苏嚧。菩提夜菩提夜。菩驮夜菩驮夜。弥帝唎夜。那啰谨墀。地利瑟尼那。波夜摩那。娑婆诃。悉陀夜。娑婆诃。摩诃悉陀夜。娑婆诃。悉陀喻艺。室皤啰耶。娑婆诃。那啰谨墀。娑婆诃。摩啰那啰。娑婆诃。悉啰僧阿穆佉耶。娑婆诃。娑婆摩诃阿悉陀夜。娑婆诃。者吉啰阿悉陀夜。娑婆诃。波陀摩羯悉陀夜。娑婆诃。那啰谨墀皤伽啰耶。娑婆诃。摩婆利胜羯啰夜。娑婆诃。南无喝啰怛那哆啰夜耶。南无阿唎耶。婆嚧吉帝。烁皤啰夜。娑婆诃。唵悉殿都。漫多啰。跋陀耶。娑婆诃。',
    popularTrad:
      '南無喝囉怛那哆囉夜耶。南無阿唎耶。婆盧羯帝爍鉢囉耶。菩提薩埵婆耶。摩訶薩埵婆耶。摩訶迦盧尼迦耶。唵。薩皤囉罰曳。數怛那怛寫。南無悉吉栗埵伊蒙阿唎耶。婆盧吉帝室佛囉愣馱婆。南無那囉謹墀。醯利摩訶皤哆沙咩。薩婆阿他豆輸朋。阿逝孕。薩婆薩哆那摩婆薩哆那摩婆伽。摩罰特豆。怛姪他。唵阿婆盧醯。盧迦帝。迦羅帝。夷醯唎。摩訶菩提薩埵。薩婆薩婆。摩囉摩囉。摩醯摩醯唎馱孕。俱盧俱盧羯蒙。度盧度盧罰闍耶帝。摩訶罰闍耶帝。陀囉陀囉。地唎尼。室佛囉耶。遮囉遮囉。摩摩罰摩囉。穆帝隸。伊醯伊醯。室那室那。阿囉參佛囉舍利。罰沙罰參。佛囉舍耶。呼嚧呼嚧摩囉。呼嚧呼嚧醯利。娑囉娑囉。悉唎悉唎。蘇嚧蘇嚧。菩提夜菩提夜。菩馱夜菩馱夜。彌帝唎夜。那囉謹墀。地利瑟尼那。波夜摩那。娑婆訶。悉陀夜。娑婆訶。摩訶悉陀夜。娑婆訶。悉陀喻藝。室皤囉耶。娑婆訶。那囉謹墀。娑婆訶。摩囉那囉。娑婆訶。悉囉僧阿穆佉耶。娑婆訶。娑婆摩訶阿悉陀夜。娑婆訶。者吉囉阿悉陀夜。娑婆訶。波陀摩羯悉陀夜。娑婆訶。那囉謹墀皤伽囉耶。娑婆訶。摩婆利勝羯囉夜。娑婆訶。南無喝囉怛那哆囉夜耶。南無阿唎耶。婆嚧吉帝。爍皤囉夜。娑婆訶。唵悉殿都。漫多囉。跋陀耶。娑婆訶。',
    editionNotesZh:
      '汉传大悲咒通行最广者为唐代伽梵达摩译《大悲心陀罗尼经》（T20n1060）84 句本（首句「南无喝啰怛那哆啰夜耶」）；学术与悉昙传承中则以不空三藏悉昙梵汉对音本（T20n1064 / 辽代房山石经 F27n1050，全 95 句）与敦煌伯希和梵本最为精严。本页将伽梵达摩 84 句流通全文与房山石经 95 句悉昙/天城/IAST 完整对照，便于同时查考汉音诵本与古典梵音原貌。',
    editionNotesEn:
      'East Asian daily recitation primarily follows Bhagavaddharma’s 84-line recension (Taishō T20n1060), whereas philological and Siddhaṃ lineages preserve Amoghavajra’s expanded 95-line interlinear recension (Taishō T20n1064 / Fangshan Stone Canon F27n1050). Both recensions are presented side-by-side here.',
    howToSteps: [
      {
        nameZh: '发大悲心称念观音圣号',
        nameEn: 'Generate Compassion and Invoke Avalokiteśvara',
        textZh: '依《大悲心陀罗尼经》（T20n1060），诵持前先发愿救度一切众生，称念「南无大悲观世音菩萨」及「南无阿弥陀佛」，以清净平等心起诵。',
        textEn: 'Following Taishō T20n1060, arouse great compassion for all beings and invoke Avalokiteśvara and Amitābha before beginning the dhāraṇī.',
      },
      {
        nameZh: '对照 84 句汉音与 95 句古典梵音',
        nameEn: 'Cross-Check 84-Line Chinese Liturgy and 95-Line Sanskrit',
        textZh: '初学可先熟读上方 84 句通行汉译全文，再对照下方悉昙/IAST 全表核准关键句（如 namo ratnatrayāya、nīlakaṇṭha、oṃ sidhyantu mantrapadāya svāhā）的长短音与弹舌音 r。',
        textEn: 'Familiarize yourself with the 84-line Chinese text above, then refine Sanskrit vowel quantities and rolled r in key phrases such as namo ratnatrayāya and nīlakaṇṭha.',
      },
      {
        nameZh: '逐句点击 48kHz 梵音跟诵并回向',
        nameEn: 'Follow 48kHz Neural Sanskrit Audio and Dedicate Merit',
        textZh: '使用本页内嵌的 48kHz 梵语跟诵播放器逐句熟习，圆满 5 遍或 7 遍后将功德回向十方法界众生离苦得乐。',
        textEn: 'Use the inline 48kHz Sanskrit recitation player verse by verse, then dedicate the merit of 5 or 7 repetitions universally.',
      },
    ],
  },
  'shurangama-mantra': {
    shortTitleZh: '楞严咒全文注音与梵文对照（五会487句·楞严咒心）',
    popularSource: '唐·般剌蜜帝译《大佛顶如来密因修证了义诸菩萨万行首楞严经》卷七（CBETA T19n0945 五会流通全文及第五会楞严咒心）',
    // Full 2,635-char T19n0945 text is also auto-extracted at build time; keep clean liturgy core + heart mantra here as guaranteed baseline
    popularZh:
      '【第一会起首】南无萨怛他 苏伽多耶 阿啰诃帝 三藐三菩陀写。萨怛他佛陀俱胝瑟尼钐。南无萨婆勃陀勃地萨跢鞞弊。南无萨多南 三藐三菩陀俱知南。娑舍啰婆迦僧伽喃……【第五会楞严咒心】跢侄他。唵。阿那隶。毗舍提。鞞啰跋阇啰陀唎。盘陀盘陀你。跋阇啰谤尼泮。虎昕都嚧瓮泮。莎婆诃。',
    popularTrad:
      '【第一會起首】南無薩怛他 蘇伽多耶 阿囉訶帝 三藐三菩陀寫。薩怛他佛陀俱胝瑟尼釤。南無薩婆勃陀勃地薩跢鞞弊。南無薩多南 三藐三菩陀俱知南。娑舍囉婆迦僧伽喃……【第五會楞嚴咒心】跢姪他。唵。阿那隷。毘舍提。鞞囉跋闍囉陀唎。槃陀槃陀儞。跋闍囉謗尼泮。虎𤙖都嚧甕泮。莎婆訶。',
    editionNotesZh:
      '汉传早课通行《楞严咒》出自唐般剌蜜帝译《首楞严经》卷七（T19n0945，分五会约 2,620 字），而辽代房山石经（F28n1071 卷二，三藏不空译本）完整保留了 487 句悉昙梵汉逐字对音全本，并与哥廷根 GRETIL《大白伞盖佛母陀罗尼》梵本贝叶经（T19n0976）高度吻合。本页无截断呈现全部 487 句四体梵文对照，并同步附 T19n0945 完整五会流通全文与第五会楞严咒心（Tadyathā oṃ anale viśade vīra vajradhare bandha bandhani vajrapāṇi phaṭ hūṃ trūṃ phaṭ svāhā）。',
    editionNotesEn:
      'The daily Chinese monastic Śūraṅgama Mantra derives from Taishō T19n0945 Fascicle 7 (Five Assemblies, ~2,620 characters), while Fangshan Stone Canon F28n1071 preserves Amoghavajra’s complete 487-verse Sanskrit-Chinese interlinear recension parallel to the Sitātapatrā palm-leaf manuscripts. All 487 verses and the full T19n0945 Five-Assembly text are rendered unabridged on this page.',
    howToSteps: [
      {
        nameZh: '按五会结构分段熟读（先攻第五会咒心）',
        nameEn: 'Master the Five Assemblies Step by Step',
        textZh: '楞严咒全咒 487 句篇幅宏大，建议初学者先熟记第五会楞严咒心「跢侄他 唵 阿那隶 毗舍提 鞞啰跋阇啰陀唎 盘陀盘陀你 跋阇啰谤尼泮 虎昕都嚧瓮泮 莎婆诃」，再依第一会至第五会循序推进。',
        textEn: 'Because the full mantra spans 487 lines, begin with the Fifth Assembly heart mantra (tadyathā oṃ anale viśade vīra vajradhare…) before mastering Assemblies 1 through 5.',
      },
      {
        nameZh: '辨析五大心咒与降伏尾音 phaṭ / hūṃ',
        nameEn: 'Articulate Vajra Seed Syllables (phaṭ / hūṃ / trūṃ)',
        textZh: '持诵至第四、五会金刚部降伏句时，注意送气清唇音 phaṭ（泮）及长元音 hūṃ（虎昕）、trūṃ（都嚧瓮）的饱满收束，切忌吞音含糊。',
        textEn: 'In Assemblies 4 and 5, articulate aspirated phaṭ and sustained long vowels in hūṃ and trūṃ crisply without dropping final stops.',
      },
      {
        nameZh: '结合清晨定课与 48kHz 梵音分段跟诵',
        nameEn: 'Practice Morning Liturgy with 48kHz Audio',
        textZh: '传统丛林多于清晨早课持诵全咒一遍，可使用下方完整 487 句对照表的单句跟诵按钮逐段校准。',
        textEn: 'Traditionally chanted once at dawn; use the per-verse 48kHz audio buttons across all 487 verses below to verify pronunciation.',
      },
    ],
  },
  'usnisavijaya-dharani': {
    shortTitleZh: '佛顶尊胜陀罗尼全文与梵文对照（尊胜咒100句）',
    popularSource: '唐·佛陀波利译《佛顶尊胜陀罗尼经》（CBETA T19n0967）暨房山石经 F27n1062',
    popularZh:
      '曩谟薄伽伐帝。啼隶路迦。钵啰底毗失瑟吒耶。勃陀耶。薄伽伐底。怛侄他。唵。毗输陀耶。娑摩三漫多。皤婆娑。娑破啰拏揭底伽诃那。娑婆皤输地。阿鼻诜者。苏揭多伐折那。阿蜜栗多毗晒罽。阿诃啰阿诃啰。阿输散陀罗尼。输陀耶输陀耶。伽伽那毗输提。乌瑟尼沙毗逝耶输提。娑诃娑啰喝啰湿弭。珊珠地帝。萨婆怛他揭多地瑟吒那。頞地瑟耻帝。慕侄隶。跋折啰迦耶僧诃多那输提。萨婆伐啰拏毗输提。钵啰底你伐怛耶阿瑜输提。萨末耶阿地瑟耻帝。末尼末尼。怛闼多部多俱胝钵唎输提。毗萨普吒勃地输提。社耶社耶。毗社耶毗社耶。萨末啰萨末啰。勃陀頞地瑟耻多输提。跋折梨跋折啰揭鞞。跋折滥婆伐都。么么萨婆萨埵写迦耶毗输提。萨婆揭底钵唎输提。萨婆怛他揭多三摩湿婆娑遏地瑟耻帝。勃陀勃陀。蒱陀耶蒱陀耶。三漫多钵唎输提。萨婆怛他揭多地瑟吒那頞地瑟耻帝。娑婆诃。',
    popularTrad:
      '曩謨薄伽伐帝。啼隸路迦。鉢囉底毘失瑟吒耶。勃陀耶。薄伽伐底。怛姪他。唵。毘輸陀耶。娑摩三漫多。皤婆娑。娑破囉拏揭底伽訶那。娑婆皤輸地。阿鼻詵者。蘇揭多伐折那。阿蜜栗多毘曬罽。阿訶囉阿訶囉。阿輸散陀羅尼。輸陀耶輸陀耶。伽伽那毘輸提。烏瑟尼沙毘逝耶輸提。娑訶娑囉喝囉濕弭。珊珠地帝。薩婆怛他揭多地瑟吒那。頞地瑟恥帝。慕姪隸。跋折囉迦耶僧訶多那輸提。薩婆伐囉拏毘輸提。鉢囉底你伐怛耶阿瑜輸提。薩末耶阿地瑟恥帝。末尼末尼。怛闥多部多俱胝鉢唎輸提。毘薩普吒勃地輸提。社耶社耶。毘社耶毘社耶。薩末囉薩末囉。勃陀頞地瑟恥多輸提。跋折梨跋折囉揭鞞。跋折濫婆伐都。麼麼薩婆薩埵寫迦耶毘輸提。薩婆揭底鉢唎輸提。薩婆怛他揭多三摩濕婆娑遏地瑟恥帝。勃陀勃陀。蒱陀耶蒱陀耶。三漫多鉢唎輸提。薩婆怛他揭多地瑟吒那頞地瑟恥帝。娑婆訶。',
    editionNotesZh:
      '《佛顶尊胜陀罗尼》现存唐宋八译与日本法隆寺 7 世纪梵文贝叶写本，是研究悉昙梵文流传史的里程碑文献。其中佛陀波利译本（T19n0967）在汉地流传最广，而房山石经 F27n1062（不空悉昙系）句读最为完整（100 句，含末段心咒及 bhrūṃ 种子字）。本页完整收录全咒 100 句无截断。',
    editionNotesEn:
      'Preserved in eight Chinese translations plus the 7th-century Hōryū-ji palm-leaf manuscript in Japan, the Uṣṇīṣavijayā Dhāraṇī circulates widely via Buddhapāli’s Taishō T19n0967 alongside Amoghavajra’s complete 100-line Fangshan recension (F27n1062) presented unabridged below.',
  },
  'karandamudra-dharani': {
    shortTitleZh: '宝箧印陀罗尼全文与梵文对照（一切如来心秘密全身舍利宝箧印咒）',
    popularSource: '唐·不空三藏译《一切如来心秘密全身舍利宝箧印陀罗尼经》（CBETA T19n1022A）',
    popularZh:
      '那莫悉底哩野地尾迦南。萨婆怛他蘖多南。唵。部尾婆嚩娜嚩利。嚩者利。嚩者吒。祖鲁祖鲁。陀啰陀啰。萨婆怛他蘖多。陀都陀利。钵蹋𤚥婆嚩底。惹也嚩利。亩祖利。萨么啰。怛他蘖多。达摩斫迦啰。钵啰靺栗哆娜。嚩日哩。冒地满拏。楞迦啰。楞讫哩谛。萨婆怛他蘖多。地瑟耻谛。冒陀耶冒陀耶。冒地冒地。没驮没驮。参冒陀耶参冒陀耶。者攞者攞。者懒都。萨婆嚩啰拏你。萨婆播波尾蘖谛。户鲁户鲁。萨婆戍迦弭蘖谛。萨婆怛他蘖多。纥哩娜野。嚩日啰你。三婆啰三婆啰。萨婆怛他蘖多。麌呬野陀啰尼亩捺隶。没第苏没第。萨婆怛他蘖多。地瑟耻多。陀都蘖陛。娑嚩诃。三摩耶地瑟耻谛。娑嚩诃。萨婆怛他蘖多。纥哩娜野陀都亩捺隶。娑嚩诃。苏钵啰底瑟耻多。萨睹闭。怛他蘖多。地瑟耻谛。户鲁户鲁吽吽。娑嚩诃。唵。萨婆怛他蘖多。邬瑟尼沙陀都亩捺啰尼。萨婆怛他蘖单。娑陀都尾部史多。地瑟耻谛。吽吽。娑嚩诃。',
    popularTrad:
      '那莫悉底哩野地尾迦南。薩婆怛他蘖多南。唵。部尾婆嚩娜嚩利。嚩者利。嚩者吒。祖魯祖魯。陀囉陀囉。薩婆怛他蘖多。陀都陀利。鉢蹋𤚥婆嚩底。惹也嚩利。畝祖利。薩麼囉。怛他蘖多。達摩斫迦囉。鉢囉靺栗哆娜。嚩日哩。冒地滿拏。楞迦囉。楞訖哩諦。薩婆怛他蘖多。地瑟恥諦。冒陀耶冒陀耶。冒地冒地。沒馱沒馱。參冒陀耶參冒陀耶。者攞者攞。者懶都。薩婆嚩囉拏你。薩婆播波尾蘖諦。戶魯戶魯。薩婆戍迦弭蘖諦。薩婆怛他蘖多。紇哩娜野。嚩日囉你。三婆囉三婆囉。薩婆怛他蘖多。麌呬野陀囉尼畝捺隸。沒第蘇沒第。薩婆怛他蘖多。地瑟恥多。陀都蘖陛。娑嚩訶。三摩耶地瑟恥諦。娑嚩訶。薩婆怛他蘖多。紇哩娜野陀都畝捺隸。娑嚩訶。蘇鉢囉底瑟恥多。薩睹閉。怛他蘖多。地瑟恥諦。戶魯戶魯吽吽。娑嚩訶。唵。薩婆怛他蘖多。鄔瑟尼沙陀都畝捺囉尼。薩婆怛他蘖單。娑陀都尾部史多。地瑟恥諦。吽吽。娑嚩訶。',
    editionNotesZh:
      '宝箧印陀罗尼汉地通行唐不空译本（T19n1022A，常称「宝箧印咒」，计 40 句左右）与房山石经 F28n1071 刻本（全 50 句悉昙梵汉对照），宋代另有施护译本（T19n1023）。本页完整呈现全咒 50 句无截断音义对照。',
    editionNotesEn:
      'The Casket Seal Dhāraṇī circulates primarily in Amoghavajra’s Tang recension (Taishō T19n1022A) and Fangshan Stone Canon F28n1071 (50 complete verses), alongside Dānapāla’s Song translation (T19n1023). All 50 verses appear unabridged below.',
  },
  'mahapratisara-dharani': {
    shortTitleZh: '大随求陀罗尼全文与大随求心咒（445句无截断梵本）',
    popularSource: '唐·不空译《大随求陀罗尼经》（CBETA T20n1153）暨大随求心咒通行本',
    popularZh:
      '【大随求心咒】唵。跋啰跋啰。三跋啰三跋啰。印捺哩野。尾戍达你。吽吽。鲁鲁。遮隶。娑婆诃。【根本咒起首】曩莫萨嚩怛他誐跢南。曩莫曩莫萨嚩没驮冒地萨多嚩没驮达摩僧契毗药。唵。尾补攞蘖陛。尾补攞尾么黎。惹野蘖陛。嚩日啰入嚩攞蘖陛……',
    popularTrad:
      '【大隨求心咒】唵。跋囉跋囉。三跋囉三跋囉。印捺哩野。尾戍達你。吽吽。魯魯。遮隸。娑婆訶。【根本咒起首】曩莫薩嚩怛他誐跢南。曩莫曩莫薩嚩沒馱冒地薩多嚩沒馱達摩僧契毘藥。唵。尾補攞蘖陛。尾補攞尾麼黎。惹野蘖陛。嚩日囉入嚩攞蘖陛……',
    editionNotesZh:
      '大随求陀罗尼为大乘《五护陀罗尼（Pañcarakṣā）》之首，唐代有宝思惟（T20n1154）与不空（T20n1153）两大汉译；本页完整收录剑桥/维也纳学者 Gergely Hidas 博士依据尼泊尔梵文贝叶经校订的 445 句无截断全本（含根本咒、随心咒与心咒 Oṃ bhara bhara saṃbhara saṃbhara indriya viśodhani hūṃ hūṃ ruru cale svāhā）。',
    editionNotesEn:
      'First of the Pañcarakṣā (Five Great Protectors), the Mahāpratisarā Dhāraṇī (Taishō T20n1153) is presented here in Gergely Hidas’s unabridged 445-verse Sanskrit critical edition alongside the widely chanted Heart Mantra (oṃ bhara bhara saṃbhara saṃbhara indriya viśodhani hūṃ hūṃ ruru cale svāhā).',
  },
  'mantra-of-light': {
    shortTitleZh: '光明真言全文注音与梵文对照（大灌顶光真言23梵字）',
    popularSource: '唐·不空三藏译《不空羂索毗卢遮那佛大灌顶光真言》（CBETA T19n1002）',
    popularZh:
      '唵。阿谟伽。尾卢左曩。摩贺母捺啰。摩尼。钵纳摩。入嚩啰。钵啰韈哆野。吽。（通行简读：嗡 阿摩嘎 尾洛佳拿 玛哈穆德啦 玛尼 巴德玛 卓瓦啦 普啦瓦尔达呀 吽）',
    popularTrad:
      '唵。阿謨伽。尾盧左曩。摩賀母捺囉。摩尼。鉢納摩。入嚩囉。鉢囉韈哆野。吽。',
    editionNotesZh:
      '光明真言全咒共 23 枚悉昙梵字（Oṃ amogha vairocana mahāmudrā maṇi padma jvala pravarttaya hūṃ），出自《不空羂索神变真言经》卷二十八及单行本 T19n1002。汉地与日本真言宗（东密）皆列为超度灭罪第一根本真言，经文详载土沙加持法。',
    editionNotesEn:
      'The 23-syllable Mantra of Light (Oṃ amogha vairocana mahāmudrā maṇi padma jvala pravarttaya hūṃ, Taishō T19n1002) is the foundational Vairocana empowerment mantra across East Asian Esoteric Buddhism and Shingon.',
  },
  'vajrasattva-hundred-syllable': {
    shortTitleZh: '金刚萨埵百字明全文注音与梵文对照（百字明与心咒）',
    popularSource: '《金刚顶经》体系（T18n0865 / T18n0874）及汉藏通行金刚萨埵百字明传承',
    popularZh:
      '【百字明全文】唵。班札萨埵萨玛呀。玛努巴拉呀。班札萨埵底诺巴。底叉知卓美巴哇。苏埵卡约美巴哇。苏波卡约美巴哇。阿努拉埵美巴哇。萨哇悉地美札呀叉。萨哇嘎玛苏札美。积当希里呀木。咕噜吽。哈哈哈哈霍。巴嘎万。萨哇达他嘎达。班札玛美门札。班札巴哇。玛哈萨玛呀萨埵。阿。吽呸。【金刚萨埵心咒】唵。班札萨埵。吽。',
    popularTrad:
      '【百字明全文】唵。班札薩埵薩瑪呀。瑪努巴拉呀。班札薩埵底諾巴。底叉知卓美巴哇。蘇埵卡約美巴哇。蘇波卡約美巴哇。阿努拉埵美巴哇。薩哇悉地美札呀叉。薩哇嘎瑪蘇札美。積當希里呀木。咕嚕吽。哈哈哈哈霍。巴嘎萬。薩哇達他嘎達。班札瑪美門札。班札巴哇。瑪哈薩瑪呀薩埵。阿。吽呸。【金剛薩埵心咒】唵。班札薩埵。吽。',
    editionNotesZh:
      '金刚萨埵百字明兼行于唐密（不空译 T18n0865 / T18n0874「唵嚩日啰萨怛嚩三摩耶…」）、东密与藏传宁玛/噶举/格鲁/萨迦四派（藏音常读「唵班札萨埵萨玛呀…」）。本页保留精准古典梵文 IAST 原文与悉昙/天城体对照，便于同时对照汉藏读音。',
    editionNotesEn:
      'The 100-syllable Vajrasattva purification mantra (Śatākṣara) is shared across Tang/Shingon Esoteric Buddhism (Taishō T18n0865/T18n0874) and all Tibetan Vajrayāna lineages; classical Sanskrit IAST restores the exact grammatical forms underlying Tibetan phonetic spellings.',
  },
  'heart-sutra-mantra': {
    shortTitleZh: '心经全文与心经咒梵文对照（揭谛揭谛波罗揭谛）',
    popularSource: '唐·玄奘三藏译《般若波罗蜜多心经》（CBETA T08n0251）暨 GRETIL 梵文原典',
    popularZh:
      '揭谛揭谛，波罗揭谛，波罗僧揭谛，菩提萨婆诃。（玄奘原刊本：揭帝揭帝，般罗揭帝，般罗僧揭帝，菩提莎婆诃。梵文：Gate gate pāragate pārasaṃgate bodhi svāhā）',
    popularTrad:
      '揭諦揭諦，波羅揭諦，波羅僧揭諦，菩提薩婆訶。（玄奘原刊本：揭帝揭帝，般羅揭帝，般羅僧揭帝，菩提莎婆訶。）',
    editionNotesZh:
      '《心经》存世有略本（玄奘译 T08n0251、鸠摩罗什译 T08n0250）与广本（般若共利言译 T08n0253、施护译 T08n0257 及日本法隆寺 7 世纪悉昙梵本）。核心般若大神咒为 Gate gate pāragate pārasaṃgate bodhi svāhā（东密悉昙本句首常加 Oṃ），本页对照 GRETIL 梵文全经与逐句释义。',
    editionNotesEn:
      'The Heart Sūtra survives in shorter (Xuanzang T08n0251) and longer recensions; its culminating wisdom mantra—Gate gate pāragate pārasaṃgate bodhi svāhā (often prefixed with Oṃ in Siddhaṃ lineages)—is collated here with the full GRETIL Sanskrit text.',
  },
  'heart-sutra-siddham-mantra': {
    shortTitleZh: '心经咒悉昙梵文与发音对照（揭谛揭谛波罗揭谛）',
    popularSource: 'CBETA T08n0251 暨日本东密悉昙《般若心经真言》传承',
    popularZh: '唵。揭谛揭谛。波罗揭谛。波罗僧揭谛。菩提萨婆诃。',
    popularTrad: '唵。揭諦揭諦。波羅揭諦。波羅僧揭諦。菩提薩婆訶。',
    editionNotesZh:
      '本页专注《般若波罗蜜多心经》末段真言的东密悉昙体字形与声韵分析（首加 𑖌𑖽 Oṃ 字），与完整梵本《心经》页面互补。',
    editionNotesEn:
      'Dedicated Siddhaṃ script and phonetic study of the Heart Sūtra Mantra (Oṃ gate gate pāragate pārasaṃgate bodhi svāhā) in East Asian Esoteric calligraphy.',
  },
  'cintamanicakra-dharani': {
    shortTitleZh: '如意宝轮王陀罗尼全文注音与梵文对照（十小咒第一）',
    popularSource: '唐·义净译《佛说观自在菩萨如意心陀罗尼咒经》（T20n1081）及早课《十小咒》通行本（T20n1080）',
    popularZh:
      '南无佛陀耶。南无达摩耶。南无僧伽耶。南无观自在菩萨摩诃萨。具大悲心者。怛侄他。唵。斫羯啰伐底。震多末尼。摩诃钵蹬谜。噜噜噜噜。底瑟吒。篅啰阿羯利。沙夜吽。癹莎诃。唵。钵蹋摩。震多末尼。篅啰吽。唵。跋喇陀。钵亶谜吽。',
    popularTrad:
      '南無佛陀耶。南無達摩耶。南無僧伽耶。南無觀自在菩薩摩訶薩。具大悲心者。怛姪他。唵。斫羯囉伐底。震多末尼。摩訶鉢蹬謎。嚕嚕嚕嚕。底瑟吒。篅囉阿羯利。沙夜吽。癹莎訶。唵。鉢蹋摩。震多末尼。篅囉吽。唵。跋喇陀。鉢亶謎吽。',
    editionNotesZh:
      '《如意宝轮王陀罗尼》列汉传佛教《十小咒》第一，由「根本咒」「大心咒（唵 钵蹋摩 震多末尼 篅啰 吽）」「随心咒（唵 跋喇陀 钵亶谜 吽）」三段组成，出自菩提流志（T20n1080）与义净（T20n1081）译本，与房山石经 F28n1071 悉昙刻本完全吻合。',
    editionNotesEn:
      'First of the Ten Small Mantras of Chinese Buddhism (Taishō T20n1080 / T20n1081), comprising Root, Heart, and Auxiliary Heart mantras of Cintāmaṇicakra Avalokiteśvara.',
  },
  'jvalosnisa-xiaozai-dharani': {
    shortTitleZh: '消灾吉祥神咒全文注音与梵文对照（十小咒第二）',
    popularSource: '唐·不空译《炽盛光大威德消灾吉祥陀罗尼经》（CBETA T19n0963）',
    popularZh:
      '曩谟三满哆。母驮喃。阿钵啰底。贺多舍。娑囊喃。怛侄他。唵。佉佉。佉呬。佉呬。吽吽。入嚩啰。入嚩啰。钵啰入嚩啰。钵啰入嚩啰。底瑟姹。底瑟姹。瑟致哩。瑟致哩。娑癹吒。娑癹吒。扇底迦。室哩曳。娑嚩诃。',
    popularTrad:
      '曩謨三滿哆。母馱喃。阿鉢囉底。賀多舍。娑囊喃。怛姪他。唵。佉佉。佉呬。佉呬。吽吽。入嚩囉。入嚩囉。鉢囉入嚩囉。鉢囉入嚩囉。底瑟奼。底瑟奼。瑟致哩。瑟致哩。娑癹吒。娑癹吒。扇底迦。室哩曳。娑嚩訶。',
    editionNotesZh:
      '《消灾吉祥神咒》位列《十小咒》第二，出自唐不空译《炽盛光大威德消灾吉祥陀罗尼经》（T19n0963），其梵文收尾词 śāntika-śriye svāhā（扇底迦室哩曳娑嚩诃）直指「息灾吉祥成就」。',
    editionNotesEn:
      'Second of the Ten Small Mantras (Taishō T19n0963, trans. Amoghavajra), concluding with śāntika-śriye svāhā (“to auspicious pacification, hail!”).',
  },
  'cundi-dharani': {
    shortTitleZh: '准提神咒全文注音与梵文对照（七俱胝佛母准提咒·十小咒第四）',
    popularSource: '唐·不空/地婆诃罗译《七俱胝佛母所说准提陀罗尼经》（CBETA T20n1077 / T20n1076）',
    popularZh:
      '【龙树菩萨开咒偈】稽首皈依苏悉帝，头面顶礼七俱胝，我今称赞大准提，唯愿慈悲垂加护。【准提神咒全文】南无飒哆喃。三藐三菩陀。俱胝喃。怛侄他。唵。折隶主隶。准提。娑婆诃。（九字心咒：唵 折隶主隶 准提 娑婆诃）',
    popularTrad:
      '【龍樹菩薩開咒偈】稽首皈依蘇悉帝，頭面頂禮七俱胝，我今稱讚大準提，唯願慈悲垂加護。【準提神咒全文】南無颯哆喃。三藐三菩陀。俱胝喃。怛姪他。唵。折隸主隸。準提。娑婆訶。',
    editionNotesZh:
      '准提神咒出自《七俱胝佛母所说准提陀罗尼经》（T20n1076 / T20n1077）及《大乘庄严宝王经》（T20n1050），梵文为 Namaḥ saptānāṃ samyaksaṃbuddha-koṭīnāṃ tadyathā oṃ cale cule cunde svāhā。汉地早晚课诵惯常于咒前合诵龙树菩萨四句赞偈。',
    editionNotesEn:
      'The Cundī Dhāraṇī (Namaḥ saptānāṃ samyaksaṃbuddha-koṭīnāṃ tadyathā oṃ cale cule cunde svāhā; Taishō T20n1077 & Kāraṇḍavyūha T20n1050) is fourth of the Ten Small Mantras and universally accessible to lay and monastic practitioners.',
  },
  'aparimitayur-dharani': {
    shortTitleZh: '圣无量寿决定光明王陀罗尼全文与梵文对照（十小咒第五）',
    popularSource: '宋·法天译《佛说大乘圣无量寿决定光明王如来陀罗尼经》（CBETA T19n0936）',
    popularZh:
      '唵。捺摩巴葛瓦帝。阿巴啰密沓。阿优哩阿纳。苏必你。实执沓。牒左啰宰也。怛塔哿达也。阿啰诃帝。三药三不达也。怛你也塔。唵。萨哩巴。桑斯葛哩。叭哩述沓。达啰马帝。哿哿捺。桑马兀哿帝。莎巴瓦。比述帝。马喝捺也。叭哩瓦哩。娑喝。',
    popularTrad:
      '唵。捺摩巴葛瓦帝。阿巴囉密沓。阿優哩阿納。蘇必你。實執沓。牒左囉宰也。怛塔哿達也。阿囉訶帝。三藥三不達也。怛你也塔。唵。薩哩巴。桑斯葛哩。叭哩述沓。達囉馬帝。哿哿捺。桑馬兀哿帝。莎巴瓦。比述帝。馬喝捺也。叭哩瓦哩。娑喝。',
    editionNotesZh:
      '本咒位列汉传《十小咒》第五，同时是藏传《圣无量寿智大乘经》（Aparimitāyurjñāna-nāma-mahāyāna-sūtra）的核心长寿陀罗尼，本页对接 GRETIL 完整梵文原典。',
    editionNotesEn:
      'Fifth of the Ten Small Mantras (Taishō T19n0936) and core longevity dhāraṇī of the Aparimitāyurjñāna Sūtra, matched here against the GRETIL Sanskrit critical edition.',
  },
  'medicine-buddha-mantra': {
    shortTitleZh: '药师灌顶真言全文注音与梵文对照（药师咒·十小咒第六）',
    popularSource: '唐·玄奘译《药师琉璃光如来本愿功德经》（CBETA T14n0450 流通增补本）暨 GRETIL 梵本',
    popularZh:
      '南谟薄伽伐帝。鞞杀社。窭噜薛琉璃。钵喇婆。喝啰阇也。怛他揭多也。阿啰喝帝。三藐三勃陀耶。怛侄他。唵。鞞杀逝。鞞杀逝。鞞杀社。三没揭帝。莎诃。（药师佛心咒：爹雅他 唵 贝堪则 贝堪则 玛哈贝堪则 喇杂萨目 嘎爹 梭哈）',
    popularTrad:
      '南謨薄伽伐帝。鞞殺社。窶嚕薛琉璃。鉢喇婆。喝囉闍也。怛他揭多也。阿囉喝帝。三藐三勃陀耶。怛姪他。唵。鞞殺逝。鞞殺逝。鞞殺社。三沒揭帝。莎訶。',
    editionNotesZh:
      '《药师灌顶真言》位列《十小咒》第六，源于《药师琉璃光七佛本愿功德经》（T14n0451，义净译）并合编于流通本《药师经》（T14n0450）之中，与吉尔吉特（Gilgit）出土梵本药师经（GRETIL）完全对应。',
    editionNotesEn:
      'Sixth of the Ten Small Mantras, preserved in Yijing’s Seven Medicine Buddhas Sūtra (Taishō T14n0451) and standard editions of Xuanzang’s Bhaiṣajyaguru Sūtra (T14n0450), matching the Gilgit Sanskrit manuscript.',
  },
  'medicine-buddha-heart-mantra': {
    shortTitleZh: '药师佛心咒全文注音与梵文对照（Tadyathā oṃ bhaiṣajye）',
    popularSource: '《药师琉璃光如来本愿功德经》梵本（T14n0450 / T14n0451）',
    popularZh:
      '怛侄他。唵。鞞杀逝。鞞杀逝。鞞杀社。三没揭帝。莎诃。（藏传通行音译：爹雅他 唵 贝堪则 贝堪则 玛哈贝堪则 喇杂萨目 嘎爹 梭哈）',
    popularTrad:
      '怛姪他。唵。鞞殺逝。鞞殺逝。鞞殺社。三沒揭帝。莎訶。（藏傳通行音譯：爹雅他 唵 貝堪則 貝堪則 瑪哈貝堪則 喇雜薩目 嘎爹 梭哈）',
    editionNotesZh:
      '药师佛心咒为《药师灌顶真言》之核心咒心（Tadyathā oṃ bhaiṣajye bhaiṣajye mahābhaiṣajye [bhaiṣajyarāja] samudgate svāhā），汉藏两地皆广用于祈福延寿与愈病加持。',
    editionNotesEn:
      'The Medicine Buddha Heart Mantra distills the Bhaiṣajyaguru Dhāraṇī into its concise healing invocation (Tadyathā oṃ bhaiṣajye bhaiṣajye mahābhaiṣajye samudgate svāhā).',
  },
  'saptabuddha-dharani': {
    shortTitleZh: '七佛灭罪真言全文注音与梵文对照（十小咒第八）',
    popularSource: '《大方等陀罗尼经》（CBETA T21n1339）暨早晚课《十小咒》通行本',
    popularZh:
      '离婆离婆帝。求诃求诃帝。陀罗尼帝。尼诃啰帝。毗黎你帝。摩诃伽帝。真陵乾帝。莎婆诃。',
    popularTrad:
      '離婆離婆帝。求訶求訶帝。陀羅尼帝。尼訶囉帝。毘黎你帝。摩訶伽帝。真陵乾帝。莎婆訶。',
    editionNotesZh:
      '《七佛灭罪真言》出自北凉法众译《大方等陀罗尼经》卷四（T21n1339），位列汉传《十小咒》第八，为过去七佛共同宣说之忏悔灭罪总持；本页完整对照房山石经 F28n1071 全部 25 句悉昙梵本。',
    editionNotesEn:
      'Eighth of the Ten Small Mantras (Taishō T21n1339), taught by the Seven Past Buddhas for purifying grave transgressions; collated below with all 25 Fangshan Stone Canon lines.',
  },
  'amitabha-rebirth-mantra': {
    shortTitleZh: '往生咒全文注音与梵文对照（拔一切业障根本得生净土陀罗尼·十小咒第九）',
    popularSource: '刘宋·求那跋陀罗译《拔一切业障根本得生净土陀罗尼》（CBETA T12n0368 通行 59 字全文）',
    popularZh:
      '南无阿弥多婆夜。哆他伽多夜。哆地夜他。阿弥利都婆毗。阿弥利哆。悉耽婆毗。阿弥唎哆。毗迦兰帝。阿弥唎哆。毗迦兰多。伽弥腻。伽伽那。枳多迦隶。娑婆诃。（阿弥陀佛心咒：唵 阿弥德瓦 阿依悉地 吽 / Oṃ amitābha hrīḥ）',
    popularTrad:
      '南無阿彌多婆夜。哆他伽多夜。哆地夜他。阿彌利都婆毘。阿彌利哆。悉耽婆毘。阿彌唎哆。毘迦蘭帝。阿彌唎哆。毘迦蘭多。伽彌膩。伽伽那。枳多迦隸。娑婆訶。',
    popularSktIast:
      'Namo amitābhāya tathāgatāya tadyathā amṛtodbhave amṛtasiddhaṃbhave amṛtavikrānte amṛtavikrāntagāmini gagana kīrtikare svāhā',
    editionNotesZh:
      '《往生净土神咒》全称《拔一切业障根本得生净土陀罗尼》（CBETA T12n0368，刘宋求那跋陀罗重译，全咒 59 字），位列《十小咒》第九，为净土宗日常功课与超度必诵真言。其古典梵文复原全咒为 Namo amitābhāya tathāgatāya tadyathā amṛtodbhave amṛtasiddhaṃbhave amṛtavikrānte amṛtavikrāntagāmini gagana kīrtikare svāhā，本页并收阿弥陀佛种子字 hrīḥ 与无量寿心咒。',
    editionNotesEn:
      'The Pure Land Rebirth Dhāraṇī (Sukhāvatīvyūha-dhāraṇī, Taishō T12n0368, 59 Chinese characters) is ninth of the Ten Small Mantras; this page pairs its complete Chinese liturgy with the full reconstructed Classical Sanskrit IAST and Amitābha heart mantras.',
  },
  'mahasridevi-dharani': {
    shortTitleZh: '大吉祥天女咒全文与梵文对照（善女天咒·十小咒第十）',
    popularSource: '唐·义净译《金光明最胜王经》（T16n0665）暨《十小咒》通行本（T21n1252a）',
    popularZh:
      '南无佛陀。南无达摩。南无僧伽。南无室利。摩诃提鼻耶。怛你也他。波利富楼那。遮利三曼陀。达舍尼。摩诃毗诃罗伽帝。三曼陀。毗尼伽帝。摩诃迦利野。波祢。波啰。波祢。萨利嚩栗他。三曼陀。修钵黎帝。富隶那。阿利那。达摩帝。摩诃毗鼓毕帝。摩诃弥勒帝。娄簸僧祇帝。醯帝簁。僧祇醯帝。三曼陀。阿他阿[少/免]。婆罗尼。',
    popularTrad:
      '南無佛陀。南無達摩。南無僧伽。南無室利。摩訶提鼻耶。怛你也他。波利富樓那。遮利三曼陀。達舍尼。摩訶毘訶羅伽帝。三曼陀。毘尼伽帝。摩訶迦利野。波禰。波囉。波禰。薩利嚩栗他。三曼陀。修鉢黎帝。富隸那。阿利那。達摩帝。摩訶毘鼓畢帝。摩訶彌勒帝。婁簸僧祇帝。醯帝簁。僧祇醯帝。三曼陀。阿他阿[少/免]。婆羅尼。',
    editionNotesZh:
      '《大吉祥天女咒》（又称善女天咒）位列《十小咒》第十，出自《金光明最胜王经·大吉祥天女增长财物品》（T16n0665）及不空译《大吉祥天女十二名号经》（T21n1252a），本页无截断对照 GRETIL 梵文全本 111 句。',
    editionNotesEn:
      'Tenth of the Ten Small Mantras, drawn from the Suvarṇaprabhāsottama Sūtra (Taishō T16n0665) and Mahāśrīdevī texts (T21n1252a), collated unabridged with all 111 GRETIL Sanskrit lines.',
  },
  'om-mani-padme-hum': {
    shortTitleZh: '六字大明咒全文注音与梵文对照（唵嘛呢叭咪吽·观音心咒）',
    popularSource: '宋·天息灾译《佛说大乘庄严宝王经》（CBETA T20n1050）',
    popularZh:
      '唵 嘛 呢 叭 咪 吽（亦作：嗡 嘛 呢 呗 美 吽 / 唵 摩 尼 钵 讷 铭 吽。梵文：Oṃ maṇi padme hūṃ）',
    popularTrad:
      '唵 嘛 呢 叭 咪 吽（亦作：嗡 嘛 呢 唄 美 吽 / 唵 摩 尼 鉢 訥 銘 吽。梵文：Oṃ maṇi padme hūṃ）',
    editionNotesZh:
      '六字大明咒（Ṣaḍakṣarī Vidyā）原始出处为大乘梵本《大乘庄严宝王经》（Kāraṇḍavyūha-sūtra，CBETA T20n1050）。其中 maṇi 意为「摩尼宝珠」（悲智方便），padme 为 padma 之处格/呼格「莲华之中」（清净智慧），oṃ 与 hūṃ 摄尽诸佛身语意三密。',
    editionNotesEn:
      'Originating in the Kāraṇḍavyūha Sūtra (Taishō T20n1050), the Six-Syllable Mantra (Oṃ maṇi padme hūṃ) encapsulates the union of compassion (maṇi, jewel) and wisdom (padme, in the lotus) of Avalokiteśvara.',
  },
  'green-tara-mantra': {
    shortTitleZh: '绿度母心咒全文注音与梵文对照（唵达咧嘟达咧嘟咧梭哈）',
    popularSource: '《圣救度佛母二十一种礼赞经》与梵藏绿度母传承',
    popularZh: '唵。达咧。嘟达咧。嘟咧。梭哈。（梵文音译：嗡 达咧 杜达咧 杜咧 斯瓦哈 / Oṃ tāre tuttāre ture svāhā）',
    popularTrad: '唵。達咧。嘟達咧。嘟咧。梭哈。（梵文：Oṃ tāre tuttāre ture svāhā）',
    editionNotesZh:
      '绿度母心咒（十宇真言 Oṃ tāre tuttāre ture svāhā）中 tāre 救度轮回苦、tuttāre 救度八难十六怖畏、ture 救度一切疾病业障、svāhā 令度母加持常住心续。',
    editionNotesEn:
      'The ten-syllable Green Tārā mantra (Oṃ tāre tuttāre ture svāhā) invokes Tārā as liberator from saṃsāra (tāre), fears and dangers (tuttāre), and all obscurations (ture).',
  },
  'white-tara-mantra': {
    shortTitleZh: '白度母心咒全文注音与梵文对照（白度母长寿心咒）',
    popularSource: '梵藏白度母如意轮长寿修法传承',
    popularZh:
      '唵。达咧。嘟达咧。嘟咧。玛玛 阿优布尼嘉纳 布真木 咕噜 梭哈。（梵文：Oṃ tāre tuttāre ture mama āyuḥ puṇya jñāna puṣṭiṃ kuru svāhā）',
    popularTrad:
      '唵。達咧。嘟達咧。嘟咧。瑪瑪 阿優布尼嘉納 布真木 咕嚕 梭哈。',
    editionNotesZh:
      '白度母长寿心咒在绿度母十宇心咒基础上增入 mama āyuḥ-puṇya-jñāna-puṣṭiṃ kuru（「祈愿增上我之寿命、福德与智慧」），为藏传长寿三尊（无量寿佛、尊胜佛母、白度母）核心修法。',
    editionNotesEn:
      'The White Tārā Longevity Mantra expands the ten-syllable Tārā mantra with mama āyuḥ-puṇya-jñāna-puṣṭiṃ kuru (“increase my lifespan, merit, and wisdom”).',
  },
  'manjusri-five-syllable-mantra': {
    shortTitleZh: '文殊菩萨心咒全文注音与梵文对照（文殊五字真言·阿啰巴札那谛）',
    popularSource: '唐·金刚智/不空译《金刚顶超胜三界经说文殊五字真言胜相》（CBETA T20n1172 / T20n1173）',
    popularZh: '唵。阿啰巴札那谛。（亦作：嗡 阿喇巴札那谛 / 唵 阿啰跛者曩 地。梵文：Oṃ a ra pa ca na dhīḥ）',
    popularTrad: '唵。阿囉巴札那諦。（亦作：嗡 阿喇巴札那諦 / 唵 阿囉跛者曩 地。梵文：Oṃ a ra pa ca na dhīḥ）',
    editionNotesZh:
      '文殊五字真言（a-ra-pa-ca-na）源自大乘《华严经》《大般若经》四十二字门之首五字母，配合文殊种子字 dhīḥ（谛/智慧），唐代不空三藏专译 T20n1172/T20n1173 详说其开智增慧功德。',
    editionNotesEn:
      'The Five-Syllable Mañjuśrī Mantra (Oṃ a ra pa ca na dhīḥ, Taishō T20n1172/T20n1173) unites the opening five syllables of the Arapacana Prajñāpāramitā syllabary with Mañjuśrī’s wisdom seed syllable dhīḥ.',
  },
  'manjusri-eight-syllable-dharani': {
    shortTitleZh: '文殊八字大威德心真言全文与梵文对照（唵阿味啰吽佉左洛）',
    popularSource: '唐·菩提流志译《文殊师利宝藏陀罗尼经》（CBETA T20n1185A）',
    popularZh: '唵。阿味啰吽佉左洛。（梵文：Oṃ āḥ vīra hūṃ kha cara）',
    popularTrad: '唵。阿味囉吽佉左洛。（梵文：Oṃ āḥ vīra hūṃ kha cara）',
    editionNotesZh:
      '文殊八字最胜大威德心真言（T20n1185A）为八字文殊根本护身除障大咒，房山石经 F28n1071 完整保存悉昙梵汉逐字对音。',
    editionNotesEn:
      'The Eight-Syllable Mañjuśrī Mantra (Oṃ āḥ vīra hūṃ kha cara, Taishō T20n1185A) is preserved with full Siddhaṃ interlinear annotation in Fangshan F28n1071.',
  },
  'ksitigarbha-mantra': {
    shortTitleZh: '地藏菩萨灭定业真言全文注音与梵文对照（唵钵啰末邻陀宁娑婆诃）',
    popularSource: '《地藏菩萨本愿经》流通本暨房山石经/明藏地藏陀罗尼传承',
    popularZh:
      '唵。钵啰末邻陀宁。娑婆诃。（梵文：Oṃ pra-mardani svāhā / Oṃ ha ha ha vismaye svāhā）',
    popularTrad: '唵。鉢囉末鄰陀寧。娑婆訶。',
    editionNotesZh:
      '「唵 钵啰末邻陀宁 娑婆诃」（Oṃ pramardani svāhā，意为「摧伏粉碎一切业障」）是汉地诵持《地藏经》时最常配合念诵的灭定业真言；本页同时对照地藏菩萨悉昙真言 Oṃ ha ha ha vismaye svāhā（东密地藏根本咒）。',
    editionNotesEn:
      'Pairs the widely recited Chinese Kṣitigarbha Karma-Eradication Mantra (Oṃ pramardani svāhā) with the East Asian Siddhaṃ Kṣitigarbha mantra (Oṃ ha ha ha vismaye svāhā).',
  },
  'padmasambhava-vajra-guru-mantra': {
    shortTitleZh: '莲师心咒全文注音与梵文对照（金刚上师咒·唵阿吽班札咕噜贝玛悉地吽）',
    popularSource: '莲花生大士伏藏《金刚上师心咒》传承',
    popularZh: '唵。阿。吽。班札。咕噜。贝玛。悉地。吽。（梵文：Oṃ āḥ hūṃ vajra guru padma siddhi hūṃ）',
    popularTrad: '唵。阿。吽。班札。咕嚕。貝瑪。悉地。吽。（梵文：Oṃ āḥ hūṃ vajra guru padma siddhi hūṃ）',
    editionNotesZh:
      '莲花生大士十二字金刚上师心咒（Oṃ āḥ hūṃ vajra guru padma siddhi hūṃ）：Oṃ Āḥ Hūṃ 为诸佛身语意三字总持，Vajra Guru Padma 礼赞金刚莲华上师，Siddhi Hūṃ 祈请世出世间悉地成就。',
    editionNotesEn:
      'The twelve-syllable Vajra Guru Mantra of Padmasambhava (Oṃ āḥ hūṃ vajra guru padma siddhi hūṃ) invokes body-speech-mind blessings and siddhi accomplishment.',
  },
  'yellow-jambhala-mantra': {
    shortTitleZh: '黄财神心咒全文注音与梵文对照（唵藏巴拉扎连达耶梭哈）',
    popularSource: '《成就法鬘》与梵藏黄财神仪轨传承',
    popularZh: '唵。藏巴拉。扎连达耶。梭哈。（梵文：Oṃ jambhala jalendrāya svāhā）',
    popularTrad: '唵。藏巴拉。扎連達耶。梭哈。（梵文：Oṃ jambhala jalendrāya svāhā）',
    editionNotesZh:
      '黄财神心咒（Oṃ jambhala jalendrāya svāhā）为密教五姓财神之首，旨在令发菩提心行布施者资粮丰足、远离贫乏违缘；本页同步收录完整 91 句梵文《黄财神真言仪轨》。',
    editionNotesEn:
      'The Yellow Jambhala Mantra (Oṃ jambhala jalendrāya svāhā) alongside the complete 91-verse Sanskrit Jambhalamantrakrama text.',
  },
  'acala-mercy-mantra': {
    shortTitleZh: '不动明王慈救咒全文注音与梵文对照（不动明王心咒与慈救咒）',
    popularSource: '《大日经》与唐密/东密不动明王慈救咒传承（T21n1199）',
    popularZh:
      '【慈救咒】曩莫三曼多嚩日啰赧。战拏摩诃啰洒拏。娑颇吒也。吽。怛啰伽。悍𤙖。（【一字心咒】曩莫三曼多嚩日啰赧 悍 / Namaḥ samanta-vajrāṇāṃ haṃ）',
    popularTrad:
      '【慈救咒】曩莫三曼多嚩日囉赧。戰拏摩訶囉灑拏。娑頗吒也。吽。怛囉伽。悍𤙖。',
    editionNotesZh:
      '不动明王（Acalanātha）为大日如来教令轮身，分火界咒（大咒）、慈救咒（中咒）与一字心咒（小咒），主伏魔除障与坚固菩提心。',
    editionNotesEn:
      'Acalanātha (Fudō Myōō) Compassion-Saving Mantra (Cijiuzhou / Jikuju), one of the three classical Esoteric Acala mantras.',
  },
  'ucchusma-mantra': {
    shortTitleZh: '秽迹金刚咒全文注音与梵文对照（大权力士神王佛陀罗尼）',
    popularSource: '唐·阿质达霰译《秽迹金刚说神通大满陀罗尼法术灵要门》（CBETA T21n1228）',
    popularZh:
      '唵。俱噜。捣拉。吽。惹。（通行长咒：唵 咈咶啒𠙶 摩诃般啰 很那𠙶 吻汁吻 醯摩尼 微咭微 摩那栖 唵 斫急那 乌深暮 咈咶吽吽吽 泮泮泮泮泮 娑诃）',
    popularTrad:
      '唵。俱嚕。搗拉。吽。惹。（通行長咒：唵 咈咶啒𠙶 摩訶般囉 很那𠙶 吻汁吻 醯摩尼 微咭微 摩那棲 唵 斫急那 烏深暮 咈咶吽吽吽 泮泮泮泮泮 娑訶）',
    editionNotesZh:
      '秽迹金刚（Ucchuṣma）出自《秽迹金刚禁百变法经》（T21n1229）与《大满陀罗尼经》（T21n1228），汉传保留四十三字通行大咒，东密则持诵精炼心咒 Oṃ krodhana hūṃ jaḥ。',
    editionNotesEn:
      'Ucchuṣma Vajrapāla mantras across the Chinese 43-character recension (Taishō T21n1228/1229) and the concise Shingon Sanskrit formula (Oṃ krodhana hūṃ jaḥ).',
  },
  'break-hell-dharani': {
    shortTitleZh: '破地狱真言全文注音与梵文对照（唵伽啰帝耶娑婆诃）',
    popularSource: '《瑜伽焰口施食要集》暨房山石经 F28n1071',
    popularZh: '唵。伽啰帝耶。娑婆诃。（梵文：Oṃ karaṭeya svāhā / Namaḥ aṣṭaśīti-koṭi…）',
    popularTrad: '唵。伽囉帝耶。娑婆訶。',
    editionNotesZh:
      '破地狱真言见于《瑜伽焰口》《破地狱仪轨》与房山石经 F28n1071，广用于超度法会与放焰口仪轨中开启幽冥恶道之门。',
    editionNotesEn:
      'The Hell-Breaking Dhāraṇī (Oṃ karaṭeya svāhā), recited in East Asian Yogācāra Flaming-Mouth (Yujia Yankou) liberation rituals and preserved in Fangshan F28n1071.',
  },
  'shishi-nectar-dharani': {
    shortTitleZh: '变食真言与甘露水真言全文注音与梵文对照（施食仪轨核心真言）',
    popularSource: '唐·实叉难陀译《救面然饿鬼陀罗尼神咒经》（T21n1314）暨房山石经 F28n1071',
    popularZh:
      '【变食真言】南无萨嚩怛他誐哆。嚩噜枳帝。唵。三跋啰。三跋啰。吽。【甘露水真言】南无苏噜婆耶。怛他誐哆耶。怛侄他。唵。苏噜苏噜。钵啰苏噜。钵啰苏噜。娑婆诃。',
    popularTrad:
      '【變食真言】南無薩嚩怛他誐哆。嚩嚕枳帝。唵。三跋囉。三跋囉。吽。【甘露水真言】南無蘇嚕婆耶。怛他誐哆耶。怛姪他。唵。蘇嚕蘇嚕。鉢囉蘇嚕。鉢囉蘇嚕。娑婆訶。',
    editionNotesZh:
      '变食真言（Namaḥ sarva-tathāgatāvalokite oṃ saṃbhara saṃbhara hūṃ）与甘露水真言（Namaḥ surūpāya tathāgatāya tadyathā oṃ suru suru prasuru prasuru svāhā）为佛门蒙山施食与日常出食核心真言。',
    editionNotesEn:
      'The Food-Multiplication (Saṃbhara) and Nectar-Water (Surūpāya) dhāraṇīs of the Pretas-feeding ritual (Taishō T21n1314 & Fangshan F28n1071).',
  },
  'ye-dharma-pratityasamutpada': {
    shortTitleZh: '缘起法颂与法身偈全文梵文对照（Ye dharmā hetuprabhavā）',
    popularSource: '《佛说造塔功德经》（T16n0699）暨全印/丝路石刻舍利法身偈',
    popularZh:
      '诸法因缘生，诸法因缘灭，我佛大沙门，常作如是说。（义净译：诸法从缘起，如来说是因，彼法因缘尽，是大沙门说。梵文：Ye dharmā hetuprabhavā hetuṃ teṣāṃ tathāgato hy avadat, teṣāṃ ca yo nirodha evaṃvādī mahāśramaṇaḥ）',
    popularTrad:
      '諸法因緣生，諸法因緣滅，我佛大沙門，常作如是說。（義淨譯：諸法從緣起，如來說是因，彼法因緣盡，是大沙門說。）',
    editionNotesZh:
      '缘起法颂（Pratītyasamutpāda-gāthā，又称法身舍利偈）为马胜比丘向舍利弗宣说之成道纲领，遍刻于印度那烂陀、桑奇、东南亚及汉藏佛塔造像之内，被尊为一切法身舍利总持。',
    editionNotesEn:
      'The Dependent Origination Verse (Ye dharmā hetuprabhavā…), spoken by Assaji to Śāriputra and inscribed on stūpas and votive tablets across India, Tibet, and East Asia as the Dharma-body relic.',
  },
  'mahacakra-vajra-dharani': {
    shortTitleZh: '大轮金刚陀罗尼全文注音与梵文对照（大轮金刚咒）',
    popularSource: '《大轮金刚总持陀罗尼经》（CBETA T21n1230）暨房山石经 F28n1071',
    popularZh:
      '南无司得里呀。地维迦南。萨婆达他伽多南。唵。维啰吉维啰吉。摩诃佳割啰。伐折里。洒达洒达。洒啰得洒啰得。得啰夷得啰夷。维达玛尼。三盘佳尼。得啰玛底。悉达阿割里呀得。得览。梭哈。',
    popularTrad:
      '南無司得里呀。地維迦南。薩婆達他伽多南。唵。維囉吉維囉吉。摩訶佳割囉。伐折里。灑達灑達。灑囉得灑囉得。得囉夷得囉夷。維達瑪尼。三盤佳尼。得囉瑪底。悉達阿割里呀得。得覽。梭哈。',
    editionNotesZh:
      '《大轮金刚陀罗尼》（T21n1230 / F28n1071）载于诵诸真言前先诵二十一遍即成入坛灌顶，免除盗法之过失，为密教修学极重要之总持前导真言。',
    editionNotesEn:
      'The Mahācakra Vajra Dhāraṇī (Taishō T21n1230 / Fangshan F28n1071), traditionally recited 21 times before esoteric mantras to establish mandala authorization.',
  },
  'sitatapatra-dharani': {
    shortTitleZh: '大白伞盖佛母心咒与根本陀罗尼全文梵文对照（T19n0976）',
    popularSource: '唐·不空译《佛顶大白伞盖陀罗尼经》（CBETA T19n0976）暨 GRETIL 梵文贝叶本',
    popularZh:
      '【大白伞盖佛母心咒】吽。玛玛 吽尼 梭哈。（【坚甲咒】唵 阿悉达阿那拉 阿尔嘎 普啦巴 斯普达 维嘎萨 悉达达巴德啦 吽 泮 梭哈）',
    popularTrad: '【大白傘蓋佛母心咒】吽。瑪瑪 吽尼 梭哈。',
    editionNotesZh:
      '《大白伞盖佛母陀罗尼》与汉传《楞严咒》同出一源，本页完整收录尼泊尔 DSBC / 哥廷根 GRETIL 校勘梵文贝叶经全部 38 段，并对应 CBETA T19n0976。',
    editionNotesEn:
      'Cognate with the Śūraṅgama Mantra, the Sitātapatrā Aparājitā Dhāraṇī (Taishō T19n0976) is presented unabridged from the DSBC/GRETIL palm-leaf Sanskrit edition.',
  },
  'pandaravasini-white-robed-mantra': {
    shortTitleZh: '白衣观音大士灵感神咒全文注音与梵文对照（白衣大士神咒）',
    popularSource: '汉传通行《白衣观音大士灵感神咒》暨白衣佛母悉昙传承',
    popularZh:
      '南无大慈大悲救苦救难广大灵感观世音菩萨摩诃萨。南无佛，南无法，南无僧，南无救苦救难观世音菩萨。怛只哆。唵。伽啰伐哆。伽啰伐哆。伽诃伐哆。啰伽伐哆。啰伽伐哆。娑婆诃。天罗神，地罗神，人离难，难离身，一切灾殃化为尘。南无摩诃般若波罗蜜。',
    popularTrad:
      '南無大慈大悲救苦救難廣大靈感觀世音菩薩摩訶薩。南無佛，南無法，南無僧，南無救苦救難觀世音菩薩。怛只哆。唵。伽囉伐哆。伽囉伐哆。伽訶伐哆。囉伽伐哆。囉伽伐哆。娑婆訶。天羅神，地羅神，人離難，難離身，一切災殃化為塵。南無摩訶般若波羅蜜。',
    editionNotesZh:
      '《白衣观音大士灵感神咒》在汉地民间流传极广，其咒心「怛只哆 唵 伽啰伐哆…」对应梵文白衣佛母（Pāṇḍaravāsinī）救难陀罗尼系，本页同时提供梵文悉昙真言对照。',
    editionNotesEn:
      'Widely chanted Chinese White-Robed Avalokiteśvara Invocation (Baiyi Dashi Shenzhou) paired with the Sanskrit Pāṇḍaravāsinī Siddhaṃ mantra.',
  },
};

/**
 * Generates non-boilerplate, mantra-specific recitation steps when a flagship alias
 * does not define custom hand-written `howToSteps`.
 */
export function buildTailoredHowToSteps(alias: DharaniAliasRecord): SeoHowToStep[] {
  const shortName = alias.titleZh.replace(/（[^）]+）/g, '').trim() || alias.titleZh;
  const sourceNote = alias.taishoNo || alias.cbetaId || '原典校勘本';
  const bijaNote = alias.bija
    ? `本咒观修种子字为 ${alias.bija}，起诵前可先安住片刻，念诵三遍种子字收摄心神。`
    : '起诵前先端身正坐、合掌称念本尊圣号与三皈依，使身语意归于清净专注。';
  const bijaNoteEn = alias.bija
    ? `Center the mind on the seed syllable "${alias.bija}" three times before recitation.`
    : 'Sit upright in añjali mudrā and recite refuge and homage to the deity to steady body, speech, and mind.';

  return [
    {
      nameZh: `礼敬本尊与安住《${shortName}》观想`,
      nameEn: `Invoke the Lineage of ${alias.titleEn.split('(')[0].trim()}`,
      textZh: `${bijaNote}本页据 ${sourceNote} 精校原文，依玄奘大师「五不翻」古例保留梵音原貌。`,
      textEn: `${bijaNoteEn} This edition follows ${sourceNote} verbatim per classical Sanskrit transmission.`,
    },
    {
      nameZh: `核准《${shortName}》梵文长短音与句读`,
      nameEn: `Verify Classical Sanskrit Meter for ${alias.slug}`,
      textZh: `对照下方《${shortName}》完整多体对照表（${alias.titleSkt}），区分长元音 ā/ī/ū（2拍）与短元音 a/i/u（1拍），保留词中短元音 a 不吞音。`,
      textEn: `Follow the complete multi-script collation (${alias.titleSkt}) below, holding long vowels (ā/ī/ū/e/o) for two beats and articulating medial/final short "a" clearly.`,
    },
    {
      nameZh: '使用本页 48kHz 古典梵音逐句跟诵并回向',
      nameEn: 'Chant Along with 48kHz Neural Audio and Dedicate Merit',
      textZh: `点击本页任意咒句旁的播音按钮即可即时听取 48kHz 古典梵语神经语音，熟习后于圆满处将持诵《${shortName}》之清净功德普皆回向。`,
      textEn: `Tap the inline 48kHz audio button beside any verse to practice classical Sanskrit pronunciation, then dedicate the merit of reciting ${alias.titleEn.split('(')[0].trim()} to all sentient beings.`,
    },
  ];
}
