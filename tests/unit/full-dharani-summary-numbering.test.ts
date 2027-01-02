import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  FullDharaniSummaryCard,
  type SummaryColumnId,
  type SummaryScriptLayerControl,
} from '../../src/components/reader/FullDharaniSummaryCard';
import { TWELVE_DATABASES_ADAPTED_DHARANIS } from '../../src/data/kosa-corpus/twelve-databases-adapter';
import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';
import type { DharaniEntry, ScriptVisibilityConfig } from '../../src/types/kosaTypes';

const ALL_LAYERS_ON: ScriptVisibilityConfig = {
  showFullCombinedSummary: true,
  showDevanagari: true,
  showSiddham: true,
  showIast: true,
  showIpa: true,
  showProsodyMeter: false,
  showClassicalZh: true,
  showModernPhoneticZh: true,
  showPhoneticIastBracket: false,
  showMeaningZh: true,
  showMeaningEn: true,
  showWordGloss: false,
  hideDerivedReference: false,
};

const SAMPLE_LAYER_CONTROLS: readonly SummaryScriptLayerControl[] = [
  { key: 'showSiddham', id: 'siddham', label: '悉昙' },
  { key: 'showModernPhoneticZh', id: 'phonetic', label: '拼读' },
  { key: 'showIast', id: 'iast', label: 'IAST' },
  { key: 'showClassicalZh', id: 'classical', label: '古汉' },
  { key: 'showDevanagari', id: 'devanagari', label: '天城' },
  { key: 'showMeaningZh', id: 'meaning', label: '释义' },
];

function extractRowHtml(fullHtml: string, rowLabel: string): string {
  const marker = `<span>${rowLabel}</span>`;
  const idx = fullHtml.indexOf(marker);
  expect(idx, `Row "${rowLabel}" should exist in summary HTML`).toBeGreaterThan(-1);
  const nextRowIdx = fullHtml.indexOf('<div class="script-row ', idx + marker.length);
  return nextRowIdx > -1 ? fullHtml.slice(idx, nextRowIdx) : fullHtml.slice(idx);
}

function extractVerseNumIndices(rowHtml: string): number[] {
  const matches = [
    ...rowHtml.matchAll(
      /class="summary-verse-num[^"]*"[^>]*data-verse-index="(\d+)"[^>]*>(\d+)<\/span>/g
    ),
  ];
  for (const m of matches) {
    expect(m[1]).toBe(m[2]);
  }
  return matches.map((m) => Number(m[1]));
}

describe('FullDharaniSummaryCard — Parallel Columns, 3-Tier Playback-Style Summary & Clause Numbering', () => {
  it('renders 3-tier composite 全咒汇总 (IAST top + Siddhaṃ center + shrunken 拼读 bottom), embeds 文字层 ONLY inside 全咒汇总, and numbers every sentence 1..256 across ALL parallel columns on DB1 Fangshan F28n1071_pF28p0113a1901', () => {
    const entry = TWELVE_DATABASES_ADAPTED_DHARANIS.find((e) =>
      e.id.includes('pF28p0113a1901')
    );
    expect(entry).toBeDefined();
    expect(entry!.verses.length).toBe(256);

    const expectedAll256 = Array.from({ length: 256 }, (_, i) => i + 1);

    // 1. Default 全咒汇总 (combined) tab: ALL enabled text layers stack directly below Siddhaṃ + inline 文字层
    const combinedHtml = renderToStaticMarkup(
      React.createElement(FullDharaniSummaryCard, {
        entry: entry!,
        config: ALL_LAYERS_ON,
        scriptLayerControls: SAMPLE_LAYER_CONTROLS,
        onToggleScriptLayer: () => {},
        onToggleBracketIast: () => {},
        onPlayVerse: () => {},
      })
    );
    expect(combinedHtml).toContain('data-summary-column="combined"');
    expect(combinedHtml).toContain('id="summary-col-tab-combined"');
    expect(combinedHtml).toContain('id="summary-col-tab-siddham"');
    expect(combinedHtml).toContain('id="summary-col-tab-phonetic"');
    expect(combinedHtml).toContain('id="summary-col-tab-iast"');
    expect(combinedHtml).toContain('id="summary-col-tab-classical"');
    expect(combinedHtml).toContain('id="summary-col-tab-devanagari"');
    expect(combinedHtml).toContain('id="summary-col-tab-meaning"');
    expect(combinedHtml).toContain('id="summary-col-tab-ipa"');
    expect(combinedHtml).toContain('summary-inline-layer-chips');
    expect(combinedHtml).toContain('has-under-stack');
    expect(combinedHtml).toContain('<ruby class="siddham-iast-ruby">');
    expect(combinedHtml).toContain('class="siddham-phonetic-sub"');
    expect(combinedHtml).toContain('class="siddham-classical-sub"');
    expect(combinedHtml).toContain('class="siddham-devanagari-sub"');
    expect(combinedHtml).toContain('class="siddham-ipa-sub"');
    expect(combinedHtml).toContain('class="siddham-word-meaning-sub"');
    expect(combinedHtml).toContain('has-phonetic-sub');
    // Zero duplicate standalone rows beneath unified Siddhaṃ block in 全咒汇总
    expect(combinedHtml).not.toContain('<span>梵音拼读</span>');
    expect(combinedHtml).not.toContain('<span>梵文 IAST</span>');
    expect(combinedHtml).not.toContain('<span>古汉语音译</span>');
    expect(combinedHtml).not.toContain('<span>天城梵文</span>');
    expect(combinedHtml).not.toContain('<span>国际音标</span>');
    expect(combinedHtml).not.toContain('<span>汉文释义</span>');
    expect(combinedHtml).not.toContain('<span>英文释义</span>');

    const combinedSiddhamRow = extractRowHtml(combinedHtml, '悉昙梵字');
    expect(extractVerseNumIndices(combinedSiddhamRow)).toEqual(expectedAll256);
    expect(combinedSiddhamRow).toContain('prov-seg-orig');
    expect(combinedSiddhamRow).toContain('prov-seg-ref');

    // 2. Every standalone parallel column tab numbers 1..256 and omits 文字层 chips
    const columnCases: Array<{ col: SummaryColumnId; labels: string[] }> = [
      { col: 'siddham', labels: ['悉昙梵字'] },
      { col: 'phonetic', labels: ['梵音拼读'] },
      { col: 'iast', labels: ['梵文 IAST'] },
      { col: 'classical', labels: ['古汉语音译'] },
      { col: 'devanagari', labels: ['天城梵文'] },
      { col: 'ipa', labels: ['国际音标'] },
      { col: 'meaning', labels: ['汉文释义', '英文释义'] },
    ];

    for (const { col, labels } of columnCases) {
      const colHtml = renderToStaticMarkup(
        React.createElement(FullDharaniSummaryCard, {
          entry: entry!,
          config: ALL_LAYERS_ON,
          initialActiveColumn: col,
          scriptLayerControls: SAMPLE_LAYER_CONTROLS,
          onToggleScriptLayer: () => {},
          onToggleBracketIast: () => {},
          onPlayVerse: () => {},
        })
      );
      expect(colHtml).toContain(`data-summary-column="${col}"`);
      // 文字层 switches are NOT rendered on single-script parallel columns
      expect(colHtml).not.toContain('summary-inline-layer-chips');

      if (col === 'siddham') {
        // Pure Siddhaṃ column renders ONLY Siddhaṃ glyphs (no IAST ruby, no phonetic sub-row)
        expect(colHtml).not.toContain('<ruby class="siddham-iast-ruby">');
        expect(colHtml).not.toContain('siddham-phonetic-sub');
        expect(colHtml).toContain('prov-seg-orig');
        expect(colHtml).toContain('prov-seg-ref');
      }

      for (const label of labels) {
        const rowHtml = extractRowHtml(colHtml, label);
        const nums = extractVerseNumIndices(rowHtml);
        expect(nums, `Column "${col}" row "${label}" should have exact verse numbers 1..256`).toEqual(
          expectedAll256
        );
        expect(rowHtml).toContain('summary-verse-num-wrap');
        expect(rowHtml).toMatch(/\u00A0<span\b[^>]*class="summary-verse-num/);
        if (label === '梵音拼读' || label === '古汉语音译') {
          expect(rowHtml).not.toContain(' ｜ ');
        }
        if (label === '梵文 IAST' || label === '国际音标') {
          expect(rowHtml).not.toContain(' | ');
        }
      }
    }
  });

  it('numbers every sentence on non-mixed multi-verse entries and renders standalone parallel tabs even when toggled off in combined config', () => {
    const entry = FIRST_SCREEN_CORPUS.find((e) => e.verses.length >= 5 && e.verses.length <= 120);
    expect(entry).toBeDefined();

    const expectedNums = entry!.verses.map((v) => v.index);
    // Chant-like config with Devanagari & Meaning turned OFF in 全咒汇总
    const chantOnlyConfig: ScriptVisibilityConfig = {
      ...ALL_LAYERS_ON,
      showDevanagari: false,
      showMeaningZh: false,
      showMeaningEn: false,
    };

    const columnChecks: Array<{ col: SummaryColumnId; label: string }> = [
      { col: 'siddham', label: '悉昙梵字' },
      { col: 'phonetic', label: '梵音拼读' },
      { col: 'devanagari', label: '天城梵文' },
      { col: 'iast', label: '梵文 IAST' },
      { col: 'ipa', label: '国际音标' },
    ];

    for (const { col, label } of columnChecks) {
      const html = renderToStaticMarkup(
        React.createElement(FullDharaniSummaryCard, {
          entry: entry!,
          config: chantOnlyConfig,
          initialActiveColumn: col,
          onToggleBracketIast: () => {},
          onPlayVerse: () => {},
        })
      );
      const rowHtml = extractRowHtml(html, label);
      expect(extractVerseNumIndices(rowHtml), `Column "${col}" row "${label}" numbers`).toEqual(
        expectedNums
      );
    }
  });

  it('numbers both 原载悉昙 and 古汉语音译 in strict-original mode (hideDerivedReference=true) on DB1 Fangshan', () => {
    const entry = TWELVE_DATABASES_ADAPTED_DHARANIS.find((e) =>
      e.id.includes('pF28p0113a1901')
    )!;

    const strictHtml = renderToStaticMarkup(
      React.createElement(FullDharaniSummaryCard, {
        entry,
        config: { ...ALL_LAYERS_ON, hideDerivedReference: true },
        onToggleBracketIast: () => {},
        onToggleHideDerivedReference: () => {},
      })
    );

    const classicalRow = extractRowHtml(strictHtml, '古汉语音译');
    expect(extractVerseNumIndices(classicalRow)).toEqual(
      Array.from({ length: 256 }, (_, i) => i + 1)
    );
    expect(classicalRow).not.toContain(' ｜ ');

    const stoneSiddhamRow = extractRowHtml(strictHtml, '原载悉昙');
    const stoneNums = extractVerseNumIndices(stoneSiddhamRow);
    expect(stoneNums.length).toBeGreaterThan(20);
    // Strictly increasing authentic verse indices matching the clauses that carry carved <cb:tt> glyphs
    for (let i = 1; i < stoneNums.length; i++) {
      expect(stoneNums[i]).toBeGreaterThan(stoneNums[i - 1]);
    }
  });

  it('highlights the active verse and its number during playback and preserves true verse.index on sparse rows', () => {
    const syntheticEntry: DharaniEntry = {
      id: 'test-sparse-summary',
      titleZh: '测试陀罗尼',
      titleSanskritIast: 'Test Dhāraṇī',
      titleEnglish: 'Test Dharani',
      categoryId: 'custom',
      taishoNo: 'T00n0000',
      translatorZh: '测试',
      sutraSourceZh: '测试',
      deityZh: '测试',
      meritsAndSummaryZh: '测试',
      recitationTipsZh: '测试',
      provenance: {
        sourceType: 'LOCAL-USER-DRAFT',
        editionCitation: 'Test',
        manuscriptNotesZh: 'Test',
      },
      verses: [
        {
          id: 'tv-1',
          index: 1,
          iast: 'namo ratnatrayāya',
          classicalTranslitZh: '南無喝囉怛那哆囉夜耶',
          modernPhoneticZh: '拿摩 啦特拿特啦呀呀',
          meaningZh: '归命三宝',
          meaningEn: 'Homage to the Three Jewels',
          words: [],
          fieldSources: {
            iast: 'db-original',
            classicalTranslitZh: 'db-original',
            meaningZh: 'db-original',
            meaningEn: 'db-original',
          },
        },
        {
          id: 'tv-2',
          index: 2,
          iast: 'nama āryāvalokiteśvarāya',
          classicalTranslitZh: '',
          modernPhoneticZh: '拿玛 阿哩呀瓦洛给帝湿瓦啦呀',
          meaningZh: '归命圣观自在',
          meaningEn: 'Homage to Noble Avalokiteśvara',
          words: [],
          fieldSources: {
            iast: 'db-original',
            classicalTranslitZh: 'derived-reference',
            meaningZh: 'db-original',
            meaningEn: 'db-original',
          },
        },
        {
          id: 'tv-3',
          index: 3,
          iast: 'bodhisattvāya svāhā',
          classicalTranslitZh: '菩提薩埵婆耶 娑婆訶',
          modernPhoneticZh: '博地萨特瓦呀 斯瓦哈',
          meaningZh: '菩萨 成就',
          meaningEn: 'To the Bodhisattva, svāhā',
          words: [],
          fieldSources: {
            iast: 'db-original',
            classicalTranslitZh: 'db-original',
            meaningZh: 'db-original',
            meaningEn: 'db-original',
          },
        },
      ],
    };

    const classicalHtml = renderToStaticMarkup(
      React.createElement(FullDharaniSummaryCard, {
        entry: syntheticEntry,
        config: ALL_LAYERS_ON,
        initialActiveColumn: 'classical',
        activeVerseIndex: 2,
        onToggleBracketIast: () => {},
        onPlayVerse: () => {},
      })
    );

    // Sparse classical column skips empty verse 2 and keeps exact verse numbers [1, 3]
    const classicalRow = extractRowHtml(classicalHtml, '古汉语音译');
    expect(extractVerseNumIndices(classicalRow)).toEqual([1, 3]);

    // Active verse 2 gets active-spoken highlight and active verse number badge on both combined and IAST columns
    const iastHtml = renderToStaticMarkup(
      React.createElement(FullDharaniSummaryCard, {
        entry: syntheticEntry,
        config: ALL_LAYERS_ON,
        initialActiveColumn: 'iast',
        activeVerseIndex: 2,
        onToggleBracketIast: () => {},
        onPlayVerse: () => {},
      })
    );
    const iastRow = extractRowHtml(iastHtml, '梵文 IAST');
    expect(extractVerseNumIndices(iastRow)).toEqual([1, 2, 3]);
    expect(iastRow).toContain('active-spoken');
    expect(iastRow).toContain('class="summary-verse-num is-active is-playable" data-verse-index="2"');
    expect(iastRow).not.toContain('class="summary-verse-num is-active is-playable" data-verse-index="1"');

    // Combined tab also embeds playback-identical shrunken phonetics beneath Siddhaṃ
    const combinedHtml = renderToStaticMarkup(
      React.createElement(FullDharaniSummaryCard, {
        entry: syntheticEntry,
        config: ALL_LAYERS_ON,
        activeVerseIndex: 2,
        onToggleBracketIast: () => {},
        onPlayVerse: () => {},
      })
    );
    expect(combinedHtml).toContain('class="siddham-phonetic-sub"');
    expect(combinedHtml).toContain('拿');
    expect(combinedHtml).toContain('摩');
    expect(combinedHtml).toContain('class="summary-verse-num is-active is-playable" data-verse-index="2"');
  });

  it('prevents mixed-provenance Siddhaṃ & IAST cells from turning white during active recitation playback', () => {
    const fangshanEntry = TWELVE_DATABASES_ADAPTED_DHARANIS.find((e) =>
      e.id.includes('pF28p0113a1901')
    )!;
    expect(fangshanEntry).toBeDefined();

    // Pick a verse that carries genuine mixed-provenance segments
    const mixedVerse = fangshanEntry.verses.find(
      (v) => v.siddhamOrigin === 'mixed' || v.fieldSources?.siddham === 'mixed'
    );
    const targetVerseIndex = mixedVerse ? mixedVerse.index : fangshanEntry.verses[0].index;

    const combinedHtml = renderToStaticMarkup(
      React.createElement(FullDharaniSummaryCard, {
        entry: fangshanEntry,
        config: ALL_LAYERS_ON,
        activeVerseIndex: targetVerseIndex,
        onToggleBracketIast: () => {},
        onPlayVerse: () => {},
      })
    );

    // Active summary verse carries both inline-syl-token and active-spoken, and contains mixed provenance cells
    expect(combinedHtml).toMatch(
      new RegExp(
        `data-summary-verse="${targetVerseIndex}"[^>]*class="summary-verse-text inline-syl-token active-spoken`
      )
    );
    expect(combinedHtml).toMatch(/siddham-ruby-cell[^"]*prov-seg-orig/);
    expect(combinedHtml).toMatch(/siddham-ruby-cell[^"]*prov-seg-ref/);

    const readerCss = fs.readFileSync(
      path.resolve(__dirname, '../../src/styles/reader.css'),
      'utf8'
    );

    const whiteRuleIdx = readerCss.indexOf(
      '.inline-syl-token.active-spoken .prov-seg-orig,'
    );
    expect(whiteRuleIdx).toBeGreaterThan(-1);

    const lightOverrideSelector =
      '.script-content-siddham.has-under-stack .summary-verse-text.active-spoken .prov-seg-ref';
    const lightOverrideIdx = readerCss.indexOf(lightOverrideSelector);
    expect(lightOverrideIdx).toBeGreaterThan(whiteRuleIdx);
    expect(readerCss.slice(lightOverrideIdx, lightOverrideIdx + 220)).toContain(
      'color: var(--accent-vermilion) !important;'
    );

    const lightCellBgSelector =
      '.script-content-siddham.has-under-stack .summary-verse-text.active-spoken .siddham-ruby-cell';
    const lightCellBgIdx = readerCss.indexOf(lightCellBgSelector);
    expect(lightCellBgIdx).toBeGreaterThan(whiteRuleIdx);
    expect(readerCss.slice(lightCellBgIdx, lightCellBgIdx + 240)).toContain(
      'background: var(--accent-vermilion-soft) !important;'
    );

    const darkOverrideSelector =
      "[data-theme='dark'] .script-content-siddham.has-under-stack .summary-verse-text.active-spoken .prov-seg-ref";
    const darkOverrideIdx = readerCss.indexOf(darkOverrideSelector);
    expect(darkOverrideIdx).toBeGreaterThan(whiteRuleIdx);
    expect(readerCss.slice(darkOverrideIdx, darkOverrideIdx + 220)).toContain(
      'color: var(--accent-gold) !important;'
    );

    const darkCellBgSelector =
      "[data-theme='dark'] .script-content-siddham.has-under-stack .summary-verse-text.active-spoken .siddham-ruby-cell";
    const darkCellBgIdx = readerCss.indexOf(darkCellBgSelector);
    expect(darkCellBgIdx).toBeGreaterThan(whiteRuleIdx);
    expect(readerCss.slice(darkCellBgIdx, darkCellBgIdx + 240)).toContain(
      'background: var(--accent-gold-soft) !important;'
    );

    // Inner word-stack cells must remain transparent !important so they don't double-tint
    expect(readerCss).toMatch(
      /\.script-content-siddham\.has-under-stack \.summary-verse-text\.active-spoken \.siddham-word-stack \.siddham-ruby-cell\s*\{[^}]*background:\s*transparent\s*!important;/
    );
    expect(readerCss).toMatch(
      /\[data-theme='dark'\] \.script-content-siddham\.has-under-stack \.summary-verse-text\.active-spoken \.siddham-word-stack \.siddham-ruby-cell\s*\{[^}]*background:\s*transparent\s*!important;/
    );
  });
});
