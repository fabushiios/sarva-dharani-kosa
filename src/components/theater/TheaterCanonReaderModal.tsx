/**
 * src/components/theater/TheaterCanonReaderModal.tsx
 *
 * In-Theater Douyin-Themed CBETA Canon Scripture Reader Modal:
 * Allows users clicking a CBETA canon scripture (e.g. 《大寶積經》 T11n0310)
 * from Douyin Search Results to read the complete authoritative original text
 * RIGHT INSIDE the Douyin interface — never kicking them out to 藏经阁精读模式!
 * If the sutra contains extracted dhāraṇī verses, also offers 1-click entry
 * into the Douyin Fullscreen Cinema Player to chant those verses.
 */
import React, { Suspense, useEffect, useState } from 'react';
import { BookOpen, Heart, Loader2, Play, X } from 'lucide-react';
import type { DharaniEntry } from '../../types/kosaTypes';
import type { CanonCatalogItem } from '../../core/canon/canonLibraryTypes';
import {
  buildReaderEntryFromCanonItem,
  loadCanonText,
} from '../../services/canon/canonLibraryService';
import { lazyWithRetry } from '../../core/network/chunkLoadRecovery';

const InlineOriginalTextPanel = lazyWithRetry(() =>
  import('../reader/InlineOriginalTextPanel').then((m) => ({
    default: m.InlineOriginalTextPanel,
  }))
);

export interface TheaterCanonReaderModalProps {
  canonItem: CanonCatalogItem;
  allEntries: DharaniEntry[];
  isBookmarked: boolean;
  onToggleBookmark: (entryId: string) => void;
  onClose: () => void;
  onOpenWikiLinkEntry: (targetEntry: DharaniEntry) => void;
  onChantExtractedDharani?: (hydratedCanonEntry: DharaniEntry) => void;
}

export const TheaterCanonReaderModal: React.FC<TheaterCanonReaderModalProps> = ({
  canonItem,
  allEntries,
  isBookmarked,
  onToggleBookmark,
  onClose,
  onOpenWikiLinkEntry,
  onChantExtractedDharani,
}) => {
  const [entry, setEntry] = useState<DharaniEntry>(() =>
    buildReaderEntryFromCanonItem(canonItem, null)
  );
  const [hydratingDharani, setHydratingDharani] = useState<boolean>(canonItem.dharani > 0);

  useEffect(() => {
    let cancelled = false;
    setEntry(buildReaderEntryFromCanonItem(canonItem, null));
    setHydratingDharani(canonItem.dharani > 0);

    void loadCanonText(canonItem)
      .then((canonText) => {
        if (cancelled) return;
        setEntry(buildReaderEntryFromCanonItem(canonItem, canonText));
      })
      .catch(() => {
        // InlineOriginalTextPanel independently loads CBETA XML if JSON shard unavailable
      })
      .finally(() => {
        if (!cancelled) setHydratingDharani(false);
      });

    return () => {
      cancelled = true;
    };
  }, [canonItem]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const bookmarkId = `canon-scripture-${canonItem.id}`;

  return (
    <div
      id="theater-canon-reader-modal"
      className="th-canon-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`《${canonItem.title}》原典阅读`}
      onClick={onClose}
    >
      <div
        className="th-canon-modal-card"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="th-canon-modal-header">
          <div className="th-canon-modal-title-wrap">
            <span className="th-canon-modal-badge">
              <BookOpen size={13} aria-hidden="true" />
              <span>CBETA 藏经 · {canonItem.id}</span>
            </span>
            <h2 className="th-canon-modal-title">《{canonItem.title}》</h2>
            {canonItem.byline && (
              <span className="th-canon-modal-byline">
                {canonItem.byline} · 全文 {(canonItem.chars || 0).toLocaleString()} 字
              </span>
            )}
          </div>

          <div className="th-canon-modal-actions">
            {entry.verses.length > 0 && onChantExtractedDharani ? (
              <button
                type="button"
                className="th-search-primary-cta"
                onClick={() => onChantExtractedDharani(entry)}
              >
                <Play size={13} fill="currentColor" aria-hidden="true" />
                <span>沉浸持诵本经咒语 ({entry.verses.length} 句)</span>
              </button>
            ) : hydratingDharani ? (
              <span className="th-search-loading-pill">
                <Loader2 size={12} className="spin-icon" aria-hidden="true" />
                <span>解析经内咒语…</span>
              </span>
            ) : null}

            <button
              type="button"
              className={`th-search-ghost-btn ${isBookmarked ? 'is-liked' : ''}`}
              onClick={() => onToggleBookmark(bookmarkId)}
              aria-label={isBookmarked ? '取消收藏' : '收藏本经'}
            >
              <Heart size={14} fill={isBookmarked ? 'currentColor' : 'none'} />
              <span>{isBookmarked ? '已收藏' : '收藏'}</span>
            </button>

            <button
              id="btn-close-theater-canon-modal"
              type="button"
              className="th-canon-modal-close"
              onClick={onClose}
              aria-label="关闭原典返回搜索结果"
              title="返回搜索结果 (Esc)"
            >
              <X size={18} />
            </button>
          </div>
        </header>

        <div className="th-canon-modal-body">
          <Suspense
            fallback={
              <div className="th-canon-modal-loading">
                <Loader2 size={18} className="spin-icon" />
                <span>正在加载《{canonItem.title}》权威原典正文…</span>
              </div>
            }
          >
            <InlineOriginalTextPanel
              entry={entry}
              mode="inline"
              allEntries={allEntries}
              onOpenWikiLinkEntry={(target) => {
                onClose();
                onOpenWikiLinkEntry(target);
              }}
            />
          </Suspense>
        </div>
      </div>
    </div>
  );
};

export default TheaterCanonReaderModal;
