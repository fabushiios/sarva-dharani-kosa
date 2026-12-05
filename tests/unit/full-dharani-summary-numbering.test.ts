import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FullDharaniSummaryCard } from '../../src/components/reader/FullDharaniSummaryCard';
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

function extractRowHtml(fullHtml: string, rowLabel: string): string {
  const marker = `<span>${rowLabel}</span>`;
  const idx = fullHtml.indexOf(marker);
  expect(idx, `Row "${rowLabel}" should exist in summary HTML`).toBeGreaterThan(-1);
  const nextRowIdx = fullHtml.indexOf('<div class="script-row ', idx + marker.length);
  return nextRowIdx > -1 ? fullHtml.slice(idx, nextRowIdx) : fullHtml.slice(idx);
}

function extractVerseNumIndices(rowHtml: string): number[] {
  const matches = [...rowHtml.matchAll(/class="summary-verse-num[^"]*"[^>]*data-verse-index="(\d+)"[^>]*>(\d+)<\/span>/g)];
  for (const m of matches) {
    expect(m[1]).toBe(m[2]);
  }
  return matches.map((m) => Number(m[1]));
}

describe('FullDharaniSummaryCard — Share-Poster Style Clause Number Separators', () => {
  it('numbers every sentence across ALL 8 rows (including mixed Siddhaṃ) on DB1 Fangshan F28n1071_pF28p0113a1901 (256 verses)', () => {
    const entry = TWELVE_DATABASES_ADAPTED_DHARANIS.find((e) =>
      e.id.includes('pF28p0113a1901')
    );
    expect(entry).toBeDefined();
    expect(entry!.verses.length).toBe(256);

    const html = renderToStaticMarkup(
      React.createElement(FullDharaniSummaryCard, {
        entry: entry!,
        config: ALL_LAYERS_ON,
        onToggleBracketIast: () => {},
        onPlayVerse: () => {},
      })
    );

    const expectedAll256 = Array.from({ length: 256 }, (_, i) => i + 1);
    for (const label of [
      '悉昙梵字',
      '梵音拼读',
      '天城梵文',
      '梵文 IAST',
      '古汉语音译',
      '国际音标',
      '汉文释义',
      '英文释义',
    ]) {
      const rowHtml = extractRowHtml(html, label);
      const nums = extractVerseNumIndices(rowHtml);
      expect(nums, `Row "${label}" should have exact verse numbers 1..256`).toEqual(expectedAll256);
      // Every marker is glued to the preceding clause via a non-breaking space wrapper to prevent line-start orphans
      expect(rowHtml).toContain('summary-verse-num-wrap');
      expect(rowHtml).toMatch(/\u00A0<span\b[^>]*class="summary-verse-num/);
    }

    // Mixed provenance highlights remain intact on Siddhaṃ row
    const siddhamRow = extractRowHtml(html, '悉昙梵字');
    expect(siddhamRow).toContain('prov-seg-orig');
    expect(siddhamRow).toContain('prov-seg-ref');

    // No legacy vertical-bar separators injected between clauses in phonetic / IAST / IPA / classical rows
    expect(extractRowHtml(html, '梵音拼读')).not.toContain(' ｜ ');
    expect(extractRowHtml(html, '梵文 IAST')).not.toContain(' | ');
    expect(extractRowHtml(html, '古汉语音译')).not.toContain(' ｜ ');
    expect(extractRowHtml(html, '国际音标')).not.toContain(' | ');
  });

  it('numbers every sentence on non-mixed multi-verse entries (e.g. curated Sanskrit Great Compassion / Śūraṅgama)', () => {
    const entry = FIRST_SCREEN_CORPUS.find((e) => e.verses.length >= 5 && e.verses.length <= 120);
    expect(entry).toBeDefined();

    const html = renderToStaticMarkup(
      React.createElement(FullDharaniSummaryCard, {
        entry: entry!,
        config: ALL_LAYERS_ON,
        onToggleBracketIast: () => {},
        onPlayVerse: () => {},
      })
    );

    const expectedNums = entry!.verses.map((v) => v.index);
    for (const label of ['悉昙梵字', '梵音拼读', '天城梵文', '梵文 IAST', '国际音标']) {
      const rowHtml = extractRowHtml(html, label);
      expect(extractVerseNumIndices(rowHtml), `Row "${label}" numbers`).toEqual(expectedNums);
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

    const html = renderToStaticMarkup(
      React.createElement(FullDharaniSummaryCard, {
        entry: syntheticEntry,
        config: ALL_LAYERS_ON,
        activeVerseIndex: 2,
        onToggleBracketIast: () => {},
        onPlayVerse: () => {},
      })
    );

    // Sparse classical row skips empty verse 2 and keeps exact verse numbers [1, 3]
    const classicalRow = extractRowHtml(html, '古汉语音译');
    expect(extractVerseNumIndices(classicalRow)).toEqual([1, 3]);

    // Active verse 2 gets active-spoken highlight and active verse number badge in full rows
    const iastRow = extractRowHtml(html, '梵文 IAST');
    expect(extractVerseNumIndices(iastRow)).toEqual([1, 2, 3]);
    expect(iastRow).toContain('active-spoken');
    expect(iastRow).toContain('class="summary-verse-num is-active is-playable" data-verse-index="2"');
    expect(iastRow).not.toContain('class="summary-verse-num is-active is-playable" data-verse-index="1"');
  });
});
