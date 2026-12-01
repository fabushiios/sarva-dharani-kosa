/**
 * src/data/generated/tier5TibetanDatabases.ts
 * Auto-generated barrel reassembling DB26–DB28 losslessly from generated part modules.
 * DO NOT EDIT MANUALLY.
 */
import type {
  Db26BdrcOpenpechaCorpus,
  Db27OtdoCorpus,
  Db28LotsawaHouseCorpus,
  Tier5JsonManifestEntry,
  Tier5LosslessPair,
} from './tier5TibetanTypes';
import { DB26_BDRC_OPENPECHA_PART_1 } from './tier5TibetanDb26Part1';
import { DB26_BDRC_OPENPECHA_PART_2 } from './tier5TibetanDb26Part2';
import { DB26_BDRC_OPENPECHA_PART_3 } from './tier5TibetanDb26Part3';
import { DB27_OTDO_PART_0 } from './tier5TibetanDb27';
import { DB28_LOTSAWA_HOUSE_PART_0 } from './tier5TibetanDb28';

export const DB26_SOURCE_FILES: string[] = ["db26_bdrc_openpecha_p1.json","db26_bdrc_openpecha_p2.json","db26_bdrc_openpecha_p3.json"];
export const DB27_SOURCE_FILES: string[] = ["db27_otdo_dunhuang.json"];
export const DB28_SOURCE_FILES: string[] = ["db28_lotsawa_house.json"];

export const DB26_BDRC_OPENPECHA_CORPUS: Db26BdrcOpenpechaCorpus = {
  ...(DB26_BDRC_OPENPECHA_PART_1 as unknown as Db26BdrcOpenpechaCorpus),
  tengyurWorks: [...DB26_BDRC_OPENPECHA_PART_1.tengyurWorks, ...DB26_BDRC_OPENPECHA_PART_2.tengyurWorks, ...DB26_BDRC_OPENPECHA_PART_3.tengyurWorks],
};

export const DB27_OTDO_CORPUS: Db27OtdoCorpus = DB27_OTDO_PART_0;

export const DB28_LOTSAWA_HOUSE_CORPUS: Db28LotsawaHouseCorpus = DB28_LOTSAWA_HOUSE_PART_0;

export const TIER5_TIBETAN_JSON_MANIFEST: Tier5JsonManifestEntry[] = [
  { jsonPath: "public/data/tier5/db26_bdrc_openpecha_p1.json", contentKeys: ["tengyurWorks","mantras","bdrcEtextRecords","nyingmaGyubumOcrVolumes","ocrWitnessMantras","mw21518Outline"] },
  { jsonPath: "public/data/tier5/db26_bdrc_openpecha_p2.json", contentKeys: ["tengyurWorks","mantras","bdrcEtextRecords","nyingmaGyubumOcrVolumes","ocrWitnessMantras","mw21518Outline"] },
  { jsonPath: "public/data/tier5/db26_bdrc_openpecha_p3.json", contentKeys: ["tengyurWorks","mantras","bdrcEtextRecords","nyingmaGyubumOcrVolumes","ocrWitnessMantras","mw21518Outline"] },
  { jsonPath: "public/data/tier5/db27_otdo_dunhuang.json", contentKeys: ["catalogRecords","witnessRecords","extractedPassages","iiifFolios"] },
  { jsonPath: "public/data/tier5/db28_lotsawa_house.json", contentKeys: ["lotsawaRecords","mantraClauses"] },
];

export const TIER5_TIBETAN_LOSSLESS_PAIRS: Tier5LosslessPair[] = [
  { jsonPath: "public/data/tier5/db26_bdrc_openpecha_p1.json", contentKeys: ["tengyurWorks","mantras","bdrcEtextRecords","nyingmaGyubumOcrVolumes","ocrWitnessMantras","mw21518Outline"], tsData: DB26_BDRC_OPENPECHA_PART_1 },
  { jsonPath: "public/data/tier5/db26_bdrc_openpecha_p2.json", contentKeys: ["tengyurWorks","mantras","bdrcEtextRecords","nyingmaGyubumOcrVolumes","ocrWitnessMantras","mw21518Outline"], tsData: DB26_BDRC_OPENPECHA_PART_2 },
  { jsonPath: "public/data/tier5/db26_bdrc_openpecha_p3.json", contentKeys: ["tengyurWorks","mantras","bdrcEtextRecords","nyingmaGyubumOcrVolumes","ocrWitnessMantras","mw21518Outline"], tsData: DB26_BDRC_OPENPECHA_PART_3 },
  { jsonPath: "public/data/tier5/db27_otdo_dunhuang.json", contentKeys: ["catalogRecords","witnessRecords","extractedPassages","iiifFolios"], tsData: DB27_OTDO_PART_0 },
  { jsonPath: "public/data/tier5/db28_lotsawa_house.json", contentKeys: ["lotsawaRecords","mantraClauses"], tsData: DB28_LOTSAWA_HOUSE_PART_0 },
];
