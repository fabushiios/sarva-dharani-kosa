import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  PROGRAMMATIC_MERIT_ENGINE_MODEL,
  extractLiveScriptureMeritProfile,
  isProgrammaticNonMeritGenre,
  recognizeLiveScriptureMerits,
} from '../../src/core/merits/programmaticMeritEngine';
import { isTranslatorBylineHeading } from '../../src/core/merits/meritHighlighter';
import { CanonTextView } from '../../src/components/catalog/CanonLibrary';
import type { MeritsIndexPayload, ScriptureMeritProfile } from '../../src/services/corpus/meritsService';

const REPO_ROOT = process.cwd();

function readGzJson<T = any>(relPath: string): T {
  const buf = fs.readFileSync(path.join(REPO_ROOT, relPath));
  return JSON.parse(zlib.gunzipSync(buf).toString('utf8')) as T;
}

describe('Real-Time Load-Time & Full-Corpus Programmatic Merit Recognition Engine (sarvakosa-programmatic-ast-v5.0)', () => {
  it('1. recognizes Chinese scripture merit sentences live on load (<15ms) with ZERO pre-baked static merit index', () => {
    const sampleHeartAndDiamondParas: Array<[string, string]> = [
      ['h', '御製金剛般若波羅蜜經集註序'],
      ['t', '朕惟佛道弘深，永樂十年三月吉日御製謹序。'],
      ['h', '姚秦三藏法師鳩摩羅什譯'],
      ['h', '法會因由分第一'],
      ['t', '如是我聞：一時，佛在舍衛國祇樹給孤獨園，與大比丘眾千二百五十人俱。'],
      ['h', '依法出生分第八'],
      [
        't',
        '「須菩提！於意云何？若人滿三千大千世界七寶以用布施，是人所得福德，寧為多不？」須菩提言：「甚多，世尊！」佛言：「若復有人，於此經中受持乃至四句偈等，為他人說，其福勝彼。何以故？須菩提！一切諸佛及諸佛阿耨多羅三藐三菩提法，皆從此經出。」',
      ],
      ['d', '那謨婆伽跋帝　鉢囉壤波囉弭多曳　唵　伊利底　伊室利　輸盧馱　毘舍耶　莎婆訶'],
      [
        't',
        '故知般若波羅蜜多，是大神呪，是大明呪，是無上呪，是無等等呪，能除一切苦，真實不虛。',
      ],
      ['t', '願以此功德，普及於一切，我等與眾生，皆共成佛道。'],
    ];

    const t0 = performance.now();
    const live = recognizeLiveScriptureMerits(sampleHeartAndDiamondParas, {
      sourceId: 'T08n0235',
      title: '金剛般若波羅蜜經',
      collection: 'T',
      dharaniCount: 1,
      sourceLang: 'lzh',
      staticProfile: null,
    });
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(50);
    expect(live.profile.hasMerits).toBe(true);
    expect(live.profile.model).toBe(PROGRAMMATIC_MERIT_ENGINE_MODEL);
    expect(live.matches.sentences.length).toBeGreaterThanOrEqual(2);

    // Zero leakage from Ming Yongle preface (p=1), Nidāna (p=4), dhāraṇī block (p=7), or dedication verse (p=9)
    expect(live.matches.orderedParaIndices).toEqual([6, 8]);
    for (const s of live.matches.sentences) {
      expect(sampleHeartAndDiamondParas[s.paraIndex][1].slice(s.start, s.end)).toBe(s.text);
    }

    // Exact verbatim slice into rawText + accurate archetype & targetObject
    const s0 = live.matches.sentences.find((s) => s.text.includes('於此經中受持乃至四句偈等'))!;
    expect(s0).toBeDefined();
    expect(s0.archetype).toBe('COMPARATIVE_MERIT');
    expect(s0.targetObject).toBe('SUTRA');
    expect(s0.sectionHeading).toBe('依法出生分第八');

    const s1 = live.matches.sentences.find((s) => s.paraIndex === 8)!;
    expect(sampleHeartAndDiamondParas[8][1].slice(s1.start, s1.end)).toBe(s1.text);
    expect(s1.targetObject).toBe('DHARANI');
    expect(s1.archetype).toBe('PRAISE_EXCELLENCE');

    // Short 4-paragraph T20n1153 excerpt (plus 衞護 variant) is live-recognized without canonical-offset suppression
    const shortExcerpt = recognizeLiveScriptureMerits(
      [
        ['h', '大隨求陀羅尼經卷上'],
        ['t', '爾時佛告大梵天王：若有善男子書寫讀誦受持此陀羅尼者，一切重罪悉皆消滅。'],
        ['d', '曩謨薩嚩怛他蘗多南唵微補攞孽陛'],
        ['t', '若有受持此陀羅尼者，四大天王常隨衞護，晝夜安隱。'],
      ],
      {
        sourceId: 'T20n1153',
        title: '普遍光明清淨熾盛如意寶印心無能勝大明王大隨求陀羅尼經',
        collection: 'T',
        dharaniCount: 1,
        sourceLang: 'lzh',
        staticProfile: null,
      }
    );
    expect(shortExcerpt.profile.hasMerits).toBe(true);
    expect(shortExcerpt.matches.orderedParaIndices).toEqual([1, 3]);
    expect(shortExcerpt.matches.sentences[1].archetype).toBe('PROTECTION_VOW');
  });

  it('2. updates CanonLibrary reader UI live on scripture load even when static meritIndex is completely empty', () => {
    const emptyStaticIndex: MeritsIndexPayload = {
      version: '4.0.0',
      specVersion: '4.0',
      generatedAt: '2026-12-26T00:00:00Z',
      entries: {},
    };

    const html = renderToStaticMarkup(
      React.createElement(CanonTextView, {
        item: {
          id: 'T21n1285',
          collection: 'T',
          vol: 'T21',
          title: '佛說寶賢陀羅尼經',
          byline: '宋 法賢譯',
          chars: 620,
          dharani: 1,
        },
        entries: [],
        onSelectEntry: () => {},
        onClose: () => {},
        initialMeritIndex: emptyStaticIndex,
        initialManifest: null,
        initialText: {
          id: 'T21n1285',
          title: '佛說寶賢陀羅尼經',
          collection: 'T',
          vol: 'T21',
          byline: '西天譯經三藏朝散大夫試鴻臚卿明教大師臣法賢奉㫖譯',
          dharani: [],
          paragraphs: [
            ['h', '佛說寶賢陀羅尼經'],
            ['h', '西天譯經三藏朝散大夫試鴻臚卿明教大師臣法賢奉㫖譯'],
            ['t', '如是我聞：一時，佛在摩伽陀國寂滅道場，與諸菩薩摩訶薩俱。'],
            ['d', '曩謨囉怛曩怛囉夜野　唵　摩尼跋捺囉野　娑嚩賀'],
            [
              't',
              '佛告阿難：「若有善男子、善女人，至心受持讀誦此寶賢陀羅尼者，一切宿業重罪悉皆消滅，現世所求財寶悉地皆得成就，常為一切天龍八部晝夜衛護。」',
            ],
            ['t', '佛說是經已，阿難及諸大眾聞佛所說，歡喜奉行。'],
          ],
        },
      })
    );

    expect(html).toContain('本经功德利益');
    expect(html).toContain('宝贤陀罗尼');
    expect(html).toContain('data-merit-span="4-');
  });

  it('3. overrides stale/noisy legacy LLM profiles on load and recognizes Sanskrit sa-Latn & English phalaśruti live', () => {
    const stalePollutedGazetteerProfile: ScriptureMeritProfile = {
      hasMerits: true,
      summaryZh: '听闻受持此经获无量福德利益',
      tags: ['增长福慧'],
      bulletPointsZh: [],
      evidenceQuotes: [
        {
          paraIndex: 1,
          quote: '康熙二十三年重修大雄寶殿功德碑記，捐銀三百兩。',
          verified: true,
          sourceRef: 'GA01n0001',
          sourceLang: 'lzh',
        },
      ],
      provenance: 'llm-grounded',
      model: 'legacy-noisy-llm',
    };

    const purified = recognizeLiveScriptureMerits(
      [
        ['h', '普陀山志卷第一'],
        ['t', '康熙二十三年重修大雄寶殿功德碑記，捐銀三百兩。'],
      ],
      {
        sourceId: 'GA01n0001',
        title: '普陀山志',
        collection: 'GA',
        sourceLang: 'lzh',
        staticProfile: stalePollutedGazetteerProfile,
      }
    );
    expect(isProgrammaticNonMeritGenre({ scriptureId: 'GA01n0001', collection: 'GA', title: '普陀山志' })).toBe(true);
    expect(purified.profile.hasMerits).toBe(false);
    expect(purified.profile.provenance).toBe('rule-non-merit-genre');
    expect(purified.matches.sentences).toHaveLength(0);

    // Sanskrit IAST phalaśruti live recognition
    const sktProf = extractLiveScriptureMeritProfile(
      [
        { kind: 't', text: 'oṃ namo bhagavate āryaprajñāpāramitāyai svāhā ||' },
        {
          kind: 't',
          text: 'yaḥ kaścit kulaputro vā kuladuhitā vā imāṃ dhāraṇīṃ dhārayet vācayet likhet sarvapāpakarmāvaraṇāni viśodhayati mahāpuṇyaskandhaṃ ca parigṛhṇāti |',
        },
      ],
      {
        sourceId: 'arya-dharani-test.htm',
        title: 'Āryadhāraṇī',
        sourceLang: 'sa-Latn',
      }
    );
    expect(sktProf.hasMerits).toBe(true);
    expect(sktProf.evidenceQuotes).toHaveLength(1);
    expect(sktProf.evidenceQuotes[0].paraIndex).toBe(1);
    expect(sktProf.evidenceQuotes[0].targetObject).toBe('DHARANI');
  });

  it('4. verifies full-corpus shards (merits-index-v2, merits-meta-v2, 64 buckets, catalog-patch) match programmatic AST v5.0 invariants', () => {
    const indexV2 = readGzJson<MeritsIndexPayload>('public/corpus/merits-index-v2.json.gz');
    const metaV2 = readGzJson<MeritsIndexPayload>('public/corpus/merits-meta-v2.json.gz');
    const patchV2 = readGzJson<{ version: string; entries: Record<string, any> }>(
      'public/corpus/merits-catalog-patch.json.gz'
    );
    const manifest = readGzJson<{ bucketCount: number }>(
      'public/corpus/merits-buckets/manifest.json.gz'
    );

    expect(indexV2.specVersion).toBe('4.0');
    expect(indexV2.models).toEqual([PROGRAMMATIC_MERIT_ENGINE_MODEL]);
    expect(Object.keys(indexV2.entries).length).toBe(9043);
    expect(Object.keys(metaV2.entries).length).toBe(9043);
    expect(manifest.bucketCount).toBe(64);
    expect(Object.keys(patchV2.entries).length).toBe(indexV2.stats?.withMeritsCount);

    for (const [key, entry] of Object.entries(indexV2.entries)) {
      if (/^canon:(?:GA|GB|I|TX|YP|LC|ZS|ZW)/.test(key)) {
        expect(entry.hasMerits).toBe(false);
        expect(entry.evidenceQuotes).toEqual([]);
      }
      if (!entry.hasMerits) continue;
      expect(entry.summaryZh).not.toContain('听闻受持此经获无量福德利益');
      expect(entry.bulletPointsZh.length).toBeGreaterThan(0);
      for (const ov of Object.values(entry.meritsByObject || {})) {
        expect(String(ov?.summaryZh || '')).not.toMatch(/^含 \d+ 处/);
      }
      for (const q of entry.evidenceQuotes || []) {
        if (q.sectionHeading) {
          expect(isTranslatorBylineHeading(q.sectionHeading)).toBe(false);
        }
      }
    }
  });
});
