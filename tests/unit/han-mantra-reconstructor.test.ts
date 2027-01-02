import { describe, expect, it } from 'vitest';
import type { DharaniEntry } from '../../src/types/kosaTypes';
import {
  applyReconstructionTokenOverride,
  detectTranslatorEra,
  extractSutraContextSemanticCues,
  looksLikeChineseMantraInput,
  parseChineseMantraUnits,
  reconstructHanMantra,
} from '../../src/core/sanskrit/hanMantraReconstructor';
import { HAN_PHONOLOGY_STATS } from '../../src/core/sanskrit/hanPhonologyModel';

describe('6-Layer Sanskrit Phonetic Reconstruction Engine (Option B Reference Studio)', () => {
  it('loads empirical phonology model mined from DB1 Fangshan & DB2 T54n2132', () => {
    expect(HAN_PHONOLOGY_STATS.db1CleanSiddhamVotes).toBeGreaterThan(4000);
    expect(HAN_PHONOLOGY_STATS.charCount).toBeGreaterThan(2000);
    expect(HAN_PHONOLOGY_STATS.phraseCount).toBeGreaterThan(500);
    expect(HAN_PHONOLOGY_STATS.erheCount).toBeGreaterThan(250);
  });

  it('accurately reconstructs T19n0961 有情決定成佛真言 (Traditional & Simplified) with exact C-level scholarly alternatives', () => {
    const tradRes = reconstructHanMantra({
      zhText: '「唵阿鑁覽坎佉摩尼鉢頭迷吽',
      sutraId: 'T19n0961',
      mantraTitle: '說有情決定成佛真言曰：',
      surroundingProseZh:
        '如意寶珠轉輪祕密現身成佛金輪呪王經。佛入一切佛發心覺悟法界平等性者修行菩提大涅槃常住金剛三昧。',
      translatorZh: '唐 不空译',
    });

    expect(tradRes.fullIast).toBe('oṃ a vaṃ raṃ haṃ khaṃ maṇi padme hūṃ');
    expect(tradRes.fullSiddham).toContain('𑖌𑖽');
    expect(tradRes.fullSiddham).toContain('𑖢𑖟𑖿𑖦𑖸');
    expect(tradRes.fullDevanagari).toContain('पद्मे');
    expect(tradRes.translatorEra).toBe('tang-esoteric');
    expect(tradRes.overallConfidence).toBeGreaterThanOrEqual(0.9);
    expect(tradRes.tierCounts.C).toBe(2);

    // Layer 5 context cues extracted from T19n0961 prose
    expect(tradRes.contextCues.some((c) => c.cueLabelZh.includes('五轮'))).toBe(true);
    expect(tradRes.contextCues.some((c) => c.cueLabelZh.includes('如意摩尼'))).toBe(true);

    // C-level ambiguous tokens surface clickable alternatives (坎: haṃ <-> khaṃ, 佉: khaṃ <-> kha)
    const kanTok = tradRes.tokens.find((t) => t.zhSource === '坎');
    const qieTok = tradRes.tokens.find((t) => t.zhSource === '佉');
    expect(kanTok?.tier).toBe('C-ambiguous-variant');
    expect(kanTok?.iast).toBe('haṃ');
    expect(kanTok?.alternatives.some((a) => a.iast === 'khaṃ')).toBe(true);
    expect(qieTok?.tier).toBe('C-ambiguous-variant');
    expect(qieTok?.iast).toBe('khaṃ');
    expect(qieTok?.alternatives.some((a) => a.iast === 'kha')).toBe(true);

    // Interactive switching recomputes full IAST, Siddhaṃ & Devanāgarī cleanly
    const literalRes = applyReconstructionTokenOverride(
      applyReconstructionTokenOverride(tradRes, kanTok!.id, 'khaṃ'),
      qieTok!.id,
      'kha'
    );
    expect(literalRes.fullIast).toBe('oṃ a vaṃ raṃ khaṃ kha maṇi padme hūṃ');

    // Simplified input yields identical IAST & Siddhaṃ
    const simpRes = reconstructHanMantra({
      zhText: '唵阿鑁览坎佉摩尼钵头迷吽',
      translatorZh: '唐 不空译',
    });
    expect(simpRes.fullIast).toBe('oṃ a vaṃ raṃ haṃ khaṃ maṇi padme hūṃ');
    expect(simpRes.fullSiddham).toBe(tradRes.fullSiddham);

    // Strict Option B provenance notice is always present
    expect(tradRes.provenanceNoticeZh).toContain('非伪造原典');
  });

  it('reconstructs T19n0961 咒1 根本陀羅尼 cleanly across multi-clause [一]..[十一] annotations', () => {
    const res = reconstructHanMantra({
      zhText:
        '「娜謨曷羅怛那多羅夜耶[一] 南無阿利耶[二] 波盧吉帝濕波囉耶[三] 菩提薩跢波耶摩訶薩跢波耶摩訶迦盧尼迦耶[四] 他爾耶他唵阿慕伽摩尼[九] 摩訶摩抳[十] 鉢頭摩摩抳[十一] 莎訶」',
      translatorZh: '唐 不空译',
    });
    expect(res.fullIast).toBe(
      'namo ratnatrayāya nama āryāvalokiteśvarāya bodhisattvāya mahāsattvāya mahākāruṇikāya tadyathā oṃ amogha maṇi mahāmaṇi padma maṇi svāhā'
    );
    expect(res.overallConfidence).toBeGreaterThanOrEqual(0.95);
  });

  it('honors Tang inline phonetic notes (二合, 三合, 引) during lattice decoding', () => {
    const units = parseChineseMantraUnits('薩怛嚩（三合） 賀（引）');
    expect(units.map((u) => u.raw)).toEqual(['薩', '怛', '嚩', '賀']);
    expect(units[2].notes).toContain('三合');
    expect(units[3].notes).toContain('引');

    const res = reconstructHanMantra({
      zhText: '南無三滿多沒馱喃（引） 唵 嚩日囉（二合） 薩怛嚩（三合） 娑嚩（二合）賀（引）',
      translatorZh: '唐 不空译',
    });
    expect(res.fullIast).toBe('namaḥ samantabuddhānāṃ oṃ vajra stva svāhā');
  });

  it('discovers Layer 1 cross-canon parallel witnesses when an attested Sanskrit/Siddhaṃ entry matches', () => {
    const mockCorpus: DharaniEntry[] = [
      {
        id: 'db1-fangshan-mock-amogha',
        titleZh: '不空摩尼供養真言',
        titleSanskritIast: 'Amoghapūjāmaṇi',
        titleEnglish: 'Amogha Puja Mani',
        categoryId: 'prajna-sutra-hrdaya',
        taishoNo: 'T19n0961',
        translatorZh: '唐 不空译',
        sutraSourceZh: '房山石经',
        deityZh: '观自在菩萨',
        meritsAndSummaryZh: '',
        recitationTipsZh: '',
        provenance: {
          sourceType: 'CBETA-XML-P5',
          databaseId: 'db1_fangshan',
          databaseBadgeZh: 'DB1 · 房山石经',
        },
        verses: [
          {
            id: 'v1',
            index: 1,
            iast: 'oṃ amogha maṇi padma svāhā',
            classicalTranslitZh: '唵阿慕伽摩尼鉢頭摩莎訶',
            modernPhoneticZh: '',
            meaningZh: '',
            meaningEn: '',
            words: [],
            fieldSources: {
              iast: 'db-original',
              siddham: 'db-original',
              devanagari: 'derived-reference',
              classicalTranslitZh: 'db-original',
              modernPhoneticZh: 'derived-reference',
              ipa: 'derived-reference',
              prosody: 'derived-reference',
              meaningZh: 'derived-reference',
              meaningEn: 'derived-reference',
              words: 'derived-reference',
            },
          },
        ],
      },
    ];

    const res = reconstructHanMantra({
      zhText: '唵阿慕伽摩尼鉢頭摩莎訶',
      sutraId: 'T19n0961',
      corpusEntries: mockCorpus,
    });
    expect(res.parallelWitnesses.length).toBe(1);
    expect(res.parallelWitnesses[0].witnessType).toBe('fangshan-siddham');
    expect(res.parallelWitnesses[0].similarity).toBeGreaterThan(0.95);
    expect(res.activeLayers[0].active).toBe(true);
  });

  it('detects translator era, context cues, and Classical Chinese mantra input cleanly', () => {
    expect(detectTranslatorEra('唐 不空译').era).toBe('tang-esoteric');
    expect(detectTranslatorEra('宋 法贤译').era).toBe('song-new-trans');
    expect(detectTranslatorEra('姚秦 鸠摩罗什译').era).toBe('six-dynasties');

    const cues = extractSutraContextSemanticCues('金剛護身真言', '此咒乃甘露灌頂悉地圓滿');
    expect(cues.length).toBeGreaterThanOrEqual(3);

    expect(looksLikeChineseMantraInput('唵阿鑁覽坎佉摩尼鉢頭迷吽')).toBe(true);
    expect(looksLikeChineseMantraInput('oṃ maṇi padme hūṃ')).toBe(false);
    expect(looksLikeChineseMantraInput('ॐ मणि पद्मे हूँ')).toBe(false);
  });

  it('isolates hanMantraReconstructor into its own lazy Rollup chunk before core-sanskrit (no circular core-sanskrit <-> core-lexicon cycle)', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const viteCfg = fs.readFileSync(
      path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../vite.config.ts'),
      'utf8'
    );
    const isoIdx = viteCfg.indexOf("return 'han-mantra-reconstructor'");
    const coreIdx = viteCfg.indexOf("return 'core-sanskrit'");
    expect(isoIdx).toBeGreaterThan(-1);
    expect(coreIdx).toBeGreaterThan(-1);
    expect(isoIdx).toBeLessThan(coreIdx);
  });
});
