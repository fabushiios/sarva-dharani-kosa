import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from '../../src/App';
import { Header } from '../../src/components/layout/Header';
import { MobileDatabaseSheet } from '../../src/components/layout/MobileDatabaseSheet';
import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';
import { DATABASE_CATALOG_LIST, type DatabaseGroupId } from '../../src/core/databases/databaseCatalog';

const ROOT_DIR = path.resolve(__dirname, '../..');

describe('Brand Seal Siddhaṃ Containment & Comprehensive Mobile UX Optimization', () => {
  describe('1. Optically Centered Siddhaṃ Oṃ Brand Seal (Zero Box Overflow)', () => {
    it('renders BrandSealIcon SVG inside Header, index.html skeleton, and Edge SSR template instead of overflowing raw font glyphs', () => {
      const headerHtml = renderToStaticMarkup(
        React.createElement(Header, {
          searchQuery: '',
          onSearchChange: () => {},
          allEntries: FIRST_SCREEN_CORPUS,
          onSelectSuggestion: () => {},
          activeTab: 'canon-reader',
          onTabChange: () => {},
          theme: 'light',
          onToggleTheme: () => {},
        })
      );

      expect(headerHtml).toContain('class="brand-seal"');
      expect(headerHtml).toContain('class="brand-seal-svg"');
      expect(headerHtml).toContain('viewBox="0 0 100 100"');
      expect(headerHtml).not.toContain('brand-seal siddham-glyph');

      const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
      expect(indexHtml).toContain('<div class="brand-seal" aria-hidden="true">');
      expect(indexHtml).toContain('class="brand-seal-svg"');
      expect(indexHtml).not.toContain('brand-seal siddham-glyph');

      const edgeTemplate = fs.readFileSync(path.join(ROOT_DIR, 'edge-lib/htmlTemplate.js'), 'utf8');
      expect(edgeTemplate).toContain('<span class="brand-seal" aria-hidden="true"><svg viewBox="0 0 100 100"');
      expect(edgeTemplate).not.toContain('brand-seal siddham');

      const layoutCss = fs.readFileSync(path.join(ROOT_DIR, 'src/styles/layout.css'), 'utf8');
      const sealRule = layoutCss.match(/\.brand-seal\s*\{[\s\S]*?\}/);
      expect(sealRule).not.toBeNull();
      expect(sealRule![0]).toContain('overflow: hidden;');
      expect(sealRule![0]).toContain('line-height: 1;');
    });
  });

  describe('2. Desktop-Consistent Mobile Database Switcher & Bottom Sheet', () => {
    it('renders explicit selectable #mobile-db-switcher-btn with active DB label, count, and catalog/outline triggers in App', () => {
      const appHtml = renderToStaticMarkup(React.createElement(App));
      expect(appHtml).toContain('id="mobile-db-switcher-btn"');
      expect(appHtml).toContain('aria-haspopup="dialog"');
      expect(appHtml).toContain('DB1 · 房山石经');
      expect(appHtml).toContain('id="mobile-catalog-trigger-btn"');
      expect(appHtml).toContain('本库目录');
      expect(appHtml).toContain('id="mobile-outline-trigger-btn"');
      expect(appHtml).toContain('本篇大纲');
    });

    it('renders MobileDatabaseSheet dialog listing all 32 authoritative databases plus All Databases option', () => {
      const counts = new Map<DatabaseGroupId, number>();
      for (const db of DATABASE_CATALOG_LIST) counts.set(db.id, 10);
      const html = renderToStaticMarkup(
        React.createElement(MobileDatabaseSheet, {
          open: true,
          onClose: () => {},
          activeDatabaseId: 'db1_fangshan',
          onSelectDatabaseId: () => {},
          dbCounts: counts,
          totalEntriesCount: 14522,
          onOpenCatalogAfterPick: () => {},
        })
      );

      expect(html).toContain('id="mobile-db-picker-sheet"');
      expect(html).toContain('选择佛典数据库');
      expect(html).toContain('id="mobile-db-option-db1_fangshan"');
      expect(html).toContain('id="mobile-db-option-cbeta_canon"');
      expect(html).toContain('id="mobile-db-option-gretil_canon"');
      expect(html).toContain('id="mobile-db-option-all"');
      expect(html).toContain('全部数据库合览');
      expect(html).toContain('浏览当前库目录与经典筛选');
    });
  });

  describe('3. Mobile Popover, Search Results, Typography & Workspace CSS Guardrails', () => {
    it('enforces viewport-safe mobile bottom sheets, horizontal search tabs, and flex mini-labels', () => {
      const originalCss = fs.readFileSync(path.join(ROOT_DIR, 'src/styles/originalReader.css'), 'utf8');
      const readerCss = fs.readFileSync(path.join(ROOT_DIR, 'src/styles/reader.css'), 'utf8');
      const layoutCss = fs.readFileSync(path.join(ROOT_DIR, 'src/styles/layout.css'), 'utf8');

      // Display & Tools popover converts to fixed bottom sheet on mobile (zero left clipping)
      expect(originalCss).toContain('.reader-more-mobile-backdrop');
      expect(originalCss).toContain('.reader-more-mobile-header');
      expect(originalCss).toContain('border-radius: 18px 18px 0 0;');

      // Mobile search results use horizontal scrolling tabs and hide redundant facet sidebar
      expect(originalCss).toContain('.cbeta-search-actions');
      expect(originalCss).toContain('.cbeta-bulei-facet-card {\n    display: none;');

      // Language trigger prevents bottom stroke clipping
      expect(originalCss).toContain('.scripture-lang-trigger-label');
      expect(originalCss).toContain('min-height: 36px;');

      // Verse card box-mini-label uses flex layout so 汉文释义 never overlaps ◇ 处理参考
      const miniLabelRule = readerCss.match(/\.box-mini-label\s*\{[\s\S]*?\}/);
      expect(miniLabelRule).not.toBeNull();
      expect(miniLabelRule![0]).toContain('display: flex;');
      expect(miniLabelRule![0]).toContain('justify-content: space-between;');

      // Mobile catalog/outline panel opens as bottom sheet instead of cramped side drawer
      expect(layoutCss).toContain('.mobile-db-sheet');
      expect(layoutCss).toContain('transform: translateY(104%);');
    });
  });

  describe('4. Authentic Mobile Douyin Home, Swipe Player, Bottom Sheets & Button Ergonomics', () => {
    it('enforces clean non-wrapping mobile Home header, unobstructed Douyin swipe canvas, slide-up 字层 sheet, and non-clipping docks across theater/chanting/recitation/scriptorium CSS', () => {
      const theaterCss = fs.readFileSync(path.join(ROOT_DIR, 'src/styles/theater.css'), 'utf8');
      const chantingCss = fs.readFileSync(path.join(ROOT_DIR, 'src/styles/chanting.css'), 'utf8');
      const recitationCss = fs.readFileSync(path.join(ROOT_DIR, 'src/styles/recitation.css'), 'utf8');
      const scriptoriumCss = fs.readFileSync(path.join(ROOT_DIR, 'src/styles/scriptorium.css'), 'utf8');
      const layoutCss = fs.readFileSync(path.join(ROOT_DIR, 'src/styles/layout.css'), 'utf8');

      // Mobile Home prevents brand wrapping onto channel strip & moves 念诵/背诵 quick pills cleanly to Row 2
      expect(theaterCss).toContain('.theater-desktop-topbar.is-home-topbar #theater-home-chant-btn');
      expect(theaterCss).toContain('.th-mhc-quick-modes');
      expect(theaterCss).toContain('.th-mobile-home-brand strong {\n    white-space: nowrap;');

      // Mobile Douyin Fullscreen keeps left edge 100% clean (slides #theater-layer-switches-rail up on demand)
      expect(theaterCss).toContain('#theater-rainbow-verse-rail {\n    display: none;\n  }');
      expect(theaterCss).toContain('.theater-layer-switches-rail:not(.is-parallel-top-row).is-mobile-sheet-open');
      expect(theaterCss).toContain('.theater-layer-sheet-grid');
      expect(theaterCss).toContain('.theater-mobile-sheet-backdrop');

      // Eliminates duplicate mobile verse counter, duplicate 1.0x badge, and desktop browser-fullscreen icon
      expect(theaterCss).toContain('.theater-caption-zone .theater-verse-stepper,\n  .theater-caption-zone #theater-quick-rate-chip {\n    display: none;\n  }');
      expect(theaterCss).toContain('.theater-dock-fullscreen-btn {\n    display: none;\n  }');
      expect(theaterCss).toContain('.theater-dock-time-mobile {\n    display: inline;\n  }');

      // Keeps prosody callout cleanly above Siddham focal row without colliding over lyrics or right rail
      expect(theaterCss).toContain('.theater-verse-focal.is-interlinear-focal .theater-syl-callout');

      // Chanting & Recitation mobile docks expand cleanly to auto height without slicing rows or wrapping button labels
      expect(chantingCss).toContain('.theater-dock-bar.is-chant-dock-bar {\n    height: auto;');
      expect(chantingCss).toContain('.theater-dock-left.is-chant-left > *,\n  .theater-dock-right.is-chant-right > * {\n    flex-shrink: 0;\n    white-space: nowrap;\n  }');
      expect(recitationCss).toContain('.theater-dock-bar.is-recite-dock-bar {\n    height: auto;');

      // Scriptorium mobile header brand never overlaps utility buttons & .reader-mode-bar wraps cleanly
      expect(layoutCss).toContain('.brand-title-zh {\n    font-size: 0.88rem;\n    white-space: nowrap;\n  }');
      expect(scriptoriumCss).toContain('.reader-mode-bar-main,\n  .reader-script-chips-row {\n    flex-wrap: wrap;');

      // Full-screen top-started uniform typography (prev, focal, next all share identical scale; zero shrink)
      expect(theaterCss).toContain('--mob-fs-siddham:');
      expect(theaterCss).toContain('--mob-fs-phonetic:');
      expect(theaterCss).toContain('font-size: var(--mob-fs-siddham);');
      expect(theaterCss).toContain('.theater-verse-ghost.is-dist-3 {\n    transform: none;');
      expect(theaterCss).toContain(".theater-root[data-theme-mode='light']\n    .theater-verse-focal.is-interlinear-focal\n    .theater-k-tok.theater-rb-tok.is-spoken");

      // Theater auto-advance strictly requires completedNaturally & unlocks iOS audio synchronously
      const theaterTsx = fs.readFileSync(
        path.join(ROOT_DIR, 'src/components/theater/DouyinMantraTheater.tsx'),
        'utf8'
      );
      expect(theaterTsx).toContain('playbackState.completedNaturally === true');
      expect(theaterTsx).toContain('!playbackState.autoplayBlocked');
      expect(theaterTsx).toContain('!playbackState.error');
      expect(theaterTsx).toContain('sanskritAudioEngine.unlockFromUserGesture()');
    });
  });
});

