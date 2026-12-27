/**
 * src/core/theater/theaterCardPreviewLoader.ts
 *
 * Concurrency-bounded lazy thumbnail / folio preview resolver for image-bearing
 * Douyin Discovery Home cards (DB23 SAT Zuzoubu, DB24 Japan IIIF, DB14 UTokyo Skt,
 * DB7 CUDL Palm-Leaf, DB11 IDP Dunhuang, DB13 SAT Zuzoubu, DB27 OTDO Dunhuang).
 *
 * Uses dynamic import of `universalSourceService` so First-Paint bundle stays tiny,
 * caps concurrent IIIF fetches to 3, and caches resolved cover URLs in a bounded LRU map.
 */

import type { DharaniEntry } from '../../types/kosaTypes';
import {
  getInstantCoverPreview,
  hasAssociatedImageFolios,
} from './theaterCardKind';
import { toProxiedSourceUrl } from '../sources/entrySources';

export interface CardFolioPreview {
  imageUrl: string;
  label: string;
  folioCount: number;
}

const MAX_CACHE_ENTRIES = 320;
const MAX_CONCURRENT = 5;

const previewCache = new Map<string, CardFolioPreview | null>();
const inflightMap = new Map<string, Promise<CardFolioPreview | null>>();
let activeCount = 0;
const waitQueue: Array<() => void> = [];

function setBoundedPreview(key: string, val: CardFolioPreview | null): void {
  if (previewCache.has(key)) previewCache.delete(key);
  previewCache.set(key, val);
  while (previewCache.size > MAX_CACHE_ENTRIES) {
    const oldest = previewCache.keys().next().value;
    if (oldest !== undefined) previewCache.delete(oldest);
    else break;
  }
}

async function acquireSlot(): Promise<void> {
  if (activeCount < MAX_CONCURRENT) {
    activeCount++;
    return;
  }
  await new Promise<void>((resolve) => {
    waitQueue.push(() => {
      activeCount++;
      resolve();
    });
  });
}

function releaseSlot(): void {
  activeCount = Math.max(0, activeCount - 1);
  const next = waitQueue.shift();
  if (next) next();
}

/**
 * Returns a same-origin `/source-proxy/?url=...` fallback URL when a direct third-party
 * IIIF image fails to load (e.g. due to strict Referer policy or regional network routing).
 */
export function toFallbackProxiedImageUrl(rawUrl: string): string | null {
  if (!rawUrl || rawUrl.startsWith('/') || rawUrl.startsWith('data:')) return null;
  if (!/^https?:\/\//i.test(rawUrl)) return null;
  return toProxiedSourceUrl(rawUrl);
}

/**
 * Synchronously resolves an instant Frame-0 cover image preview from cache or catalog stub metadata.
 */
export function getCachedCardFolioPreview(
  entryId: string,
  entry?: DharaniEntry
): CardFolioPreview | null | undefined {
  if (previewCache.has(entryId)) {
    return previewCache.get(entryId);
  }
  if (entry) {
    const instant = getInstantCoverPreview(entry);
    if (instant) {
      return {
        imageUrl: instant.imageUrl,
        label: entry.titleZh,
        folioCount: instant.folioCount,
      };
    }
  }
  return undefined;
}

/**
 * Resolves the cover thumbnail image (and total folio count) for an image-bearing entry.
 * Safe to invoke on client IntersectionObserver; returns synchronously from stub metadata when
 * available, and falls back to concurrency-bounded IIIF manifest loading otherwise.
 */
export async function resolveCardFolioPreview(
  entry: DharaniEntry
): Promise<CardFolioPreview | null> {
  if (typeof window === 'undefined' || !entry?.id) return null;
  if (!hasAssociatedImageFolios(entry)) return null;

  const instant = getInstantCoverPreview(entry);
  if (instant) {
    const res: CardFolioPreview = {
      imageUrl: instant.imageUrl,
      label: entry.titleZh,
      folioCount: instant.folioCount,
    };
    setBoundedPreview(entry.id, res);
    return res;
  }

  if (previewCache.has(entry.id)) {
    return previewCache.get(entry.id) ?? null;
  }
  const existing = inflightMap.get(entry.id);
  if (existing) return existing;

  const task = (async (): Promise<CardFolioPreview | null> => {
    await acquireSlot();
    try {
      const { collectEntrySources } = await import('../sources/entrySources');
      const refs = collectEntrySources(entry).filter((s) => s.exists);
      if (refs.length === 0) {
        setBoundedPreview(entry.id, null);
        return null;
      }
      // Prefer explicit IIIF / image-capable source refs first
      const preferredRef =
        refs.find((r) =>
          /iiif|zuzo|cudl|idp|utokyo|kokusho|otdo/i.test(r.kind)
        ) || refs[0];

      const { loadUniversalOriginalSource } = await import(
        '../../services/sources/universalSourceService'
      );
      const loaded = await loadUniversalOriginalSource(preferredRef, entry);
      const firstFolio = loaded.folios?.find((f) => Boolean(f.imageUrl));
      if (!firstFolio) {
        setBoundedPreview(entry.id, null);
        return null;
      }
      const res: CardFolioPreview = {
        imageUrl: firstFolio.imageUrl,
        label: firstFolio.label || loaded.title,
        folioCount: loaded.folios?.length ?? 1,
      };
      setBoundedPreview(entry.id, res);
      return res;
    } catch {
      // Do not permanently cache transient network errors so scrolling back can retry
      return null;
    } finally {
      inflightMap.delete(entry.id);
      releaseSlot();
    }
  })();

  inflightMap.set(entry.id, task);
  return task;
}
