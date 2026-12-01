import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  MERIT_TAGS,
  formatMeritProvenanceLabel,
  lookupCatalogMerit,
  lookupFullMerit,
  type MeritCatalogPatchItem,
  type MeritsIndexPayload,
} from '../../src/services/corpus/meritsService';
import { DharaniReader } from '../../src/components/reader/DharaniReader';
import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';
import {
  findMeritMatchesInParagraphs,
  locateQuoteSpanInText,
} from '../../src/core/merits/meritHighlighter';

describe('Merits Independent Column & Reader Merits Tab', () => {
  it('resolves catalog patch and full merit profiles across canon, canon-scripture, and cbetaId keys', () => {
    const patch: Record<string, MeritCatalogPatchItem> = {
      'canon:T19n0967': {
        s: '净除一切罪业恶道苦，增寿除病，超生极乐净土',
        t: ['消业灭罪', '延寿愈病', '超度往生'],
        p: 'llm-grounded',
      },
      'usnisa-vijaya-dharani': {
        s: '灭五逆罪、离三恶趣、延寿满愿',
        t: ['消业灭罪', '延寿愈病'],
        p: 'curated-llm-refined',
      },
    };

    expect(lookupCatalogMerit(patch, 'T19n0967')?.s).toContain('净除一切罪业恶道苦');
    expect(lookupCatalogMerit(patch, 'canon-scripture-T19n0967')?.t).toContain('超度往生');
    expect(lookupCatalogMerit(patch, 'some-custom-id', 'T19n0967')?.p).toBe('llm-grounded');
    expect(lookupCatalogMerit(patch, 'usnisa-vijaya-dharani')?.p).toBe('curated-llm-refined');
    expect(lookupCatalogMerit(patch, 'non-existent-id')).toBeNull();

    const fullIndex: MeritsIndexPayload = {
      version: '1.0.0',
      models: ['MITRA-Qwen3.5-9B-IT-Q8_0', 'Qwen3.5-122B-A10B-UD-Q4_K_XL'],
      generatedAt: '2026-12-01T00:00:00Z',
      entries: {
        'canon:T19n1022A': {
          hasMerits: true,
          shortSummaryZh: '礼拜供养宝箧印塔灭八十亿劫重罪、生免灾殃、死生佛家',
          tags: ['消业灭罪', '息灾护身', '超度往生'],
          bulletPointsZh: ['灭除八十亿劫生死重罪', '塞地狱门，开菩提路'],
          practiceConditionZh: '一香一华礼拜供养、右绕此塔',
          evidenceQuotes: [
            {
              paraIndex: 18,
              quote: '八十億劫生死重罪一時消滅，生免災殃，死生佛家',
              verified: true,
              sourceRef: 'T19n1022A',
            },
          ],
          provenance: 'llm-grounded',
          modelUsed: 'Qwen3.5-122B-A10B-UD-Q4_K_XL',
        },
      },
    };

    const hit = lookupFullMerit(fullIndex, 'canon-scripture-T19n1022A');
    expect(hit?.hasMerits).toBe(true);
    expect(hit?.evidenceQuotes[0]?.paraIndex).toBe(18);
    expect(MERIT_TAGS.length).toBe(8);
    expect(formatMeritProvenanceLabel('llm-grounded')).toBe('原典核验提取');
    expect(formatMeritProvenanceLabel('curated-llm-refined')).toBe('精校原典提炼');
  });

  it('renders the independent 功德利益 tab inside DharaniReader SSR output', () => {
    const entry = FIRST_SCREEN_CORPUS[0];
    const html = renderToStaticMarkup(
      React.createElement(DharaniReader, {
        entry,
        allEntries: FIRST_SCREEN_CORPUS,
        canonCatalog: [],
        scriptConfig: {
          showSiddham: true,
          showDevanagari: true,
          showIast: true,
          showModernPhoneticZh: true,
          showPhoneticIastBracket: true,
          showClassicalZh: true,
          showIpa: false,
          showMeaningZh: true,
          showMeaningEn: false,
          showWordGloss: false,
          showFullCombinedSummary: true,
          showProsodyMeter: false,
          hideDerivedReference: false,
        },
        onScriptConfigChange: () => {},
        isBookmarked: false,
        onToggleBookmark: () => {},
        playbackState: {
          isPlaying: false,
          isLoadingAudio: false,
          currentVerseIndex: null,
          currentSyllableIndex: null,
          verseProgress: 0,
          rate: 0.9,
          voice: 'male',
          mode: 'neural-vits-48k',
          omDroneActive: false,
          autoScroll: false,
        },
        onPlayAllVerses: () => {},
        onStopPlayback: () => {},
        onPlaySingleVerse: () => {},
        onPlaySingleSyllable: () => {},
      })
    );

    expect(html).toContain('id="parallel-tab-merits"');
    expect(html).toContain('功德利益');
  });

  it('locates verified merit quotes across Trad/Simp variants and highlights secondary merit clauses inline', () => {
    const paragraphs = [
      { kind: 'head', text: '一切如來心祕密全身舍利寶篋印陀羅尼經' },
      { kind: 'p', text: '如是我聞。一時佛在摩伽陀國無垢園中寶光明池。' },
      {
        kind: 'p',
        text: '若有有情能於此塔，一香一華禮拜供養，八十億劫生死重罪一時消滅，生免災殃，死生佛家。若有應墮阿鼻地獄，若於此塔，或一禮拜，或一右繞，塞地獄門，開菩提路。',
      },
      {
        kind: 'p',
        text: '爾時世尊告金剛手言：受持讀誦此陀羅尼者，一切病苦悉皆消滅，所求滿願，諸佛護念。',
      },
    ];

    // Simplified quote against Traditional CBETA original
    const span = locateQuoteSpanInText(
      paragraphs[2].text,
      '八十亿劫生死重罪一时消灭，生免灾殃，死生佛家'
    );
    expect(span).not.toBeNull();
    expect(paragraphs[2].text.slice(span![0], span![1])).toContain('八十億劫生死重罪一時消滅');

    const matches = findMeritMatchesInParagraphs(paragraphs, {
      hasMerits: true,
      shortSummaryZh: '灭八十亿劫重罪、塞地狱门、开菩提路',
      tags: ['消业灭罪', '超度往生'],
      bulletPointsZh: ['灭八十亿劫重罪'],
      practiceConditionZh: '礼拜供养右绕',
      evidenceQuotes: [
        {
          paraIndex: 2,
          quote: '八十亿劫生死重罪一时消灭，生免灾殃，死生佛家',
          verified: true,
          sourceRef: 'T19n1022A',
        },
      ],
      provenance: 'llm-grounded',
    });

    expect(matches.verifiedParaIndex).toBe(2);
    expect(matches.orderedParaIndices).toEqual([2, 3]);
    expect(matches.spansByPara.get(2)?.some((s) => s.kind === 'verified')).toBe(true);
    expect(matches.spansByPara.get(3)?.length).toBeGreaterThan(0);
    expect(matches.sentences.length).toBeGreaterThanOrEqual(2);
    expect(matches.sentences[0].sectionHeading).toBe('一切如來心祕密全身舍利寶篋印陀羅尼經');
    expect(matches.sentences.some((s) => s.kind === 'verified')).toBe(true);
  });
});
