/**
 * src/core/sources/entrySources.ts
 *
 * Universal original-source resolver for EVERY entry across all 12 International Databases (DB1–DB12),
 * CBETA Full Canon (including pure sutras without dhāraṇīs), GRETIL/DSBC Sanskrit witnesses,
 * and curated entries. Guarantees every database entry exposes directly viewable original content.
 */
import type { DharaniEntry } from '../../types/kosaTypes';
import { CITATION_CHECK } from '../../data/kosa-generated/citationCheck';
import {
  cbetaOnlineUrl,
  cbetaXmlUrl,
  citedCanonIds,
  gretilMirrorUrl,
  type CitationCheckRecord,
} from './citationCheck';
import { COVERAGE_VARIANT } from './textAlignment';

export type EntrySourceKind =
  | 'db1-fangshan-record'
  | 'cbeta'
  | 'canon-gz'
  | 'gretil'
  | 'dsbc'
  | 'tei-84000'
  | 'buddhanexus-json'
  | 'tei-sarit'
  | 'cudl-json'
  | 'hidas-edition'
  | 'polyglotta-parallel'
  | 'rkts-etext'
  | 'all-nibs'
  | 'idp-xml'
  | 'cetom-witness'
  | 'dharma-muktabodha'
  | 'ochs-lexicon'
  | 'bkkbooks-yaml'
  | 'sat-zuzo-iiif'
  | 'utokyo-skt-iiif'
  | 'visible-mantra'
  | 'tier4-json'
  | 'tier5-json'
  | 'ngmcp-catalog'
  | 'titus-html'
  | 'gandhari-xml'
  | 'otdo-iiif'
  | 'openpecha-text'
  | 'suttacentral-json'
  | 'turfan-dta'
  | 'kokusho-iiif'
  | 'ritk-koryo'
  | 'witness-inline';

export interface EntrySourceRef {
  kind: EntrySourceKind;
  /** Canonical ID, manuscript pressmark, or file name */
  id: string;
  label: string;
  /** Badge naming the exact database/repository (never mislabeling non-GRETIL URLs) */
  sourceBadgeZh?: string;
  url: string;
  onlineUrl?: string;
  role: 'cited' | 'located' | 'database-original';
  exists: boolean;
  coverage?: number;
  /** Primary language hint for typography ('zh-Hant' | 'sa-Latn' | 'bo' | 'multi') */
  langHint?: 'zh-Hant' | 'sa-Latn' | 'bo' | 'multi';
}

export function toProxiedSourceUrl(rawUrl: string): string {
  if (!rawUrl) return '';
  if (rawUrl.startsWith('/') || rawUrl.startsWith('data:')) return rawUrl;
  return `/source-proxy/?url=${encodeURIComponent(rawUrl)}`;
}

export function citationCheckFor(entry: DharaniEntry): CitationCheckRecord | undefined {
  return CITATION_CHECK[entry.id];
}

function classifyExternalRawUrl(
  rawUrl: string,
  entry: DharaniEntry
): Pick<EntrySourceRef, 'kind' | 'label' | 'sourceBadgeZh' | 'url' | 'onlineUrl' | 'langHint'> {
  const dbId = entry.provenance.databaseId || '';
  const lower = rawUrl.toLowerCase();

  // Tier 5 Global Database Expansion (DB17–DB30)
  if (dbId === 'db17_sadhanamala') {
    return {
      kind: 'tier5-json',
      label: `成就法鬘 Sādhanamālā 原典 (${entry.taishoNo || entry.titleSanskritIast})`,
      sourceBadgeZh: 'DB17 · Sādhanamālā 成就法鬘',
      url: rawUrl,
      onlineUrl: entry.provenance.cbetaOnlineUrl || rawUrl,
      langHint: 'sa-Latn',
    };
  }
  if (dbId === 'db18_ngmcp' || lower.includes('ngmcp')) {
    return {
      kind: 'ngmcp-catalog',
      label: `汉堡 NGMCP 尼泊尔写本档案 (${entry.taishoNo || entry.id})`,
      sourceBadgeZh: 'DB18 · NGMCP 写本叙录',
      url: rawUrl,
      onlineUrl: entry.provenance.cbetaOnlineUrl || rawUrl,
      langHint: 'sa-Latn',
    };
  }
  if (dbId === 'db19_titus_cetom' || lower.includes('titus.uni-frankfurt.de')) {
    return {
      kind: 'titus-html',
      label: `法兰克福 TITUS / CEToM 原典 (${entry.titleSanskritIast || entry.taishoNo})`,
      sourceBadgeZh: 'DB19 · TITUS / CEToM',
      url: rawUrl,
      onlineUrl: entry.provenance.cbetaOnlineUrl || rawUrl,
      langHint: 'sa-Latn',
    };
  }
  if (dbId === 'db20_sanskrit_lexicons') {
    return {
      kind: 'tier5-json',
      label: `科隆梵典 / ITLR / DCS 术语词库 (${entry.titleZh})`,
      sourceBadgeZh: 'DB20 · 科隆/ITLR/DCS',
      url: rawUrl,
      onlineUrl: entry.provenance.cbetaOnlineUrl || rawUrl,
      langHint: 'multi',
    };
  }
  if (dbId === 'db21_gandhari' || lower.includes('gandhari.org')) {
    return {
      kind: 'gandhari-xml',
      label: `Gandhari.org 犍陀罗语早期佛典 (${entry.taishoNo || entry.titleSanskritIast})`,
      sourceBadgeZh: 'DB21 · Gandhari.org',
      url: rawUrl,
      onlineUrl: entry.provenance.cbetaOnlineUrl || rawUrl,
      langHint: 'sa-Latn',
    };
  }
  if (dbId === 'db22_sanskritdocuments' || lower.includes('sanskritdocuments.org')) {
    return {
      kind: 'tier5-json',
      label: `SanskritDocuments.org 佛教梵本 (${entry.titleSanskritIast || entry.titleZh})`,
      sourceBadgeZh: 'DB22 · SanskritDocuments',
      url: rawUrl,
      onlineUrl: entry.provenance.cbetaOnlineUrl || rawUrl,
      langHint: 'sa-Latn',
    };
  }
  if (dbId === 'db23_sat_iconography_hbg') {
    return {
      kind: lower.includes('zuzoubu') ? 'sat-zuzo-iiif' : 'tier5-json',
      label: `SAT 图像标注 / 法宝义林 / INBUDS (${entry.taishoNo || entry.titleZh})`,
      sourceBadgeZh: entry.provenance.databaseBadgeZh || 'DB23 · SAT / 法宝义林',
      url: rawUrl,
      onlineUrl: entry.provenance.cbetaOnlineUrl || rawUrl,
      langHint: 'zh-Hant',
    };
  }
  if (dbId === 'db24_jp_iiif_manuscripts') {
    return {
      kind: 'kokusho-iiif',
      label: `日本国书 / 京大 RMDA / 东洋文库 IIIF 善本 (${entry.taishoNo || entry.titleZh})`,
      sourceBadgeZh: entry.provenance.databaseBadgeZh || 'DB24 · 日本古写本 IIIF',
      url: rawUrl,
      onlineUrl: entry.provenance.cbetaOnlineUrl || rawUrl,
      langHint: 'zh-Hant',
    };
  }
  if (dbId === 'db25_koryo_tripitaka' || lower.includes('kabc.dongguk.edu')) {
    return {
      kind: 'ritk-koryo',
      label: `高丽大藏经再雕本 (${entry.taishoNo || entry.titleZh})`,
      sourceBadgeZh: entry.provenance.databaseBadgeZh || 'DB25 · 高丽大藏经 KABC',
      url: rawUrl,
      onlineUrl: entry.provenance.cbetaOnlineUrl || rawUrl,
      langHint: 'zh-Hant',
    };
  }
  if (dbId === 'db26_bdrc_openpecha') {
    return {
      kind: 'openpecha-text',
      label: `BDRC / OpenPecha 德格丹珠尔与宁玛续 (${entry.taishoNo || entry.titleZh})`,
      sourceBadgeZh: entry.provenance.databaseBadgeZh || 'DB26 · BDRC / OpenPecha',
      url: rawUrl,
      onlineUrl: entry.provenance.cbetaOnlineUrl || rawUrl,
      langHint: 'bo',
    };
  }
  if (dbId === 'db27_otdo_dunhuang' || lower.includes('otdo.aa-ken.jp')) {
    return {
      kind: 'otdo-iiif',
      label: `OTDO 敦煌古藏文写本档案 (${entry.taishoNo || entry.titleZh})`,
      sourceBadgeZh: 'DB27 · OTDO 敦煌古藏文',
      url: rawUrl,
      onlineUrl: entry.provenance.cbetaOnlineUrl || rawUrl,
      langHint: 'bo',
    };
  }
  if (dbId === 'db28_lotsawa_house' || lower.includes('lotsawahouse.org')) {
    return {
      kind: 'tier5-json',
      label: `Lotsawa House 藏梵英三语原典 (${entry.titleZh})`,
      sourceBadgeZh: 'DB28 · Lotsawa House',
      url: rawUrl,
      onlineUrl: entry.provenance.cbetaOnlineUrl || rawUrl,
      langHint: 'multi',
    };
  }
  if (dbId === 'db29_turfan_silkroad') {
    return {
      kind: 'turfan-dta',
      label: `丝路吐鲁番梵文写本残片 (${entry.taishoNo || entry.titleSanskritIast})`,
      sourceBadgeZh: 'DB29 · 吐鲁番写本残片',
      url: rawUrl,
      onlineUrl: entry.provenance.cbetaOnlineUrl || rawUrl,
      langHint: 'sa-Latn',
    };
  }
  if (dbId === 'db30_suttacentral_paritta' || lower.includes('suttacentral.net')) {
    return {
      kind: 'suttacentral-json',
      label: `SuttaCentral 巴利护卫经原典 (${entry.taishoNo || entry.titleSanskritIast})`,
      sourceBadgeZh: 'DB30 · SuttaCentral 巴利护卫经',
      url: rawUrl,
      onlineUrl: entry.provenance.cbetaOnlineUrl || rawUrl,
      langHint: 'multi',
    };
  }

  // Tier 4 Japanese & Extended International Sanskrit Databases (DB13–DB16)
  if (dbId === 'db13_jp_mikkyo_siddham' && lower.includes('zuzoubu')) {
    return {
      kind: 'sat-zuzo-iiif',
      label: `东京大学 SAT 大正图像部图录 (${entry.taishoNo})`,
      sourceBadgeZh: 'DB13 · SAT图像部 IIIF',
      url: rawUrl,
      onlineUrl: entry.provenance.cbetaOnlineUrl || 'https://dzkimgs.l.u-tokyo.ac.jp/SATi/images.php',
      langHint: 'zh-Hant',
    };
  }
  if (dbId === 'db14_utokyo_skt' || lower.includes('iiif/skt2020')) {
    return {
      kind: 'utokyo-skt-iiif',
      label: `东京大学综合图书馆梵文写本 (${entry.taishoNo})`,
      sourceBadgeZh: 'DB14 · 东大梵文写本 IIIF',
      url: rawUrl,
      onlineUrl: entry.provenance.cbetaOnlineUrl || 'https://iiif.dl.itc.u-tokyo.ac.jp/repo/s/skt/',
      langHint: 'sa-Latn',
    };
  }
  if (dbId === 'db15_shingon_visiblemantra' && lower.includes('visiblemantra.org')) {
    return {
      kind: 'visible-mantra',
      label: `Visible Mantra 悉昙真言原典 (${entry.titleZh})`,
      sourceBadgeZh: 'DB15 · Visible Mantra 原文',
      url: rawUrl,
      onlineUrl: rawUrl,
      langHint: 'sa-Latn',
    };
  }
  if (dbId === 'db16_sanskrit_tantra_ext') {
    if (lower.includes('dsbcproject.org')) {
      return {
        kind: 'dsbc',
        label: `尼泊尔 DSBC 密续/成就法原典 (${entry.titleSanskritIast})`,
        sourceBadgeZh: 'DB16 · DSBC 密续原文',
        url: rawUrl,
        onlineUrl: rawUrl,
        langHint: 'sa-Latn',
      };
    }
    if (lower.includes('dharmamitra')) {
      return {
        kind: entry.id.startsWith('cat5-db16-') ? 'tier5-json' : 'tier4-json',
        label: `DharmaMitra 学界校勘梵本 (${entry.titleSanskritIast})`,
        sourceBadgeZh: 'DB16 · 学界校勘梵本',
        url: entry.id.startsWith('cat5-db16-')
          ? rawUrl
          : '/data/tier4/db16_sanskrit_tantra_ext.json',
        onlineUrl: 'https://dharmamitra.org/',
        langHint: 'sa-Latn',
      };
    }
    return {
      kind: 'gretil',
      label: `GRETIL TEI 梵文原典 (${entry.provenance.gretilFile || entry.titleSanskritIast})`,
      sourceBadgeZh: 'DB16 · GRETIL TEI 原文',
      url: rawUrl,
      onlineUrl: entry.provenance.cbetaOnlineUrl || rawUrl,
      langHint: 'sa-Latn',
    };
  }

  // Check explicit databaseId FIRST for DB10 so ALL-NIBS Newar entries citing DSBC URLs keep DB10 identity
  if (dbId === 'db10_all_nibs' || lower.includes('asianlegacylibrary.org')) {
    return {
      kind: 'all-nibs',
      label: `ALL-NIBS 尼泊尔梵文写本原典 (${entry.taishoNo})`,
      sourceBadgeZh: 'DB10 · ALL-NIBS 写本原文',
      url: rawUrl,
      onlineUrl: 'https://library.asianlegacylibrary.org/',
      langHint: 'sa-Latn',
    };
  }
  if (dbId === 'db3_dsbc_gretil' || lower.includes('dsbcproject.org')) {
    return {
      kind: 'dsbc',
      label: `尼泊尔 DSBC 梵文原典 (${entry.taishoNo || 'DSBC'})`,
      sourceBadgeZh: 'DB3 · 尼泊尔 DSBC 原文',
      url: rawUrl,
      onlineUrl: rawUrl,
      langHint: 'sa-Latn',
    };
  }
  if (dbId === 'db4_84000' || lower.includes('84000/data-tei')) {
    return {
      kind: 'tei-84000',
      label: `84000 甘珠尔开放 TEI 原典 (${entry.taishoNo || 'Toh'})`,
      sourceBadgeZh: 'DB4 · 84000 TEI 原文',
      url: rawUrl,
      onlineUrl: entry.provenance.cbetaOnlineUrl || 'https://read.84000.co/',
      langHint: 'multi',
    };
  }
  if (dbId === 'db5_buddhanexus' || lower.includes('buddhanexus') || lower.includes('dharmamitra')) {
    return {
      kind: 'buddhanexus-json',
      label: `BuddhaNexus 分词梵本全文 (${entry.provenance.gretilFile || entry.taishoNo})`,
      sourceBadgeZh: 'DB5 · BuddhaNexus 梵本原文',
      url: rawUrl,
      onlineUrl: 'https://buddhanexus.net/',
      langHint: 'sa-Latn',
    };
  }
  if (dbId === 'db6_sarit' || lower.includes('sarit-corpus') || lower.includes('/sarit/')) {
    return {
      kind: 'tei-sarit',
      label: `SARIT 印度学 TEI-P5 校勘全文 (${entry.provenance.gretilFile || entry.titleSanskritIast})`,
      sourceBadgeZh: 'DB6 · SARIT 密续原文',
      url: rawUrl,
      onlineUrl: rawUrl,
      langHint: 'sa-Latn',
    };
  }
  if (dbId === 'db7_cudl_hidas' || lower.includes('cudl.lib.cam.ac.uk')) {
    return {
      kind: 'cudl-json',
      label: `剑桥大学 CUDL 贝叶经馆藏原典 (${entry.taishoNo})`,
      sourceBadgeZh: 'DB7 · 剑桥 CUDL 贝叶经原文',
      url: rawUrl,
      onlineUrl: entry.provenance.cbetaOnlineUrl || rawUrl,
      langHint: 'sa-Latn',
    };
  }
  if (dbId === 'db9_rkts' || lower.includes('rkts.org')) {
    return {
      kind: 'rkts-etext',
      label: `维也纳 rKTs 德格版甘珠尔电子原典 (${entry.taishoNo})`,
      sourceBadgeZh: 'DB9 · 维也纳 rKTs 原文',
      url: rawUrl,
      onlineUrl: rawUrl.replace(/^http:/i, 'https:'),
      langHint: 'bo',
    };
  }
  if (lower.includes('idp.bbaw.de') || entry.id.startsWith('db11-idp-')) {
    return {
      kind: 'idp-xml',
      label: `IDP 丝绸之路西域写卷原典 (${entry.taishoNo})`,
      sourceBadgeZh: 'DB11 · IDP 西域写卷原文',
      url: rawUrl,
      onlineUrl: entry.provenance.cbetaOnlineUrl,
      langHint: 'sa-Latn',
    };
  }
  if (dbId === 'db12_muktabodha_ochs' || lower.includes('tokushige-koyasan')) {
    return {
      kind: 'dharma-muktabodha',
      label: `${entry.provenance.databaseBadgeZh || 'DB12 · 密续校勘本'} 原文全文`,
      sourceBadgeZh: entry.provenance.databaseBadgeZh || 'DB12 · DHARMA/Muktabodha 原文',
      url: rawUrl,
      onlineUrl: rawUrl,
      langHint: 'sa-Latn',
    };
  }

  const fileLabel = entry.provenance.gretilFile || rawUrl.split('/').pop() || rawUrl;
  return {
    kind: 'gretil',
    label: `GRETIL 梵文原典 ${fileLabel}`.trim(),
    sourceBadgeZh: 'GRETIL 梵文原文',
    url: gretilMirrorUrl(rawUrl),
    onlineUrl: gretilPageUrl(rawUrl),
    langHint: 'sa-Latn',
  };
}

export function collectEntrySources(entry: DharaniEntry): EntrySourceRef[] {
  const check = citationCheckFor(entry);
  const out: EntrySourceRef[] = [];
  const add = (r: EntrySourceRef) => {
    if (!out.some((o) => o.kind === r.kind && o.id === r.id)) out.push(r);
  };
  const coverageOf = (id: string) => check?.cited.find((c) => c.id === id);

  const dbId = entry.provenance.databaseId || '';
  const isGretilCanon = entry.categoryId === 'gretil-canonical' || entry.id.startsWith('gretil-');
  const isDb13CbetaSiddham = dbId === 'db13_jp_mikkyo_siddham' && entry.id.startsWith('db13-taisho-sd-');
  const isNonCbetaPrimaryDb =
    isGretilCanon ||
    (Boolean(dbId) && dbId !== 'db1_fangshan' && dbId !== 'db2_taisho_ext' && !isDb13CbetaSiddham);

  const addNativeDatabaseSources = () => {
    if (dbId === 'db1_fangshan') {
      add({
        kind: 'db1-fangshan-record',
        id: entry.id,
        label: `DB1 · 房山石经本条库藏原文 (${entry.taishoNo})`,
        sourceBadgeZh: 'DB1 · 房山石经本条原文',
        url: '/data/tier1/db1_fangshan.json',
        onlineUrl: entry.provenance.cbetaOnlineUrl || 'https://cbetaonline.dila.edu.tw/zh/F28n1071',
        role: 'database-original',
        exists: true,
        langHint: 'zh-Hant',
      });
    }

    if (
      dbId === 'db13_jp_mikkyo_siddham' &&
      (entry.id.startsWith('db13-kanripo-') || entry.id.startsWith('cat5-db13-'))
    ) {
      add({
        kind: 'bkkbooks-yaml',
        id: `${entry.id}-kanripo`,
        label: `Kanripo / SAT 日本密教原典 (${entry.taishoNo})`,
        sourceBadgeZh: 'DB13 · Kanripo 日本密教原文',
        url: entry.provenance.cbetaRawXmlUrl || '/data/tier4/db13_jp_mikkyo_siddham.json',
        onlineUrl: entry.provenance.cbetaOnlineUrl || 'https://21dzk.l.u-tokyo.ac.jp/SAT/',
        role: 'database-original',
        exists: true,
        langHint: 'zh-Hant',
      });
    }

    if (dbId === 'db15_shingon_visiblemantra' && entry.id.startsWith('db15-jp-shingon-')) {
      add({
        kind: 'tier4-json',
        id: entry.id,
        label: `日本真言宗/台密悉昙对勘档案 (${entry.taishoNo})`,
        sourceBadgeZh: 'DB15 · 日本真言悉昙原典',
        url: '/data/tier4/db15_shingon_visiblemantra.json',
        onlineUrl: entry.provenance.cbetaOnlineUrl,
        role: 'database-original',
        exists: true,
        langHint: 'multi',
      });
    }

    const g = entry.provenance.gretilRawUrl;
    if (g) {
      const classified = classifyExternalRawUrl(g, entry);
      add({
        kind: classified.kind,
        id: entry.provenance.gretilFile || g.split('/').pop() || entry.id,
        label: classified.label,
        sourceBadgeZh: classified.sourceBadgeZh,
        url: classified.url,
        onlineUrl: classified.onlineUrl,
        role: isNonCbetaPrimaryDb ? 'database-original' : 'cited',
        exists: true,
        coverage:
          classified.kind === 'gretil' && check?.sanskrit?.best?.cited
            ? check.sanskrit.best.coverage
            : undefined,
        langHint: classified.langHint,
      });
    } else if (/^db(?:1[7-9]|2\d|30)_/.test(dbId)) {
      const classified = classifyExternalRawUrl(entry.provenance.cbetaOnlineUrl || `inline://${entry.id}`, entry);
      add({
        kind: classified.kind,
        id: `${entry.id}-native`,
        label: classified.label,
        sourceBadgeZh: classified.sourceBadgeZh,
        url: classified.url,
        onlineUrl: classified.onlineUrl,
        role: 'database-original',
        exists: true,
        langHint: classified.langHint,
      });
    }

    if (dbId === 'db7_cudl_hidas' && entry.id.startsWith('db7-hidas-')) {
      add({
        kind: 'hidas-edition',
        id: entry.id,
        label: `剑桥 Hidas 贝叶经校勘全文 (${entry.titleSanskritIast})`,
        sourceBadgeZh: 'DB7 · 剑桥 Hidas 校勘原文',
        url: '/data/tier23/db7_cudl_hidas.json',
        onlineUrl: entry.provenance.cbetaOnlineUrl || 'https://cudl.lib.cam.ac.uk/',
        role: 'database-original',
        exists: true,
        langHint: 'sa-Latn',
      });
    } else if (dbId === 'db8_polyglotta' || entry.id.startsWith('db8-polyglotta-')) {
      add({
        kind: 'polyglotta-parallel',
        id: entry.id,
        label: `奥斯陆 Bibliotheca Polyglotta 四语平行原典全文`,
        sourceBadgeZh: 'DB8 · 奥斯陆多语对勘原文',
        url: '/data/tier23/db8_polyglotta.json',
        onlineUrl: entry.provenance.cbetaOnlineUrl || 'https://www2.hf.uio.no/polyglotta/',
        role: 'database-original',
        exists: true,
        langHint: 'multi',
      });
    } else if (dbId === 'db11_idp_dunhuang' && entry.id.startsWith('db11-cetom-')) {
      add({
        kind: 'cetom-witness',
        id: entry.id,
        label: `维也纳 CEToM 西域婆罗谜残卷逐行外交释读全文`,
        sourceBadgeZh: 'DB11 · CEToM 西域残卷原文',
        url: '/data/tier23/db11_idp_dunhuang.json',
        onlineUrl: entry.provenance.cbetaOnlineUrl || 'https://cetom.univie.ac.at/',
        role: 'database-original',
        exists: true,
        langHint: 'sa-Latn',
      });
    } else if (dbId === 'db12_muktabodha_ochs' && entry.id.startsWith('db12-ochs-')) {
      add({
        kind: 'ochs-lexicon',
        id: entry.id,
        label: `牛津大学 OCHS 种子字隐语辞书全本颂文`,
        sourceBadgeZh: 'DB12 · 牛津 OCHS 梵本原文',
        url: '/data/tier23/db12_muktabodha_ochs.json',
        onlineUrl: entry.provenance.cbetaOnlineUrl || 'https://ochs-database.netlify.app/',
        role: 'database-original',
        exists: true,
        langHint: 'sa-Latn',
      });
    }
  };

  // For DB1 and all non-CBETA databases (GRETIL, DB3..DB30), put the entry's OWN database original
  // record FIRST so the Original tab always shows THIS database's authentic content rather than
  // jumping to a separate Chinese CBETA sutra!
  if (dbId === 'db1_fangshan' || isNonCbetaPrimaryDb) {
    addNativeDatabaseSources();
  }

  // 1. Auto-located CBETA canonical witness (for hand-authored curated entries in CITATION_CHECK)
  if (!isNonCbetaPrimaryDb && check?.best && !check.best.cited && check.best.coverage >= COVERAGE_VARIANT) {
    add({
      kind: 'cbeta',
      id: check.best.id,
      label: `${check.best.title} (${check.best.id})`,
      sourceBadgeZh: 'CBETA 代码定位原典',
      url: cbetaXmlUrl(check.best.id),
      onlineUrl: cbetaOnlineUrl(check.best.id),
      role: 'located',
      exists: true,
      coverage: check.best.coverage,
      langHint: 'zh-Hant',
    });
  }

  // 2. Cited CBETA Canon IDs (skip false Korean-canon regex match on BuddhaNexus K12n2949u IDs & Kanripo T75–T84 works!)
  if (
    dbId !== 'db5_buddhanexus' &&
    !entry.id.startsWith('db13-kanripo-') &&
    !entry.id.startsWith('cat5-db13-')
  ) {
    const cited = citedCanonIds(entry);
    if (check?.best?.cited) {
      cited.sort((a, b) => (a === check.best!.id ? -1 : b === check.best!.id ? 1 : 0));
    }
    for (const id of cited) {
      const c = coverageOf(id);
      const customRaw =
        id === entry.provenance.cbetaId ? entry.provenance.cbetaRawXmlUrl : undefined;
      const isYamlUrl = Boolean(customRaw && /\.ya?ml$/i.test(customRaw));

      add({
        kind: 'cbeta',
        id,
        label:
          id === entry.provenance.cbetaId && entry.sutraSourceZh
            ? `${entry.sutraSourceZh}`
            : `CBETA 藏经原文 ${id}`,
        sourceBadgeZh: id.startsWith('F')
          ? `CBETA 房山整卷 (${id})`
          : isNonCbetaPrimaryDb
          ? `参校汉译经文 (${id})`
          : `CBETA 藏经 (${id})`,
        url: !isYamlUrl && customRaw ? customRaw : cbetaXmlUrl(id),
        onlineUrl: cbetaOnlineUrl(id),
        role: 'cited',
        exists: c ? c.inCbeta : true,
        coverage: c?.coverage,
        langHint: 'zh-Hant',
      });

      if (isYamlUrl && customRaw) {
        add({
          kind: 'bkkbooks-yaml',
          id: `${id}-yaml`,
          label: `东密/台密悉昙章疏校本 (${id})`,
          sourceBadgeZh: 'DB2 · 悉昙部校本',
          url: customRaw,
          onlineUrl: cbetaOnlineUrl(id),
          role: 'database-original',
          exists: true,
          langHint: 'zh-Hant',
        });
      }
    }
  }

  // For curated / DB2 entries, add external/native database sources after primary CBETA source
  if (dbId !== 'db1_fangshan' && !isNonCbetaPrimaryDb) {
    addNativeDatabaseSources();
  }

  // 4. Auto-located GRETIL Sanskrit witness
  const sb = check?.sanskrit?.best;
  if (sb && !sb.cited && sb.url && sb.coverage >= COVERAGE_VARIANT) {
    add({
      kind: 'gretil',
      id: sb.id,
      label: `GRETIL 梵文原典 ${sb.id}`,
      sourceBadgeZh: 'GRETIL 代码定位梵本',
      url: sb.url,
      onlineUrl: gretilPageUrl(sb.url),
      role: 'located',
      exists: true,
      coverage: sb.coverage,
      langHint: 'sa-Latn',
    });
  }

  // 5. Guaranteed universal fallback so 100% of entries in EVERY database have readable original text
  if (out.length === 0 || out.every((s) => !s.exists)) {
    add({
      kind: 'witness-inline',
      id: `${entry.id}-witness`,
      label: `${entry.provenance.databaseBadgeZh || entry.taishoNo || '本库'} 库藏原典录文`,
      sourceBadgeZh: entry.provenance.databaseBadgeZh || '库藏原文录文',
      url: `inline://${entry.id}`,
      onlineUrl: entry.provenance.cbetaOnlineUrl,
      role: 'database-original',
      exists: true,
      langHint: 'multi',
    });
  }

  return out;
}

function gretilPageUrl(u: string): string {
  return u.replace(
    /^https:\/\/raw\.githubusercontent\.com\/INDOLOGY\/GRETIL-mirror\/[^/]+\/gretil\.sub\.uni-goettingen\.de\//,
    'https://gretil.sub.uni-goettingen.de/'
  );
}
