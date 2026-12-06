/**
 * src/core/databases/databaseCatalog.ts
 *
 * Canonical Database Taxonomy shared across:
 *  1. Google-style Database-Grouped Search Results
 *  2. Word-style Left Navigation Pane (full per-database sequential directory)
 *  3. Reader Database Provenance & Obsidian-style Cross-Database Wiki-Links
 */
import type { DharaniEntry } from '../../types/kosaTypes';

export type DatabaseGroupId =
  | 'gretil_canon'
  | 'cbeta_canon'
  | 'db1_fangshan'
  | 'db2_taisho_ext'
  | 'db3_dsbc_gretil'
  | 'db4_84000'
  | 'db5_buddhanexus'
  | 'db6_sarit'
  | 'db7_cudl_hidas'
  | 'db8_polyglotta'
  | 'db9_rkts'
  | 'db10_all_nibs'
  | 'db11_idp_dunhuang'
  | 'db12_muktabodha_ochs'
  | 'db13_jp_mikkyo_siddham'
  | 'db14_utokyo_skt'
  | 'db15_shingon_visiblemantra'
  | 'db16_sanskrit_tantra_ext'
  | 'db17_sadhanamala'
  | 'db18_ngmcp'
  | 'db19_titus_cetom'
  | 'db20_sanskrit_lexicons'
  | 'db21_gandhari'
  | 'db22_sanskritdocuments'
  | 'db23_sat_iconography_hbg'
  | 'db24_jp_iiif_manuscripts'
  | 'db25_koryo_tripitaka'
  | 'db26_bdrc_openpecha'
  | 'db27_otdo_dunhuang'
  | 'db28_lotsawa_house'
  | 'db29_turfan_silkroad'
  | 'db30_suttacentral_paritta';

export interface DatabaseCatalogMeta {
  id: DatabaseGroupId;
  order: number;
  labelZh: string;
  shortLabelZh: string;
  descriptionZh: string;
  /** Primary script/language characteristic of records inside this database */
  primaryLanguage: 'sanskrit' | 'chinese' | 'tibetan' | 'pali' | 'gandhari' | 'multilingual';
}

export const DATABASE_CATALOG_LIST: DatabaseCatalogMeta[] = [
  {
    id: 'gretil_canon',
    order: 0,
    labelZh: 'GRETIL 哥廷根梵本库',
    shortLabelZh: 'GRETIL 梵本',
    descriptionZh: '德国哥廷根大学电子印度文献库（以佛教梵本心经、大白伞盖、大随求等权威校勘原典为核心，并附比较印度学梵文真言选）',
    primaryLanguage: 'sanskrit',
  },
  {
    id: 'cbeta_canon',
    order: 1,
    labelZh: 'CBETA 藏经全文库',
    shortLabelZh: 'CBETA 藏经',
    descriptionZh: '大正藏、卍续藏、嘉兴藏、房山石经等全藏原典经文',
    primaryLanguage: 'chinese',
  },
  {
    id: 'db1_fangshan',
    order: 2,
    labelZh: 'DB1 · 房山石经',
    shortLabelZh: 'DB1 房山石经',
    descriptionZh: '房山云居寺石经《释教最上乘秘密藏陀罗尼集》30卷等（11部石经共739条）',
    primaryLanguage: 'chinese',
  },
  {
    id: 'db2_taisho_ext',
    order: 3,
    labelZh: 'DB2 · 大正藏悉昙与古译',
    shortLabelZh: 'DB2 大正古译',
    descriptionZh: '大正藏 T21n1336 陀罗尼杂集、T54 梵汉字书、T84 悉昙部',
    primaryLanguage: 'chinese',
  },
  {
    id: 'db3_dsbc_gretil',
    order: 4,
    labelZh: 'DB3 · 尼泊尔 DSBC 梵典',
    shortLabelZh: 'DB3 DSBC梵典',
    descriptionZh: '尼泊尔数字梵文佛典《陀罗尼集》(820/2949 & 824/2953)',
    primaryLanguage: 'sanskrit',
  },
  {
    id: 'db4_84000',
    order: 5,
    labelZh: 'DB4 · 84000 藏文大藏经',
    shortLabelZh: 'DB4 84000藏密',
    descriptionZh: '84000 甘珠尔秘密部与陀罗尼集（Toh 846–1093 等）开放 TEI 语料库',
    primaryLanguage: 'multilingual',
  },
  {
    id: 'db5_buddhanexus',
    order: 6,
    labelZh: 'DB5 · BuddhaNexus 分词梵本',
    shortLabelZh: 'DB5 BuddhaNexus',
    descriptionZh: 'BuddhaNexus 分词梵文与跨语平行文献库（外库总目 3,548 卷，本库实收 27 部核心密续全文）',
    primaryLanguage: 'sanskrit',
  },
  {
    id: 'db6_sarit',
    order: 7,
    labelZh: 'DB6 · SARIT 印度学密续',
    shortLabelZh: 'DB6 SARIT密续',
    descriptionZh: 'SARIT 印度学 TEI-P5 梵文密续校勘原典',
    primaryLanguage: 'sanskrit',
  },
  {
    id: 'db7_cudl_hidas',
    order: 8,
    labelZh: 'DB7 · 剑桥 CUDL 贝叶经',
    shortLabelZh: 'DB7 剑桥CUDL',
    descriptionZh: '剑桥大学图书馆梵文贝叶经写本与 Hidas 校勘本',
    primaryLanguage: 'sanskrit',
  },
  {
    id: 'db8_polyglotta',
    order: 9,
    labelZh: 'DB8 · 奥斯陆四语对勘',
    shortLabelZh: 'DB8 奥斯陆对勘',
    descriptionZh: '奥斯陆大学 Bibliotheca Polyglotta 16 卷梵汉藏英平行对勘与 166 条翻译名义大集词目',
    primaryLanguage: 'multilingual',
  },
  {
    id: 'db9_rkts',
    order: 10,
    labelZh: 'DB9 · 维也纳 rKTs 德格版',
    shortLabelZh: 'DB9 维也纳rKTs',
    descriptionZh: '维也纳大学德格版甘珠尔《陀罗尼集》与密续全集电子原卷（实收 561 部：143 陀罗尼集 + 418 密续部）',
    primaryLanguage: 'tibetan',
  },
  {
    id: 'db10_all_nibs',
    order: 11,
    labelZh: 'DB10 · ALL-NIBS 尼瓦尔写本',
    shortLabelZh: 'DB10 ALL-NIBS',
    descriptionZh: '亚洲文献库与尼泊尔龙树佛学研究所 (NIBS) 尼瓦尔梵本写卷与外交转写库',
    primaryLanguage: 'sanskrit',
  },
  {
    id: 'db11_idp_dunhuang',
    order: 12,
    labelZh: 'DB11 · 敦煌 / IDP 西域写卷',
    shortLabelZh: 'DB11 敦煌西域',
    descriptionZh: '国际敦煌项目 IDP、维也纳 CEToM 婆罗谜残卷与敦煌遗书',
    primaryLanguage: 'multilingual',
  },
  {
    id: 'db12_muktabodha_ochs',
    order: 13,
    labelZh: 'DB12 · 牛津 OCHS / DHARMA',
    shortLabelZh: 'DB12 牛津OCHS',
    descriptionZh: '牛津 OCHS 4 部种子字辞典、DHARMA 2 部密续校勘本与 Muktabodha 499 部总目（实收 10 部精选全文）',
    primaryLanguage: 'sanskrit',
  },
  {
    id: 'db13_jp_mikkyo_siddham',
    order: 14,
    labelZh: 'DB13 · 日本密教与大正全藏悉昙',
    shortLabelZh: 'DB13 日本密教',
    descriptionZh: '东京大学 SAT 图像部 12 卷、Kanripo T75–T84 全卷台密东密仪轨与 T18–T21/X 实刻悉昙（共 491 条）',
    primaryLanguage: 'multilingual',
  },
  {
    id: 'db14_utokyo_skt',
    order: 15,
    labelZh: 'DB14 · 东京大学梵文写本库',
    shortLabelZh: 'DB14 东大梵本',
    descriptionZh: '东京大学综合图书馆松涛目录全 525 件尼泊尔古梵文写本与 IIIF 高清图录（423 件含梵文题跋/真言）',
    primaryLanguage: 'sanskrit',
  },
  {
    id: 'db15_shingon_visiblemantra',
    order: 16,
    labelZh: 'DB15 · 日本真言宗悉昙与 Visible Mantra',
    shortLabelZh: 'DB15 真言悉昙',
    descriptionZh: '日本东密/台密诸尊真言（十二天/坚牢地天/十三佛/明王）与 Visible Mantra 悉昙梵本',
    primaryLanguage: 'sanskrit',
  },
  {
    id: 'db16_sanskrit_tantra_ext',
    order: 17,
    labelZh: 'DB16 · 国际梵本密续·成就法扩充库',
    shortLabelZh: 'DB16 密续梵本',
    descriptionZh: '尼泊尔 DSBC 全库、GRETIL TEI 补编与 DharmaMitra 日欧学界校勘梵本全集（共 1,149 部 / 20,362 句真言）',
    primaryLanguage: 'sanskrit',
  },
  {
    id: 'db17_sadhanamala',
    order: 18,
    labelZh: 'DB17 · 成就法鬘 312 法全集',
    shortLabelZh: 'DB17 成就法鬘',
    descriptionZh: 'Sādhanamālā 312 部梵文密教成就法、本尊种子字与根本真言全集',
    primaryLanguage: 'sanskrit',
  },
  {
    id: 'db18_ngmcp',
    order: 19,
    labelZh: 'DB18 · 尼泊尔-德国 NGMCP 写本库',
    shortLabelZh: 'DB18 NGMCP写本',
    descriptionZh: '汉堡大学 NGMCP 12,032 笔古写本目录（含 1,046 份 CC0 详目叙录与 10,986 份汉堡 Solr 佛教陀罗尼编目）',
    primaryLanguage: 'multilingual',
  },
  {
    id: 'db19_titus_cetom',
    order: 20,
    labelZh: 'DB19 · 法兰克福 TITUS 与 CEToM',
    shortLabelZh: 'DB19 TITUS西域',
    descriptionZh: '法兰克福大学 TITUS 吉尔吉特梵本、于阗语、粟特语、吐火罗语与 CEToM 语料',
    primaryLanguage: 'multilingual',
  },
  {
    id: 'db20_sanskrit_lexicons',
    order: 21,
    labelZh: 'DB20 · 科隆梵典 / ITLR / DCS 词库',
    shortLabelZh: 'DB20 梵文词库',
    descriptionZh: '科隆大学 BHS/MW 权威辞典、汉堡大学 ITLR 梵藏英术语库与 DCS 句法语料',
    primaryLanguage: 'multilingual',
  },
  {
    id: 'db21_gandhari',
    order: 22,
    labelZh: 'DB21 · 犍陀罗语早期佛典库',
    shortLabelZh: 'DB21 犍陀罗语',
    descriptionZh: 'Gandhari.org 巴焦尔桦树皮写本（含四十二字门 Arapacana）与犍陀罗护卫经',
    primaryLanguage: 'gandhari',
  },
  {
    id: 'db22_sanskritdocuments',
    order: 23,
    labelZh: 'DB22 · SanskritDocuments 佛教部',
    shortLabelZh: 'DB22 SktDocs',
    descriptionZh: 'SanskritDocuments.org 佛教赞颂、陀罗尼与真言 ITRANS 精校梵本',
    primaryLanguage: 'sanskrit',
  },
  {
    id: 'db23_sat_iconography_hbg',
    order: 24,
    labelZh: 'DB23 · SAT 图像标注 / 法宝义林 / INBUDS',
    shortLabelZh: 'DB23 SAT法宝义林',
    descriptionZh: '东大 SAT 大正图像部 20,691 坐标标注、Omeka S、法宝义林 TEI 对勘与 INBUDS 书目',
    primaryLanguage: 'multilingual',
  },
  {
    id: 'db24_jp_iiif_manuscripts',
    order: 25,
    labelZh: 'DB24 · 日本国书 / 京大 / 东洋文库 / 龙谷',
    shortLabelZh: 'DB24 日本古写本',
    descriptionZh: '国文学研究资料馆国书 DB、京都大学 RMDA、东洋文库写本甘珠尔与龙谷大谷 IIIF 善本',
    primaryLanguage: 'multilingual',
  },
  {
    id: 'db25_koryo_tripitaka',
    order: 26,
    labelZh: 'DB25 · 高丽大藏经（东国大学 KABC）',
    shortLabelZh: 'DB25 高丽大藏经',
    descriptionZh: '海印寺再雕高丽大藏经 355 部密教陀罗尼木刻原典、夹注音韵与 Lancaster 跨藏对勘',
    primaryLanguage: 'chinese',
  },
  {
    id: 'db26_bdrc_openpecha',
    order: 27,
    labelZh: 'DB26 · BDRC / OpenPecha 丹珠尔与宁玛续',
    shortLabelZh: 'DB26 藏文丹珠尔',
    descriptionZh: '德格版丹珠尔全集（D1109–D3785，含赞颂部与 D1180–D3785 密续部；另附甘珠尔末卷 D1108）、BDRC 书目与宁玛十万续（P000806）',
    primaryLanguage: 'tibetan',
  },
  {
    id: 'db27_otdo_dunhuang',
    order: 28,
    labelZh: 'DB27 · OTDO 敦煌古藏文写卷库',
    shortLabelZh: 'DB27 敦煌古藏文',
    descriptionZh: '东京外国语大学 OTDO 438 件 7–12 世纪敦煌古藏文写本与 265 个 Gallica/IDP IIIF 图卷',
    primaryLanguage: 'tibetan',
  },
  {
    id: 'db28_lotsawa_house',
    order: 29,
    labelZh: 'DB28 · Lotsawa House 藏梵英平行库',
    shortLabelZh: 'DB28 Lotsawa库',
    descriptionZh: 'Lotsawa House 藏文—梵文 IAST—英文三语对照陀罗尼、仪轨与诸尊修法全集',
    primaryLanguage: 'multilingual',
  },
  {
    id: 'db29_turfan_silkroad',
    order: 30,
    labelZh: 'DB29 · 丝路吐鲁番梵文写本残片（SHT）',
    shortLabelZh: 'DB29 吐鲁番残片',
    descriptionZh: '中亚吐鲁番与丝路婆罗谜梵文残片（SuttaCentral sf + GRETIL Turfan + BBAW DTA 探录）',
    primaryLanguage: 'sanskrit',
  },
  {
    id: 'db30_suttacentral_paritta',
    order: 31,
    labelZh: 'DB30 · SuttaCentral 巴利护卫经全集',
    shortLabelZh: 'DB30 巴利护卫经',
    descriptionZh: '南传上座部 28 部权威巴利护卫经（Paritta）巴利圣典、英译与汉译对照全本',
    primaryLanguage: 'pali',
  },
];

export interface LightweightDatabaseHubSummary {
  id: DatabaseGroupId;
  number: number;
  priorityTier: 1 | 2 | 3 | 4 | 5;
  nameZh: string;
  institution: string;
  totalRecordsCount: number;
  mantraOrDharaniCount: number;
  scriptsAvailable: string[];
}

/**
 * Zero-dependency static metadata for all 30 international databases (DB1–DB30),
 * allowing `DatabaseHubExplorer` to render without bundling the 69 MB `unifiedCorpusRegistry`.
 */
export const LIGHTWEIGHT_DATABASE_HUB_SUMMARIES: readonly LightweightDatabaseHubSummary[] = [
  {
    id: 'db1_fangshan',
    number: 1,
    priorityTier: 1,
    nameZh: 'CBETA《房山石經》陀羅尼專集（《釋教最上乘秘密藏陀羅尼集》30卷及遼宋密咒）',
    institution: 'CBETA (Chinese Buddhist Electronic Text Association) / 房山雲居寺石經 (F/F28/F28n1071.xml)',
    totalRecordsCount: 739,
    mantraOrDharaniCount: 739,
    scriptsAvailable: ['Chinese', 'Siddham', 'IAST'],
  },
  {
    id: 'db2_taisho_ext',
    number: 2,
    priorityTier: 1,
    nameZh: 'CBETA《大正藏》悉曇聲明部（T84）、梵漢字書部（T54）與古譯陀羅尼全集（T08–T21）',
    institution: 'CBETA / Kanripo bkkbooks (KR6t0412–0422) / Siddhaṃ Registry (18 Chapters)',
    totalRecordsCount: 1162,
    mantraOrDharaniCount: 540,
    scriptsAvailable: ['Siddham', 'Chinese', 'IAST', 'Devanagari'],
  },
  {
    id: 'db3_dsbc_gretil',
    number: 3,
    priorityTier: 1,
    nameZh: '尼泊爾「數位化梵文佛典總集」全庫（DSBC Dhāraṇī Saṃgraha）與 GRETIL 佛教梵文全集',
    institution: 'University of the West / Nagarjuna Institute (dsbcproject.org) & University of Göttingen (GRETIL-mirror)',
    totalRecordsCount: 238,
    mantraOrDharaniCount: 223,
    scriptsAvailable: ['IAST', 'Devanagari'],
  },
  {
    id: 'db4_84000',
    number: 4,
    priorityTier: 1,
    nameZh: '84000 佛典翻譯工程開源 TEI 語料庫（《事續部》Toh 502–808 與《陀羅尼集部》gzungs ’dus Toh 846–1093）',
    institution: '84000: Translating the Words of the Buddha (github.com/84000/data-tei, data-tm-alignments, data-rdf)',
    totalRecordsCount: 426,
    mantraOrDharaniCount: 2377,
    scriptsAvailable: ['IAST', 'Tibetan-Unicode', 'Tibetan-EWTS', 'English'],
  },
  {
    id: 'db5_buddhanexus',
    number: 5,
    priorityTier: 1,
    nameZh: 'BuddhaNexus 全量梵文分句對齊庫（外庫總目 3,548 卷，本庫實收 27 部核心密續全文）',
    institution: 'BuddhaNexus / DharmaMitra (github.com/BuddhaNexus/segmented-sanskrit & dharmamitra.org)',
    totalRecordsCount: 3548,
    mantraOrDharaniCount: 542,
    scriptsAvailable: ['IAST'],
  },
  {
    id: 'db6_sarit',
    number: 6,
    priorityTier: 1,
    nameZh: 'SARIT 印度學電子文本庫（聖天《行合集燈論》Caryāmelāpakapradīpa 語遠離真言品及22+部梵文原典）',
    institution: 'SARIT: Search and Retrieval of Indic Texts (github.com/sarit/SARIT-corpus)',
    totalRecordsCount: 27,
    mantraOrDharaniCount: 161,
    scriptsAvailable: ['IAST', 'Devanagari'],
  },
  {
    id: 'db7_cudl_hidas',
    number: 7,
    priorityTier: 2,
    nameZh: '剑桥大学《陀罗尼集》(Dhāraṇīsaṃgraha) 贝叶写本校勘库 (CUDL & Gergely Hidas)',
    institution: 'Cambridge University Library (CUDL) & Gergely Hidas (ERC / 84000 / DharmaMitra)',
    totalRecordsCount: 78,
    mantraOrDharaniCount: 17,
    scriptsAvailable: ['IAST', 'Devanagari', 'Siddham', 'English'],
  },
  {
    id: 'db8_polyglotta',
    number: 8,
    priorityTier: 2,
    nameZh: '奥斯陆大学「佛教文献宝库」多语对勘库 (16 卷平行证本 + 166 条翻译名义大集词目)',
    institution: 'University of Oslo (Norwegian Institute of Palaeography and Historical Philology, Ed. Jens Braarvig)',
    totalRecordsCount: 184,
    mantraOrDharaniCount: 184,
    scriptsAvailable: ['IAST', 'Tibetan-EWTS', 'Tibetan-Unicode', 'Chinese', 'English'],
  },
  {
    id: 'db9_rkts',
    number: 9,
    priorityTier: 2,
    nameZh: '维也纳大学甘珠尔与丹珠尔研究资源库 (rKTs 总目 16,179 部；本库实收 561 部陀罗尼与密续原卷)',
    institution: 'University of Vienna (Department of South Asian, Tibetan and Buddhist Studies)',
    totalRecordsCount: 16179,
    mantraOrDharaniCount: 561,
    scriptsAvailable: ['IAST', 'Devanagari', 'Tibetan-EWTS', 'Tibetan-Unicode', 'English'],
  },
  {
    id: 'db10_all_nibs',
    number: 10,
    priorityTier: 3,
    nameZh: '亚洲遗产图书馆 × 尼泊尔龙树学院「陀罗尼保护工程」 (ALL-NIBS & NIBS/DSBC)',
    institution: 'Asian Legacy Library (ALL) & Nagarjuna Institute of Buddhist Studies (NIBS, Kathmandu)',
    totalRecordsCount: 141,
    mantraOrDharaniCount: 51,
    scriptsAvailable: ['IAST', 'Devanagari', 'Tibetan-EWTS', 'English'],
  },
  {
    id: 'db11_idp_dunhuang',
    number: 11,
    priorityTier: 3,
    nameZh: '国际敦煌项目 (IDP Berlin)、法国国家图书馆 (BnF Pelliot Sanskrit / CEToM) 与 CBETA 敦煌写卷 (T85 & ZW)',
    institution: 'Berlin-Brandenburg Academy of Sciences (IDP), University of Vienna (CEToM), BnF & CBETA',
    totalRecordsCount: 85,
    mantraOrDharaniCount: 310,
    scriptsAvailable: ['Brahmi', 'Khotanese', 'IAST', 'Tibetan-EWTS', 'Chinese', 'English'],
  },
  {
    id: 'db12_muktabodha_ochs',
    number: 12,
    priorityTier: 3,
    nameZh: '慕克塔博达数字图书馆 (外库总目 499 部 / 实收 10 部精选)、ERC DHARMA (2 部) 与牛津 OCHS (4 部)',
    institution: 'Muktabodha Indological Research Institute, ERC DHARMA & Oxford Centre for Hindu Studies (OCHS)',
    totalRecordsCount: 505,
    mantraOrDharaniCount: 2052,
    scriptsAvailable: ['IAST', 'Devanagari', 'Siddham', 'SLP1', 'Chinese', 'English'],
  },
  {
    id: 'db13_jp_mikkyo_siddham',
    number: 13,
    priorityTier: 4,
    nameZh: 'DB13 · 日本密教典籍与大正藏全藏悉昙库（含 Category V 全卷补完共 491 条）',
    institution: 'University of Tokyo SAT / Kanripo (bkkbooks KR6t) / CBETA XML-P5',
    totalRecordsCount: 491,
    mantraOrDharaniCount: 453,
    scriptsAvailable: ['Siddham', 'IAST', 'Chinese'],
  },
  {
    id: 'db14_utokyo_skt',
    number: 14,
    priorityTier: 4,
    nameZh: 'DB14 · 东京大学综合图书馆梵文写本库（全馆 525 件普查 / 423 件含梵文真言题跋）',
    institution: 'General Library, The University of Tokyo (Kawaguchi Ekai & Takakusu Junjirō Collections)',
    totalRecordsCount: 525,
    mantraOrDharaniCount: 423,
    scriptsAvailable: ['IAST', 'Devanagari', 'Siddham'],
  },
  {
    id: 'db15_shingon_visiblemantra',
    number: 15,
    priorityTier: 4,
    nameZh: 'DB15 · 日本真言宗悉昙真言与 Visible Mantra 库',
    institution: 'Visible Mantra (visiblemantra.org) / Shingon & Tendai Siddhaṃ Tradition / CBETA Taishō Concordance',
    totalRecordsCount: 62,
    mantraOrDharaniCount: 121,
    scriptsAvailable: ['Siddham', 'IAST', 'Devanagari', 'Chinese'],
  },
  {
    id: 'db16_sanskrit_tantra_ext',
    number: 16,
    priorityTier: 4,
    nameZh: 'DB16 · 国际梵本密续·成就法·陀罗尼扩充库（含 Category V 全库共 1,149 部 / 20,362 句）',
    institution: 'Nepal DSBC / Göttingen GRETIL TEI / DharmaMitra (Yuyama, Hidas, Tanemura, Sugiki)',
    totalRecordsCount: 1149,
    mantraOrDharaniCount: 20362,
    scriptsAvailable: ['IAST', 'Devanagari', 'Siddham'],
  },
  {
    id: 'db17_sadhanamala',
    number: 17,
    priorityTier: 5,
    nameZh: '成就法鬘全 312 种密续真言专集 (Sādhanamālā)',
    institution: 'Gaekwad Oriental Series / DharmaMitra / ALL-NIBS Cross-Ref',
    totalRecordsCount: 312,
    mantraOrDharaniCount: 265,
    scriptsAvailable: ['IAST', 'Devanagari', 'Siddham'],
  },
  {
    id: 'db18_ngmcp',
    number: 18,
    priorityTier: 5,
    nameZh: 'NGMCP 尼泊尔-德国写本编目库（1,046 CC0 详目 + 10,986 汉堡 Solr，共 12,032 笔）',
    institution: 'Universität Hamburg (AAI) & National Archives Kathmandu',
    totalRecordsCount: 12032,
    mantraOrDharaniCount: 838,
    scriptsAvailable: ['IAST', 'Devanagari', 'Siddham'],
  },
  {
    id: 'db19_titus_cetom',
    number: 19,
    priorityTier: 5,
    nameZh: 'TITUS 印欧语中亚佛典库 + CEToM 吐火罗语乙库',
    institution: 'Goethe-Universität Frankfurt (TITUS) & Universität Wien (CEToM)',
    totalRecordsCount: 8594,
    mantraOrDharaniCount: 13,
    scriptsAvailable: ['IAST', 'Brahmi', 'Khotanese', 'Siddham'],
  },
  {
    id: 'db20_sanskrit_lexicons',
    number: 20,
    priorityTier: 5,
    nameZh: 'DCS 梵文语料库 + 科隆辞典群 (BHS/MW) + 汉堡 ITLR 印藏语汇库',
    institution: 'Universität zu Köln (CDSL), Universität Hamburg (ITLR) & Oliver Hellwig (DCS)',
    totalRecordsCount: 32381,
    mantraOrDharaniCount: 13,
    scriptsAvailable: ['IAST', 'Tibetan-Unicode', 'English'],
  },
  {
    id: 'db21_gandhari',
    number: 21,
    priorityTier: 5,
    nameZh: 'Gandhari.org 犍陀罗语早期佛典与佉卢文铭文库',
    institution: 'LMU Munich & University of Washington (Stefan Baums & Andrew Glass)',
    totalRecordsCount: 31,
    mantraOrDharaniCount: 0,
    scriptsAvailable: ['Kharosthi', 'IAST', 'English'],
  },
  {
    id: 'db22_sanskritdocuments',
    number: 22,
    priorityTier: 5,
    nameZh: 'SanskritDocuments.org 佛教赞颂与真言仪轨专区',
    institution: 'SanskritDocuments.org Volunteer Archive',
    totalRecordsCount: 10,
    mantraOrDharaniCount: 10,
    scriptsAvailable: ['IAST', 'Devanagari', 'Siddham'],
  },
  {
    id: 'db23_sat_iconography_hbg',
    number: 23,
    priorityTier: 5,
    nameZh: 'DB23 · SAT 大正图像标注库・法宝义林 TEI 与 INBUDS 索引',
    institution: 'University of Tokyo SAT / Digital Hōbōgirin (EFEO-SAT) / JAIBS INBUDS',
    totalRecordsCount: 25685,
    mantraOrDharaniCount: 1285,
    scriptsAvailable: ['Japanese', 'Chinese', 'Siddham'],
  },
  {
    id: 'db24_jp_iiif_manuscripts',
    number: 24,
    priorityTier: 5,
    nameZh: 'DB24 · 日本古写本与珍稀佛典 IIIF 联合库（国书DB・京大RMDA・东洋文库・龙谷大谷）',
    institution: 'NIJL / Kyoto University Library / Toyo Bunko & NII DSR / Ryukoku University Library',
    totalRecordsCount: 3438,
    mantraOrDharaniCount: 1681,
    scriptsAvailable: ['Japanese', 'Chinese', 'Siddham'],
  },
  {
    id: 'db25_koryo_tripitaka',
    number: 25,
    priorityTier: 5,
    nameZh: 'DB25 · 高丽大藏经再雕本密教与陀罗尼原典库（东国大学 KABC + Lancaster）',
    institution: 'Dongguk University Academy of Buddhist Studies (KABC) / Lewis Lancaster Descriptive Catalogue',
    totalRecordsCount: 355,
    mantraOrDharaniCount: 355,
    scriptsAvailable: ['Chinese', 'Korean'],
  },
  {
    id: 'db26_bdrc_openpecha',
    number: 26,
    priorityTier: 5,
    nameZh: 'BDRC/BUDA 与 OpenPecha/Esukhia 德格丹珠尔 (D1109–D3785 + 甘珠尔 D1108) 及宁玛十万续库',
    institution: 'Buddhist Digital Resource Center (BDRC) · OpenPecha · Esukhia',
    totalRecordsCount: 3230,
    mantraOrDharaniCount: 2734,
    scriptsAvailable: ['Tibetan-Unicode', 'Tibetan-EWTS', 'IAST'],
  },
  {
    id: 'db27_otdo_dunhuang',
    number: 27,
    priorityTier: 5,
    nameZh: 'OTDO 敦煌古藏文写本与 IIIF 数据库',
    institution: 'Research Institute for Languages and Cultures of Asia and Africa (ILCAA), TUFS',
    totalRecordsCount: 438,
    mantraOrDharaniCount: 56,
    scriptsAvailable: ['Tibetan-Unicode', 'Tibetan-EWTS', 'IAST'],
  },
  {
    id: 'db28_lotsawa_house',
    number: 28,
    priorityTier: 5,
    nameZh: 'Lotsawa House 藏英梵仪轨、礼赞与陀罗尼库',
    institution: 'Lotsawa House (CC BY-NC 4.0) · WeBuddhist/LotsawaHouseData Mirror',
    totalRecordsCount: 963,
    mantraOrDharaniCount: 398,
    scriptsAvailable: ['Tibetan-Unicode', 'IAST', 'English', 'Siddham'],
  },
  {
    id: 'db29_turfan_silkroad',
    number: 29,
    priorityTier: 5,
    nameZh: 'DB29 · 絲路吐魯番梵文寫本與中亞殘卷庫（SuttaCentral SF · GRETIL 吐魯番 · BBAW/SWTF）',
    institution: 'SuttaCentral (CC0) · SUB Göttingen GRETIL (Klaus Wille / Turfanforschung) · BBAW / NAWG / TCDH Trier',
    totalRecordsCount: 107,
    mantraOrDharaniCount: 4738,
    scriptsAvailable: ['Brahmi', 'IAST', 'Siddham'],
  },
  {
    id: 'db30_suttacentral_paritta',
    number: 30,
    priorityTier: 5,
    nameZh: 'DB30 · SuttaCentral 巴利三藏《護衛經（Paritta）》二十八部全集',
    institution: 'SuttaCentral (bilara-data CC0 & sc-data · Mahāsaṅgīti Tipiṭaka + Bhikkhu Sujato)',
    totalRecordsCount: 28,
    mantraOrDharaniCount: 623,
    scriptsAvailable: ['Pali', 'IAST', 'English', 'Chinese'],
  },
];

export const DATABASE_CATALOG_MAP: Record<DatabaseGroupId, DatabaseCatalogMeta> =
  DATABASE_CATALOG_LIST.reduce((acc, item) => {
    acc[item.id] = item;
    return acc;
  }, {} as Record<DatabaseGroupId, DatabaseCatalogMeta>);

const VALID_DB_ID_SET = new Set<string>(DATABASE_CATALOG_LIST.map((d) => d.id));
const ENTRY_DB_ID_CACHE = new WeakMap<DharaniEntry, DatabaseGroupId>();

export function normalizeDatabaseGroupId(rawId?: string): DatabaseGroupId | null {
  if (!rawId) return null;
  if (VALID_DB_ID_SET.has(rawId)) return rawId as DatabaseGroupId;
  if (rawId === 'db11_idp_cetom') return 'db11_idp_dunhuang';
  if (rawId === 'db12_ochs_muktabodha') return 'db12_muktabodha_ochs';
  return null;
}

export function isCustomCompiledEntry(entry: DharaniEntry): boolean {
  return (
    entry.categoryId === 'custom' ||
    entry.provenance?.sourceType === 'LOCAL-USER-DRAFT' ||
    entry.id.startsWith('local-draft-') ||
    entry.id.startsWith('custom-')
  );
}

export function resolveEntryDatabaseId(entry: DharaniEntry): DatabaseGroupId {
  const cached = ENTRY_DB_ID_CACHE.get(entry);
  if (cached) return cached;

  let resolved: DatabaseGroupId = 'gretil_canon';
  if (
    entry.id.startsWith('canon-scripture-') ||
    entry.id.startsWith('taisho-live-') ||
    entry.provenance?.sourceType === 'CBETA-XML-P5'
  ) {
    resolved = 'cbeta_canon';
  } else {
    const provDb = normalizeDatabaseGroupId(entry.provenance?.databaseId);
    if (provDb) {
      resolved = provDb;
    } else if (entry.categoryId === 'gretil-canonical' || entry.id.startsWith('gretil-')) {
      resolved = 'gretil_canon';
    } else if (entry.provenance?.cbetaId && !entry.provenance?.gretilFile) {
      resolved = 'cbeta_canon';
    } else {
      resolved = 'gretil_canon';
    }
  }

  ENTRY_DB_ID_CACHE.set(entry, resolved);
  return resolved;
}

export function getDatabaseMeta(dbId: DatabaseGroupId): DatabaseCatalogMeta {
  return DATABASE_CATALOG_MAP[dbId] || DATABASE_CATALOG_MAP.gretil_canon;
}

export function getEntryDatabaseLabel(entry: DharaniEntry, short = false): string {
  if (isCustomCompiledEntry(entry)) {
    return short ? '自定义梵咒' : '自定义梵咒编译器';
  }
  const meta = getDatabaseMeta(resolveEntryDatabaseId(entry));
  return short ? meta.shortLabelZh : meta.labelZh;
}
