/**
 * src/components/common/StreamSentinel.tsx
 *
 * Lightweight zero-dependency IntersectionObserver streaming sentinel that
 * seamlessly loads the next batch of verses / paragraphs 420px ahead of the
 * viewport scroll edge — eliminating manual pagination stalls and preventing
 * OOM / DOM-explosion freezes on multi-thousand-verse scriptures.
 */

import React, { useEffect, useRef } from 'react';

export interface StreamSentinelProps {
  /** Whether additional items remain to be streamed */
  hasMore: boolean;
  /** Number of items currently rendered */
  loadedCount: number;
  /** Total available items in this scope */
  totalCount: number;
  /** Label unit (e.g. '句' or '段') */
  unitLabel?: string;
  /** Batch increment label (e.g. 80) */
  batchSize: number;
  /** Invoked automatically when sentinel approaches viewport, or manually on click */
  onLoadMore: () => void;
  /** Optional explicit "load all" handler */
  onLoadAll?: () => void;
  className?: string;
}

export const StreamSentinel: React.FC<StreamSentinelProps> = React.memo(
  ({
    hasMore,
    loadedCount,
    totalCount,
    unitLabel = '句',
    batchSize,
    onLoadMore,
    onLoadAll,
    className,
  }) => {
    const sentinelRef = useRef<HTMLDivElement | null>(null);
    const onLoadMoreRef = useRef(onLoadMore);
    onLoadMoreRef.current = onLoadMore;

    useEffect(() => {
      if (!hasMore || typeof window === 'undefined') return;
      const el = sentinelRef.current;
      if (!el || typeof IntersectionObserver === 'undefined') return;

      let scheduled = false;
      const observer = new IntersectionObserver(
        (entries) => {
          for (let i = 0; i < entries.length; i++) {
            if (entries[i].isIntersecting && !scheduled) {
              scheduled = true;
              window.requestAnimationFrame(() => {
                scheduled = false;
                onLoadMoreRef.current();
              });
              break;
            }
          }
        },
        { rootMargin: '420px 0px 420px 0px', threshold: 0 }
      );
      observer.observe(el);
      return () => observer.disconnect();
    }, [hasMore, loadedCount]);

    if (!hasMore) return null;

    const remaining = Math.max(0, totalCount - loadedCount);
    const nextStep = Math.min(batchSize, remaining);

    return (
      <div
        ref={sentinelRef}
        className={className || 'stream-load-sentinel'}
        data-stream-sentinel="true"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '0.5rem',
          padding: '0.65rem 0.85rem',
          marginTop: '0.65rem',
          borderRadius: '10px',
          border: '1px dashed var(--border-subtle, rgba(160, 140, 110, 0.28))',
          fontSize: '0.82rem',
          opacity: 0.88,
        }}
        dir="ltr"
      >
        <span>
          已流式展开 {loadedCount.toLocaleString()} / {totalCount.toLocaleString()} {unitLabel}
          （下滑自动续载，剩余 {remaining.toLocaleString()} {unitLabel}）
        </span>
        <span style={{ display: 'inline-flex', gap: '0.45rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn-scholarly"
            onClick={onLoadMore}
          >
            继续展开 {nextStep} {unitLabel}
          </button>
          {onLoadAll && remaining <= 2400 && (
            <button
              type="button"
              className="btn-scholarly primary"
              onClick={onLoadAll}
            >
              展开本节全部
            </button>
          )}
        </span>
      </div>
    );
  }
);

StreamSentinel.displayName = 'StreamSentinel';
