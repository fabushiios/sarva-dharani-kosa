// AUTO-GENERATED LOSSLESS PROJECTION BY scripts/fetch-tier5-silkroad-pali.mjs
// Source: public/data/tier5/db29_turfan_silkroad.json (1:1 lossless, ZERO array truncation, compact multiline parts <= 3 MiB)
import { DB29_TURFAN_SF_PART_1 } from './tier5SilkRoadPaliDb29PartSf1';
import { DB29_TURFAN_SF_PART_2 } from './tier5SilkRoadPaliDb29PartSf2';
import { DB29_TURFAN_SF_PART_3 } from './tier5SilkRoadPaliDb29PartSf3';
import { DB29_GRETIL_TURFAN_PART_1 } from './tier5SilkRoadPaliDb29PartGretil1';
import { DB29_GRETIL_TURFAN_PART_2 } from './tier5SilkRoadPaliDb29PartGretil2';

export interface Tier5SourceCoverageItem {
  subSource: string;
  status: 'ingested' | 'partial-license-link-only' | 'replaced-by-mirror' | 'offline-or-pending';
  endpoint: string;
  probeDateUtc: string;
  recordCount: number;
  notes: string;
}

export interface Tier5DatabaseSummaryContract {
  id: string;
  numericId: number;
  priorityTier: 5;
  nameZh: string;
  nameEn: string;
  institution: string;
  websiteUrl: string;
  primaryLanguage: 'sanskrit' | 'chinese' | 'tibetan' | 'pali' | 'gandhari' | 'multilingual';
  licenseSummary: string;
  dataStatus: 'live-ingested' | 'live-catalog-iiif' | 'live-hybrid-with-gaps';
  totalRecordsCount: number;
  mantraEntriesCount: number;
  sourceFiles: string[];
  sourceCoverageManifest: Tier5SourceCoverageItem[];
}

export interface Db29TurfanVerse {
  index: number;
  iast: string;
  meaningZh: string;
  meaningEn: string;
  meaningEnOrigin: 'db-original' | 'derived-reference';
}

export interface Db29Parallels {
  pali: string[];
  chinese: string[];
  sht: string[];
  db30Paritta: string[];
}

export interface Db29TurfanSfRecord {
  id: string;
  uid: string;
  sourceKind: 'sc-data-sf' | 'bilara-data-sf';
  fileName: string;
  titleIast: string;
  titleZh: string;
  editor: string;
  editionCitation: string;
  sourceUrl: string;
  onlineUrl: string;
  englishSourceUrl?: string;
  hasOriginalEnglish: boolean;
  shtRefs: string[];
  parallels: Db29Parallels;
  bilaraReferenceSample?: string[];
  bilaraReferenceCount?: number;
  diplomaticWitness: string;
  verses: Db29TurfanVerse[];
}

export interface Db29GretilTurfanRecord {
  id: string;
  slug: string;
  sourceKind: 'gretil-tei-turfan';
  fileName: string;
  gretilHeaderTitle: string;
  titleIast: string;
  titleZh: string;
  editor: string;
  provenanceRegion: string;
  editionCitation: string;
  sourceUrl: string;
  xmlUrl: string;
  onlineUrl: string;
  hasOriginalEnglish: boolean;
  shtRefs: string[];
  diplomaticWitness: string;
  verses: Db29TurfanVerse[];
}

export interface Db29TurfanSilkRoadCorpus {
  summary: Tier5DatabaseSummaryContract;
  metadata: {
    generatedAtUtc: string;
    probeDateUtc: string;
    sfRecordsCount: number;
    bilaraRecordsCount: number;
    gretilTurfanRecordsCount: number;
    totalUniqueShtRefs: number;
    dedupAudit: {
      existingExclusionCounts: Record<string, number>;
      skippedCandidatesCount: number;
      skippedCandidates: Array<{ fileName: string; titleIast: string; reason: string }>;
    };
  };
  turfanSfRecords: Db29TurfanSfRecord[];
  bilaraSfRecords: Db29TurfanSfRecord[];
  gretilTurfanRecords: Db29GretilTurfanRecord[];
}

export const DB29_TURFAN_SILKROAD_CORPUS: Db29TurfanSilkRoadCorpus = {
  summary: {
  "id": "db29_turfan_silkroad",
  "numericId": 29,
  "priorityTier": 5,
  "nameZh": "DB29 · 絲路吐魯番梵文寫本與中亞殘卷庫（SuttaCentral SF · GRETIL 吐魯番 · BBAW/SWTF）",
  "nameEn": "Silk Road Turfan & Central Asian Sanskrit Fragments (SuttaCentral SF + Deduplicated GRETIL Turfan + BBAW DTA/SWTF Registry)",
  "institution": "SuttaCentral (CC0) · SUB Göttingen GRETIL (Klaus Wille / Turfanforschung) · BBAW / NAWG / TCDH Trier",
  "websiteUrl": "https://suttacentral.net/sf",
  "primaryLanguage": "sanskrit",
  "licenseSummary": "CC0-1.0 (SuttaCentral sc-data & bilara-data) + CC BY-NC-SA 4.0 (GRETIL TEI); BBAW DTA / IDP / SWTF link-only per archival status",
  "dataStatus": "live-hybrid-with-gaps",
  "totalRecordsCount": 107,
  "mantraEntriesCount": 4738,
  "sourceFiles": [
    "public/data/tier5/db29_turfan_silkroad.json"
  ],
  "sourceCoverageManifest": [
    {
      "subSource": "SuttaCentral sc-data Turfan/Central Asian Sanskrit Fragments (html_text/san/sutta/sf)",
      "status": "ingested",
      "endpoint": "https://raw.githubusercontent.com/suttacentral/sc-data/main/html_text/san/sutta/sf/",
      "probeDateUtc": "2026-12-01T10:00:00Z",
      "recordCount": 93,
      "notes": "CC0-1.0 Public Domain. Complete 93/93 Sanskrit fragment HTML files ingested (UID derived strictly from filename, guarding against 27 upstream <article id> mismatches), enriched with sf-name_root-misc-site.json, text_extra_info.json, parallels.json (Pali/Chinese/SHT & 5 direct DB30 Paritta cross-links: sf137↔sn11.3, sf140↔dn20, sf245↔sn46.16, sf258↔an4.67, sf276↔sn2.9), and all 7/7 CC0 English translations (sf89/151/152/154/168/238/259)."
    },
    {
      "subSource": "SuttaCentral bilara-data Turfan Sanskrit Fragments (root/san/sutta/sf)",
      "status": "ingested",
      "endpoint": "https://raw.githubusercontent.com/suttacentral/bilara-data/published/root/san/sutta/sf/",
      "probeDateUtc": "2026-12-01T10:00:00Z",
      "recordCount": 2,
      "notes": "CC0-1.0 Public Domain. Complete 2/2 published bilara-data sf files ingested: sf36_root-san.json + sf36_reference.json (943 MAV section references enriching sf36) and sf276_root-san.json emitted as distinct record db29-bilara-sf276 (Klaus Wille 2004 Śrāvastī recension of Candrasūtra, distinct from Waldschmidt 1970a Campā recension in sc-data/sf276.html; matches GRETIL sa_candrasUtra.txt which is deduplicated out of the GRETIL list)."
    },
    {
      "subSource": "GRETIL TEI Klaus Wille & Silk Road Turfan Sanskrit Editions (Programmatically Deduplicated)",
      "status": "ingested",
      "endpoint": "https://gretil.sub.uni-goettingen.de/gretil/corpustei/transformations/plaintext/",
      "probeDateUtc": "2026-12-01T10:00:00Z",
      "recordCount": 13,
      "notes": "CC BY-NC-SA 4.0. 13 non-duplicate Silk Road/Turfan/Kucha/Gilgit/STT/KST TEI editions (158 unique SHT catalogue sigla extracted, incl. Kucha 5th–6th c. Bower Manuscript Parts VI–VII Mahāmāyūrī-vidyārājñī, apotropaic Nagaropamasūtra, Buddhist Dramatic Fragments KST I, Chandoviciti STT V, Sarvāstivāda Prātimokṣasūtra STT XI, Mātṛceṭa Śatapañcāśatka, and Turfan Beihefte 1/2/6/7). Programmatically deduplicated by filename AND normalized work title against baseline (25), DB3 (16), DB16 (19), gretilAllMantras.ts (297), sc-data/sf (93), and bilara-data sf276 (13 overlapping candidates skipped)."
    },
    {
      "subSource": "BBAW Digitales Turfan-Archiv (turfan.bbaw.de/dta) & Berlin SHT",
      "status": "replaced-by-mirror",
      "endpoint": "https://turfan.bbaw.de/dta/index.html",
      "probeDateUtc": "2026-12-01T10:00:00Z",
      "recordCount": 0,
      "notes": "Live probe HTTP 200 (16,246 B): scanned-image-only FrontPage archive of Middle Iranian/Sogdian/Uyghur MSS (dta/bs/ is Sogdian in Brāhmī, NOT SHT Sanskrit; /dta and /dta/sht/ return HTTP 404). dta_RulesEngl_index.html prohibits redistribution without prior written BBAW/SBB permission. Replaced by open CC0 SuttaCentral sf + deduplicated GRETIL TEI Turfan editions. Hoffmann 1939 Turfan Āṭānāṭikasūtra (KST V) is absent from open text mirrors; its Pali counterpart (dn32) is ingested in DB30."
    },
    {
      "subSource": "IDP British Library / IDP Berlin & Qalamos SHT Manuscript Portals",
      "status": "offline-or-pending",
      "endpoint": "https://idp.bl.uk/ | https://idp.bbaw.de/ | https://www.qalamos.net/",
      "probeDateUtc": "2026-12-01T10:00:00Z",
      "recordCount": 0,
      "notes": "turfan.bbaw.de/idp-berlin.html (HTTP 200) confirms Berlin SHT digitization moved to IDP/Qalamos. Live probe: idp.bl.uk returns HTTP 403 Cloudflare WAF challenge; idp.bbaw.de times out (HTTP 000); www.qalamos.net fails to connect on port 443 (HTTP 000). Preserved as archival reference links."
    },
    {
      "subSource": "SWTF — Sanskrit-Wörterbuch der buddhistischen Texte aus den Turfan-Funden (TCDH Trier / NAWG)",
      "status": "offline-or-pending",
      "endpoint": "https://tcdh.uni-trier.de/de/projekt/retrodigitalisierung-und-digitale-bereitstellung-des-sanskrit-woerterbuchs",
      "probeDateUtc": "2026-12-01T10:00:00Z",
      "recordCount": 0,
      "notes": "Print edition (29 Lieferungen, 1972–2018) is undergoing XML/TEI-LEX-0 retrodigitalization at TCDH Trier (Laufzeit: 2026–2027, HTTP 200 verified) for woerterbuchnetz.de. Live probe of api.woerterbuchnetz.de/open-api/dictionaries confirms SWTF is NOT yet live; swtf.adw-goe.de is NXDOMAIN. Outbound archival links preserved pending CC-BY-SA digital release."
    }
  ]
},
  metadata: {
  "generatedAtUtc": "2026-12-01T13:07:40.819Z",
  "probeDateUtc": "2026-12-01T10:00:00Z",
  "sfRecordsCount": 93,
  "bilaraRecordsCount": 1,
  "gretilTurfanRecordsCount": 13,
  "totalUniqueShtRefs": 162,
  "dedupAudit": {
    "existingExclusionCounts": {
      "baseline": 25,
      "db3UniqueFiles": 16,
      "db16": 19,
      "gretilAllMantras": 297,
      "totalUniqueFiles": 316,
      "totalNormalizedTitles": 362
    },
    "skippedCandidatesCount": 13,
    "skippedCandidates": [
      {
        "fileName": "sa_candrasUtra.txt",
        "titleIast": "Candrasūtra",
        "reason": "exact title collision (\"candrasutra\") -> sc-data/sf276:Candrasūtra"
      },
      {
        "fileName": "sa_dhvajAgrasUtra.txt",
        "titleIast": "Dhvajāgrasūtra",
        "reason": "exact title collision (\"dhvajagrasutra\") -> gretilAllMantras:dhvjgs_pu.htm:Dhvajagrasutra, plain text"
      },
      {
        "fileName": "sa_dazabalasUtra-1-4.txt",
        "titleIast": "Daśabalasūtra 1–4",
        "reason": "title overlap (\"dasabalasutra 1 4\" ~ \"dasabalasutra\") -> gretilAllMantras:dbsu1-4u.htm:Dasabalasutra 1-4"
      },
      {
        "fileName": "sa_vidyAsthAnopamasUtra.txt",
        "titleIast": "Vidyāsthānopamasūtra",
        "reason": "exact title collision (\"vidyasthanopamasutra\") -> gretilAllMantras:vsths_pu.htm:Vidyasthanopamasutra, plain text"
      },
      {
        "fileName": "sa_svAgatasUtra.txt",
        "titleIast": "Svāgatasūtra",
        "reason": "exact title collision (\"svagatasutra\") -> gretilAllMantras:svagata_pu.htm:Svagatasutra, plain text"
      },
      {
        "fileName": "sa_rASTrapAlasUtra.txt",
        "titleIast": "Rāṣṭrapālasūtra",
        "reason": "exact title collision (\"rastrapalasutra\") -> gretilAllMantras:rastrps_tu.htm:Rastrapalasutra, transliteration"
      },
      {
        "fileName": "sa_buddhist-stotras.txt",
        "titleIast": "Buddhist Stotras",
        "reason": "title overlap (\"stotras\" ~ \"stotras i\") -> db3:busto1_u.htm:Buddhist Stotras, I (ed. Jens-Uwe Hartmann)"
      },
      {
        "fileName": "sa_buddhist-yoga-manual.txt",
        "titleIast": "Buddhist Yoga Manual",
        "reason": "exact title collision (\"yoga manual\") -> gretilAllMantras:byogalbu.htm:\"Buddhist Yoga manual\""
      },
      {
        "fileName": "sa_udAnavarga.txt",
        "titleIast": "Udānavarga",
        "reason": "exact title collision (\"udanavarga\") -> gretilAllMantras:udanav_u.htm:Udanavarga"
      },
      {
        "fileName": "sa_kumAralAta-kalpanAmaNDitikA.txt",
        "titleIast": "Kumāralāta: Kalpanāmaṇḍitikā",
        "reason": "exact title collision (\"kumaralata kalpanamanditika\") -> gretilAllMantras:kukalpmu.htm:Kumaralata: Kalpanamanditika"
      },
      {
        "fileName": "sa_fragments-of-prajJApAramitA-texts.txt",
        "titleIast": "Fragments of Prajñāpāramitā texts",
        "reason": "exact title collision (\"fragments of prajnaparamita texts\") -> gretilAllMantras:ppfrag_u.htm:Fragments of Prajnaparamita texts"
      },
      {
        "fileName": "sa_kAzyapaparivartasUtra.txt",
        "titleIast": "Kāśyapaparivartasūtra",
        "reason": "exact title collision (\"kasyapaparivartasutra\") -> gretilAllMantras:kasyparu.htm:Kasyapaparivartasutra"
      },
      {
        "fileName": "sa_vajracchedikA-prajJApAramitA-frag.txt",
        "titleIast": "Vajracchedikā Prajñāpāramitā",
        "reason": "exact title collision (\"vajracchedika prajnaparamita\") -> gretilAllMantras:bsu051_u.htm:Vajracchedika Prajnaparamita"
      }
    ]
  }
},
  turfanSfRecords: [
    ...DB29_TURFAN_SF_PART_1,
    ...DB29_TURFAN_SF_PART_2,
    ...DB29_TURFAN_SF_PART_3,
  ],
  bilaraSfRecords: [
  {
    "id": "db29-bilara-sf276",
    "uid": "sf276-wille",
    "sourceKind": "bilara-data-sf",
    "fileName": "sf276_root-san.json",
    "titleIast": "Candrasūtra (Klaus Wille 2004 Śrāvastī Recension)",
    "titleZh": "《月天子經（舍衛城傳本・Klaus Wille 2004 校本）》吐魯番梵本（與 SN 2.9 平行）",
    "editor": "Klaus Wille (2004)",
    "editionCitation": "SuttaCentral bilara-data (published, CC0) root/san/sutta/sf/sf276_root-san.json — Klaus Wille 2004 Śrāvastī recension (distinct from Waldschmidt 1970a Campā recension in sc-data/sf276.html; matches GRETIL sa_candrasUtra.txt)",
    "sourceUrl": "https://raw.githubusercontent.com/suttacentral/bilara-data/published/root/san/sutta/sf/sf276_root-san.json",
    "onlineUrl": "https://suttacentral.net/sf276/san",
    "hasOriginalEnglish": false,
    "shtRefs": [],
    "parallels": {"pali":["sn2.9"],"chinese":["sa583"],"sht":[],"db30Paritta":["sn2.9"]},
    "diplomaticWitness": "sf276:0.1: Candrasūtra // sf276:1.1: evaṃ mayā śrutam // sf276:1.2: ekasama<supplied>yaṃ bhagavāñ</supplied> śrāvastyāṃ viharati jet<supplied>a</supplied>v<supplied>a</supplied>n<supplied>a</supplied> anāthapiṇḍad<supplied>ā</supplied>r<supplied>ā</supplied>m<supplied>e /</supplied> // sf276:2.1: tena khalu samayena rāhuṇā asurendreṇa sarvaṃ candramaṇḍalam āvṛtam*<supplied>/</supplied> // sf276:3.1: <supplied>atha</supplied> yā devatā tasmiṃ<supplied>ś</supplied> candramaṇḍala adhyuṣitā sā bhītā trast<supplied>ā</supplied> saṃvignā āhṛṣṭaromakūpā yena bhagavāṃs teno<supplied>pajagāma /</supplied> upetya bha<supplied>ga</supplied>v<supplied>a</supplied>tpādau śirasā <supplied>vanditvaikāṃ</supplied>te 'sthād ekāntasthitā sā devatā tasyāṃ velāyāṃ gāthā babhāṣe // // sf276:4.1: buddhavīra namas te 'stu vipramuktāya sarvataḥ // sf276:4.2: saṃbādhapratipannāsmi tasya me śaraṇaṃ bhava : // sf276:5.1: arhantaṃ sugataṃ loke candramāḥ śaraṇaṃ gataḥ // sf276:5.2: rāhoś candramasaṃ muñca buddhā lokānukampakāḥ // // sf276:6.1: bhagavān āha // // sf276:7.1: tamonudaṃ taṃ nabhasi prabhākaraṃ virocanaṃ śukla<supplied>v</supplied>iśuddhavarcasam* // sf276:7.2: rāho ś<supplied>a</supplied>śāṅkaṃ grasa māntarīkṣe praj<supplied>ā</supplied>pr<supplied>a</supplied>dīpaṃ drutam utsṛjainam* // // sf276:8.1: atha rāhuṇā as<supplied>u</supplied>rendreṇa tvaritatvaritaṃ candramaṇḍalam utsṛṣṭam* ⟨/⟩ // sf276:8.2: tataḥ sa<supplied>ṃ</supplied>tvaramāṇo 'sau rāhuś candram avāsṛ<supplied>jat*</supplied> // sf276:8.3: <supplied>saṃsvinnagātro vya</supplied>thitaḥ saṃbhr<supplied>ānta āturo ya</supplied>thā // // sf276:9.1: adrākṣīd baḍir vairocano <supplied>rāhuṇā</supplied> asurendreṇa tvaritatvaritaṃ candr<supplied>a</supplied>maṇḍala<supplied>m utsṛṣṭam* / dṛṣṭvā ca baḍi</supplied>r gāthāṃ babhāṣe // // sf276:10.1: ki<supplied>ṃ</supplied> nu sa<supplied>ṃ</supplied>tv<supplied>aramāṇas</supplied> tv<supplied>aṃ</supplied> rāhuś candraṃ vimuñcasi · // sf276:10.2: saṃsvinnagātro vyathitaḥ saṃ<supplied>bhrānta āturo yathā</supplied> <supplied>//</supplied> // sf276:11.1: <supplied>rāhur avocat* //</supplied> // sf276:12.1: <supplied>sa</supplied>ptadhā me sphalen mūrdhā <supplied>jīvan na sukha</supplied>m āp<supplied>nu</supplied>yāṃ // sf276:12.2: ta<supplied>tra buddh</supplied>ābhigītena muñceyaṃ śaśinaṃ na cet* // sf276:13.1: <supplied>baḍir vairocano 'vocat* /</supplied> // sf276:13.2: x x x x x - - - x x x x madarśi<supplied>nāṃ</supplied> // sf276:13.3: <supplied>teṣāṃ gāthābhigītena rāhuś candraṃ vimuñcati //</supplied> // sf276:14.1: <supplied>candrasūtraṃ samāptam* //</supplied>",
    "verses": [
      {"index":1,"iast":"evaṃ mayā śrutam | ekasamayaṃ bhagavāñ śrāvastyāṃ viharati jetavana anāthapiṇḍadārāme | tena khalu samayena rāhuṇā asurendreṇa sarvaṃ candramaṇḍalam āvṛtam","meaningZh":"如是、如此，由我（具格：如是我闻），闻；一三昧耶，破有相福德光·妙行趣入·最上真言离言说，那罗凝聚，一切，祇树林，给孤独园共喜园；借由彼力、以是因缘，诚然、确实，以三昧耶（本誓、平等契合、时际），清净离诸尘垢·因缘空寂大乐·离诸诤论无诤，无以自在主神明，一切、普皆遍满，月轮曼荼罗，纒","meaningEn":"Thus, in this way, by me, heard One + Samaya, blessedness transcending existence & awakened spiritual movement & supreme ineffable speech, of a man + coagulate, lives, dwells, spends oneʼs time, the grove called Jeta, Anathapindada’s park + O pleasure By that truth, thereby, through that power, indeed, verily, certainly, by/through Samaya, sacred vow, pledge, union, stainless purity free from dust & causal emptiness & spiritual joy & conflict-free peace, non-by/through lord of gods, all, every, complete, moon, covered","meaningEnOrigin":"derived-reference"},
      {"index":2,"iast":"atha yā devatā tasmiṃś candramaṇḍala adhyuṣitā sā bhītā trastā saṃvignā āhṛṣṭaromakūpā yena bhagavāṃs tenopajagāma | upetya bhagavatpādau śirasā vanditvaikāṃte 'sthād ekāntasthitā sā devatā tasyāṃ velāyāṃ gāthā babhāṣe","meaningZh":"尔时、次复吉祥启白，凡彼（阴性关系代词），天神，真如实际·一切诸谛圆满·无我大慈三昧，月轮曼荼罗，法界总持任持·一乘如实之道·六度满行清净，彼、彼圣母（阴性主格），惊疑、怖畏，真如实际·清净离诸尘垢·一切诸谛圆满，烦乱、仓皇，因缘空寂大乐·六度满行清净·断除憍慢执障，借由彼因缘，星宿诸特，借由彼力近去；第一义谛·真如实际·一乘如实之道，破有相福德光·妙行趣入·最上真言离言说，本性寂静止息·清净离诸尘垢·一切诸谛圆满，礼敬赞叹·最上真言离言说，一切诸谛圆满·无住安立·施度调伏，纯立，彼、彼圣母（阴性主格），天神，彼之、其（属格），于时，讽颂，宣说演畅·解脱系缚大力","meaningEn":"Now, thereupon, auspiciously, who, whichever (f.), a god, immutable Suchness & all-pervading truth & auspiciousness & selfless great loving-kindness, moon + Maṇḍala, Dharma-realm retention & supreme vehicle of awakening & perfection of the six pāramitās, she, that, frightened, terrified, afraid of, immutable Suchness & stainless purity free from dust & all-pervading truth & auspiciousness, agitated, flurried, terrified, causal emptiness & spiritual joy & perfection of the six pāramitās & cutting rigid pride, by which, whereby, star + bull, by that truth Ultimate truth & immutable Suchness & supreme vehicle of awakening, blessedness transcending existence & awakened spiritual movement & supreme ineffable speech (imperative seal), primordial tranquil peace & stainless purity free from dust & all-pervading truth & auspiciousness, venerating (vocative invocation), all-pervading truth & auspiciousness & non-abiding equipoise & generosity & self-mastery, pure + standing, she, that, a god, his, of that, in time, gatha, speaking (vocative invocation)","meaningEnOrigin":"derived-reference"},
      {"index":3,"iast":"buddhavīra namas te 'stu vipramuktāya sarvataḥ | saṃbādhapratipannāsmi tasya me śaraṇaṃ bhava | arhantaṃ sugataṃ loke candramāḥ śaraṇaṃ gataḥ | rāhoś candramasaṃ muñca buddhā lokānukampakāḥ | bhagavān āha","meaningZh":"佛陀勇猛丈夫，归命，向汝、彼等，愿得成就、当如是，向颤动不解，由一切、普皆遍满；窄狭·入·于此之中尊，彼之、其（属格），于我、为我，归依，愿成、善住；活该末，善逝、好去（妙往涅槃），世间、世界尊，享受诸经营那么，归依，由趣往；清净离诸尘垢·因缘空寂大乐·本性寂静止息，月轮，无我大慈三昧·圣智通达·妙行迁变空，佛陀、觉者，世间诸慈愍；世尊、出有坏薄伽梵，如是宣说、佛言","meaningEn":"Buddha + heroic, homage to to Thee / they, may it be so, let it be! tremble + to, from all, every, complete Female privities + practised + O in this, his, of that, to me, my, śaraṇaṃ, be! become! Deserve + end, Sugata, Well-Gone Blissful One, O world, realm / in world, realm, delight in + run about, śaraṇaṃ, from going in or to, situate or being in, referring to Stainless purity free from dust & causal emptiness & spiritual joy & primordial tranquil peace, moon or god of the moon, selfless great loving-kindness & non-dual wisdom awareness & awakened conduct beyond flux, Buddha, the Awakened One, world + to sympathize compassionately The World-Honored One, Blessed Lord, spoke, declared thus","meaningEnOrigin":"derived-reference"},
      {"index":4,"iast":"tamonudaṃ taṃ nabhasi prabhākaraṃ virocanaṃ śuklaviśuddhavarcasam | rāho śaśāṅkaṃ grasa māntarīkṣe prajāpradīpaṃ drutam utsṛjainam | atha rāhuṇā asurendreṇa tvaritatvaritaṃ candramaṇḍalam utsṛṣṭam | tataḥ saṃtvaramāṇo 'sau rāhuś candram avāsṛjat","meaningZh":"暗推动，彼（宾格），决口汝即是，日轮，智火，白·最极清净·光明；清净离诸尘垢·因缘空寂大乐，兔钩子，妙行趣入·清净离诸尘垢·一切诸谛圆满，无我大慈三昧·离名相假立·真如实际，裔胄·活跃·灯，经营、迅速，归命敬礼·真如实际；尔时、次复吉祥启白，清净离诸尘垢·因缘空寂大乐·离诸诤论无诤，无以自在主神明，急急，月轮曼荼罗，舍了；由伊人、本刹，一切诸谛圆满·真如实际·最上真言离言说，那个，清净离诸尘垢·因缘空寂大乐·本性寂静止息，月轮、清凉满月，最上真言离言说·一切诸谛圆满·生起不可得·尊胜","meaningEn":"Push, him, that, burst + Thou art, the sun, fire, white + completely purified + light Stainless purity free from dust & causal emptiness & spiritual joy, hare + hook, awakened spiritual movement & stainless purity free from dust & all-pervading truth & auspiciousness, selfless great loving-kindness & beyond nominal designation & immutable Suchness (vocative invocation), bringing forth + active + light, run, fled, bowing Now, thereupon, auspiciously, stainless purity free from dust & causal emptiness & spiritual joy & conflict-free peace, non-by/through lord of gods, hasty + hasty, moon, utsṛṣṭam From stem of he, she, it, all-pervading truth & auspiciousness & immutable Suchness & supreme ineffable speech, yonder, that, one so and so, stainless purity free from dust & causal emptiness & spiritual joy & primordial tranquil peace, moon, lunar disc, supreme ineffable speech & all-pervading truth & auspiciousness & transcending birth & victorious","meaningEnOrigin":"derived-reference"},
      {"index":5,"iast":"saṃsvinnagātro vyathitaḥ saṃbhrānta āturo yathā | adrākṣīd baḍir vairocano rāhuṇā asurendreṇa tvaritatvaritaṃ candramaṇḍalam utsṛṣṭam | dṛṣṭvā ca baḍir gāthāṃ babhāṣe | saṃsvinnagātro vyathitaḥ saṃbhrānta āturo yathā | rāhur avocat","meaningZh":"一切诸谛圆满·最上真言离言说·离名相假立，惺忪、烦乱，糊涂、困惑，病痛，犹如、如…所说；施度调伏·清净离诸尘垢·造作离相，解脱系缚大力·息灭诤怨·清净离诸尘垢，现诸相，清净离诸尘垢·因缘空寂大乐·离诸诤论无诤，无以自在主神明，急急，月轮曼荼罗，舍了；施度调伏·六度满行清净·断除憍慢执障以及解脱系缚大力·息灭诤怨·清净离诸尘垢，讽颂，宣说演畅·解脱系缚大力；一切诸谛圆满·最上真言离言说·离名相假立，惺忪、烦乱，糊涂、困惑，病痛，犹如、如…所说；罗侯，宣说、开示教敕","meaningEn":"All-pervading truth & auspiciousness & supreme ineffable speech & beyond nominal designation, wavering, agitated, disturbed, distressed, confused, perplexed, agitated, āturo, just as, according to Generosity & self-mastery & stainless purity free from dust & freedom from karmic agency, spiritual strength freeing bonds & pacifying conflict & turmoil & stainless purity free from dust, vairocano, stainless purity free from dust & causal emptiness & spiritual joy & conflict-free peace, non-by/through lord of gods, hasty + hasty, moon, utsṛṣṭam Generosity & self-mastery & perfection of the six pāramitās & cutting rigid pride and spiritual strength freeing bonds & pacifying conflict & turmoil & stainless purity free from dust, gatha, speaking (vocative invocation) All-pervading truth & auspiciousness & supreme ineffable speech & beyond nominal designation, wavering, agitated, disturbed, distressed, confused, perplexed, agitated, āturo, just as, according to Rāhur, spoke, proclaimed","meaningEnOrigin":"derived-reference"},
      {"index":6,"iast":"saptadhā me sphalen mūrdhā jīvan na sukham āpnuyāṃ | tatra buddhābhigītena muñceyaṃ śaśinaṃ na cet | baḍir vairocano 'vocat | teṣāṃ gāthābhigītena rāhuś candraṃ vimuñcati | candrasūtraṃ samāptam","meaningZh":"萨钵多部件、萨钵多时报，于我、为我，一切诸谛圆满·妙果圆成·离一切相无相，无我大慈三昧·清净离诸尘垢·法界总持任持，长寿护命·生起不可得·尊胜，不、非、无，安乐，第一义谛·离名相假立·一乘如实之道；于彼处、其中，以佛陀结集孤起，无我大慈三昧·圣智通达·妙行迁变空，月轮，不、非、无，多字门（真如实际（tathatā）·钩召发起三昧）；解脱系缚大力·息灭诤怨·清净离诸尘垢，现诸相，宣说、开示教敕；彼等一切之，以孤起结集孤起，清净离诸尘垢·因缘空寂大乐·本性寂静止息，月轮、清凉满月，闢妙语；月轮界线，三磨钵耽","meaningEn":"In seven parts, seven times, to me, my, all-pervading truth & auspiciousness & fruition of enlightenment & freedom from conditioned marks, selfless great loving-kindness & stainless purity free from dust & Dharma-realm retention, vitalizing, not, non-, sukham, ultimate truth & beyond nominal designation & supreme vehicle of awakening There, therein, Buddha + by, selfless great loving-kindness & non-dual wisdom awareness & awakened conduct beyond flux, the moon, not, non-, immutable Suchness (tathatā) — samādhi invocation Spiritual strength freeing bonds & pacifying conflict & turmoil & stainless purity free from dust, vairocano, spoke, proclaimed Of them, their, gatha + by, stainless purity free from dust & causal emptiness & spiritual joy & primordial tranquil peace, moon, lunar disc, settle + emits words Moon, finished, complete, perfect","meaningEnOrigin":"derived-reference"}
    ]
  }
  ],
  gretilTurfanRecords: [
    ...DB29_GRETIL_TURFAN_PART_1,
    ...DB29_GRETIL_TURFAN_PART_2,
  ],
};
