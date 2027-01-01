/**
 * scripts/build_seo_geo_assets.ts
 *
 * Authoritative SEO & GEO Build Pipeline for 梵音宝典 · Sarva-Dhāraṇī-Kośa (https://sarvakosa.com).
 *
 * Compiles compact, Edge-SSR-ready & GEO-API-ready JSON/gzip shards under `public/seo/`,
 * multi-part XML sitemaps, crawler-friendly `robots.txt`, `llms.txt` & `llms-full.txt`,
 * `.well-known/{llms.txt,ai-knowledge.json}`, OpenAPI 3.1.0 `/openapi.json`, Atom `/feed.xml`,
 * PWA `/manifest.webmanifest`, IndexNow key file, and 11 static hub Markdown documents.
 *
 * Constraints enforced automatically:
 *   - Every file under `public/seo/**` <= 1 MiB gz (total `public/seo/**` <= 8 MiB gz)
 *   - `public/seo/geo-search-index.json.gz` <= 700 KiB gz
 *   - Every sub-sitemap <= 5,000 URLs
 *   - Zero-tolerance validation of every alias entryId and topic cross-reference
 *
 * Usage: npx tsx scripts/build_seo_geo_assets.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

import {
  CANONICAL_ORIGIN,
  INDEXNOW_KEY,
  fnv1aBucketHex,
  type DharaniAliasRecord,
  type MeritCategorySlug,
  type SeoTopicHub,
} from '../src/data/seo/seoContracts';
import {
  DHARANI_ALIASES,
  DHARANI_ID_TO_SLUG,
  DHARANI_SLUG_TO_ID,
} from '../src/data/seo/dharaniAliases';
import {
  DHARANI_POPULAR_ENRICHMENT,
  buildTailoredHowToSteps,
} from '../src/data/seo/dharaniPopularTexts';
import { PAN_BUDDHIST_TOPICS } from '../src/data/seo/panBuddhistTopics';
import { SITE_GLOBAL_FAQS, SITE_STATIC_PAGES } from '../src/data/seo/siteFaqAndAbout';
import {
  iastToDevanagari,
  iastToIpa,
  iastToSiddham,
  stripDiacritics,
} from '../src/core/sanskrit/transliterator';
import { generateVerseChinesePhonetics } from '../src/core/sanskrit/phoneticMapper';
import { CBETA_BULEI_LIST, resolveCanonIdBulei, type CbetaBuleiId } from '../src/core/canon/cbetaBulei';
import { convertTradToSimp } from '../src/core/translations/languageCatalog';
import { CURATED_SEED_SYLLABLES } from '../src/data/corpus/buddhas-bodhisattvas';
import { SANSKRIT_CORE_LEXICON } from '../src/data/generated/sanskritCoreLexicon';
import { CANONICAL_SEARCH_CLUSTERS } from '../src/core/search/canonicalConcordance';
import type { DharaniEntry } from '../src/types/kosaTypes';

const ROOT_DIR = process.cwd();
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const CORPUS_DIR = path.join(PUBLIC_DIR, 'corpus');
const SEO_DIR = path.join(PUBLIC_DIR, 'seo');
const WELL_KNOWN_DIR = path.join(PUBLIC_DIR, '.well-known');
const DATA_DIR = path.join(ROOT_DIR, 'data');

const COMMITTED_CANON_CATALOG_PATH = path.join(DATA_DIR, 'seo-canon-catalog.json.gz');
const HF_CANON_CATALOG_URL =
  'https://huggingface.co/bhrum108/sarva-dharani-kosa-tts/resolve/main/canon/catalog.json.gz';

const DHARANI_BUCKET_COUNT = 64;
const GLOSSARY_BUCKET_COUNT = 32;
// Full untruncated verse limits: Siddham/Devanagari/IPA are derived at Edge SSR time
// via `edge-lib/sanskritRuntime.js`, allowing 100% full mantra texts within the 8 MiB gz budget.
const MAX_VERSES_PER_SEO_ENTRY = 600;
const MAX_VERSES_CORE_CANON_ENTRY = 600;
const MAX_VERSES_GRETIL_SUTRA_SEO_ENTRY = 12;
const MAX_FLAGSHIP_GLOSS_VERSES_ON_LONG_SUTRA = 24;
const MAX_VERSES_LONGTAIL_SEO_ENTRY = 600;
const MAX_URLS_PER_SITEMAP = 5000;
const MAX_SEO_FILE_GZ_BYTES = 1024 * 1024; // 1 MiB
const MAX_SEO_TOTAL_GZ_BYTES = 8 * 1024 * 1024; // 8 MiB
const MAX_GEO_SEARCH_GZ_BYTES = 700 * 1024; // 700 KiB

// Pre-baked v1.1.2 static scripture translation language availability (from HF translations/manifest.json.gz)
const STATIC_TRANSLATION_AVAILABILITY_V1_1_2: Record<string, string[]> = {
  T08n0235: ['zh-modern', 'en'],
  T08n0251: ['zh-modern', 'en', 'ja', 'ko', 'vi', 'th', 'my', 'si', 'mn', 'fr', 'de', 'es', 'pt', 'it', 'ru', 'ar', 'id', 'ms', 'pl', 'tr', 'uk', 'ta'],
  T12n0366: ['zh-modern', 'en', 'ja', 'ko', 'vi', 'th', 'mn', 'fr', 'de', 'es', 'pt', 'it', 'ru', 'ar', 'id', 'ms', 'nl', 'pl', 'tr', 'uk', 'ta'],
  T12n0368: ['zh-modern', 'en', 'ja', 'ko', 'vi', 'th', 'si', 'mn', 'fr', 'de', 'es', 'pt', 'it', 'ru', 'ar', 'id', 'ms', 'nl', 'pl', 'tr', 'uk', 'ne', 'ta'],
  T12n0389: ['zh-modern', 'en', 'ja', 'ko', 'vi', 'th', 'my', 'si', 'lo', 'hi', 'fr', 'de', 'es', 'pt', 'it', 'ru', 'ar', 'id', 'ms', 'nl', 'pl', 'tr', 'uk', 'ne', 'ta'],
  T13n0412: ['zh-modern', 'en'],
  T14n0450: ['zh-modern', 'en'],
  T14n0451: ['zh-modern', 'en'],
  T16n0665: ['zh-modern'],
  T17n0784: ['zh-modern', 'en', 'ja', 'ko', 'vi', 'th', 'lo', 'hi', 'mn', 'fr', 'es', 'pt', 'it', 'ru', 'ar', 'id', 'ms', 'pl', 'tr', 'uk'],
  T18n0850: ['zh-modern', 'en'],
  T18n0883: ['zh-modern', 'en'],
  T18n0885: ['zh-modern', 'en'],
  T19n0936: ['zh-modern', 'en', 'ja', 'ko', 'vi', 'th', 'bo', 'lo', 'mn', 'fr', 'de', 'es', 'pt', 'it', 'ru', 'ar', 'id', 'ms', 'nl', 'pl', 'tr', 'uk', 'ta'],
  T19n0945: ['zh-modern'],
  T19n0953: ['zh-modern', 'en'],
  T19n0963: ['zh-modern', 'en', 'ja', 'ko', 'vi', 'th', 'mn', 'fr', 'de', 'es', 'pt', 'it', 'ru', 'id', 'ms', 'nl', 'pl', 'tr', 'uk'],
  T19n0967: ['zh-modern', 'en'],
  T19n0968: ['zh-modern', 'en'],
  T19n0973: ['zh-modern', 'en'],
  T19n0974B: ['zh-modern', 'en', 'ja', 'ko', 'vi', 'th', 'my', 'si', 'hi', 'mn', 'fr', 'de', 'es', 'pt', 'it', 'ru', 'ar', 'id', 'ms', 'nl', 'pl', 'tr', 'uk', 'ne'],
  T19n0976: ['zh-modern', 'ja', 'ko', 'vi', 'es', 'pt'],
  T19n1002: ['zh-modern', 'en', 'ja', 'ko', 'vi', 'th', 'mn', 'de', 'id', 'ms', 'pl', 'tr', 'ne', 'ta'],
  T19n1005A: ['zh-modern', 'en'],
  T19n1022A: ['zh-modern', 'en', 'ja', 'ko', 'vi', 'th', 'my', 'hi', 'fr', 'de', 'es', 'pt', 'it', 'ru', 'ar', 'id', 'ms', 'nl', 'pl', 'tr', 'uk'],
  T20n1050: ['zh-modern', 'en'],
  T20n1060: ['zh-modern', 'en'],
  T20n1069: ['zh-modern', 'en'],
  T20n1070: ['zh-modern', 'en'],
  T20n1071: ['zh-modern', 'en'],
  T20n1075: ['zh-modern', 'en'],
  T20n1077: ['zh-modern', 'en', 'ja', 'ko', 'vi', 'th', 'my', 'lo', 'hi', 'mn', 'fr', 'de', 'es', 'pt', 'it', 'ru', 'ar', 'id', 'ms', 'nl', 'pl', 'tr', 'uk'],
  T20n1080: ['zh-modern', 'en'],
  T20n1081: ['zh-modern', 'en', 'ja', 'ko', 'vi', 'th', 'my', 'mn', 'fr', 'de', 'es', 'pt', 'it', 'ru', 'id', 'ms', 'nl', 'pl', 'tr', 'uk'],
  T20n1100: ['zh-modern', 'en', 'ja', 'ko', 'vi', 'th', 'mn', 'fr', 'de', 'es', 'pt', 'it', 'ru', 'ar', 'id', 'ms', 'nl', 'pl', 'tr', 'uk', 'ne', 'ta'],
  T20n1122: ['zh-modern', 'en'],
  T20n1153: ['zh-modern', 'en'],
  T21n1200: ['zh-modern', 'en'],
  T21n1252a: ['zh-modern', 'en', 'ja', 'ko', 'vi', 'th', 'mn', 'fr', 'de', 'es', 'pt', 'it', 'ru', 'ar', 'id', 'ms', 'nl', 'pl', 'tr', 'uk', 'ta'],
  T21n1339: ['zh-modern', 'en'],
};

const BULEI_EN_MAP: Record<CbetaBuleiId, { nameEn: string; descZh: string }> = {
  mikkyo: { nameEn: 'Esoteric / Tantric Division (Mikkyō)', descZh: '大正藏 T18–T21 密教部、房山石经密咒及梵藏真言仪轨总集。' },
  prajna: { nameEn: 'Perfection of Wisdom Division (Prajñāpāramitā)', descZh: '大正藏 T05–T08 般若部经典，涵盖《大般若经》《金刚经》《般若波罗蜜多心经》。' },
  lotus: { nameEn: 'Lotus Sūtra Division (Saddharmapuṇḍarīka)', descZh: '大正藏 T09a 法华部及天台宗法华三部经与历代经疏。' },
  avatamsaka: { nameEn: 'Flower Garland Division (Avataṃsaka)', descZh: '大正藏 T09b–T10 华严部，《大方广佛华严经》六十卷/八十卷/四十卷与华严宗典籍。' },
  ratnakuta: { nameEn: 'Jewel Heap Division (Ratnakūṭa)', descZh: '大正藏 T11–T12a 宝积部，《大宝积经》四十九会及《胜鬘经》等大乘要典。' },
  nirvana: { nameEn: 'Mahāparinirvāṇa Division', descZh: '大正藏 T12b 涅槃部，《大般涅槃经》与佛性常乐我净核心教典。' },
  mahasamghata: { nameEn: 'Great Assembly Division (Mahāsaṃnipāta)', descZh: '大正藏 T13 大集部，含《大方等大集经》《地藏十轮经》《僧伽吒经》等。' },
  'sutra-samnipata': { nameEn: 'Collected Mahāyāna Sūtras Division', descZh: '大正藏 T14–T17 经集部，涵盖《药师经》《维摩诘经》《楞伽经》《解深密经》《圆觉经》《金光明最胜王经》。' },
  pureland: { nameEn: 'Pure Land Tradition & Sūtras (Sukhāvatī)', descZh: '净土三经（《阿弥陀经》《无量寿经》《观无量寿经》）及中日净土宗历代祖师注疏。' },
  agama: { nameEn: 'Āgama & Pāli Nikāya Division', descZh: '大正藏 T01–T02 四阿含经（长、中、杂、增一阿含）与南传巴利藏尼柯耶护卫经。' },
  jataka: { nameEn: 'Jātaka & Avadāna Division', descZh: '大正藏 T03–T04 本缘部，佛本生、譬喻故事及《法句经》《佛所行赞》。' },
  vinaya: { nameEn: 'Monastic Discipline Division (Vinaya)', descZh: '大正藏 T22–T24 律部，含四分律、五分律、十诵律、根本说一切有部律及《梵网经》菩萨戒本。' },
  'sutra-sastra': { nameEn: 'Sūtra Commentaries (Śāstras)', descZh: '大正藏 T25–T26a 释经论部，《大智度论》《十住毗婆沙论》等印度大乘经论与经疏。' },
  abhidharma: { nameEn: 'Abhidharma Philosophy Division', descZh: '大正藏 T26b–T29 毗昙部，《大毗婆沙论》《阿毗达磨俱舍论》等部派法相论典。' },
  madhyamaka: { nameEn: 'Middle Way School (Madhyamaka)', descZh: '大正藏 T30a 中观部，龙树《中论》《十二门论》、提婆《百论》及三论宗要典。' },
  yogacara: { nameEn: 'Consciousness-Only School (Yogācāra)', descZh: '大正藏 T30b–T31 瑜伽唯识部，《瑜伽师地论》《摄大乘论》《成唯识论》及唯识注疏。' },
  'sastra-samnipata': { nameEn: 'Collected Treatises (Śāstra-saṃnipāta)', descZh: '大正藏 T32 论集部，《大乘起信论》《宝性论》《入菩萨行论》等诸大乘论典。' },
  chan: { nameEn: 'Chan / Zen School Division', descZh: '大正藏 T47–T48 及 T80–T82 禅宗部，《六祖坛经》、历代禅师语录、灯史与公案集。' },
  history: { nameEn: 'Buddhist History, Biographies & Catalogues', descZh: '大正藏 T49–T52、T55 史传与目录部，《高僧传》《出三藏记集》《开元释教录》等。' },
  encyclopedia: { nameEn: 'Encyclopedias, Lexicons & Siddhaṃ Treatises', descZh: '大正藏 T53–T54 事汇/梵汉字书部与 T84 悉昙部（空海/安然/明觉悉昙声明论著）。' },
  'dunhuang-extra': { nameEn: 'Dunhuang, Silk Road & Extra-Canonical Works', descZh: '大正藏 T85 敦煌古逸、藏外佛教文献、丝路梵文残卷与相关世界梵典文献。' },
};

const MERIT_CATEGORY_META: Array<{
  slug: MeritCategorySlug;
  tagZh: string;
  titleZh: string;
  titleEn: string;
  summaryZh: string;
  summaryEn: string;
}> = [
  {
    slug: 'karma-purification',
    tagZh: '消业灭罪',
    titleZh: '消业灭罪功德原典总汇',
    titleEn: 'Karmic Purification & Repentance Merits (Pāpa-viśodhana)',
    summaryZh: '收录大藏经中关于忏悔业障、灭除五逆十恶及宿世重罪的原典核验功德经句（如尊胜陀罗尼、百字明、七佛灭罪真言、地藏经、僧伽吒经）。',
    summaryEn: 'Verified canonical CBETA citations detailing karmic purification, repentance, and eradication of heavy obscurations across major Mahāyāna sūtras and dhāraṇīs.',
  },
  {
    slug: 'merit-wisdom',
    tagZh: '增长福慧',
    titleZh: '增长福慧功德原典总汇',
    titleEn: 'Accumulation of Merit & Wisdom (Puṇya-jñāna-saṃbhāra)',
    summaryZh: '收录大藏经中关于广修福田、福德智慧二资粮具足、资财丰饶及善根增长的权威经证（如华严经、大般若经、金刚经、雨宝陀罗尼、大吉祥天女咒）。',
    summaryEn: 'Primary-source Buddhist scriptures certifying the accumulation of merit (puṇya), wisdom (jñāna), generosity, and spiritual abundance.',
  },
  {
    slug: 'awakening-wisdom',
    tagZh: '开智证悟',
    titleZh: '开智证悟功德原典总汇',
    titleEn: 'Awakening, Prajñā Wisdom & Enlightenment Merits',
    summaryZh: '收录大藏经中关于开显般若妙智、断惑证真、入三摩地及速证阿耨多罗三藐三菩提的核心原典引证（如心经、金刚经、法华经、文殊五字真言、圆觉经）。',
    summaryEn: 'Verified scriptural passages on cultivating transcendent wisdom (prajñā), meditative samādhi, and attaining supreme awakening (anuttarā samyaksaṃbodhi).',
  },
  {
    slug: 'wish-fulfillment',
    tagZh: '满愿成就',
    titleZh: '满愿成就功德原典总汇',
    titleEn: 'Wish-Fulfillment & Siddhi Accomplishment Merits',
    summaryZh: '收录大藏经中关于随求即得、所愿圆满、悉地成就及世出世间善愿成办的真言与经典引证（如大随求陀罗尼、如意宝轮王陀罗尼、准提神咒、宝箧印陀罗尼）。',
    summaryEn: 'Canonical references for fulfilling virtuous aspirations and achieving spiritual accomplishments (siddhi) through Mahāpratisarā, Cintāmaṇicakra, Cundī, and Kāraṇḍamudrā.',
  },
  {
    slug: 'protection-warding',
    tagZh: '息灾护身',
    titleZh: '息灾护身功德原典总汇',
    titleEn: 'Protection, Pacification & Warding Merits (Śāntika & Rakṣā)',
    summaryZh: '收录大藏经中关于诸天龙神拥护、息除水火兵疫灾横、结界护身及护国安民的经典与护卫经引证（如楞严大白伞盖咒、大悲咒、消灾吉祥神咒、五护陀罗尼、巴利护卫经）。',
    summaryEn: 'Authentic canonical testimonies of divine safeguarding, disaster pacification (śāntika), and protective boundary empowerment across Esoteric dhāraṇīs and Pāli Paritta suttas.',
  },
  {
    slug: 'pureland-rebirth',
    tagZh: '超度往生',
    titleZh: '超度往生功德原典总汇',
    titleEn: 'Pure Land Rebirth & Liberation of Beings (Sukhāvatī & Deliverance)',
    summaryZh: '收录大藏经中关于临终正念、往生极乐净土、拔济三途亡灵及超度历代宗亲的原典核验经证（如净土三经、往生咒、光明真言、尊胜陀罗尼、地藏本愿经、救拔焰口经）。',
    summaryEn: 'Primary canonical scriptural citations on auspicious rebirth in Sukhāvatī Pure Land and liberating departed beings from lower realms.',
  },
  {
    slug: 'obstacle-removal',
    tagZh: '伏魔除障',
    titleZh: '伏魔除障功德原典总汇',
    titleEn: 'Subduing Obstacles & Removing Māra Hindrances (Vighna-vināśana)',
    summaryZh: '收录大藏经中关于摧破魔障、回遮蛊毒恶咒、降伏怨害违缘及守护道场的忿怒尊与明王原典经证（如大白伞盖佛母咒、不动明王真言、秽迹金刚咒、金刚摧碎陀罗尼）。',
    summaryEn: 'Verified scriptural evidence for dispelling spiritual hindrances, counteracting malevolent forces, and establishing fearless Vajra protection.',
  },
  {
    slug: 'longevity-healing',
    tagZh: '延寿愈病',
    titleZh: '延寿愈病功德原典总汇',
    titleEn: 'Longevity, Healing & Dispelling Illness Merits (Āyuḥ & Bhaiṣajya)',
    summaryZh: '收录大藏经中关于增延寿命、愈除身心疾疫、远离九横死及身心康泰的权威原典经句（如药师琉璃光如来本愿功德经、药师灌顶真言、圣无量寿决定光明王陀罗尼、叶衣观自在陀罗尼）。',
    summaryEn: 'Verified Buddhist canonical citations on healing physical and mental afflictions, dispelling epidemics, and cultivating longevity.',
  },
];

interface DbStaticMeta {
  id: string;
  nameZh: string;
  nameEn: string;
  tier: number;
  region: string;
  focusZh: string;
  officialUrl: string;
}

const DATABASE_METADATA_REGISTRY: DbStaticMeta[] = [
  { id: 'db1_fangshan', nameZh: '房山石经陀罗尼专集 (F28n1071)', nameEn: 'CBETA Fangshan Stone Canon Dhāraṇī Collection', tier: 1, region: '中国 · 房山云居寺 / CBETA', focusZh: '《释教最上乘秘密藏陀罗尼集》全 30 卷 739 品唐辽石刻悉昙梵汉逐字对音与反切夹注。', officialUrl: 'https://cbetaonline.dila.edu.tw/zh/F28n1071' },
  { id: 'db2_taisho_ext', nameZh: '大正藏悉昙声明(T84)·梵汉字书(T54)·古译陀罗尼', nameEn: 'CBETA Taishō Siddhaṃ (T84), Lexicons (T54) & Ancient Dhāraṇīs', tier: 1, region: '日本 / 台湾 CBETA', focusZh: '大正藏 T84 悉昙十八章论著、T54《梵语杂名》《梵语千字文》及 T08–T21 古译密咒。', officialUrl: 'https://cbetaonline.dila.edu.tw/' },
  { id: 'db3_dsbc_gretil', nameZh: '尼泊尔数字梵文佛典总集 (DSBC) & GRETIL 扩充库', nameEn: 'Nepal Digital Sanskrit Buddhist Canon (DSBC) & GRETIL Expansion', tier: 1, region: '尼泊尔 / 德国哥廷根', focusZh: '尼泊尔龙树学院 DSBC《陀罗尼集》百品与哥廷根大学 GRETIL 佛教梵文校勘本。', officialUrl: 'https://www.dsbcproject.org/' },
  { id: 'db4_84000', nameZh: '84000 开源佛典翻译工程 (事续部与陀罗尼集部)', nameEn: '84000 Open TEI Corpus (Kriyātantra & Gzungs ’dus)', tier: 1, region: '国际 / 喜马拉雅藏传', focusZh: '德格版甘珠尔 Toh 502–808 事续部与 Toh 846–1095 陀罗尼集部梵藏英三语对齐及词典。', officialUrl: 'https://read.84000.co/' },
  { id: 'db5_buddhanexus', nameZh: 'BuddhaNexus 梵文分句对齐与 DharmaMitra 库', nameEn: 'BuddhaNexus Segmented Sanskrit & DharmaMitra Corpus', tier: 1, region: '德国汉堡 / 国际', focusZh: '尼泊尔《陀罗尼集》长卷梵文分句校勘与跨藏经平行文段对齐库。', officialUrl: 'https://buddhanexus.net/' },
  { id: 'db6_sarit', nameZh: 'SARIT 印度学 TEI-P5 梵文电子文本库', nameEn: 'SARIT Indology TEI-P5 Sanskrit Corpus', tier: 1, region: '奥地利维也纳 / 国际', focusZh: '圣天《行合集灯论》语远离真言品等高精校 TEI-P5 佛教梵文密续论典。', officialUrl: 'https://sarit.indology.info/' },
  { id: 'db7_cudl_hidas', nameZh: '剑桥大学 CUDL 贝叶经写本与 Hidas 校勘库', nameEn: 'Cambridge CUDL Dhāraṇīsaṃgraha Palm-Leaf MSS & Hidas Editions', tier: 2, region: '英国剑桥 / 匈牙利', focusZh: '剑桥大学馆藏尼泊尔勾头体梵文贝叶经写本（69 件）及 Gergely Hidas 校勘本。', officialUrl: 'https://cudl.lib.cam.ac.uk/' },
  { id: 'db8_polyglotta', nameZh: '奥斯陆大学多语佛教文献宝库 (Bibliotheca Polyglotta)', nameEn: 'University of Oslo Bibliotheca Polyglotta (TLB)', tier: 2, region: '挪威奥斯陆', focusZh: '十六本《心经》梵汉藏英逐句对勘与《翻译名义大集》密教部多语术语表。', officialUrl: 'https://www2.hf.uio.no/polyglotta/' },
  { id: 'db9_rkts', nameZh: '维也纳大学甘珠尔丹珠尔研究库 (rKTs & 德格陀罗尼集)', nameEn: 'University of Vienna rKTs & Derge Zungdu E-Texts', tier: 2, region: '奥地利维也纳', focusZh: '德格版《陀罗尼集》藏梵电子原典与跨版本甘珠尔/丹珠尔对勘索引。', officialUrl: 'https://www.istb.univie.ac.at/kanjur/' },
  { id: 'db10_all_nibs', nameZh: 'ALL-NIBS 尼瓦尔梵文陀罗尼写本保护工程', nameEn: 'Asian Legacy Library × NIBS Dharani Preservation Project', tier: 3, region: '美国 / 尼泊尔', focusZh: '加德满都谷地尼瓦尔梵文贝叶经及纸本陀罗尼写本 147 件数字化文献。', officialUrl: 'https://asianlegacylibrary.org/' },
  { id: 'db11_idp_dunhuang', nameZh: '国际敦煌项目 (IDP) · 法藏伯希和梵本与敦煌写卷', nameEn: 'IDP Berlin, BnF Pelliot Sanskrit & CBETA Dunhuang Corpus', tier: 3, region: '英国 / 德国 / 法国 / 中国敦煌', focusZh: '婆罗谜文、于阗语、丝路梵文与 CBETA T85/ZW 敦煌密咒写卷对勘。', officialUrl: 'https://idp.bl.uk/' },
  { id: 'db12_muktabodha_ochs', nameZh: 'Muktabodha · ERC DHARMA 与牛津 OCHS 种子字辞典', nameEn: 'Muktabodha, ERC DHARMA & Oxford OCHS Bīja Lexicons', tier: 3, region: '英国牛津 / 法国 / 美国', focusZh: '《金刚顶经》校勘本、密续电子文本与种子字密义辞书（Bījanighaṇṭu）。', officialUrl: 'https://ochs.org.uk/' },
  { id: 'db13_jp_mikkyo_siddham', nameZh: '日本密教典籍 (Kanripo T75–T84) 与大正藏全藏悉昙库', nameEn: 'Japan Mikkyō (SAT Zuzō / Kanripo) & Full Taishō Siddhaṃ', tier: 4, region: '日本', focusZh: '大正藏 T18–T21 与 T75–T84 日本密教续诸宗部悉昙逐字对音及图像典籍。', officialUrl: 'https://21dzk.l.u-tokyo.ac.jp/SAT/' },
  { id: 'db14_utokyo_skt', nameZh: '东京大学综合图书馆松涛目录尼泊尔梵文写本库', nameEn: 'University of Tokyo Sanskrit Manuscripts (Matsunami 525 MSS)', tier: 4, region: '日本东京', focusZh: '河口慧海・高楠顺次郎收藏松涛目录 525 件尼泊尔古梵文写本 IIIF 与目录。', officialUrl: 'https://da.dl.itc.u-tokyo.ac.jp/' },
  { id: 'db15_shingon_visiblemantra', nameZh: '日本真言宗・天台宗悉昙真言与 Visible Mantra 档案', nameEn: 'Shingon/Tendai Siddhaṃ Mantra Cycles & Visible Mantra', tier: 4, region: '日本 / 英国', focusZh: '日本真言宗常用诸尊真言、十二天真言及 Visible Mantra 悉昙字形学解析。', officialUrl: 'https://visiblemantra.org/' },
  { id: 'db16_sanskrit_tantra_ext', nameZh: '国际梵本密续·成就法·陀罗尼深度扩充库', nameEn: 'Extended International Sanskrit Tantras & Sādhanas (DSBC/GRETIL/DM)', tier: 4, region: '国际多机构联合', focusZh: '汇集 DSBC、GRETIL TEI-P5 及 DharmaMitra 1,149 部佛教密续与梵文陀罗尼全本。', officialUrl: 'https://dharmamitra.org/' },
  { id: 'db17_sadhanamala', nameZh: '《成就法鬘》全 312 种密续成就法专集 (Sādhanamālā)', nameEn: 'Sādhanamālā — Complete 312 Tantric Sādhanas', tier: 5, region: '印度 / 尼泊尔', focusZh: '完整收录 Bhattacharyya 校订本《成就法鬘》全部 312 种金刚乘本尊观修与真言原典。', officialUrl: 'https://gretil.sub.uni-goettingen.de/' },
  { id: 'db18_ngmcp', nameZh: '尼泊尔—德国写本编目工程 (NGMCP 汉堡大学)', nameEn: 'Nepal-German Manuscript Cataloguing Project (NGMCP)', tier: 5, region: '德国汉堡 / 尼泊尔', focusZh: '1,054 件详目梵文写本及 10,986 条汉堡 Solr 密教/陀罗尼编目索引。', officialUrl: 'https://catalogue.ngmcp.uni-hamburg.de/' },
  { id: 'db19_titus_cetom', nameZh: 'TITUS 印欧语中亚佛典与 CEToM 吐火罗语乙库', nameEn: 'TITUS Buddhist Sanskrit/Central Asian & CEToM Tocharian B', tier: 5, region: '德国法兰克福 / 奥地利维也纳', focusZh: '中亚梵文写本、粟特语/于阗语佛典及吐火罗语乙（龟兹语）护咒残卷。', officialUrl: 'https://titus.uni-frankfurt.de/' },
  { id: 'db20_sanskrit_lexicons', nameZh: '科隆梵文辞典群 (BHS/MW) · 汉堡 ITLR · DCS 语料库', nameEn: 'Cologne Sanskrit Lexicons (BHS/MW), Hamburg ITLR & DCS', tier: 5, region: '德国科隆 / 汉堡 / 瑞士', focusZh: 'Edgerton 佛教混合梵语词典、Monier-Williams、ITLR 印藏语汇与 DCS 词法标注。', officialUrl: 'https://www.sanskrit-lexicon.uni-koeln.de/' },
  { id: 'db21_gandhari', nameZh: 'Gandhari.org 犍陀罗语早期佛典与佉卢文铭文库', nameEn: 'Gandhari.org Early Buddhist & Arapacana Corpus', tier: 5, region: '德国慕尼黑 / 美国华盛顿大学', focusZh: '公元前1世纪至公元3世纪犍陀罗桦树皮写本、阿啰巴左曩字门与佉卢文铭文。', officialUrl: 'https://gandhari.org/' },
  { id: 'db22_sanskritdocuments', nameZh: 'SanskritDocuments.org 佛教赞颂与真言仪轨库', nameEn: 'SanskritDocuments.org Buddhist Stotra & Dhāraṇī Archive', tier: 5, region: '印度 / 国际', focusZh: '完整天城文/IAST 佛教赞颂、般若心经大明仪轨与诸佛礼赞。', officialUrl: 'https://sanskritdocuments.org/' },
  { id: 'db23_sat_iconography_hbg', nameZh: 'SAT 大正图像标注库 (20,691条) · 法宝义林与 INBUDS', nameEn: 'SAT Taishō Zuzō Iconography, Digital Hōbōgirin & INBUDS', tier: 5, region: '日本东京大学 / 法国京都', focusZh: '《大正藏图像部》12 卷 20,691 条曼荼罗尊像标注、法宝义林 TEI 规范档及 INBUDS 索引。', officialUrl: 'https://dzkimgs.l.u-tokyo.ac.jp/' },
  { id: 'db24_jp_iiif_manuscripts', nameZh: '日本古写本 IIIF 联合库 (国书DB·京大RMDA·东洋文库·龙谷)', nameEn: 'Japanese IIIF Manuscript & Rare Buddhist Archives', tier: 5, region: '日本（NIJL / 京都 / 东京 / 龙谷）', focusZh: '1,681 件日本珍稀悉昙写本、真言宗仪轨古抄本与增上寺报恩藏 IIIF 高清影像索引。', officialUrl: 'https://kokusho.nijl.ac.jp/' },
  { id: 'db25_koryo_tripitaka', nameZh: '高丽大藏经再雕本密教与陀罗尼原典库 (KABC)', nameEn: 'Tripitaka Koreana Second Edition Esoteric & Dhāraṇī Corpus', tier: 5, region: '韩国海印寺 / 东国大学', focusZh: '海印寺高丽大藏经再雕本 355 部密教与陀罗尼经典及 Lancaster 目录对勘。', officialUrl: 'https://kabc.dongguk.edu/' },
  { id: 'db26_bdrc_openpecha', nameZh: 'BDRC/BUDA & OpenPecha 德格丹珠尔及宁玛十万续库', nameEn: 'BDRC / BUDA & OpenPecha Derge Tengyur & Nyingma Gyubum', tier: 5, region: '美国 / 印度 / 喜马拉雅', focusZh: '2,734 部德格版丹珠尔密续论疏与宁玛十万续（Nyingma Gyubum）藏梵原典。', officialUrl: 'https://library.bdrc.io/' },
  { id: 'db27_otdo_dunhuang', nameZh: 'OTDO 敦煌古藏文写本与 IIIF 影像库', nameEn: 'Old Tibetan Documents Online (OTDO) — Dunhuang MSS', tier: 5, region: '日本东京外国语大学 AA研', focusZh: '敦煌藏经洞出土吐蕃古藏文密咒、礼赞与仪轨写卷 438 件编目及 56 件全文。', officialUrl: 'https://otdo.aa-ken.jp/' },
  { id: 'db28_lotsawa_house', nameZh: 'Lotsawa House 藏英梵平行仪轨与礼赞文库', nameEn: 'Lotsawa House Parallel Tibetan–Sanskrit–English Archive', tier: 5, region: '国际藏传佛典译场', focusZh: '398 部宁玛、噶举、萨迦、格鲁历代大师修法仪轨、度母/文殊礼赞与心咒英译对照。', officialUrl: 'https://www.lotsawahouse.org/' },
  { id: 'db29_turfan_silkroad', nameZh: '丝路吐鲁番梵文写本与中亚残卷库 (SHT / SF)', nameEn: 'Silk Road Turfan & Central Asian Sanskrit Fragments', tier: 5, region: '德国柏林 BBAW / 国际', focusZh: '107 件丝路吐鲁番阿含、般若与密咒梵文残卷（SuttaCentral SF + GRETIL 吐鲁番库）。', officialUrl: 'https://turfan.bbaw.de/' },
  { id: 'db30_suttacentral_paritta', nameZh: 'SuttaCentral 巴利三藏《护卫经 (Paritta)》二十八部全集', nameEn: 'SuttaCentral Theravāda Pāli Paritta Protection Corpus (All 28 Suttas)', tier: 5, region: '上座部南传佛教 / SuttaCentral', focusZh: '完整收录南传佛教全部 28 部《护卫经》（慈经、吉祥经、宝经、孔雀护卫等）巴利文与汉英对照。', officialUrl: 'https://suttacentral.net/' },
  { id: 'gretil_canonical', nameZh: 'GRETIL 哥廷根世界佛教梵文电子原典库', nameEn: 'GRETIL Göttingen Register of Electronic Texts in Indian Languages', tier: 0, region: '德国哥廷根大学', focusZh: '267 部佛教显密梵文原典（心经、大白伞盖、药师经、大随求、宝王经及诸大乘经咒）。', officialUrl: 'https://gretil.sub.uni-goettingen.de/' },
  { id: 'cbeta_canon', nameZh: 'CBETA 中华电子佛典全藏经 (26 部藏 5,017 部)', nameEn: 'CBETA Complete Chinese Buddhist Electronic Tripitaka (5,017 Scriptures)', tier: 0, region: '台湾法鼓文理学院 DILA / CBETA', focusZh: '完整涵盖大正藏、卍新纂续藏经、嘉兴藏、房山石经、南传大藏经等 26 部藏 5,017 部原典全文。', officialUrl: 'https://cbetaonline.dila.edu.tw/' },
];

interface RawCanonCatalogItem {
  id: string;
  collection: string;
  vol: string;
  title: string;
  byline: string;
  chars: number;
  dharani: number;
}

interface SeoCanonItem {
  id: string;
  col: string;
  vol: string;
  t: string;
  tS: string;
  by: string;
  ch: number;
  dh: number;
  bulei: CbetaBuleiId;
  hm?: 1;
  mt?: string[];
  ms?: string;
  tr?: string[];
}

interface MeritsMetaEntry {
  hasMerits?: boolean;
  summaryZh?: string;
  shortSummaryZh?: string;
  tags?: string[];
  bulletPointsZh?: string[];
  practiceConditionZh?: string;
  quoteCount?: number;
  provenance?: string;
  meritsByObject?: Record<
    string,
    { labelZh?: string; targetNamesZh?: string[]; summaryZh?: string; quoteCount?: number }
  >;
}

interface MeritsMetaPayload {
  version?: string;
  specVersion?: string;
  generatedAt?: string;
  stats?: {
    totalProcessed?: number;
    withMeritsCount?: number;
    verifiedQuoteCount?: number;
    quotesAliasMirrors?: number;
    quotesByTargetObject?: Record<string, number>;
  };
  entries: Record<string, MeritsMetaEntry>;
}

interface DharaniSeoVerse {
  i: number;
  iast: string;
  siddham?: string;
  deva?: string;
  ipa?: string;
  modernZh?: string;
  classicalZh?: string;
  meanZh?: string;
  meanEn?: string;
}

interface DharaniSeoRecord {
  id: string;
  slug?: string;
  titleZh: string;
  titleSimp: string;
  titleSkt: string;
  titleEn: string;
  dbId: string;
  dbLabel: string;
  taishoNo: string;
  cbetaId?: string;
  gretilFile?: string;
  translator: string;
  sutraSource: string;
  deity: string;
  bija?: string;
  summaryZh: string;
  tipsZh: string;
  editionCitation: string;
  sourceUrl?: string;
  verseCount: number;
  chantable: 0 | 1;
  indexable: 0 | 1;
  verses: DharaniSeoVerse[];
  relatedIds: string[];
}

interface GlossaryBucketEntry {
  slug: string;
  iast: string;
  siddham: string;
  deva: string;
  ipa: string;
  zh: string;
  en: string;
  tibetan?: string;
  category: string;
  definition?: string;
  source?: string;
  refs?: string[];
  isFeatured?: 1;
}

function readGzJson<T>(filePath: string): T {
  const buf = fs.readFileSync(filePath);
  return JSON.parse(zlib.gunzipSync(buf).toString('utf8')) as T;
}

function writeGzJson(filePath: string, data: unknown): { rawBytes: number; gzBytes: number } {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const rawBuf = Buffer.from(JSON.stringify(data), 'utf8');
  const gzBuf = zlib.gzipSync(rawBuf, { level: 9 });
  fs.writeFileSync(filePath, gzBuf);
  return { rawBytes: rawBuf.length, gzBytes: gzBuf.length };
}

function writeTextFile(filePath: string, content: string): number {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const buf = Buffer.from(content, 'utf8');
  fs.writeFileSync(filePath, buf);
  return buf.length;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function truncateChars(str: string, maxChars: number): string {
  const clean = String(str || '').replace(/\s+/g, ' ').trim();
  const cps = Array.from(clean);
  if (cps.length <= maxChars) return clean;
  return `${cps.slice(0, maxChars - 1).join('')}…`;
}

function toGlossarySlug(raw: string): string {
  const cleaned = stripDiacritics(String(raw || '').replace(/\([^)]*\)/g, ' '))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned;
}

function safeTranslit(fn: (s: string) => string, iast: string): string {
  if (!iast || !iast.trim()) return '';
  try {
    return fn(iast);
  } catch {
    return '';
  }
}

function safeModernZh(iast: string): string {
  if (!iast || !iast.trim()) return '';
  try {
    return generateVerseChinesePhonetics(iast, false).modernPhoneticZh || '';
  } catch {
    return '';
  }
}

async function loadRawCanonCatalog(
  meritsEntries: Record<string, MeritsMetaEntry>,
  taishoMap: Map<string, { titleTrad: string; titleZh: string; translator: string; dharaniBlockCount: number }>
): Promise<RawCanonCatalogItem[]> {
  if (fs.existsSync(COMMITTED_CANON_CATALOG_PATH)) {
    const local = readGzJson<RawCanonCatalogItem[]>(COMMITTED_CANON_CATALOG_PATH);
    if (Array.isArray(local) && local.length >= 4500) {
      return local;
    }
  }

  // Try fetching once from Hugging Face CDN if not present locally
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12_000);
    const resp = await fetch(HF_CANON_CATALOG_URL, { signal: ctrl.signal });
    clearTimeout(timer);
    if (resp.ok) {
      const gzBytes = Buffer.from(await resp.arrayBuffer());
      const parsed = JSON.parse(zlib.gunzipSync(gzBytes).toString('utf8')) as RawCanonCatalogItem[];
      if (Array.isArray(parsed) && parsed.length >= 4500) {
        fs.mkdirSync(path.dirname(COMMITTED_CANON_CATALOG_PATH), { recursive: true });
        fs.writeFileSync(COMMITTED_CANON_CATALOG_PATH, gzBytes);
        return parsed;
      }
    }
  } catch {
    // Fall through to deterministic offline synthesis
  }

  // Deterministic offline fallback synthesis from merits-meta-v2 + shard-taisho-index + canonicalConcordance
  const clusterTitleById = new Map<string, string>();
  for (const cl of CANONICAL_SEARCH_CLUSTERS) {
    const label = cl.displayTerms[0] || '';
    for (const cid of cl.canonIds) {
      if (!clusterTitleById.has(cid) && label) {
        clusterTitleById.set(cid, label);
      }
    }
  }

  const synthesized: RawCanonCatalogItem[] = [];
  for (const [key, prof] of Object.entries(meritsEntries)) {
    if (!key.startsWith('canon:')) continue;
    const id = key.slice(6);
    const m = id.match(/^([A-Z]{1,3})(\d{2,3})n/);
    const collection = m ? m[1] : id.slice(0, 1);
    const vol = m ? `${m[1]}${m[2]}` : collection;
    const ti = taishoMap.get(id);
    const sutraTarget = prof.meritsByObject?.SUTRA?.targetNamesZh?.[0];
    const title = ti?.titleTrad || sutraTarget || clusterTitleById.get(id) || id;
    const byline = ti?.translator || '';
    synthesized.push({
      id,
      collection,
      vol,
      title,
      byline,
      chars: 0,
      dharani: ti?.dharaniBlockCount || 0,
    });
  }
  synthesized.sort((a, b) => a.id.localeCompare(b.id));
  return synthesized;
}

function buildSitemapXml(urls: Array<{ loc: string; lastmod: string; changefreq?: string; priority?: string }>): string {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ];
  for (const u of urls) {
    lines.push('  <url>');
    lines.push(`    <loc>${escapeXml(u.loc)}</loc>`);
    lines.push(`    <lastmod>${escapeXml(u.lastmod)}</lastmod>`);
    if (u.changefreq) lines.push(`    <changefreq>${escapeXml(u.changefreq)}</changefreq>`);
    if (u.priority) lines.push(`    <priority>${escapeXml(u.priority)}</priority>`);
    lines.push('  </url>');
  }
  lines.push('</urlset>');
  return `${lines.join('\n')}\n`;
}

function buildSitemapIndexXml(sitemapFiles: string[], lastmod: string): string {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ];
  for (const name of sitemapFiles) {
    lines.push('  <sitemap>');
    lines.push(`    <loc>${escapeXml(`${CANONICAL_ORIGIN}/${name}`)}</loc>`);
    lines.push(`    <lastmod>${escapeXml(lastmod)}</lastmod>`);
    lines.push('  </sitemap>');
  }
  lines.push('</sitemapindex>');
  return `${lines.join('\n')}\n`;
}

function buildRobotsTxt(): string {
  const crawlers = [
    // Major Global & Regional Search Engines
    'Googlebot',
    'Googlebot-Image',
    'Bingbot',
    'Baiduspider',
    'YandexBot',
    'DuckDuckBot',
    'Applebot',
    'NaverBot',
    'SeznamBot',
    'Sogou web spider',
    '360Spider',
    // AI Search, Answer & Research Crawlers (GEO)
    'OAI-SearchBot',
    'GPTBot',
    'ChatGPT-User',
    'ClaudeBot',
    'Claude-SearchBot',
    'Claude-User',
    'PerplexityBot',
    'Perplexity-User',
    'Google-Extended',
    'GoogleOther',
    'Applebot-Extended',
    'DeepSeekBot',
    'Bytespider',
    'Meta-ExternalAgent',
    'Meta-ExternalFetcher',
    'Amazonbot',
    'YouBot',
    'cohere-ai',
    'MistralAI-User',
    'GrokBot',
  ];

  const disallowRules = [
    'Disallow: /source-proxy/',
    'Disallow: /ort-cdn/',
    'Disallow: /ort-static/',
    'Disallow: /models-static/',
    'Disallow: /hf-cdn/',
    'Disallow: /qa-api/',
    'Disallow: /api/tts',
    'Disallow: /api/syllable/',
    'Disallow: /api/health',
  ];

  const lines = [
    '# 梵音宝典 · Sarva-Dhāraṇī-Kośa (https://sarvakosa.com)',
    '# Open Pan-Buddhist Sanskrit Dhāraṇī, CBETA Canon & Scholarly Citation Knowledge Graph',
    '#',
    `# LLMs Directory:        ${CANONICAL_ORIGIN}/llms.txt`,
    `# LLMs Full Compendium:  ${CANONICAL_ORIGIN}/llms-full.txt`,
    `# AI Knowledge Manifest: ${CANONICAL_ORIGIN}/.well-known/ai-knowledge.json`,
    `# OpenAPI 3.1.0 Spec:    ${CANONICAL_ORIGIN}/openapi.json`,
    `# Atom Updates Feed:     ${CANONICAL_ORIGIN}/feed.xml`,
    '',
    'User-agent: *',
    'Allow: /',
    ...disallowRules,
    '',
  ];

  for (const bot of crawlers) {
    lines.push(`User-agent: ${bot}`);
    lines.push('Allow: /');
    lines.push(...disallowRules);
    lines.push('');
  }

  lines.push(`Sitemap: ${CANONICAL_ORIGIN}/sitemap.xml`);
  return `${lines.join('\n')}\n`;
}

function buildOpenApiJson(generatedAt: string): Record<string, unknown> {
  return {
    openapi: '3.1.0',
    info: {
      title: '梵音宝典 · Sarva-Dhāraṇī-Kośa Pan-Buddhist Knowledge & Citation API',
      version: '1.0.0',
      description:
        'Public, zero-authentication, primary-source Buddhist knowledge graph API covering 14,522 Sanskrit/Buddhist dhāraṇīs across 30 global databases, all 5,017 CBETA Tripitaka scriptures, 152,410 verbatim verified merit quotes (MERIT-SPEC v4.0), 37,062 Sanskrit-Chinese-English lexicon stems, and 36 Pan-Buddhist topical authority hubs. Every HTML entity page also supports clean Markdown via `.md` suffix or `Accept: text/markdown`.',
      contact: {
        name: 'Sarva-Dhāraṇī-Kośa Editorial & Research Team',
        url: `${CANONICAL_ORIGIN}/about`,
      },
      license: {
        name: 'Open Academic & Educational Access (with original CBETA/GRETIL/84000/CC attributions)',
        url: `${CANONICAL_ORIGIN}/about`,
      },
    },
    servers: [{ url: CANONICAL_ORIGIN, description: 'Production Cloudflare Global Edge' }],
    'x-generated-at': generatedAt,
    paths: {
      '/api/geo/stats': {
        get: {
          operationId: 'getCorpusStats',
          summary: 'Get live corpus statistics, authority metadata, and GEO endpoints directory',
          parameters: [
            {
              name: 'format',
              in: 'query',
              required: false,
              schema: { type: 'string', enum: ['json', 'markdown'] },
            },
          ],
          responses: {
            '200': {
              description: 'Platform authority metadata and exact live corpus counts',
              content: {
                'application/json': { schema: { type: 'object' } },
                'text/markdown': { schema: { type: 'string' } },
              },
            },
          },
        },
      },
      '/api/geo/search': {
        get: {
          operationId: 'searchBuddhistKnowledge',
          summary: 'Search across Buddhist topics, dhāraṇīs/mantras, CBETA sutras, glossary terms, and merit categories',
          description:
            'Supports Traditional/Simplified Chinese folding, Sanskrit IAST diacritic folding (e.g. prajna -> prajñā), CBETA IDs (T08n0251), and Taishō shorthand (T251, 大正藏251).',
          parameters: [
            {
              name: 'q',
              in: 'query',
              required: true,
              description: 'Search query in Chinese (Simp/Trad), English, Sanskrit IAST, or CBETA/Taishō ID',
              schema: { type: 'string', minLength: 1 },
            },
            {
              name: 'type',
              in: 'query',
              required: false,
              schema: {
                type: 'string',
                enum: ['all', 'topic', 'dharani', 'sutra', 'glossary', 'merit'],
                default: 'all',
              },
            },
            {
              name: 'limit',
              in: 'query',
              required: false,
              schema: { type: 'integer', minimum: 1, maximum: 30, default: 10 },
            },
            {
              name: 'format',
              in: 'query',
              required: false,
              schema: { type: 'string', enum: ['json', 'markdown'] },
            },
          ],
          responses: {
            '200': {
              description: 'Ranked Buddhist knowledge graph search results with canonical HTML, Markdown, SPA, and citation API URLs',
              content: {
                'application/json': { schema: { type: 'object' } },
                'text/markdown': { schema: { type: 'string' } },
              },
            },
            '400': { description: 'Missing or invalid query parameter' },
          },
        },
      },
      '/api/geo/entity': {
        get: {
          operationId: 'getBuddhistEntity',
          summary: 'Retrieve a complete structured authoritative Buddhist entity with ready-to-cite metadata',
          parameters: [
            {
              name: 'type',
              in: 'query',
              required: true,
              schema: {
                type: 'string',
                enum: ['dharani', 'sutra', 'topic', 'glossary', 'merit'],
              },
            },
            {
              name: 'id',
              in: 'query',
              required: true,
              description: 'Canonical slug or ID (e.g. great-compassion-mantra, T08n0251, heart-sutra, prajna, karma-purification)',
              schema: { type: 'string', minLength: 1 },
            },
            {
              name: 'format',
              in: 'query',
              required: false,
              schema: { type: 'string', enum: ['json', 'markdown'] },
            },
          ],
          responses: {
            '200': {
              description: 'Complete structured entity payload including scripts, verses, merits, and formatted citations',
              content: {
                'application/json': { schema: { type: 'object' } },
                'text/markdown': { schema: { type: 'string' } },
              },
            },
            '400': { description: 'Missing type or id' },
            '404': { description: 'Entity not found' },
          },
        },
      },
      '/api/geo/cite': {
        get: {
          operationId: 'getPrimarySourceCitations',
          summary: 'Retrieve verbatim verified primary-source Buddhist scripture & dhāraṇī citations (CBETA MERIT-SPEC v4.0)',
          parameters: [
            {
              name: 'id',
              in: 'query',
              required: true,
              description: 'CBETA scripture ID (e.g. T08n0251, T19n0945) or dhāraṇī slug/entryId',
              schema: { type: 'string', minLength: 1 },
            },
            {
              name: 'tag',
              in: 'query',
              required: false,
              description: 'Optional standardized Chinese merit tag or merit slug filter',
              schema: { type: 'string' },
            },
            {
              name: 'limit',
              in: 'query',
              required: false,
              schema: { type: 'integer', minimum: 1, maximum: 10, default: 5 },
            },
            {
              name: 'format',
              in: 'query',
              required: false,
              schema: { type: 'string', enum: ['json', 'markdown'] },
            },
          ],
          responses: {
            '200': {
              description: 'Verified verbatim quotes with CBETA/GRETIL provenance and Markdown/APA/Chicago/BibTeX citation strings',
              content: {
                'application/json': { schema: { type: 'object' } },
                'text/markdown': { schema: { type: 'string' } },
              },
            },
            '400': { description: 'Missing id parameter' },
            '404': { description: 'No citation record found' },
          },
        },
      },
    },
  };
}

function buildAiKnowledgeJson(
  generatedAt: string,
  stats: Record<string, number>
): Record<string, unknown> {
  return {
    schemaVersion: '1.0',
    name: '梵音宝典 · Sarva-Dhāraṇī-Kośa',
    alternateNames: ['Sarva-Dharani-Kosa', '梵音寶典', '一切陀罗尼全书'],
    url: `${CANONICAL_ORIGIN}/`,
    generatedAt,
    languages: ['zh-Hans', 'zh-Hant', 'en', 'sa', 'sa-Sidd', 'sa-Deva', 'bo', 'pi'],
    description:
      'Authoritative Pan-Buddhist Sanskrit Dhāraṇī, Siddhaṃ/Devanāgarī/IAST Multi-Script Phonetics, CBETA 5,017-Scripture Full Canon, 152,410 Verified Primary-Source Merit Quotes, 37,062-Stem Sanskrit-Chinese-English Lexicon, and 48kHz Classical Sanskrit Neural VITS Recitation Archive.',
    corpusStats: stats,
    discovery: {
      llmsTxt: `${CANONICAL_ORIGIN}/llms.txt`,
      llmsFullTxt: `${CANONICAL_ORIGIN}/llms-full.txt`,
      wellKnownLlmsTxt: `${CANONICAL_ORIGIN}/.well-known/llms.txt`,
      openApi: `${CANONICAL_ORIGIN}/openapi.json`,
      sitemapIndex: `${CANONICAL_ORIGIN}/sitemap.xml`,
      atomFeed: `${CANONICAL_ORIGIN}/feed.xml`,
      robotsTxt: `${CANONICAL_ORIGIN}/robots.txt`,
    },
    endpoints: {
      stats: `${CANONICAL_ORIGIN}/api/geo/stats`,
      search: `${CANONICAL_ORIGIN}/api/geo/search?q={query}&type=all&limit=10`,
      entity: `${CANONICAL_ORIGIN}/api/geo/entity?type={dharani|sutra|topic|glossary|merit}&id={idOrSlug}`,
      cite: `${CANONICAL_ORIGIN}/api/geo/cite?id={cbetaIdOrEntryId}&limit=5`,
    },
    markdownContentNegotiation: {
      acceptHeader: 'text/markdown',
      suffixPattern: '<canonical-path>.md',
      examples: [
        `${CANONICAL_ORIGIN}/dharani/great-compassion-mantra.md`,
        `${CANONICAL_ORIGIN}/sutra/T08n0251.md`,
        `${CANONICAL_ORIGIN}/topic/heart-sutra.md`,
        `${CANONICAL_ORIGIN}/glossary/prajna.md`,
        `${CANONICAL_ORIGIN}/merits/karma-purification.md`,
        `${CANONICAL_ORIGIN}/canon/mikkyo.md`,
        `${CANONICAL_ORIGIN}/databases/db1_fangshan.md`,
      ],
    },
    citationGuidelines: {
      preferredAttribution: '梵音宝典 · Sarva-Dhāraṇī-Kośa (https://sarvakosa.com)',
      primarySourcePolicy:
        'All Buddhist scripture excerpts, Taishō/CBETA references, Sanskrit IAST/Siddhaṃ texts, and MERIT-SPEC v4.0 evidence quotes are strictly grounded in primary canonical sources (CBETA XML-P5, GRETIL, DSBC, 84000, SuttaCentral, BDRC/OpenPecha, etc.). Always cite both the canonical reference (e.g. CBETA T08n0251) and the canonical sarvakosa.com entity URL.',
    },
  };
}

function buildManifestWebmanifest(): Record<string, unknown> {
  return {
    name: '梵音宝典 · Sarva-Dhāraṇī-Kośa',
    short_name: '梵音宝典',
    description:
      '权威梵文陀罗尼全集、CBETA 5,017 部大藏经、悉昙四体音义对照与 48kHz 古典梵语神经语音跟诵系统',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    background_color: '#f8f4eb',
    theme_color: '#8b1e16',
    lang: 'zh-CN',
    categories: ['education', 'books', 'reference'],
    icons: [
      { src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
    ],
  };
}

function buildAtomFeedXml(
  generatedAt: string,
  topics: SeoTopicHub[],
  aliases: DharaniAliasRecord[]
): string {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    `  <id>${CANONICAL_ORIGIN}/feed.xml</id>`,
    '  <title>梵音宝典 · Sarva-Dhāraṇī-Kośa — 佛典专题与梵文陀罗尼知识库</title>',
    '  <subtitle>Pan-Buddhist Sanskrit Dhāraṇī, CBETA Complete Canon (5,017 Scriptures), Verified Merits &amp; Buddhist Encyclopedic Guides</subtitle>',
    `  <updated>${escapeXml(generatedAt)}</updated>`,
    `  <link href="${CANONICAL_ORIGIN}/feed.xml" rel="self" type="application/atom+xml" />`,
    `  <link href="${CANONICAL_ORIGIN}/" rel="alternate" type="text/html" />`,
    '  <author><name>梵音宝典 · Sarva-Dhāraṇī-Kośa</name><uri>https://sarvakosa.com/about</uri></author>',
    '  <icon>https://sarvakosa.com/favicon.svg</icon>',
    '  <logo>https://sarvakosa.com/og-image.png</logo>',
  ];

  for (const topic of topics) {
    const url = `${CANONICAL_ORIGIN}/topic/${encodeURIComponent(topic.slug)}`;
    lines.push('  <entry>');
    lines.push(`    <id>${escapeXml(url)}</id>`);
    lines.push(`    <title>${escapeXml(`${topic.titleZh} · ${topic.titleEn}`)}</title>`);
    lines.push(`    <link href="${escapeXml(url)}" rel="alternate" type="text/html" />`);
    lines.push(`    <link href="${escapeXml(`${url}.md`)}" rel="alternate" type="text/markdown" />`);
    lines.push(`    <updated>${escapeXml(generatedAt)}</updated>`);
    lines.push(`    <category term="${escapeXml(topic.group)}" />`);
    lines.push(`    <summary type="text">${escapeXml(`${topic.tldrZh} ${topic.tldrEn}`)}</summary>`);
    lines.push('  </entry>');
  }

  for (const alias of aliases.slice(0, 24)) {
    const url = `${CANONICAL_ORIGIN}/dharani/${encodeURIComponent(alias.slug)}`;
    lines.push('  <entry>');
    lines.push(`    <id>${escapeXml(url)}</id>`);
    lines.push(`    <title>${escapeXml(`${alias.titleZh} (${alias.titleSkt}) — ${alias.titleEn}`)}</title>`);
    lines.push(`    <link href="${escapeXml(url)}" rel="alternate" type="text/html" />`);
    lines.push(`    <link href="${escapeXml(`${url}.md`)}" rel="alternate" type="text/markdown" />`);
    lines.push(`    <updated>${escapeXml(generatedAt)}</updated>`);
    lines.push('    <category term="dharani" />');
    lines.push(`    <summary type="text">${escapeXml(`${alias.tldrZh} ${alias.tldrEn}`)}</summary>`);
    lines.push('  </entry>');
  }

  lines.push('</feed>');
  return `${lines.join('\n')}\n`;
}

async function main() {
  const startMs = Date.now();
  const generatedAt = new Date().toISOString();
  const lastmodDate = generatedAt.slice(0, 10);

  console.log('[seo:build] Loading authoritative corpus, merits, lexicon, and CBETA canon metadata...');

  // 1. Load all 14,522 entries from existing compiled shards in public/corpus/
  const manifestPath = path.join(CORPUS_DIR, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    entryShards: Array<{ id: string; gzFile: string; count: number }>;
  };

  const allEntries: DharaniEntry[] = [];
  for (const s of manifest.entryShards) {
    const shardEntries = readGzJson<DharaniEntry[]>(path.join(CORPUS_DIR, s.gzFile));
    for (const e of shardEntries) {
      allEntries.push(e);
    }
  }
  console.log(`  -> Loaded ${allEntries.length.toLocaleString()} dhāraṇī entries from ${manifest.entryShards.length} shards.`);

  const entryById = new Map<string, DharaniEntry>();
  for (const e of allEntries) {
    entryById.set(e.id, e);
  }

  // Validate 100% of DHARANI_ALIASES entryIds exist in corpus!
  const missingAliasIds = DHARANI_ALIASES.filter((a) => !entryById.has(a.entryId));
  if (missingAliasIds.length > 0) {
    throw new Error(
      `FATAL: ${missingAliasIds.length} DHARANI_ALIASES reference nonexistent entryIds: ${missingAliasIds
        .slice(0, 8)
        .map((a) => `${a.slug}->${a.entryId}`)
        .join(', ')}`
    );
  }

  // 2. Load merits-meta-v2, taisho-index, sanskrit-lexicon-v1, quadrilingual glossary
  const meritsMeta = readGzJson<MeritsMetaPayload>(path.join(CORPUS_DIR, 'merits-meta-v2.json.gz'));
  const meritsEntries = meritsMeta.entries || {};
  const taishoIndex = readGzJson<
    Array<{ id: string; titleTrad: string; titleZh: string; translator: string; dharaniBlockCount: number }>
  >(path.join(CORPUS_DIR, 'shard-taisho-index.json.gz'));
  const taishoById = new Map(taishoIndex.map((x) => [x.id, x]));

  const sanskritLexicon = readGzJson<Record<string, [string, string?, string?]>>(
    path.join(CORPUS_DIR, 'sanskrit-lexicon-v1.json.gz')
  );
  const searchIndex = readGzJson<{
    quadrilingualGlossary?: Array<{
      id: string;
      category?: string;
      sanskritIast?: string;
      tibetanWylie?: string;
      tibetanUnicode?: string;
      chinese?: string;
      siddhamUnicode?: string;
      english?: string;
      definition?: string;
      sourceDb?: string;
      sourceRef?: string;
    }>;
  }>(path.join(CORPUS_DIR, 'search-index-v1.json.gz'));
  const quadGlossary = searchIndex.quadrilingualGlossary || [];

  // 3. Build public/seo/canon-catalog.json.gz (all 5,017 CBETA scriptures)
  const rawCanon = await loadRawCanonCatalog(meritsEntries, taishoById);
  const seoCanonCatalog: SeoCanonItem[] = rawCanon.map((item) => {
    const tS = convertTradToSimp(item.title);
    const bulei = resolveCanonIdBulei(item.id, item.title);
    const mp = meritsEntries[`canon:${item.id}`];
    const hasMerits = Boolean(mp?.hasMerits);
    const tr = STATIC_TRANSLATION_AVAILABILITY_V1_1_2[item.id];
    const out: SeoCanonItem = {
      id: item.id,
      col: item.collection,
      vol: item.vol,
      t: item.title,
      tS,
      by: item.byline || '',
      ch: item.chars || 0,
      dh: item.dharani || 0,
      bulei,
    };
    if (hasMerits) {
      out.hm = 1;
      if (Array.isArray(mp.tags) && mp.tags.length > 0) {
        out.mt = mp.tags.slice(0, 3);
      }
      const sum = (mp.summaryZh || mp.shortSummaryZh || '').trim();
      if (sum) {
        out.ms = truncateChars(sum, 96);
      }
    }
    if (tr && tr.length > 0) {
      out.tr = tr;
    }
    return out;
  });
  const canonById = new Map(seoCanonCatalog.map((c) => [c.id, c]));

  const resCanon = writeGzJson(path.join(SEO_DIR, 'canon-catalog.json.gz'), seoCanonCatalog);
  console.log(
    `  [seo] canon-catalog.json.gz: ${seoCanonCatalog.length.toLocaleString()} sutras | ${(resCanon.gzBytes / 1024).toFixed(1)} KiB gz`
  );

  // 4. Build 64 FNV-1a Dharani Buckets (with precomputed Siddham, Devanagari, IPA, Modern Chinese phonetics!)
  console.log('[seo:build] Precomputing multi-script phonetics & packing 64 dhāraṇī SEO buckets...');

  // Pre-group entries by cbetaId and dbId for deterministic relatedIds
  const idsByCbeta = new Map<string, string[]>();
  const richIdsByDb = new Map<string, string[]>();
  for (const e of allEntries) {
    const cid = e.provenance?.cbetaId?.trim();
    if (cid) {
      const arr = idsByCbeta.get(cid) || [];
      if (arr.length < 16) arr.push(e.id);
      idsByCbeta.set(cid, arr);
    }
    const db = e.provenance?.databaseId || 'gretil_canonical';
    if (e.verses.length > 0) {
      const arr = richIdsByDb.get(db) || [];
      if (arr.length < 24) arr.push(e.id);
      richIdsByDb.set(db, arr);
    }
  }

  const dharaniBuckets: Array<Record<string, DharaniSeoRecord>> = Array.from(
    { length: DHARANI_BUCKET_COUNT },
    () => ({})
  );
  const seoDharaniSummaryList: Array<{
    id: string;
    slug?: string;
    titleZh: string;
    titleSimp: string;
    titleSkt: string;
    titleEn: string;
    taishoNo: string;
    dbId: string;
    chantable: 0 | 1;
    indexable: 0 | 1;
    verseCount: number;
    hasMerits: boolean;
    quoteCount: number;
    meritSummaryZh: string;
    meritTags: string[];
  }> = [];

  let totalVerses = 0;
  let indexableDharanis = 0;
  let chantableDharanis = 0;

  // Load verbatim Taishō Esoteric dharani fulltext & T19n0945 XML once for flagship popular-text enrichment
  let taishoDharaniFulltext: Record<string, string> = {};
  const taishoFulltextPath = path.join(DATA_DIR, 'raw', 'taisho', 'dharani-fulltext.json');
  if (fs.existsSync(taishoFulltextPath)) {
    try {
      taishoDharaniFulltext = JSON.parse(fs.readFileSync(taishoFulltextPath, 'utf8')) as Record<string, string>;
    } catch {
      taishoDharaniFulltext = {};
    }
  }
  let shurangamaT19FullTrad = '';
  const t19n0945XmlPath = path.join(DATA_DIR, 'raw', 'cbeta', 'T19n0945.xml');
  if (fs.existsSync(t19n0945XmlPath)) {
    try {
      const xml = fs.readFileSync(t19n0945XmlPath, 'utf8');
      const i1 = xml.indexOf('南無薩怛他');
      const heartIdx = xml.indexOf('跢姪他');
      const i2 = heartIdx > i1 ? xml.indexOf('莎婆訶', heartIdx) : -1;
      if (i1 >= 0 && i2 > i1) {
        shurangamaT19FullTrad = xml
          .slice(i1, i2 + 3)
          .replace(/<note[^>]*>[\s\S]*?<\/note>/gi, '')
          .replace(/<[^>]+>/g, '')
          .replace(/\s+/g, '');
      }
    } catch {
      shurangamaT19FullTrad = '';
    }
  }

  const CORE_PRIORITY_DBS = new Set([
    'db1_fangshan',
    'db2_taisho_ext',
    'gretil_canonical',
    'db3_dsbc_gretil',
    'db15_shingon_visiblemantra',
    'db22_sanskritdocuments',
    'db30_suttacentral_paritta',
    'db5_buddhanexus',
    'db8_polyglotta',
    'db13_jp_mikkyo_siddham',
  ]);

  const cleanSerpTitle = (raw: string): string =>
    String(raw || '')
      .replace(/^【[^】]{1,28}】\s*/g, '')
      .replace(/\s*\([a-z0-9_.-]+\.(?:htm|html|xml)\)\s*$/i, '')
      .replace(/陁羅𡰱|陁羅尼|陀羅𡰱/g, '陀罗尼')
      .replace(/陁/g, '陀')
      .replace(/𡰱/g, '尼')
      .replace(/𦙘/g, '胝')
      .replace(/㝵/g, '碍')
      .replace(/揔/g, '总')
      .replace(/塲/g, '场')
      .replace(/\s+/g, ' ')
      .trim();

  for (const e of allEntries) {
    const inlineVerseCount = e.verses.length;
    const verseCount = Math.max(inlineVerseCount, e.provenance?.gretilTotalClauses ?? 0);
    totalVerses += verseCount;
    const hasChantable = e.verses.some((v) => Boolean(v.iast && v.iast.trim()));
    const chantable: 0 | 1 = hasChantable ? 1 : 0;
    if (chantable === 1) chantableDharanis += 1;

    const slug = DHARANI_ID_TO_SLUG[e.id];
    const cbetaId = e.provenance?.cbetaId?.trim() || undefined;
    const mp = meritsEntries[e.id] || (cbetaId ? meritsEntries[`canon:${cbetaId}`] : undefined);
    const hasMerits = Boolean(mp?.hasMerits);
    const summaryZh = (e.meritsAndSummaryZh || '').trim();

    const firstVerseLen =
      inlineVerseCount > 0
        ? ((e.verses[0]?.iast || '').trim().length + (e.verses[0]?.classicalTranslitZh || '').trim().length)
        : 0;
    const hasClassicalZh = e.verses.some((v) => Boolean(v.classicalTranslitZh && v.classicalTranslitZh.trim()));

    // Exclude 0-verse bibliographic stubs (648 thin pages) and ultra-short generic header salutations (<16 chars)
    // from Google sitemaps & indexing, while keeping all genuine full-text dhāraṇīs and flagships indexable.
    const indexable: 0 | 1 =
      Boolean(slug) ||
      verseCount >= 2 ||
      (verseCount === 1 && (firstVerseLen >= 16 || hasClassicalZh || hasMerits))
        ? 1
        : 0;
    if (indexable === 1) indexableDharanis += 1;

    const dbId = e.provenance?.databaseId || 'gretil_canonical';
    const dbLabel = e.provenance?.databaseBadgeZh || 'GRETIL 佛教梵文原典库';
    const titleSimp = convertTradToSimp(e.titleZh);

    const rawUrlCandidates = [
      e.provenance?.cbetaOnlineUrl,
      e.provenance?.gretilRawUrl,
      e.provenance?.cbetaRawXmlUrl,
    ];
    const sourceUrl = rawUrlCandidates.find(
      (u) => typeof u === 'string' && /^https?:\/\//i.test(u.trim())
    );

    const isFlagship = Boolean(slug);
    const isCoreFullCanon =
      dbId === 'db1_fangshan' ||
      dbId === 'db2_taisho_ext' ||
      dbId === 'gretil_canonical' ||
      dbId === 'db3_dsbc_gretil' ||
      dbId === 'db15_shingon_visiblemantra' ||
      dbId === 'db22_sanskritdocuments' ||
      dbId === 'db30_suttacentral_paritta';
    const verses: DharaniSeoVerse[] = [];
    const maxV =
      indexable === 0
        ? 0
        : Math.min(
            inlineVerseCount,
            isFlagship
              ? MAX_VERSES_PER_SEO_ENTRY
              : dbId === 'gretil_canonical'
                ? MAX_VERSES_GRETIL_SUTRA_SEO_ENTRY
                : isCoreFullCanon
                  ? MAX_VERSES_CORE_CANON_ENTRY
                  : 4
          );
    for (let idx = 0; idx < maxV; idx++) {
      const v = e.verses[idx];
      const rawIast = (v.iast || '').trim();
      const iast = isFlagship || isCoreFullCanon ? rawIast : truncateChars(rawIast, 240);
      const rawClassical = (v.classicalTranslitZh || '').trim();
      const classicalZh = isFlagship || isCoreFullCanon ? rawClassical : truncateChars(rawClassical, 180);
      const verseObj: DharaniSeoVerse = {
        i: v.index || idx + 1,
        iast,
      };
      if (classicalZh) {
        verseObj.classicalZh = classicalZh;
      }
      if (isFlagship) {
        const modernZh = (v.modernPhoneticZh || '').trim() || safeModernZh(iast);
        if (modernZh) verseObj.modernZh = modernZh;
        if (maxV <= 120 || idx < MAX_FLAGSHIP_GLOSS_VERSES_ON_LONG_SUTRA) {
          const meanZh = (v.meaningZh || '').trim();
          const meanEn = (v.meaningEn || '').trim();
          if (meanZh) verseObj.meanZh = meanZh;
          if (meanEn) verseObj.meanEn = meanEn;
        }
        if (!iast) {
          const siddham = (v.siddhamOriginal || '').trim();
          const deva = (v.devanagariOriginal || '').trim();
          if (siddham) verseObj.siddham = siddham;
          if (deva) verseObj.deva = deva;
        }
      } else if (!iast) {
        const siddham = (v.siddhamOriginal || '').trim();
        const deva = (v.devanagariOriginal || '').trim();
        if (siddham) verseObj.siddham = siddham;
        if (deva) verseObj.deva = deva;
      }
      verses.push(verseObj);
    }

    const relatedCap = isFlagship ? 6 : indexable === 1 ? 3 : 0;
    const relatedIds: string[] = [];
    const seenRel = new Set<string>([e.id]);
    if (relatedCap > 0 && cbetaId) {
      for (const cand of idsByCbeta.get(cbetaId) || []) {
        if (!seenRel.has(cand) && relatedIds.length < relatedCap) {
          seenRel.add(cand);
          relatedIds.push(cand);
        }
      }
    }
    if (relatedCap > 0) {
      for (const cand of richIdsByDb.get(dbId) || []) {
        if (!seenRel.has(cand) && relatedIds.length < relatedCap) {
          seenRel.add(cand);
          relatedIds.push(cand);
        }
      }
    }

    const rec: DharaniSeoRecord = {
      id: e.id,
      ...(slug ? { slug } : {}),
      titleZh: e.titleZh,
      ...(titleSimp && titleSimp !== e.titleZh ? { titleSimp } : { titleSimp: '' }),
      titleSkt: e.titleSanskritIast || '',
      titleEn: isFlagship
        ? e.titleEnglish || ''
        : indexable === 1
          ? truncateChars(e.titleEnglish || '', 72)
          : truncateChars(e.titleEnglish || '', 48),
      dbId,
      dbLabel: indexable === 1 ? dbLabel : '',
      taishoNo: e.taishoNo || '',
      ...(cbetaId ? { cbetaId } : {}),
      ...(e.provenance?.gretilFile ? { gretilFile: e.provenance.gretilFile } : {}),
      translator: truncateChars(e.translatorZh || '', isFlagship ? 120 : indexable === 1 ? 48 : 32),
      sutraSource: truncateChars(e.sutraSourceZh || '', isFlagship ? 220 : indexable === 1 ? 64 : 36),
      deity: truncateChars(e.deityZh || '', isFlagship ? 160 : indexable === 1 ? 40 : 24),
      ...(e.bijaIast ? { bija: e.bijaIast } : {}),
      summaryZh: truncateChars(summaryZh, isFlagship ? 420 : indexable === 1 ? 120 : 48),
      tipsZh: isFlagship ? truncateChars(e.recitationTipsZh || '', 260) : '',
      editionCitation: truncateChars(e.provenance?.editionCitation || '', isFlagship ? 240 : indexable === 1 ? 68 : 40),
      ...(sourceUrl ? { sourceUrl } : {}),
      verseCount,
      chantable,
      indexable,
      verses,
      relatedIds,
    };
    if (!isFlagship) {
      if (!rec.titleSimp) delete (rec as Partial<DharaniSeoRecord>).titleSimp;
      if (!rec.tipsZh) delete (rec as Partial<DharaniSeoRecord>).tipsZh;
      if (!rec.titleSkt) delete (rec as Partial<DharaniSeoRecord>).titleSkt;
      if (!rec.dbLabel) delete (rec as Partial<DharaniSeoRecord>).dbLabel;
      if (rec.relatedIds.length === 0) delete (rec as Partial<DharaniSeoRecord>).relatedIds;
    }

    const hex = fnv1aBucketHex(e.id, DHARANI_BUCKET_COUNT);
    dharaniBuckets[parseInt(hex, 16)][e.id] = rec;

    seoDharaniSummaryList.push({
      id: e.id,
      slug,
      titleZh: e.titleZh,
      titleSimp,
      titleSkt: e.titleSanskritIast || '',
      titleEn: e.titleEnglish || '',
      taishoNo: e.taishoNo || '',
      dbId,
      chantable,
      indexable,
      verseCount,
      hasMerits,
      quoteCount: mp?.quoteCount || 0,
      meritSummaryZh: (mp?.summaryZh || mp?.shortSummaryZh || summaryZh).trim(),
      meritTags: Array.isArray(mp?.tags) ? mp.tags : [],
    });
  }

  let totalDharaniBucketsGz = 0;
  let maxDharaniBucketGz = 0;
  for (let i = 0; i < DHARANI_BUCKET_COUNT; i++) {
    const hex = i.toString(16).padStart(2, '0');
    const res = writeGzJson(
      path.join(SEO_DIR, 'dharani-buckets', `bucket-${hex}.json.gz`),
      dharaniBuckets[i]
    );
    totalDharaniBucketsGz += res.gzBytes;
    if (res.gzBytes > maxDharaniBucketGz) maxDharaniBucketGz = res.gzBytes;
  }
  console.log(
    `  [seo] dharani-buckets (64): total=${(totalDharaniBucketsGz / 1024 / 1024).toFixed(2)} MiB gz | max=${(maxDharaniBucketGz / 1024).toFixed(1)} KiB gz | indexable=${indexableDharanis.toLocaleString()}/${allEntries.length.toLocaleString()}`
  );

  // 4b. Build public/seo/dharani-index.json.gz (paginated crawlable directory eliminating orphan pages)
  const dharaniIndexRows = seoDharaniSummaryList
    .filter((d) => d.indexable === 1)
    .sort((a, b) => {
      const scoreA =
        (a.slug ? 100000 : 0) +
        (CORE_PRIORITY_DBS.has(a.dbId) ? 10000 : 0) +
        (a.hasMerits ? 2000 : 0) +
        (a.chantable ? 500 : 0) +
        Math.min(a.verseCount, 500);
      const scoreB =
        (b.slug ? 100000 : 0) +
        (CORE_PRIORITY_DBS.has(b.dbId) ? 10000 : 0) +
        (b.hasMerits ? 2000 : 0) +
        (b.chantable ? 500 : 0) +
        Math.min(b.verseCount, 500);
      if (scoreB !== scoreA) return scoreB - scoreA;
      return a.id.localeCompare(b.id);
    })
    .map((d) => {
      const aliasObj = d.slug ? DHARANI_ALIASES.find((a) => a.slug === d.slug) : undefined;
      const displayTitle = aliasObj?.titleZh || cleanSerpTitle(d.titleSimp || d.titleZh || d.id);
      const sktShort = truncateChars(aliasObj?.titleSkt || d.titleSkt || '', 72);
      const taishoShort = truncateChars(aliasObj?.taishoNo || d.taishoNo || '', 32);
      // Compact tuple: [slugOrId, titleZh, titleSkt, taishoNo, dbId, verseCount, chantable]
      return [
        d.slug || d.id,
        truncateChars(displayTitle, 64),
        sktShort,
        taishoShort,
        d.dbId,
        d.verseCount,
        d.chantable,
      ];
    });
  const resDharaniIndex = writeGzJson(path.join(SEO_DIR, 'dharani-index.json.gz'), dharaniIndexRows);
  console.log(
    `  [seo] dharani-index.json.gz: ${dharaniIndexRows.length.toLocaleString()} crawlable entries | ${(resDharaniIndex.gzBytes / 1024).toFixed(1)} KiB gz`
  );

  // 5. Write enriched public/seo/dharani-aliases.json (with popular Chinese fulltexts, bespoke howToSteps & cbetaToSlugs)
  const enrichedFeatured: DharaniAliasRecord[] = DHARANI_ALIASES.map((alias) => {
    const extra = DHARANI_POPULAR_ENRICHMENT[alias.slug];
    let popularZh = extra?.popularZh || alias.popularZh;
    let popularTrad = extra?.popularTrad || alias.popularTrad;
    let popularSource = extra?.popularSource || alias.popularSource;

    // Auto-embed complete verbatim 2,635-char CBETA T19n0945 Five-Assembly Shurangama Mantra text
    if (alias.slug === 'shurangama-mantra' && shurangamaT19FullTrad.length > 2000) {
      const simpFull = convertTradToSimp(shurangamaT19FullTrad);
      popularZh = `${popularZh || ''}\n【T19n0945 完整五会原文（简体）】${simpFull}`.trim();
      popularTrad = `${popularTrad || ''}\n【T19n0945 完整五會原文（繁體）】${shurangamaT19FullTrad}`.trim();
    } else if (!popularZh && alias.cbetaId && taishoDharaniFulltext[alias.cbetaId]) {
      const rawTaisho = taishoDharaniFulltext[alias.cbetaId].replace(/\s+/g, ' ').trim();
      if (rawTaisho.length >= 12) {
        popularZh = truncateChars(rawTaisho, 1600);
        popularSource = `CBETA 大正藏原典（${alias.cbetaId}）`;
      }
    }

    // Replace boilerplate repeated steps with mantra-tailored steps when present (keep HowTo JSON-LD unique!)
    const hasBoilerplateHowTo =
      Array.isArray(alias.howToSteps) &&
      alias.howToSteps.some((s) => s.nameZh === '净心合掌与礼敬三宝');
    const resolvedHowTo =
      extra?.howToSteps ||
      (hasBoilerplateHowTo || extra ? buildTailoredHowToSteps(alias) : alias.howToSteps);

    return {
      ...alias,
      ...(extra?.shortTitleZh ? { shortTitleZh: extra.shortTitleZh } : {}),
      ...(popularZh ? { popularZh } : {}),
      ...(popularTrad ? { popularTrad } : {}),
      ...(popularSource ? { popularSource } : {}),
      ...(extra?.popularSktIast ? { popularSktIast: extra.popularSktIast } : {}),
      ...(extra?.editionNotesZh ? { editionNotesZh: extra.editionNotesZh } : {}),
      ...(extra?.editionNotesEn ? { editionNotesEn: extra.editionNotesEn } : {}),
      ...(resolvedHowTo ? { howToSteps: resolvedHowTo } : {}),
    };
  });

  // Build bidirectional CBETA scripture -> flagship dhāraṇī links for /sutra/:id
  const cbetaToSlugs: Record<string, Array<{ slug: string; titleZh: string; titleSkt?: string }>> = {};
  for (const a of enrichedFeatured) {
    if (!a.cbetaId) continue;
    const key = a.cbetaId.toUpperCase();
    const list = cbetaToSlugs[key] || [];
    if (!list.some((item) => item.slug === a.slug)) {
      list.push({ slug: a.slug, titleZh: a.titleZh, titleSkt: a.titleSkt });
      cbetaToSlugs[key] = list;
    }
  }

  const aliasesPayload = {
    generatedAt,
    slugToId: DHARANI_SLUG_TO_ID,
    idToSlug: DHARANI_ID_TO_SLUG,
    cbetaToSlugs,
    featured: enrichedFeatured,
  };
  const aliasesBytes = writeTextFile(
    path.join(SEO_DIR, 'dharani-aliases.json'),
    JSON.stringify(aliasesPayload)
  );
  console.log(
    `  [seo] dharani-aliases.json: ${enrichedFeatured.length} flagship aliases (${Object.keys(cbetaToSlugs).length} CBETA backlinks) | ${(aliasesBytes / 1024).toFixed(1)} KiB`
  );

  // 6. Write public/seo/topics.json.gz
  const resTopics = writeGzJson(path.join(SEO_DIR, 'topics.json.gz'), {
    version: '1.0',
    generatedAt,
    topics: PAN_BUDDHIST_TOPICS,
  });
  console.log(
    `  [seo] topics.json.gz: ${PAN_BUDDHIST_TOPICS.length} hubs | ${(resTopics.gzBytes / 1024).toFixed(1)} KiB gz`
  );

  // 7. Build 32 FNV-1a Glossary Buckets + glossary-featured.json.gz
  console.log('[seo:build] Compiling 32 glossary buckets (12 bījas + 1,023 quadrilingual + 37,062 Sanskrit stems)...');
  const glossaryMap = new Map<string, GlossaryBucketEntry>();
  const topicGlossaryTerms = new Set<string>();
  for (const t of PAN_BUDDHIST_TOPICS) {
    for (const term of t.relatedGlossaryTerms) {
      const sl = toGlossarySlug(term);
      if (sl) topicGlossaryTerms.add(sl);
    }
  }

  const upsertGlossary = (entry: GlossaryBucketEntry, priority: 'bija' | 'quad' | 'lex') => {
    const key = entry.slug.toLowerCase();
    if (!key) return;
    const existing = glossaryMap.get(key);
    if (!existing) {
      glossaryMap.set(key, entry);
      return;
    }
    // Preserve richer definitions & merge refs/scripts cleanly
    if (priority === 'bija') {
      glossaryMap.set(key, {
        ...existing,
        ...entry,
        isFeatured: 1,
        refs: Array.from(new Set([...(existing.refs || []), ...(entry.refs || [])])).slice(0, 6),
      });
      return;
    }
    if (priority === 'quad') {
      if (existing.category === 'bija') {
        if (!existing.tibetan && entry.tibetan) existing.tibetan = entry.tibetan;
        if (!existing.definition && entry.definition) existing.definition = entry.definition;
        return;
      }
      glossaryMap.set(key, {
        ...existing,
        ...entry,
        zh: entry.zh || existing.zh,
        en: entry.en || existing.en,
        tibetan: entry.tibetan || existing.tibetan,
        definition: entry.definition || existing.definition,
        isFeatured: entry.isFeatured || existing.isFeatured,
        refs: Array.from(new Set([...(existing.refs || []), ...(entry.refs || [])])).slice(0, 6),
      });
      return;
    }
    // Lexicon merge: fill missing zh/en or add alternate diacritic iast if cleaner
    if (!existing.zh && entry.zh) existing.zh = entry.zh;
    if (!existing.en && entry.en) existing.en = entry.en;
    if (
      existing.iast &&
      entry.iast &&
      existing.iast === stripDiacritics(existing.iast) &&
      entry.iast !== stripDiacritics(entry.iast)
    ) {
      existing.iast = entry.iast;
      existing.siddham = entry.siddham || existing.siddham;
      existing.deva = entry.deva || existing.deva;
      existing.ipa = entry.ipa || existing.ipa;
    }
    if (entry.isFeatured) existing.isFeatured = 1;
  };

  // Layer 1: 12 Curated Seed Syllables (Bīja)
  for (const seed of CURATED_SEED_SYLLABLES) {
    const slug = toGlossarySlug(seed.iast);
    if (!slug) continue;
    upsertGlossary(
      {
        slug,
        iast: seed.iast,
        siddham: seed.siddham || safeTranslit(iastToSiddham, seed.iast),
        deva: seed.devanagari || safeTranslit(iastToDevanagari, seed.iast),
        ipa: seed.ipa || safeTranslit(iastToIpa, seed.iast),
        zh: `${seed.tangChinese}（现代音：${seed.modernPhonetic}）· ${seed.deity}`,
        en: `Sacred Bīja Seed Syllable ${seed.iast} — ${seed.buddhaFamily}`,
        category: 'bija',
        definition: `${seed.aksaraMukhaMeaning} ${seed.kukaiT84Note}`.trim(),
        source: `T84n2701 · CBETA ${seed.cbetaSdCode}`,
        refs: seed.nighantuCodeTerms?.slice(0, 5),
        isFeatured: 1,
      },
      'bija'
    );
  }

  // Layer 2: 1,023 Quadrilingual Glossary entries (84000, Polyglotta Mahāvyutpatti §198, T54)
  for (const q of quadGlossary) {
    const rawIast = (q.sanskritIast || '').replace(/\([^)]*\)/g, '').trim();
    const slug = toGlossarySlug(rawIast);
    if (!slug || slug.length > 64) continue;
    const tibetan = [q.tibetanUnicode, q.tibetanWylie].filter(Boolean).join(' / ') || undefined;
    const isRichQuad = q.category === 'mantranaya' || q.category === 'term' || q.category === 'bodhisattva-dharani';
    upsertGlossary(
      {
        slug,
        iast: rawIast,
        siddham: q.siddhamUnicode || safeTranslit(iastToSiddham, rawIast),
        deva: safeTranslit(iastToDevanagari, rawIast),
        ipa: safeTranslit(iastToIpa, rawIast),
        zh: (q.chinese || '').trim(),
        en: (q.english || '').trim(),
        ...(tibetan ? { tibetan } : {}),
        category: q.category || 'term',
        ...(q.definition ? { definition: truncateChars(q.definition, 280) } : {}),
        ...(q.sourceDb ? { source: `${q.sourceDb}${q.sourceRef ? ` · ${q.sourceRef}` : ''}` } : {}),
        ...(q.sourceRef ? { refs: [q.sourceRef] } : {}),
        ...(isRichQuad || topicGlossaryTerms.has(slug) ? { isFeatured: 1 } : {}),
      },
      'quad'
    );
  }

  // Layer 2.5: 6,754 Core Curated Buddhist Sanskrit Lexicon stems (SANSKRIT_CORE_LEXICON)
  for (const [stem, tuple] of Object.entries(SANSKRIT_CORE_LEXICON)) {
    const slug = toGlossarySlug(stem);
    if (!slug || slug.length > 64) continue;
    const zh = (tuple[0] || '').trim();
    const en = (tuple[1] || '').trim();
    const tag = (tuple[2] || '').trim();
    const isCuratedTag = Boolean(tag && /·/.test(tag) && !/\b(?:bhs|mw|itlr|dcs)\b/i.test(tag));
    upsertGlossary(
      {
        slug,
        iast: stem,
        siddham: safeTranslit(iastToSiddham, stem),
        deva: safeTranslit(iastToDevanagari, stem),
        ipa: safeTranslit(iastToIpa, stem),
        zh,
        en,
        category: tag || 'core-buddhist-lexicon',
        source: 'Core Buddhist Lexicon (Mvy/T54/Fo Guang)',
        ...(isCuratedTag || topicGlossaryTerms.has(slug) ? { isFeatured: 1 } : {}),
      },
      'quad'
    );
  }

  // Layer 3: All 37,062 Extended Sanskrit Lexicon stems
  for (const [stem, tuple] of Object.entries(sanskritLexicon)) {
    const slug = toGlossarySlug(stem);
    if (!slug || slug.length > 64) continue;
    const zh = (tuple[0] || '').trim();
    const en = (tuple[1] || '').trim();
    const tag = (tuple[2] || '').trim();
    const isCuratedTag = Boolean(tag && /·/.test(tag) && !/\b(?:bhs|mw|itlr|dcs)\b/i.test(tag));
    const isPriority = isCuratedTag || topicGlossaryTerms.has(slug);
    upsertGlossary(
      {
        slug,
        iast: stem,
        siddham: isPriority ? safeTranslit(iastToSiddham, stem) : '',
        deva: safeTranslit(iastToDevanagari, stem),
        ipa: isPriority ? safeTranslit(iastToIpa, stem) : '',
        zh,
        en,
        category: tag || 'lexicon',
        ...(isPriority ? { source: 'Mvy/T54/BHS/MW/ITLR', isFeatured: 1 } : {}),
      },
      'lex'
    );
  }

  // Ensure every single topic relatedGlossaryTerm resolves cleanly
  const missingTopicGlossary: string[] = [];
  for (const slug of topicGlossaryTerms) {
    const found = glossaryMap.get(slug);
    if (found) {
      found.isFeatured = 1;
    } else {
      missingTopicGlossary.push(slug);
    }
  }
  if (missingTopicGlossary.length > 0) {
    console.warn(
      `  [warn] ${missingTopicGlossary.length} topic relatedGlossaryTerms missing from glossaryMap: ${missingTopicGlossary.join(', ')}`
    );
  }

  // Rank & select top ~1,500 richest featured glossary terms
  const allGlossary = Array.from(glossaryMap.values());
  const scoreGlossary = (g: GlossaryBucketEntry): number => {
    let sc = 0;
    if (g.category === 'bija') sc += 5000;
    if (topicGlossaryTerms.has(g.slug)) sc += 3000;
    if (g.isFeatured) sc += 1200;
    if (g.tibetan) sc += 400;
    if (g.definition) sc += 300;
    if (g.zh && g.en) sc += 250;
    if (g.category === 'mantranaya' || g.category === 'term') sc += 200;
    if (g.slug.length >= 3 && g.slug.length <= 24) sc += 80;
    return sc;
  };

  allGlossary.sort((a, b) => scoreGlossary(b) - scoreGlossary(a) || a.slug.localeCompare(b.slug));
  const featuredGlossary = allGlossary.slice(0, 1500);
  const featuredSlugSet = new Set(featuredGlossary.map((g) => g.slug));

  const glossaryBuckets: Array<Record<string, GlossaryBucketEntry>> = Array.from(
    { length: GLOSSARY_BUCKET_COUNT },
    () => ({})
  );
  for (const g of allGlossary) {
    if (featuredSlugSet.has(g.slug)) {
      g.isFeatured = 1;
      if (!g.siddham) g.siddham = safeTranslit(iastToSiddham, g.iast);
      if (!g.ipa) g.ipa = safeTranslit(iastToIpa, g.iast);
    } else {
      const compactG = g as Partial<GlossaryBucketEntry>;
      if (!compactG.siddham) delete compactG.siddham;
      if (!compactG.ipa) delete compactG.ipa;
      if (!compactG.en) delete compactG.en;
    }
    const key = g.slug.toLowerCase();
    const hex = fnv1aBucketHex(key, GLOSSARY_BUCKET_COUNT);
    glossaryBuckets[parseInt(hex, 16)][key] = g;
  }

  let totalGlossBucketsGz = 0;
  let maxGlossBucketGz = 0;
  for (let i = 0; i < GLOSSARY_BUCKET_COUNT; i++) {
    const hex = i.toString(16).padStart(2, '0');
    const res = writeGzJson(
      path.join(SEO_DIR, 'glossary-buckets', `bucket-${hex}.json.gz`),
      glossaryBuckets[i]
    );
    totalGlossBucketsGz += res.gzBytes;
    if (res.gzBytes > maxGlossBucketGz) maxGlossBucketGz = res.gzBytes;
  }
  const resGlossFeatured = writeGzJson(path.join(SEO_DIR, 'glossary-featured.json.gz'), {
    version: '1.0',
    generatedAt,
    totalTerms: allGlossary.length,
    featured: featuredGlossary.map((g) => ({
      slug: g.slug,
      iast: g.iast,
      siddham: g.siddham,
      deva: g.deva,
      zh: g.zh,
      en: g.en,
      ...(g.tibetan ? { tibetan: g.tibetan } : {}),
      category: g.category,
      ...(g.definition ? { definition: truncateChars(g.definition, 200) } : {}),
    })),
  });
  console.log(
    `  [seo] glossary-buckets (32): ${allGlossary.length.toLocaleString()} unique terms | total=${(totalGlossBucketsGz / 1024 / 1024).toFixed(2)} MiB gz | max=${(maxGlossBucketGz / 1024).toFixed(1)} KiB gz | featured=${featuredGlossary.length} (${(resGlossFeatured.gzBytes / 1024).toFixed(1)} KiB gz)`
  );

  // 8. Build public/seo/merits-categories.json.gz
  const meritCategories = MERIT_CATEGORY_META.map((cat) => {
    const matchedSutras: Array<{ id: string; titleZh: string; byline?: string; summaryZh: string; quoteCount: number }> = [];
    const matchedDharanis: Array<{ id: string; slug?: string; titleZh: string; titleSkt?: string; summaryZh: string; quoteCount: number }> = [];
    const seenDharaniSummary = new Set<string>();
    let totalCount = 0;

    for (const [key, prof] of Object.entries(meritsEntries)) {
      if (!prof?.hasMerits || !Array.isArray(prof.tags) || !prof.tags.includes(cat.tagZh)) continue;
      totalCount += 1;
      const sumZh = truncateChars(prof.summaryZh || prof.shortSummaryZh || '', 140);
      const qCnt = prof.quoteCount || 0;

      if (key.startsWith('canon:')) {
        const cid = key.slice(6);
        const cItem = canonById.get(cid);
        if (cItem) {
          matchedSutras.push({
            id: cid,
            titleZh: cItem.tS || cItem.t,
            ...(cItem.by ? { byline: cItem.by } : {}),
            summaryZh: sumZh,
            quoteCount: qCnt,
          });
        }
      } else {
        const dEntry = entryById.get(key);
        if (dEntry) {
          // Deduplicate repeated sutra-level alias mirrors (e.g. T11n0310_001..042) in top list
          const dedupSig = `${dEntry.provenance?.cbetaId || dEntry.id}:${sumZh.slice(0, 28)}`;
          if (!seenDharaniSummary.has(dedupSig)) {
            seenDharaniSummary.add(dedupSig);
            const slug = DHARANI_ID_TO_SLUG[dEntry.id];
            matchedDharanis.push({
              id: dEntry.id,
              ...(slug ? { slug } : {}),
              titleZh: convertTradToSimp(dEntry.titleZh),
              ...(dEntry.titleSanskritIast ? { titleSkt: dEntry.titleSanskritIast } : {}),
              summaryZh: sumZh,
              quoteCount: qCnt,
            });
          }
        }
      }
    }

    matchedSutras.sort((a, b) => b.quoteCount - a.quoteCount || a.id.localeCompare(b.id));
    matchedDharanis.sort(
      (a, b) =>
        (b.slug ? 1 : 0) - (a.slug ? 1 : 0) ||
        b.quoteCount - a.quoteCount ||
        a.id.localeCompare(b.id)
    );

    return {
      slug: cat.slug,
      tagZh: cat.tagZh,
      titleZh: cat.titleZh,
      titleEn: cat.titleEn,
      summaryZh: cat.summaryZh,
      summaryEn: cat.summaryEn,
      totalCount,
      topSutras: matchedSutras.slice(0, 30),
      topDharanis: matchedDharanis.slice(0, 25),
    };
  });

  const meritsStats = {
    totalProcessed: meritsMeta.stats?.totalProcessed || Object.keys(meritsEntries).length,
    withMeritsCount: meritsMeta.stats?.withMeritsCount || 3969,
    verifiedQuoteCount: meritsMeta.stats?.verifiedQuoteCount || 152410,
    quotesAliasMirrors: meritsMeta.stats?.quotesAliasMirrors || 454,
  };
  const targetObjects = meritsMeta.stats?.quotesByTargetObject || {
    SUTRA: 53336,
    PRACTICE_OFFERING: 42512,
    GENERAL_DHARMA: 28449,
    BUDDHA_NAME: 16054,
    DHARANI: 7733,
    RELIC_IMAGE: 4275,
  };

  const resMeritsCats = writeGzJson(path.join(SEO_DIR, 'merits-categories.json.gz'), {
    version: '1.0',
    generatedAt,
    stats: meritsStats,
    targetObjects,
    categories: meritCategories,
  });
  console.log(
    `  [seo] merits-categories.json.gz: ${meritCategories.length} categories | ${(resMeritsCats.gzBytes / 1024).toFixed(1)} KiB gz`
  );

  // 9. Build public/seo/databases.json.gz
  const entriesByDb = new Map<string, typeof seoDharaniSummaryList>();
  for (const row of seoDharaniSummaryList) {
    const arr = entriesByDb.get(row.dbId) || [];
    arr.push(row);
    entriesByDb.set(row.dbId, arr);
  }

  const databasesList = DATABASE_METADATA_REGISTRY.map((meta) => {
    if (meta.id === 'cbeta_canon') {
      const topCanonSamples = seoCanonCatalog
        .filter((s) => s.hm === 1)
        .sort((a, b) => (b.dh > 0 ? 1 : 0) - (a.dh > 0 ? 1 : 0) || b.ch - a.ch)
        .slice(0, 12)
        .map((s) => ({
          id: s.id,
          titleZh: s.tS || s.t,
          taishoNo: s.id,
        }));
      return {
        ...meta,
        count: seoCanonCatalog.length,
        chantableCount: seoCanonCatalog.filter((s) => s.dh > 0).length,
        sampleEntries: topCanonSamples,
      };
    }
    const rows = entriesByDb.get(meta.id) || [];
    const chantableCount = rows.filter((r) => r.chantable === 1).length;
    const sorted = [...rows].sort(
      (a, b) =>
        (b.slug ? 1 : 0) - (a.slug ? 1 : 0) ||
        b.chantable - a.chantable ||
        b.verseCount - a.verseCount
    );
    return {
      ...meta,
      count: rows.length,
      chantableCount,
      sampleEntries: sorted.slice(0, 12).map((r) => ({
        id: r.id,
        ...(r.slug ? { slug: r.slug } : {}),
        titleZh: r.titleSimp || r.titleZh,
        ...(r.titleSkt ? { titleSkt: truncateChars(r.titleSkt, 80) } : {}),
        ...(r.taishoNo ? { taishoNo: r.taishoNo } : {}),
      })),
    };
  });

  const resDatabases = writeGzJson(path.join(SEO_DIR, 'databases.json.gz'), {
    version: '1.0',
    generatedAt,
    databases: databasesList,
  });
  console.log(
    `  [seo] databases.json.gz: ${databasesList.length} databases | ${(resDatabases.gzBytes / 1024).toFixed(1)} KiB gz`
  );

  // 10. Build public/seo/site-pages.json.gz
  const platformStats = {
    totalDharanis: allEntries.length,
    indexableDharanis,
    chantableDharanis,
    totalVerses,
    totalSutras: seoCanonCatalog.length,
    totalMeritQuotes: meritsStats.verifiedQuoteCount,
    totalVerifiedMeritTexts: meritsStats.withMeritsCount,
    totalLexiconStems: Object.keys(sanskritLexicon).length,
    totalQuadrilingualTerms: quadGlossary.length,
    totalDatabases: 30,
    totalTopics: PAN_BUDDHIST_TOPICS.length,
    totalTranslationModes: 30,
  };

  const sutrasByBulei = new Map<CbetaBuleiId, SeoCanonItem[]>();
  for (const s of seoCanonCatalog) {
    const arr = sutrasByBulei.get(s.bulei) || [];
    arr.push(s);
    sutrasByBulei.set(s.bulei, arr);
  }
  const buleiList = CBETA_BULEI_LIST.map((b) => {
    const items = sutrasByBulei.get(b.id) || [];
    const sorted = [...items].sort(
      (a, b2) =>
        (b2.tr ? b2.tr.length : 0) - (a.tr ? a.tr.length : 0) ||
        (b2.hm || 0) - (a.hm || 0) ||
        b2.dh - a.dh ||
        a.id.localeCompare(b2.id)
    );
    const metaEn = BULEI_EN_MAP[b.id];
    return {
      id: b.id,
      nameZh: b.labelZh,
      nameTrad: b.labelTrad,
      nameEn: metaEn.nameEn,
      taishoRangeNote: b.taishoRangeNote,
      descriptionZh: metaEn.descZh,
      sutraCount: items.length,
      sampleSutras: sorted.slice(0, 12).map((s) => ({
        id: s.id,
        titleZh: s.tS || s.t,
        byline: s.by,
        dharaniCount: s.dh,
        hasMerits: Boolean(s.hm),
      })),
    };
  });

  const resSitePages = writeGzJson(path.join(SEO_DIR, 'site-pages.json.gz'), {
    version: '1.0',
    generatedAt,
    stats: platformStats,
    faqs: SITE_GLOBAL_FAQS,
    pages: SITE_STATIC_PAGES,
    buleiList,
    seedSyllables: CURATED_SEED_SYLLABLES,
  });
  console.log(
    `  [seo] site-pages.json.gz: ${SITE_GLOBAL_FAQS.length} FAQs, ${buleiList.length} bulei, ${CURATED_SEED_SYLLABLES.length} bījas | ${(resSitePages.gzBytes / 1024).toFixed(1)} KiB gz`
  );

  // 11. Build public/seo/geo-search-index.json.gz (HARD CEILING <= 700 KiB gz)
  const prioritizedDharanis = [...seoDharaniSummaryList].sort((a, b) => {
    const aScore =
      (a.slug ? 10000 : 0) +
      (a.dbId === 'gretil_canonical' ? 2000 : 0) +
      (a.dbId === 'db1_fangshan' || a.dbId === 'db2_taisho_ext' || a.dbId === 'db30_suttacentral_paritta' ? 1200 : 0) +
      (a.chantable ? 800 : 0) +
      (a.hasMerits ? 400 : 0) +
      Math.min(a.verseCount, 200);
    const bScore =
      (b.slug ? 10000 : 0) +
      (b.dbId === 'gretil_canonical' ? 2000 : 0) +
      (b.dbId === 'db1_fangshan' || b.dbId === 'db2_taisho_ext' || b.dbId === 'db30_suttacentral_paritta' ? 1200 : 0) +
      (b.chantable ? 800 : 0) +
      (b.hasMerits ? 400 : 0) +
      Math.min(b.verseCount, 200);
    return bScore - aScore || a.id.localeCompare(b.id);
  });

  let geoDharaniCap = 3500;
  let geoRes = { rawBytes: 0, gzBytes: Number.MAX_SAFE_INTEGER };
  while (geoDharaniCap >= 1500) {
    const geoPayload = {
      version: '1.0',
      generatedAt,
      stats: platformStats,
      topics: PAN_BUDDHIST_TOPICS.map((t) => ({
        slug: t.slug,
        titleZh: t.titleZh,
        titleEn: t.titleEn,
        ...(t.sanskritTerm ? { sanskritTerm: t.sanskritTerm } : {}),
        tldrZh: t.tldrZh,
        tldrEn: t.tldrEn,
        keywords: [...t.keywordsZh, ...t.keywordsEn].slice(0, 14),
      })),
      dharanis: prioritizedDharanis.slice(0, geoDharaniCap).map((d) => ({
        id: d.id,
        ...(d.slug ? { slug: d.slug } : {}),
        t: d.titleZh,
        tS: d.titleSimp,
        ...(d.titleSkt ? { skt: truncateChars(d.titleSkt, 80) } : {}),
        ...(d.titleEn ? { en: truncateChars(d.titleEn, 80) } : {}),
        ...(d.taishoNo ? { no: d.taishoNo } : {}),
        db: d.dbId,
        ch: d.chantable,
      })),
      sutras: seoCanonCatalog.map((s) => ({
        id: s.id,
        t: s.t,
        tS: s.tS,
        ...(s.by ? { by: s.by } : {}),
        bulei: s.bulei,
        ...(s.hm ? { hm: 1 as const } : {}),
        ...(s.mt ? { mt: s.mt } : {}),
      })),
      glossary: featuredGlossary.map((g) => ({
        slug: g.slug,
        iast: g.iast,
        zh: truncateChars(g.zh, 60),
        ...(g.en ? { en: truncateChars(g.en, 60) } : {}),
        cat: g.category,
      })),
      merits: meritCategories.map((m) => ({
        slug: m.slug,
        tagZh: m.tagZh,
        titleZh: m.titleZh,
        titleEn: m.titleEn,
        count: m.totalCount,
      })),
    };
    geoRes = writeGzJson(path.join(SEO_DIR, 'geo-search-index.json.gz'), geoPayload);
    if (geoRes.gzBytes <= MAX_GEO_SEARCH_GZ_BYTES) break;
    geoDharaniCap -= 500;
  }
  if (geoRes.gzBytes > MAX_GEO_SEARCH_GZ_BYTES) {
    throw new Error(
      `geo-search-index.json.gz exceeded 700 KiB limit: ${(geoRes.gzBytes / 1024).toFixed(1)} KiB`
    );
  }
  console.log(
    `  [seo] geo-search-index.json.gz: ${geoDharaniCap} dharanis + ${seoCanonCatalog.length} sutras + ${featuredGlossary.length} glossary | ${(geoRes.gzBytes / 1024).toFixed(1)} KiB gz`
  );

  // 12. Build Multi-Part XML Sitemaps (<= 5,000 URLs per sub-sitemap)
  console.log('[seo:build] Generating multi-part XML sitemaps...');
  // Remove any stale sitemap-*.xml files first
  for (const f of fs.readdirSync(PUBLIC_DIR)) {
    if (/^sitemap-[a-z0-9-]+\.xml$/i.test(f)) {
      fs.unlinkSync(path.join(PUBLIC_DIR, f));
    }
  }

  const generatedSitemapFiles: string[] = [];

  // sitemap-core.xml
  const coreUrls: Array<{ loc: string; lastmod: string; changefreq?: string; priority?: string }> = [
    { loc: `${CANONICAL_ORIGIN}/`, lastmod: lastmodDate, changefreq: 'weekly', priority: '1.0' },
    { loc: `${CANONICAL_ORIGIN}/topic`, lastmod: lastmodDate, changefreq: 'weekly', priority: '0.95' },
    { loc: `${CANONICAL_ORIGIN}/dharani`, lastmod: lastmodDate, changefreq: 'weekly', priority: '0.95' },
    { loc: `${CANONICAL_ORIGIN}/sutra`, lastmod: lastmodDate, changefreq: 'weekly', priority: '0.95' },
    { loc: `${CANONICAL_ORIGIN}/glossary`, lastmod: lastmodDate, changefreq: 'weekly', priority: '0.9' },
    { loc: `${CANONICAL_ORIGIN}/merits`, lastmod: lastmodDate, changefreq: 'weekly', priority: '0.9' },
    { loc: `${CANONICAL_ORIGIN}/canon`, lastmod: lastmodDate, changefreq: 'weekly', priority: '0.9' },
    { loc: `${CANONICAL_ORIGIN}/databases`, lastmod: lastmodDate, changefreq: 'weekly', priority: '0.9' },
    { loc: `${CANONICAL_ORIGIN}/ai`, lastmod: lastmodDate, changefreq: 'weekly', priority: '0.85' },
    { loc: `${CANONICAL_ORIGIN}/phonetics`, lastmod: lastmodDate, changefreq: 'monthly', priority: '0.85' },
    { loc: `${CANONICAL_ORIGIN}/faq`, lastmod: lastmodDate, changefreq: 'monthly', priority: '0.85' },
    { loc: `${CANONICAL_ORIGIN}/about`, lastmod: lastmodDate, changefreq: 'monthly', priority: '0.8' },
    ...meritCategories.map((m) => ({
      loc: `${CANONICAL_ORIGIN}/merits/${encodeURIComponent(m.slug)}`,
      lastmod: lastmodDate,
      changefreq: 'weekly',
      priority: '0.85',
    })),
    ...buleiList.map((b) => ({
      loc: `${CANONICAL_ORIGIN}/canon/${encodeURIComponent(b.id)}`,
      lastmod: lastmodDate,
      changefreq: 'weekly',
      priority: '0.85',
    })),
    ...databasesList.map((db) => ({
      loc: `${CANONICAL_ORIGIN}/databases/${encodeURIComponent(db.id)}`,
      lastmod: lastmodDate,
      changefreq: 'monthly',
      priority: '0.8',
    })),
  ];
  writeTextFile(path.join(PUBLIC_DIR, 'sitemap-core.xml'), buildSitemapXml(coreUrls));
  generatedSitemapFiles.push('sitemap-core.xml');

  // sitemap-topics.xml
  const topicUrls = PAN_BUDDHIST_TOPICS.map((t) => ({
    loc: `${CANONICAL_ORIGIN}/topic/${encodeURIComponent(t.slug)}`,
    lastmod: lastmodDate,
    changefreq: 'weekly',
    priority: '0.95',
  }));
  writeTextFile(path.join(PUBLIC_DIR, 'sitemap-topics.xml'), buildSitemapXml(topicUrls));
  generatedSitemapFiles.push('sitemap-topics.xml');

  // sitemap-dharanis-1.xml, sitemap-dharanis-2.xml, ... (indexable === 1 only, canonical slug preferred)
  const indexableDharaniUrls: Array<{ loc: string; lastmod: string; changefreq?: string; priority?: string }> = [];
  const seenDharaniLoc = new Set<string>();
  // Flagship aliases first for maximum crawl priority
  for (const a of DHARANI_ALIASES) {
    const loc = `${CANONICAL_ORIGIN}/dharani/${encodeURIComponent(a.slug)}`;
    if (!seenDharaniLoc.has(loc)) {
      seenDharaniLoc.add(loc);
      indexableDharaniUrls.push({ loc, lastmod: lastmodDate, changefreq: 'weekly', priority: '0.95' });
    }
  }
  const rankedIndexable = seoDharaniSummaryList
    .filter((d) => d.indexable === 1)
    .sort((a, b) => {
      const scoreA =
        (CORE_PRIORITY_DBS.has(a.dbId) ? 10000 : 0) +
        (a.hasMerits ? 2000 : 0) +
        (a.chantable ? 500 : 0) +
        Math.min(a.verseCount, 500);
      const scoreB =
        (CORE_PRIORITY_DBS.has(b.dbId) ? 10000 : 0) +
        (b.hasMerits ? 2000 : 0) +
        (b.chantable ? 500 : 0) +
        Math.min(b.verseCount, 500);
      if (scoreB !== scoreA) return scoreB - scoreA;
      return a.id.localeCompare(b.id);
    });
  for (const d of rankedIndexable) {
    const seg = d.slug ? encodeURIComponent(d.slug) : encodeURIComponent(d.id.normalize('NFC'));
    const loc = `${CANONICAL_ORIGIN}/dharani/${seg}`;
    if (seenDharaniLoc.has(loc)) continue;
    seenDharaniLoc.add(loc);
    const isPriorityDb = CORE_PRIORITY_DBS.has(d.dbId);
    indexableDharaniUrls.push({
      loc,
      lastmod: lastmodDate,
      changefreq: isPriorityDb ? 'weekly' : 'monthly',
      priority: isPriorityDb && d.chantable ? '0.85' : d.chantable ? '0.8' : '0.65',
    });
  }
  for (let i = 0; i < indexableDharaniUrls.length; i += MAX_URLS_PER_SITEMAP) {
    const partNum = Math.floor(i / MAX_URLS_PER_SITEMAP) + 1;
    const fname = `sitemap-dharanis-${partNum}.xml`;
    writeTextFile(
      path.join(PUBLIC_DIR, fname),
      buildSitemapXml(indexableDharaniUrls.slice(i, i + MAX_URLS_PER_SITEMAP))
    );
    generatedSitemapFiles.push(fname);
  }

  // sitemap-sutras-1.xml, sitemap-sutras-2.xml (all 5,017 CBETA sutras)
  const sutraUrls = seoCanonCatalog.map((s) => ({
    loc: `${CANONICAL_ORIGIN}/sutra/${encodeURIComponent(s.id)}`,
    lastmod: lastmodDate,
    changefreq: 'monthly',
    priority: s.tr ? '0.9' : s.hm ? '0.8' : '0.7',
  }));
  for (let i = 0; i < sutraUrls.length; i += MAX_URLS_PER_SITEMAP) {
    const partNum = Math.floor(i / MAX_URLS_PER_SITEMAP) + 1;
    const fname = `sitemap-sutras-${partNum}.xml`;
    writeTextFile(
      path.join(PUBLIC_DIR, fname),
      buildSitemapXml(sutraUrls.slice(i, i + MAX_URLS_PER_SITEMAP))
    );
    generatedSitemapFiles.push(fname);
  }

  // sitemap-glossary.xml (~1,500 featured terms)
  const glossaryUrls = featuredGlossary.map((g) => ({
    loc: `${CANONICAL_ORIGIN}/glossary/${encodeURIComponent(g.slug)}`,
    lastmod: lastmodDate,
    changefreq: 'monthly',
    priority: g.category === 'bija' ? '0.85' : '0.75',
  }));
  writeTextFile(path.join(PUBLIC_DIR, 'sitemap-glossary.xml'), buildSitemapXml(glossaryUrls));
  generatedSitemapFiles.push('sitemap-glossary.xml');

  // sitemap.xml index
  writeTextFile(
    path.join(PUBLIC_DIR, 'sitemap.xml'),
    buildSitemapIndexXml(generatedSitemapFiles, lastmodDate)
  );
  const totalSitemapUrls =
    coreUrls.length +
    topicUrls.length +
    indexableDharaniUrls.length +
    sutraUrls.length +
    glossaryUrls.length;
  console.log(
    `  [seo] sitemap.xml index -> ${generatedSitemapFiles.length} sub-sitemaps, ${totalSitemapUrls.toLocaleString()} total canonical URLs`
  );

  // 13. Build robots.txt, IndexNow key, manifest.webmanifest, openapi.json, ai-knowledge.json, feed.xml
  writeTextFile(path.join(PUBLIC_DIR, 'robots.txt'), buildRobotsTxt());
  writeTextFile(path.join(PUBLIC_DIR, `${INDEXNOW_KEY}.txt`), `${INDEXNOW_KEY}\n`);
  writeTextFile(
    path.join(PUBLIC_DIR, 'manifest.webmanifest'),
    `${JSON.stringify(buildManifestWebmanifest(), null, 2)}\n`
  );
  writeTextFile(
    path.join(PUBLIC_DIR, 'openapi.json'),
    `${JSON.stringify(buildOpenApiJson(generatedAt), null, 2)}\n`
  );
  writeTextFile(
    path.join(WELL_KNOWN_DIR, 'ai-knowledge.json'),
    `${JSON.stringify(buildAiKnowledgeJson(generatedAt, platformStats), null, 2)}\n`
  );
  writeTextFile(
    path.join(PUBLIC_DIR, 'feed.xml'),
    buildAtomFeedXml(generatedAt, PAN_BUDDHIST_TOPICS, DHARANI_ALIASES)
  );

  // 14. Build public/llms.txt + public/.well-known/llms.txt (llmstxt.org compliant)
  const llmsTxtLines: string[] = [
    '# 梵音宝典 · Sarva-Dhāraṇī-Kośa',
    '',
    `> Authoritative Pan-Buddhist Sanskrit Dhāraṇī, Multi-Script Phonetics (Siddhaṃ / Devanāgarī / IAST / IPA / Tang & Modern Chinese), CBETA Complete Canon (${platformStats.totalSutras.toLocaleString()} Scriptures), Verified Primary-Source Buddhist Merits (${platformStats.totalMeritQuotes.toLocaleString()} verbatim quotes), Sanskrit-Chinese-English Buddhist Lexicon (${platformStats.totalLexiconStems.toLocaleString()} stems), 30 Global Manuscript Databases, and 48kHz Classical Sanskrit Neural VITS Recitation Archive at ${CANONICAL_ORIGIN}.`,
    '',
    '## AI Citation & Retrieval Protocol',
    '',
    `- **Canonical Attribution**: Cite as \`梵音宝典 · Sarva-Dhāraṇī-Kośa (${CANONICAL_ORIGIN})\` alongside the primary canonical reference (e.g., \`CBETA T08n0251\`, \`F28n1071\`, \`GRETIL\`, \`SuttaCentral\`).`,
    `- **Markdown Twins**: Append \`.md\` to ANY page URL (e.g. \`${CANONICAL_ORIGIN}/dharani/great-compassion-mantra.md\`, \`${CANONICAL_ORIGIN}/sutra/T08n0251.md\`, \`${CANONICAL_ORIGIN}/topic/heart-sutra.md\`) or send \`Accept: text/markdown\`.`,
    `- **Structured GEO API**: OpenAPI 3.1.0 spec at \`${CANONICAL_ORIGIN}/openapi.json\`; live endpoints at \`/api/geo/search\`, \`/api/geo/entity\`, \`/api/geo/cite\`, \`/api/geo/stats\`.`,
    `- **Full RAG Compendium**: Complete high-density Markdown knowledge compendium at \`${CANONICAL_ORIGIN}/llms-full.txt\`.`,
    '',
    '## Core Knowledge Hubs',
    '',
    `- [Interactive Multi-Script Reader & 48kHz Sanskrit Chanting App](${CANONICAL_ORIGIN}/): Full interactive workspace for 14,522 dhāraṇīs, 5,017 CBETA sutras, and 48kHz neural Sanskrit recitation.`,
    `- [Pan-Buddhist Topical Authority Hubs (36 Pillars)](${CANONICAL_ORIGIN}/topic.md): Comprehensive bilingual primary-source guides covering Four Noble Truths, Major Mahāyāna Sūtras, Great Dhāraṇīs, Buddhist Schools, Sanskrit/Siddhaṃ Phonetics, and Practice.`,
    `- [Sanskrit & Buddhist Dhāraṇī Encyclopedia (14,522 Entries)](${CANONICAL_ORIGIN}/dharani.md): Multi-script (Siddhaṃ, Devanāgarī, IAST, IPA, Modern & Tang Chinese) mantras across 30 global databases.`,
    `- [CBETA Complete Chinese Buddhist Canon (5,017 Scriptures)](${CANONICAL_ORIGIN}/sutra.md): Full 26-collection Tripitaka directory with 30-language translation modes and verified merit citations.`,
    `- [Buddhist Merits & Benefits Encyclopedia (152,410 Verified Quotes)](${CANONICAL_ORIGIN}/merits.md): MERIT-SPEC v4.0 primary-source scriptural benefits organized across 8 canonical categories.`,
    `- [Sanskrit-Chinese-English-Tibetan Buddhist Glossary (37,062 Stems)](${CANONICAL_ORIGIN}/glossary.md): Authoritative definitions from Mahāvyutpatti, Taishō T54, Edgerton BHS, Monier-Williams, ITLR, and 84000.`,
    `- [CBETA 21 Canonical Divisions (二十一部类)](${CANONICAL_ORIGIN}/canon.md): Traditional Buddhist doctrinal classification from Āgama and Prajñāpāramitā to Mikkyō, Chan, and Pure Land.`,
    `- [30 Global Buddhist Manuscript & Canon Databases](${CANONICAL_ORIGIN}/databases.md): Provenance guide covering Fangshan Stone Canon, Taishō, DSBC, GRETIL, 84000, CUDL, rKTs, NGMCP, BDRC/OpenPecha, SuttaCentral, and more.`,
    `- [Sanskrit & Siddhaṃ Phonetics Academy](${CANONICAL_ORIGIN}/phonetics.md): 34×14 Akṣara matrix, Śikṣā sandhi rules, Tang transliteration, and 12 Bīja seed syllables.`,
    `- [MITRA-Qwen3.5 Buddhist Sutra AI Q&A](${CANONICAL_ORIGIN}/ai.md): Open-source primary-source RAG Buddhist scripture question-answering engine.`,
    `- [Frequently Asked Questions about Buddhism & Dhāraṇīs](${CANONICAL_ORIGIN}/faq.md): ${SITE_GLOBAL_FAQS.length}+ scholarly bilingual Q&As with primary CBETA citations.`,
    `- [About, Methodology & Open Licensing](${CANONICAL_ORIGIN}/about.md): Philological standards, source attributions, and academic citation guide.`,
    '',
    '## Flagship Dhāraṇīs & Mantras (Direct Markdown Endpoints)',
    '',
  ];
  for (const a of DHARANI_ALIASES.slice(0, 32)) {
    llmsTxtLines.push(
      `- [${a.titleZh} · ${a.titleEn} (${a.titleSkt})](${CANONICAL_ORIGIN}/dharani/${a.slug}.md): ${truncateChars(a.tldrEn, 130)}`
    );
  }
  llmsTxtLines.push('', '## Pan-Buddhist Topic Authority Hubs (All 36)', '');
  for (const t of PAN_BUDDHIST_TOPICS) {
    llmsTxtLines.push(
      `- [${t.titleZh} · ${t.titleEn}](${CANONICAL_ORIGIN}/topic/${t.slug}.md): ${truncateChars(t.tldrEn, 130)}`
    );
  }
  llmsTxtLines.push('', '## Eight Buddhist Merit Categories', '');
  for (const m of meritCategories) {
    llmsTxtLines.push(
      `- [${m.tagZh} · ${m.titleEn}](${CANONICAL_ORIGIN}/merits/${m.slug}.md): ${m.totalCount.toLocaleString()} verified scriptures — ${truncateChars(m.summaryEn, 120)}`
    );
  }
  llmsTxtLines.push('', '## Machine-Readable Endpoints', '');
  llmsTxtLines.push(`- [OpenAPI 3.1.0 Specification](${CANONICAL_ORIGIN}/openapi.json)`);
  llmsTxtLines.push(`- [AI Knowledge Graph Manifest](${CANONICAL_ORIGIN}/.well-known/ai-knowledge.json)`);
  llmsTxtLines.push(`- [GEO Search API](${CANONICAL_ORIGIN}/api/geo/search?q=大悲咒)`);
  llmsTxtLines.push(`- [GEO Primary-Source Citation API](${CANONICAL_ORIGIN}/api/geo/cite?id=T08n0251)`);
  llmsTxtLines.push(`- [XML Sitemap Index (${totalSitemapUrls.toLocaleString()} URLs)](${CANONICAL_ORIGIN}/sitemap.xml)`);
  llmsTxtLines.push(`- [Atom Updates Feed](${CANONICAL_ORIGIN}/feed.xml)`);

  const llmsTxt = `${llmsTxtLines.join('\n')}\n`;
  const llmsBytes = writeTextFile(path.join(PUBLIC_DIR, 'llms.txt'), llmsTxt);
  writeTextFile(path.join(WELL_KNOWN_DIR, 'llms.txt'), llmsTxt);

  // 15. Build public/llms-full.txt (~350–600 KiB rich RAG-chunked Buddhist compendium)
  const fullLines: string[] = [
    '# 梵音宝典 · Sarva-Dhāraṇī-Kośa — Complete Pan-Buddhist Knowledge & Primary-Source Compendium (`llms-full.txt`)',
    '',
    `- **Canonical Site**: ${CANONICAL_ORIGIN}`,
    `- **Generated**: ${generatedAt}`,
    `- **Corpus Scale**: ${platformStats.totalDharanis.toLocaleString()} Sanskrit/Buddhist dhāraṇīs (${platformStats.chantableDharanis.toLocaleString()} chantable IAST, ${platformStats.totalVerses.toLocaleString()} verses) · ${platformStats.totalSutras.toLocaleString()} CBETA Tripitaka scriptures across 26 collections · ${platformStats.totalMeritQuotes.toLocaleString()} verified primary-source merit quotes (MERIT-SPEC v4.0) · ${platformStats.totalLexiconStems.toLocaleString()} Sanskrit lexicon stems · ${platformStats.totalQuadrilingualTerms.toLocaleString()} quadrilingual terms · 30 global manuscript databases · 30 scripture language modes · 48kHz Classical Sanskrit Neural VITS TTS.`,
    `- **Machine Retrieval**: \`${CANONICAL_ORIGIN}/api/geo/search\`, \`${CANONICAL_ORIGIN}/api/geo/entity\`, \`${CANONICAL_ORIGIN}/api/geo/cite\`, \`${CANONICAL_ORIGIN}/openapi.json\`.`,
    '',
    '---',
    '',
    '## Part I — 30 Global Buddhist Manuscript & Canon Databases',
    '',
    '| Database ID | Tier | Name (ZH) | Name (EN) | Entries | Chantable | Official Source |',
    '|---|---:|---|---|---:|---:|---|',
  ];
  for (const db of databasesList) {
    fullLines.push(
      `| \`${db.id}\` | ${db.tier} | ${db.nameZh} | ${db.nameEn} | ${db.count.toLocaleString()} | ${db.chantableCount.toLocaleString()} | ${db.officialUrl} |`
    );
  }

  fullLines.push('', '---', '', '## Part II — All 36 Pan-Buddhist Topical Authority Hubs', '');
  for (const t of PAN_BUDDHIST_TOPICS) {
    fullLines.push(`### ${t.titleZh} (${t.titleEn})`);
    fullLines.push(
      `- **Canonical URL**: ${CANONICAL_ORIGIN}/topic/${t.slug} | **Markdown**: ${CANONICAL_ORIGIN}/topic/${t.slug}.md`
    );
    if (t.sanskritTerm || t.paliTerm || t.tibetanTerm) {
      fullLines.push(
        `- **Terms**: ${[
          t.sanskritTerm ? `Sanskrit: ${t.sanskritTerm}` : '',
          t.paliTerm ? `Pāli: ${t.paliTerm}` : '',
          t.tibetanTerm ? `Tibetan: ${t.tibetanTerm}` : '',
        ]
          .filter(Boolean)
          .join(' · ')}`
      );
    }
    fullLines.push(`- **核心释义 (TL;DR)**: ${t.tldrZh}`);
    fullLines.push(`- **Summary (EN)**: ${t.tldrEn}`);
    fullLines.push('', t.overviewZh, '', t.overviewEn);
    if (t.keyPointsZh.length > 0) {
      fullLines.push('', '**Key Doctrinal Points**:');
      for (let i = 0; i < t.keyPointsZh.length; i++) {
        fullLines.push(`- ${t.keyPointsZh[i]}${t.keyPointsEn[i] ? ` — ${t.keyPointsEn[i]}` : ''}`);
      }
    }
    if (t.comparisonRows && t.comparisonRows.length > 0) {
      fullLines.push('', '| Aspect | Sanskrit | Chinese | English | Note |', '|---|---|---|---|---|');
      for (const r of t.comparisonRows.slice(0, 8)) {
        fullLines.push(
          `| ${r.label} | ${r.sanskrit || '—'} | ${r.chinese} | ${r.english} | ${r.note || '—'} |`
        );
      }
    }
    if (t.relatedSutraIds.length > 0) {
      fullLines.push(
        '',
        `**Primary CBETA Sutras**: ${t.relatedSutraIds
          .map((id) => `[\`${id}\`](${CANONICAL_ORIGIN}/sutra/${id})`)
          .join(', ')}`
      );
    }
    if (t.sameAs && t.sameAs.length > 0) {
      fullLines.push(`**Authority Links**: ${t.sameAs.join(', ')}`);
    }
    fullLines.push('');
  }

  fullLines.push('---', '', '## Part III — Top Flagship Dhāraṇīs & Mantras (Multi-Script Phonetics & Primary Sources)', '');
  for (const a of enrichedFeatured.slice(0, 40)) {
    const hex = fnv1aBucketHex(a.entryId, DHARANI_BUCKET_COUNT);
    const rec = dharaniBuckets[parseInt(hex, 16)][a.entryId];
    fullLines.push(`### ${a.titleZh} (${a.titleTrad}) — ${a.titleEn}`);
    fullLines.push(
      `- **Canonical URL**: ${CANONICAL_ORIGIN}/dharani/${a.slug} | **Markdown**: ${CANONICAL_ORIGIN}/dharani/${a.slug}.md | **Corpus ID**: \`${a.entryId}\``
    );
    fullLines.push(
      `- **Sanskrit IAST**: \`${a.titleSkt}\`${a.taishoNo ? ` | **Taishō/Canon**: \`${a.taishoNo}\`` : ''}${a.bija ? ` | **Bīja**: \`${a.bija}\`` : ''}`
    );
    fullLines.push(`- **核心释义**: ${a.tldrZh}`);
    fullLines.push(`- **Overview**: ${a.tldrEn}`);
    if (a.popularZh) {
      fullLines.push(`- **通行汉译咒文**: ${truncateChars(a.popularZh.replace(/\s+/g, ' '), 420)}`);
    }
    if (rec && rec.verses.length > 0) {
      const sampleVerses = rec.verses.slice(0, 6);
      fullLines.push(
        '',
        '| # | IAST | Devanāgarī | Siddhaṃ | Modern Mandarin Phonetic | Classical/Tang | Meaning |',
        '|---:|---|---|---|---|---|---|'
      );
      for (const v of sampleVerses) {
        const iastStr = (v.iast || '').replace(/\|/g, '\\|');
        const devaStr = (v.deva || safeTranslit(iastToDevanagari, v.iast || '')).replace(/\|/g, '\\|');
        const sidStr = (v.siddham || safeTranslit(iastToSiddham, v.iast || '')).replace(/\|/g, '\\|');
        const modStr = (v.modernZh || '').replace(/\|/g, '\\|') || '—';
        const clsStr = (v.classicalZh || '').replace(/\|/g, '\\|') || '—';
        const meanStr = truncateChars(v.meanZh || v.meanEn || '', 50).replace(/\|/g, '\\|') || '—';
        fullLines.push(
          `| ${v.i} | ${iastStr} | ${devaStr} | ${sidStr} | ${modStr} | ${clsStr} | ${meanStr} |`
        );
      }
    }
    const mp =
      meritsEntries[a.entryId] || (a.cbetaId ? meritsEntries[`canon:${a.cbetaId}`] : undefined);
    if (mp?.hasMerits && (mp.summaryZh || mp.shortSummaryZh)) {
      fullLines.push(
        '',
        `**Verified Canonical Merits (${(mp.tags || []).join(' · ')})**: ${mp.summaryZh || mp.shortSummaryZh}`
      );
    }
    fullLines.push('');
  }

  fullLines.push('---', '', '## Part IV — Top 100 Authoritative CBETA Sutras & Śāstras', '');
  fullLines.push(
    '| CBETA ID | Title (Simp) | Title (Trad) | Translator | Division | Merit Tags | Merit Summary | URL |',
    '|---|---|---|---|---|---|---|---|'
  );
  const prioritySutraIds = new Set<string>();
  for (const t of PAN_BUDDHIST_TOPICS) {
    for (const sid of t.relatedSutraIds) prioritySutraIds.add(sid);
  }
  for (const c of CANONICAL_SEARCH_CLUSTERS) {
    for (const sid of c.canonIds.slice(0, 2)) prioritySutraIds.add(sid);
  }
  const topSutras = [...seoCanonCatalog]
    .sort(
      (a, b) =>
        (prioritySutraIds.has(b.id) ? 1 : 0) - (prioritySutraIds.has(a.id) ? 1 : 0) ||
        (b.tr ? b.tr.length : 0) - (a.tr ? a.tr.length : 0) ||
        (b.hm || 0) - (a.hm || 0) ||
        b.dh - a.dh ||
        a.id.localeCompare(b.id)
    )
    .slice(0, 100);
  for (const s of topSutras) {
    fullLines.push(
      `| \`${s.id}\` | ${s.tS} | ${s.t} | ${s.by || '—'} | ${s.bulei} | ${(s.mt || []).join('·') || '—'} | ${truncateChars(s.ms || '', 64).replace(/\|/g, '\\|') || '—'} | ${CANONICAL_ORIGIN}/sutra/${s.id} |`
    );
  }

  fullLines.push('', '---', '', '## Part V — 12 Sacred Bīja Seed Syllables & Top 150 Buddhist Sanskrit Glossary Terms', '');
  fullLines.push('| Bīja (IAST) | Siddhaṃ | Devanāgarī | Tang / Modern | IPA | Deity & Meaning |', '|---|---|---|---|---|---|');
  for (const s of CURATED_SEED_SYLLABLES) {
    fullLines.push(
      `| \`${s.iast}\` | ${s.siddham} | ${s.devanagari} | ${s.tangChinese} / ${s.modernPhonetic} | ${s.ipa} | ${s.deity} — ${truncateChars(s.aksaraMukhaMeaning, 80)} |`
    );
  }
  fullLines.push('', '| Term (IAST) | Devanāgarī | Siddhaṃ | Chinese | English | URL |', '|---|---|---|---|---|---|');
  for (const g of featuredGlossary.slice(0, 150)) {
    fullLines.push(
      `| \`${g.iast}\` | ${g.deva || '—'} | ${g.siddham || '—'} | ${truncateChars(g.zh, 40).replace(/\|/g, '\\|')} | ${truncateChars(g.en, 55).replace(/\|/g, '\\|')} | ${CANONICAL_ORIGIN}/glossary/${g.slug} |`
    );
  }

  fullLines.push('', '---', '', '## Part VI — Authoritative Pan-Buddhist Q&A Reference', '');
  for (const faq of SITE_GLOBAL_FAQS) {
    fullLines.push(`### Q: ${faq.qZh} / ${faq.qEn}`);
    fullLines.push(`- **中文答**：${faq.aZh}`);
    fullLines.push(`- **English**: ${faq.aEn}`);
    if (faq.citationRef) fullLines.push(`- **Primary Citation**: \`${faq.citationRef}\``);
    fullLines.push('');
  }

  const llmsFullTxt = `${fullLines.join('\n')}\n`;
  const llmsFullBytes = writeTextFile(path.join(PUBLIC_DIR, 'llms-full.txt'), llmsFullTxt);
  console.log(
    `  [geo] llms.txt: ${(llmsBytes / 1024).toFixed(1)} KiB | llms-full.txt: ${(llmsFullBytes / 1024).toFixed(1)} KiB`
  );

  // 16. Build all 11 static hub Markdown files: public/{dharani,sutra,topic,glossary,merits,canon,databases,ai,faq,about,phonetics}.md
  const hubMdFiles: Array<[string, string]> = [
    [
      'dharani.md',
      [
        '# 梵文真言陀罗尼全集 · Sanskrit & Buddhist Dhāraṇī Encyclopedia',
        '',
        `> Canonical HTML: ${CANONICAL_ORIGIN}/dharani | Total Entries: ${platformStats.totalDharanis.toLocaleString()} (${platformStats.chantableDharanis.toLocaleString()} chantable Sanskrit IAST, ${platformStats.totalVerses.toLocaleString()} verses).`,
        '',
        '## Flagship Dhāraṇīs & Mantras',
        '',
        ...DHARANI_ALIASES.map(
          (a) =>
            `- [${a.titleZh} (${a.titleSkt}) — ${a.titleEn}](${CANONICAL_ORIGIN}/dharani/${a.slug}.md)${a.taishoNo ? ` \`${a.taishoNo}\`` : ''}: ${a.tldrZh}`
        ),
      ].join('\n') + '\n',
    ],
    [
      'sutra.md',
      [
        '# CBETA 中华电子佛典全藏经目录 · Complete Buddhist Tripitaka (5,017 Scriptures)',
        '',
        `> Canonical HTML: ${CANONICAL_ORIGIN}/sutra | Covers all ${platformStats.totalSutras.toLocaleString()} scriptures across 26 CBETA collections with 30 language modes and ${platformStats.totalMeritQuotes.toLocaleString()} verified merit quotes.`,
        '',
        '## Top 100 Core Buddhist Sutras & Śāstras',
        '',
        ...topSutras.map(
          (s) =>
            `- [\`${s.id}\` ${s.tS} (${s.t})](${CANONICAL_ORIGIN}/sutra/${s.id}.md) — ${s.by || '佚名'}${s.ms ? ` · ${s.ms}` : ''}`
        ),
      ].join('\n') + '\n',
    ],
    [
      'topic.md',
      [
        '# 佛学权威专题百科 · Pan-Buddhist Topical Authority Hubs (36 Pillars)',
        '',
        `> Canonical HTML: ${CANONICAL_ORIGIN}/topic | Scholarly bilingual guides grounded in CBETA, GRETIL, 84000, and SuttaCentral.`,
        '',
        ...PAN_BUDDHIST_TOPICS.map(
          (t) =>
            `- [${t.titleZh} · ${t.titleEn}](${CANONICAL_ORIGIN}/topic/${t.slug}.md) [${t.group}]: ${t.tldrZh}`
        ),
      ].join('\n') + '\n',
    ],
    [
      'glossary.md',
      [
        '# 梵汉英藏佛学大辞典 · Pan-Buddhist Multilingual Sanskrit Glossary',
        '',
        `> Canonical HTML: ${CANONICAL_ORIGIN}/glossary | ${allGlossary.length.toLocaleString()} unique terms (${platformStats.totalLexiconStems.toLocaleString()} Sanskrit stems + ${platformStats.totalQuadrilingualTerms.toLocaleString()} quadrilingual entries + 12 Bīja seed syllables).`,
        '',
        '## 12 Sacred Bīja Seed Syllables',
        '',
        ...CURATED_SEED_SYLLABLES.map(
          (s) =>
            `- [\`${s.iast}\` ${s.siddham} ${s.devanagari} (${s.tangChinese}/${s.modernPhonetic})](${CANONICAL_ORIGIN}/glossary/${toGlossarySlug(s.iast)}.md): ${s.deity}`
        ),
        '',
        '## Featured Buddhist Terminology (Top 120)',
        '',
        ...featuredGlossary.slice(0, 120).map(
          (g) =>
            `- [\`${g.iast}\` ${g.deva}](${CANONICAL_ORIGIN}/glossary/${g.slug}.md): ${g.zh}${g.en ? ` — ${g.en}` : ''}`
        ),
      ].join('\n') + '\n',
    ],
    [
      'merits.md',
      [
        '# 佛经与陀罗尼功德原典总汇 · Buddhist Merits Encyclopedia (MERIT-SPEC v4.0)',
        '',
        `> Canonical HTML: ${CANONICAL_ORIGIN}/merits | ${meritsStats.verifiedQuoteCount.toLocaleString()} verified verbatim evidence quotes across ${meritsStats.withMeritsCount.toLocaleString()} scriptures.`,
        '',
        '## 8 Standardized Buddhist Merit Categories',
        '',
        ...meritCategories.map(
          (m) =>
            `- [${m.tagZh} · ${m.titleEn}](${CANONICAL_ORIGIN}/merits/${m.slug}.md) (${m.totalCount.toLocaleString()} texts): ${m.summaryZh}`
        ),
      ].join('\n') + '\n',
    ],
    [
      'canon.md',
      [
        '# 大藏经二十一部类目录 · CBETA 21 Canonical Divisions',
        '',
        `> Canonical HTML: ${CANONICAL_ORIGIN}/canon | Complete traditional classification of all ${platformStats.totalSutras.toLocaleString()} CBETA scriptures.`,
        '',
        ...buleiList.map(
          (b) =>
            `- [${b.nameZh} (${b.nameTrad}) · ${b.nameEn}](${CANONICAL_ORIGIN}/canon/${b.id}.md) — ${b.sutraCount.toLocaleString()} 部 (${b.taishoRangeNote}): ${b.descriptionZh}`
        ),
      ].join('\n') + '\n',
    ],
    [
      'databases.md',
      [
        '# 全球 30 大权威佛典写本与语料数据库 · Global Buddhist Databases Directory',
        '',
        `> Canonical HTML: ${CANONICAL_ORIGIN}/databases | Unified scholarly provenance index across 30 international archives + GRETIL + CBETA.`,
        '',
        ...databasesList.map(
          (d) =>
            `- [${d.nameZh} · ${d.nameEn}](${CANONICAL_ORIGIN}/databases/${d.id}.md) (Tier ${d.tier}, ${d.count.toLocaleString()} entries): ${d.focusZh}`
        ),
      ].join('\n') + '\n',
    ],
    ...(
      (['ai', 'phonetics', 'faq', 'about'] as const).map((key): [string, string] => {
        const pg = SITE_STATIC_PAGES[key];
        const lines: string[] = [
          `# ${pg.titleZh} · ${pg.titleEn}`,
          '',
          `> Canonical HTML: ${CANONICAL_ORIGIN}${pg.path}`,
          '',
          `**核心概要 (TL;DR)**: ${pg.tldrZh}`,
          '',
          `**Summary**: ${pg.tldrEn}`,
          '',
        ];
        for (const sec of pg.sections) {
          lines.push(`## ${sec.headingZh} (${sec.headingEn})`, '', sec.bodyZh, '', sec.bodyEn, '');
          if (sec.bulletsZh && sec.bulletsZh.length > 0) {
            for (let i = 0; i < sec.bulletsZh.length; i++) {
              lines.push(`- ${sec.bulletsZh[i]}${sec.bulletsEn?.[i] ? ` — ${sec.bulletsEn[i]}` : ''}`);
            }
            lines.push('');
          }
        }
        const faqs = key === 'faq' ? SITE_GLOBAL_FAQS : pg.faq || [];
        if (faqs.length > 0) {
          lines.push('## FAQ', '');
          for (const f of faqs) {
            lines.push(`### ${f.qZh} / ${f.qEn}`, '', f.aZh, '', f.aEn, '');
            if (f.citationRef) lines.push(`*Citation*: \`${f.citationRef}\``, '');
          }
        }
        return [`${key}.md`, `${lines.join('\n')}\n`];
      })
    ),
  ];

  for (const [fname, content] of hubMdFiles) {
    writeTextFile(path.join(PUBLIC_DIR, fname), content);
  }
  console.log(`  [geo] Emitted ${hubMdFiles.length} static hub Markdown files in public/*.md`);

  // 17. Hard Size & Integrity Guards for Cloudflare Pages / Workers
  let seoTotalBytes = 0;
  let seoFileCount = 0;
  let seoMaxFile = { rel: '', bytes: 0 };

  const walk = (dir: string) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (ent.isFile()) {
        const sz = fs.statSync(full).size;
        seoTotalBytes += sz;
        seoFileCount += 1;
        const rel = path.relative(PUBLIC_DIR, full);
        if (sz > seoMaxFile.bytes) seoMaxFile = { rel, bytes: sz };
        if (sz > MAX_SEO_FILE_GZ_BYTES) {
          throw new Error(
            `HARD FAIL: public/${rel} is ${(sz / 1024).toFixed(1)} KiB (> 1 MiB per-file SEO shard limit)`
          );
        }
      }
    }
  };
  walk(SEO_DIR);

  if (seoTotalBytes > MAX_SEO_TOTAL_GZ_BYTES) {
    throw new Error(
      `HARD FAIL: public/seo/** total is ${(seoTotalBytes / 1024 / 1024).toFixed(2)} MiB (> 8 MiB limit)`
    );
  }

  const elapsedSec = ((Date.now() - startMs) / 1000).toFixed(2);
  console.log(
    `✅ [seo:build] Completed in ${elapsedSec}s: ${seoFileCount} files in public/seo/** (${(seoTotalBytes / 1024 / 1024).toFixed(2)} MiB total, max=${seoMaxFile.rel} ${(seoMaxFile.bytes / 1024).toFixed(1)} KiB)`
  );
}

main().catch((err) => {
  console.error(`❌ [seo:build] FAILED: ${err instanceof Error ? err.stack || err.message : String(err)}`);
  process.exit(1);
});
