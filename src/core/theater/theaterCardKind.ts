/**
 * src/core/theater/theaterCardKind.ts
 *
 * Universal Douyin Video Card Content Classifier across ALL 32 International Databases:
 * Classifies every record — whether Sanskrit mantra, Classical Chinese Buddhist sutra
 * (CBETA / Koryo / Fangshan / Kanripo), IIIF manuscript/iconography folio gallery
 * (SAT Zuzoubu / Kokusho / Kyoto RMDA / UTokyo / CUDL / IDP / OTDO), or multilingual
 * primary source (Tibetan Kangyur/Tengyur, Pali Paritta, Gandhari, Lexicons, NGMCP) —
 * into the optimal Douyin Video Card presentation mode while remaining 100% hydration-invariant.
 */

import type { DharaniEntry } from '../../types/kosaTypes';
import type { CanonCatalogItem } from '../canon/canonLibraryTypes';
import {
  getDatabaseMeta,
  resolveEntryDatabaseId,
  type DatabaseGroupId,
} from '../databases/databaseCatalog';
import {
  canChantDharaniEntry,
  isStrictClassicalChineseOnlyEntry,
  isStrictClassicalChineseOnlyStub,
} from '../provenance/chantabilityCheck';
import { getCatalogStubHint } from '../corpus/catalogIndexTypes';
import { extractWorkIdFromEntryId } from '../tibetan/tibetanTextCleaner';

export type TheaterCardKind = 'mantra' | 'han-sutra' | 'image-folio' | 'source-text';

export interface TheaterCardKindMeta {
  kind: TheaterCardKind;
  badgeZh: string;
  shortTagZh: string;
  /** True when the entry ALSO carries associated IIIF manuscript / iconography folios */
  hasImageFolios: boolean;
  /** True when 18.6 MB Classical Chinese VITS neural recitation applies */
  supportsHanRecitation: boolean;
  /** True when 48kHz Sanskrit VITS neural chanting applies */
  supportsSanskritChant: boolean;
}

const HAN_CHAR_RE = /[\u3400-\u9FFF\uF900-\uFAFF]/;
const IMAGE_URL_HINT_RE =
  /zuzoubu|manifest|iiif|skt2020|kokusho\.nijl|rmda\.kulib|dsr\.nii|cudl\.lib\.cam|gallica|otdo\.aa-ken|\.(?:jpe?g|png|webp|tif)(?:$|[?#])/i;

/**
 * Authentic opening original-text excerpts for flagship CBETA scriptures shown on frame 0
 * before the full CBETA `.json.gz` / TEI-P5 original text finishes streaming in.
 */
export const CBETA_STARTER_SNIPPETS: Readonly<Record<string, string>> = {
  T08n0251:
    '觀自在菩薩，行深般若波羅蜜多時，照見五蘊皆空，度一切苦厄。舍利子，色不異空，空不異色，色即是空，空即是色。',
  T08n0235:
    '如是我聞：一時，佛在舍衛國祇樹給孤獨園，與大比丘眾千二百五十人俱。一切有為法，如夢幻泡影，如露亦如電，應作如是觀。',
  T12n0366:
    '如是我聞：一時佛在舍衛國祇樹給孤獨園，與大比丘僧千二百五十人俱。從是西方，過十萬億佛土，有世界名曰極樂，其土有佛，號阿彌陀。',
  T09n0262:
    '如是我聞：一時佛住王舍城耆闍崛山中，與大比丘眾萬二千人俱。諸佛世尊唯以一大事因緣故出現於世。',
  T13n0412:
    '如是我聞：一時佛在忉利天，為母說法。爾時十方無量世界，不可說不可說一切諸佛，及大菩薩摩訶薩，皆來集會。',
  T14n0450:
    '如是我聞：薄伽梵遊化諸國，至廣嚴城，住樂音樹下。東方過此十殑伽沙等佛土，有世界名淨琉璃，佛號藥師琉璃光如來。',
  T19n0945:
    '如是我聞：一時佛在室羅筏城祇桓精舍，與大比丘眾千二百五十人俱，皆是無漏大阿羅漢，佛子住持，善超諸有。',
  T12n0360:
    '我聞如是：一時佛住王舍城耆闍崛山中，與大比丘眾萬二千人俱。一切大聖，神通已達。',
  T14n0475:
    '如是我聞：一時佛在毘耶離菴羅樹園，與大比丘眾八千人俱，菩薩三萬二千，眾所知識。隨其心淨，則佛土淨。',
  T10n0279:
    '如是我聞：一時佛在摩竭提國阿蘭若法菩提場中，始成正覺。其地堅固，金剛所成，上妙寶輪及眾寶華以為嚴飾。',
  T17n0842:
    '如是我聞：一時婆伽婆入於神通大光明藏，三昧正受，一切如來光嚴住持，是諸眾生清淨覺地。',
  T48n2008:
    '菩提本無樹，明鏡亦非臺，本來無一物，何處惹塵埃。善知識，菩提自性，本來清淨，但用此心，直了成佛。',
};

/**
 * Curated flagship CBETA Classical Chinese scriptures rendered immediately as
 * `cbeta_canon` Douyin Video Cards on frame 0 before the 5,043-sutra cloud catalog loads.
 */
export const CBETA_THEATER_STARTER_ITEMS: readonly CanonCatalogItem[] = [
  { id: 'T08n0251', collection: 'T', vol: 'T08', title: '般若波羅蜜多心經', byline: '唐 玄奘譯', dharani: 1, chars: 268 },
  { id: 'T08n0235', collection: 'T', vol: 'T08', title: '金剛般若波羅蜜經', byline: '姚秦 鳩摩羅什譯', dharani: 0, chars: 5176 },
  { id: 'T12n0366', collection: 'T', vol: 'T12', title: '佛說阿彌陀經', byline: '姚秦 鳩摩羅什譯', dharani: 1, chars: 1858 },
  { id: 'T09n0262', collection: 'T', vol: 'T09', title: '妙法蓮華經', byline: '姚秦 鳩摩羅什譯', dharani: 6, chars: 69777 },
  { id: 'T13n0412', collection: 'T', vol: 'T13', title: '地藏菩薩本願經', byline: '唐 實叉難陀譯', dharani: 0, chars: 18426 },
  { id: 'T14n0450', collection: 'T', vol: 'T14', title: '藥師琉璃光如來本願功德經', byline: '唐 玄奘譯', dharani: 1, chars: 5718 },
  { id: 'T19n0945', collection: 'T', vol: 'T19', title: '大佛頂如來密因修證了義諸菩薩萬行首楞嚴經', byline: '唐 般剌蜜諦譯', dharani: 1, chars: 62156 },
  { id: 'T12n0360', collection: 'T', vol: 'T12', title: '佛說無量壽經', byline: '曹魏 康僧鎧譯', dharani: 0, chars: 17565 },
  { id: 'T14n0475', collection: 'T', vol: 'T14', title: '維摩詰所說經', byline: '姚秦 鳩摩羅什譯', dharani: 0, chars: 26412 },
  { id: 'T10n0279', collection: 'T', vol: 'T10', title: '大方廣佛華嚴經', byline: '唐 實叉難陀譯', dharani: 4, chars: 583200 },
  { id: 'T17n0842', collection: 'T', vol: 'T17', title: '大方廣圓覺修多羅了義經', byline: '唐 佛陀多羅譯', dharani: 0, chars: 11260 },
  { id: 'T48n2008', collection: 'T', vol: 'T48', title: '六祖大師法寶壇經', byline: '元 宗寶編', dharani: 0, chars: 21580 },
];

/**
 * Lightweight synchronous conversion of a CBETA `CanonCatalogItem` into a `DharaniEntry`
 * suitable for Douyin Video Card feeds (zero heavy dependencies so `TheaterFastBoot` stays tiny).
 */
export function buildLightweightCanonCardEntry(item: CanonCatalogItem): DharaniEntry {
  const snippet = (CBETA_STARTER_SNIPPETS[item.id] || '').trim();
  const notes = item.chars
    ? `全卷约 ${item.chars.toLocaleString()} 字${item.dharani > 0 ? ` · 含陀罗尼 ${item.dharani} 段` : ''}`
    : `CBETA 权威原典（${item.id}）`;
  return {
    id: `canon-scripture-${item.id}`,
    titleZh: `《${item.title}》`,
    titleSanskritIast: item.id,
    titleEnglish: `${item.id} · CBETA Chinese Buddhist Canon`,
    categoryId: 'prajna-sutra-hrdaya',
    taishoNo: item.id,
    translatorZh: item.byline || 'CBETA 电子佛典协会精校原典',
    sutraSourceZh: `CBETA 藏经全文库 · ${item.id}`,
    deityZh: '汉传佛经原典',
    meritsAndSummaryZh:
      snippet || `CBETA 大正藏原典《${item.title}》（${item.id}）· ${notes}`,
    recitationTipsZh: '佛经传统审音正读（般若 bō rě、南無 nā mó、王舍 wáng shè、降伏 xiáng fú）。',
    provenance: {
      sourceType: 'CBETA-XML-P5',
      databaseId: 'cbeta_canon',
      databaseBadgeZh: `CBETA · ${item.id}`,
      editionCitation: `CBETA ${item.id} 《${item.title}》`,
      cbetaId: item.id,
      cbetaOnlineUrl: `https://cbetaonline.dila.edu.tw/zh/${item.id}`,
      rawSnippet: snippet || undefined,
      manuscriptNotesZh: notes,
    },
    verses: [],
  };
}

/**
 * Extracts a synchronous Frame-0 cover image preview from catalog stub metadata or inline URLs
 * without waiting for remote IIIF manifest waterfalls.
 */
export function getInstantCoverPreview(entry: DharaniEntry): {
  imageUrl: string;
  folioCount: number;
} | null {
  const stub = getCatalogStubHint(entry);
  if (stub?.coverImageUrl && /^https?:\/\//i.test(stub.coverImageUrl)) {
    return {
      imageUrl: stub.coverImageUrl,
      folioCount: Math.max(1, stub.folioCount ?? 1),
    };
  }
  const rawUrl = entry.provenance?.gretilRawUrl || '';
  if (/\.(?:jpe?g|png|webp)(?:$|[?#])/i.test(rawUrl) || /\/default\.jpg(?:$|[?#])/i.test(rawUrl)) {
    return { imageUrl: rawUrl, folioCount: Math.max(1, stub?.folioCount ?? 1) };
  }
  return null;
}

/**
 * Checks whether an entry is associated with real, loadable manuscript or iconography image folios
 * (IIIF manifests, SAT Zuzoubu plates, Kokusho/RMDA/Toyo Bunko Kanjur/UTokyo/CUDL/OTDO Gallica scans).
 * Strictly excludes text-only catalog XML (DB11 IDP), non-digitized union catalogs, PDFs, and
 * rights-reserved/link-only records so 图卷画册 never shows empty placeholder cards.
 */
export function hasAssociatedImageFolios(entry: DharaniEntry): boolean {
  const stub = getCatalogStubHint(entry);
  if (stub?.coverImageUrl || (stub?.folioCount && stub.folioCount > 0)) {
    return true;
  }

  const dbId = resolveEntryDatabaseId(entry);
  const id = entry.id || '';
  const rawUrl = entry.provenance?.gretilRawUrl || stub?.manifestUrl || '';
  const onlineUrl = entry.provenance?.cbetaOnlineUrl || '';
  const badge = entry.provenance?.databaseBadgeZh || '';

  if (dbId === 'db24_jp_iiif_manuscripts') {
    if (
      id.startsWith('db24-kokusho-catalog-') ||
      id.startsWith('db24-rmda-cseas-') ||
      id.startsWith('db24-tb-taisho-') ||
      id.startsWith('db24-tb-repo-') ||
      id.startsWith('db24-ryukoku-')
    ) {
      return false;
    }
    return (
      /^db24-kokusho-\d+/.test(id) ||
      id.startsWith('db24-rmda-RB') ||
      id.startsWith('db24-tb-kanjur-') ||
      id.startsWith('db24-tb-dsr-') ||
      /manifest|iiif/i.test(rawUrl)
    );
  }
  if (dbId === 'db14_utokyo_skt') {
    return id.startsWith('db14-utokyo-ms-') || id.startsWith('cat5-db14-ms-') || /iiif|skt2020|manifest/i.test(rawUrl);
  }
  if (dbId === 'db23_sat_iconography_hbg') {
    if (id.startsWith('db23-hbg-') || id.startsWith('db23-inbuds-')) return false;
    return (
      id.startsWith('db23-zuzo-') ||
      id.startsWith('db23-omeka-') ||
      /zuzoubu|manifest|iiif/i.test(`${rawUrl} ${onlineUrl}`)
    );
  }
  if (dbId === 'db13_jp_mikkyo_siddham') {
    return id.startsWith('db13-sat-zuzo-vol-') || /zuzoubu|zuzo|图像部|図像部/i.test(`${id} ${rawUrl} ${badge} ${entry.titleZh}`);
  }
  if (dbId === 'db7_cudl_hidas') {
    return id.startsWith('db7-cudl-ms-') || /cudl\.lib\.cam\/iiif|images\.lib\.cam/i.test(`${rawUrl} ${onlineUrl}`);
  }
  if (dbId === 'db27_otdo_dunhuang') {
    if (id === 'db27-otdo-full-catalog-438' || id.startsWith('db27-otdo-insc_')) {
      return false;
    }
    return /gallica\.bnf\.fr|data\.idp\.bl\.uk|manifest|\/iiif/i.test(
      `${rawUrl} ${onlineUrl} ${entry.provenance?.rawSnippet || ''}`
    );
  }
  if (dbId === 'db11_idp_dunhuang') {
    // DB11 IDP records contain diplomatic transliteration XML without image URLs; only treat as image-folio if an explicit IIIF/image URL exists
    return IMAGE_URL_HINT_RE.test(rawUrl);
  }
  return IMAGE_URL_HINT_RE.test(rawUrl);
}

/**
 * Checks whether an entry has structured mantra/dhāraṇī verse rows (Sanskrit/Siddhaṃ/IAST
 * or classical Chinese transliteration dhāraṇī rows) suitable for the multi-column Mantra Stage.
 */
export function isChantableMantraCard(entry: DharaniEntry): boolean {
  const dbId = resolveEntryDatabaseId(entry);
  if (dbId === 'db25_koryo_tripitaka') return false;
  // Strict provenance (Option B): entries whose original witness is Classical Chinese
  // without complete original Sanskrit/Siddhaṃ (not authorized Fangshan stone reconstructions)
  // are Classical Chinese scriptures/dhāraṇīs (`han-sutra`), never derived Sanskrit mantra cards.
  if (isStrictClassicalChineseOnlyEntry(entry) || isStrictClassicalChineseOnlyStub(entry)) {
    return false;
  }
  if (entry.verses.length > 0) {
    if (canChantDharaniEntry(entry)) return true;
    for (let i = 0; i < Math.min(entry.verses.length, 6); i++) {
      const v = entry.verses[i];
      if (!v) continue;
      if (
        (v.iast && v.iast.trim()) ||
        (v.siddhamOriginal && v.siddhamOriginal.trim()) ||
        (v.devanagariOriginal && v.devanagariOriginal.trim()) ||
        (v.diplomaticOriginal && v.diplomaticOriginal.trim())
      ) {
        return true;
      }
    }
    return false;
  }
  const stub = getCatalogStubHint(entry);
  return Boolean(stub && stub.verseCount > 0 && stub.hasSanskrit);
}

/**
 * Primary hydration-invariant classifier deciding which Douyin Video Card experience
 * an entry renders both on Discovery Home and in the Fullscreen Cinema Stage.
 */
export function resolveTheaterCardKind(entry: DharaniEntry): TheaterCardKind {
  const dbId = resolveEntryDatabaseId(entry);

  // 1. CBETA Full Canon & Koryo Tripitaka are Classical Chinese Sutra cards
  //    (unless an explicitly hydrated CBETA dharani extraction is opened directly with chantable Sanskrit verses)
  if (dbId === 'cbeta_canon' || entry.id.startsWith('canon-scripture-')) {
    if (entry.verses.length > 0 && canChantDharaniEntry(entry)) {
      return 'mantra';
    }
    return 'han-sutra';
  }
  if (dbId === 'db25_koryo_tripitaka') {
    return 'han-sutra';
  }

  // 1b. Strict Classical-Chinese-only entries (DB2 Taishō ancient dhāraṇīs, F28n1072 preface,
  //     Kanripo / Dunhuang Classical Chinese texts) render as native Classical Chinese cards
  //     so derived Siddhaṃ/IAST never leaks onto their playback stage.
  if (isStrictClassicalChineseOnlyEntry(entry) || isStrictClassicalChineseOnlyStub(entry)) {
    return 'han-sutra';
  }

  // 2. Pure image/manuscript/iconography records without structured mantra verses -> 'image-folio'
  //    Derge Kangyur/Tengyur texts (db26_bdrc_openpecha + work ID) stay on the Tibetan chanting stage
  //    with their BDRC IIIF folios accessible via the 高清图卷 toggle.
  const isDergeTibetanText =
    dbId === 'db26_bdrc_openpecha' && Boolean(extractWorkIdFromEntryId(entry.id));
  const chantable = isChantableMantraCard(entry);
  const hasFolios = hasAssociatedImageFolios(entry);
  if (hasFolios && !chantable && !isDergeTibetanText) {
    return 'image-folio';
  }

  // 3. Structured mantra/dhāraṇī verse entries keep the flagship Mantra Cinema Stage
  if (chantable) {
    return 'mantra';
  }

  // 4. Zero-verse Classical Chinese scriptures / ritual treatises -> 'han-sutra'
  const dbMeta = getDatabaseMeta(dbId);
  if (dbMeta.primaryLanguage === 'chinese') {
    return 'han-sutra';
  }
  if (
    (dbId === 'db13_jp_mikkyo_siddham' || dbId === 'db23_sat_iconography_hbg') &&
    !hasFolios &&
    HAN_CHAR_RE.test(entry.titleZh)
  ) {
    return 'han-sutra';
  }

  // 5. All other non-chantable databases (DB6 SARIT, DB10 ALL-NIBS, DB18 NGMCP, DB19 TITUS,
  //    DB20 Lexicons, DB21 Gandhari, DB26 Tengyur, DB28 Lotsawa, etc.) -> 'source-text'
  return 'source-text';
}

export function resolveTheaterCardMeta(entry: DharaniEntry): TheaterCardKindMeta {
  const kind = resolveTheaterCardKind(entry);
  const dbId = resolveEntryDatabaseId(entry);
  const dbMeta = getDatabaseMeta(dbId);
  const hasImageFolios = hasAssociatedImageFolios(entry);

  if (kind === 'mantra') {
    return {
      kind,
      badgeZh: hasImageFolios ? '梵音 · 附高清图卷' : '48kHz 梵音真言',
      shortTagZh: hasImageFolios ? '梵音图卷' : '梵音真言',
      hasImageFolios,
      supportsHanRecitation: false,
      supportsSanskritChant: true,
    };
  }

  if (kind === 'han-sutra') {
    return {
      kind,
      badgeZh: '古汉原典 · 48kHz 正音',
      shortTagZh: '古汉经典',
      hasImageFolios,
      supportsHanRecitation: true,
      supportsSanskritChant: false,
    };
  }

  if (kind === 'image-folio') {
    return {
      kind,
      badgeZh:
        dbId === 'db23_sat_iconography_hbg' || dbId === 'db13_jp_mikkyo_siddham'
          ? '大正图像 · IIIF 高清图卷'
          : dbId === 'db24_jp_iiif_manuscripts'
            ? '古写本 · IIIF 实拍图卷'
            : dbId === 'db7_cudl_hidas' || dbId === 'db14_utokyo_skt'
              ? '贝叶写本 · IIIF 图卷'
              : '古卷档案 · 图像画廊',
      shortTagZh: '图卷画册',
      hasImageFolios: true,
      supportsHanRecitation: dbMeta.primaryLanguage === 'chinese',
      supportsSanskritChant: false,
    };
  }

  const langBadgeMap: Record<typeof dbMeta.primaryLanguage, string> = {
    tibetan: hasImageFolios ? '藏文原典 · 附高清图卷' : '藏文原典 · 48kHz 藏音',
    pali: '巴利圣典 · 原文放映',
    gandhari: '犍陀罗语 · 桦树皮原典',
    sanskrit: '梵文原典 · 文献放映',
    chinese: '汉文文献 · 原典放映',
    multilingual: '多语原典 · 文献放映',
  };

  return {
    kind,
    badgeZh: langBadgeMap[dbMeta.primaryLanguage] || '原典文献',
    shortTagZh:
      dbMeta.primaryLanguage === 'tibetan'
        ? '藏文原典'
        : dbMeta.primaryLanguage === 'gandhari'
          ? '犍陀罗语'
          : dbMeta.primaryLanguage === 'pali'
            ? '巴利圣典'
            : '原典文献',
    hasImageFolios,
    supportsHanRecitation: HAN_CHAR_RE.test(entry.provenance?.rawSnippet || ''),
    supportsSanskritChant: false,
  };
}

/**
 * Extracts a clean, readable short excerpt from any database entry for card cover display
 * BEFORE full cloud hydration or remote source fetching finishes.
 */
export function extractCardOriginalExcerpt(entry: DharaniEntry, maxChars = 110): string {
  const candidates: string[] = [];
  const strictChinese =
    isStrictClassicalChineseOnlyEntry(entry) || isStrictClassicalChineseOnlyStub(entry);

  if (entry.verses.length > 0) {
    const joined = entry.verses
      .slice(0, 4)
      .map((v) =>
        strictChinese
          ? v.classicalTranslitZh?.trim() || ''
          : v.classicalTranslitZh?.trim() ||
            v.diplomaticOriginal?.trim() ||
            v.iast?.trim() ||
            v.meaningZh?.trim() ||
            ''
      )
      .filter(Boolean)
      .join(' ');
    if (joined) candidates.push(joined);
  }
  const rawSnip = entry.provenance?.rawSnippet?.trim() || '';
  if (rawSnip && (!strictChinese || HAN_CHAR_RE.test(rawSnip))) {
    candidates.push(rawSnip);
  }
  if (entry.meritsAndSummaryZh?.trim()) {
    candidates.push(entry.meritsAndSummaryZh.trim());
  }
  if (
    !strictChinese &&
    entry.titleSanskritIast?.trim() &&
    entry.titleSanskritIast !== entry.taishoNo
  ) {
    candidates.push(entry.titleSanskritIast.trim());
  }

  const best = (candidates[0] || entry.sutraSourceZh || entry.titleZh)
    .replace(/\s+/g, ' ')
    .trim();

  if (best.length <= maxChars) return best;
  return `${best.slice(0, maxChars).trim()}…`;
}

/**
 * Groups all 32 databases by user-friendly media cluster for quick discovery filtering.
 */
export const ALL_32_DATABASE_IDS: readonly DatabaseGroupId[] = [
  'cbeta_canon',
  'db1_fangshan',
  'gretil_canon',
  'db2_taisho_ext',
  'db23_sat_iconography_hbg',
  'db24_jp_iiif_manuscripts',
  'db25_koryo_tripitaka',
  'db14_utokyo_skt',
  'db7_cudl_hidas',
  'db11_idp_dunhuang',
  'db13_jp_mikkyo_siddham',
  'db15_shingon_visiblemantra',
  'db16_sanskrit_tantra_ext',
  'db3_dsbc_gretil',
  'db4_84000',
  'db26_bdrc_openpecha',
  'db27_otdo_dunhuang',
  'db28_lotsawa_house',
  'db12_muktabodha_ochs',
  'db5_buddhanexus',
  'db6_sarit',
  'db8_polyglotta',
  'db9_rkts',
  'db10_all_nibs',
  'db17_sadhanamala',
  'db18_ngmcp',
  'db19_titus_cetom',
  'db20_sanskrit_lexicons',
  'db21_gandhari',
  'db22_sanskritdocuments',
  'db29_turfan_silkroad',
  'db30_suttacentral_paritta',
] as const;
