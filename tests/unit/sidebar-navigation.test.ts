import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SidebarFilter } from '../../src/components/layout/SidebarFilter';
import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';

describe('Word 风格全数据库导航侧边栏 (SidebarFilter)', () => {
  const sampleEntries = FIRST_SCREEN_CORPUS;
  const activeEntry = sampleEntries[0];
  const gretilEntry =
    sampleEntries.find((e) => e.categoryId === 'gretil-canonical') || activeEntry;

  it('renders Word-style 数据库目录 & 本篇大纲 tabs, full authoritative database selector (GRETIL..DB30), and in-directory search bar without useless CBETA bulei clutter', () => {
    const html = renderToStaticMarkup(
      React.createElement(SidebarFilter, {
        allEntries: sampleEntries,
        canonCatalog: [],
        activeDatabaseId: 'gretil_canon',
        onSelectDatabaseId: () => {},
        selectedId: gretilEntry.id,
        activeEntry: gretilEntry,
        onSelectEntry: () => {},
        onlyBookmarked: false,
        onToggleOnlyBookmarked: () => {},
        bookmarkedIds: new Set([gretilEntry.id]),
        onToggleBookmark: () => {},
        sidebarMode: 'catalog',
      })
    );

    expect(html).toContain('数据库目录');
    expect(html).toContain('本篇大纲');
    expect(html).toContain('sidebar-12db-select');
    expect(html).toContain('sidebar-directory-search-input');
    expect(html).toContain('gretil_canon');
    expect(html).toContain('db1_fangshan');
    expect(html).toContain('db12_muktabodha_ochs');
    expect(html).toContain('cbeta_canon');
    expect(html).not.toContain('curated_core');
    expect(html).not.toContain('核心校勘梵本库');
    expect(html).toContain(gretilEntry.titleZh.replace(/^【[^】]+】\s*/, ''));
    // Useless 21-category CBETA bulei grid and Sanskrit/Phonetic scope clutter are removed
    expect(html).not.toContain('bulei-item-all');
    expect(html).not.toContain('sidebar-scope-segmented');
  });

  it('displays DB1 Fangshan entries sequentially when activeDatabaseId is db1_fangshan', () => {
    const fangshanEntry = sampleEntries.find((e) => e.provenance.databaseId === 'db1_fangshan');
    expect(fangshanEntry).toBeDefined();

    const html = renderToStaticMarkup(
      React.createElement(SidebarFilter, {
        allEntries: sampleEntries,
        canonCatalog: [],
        activeDatabaseId: 'db1_fangshan',
        onSelectDatabaseId: () => {},
        selectedId: fangshanEntry!.id,
        activeEntry: fangshanEntry,
        onSelectEntry: () => {},
        onlyBookmarked: false,
        onToggleOnlyBookmarked: () => {},
        bookmarkedIds: new Set(),
        sidebarMode: 'catalog',
      })
    );

    expect(html).toContain('DB1 · 房山石经');
    expect(html).toContain(fangshanEntry!.titleZh.replace(/^【[^】]+】\s*/, ''));
    expect(html).toContain('上一条');
    expect(html).toContain('下一条');
  });

  it('renders Current Entry Outline, jump buttons, and per-verse jump items in Outline Mode', () => {
    const multiVerseEntry =
      FIRST_SCREEN_CORPUS.find((e) => e.verses.length >= 4) || activeEntry;

    const html = renderToStaticMarkup(
      React.createElement(SidebarFilter, {
        allEntries: sampleEntries,
        canonCatalog: [],
        activeDatabaseId: 'gretil_canon',
        onSelectDatabaseId: () => {},
        selectedId: multiVerseEntry.id,
        activeEntry: multiVerseEntry,
        onSelectEntry: () => {},
        onlyBookmarked: false,
        onToggleOnlyBookmarked: () => {},
        bookmarkedIds: new Set(),
        isPlaying: false,
        onPlayAllVerses: () => {},
        onJumpToSection: () => {},
        onJumpToVerse: () => {},
        sidebarMode: 'outline',
      })
    );

    expect(html).toContain(multiVerseEntry.titleZh);
    expect(html).toContain('跳至顶部');
    expect(html).toContain('查看数据库原文');
    expect(html).toContain('第 01 句');
  });

  it('renders slim quick-navigation focus rail when sidebarCollapsed is true', () => {
    const html = renderToStaticMarkup(
      React.createElement(SidebarFilter, {
        allEntries: sampleEntries,
        canonCatalog: [],
        activeDatabaseId: 'gretil_canon',
        onSelectDatabaseId: () => {},
        selectedId: activeEntry.id,
        activeEntry,
        onSelectEntry: () => {},
        onlyBookmarked: false,
        onToggleOnlyBookmarked: () => {},
        bookmarkedIds: new Set([activeEntry.id]),
        sidebarCollapsed: true,
        onToggleSidebarCollapsed: () => {},
      })
    );

    expect(html).toContain('sidebar-collapsed-rail');
    expect(html).toContain('btn-expand-sidebar-rail');
  });
});
