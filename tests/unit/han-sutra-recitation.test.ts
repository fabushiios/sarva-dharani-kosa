import { beforeAll, describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  KOKORO_ZH_VOCAB,
  PIPER_ZH_VOCAB,
  analyzeBuddhistChineseG2p,
  buildSutraRecitationClauses,
  buildTheaterHanClauses,
  ensureUnihanPinyinLoaded,
  isClassicalGathaParagraph,
  numberedPinyinToKokoroPhonemes,
  numberedPinyinToMarked,
  numberedPinyinToPiperTokenIds,
} from '../../src/core/chinese/buddhistG2p';
import {
  HAN_VITS_VOICES,
  normalizeHanVitsVoiceId,
} from '../../src/services/audio/chineseVitsOnnxEngine';
import {
  HanRubyParagraphText,
  HanSutraRecitationBar,
  HanSutraRecitationToolbarTrigger,
} from '../../src/components/reader/HanSutraRecitationBar';
import { hanSutraAudioEngine } from '../../src/services/audio/hanSutraAudioEngine';

function pinyinsOf(text: string): string[] {
  return analyzeBuddhistChineseG2p(text)
    .tokens.filter((t) => t.isHan)
    .map((t) => t.pinyinNumbered);
}

function markedOf(text: string): string {
  return analyzeBuddhistChineseG2p(text)
    .tokens.filter((t) => t.isHan)
    .map((t) => t.pinyinMarked)
    .join(' ');
}

describe('Classical Chinese Buddhist Sutra G2P & 18.6MB VITS Piper Pinyin Pipeline', () => {
  beforeAll(async () => {
    await ensureUnihanPinyinLoaded();
  });

  it('loads the complete 44,000+ CJK Unihan toned Pinyin table with 100% Piper VITS & legacy vocab compatibility', () => {
    // Test common, classical, and CJK Ext-A/B characters
    const sample = '摩訶般若波羅蜜多心經觀自在菩薩嚩囉儞罽佉唵吽吒𠼝𡀔閦憍蕅顗';
    const res = analyzeBuddhistChineseG2p(sample);
    const hanTokens = res.tokens.filter((t) => t.isHan);
    expect(hanTokens.length).toBe(Array.from(sample).length);
    for (const tok of hanTokens) {
      expect(tok.pinyinNumbered, `missing pinyin for ${tok.char}`).toMatch(/^[a-z]+[1-5]$/);
      expect(tok.kokoroPhonemes.length, `missing phonemes for ${tok.char}`).toBeGreaterThan(0);
      for (const sym of tok.kokoroPhonemes) {
        expect(KOKORO_ZH_VOCAB[sym], `symbol "${sym}" for ${tok.char} not in vocab`).toBeDefined();
      }
      const piperIds = numberedPinyinToPiperTokenIds(tok.pinyinNumbered);
      expect(piperIds.length, `missing Piper VITS IDs for ${tok.char} (${tok.pinyinNumbered})`).toBeGreaterThanOrEqual(3);
      expect(piperIds[piperIds.length - 1]).toBe(PIPER_ZH_VOCAB['_']);
      for (const id of piperIds.slice(0, -1)) {
        expect(id).toBeGreaterThanOrEqual(3);
        expect(id).toBeLessThanOrEqual(68);
      }
    }
    expect(res.piperTokenIds[0]).toBe(PIPER_ZH_VOCAB['^']);
    expect(res.piperTokenIds[res.piperTokenIds.length - 1]).toBe(PIPER_ZH_VOCAB['$']);
    expect(res.piperTokenIds.length).toBeGreaterThan(hanTokens.length * 3);
    expect(res.kokoroTokenIds[0]).toBe(0);
    expect(res.kokoroTokenIds[res.kokoroTokenIds.length - 1]).toBe(0);
  });

  it('pronounces the Heart Sutra (心經) with 100% traditional Buddhist accuracy', () => {
    expect(pinyinsOf('摩訶般若波羅蜜多心經')).toEqual([
      'mo2', 'he1', 'bo1', 're3', 'bo1', 'luo2', 'mi4', 'duo1', 'xin1', 'jing1',
    ]);
    const heartRes = analyzeBuddhistChineseG2p('行深般若波羅蜜多時');
    expect(heartRes.tokens.filter((t) => t.isHan).map((t) => t.pinyinNumbered)).toEqual([
      'xing2', 'shen1', 'bo1', 're3', 'bo1', 'luo2', 'mi4', 'duo1', 'shi2',
    ]);
    expect(heartRes.highlights.some((h) => h.text === '般若波羅蜜多')).toBe(true);
    expect(pinyinsOf('度一切苦厄')).toEqual(['du4', 'yi2', 'qie4', 'ku3', 'e4']);
    expect(pinyinsOf('舍利子')).toEqual(['she4', 'li4', 'zi3']);
    expect(pinyinsOf('不垢不淨，不增不減')).toEqual([
      'bu2', 'gou4', 'bu2', 'jing4', 'bu4', 'zeng1', 'bu4', 'jian3',
    ]);
    expect(pinyinsOf('阿耨多羅三藐三菩提')).toEqual([
      'a1', 'nou4', 'duo1', 'luo2', 'san1', 'miao3', 'san1', 'pu2', 'ti2',
    ]);
    expect(pinyinsOf('波羅僧揭諦，菩提薩婆訶')).toEqual([
      'bo1', 'luo2', 'seng1', 'jie1', 'di4', 'pu2', 'ti2', 'sa4', 'po2', 'he1',
    ]);
  });

  it('pronounces Diamond Sutra (金剛經) and Amitabha Sutra (阿彌陀經) notoriously misread terms accurately', () => {
    expect(pinyinsOf('舍衛國祇樹給孤獨園')).toEqual([
      'she4', 'wei4', 'guo2', 'qi2', 'shu4', 'ji3', 'gu1', 'du2', 'yuan2',
    ]);
    expect(pinyinsOf('南無阿彌陀佛')).toEqual(['na1', 'mo2', 'a1', 'mi2', 'tuo2', 'fo2']);
    expect(pinyinsOf('七重欄楯，七重羅網，七重行樹')).toEqual([
      'qi1', 'chong2', 'lan2', 'shun3',
      'qi1', 'chong2', 'luo2', 'wang3',
      'qi1', 'chong2', 'hang2', 'shu4',
    ]);
    expect(pinyinsOf('應無所住')).toEqual(['ying1', 'wu2', 'suo3', 'zhu4']);
    expect(pinyinsOf('應作如是觀')).toEqual(['ying1', 'zuo4', 'ru2', 'shi4', 'guan1']);
    expect(pinyinsOf('一切有為法')).toEqual(['yi2', 'qie4', 'you3', 'wei2', 'fa3']);
    expect(pinyinsOf('迦陵頻伽')).toEqual(['jia1', 'ling2', 'pin2', 'qie2']);
    expect(pinyinsOf('鳩摩羅什')).toEqual(['jiu1', 'mo2', 'luo2', 'shi2']);
  });

  it('accurately disambiguates Buddhist & Classical Chinese polyphones across major canons (incl. 王舍/降伏/調伏)', () => {
    // 王舍大城, 降伏, 調伏, 捨離, 拘胝, 瀑流 (caught and verified in audio listening pass!)
    expect(pinyinsOf('佛在王舍大城')).toEqual(['fo2', 'zai4', 'wang2', 'she4', 'da4', 'cheng2']);
    expect(pinyinsOf('降伏拘胝魔軍')).toEqual(['xiang2', 'fu2', 'ju1', 'zhi1', 'mo2', 'jun1']);
    expect(pinyinsOf('調伏一切外道')).toEqual(['tiao2', 'fu2', 'yi2', 'qie4', 'wai4', 'dao4']);
    expect(pinyinsOf('捨離生死，度諸瀑流')).toEqual([
      'she3', 'li2', 'sheng1', 'si3', 'du4', 'zhu1', 'pu4', 'liu2',
    ]);
    expect(pinyinsOf('盧舍那佛')).toEqual(['lu2', 'she4', 'na4', 'fo2']);

    // 迦葉, 耆闍崛山, 重宣, 大乘 vs 乘神通, 地藏 vs 隱藏
    expect(pinyinsOf('摩訶迦葉')).toEqual(['mo2', 'he1', 'jia1', 'she4']);
    expect(pinyinsOf('耆闍崛山')).toEqual(['qi2', 'she2', 'jue2', 'shan1']);
    expect(pinyinsOf('欲重宣此義')).toEqual(['yu4', 'chong2', 'xuan1', 'ci3', 'yi4']);
    expect(pinyinsOf('大乘')).toEqual(['da4', 'sheng4']);
    expect(pinyinsOf('乘神通')).toEqual(['cheng2', 'shen2', 'tong1']);
    expect(pinyinsOf('地藏菩薩')).toEqual(['di4', 'zang4', 'pu2', 'sa4']);
    expect(pinyinsOf('隱藏')).toEqual(['yin3', 'cang2']);

    // 樂 (yào / lè / yuè), 應 (yìng / yīng), 長 (zhǎng / cháng), 難 (nàn / nán), 種 (zhòng / zhǒng)
    expect(pinyinsOf('好樂')).toEqual(['hao4', 'yao4']);
    expect(pinyinsOf('極樂')).toEqual(['ji2', 'le4']);
    expect(pinyinsOf('天樂')).toEqual(['tian1', 'yue4']);
    expect(pinyinsOf('應供')).toEqual(['ying4', 'gong4']);
    expect(pinyinsOf('應當')).toEqual(['ying1', 'dang1']);
    expect(pinyinsOf('長老')).toEqual(['zhang3', 'lao3']);
    expect(pinyinsOf('長夜')).toEqual(['chang2', 'ye4']);
    expect(pinyinsOf('救苦救難')).toEqual(['jiu4', 'ku3', 'jiu4', 'nan4']);
    expect(pinyinsOf('阿難')).toEqual(['a1', 'nan2']);
    expect(pinyinsOf('種善根')).toEqual(['zhong4', 'shan4', 'gen1']);
    expect(pinyinsOf('一切種智')).toEqual(['yi2', 'qie4', 'zhong3', 'zhi4']);

    // 剎那, 寶幢, 執著, 供養, 忉利天, 兜率天, 乾闥婆, 羯磨, 阿蘭若, 玄奘, 俱胝, 數數, 測度, 思量, 蓮華, 德行
    expect(pinyinsOf('剎那')).toEqual(['cha4', 'na4']);
    expect(pinyinsOf('寶幢')).toEqual(['bao3', 'chuang2']);
    expect(pinyinsOf('執著')).toEqual(['zhi2', 'zhuo2']);
    expect(pinyinsOf('供養')).toEqual(['gong4', 'yang3']);
    expect(pinyinsOf('忉利天')).toEqual(['dao1', 'li4', 'tian1']);
    expect(pinyinsOf('兜率天')).toEqual(['dou1', 'shuai4', 'tian1']);
    expect(pinyinsOf('乾闥婆')).toEqual(['qian2', 'ta4', 'po2']);
    expect(pinyinsOf('羯磨')).toEqual(['jie2', 'mo2']);
    expect(pinyinsOf('阿蘭若')).toEqual(['a1', 'lan2', 're3']);
    expect(pinyinsOf('玄奘')).toEqual(['xuan2', 'zang4']);
    expect(pinyinsOf('俱胝')).toEqual(['ju4', 'zhi1']);
    expect(pinyinsOf('數數')).toEqual(['shuo4', 'shuo4']);
    expect(pinyinsOf('測度')).toEqual(['ce4', 'duo2']);
    expect(pinyinsOf('思量')).toEqual(['si1', 'liang2']);
    expect(pinyinsOf('無量')).toEqual(['wu2', 'liang4']);
    expect(pinyinsOf('妙法蓮華經')).toEqual(['miao4', 'fa3', 'lian2', 'hua2', 'jing1']);
    expect(pinyinsOf('德行')).toEqual(['de2', 'xing4']);
    expect(pinyinsOf('修行')).toEqual(['xiu1', 'xing2']);
    expect(pinyinsOf('薄伽梵')).toEqual(['bo2', 'qie2', 'fan4']);
    expect(pinyinsOf('瑜伽')).toEqual(['yu2', 'qie2']);
  });

  it('maintains 100% Traditional vs Simplified pronunciation parity for Piper VITS & legacy IDs', () => {
    const pairs: Array<[string, string]> = [
      ['摩訶般若波羅蜜多心經', '摩诃般若波罗蜜多心经'],
      ['南無阿彌陀佛', '南无阿弥陀佛'],
      ['祇樹給孤獨園', '祇树给孤独园'],
      ['七重行樹', '七重行树'],
      ['耆闍崛山', '耆阇崛山'],
      ['阿耨多羅三藐三菩提', '阿耨多罗三藐三菩提'],
      ['妙法蓮華經', '妙法莲华经'],
      ['欲重宣此義', '欲重宣此义'],
      ['降伏魔軍', '降伏魔军'],
      ['調伏外道', '调伏外道'],
    ];
    for (const [trad, simp] of pairs) {
      const rTrad = analyzeBuddhistChineseG2p(trad);
      const rSimp = analyzeBuddhistChineseG2p(simp);
      expect(rSimp.piperTokenIds, `Piper VITS parity mismatch: ${trad} vs ${simp}`).toEqual(
        rTrad.piperTokenIds
      );
      expect(rSimp.kokoroTokenIds, `parity mismatch: ${trad} vs ${simp}`).toEqual(
        rTrad.kokoroTokenIds
      );
      expect(markedOf(simp)).toBe(markedOf(trad));
    }
  });

  it('produces homophone-safe fallback text so even system TTS pronounces Buddhist traps accurately', () => {
    const res = analyzeBuddhistChineseG2p('南無阿彌陀佛，般若波羅蜜多，摩訶迦葉，祇樹給孤獨園。');
    expect(res.homophoneSafeText).toContain('那摩');
    expect(res.homophoneSafeText).toContain('波惹');
    expect(res.homophoneSafeText).toContain('社');
    expect(res.homophoneSafeText).toContain('奇樹己');
  });

  it('splits long sutra paragraphs into crisp <= 14-char Douyin Theater clauses and <= 24-char reader clauses', () => {
    expect(
      isClassicalGathaParagraph('一切有為法，如夢幻泡影，如露亦如電，應作如是觀。')
    ).toBe(true);
    expect(isClassicalGathaParagraph('如是我聞。一時，佛在舍衛國祇樹給孤獨園。')).toBe(false);

    const sampleParas = [
      { index: 0, kind: 'head' as const, text: '摩訶般若波羅蜜多心經' },
      {
        index: 1,
        kind: 'text' as const,
        text: '觀自在菩薩，行深般若波羅蜜多時，照見五蘊皆空，度一切苦厄。舍利子，色不異空，空不異色，色即是空，空即是色，受想行識，亦復如是。',
      },
    ];

    const readerClauses = buildSutraRecitationClauses(sampleParas);
    expect(readerClauses.length).toBeGreaterThanOrEqual(4);
    for (const c of readerClauses) {
      const g2p = analyzeBuddhistChineseG2p(c.text);
      expect(g2p.piperTokenIds.length).toBeGreaterThanOrEqual(6);
    }

    const theaterClauses = buildTheaterHanClauses(sampleParas);
    expect(theaterClauses.length).toBeGreaterThanOrEqual(5);
    for (const c of theaterClauses) {
      const hanCount = (c.text.match(/[\u3400-\u9FFF\uF900-\uFAFF]/g) || []).length;
      expect(hanCount).toBeLessThanOrEqual(14);
    }
  });

  it('exposes lightweight 18.6MB VITS voices (xiao_ya & chaowen) with legacy voice migration', () => {
    expect(HAN_VITS_VOICES.map((v) => v.id)).toEqual(['xiao_ya', 'chaowen']);
    for (const v of HAN_VITS_VOICES) {
      expect(v.sizeMb).toBeLessThan(20);
      expect(v.proxyRel).toMatch(/\.onnx$/);
    }
    expect(normalizeHanVitsVoiceId('zm_010')).toBe('xiao_ya');
    expect(normalizeHanVitsVoiceId('zm_009')).toBe('chaowen');
    expect(normalizeHanVitsVoiceId('chaowen')).toBe('chaowen');
    expect(normalizeHanVitsVoiceId('unknown')).toBe('xiao_ya');
  });

  it('converts numbered pinyin to exact Piper VITS IDs, legacy phonemes, and tone-marked pinyin cleanly', () => {
    expect(numberedPinyinToPiperTokenIds('bo1')).toEqual([
      PIPER_ZH_VOCAB['b'],
      PIPER_ZH_VOCAB['o'],
      PIPER_ZH_VOCAB['1'],
      PIPER_ZH_VOCAB['_'],
    ]);
    expect(numberedPinyinToPiperTokenIds('re3')).toEqual([
      PIPER_ZH_VOCAB['r'],
      PIPER_ZH_VOCAB['e'],
      PIPER_ZH_VOCAB['3'],
      PIPER_ZH_VOCAB['_'],
    ]);
    expect(numberedPinyinToPiperTokenIds('yi2')).toEqual([
      PIPER_ZH_VOCAB['y'],
      PIPER_ZH_VOCAB['i'],
      PIPER_ZH_VOCAB['2'],
      PIPER_ZH_VOCAB['_'],
    ]);
    expect(numberedPinyinToPiperTokenIds('a1')).toEqual([
      PIPER_ZH_VOCAB['Ø'],
      PIPER_ZH_VOCAB['a'],
      PIPER_ZH_VOCAB['1'],
      PIPER_ZH_VOCAB['_'],
    ]);
    expect(numberedPinyinToKokoroPhonemes('bo1')).toBe('ㄅㄛ1');
    expect(numberedPinyinToKokoroPhonemes('re3')).toBe('ㄖㄜ3');
    expect(numberedPinyinToKokoroPhonemes('qie2')).toBe('ㄑㄝ2');
    expect(numberedPinyinToKokoroPhonemes('zhi1')).toBe('ㄓ十1');
    expect(numberedPinyinToKokoroPhonemes('zi3')).toBe('ㄗㄭ3');
    expect(numberedPinyinToMarked('bo1')).toBe('bō');
    expect(numberedPinyinToMarked('re3')).toBe('rě');
    expect(numberedPinyinToMarked('lv4')).toBe('lǜ');
    expect(numberedPinyinToMarked('qie2')).toBe('qié');
  });
});

describe('Cloudflare Edge Proxy functions/zh-tts-cdn/[[path]].js security & 18.6MB VITS allowlist', () => {
  it('enforces method checks, CORS preflight, and strict allowlisting of xiao_ya.onnx & chaowen.onnx', async () => {
    // @ts-expect-error JS Cloudflare edge function module
    const mod = await import('../../functions/zh-tts-cdn/[[path]].js');
    const optResp = await mod.onRequest({
      request: new Request('https://example.com/zh-tts-cdn/xiao_ya.onnx', {
        method: 'OPTIONS',
      }),
      params: { path: ['xiao_ya.onnx'] },
    });
    expect(optResp.status).toBe(204);
    expect(optResp.headers.get('Access-Control-Allow-Origin')).toBe('*');

    const postResp = await mod.onRequest({
      request: new Request('https://example.com/zh-tts-cdn/chaowen.onnx', {
        method: 'POST',
      }),
      params: { path: ['chaowen.onnx'] },
    });
    expect(postResp.status).toBe(405);

    for (const badPath of [
      '../secret',
      'onnx/model_fp16.onnx',
      'onnx/../../etc/passwd',
      'README.md',
      'voices/a%2fb.bin',
    ]) {
      const badResp = await mod.onRequest({
        request: new Request(`https://example.com/zh-tts-cdn/${badPath}`, { method: 'GET' }),
        params: { path: badPath },
      });
      expect(badResp.status, `should block ${badPath}`).toBe(400);
    }

    const fs = await import('node:fs');
    const path = await import('node:path');
    const prerenderScript = fs.readFileSync(
      path.resolve(process.cwd(), 'scripts/prerender_static_seo.mjs'),
      'utf8'
    );
    expect(prerenderScript).toContain("'/zh-tts-cdn/*'");
  });
});

describe('HanSutraRecitationBar & Buddhist Ruby SSR rendering', () => {
  it('renders toolbar trigger, recitation bar with live Ruby &审音 chips, and inline Ruby cleanly', () => {
    const triggerHtml = renderToStaticMarkup(
      React.createElement(HanSutraRecitationToolbarTrigger, {
        isPlaying: false,
        isLoading: false,
        rubyMode: 'overrides',
        modelCached: true,
        onTogglePlay: () => {},
        onCycleRubyMode: () => {},
      })
    );
    expect(triggerHtml).toContain('正音朗读');
    expect(triggerHtml).toContain('难字审音');

    const g2p = analyzeBuddhistChineseG2p('行深般若波羅蜜多時');
    const barHtml = renderToStaticMarkup(
      React.createElement(HanSutraRecitationBar, {
        playback: {
          ...hanSutraAudioEngine.getState(),
          scriptureId: 'canon:T08n0251',
          scriptureTitle: '般若波羅蜜多心經',
          isPlaying: true,
          activeParaIndex: 0,
          activeClauseIndex: 0,
          totalClauses: 12,
          activeClauseText: '行深般若波羅蜜多時',
          activeG2p: g2p,
        },
        isThisScriptureActive: true,
        onTogglePlay: () => {},
        onClose: () => {},
      })
    );
    expect(barHtml).toContain('模型古汉播音');
    expect(barHtml).toContain('Matcha-Vocos');
    expect(barHtml).toContain('程序审音朗读');
    expect(barHtml).toContain('bō');
    expect(barHtml).toContain('rě');
    expect(barHtml).toContain('<ruby');

    const rubyHtml = renderToStaticMarkup(
      React.createElement(HanRubyParagraphText, {
        text: '南無阿彌陀佛，觀自在菩薩。',
        mode: 'overrides',
        unihanReady: true,
      })
    );
    expect(rubyHtml).toContain('<ruby');
    expect(rubyHtml).toContain('nā');
    expect(rubyHtml).toContain('mó');

    // Ren Hui Cao Tang *割註* badge rendering in Canon Reader: inline glosses NEVER get <ruby>
    const mantraRubyHtml = renderToStaticMarkup(
      React.createElement(HanRubyParagraphText, {
        text: '鉢囉(二合)設訖哆(二合)曩野(引) 摩尼(二)拔闍梨(三)',
        mode: 'all',
        unihanReady: true,
        isMantraContext: true,
      })
    );
    expect(mantraRubyHtml).toContain('han-ruby-gloss is-gloss-conjunct');
    expect(mantraRubyHtml).toContain('han-ruby-gloss is-gloss-elongate');
    expect(mantraRubyHtml).toContain('han-ruby-gloss is-gloss-verse-num');
    expect(mantraRubyHtml).toContain('>二合<');
    expect(mantraRubyHtml).toContain('>引<');
    expect(mantraRubyHtml).toContain('>二<');
    expect(mantraRubyHtml).not.toContain('èrhé');
    expect(mantraRubyHtml).not.toContain('<rt>yǐn</rt>');
  });
});

describe('Tang Esoteric Mantra G2P, Silent Inline Glosses & Ren Hui Cao Tang *割註* Standards', () => {
  beforeAll(async () => {
    await ensureUnihanPinyinLoaded();
  });

  it('silences ALL inline parenthetical glosses (numerals, 引, 二合, 反切, editorial notes) from VITS & Web Speech audio', () => {
    const sample =
      '鉢囉(二合)設訖哆(二合)曩野(引) 薩縛(上聲下同)摩囉(十一) 吽(呼憾反，下同)(十二) 莎訶(引)(青膠香也)';
    const res = analyzeBuddhistChineseG2p(sample, { isMantraContext: true });

    expect(res.isMantraContext).toBe(true);
    // Exact token reconstruction invariant
    expect(res.tokens.map((t) => t.char).join('')).toBe(sample);

    // Every single gloss is structured as isGloss: true and isHan: false
    const glossTokens = res.tokens.filter((t) => t.isGloss);
    expect(glossTokens.map((t) => t.glossKind)).toEqual([
      'conjunct',
      'conjunct',
      'elongate',
      'phonetic',
      'verse-num',
      'phonetic',
      'verse-num',
      'elongate',
      'editorial',
    ]);
    for (const g of glossTokens) {
      expect(g.isHan).toBe(false);
      expect(g.pinyinNumbered).toBe('');
      expect(g.pinyinMarked).toBe('');
      expect(g.kokoroPhonemes).toBe('');
      expect(g.glossTipZh && g.glossTipZh.length > 4).toBe(true);
    }

    // ZERO gloss words ever leak into homophoneSafeText!
    for (const forbidden of ['二合', '引', '上聲', '下同', '呼憾反', '十一', '十二', '青膠香']) {
      expect(res.homophoneSafeText).not.toContain(forbidden);
    }

    // Acoustic (二合) & (引) prosody attached cleanly onto preceding spoken Han characters!
    const spoken = res.tokens.filter((t) => t.isHan);
    expect(spoken.map((t) => t.char).join('')).toBe('鉢囉設訖哆曩野薩縛摩囉吽莎訶');
    // 鉢(lead) 囉(tail), 訖(lead) 哆(tail), 野(elongate), 訶(elongate)
    expect(spoken[0].conjunctRole).toBe('lead'); // 鉢
    expect(spoken[1].conjunctRole).toBe('tail'); // 囉
    expect(spoken[3].conjunctRole).toBe('lead'); // 訖
    expect(spoken[4].conjunctRole).toBe('tail'); // 哆
    expect(spoken[6].isElongated).toBe(true); // 野(引)
    expect(spoken[13].isElongated).toBe(true); // 訶(引)

    // Verify exact Piper token IDs for conjunctLead (tone 5 + preserved 0 boundary) & elongate (doubled final)
    expect(numberedPinyinToPiperTokenIds('bo1', { conjunctLead: true })).toEqual([
      PIPER_ZH_VOCAB['b'],
      PIPER_ZH_VOCAB['o'],
      PIPER_ZH_VOCAB['5'],
      PIPER_ZH_VOCAB['_'],
    ]);
    expect(numberedPinyinToPiperTokenIds('ta1', { elongate: true })).toEqual([
      PIPER_ZH_VOCAB['t'],
      PIPER_ZH_VOCAB['a'],
      PIPER_ZH_VOCAB['a'],
      PIPER_ZH_VOCAB['1'],
      PIPER_ZH_VOCAB['_'],
    ]);
  });

  it('applies Ren Hui Cao Tang / Honghuashe審音 in mantras while protecting classical prose words', () => {
    // T19n1006 real dhāraṇī opening
    const t19 = analyzeBuddhistChineseG2p(
      '南謨十方如來(一) 唵摩尼(二) 拔闍梨(三) 哩哆耶(四) 跋闍梨(五) 摩囉賽儞(六)',
      { isMantraContext: true }
    );
    expect(t19.tokens.filter((t) => t.isHan).map((t) => t.pinyinNumbered)).toEqual([
      'na1', 'mo2', 'shi2', 'fang1', 'ru2', 'lai2',
      'an3', 'mo2', 'ni2',
      'ba2', 'she2', 'li2',
      'li1', 'duo1', 'ye1',
      'ba2', 'she2', 'li2',
      'mo2', 'la4', 'sai4', 'ni3',
    ]);

    // Mantra single-char & phrase overrides (那慕, 莎訶, 麼, 縛, 跛, 鞞, 嚕, 吒, 嚩, 佉, 怛姪他, 怛他揭多, 鉢臘鞞, 泮吒)
    const mantra = analyzeBuddhistChineseG2p(
      '那慕 怛姪他 怛他揭多 鉢臘鞞 麼跛嚕吒 薩嚩縛佉 泮吒 莎訶',
      { isMantraContext: true }
    );
    expect(mantra.tokens.filter((t) => t.isHan).map((t) => t.pinyinNumbered)).toEqual([
      'na1', 'mo2',
      'da2', 'zhi2', 'tuo1',
      'da2', 'ta1', 'jie1', 'duo1',
      'bo1', 'la4', 'pi2',
      'mo2', 'bo1', 'lu1', 'zha1',
      'sa4', 'wa1', 'wa1', 'qie2',
      'pan4', 'zha1',
      'suo1', 'he1',
    ]);

    // Ren Hui Cao Tang classical prose审音: 而白佛言 -> bó; 繫縛 stays fù (NOT wā!)
    expect(pinyinsOf('而白佛言')).toEqual(['er2', 'bo2', 'fo2', 'yan2']);
    expect(pinyinsOf('解脫繫縛')).toEqual(['jie3', 'tuo1', 'xi4', 'fu4']);
    expect(pinyinsOf('什麼')).toEqual(['shen2', 'me5']);
  });

  it('splits T19n1006 numbered dhāraṇī along (一)(二)(三) boundaries with ZERO dangling (五) and intact (二合) pairs', () => {
    const t19Para =
      '「南謨十方如來(一) 唵摩尼(二) 拔闍梨(三) 哩哆耶(四) 跋闍梨(五) 摩囉賽儞(六) 微陀囉波儞(七) 賀那賀那(八) 鉢囉(二合)設訖哆(二合)曩野(引)(九) 薩縛(上聲下同)摩囉(十一) 吽(呼憾反，下同)(十二)';
    const clauses = buildTheaterHanClauses([{ index: 0, kind: 'dharani', text: t19Para }]);

    expect(clauses.map((c) => c.text)).toEqual([
      '「南謨十方如來(一)',
      '唵摩尼(二)',
      '拔闍梨(三)',
      '哩哆耶(四)',
      '跋闍梨(五)',
      '摩囉賽儞(六)',
      '微陀囉波儞(七)',
      '賀那賀那(八)',
      '鉢囉(二合)設訖哆(二合)曩野(引)(九)',
      '薩縛(上聲下同)摩囉(十一)',
      '吽(呼憾反，下同)(十二)',
    ]);

    for (const c of clauses) {
      expect(c.kind).toBe('dharani');
      // NEVER starts with a dangling parenthesis like `(五)`!
      expect(c.text).not.toMatch(/^[（(]/);
    }
  });

  it('renders Ren Hui Cao Tang *割註* badges inside TheaterLiveFocalVerse without rainbowizing glosses', async () => {
    const { TheaterLiveFocalVerse } = await import(
      '../../src/components/theater/TheaterLiveFocalVerse'
    );
    const { resolveTheaterVerseDisplay } = await import('../../src/core/theater/theaterFeed');
    const verse = {
      id: 't19-v9',
      index: 9,
      iast: '',
      classicalTranslitZh: '鉢囉(二合)設訖哆(二合)曩野(引)(九)',
      modernPhoneticZh: '',
      meaningZh: '',
      meaningEn: '',
      words: [],
      hanClauseKind: 'dharani' as const,
      fieldSources: { classicalTranslitZh: 'db-original' as const },
    };
    const html = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse,
        display: resolveTheaterVerseDisplay(verse),
        layers: {
          showSiddham: false,
          showDevanagari: false,
          showIast: false,
          showPhoneticZh: false,
          showClassicalZh: true,
          showMeaningZh: false,
        },
        isPlaying: false,
        onPlaySingleSyllable: () => {},
        hanRubyMode: 'overrides',
        hanUnihanReady: true,
      })
    );
    expect(html).toContain('theater-han-gloss is-gloss-conjunct');
    expect(html).toContain('theater-han-gloss is-gloss-elongate');
    expect(html).toContain('theater-han-gloss is-gloss-verse-num');
    expect(html).toContain('>二合<');
    expect(html).toContain('>引<');
    expect(html).toContain('>九<');
    expect(html).toContain('data-prosody="conjunct-lead"');
    expect(html).toContain('data-prosody="elongate"');
    expect(html).toContain('là');
  });

  it('renders full-character Ruby pinyin annotations with synced data-char-index in Chanting Mode (念诵模式)', async () => {
    await ensureUnihanPinyinLoaded();
    const { TheaterLiveFocalVerse } = await import(
      '../../src/components/theater/TheaterLiveFocalVerse'
    );
    const { resolveTheaterVerseDisplay } = await import('../../src/core/theater/theaterFeed');
    const { buildSemanticTheaterVerseSegments } = await import(
      '../../src/core/theater/theaterInterlinear'
    );
    const { buildChantingLineTarget } = await import(
      '../../src/core/chanting/chantingAlignmentEngine'
    );

    const verse = {
      id: 't09n0278-v1',
      index: 0,
      iast: '',
      classicalTranslitZh: '大方廣佛華嚴經卷第一',
      modernPhoneticZh: '',
      meaningZh: '',
      meaningEn: '',
      words: [],
      hanClauseKind: 'head' as const,
      fieldSources: { classicalTranslitZh: 'db-original' as const },
    };
    const display = resolveTheaterVerseDisplay(verse);
    const html = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse,
        display,
        layers: {
          showSiddham: false,
          showDevanagari: false,
          showIast: false,
          showPhoneticZh: false,
          showClassicalZh: true,
          showMeaningZh: false,
        },
        isPlaying: false,
        onPlaySingleSyllable: () => {},
        hanRubyMode: 'all',
        hanUnihanReady: true,
        chantingProgress: {
          chantedUpToSylIndex: 0,
          activeSylIndex: null,
          chantedUpToCharIndex: 5,
          activeCharIndex: 6,
          fillProgress: 0.5,
          colorTheme: 'vermilion-indigo',
        },
      })
    );

    expect(html).toContain('is-chanting-han-flow');
    expect(html).toContain('theater-han-ruby is-chanting-ruby');
    // All 10 characters annotated with accurate Buddhist审音 pinyin (including 嚴 yán & 卷 juàn)
    for (const rt of ['dà', 'fāng', 'guǎng', 'fó', 'huá', 'yán', 'jīng', 'juàn', 'dì', 'yī']) {
      expect(html).toContain(`<rt>${rt}</rt>`);
    }
    // 1-based data-char-index 1..10 & exact chanting state classes
    expect(html).toContain('data-char-index="1" data-chant-state="done"');
    expect(html).toContain('data-char-index="6" data-chant-state="current"');
    expect(html).toContain('data-char-index="10" data-chant-state="pending"');

    // Inline glosses `(二合)` / `(引)` / `(九)` stay non-spoken in BOTH target builder and chanting Ruby UI
    const glossVerse = {
      id: 't19-chant-gloss',
      index: 1,
      iast: '',
      classicalTranslitZh: '鉢囉(二合)設訖哆(二合)曩野(引)(九)',
      modernPhoneticZh: '',
      meaningZh: '',
      meaningEn: '',
      words: [],
      hanClauseKind: 'dharani' as const,
      fieldSources: { classicalTranslitZh: 'db-original' as const },
    };
    const glossLayers = {
      showSiddham: false,
      showDevanagari: false,
      showIast: false,
      showPhoneticZh: false,
      showClassicalZh: true,
      showMeaningZh: false,
    };
    const segs = buildSemanticTheaterVerseSegments({
      verse: glossVerse,
      verseIdx: 1,
      display: resolveTheaterVerseDisplay(glossVerse),
      layers: glossLayers,
    });
    const chantTarget = buildChantingLineTarget(segs[0]);
    expect(chantTarget.trackingMode).toBe('char');
    expect(chantTarget.units.length).toBe(7); // 鉢 囉 設 訖 哆 曩 野 (excludes 二合/引/九)

    const glossHtml = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse: glossVerse,
        display: segs[0].display,
        segment: segs[0],
        layers: glossLayers,
        isPlaying: false,
        onPlaySingleSyllable: () => {},
        hanRubyMode: 'all',
        hanUnihanReady: true,
        chantingProgress: {
          chantedUpToSylIndex: 0,
          activeSylIndex: null,
          chantedUpToCharIndex: 2,
          activeCharIndex: 3,
          fillProgress: 0.4,
          colorTheme: 'vermilion-indigo',
        },
      })
    );
    expect(glossHtml).toContain('data-char-index="7"');
    expect(glossHtml).not.toContain('data-char-index="8"');
    expect(glossHtml).toContain('theater-han-gloss is-gloss-conjunct');
  });

  it('exposes 全字注音 / 难字审音 / 纯古汉原文 toggle inside ChantingBottomControls settings popover', async () => {
    const { ChantingBottomControls } = await import(
      '../../src/components/chanting/ChantingBottomControls'
    );
    const { DEFAULT_CHANTING_SETTINGS } = await import(
      '../../src/core/chanting/chantingAlignmentEngine'
    );
    const html = renderToStaticMarkup(
      React.createElement(ChantingBottomControls, {
        theme: 'dark',
        phase: 'idle',
        settings: DEFAULT_CHANTING_SETTINGS,
        onUpdateSettings: () => {},
        verseNumber: 1,
        totalVerses: 10,
        segmentIdx: 0,
        segmentCount: 1,
        completedSyllables: 0,
        totalSyllables: 10,
        elapsedSec: 0,
        hasRecordedAudio: false,
        isFinalizingExport: false,
        canStepPrev: false,
        canStepNext: true,
        onStartOrPause: () => {},
        onFinishAndExport: () => {},
        onStepPrev: () => {},
        onStepNext: () => {},
        onResetLine: () => {},
        isBrowserFullscreen: false,
        onToggleBrowserFullscreen: () => {},
        settingsOpen: true,
        hanRubyMode: 'all',
        onChangeHanRubyMode: () => {},
      })
    );
    expect(html).toContain('id="chant-ruby-all-btn"');
    expect(html).toContain('全字注音');
    expect(html).toContain('难字审音');
    expect(html).toContain('纯古汉原文');
    expect(html).toContain('id="chant-ruby-all-btn" type="button" aria-pressed="true"');
  });

  it('unifies Buddhist G2P polyphone readings into pure-Han chanting targets and phonetic recognition lexicon at cost 0', async () => {
    await ensureUnihanPinyinLoaded();
    const { resolveTheaterVerseDisplay } = await import('../../src/core/theater/theaterFeed');
    const { buildSemanticTheaterVerseSegments } = await import(
      '../../src/core/theater/theaterInterlinear'
    );
    const {
      buildChantingLineTarget,
      getMandarinPinyinsForChar,
    } = await import('../../src/core/chanting/chantingAlignmentEngine');
    const { chantingTargetToLexicon } = await import(
      '../../src/services/chanting/phoneticChantingEngine'
    );
    const { compileSyllablePronunciation } = await import(
      '../../src/core/chanting/phonetic/pronunciationLexicon'
    );

    const verse = {
      id: 't09-g2p-chant-sync',
      index: 0,
      iast: '',
      classicalTranslitZh: '姚秦三藏法師鳩摩羅什譯，還歸出沒執著佛剎',
      modernPhoneticZh: '',
      meaningZh: '',
      meaningEn: '',
      words: [],
      hanClauseKind: 'text' as const,
      fieldSources: { classicalTranslitZh: 'db-original' as const },
    };
    const layers = {
      showSiddham: false,
      showDevanagari: false,
      showIast: false,
      showPhoneticZh: false,
      showClassicalZh: true,
      showMeaningZh: false,
    };
    const segs = buildSemanticTheaterVerseSegments({
      verse,
      verseIdx: 0,
      display: resolveTheaterVerseDisplay(verse),
      layers,
    });
    const allUnits = segs.flatMap((seg) => {
      const target = buildChantingLineTarget(seg);
      const lexInputs = chantingTargetToLexicon(target);
      return target.units.map((u, idx) => ({
        ch: u.classicalChars[0],
        unit: u,
        pron: compileSyllablePronunciation(lexInputs[idx], getMandarinPinyinsForChar),
      }));
    });

    const canonicalTextOf = (ch: string) => {
      const found = allUnits.find((item) => item.ch === ch);
      expect(found, `missing chanting unit for ${ch}`).toBeDefined();
      const top = found!.pron.variantsBySource?.classical[0];
      return {
        coreFirst: found!.unit.corePinyins[0],
        lexTopText: top?.text,
        lexTopCost: top?.cost,
      };
    };

    for (const [ch, expectedPy] of [
      ['藏', 'zang'],
      ['什', 'shi'],
      ['還', 'huan'],
      ['沒', 'mo'],
      ['著', 'zhuo'],
      ['剎', 'cha'],
    ] as const) {
      const res = canonicalTextOf(ch);
      expect(res.coreFirst).toBe(expectedPy);
      expect(res.lexTopText).toBe(expectedPy);
      expect(res.lexTopCost).toBe(0);
    }
  });

  it('defaults Theater & UniversalMediaStage Han pinyin to full-character (all) and guards single-verse 示范 auditions from verse-0 jump', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const theaterSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/theater/DouyinMantraTheater.tsx'),
      'utf8'
    );
    const mediaStageSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/theater/TheaterUniversalMediaStage.tsx'),
      'utf8'
    );

    // Default full-character pinyin with isolated v2 storage key (immune to stale beta v115 values)
    expect(theaterSrc).toContain("getItem('sarva_theater_han_ruby_mode_v2')");
    expect(theaterSrc).toMatch(/useState<'off' \| 'overrides' \| 'all'>\([\s\S]{0,360}return 'all';/);
    expect(mediaStageSrc).toContain("useState<HanRubyMode>('all')");

    // Pure-Han single-verse 示范 audition guards in 念诵 / 背诵 mode
    expect(theaterSrc).toContain('hanPlaybackState.totalClauses !== stageEntry.verses.length');
    expect(theaterSrc).toMatch(
      /!isHanPlayingThis\s*\|\|\s*chantingMode\s*\|\|\s*recitationMode/
    );
    expect(theaterSrc).toContain('paraIndex: effectiveDisplayVerseIdx');
  });

  it('never duplicates 12-char Han verses with trailing ellipses (…….) or emits punctuation-only next lines', async () => {
    await ensureUnihanPinyinLoaded();
    const { TheaterLiveFocalVerse } = await import(
      '../../src/components/theater/TheaterLiveFocalVerse'
    );
    const { resolveTheaterVerseDisplay } = await import('../../src/core/theater/theaterFeed');
    const {
      buildSemanticStageWindow,
      buildSemanticTheaterVerseSegments,
      buildCustomSizedTheaterVerseSegments,
      hasSpeakableScriptureText,
    } = await import('../../src/core/theater/theaterInterlinear');
    const { buildChantingLineTarget } = await import(
      '../../src/core/chanting/chantingAlignmentEngine'
    );
    const { segmentPrepopulatedHanVerses } = await import(
      '../../src/core/theater/theaterEntryHydrator'
    );

    const makeHanVerse = (id: string, index: number, text: string) => ({
      id,
      index,
      iast: '',
      classicalTranslitZh: text,
      modernPhoneticZh: '',
      meaningZh: '',
      meaningEn: '',
      words: [],
      hanClauseKind: 'text' as const,
      fieldSources: { classicalTranslitZh: 'db-original' as const },
    });

    const hanLayers = {
      showSiddham: false,
      showDevanagari: false,
      showIast: false,
      showModernPhoneticZh: false,
      showClassicalZh: true,
      showMeaningZh: false,
    };

    // Exact regression from CBETA T10n0279 verse 584: 12 spoken Han chars + trailing `…….` (15 raw chars)
    const v583 = makeHanVerse('t10n0279-u-v583', 583, '無量威德鳩槃茶王、');
    const v584 = makeHanVerse('t10n0279-u-v584', 584, '廣大天面阿脩羅眼鳩槃茶王……。');
    const v585 = makeHanVerse('t10n0279-u-v585', 585, '如是等而為上首，');

    expect(buildTheaterHanClauses([{ index: 0, text: v584.classicalTranslitZh, kind: 'text' }]).map((c) => c.text)).toEqual([
      '廣大天面阿脩羅眼鳩槃茶王……。',
    ]);

    const segs584 = buildSemanticTheaterVerseSegments({
      verse: v584,
      verseIdx: 1,
      display: resolveTheaterVerseDisplay(v584, false),
      layers: hanLayers,
    });
    expect(segs584).toHaveLength(1);
    expect(segs584[0].segmentCount).toBe(1);
    expect(segs584[0].display.classicalZh).toBe('廣大天面阿脩羅眼鳩槃茶王……。');

    // Stage window next line MUST advance directly to v585, NEVER to an orphan `…….` / `… … 。` segment
    const win = buildSemanticStageWindow({
      verses: [v583, v584, v585],
      focusVerseIdx: 1,
      focusSegmentIdx: 0,
      layers: hanLayers,
      prevCount: 1,
      nextCount: 2,
    });
    const focal = win.items.find((it) => it.distance === 0);
    const nextItem = win.items.find((it) => it.distance === 1);
    expect(focal?.segment.display.classicalZh).toBe('廣大天面阿脩羅眼鳩槃茶王……。');
    expect(nextItem?.segment.display.classicalZh).toBe('如是等而為上首，');

    // Trailing period + ellipses (`。……。`) also stays 1 clean segment
    const vTrailingCombo = makeHanVerse('t10n0279-combo', 586, '廣大天面阿脩羅眼鳩槃茶王。……。');
    const comboSegs = buildSemanticTheaterVerseSegments({
      verse: vTrailingCombo,
      verseIdx: 0,
      display: resolveTheaterVerseDisplay(vTrailingCombo, false),
      layers: hanLayers,
    });
    expect(comboSegs).toHaveLength(1);
    expect(comboSegs[0].display.classicalZh).toBe('廣大天面阿脩羅眼鳩槃茶王。……。');

    // Long unsegmented Chinese block ending in `…….` splits cleanly with ZERO punctuation-only segments
    const vLong = makeHanVerse(
      't10n0279-long',
      587,
      '復有無量鳩槃茶王所謂增長鳩槃茶王龍主鳩槃茶王善莊嚴幢鳩槃茶王廣大天面阿脩羅眼鳩槃茶王……。'
    );
    const longSegs = buildSemanticTheaterVerseSegments({
      verse: vLong,
      verseIdx: 0,
      display: resolveTheaterVerseDisplay(vLong, false),
      layers: hanLayers,
    });
    expect(longSegs.length).toBeGreaterThanOrEqual(3);
    for (const seg of longSegs) {
      expect(hasSpeakableScriptureText(seg.display.classicalZh)).toBe(true);
    }

    // Custom-sized recitation segmentation (`unitsPerLine = 12`) also keeps trailing `…….` attached
    const customSegs = buildCustomSizedTheaterVerseSegments({
      verse: v584,
      verseIdx: 1,
      display: resolveTheaterVerseDisplay(v584, false),
      layers: hanLayers,
      targetUnitsPerLine: 12,
    });
    expect(customSegs).toHaveLength(1);
    expect(customSegs[0].display.classicalZh).toBe('廣大天面阿脩羅眼鳩槃茶王……。');

    // Chanting target builder & TheaterLiveFocalVerse both skip `…` / `。` so 12 Han chars = 12 chant units
    const chantTarget = buildChantingLineTarget(segs584[0]);
    expect(chantTarget.trackingMode).toBe('char');
    expect(chantTarget.units).toHaveLength(12);
    expect(chantTarget.units.map((u) => u.classicalChars[0]).join('')).toBe(
      '廣大天面阿脩羅眼鳩槃茶王'
    );

    const html = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse: v584,
        display: segs584[0].display,
        segment: segs584[0],
        layers: hanLayers,
        isPlaying: false,
        onPlaySingleSyllable: () => {},
        hanRubyMode: 'all',
        hanUnihanReady: true,
        chantingProgress: {
          chantedUpToSylIndex: 0,
          activeSylIndex: null,
          chantedUpToCharIndex: 11,
          activeCharIndex: 12,
          colorTheme: 'vermilion-indigo',
        },
      })
    );
    expect(html).toContain('data-char-index="12"');
    expect(html).not.toContain('data-char-index="13"');
    expect(html).toContain('<span class="theater-han-punct">…</span>');

    // Prepopulated Han hydrator skips pure-ellipsis/punctuation verses
    const mockEntry = {
      id: 'test-punct-entry',
      titleZh: '測試經',
      verses: [
        makeHanVerse('p1', 1, '廣大天面阿脩羅眼鳩槃茶王……。'),
        makeHanVerse('p2', 2, '… … 。'),
        makeHanVerse('p3', 3, '如是等而為上首，'),
      ],
    } as Parameters<typeof segmentPrepopulatedHanVerses>[0];
    const hydrated = segmentPrepopulatedHanVerses(mockEntry);
    expect(hydrated.every((v) => hasSpeakableScriptureText(v.classicalTranslitZh))).toBe(true);
    expect(hydrated.map((v) => v.classicalTranslitZh)).toEqual([
      '廣大天面阿脩羅眼鳩槃茶王……。',
      '如是等而為上首，',
    ]);
  });
});



