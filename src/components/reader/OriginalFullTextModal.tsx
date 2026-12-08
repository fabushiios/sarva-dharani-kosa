/**
 * src/components/reader/OriginalFullTextModal.tsx
 *
 * Full-screen modal wrapper around `InlineOriginalTextPanel` so every database (DB1–DB12,
 * CBETA Full Canon, GRETIL/DSBC) shares the exact same multi-protocol original full-text reader.
 */
import React, { useCallback, useEffect, useId, useState } from 'react';
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  void import('../../styles/originalReader.css');
}
import { X, BookOpen } from 'lucide-react';
import type { DharaniEntry } from '../../types/kosaTypes';
import type { MeritsIndexPayload, ScriptureMeritProfile } from '../../services/corpus/meritsService';
import {
  InlineOriginalTextPanel,
  type InlineOriginalHeaderMeta,
} from './InlineOriginalTextPanel';

export interface OriginalFullTextModalProps {
  entry: DharaniEntry;
  onClose: () => void;
  allEntries?: DharaniEntry[];
  onOpenWikiLinkEntry?: (targetEntry: DharaniEntry) => void;
  meritProfile?: ScriptureMeritProfile | null;
  meritIndex?: MeritsIndexPayload | null;
}

export const OriginalFullTextModal: React.FC<OriginalFullTextModalProps> = ({
  entry,
  onClose,
  allEntries,
  onOpenWikiLinkEntry,
  meritProfile,
  meritIndex,
}) => {
  const titleId = useId();
  const [headerMeta, setHeaderMeta] = useState<InlineOriginalHeaderMeta | null>(null);

  useEffect(() => {
    setHeaderMeta(null);
  }, [entry.id]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const handleHeaderMetaChange = useCallback((meta: InlineOriginalHeaderMeta) => {
    setHeaderMeta((prev) =>
      prev && prev.title === meta.title && prev.lang === meta.lang && prev.dir === meta.dir
        ? prev
        : meta
    );
  }, []);

  const displayTitle = headerMeta?.title || entry.titleZh;
  const titleDir = headerMeta?.dir ?? 'ltr';
  const titleLang = headerMeta?.lang ?? 'zh-Hant';

  return (
    <div
      className="modal-backdrop"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
    >
      <div className="modal-card fulltext-modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', minWidth: 0 }}>
            <BookOpen size={20} color="var(--accent-vermilion)" aria-hidden="true" />
            <h3
              id={titleId}
              lang={titleLang}
              dir={titleDir}
              style={{ fontSize: '1.02rem', fontWeight: 700 }}
            >
              {titleDir === 'rtl' ? displayTitle : `原文全文 · ${displayTitle}`}
            </h3>
          </div>
          <button
            id="close-fulltext-modal-btn"
            type="button"
            className="btn-scholarly"
            onClick={onClose}
            aria-label="关闭原文全文窗口"
          >
            <X size={16} aria-hidden="true" />
            <span>关闭</span>
          </button>
        </div>

        <div className="modal-body">
          <InlineOriginalTextPanel
            entry={entry}
            mode="modal"
            allEntries={allEntries}
            onOpenWikiLinkEntry={onOpenWikiLinkEntry}
            meritProfile={meritProfile}
            meritIndex={meritIndex}
            onHeaderMetaChange={handleHeaderMetaChange}
          />
        </div>
      </div>
    </div>
  );
};
