import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from '../../src/App';
import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';

describe('Default landing dhāraṇī & provenance badge containment', () => {
  it('opens directly on DB1 Fangshan Śūraṅgama Dhāraṇī (F28n1071 · 卷2 0006a13+0006a14) with full 487 verses and 575 stone Siddhaṃ tokens', () => {
    const primary = FIRST_SCREEN_CORPUS[0];
    expect(primary).toBeDefined();
    expect(primary.id).toBe('db1-fangshan-F28n1071_pF28p0006a1401');
    expect(primary.provenance.databaseId).toBe('db1_fangshan');
    expect(primary.taishoNo).toContain('F28n1071');
    expect(primary.taishoNo).toContain('0006a13');
    expect(primary.verses.length).toBe(487);
    expect(primary.provenance.cbetaInterlinearTokens?.length).toBe(575);

    const html = renderToStaticMarkup(React.createElement(App));
    expect(html).toContain('F28n1071 · 卷2 (0006a13)');
    expect(html).toContain('大佛頂如來廣放光明聚現大白傘盖遍覆三千界');
    expect(html).toContain('原刻悉昙 575字 ＋ 林氏法拟构补全');
    expect(html).toContain('原刻(575字)');
    expect(html).toContain('林氏法拟构');
    expect(html).toContain('value="db1_fangshan"');
  });

  it('prevents .prov-origin-badge (e.g. 原刻(571字)+林氏法拟构) from overflowing .script-label column boundaries in reader.css', () => {
    const css = fs.readFileSync(
      path.join(process.cwd(), 'src', 'styles', 'reader.css'),
      'utf8'
    );

    const badgeRuleMatch = css.match(/\.prov-origin-badge\s*\{[\s\S]*?\}/);
    expect(badgeRuleMatch).not.toBeNull();
    const badgeRule = badgeRuleMatch![0];
    expect(badgeRule).not.toContain('white-space: nowrap');
    expect(badgeRule).toContain('flex-wrap: wrap');
    expect(badgeRule).toContain('max-width: 100%');
    expect(badgeRule).toContain('white-space: normal');

    const labelRuleMatch = css.match(/\.script-label\s*\{[\s\S]*?\}/);
    expect(labelRuleMatch).not.toBeNull();
    expect(labelRuleMatch![0]).toContain('max-width: 100%');
  });
});
