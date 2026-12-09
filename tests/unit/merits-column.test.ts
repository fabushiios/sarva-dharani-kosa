import zlib from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  LEGACY_MERITS_CACHE_BUCKETS,
  MERITS_CACHE_BUCKET,
  MERITS_INDEX_V1_FILENAME,
  MERITS_INDEX_V2_FILENAME,
  MERIT_TAGS,
  formatMeritProvenanceLabel,
  hashMeritKeyToBucketHex,
  loadMeritsCatalogPatch,
  loadMeritsEntry,
  loadMeritsFullIndex,
  lookupCatalogMerit,
  lookupFullMerit,
  normalizeMeritProfile,
  purgeLegacyMeritsCaches,
  resetMeritsServiceState,
  type MeritArchetype,
  type MeritCatalogPatchItem,
  type MeritsIndexPayload,
  type ScriptureMeritProfile,
} from '../../src/services/corpus/meritsService';
import { DharaniReader } from '../../src/components/reader/DharaniReader';
import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';
import {
  MERIT_ARCHETYPE_LABELS,
  findMeritMatchesInParagraphs,
  formatMeritArchetypeLabel,
  isTranslatorBylineHeading,
  locateQuoteSpanInText,
  normalizeMeritSourceLang,
  normalizeMeritSourceRef,
} from '../../src/core/merits/meritHighlighter';

function makeGzipResponse(data: unknown, status = 200): Response {
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(data), 'utf8'));
  return new Response(gz, {
    status,
    headers: { 'content-type': 'application/gzip' },
  });
}

function makeHtmlResponse(status = 200): Response {
  return new Response('<!doctype html><html><body>SPA fallback</body></html>', {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

function createMockCacheStorage(initialBuckets: Record<string, Map<string, Response>> = {}) {
  const buckets = new Map<string, Map<string, Response>>(Object.entries(initialBuckets));
  const opened: string[] = [];
  const deleted: string[] = [];
  const putCalls: Array<{ bucket: string; key: string }> = [];

  const cachesMock = {
    open: vi.fn(async (name: string) => {
      opened.push(name);
      if (!buckets.has(name)) buckets.set(name, new Map());
      const store = buckets.get(name)!;
      return {
        match: vi.fn(async (key: string) => store.get(key)?.clone()),
        put: vi.fn(async (key: string, resp: Response) => {
          putCalls.push({ bucket: name, key });
          store.set(key, resp.clone());
        }),
      };
    }),
    delete: vi.fn(async (name: string) => {
      deleted.push(name);
      return buckets.delete(name);
    }),
    has: vi.fn(async (name: string) => buckets.has(name)),
    keys: vi.fn(async () => [...buckets.keys()]),
  };

  return { cachesMock, buckets, opened, deleted, putCalls };
}

describe('1. Merits Catalog & Full Profile Lookup + SSR Smoke', () => {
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
    expect(lookupCatalogMerit(patch, 'toString')).toBeNull();

    const fullIndex: MeritsIndexPayload = {
      version: '2.0.0',
      specVersion: '2.0',
      models: ['MITRA-Qwen3.5-9B-IT-Q8_0', 'Qwen3.5-122B-A10B-UD-Q4_K_XL'],
      generatedAt: '2026-12-01T00:00:00Z',
      entries: {
        'canon:T19n1022A': {
          hasMerits: true,
          summaryZh: '礼拜供养宝箧印塔灭八十亿劫重罪、生免灾殃、死生佛家',
          tags: ['消业灭罪', '息灾护身', '超度往生'],
          bulletPointsZh: ['灭除八十亿劫生死重罪', '塞地狱门，开菩提路'],
          evidenceQuotes: [
            {
              paraIndex: 18,
              quote: '八十億劫生死重罪一時消滅，生免災殃，死生佛家',
              verified: true,
              sourceRef: 'T19n1022A',
              sourceLang: 'lzh',
              archetype: 'DIRECT_ANUSAMSA',
              sectionHeading: '一切如來心祕密全身舍利寶篋印陀羅尼經',
            },
          ],
          provenance: 'llm-grounded',
          model: 'Qwen3.5-122B-A10B-UD-Q4_K_XL',
          specVersion: '2.0',
        },
        'curated-own-entry': {
          hasMerits: true,
          shortSummaryZh: '精校单咒功德摘要',
          tags: ['消业灭罪'],
          bulletPointsZh: ['精校要点'],
          practiceConditionZh: '至诚诵持',
          evidenceQuotes: [],
          provenance: 'curated-llm-refined',
          modelUsed: 'GLM-4.5-Air',
        },
      },
    };

    const hit = lookupFullMerit(fullIndex, 'canon-scripture-T19n1022A');
    expect(hit?.hasMerits).toBe(true);
    expect(hit?.summaryZh).toContain('灭八十亿劫重罪');
    expect(hit?.shortSummaryZh).toBe(hit?.summaryZh);
    expect(hit?.model).toBe('Qwen3.5-122B-A10B-UD-Q4_K_XL');
    expect(hit?.modelUsed).toBe('Qwen3.5-122B-A10B-UD-Q4_K_XL');
    expect(hit?.specVersion).toBe('2.0');
    expect(hit?.evidenceQuotes[0]?.paraIndex).toBe(18);
    expect(hit?.evidenceQuotes[0]?.archetype).toBe('DIRECT_ANUSAMSA');
    expect(hit?.evidenceQuotes[0]?.sourceLang).toBe('lzh');

    // Curated own key takes precedence over linked cbetaId
    const curatedHit = lookupFullMerit(fullIndex, 'curated-own-entry', 'T19n1022A');
    expect(curatedHit?.provenance).toBe('curated-llm-refined');
    expect(curatedHit?.summaryZh).toBe('精校单咒功德摘要');
    expect(curatedHit?.model).toBe('GLM-4.5-Air');

    // Linked cbetaId fallback when curated key absent
    const cbetaFallback = lookupFullMerit(fullIndex, 'unknown-curated-id', 'T19n1022A');
    expect(cbetaFallback?.evidenceQuotes[0]?.sourceRef).toBe('T19n1022A');

    // normalizeMeritProfile populates both aliases symmetrically
    const normV1 = normalizeMeritProfile({
      hasMerits: true,
      shortSummaryZh: 'v1 摘要',
      tags: ['满愿成就'],
      bulletPointsZh: [],
      evidenceQuotes: [],
      provenance: 'llm-grounded',
      modelUsed: 'Qwen3.5-122B',
    });
    expect(normV1.summaryZh).toBe('v1 摘要');
    expect(normV1.model).toBe('Qwen3.5-122B');

    // Empty-string / whitespace alias shadowing falls back cleanly to non-empty alias
    const normEmptyAlias = normalizeMeritProfile({
      hasMerits: true,
      summaryZh: '',
      shortSummaryZh: '  实际摘要  ',
      tags: ['消业灭罪'],
      bulletPointsZh: [],
      evidenceQuotes: [],
      provenance: 'llm-grounded',
      model: '   ',
      modelUsed: 'Qwen3.5-122B',
    });
    expect(normEmptyAlias.summaryZh).toBe('实际摘要');
    expect(normEmptyAlias.shortSummaryZh).toBe('实际摘要');
    expect(normEmptyAlias.model).toBe('Qwen3.5-122B');
    expect(normEmptyAlias.modelUsed).toBe('Qwen3.5-122B');

    const normBothEmpty = normalizeMeritProfile({
      hasMerits: true,
      summaryZh: '  ',
      shortSummaryZh: '',
      tags: [],
      bulletPointsZh: [],
      evidenceQuotes: [],
      provenance: 'llm-grounded',
      model: ' ',
      modelUsed: '',
    });
    expect(normBothEmpty.summaryZh).toBe('');
    expect(normBothEmpty.model).toBeUndefined();
    expect(normBothEmpty.modelUsed).toBeUndefined();

    // lookupCatalogMerit rejects primitive metadata keys (e.g. version: '1.0') and JSON own __proto__
    const patchWithMeta = {
      version: '1.0',
      'canon:T20n1153': { s: '正常功德', t: ['消业灭罪'], p: 'llm-grounded' },
    } as unknown as Record<string, MeritCatalogPatchItem>;
    expect(lookupCatalogMerit(patchWithMeta, 'version')).toBeNull();
    expect(lookupCatalogMerit(patchWithMeta, 'T20n1153')?.s).toBe('正常功德');

    const parsedProtoPatch = JSON.parse(
      '{"__proto__":{"s":"EVIL","t":[],"p":"llm-grounded"}}'
    ) as Record<string, MeritCatalogPatchItem>;
    expect(lookupCatalogMerit(parsedProtoPatch, '__proto__')).toBeNull();
    expect(lookupCatalogMerit(parsedProtoPatch, 'constructor')).toBeNull();

    // lookupFullMerit rejects corrupted primitive entries instead of spreading string characters
    const corruptedIndex = {
      version: '2.0',
      generatedAt: '2026-12-01',
      entries: {
        'canon:T19n0967': 'corrupted-string',
      },
    } as unknown as MeritsIndexPayload;
    expect(lookupFullMerit(corruptedIndex, 'T19n0967')).toBeNull();

    expect(MERIT_TAGS.length).toBe(8);
    expect(formatMeritProvenanceLabel('llm-grounded')).toBe('原典核验提取');
    expect(formatMeritProvenanceLabel('curated-llm-refined')).toBe('精校原典提炼');
    expect(formatMeritProvenanceLabel('rule-non-merit-genre')).toBe('非功德类文献');
    expect(formatMeritProvenanceLabel('none')).toBe('原典未载功德');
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
});

describe('2. Zero-Heuristic Merit Highlighter — Positive Multi-Quote & Trad↔Simp Precision', () => {
  it('locates verified merit quotes across Trad/Simp variants with ZERO heuristic fabrication on unquoted paragraphs', () => {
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
          sourceLang: 'lzh',
          archetype: 'DIRECT_ANUSAMSA',
        },
      ],
      provenance: 'llm-grounded',
    });

    expect(matches.verifiedParaIndex).toBe(2);
    expect(matches.orderedParaIndices).toEqual([2]);
    expect(matches.matchedParagraphCount).toBe(1);
    expect(matches.spansByPara.get(2)?.some((s) => s.kind === 'verified')).toBe(true);
    // Zero heuristic matches fabricated on unquoted paragraphs[3]!
    expect(matches.spansByPara.get(3)).toBeUndefined();
    expect(matches.sentences).toHaveLength(1);
    expect(matches.sentences[0].sectionHeading).toBe('一切如來心祕密全身舍利寶篋印陀羅尼經');
    expect(matches.sentences[0].kind).toBe('verified');
    expect(matches.sentences[0].archetype).toBe('DIRECT_ANUSAMSA');
    expect(matches.sentences[0].archetypeLabelZh).toBe('直接功德');
  });

  it('orders multi-quote v2/v3 profiles ascending, deduplicates duplicates/contained spans, supports same-paragraph quotes, and maps all 9 archetypes', () => {
    const expectedLabels: Record<MeritArchetype, string> = {
      DIRECT_ANUSAMSA: '直接功德',
      ENUMERATED_LIST: '列举利益',
      COMPARATIVE_MERIT: '校量功德',
      PROTECTION_VOW: '护法誓愿',
      CONTACT_EFFICACY: '闻佩感应',
      BODHISATTVA_VOW_BENEFIT: '本愿功德',
      PRAISE_EXCELLENCE: '殊胜赞叹',
      RARITY_EXHORTATION: '难遭劝修',
      TRANSFORMATION_SPIRITUAL: '转业证悟',
    };
    expect(MERIT_ARCHETYPE_LABELS).toEqual(expectedLabels);
    for (const [key, label] of Object.entries(expectedLabels)) {
      expect(formatMeritArchetypeLabel(key)).toBe(label);
    }

    const paragraphs = [
      { kind: 'h', text: '普遍光明清淨熾盛如意寶印心無能勝大明王大隨求陀羅尼經卷上' },
      {
        kind: 'h',
        text: '開府儀同三司特進試鴻臚卿肅國公食邑三千戶賜紫贈司空諡大鑒正號大廣智大興善寺三藏沙門不空奉詔譯',
      },
      { kind: 'h', text: '修行菩薩隨求大護大明王陀羅尼品第二' },
      {
        kind: 't',
        text: '大梵！若有善男子善女人，若纔聞此陀羅尼者，所有一切罪障悉皆消滅。若能讀誦受持在心，當知是人即是金剛堅固之身，火不能燒、刀不能害、毒不能中。',
      },
      {
        kind: 't',
        text: '是人居處，即得十種利益。何等為十？一者，土地豐壤。二者，家宅永安。三者，先亡生天。四者，現存益壽。',
      },
      {
        kind: 't',
        text: '若復有人受持觀世音菩薩名號，乃至一時禮拜、供養。是二人福，正等無異，於百千萬億劫不可窮盡。',
      },
      {
        kind: 't',
        text: '彼善男子善女人，能摧一切魔障、離一切疾病、離一切災橫、除一切憂惱，恒為一切天龍之所守護。',
      },
      {
        kind: 't',
        text: '復次，若有女人厭女人身，聞藥師琉璃光如來名號，至心稱念，一切皆得轉女成男，具丈夫相，乃至菩提。',
      },
    ];

    const profile: ScriptureMeritProfile = {
      hasMerits: true,
      summaryZh: '多句原典功德汇总',
      tags: ['消业灭罪', '息灾护身', '满愿成就'],
      bulletPointsZh: ['闻即灭罪', '十种利益', '校量福德', '天龙守护', '本愿转女成男'],
      evidenceQuotes: [
        // Deliberately out of order + mixed Trad/Simp + duplicate + contained sub-quote + 2 quotes in para 3
        {
          paraIndex: 7,
          quote: '闻药师琉璃光如来名号，至心称念，一切皆得转女成男，具丈夫相，乃至菩提',
          verified: true,
          sourceRef: 'canon:T20n1153',
          sourceLang: 'lzh',
          archetype: 'BODHISATTVA_VOW_BENEFIT',
        },
        {
          paraIndex: 6,
          quote: '能摧一切魔障、離一切疾病、離一切災橫、除一切憂惱，恒為一切天龍之所守護',
          verified: true,
          sourceRef: 'T20n1153',
          sourceLang: 'lzh',
          archetype: 'PROTECTION_VOW',
        },
        {
          paraIndex: 5,
          quote: '若复有人受持观世音菩萨名号，乃至一时礼拜、供养。是二人福，正等无异，于百千万亿劫不可穷尽',
          verified: true,
          sourceRef: 'T20n1153',
          sourceLang: 'lzh',
          archetype: 'COMPARATIVE_MERIT',
        },
        {
          paraIndex: 4,
          quote: '是人居处即得十种利益。何等為十？一者土地豐壤，二者家宅永安，三者先亡生天',
          verified: true,
          sourceRef: 'T20n1153',
          sourceLang: 'lzh',
          archetype: 'ENUMERATED_LIST',
          sectionHeading: '地神護法品第十一',
        },
        // Duplicate of para 4 quote
        {
          paraIndex: 4,
          quote: '是人居處，即得十種利益。何等為十？一者，土地豐壤。二者，家宅永安。三者，先亡生天',
          verified: true,
          sourceRef: 'T20n1153',
          sourceLang: 'lzh',
          archetype: 'ENUMERATED_LIST',
        },
        // Second sentence inside para 3 (placed before first sentence to test start ASC sort)
        {
          paraIndex: 3,
          quote: '若能讀誦受持在心，當知是人即是金剛堅固之身，火不能燒、刀不能害、毒不能中',
          verified: true,
          sourceRef: 'T20n1153',
          sourceLang: 'lzh',
          archetype: 'DIRECT_ANUSAMSA',
        },
        // First sentence inside para 3
        {
          paraIndex: 3,
          quote: '若纔聞此陀羅尼者，所有一切罪障悉皆消滅',
          verified: true,
          sourceRef: 'T20n1153',
          sourceLang: 'lzh',
          archetype: 'CONTACT_EFFICACY',
        },
        // Contained sub-quote inside para 3's first sentence -> must be deduplicated
        {
          paraIndex: 3,
          quote: '所有一切罪障悉皆消滅',
          verified: true,
          sourceRef: 'T20n1153',
          sourceLang: 'lzh',
          archetype: 'CONTACT_EFFICACY',
        },
      ],
      provenance: 'llm-grounded',
      model: 'Qwen3.5-122B-A10B-UD-Q4_K_XL',
      specVersion: '2.0',
    };

    const res = findMeritMatchesInParagraphs(paragraphs, profile, {
      sourceId: 'T20n1153',
      sourceLang: 'zh-Hant',
    });

    expect(res.orderedParaIndices).toEqual([3, 4, 5, 6, 7]);
    expect(res.matchedParagraphCount).toBe(5);
    expect(res.verifiedParaIndex).toBe(3);
    // 2 distinct sentences in para 3 + 1 each in paras 4, 5, 6, 7 = 6 total (duplicates removed)
    expect(res.sentences).toHaveLength(6);
    expect(res.spansByPara.get(3)).toHaveLength(2);

    // Strictly ordered by (paraIndex ASC, start ASC)
    expect(res.sentences.map((s) => s.paraIndex)).toEqual([3, 3, 4, 5, 6, 7]);
    expect(res.sentences[0].start).toBeLessThan(res.sentences[1].start);

    // All 6 archetypes represented with exact Chinese labels
    expect(res.sentences.map((s) => s.archetype)).toEqual([
      'CONTACT_EFFICACY',
      'DIRECT_ANUSAMSA',
      'ENUMERATED_LIST',
      'COMPARATIVE_MERIT',
      'PROTECTION_VOW',
      'BODHISATTVA_VOW_BENEFIT',
    ]);
    expect(res.sentences.map((s) => s.archetypeLabelZh)).toEqual([
      '闻佩感应',
      '直接功德',
      '列举利益',
      '校量功德',
      '护法誓愿',
      '本愿功德',
    ]);

    // Explicit valid ev.sectionHeading takes precedence; others inherit non-byline heading
    expect(res.sentences[0].sectionHeading).toBe('修行菩薩隨求大護大明王陀羅尼品第二');
    expect(res.sentences[2].sectionHeading).toBe('地神護法品第十一');
  });

  it('handles UTF-16 astral CJK Extension-B surrogate pairs without offset shift or split surrogates', () => {
    const raw = '爾時佛告金剛手𡃤若人受持讀誦此陀羅尼者一切罪障悉皆消滅𡃤。';
    const quote = '若人受持读诵此陀罗尼者一切罪障悉皆消灭𡃤';

    const span = locateQuoteSpanInText(raw, quote);
    expect(span).not.toBeNull();
    const sliced = raw.slice(span![0], span![1]);
    expect(sliced).toBe('若人受持讀誦此陀羅尼者一切罪障悉皆消滅𡃤。');
    // Verify no lone surrogate code units in sliced output
    expect(sliced).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);

    // Code-point-safe slicing prevents false-positive collisions on distinct astral Ext-B chars at head/tail boundaries
    const headDiffRaw =
      '佛告阿難：若有善男子善女人受持讀誦此大明王經𡃥功德不可思議，能令一切罪障悉皆消滅無餘。';
    const headDiffQuote =
      '若有善男子善女人受持讀誦此大明王經𡃤功德……一切罪障悉皆消滅無餘';
    expect(locateQuoteSpanInText(headDiffRaw, headDiffQuote)).toBeNull();

    const tailDiffRaw =
      '佛告阿難：若有善男子善女人受持讀誦此經，功德不可思議，能令𡓤一切罪障悉皆消滅無有餘。';
    const tailDiffQuote = '若有善男子善女人受持讀誦此經……𡃤一切罪障悉皆消滅無有餘';
    expect(locateQuoteSpanInText(tailDiffRaw, tailDiffQuote)).toBeNull();
  });

  it('guards formatMeritArchetypeLabel against Object.prototype keys (toString, constructor, __proto__)', () => {
    expect(formatMeritArchetypeLabel('toString')).toBeUndefined();
    expect(formatMeritArchetypeLabel('constructor')).toBeUndefined();
    expect(formatMeritArchetypeLabel('__proto__')).toBeUndefined();
    expect(formatMeritArchetypeLabel('valueOf')).toBeUndefined();

    const paras = [
      { kind: 't', text: '若有善男子善女人受持讀誦此陀羅尼者，所有一切罪障悉皆消滅。' },
    ];
    const res = findMeritMatchesInParagraphs(paras, {
      hasMerits: true,
      summaryZh: '灭罪除障',
      tags: ['消业灭罪'],
      bulletPointsZh: [],
      evidenceQuotes: [
        {
          paraIndex: 0,
          quote: '若有善男子善女人受持讀誦此陀羅尼者，所有一切罪障悉皆消滅',
          verified: true,
          archetype: '__proto__' as unknown as MeritArchetype,
        },
      ],
      provenance: 'llm-grounded',
    });
    expect(res.sentences).toHaveLength(1);
    expect(res.sentences[0].archetype).toBeUndefined();
    expect(res.sentences[0].archetypeLabelZh).toBeUndefined();
    expect(res.spansByPara.get(0)?.[0]?.archetype).toBeUndefined();
    expect(res.spansByPara.get(0)?.[0]?.archetypeLabelZh).toBeUndefined();
    // Ensure rendering archetypeLabelZh in React SSR never throws "Objects are not valid as a React child"
    expect(() =>
      renderToStaticMarkup(React.createElement('span', null, res.sentences[0].archetypeLabelZh))
    ).not.toThrow();
  });

  it('matches legitimate ellipsis head+tail spans (including short 4-5 char anchors, multi-ellipsis 28-benefits) while rejecting tail-mismatch, out-of-order middle, and >450-char spans', () => {
    // Real T14n0450 p[27] with ~105 chars elided by ……
    const t14Para =
      '若於此經受持讀誦，或復為他演說開示；若自書，若教人書，恭敬尊重，以種種花香、塗香、末香、燒香、花鬘、瓔珞、幡蓋、伎樂，而為供養，以五色綵，作囊盛之，掃灑淨處，敷設高座，而用安處。爾時，四大天王與其眷屬，及餘無量百千天眾，皆詣其所，供養守護。世尊！若此經寶流行之處，有能受持，以彼世尊藥師琉璃光如來本願功德，及聞名號，當知是處無復橫死；亦復不為諸惡鬼神，奪其精氣。';
    const ellipsisQuote =
      '若於此經受持讀誦，或復為他演說開示；若自書，若教人書……當知是處無復橫死；亦復不為諸惡鬼神，奪其精氣';

    const ellipsisSpan = locateQuoteSpanInText(t14Para, ellipsisQuote);
    expect(ellipsisSpan).not.toBeNull();
    const ellipsisSlice = t14Para.slice(ellipsisSpan![0], ellipsisSpan![1]);
    expect(ellipsisSlice.startsWith('若於此經受持讀誦')).toBe(true);
    expect(ellipsisSlice.endsWith('奪其精氣。')).toBe(true);

    // Prefix matches first 18+ chars, but tail is completely fabricated -> MUST return null!
    const badTailQuote =
      '若於此經受持讀誦，或復為他演說開示，完全不存在於原文中的杜撰結尾句子';
    expect(locateQuoteSpanInText(t14Para, badTailQuote)).toBeNull();

    // Gold-Benchmark T13n0412 p[139]: 5-char opening segment before ……
    const t13p139 =
      '「世尊！我觀未來及現在眾生，於所住處，於南方清潔之地，以土石竹木，作其龕室。是中能塑畫，乃至金銀銅鐵， 作地藏形像，燒香供養，瞻禮讚歎。是人居處， 即得十種利益。何等為十？一者，土地豐壤。';
    const t13p139Quote = '是中能塑畫……作地藏形像，燒香供養，瞻禮讚歎。是人居處，即得十種利益';
    const span139 = locateQuoteSpanInText(t13p139, t13p139Quote);
    expect(span139).not.toBeNull();
    expect(t13p139.slice(span139![0], span139![1]).startsWith('是中能塑畫')).toBe(true);
    expect(t13p139.slice(span139![0], span139![1]).endsWith('即得十種利益。')).toBe(true);

    // Gold-Benchmark T13n0412 p[166]: 28-Benefits 237-char span with 2 ellipses
    const t13p166 =
      '佛告虛空藏菩薩：「諦聽！諦聽！吾當為汝分別說之。若未來世，有善男子、善女人，見地藏形像，及聞此經，乃至讀誦，香華飲食、衣服珍寶， 布施供養，讚歎瞻禮，得二十八種利益：一者天龍護念，二者善果日增，三者集聖上因，四者菩提不退，五者衣食豐足，六者疾疫不臨，七者離水火災，八者無盜賊厄，九者人見欽敬，十者神鬼助持，十一者女轉男身， 十二者為王臣女，十三者端正相好，十四者多生天上，十五者或為帝王，十六者宿智命通，十七者有求皆從，十八者眷屬歡樂，十九者諸橫銷滅，二十者業道永除，二十一者去處盡通，二十二者夜夢安樂，二十三者先亡離苦，二十四者宿福受生，二十五者諸聖讚歎，二十六者聰明利根，二十七者饒慈愍心， 二十八者畢竟成佛。';
    const t13p166Quote =
      '若未來世，有善男子、善女人，見地藏形像，及聞此經，乃至讀誦……布施供養，讚歎瞻禮，得二十八種利益：一者天龍護念……二十八者畢竟成佛。';
    const span166 = locateQuoteSpanInText(t13p166, t13p166Quote);
    expect(span166).not.toBeNull();
    expect(t13p166.slice(span166![0], span166![1]).startsWith('若未來世')).toBe(true);
    expect(t13p166.slice(span166![0], span166![1]).endsWith('二十八者畢竟成佛。')).toBe(true);

    // Multi-ellipsis with fabricated/out-of-order middle segment (including short 1-3 cp middles) MUST be rejected
    const badMiddleQuote =
      '若未來世，有善男子、善女人，見地藏形像，及聞此經，乃至讀誦……此句絕不存在於原文之中……二十八者畢竟成佛。';
    expect(locateQuoteSpanInText(t13p166, badMiddleQuote)).toBeNull();
    expect(
      locateQuoteSpanInText(
        t13p166,
        '若未來世，有善男子、善女人，見地藏形像……假造……二十八者畢竟成佛。'
      )
    ).toBeNull();
    expect(
      locateQuoteSpanInText(
        t13p166,
        '若未來世，有善男子、善女人，見地藏形像……無此事……二十八者畢竟成佛。'
      )
    ).toBeNull();
    // Internal ellipsis with a short (<4 cp) trailing segment must NOT bypass middle verification via non-ellipsis fallback
    expect(
      locateQuoteSpanInText(
        '若有善男子善女人受持讀誦此陀羅尼經，能令一切罪障悉皆消滅，常得諸佛護念安樂。',
        '若有善男子善女人受持讀誦此陀羅尼經……假造……能令一切罪障悉皆消滅，常得諸佛護念……安樂。'
      )
    ).toBeNull();

    // Genuine short 2-char middle segment (`一者`) in multi-ellipsis quote MUST still match exact span
    const genuineShortMidSpan = locateQuoteSpanInText(
      t13p166,
      '若未來世，有善男子、善女人，見地藏形像……一者……二十八者畢竟成佛。'
    );
    expect(genuineShortMidSpan).not.toBeNull();
    expect(t13p166.slice(genuineShortMidSpan![0], genuineShortMidSpan![1]).startsWith('若未來世')).toBe(
      true
    );
    expect(
      t13p166.slice(genuineShortMidSpan![0], genuineShortMidSpan![1]).endsWith('二十八者畢竟成佛。')
    ).toBe(true);

    // T05n0220 p[13715]: 4-char closing segment after ...
    const t05p13715 =
      '「復次，憍尸迦！若善男子、善女人等，於此般若波羅蜜多受持、讀誦、精勤修學、如理思惟、書寫、解說、廣令流布，其地方所若有惡魔及魔眷屬，或有種種外道梵志及餘暴惡增上慢者，憎嫉般若波羅蜜多欲為障礙，詰責違拒令速隱沒終不能成。';
    const t05Quote =
      '若善男子、善女人等，於此般若波羅蜜多受持、讀誦、精勤修學、如理思惟、書寫、解說、廣令流布，其地方所若有惡魔及魔眷屬...終不能成。';
    const span05 = locateQuoteSpanInText(t05p13715, t05Quote);
    expect(span05).not.toBeNull();
    expect(t05p13715.slice(span05![0], span05![1]).endsWith('終不能成。')).toBe(true);

    // T09n0266 p[372]: 4-char opening segment before ...
    const t09p372 =
      '答曰：「若有女人，見他婦女端正姝好、寶瓔珞身，不以願樂，自觀察已。此以女人，設除愛欲，不興邪想，受此經本，持諷誦讀。所以者何？是深尊經，除女塵色。」';
    const t09Quote = '若有女人...受此經本，持諷誦讀。所以者何？是深尊經，除女塵色。';
    const span09 = locateQuoteSpanInText(t09p372, t09Quote);
    expect(span09).not.toBeNull();
    expect(t09p372.slice(span09![0], span09![1]).startsWith('若有女人')).toBe(true);

    // Over-long ellipsis span (> 450 slack) MUST be rejected
    const overlongRaw = `若有善男子善女人受持讀誦此經，${'常規無關敘事文字填充分隔段落內容'.repeat(35)}，所有一切罪障悉皆消滅無餘。`;
    expect(
      locateQuoteSpanInText(overlongRaw, '若有善男子善女人受持讀誦此經……所有一切罪障悉皆消滅無餘')
    ).toBeNull();
  });

  it('matches real CBETA verbatim quotes containing inline editorial notes like (二合) and (一)', () => {
    // T19n0976 p[18] with inline (二合)
    const t19p18 =
      '「若人齎此佛頂大白傘蓋般囉(二合)當鷄囉母陀羅尼經，或以樺皮貝葉素㲲書寫是已，或帶身上或繫於項，當知是人盡其生年毒不能害，并諸器械水火寶毒蠱毒呪詛皆不能害。';
    const t19Quote =
      '若人齎此佛頂大白傘蓋般囉當鷄囉母陀羅尼經，或以樺皮貝葉素㲲書寫是已，或帶身上或繫於項，當知是人盡其生年毒不能害';
    const t19Span = locateQuoteSpanInText(t19p18, t19Quote);
    expect(t19Span).not.toBeNull();
    expect(t19p18.slice(t19Span![0], t19Span![1])).toBe(
      '若人齎此佛頂大白傘蓋般囉(二合)當鷄囉母陀羅尼經，或以樺皮貝葉素㲲書寫是已，或帶身上或繫於項，當知是人盡其生年毒不能害'
    );

    // T15n0624 p[64] with inline (一) / (二)
    const t15p64 =
      '佛言：「當得八法功德：其信無有異於菩薩而堅住(一)；其身施人，於功德而令增益於一切人，其心無所恨(二)；住於無極大哀，教照一切(三)。';
    const t15Quote =
      '當得八法功德：其信無有異於菩薩而堅住；其身施人，於功德而令增益於一切人，其心無所恨';
    const t15Span = locateQuoteSpanInText(t15p64, t15Quote);
    expect(t15Span).not.toBeNull();
    expect(t15p64.slice(t15Span![0], t15Span![1])).toBe(
      '當得八法功德：其信無有異於菩薩而堅住(一)；其身施人，於功德而令增益於一切人，其心無所恨'
    );

    // Genuine CBETA phonetic glosses `(音洛)` and `(音古本反)` match cleanly, while non-phonetic `(音樂微妙)` is NOT stripped
    const yinLuoRaw = '若善男子持此陀羅尼般囉(音洛)即得大歡喜心。';
    const yinLuoSpan = locateQuoteSpanInText(yinLuoRaw, '若善男子持此陀羅尼般囉即得大歡喜心。');
    expect(yinLuoSpan).not.toBeNull();
    expect(yinLuoRaw.slice(yinLuoSpan![0], yinLuoSpan![1])).toBe(yinLuoRaw);

    const fanQieRaw = '若善男子持此陀羅尼袞(音古本反)即得大歡喜心。';
    const fanQieSpan = locateQuoteSpanInText(fanQieRaw, '若善男子持此陀羅尼袞即得大歡喜心。');
    expect(fanQieSpan).not.toBeNull();
    expect(fanQieRaw.slice(fanQieSpan![0], fanQieSpan![1])).toBe(fanQieRaw);

    expect(
      locateQuoteSpanInText(
        '若善男子聽聞天人(音樂微妙)即得大歡喜心。',
        '若善男子聽聞天人即得大歡喜心。'
      )
    ).toBeNull();
  });

  it('supports bounded nearby canonical prose fallback while rejecting quotes outside maxFallbackRadius and clamping negative radius to 0', () => {
    const paragraphs = Array.from({ length: 20 }, (_, i) => ({
      kind: 't',
      text:
        i === 4
          ? '若能依法書寫，身上帶持，所求皆得，求男得男、求女得女，懷胎安隱，漸增圓滿，產生安樂。'
          : `此為第 ${i} 段常規敘事段落，無該引用原句。`,
    }));

    // Off by +2 (points to 6, actual text at 4) -> within default radius 8 -> matches at index 4
    const near = findMeritMatchesInParagraphs(paragraphs, {
      hasMerits: true,
      summaryZh: '依法书写带持所求皆得',
      tags: ['满愿成就'],
      bulletPointsZh: ['所求皆得'],
      evidenceQuotes: [
        {
          paraIndex: 6,
          quote: '若能依法書寫，身上帶持，所求皆得，求男得男、求女得女',
          verified: true,
          sourceRef: 'T20n1153',
          sourceLang: 'lzh',
        },
      ],
      provenance: 'llm-grounded',
    });
    expect(near.orderedParaIndices).toEqual([4]);
    expect(near.sentences[0].paraIndex).toBe(4);

    // Off by +12 (points to 16, actual text at 4) -> beyond default radius 8 -> ZERO matches!
    const far = findMeritMatchesInParagraphs(paragraphs, {
      hasMerits: true,
      summaryZh: '依法书写带持所求皆得',
      tags: ['满愿成就'],
      bulletPointsZh: ['所求皆得'],
      evidenceQuotes: [
        {
          paraIndex: 16,
          quote: '若能依法書寫，身上帶持，所求皆得，求男得男、求女得女',
          verified: true,
          sourceRef: 'T20n1153',
          sourceLang: 'lzh',
        },
      ],
      provenance: 'llm-grounded',
    });
    expect(far.sentences).toEqual([]);
    expect(far.spansByPara.size).toBe(0);

    // maxFallbackRadius: 0 disables nearby search strictly
    const strictExact = findMeritMatchesInParagraphs(
      paragraphs,
      {
        hasMerits: true,
        summaryZh: '依法书写带持所求皆得',
        tags: ['满愿成就'],
        bulletPointsZh: [],
        evidenceQuotes: [
          {
            paraIndex: 5,
            quote: '若能依法書寫，身上帶持，所求皆得，求男得男、求女得女',
            verified: true,
          },
        ],
        provenance: 'llm-grounded',
      },
      { maxFallbackRadius: 0 }
    );
    expect(strictExact.sentences).toEqual([]);

    // Negative maxFallbackRadius (-5) clamps to 0 instead of resetting to 8
    const negRadius = findMeritMatchesInParagraphs(
      paragraphs,
      {
        hasMerits: true,
        summaryZh: '依法书写带持所求皆得',
        tags: ['满愿成就'],
        bulletPointsZh: [],
        evidenceQuotes: [
          {
            paraIndex: 5,
            quote: '若能依法書寫，身上帶持，所求皆得，求男得男、求女得女',
            verified: true,
          },
        ],
        provenance: 'llm-grounded',
      },
      { maxFallbackRadius: -5 }
    );
    expect(negRadius.sentences).toEqual([]);
  });
});

describe('3. Adversarial Negative-Precision Regression Suite (Zero False Positives)', () => {
  function assertZeroMatches(
    paragraphs: ReadonlyArray<{ text: string; kind?: string }>,
    profile: ScriptureMeritProfile,
    options?: { sourceId?: string; sourceLang?: string }
  ) {
    const res = findMeritMatchesInParagraphs(paragraphs, profile, options);
    expect(res.sentences).toEqual([]);
    expect(res.spansByPara.size).toBe(0);
    expect(res.orderedParaIndices).toEqual([]);
    expect(res.matchedParagraphCount).toBe(0);
    expect(res.totalSpans).toBe(0);
    expect(res.verifiedParaIndex).toBeNull();
  }

  it('3a. reproduces exact /home/antigravity/image.png T20n1153 序品 case with ZERO false positives', () => {
    const t20n1153Nidana = [
      { kind: 'h', text: '普遍光明清淨熾盛如意寶印心無能勝大明王大隨求陀羅尼經卷上' },
      {
        kind: 'h',
        text: '開府儀同三司特進試鴻臚卿肅國公食邑三千戶賜紫贈司空諡大鑒正號大廣智大興善寺三藏沙門不空奉詔譯',
      },
      { kind: 'h', text: '序品' },
      {
        kind: 't',
        text: '一時婆伽梵住大金剛須彌盧峯樓閣，安住大金剛三摩地……與八十四俱胝那庾多菩薩眾俱，皆是一生補處，於阿耨多羅三藐三菩提得不退轉，皆得大勢，皆悉示現大金剛解脫三摩地佛剎神通，於剎那間隨入一切有情心行，成就種種美妙廣大甚深，巧說諸法辯才無礙，得大神通，悉能供養無量佛世界如來大供養雲海，解脫三摩地自在神通不共覺分道支一切地波羅蜜，善巧四攝慈悲喜捨力遠離清淨心相續中。其名曰：',
      },
      {
        kind: 't',
        text: '復有大自在天子為上首，與無量無邊不可說阿僧祇淨居天子眾俱。',
      },
      {
        kind: 't',
        text: '復有毘摩質多羅阿蘇羅王、末離阿蘇羅王、令歡喜阿蘇羅王、照曜阿蘇羅王、羅睺阿蘇羅王，如是上首阿蘇羅王，與無量無邊阿蘇羅王以為眷屬俱。',
      },
      {
        kind: 't',
        text: '復有娑伽羅龍王、德叉迦龍王、嚩蘇枳龍王、商佉波羅龍王、羯句吒迦龍王、蓮華龍王、大蓮華龍王，如是等上首龍王，與無量無邊阿僧祇龍王眾俱。',
      },
      {
        kind: 't',
        text: '復有多聞藥叉王、寶賢藥叉王、滿賢藥叉王、半支迦藥叉王，與無量無邊藥叉王眷屬俱。',
      },
      {
        kind: 't',
        text: '復有捺多迦、那麼迦、嚕賀迦、大伽那鉢底、彌瞿羅迦如是等毘那夜迦王，與無量無邊毘那夜迦以為眷屬俱。',
      },
    ];

    // Exact v1 mahapratisara profile: Sanskrit quote mis-tagged as T20n1153 with paraIndex 375 and omitted sourceLang
    const v1MismatchedProfile: ScriptureMeritProfile = {
      hasMerits: true,
      shortSummaryZh: '大随求陀罗尼灭罪除灾、延寿护身、满愿成就',
      tags: ['消业灭罪', '息灾护身', '满愿成就'],
      bulletPointsZh: ['闻即灭罪', '书写带持所求皆得'],
      evidenceQuotes: [
        {
          paraIndex: 375,
          quote:
            'yasya kasyacin mahābrāhmaṇa anayā tathāgatamūrtyā vidyāmantrapadadhāraṇyā rakṣā kṛtā paritrāṇaṃ parigrahaḥ paripālanaṃ śāntiḥ svastyayanaṃ kṛtaṃ bhavet tasya parikṣīṇam āyuḥ punar eva vivardhate',
          verified: true,
          sourceRef: 'T20n1153',
        },
      ],
      provenance: 'curated-llm-refined',
    };

    assertZeroMatches(t20n1153Nidana, v1MismatchedProfile, {
      sourceId: 'T20n1153',
      sourceLang: 'zh-Hant',
    });
    // Also zero matches when called with 2 args (defense-in-depth without options)
    assertZeroMatches(t20n1153Nidana, v1MismatchedProfile);
  });

  it('3b. yields ZERO false positives on Ming Yongle 御製序 paragraphs (T19n0967, T20n1060, T09n0262)', () => {
    const imperialPrefaces = [
      { kind: 'h', text: '御製佛頂尊勝總持經呪序' },
      {
        kind: 't',
        text: '朕惟如來演大乘教，開方便門……世間善男子、善女人、一切眾生，能發菩提心持誦佩服者，其福德種種無盡，永脫諸惡苦趣，從無始以來百千億劫，所積罪業悉皆消除。若晝夜勤修不懈，當得諸佛灌頂，神天擁護，福壽無量。',
      },
      { kind: 'h', text: '御製《大悲總持經呪》序' },
      {
        kind: 't',
        text: '世間善男子、善女人、一切眾生，秉心至誠持誦，佩服此經呪者，種種惡趣，種種苦害，咸相遠離，咸得圓融，超登妙道。',
      },
      {
        kind: 't',
        text: '若智慧福德之士，根器深厚，堅持佩誦，勤行不輟，又能廣為演說，是經呪功德，不可思議。',
      },
      { kind: 'h', text: '御製大乘妙法蓮華經序' },
      {
        kind: 't',
        text: '善男子、善女人，一切眾生，能秉心至誠持誦佩服頂禮供養，即離一切苦惱，除一切業障，解一切生死之厄。',
      },
      { kind: 'h', text: '御製觀世音普門品經序' },
      {
        kind: 't',
        text: '妙法蓮華經普門品者，為度脫苦惱之真詮也。人能常以是經作觀，一念方萌，即見大悲勝相，能滅一切諸苦，其功德不可思議。朕惟天道福善禍淫。',
      },
    ];

    assertZeroMatches(imperialPrefaces, {
      hasMerits: true,
      summaryZh: '灭罪除障',
      tags: ['消业灭罪'],
      bulletPointsZh: [],
      evidenceQuotes: [],
      provenance: 'llm-grounded',
    });
  });

  it('3c. yields ZERO false positives on post-fascicle 回向偈 (T20n1153)', () => {
    const colophonVerses = [
      {
        kind: 't',
        text: '天阿蘇羅藥叉等，來聽法者應至心，擁護佛法使長存，各各勤行世尊教。諸有聽徒來至此，或在地上或居空，常於人世起慈心，日夜自身依法住。願諸世界常安樂，無邊福智益群生，所有罪業並消除，遠離眾苦歸圓寂。恒用戒香塗瑩體，常持定服以資身，菩提妙花遍莊嚴，隨所住所常安樂。',
      },
    ];
    assertZeroMatches(colophonVerses, {
      hasMerits: true,
      summaryZh: '消业安乐',
      tags: ['消业灭罪'],
      bulletPointsZh: [],
      evidenceQuotes: [],
      provenance: 'llm-grounded',
    });
  });

  it('3d. yields ZERO false positives on T12n0366 Amitābha lifespan 無量無邊 while matching ONLY verified p[12]', () => {
    const paragraphs = [
      { kind: 'h', text: '佛說阿彌陀經' },
      { kind: 'h', text: '姚秦龜茲三藏鳩摩羅什譯' },
      {
        kind: 't',
        text: '又舍利弗！彼佛壽命及其人民，無量無邊阿僧祇劫，故名阿彌陀。又舍利弗！彼佛有無量無邊聲聞弟子，皆阿羅漢，非是算數之所能知；諸菩薩，亦復如是。',
      },
      {
        kind: 't',
        text: '其中多有一生補處，其數甚多，非是算數所能知之，但可以無量無邊阿僧祇劫說。',
      },
      {
        kind: 't',
        text: '舍利弗！若有善男子、善女人，聞說阿彌陀佛，執持名號，若一日、若二日、若三日、若四日、若五日、若六日、若七日，一心不亂。其人臨命終時，阿彌陀佛與諸聖眾，現在其前。是人終時，心不顛倒，即得往生阿彌陀佛極樂國土。',
      },
    ];

    const res = findMeritMatchesInParagraphs(
      paragraphs,
      {
        hasMerits: true,
        summaryZh: '执持名号一心不乱即得往生极乐国土',
        tags: ['超度往生'],
        bulletPointsZh: ['临命终时往生极乐'],
        evidenceQuotes: [
          {
            paraIndex: 4,
            quote:
              '若有善男子、善女人，聞說阿彌陀佛，執持名號，若一日、若二日、若三日、若四日、若五日、若六日、若七日，一心不亂。其人臨命終時，阿彌陀佛與諸聖眾，現在其前。',
            verified: true,
            sourceRef: 'T12n0366',
            sourceLang: 'lzh',
            archetype: 'DIRECT_ANUSAMSA',
          },
        ],
        provenance: 'llm-grounded',
      },
      { sourceId: 'T12n0366', sourceLang: 'lzh' }
    );

    expect(res.orderedParaIndices).toEqual([4]);
    expect(res.spansByPara.get(2)).toBeUndefined();
    expect(res.spansByPara.get(3)).toBeUndefined();
    expect(res.sentences).toHaveLength(1);
    // Translator byline `姚秦龜茲三藏鳩摩羅什譯` skipped -> inherits `佛說阿彌陀經`
    expect(res.sentences[0].sectionHeading).toBe('佛說阿彌陀經');
  });

  it('3e. yields ZERO false positives on T13n0412 slander curse, hell warnings, 大功德光明雲, and T09n0262 curse', () => {
    const paragraphs = [
      {
        kind: 't',
        text: '是時，如來含笑，放百千萬億大光明雲——所謂大圓滿光明雲、大慈悲光明雲、大智慧光明雲、大般若光明雲、大三昧光明雲、大吉祥光明雲、大福德光明雲、大功德光明雲、大歸依光明雲、大讚歎光明雲。',
      },
      {
        kind: 't',
        text: '若有眾生，不孝父母，或至殺害，當墮無間地獄，千萬億劫，求出無期。若有眾生，出佛身血，毀謗三寶，不敬尊經，亦當墮於無間地獄，千萬億劫，求出無期。',
      },
      {
        kind: 't',
        text: '復次，普廣！未來世中，若有惡人，及惡神惡鬼，見有善男子、善女人歸敬供養讚歎瞻禮地藏菩薩形像，或妄生譏毀，謗無功德及利益事……如是之人，賢劫千佛滅度，譏毀之報，尚在阿鼻地獄，受極重罪。',
      },
      {
        kind: 't',
        text: '若不順我呪，惱亂說法者，頭破作七分，如阿梨樹枝。如殺父母罪，亦如壓油殃，斗秤欺誑人，調達破僧罪。犯此法師者，當獲如是殃。',
      },
    ];

    assertZeroMatches(paragraphs, {
      hasMerits: true,
      summaryZh: '地藏本愿与护法功德',
      tags: ['消业灭罪', '息灾护身'],
      bulletPointsZh: [],
      evidenceQuotes: [],
      provenance: 'llm-grounded',
    });
  });

  it('3f. excludes kind=d dhāraṇī blocks, kind=h headings, and t-tagged Latin mantra transliterations', () => {
    const paragraphs = [
      {
        kind: 'h',
        text: '若有善男子善女人受持讀誦此陀羅尼者一切罪障悉皆消滅功德品',
      },
      {
        kind: 'd',
        text: '曩莫薩嚩怛他(去引)誐跢(去引)南(引)曩莫曩莫薩嚩沒馱(引)冒(引)地薩多嚩(二合)沒馱達摩僧(去)契(引)毘藥(二合)唵(引)尾補攞蘖陛',
      },
      {
        kind: 'dharani',
        text: 'sarvapāpa viśodhane sarvakarmāvaraṇa viśodhane svāhā',
      },
      {
        kind: 't',
        text: 'Namaḥ sarvatathāgatānāṁ namo namaḥ sarvabuddha bodhi-sattva-buddha-dharma-saṁghebhyaḥ, tadyathā. Oṁ vipragarbhe vipula vimale vimala garbhe vimale jaya garbhe vajra jvālā garbhe, gati gahane, gagana viśodhane, sarva papa viśodhane.',
      },
    ];

    // Even when verified quotes explicitly target kind='h', kind='d', and kind='dharani', MUST skip!
    assertZeroMatches(paragraphs, {
      hasMerits: true,
      summaryZh: '灭罪除障',
      tags: ['消业灭罪'],
      bulletPointsZh: [],
      evidenceQuotes: [
        {
          paraIndex: 0,
          quote: '若有善男子善女人受持讀誦此陀羅尼者一切罪障悉皆消滅',
          verified: true,
          sourceLang: 'lzh',
        },
        {
          paraIndex: 1,
          quote: '曩莫薩嚩怛他(去引)誐跢(去引)南(引)曩莫曩莫薩嚩沒馱',
          verified: true,
          sourceLang: 'lzh',
        },
        {
          paraIndex: 2,
          quote: 'sarvapāpa viśodhane sarvakarmāvaraṇa viśodhane svāhā',
          verified: true,
          sourceLang: 'sa-Latn',
        },
      ],
      provenance: 'llm-grounded',
    });
  });

  it('3g. rejects synthetic paraIndex: -1 (even if verified: true), verified: false, paraIndex: null/NaN/float', () => {
    const paragraphs = [
      {
        kind: 't',
        text: '归命顶礼佛法僧三宝！归命顶礼毗卢遮那佛（大日遍照如来）·如来（乘如实道来成正觉）！',
      },
      {
        kind: 't',
        text: '是人當得八百眼功德、千二百耳功德、八百鼻功德、千二百舌功德、八百身功德、千二百意功德，以是功德、莊嚴六根，皆令清淨。',
      },
    ];

    assertZeroMatches(paragraphs, {
      hasMerits: true,
      summaryZh: '六根清净功德',
      tags: ['开智证悟'],
      bulletPointsZh: [],
      evidenceQuotes: [
        // Exact v1 synthetic verse-meaning quote with paraIndex: -1 & verified: true
        {
          paraIndex: -1,
          quote: '归命顶礼佛法僧三宝！归命顶礼毗卢遮那佛（大日遍照如来）·如来（乘如实道来成正觉）！',
          verified: true,
          sourceRef: 'gretil-bsu015-u-htm',
        },
        // Exact v1 T09n0262 unverified quote with paraIndex: null & verified: false
        {
          paraIndex: null,
          quote: '是人当得八百眼功德、千二百耳功德、八百鼻功德、千二百舌功德、八百身功德、千二百意功德',
          verified: false,
          sourceRef: 'T09n0262',
        },
        // verified: false even with valid paraIndex
        {
          paraIndex: 1,
          quote: '是人當得八百眼功德、千二百耳功德、八百鼻功德、千二百舌功德',
          verified: false,
        },
        // NaN and non-integer paraIndex
        {
          paraIndex: Number.NaN,
          quote: '是人當得八百眼功德、千二百耳功德、八百鼻功德、千二百舌功德',
          verified: true,
        },
        {
          paraIndex: 1.5,
          quote: '是人當得八百眼功德、千二百耳功德、八百鼻功德、千二百舌功德',
          verified: true,
        },
      ],
      provenance: 'llm-grounded',
    });
  });

  it('3h. enforces strict cross-language, cross-script, and cross-sourceRef guards', () => {
    expect(normalizeMeritSourceRef('canon:T20n1153')).toBe('t20n1153');
    expect(normalizeMeritSourceRef('canon-scripture-T20n1153')).toBe('t20n1153');
    expect(normalizeMeritSourceRef('gretil:mahpratu')).toBe('mahpratu');
    expect(normalizeMeritSourceRef('mahpratu.htm')).toBe('mahpratu');
    expect(normalizeMeritSourceRef('gretil-mahpratu-htm')).toBe('mahpratu');
    expect(normalizeMeritSourceLang('zh-Hant')).toBe('lzh');
    expect(normalizeMeritSourceLang('zh-Hans')).toBe('lzh');
    expect(normalizeMeritSourceLang('sa-Latn')).toBe('sa-Latn');
    expect(normalizeMeritSourceLang('bo')).toBe('bo');

    const chineseParas = [
      {
        kind: 't',
        text: '若能依法書寫，身上帶持，所求皆得，求男得男、求女得女，懷胎安隱，漸增圓滿，產生安樂。',
      },
    ];
    const sanskritParas = [
      {
        kind: 't',
        text: 'yasya kasyacin mahābrāhmaṇa anayā tathāgatamūrtyā vidyāmantrapadadhāraṇyā rakṣā kṛtā tasya parikṣīṇam āyuḥ punar eva vivardhate.',
      },
    ];

    // 1. Explicit sa-Latn quote on Chinese lzh text -> 0 matches
    assertZeroMatches(
      chineseParas,
      {
        hasMerits: true,
        summaryZh: '延寿护身',
        tags: ['延寿愈病'],
        bulletPointsZh: [],
        evidenceQuotes: [
          {
            paraIndex: 0,
            quote: 'yasya kasyacin mahābrāhmaṇa anayā tathāgatamūrtyā',
            verified: true,
            sourceRef: 'gretil:mahpratu',
            sourceLang: 'sa-Latn',
          },
        ],
        provenance: 'llm-grounded',
      },
      { sourceId: 'T20n1153', sourceLang: 'zh-Hant' }
    );

    // 2. Chinese lzh quote on Sanskrit sa-Latn text -> 0 matches
    assertZeroMatches(
      sanskritParas,
      {
        hasMerits: true,
        summaryZh: '依法书写带持所求皆得',
        tags: ['满愿成就'],
        bulletPointsZh: [],
        evidenceQuotes: [
          {
            paraIndex: 0,
            quote: '若能依法書寫，身上帶持，所求皆得，求男得男、求女得女',
            verified: true,
            sourceRef: 'T20n1153',
            sourceLang: 'lzh',
          },
        ],
        provenance: 'llm-grounded',
      },
      { sourceId: 'mahpratu.htm', sourceLang: 'sa-Latn' }
    );

    // 3. Cross-sourceRef mismatch (quote from T19n0967 displayed against T20n1153) -> 0 matches
    assertZeroMatches(
      chineseParas,
      {
        hasMerits: true,
        summaryZh: '依法书写带持所求皆得',
        tags: ['满愿成就'],
        bulletPointsZh: [],
        evidenceQuotes: [
          {
            paraIndex: 0,
            quote: '若能依法書寫，身上帶持，所求皆得，求男得男、求女得女',
            verified: true,
            sourceRef: 'T19n0967',
            sourceLang: 'lzh',
          },
        ],
        provenance: 'llm-grounded',
      },
      { sourceId: 'T20n1153', sourceLang: 'lzh' }
    );

    // 4. Positive canonical equivalence: canon:T20n1153 matches T20n1153, and gretil:mahpratu matches mahpratu.htm
    const okChinese = findMeritMatchesInParagraphs(
      chineseParas,
      {
        hasMerits: true,
        summaryZh: '依法书写带持所求皆得',
        tags: ['满愿成就'],
        bulletPointsZh: [],
        evidenceQuotes: [
          {
            paraIndex: 0,
            quote: '若能依法書寫，身上帶持，所求皆得，求男得男、求女得女',
            verified: true,
            sourceRef: 'canon:T20n1153',
            sourceLang: 'lzh',
          },
        ],
        provenance: 'llm-grounded',
      },
      { sourceId: 'T20n1153', sourceLang: 'zh-Hant' }
    );
    expect(okChinese.sentences).toHaveLength(1);

    const okSanskrit = findMeritMatchesInParagraphs(
      sanskritParas,
      {
        hasMerits: true,
        summaryZh: '延寿护身',
        tags: ['延寿愈病'],
        bulletPointsZh: [],
        evidenceQuotes: [
          {
            paraIndex: 0,
            quote: 'yasya kasyacin mahābrāhmaṇa anayā tathāgatamūrtyā vidyāmantrapadadhāraṇyā rakṣā kṛtā',
            verified: true,
            sourceRef: 'gretil:mahpratu',
            sourceLang: 'sa-Latn',
          },
        ],
        provenance: 'llm-grounded',
      },
      { sourceId: 'mahpratu.htm', sourceLang: 'sa-Latn' }
    );
    expect(okSanskrit.sentences).toHaveLength(1);
  });

  it('3i. NEVER falls back to blind 0..160 char highlighting when a verified quote does not match the paragraph', () => {
    const paragraphs = [
      { kind: 'h', text: '佛頂尊勝陀羅尼經' },
      {
        kind: 't',
        text: '如是我聞。一時薄伽梵在室羅筏住誓多林給孤獨園，與大苾芻眾千二百五十人俱，又與諸大菩薩摩訶薩眾萬二千人俱。此段長於一百六十字，專用於驗證舊版零至一百六十字盲目高亮邏輯已徹底刪除，不得在原句失配時偽造任何高亮或原句條目。',
      },
    ];

    assertZeroMatches(paragraphs, {
      hasMerits: true,
      summaryZh: '灭罪除障',
      tags: ['消业灭罪'],
      bulletPointsZh: [],
      evidenceQuotes: [
        {
          paraIndex: 1,
          quote: '若人須臾得聞此陀羅尼，千劫已來積造惡業重障悉皆消滅',
          verified: true,
          sourceRef: 'T19n0967',
          sourceLang: 'lzh',
        },
      ],
      provenance: 'llm-grounded',
    });
  });

  it('3j. filters all real CBETA translator/author bylines while preserving legitimate chapter & volume headings', () => {
    const realBylines = [
      '開府儀同三司特進試鴻臚卿肅國公食邑三千戶賜紫贈司空諡大鑒正號大廣智大興善寺三藏沙門不空奉詔譯',
      '三藏法師玄奘奉詔譯',
      '大唐三藏法師玄奘奉詔譯',
      '大唐、三藏法師玄奘奉詔譯',
      '三藏法師義淨奉制譯',
      '後秦龜茲國三藏鳩摩羅什譯',
      '姚秦龜茲三藏鳩摩羅什譯',
      '姚秦三藏法師鳩摩羅什譯長行',
      '隋北天竺沙門闍那崛多譯重頌',
      '秦三藏法師鳩摩羅什譯經',
      '唐于闐國三藏沙門實叉難陀譯經',
      '罽賓國沙門佛陀波利奉詔譯',
      '唐西天竺沙門伽梵達摩譯',
      '唐于闐國三藏沙門實叉難陀譯',
      '西天譯經三藏朝散大夫試光祿卿明教大師臣法賢奉詔譯',
      '失譯',
      '失译',
      '失譯人名今附秦錄',
      '失譯人名今附東晉錄',
      '失譯人今附東晉錄',
      '失譯人今附西晉錄',
      '失譯人今，附東晉錄',
      '失譯附後漢錄',
      '失譯附東晉錄',
      '失譯附三秦錄',
      '僧祐錄云失譯今附西晉錄',
      '未詳撰者今附梁錄',
      '曹魏代失譯人名',
      '摩竭提國三藏沙門法月重譯',
      '劉宋天竺三藏求那跋陀羅奉詔重譯',
      '終南山至相寺上座將軍師智嚴重翻譯',
      '內閣掌譯西番蒙古諸文番學總管儀賓工布查布舊譯',
      '大廣智不空密譯',
      '三藏沙門大廣智不空奉詔解釋',
      '大興善寺三藏沙門大廣智不空天竺國婆羅門僧遍智奉詔集',
      '三藏沙門善無畏譯詔',
      '沙門一行述記',
      '內閣掌譯西番蒙古諸文西番學總管儀賓工布查布譯',
      '中天竺國大那爛陀寺戒行沙門菩提㗚使(二合)淨智金剛譯親承筆授僧義雲傳流(三藏名此漢地名菩提仙)',
      '大興善寺翻經院灌頂阿闍梨述',
      '青龍寺沙門法全集',
      '馬鳴菩薩集',
      '龍樹菩薩集',
      '大禪師佛陀蜜多撰',
      '菩薩戒弟子清河房融筆受',
      '月支優婆塞支謙譯',
      '西天嗣祖禪師指空譯',
      '大周實叉難陀譯',
      '基撰',
      '縛日羅枳惹曩譯',
      '天台苾蒭靈耀撰',
      '四明沙門道威入注',
      '四明沙門知禮集',
      '高齊天竺三藏那連提耶舍譯 (六卷成部)',
      '大唐神龍元年中天竺沙門般剌蜜帝於廣州制止道場譯出',
      '烏長國沙門彌伽釋迦譯語',
      '五百大阿羅漢等造',
      '唐太原方山長者李通玄造論',
      '慧琳撰',
      '玄應撰',
      '大明天界善世禪寺住持(臣)僧(宗泐) 演福講寺住持(臣)僧(如玘)奉詔同註',
      '吳興天池沙門法聚較正',
      '廣陵寶城寺沙門無相說',
      '溫陵開元蓮寺比丘戒環解',
      '明菩薩沙彌智旭述',
      '大宋禪師永明延壽集',
    ];

    for (const byline of realBylines) {
      expect(isTranslatorBylineHeading(byline), `Expected byline to be filtered: ${byline}`).toBe(
        true
      );
    }

    const legitimateHeadings = [
      '釋',
      '開元釋教錄',
      '序品',
      '序品第一',
      '法師品',
      '法師品第十',
      '法師品科',
      '法師功德品',
      '法師功德品第十九',
      '法師功德品科',
      '觀世音菩薩普門品科',
      '五百弟子品科',
      '授菩薩戒儀式十科',
      '妙法蓮華經觀世音菩薩普門品第二十五',
      '陀羅尼品第二十六',
      '修行菩薩隨求大護大明王陀羅尼品第二',
      '見聞利益品第十二',
      '地神護法品第十一',
      '第九明傳譯',
      '第十四四偈述',
      '大唐故大德開府儀同三司試鴻臚卿肅國公大興善寺大廣智三藏和上之碑',
      '新集安公失譯經錄第二',
      '大乘失譯經',
      '大乘修多羅失譯錄第二二百三十四部四百一卷',
      '外凾沙彌尼離戒文 (失譯附東晉錄)',
      '毘沙門天王經',
      '佛說毘沙門天王經',
      '大乘蓮華寶達問答報應沙門經',
      '別譯雜阿含經卷第一',
      '新譯大乘入楞伽經序',
      '普遍光明清淨熾盛如意寶印心無能勝大明王大隨求陀羅尼經卷上',
      '普遍光明清淨熾盛如意寶印心無能勝大明王大隨求陀羅尼經卷下(百千印陀羅尼經同卷別譯)',
      '大般若波羅蜜多經卷第一(法師玄奘奉詔譯)',
      '佛說興起行經序(一名嚴成宿緣經後漢外國三藏康孟詳譯)',
      '(附錄)般若大心陀羅尼',
      '金剛般若波羅蜜經石幢讚(并序)',
      '大乘經單譯',
      '小乘經重單合譯',
      '六門陀羅尼經論廣釋',
      '地藏菩薩本願經卷上',
      '金光明最勝王經(卷第八)疏(卷第五末)',
      '略明般若末後一頌讚述',
      '佛說阿彌陀經要解',
      '大宋國虗舟和尚語錄',
      '黃檗斷際禪師宛陵錄',
      '道宣律師感通錄',
      '傳教大師將來越州錄',
      '慈覺大師在唐送進錄',
      '永明智覺禪師宗鏡錄',
      '梵網菩薩戒經疏註',
      '梵網經菩薩戒注',
      '菩薩戒疏隨見錄',
      '菩薩戒羯磨文釋',
      '比丘受戒錄',
      '入菩薩行論廣解',
      '出三藏記集錄(十五卷)',
      '出三藏記集',
      '六祖大師法寶壇經箋註',
      '梵網經菩薩戒本淺釋(依賢首疏等節錄)',
      '沙彌學戒儀軌頌註',
    ];

    for (const heading of legitimateHeadings) {
      expect(
        isTranslatorBylineHeading(heading),
        `Expected legitimate heading NOT to be filtered: ${heading}`
      ).toBe(false);
    }

    // End-to-end check: upstream byline in ev.sectionHeading AND preceding 'h' bylines (including 失譯 and 重譯) skipped
    const paragraphs = [
      { kind: 'h', text: '普遍智藏般若波羅蜜多心經' },
      { kind: 'h', text: '摩竭提國三藏沙門法月重譯' },
      { kind: 'h', text: '失譯' },
      {
        kind: 't',
        text: '能除一切苦，真實不虛，故說般若波羅蜜多呪，即說呪曰。',
      },
    ];
    const res = findMeritMatchesInParagraphs(paragraphs, {
      hasMerits: true,
      summaryZh: '除一切苦',
      tags: ['消业灭罪'],
      bulletPointsZh: [],
      evidenceQuotes: [
        {
          paraIndex: 3,
          quote: '能除一切苦，真實不虛，故說般若波羅蜜多呪',
          verified: true,
          sectionHeading: '三藏法師不空奉詔譯',
        },
      ],
      provenance: 'llm-grounded',
    });
    expect(res.sentences).toHaveLength(1);
    expect(res.sentences[0].sectionHeading).toBe('普遍智藏般若波羅蜜多心經');
  });
});

describe('4. Merits Service v2 Loading, Fallback & CacheStorage Eviction', () => {
  const sampleV2Payload: MeritsIndexPayload = {
    version: '2.0.0',
    specVersion: '2.0',
    generatedAt: '2026-12-01T10:00:00Z',
    entries: {
      'canon:T20n1153': {
        hasMerits: true,
        summaryZh: '闻即灭罪、书写带持满愿护身、延寿增福',
        tags: ['消业灭罪', '满愿成就', '息灾护身'],
        bulletPointsZh: ['纔闻即灭一切罪障', '书写带持所求皆得'],
        evidenceQuotes: [
          {
            paraIndex: 31,
            quote: '大梵！若有善男子善女人，若纔聞此陀羅尼者，所有一切罪障悉皆消滅。',
            verified: true,
            sourceRef: 'T20n1153',
            sourceLang: 'lzh',
            archetype: 'CONTACT_EFFICACY',
            sectionHeading: '序品',
          },
        ],
        provenance: 'llm-grounded',
        model: 'Qwen3.5-122B-A10B-UD-Q4_K_XL',
        specVersion: '2.0',
      },
    },
  };

  const sampleV1Payload: MeritsIndexPayload = {
    version: '1.0.0',
    generatedAt: '2026-11-30T00:00:00Z',
    entries: {
      'canon:T19n0967': {
        hasMerits: true,
        shortSummaryZh: '闻此陀罗尼灭千劫重罪不堕恶道',
        tags: ['消业灭罪'],
        bulletPointsZh: ['千劫恶业悉皆消灭'],
        practiceConditionZh: '受持读诵',
        evidenceQuotes: [
          {
            paraIndex: 23,
            quote: '若人須臾得聞此陀羅尼，千劫已來積造惡業重障',
            verified: true,
            sourceRef: 'T19n0967',
          },
        ],
        provenance: 'llm-grounded',
        modelUsed: 'Qwen3.5-122B-A10B-UD-Q4_K_XL',
      },
    },
  };

  beforeEach(() => {
    resetMeritsServiceState();
  });

  afterEach(() => {
    resetMeritsServiceState();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('4a. prefers merits-index-v2.json.gz when HTTP 200 and never requests v1', async () => {
    const requestedUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.endsWith(`/${MERITS_INDEX_V2_FILENAME}`)) {
          return makeGzipResponse(sampleV2Payload);
        }
        return new Response('Not Found', { status: 404 });
      })
    );

    const payload = await loadMeritsFullIndex();
    expect(payload).not.toBeNull();
    expect(payload?.version).toBe('2.0.0');
    expect(payload?.specVersion).toBe('2.0');
    expect(payload?.entries['canon:T20n1153']?.summaryZh).toBe(
      '闻即灭罪、书写带持满愿护身、延寿增福'
    );
    expect(payload?.entries['canon:T20n1153']?.shortSummaryZh).toBe(
      '闻即灭罪、书写带持满愿护身、延寿增福'
    );
    expect(payload?.entries['canon:T20n1153']?.modelUsed).toBe('Qwen3.5-122B-A10B-UD-Q4_K_XL');
    expect(requestedUrls).toEqual([`/corpus/${MERITS_INDEX_V2_FILENAME}`]);
    expect(requestedUrls.some((u) => u.includes(MERITS_INDEX_V1_FILENAME))).toBe(false);
  });

  it('4b. falls back gracefully to v1 when all v2 mirrors fail (404 / HTML SPA) WITHOUT poisoning v2 CacheStorage', async () => {
    const { cachesMock, buckets, putCalls } = createMockCacheStorage();
    vi.stubGlobal('window', { caches: cachesMock });
    vi.stubGlobal('caches', cachesMock);

    const requestedUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url === `/corpus/${MERITS_INDEX_V2_FILENAME}`) {
          return makeHtmlResponse(200); // SPA index.html fallback must be rejected
        }
        if (url.includes(MERITS_INDEX_V2_FILENAME)) {
          return new Response('Not Found', { status: 404 });
        }
        if (url === `/corpus/${MERITS_INDEX_V1_FILENAME}`) {
          return makeGzipResponse(sampleV1Payload);
        }
        return new Response('Not Found', { status: 404 });
      })
    );

    const payload = await loadMeritsFullIndex();
    expect(payload).not.toBeNull();
    expect(payload?.version).toBe('1.0.0');
    expect(payload?.entries['canon:T19n0967']?.summaryZh).toBe('闻此陀罗尼灭千劫重罪不堕恶道');
    // Tried all 3 v2 mirrors before falling back to v1
    expect(requestedUrls.filter((u) => u.includes(MERITS_INDEX_V2_FILENAME))).toHaveLength(3);
    expect(requestedUrls).toContain(`/corpus/${MERITS_INDEX_V1_FILENAME}`);
    // CRITICAL: v1 fallback MUST NOT poison sarva-dharani-merits-v2 cache bucket!
    expect(putCalls).toHaveLength(0);
    expect(buckets.get(MERITS_CACHE_BUCKET)?.size ?? 0).toBe(0);
  });

  it('4c. stores index in sarva-dharani-merits-v4 CacheStorage and reuses cached response with 0 fetch calls', async () => {
    expect(MERITS_CACHE_BUCKET).toBe('sarva-dharani-merits-v4');
    const { cachesMock, buckets, opened, putCalls } = createMockCacheStorage();
    vi.stubGlobal('window', { caches: cachesMock });
    vi.stubGlobal('caches', cachesMock);

    const fetchMock = vi.fn(async (input: string | URL) => {
      if (String(input).endsWith(`/${MERITS_INDEX_V2_FILENAME}`)) {
        return makeGzipResponse(sampleV2Payload);
      }
      return new Response('Not Found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const first = await loadMeritsFullIndex();
    expect(first?.version).toBe('2.0.0');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(opened).toContain('sarva-dharani-merits-v4');
    expect(putCalls).toEqual([
      {
        bucket: 'sarva-dharani-merits-v4',
        key: `/_merits_cache_v4/${MERITS_INDEX_V2_FILENAME}`,
      },
    ]);
    expect(
      buckets.get('sarva-dharani-merits-v4')?.has(`/_merits_cache_v4/${MERITS_INDEX_V2_FILENAME}`)
    ).toBe(true);

    // Reset in-memory promise and verify second call is served 100% from CacheStorage with 0 fetch calls
    resetMeritsServiceState();
    fetchMock.mockClear();
    const second = await loadMeritsFullIndex();
    expect(second?.version).toBe('2.0.0');
    expect(fetchMock).toHaveBeenCalledTimes(0);
  });

  it('4d. proactively evicts legacy sarva-dharani-merits-v1, v2 and v3 CacheStorage buckets on first load', async () => {
    expect(LEGACY_MERITS_CACHE_BUCKETS).toContain('sarva-dharani-merits-v1');
    expect(LEGACY_MERITS_CACHE_BUCKETS).toContain('sarva-dharani-merits-v2');
    expect(LEGACY_MERITS_CACHE_BUCKETS).toContain('sarva-dharani-merits-v3');
    const staleStoreV1 = new Map<string, Response>([
      ['/_merits_cache_v1/merits-index-v1.json.gz', makeGzipResponse(sampleV1Payload)],
    ]);
    const staleStoreV2 = new Map<string, Response>([
      ['/_merits_cache_v2/merits-index-v2.json.gz', makeGzipResponse(sampleV2Payload)],
    ]);
    const staleStoreV3 = new Map<string, Response>([
      ['/_merits_cache_v3/merits-index-v2.json.gz', makeGzipResponse(sampleV2Payload)],
    ]);
    const { cachesMock, buckets, deleted } = createMockCacheStorage({
      'sarva-dharani-merits-v1': staleStoreV1,
      'sarva-dharani-merits-v2': staleStoreV2,
      'sarva-dharani-merits-v3': staleStoreV3,
    });
    vi.stubGlobal('window', { caches: cachesMock });
    vi.stubGlobal('caches', cachesMock);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => makeGzipResponse(sampleV2Payload))
    );

    expect(buckets.has('sarva-dharani-merits-v1')).toBe(true);
    expect(buckets.has('sarva-dharani-merits-v2')).toBe(true);
    await loadMeritsFullIndex();
    expect(deleted).toContain('sarva-dharani-merits-v1');
    expect(deleted).toContain('sarva-dharani-merits-v2');
    expect(buckets.has('sarva-dharani-merits-v1')).toBe(false);
    expect(buckets.has('sarva-dharani-merits-v2')).toBe(false);

    // Also verify purgeLegacyMeritsCaches() works idempotently when loadMeritsCatalogPatch() runs first
    resetMeritsServiceState();
    buckets.set('sarva-dharani-merits-v1', new Map());
    buckets.set('sarva-dharani-merits-v2', new Map());
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => makeGzipResponse({ 'canon:T20n1153': { s: '灭罪满愿', t: ['消业灭罪'], p: 'llm-grounded' } }))
    );
    await loadMeritsCatalogPatch();
    expect(buckets.has('sarva-dharani-merits-v1')).toBe(false);
    expect(buckets.has('sarva-dharani-merits-v2')).toBe(false);
    await purgeLegacyMeritsCaches(); // idempotent no-op
  });

  it('4e. unwraps both flat and Contract 1 wrapped { version, entries } merits-catalog-patch payloads', async () => {
    // 1. Flat v1 shape
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        makeGzipResponse({
          'canon:T19n0967': { s: '灭千劫重罪', t: ['消业灭罪'], p: 'llm-grounded' },
        })
      )
    );
    const flat = await loadMeritsCatalogPatch();
    expect(lookupCatalogMerit(flat, 'T19n0967')?.s).toBe('灭千劫重罪');

    // 2. Contract 1 wrapped { version, entries } v2 shape
    resetMeritsServiceState();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        makeGzipResponse({
          version: '2.0.0',
          entries: {
            'canon:T20n1153': { s: '闻即灭罪、带持满愿', t: ['消业灭罪', '满愿成就'], p: 'llm-grounded' },
          },
        })
      )
    );
    const wrapped = await loadMeritsCatalogPatch();
    expect(lookupCatalogMerit(wrapped, 'T20n1153')?.s).toBe('闻即灭罪、带持满愿');
    expect(wrapped.version).toBeUndefined();
  });

  it('4f. operates safely in SSR / Node without window/caches and when CacheStorage throws', async () => {
    // Plain Node SSR (window & caches undefined)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => makeGzipResponse(sampleV2Payload))
    );
    const ssrRes = await loadMeritsFullIndex();
    expect(ssrRes?.version).toBe('2.0.0');

    // Private browser mode where CacheStorage throws SecurityError
    resetMeritsServiceState();
    const throwingCaches = {
      open: vi.fn(async () => {
        throw new Error('SecurityError: CacheStorage blocked');
      }),
      delete: vi.fn(async () => {
        throw new Error('SecurityError: CacheStorage blocked');
      }),
    };
    vi.stubGlobal('caches', throwingCaches);
    const privateRes = await loadMeritsFullIndex();
    expect(privateRes?.version).toBe('2.0.0');
  });

  it('4g. rejects malformed catalog patch wrappers ({ version, entries: null | [] }) without poisoning v2 cache and falls through to Mirror 2', async () => {
    const { cachesMock, buckets, putCalls } = createMockCacheStorage();
    vi.stubGlobal('window', { caches: cachesMock });
    vi.stubGlobal('caches', cachesMock);

    let callNum = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        callNum += 1;
        if (callNum === 1) {
          return makeGzipResponse({ version: '2.0', entries: null });
        }
        if (callNum === 2) {
          return makeGzipResponse({ version: '2.0', entries: [] });
        }
        return makeGzipResponse({
          version: '2.0',
          entries: {
            'canon:T20n1153': { s: '有效功德', t: ['消业灭罪'], p: 'llm-grounded' },
          },
        });
      })
    );

    const patch = await loadMeritsCatalogPatch();
    expect(callNum).toBe(3);
    expect(lookupCatalogMerit(patch, 'T20n1153')?.s).toBe('有效功德');
    expect(lookupCatalogMerit(patch, 'version')).toBeNull();
    // Only the valid Mirror 3 response was cached (never Mirror 1/2 malformed wrappers)
    expect(putCalls).toHaveLength(1);

    // If all 3 mirrors return malformed wrappers, cache stays empty and resolves to empty dict
    resetMeritsServiceState();
    buckets.clear();
    putCalls.length = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => makeGzipResponse({ version: '2.0', entries: null }))
    );
    const emptyPatch = await loadMeritsCatalogPatch();
    expect(Object.keys(emptyPatch)).toEqual([]);
    expect(putCalls).toHaveLength(0);
    expect(buckets.get(MERITS_CACHE_BUCKET)?.size ?? 0).toBe(0);
  });

  it('4h. protects loadMeritsFullIndex and loadMeritsCatalogPatch against JSON "__proto__" prototype pollution and corrupted entries', async () => {
    const pollutedIndexJson =
      '{"version":"2.0","generatedAt":"2026-12-01","entries":{"__proto__":{"hasMerits":true,"summaryZh":"POLLUTED","tags":[],"bulletPointsZh":[],"evidenceQuotes":[],"provenance":"llm-grounded"},"canon:T19n0967":"corrupted-string","canon:T20n1153":{"hasMerits":true,"summaryZh":"正常摘要","tags":["消业灭罪"],"bulletPointsZh":[],"evidenceQuotes":[],"provenance":"llm-grounded"}}}';

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(zlib.gzipSync(Buffer.from(pollutedIndexJson, 'utf8')), {
        status: 200,
        headers: { 'content-type': 'application/gzip' },
      }))
    );

    const loaded = await loadMeritsFullIndex();
    expect(loaded).not.toBeNull();
    expect(Object.getPrototypeOf(loaded!.entries)).toBeNull();
    expect((loaded!.entries as Record<string, unknown>).summaryZh).toBeUndefined();
    expect(lookupFullMerit(loaded, '__proto__')).toBeNull();
    expect(lookupFullMerit(loaded, 'T19n0967')).toBeNull();
    expect(lookupFullMerit(loaded, 'T20n1153')?.summaryZh).toBe('正常摘要');

    // Catalog patch with JSON "__proto__" and primitive metadata
    resetMeritsServiceState();
    const pollutedPatchJson =
      '{"__proto__":{"s":"EVIL","t":[],"p":"llm-grounded"},"version":"1.0","canon:T20n1153":{"s":"安全功德","t":["消业灭罪"],"p":"llm-grounded"}}';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(zlib.gzipSync(Buffer.from(pollutedPatchJson, 'utf8')), {
        status: 200,
        headers: { 'content-type': 'application/gzip' },
      }))
    );
    const patch = await loadMeritsCatalogPatch();
    expect(Object.getPrototypeOf(patch)).toBeNull();
    expect(lookupCatalogMerit(patch, '__proto__')).toBeNull();
    expect(lookupCatalogMerit(patch, 'version')).toBeNull();
    expect(lookupCatalogMerit(patch, 'T20n1153')?.s).toBe('安全功德');
  });

  it('4i. survives synchronous cache.put() throws on Mirror 1 without discarding valid HTTP 200 payloads', async () => {
    const syncThrowCaches = {
      open: vi.fn(async () => ({
        match: vi.fn(async () => undefined),
        put: vi.fn(() => {
          throw new DOMException('Sync quota exceeded', 'QuotaExceededError');
        }),
      })),
      delete: vi.fn(async () => true),
    };
    vi.stubGlobal('window', { caches: syncThrowCaches });
    vi.stubGlobal('caches', syncThrowCaches);

    const indexFetch = vi.fn(async () => makeGzipResponse(sampleV2Payload));
    vi.stubGlobal('fetch', indexFetch);
    const indexRes = await loadMeritsFullIndex();
    expect(indexRes?.version).toBe('2.0.0');
    expect(indexFetch).toHaveBeenCalledTimes(1);

    resetMeritsServiceState();
    const patchFetch = vi.fn(async () =>
      makeGzipResponse({
        version: '2.0',
        entries: { 'canon:T20n1153': { s: '同步缓存异常仍成功', t: ['消业灭罪'], p: 'llm-grounded' } },
      })
    );
    vi.stubGlobal('fetch', patchFetch);
    const patchRes = await loadMeritsCatalogPatch();
    expect(lookupCatalogMerit(patchRes, 'T20n1153')?.s).toBe('同步缓存异常仍成功');
    expect(patchFetch).toHaveBeenCalledTimes(1);
  });

  it('4j. rejects non-wrapper error/truncated JSON payloads without poisoning v2 cache and falls through to Mirror 2', async () => {
    const badPayloads = [
      { version: '2.0' },
      { error: 'Upstream Gateway Timeout', status: 504 },
      { message: 'Not Found' },
    ];

    for (const badPayload of badPayloads) {
      resetMeritsServiceState();
      const { cachesMock, buckets, putCalls } = createMockCacheStorage();
      vi.stubGlobal('window', { caches: cachesMock });
      vi.stubGlobal('caches', cachesMock);

      let callNum = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          callNum += 1;
          if (callNum === 1) {
            return makeGzipResponse(badPayload);
          }
          return makeGzipResponse({
            version: '2.0',
            entries: {
              'canon:T20n1153': { s: 'Mirror2有效', t: ['消业灭罪'], p: 'llm-grounded' },
            },
          });
        })
      );

      const patch = await loadMeritsCatalogPatch();
      expect(callNum).toBe(2);
      expect(putCalls).toHaveLength(1);
      expect(buckets.get(MERITS_CACHE_BUCKET)?.size).toBe(1);
      expect(lookupCatalogMerit(patch, 'T20n1153')?.s).toBe('Mirror2有效');
    }
  });

  it('4k. rejects malformed catalog patch items missing string[] t in both loadMeritsCatalogPatch and lookupCatalogMerit', async () => {
    const { cachesMock, buckets, putCalls } = createMockCacheStorage();
    vi.stubGlobal('window', { caches: cachesMock });
    vi.stubGlobal('caches', cachesMock);

    // 1. Direct lookupCatalogMerit rejects items missing array t or containing non-string tags
    const malformedDirect = {
      'canon:T20n1153': { s: '缺t', p: 'llm-grounded' },
      'canon:T19n0967': { s: 't為null', t: null, p: 'llm-grounded' },
      'canon:T20n1060': { s: 't為字串', t: '消业灭罪', p: 'llm-grounded' },
      'canon:T14n0450': { s: 't含非字串', t: [123], p: 'llm-grounded' },
      'canon:T12n0366': { s: '有效條目', t: ['超度往生'], p: 'llm-grounded' },
    } as unknown as Record<string, MeritCatalogPatchItem>;

    expect(lookupCatalogMerit(malformedDirect, 'T20n1153')).toBeNull();
    expect(lookupCatalogMerit(malformedDirect, 'T19n0967')).toBeNull();
    expect(lookupCatalogMerit(malformedDirect, 'T20n1060')).toBeNull();
    expect(lookupCatalogMerit(malformedDirect, 'T14n0450')).toBeNull();
    expect(lookupCatalogMerit(malformedDirect, 'T12n0366')?.t).toEqual(['超度往生']);

    // 2. loadMeritsCatalogPatch filters malformed items while preserving valid items in mixed payloads
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        makeGzipResponse({
          version: '2.0',
          entries: {
            'canon:T20n1153': { s: '缺t' },
            'canon:T19n0967': { s: 't為null', t: null },
            'canon:T20n1060': { s: 't為字串', t: '消业灭罪' },
            'canon:T12n0366': { s: '有效條目', t: ['超度往生'], p: 'llm-grounded' },
          },
        })
      )
    );
    const mixed = await loadMeritsCatalogPatch();
    expect(lookupCatalogMerit(mixed, 'T20n1153')).toBeNull();
    expect(lookupCatalogMerit(mixed, 'T19n0967')).toBeNull();
    expect(lookupCatalogMerit(mixed, 'T20n1060')).toBeNull();
    expect(lookupCatalogMerit(mixed, 'T12n0366')?.s).toBe('有效條目');

    // 3. Payload whose entries are ALL malformed (missing array t) is rejected without poisoning v2 cache
    resetMeritsServiceState();
    buckets.clear();
    putCalls.length = 0;
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        calls += 1;
        if (calls === 1) {
          return makeGzipResponse({
            version: '2.0',
            entries: {
              'canon:T20n1153': { s: '缺t' },
              'canon:T19n0967': { s: 't為null', t: null },
              'canon:T20n1060': { s: 't為字串', t: '消业灭罪' },
            },
          });
        }
        return makeGzipResponse({
          version: '2.0',
          entries: {
            'canon:T20n1153': { s: '回退有效', t: ['消业灭罪'], p: 'llm-grounded' },
          },
        });
      })
    );
    const recovered = await loadMeritsCatalogPatch();
    expect(calls).toBe(2);
    expect(putCalls).toHaveLength(1);
    expect(lookupCatalogMerit(recovered, 'T20n1153')?.s).toBe('回退有效');
  });

  it('4f. MERIT-SPEC v3.0 distinguishes SUTRA vs DHARANI vs BUDDHA_NAME and formats all 9 archetypes', () => {
    const paragraphs = [
      { kind: 't', text: '若有善男子聽聞僧伽吒法義，所得功德不可思議。若復有人持誦大隨求陀羅尼，一切重罪悉皆消滅。' },
      { kind: 't', text: '若復有人稱念藥師琉璃光如來名號，百千萬劫難遭遇，聞已信解即為諸佛護念。' },
    ];
    const profile: ScriptureMeritProfile = {
      hasMerits: true,
      summaryZh: '分别赞叹经典、陀罗尼与如来名号功德',
      tags: ['消业灭罪', '增长福慧'],
      bulletPointsZh: ['听闻经典功德不可思议', '持诵陀罗尼灭罪', '称念名号诸佛护念'],
      specVersion: '3.0',
      provenance: 'llm-grounded',
      meritsByObject: {
        SUTRA: { labelZh: '赞叹经典', targetNamesZh: ['僧伽吒法义'], summaryZh: '听闻此经功德不可思议', quoteCount: 1 },
        DHARANI: { labelZh: '赞叹陀罗尼', targetNamesZh: ['大随求陀罗尼'], summaryZh: '持诵神咒灭除重罪', quoteCount: 1 },
        BUDDHA_NAME: { labelZh: '称念名号', targetNamesZh: ['药师如来名号'], summaryZh: '难遭值遇诸佛护念', quoteCount: 1 },
      },
      evidenceQuotes: [
        {
          paraIndex: 0,
          quote: '若有善男子聽聞僧伽吒法義，所得功德不可思議。',
          verified: true,
          sourceRef: 'A114n1504',
          sourceLang: 'lzh',
          archetype: 'PRAISE_EXCELLENCE',
          targetObject: 'SUTRA',
          targetNameZh: '僧伽吒法义',
        },
        {
          paraIndex: 0,
          quote: '若復有人持誦大隨求陀羅尼，一切重罪悉皆消滅。',
          verified: true,
          sourceRef: 'A114n1504',
          sourceLang: 'lzh',
          archetype: 'DIRECT_ANUSAMSA',
          targetObject: 'DHARANI',
          targetNameZh: '大随求陀罗尼',
        },
        {
          paraIndex: 1,
          quote: '若復有人稱念藥師琉璃光如來名號，百千萬劫難遭遇，聞已信解即為諸佛護念。',
          verified: true,
          sourceRef: 'A114n1504',
          sourceLang: 'lzh',
          archetype: 'RARITY_EXHORTATION',
          targetObject: 'BUDDHA_NAME',
          targetNameZh: '药师如来名号',
        },
      ],
    };

    const res = findMeritMatchesInParagraphs(paragraphs, profile, {
      sourceId: 'A114n1504',
      sourceLang: 'lzh',
    });
    expect(res.sentences).toHaveLength(3);
    expect(res.sentences.map((s) => s.targetObject)).toEqual(['SUTRA', 'DHARANI', 'BUDDHA_NAME']);
    expect(res.sentences.map((s) => s.targetObjectLabelZh)).toEqual([
      '赞叹经典',
      '赞叹陀罗尼',
      '称念名号',
    ]);
    expect(res.sentences.map((s) => s.targetObjectShortLabelZh)).toEqual(['经典', '陀罗尼', '名号']);
    expect(res.sentences.map((s) => s.archetypeLabelZh)).toEqual([
      '殊胜赞叹',
      '直接功德',
      '难遭劝修',
    ]);
    expect(res.sentences[0].targetNameZh).toBe('僧伽吒法义');
    // Same paragraph with 2 distinct non-overlapping objects retains BOTH distinct spans!
    const p0Spans = res.spansByPara.get(0) ?? [];
    expect(p0Spans).toHaveLength(2);
    expect(p0Spans[0].targetObject).toBe('SUTRA');
    expect(p0Spans[1].targetObject).toBe('DHARANI');
  });

  it('7. Lossless quotesAliasOf mirrors resolve full canonical evidenceQuotes in both lookupFullMerit and loadMeritsFullIndex', async () => {
    const rawV4Payload: MeritsIndexPayload = {
      version: '4.0.0',
      specVersion: '4.0',
      generatedAt: '2026-12-09T00:00:00Z',
      entries: {
        'canon:T13n0397': {
          hasMerits: true,
          summaryZh: '大方等大集经护持正法功德无量',
          tags: ['息灾护身', '增长福慧'],
          bulletPointsZh: ['受持大集经获龙天护持'],
          evidenceQuotes: [
            {
              paraIndex: 10,
              quote: '若有善男子受持讀誦此大集經，一切天龍八部常隨擁護。',
              verified: true,
              sourceRef: 'T13n0397',
              sourceLang: 'lzh',
              archetype: 'PROTECTION_VOW',
              targetObject: 'SUTRA',
            },
          ],
          provenance: 'llm-grounded',
          model: 'Qwen4-35B-A3B-UD-Q8_K_XL',
          specVersion: '4.0',
        },
        'db2-taisho-T13n0397_001': {
          hasMerits: true,
          summaryZh: '大方等大集经护持正法功德无量',
          tags: ['息灾护身', '增长福慧'],
          bulletPointsZh: ['受持大集经获龙天护持'],
          evidenceQuotes: [],
          quotesAliasOf: 'canon:T13n0397',
          provenance: 'llm-grounded',
          model: 'Qwen4-35B-A3B-UD-Q8_K_XL',
          specVersion: '4.0',
        },
      },
    };

    // 1. Direct lookupFullMerit on raw JSON-parsed payload resolves quotesAliasOf on the fly
    const direct = lookupFullMerit(rawV4Payload, 'db2-taisho-T13n0397_001');
    expect(direct?.hasMerits).toBe(true);
    expect(direct?.evidenceQuotes).toHaveLength(1);
    expect(direct?.evidenceQuotes[0].quote).toContain('大集經');

    // 2. loadMeritsFullIndex hydrates quotesAliasOf while sharing the canonical array reference
    resetMeritsServiceState();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => makeGzipResponse(rawV4Payload))
    );
    const loaded = await loadMeritsFullIndex();
    expect(loaded?.entries['db2-taisho-T13n0397_001'].evidenceQuotes).toHaveLength(1);
    expect(loaded?.entries['db2-taisho-T13n0397_001'].evidenceQuotes).toBe(
      loaded?.entries['canon:T13n0397'].evidenceQuotes
    );
    vi.unstubAllGlobals();
    resetMeritsServiceState();
  });

  it('7b. On-demand 64-way bucket loadMeritsEntry resolves cross-bucket quotesAliasOf without downloading monolithic index', async () => {
    const mirrorKey = 'db2-taisho-T13n0397_001';
    const targetKey = 'canon:T13n0397';
    const mirrorHex = hashMeritKeyToBucketHex(mirrorKey);
    const targetHex = hashMeritKeyToBucketHex(targetKey);
    expect(mirrorHex).not.toBe(targetHex);

    const bucketPayloads: Record<string, Record<string, ScriptureMeritProfile>> = {
      [mirrorHex]: {
        [mirrorKey]: {
          hasMerits: true,
          summaryZh: '大方等大集经护持正法功德无量',
          tags: ['息灾护身', '增长福慧'],
          bulletPointsZh: ['受持大集经获龙天护持'],
          evidenceQuotes: [],
          quotesAliasOf: targetKey,
          provenance: 'llm-grounded',
          model: 'Qwen4-35B-A3B-UD-Q8_K_XL',
          specVersion: '4.0',
        },
      },
      [targetHex]: {
        [targetKey]: {
          hasMerits: true,
          summaryZh: '大方等大集经护持正法功德无量',
          tags: ['息灾护身', '增长福慧'],
          bulletPointsZh: ['受持大集经获龙天护持'],
          evidenceQuotes: [
            {
              paraIndex: 10,
              quote: '若有善男子受持讀誦此大集經，一切天龍八部常隨擁護。',
              verified: true,
              sourceRef: 'T13n0397',
              sourceLang: 'lzh',
              archetype: 'PROTECTION_VOW',
              targetObject: 'SUTRA',
            },
          ],
          provenance: 'llm-grounded',
          model: 'Qwen4-35B-A3B-UD-Q8_K_XL',
          specVersion: '4.0',
        },
      },
    };

    const fetchedUrls: string[] = [];
    resetMeritsServiceState();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        fetchedUrls.push(String(url));
        const m = String(url).match(/merits-buckets\/bucket-([0-9a-f]{2})\.json\.gz$/);
        if (m && bucketPayloads[m[1]]) {
          return makeGzipResponse({
            version: '4.0.0',
            specVersion: '4.0',
            bucket: m[1],
            entries: bucketPayloads[m[1]],
          });
        }
        return new Response('not found', { status: 404 });
      })
    );

    const profile = await loadMeritsEntry(mirrorKey);
    expect(profile?.hasMerits).toBe(true);
    expect(profile?.evidenceQuotes).toHaveLength(1);
    expect(profile?.evidenceQuotes[0].quote).toContain('大集經');
    expect(fetchedUrls.some((u) => u.includes(`bucket-${mirrorHex}.json.gz`))).toBe(true);
    expect(fetchedUrls.some((u) => u.includes(`bucket-${targetHex}.json.gz`))).toBe(true);
    expect(fetchedUrls.some((u) => u.includes(MERITS_INDEX_V2_FILENAME))).toBe(false);

    vi.unstubAllGlobals();
    resetMeritsServiceState();
  });
});

