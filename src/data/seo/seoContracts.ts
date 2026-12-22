/**
 * src/data/seo/seoContracts.ts
 *
 * Shared TypeScript contracts, canonical origin constants, IndexNow key,
 * and deterministic FNV-1a bucket hashing shared across:
 *   - src/data/seo/{dharaniAliases,panBuddhistTopics,siteFaqAndAbout}.ts
 *   - scripts/build_seo_geo_assets.ts
 *   - edge-lib/* & functions/* (matching exact FNV-1a UTF-16 hash semantics)
 */

export const CANONICAL_ORIGIN = 'https://sarvakosa.com';
export const INDEXNOW_KEY = 'a8c4e7f19b2d406581c3a5e9d7f2b406';

/**
 * Deterministic 32-bit FNV-1a hash over UTF-16 code units, matching
 * `scripts/build_merits_shards.ts` (`hashMeritKeyToBucketHex`) and Edge loaders.
 */
export function fnv1aBucketHex(rawKey: string, bucketCount: number): string {
  const key = String(rawKey || '');
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % bucketCount).toString(16).padStart(2, '0');
}

export interface SeoFaqItem {
  qZh: string;
  qEn: string;
  aZh: string;
  aEn: string;
  citationRef?: string;
}

export interface SeoHowToStep {
  nameZh: string;
  nameEn: string;
  textZh: string;
  textEn: string;
}

export interface DharaniAliasRecord {
  slug: string;
  entryId: string;
  shortTitleZh?: string;
  titleZh: string;
  titleTrad: string;
  titleEn: string;
  titleSkt: string;
  taishoNo?: string;
  cbetaId?: string;
  bija?: string;
  tldrZh: string;
  tldrEn: string;
  popularZh?: string;
  popularTrad?: string;
  popularSource?: string;
  popularSktIast?: string;
  editionNotesZh?: string;
  editionNotesEn?: string;
  keywordsZh: string[];
  keywordsEn: string[];
  sameAs?: string[];
  howToSteps?: SeoHowToStep[];
  faq?: SeoFaqItem[];
}

export type SeoTopicGroup =
  | 'philosophy'
  | 'sutra'
  | 'dharani'
  | 'tradition'
  | 'practice';

export interface SeoTopicComparisonRow {
  label: string;
  sanskrit?: string;
  chinese: string;
  english: string;
  note?: string;
}

export interface SeoTopicHub {
  slug: string;
  group: SeoTopicGroup;
  titleZh: string;
  titleTrad: string;
  titleEn: string;
  sanskritTerm?: string;
  paliTerm?: string;
  tibetanTerm?: string;
  tldrZh: string;
  tldrEn: string;
  overviewZh: string;
  overviewEn: string;
  keyPointsZh: string[];
  keyPointsEn: string[];
  comparisonRows?: SeoTopicComparisonRow[];
  relatedSutraIds: string[];
  relatedDharaniSlugs: string[];
  relatedGlossaryTerms: string[];
  relatedMeritSlugs: string[];
  keywordsZh: string[];
  keywordsEn: string[];
  sameAs?: string[];
  faq: SeoFaqItem[];
}

export interface SiteStaticPageSection {
  headingZh: string;
  headingEn: string;
  bodyZh: string;
  bodyEn: string;
  bulletsZh?: string[];
  bulletsEn?: string[];
}

export interface SiteStaticPageMeta {
  slug: string;
  path: string;
  titleZh: string;
  titleEn: string;
  descriptionZh: string;
  descriptionEn: string;
  tldrZh: string;
  tldrEn: string;
  sections: SiteStaticPageSection[];
  faq?: SeoFaqItem[];
}

export const MERIT_CATEGORY_SLUGS = [
  'karma-purification',
  'merit-wisdom',
  'awakening-wisdom',
  'wish-fulfillment',
  'protection-warding',
  'pureland-rebirth',
  'obstacle-removal',
  'longevity-healing',
] as const;

export type MeritCategorySlug = (typeof MERIT_CATEGORY_SLUGS)[number];
