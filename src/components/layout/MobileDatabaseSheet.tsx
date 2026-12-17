import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Check, Database, Search, X } from 'lucide-react';
import {
  DATABASE_CATALOG_LIST,
  type DatabaseGroupId,
} from '../../core/databases/databaseCatalog';

export interface MobileDatabaseSheetProps {
  open: boolean;
  onClose: () => void;
  activeDatabaseId: DatabaseGroupId | 'all';
  onSelectDatabaseId: (dbId: DatabaseGroupId | 'all') => void;
  dbCounts: ReadonlyMap<DatabaseGroupId, number>;
  totalEntriesCount: number;
  onOpenCatalogAfterPick?: () => void;
}

const MobileDatabaseSheetInner: React.FC<MobileDatabaseSheetProps> = ({
  open,
  onClose,
  activeDatabaseId,
  onSelectDatabaseId,
  dbCounts,
  totalEntriesCount,
  onOpenCatalogAfterPick,
}) => {
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    const scrollTimer = window.setTimeout(() => {
      const activeEl = listRef.current?.querySelector<HTMLElement>('.mobile-db-sheet-item.active');
      activeEl?.scrollIntoView({ block: 'nearest' });
    }, 60);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      window.clearTimeout(scrollTimer);
    };
  }, [open, onClose]);

  const filteredDbs = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return DATABASE_CATALOG_LIST;
    return DATABASE_CATALOG_LIST.filter(
      (db) =>
        db.labelZh.toLowerCase().includes(q) ||
        db.shortLabelZh.toLowerCase().includes(q) ||
        db.descriptionZh.toLowerCase().includes(q) ||
        db.id.toLowerCase().includes(q)
    );
  }, [query]);

  const showAllOption = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return '全部数据库合览 all'.includes(q);
  }, [query]);

  const handlePick = (nextDb: DatabaseGroupId | 'all') => {
    onSelectDatabaseId(nextDb);
    onClose();
  };

  if (!open) return null;

  return (
    <div
      className="mobile-db-sheet-backdrop"
      role="presentation"
      onClick={onClose}
    >
      <section
        id="mobile-db-picker-sheet"
        className="mobile-db-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="切换权威佛典数据库"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mobile-sheet-grabber" aria-hidden="true" />

        <div className="mobile-db-sheet-header">
          <div className="mobile-db-sheet-title-wrap">
            <Database size={16} className="mobile-db-sheet-title-icon" aria-hidden="true" />
            <h2 className="mobile-db-sheet-title">选择佛典数据库</h2>
            <span className="mobile-db-sheet-badge">{DATABASE_CATALOG_LIST.length + 1} 库</span>
          </div>
          <button
            id="mobile-db-sheet-close-btn"
            type="button"
            className="mobile-sheet-close-btn"
            onClick={onClose}
            aria-label="关闭数据库选择器"
          >
            <X size={18} />
          </button>
        </div>

        <div className="mobile-db-sheet-search-wrap">
          <div className="mobile-db-sheet-search-box">
            <Search size={15} className="mobile-db-sheet-search-icon" aria-hidden="true" />
            <input
              ref={searchRef}
              id="mobile-db-sheet-search-input"
              type="search"
              className="mobile-db-sheet-search-input"
              placeholder="筛选数据库：房山、CBETA、GRETIL、藏文…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button
                type="button"
                className="mobile-db-sheet-clear-btn"
                onClick={() => {
                  setQuery('');
                  searchRef.current?.focus();
                }}
                aria-label="清空筛选"
              >
                <X size={14} />
              </button>
            )}
          </div>
        </div>

        <div
          ref={listRef}
          className="mobile-db-sheet-list"
          role="listbox"
          aria-label="权威佛典数据库列表"
        >
          {filteredDbs.map((db) => {
            const count = dbCounts.get(db.id) || 0;
            const isActive = activeDatabaseId === db.id;
            return (
              <button
                key={db.id}
                id={`mobile-db-option-${db.id}`}
                type="button"
                role="option"
                aria-selected={isActive}
                className={`mobile-db-sheet-item ${isActive ? 'active' : ''}`}
                onClick={() => handlePick(db.id)}
              >
                <div className="mobile-db-sheet-item-main">
                  <div className="mobile-db-sheet-item-top">
                    <span className="mobile-db-sheet-item-name">{db.labelZh}</span>
                    <span className="mobile-db-sheet-item-count">
                      {count.toLocaleString()} 条
                    </span>
                  </div>
                  <div className="mobile-db-sheet-item-desc">{db.descriptionZh}</div>
                </div>
                <span className="mobile-db-sheet-item-check" aria-hidden="true">
                  {isActive && <Check size={16} />}
                </span>
              </button>
            );
          })}

          {showAllOption && (
            <button
              id="mobile-db-option-all"
              type="button"
              role="option"
              aria-selected={activeDatabaseId === 'all'}
              className={`mobile-db-sheet-item ${activeDatabaseId === 'all' ? 'active' : ''}`}
              onClick={() => handlePick('all')}
            >
              <div className="mobile-db-sheet-item-main">
                <div className="mobile-db-sheet-item-top">
                  <span className="mobile-db-sheet-item-name">全部数据库合览</span>
                  <span className="mobile-db-sheet-item-count">
                    {totalEntriesCount.toLocaleString()} 条
                  </span>
                </div>
                <div className="mobile-db-sheet-item-desc">
                  合并浏览全球 30 大国际佛典数据库与 GRETIL 全部陀罗尼与真言条目
                </div>
              </div>
              <span className="mobile-db-sheet-item-check" aria-hidden="true">
                {activeDatabaseId === 'all' && <Check size={16} />}
              </span>
            </button>
          )}

          {filteredDbs.length === 0 && !showAllOption && (
            <div className="mobile-db-sheet-empty">未找到包含「{query.trim()}」的数据库</div>
          )}
        </div>

        {onOpenCatalogAfterPick && (
          <div className="mobile-db-sheet-footer">
            <button
              type="button"
              className="mobile-db-sheet-catalog-btn"
              onClick={() => {
                onClose();
                onOpenCatalogAfterPick();
              }}
            >
              <BookOpen size={15} />
              <span>浏览当前库目录与经典筛选</span>
            </button>
          </div>
        )}
      </section>
    </div>
  );
};

export const MobileDatabaseSheet = React.memo(MobileDatabaseSheetInner);
