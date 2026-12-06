import type { DharaniEntry } from '../../types/kosaTypes';
import type { CanonCatalogItem } from './canonLibraryTypes';
import { getCanonicalDisplaySuggestions } from '../search/canonicalConcordance';
import { foldCjkVariant } from '../search/cjkFold';

export type CbetaBuleiId =
  | 'mikkyo'
  | 'prajna'
  | 'lotus'
  | 'avatamsaka'
  | 'ratnakuta'
  | 'nirvana'
  | 'mahasamghata'
  | 'sutra-samnipata'
  | 'agama'
  | 'jataka'
  | 'vinaya'
  | 'sutra-sastra'
  | 'abhidharma'
  | 'madhyamaka'
  | 'yogacara'
  | 'sastra-samnipata'
  | 'pureland'
  | 'chan'
  | 'history'
  | 'encyclopedia'
  | 'dunhuang-extra';

export interface CbetaBuleiMeta {
  id: CbetaBuleiId;
  labelTrad: string;
  labelZh: string;
  shortZh: string;
  taishoRangeNote: string;
}

export const CBETA_BULEI_LIST: CbetaBuleiMeta[] = [
  { id: 'mikkyo', labelTrad: '密教部類', labelZh: '密教部类', shortZh: '密教部', taishoRangeNote: 'T18–T21 · 房山密咒 · 梵藏密续' },
  { id: 'prajna', labelTrad: '般若部類', labelZh: '般若部类', shortZh: '般若部', taishoRangeNote: 'T05–T08 · 心经 · 金刚经' },
  { id: 'lotus', labelTrad: '法華部類', labelZh: '法华部类', shortZh: '法华部', taishoRangeNote: 'T09a · 法华三部经' },
  { id: 'avatamsaka', labelTrad: '華嚴部類', labelZh: '华严部类', shortZh: '华严部', taishoRangeNote: 'T09b–T10 · 华严经系' },
  { id: 'ratnakuta', labelTrad: '寶積部類', labelZh: '宝积部类', shortZh: '宝积部', taishoRangeNote: 'T11–T12a · 大宝积经系' },
  { id: 'nirvana', labelTrad: '涅槃部類', labelZh: '涅槃部类', shortZh: '涅槃部', taishoRangeNote: 'T12b · 大般涅槃经系' },
  { id: 'mahasamghata', labelTrad: '大集部類', labelZh: '大集部类', shortZh: '大集部', taishoRangeNote: 'T13 · 大方等大集经系' },
  { id: 'sutra-samnipata', labelTrad: '經集部類', labelZh: '经集部类', shortZh: '经集部', taishoRangeNote: 'T14–T17 · 诸大乘显教经集' },
  { id: 'pureland', labelTrad: '淨土宗部類', labelZh: '净土宗部类', shortZh: '净土部', taishoRangeNote: 'T12 · T47 · T83 · 净土群经与历代注疏' },
  { id: 'agama', labelTrad: '阿含部類', labelZh: '阿含部类', shortZh: '阿含部', taishoRangeNote: 'T01–T02 · 四阿含与南传尼柯耶' },
  { id: 'jataka', labelTrad: '本緣部類', labelZh: '本缘部类', shortZh: '本缘部', taishoRangeNote: 'T03–T04 · 本生与佛传' },
  { id: 'vinaya', labelTrad: '律部類', labelZh: '律部类', shortZh: '律部', taishoRangeNote: 'T22–T24 · 戒本与广律' },
  { id: 'sutra-sastra', labelTrad: '釋經論部類', labelZh: '释经论部类', shortZh: '释经论', taishoRangeNote: 'T25–T26a · 大智度论与经疏' },
  { id: 'abhidharma', labelTrad: '毘曇部類', labelZh: '毗昙部类', shortZh: '毗昙部', taishoRangeNote: 'T26b–T29 · 俱舍与婆沙' },
  { id: 'madhyamaka', labelTrad: '中觀部類', labelZh: '中观部类', shortZh: '中观部', taishoRangeNote: 'T30a · 中论与三论' },
  { id: 'yogacara', labelTrad: '瑜伽部類', labelZh: '瑜伽部类', shortZh: '瑜伽部', taishoRangeNote: 'T30b–T31 · 瑜伽唯识诸论' },
  { id: 'sastra-samnipata', labelTrad: '論集部類', labelZh: '论集部类', shortZh: '论集部', taishoRangeNote: 'T32 · 起信论等诸论' },
  { id: 'chan', labelTrad: '禪宗部類', labelZh: '禅宗部类', shortZh: '禅宗部', taishoRangeNote: 'T47–T48 · T80–T82 · 禅门语录灯史' },
  { id: 'history', labelTrad: '史傳目錄部類', labelZh: '史传与目录部类', shortZh: '史传目录', taishoRangeNote: 'T49–T52 · T55 · 僧传寺志与藏经目录' },
  { id: 'encyclopedia', labelTrad: '事彙部類', labelZh: '事汇部类', shortZh: '事汇·悉昙', taishoRangeNote: 'T53–T54 · T84n2701–2731 悉昙字书与辞书' },
  { id: 'dunhuang-extra', labelTrad: '新編部類', labelZh: '新编与古逸部类', shortZh: '古逸·新编', taishoRangeNote: 'T85 敦煌古逸 · 丝路梵本与外典' },
];

export const CBETA_BULEI_MAP: Record<CbetaBuleiId, CbetaBuleiMeta> = Object.fromEntries(
  CBETA_BULEI_LIST.map((b) => [b.id, b])
) as Record<CbetaBuleiId, CbetaBuleiMeta>;

function inferBuleiByTitle(title: string, col = ''): CbetaBuleiId {
  // Fold Traditional / Simplified / Japanese shinjitai variants once so all regexes match both scripts
  const t = foldCjkVariant(title);
  if (col === 'CC' || col === 'J' || /语录|禅师|宗镜|传灯|公案|拈古|颂古|五灯|碧岩|无门关|坛经|正法眼藏|兴禅护国/.test(t)) {
    if (!/陀罗尼|仪轨|真言/.test(t)) return 'chan';
  }
  if (col === 'GA' || col === 'GB' || col === 'ZS' || /高僧传|寺志|山志|佛祖统纪|开元释教录|出三藏记|众经目录|大唐内典录|阅藏知津/.test(t)) {
    return 'history';
  }
  if (col === 'N') return 'agama';
  if (/悉昙|字记|梵语|翻译名义|一切经音义|法苑珠林|经律异相|种子字|Bīja|Varṇa|Siddham/i.test(t)) {
    return 'encyclopedia';
  }
  if (/般若|金刚般若|金刚经|能断金刚|心经|仁王经|大品经|大慧度|Prajñāpāramitā|Prajnaparamita|Vajracchedikā|Vajracchedika/i.test(t)) {
    return 'prajna';
  }
  if (/法华|莲华经|无量义经|观普贤菩萨行法|摩诃止观|法华玄义|法华文句|天台四教|Saddharmapuṇḍarīka|Saddharmapundarika/i.test(t)) {
    return 'lotus';
  }
  if (/华严|十地经|入法界品|普贤行愿|Gaṇḍavyūha|Gandavyuha|Bhadracarī|Bhadracari|Daśabhūmika|Dasabhumika/i.test(t)) {
    return 'avatamsaka';
  }
  if (/阿弥陀|无量寿|观无量寿|净土|往生论|往生要集|西方合论|选择本愿|教行信证|Sukhāvatī|Sukhavati/i.test(t) && !/陀罗尼|真言|仪轨/.test(t)) {
    return 'pureland';
  }
  if (/宝积|胜鬘|Ratnakūṭa|Ratnakuta/i.test(t)) {
    return 'ratnakuta';
  }
  if (/涅槃|泥洹/.test(t) && !/阿含/.test(t)) {
    return 'nirvana';
  }
  if (/大集经|虚空藏|十轮经/.test(t) && !/陀罗尼|真言|仪轨/.test(t)) {
    return 'mahasamghata';
  }
  if (/戒本|比丘戒|四分律|五分律|十诵律|梵网|菩萨戒|羯磨|行事钞|戒坛/.test(t)) {
    return 'vinaya';
  }
  if (/俱舍|婆沙|阿毗达磨|发智论|识身足|Abhidharma/i.test(t)) {
    return 'abhidharma';
  }
  if (/中论|百论|十二门论|掌珍论|中观|三论玄义|肇论|Madhyamaka/i.test(t)) {
    return 'madhyamaka';
  }
  if (/瑜伽师地|唯识|摄大乘|辨中边|二十唯识|三十唯识|八识规矩|因明|Yogācāra|Yogacara/i.test(t)) {
    return 'yogacara';
  }
  if (/大智度论|十住毗婆沙|金刚般若论|法华经论/.test(t)) {
    return 'sutra-sastra';
  }
  if (/起信论|宝性论|集论|大乘义章|菩提行|入菩萨行|Bodhicaryāvatāra|Bodhicaryavatara/i.test(t)) {
    return 'sastra-samnipata';
  }
  if (/阿含|尼柯耶|大楼炭|起世经|大三摩惹|Āgama|Agama|Nikāya|Nikaya/i.test(t)) {
    return 'agama';
  }
  if (/本生|譬喻|法句|佛本行|佛所行赞|Jātaka|Jataka|Dhammapada/i.test(t)) {
    return 'jataka';
  }
  if (/陀罗尼|真言|神咒|仪轨|曼荼罗|金刚顶|大日经|苏悉地|明王|佛顶|准提|大悲|楞严|尊胜|度母|成就法|密续|Dhāraṇī|Dharani|Mantra|Tantra|Sādhana|Sadhana|gzungs/i.test(t)) {
    return 'mikkyo';
  }
  if (col === 'F') return 'mikkyo';
  if (col === 'ZW' || col === 'B' || col === 'Y' || col === 'TX' || col === 'LC' || col === 'YP') {
    return 'dunhuang-extra';
  }
  return 'sutra-samnipata';
}

export function resolveCanonIdBulei(canonId: string, title = ''): CbetaBuleiId {
  const cleaned = (canonId || '').trim();
  const tm = cleaned.match(/^T(\d{2})n0*(\d+)/i);
  if (tm) {
    const vol = Number(tm[1]);
    const num = Number(tm[2]);
    if (num >= 1 && num <= 151) return 'agama';
    if (num >= 152 && num <= 219) return 'jataka';
    if (num >= 220 && num <= 261) return 'prajna';
    if (num >= 262 && num <= 277) return 'lotus';
    if (num >= 278 && num <= 309) return 'avatamsaka';
    if (num >= 310 && num <= 373) {
      if ((num >= 360 && num <= 370) || num === 373) return 'pureland';
      return 'ratnakuta';
    }
    if (num >= 374 && num <= 396) return 'nirvana';
    if (num >= 397 && num <= 424) return 'mahasamghata';
    if (num >= 425 && num <= 847) return 'sutra-samnipata';
    if (num >= 848 && num <= 1420) return 'mikkyo';
    if (num >= 1421 && num <= 1504) return 'vinaya';
    if (num >= 1505 && num <= 1535) return 'sutra-sastra';
    if (num >= 1536 && num <= 1563) return 'abhidharma';
    if (num >= 1564 && num <= 1578) return 'madhyamaka';
    if (num >= 1579 && num <= 1627) return 'yogacara';
    if (num >= 1628 && num <= 1692) return 'sastra-samnipata';
    // T33–T39: 經疏部 (infer specific sutra lineage from title; fallback to sutra-sastra)
    if (vol >= 33 && vol <= 39) {
      const inferred = inferBuleiByTitle(title, 'T');
      return inferred !== 'sutra-samnipata' ? inferred : 'sutra-sastra';
    }
    // T40: 律疏部 (1804–1815) & 論疏部 (1816–1820)
    if (vol === 40) {
      if (num <= 1815) return 'vinaya';
      const inferred = inferBuleiByTitle(title, 'T');
      return inferred !== 'sutra-samnipata' ? inferred : 'sastra-samnipata';
    }
    // T41–T44 (1821–1851): 論疏部 & 大乘義章
    if (num >= 1821 && num <= 1823) return 'abhidharma';
    if (num >= 1824 && num <= 1827) return 'madhyamaka';
    if (num >= 1828 && num <= 1834) return 'yogacara';
    if (num >= 1835 && num <= 1851) {
      const inferred = inferBuleiByTitle(title, 'T');
      return inferred !== 'sutra-samnipata' ? inferred : 'sastra-samnipata';
    }
    // T45–T46 (1852–1956): 諸宗部
    if (num >= 1852 && num <= 1857) return 'madhyamaka';
    if (num >= 1858 && num <= 1865) {
      const inferred = inferBuleiByTitle(title, 'T');
      return inferred !== 'sutra-samnipata' ? inferred : 'yogacara';
    }
    if (num >= 1866 && num <= 1891) return 'avatamsaka';
    if (num >= 1892 && num <= 1908) return 'vinaya';
    if (num >= 1909 && num <= 1910) return 'sutra-samnipata';
    if (num >= 1911 && num <= 1954) {
      const inferred = inferBuleiByTitle(title, 'T');
      return inferred !== 'sutra-samnipata' ? inferred : 'lotus';
    }
    if (num === 1955 || num === 1956) return 'mikkyo';
    if (vol === 47 || vol === 48) {
      if (num >= 1957 && num <= 1984) return 'pureland';
      return 'chan';
    }
    if (vol >= 49 && vol <= 52) return 'history';
    if (vol === 53 || vol === 54) return 'encyclopedia';
    if (vol === 55) return 'history'; // 目錄部 (出三藏記集 / 開元釋教錄)
    // T56–T61: 續經疏部
    if (vol >= 56 && vol <= 61) {
      const inferred = inferBuleiByTitle(title, 'T');
      return inferred !== 'sutra-samnipata' ? inferred : 'sutra-sastra';
    }
    if (vol === 62) return 'vinaya'; // 續律疏部
    // T63–T70: 續論疏部
    if (vol >= 63 && vol <= 70) {
      if (num <= 2254) return 'abhidharma';
      if (num <= 2260) return 'madhyamaka';
      if (num <= 2270) return 'yogacara';
      const inferred = inferBuleiByTitle(title, 'T');
      return inferred !== 'sutra-samnipata' ? inferred : 'sastra-samnipata';
    }
    // T71–T74: 續諸宗部 (法相 / 律・華嚴 / 天台)
    if (vol === 71) {
      const inferred = inferBuleiByTitle(title, 'T');
      return inferred !== 'sutra-samnipata' ? inferred : 'yogacara';
    }
    if (vol === 72 || vol === 73) {
      const inferred = inferBuleiByTitle(title, 'T');
      return inferred !== 'sutra-samnipata' ? inferred : 'avatamsaka';
    }
    if (vol === 74) {
      const inferred = inferBuleiByTitle(title, 'T');
      return inferred !== 'sutra-samnipata' ? inferred : 'lotus';
    }
    if (vol >= 75 && vol <= 79) return 'mikkyo';
    if (vol >= 80 && vol <= 82) return 'chan'; // 日本禪宗
    if (vol === 83) return 'pureland'; // 日本淨土宗 / 淨土真宗
    if (vol === 84) {
      // T84n2680–2687: 融通念佛 / 往生要集 / 淨土; T84n2688–2700: 日蓮宗; T84n2701–2731: 悉曇部 & 聲明
      if (num >= 2701) return 'encyclopedia';
      if (num >= 2688) return 'lotus';
      return 'pureland';
    }
    if (vol === 85) return 'dunhuang-extra';
    return inferBuleiByTitle(title, 'T');
  }

  const colMatch = cleaned.match(/^([A-Z]{1,2})\d/i);
  const col = colMatch ? colMatch[1].toUpperCase() : '';
  if (cleaned.startsWith('F28n1071') || cleaned.startsWith('F27') || cleaned.startsWith('F28')) {
    return 'mikkyo';
  }
  return inferBuleiByTitle(title, col);
}

export function resolveCanonItemBulei(
  item: Pick<CanonCatalogItem, 'id' | 'collection' | 'vol' | 'title'>
): CbetaBuleiId {
  return resolveCanonIdBulei(item.id, item.title);
}

const ENTRY_BULEI_CACHE = new WeakMap<DharaniEntry, CbetaBuleiId>();

export function resolveEntryBulei(entry: DharaniEntry): CbetaBuleiId {
  const cached = ENTRY_BULEI_CACHE.get(entry);
  if (cached) return cached;

  let res: CbetaBuleiId;
  if (entry.categoryId === 'vedic-tantra-siddhanta') {
    res = 'dunhuang-extra';
  } else if (
    entry.provenance.databaseId === 'db30_suttacentral_paritta' ||
    /^Pali-(?:DN|MN|SN|AN|KP|SNP|JA|DHP|UD|ITI)/i.test(entry.taishoNo || '')
  ) {
    // DB30 SuttaCentral Pāli Paritta: Jātaka (ja35/ja159) -> jataka; all other 26 Nikāya suttas -> agama
    res =
      /^Pali-JA\d+/i.test(entry.taishoNo || '') || /^db30-sc-ja\d+/i.test(entry.id || '')
        ? 'jataka'
        : 'agama';
  } else if (entry.provenance.databaseId === 'db11_idp_dunhuang') {
    res = 'dunhuang-extra';
  } else if (entry.provenance.databaseId === 'db12_muktabodha_ochs' && /bīja|nighaṇṭu|kośa|种子字/i.test(entry.titleZh + ' ' + entry.titleSanskritIast)) {
    res = 'encyclopedia';
  } else if (entry.provenance.databaseId === 'db8_polyglotta' && /心经|心經|Prajñāpāramitā/i.test(entry.titleZh + ' ' + entry.titleSanskritIast)) {
    res = 'prajna';
  } else {
    const cbetaId =
      entry.provenance.cbetaId ||
      (entry.taishoNo.match(/([A-Z]{1,2}\d{2,3}n[0-9A-Za-z]+)/) || ['', ''])[1];
    if (cbetaId) {
      res = resolveCanonIdBulei(cbetaId, entry.titleZh);
    } else {
      const byTitle = inferBuleiByTitle(`${entry.titleZh} ${entry.titleSanskritIast}`);
      res =
        byTitle !== 'sutra-samnipata'
          ? byTitle
          : inferBuleiByTitle(`${entry.titleZh} ${entry.titleSanskritIast} ${entry.sutraSourceZh}`);
    }
  }

  ENTRY_BULEI_CACHE.set(entry, res);
  return res;
}

const SYNONYM_GROUPS: string[][] = [
  ['地天', '地神', '堅牢地神', '堅牢地天', '持地神', '比里底毘', '鉢羅體吠', '畢哩體微', '畢哩體吠', '堅牢', '堅固地神', '地神天', '堅牢地祇', 'Pṛthivī'],
  ['觀音', '观音', '觀世音', '觀自在', '聖觀自在', '大悲咒', '千手千眼', 'Avalokiteśvara', 'Nīlakaṇṭha', '六字大明'],
  ['文殊', '曼殊室利', '文殊師利', '妙吉祥', '五字真言', '八字真言', 'Mañjuśrī', 'Arapacana'],
  ['尊勝', '尊胜', '佛頂尊勝', '尊勝陀羅尼', '淨除一切惡道', 'Uṣṇīṣavijayā', '白傘蓋'],
  ['心經', '心经', '般若心經', '般若波羅蜜多心經', 'Prajñāpāramitāhṛdaya', '揭諦'],
  ['金剛', '金刚', '金剛經', '金剛般若波羅蜜經', '金剛頂', '金剛薩埵', '穢跡金剛', 'Vajracchedikā'],
  ['藥師', '药师', '藥師琉璃光如來', '藥師灌頂真言', '十二神將', 'Bhaiṣajyaguru'],
  ['阿彌陀', '阿弥陀', '彌陀', '無量壽經', '往生咒', '拔一切業障根本得生淨土', 'Amitābha', 'Sukhāvatī'],
  ['準提', '准提', '七俱胝佛母', '準提陀羅尼', 'Cundī', '折隸主隸'],
  ['不動', '不动', '不動明王', '聖無動尊', '慈救真言', '火界咒', 'Acalanātha'],
  ['度母', '多羅', '綠度母', '聖救度佛母', '二十一禮讚', 'Tārā'],
  ['雨寶', '雨宝', '財源天母', '持世菩薩', '大吉祥天女', 'Vasudhārā', 'Mahāśrī'],
  ['楞嚴', '楞严', '首楞嚴', '大白傘蓋', 'Sitātapatrā', 'Śūraṅgama'],
  ['地藏', '地藏菩薩', '滅定業真言', '十輪經', 'Kṣitigarbha'],
  ['孔雀', '大孔雀明王', '佛母大孔雀', '五護陀羅尼', 'Mahāmāyūrī', 'Pañcarakṣā'],
  ['隨求', '随求', '大隨求', '普遍光明清淨熾盛', 'Mahāpratisarā'],
  ['寶篋', '宝箧', '寶篋印陀羅尼', '全身舍利', 'Kāraṇḍamudrā'],
];

export function getRelatedQuerySuggestions(rawQuery: string): string[] {
  const q = rawQuery.trim();
  if (!q) return [];
  const lower = q.toLowerCase();
  const matched = new Set<string>();
  for (const term of getCanonicalDisplaySuggestions(q)) {
    matched.add(term);
  }
  for (const grp of SYNONYM_GROUPS) {
    if (grp.some((term) => term.toLowerCase().includes(lower) || lower.includes(term.toLowerCase()))) {
      for (const term of grp) {
        if (term.toLowerCase() !== lower) matched.add(term);
      }
    }
  }
  return Array.from(matched).slice(0, 12);
}
