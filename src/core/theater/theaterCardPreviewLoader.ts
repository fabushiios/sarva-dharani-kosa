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
import { hasAssociatedImageFolios } from './theaterCardKind';

export interface CardFolioPreview {
  imageUrl: string;
  label: string;
  folioCount: number;
}

const MAX_CACHE_ENTRIES = 240;
const MAX_CONCURRENT = 3;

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

export function getCachedCardFolioPreview(entryId: string): CardFolioPreview | null | undefined {
  return previewCache.get(entryId);
}

/**
 * Resolves the cover thumbnail image (and total folio count) for an image-bearing entry.
 * Safe to invoke on client IntersectionObserver; returns null immediately in SSR or for non-image entries.
 */
export async function resolveCardFolioPreview(
  entry: DharaniEntry
): Promise<CardFolioPreview | null> {
  if (typeof window === 'undefined' || !entry?.id) return null;
  if (!hasAssociatedImageFolios(entry)) return null;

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
      setBoundedPreview(entry.id, null);
      return null;
    } finally {
      inflightMap.delete(entry.id);
      releaseSlot();
    }
  })();

  inflightMap.set(entry.id, task);
  return task;
}
