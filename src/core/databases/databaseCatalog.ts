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
  | 'curated_core'
  | 'cbeta_canon'
  | 'db1_fangshan'
  | 'db2_taisho_ext'
  | 'db3_dsbc_gretil'
  | 'gretil_canon'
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
  | 'db16_sanskrit_tantra_ext';

export interface DatabaseCatalogMeta {
  id: DatabaseGroupId;
  order: number;
  labelZh: string;
  shortLabelZh: string;
  descriptionZh: string;
  /** Primary script/language characteristic of records inside this database */
  primaryLanguage: 'sanskrit' | 'chinese' | 'tibetan' | 'multilingual';
}

export const DATABASE_CATALOG_LIST: DatabaseCatalogMeta[] = [
  {
    id: 'curated_core',
    order: 0,
    labelZh: '核心校勘梵本库',
    shortLabelZh: '核心梵本',
    descriptionZh: '精选大悲咒、楞严咒、尊胜咒、心经等权威梵汉悉昙全本',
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
    descriptionZh: '房山云居寺石经《释教最上乘秘密藏陀罗尼集》30卷等',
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
    id: 'gretil_canon',
    order: 5,
    labelZh: 'GRETIL 哥廷根梵本库',
    shortLabelZh: 'GRETIL 梵本',
    descriptionZh: '德国哥廷根大学电子印度文献库佛教梵本全集',
    primaryLanguage: 'sanskrit',
  },
  {
    id: 'db4_84000',
    order: 6,
    labelZh: 'DB4 · 84000 藏文大藏经',
    shortLabelZh: 'DB4 84000藏密',
    descriptionZh: '84000 甘珠尔秘密部与陀罗尼集开放 TEI 语料库',
    primaryLanguage: 'multilingual',
  },
  {
    id: 'db5_buddhanexus',
    order: 7,
    labelZh: 'DB5 · BuddhaNexus 分词梵本',
    shortLabelZh: 'DB5 BuddhaNexus',
    descriptionZh: 'BuddhaNexus 分词梵文与跨语平行文献库',
    primaryLanguage: 'sanskrit',
  },
  {
    id: 'db6_sarit',
    order: 8,
    labelZh: 'DB6 · SARIT 印度学密续',
    shortLabelZh: 'DB6 SARIT密续',
    descriptionZh: 'SARIT 印度学 TEI-P5 梵文密续校勘原典',
    primaryLanguage: 'sanskrit',
  },
  {
    id: 'db7_cudl_hidas',
    order: 9,
    labelZh: 'DB7 · 剑桥 CUDL 贝叶经',
    shortLabelZh: 'DB7 剑桥CUDL',
    descriptionZh: '剑桥大学图书馆梵文贝叶经写本与 Hidas 校勘本',
    primaryLanguage: 'sanskrit',
  },
  {
    id: 'db8_polyglotta',
    order: 10,
    labelZh: 'DB8 · 奥斯陆四语对勘',
    shortLabelZh: 'DB8 奥斯陆对勘',
    descriptionZh: '奥斯陆大学 Bibliotheca Polyglotta 梵汉藏英平行对勘',
    primaryLanguage: 'multilingual',
  },
  {
    id: 'db9_rkts',
    order: 11,
    labelZh: 'DB9 · 维也纳 rKTs 德格版',
    shortLabelZh: 'DB9 维也纳rKTs',
    descriptionZh: '维也纳大学德格版甘珠尔《陀罗尼集》电子原卷',
    primaryLanguage: 'tibetan',
  },
  {
    id: 'db10_all_nibs',
    order: 12,
    labelZh: 'DB10 · ALL-NIBS 尼瓦尔写本',
    shortLabelZh: 'DB10 ALL-NIBS',
    descriptionZh: '亚洲文献库尼瓦尔梵本写卷与外交转写库',
    primaryLanguage: 'sanskrit',
  },
  {
    id: 'db11_idp_dunhuang',
    order: 13,
    labelZh: 'DB11 · 敦煌 / IDP 西域写卷',
    shortLabelZh: 'DB11 敦煌西域',
    descriptionZh: '国际敦煌项目 IDP、维也纳 CEToM 婆罗谜残卷与敦煌遗书',
    primaryLanguage: 'multilingual',
  },
  {
    id: 'db12_muktabodha_ochs',
    order: 14,
    labelZh: 'DB12 · 牛津 OCHS / DHARMA',
    shortLabelZh: 'DB12 牛津OCHS',
    descriptionZh: '牛津 OCHS 种子字辞典、DHARMA 金刚顶经与 Muktabodha 密续',
    primaryLanguage: 'sanskrit',
  },
  {
    id: 'db13_jp_mikkyo_siddham',
    order: 15,
    labelZh: 'DB13 · 日本密教与大正全藏悉昙',
    shortLabelZh: 'DB13 日本密教',
    descriptionZh: '东京大学 SAT 图像部 12 卷、Kanripo T75–T84 台密东密仪轨与 T18–T21/X 全藏实刻悉昙',
    primaryLanguage: 'multilingual',
  },
  {
    id: 'db14_utokyo_skt',
    order: 16,
    labelZh: 'DB14 · 东京大学梵文写本库',
    shortLabelZh: 'DB14 东大梵本',
    descriptionZh: '东京大学综合图书馆松涛目录 525 件尼泊尔古梵文写本与 IIIF 高清图录',
    primaryLanguage: 'sanskrit',
  },
  {
    id: 'db15_shingon_visiblemantra',
    order: 17,
    labelZh: 'DB15 · 日本真言宗悉昙与 Visible Mantra',
    shortLabelZh: 'DB15 真言悉昙',
    descriptionZh: '日本东密/台密诸尊真言（十二天/坚牢地天/十三佛/明王）与 Visible Mantra 悉昙梵本',
    primaryLanguage: 'sanskrit',
  },
  {
    id: 'db16_sanskrit_tantra_ext',
    order: 18,
    labelZh: 'DB16 · 国际梵本密续·成就法扩充库',
    shortLabelZh: 'DB16 密续梵本',
    descriptionZh: '尼泊尔 DSBC 密续成就法、GRETIL TEI 补编与 DharmaMitra 日欧学界校勘梵本',
    primaryLanguage: 'sanskrit',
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

export function resolveEntryDatabaseId(entry: DharaniEntry): DatabaseGroupId {
  const cached = ENTRY_DB_ID_CACHE.get(entry);
  if (cached) return cached;

  let resolved: DatabaseGroupId = 'curated_core';
  if (entry.id.startsWith('canon-scripture-')) {
    resolved = 'cbeta_canon';
  } else {
    const provDb = normalizeDatabaseGroupId(entry.provenance?.databaseId);
    if (provDb) {
      resolved = provDb;
    } else if (entry.categoryId === 'gretil-canonical' || entry.id.startsWith('gretil-')) {
      resolved = 'gretil_canon';
    } else {
      resolved = 'curated_core';
    }
  }

  ENTRY_DB_ID_CACHE.set(entry, resolved);
  return resolved;
}

export function getDatabaseMeta(dbId: DatabaseGroupId): DatabaseCatalogMeta {
  return DATABASE_CATALOG_MAP[dbId] || DATABASE_CATALOG_MAP.curated_core;
}

export function getEntryDatabaseLabel(entry: DharaniEntry, short = false): string {
  const meta = getDatabaseMeta(resolveEntryDatabaseId(entry));
  return short ? meta.shortLabelZh : meta.labelZh;
}
