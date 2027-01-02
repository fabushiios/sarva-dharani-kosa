/**
 * src/core/sanskrit/hanMantraReconstructor.ts
 *
 * 6-Layer Theoretical-Limit Sanskrit Phonetic Reconstruction Engine
 * for Classical Chinese Dhāraṇīs Without an Extant Sanskrit Manuscript.
 *
 * STRICT PROVENANCE GUARANTEE (Option B):
 * - NEVER mutates canonical `DharaniVerse.iast` or claims `db-original`.
 * - Every reconstructed token carries an explicit confidence tier (`A` / `B` / `C`),
 *   numerical score, philological rationale, layer provenance, and clickable scholarly
 *   alternatives (e.g., `坎佉` -> `haṃ khaṃ` [五轮仪轨] vs `khaṃ kha` [中古字面音]).
 *
 * The 6 Layers:
 *  Layer 1: Cross-Canon Parallel Witness Mining (DB1 Fangshan Siddhaṃ, DB2 Taishō,
 *           Tibetan rKTs/84000, GRETIL — surfaces attested parallel witnesses when found)
 *  Layer 2: Canonical Liturgical Formula & Bīja Pattern Bank (Five-Element a-vaṃ-raṃ-haṃ-khaṃ,
 *           Five-Buddha seeds, Tang/Song opening/closing dhāraṇī nuclei & curated phrases)
 *  Layer 3: Era × Translator Historical Phonology + Tang Inline Note Parser
 *           (`二合`/`三合`/`四合`/`引`/`半音`) backed by 2,246 empirical multi-candidate
 *           characters mined from 4,975 clean DB1 `<cb:tt>` + 194 DB2 `T54n2132` votes
 *  Layer 4: Sanskrit Lexicon + Pāṇinian Phonotactic Lattice Beam-Search Decoder
 *           (jointly resolves implicit consonant clusters, vowel lengths, and word boundaries
 *           against the 18,000+ stem Sanskrit morphological analyzer `analyzeSanskritWord`)
 *  Layer 5: Surrounding Sutra Prose Semantic Constraint Engine (detects textual cues like
 *           如意寶珠, 蓮華, 五輪/法界, 金剛, 甘露, 悉地 to disambiguate homophonous roots)
 *  Layer 6: Graded Confidence & Interactive Variant Aggregation + Multi-Script Derivation
 *           (Siddhaṃ Unicode, Devanāgarī, Modern Mandarin Phonetics, IPA)
 */

import type { DharaniEntry } from '../../types/kosaTypes';
import { foldCjkVariant } from '../search/cjkFold';
import { iastToDevanagari, iastToIpa, iastToSiddham } from './transliterator';
import { generateVerseChinesePhonetics } from './phoneticMapper';
import { analyzeSanskritWord } from './sanskritLexicon';
import {
  HAN_CHAR_CANDIDATES,
  HAN_DHARANI_PHRASES,
  HAN_ERHE_MAP,
  HAN_PHONOLOGY_STATS,
  HAN_SANHE_MAP,
  HAN_SIHE_MAP,
} from './hanPhonologyModel';

export type TranslatorEra = 'six-dynasties' | 'tang-esoteric' | 'song-new-trans' | 'general';

export type ReconstructionConfidenceTier =
  | 'A-parallel-witness'
  | 'B-formula-high'
  | 'B-phonology-high'
  | 'C-ambiguous-variant';

export interface ReconstructionAlternative {
  iast: string;
  labelZh: string;
  rationaleZh: string;
  score: number;
  sourceLayer: 1 | 2 | 3 | 4 | 5;
}

export interface ReconstructedToken {
  id: string;
  /** Exact Classical Chinese source characters for this token */
  zhSource: string;
  /** Parsed inline Tang phonetic notes (e.g. ['二合'], ['引']) */
  inlineNotes: string[];
  /** Currently selected IAST reading */
  iast: string;
  /** Derived Siddhaṃ Unicode */
  siddham: string;
  /** Derived Devanāgarī */
  devanagari: string;
  /** Derived Modern Mandarin phonetic reading */
  modernPhoneticZh: string;
  /** Derived IPA */
  ipa: string;
  /** Concise Sanskrit semantic gloss when matched */
  glossZh?: string;
  /** Confidence tier */
  tier: ReconstructionConfidenceTier;
  /** Numeric confidence 0..1 */
  confidence: number;
  /** Primary evidence layer (1..5) */
  primaryLayer: 1 | 2 | 3 | 4 | 5;
  /** Human-readable philological rationale */
  rationaleZh: string;
  /** Alternative scholarly readings (interactive switcher in Studio UI) */
  alternatives: ReconstructionAlternative[];
}

export interface ParallelWitnessHit {
  entryId: string;
  titleZh: string;
  databaseBadgeZh: string;
  taishoNo?: string;
  matchedIast: string;
  matchedZh?: string;
  similarity: number;
  witnessType: 'fangshan-siddham' | 'taisho-siddham' | 'tibetan-parallel' | 'sanskrit-parallel';
}

export interface ContextSemanticCue {
  cueLabelZh: string;
  evidenceSnippetZh: string;
  boostedSanskritTerms: string[];
}

export interface ActiveLayerSummary {
  layer: 1 | 2 | 3 | 4 | 5 | 6;
  nameZh: string;
  active: boolean;
  summaryZh: string;
}

export interface HanMantraReconstructionInput {
  zhText: string;
  sutraId?: string;
  mantraTitle?: string;
  surroundingProseZh?: string;
  translatorZh?: string;
  corpusEntries?: readonly DharaniEntry[];
}

export interface HanMantraReconstructionResult {
  inputZh: string;
  translatorEra: TranslatorEra;
  translatorEraLabelZh: string;
  fullIast: string;
  fullSiddham: string;
  fullDevanagari: string;
  fullModernPhoneticZh: string;
  fullIpa: string;
  tokens: ReconstructedToken[];
  overallConfidence: number;
  tierCounts: { A: number; B: number; C: number };
  parallelWitnesses: ParallelWitnessHit[];
  contextCues: ContextSemanticCue[];
  activeLayers: ActiveLayerSummary[];
  provenanceNoticeZh: string;
}

/* ============================================================================
 * 0. Normalized Folded Lookup Index (Traditional + Simplified transparent support)
 * ========================================================================== */

interface ParsedZhUnit {
  /** Exact surface character(s) from the input */
  raw: string;
  /** Folded CJK form for variant-tolerant lookup */
  folded: string;
  /** Inline phonetic notes directly attached after this unit */
  notes: string[];
}

interface FoldedMaps {
  charMap: Map<string, ReadonlyArray<readonly [string, number]>>;
  erheMap: Map<string, string>;
  sanheMap: Map<string, string>;
  siheMap: Map<string, string>;
  phraseList: Array<{ foldedZh: string; rawZh: string; iast: string; len: number }>;
}

let cachedFoldedMaps: FoldedMaps | null = null;

function getFoldedMaps(): FoldedMaps {
  if (cachedFoldedMaps) return cachedFoldedMaps;

  const charMap = new Map<string, ReadonlyArray<readonly [string, number]>>();
  for (const [k, v] of Object.entries(HAN_CHAR_CANDIDATES)) {
    charMap.set(k, v);
    const fk = foldCjkVariant(k);
    if (fk && !charMap.has(fk)) charMap.set(fk, v);
  }

  const erheMap = new Map<string, string>();
  for (const [k, v] of Object.entries(HAN_ERHE_MAP)) {
    erheMap.set(k, v);
    const fk = foldCjkVariant(k);
    if (fk && !erheMap.has(fk)) erheMap.set(fk, v);
  }

  const sanheMap = new Map<string, string>();
  for (const [k, v] of Object.entries(HAN_SANHE_MAP)) {
    sanheMap.set(k, v);
    const fk = foldCjkVariant(k);
    if (fk && !sanheMap.has(fk)) sanheMap.set(fk, v);
  }

  const siheMap = new Map<string, string>();
  for (const [k, v] of Object.entries(HAN_SIHE_MAP)) {
    siheMap.set(k, v);
    const fk = foldCjkVariant(k);
    if (fk && !siheMap.has(fk)) siheMap.set(fk, v);
  }

  const seenFolded = new Set<string>();
  const phraseList: Array<{ foldedZh: string; rawZh: string; iast: string; len: number }> = [];
  for (const [zh, iast] of HAN_DHARANI_PHRASES) {
    const foldedZh = foldCjkVariant(zh);
    const len = Array.from(foldedZh).length;
    if (len < 2 || seenFolded.has(foldedZh)) continue;
    seenFolded.add(foldedZh);
    phraseList.push({ foldedZh, rawZh: zh, iast, len });
  }
  phraseList.sort((a, b) => b.len - a.len);

  cachedFoldedMaps = { charMap, erheMap, sanheMap, siheMap, phraseList };
  return cachedFoldedMaps;
}

/* ============================================================================
 * 1. Layer 2: Canonical Liturgical Formula & Bīja Pattern Bank
 *    (Preserves exact sub-token alignment + scholarly alternatives!)
 * ========================================================================== */

interface FormulaTokenSpec {
  /** Number of Chinese characters consumed by this sub-token */
  charLen: number;
  iast: string;
  glossZh: string;
  tier: ReconstructionConfidenceTier;
  confidence: number;
  rationaleZh: string;
  alternatives?: ReconstructionAlternative[];
}

interface LiturgicalFormulaPattern {
  id: string;
  /** Traditional/canonical Chinese pattern (matched via foldCjkVariant) */
  patternsZh: string[];
  formulaNameZh: string;
  tokens: FormulaTokenSpec[];
}

const FIVE_ELEMENT_BASE_TOKENS: FormulaTokenSpec[] = [
  {
    charLen: 1,
    iast: 'a',
    glossZh: '地大种子字（本不生）',
    tier: 'B-formula-high',
    confidence: 0.95,
    rationaleZh: '东密五轮/五大（地水火风空）首位「地大」种子字，常规作短音 a。',
    alternatives: [
      {
        iast: 'ā',
        labelZh: '长音 ā（引呼）',
        rationaleZh: '部分法界观仪轨中「阿」作长音引呼 ā（大空寂义）。',
        score: 0.72,
        sourceLayer: 3,
      },
    ],
  },
  {
    charLen: 1,
    iast: 'vaṃ',
    glossZh: '水大种子字（大悲法水）',
    tier: 'B-formula-high',
    confidence: 0.97,
    rationaleZh: '「鑁/鍐」为唐密不空系专译 vaṃ 之种子字，代表五轮「水大」及金刚界大日如来。',
  },
  {
    charLen: 1,
    iast: 'raṃ',
    glossZh: '火大种子字（智火离垢）',
    tier: 'B-formula-high',
    confidence: 0.91,
    rationaleZh: '在五轮「阿鑁覽唅欠」固定序列中，「覽/囕」专指「火大」种子字 raṃ。',
    alternatives: [
      {
        iast: 'laṃ',
        labelZh: '字面来母 laṃ',
        rationaleZh: '单字「覽」按中古来母字面音值为 laṃ；在五轮仪轨语境下则归并为火大 raṃ。',
        score: 0.74,
        sourceLayer: 3,
      },
    ],
  },
];

const LITURGICAL_FORMULA_BANK: LiturgicalFormulaPattern[] = [
  // 1a. Five-Element Bīja with 坎佉 (T19n0961 有情决定成佛真言 signature!)
  {
    id: 'panca-mahabhuta-kan-qie',
    patternsZh: ['阿鑁覽坎佉', '阿鍐覽坎佉', '阿鑁囕坎佉', '阿縛覽坎佉'],
    formulaNameZh: '五轮五大种子字（地·水·火·风·空 · 坎佉异写本）',
    tokens: [
      ...FIVE_ELEMENT_BASE_TOKENS,
      {
        charLen: 1,
        iast: 'haṃ',
        glossZh: '风大种子字（因缘无碍）',
        tier: 'C-ambiguous-variant',
        confidence: 0.74,
        rationaleZh:
          '东密五轮标准序列为 a vaṃ raṃ haṃ khaṃ（阿鑁覽唅欠）；真言宗及现代校勘多视「坎」为风大「唅（haṃ）」之写本音近异字。',
        alternatives: [
          {
            iast: 'khaṃ',
            labelZh: '中古字面音 khaṃ（溪母直推）',
            rationaleZh:
              '按中古汉语溪母感韵严格直推，「坎」本身读送气清音 khaṃ 而非 haṃ；若依字面不改字则作 khaṃ。',
            score: 0.71,
            sourceLayer: 3,
          },
        ],
      },
      {
        charLen: 1,
        iast: 'khaṃ',
        glossZh: '空大种子字（虚空法界）',
        tier: 'C-ambiguous-variant',
        confidence: 0.76,
        rationaleZh:
          '五轮末位「空大」种子字（虚空 kha + 空点 ṃ → khaṃ）；在「阿鑁覽坎佉」五字序列中按仪轨补空点作 khaṃ。',
        alternatives: [
          {
            iast: 'kha',
            labelZh: '无空点字面音 kha',
            rationaleZh:
              '汉字「佉」在唐译中常规对无鼻音的 kha（如 虚空 kha）；部分传承中第五字不加空点，直读 kha。',
            score: 0.7,
            sourceLayer: 3,
          },
        ],
      },
    ],
  },
  // 1b. Standard Five-Element Bīja (阿鑁覽唅欠 / 阿鑁囕唅欠 / 阿鑁覽憾欠)
  {
    id: 'panca-mahabhuta-standard',
    patternsZh: [
      '阿鑁覽唅欠',
      '阿鑁囕唅欠',
      '阿鑁覽憾欠',
      '阿鑁覽唅佉',
      '阿鍐覽唅欠',
      '阿鑁藍唅欠',
    ],
    formulaNameZh: '五轮五大种子字（a vaṃ raṃ haṃ khaṃ）',
    tokens: [
      ...FIVE_ELEMENT_BASE_TOKENS,
      {
        charLen: 1,
        iast: 'haṃ',
        glossZh: '风大种子字（因缘无碍）',
        tier: 'B-formula-high',
        confidence: 0.96,
        rationaleZh: '「唅/憾」为唐密标准「风大」种子字 haṃ。',
      },
      {
        charLen: 1,
        iast: 'khaṃ',
        glossZh: '空大种子字（虚空法界）',
        tier: 'B-formula-high',
        confidence: 0.95,
        rationaleZh: '「欠」为唐密标准「空大」种子字 khaṃ（《悉昙字记》及房山石经实证）。',
      },
    ],
  },
  // 2. Three-Syllable Body-Speech-Mind Mantra (唵阿吽)
  {
    id: 'three-syllable-om-ah-hum',
    patternsZh: ['唵阿吽', '嗡阿吽', '唵噁吽'],
    formulaNameZh: '三字明（身语意金刚总持）',
    tokens: [
      {
        charLen: 1,
        iast: 'oṃ',
        glossZh: '佛身总持圣音',
        tier: 'B-formula-high',
        confidence: 0.99,
        rationaleZh: '咒首归命圣音 oṃ。',
      },
      {
        charLen: 1,
        iast: 'āḥ',
        glossZh: '佛语清净种子字',
        tier: 'B-formula-high',
        confidence: 0.94,
        rationaleZh: '三字明（身语意）中位固定作止声长音 āḥ。',
        alternatives: [
          {
            iast: 'a',
            labelZh: '短音 a',
            rationaleZh: '按单字「阿」字面音值可读短音 a。',
            score: 0.6,
            sourceLayer: 3,
          },
        ],
      },
      {
        charLen: 1,
        iast: 'hūṃ',
        glossZh: '佛意圆满种子字',
        tier: 'B-formula-high',
        confidence: 0.98,
        rationaleZh: '三字明末位固定作 hūṃ。',
      },
    ],
  },
  // 3. Maṇi Padme (摩尼鉢頭迷 / 摩尼鉢訥銘 / 摩抳鉢頭迷)
  {
    id: 'mani-padme',
    patternsZh: ['摩尼鉢頭迷', '摩抳鉢頭迷', '摩尼鉢訥銘', '摩尼鉢納迷', '摩尼波頭迷', '摩尼鉢頭銘'],
    formulaNameZh: '摩尼莲华咒核（maṇi padme）',
    tokens: [
      {
        charLen: 2,
        iast: 'maṇi',
        glossZh: '如意摩尼宝珠',
        tier: 'B-formula-high',
        confidence: 0.99,
        rationaleZh: '佛教密教最常见固定专词「摩尼/摩抳 = maṇi（如意宝珠）」。',
      },
      {
        charLen: 3,
        iast: 'padme',
        glossZh: '莲华中（位格/呼格）',
        tier: 'B-formula-high',
        confidence: 0.97,
        rationaleZh:
          '唐代典型复辅音拆译「鉢(pa) + 頭(d) + 迷(me) → padme」，与《大乘庄严宝王经》六字大明咒 maṇi padme 构式完全一致（原文省写「二合」）。',
        alternatives: [
          {
            iast: 'padmi',
            labelZh: '异读 padmi',
            rationaleZh: '部分古译本中「迷/弭」偶对 -mi，作 padmi。',
            score: 0.62,
            sourceLayer: 3,
          },
          {
            iast: 'padume',
            labelZh: '俗语化增音 padume',
            rationaleZh: '若不作「鉢頭」二合而保留中古三音节字面读法，近似佛教混合梵语增音形 padume。',
            score: 0.48,
            sourceLayer: 3,
          },
        ],
      },
    ],
  },
  // 4. Padmamaṇi (鉢頭摩摩抳 / 鉢頭摩摩尼)
  {
    id: 'padma-mani',
    patternsZh: ['鉢頭摩摩抳', '鉢頭摩摩尼', '鉢納摩摩尼', '波頭摩摩尼'],
    formulaNameZh: '莲华摩尼宝（padmamaṇi）',
    tokens: [
      {
        charLen: 3,
        iast: 'padma',
        glossZh: '莲华',
        tier: 'B-formula-high',
        confidence: 0.98,
        rationaleZh: '唐译固定复辅音拆译「鉢頭摩/鉢納摩 = padma（莲华）」。',
      },
      {
        charLen: 2,
        iast: 'maṇi',
        glossZh: '摩尼宝珠',
        tier: 'B-formula-high',
        confidence: 0.99,
        rationaleZh: '佛教固定专词「摩抳/摩尼 = maṇi」。',
      },
    ],
  },
  // 5. Padme standalone (鉢頭迷 / 鉢訥銘 / 波頭迷)
  {
    id: 'padme-standalone',
    patternsZh: ['鉢頭迷', '鉢訥銘', '鉢納迷', '鉢納銘', '波頭迷', '鉢頭銘'],
    formulaNameZh: '莲华呼格/位格（padme）',
    tokens: [
      {
        charLen: 3,
        iast: 'padme',
        glossZh: '莲华中（位格/呼格）',
        tier: 'B-formula-high',
        confidence: 0.96,
        rationaleZh: '唐代复辅音拆译「鉢頭迷 = padme（padma 之呼格/位格）」。',
        alternatives: [
          {
            iast: 'padmi',
            labelZh: '异读 padmi',
            rationaleZh: '「迷」偶可对应 -mi。',
            score: 0.6,
            sourceLayer: 3,
          },
        ],
      },
    ],
  },
  // 6. Padma standalone (鉢頭摩 / 鉢納摩 / 波頭摩)
  {
    id: 'padma-standalone',
    patternsZh: ['鉢頭摩', '鉢納摩', '鉢訥摩', '波頭摩', '鉢特摩'],
    formulaNameZh: '莲华（padma）',
    tokens: [
      {
        charLen: 3,
        iast: 'padma',
        glossZh: '莲华',
        tier: 'B-formula-high',
        confidence: 0.98,
        rationaleZh: '唐译固定专词「鉢頭摩/鉢納摩 = padma」。',
      },
    ],
  },
  // 7. Cintāmaṇi (振多摩尼 / 真多摩尼 / 震多摩抳)
  {
    id: 'cintamani',
    patternsZh: ['振多摩尼', '振多摩抳', '真多摩尼', '真多摩抳', '震多摩尼', '震多摩抳'],
    formulaNameZh: '如意宝珠（cintāmaṇi）',
    tokens: [
      {
        charLen: 4,
        iast: 'cintāmaṇi',
        glossZh: '如意宝珠',
        tier: 'B-formula-high',
        confidence: 0.98,
        rationaleZh: '如意轮系核心专词「振多/真多摩尼 = cintāmaṇi（如意宝珠）」。',
      },
    ],
  },
  // 8. Namo ratnatrayāya (multiple Tang/Six-Dynasties spellings including T19n0961 block 1!)
  {
    id: 'namo-ratnatrayaya',
    patternsZh: [
      '娜謨曷羅怛那多羅夜耶',
      '南無喝囉怛那哆囉夜耶',
      '南無喝囉怛那哆囉夜也',
      '曩謨囉怛曩怛囉夜耶',
      '曩莫囉怛曩怛囉夜耶',
      '那謨囉怛曩怛囉夜耶',
      '南謨喝羅怛那哆羅夜耶',
    ],
    formulaNameZh: '归命三宝（namo ratnatrayāya）',
    tokens: [
      {
        charLen: 2,
        iast: 'namo',
        glossZh: '归命敬礼',
        tier: 'B-formula-high',
        confidence: 0.99,
        rationaleZh: '梵咒起首标准归敬词 namo（namaḥ 遇浊音 r- 连声作 namo）。',
      },
      {
        charLen: 8,
        iast: 'ratnatrayāya',
        glossZh: '向三宝（与格）',
        tier: 'B-formula-high',
        confidence: 0.98,
        rationaleZh: '经典归敬三宝句式 ratna-trayāya（三宝与格），唐译常以「曷羅/喝囉」表弹舌 r-。',
      },
    ],
  },
  // 9. Nama āryāvalokiteśvarāya (including T19n0961 block 1 spelling!)
  {
    id: 'nama-aryavalokitesvaraya',
    patternsZh: [
      '南無阿利耶波盧吉帝濕波囉耶',
      '南無阿唎耶婆盧羯帝爍鉢囉耶',
      '南無阿唎耶嚩盧枳帝爍鉢囉耶',
      '曩莫阿哩也嚩路枳帝濕嚩囉耶',
      '曩謨阿哩耶嚩路枳帝濕嚩囉耶',
    ],
    formulaNameZh: '归命圣观自在（nama āryāvalokiteśvarāya）',
    tokens: [
      {
        charLen: 2,
        iast: 'nama',
        glossZh: '归命敬礼',
        tier: 'B-formula-high',
        confidence: 0.99,
        rationaleZh: 'namaḥ 遇元音 ā- 脱落止声作 nama。',
      },
      {
        charLen: 11,
        iast: 'āryāvalokiteśvarāya',
        glossZh: '向圣观自在菩萨（与格）',
        tier: 'B-formula-high',
        confidence: 0.99,
        rationaleZh: '观自在菩萨完整梵名与格 ārya-avalokiteśvarāya，经证极度一致。',
      },
    ],
  },
  // 10. Bodhisattvāya / Mahāsattvāya / Mahākāruṇikāya
  {
    id: 'bodhisattvaya',
    patternsZh: ['菩提薩跢波耶', '菩提薩埵婆耶', '菩提薩埵耶', '冒地薩怛嚩耶'],
    formulaNameZh: '向菩萨（bodhisattvāya）',
    tokens: [
      {
        charLen: 6,
        iast: 'bodhisattvāya',
        glossZh: '向菩提萨埵（与格）',
        tier: 'B-formula-high',
        confidence: 0.99,
        rationaleZh: '标准菩萨梵名与格 bodhisattvāya。',
      },
    ],
  },
  {
    id: 'mahasattvaya',
    patternsZh: ['摩訶薩跢波耶', '摩訶薩埵婆耶', '摩賀薩怛嚩耶', '摩訶薩埵耶'],
    formulaNameZh: '向摩诃萨（mahāsattvāya）',
    tokens: [
      {
        charLen: 6,
        iast: 'mahāsattvāya',
        glossZh: '向大勇猛有情（与格）',
        tier: 'B-formula-high',
        confidence: 0.99,
        rationaleZh: '标准摩诃萨梵名与格 mahāsattvāya。',
      },
    ],
  },
  {
    id: 'mahakarunikaya',
    patternsZh: ['摩訶迦盧尼迦耶', '摩訶迦盧尼迦也', '摩賀迦嚕尼迦耶', '摩訶迦嚕尼迦耶'],
    formulaNameZh: '向大悲者（mahākāruṇikāya）',
    tokens: [
      {
        charLen: 7,
        iast: 'mahākāruṇikāya',
        glossZh: '向大悲者（与格）',
        tier: 'B-formula-high',
        confidence: 0.99,
        rationaleZh: '标准大悲观音赞德句 mahākāruṇikāya。',
      },
    ],
  },
  // 11. Tadyathā (他爾耶他 / 怛姪他 / 怛你也他)
  {
    id: 'tadyatha',
    patternsZh: ['他爾耶他', '怛姪他', '怛你也他', '怛儞也他', '跢姪他', '多姪他'],
    formulaNameZh: '即说咒曰（tadyathā）',
    tokens: [
      {
        charLen: 3,
        iast: 'tadyathā',
        glossZh: '即说咒曰（咒心引辞）',
        tier: 'B-formula-high',
        confidence: 0.99,
        rationaleZh: '梵文陀罗尼引出根本咒心之固定连词 tadyathā。',
      },
    ],
  },
  // 12. Amogha (阿慕伽 / 阿謨伽 / 阿謨佉)
  {
    id: 'amogha',
    patternsZh: ['阿慕伽', '阿謨伽', '阿謨佉', '阿目伽'],
    formulaNameZh: '不空（amogha）',
    tokens: [
      {
        charLen: 3,
        iast: 'amogha',
        glossZh: '不空（无虚愿）',
        tier: 'B-formula-high',
        confidence: 0.98,
        rationaleZh: '不空羂索/不空成就系核心词 amogha。',
      },
    ],
  },
  // 13. Mahāmaṇi (摩訶摩抳 / 摩訶摩尼)
  {
    id: 'mahamani',
    patternsZh: ['摩訶摩抳', '摩訶摩尼', '摩賀摩抳', '摩賀摩尼'],
    formulaNameZh: '大摩尼宝（mahāmaṇi）',
    tokens: [
      {
        charLen: 4,
        iast: 'mahāmaṇi',
        glossZh: '大摩尼宝珠',
        tier: 'B-formula-high',
        confidence: 0.99,
        rationaleZh: 'mahā（大）+ maṇi（摩尼宝珠）复合词。',
      },
    ],
  },
  // 14. Samantabuddhānāṃ (南無三滿多沒馱喃 / 曩莫三滿多沒馱喃)
  {
    id: 'namah-samantabuddhanam',
    patternsZh: [
      '南無三滿多沒馱喃',
      '曩莫三滿多沒馱喃',
      '曩莫三滿多沒馱南',
      '曩莫三曼多沒馱喃',
    ],
    formulaNameZh: '归命普遍诸佛（namaḥ samantabuddhānāṃ）',
    tokens: [
      {
        charLen: 2,
        iast: 'namaḥ',
        glossZh: '归命敬礼',
        tier: 'B-formula-high',
        confidence: 0.99,
        rationaleZh: '《大日经》系归命普遍诸佛起首句 namaḥ。',
      },
      {
        charLen: 6,
        iast: 'samantabuddhānāṃ',
        glossZh: '普遍一切诸佛（属格复数）',
        tier: 'B-formula-high',
        confidence: 0.99,
        rationaleZh: '《大日经》标准归敬句 samanta-buddhānāṃ。',
      },
    ],
  },
  // 15. Common mantra seals & high-frequency 2–3 char nuclei
  {
    id: 'svaha',
    patternsZh: ['娑嚩賀', '娑婆訶', '娑嚩訶', '薩婆訶', '薩嚩賀', '莎嚩賀', '莎訶', '娑訶', '蘇婆訶'],
    formulaNameZh: '圆满成就印（svāhā）',
    tokens: [
      {
        charLen: 2,
        iast: 'svāhā',
        glossZh: '圆满吉祥成就',
        tier: 'B-formula-high',
        confidence: 0.99,
        rationaleZh: '陀罗尼结句最经典圆满印辞 svāhā。',
      },
    ],
  },
  {
    id: 'phat',
    patternsZh: ['泮吒', '發吒', '癹吒', '半吒'],
    formulaNameZh: '破障金刚音（phaṭ）',
    tokens: [
      {
        charLen: 2,
        iast: 'phaṭ',
        glossZh: '摧破一切魔障',
        tier: 'B-formula-high',
        confidence: 0.98,
        rationaleZh: '密教破障伏魔标准结句种子字 phaṭ。',
      },
    ],
  },
  {
    id: 'vajra',
    patternsZh: ['嚩日囉', '跋折囉', '伐折囉', '縛日囉'],
    formulaNameZh: '金刚（vajra）',
    tokens: [
      {
        charLen: 3,
        iast: 'vajra',
        glossZh: '金刚（坚利不坏智）',
        tier: 'B-formula-high',
        confidence: 0.99,
        rationaleZh: '密教核心词 vajra（金刚）。',
      },
    ],
  },
  {
    id: 'mani-standalone',
    patternsZh: ['摩尼', '摩抳', '末尼'],
    formulaNameZh: '摩尼宝（maṇi）',
    tokens: [
      {
        charLen: 2,
        iast: 'maṇi',
        glossZh: '摩尼宝珠',
        tier: 'B-formula-high',
        confidence: 0.98,
        rationaleZh: '佛教固定专词 maṇi（如意宝珠）。',
      },
    ],
  },
  {
    id: 'siddhi',
    patternsZh: ['悉地', '悉底', '悉馱'],
    formulaNameZh: '悉地成就（siddhi）',
    tokens: [
      {
        charLen: 2,
        iast: 'siddhi',
        glossZh: '悉地（妙成就）',
        tier: 'B-formula-high',
        confidence: 0.96,
        rationaleZh: '密教核心词 siddhi（成就）。',
      },
    ],
  },
  {
    id: 'amrita',
    patternsZh: ['阿蜜栗多', '阿蜜哩多', '阿蜜㗚多'],
    formulaNameZh: '甘露（amṛta）',
    tokens: [
      {
        charLen: 4,
        iast: 'amṛta',
        glossZh: '甘露（不死妙法）',
        tier: 'B-formula-high',
        confidence: 0.98,
        rationaleZh: '佛教固定专词 amṛta（甘露）。',
      },
    ],
  },
  {
    id: 'sarva',
    patternsZh: ['薩嚩', '薩婆', '薩哩嚩', '薩縛'],
    formulaNameZh: '一切（sarva）',
    tokens: [
      {
        charLen: 2,
        iast: 'sarva',
        glossZh: '一切、普周',
        tier: 'B-formula-high',
        confidence: 0.98,
        rationaleZh: '陀罗尼最高频形容词 sarva（一切）。',
      },
    ],
  },
  {
    id: 'maha',
    patternsZh: ['摩訶', '摩賀'],
    formulaNameZh: '大（mahā）',
    tokens: [
      {
        charLen: 2,
        iast: 'mahā',
        glossZh: '大、广大无上',
        tier: 'B-formula-high',
        confidence: 0.98,
        rationaleZh: '陀罗尼最高频前缀 mahā（大）。',
      },
    ],
  },
  {
    id: 'namo-standalone',
    patternsZh: ['南無', '曩莫', '曩謨', '那謨', '娜謨', '南謨'],
    formulaNameZh: '归命敬礼（namo / namaḥ）',
    tokens: [
      {
        charLen: 2,
        iast: 'namo',
        glossZh: '归命敬礼',
        tier: 'B-formula-high',
        confidence: 0.97,
        rationaleZh: '梵咒起首归敬词 namo / namaḥ。',
        alternatives: [
          {
            iast: 'namaḥ',
            labelZh: '原形 namaḥ',
            rationaleZh: '后接清辅音（如 s-/t-/p-）时保留止声作 namaḥ。',
            score: 0.85,
            sourceLayer: 4,
          },
        ],
      },
    ],
  },
  {
    id: 'dhatu',
    patternsZh: ['馱都', '陀都', '馱覩'],
    formulaNameZh: '界/舍利（dhātu）',
    tokens: [
      {
        charLen: 2,
        iast: 'dhātu',
        glossZh: '法界、佛舍利',
        tier: 'B-formula-high',
        confidence: 0.96,
        rationaleZh: '唐译固定专词「馱都 = dhātu（法界/舍利）」。',
      },
    ],
  },
  {
    id: 'om-standalone',
    patternsZh: ['唵', '嗡'],
    formulaNameZh: '圣音（oṃ）',
    tokens: [
      {
        charLen: 1,
        iast: 'oṃ',
        glossZh: '归命三身圣音',
        tier: 'B-formula-high',
        confidence: 0.99,
        rationaleZh: '梵咒起首最标准圣音 oṃ。',
      },
    ],
  },
  {
    id: 'hum-standalone',
    patternsZh: ['吽', '𤙖'],
    formulaNameZh: '圆满金刚种子（hūṃ）',
    tokens: [
      {
        charLen: 1,
        iast: 'hūṃ',
        glossZh: '圆满成就金刚种子',
        tier: 'B-formula-high',
        confidence: 0.98,
        rationaleZh: '唐密标准金刚部/圆满结句种子字 hūṃ。',
        alternatives: [
          {
            iast: 'huṃ',
            labelZh: '短音 huṃ',
            rationaleZh: '部分快速持诵或古刻悉昙中作短音 huṃ。',
            score: 0.65,
            sourceLayer: 3,
          },
        ],
      },
    ],
  },
];

interface CompiledFormulaEntry {
  foldedPattern: string;
  charLen: number;
  formula: LiturgicalFormulaPattern;
}

let cachedFormulaEntries: CompiledFormulaEntry[] | null = null;

function getCompiledFormulas(): CompiledFormulaEntry[] {
  if (cachedFormulaEntries) return cachedFormulaEntries;
  const out: CompiledFormulaEntry[] = [];
  const seen = new Set<string>();
  for (const f of LITURGICAL_FORMULA_BANK) {
    for (const pat of f.patternsZh) {
      const foldedPattern = foldCjkVariant(pat);
      if (seen.has(foldedPattern)) continue;
      seen.add(foldedPattern);
      out.push({
        foldedPattern,
        charLen: Array.from(foldedPattern).length,
        formula: f,
      });
    }
  }
  out.sort((a, b) => b.charLen - a.charLen);
  cachedFormulaEntries = out;
  return out;
}

/* ============================================================================
 * 2. Layer 3: Translator Era Detection & Inline Tang Phonetic Note Parser
 * ========================================================================== */

export function detectTranslatorEra(translatorZh?: string): {
  era: TranslatorEra;
  labelZh: string;
} {
  const t = foldCjkVariant(translatorZh || '');
  if (!t) {
    return { era: 'general', labelZh: '通用汉译中古音系（唐宋折中）' };
  }
  if (/不空|善无畏|金刚智|玄奘|义净|实叉难陀|菩提流志|般刺蜜帝|伽梵达摩|地婆诃罗|阿地瞿多|唐/.test(t)) {
    return { era: 'tang-esoteric', labelZh: `盛唐密教秦音系（${translatorZh?.trim()}）` };
  }
  if (/法贤|施护|天息灾|法天|慈贤|宋|辽/.test(t)) {
    return { era: 'song-new-trans', labelZh: `宋辽新译规范音系（${translatorZh?.trim()}）` };
  }
  if (/鸠摩罗什|昙无谶|求那跋陀罗|支谦|竺法护|失译|梁|晋|秦|齐|魏|隋|陈/.test(t)) {
    return { era: 'six-dynasties', labelZh: `六朝隋唐早期古译音系（${translatorZh?.trim()}）` };
  }
  return { era: 'general', labelZh: `汉译中古音系（${translatorZh?.trim()}）` };
}

const TANG_NOTE_RE = /二合|三合|四合|引|半音|彈舌|弹舌|轉舌|转舌|重呼|輕呼|轻呼|去聲|上聲|入聲|長呼|短呼/;

/**
 * Parses a raw Classical Chinese mantra string into clean Han character units,
 * attaching any inline Tang phonetic instructions (e.g. `(二合)`, `（引）`) to their
 * target preceding unit while stripping clause numbers (`[一]`, `（二）`) and punctuation.
 */
export function parseChineseMantraUnits(zhText: string): ParsedZhUnit[] {
  const units: ParsedZhUnit[] = [];
  const raw = String(zhText || '').trim();
  if (!raw) return units;

  // Tokenize inline parenthetical/bracketed annotations vs Han characters
  const tokenRe = /[（(]([^）)]*)[）)]|\[([^\]]*)\]|([\u3400-\u9FFF\u{20000}-\u{2FA1F}])/gu;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(raw)) !== null) {
    const noteText = (m[1] ?? m[2] ?? '').trim();
    const hanChar = m[3];
    if (noteText) {
      if (TANG_NOTE_RE.test(noteText) && units.length > 0) {
        const last = units[units.length - 1];
        const matchedTags = noteText.match(
          /四合|三合|二合|引|半音|彈舌|弹舌|轉舌|转舌|重呼|長呼|短呼/g
        );
        if (matchedTags) {
          for (const tag of matchedTags) {
            if (!last.notes.includes(tag)) last.notes.push(tag);
          }
        }
      }
      continue;
    }
    if (hanChar) {
      units.push({
        raw: hanChar,
        folded: foldCjkVariant(hanChar),
        notes: [],
      });
    }
  }
  return units;
}

function lengthenSyllableVowel(syl: string): string {
  return syl
    .replace(/a(ṃ|ḥ|n|m)?$/, 'ā$1')
    .replace(/i(ṃ|ḥ|n|m)?$/, 'ī$1')
    .replace(/u(ṃ|ḥ|n|m)?$/, 'ū$1');
}

function stripTrailingShortA(syl: string): string {
  if (/[^aeiouāīūṛṝḷḹ]a$/.test(syl)) return syl.slice(0, -1);
  return syl;
}

function fuseTwoSyllables(s1: string, s2: string): string {
  const stem1 = stripTrailingShortA(s1.replace(/[ṃḥ]$/, ''));
  return `${stem1}${s2}`;
}

/* ============================================================================
 * 3. Layer 5: Surrounding Sutra Prose Semantic Constraint Engine
 * ========================================================================== */

interface ContextCueRule {
  labelZh: string;
  zhRegex: RegExp;
  boostedSanskritTerms: string[];
}

const CONTEXT_SEMANTIC_RULES: ContextCueRule[] = [
  {
    labelZh: '五轮 / 五大法界种子语境',
    zhRegex: /五輪|五轮|五大|法界平等|金剛三昧|金刚三昧|現身成佛|现身成佛|成佛真言/,
    boostedSanskritTerms: ['a', 'vaṃ', 'raṃ', 'haṃ', 'khaṃ'],
  },
  {
    labelZh: '如意摩尼宝珠语境',
    zhRegex: /如意寶珠|如意宝珠|摩尼寶|摩尼宝|寶珠|宝珠|金輪|金轮/,
    boostedSanskritTerms: ['maṇi', 'cintāmaṇi', 'ratna'],
  },
  {
    labelZh: '莲华部语境',
    zhRegex: /蓮華|莲华|蓮花|莲花|千葉|千叶/,
    boostedSanskritTerms: ['padme', 'padma'],
  },
  {
    labelZh: '观自在 / 大悲语境',
    zhRegex: /觀自在|观自在|觀世音|观世音|大悲|千手/,
    boostedSanskritTerms: ['avalokiteśvara', 'avalokiteśvarāya', 'mahākāruṇikāya', 'āryāvalokiteśvarāya'],
  },
  {
    labelZh: '金刚部 / 摧魔护身语境',
    zhRegex: /金剛|金刚|摧碎|破魔|結界|结界|護身|护身/,
    boostedSanskritTerms: ['vajra', 'vajrasattva', 'rakṣa', 'phaṭ', 'hūṃ'],
  },
  {
    labelZh: '悉地 / 成就语境',
    zhRegex: /悉地|成就|圓滿|圆满/,
    boostedSanskritTerms: ['siddhi', 'svāhā', 'siddhe'],
  },
  {
    labelZh: '不空 / 甘露语境',
    zhRegex: /不空|甘露|灌頂|灌顶/,
    boostedSanskritTerms: ['amogha', 'amṛta', 'abhiṣiñca'],
  },
  {
    labelZh: '佛顶 / 尊胜语境',
    zhRegex: /佛頂|佛顶|白傘蓋|白伞盖|尊勝|尊胜/,
    boostedSanskritTerms: ['uṣṇīṣa', 'sitātapatrā', 'vijaya'],
  },
];

export function extractSutraContextSemanticCues(
  mantraTitle?: string,
  surroundingProseZh?: string
): ContextSemanticCue[] {
  const combined = `${mantraTitle || ''} ${surroundingProseZh || ''}`.trim();
  if (!combined) return [];
  const cues: ContextSemanticCue[] = [];
  for (const rule of CONTEXT_SEMANTIC_RULES) {
    const m = combined.match(rule.zhRegex);
    if (m) {
      const idx = m.index ?? 0;
      const start = Math.max(0, idx - 10);
      const end = Math.min(combined.length, idx + m[0].length + 14);
      const snippet = combined.slice(start, end).replace(/\s+/g, ' ').trim();
      cues.push({
        cueLabelZh: rule.labelZh,
        evidenceSnippetZh: `…${snippet}…`,
        boostedSanskritTerms: rule.boostedSanskritTerms,
      });
    }
  }
  return cues;
}

/* ============================================================================
 * 4. Layer 1: Cross-Canon Parallel Witness Mining
 * ========================================================================== */

function charBigrams(s: string): Set<string> {
  const chars = Array.from(s);
  const out = new Set<string>();
  for (let i = 0; i < chars.length - 1; i++) {
    out.add(chars[i] + chars[i + 1]);
  }
  return out;
}

function diceSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const g of a) if (b.has(g)) inter++;
  return (2 * inter) / (a.size + b.size);
}

export function findCrossCanonParallelWitnesses(
  zhText: string,
  sutraId?: string,
  corpusEntries?: readonly DharaniEntry[]
): ParallelWitnessHit[] {
  if (!corpusEntries || corpusEntries.length === 0) return [];
  const cleanTarget = foldCjkVariant(
    zhText.replace(/[（(][^）)]*[）)]|\[[^\]]*\]|[^\u3400-\u9FFF]/g, '')
  );
  if (Array.from(cleanTarget).length < 4) return [];

  const targetBigrams = charBigrams(cleanTarget);
  const normSutraId = (sutraId || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const hits: ParallelWitnessHit[] = [];

  for (const entry of corpusEntries) {
    if (!entry.verses || entry.verses.length === 0) continue;
    // Skip pure Chinese canon entries without Sanskrit/Siddhaṃ
    if (entry.id.startsWith('canon-scripture-')) continue;
    const hasRealSanskrit = entry.verses.some(
      (v) =>
        Boolean(v.iast && v.iast.trim()) &&
        (v.fieldSources?.iast === 'db-original' ||
          v.fieldSources?.siddham === 'db-original' ||
          v.fieldSources?.siddham === 'mixed')
    );
    if (!hasRealSanskrit) continue;

    // Check Taishō ID match or verse Chinese overlap
    const entryTaisho = (entry.taishoNo || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const sameTaisho = Boolean(normSutraId && entryTaisho && entryTaisho.includes(normSutraId));

    let bestSim = 0;
    let bestIast = '';
    let bestZh = '';
    for (let i = 0; i < Math.min(entry.verses.length, 40); i++) {
      const v = entry.verses[i];
      if (!v?.iast) continue;
      const vZh = foldCjkVariant(
        (v.classicalTranslitZh || '').replace(/[（(][^）)]*[）)]|\[[^\]]*\]|[^\u3400-\u9FFF]/g, '')
      );
      if (Array.from(vZh).length < 4) continue;
      let sim = 0;
      if (vZh.includes(cleanTarget) || cleanTarget.includes(vZh)) {
        const ratio =
          Math.min(cleanTarget.length, vZh.length) / Math.max(cleanTarget.length, vZh.length);
        sim = 0.72 + ratio * 0.28;
      } else {
        sim = diceSimilarity(targetBigrams, charBigrams(vZh));
      }
      if (sim > bestSim) {
        bestSim = sim;
        bestIast = v.iast.trim();
        bestZh = (v.classicalTranslitZh || '').trim();
      }
    }

    if (bestSim >= 0.62 || (sameTaisho && bestSim >= 0.4)) {
      const dbId = entry.provenance?.databaseId || '';
      const witnessType: ParallelWitnessHit['witnessType'] = dbId.includes('fangshan')
        ? 'fangshan-siddham'
        : dbId.includes('taisho')
          ? 'taisho-siddham'
          : dbId.includes('rkts') || dbId.includes('84000') || dbId.includes('bdrc')
            ? 'tibetan-parallel'
            : 'sanskrit-parallel';

      hits.push({
        entryId: entry.id,
        titleZh: entry.titleZh,
        databaseBadgeZh: entry.provenance?.databaseBadgeZh || '权威佛典库',
        taishoNo: entry.taishoNo,
        matchedIast: bestIast,
        matchedZh: bestZh,
        similarity: Math.min(1, bestSim),
        witnessType,
      });
    }
  }

  return hits.sort((a, b) => b.similarity - a.similarity).slice(0, 4);
}

/* ============================================================================
 * 5. Layer 4: Sanskrit Lexicon + Phonotactic Lattice Beam-Search Decoder
 * ========================================================================== */

const ILLEGAL_ONSET_RE =
  /^(?:dm|ṣṇ|ṣṭh|ṇḍ|nd|rv|hy|tk|tp|pt|kt|gn|ghn|rth|rdh|rn|rṇ|rm|rk|rg|rt|rd|rb|rp|ṃ|ḥ)/;

interface LatticeEdge {
  start: number;
  end: number;
  zhSource: string;
  inlineNotes: string[];
  iast: string;
  score: number;
  glossZh?: string;
  tier: ReconstructionConfidenceTier;
  confidence: number;
  primaryLayer: 2 | 3 | 4 | 5;
  rationaleZh: string;
  alternatives: ReconstructionAlternative[];
}

function scoreCandidateWordWithLexicon(
  candIast: string,
  boostedTerms: Set<string>
): { bonus: number; glossZh?: string; matchedLexicon: boolean } {
  const clean = candIast.trim().toLowerCase();
  if (!clean) return { bonus: -5, matchedLexicon: false };

  let bonus = 0;
  if (ILLEGAL_ONSET_RE.test(clean)) {
    bonus -= 2.5;
  }

  const analysis = analyzeSanskritWord(clean);
  let matchedLexicon = false;
  let glossZh: string | undefined;

  if (analysis.sourceLayer === 'lexicon') {
    bonus += 4.2;
    matchedLexicon = true;
    glossZh = analysis.meaningZh;
  } else if (analysis.sourceLayer === 'inflected') {
    bonus += 3.5;
    matchedLexicon = true;
    glossZh = analysis.meaningZh;
  } else if (analysis.sourceLayer === 'compound') {
    bonus += 2.7;
    matchedLexicon = true;
    glossZh = analysis.meaningZh;
  } else if (analysis.sourceLayer === 'bija_aksara') {
    bonus += 0.4;
    glossZh = analysis.meaningZh;
  }

  if (boostedTerms.has(clean)) {
    bonus += 2.4;
  }

  return { bonus, glossZh, matchedLexicon };
}

function getCharCandidates(
  unit: ParsedZhUnit,
  era: TranslatorEra,
  maps: FoldedMaps
): Array<{ iast: string; weight: number }> {
  const rawCands = maps.charMap.get(unit.raw) || maps.charMap.get(unit.folded);
  if (!rawCands || rawCands.length === 0) return [];

  const hasYin = unit.notes.includes('引') || unit.notes.includes('長呼');
  const hasHalf = unit.notes.includes('半音');

  return rawCands.map(([syl, w]) => {
    let out = syl;
    if (hasYin) out = lengthenSyllableVowel(out);
    if (hasHalf) out = stripTrailingShortA(out);

    let adjWeight = w / 100;
    // Era-specific subtle historical phonology priors
    if (era === 'six-dynasties') {
      if (unit.raw === '婆' && out === 'va') adjWeight += 0.14;
      if (unit.raw === '波' && out === 'va') adjWeight += 0.08;
    } else if (era === 'tang-esoteric') {
      if (unit.raw === '鑁' && out === 'vaṃ') adjWeight += 0.15;
      if (unit.raw === '覽' && out === 'raṃ') adjWeight += 0.06;
    }
    return { iast: out, weight: Math.min(1, adjWeight) };
  });
}

function buildTokenFromSpec(
  id: string,
  zhSource: string,
  inlineNotes: string[],
  spec: {
    iast: string;
    glossZh?: string;
    tier: ReconstructionConfidenceTier;
    confidence: number;
    primaryLayer: 1 | 2 | 3 | 4 | 5;
    rationaleZh: string;
    alternatives?: ReconstructionAlternative[];
  }
): ReconstructedToken {
  const iast = spec.iast.trim();
  const siddham = iast ? iastToSiddham(iast) : '';
  const devanagari = iast ? iastToDevanagari(iast) : '';
  const ipa = iast ? iastToIpa(iast) : '';
  const phon = iast ? generateVerseChinesePhonetics(iast, false) : null;
  const glossZh =
    spec.glossZh ||
    (() => {
      if (!iast) return undefined;
      const a = analyzeSanskritWord(iast);
      return a.sourceLayer === 'lexicon' ||
        a.sourceLayer === 'inflected' ||
        a.sourceLayer === 'compound'
        ? a.meaningZh
        : undefined;
    })();

  return {
    id,
    zhSource,
    inlineNotes,
    iast,
    siddham,
    devanagari,
    modernPhoneticZh: phon?.modernPhoneticZh || '',
    ipa,
    glossZh,
    tier: spec.tier,
    confidence: spec.confidence,
    primaryLayer: spec.primaryLayer,
    rationaleZh: spec.rationaleZh,
    alternatives: spec.alternatives ? [...spec.alternatives] : [],
  };
}

/**
 * Decodes an unmatched contiguous slice of Classical Chinese mantra units using
 * Layer 3 (multi-candidate empirical phonology + inline notes) + Layer 4 (Sanskrit
 * lexicon & phonotactic Viterbi/Beam lattice decoder).
 */
function decodeSpanWithLattice(
  units: ParsedZhUnit[],
  era: TranslatorEra,
  boostedTerms: Set<string>,
  maps: FoldedMaps,
  idPrefix: string
): ReconstructedToken[] {
  const n = units.length;
  if (n === 0) return [];

  const edgesByStart: LatticeEdge[][] = Array.from({ length: n }, () => []);

  for (let i = 0; i < n; i++) {
    // A. Multi-char curated phrase edges (up to 16 chars) from HAN_DHARANI_PHRASES
    const maxPhraseSpan = Math.min(16, n - i);
    if (maxPhraseSpan >= 2) {
      const sliceFolded = units
        .slice(i, i + maxPhraseSpan)
        .map((u) => u.folded)
        .join('');
      for (const p of maps.phraseList) {
        if (p.len <= maxPhraseSpan && sliceFolded.startsWith(p.foldedZh)) {
          const zhSrc = units
            .slice(i, i + p.len)
            .map((u) => u.raw)
            .join('');
          const notes = units.slice(i, i + p.len).flatMap((u) => u.notes);
          edgesByStart[i].push({
            start: i,
            end: i + p.len,
            zhSource: zhSrc,
            inlineNotes: notes,
            iast: p.iast,
            score: 5.5 + p.len * 1.4,
            tier: 'B-formula-high',
            confidence: 0.94,
            primaryLayer: 2,
            rationaleZh: `命中唐宋陀罗尼高频词组库（${p.rawZh} → ${p.iast}）。`,
            alternatives: [],
          });
          break; // longest phrase match at position i
        }
      }
    }

    // B. Explicit inline 四合 / 三合 / 二合 conjunct edges (highest phonological authority!)
    if (i + 4 <= n && units[i + 3].notes.includes('四合')) {
      const key = units
        .slice(i, i + 4)
        .map((u) => u.folded)
        .join('');
      const mapped = maps.siheMap.get(key);
      if (mapped) {
        edgesByStart[i].push({
          start: i,
          end: i + 4,
          zhSource: units
            .slice(i, i + 4)
            .map((u) => u.raw)
            .join(''),
          inlineNotes: ['四合'],
          iast: mapped,
          score: 14.0,
          tier: 'B-phonology-high',
          confidence: 0.96,
          primaryLayer: 3,
          rationaleZh: `依据原文唐代「四合」音注精准合并复辅音 → ${mapped}。`,
          alternatives: [],
        });
      }
    }

    if (i + 3 <= n && units[i + 2].notes.includes('三合')) {
      const key = units
        .slice(i, i + 3)
        .map((u) => u.folded)
        .join('');
      const mapped = maps.sanheMap.get(key);
      if (mapped) {
        edgesByStart[i].push({
          start: i,
          end: i + 3,
          zhSource: units
            .slice(i, i + 3)
            .map((u) => u.raw)
            .join(''),
          inlineNotes: ['三合'],
          iast: mapped,
          score: 12.5,
          tier: 'B-phonology-high',
          confidence: 0.95,
          primaryLayer: 3,
          rationaleZh: `依据原文唐代「三合」音注精准合并复辅音 → ${mapped}。`,
          alternatives: [],
        });
      }
    }

    if (i + 2 <= n) {
      const key2 = units[i].folded + units[i + 1].folded;
      const explicitErhe = units[i + 1].notes.includes('二合');
      const mappedErhe = maps.erheMap.get(key2);
      if (explicitErhe) {
        const c1 = getCharCandidates(units[i], era, maps)[0]?.iast;
        const c2 = getCharCandidates(units[i + 1], era, maps)[0]?.iast;
        const fused = mappedErhe || (c1 && c2 ? fuseTwoSyllables(c1, c2) : '');
        if (fused) {
          edgesByStart[i].push({
            start: i,
            end: i + 2,
            zhSource: units[i].raw + units[i + 1].raw,
            inlineNotes: ['二合'],
            iast: fused,
            score: 10.5,
            tier: 'B-phonology-high',
            confidence: 0.94,
            primaryLayer: 3,
            rationaleZh: `依据原文唐代「二合」音注合并复辅音 → ${fused}。`,
            alternatives: [],
          });
        }
      } else if (mappedErhe) {
        // Implicit 二合 candidate (for bare Chinese mantras that omit the inline 二合 note)
        const lex = scoreCandidateWordWithLexicon(mappedErhe, boostedTerms);
        edgesByStart[i].push({
          start: i,
          end: i + 2,
          zhSource: units[i].raw + units[i + 1].raw,
          inlineNotes: [],
          iast: mappedErhe,
          score: 2.2 + lex.bonus * 0.6,
          glossZh: lex.glossZh,
          tier: lex.matchedLexicon ? 'B-phonology-high' : 'C-ambiguous-variant',
          confidence: lex.matchedLexicon ? 0.88 : 0.75,
          primaryLayer: 4,
          rationaleZh: `隐含唐译「二合」复辅音推导（${units[i].raw}${units[i + 1].raw} → ${mappedErhe}）。`,
          alternatives: [],
        });
      }
    }

    // C. Multi-syllable Sanskrit word lattice hypothesis (2–5 chars) scored by Sanskrit Lexicon!
    for (let spanLen = 2; spanLen <= Math.min(5, n - i); spanLen++) {
      const subUnits = units.slice(i, i + spanLen);
      const perUnitCands = subUnits.map((u) => getCharCandidates(u, era, maps).slice(0, 2));
      if (perUnitCands.some((c) => c.length === 0)) continue;

      // Generate top combinations (bounded at <= 8 combos for instant < 2ms speed)
      let combos: Array<{ iast: string; prior: number }> = [{ iast: '', prior: 0 }];
      for (const cList of perUnitCands) {
        const nextCombos: Array<{ iast: string; prior: number }> = [];
        for (const prev of combos) {
          for (const c of cList) {
            nextCombos.push({
              iast: prev.iast + c.iast,
              prior: prev.prior + c.weight,
            });
          }
        }
        nextCombos.sort((a, b) => b.prior - a.prior);
        combos = nextCombos.slice(0, 8);
      }

      // Also test implicit cluster fusion at internal boundaries (e.g., pa + du + me -> padme)
      if (spanLen === 3 && perUnitCands[0][0] && perUnitCands[1][0] && perUnitCands[2][0]) {
        const c0 = perUnitCands[0][0].iast;
        const c1 = perUnitCands[1][0].iast;
        const c2 = perUnitCands[2][0].iast;
        if (/[aeiou]$/.test(c1) && c1.length <= 3) {
          const fusedMid = c0 + c1.replace(/[aeiouāīū]$/, '') + c2;
          combos.push({ iast: fusedMid, prior: 1.8 });
        }
      }

      let bestWord: {
        iast: string;
        score: number;
        glossZh?: string;
        matchedLexicon: boolean;
      } | null = null;
      const runnerUps: ReconstructionAlternative[] = [];

      for (const cb of combos) {
        const lex = scoreCandidateWordWithLexicon(cb.iast, boostedTerms);
        if (!lex.matchedLexicon) continue;
        const totalScore = lex.bonus + cb.prior * 0.9 + spanLen * 0.45;
        if (!bestWord || totalScore > bestWord.score) {
          if (bestWord && bestWord.iast !== cb.iast) {
            runnerUps.push({
              iast: bestWord.iast,
              labelZh: `词典候选 ${bestWord.iast}`,
              rationaleZh: `梵语词典格图次优词形候选。`,
              score: Math.min(0.85, Math.max(0.45, bestWord.score / 10)),
              sourceLayer: 4,
            });
          }
          bestWord = {
            iast: cb.iast,
            score: totalScore,
            glossZh: lex.glossZh,
            matchedLexicon: true,
          };
        } else if (cb.iast !== bestWord.iast && runnerUps.length < 2) {
          runnerUps.push({
            iast: cb.iast,
            labelZh: `词典候选 ${cb.iast}`,
            rationaleZh: `梵语词典格图备选词形。`,
            score: Math.min(0.82, Math.max(0.42, totalScore / 10)),
            sourceLayer: 4,
          });
        }
      }

      if (bestWord) {
        edgesByStart[i].push({
          start: i,
          end: i + spanLen,
          zhSource: subUnits.map((u) => u.raw).join(''),
          inlineNotes: subUnits.flatMap((u) => u.notes),
          iast: bestWord.iast,
          score: bestWord.score,
          glossZh: bestWord.glossZh,
          tier: 'B-phonology-high',
          confidence: Math.min(0.95, 0.8 + spanLen * 0.03),
          primaryLayer: 4,
          rationaleZh: `第 4 层梵语词典（18,000+ 词根）与音位格图联合锁定合法梵词「${bestWord.iast}」${bestWord.glossZh ? `（${bestWord.glossZh}）` : ''}。`,
          alternatives: runnerUps.slice(0, 2),
        });
      }
    }

    // D. Single-character fallback edge (empirical multi-candidate phonology from Layer 3)
    const charCands = getCharCandidates(units[i], era, maps);
    if (charCands.length > 0) {
      const top = charCands[0];
      const second = charCands[1];
      const isAmbiguous = Boolean(second && top.weight - second.weight <= 0.25);
      const lex = scoreCandidateWordWithLexicon(top.iast, boostedTerms);
      const alts: ReconstructionAlternative[] = charCands.slice(1).map((c) => ({
        iast: c.iast,
        labelZh: `异读 ${c.iast}（中古音系权重 ${Math.round(c.weight * 100)}%）`,
        rationaleZh: `汉字「${units[i].raw}」在房山石经与唐宋译例中的次高频对音候选。`,
        score: c.weight,
        sourceLayer: 3,
      }));
      edgesByStart[i].push({
        start: i,
        end: i + 1,
        zhSource: units[i].raw,
        inlineNotes: units[i].notes,
        iast: top.iast,
        score: top.weight * 1.4 + lex.bonus * 0.3,
        glossZh: lex.glossZh,
        tier: isAmbiguous ? 'C-ambiguous-variant' : 'B-phonology-high',
        confidence: isAmbiguous
          ? Math.max(0.62, Math.min(0.79, top.weight + 0.15))
          : Math.max(0.76, Math.min(0.91, top.weight + 0.1)),
        primaryLayer: 3,
        rationaleZh: isAmbiguous
          ? `单字「${units[i].raw}」在中古音系存在相近候选（${top.iast} / ${second.iast}），已按房山石经与唐宋统计先验首选 ${top.iast}，可点选切换异读。`
          : `依据房山石经与《悉昙字记》统计音系，单字「${units[i].raw}」对应 ${top.iast}${units[i].notes.length ? `（含音注：${units[i].notes.join('·')}）` : ''}。`,
        alternatives: alts,
      });
    } else {
      // Unmapped character — preserve honestly without fabricating bogus syllables
      edgesByStart[i].push({
        start: i,
        end: i + 1,
        zhSource: units[i].raw,
        inlineNotes: units[i].notes,
        iast: '',
        score: -1,
        tier: 'C-ambiguous-variant',
        confidence: 0.25,
        primaryLayer: 3,
        rationaleZh: `生僻/非音译汉字「${units[i].raw}」未见于悉昙对音表，已留空不强行编造。`,
        alternatives: [],
      });
    }
  }

  // Dynamic Programming (Viterbi) to pick the globally highest-scoring edge path from 0 -> n
  const dp = new Float64Array(n + 1).fill(-Infinity);
  const backEdge: Array<LatticeEdge | null> = new Array(n + 1).fill(null);
  dp[0] = 0;

  for (let i = 0; i < n; i++) {
    if (dp[i] === -Infinity) continue;
    for (const edge of edgesByStart[i]) {
      const nextScore = dp[i] + edge.score;
      if (nextScore > dp[edge.end]) {
        dp[edge.end] = nextScore;
        backEdge[edge.end] = edge;
      }
    }
  }

  const chosenEdges: LatticeEdge[] = [];
  let cursor = n;
  while (cursor > 0 && backEdge[cursor]) {
    const e = backEdge[cursor]!;
    chosenEdges.push(e);
    cursor = e.start;
  }
  chosenEdges.reverse();

  return chosenEdges
    .filter((e) => e.iast.length > 0 || e.zhSource.length > 0)
    .map((e, idx) =>
      buildTokenFromSpec(`${idPrefix}-t${idx}`, e.zhSource, e.inlineNotes, {
        iast: e.iast,
        glossZh: e.glossZh,
        tier: e.tier,
        confidence: e.confidence,
        primaryLayer: e.primaryLayer,
        rationaleZh: e.rationaleZh,
        alternatives: e.alternatives,
      })
    );
}

/* ============================================================================
 * 6. Main Entry Point: 6-Layer Reconstruction Pipeline
 * ========================================================================== */

export function reconstructHanMantra(
  input: HanMantraReconstructionInput
): HanMantraReconstructionResult {
  const maps = getFoldedMaps();
  const formulas = getCompiledFormulas();
  const units = parseChineseMantraUnits(input.zhText);
  const { era, labelZh: translatorEraLabelZh } = detectTranslatorEra(input.translatorZh);

  // Layer 1: Cross-Canon Parallel Witness Mining
  const parallelWitnesses = findCrossCanonParallelWitnesses(
    input.zhText,
    input.sutraId,
    input.corpusEntries
  );

  // Layer 5: Surrounding Sutra Prose Semantic Constraints
  const contextCues = extractSutraContextSemanticCues(input.mantraTitle, input.surroundingProseZh);
  const boostedTerms = new Set<string>();
  for (const cue of contextCues) {
    for (const term of cue.boostedSanskritTerms) boostedTerms.add(term.toLowerCase());
  }

  // Layer 2 (Formula Bank) + Layer 3/4 (Lattice Decoder for residual spans)
  const tokens: ReconstructedToken[] = [];
  const matchedFormulaNames: string[] = [];
  let i = 0;
  let spanCounter = 0;
  let residualStart = 0;

  const flushResidual = (endIdx: number) => {
    if (endIdx <= residualStart) return;
    const sub = units.slice(residualStart, endIdx);
    const decoded = decodeSpanWithLattice(sub, era, boostedTerms, maps, `s${spanCounter++}`);
    tokens.push(...decoded);
  };

  while (i < units.length) {
    // Try longest matching Layer 2 canonical liturgical formula at position i
    let matched: CompiledFormulaEntry | null = null;
    for (const entry of formulas) {
      if (i + entry.charLen > units.length) continue;
      let ok = true;
      for (let k = 0; k < entry.charLen; k++) {
        if (units[i + k].folded !== Array.from(entry.foldedPattern)[k]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        matched = entry;
        break;
      }
    }

    if (matched) {
      flushResidual(i);
      matchedFormulaNames.push(matched.formula.formulaNameZh);

      // Emit exact aligned sub-tokens for this formula
      let subCursor = i;
      const specTotal = matched.formula.tokens.reduce((acc, s) => acc + s.charLen, 0);
      matched.formula.tokens.forEach((spec, sIdx) => {
        const takeLen =
          sIdx === matched!.formula.tokens.length - 1
            ? i + matched!.charLen - subCursor
            : Math.min(
                spec.charLen,
                Math.max(1, Math.round((spec.charLen / Math.max(1, specTotal)) * matched!.charLen))
              );
        const subUnits = units.slice(subCursor, subCursor + takeLen);
        subCursor += takeLen;
        const zhSource = subUnits.map((u) => u.raw).join('');
        const inlineNotes = subUnits.flatMap((u) => u.notes);
        // Apply Layer 5 confidence boost if this formula token is corroborated by sutra context
        const contextBoosted = boostedTerms.has(spec.iast.toLowerCase());
        const finalConfidence = contextBoosted
          ? Math.min(0.99, spec.confidence + 0.03)
          : spec.confidence;
        const finalRationale = contextBoosted
          ? `${spec.rationaleZh}（并获本经前后经文语境印证）`
          : spec.rationaleZh;

        tokens.push(
          buildTokenFromSpec(`f${spanCounter}-${sIdx}`, zhSource, inlineNotes, {
            iast: spec.iast,
            glossZh: spec.glossZh,
            tier: spec.tier,
            confidence: finalConfidence,
            primaryLayer: 2,
            rationaleZh: finalRationale,
            alternatives: spec.alternatives,
          })
        );
      });
      spanCounter++;
      i += matched.charLen;
      residualStart = i;
    } else {
      i++;
    }
  }
  flushResidual(units.length);

  // Layer 6: Aggregate multi-script outputs & confidence statistics
  return finalizeReconstructionResult({
    inputZh: input.zhText,
    translatorEra: era,
    translatorEraLabelZh,
    tokens,
    parallelWitnesses,
    contextCues,
    matchedFormulaNames,
  });
}

function finalizeReconstructionResult(params: {
  inputZh: string;
  translatorEra: TranslatorEra;
  translatorEraLabelZh: string;
  tokens: ReconstructedToken[];
  parallelWitnesses: ParallelWitnessHit[];
  contextCues: ContextSemanticCue[];
  matchedFormulaNames: string[];
}): HanMantraReconstructionResult {
  const {
    inputZh,
    translatorEra,
    translatorEraLabelZh,
    tokens,
    parallelWitnesses,
    contextCues,
    matchedFormulaNames,
  } = params;

  const nonEmptyIastTokens = tokens.filter((t) => t.iast.trim().length > 0);
  const fullIast = nonEmptyIastTokens.map((t) => t.iast.trim()).join(' ').trim();
  const fullSiddham = fullIast ? iastToSiddham(fullIast) : '';
  const fullDevanagari = fullIast ? iastToDevanagari(fullIast) : '';
  const fullIpa = fullIast ? iastToIpa(fullIast) : '';
  const fullModernPhoneticZh = fullIast
    ? generateVerseChinesePhonetics(fullIast, false).modernPhoneticZh
    : '';

  const tierCounts = { A: 0, B: 0, C: 0 };
  let confSum = 0;
  for (const t of tokens) {
    confSum += t.confidence;
    if (t.tier === 'A-parallel-witness') tierCounts.A++;
    else if (t.tier === 'C-ambiguous-variant') tierCounts.C++;
    else tierCounts.B++;
  }
  const overallConfidence =
    tokens.length > 0 ? Math.round((confSum / tokens.length) * 100) / 100 : 0;

  const uniqueFormulas = [...new Set(matchedFormulaNames)];
  const inlineNotesCount = tokens.reduce((acc, t) => acc + t.inlineNotes.length, 0);
  const layer4Hits = tokens.filter((t) => t.primaryLayer === 4).length;

  const activeLayers: ActiveLayerSummary[] = [
    {
      layer: 1,
      nameZh: '跨藏平行证本检索',
      active: parallelWitnesses.length > 0,
      summaryZh:
        parallelWitnesses.length > 0
          ? `在权威库中发现 ${parallelWitnesses.length} 条高相似平行梵本/悉昙证本（最高相似度 ${Math.round(parallelWitnesses[0].similarity * 100)}%）`
          : '已检索全站权威梵文/悉昙/藏译库：未发现传世平行梵本，已切换至第 2–5 层历史音系联合还原',
    },
    {
      layer: 2,
      nameZh: '密教固定咒核与种子字库',
      active: uniqueFormulas.length > 0,
      summaryZh:
        uniqueFormulas.length > 0
          ? `命中 ${uniqueFormulas.length} 组密教标准构式：${uniqueFormulas.slice(0, 3).join('、')}`
          : '未命中固定咒核，转入第 3–4 层音系格图解码',
    },
    {
      layer: 3,
      nameZh: '译师时代音系与行间音注',
      active: true,
      summaryZh: `${translatorEraLabelZh} · 基于 ${HAN_PHONOLOGY_STATS.db1CleanSiddhamVotes.toLocaleString()} 组房山悉昙对刻 + ${HAN_PHONOLOGY_STATS.charCount.toLocaleString()} 字经验音系表${inlineNotesCount > 0 ? `（已解析 ${inlineNotesCount} 处原文二合/引音注）` : ''}`,
    },
    {
      layer: 4,
      nameZh: '梵语词典与音位格图解码',
      active: layer4Hits > 0 || nonEmptyIastTokens.length > 0,
      summaryZh:
        layer4Hits > 0
          ? `18,000+ 梵语词根动态规划格图锁定 ${layer4Hits} 处复辅音与词形边界`
          : '已完成帕尼尼音位合法性校验与词形复核',
    },
    {
      layer: 5,
      nameZh: '本经上下文语义约束',
      active: contextCues.length > 0,
      summaryZh:
        contextCues.length > 0
          ? `从前后经文提取 ${contextCues.length} 条语义线索（${contextCues.map((c) => c.cueLabelZh).join('、')}）`
          : '未提供前后经文语境，按纯咒文自身结构独立拟音',
    },
    {
      layer: 6,
      nameZh: '分级置信度与异读标注',
      active: true,
      summaryZh:
        tierCounts.C > 0
          ? `整体置信度 ${Math.round(overallConfidence * 100)}% · 其中 ${tierCounts.C} 处学术异读已标黄，支持点击逐字切换并实时试听`
          : `整体置信度 ${Math.round(overallConfidence * 100)}% · 全部音节高度一致，无明显异读分歧`,
    },
  ];

  const provenanceNoticeZh =
    parallelWitnesses.length > 0
      ? '本结果包含站内平行证本参照与学术拟音校勘，仅供研习试听参考；原典区严格保持古汉原文不作篡改。'
      : '本经无传世梵文写本：下方悉昙体、天城体、IAST 与 48kHz 梵音均为「六层历史音系学术拟音参考（derived-reference）」，绝非伪造原典；标黄处为学术异读，可点击自由切换。';

  return {
    inputZh,
    translatorEra,
    translatorEraLabelZh,
    fullIast,
    fullSiddham,
    fullDevanagari,
    fullModernPhoneticZh,
    fullIpa,
    tokens,
    overallConfidence,
    tierCounts,
    parallelWitnesses,
    contextCues,
    activeLayers,
    provenanceNoticeZh,
  };
}

/**
 * Interactive override helper: lets the user click any alternative reading on a token
 * (e.g. toggling `坎` between `haṃ` [五轮仪轨] and `khaṃ` [中古字面]) and immediately
 * recomputes full IAST, Siddhaṃ, Devanāgarī, Modern Phonetic, and IPA!
 */
export function applyReconstructionTokenOverride(
  result: HanMantraReconstructionResult,
  tokenId: string,
  newIast: string
): HanMantraReconstructionResult {
  const updatedTokens = result.tokens.map((tok) => {
    if (tok.id !== tokenId || tok.iast === newIast) return tok;
    const pickedAlt = tok.alternatives.find((a) => a.iast === newIast);
    const nextAlts: ReconstructionAlternative[] = [
      {
        iast: tok.iast,
        labelZh: `原首选 ${tok.iast}`,
        rationaleZh: tok.rationaleZh,
        score: tok.confidence,
        sourceLayer: tok.primaryLayer,
      },
      ...tok.alternatives.filter((a) => a.iast !== newIast),
    ];
    return buildTokenFromSpec(tok.id, tok.zhSource, tok.inlineNotes, {
      iast: newIast,
      glossZh: tok.glossZh,
      tier: tok.tier,
      confidence: pickedAlt ? Math.max(0.55, pickedAlt.score) : tok.confidence,
      primaryLayer: pickedAlt ? pickedAlt.sourceLayer : tok.primaryLayer,
      rationaleZh: pickedAlt
        ? `已手动切换至备选异读「${newIast}」：${pickedAlt.rationaleZh}`
        : tok.rationaleZh,
      alternatives: nextAlts,
    });
  });

  return finalizeReconstructionResult({
    inputZh: result.inputZh,
    translatorEra: result.translatorEra,
    translatorEraLabelZh: result.translatorEraLabelZh,
    tokens: updatedTokens,
    parallelWitnesses: result.parallelWitnesses,
    contextCues: result.contextCues,
    matchedFormulaNames: result.activeLayers[1]?.active ? [result.activeLayers[1].summaryZh] : [],
  });
}

/**
 * Heuristic detector: returns true when user input (e.g. pasted into 梵音编译台) is
 * predominantly Classical Chinese dhāraṇī transliteration rather than Sanskrit script/IAST.
 */
export function looksLikeChineseMantraInput(raw: string): boolean {
  const text = String(raw || '').trim();
  if (!text) return false;
  // Already contains Siddhaṃ or Devanāgarī or Tibetan -> not bare Chinese
  if (/[\u0900-\u097F\u0F00-\u0FFF\u{11580}-\u{115FF}]/u.test(text)) return false;
  const hanChars = text.match(/[\u3400-\u9FFF]/g) || [];
  const latinChars = text.match(/[a-zA-Zāīūṛṝḷḹṃḥṅñṭḍṇśṣ]/g) || [];
  return hanChars.length >= 3 && hanChars.length > latinChars.length * 2;
}
