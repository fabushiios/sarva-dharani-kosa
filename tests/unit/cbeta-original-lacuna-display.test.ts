import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  countCbetaLacunaStats,
  normalizeCbetaLacunaAndCjkSpacing,
  splitTextByLacunaRuns,
} from '../../src/core/chinese/cbetaOriginalDisplay';
import { parseCbetaXml } from '../../src/services/cbeta/cbetaLiveService';
import { InlineOriginalTextPanel } from '../../src/components/reader/InlineOriginalTextPanel';
import type { DharaniEntry } from '../../src/types/kosaTypes';

const ROOT = process.cwd();

function makeTestEntry(overrides?: Partial<DharaniEntry>): DharaniEntry {
  return {
    id: 'canon-scripture-T85n2906',
    titleZh: '三萬佛同根本神祕之印並法龍種上尊王佛法',
    titleSanskritIast: '',
    categoryId: 'sutra-canon' as DharaniEntry['categoryId'],
    tradition: 'chinese',
    translatorZh: '失译 / 阙名',
    dynastyZh: '唐',
    sutraSourceZh: '大正藏 T85n2906',
    deityZh: '',
    meritsAndSummaryZh: '',
    recitationTipsZh: '',
    verses: [],
    provenance: {
      cbetaId: 'T85n2906',
      cbetaOnlineUrl: 'https://cbetaonline.dila.edu.tw/zh/T85n2906',
      xmlSourceUrl: 'https://raw.githubusercontent.com/cbeta-org/xml-p5/master/T/T85/T85n2906.xml',
    },
    ...overrides,
  } as DharaniEntry;
}

describe('CBETA original scripture lacuna (□) & spacing display', () => {
  it('1. normalizeCbetaLacunaAndCjkSpacing fixes T85n2906 broken spaces while preserving ASCII/Latin/IAST', () => {
    expect(
      normalizeCbetaLacunaAndCjkSpacing('□□□□□□□□□□□□□ □□□□□□□年化為流星。流星千年 □□□□□')
    ).toBe('□□□□□□□□□□□□□□□□□□□□年化為流星。流星千年□□□□□');

    expect(normalizeCbetaLacunaAndCjkSpacing('□□□ 昌。一名含映。')).toBe('□□□昌。一名含映。');
    expect(normalizeCbetaLacunaAndCjkSpacing('太清此飛仙之法 。 勿 □□□ □□□')).toBe(
      '太清此飛仙之法。勿□□□□□□'
    );

    // Strictly preserve ASCII/Latin/numbers/IAST spacing
    expect(normalizeCbetaLacunaAndCjkSpacing('No. 2906')).toBe('No. 2906');
    expect(normalizeCbetaLacunaAndCjkSpacing('namaḥ sarva tathāgatebhyaḥ')).toBe(
      'namaḥ sarva tathāgatebhyaḥ'
    );
    expect(normalizeCbetaLacunaAndCjkSpacing('(一) 南無 □□ 莎訶', { isDharani: true })).toBe(
      '(一) 南無□□莎訶'
    );
  });

  it('2. parseCbetaXml collapses <lb/> and <pb/> spaces across □ runs in T85n2906-like XML', () => {
    const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
<TEI xmlns="http://www.tei-c.org/ns/1.0" xmlns:cb="http://www.cbeta.org/ns/1.0" xml:id="T85n2906">
  <teiHeader><fileDesc><titleStmt>
    <title level="m" xml:lang="zh-Hant">三萬佛同根本神祕之印並法龍種上尊王佛法</title>
  </titleStmt></fileDesc></teiHeader>
  <text><body>
    <cb:docNumber>No. 2906</cb:docNumber>
    <cb:juan n="001" fun="open"><cb:jhead>三萬佛同根本神秘之印並法龍
    <lb n="1449b26" ed="T"/>種上尊王佛法</cb:jhead></cb:juan>
    <cb:div type="other"><p xml:id="pT85p1449b2801">光紫色而□□□□□□□□□□□□□
    <lb n="1449b29" ed="T"/>□□□□□□□年化為流星。流星千年
    <pb n="1449c" xml:id="T85.2906.1449c" ed="T"/>
    <lb n="1449c01" ed="T"/>□□□□□□□□□□□□□□□□□為浮水。</p></cb:div>
  </body></text>
</TEI>`;

    const parsed = parseCbetaXml(
      'T85n2906',
      'T85',
      sampleXml,
      'https://raw.githubusercontent.com/cbeta-org/xml-p5/master/T/T85/T85n2906.xml'
    );
    const bodyPara = parsed.fullParagraphs.find((p) => p.text.includes('光紫色而'));
    expect(bodyPara).toBeDefined();
    expect(bodyPara!.text).toContain('光紫色而□□□□□□□□□□□□□□□□□□□□年化為流星。');
    expect(bodyPara!.text).toContain('流星千年□□□□□□□□□□□□□□□□□為浮水。');
    expect(bodyPara!.text).not.toMatch(/□\s+□/);
    expect(bodyPara!.text).not.toMatch(/年\s+□/);
    expect(bodyPara!.text).not.toMatch(/□\s+為/);
    const docNumPara = parsed.fullParagraphs.find((p) => p.text.includes('No.'));
    expect(docNumPara?.text).toBe('No. 2906');
  });

  it('3. countCbetaLacunaStats and splitTextByLacunaRuns accurately measure damaged vs intact sutras', () => {
    const damaged = [
      { text: '光紫色而□□□□□□□□□□□□□□□□□□□□年化為流星。' },
      { text: '可長生不死□年。' },
    ];
    expect(countCbetaLacunaStats(damaged)).toEqual({
      runCount: 2,
      charCount: 21,
      maxRunLength: 20,
    });
    expect(splitTextByLacunaRuns('可長生不死□年。')).toEqual([
      { type: 'text', text: '可長生不死' },
      { type: 'lacuna', count: 1, raw: '□' },
      { type: 'text', text: '年。' },
    ]);

    const intact = [{ text: '如是我聞。一時佛在舍衛國祇樹給孤獨園。' }];
    expect(countCbetaLacunaStats(intact)).toEqual({
      runCount: 0,
      charCount: 0,
      maxRunLength: 0,
    });
    expect(splitTextByLacunaRuns(intact[0].text)).toEqual([
      { type: 'text', text: intact[0].text },
    ]);
  });

  it('4. InlineOriginalTextPanel SSR renders lacuna notice + compact 缺N字 chips for damaged manuscripts and omits them for intact sutras', () => {
    const damagedHtml = renderToStaticMarkup(
      React.createElement(InlineOriginalTextPanel, {
        entry: makeTestEntry(),
        mode: 'inline',
        initialLanguage: 'original',
        initialBilingual: false,
        initialManifest: null,
        initialLoadedSource: {
          title: '三萬佛同根本神祕之印並法龍種上尊王佛法 (T85n2906)',
          byline: '失译 / 阙名',
          sourceBadgeZh: 'CBETA 藏经全文 (T85n2906)',
          lang: 'zh-Hant',
          paragraphs: [
            { kind: 'head', text: '三萬佛同根本神秘之印並法龍種上尊王佛法' },
            {
              kind: 'text',
              text: '光紫色而□□□□□□□□□□□□□□□□□□□□年化為流星。可長生不死□年。',
            },
          ],
        },
      })
    );

    expect(damagedHtml).toContain('orig-lacuna-notice');
    expect(damagedHtml).toContain('显示原貌 □');
    expect(damagedHtml).toContain('orig-lacuna-chip');
    expect(damagedHtml).toContain('缺20字');
    expect(damagedHtml).toContain('>缺<');
    expect(damagedHtml).not.toContain('□□□□□□□□□□□□□□□□□□□□');

    const intactHtml = renderToStaticMarkup(
      React.createElement(InlineOriginalTextPanel, {
        entry: makeTestEntry({ id: 'canon-scripture-T12n0366', titleZh: '佛說阿彌陀經' }),
        mode: 'inline',
        initialLanguage: 'original',
        initialBilingual: false,
        initialManifest: null,
        initialLoadedSource: {
          title: '佛說阿彌陀經 (T12n0366)',
          byline: '姚秦 鳩摩羅什譯',
          sourceBadgeZh: 'CBETA 藏经全文 (T12n0366)',
          lang: 'zh-Hant',
          paragraphs: [
            { kind: 'head', text: '佛說阿彌陀經' },
            { kind: 'text', text: '如是我聞。一時佛在舍衛國祇樹給孤獨園。' },
          ],
        },
      })
    );

    expect(intactHtml).not.toContain('orig-lacuna-notice');
    expect(intactHtml).not.toContain('orig-lacuna-chip');
  });

  it('5. originalReader.css uses text-align: start on .inline-orig-p & .scripture-bilingual-col.is-orig and defines lacuna styles', () => {
    const css = fs.readFileSync(path.join(ROOT, 'src/styles/originalReader.css'), 'utf8');

    const origPMatch = css.match(/\.inline-orig-p\s*\{[^}]*\}/);
    expect(origPMatch).not.toBeNull();
    expect(origPMatch![0]).toContain('text-align: start;');
    expect(origPMatch![0]).not.toContain('text-align: justify;');

    const biOrigMatch = css.match(/\.scripture-bilingual-col\.is-orig\s*\{[^}]*\}/);
    expect(biOrigMatch).not.toBeNull();
    expect(biOrigMatch![0]).toContain('text-align: start;');
    expect(biOrigMatch![0]).not.toContain('text-align: justify;');

    expect(css).toContain('.orig-lacuna-notice');
    expect(css).toContain('.orig-lacuna-chip');
    expect(css).toContain('.orig-lacuna-raw');
    expect(css).toContain('word-break: break-all;');
  });
});
