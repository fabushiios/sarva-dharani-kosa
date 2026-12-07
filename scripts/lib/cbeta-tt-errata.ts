/**
 * CBETA XML `<cb:tt>` & `#SD-*` / `#CB*` Philological Errata & Phonological Guard
 *
 * Central single source of truth for:
 *  1. Verified CBETA XML / Fangshan stone-slab `<cb:tt>` errata (`CBETA_TT_CORRECTIONS`)
 *     with transparent Chinese editorial notes (`noteZh`) preserving stone-vs-emended provenance.
 *  2. Phonological sanity validator (`isPlausibleTtForChinese`) & clean voting filter
 *     (`isCleanSingleCharVoteCandidate`) to prevent variant overlays and corrupted glyphs from
 *     poisoning reconstruction or `cleanSingleCharTt`.
 *  3. Unified `#CB*` gaiji map (`CB_MANUAL_GAIJI_UNIFIED`) resolving conflicts between
 *     `repair-sanskrit-reconstructions.ts` and `repair-siddham-and-corpus.ts`.
 *  4. `cbeta_sanskrit.json` / `CBETA_GAIJI_MAP` registry patches (`GAIJI_REGISTRY_PATCHES`).
 */

export type CbetaTtErratumCategory =
  | 'vowel-mismatch'
  | 'consonant-mismatch'
  | 'variant-overlay'
  | 'sph-sth-swap'
  | 'swallowed-syllable'
  | 'partial-conjunct-dup'
  | 'phantom-anusvara'
  | 'missing-vowel-length'
  | 'doubled-syllable';

export interface CbetaTtErratum {
  /** CBETA `<p xml:id="...">` (e.g. `'pF28p0006a1401'`). */
  xmlId: string;
  /** Exact 0-based clause index in `db1_fangshan.json` for disambiguation. */
  clauseIndex: number;
  /** Normalized Chinese text inside `<cb:t xml:lang="zh-Hant">` (notes stripped). */
  zh: string;
  /** Original `#SD-*` reference(s) joined by `+` (e.g. `'#SD-B2E4'`, `'#SD-A5C1+#SD-E046'`). */
  siddhamRef: string;
  /** Erroneous IAST read from the stone / CBETA `#SD-*` glyph. */
  stoneIast: string;
  /** Philologically verified IAST correction. */
  correctedIast: string;
  /** Optional canonical replacement `#SD-*` ID when applicable. */
  correctedSiddhamRef?: string;
  /** Classification of the CBETA XML / stone-carving error. */
  category: CbetaTtErratumCategory;
  /** Concise Chinese editorial note surfacing stone reading vs emendation for UI provenance. */
  noteZh: string;
  /**
   * When true (e.g. variant overlay inside a `二合` group like `特<cb:tt>吻=u</cb:tt>二合`),
   * callers should treat the token as Chinese-driven rather than keeping broken stone fusion.
   */
  fallbackToChinese?: boolean;
}

/**
 * Verified CBETA XML `<cb:tt>` errata across `data/raw/cbeta/F28n1071.xml.gz`.
 * Every entry has been verified against CBETA XML `<charDecl>`, Chinese Tang-era transcription,
 * inline notes (`二合`/`三合`/`引`), and canonical Sanskrit parallels.
 */
export const CBETA_TT_CORRECTIONS: readonly CbetaTtErratum[] = [
  // === Flagship User-Reported Bugs (F28n1071_pF28p0006a1401 大佛頂大白傘蓋) ===
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 20,
    zh: '乞讖弭',
    siddhamRef: '#SD-B2E4',
    stoneIast: 'kṣma',
    correctedIast: 'kṣmī',
    correctedSiddhamRef: '#SD-B2E7',
    category: 'vowel-mismatch',
    noteZh: '石经原刻作 #SD-B2E4(kṣma)，漏刻长音 ī 符号；据汉音「落乞讖弭(三合)」及梵本订正为 lakṣmī',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 85,
    zh: '吻',
    siddhamRef: '#SD-CFC9',
    stoneIast: 'u',
    correctedIast: 'vaṃ',
    category: 'variant-overlay',
    fallbackToChinese: true,
    noteZh: '石经此处以异文 utsādanakarīṃ 悉昙字 u(#SD-CFC9) 叠注于汉音「尾特吻(二合)娑曩」之上，据汉音订正为 vidhvaṃsanakarīṃ',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 85,
    zh: '娑',
    siddhamRef: '#SD-E1D0',
    stoneIast: 'tsa',
    correctedIast: 'sa',
    category: 'variant-overlay',
    fallbackToChinese: true,
    noteZh: '石经异文叠注 tsa(#SD-E1D0，属 utsādana 异本)，据汉音「娑」订正为 sa',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 85,
    zh: '曩',
    siddhamRef: '#SD-A56F',
    stoneIast: 'da',
    correctedIast: 'na',
    category: 'variant-overlay',
    fallbackToChinese: true,
    noteZh: '石经异文叠注 da(#SD-A56F，属 utsādana 异本)，据汉音「曩」订正为 na',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 222,
    zh: '尒',
    siddhamRef: '#SD-A4BC',
    stoneIast: 'je',
    correctedIast: 'jī',
    correctedSiddhamRef: '#SD-A4B9',
    category: 'vowel-mismatch',
    noteZh: '原刻作 #SD-A4BC(je)，据汉音「尒尾多」及梵本 jīvitahāriṇya 订正为 jī',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 269,
    zh: '儗',
    siddhamRef: '#SD-CCAC',
    stoneIast: 'dgi',
    correctedIast: 'gi',
    correctedSiddhamRef: '#SD-A45A',
    category: 'consonant-mismatch',
    noteZh: '原刻误作 #SD-CCAC(dgi)，据汉音「拶咄薄儗𩕳」(caturbhaginī) 订正为 gi',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 359,
    zh: '印',
    siddhamRef: '#SD-CFC8',
    stoneIast: 'ī',
    correctedIast: 'i',
    correctedSiddhamRef: '#SD-CFC7',
    category: 'missing-vowel-length',
    noteZh: '原刻作长音 #SD-CFC8(ī)，据汉音「印涅哩曵癹吒」(indriyephaṭ) 订正为短音 i',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 359,
    zh: '涅哩',
    siddhamRef: '#SD-CBF3',
    stoneIast: 'nṛ',
    correctedIast: 'ndri',
    category: 'consonant-mismatch',
    noteZh: '原刻作 #SD-CBF3(nṛ) 漏 d 音且元音误作 ṛ，据汉音「印涅哩曵癹吒」(indriyephaṭ) 订正为 ndri',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 422,
    zh: '穆',
    siddhamRef: '#SD-A5E5',
    stoneIast: 'ma',
    correctedIast: 'mu',
    correctedSiddhamRef: '#SD-E043',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5E5(ma) 漏刻 u 符，据汉音「穆佉嚧儼」(mukharogaṃ) 订正为 mu',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 431,
    zh: '鄔',
    siddhamRef: '#SD-A5CD',
    stoneIast: 'ba',
    correctedIast: 'u',
    correctedSiddhamRef: '#SD-CFC9',
    category: 'consonant-mismatch',
    noteZh: '原刻误作 #SD-A5CD(ba)，据汉音「鄔娜囉戍藍」及梵本 udaraśūlaṃ 订正为 u',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 49,
    zh: '屈𱽧',
    siddhamRef: '#SD-A6B4',
    stoneIast: 'kṣa',
    correctedIast: 'kṣo',
    category: 'vowel-mismatch',
    noteZh: '石经原刻作 #SD-A6B4(kṣa)，漏刻元音符；据汉音「屈𱽧(二合)」及梵本 akṣobhyāya（阿閦佛/不动如来）订正为 kṣo',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 72,
    zh: '儗',
    siddhamRef: '#SD-C965',
    stoneIast: 'ṅki',
    correctedIast: 'ṅgi',
    category: 'consonant-mismatch',
    noteZh: '石经原刻误作清音 #SD-C965(ṅki)，据汉音「儗」及同咒第177/349/462句 pratyaṅgirā 订正为浊音 ṅgi',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 86,
    zh: '咄嚕',
    siddhamRef: '#SD-AA63',
    stoneIast: 'trū',
    correctedIast: 'tru',
    category: 'vowel-mismatch',
    noteZh: '石经原刻误作长音 #SD-AA63(trū)，据汉音「設咄嚕(二合)」无引注及梵本 sarvaśatru 订正为短音 tru',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 175,
    zh: '跢',
    siddhamRef: '#SD-A557',
    stoneIast: 'ta',
    correctedIast: 'tā',
    correctedSiddhamRef: '#SD-A558',
    category: 'missing-vowel-length',
    noteZh: '石经原刻作短音 #SD-A557(ta)，据同咒第71句「悉跢(#SD-A558=tā)多鉢怛𫬠」及梵本 sitātapatra 补回长音 tā',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 247,
    zh: '拏',
    siddhamRef: '#SD-C9FD',
    stoneIast: 'ṇḍa',
    correctedIast: 'ṇa',
    category: 'consonant-mismatch',
    noteZh: '石经原刻误作 #SD-C9FD(ṇḍa)，据汉音「曩囉演拏」及梵本 nārāyaṇa（那罗延天）订正为 ṇa',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 278,
    zh: '麼',
    siddhamRef: '#SD-A5CD',
    stoneIast: 'ba',
    correctedIast: 'ma',
    correctedSiddhamRef: '#SD-A5E5',
    category: 'consonant-mismatch',
    noteZh: '石经原刻作 #SD-A5CD(ba)（对应尼泊尔梵本异文 śravaṇa 之 m/v/b 互通），据汉音「室囉麼拏」及标准梵本 śramaṇa 订正为 ma',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 343,
    zh: '毗藥',
    siddhamRef: '#SD-A879',
    stoneIast: 'bhyā',
    correctedIast: 'bhyaḥ',
    category: 'vowel-mismatch',
    noteZh: '石经原刻作 #SD-A879(bhyā) 漏止声符 visarga，据汉音「毗藥(二合)」及同段其余28处复数与格 -ebhyaḥ phaṭ 订正为 bhyaḥ',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 404,
    zh: '難',
    siddhamRef: '#SD-A5A9',
    stoneIast: 'na',
    correctedIast: 'nan',
    category: 'swallowed-syllable',
    noteZh: '石经原刻 #SD-A5A9(na)+#SD-A571(di) 省去鼻音，据汉音「滿怛囉難(上)你迦」及梵本 mantranandikagraha 补回鼻音 nan',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 429,
    zh: '囉濕嚩',
    siddhamRef: '#SD-C1A5',
    stoneIast: 'rṣva',
    correctedIast: 'rśva',
    category: 'consonant-mismatch',
    noteZh: '石经原刻误作卷舌音 #SD-C1A5(rṣva)，据汉音「播囉濕嚩(三合)戍藍」及梵本 pārśvaśūlaṃ（胁痛）订正为腭音 rśva',
  },

  // === Systemic `穆/木 -> #SD-A5E5(ma)` Omitted u-mātrā (14 more occurrences across F28n1071) & `印 -> #SD-CFC8(ī)` (2 more) ===
  {
    xmlId: 'pF28p0027b0701',
    clauseIndex: 56,
    zh: '穆',
    siddhamRef: '#SD-A5E5',
    stoneIast: 'ma',
    correctedIast: 'mu',
    correctedSiddhamRef: '#SD-E043',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5E5(ma) 漏刻 u 符，据汉音「穆訖底」(mukti) 订正为 mu',
  },
  {
    xmlId: 'pF28p0045a0201',
    clauseIndex: 23,
    zh: '穆',
    siddhamRef: '#SD-A5E5',
    stoneIast: 'ma',
    correctedIast: 'mu',
    correctedSiddhamRef: '#SD-E043',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5E5(ma) 漏刻 u 符，据汉音「阿穆歧」订正为 mu',
  },
  {
    xmlId: 'pF28p0069a0601',
    clauseIndex: 23,
    zh: '木',
    siddhamRef: '#SD-A5E5',
    stoneIast: 'ma',
    correctedIast: 'mu',
    correctedSiddhamRef: '#SD-E043',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5E5(ma) 漏刻 u 符，据汉音「木佉跛哩嚩𭋸」(mukhaparivāre) 订正为 mu',
  },
  {
    xmlId: 'pF28p0069a0601',
    clauseIndex: 51,
    zh: '木',
    siddhamRef: '#SD-A5E5',
    stoneIast: 'ma',
    correctedIast: 'mu',
    correctedSiddhamRef: '#SD-E043',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5E5(ma) 漏刻 u 符，据汉音「木佉跛哩嚩𭋸」(mukhaparivāre) 订正为 mu',
  },
  {
    xmlId: 'pF28p0100a0901',
    clauseIndex: 87,
    zh: '穆',
    siddhamRef: '#SD-A5E5',
    stoneIast: 'ma',
    correctedIast: 'mu',
    correctedSiddhamRef: '#SD-E043',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5E5(ma) 漏刻 u 符，据汉音「僧賀穆佉」(siṃhamukha) 订正为 mu',
  },
  {
    xmlId: 'pF28p0113a1901',
    clauseIndex: 200,
    zh: '穆',
    siddhamRef: '#SD-A5E5',
    stoneIast: 'ma',
    correctedIast: 'mu',
    correctedSiddhamRef: '#SD-E043',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5E5(ma) 漏刻 u 符，据汉音「喇怛曩穆矩吒」(ratnamukuṭa) 订正为 mu',
  },
  {
    xmlId: 'pF28p0123b1601',
    clauseIndex: 18,
    zh: '穆',
    siddhamRef: '#SD-A5E5',
    stoneIast: 'ma',
    correctedIast: 'mu',
    correctedSiddhamRef: '#SD-E043',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5E5(ma) 漏刻 u 符，据汉音「捺地穆企」(dadhimukhi) 订正为 mu',
  },
  {
    xmlId: 'pF28p0124a1101',
    clauseIndex: 9,
    zh: '穆',
    siddhamRef: '#SD-A5E5',
    stoneIast: 'ma',
    correctedIast: 'mu',
    correctedSiddhamRef: '#SD-E043',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5E5(ma) 漏刻 u 符，据汉音「阿鼻穆佉」(abhimukha) 订正为 mu',
  },
  {
    xmlId: 'pF28p0136a0801',
    clauseIndex: 27,
    zh: '穆',
    siddhamRef: '#SD-A5E5',
    stoneIast: 'ma',
    correctedIast: 'mu',
    correctedSiddhamRef: '#SD-E043',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5E5(ma) 漏刻 u 符，据汉音「穆屈娜儗囉拏」(mukhodgīrṇa) 订正为 mu',
  },
  {
    xmlId: 'pF28p0136a0801',
    clauseIndex: 30,
    zh: '穆',
    siddhamRef: '#SD-A5E5',
    stoneIast: 'ma',
    correctedIast: 'mu',
    correctedSiddhamRef: '#SD-E043',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5E5(ma) 漏刻 u 符，据汉音「叄穆佉」(saṃmukha) 订正为 mu',
  },
  {
    xmlId: 'pF28p0136a0801',
    clauseIndex: 165,
    zh: '印',
    siddhamRef: '#SD-CFC8',
    stoneIast: 'ī',
    correctedIast: 'in',
    correctedSiddhamRef: '#SD-CFC7',
    category: 'missing-vowel-length',
    noteZh: '原刻作长音 #SD-CFC8(ī)，据汉音「印涅哩野麼攞冐地孕誐」(indriyabalabodhyaṅga) 订正为短音 in',
  },
  {
    xmlId: 'pF28p0140a1701',
    clauseIndex: 37,
    zh: '穆',
    siddhamRef: '#SD-A5E5',
    stoneIast: 'ma',
    correctedIast: 'mu',
    correctedSiddhamRef: '#SD-E043',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5E5(ma) 漏刻 u 符，据汉音「賛捺囉滿拏攞穆佉」(candramaṇḍalamukha) 订正为 mu',
  },
  {
    xmlId: 'pF28p0142a0901',
    clauseIndex: 27,
    zh: '穆',
    siddhamRef: '#SD-A5E5',
    stoneIast: 'ma',
    correctedIast: 'mu',
    correctedSiddhamRef: '#SD-E043',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5E5(ma) 漏刻 u 符，据汉音「穆屈娜儗㗚喃」(mukhodgīrṇaṃ) 订正为 mu',
  },
  {
    xmlId: 'pF28p0142a0901',
    clauseIndex: 151,
    zh: '印',
    siddhamRef: '#SD-CFC8',
    stoneIast: 'ī',
    correctedIast: 'in',
    correctedSiddhamRef: '#SD-CFC7',
    category: 'missing-vowel-length',
    noteZh: '原刻作长音 #SD-CFC8(ī)，据汉音「印涅㗚野麼攞冐地孕誐」(indriyabalabodhyaṅga) 订正为短音 in',
  },
  {
    xmlId: 'pF28p0225a2501',
    clauseIndex: 16,
    zh: '穆',
    siddhamRef: '#SD-A5E5',
    stoneIast: 'ma',
    correctedIast: 'mu',
    correctedSiddhamRef: '#SD-E043',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5E5(ma) 漏刻 u 符，据汉音「阿穆迦冩」(amukasya) 订正为 mu',
  },
  {
    xmlId: 'pF28p0237b0501',
    clauseIndex: 8,
    zh: '穆',
    siddhamRef: '#SD-A5E5',
    stoneIast: 'ma',
    correctedIast: 'mu',
    correctedSiddhamRef: '#SD-E043',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5E5(ma) 漏刻 u 符，据汉音「滿䭾穆欠」(bandhamukhaṃ) 订正为 mu',
  },

  // === Systemic `母 -> #SD-A5E5(ma)` Omitted u-mātrā (13 occurrences, incl. 8× maru muru) ===
  {
    xmlId: 'pF28p0099a2401',
    clauseIndex: 32,
    zh: '母',
    siddhamRef: '#SD-A5E5',
    stoneIast: 'ma',
    correctedIast: 'mu',
    correctedSiddhamRef: '#SD-E043',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5E5(ma) 漏刻 u 符，据汉音叠句「母嚕母嚕」订正为 muru muru',
  },
  {
    xmlId: 'pF28p0100a0901',
    clauseIndex: 6,
    zh: '母',
    siddhamRef: '#SD-A5E5',
    stoneIast: 'ma',
    correctedIast: 'mu',
    correctedSiddhamRef: '#SD-E043',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5E5(ma) 漏刻 u 符，据汉音「叄母訥嚕」及梵文 samudra 订正为 mu',
  },
  {
    xmlId: 'pF28p0102a0601',
    clauseIndex: 838,
    zh: '母',
    siddhamRef: '#SD-A5E5',
    stoneIast: 'ma',
    correctedIast: 'mu',
    correctedSiddhamRef: '#SD-E043',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5E5(ma) 漏刻 u 符，据汉音「摩賀叄母涅𭋸毗藥」(mahāsamudrebhyaḥ) 订正为 mu',
  },
  {
    xmlId: 'pF28p0113a1901',
    clauseIndex: 52,
    zh: '母',
    siddhamRef: '#SD-A5E5',
    stoneIast: 'ma',
    correctedIast: 'mu',
    correctedSiddhamRef: '#SD-E043',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5E5(ma) 漏刻 u 符，据汉音「母嚕母嚕」订正为 muru muru',
  },
  {
    xmlId: 'pF28p0113a1901',
    clauseIndex: 119,
    zh: '母',
    siddhamRef: '#SD-A5E5',
    stoneIast: 'ma',
    correctedIast: 'mu',
    correctedSiddhamRef: '#SD-E043',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5E5(ma) 漏刻 u 符，据汉音「母嚕母嚕」订正为 muru muru',
  },
  {
    xmlId: 'pF28p0122b2001',
    clauseIndex: 42,
    zh: '母',
    siddhamRef: '#SD-A5E5',
    stoneIast: 'ma',
    correctedIast: 'mu',
    correctedSiddhamRef: '#SD-E043',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5E5(ma) 漏刻 u 符，据汉音「母嚕母嚕」订正为 muru muru',
  },
  {
    xmlId: 'pF28p0126b1801',
    clauseIndex: 100,
    zh: '母',
    siddhamRef: '#SD-A5E5',
    stoneIast: 'ma',
    correctedIast: 'mu',
    correctedSiddhamRef: '#SD-E043',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5E5(ma) 漏刻 u 符，据汉音「母嚕母嚕」订正为 muru muru',
  },
  {
    xmlId: 'pF28p0133b0201',
    clauseIndex: 28,
    zh: '母',
    siddhamRef: '#SD-A5E5',
    stoneIast: 'ma',
    correctedIast: 'mu',
    correctedSiddhamRef: '#SD-E043',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5E5(ma) 漏刻 u 符，据汉音「母嚕母嚕」订正为 muru muru',
  },
  {
    xmlId: 'pF28p0133b0201',
    clauseIndex: 63,
    zh: '母',
    siddhamRef: '#SD-A5E5',
    stoneIast: 'ma',
    correctedIast: 'mu',
    correctedSiddhamRef: '#SD-E043',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5E5(ma) 漏刻 u 符，据汉音「母捺囉」(mudrā) 订正为 mu',
  },
  {
    xmlId: 'pF28p0136a0801',
    clauseIndex: 118,
    zh: '母',
    siddhamRef: '#SD-A5E5',
    stoneIast: 'ma',
    correctedIast: 'mu',
    correctedSiddhamRef: '#SD-E043',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5E5(ma) 漏刻 u 符，据汉音「母嚕母嚕」订正为 muru muru',
  },
  {
    xmlId: 'pF28p0148b1701',
    clauseIndex: 34,
    zh: '母',
    siddhamRef: '#SD-A5E5',
    stoneIast: 'ma',
    correctedIast: 'mu',
    correctedSiddhamRef: '#SD-E043',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5E5(ma) 漏刻 u 符，据汉音「母惹」订正为 mu',
  },
  {
    xmlId: 'pF28p0187b2401',
    clauseIndex: 92,
    zh: '母',
    siddhamRef: '#SD-A5E5',
    stoneIast: 'ma',
    correctedIast: 'mu',
    correctedSiddhamRef: '#SD-E043',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5E5(ma) 漏刻 u 符，据汉音「母嚕母嚕」订正为 muru muru',
  },
  {
    xmlId: 'pF28p0190b2001',
    clauseIndex: 11,
    zh: '母',
    siddhamRef: '#SD-A5E5',
    stoneIast: 'ma',
    correctedIast: 'mu',
    correctedSiddhamRef: '#SD-E043',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5E5(ma) 漏刻 u 符，据汉音「阿枲母娑攞」(asi-musala) 订正为 mu',
  },
  {
    xmlId: 'pF28p0228a0401',
    clauseIndex: 66,
    zh: '母',
    siddhamRef: '#SD-A5E5',
    stoneIast: 'ma',
    correctedIast: 'mū',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5E5(ma) 漏刻 ū 符，据汉音「母㗚䭾南」(mūrdhānāṃ) 订正为 mū',
  },
  {
    xmlId: 'pF28p0003a0901',
    clauseIndex: 3,
    zh: '母',
    siddhamRef: '#SD-E5C7',
    stoneIast: 'bū',
    correctedIast: 'mū',
    category: 'consonant-mismatch',
    noteZh: '原刻 #SD-E5C7(bū)，据汉音「阿曩嚩路枳多母㗚䭾曩」(anavalokitamūrdhna) 订正为 mū',
  },
  {
    xmlId: 'pF28p0003a1301',
    clauseIndex: 4,
    zh: '母',
    siddhamRef: '#SD-E5C7',
    stoneIast: 'bū',
    correctedIast: 'mū',
    category: 'consonant-mismatch',
    noteZh: '原刻 #SD-E5C7(bū)，据汉音「母㗚䭾」(mūrdha) 订正为 mū',
  },

  // === Systemic Siddhaṃ `sph` (𑖭𑖿𑖣) ↔ `sth` (𑖭𑖿𑖞) Glyph Confusions (4 occurrences) ===
  {
    xmlId: 'pF28p0098a2001',
    clauseIndex: 4,
    zh: '娑他',
    siddhamRef: '#SD-CDF2',
    stoneIast: 'sphā',
    correctedIast: 'sthā',
    category: 'sph-sth-swap',
    noteZh: '悉昙 sth/sph 形近致误：原刻作 #SD-CDF2(sphā)，据汉音「摩賀娑他麼鉢囉鉢跢」(mahāsthāmaprāpta) 订正为 sthā',
  },
  {
    xmlId: 'pF28p0166b0201',
    clauseIndex: 8,
    zh: '娑怖',
    siddhamRef: '#SD-CDBD',
    stoneIast: 'stho',
    correctedIast: 'spho',
    category: 'sph-sth-swap',
    noteZh: '悉昙 sph/sth 形近致误：原刻作 #SD-CDBD(stho)，据汉音「茗伽尾娑怖吒妳」(meghavisphoṭane) 订正为 spho',
  },
  {
    xmlId: 'pF28p0220b2101',
    clauseIndex: 56,
    zh: '娑癹',
    siddhamRef: '#SD-CDB5',
    stoneIast: 'stha',
    correctedIast: 'spha',
    correctedSiddhamRef: '#SD-CDF1',
    category: 'sph-sth-swap',
    noteZh: '悉昙 sph/sth 形近致误：原刻作 #SD-CDB5(stha)，据汉音「娑癹吒」(sphaṭ) 订正为 spha',
  },
  {
    xmlId: 'pF28p0228a0401',
    clauseIndex: 29,
    zh: '娑癹',
    siddhamRef: '#SD-CDB5',
    stoneIast: 'stha',
    correctedIast: 'spha',
    correctedSiddhamRef: '#SD-CDF1',
    category: 'sph-sth-swap',
    noteZh: '悉昙 sph/sth 形近致误：原刻作 #SD-CDB5(stha)，据汉音「娑癹吒娑癹𭍉覩」订正为 spha',
  },

  // === Swallowed Multi-Syllable `<cb:tt>` Dropping Syllables (5 occurrences) ===
  {
    xmlId: 'pF28p0022a1001',
    clauseIndex: 113,
    zh: '𠸪乞义',
    siddhamRef: '#SD-A5FD',
    stoneIast: 'ra',
    correctedIast: 'rakṣa',
    category: 'swallowed-syllable',
    noteZh: 'CBETA `<cb:tt>` 将「𠸪乞义(二合)」整体误注为单字 #SD-A5FD(ra) 漏掉 kṣa；据「藥乞义𠸪乞义娑」(yakṣarakṣasa) 订正为 rakṣa',
  },
  {
    xmlId: 'pF28p0033b0501',
    clauseIndex: 20,
    zh: '𠸪乞义',
    siddhamRef: '#SD-A5FD',
    stoneIast: 'ra',
    correctedIast: 'rakṣa',
    category: 'swallowed-syllable',
    noteZh: 'CBETA `<cb:tt>` 将「𠸪乞义(二合)」误注为单字 #SD-A5FD(ra)；据「𠸪乞义𠸪乞义𤚥」(rakṣa rakṣa māṃ) 订正为 rakṣa',
  },
  {
    xmlId: 'pF28p0102a0601',
    clauseIndex: 679,
    zh: '訥澁鉢囉',
    siddhamRef: '#SD-E1DA',
    stoneIast: 'du',
    correctedIast: 'duṣpra',
    category: 'swallowed-syllable',
    noteZh: 'CBETA `<cb:tt>` 将「訥澁鉢囉(三合)」误注为单字 #SD-E1DA(du) 漏掉 ṣpra；据「訥澁鉢囉勿㗚擔」(duṣpravṛttaṃ) 订正为 duṣpra',
  },
  {
    xmlId: 'pF28p0102a0601',
    clauseIndex: 750,
    zh: '𠸪乞义',
    siddhamRef: '#SD-A5FE',
    stoneIast: 'rā',
    correctedIast: 'rakṣa',
    category: 'swallowed-syllable',
    noteZh: 'CBETA `<cb:tt>` 将「𠸪乞义(二合)」误注为单字 #SD-A5FE(rā) 漏掉 kṣa；据「𠸪乞义細毗藥」(rakṣasebhyaḥ) 订正为 rakṣa',
  },
  {
    xmlId: 'pF28p0164b1201',
    clauseIndex: 1,
    zh: '巘惹',
    siddhamRef: '#SD-A462',
    stoneIast: 'gaṃ',
    correctedIast: 'gañja',
    category: 'swallowed-syllable',
    noteZh: 'CBETA `<cb:tt>` 将「巘惹(二合)」误注为单字 #SD-A462(gaṃ) 漏掉 ja；据「誐誐曩巘惹」(gaganagañja) 订正为 gañja',
  },

  // === Doubled Chinese `泮泮` Mapped to Single `phaṭ` (3 occurrences) ===
  {
    xmlId: 'pF28p0027b0701',
    clauseIndex: 27,
    zh: '泮泮',
    siddhamRef: '#SD-A5C1+#SD-E046',
    stoneIast: 'phaṭ',
    correctedIast: 'phaṭ phaṭ',
    category: 'doubled-syllable',
    noteZh: '原刻「泮泮」两字仅附一字 #SD-A5C1+#SD-E046(phaṭ)，据汉音重言补足为 phaṭ phaṭ',
  },
  {
    xmlId: 'pF28p0199a2601',
    clauseIndex: 19,
    zh: '泮泮',
    siddhamRef: '#SD-A5C1+#SD-E046',
    stoneIast: 'phaṭ',
    correctedIast: 'phaṭ phaṭ',
    category: 'doubled-syllable',
    noteZh: '原刻「泮泮」仅附一字 phaṭ，据汉音补足为 phaṭ phaṭ',
  },
  {
    xmlId: 'pF28p0210a0401',
    clauseIndex: 35,
    zh: '泮泮',
    siddhamRef: '#SD-A5C1+#SD-E046',
    stoneIast: 'phaṭ',
    correctedIast: 'phaṭ phaṭ',
    category: 'doubled-syllable',
    noteZh: '原刻「泮泮」仅附一字 phaṭ，据汉音补足为 phaṭ phaṭ',
  },

  // === Partial 1-Char `<cb:tt>` Causing Syllable Duplication With Following Chinese Chars ===
  {
    xmlId: 'pF28p0016b1201',
    clauseIndex: 20,
    zh: '尾',
    siddhamRef: '#SD-A8C8',
    stoneIast: 'vyaṃ',
    correctedIast: 'vi',
    category: 'partial-conjunct-dup',
    noteZh: '原刻仅括「尾」却注合体 #SD-A8C8(vyaṃ)，与后字「琰」重出；订正单字为 vi',
  },
  {
    xmlId: 'pF28p0016b1201',
    clauseIndex: 84,
    zh: '薩',
    siddhamRef: '#SD-E174',
    stoneIast: 'tkṛ',
    correctedIast: 'sa',
    category: 'partial-conjunct-dup',
    noteZh: '原刻将后接「得訖㗚(三合)」之 #SD-E174(tkṛ) 错注于首字「薩」致生 tkṛtkṛtāya；据「薩得訖㗚跢野」(satkṛtāya) 订正「薩」为 sa',
  },
  {
    xmlId: 'pF28p0024a0801',
    clauseIndex: 3,
    zh: '矩',
    siddhamRef: '#SD-E56F',
    stoneIast: 'kruṃ',
    correctedIast: 'ku',
    category: 'partial-conjunct-dup',
    noteZh: '原刻将合体 #SD-E56F(kruṃ) 仅括「矩」字，与后字「𭍌」重出 kruṃruṃ；订正单字为 ku',
  },
  {
    xmlId: 'pF28p0030b0901',
    clauseIndex: 7,
    zh: '悉',
    siddhamRef: '#SD-E5AF',
    stoneIast: 'stṛ',
    correctedIast: 's',
    category: 'partial-conjunct-dup',
    noteZh: '原刻将合体 #SD-E5AF(stṛ) 仅括首字「悉」，与后字「底𭋸」重出 sāstṛtre；订正「悉」为辅音前缀 s',
  },
  {
    xmlId: 'pF28p0094a1201',
    clauseIndex: 9,
    zh: '悉',
    siddhamRef: '#SD-E466',
    stoneIast: 'stre',
    correctedIast: 's',
    category: 'partial-conjunct-dup',
    noteZh: '原刻将合体 #SD-E466(stre) 仅括首字「悉」，与后字「怛𭋸」重出 śvetavastretre；订正「悉」为辅音前缀 s',
  },
  {
    xmlId: 'pF28p0102a0601',
    clauseIndex: 632,
    zh: '悉',
    siddhamRef: '#SD-E36E',
    stoneIast: 'strī',
    correctedIast: 's',
    category: 'partial-conjunct-dup',
    noteZh: '原刻将合体 #SD-E36E(strī) 仅括首字「悉」，与后字「底哩」重出 strītrīṇāṃ；订正「悉」为辅音前缀 s',
  },
  {
    xmlId: 'pF28p0158a2101',
    clauseIndex: 23,
    zh: '悉',
    siddhamRef: '#SD-E36E',
    stoneIast: 'strī',
    correctedIast: 's',
    category: 'partial-conjunct-dup',
    noteZh: '原刻将合体 #SD-E36E(strī) 仅括首字「悉」，与后字「底哩」重出 strītrīṇāṃ；订正「悉」为辅音前缀 s',
  },
  {
    xmlId: 'pF28p0217b0901',
    clauseIndex: 27,
    zh: '娑',
    siddhamRef: '#SD-E2B5',
    stoneIast: 'smṛ',
    correctedIast: 's',
    category: 'partial-conjunct-dup',
    noteZh: '原刻将合体 #SD-E2B5(smṛ) 仅括首字「娑」，与后字「沒㗚」重出 smṛmṛddhyantu；订正「娑」为辅音前缀 s',
  },
  {
    xmlId: 'pF28p0249a1601',
    clauseIndex: 22,
    zh: '拏',
    siddhamRef: '#SD-E5A1',
    stoneIast: 'ṇu',
    correctedIast: 'ṇa',
    category: 'partial-conjunct-dup',
    fallbackToChinese: true,
    noteZh: '原刻于「瑟拏(二合)」末字错注 #SD-E5A1(ṇu) 致生 veṣṇuvi；据「吠瑟拏尾」(vaiṣṇavī) 订正为 ṇa',
  },

  // === Phantom Anusvāra / Visarga on Oral-Vowel Chinese Chars ===
  {
    xmlId: 'pF28p0014b1701',
    clauseIndex: 5,
    zh: '吠',
    siddhamRef: '#SD-E0AC',
    stoneIast: 'viḥ',
    correctedIast: 've',
    category: 'vowel-mismatch',
    noteZh: '原刻作 #SD-E0AC(viḥ)，据汉音「薩嚩祢吠」(sarvadeve) 订正为 ve',
  },
  {
    xmlId: 'pF28p0016b1201',
    clauseIndex: 16,
    zh: '旎',
    siddhamRef: '#SD-E575',
    stoneIast: 'ṇḍīṃ',
    correctedIast: 'ṇḍi',
    category: 'phantom-anusvara',
    noteZh: '原刻 #SD-E575(ṇḍīṃ) 衍空点 ṃ，据汉音「鉢囉底滿旎跢野」(pratimaṇḍitāya) 订正为 ṇḍi',
  },
  {
    xmlId: 'pF28p0034a0301',
    clauseIndex: 1,
    zh: '底哩',
    siddhamRef: '#SD-E053',
    stoneIast: 'trīṃ',
    correctedIast: 'trī',
    category: 'phantom-anusvara',
    noteZh: '原刻 #SD-E053(trīṃ) 衍空点 ṃ，据汉音「沒䭾每底哩」(buddhamaitrī) 订正为 trī',
  },
  {
    xmlId: 'pF28p0051a0401',
    clauseIndex: 5,
    zh: '麼',
    siddhamRef: '#SD-A5EF',
    stoneIast: 'maṃ',
    correctedIast: 'ma',
    category: 'phantom-anusvara',
    noteZh: '原刻 #SD-A5EF(maṃ) 衍空点 ṃ，据汉音「麼𥠖」订正为 ma',
  },
  {
    xmlId: 'pF28p0065b0501',
    clauseIndex: 27,
    zh: '度',
    siddhamRef: '#SD-E565',
    stoneIast: 'dhuṃ',
    correctedIast: 'dhu',
    category: 'phantom-anusvara',
    noteZh: '原刻 #SD-E565(dhuṃ) 衍空点 ṃ，据汉音「遜度遜僕」订正为 dhu',
  },
  {
    xmlId: 'pF28p0100a0901',
    clauseIndex: 69,
    zh: '姹',
    siddhamRef: '#SD-C9FB',
    stoneIast: 'ṇṭhaṃ',
    correctedIast: 'ṇṭha',
    category: 'phantom-anusvara',
    noteZh: '原刻 #SD-C9FB(ṇṭhaṃ) 衍空点 ṃ，据呼格「係𩕳攞建姹」(he nīlakaṇṭha) 订正为 ṇṭha',
  },

  // === Verified Strict Vowel-Family & Missing Vowel-Length Errors in F28n1071 ===
  {
    xmlId: 'pF28p0003a0401',
    clauseIndex: 10,
    zh: '娑嚩',
    siddhamRef: '#SD-B064',
    stoneIast: 'sva',
    correctedIast: 'svā',
    category: 'missing-vowel-length',
    noteZh: '原刻 #SD-B064(sva) 漏长音符，据汉注「二合、引」订正为 svā',
  },
  {
    xmlId: 'pF28p0003a0401',
    clauseIndex: 10,
    zh: '賀',
    siddhamRef: '#SD-A6A8',
    stoneIast: 'ha',
    correctedIast: 'hā',
    category: 'missing-vowel-length',
    noteZh: '原刻 #SD-A6A8(ha) 漏长音符，据汉注「引」订正为 hā',
  },
  {
    xmlId: 'pF28p0003a1301',
    clauseIndex: 5,
    zh: '乳',
    siddhamRef: '#SD-A4B6',
    stoneIast: 'ja',
    correctedIast: 'jo',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A4B6(ja) 漏 o 符，据汉音「帝乳囉始」(tejorāśi) 订正为 jo',
  },
  {
    xmlId: 'pF28p0014b1701',
    clauseIndex: 0,
    zh: '底吠',
    siddhamRef: '#SD-AF59',
    stoneIast: 'tva',
    correctedIast: 'tve',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-AF59(tva) 漏 e 符，据「冐地薩底吠毗藥」(bodhisattvebhyaḥ) 订正为 tve',
  },
  {
    xmlId: 'pF28p0014b1701',
    clauseIndex: 62,
    zh: '蘇',
    siddhamRef: '#SD-A67A',
    stoneIast: 'sa',
    correctedIast: 'su',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A67A(sa) 漏 u 符，据「蘇囉阿蘇囉」(sura asura) 订正为 su',
  },
  {
    xmlId: 'pF28p0014b1701',
    clauseIndex: 67,
    zh: '底',
    siddhamRef: '#SD-CA56',
    stoneIast: 'nta',
    correctedIast: 'nti',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-CA56(nta) 漏 i 符，据「嗢荅播娜演底」(utpādayanti) 订正为 nti',
  },
  {
    xmlId: 'pF28p0019a1301',
    clauseIndex: 37,
    zh: '陛',
    siddhamRef: '#SD-B751',
    stoneIast: 'rbha',
    correctedIast: 'rbhe',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-B751(rbha) 漏 e 符，据「嚩日𭋸嚩日囉櫱陛」(vajre vajragarbhe) 订正为 rbhe',
  },
  {
    xmlId: 'pF28p0021a0801',
    clauseIndex: 35,
    zh: '帝',
    siddhamRef: '#SD-CA56',
    stoneIast: 'nta',
    correctedIast: 'nte',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-CA56(nta) 漏 e 符，据「扇帝塢跛扇帝」(śānte upaśānte) 订正为 nte',
  },
  {
    xmlId: 'pF28p0022a1001',
    clauseIndex: 53,
    zh: '乞曬',
    siddhamRef: '#SD-A6B8',
    stoneIast: 'kṣu',
    correctedIast: 'kṣe',
    correctedSiddhamRef: '#SD-A6BA',
    category: 'vowel-mismatch',
    noteZh: '原刻作 #SD-A6B8(kṣu)，据汉音「乞曬(二合)」订正为 kṣe',
  },
  {
    xmlId: 'pF28p0025b1401',
    clauseIndex: 118,
    zh: '喻',
    siddhamRef: '#SD-A5F7',
    stoneIast: 'ye',
    correctedIast: 'yo',
    category: 'vowel-mismatch',
    noteZh: '原刻作 #SD-A5F7(ye)，据汉音「惹喻多囉」(jayottara) 订正为 yo',
  },
  {
    xmlId: 'pF28p0036b0801',
    clauseIndex: 12,
    zh: '乞曬',
    siddhamRef: '#SD-A6B4',
    stoneIast: 'kṣa',
    correctedIast: 'kṣe',
    correctedSiddhamRef: '#SD-A6BA',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A6B4(kṣa) 漏 e 符，据「沒䭾乞曬怛囉」(buddhakṣetra) 订正为 kṣe',
  },
  {
    xmlId: 'pF28p0040b0901',
    clauseIndex: 4,
    zh: '帝',
    siddhamRef: '#SD-CF55',
    stoneIast: 'tta',
    correctedIast: 'tte',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-CF55(tta) 漏 e 符，据「沫帝賛涅𭋸」(matte candre) 订正为 tte',
  },
  {
    xmlId: 'pF28p0041a1001',
    clauseIndex: 13,
    zh: '祢',
    siddhamRef: '#SD-CA6E',
    stoneIast: 'nda',
    correctedIast: 'nde',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-CA6E(nda) 漏 e 符，据汉音「係麼𩕳鏟祢」订正为 nde',
  },
  {
    xmlId: 'pF28p0046b0201',
    clauseIndex: 36,
    zh: '帝',
    siddhamRef: '#SD-A55F',
    stoneIast: 'to',
    correctedIast: 'te',
    category: 'vowel-mismatch',
    noteZh: '原刻作 #SD-A55F(to)，据汉音「阿蜜㗚帝」(amṛte) 订正为 te',
  },
  {
    xmlId: 'pF28p0050a0601',
    clauseIndex: 2,
    zh: '計',
    siddhamRef: '#SD-E1FC',
    stoneIast: 'kka',
    correctedIast: 'kke',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-E1FC(kka) 漏 e 符，据汉音「沃計」订正为 kke',
  },
  {
    xmlId: 'pF28p0053a1701',
    clauseIndex: 4,
    zh: '祇',
    siddhamRef: '#SD-C9AA',
    stoneIast: 'ṅghā',
    correctedIast: 'ṅghe',
    category: 'vowel-mismatch',
    noteZh: '原刻作 #SD-C9AA(ṅghā)，据汉音「僧祇毗藥」(saṅghebhyaḥ) 订正为 ṅghe',
  },
  {
    xmlId: 'pF28p0053a1701',
    clauseIndex: 252,
    zh: '努',
    siddhamRef: '#SD-CFA7',
    stoneIast: 'nna',
    correctedIast: 'nu',
    category: 'vowel-mismatch',
    noteZh: '原刻作 #SD-CFA7(nna)，据汉音「麼努曬毗藥」(manuṣyebhyaḥ) 订正为 nu',
  },
  {
    xmlId: 'pF28p0058b2401',
    clauseIndex: 15,
    zh: '瑟𪘨',
    siddhamRef: '#SD-CD4B',
    stoneIast: 'ṣṭa',
    correctedIast: 'ṣṭe',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-CD4B(ṣṭa) 漏 e 符，据汉音「乳瑟𪘨」(juṣṭe) 订正为 ṣṭe',
  },
  {
    xmlId: 'pF28p0059b0701',
    clauseIndex: 3,
    zh: '涅哩',
    siddhamRef: '#SD-E1C9',
    stoneIast: 'ndre',
    correctedIast: 'ndri',
    category: 'vowel-mismatch',
    noteZh: '原刻作 #SD-E1C9(ndre)，据「印涅哩也尾戍䭾𩕳」(indriyaviśodhani) 订正为 ndri',
  },
  {
    xmlId: 'pF28p0086a1701',
    clauseIndex: 91,
    zh: '瑟跓嚧',
    siddhamRef: '#SD-E1D2',
    stoneIast: 'ṣṭra',
    correctedIast: 'ṣṭro',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-E1D2(ṣṭra) 漏 o 符，据「嚩日囉能瑟跓嚧得迦吒」(vajradaṃṣṭrotkaṭa) 订正为 ṣṭro',
  },
  {
    xmlId: 'pF28p0100a0901',
    clauseIndex: 28,
    zh: '畢𭋸',
    siddhamRef: '#SD-CBF7',
    stoneIast: 'pṛ',
    correctedIast: 'pri',
    category: 'vowel-mismatch',
    noteZh: '原刻作 #SD-CBF7(pṛ)，据「係畢𭋸野冒地薩怛嚩」(he priyabodhisattva) 订正为 pri',
  },
  {
    xmlId: 'pF28p0102a0601',
    clauseIndex: 596,
    zh: '畢𭋸',
    siddhamRef: '#SD-E57C',
    stoneIast: 'npri',
    correctedIast: 'pre',
    category: 'vowel-mismatch',
    noteZh: '原刻作 #SD-E57C(npri)，据「畢𭋸旦畢舍賛」(pretān piśācān) 订正为 pre',
  },
  {
    xmlId: 'pF28p0116b0801',
    clauseIndex: 3,
    zh: '祖',
    siddhamRef: '#SD-A47C',
    stoneIast: 'ca',
    correctedIast: 'cu',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A47C(ca) 漏 u 符，据汉音叠句「祖嚕祖嚕」订正为 curu curu',
  },
  {
    xmlId: 'pF28p0121b0201',
    clauseIndex: 15,
    zh: '努',
    siddhamRef: '#SD-A56F',
    stoneIast: 'da',
    correctedIast: 'nu',
    category: 'vowel-mismatch',
    noteZh: '原刻作 #SD-A56F(da)，据叠句「覩努尾覩努」订正为 tunu vitunu',
  },
  {
    xmlId: 'pF28p0151b1301',
    clauseIndex: 3,
    zh: '滯曵',
    siddhamRef: '#SD-A7FD',
    stoneIast: 'dhyi',
    correctedIast: 'dhye',
    category: 'vowel-mismatch',
    noteZh: '原刻作 #SD-A7FD(dhyi)，据汉音「誐誐曩滯曵」(gaganādhye) 订正为 dhye',
  },
  {
    xmlId: 'pF28p0170b0501',
    clauseIndex: 99,
    zh: '吉禮',
    siddhamRef: '#SD-ABBB',
    stoneIast: 'kla',
    correctedIast: 'kle',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-ABBB(kla) 漏 e 符，据「挽多吉禮舍南」(vāntakleśānāṃ) 订正为 kle',
  },
  {
    xmlId: 'pF28p0170b0501',
    clauseIndex: 173,
    zh: '冐',
    siddhamRef: '#SD-B7A3',
    stoneIast: 'rva',
    correctedIast: 'rvo',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-B7A3(rva) 漏 o 符，据「薩冐播夜」(sarvopāya) 订正为 rvo',
  },
  {
    xmlId: 'pF28p0178b2501',
    clauseIndex: 1,
    zh: '鼻',
    siddhamRef: '#SD-A5D9',
    stoneIast: 'bha',
    correctedIast: 'bhi',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5D9(bha) 漏 i 符，据汉音「鼻𩕳婆囉抳」订正为 bhi',
  },
  {
    xmlId: 'pF28p0184b1801',
    clauseIndex: 1,
    zh: '娑體',
    siddhamRef: '#SD-CDB5',
    stoneIast: 'stha',
    correctedIast: 'sthi',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-CDB5(stha) 漏 i 符，据「濕麼舍曩娑體迦」(śmaśānasthika) 订正为 sthi',
  },
  {
    xmlId: 'pF28p0186b0401',
    clauseIndex: 46,
    zh: '勃哩',
    siddhamRef: '#SD-A5D9',
    stoneIast: 'bha',
    correctedIast: 'bhri',
    category: 'vowel-mismatch',
    noteZh: '原刻作 #SD-A5D9(bha)，据叠句「勃哩吒勃哩吒」订正为 bhri',
  },
  {
    xmlId: 'pF28p0187b2401',
    clauseIndex: 73,
    zh: '乞懺弭',
    siddhamRef: '#SD-B2E6',
    stoneIast: 'kṣmi',
    correctedIast: 'kṣmī',
    correctedSiddhamRef: '#SD-B2E7',
    category: 'missing-vowel-length',
    noteZh: '原刻作短音 #SD-B2E6(kṣmi)，据「阿洛乞懺弭鉢囉捨麼𩕳」(alakṣmīpraśamani) 订正为 kṣmī',
  },
  {
    xmlId: 'pF28p0191a2401',
    clauseIndex: 47,
    zh: '俱嚕',
    siddhamRef: '#SD-DAA9',
    stoneIast: 'krā',
    correctedIast: 'kro',
    category: 'vowel-mismatch',
    noteZh: '原刻作 #SD-DAA9(krā)，据「俱嚕䭾曩捨曩野泮吒」(krodhanāśanāya phaṭ) 订正为 kro',
  },
  {
    xmlId: 'pF28p0192a2601',
    clauseIndex: 107,
    zh: '訖覩',
    siddhamRef: '#SD-E142',
    stoneIast: 'kta',
    correctedIast: 'kto',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-E142(kta) 漏 o 符，据「野他𩕳𢈔訖覩枲」(yathā niyukto\'si) 订正为 kto',
  },
  {
    xmlId: 'pF28p0220b2101',
    clauseIndex: 4,
    zh: '祇',
    siddhamRef: '#SD-C9A9',
    stoneIast: 'ṅgha',
    correctedIast: 'ṅghe',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-C9A9(ṅgha) 漏 e 符，据「僧祇毗藥」(saṅghebhyaḥ) 订正为 ṅghe',
  },
  {
    xmlId: 'pF28p0220b2101',
    clauseIndex: 50,
    zh: '唧',
    siddhamRef: '#SD-B5D5',
    stoneIast: 'rca',
    correctedIast: 'rci',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-B5D5(rca) 漏 i 符，据汉音「唧」订正为 rci',
  },
  {
    xmlId: 'pF28p0228a0401',
    clauseIndex: 10,
    zh: '置',
    siddhamRef: '#SD-CF6D',
    stoneIast: 'ṭṭa',
    correctedIast: 'ṭṭi',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-CF6D(ṭṭa) 漏 i 符，据叠句「咄置咄置」订正为 tuṭṭi tuṭṭi',
  },
  {
    xmlId: 'pF28p0230b2601',
    clauseIndex: 8,
    zh: '努',
    siddhamRef: '#SD-CFA7',
    stoneIast: 'nna',
    correctedIast: 'nu',
    category: 'vowel-mismatch',
    noteZh: '原刻作 #SD-CFA7(nna)，据「阿努枳孃帝」(anujñāte) 订正为 nu',
  },
  {
    xmlId: 'pF28p0233a1201',
    clauseIndex: 1,
    zh: '砌',
    siddhamRef: '#SD-DA79',
    stoneIast: 'ccha',
    correctedIast: 'cche',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-DA79(ccha) 漏 e 符，据叠句「阿砌母𩕳遏砌母𩕳」(acche muni) 订正为 cche',
  },
  {
    xmlId: 'pF28p0237b1601',
    clauseIndex: 30,
    zh: '乞懺弭',
    siddhamRef: '#SD-B2E6',
    stoneIast: 'kṣmi',
    correctedIast: 'kṣmī',
    correctedSiddhamRef: '#SD-B2E7',
    category: 'missing-vowel-length',
    noteZh: '原刻作短音 #SD-B2E6(kṣmi)，据「阿落乞懺弭茗曩捨野」(alakṣmī me nāśaya) 订正为 kṣmī',
  },
  {
    xmlId: 'pF28p0247a1201',
    clauseIndex: 7,
    zh: '努',
    siddhamRef: '#SD-C9FD',
    stoneIast: 'ṇḍa',
    correctedIast: 'nu',
    category: 'vowel-mismatch',
    noteZh: '原刻作 #SD-C9FD(ṇḍa)，据叠句「齲努齲努」订正为 khunu khunu',
  },
  {
    xmlId: 'pF28p0248b1801',
    clauseIndex: 2,
    zh: '體',
    siddhamRef: '#SD-A563',
    stoneIast: 'tha',
    correctedIast: 'thi',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A563(tha) 漏 i 符，据「畢㗚體吠曵」(pṛthivyai) 订正为 thi',
  },

  // === Verified Consonant Mismatches & Variant Overlays in F28n1071 ===
  {
    xmlId: 'pF28p0021a0801',
    clauseIndex: 33,
    zh: '計',
    siddhamRef: '#SD-B7D3',
    stoneIast: 'rha',
    correctedIast: 'ke',
    category: 'consonant-mismatch',
    noteZh: '原刻误作 #SD-B7D3(rha)，据叠句「束計尾束計」(śoke viśoke) 订正为 ke',
  },
  {
    xmlId: 'pF28p0025b1401',
    clauseIndex: 28,
    zh: '嚕',
    siddhamRef: '#SD-A440',
    stoneIast: 'ka',
    correctedIast: 'ru',
    category: 'consonant-mismatch',
    noteZh: '原刻误作 #SD-A440(ka)，据「祖嚕祖嚕」(curu curu) 订正为 ru',
  },
  {
    xmlId: 'pF28p0030b0901',
    clauseIndex: 10,
    zh: '𭰖',
    siddhamRef: '#SD-A5AF',
    stoneIast: 'ne',
    correctedIast: 'ti',
    category: 'consonant-mismatch',
    noteZh: '原刻误作 #SD-A5AF(ne)，据「扇旦麼𭰖蘇嚕跛也」(śāntamati surūpāya) 订正为 ti',
  },
  {
    xmlId: 'pF28p0037b1701',
    clauseIndex: 1,
    zh: '沫',
    siddhamRef: '#SD-A5B5',
    stoneIast: 'pa',
    correctedIast: 'ma',
    category: 'consonant-mismatch',
    noteZh: '原刻误作 #SD-A5B5(pa)，据「嚩日囉娑囉鉢囉沫㗚你寧」(vajrasārapramardini) 订正为 ma',
  },
  {
    xmlId: 'pF28p0068b1301',
    clauseIndex: 9,
    zh: '契',
    siddhamRef: '#SD-A5EB',
    stoneIast: 'me',
    correctedIast: 'khe',
    category: 'consonant-mismatch',
    noteZh: '原刻误作 #SD-A5EB(me)，据「薩嚩達磨路迦穆契」(sarvadharmalokamukhe) 订正为 khe',
  },
  {
    xmlId: 'pF28p0069a0601',
    clauseIndex: 310,
    zh: '怛曩',
    siddhamRef: '#SD-A4F3',
    stoneIast: 'ḍā',
    correctedIast: 'tnā',
    category: 'consonant-mismatch',
    noteZh: '原刻误作 #SD-A4F3(ḍā)，据「喇怛曩遏㗚唧櫱底」(ratnārcigate) 订正为 tnā',
  },
  {
    xmlId: 'pF28p0082a2501',
    clauseIndex: 10,
    zh: '特嚩',
    siddhamRef: '#SD-B7A3',
    stoneIast: 'rva',
    correctedIast: 'dhva',
    category: 'consonant-mismatch',
    noteZh: '原刻误作 #SD-B7A3(rva)，据汉音「特嚩(二合)」订正为 dhva',
  },
  {
    xmlId: 'pF28p0111b1601',
    clauseIndex: 12,
    zh: '戍',
    siddhamRef: '#SD-A5DD',
    stoneIast: 'bhu',
    correctedIast: 'śu',
    category: 'consonant-mismatch',
    noteZh: '原刻误作 #SD-A5DD(bhu)，据汉音「戍𠴞(蒲憾反)」(śubhaṃ，对照同经青颈大悲「輸𠴞阿薺琰」) 订正为 śu',
  },
  {
    xmlId: 'pF28p0162a1701',
    clauseIndex: 1,
    zh: '嚧',
    siddhamRef: '#SD-A5B1',
    stoneIast: 'no',
    correctedIast: 'ro',
    category: 'consonant-mismatch',
    noteZh: '原刻误作 #SD-A5B1(no)，据「賛拏摩賀嚧灑拏」(caṇḍamahāroṣaṇa) 订正为 ro',
  },
  {
    xmlId: 'pF28p0165a1201',
    clauseIndex: 32,
    zh: '沒囉',
    siddhamRef: '#SD-AAC2',
    stoneIast: 'pre',
    correctedIast: 'bra',
    category: 'consonant-mismatch',
    noteZh: '原刻误作 #SD-AAC2(pre)，据汉音「沒囉(二合)帝」订正为 bra',
  },
  {
    xmlId: 'pF28p0166b0201',
    clauseIndex: 14,
    zh: '寧曵',
    siddhamRef: '#SD-A7F5',
    stoneIast: 'dye',
    correctedIast: 'nye',
    category: 'consonant-mismatch',
    noteZh: '原刻误作 #SD-A7F5(dye)，据汉音「冐地孕誐娜娜寧曵」订正为 nye',
  },
  {
    xmlId: 'pF28p0166b0201',
    clauseIndex: 38,
    zh: '寧曵',
    siddhamRef: '#SD-A7F5',
    stoneIast: 'dye',
    correctedIast: 'nye',
    category: 'consonant-mismatch',
    noteZh: '原刻误作 #SD-A7F5(dye)，据「薩嚩耨齲跛舍麼寧曵」(sarvaduḥkhopaśamanye) 订正为 nye',
  },
  {
    xmlId: 'pF28p0184a2301',
    clauseIndex: 13,
    zh: '迦',
    siddhamRef: '#SD-C967',
    stoneIast: 'ṅku',
    correctedIast: 'kā',
    category: 'consonant-mismatch',
    noteZh: '原刻误作 #SD-C967(ṅku)，据「伊能迦哩養矩嚕」(idaṃ kāryaṃ kuru) 订正为 kā',
  },
  {
    xmlId: 'pF28p0185a2101',
    clauseIndex: 27,
    zh: '底㗚',
    siddhamRef: '#SD-AAC2',
    stoneIast: 'pre',
    correctedIast: 'tṛ',
    category: 'variant-overlay',
    noteZh: '石经以异文 preta 之 pre(#SD-AAC2) 叠注于「畢底㗚」(pitṛ) 上致生 pipre；据汉音订正为 tṛ',
  },
  {
    xmlId: 'pF28p0187b2401',
    clauseIndex: 26,
    zh: '尾孕',
    siddhamRef: '#SD-A571',
    stoneIast: 'di',
    correctedIast: 'viṃ',
    category: 'consonant-mismatch',
    noteZh: '原刻误作 #SD-A571(di)，据「阿瑟吒尾孕捨底南」(aṣṭāviṃśatīnāṃ) 订正为 viṃ',
  },
  {
    xmlId: 'pF28p0192a2601',
    clauseIndex: 307,
    zh: '尾孕',
    siddhamRef: '#SD-A670',
    stoneIast: 'ṣi',
    correctedIast: 'viṃ',
    category: 'consonant-mismatch',
    noteZh: '原刻误作 #SD-A670(ṣi)，据「阿瑟吒尾孕設底南」(aṣṭāviṃśatīnāṃ) 订正为 viṃ',
  },
  {
    xmlId: 'pF28p0192a2601',
    clauseIndex: 327,
    zh: '底野',
    siddhamRef: '#SD-CA56',
    stoneIast: 'nta',
    correctedIast: 'ntya',
    category: 'consonant-mismatch',
    noteZh: '原刻 #SD-CA56(nta) 漏 y 音，据「阿振底野麼攞跛囉羯囉麼」(acintyabalaparākrama) 订正为 ntya',
  },
  {
    xmlId: 'pF28p0197a1601',
    clauseIndex: 27,
    zh: '禁',
    siddhamRef: '#SD-A55B',
    stoneIast: 'tu',
    correctedIast: 'ku',
    category: 'consonant-mismatch',
    noteZh: '原刻误作 #SD-A55B(tu)，据「禁畔拏」(kumbhāṇḍa) 订正为 ku',
  },
  {
    xmlId: 'pF28p0034a0501',
    clauseIndex: 0,
    zh: '毗喻',
    siddhamRef: '#SD-B771',
    stoneIast: 'ryo',
    correctedIast: 'bhyo',
    category: 'consonant-mismatch',
    noteZh: '原刻误作 #SD-B771(ryo)，据汉音「曩莫薩嚩怛他櫱帝毗喻(二合、引)」(namaḥ sarvatathāgatebhyo) 订正为 bhyo',
  },
  {
    xmlId: 'pF28p0207b1701',
    clauseIndex: 22,
    zh: '唧',
    siddhamRef: '#SD-A559',
    stoneIast: 'ti',
    correctedIast: 'ci',
    category: 'consonant-mismatch',
    noteZh: '原刻误作 #SD-A559(ti)，据「曵計唧荅」(ye kecit) 订正为 ci',
  },
  {
    xmlId: 'pF28p0217b0901',
    clauseIndex: 3,
    zh: '左',
    siddhamRef: '#SD-E54E',
    stoneIast: 'ṇcu',
    correctedIast: 'ñca',
    category: 'vowel-mismatch',
    noteZh: '原刻误作 #SD-E54E(ṇcu)，据「櫱畔左」(garbhañca) 订正为 ñca',
  },
  {
    xmlId: 'pF28p0217b0901',
    clauseIndex: 5,
    zh: '底聿',
    siddhamRef: '#SD-A84C',
    stoneIast: 'nyu',
    correctedIast: 'tyu',
    category: 'consonant-mismatch',
    noteZh: '原刻误作 #SD-A84C(nyu)，据「鉢囉底聿荅半曩冩」(pratyutpannasya) 订正为 tyu',
  },
  {
    xmlId: 'pF28p0220b2101',
    clauseIndex: 132,
    zh: '拽',
    siddhamRef: '#SD-A5B5',
    stoneIast: 'pa',
    correctedIast: 'ya',
    category: 'consonant-mismatch',
    noteZh: '原刻误作 #SD-A5B5(pa)，据汉音「拽囉拽囉」订正为 ya',
  },
  {
    xmlId: 'pF28p0220b2101',
    clauseIndex: 144,
    zh: '補',
    siddhamRef: '#SD-E0B0',
    stoneIast: 'ddhāṃ',
    correctedIast: 'pu',
    category: 'consonant-mismatch',
    noteZh: '原刻误作 #SD-E0B0(ddhāṃ)，据汉音「補」订正为 pu',
  },

  // === Wave-2A Audit: 16 Newly Verified Errata on F28n1071_pF28p0006a1401 (15 Clauses) ===
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 25,
    zh: '底哩',
    siddhamRef: '#SD-CBE3',
    stoneIast: 'tṛ',
    correctedIast: 'tri',
    category: 'vowel-mismatch',
    noteZh: '原刻误作 #SD-CBE3(tṛ)，据「底哩(二合)補囉曩誐囉」(tripuranagara，三城) 订正为 tri',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 26,
    zh: '拏',
    siddhamRef: '#SD-A54C',
    stoneIast: 'ṇā',
    correctedIast: 'ṇa',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A54C(ṇā) 误加长音（汉文无「引」注），据「尾捺囉跛拏迦囉野」(vidrāpaṇakarāya) 订正为 ṇa',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 39,
    zh: '惹',
    siddhamRef: '#SD-E149',
    stoneIast: 'jja',
    correctedIast: 'ja',
    category: 'consonant-mismatch',
    noteZh: '原刻 #SD-E149(jja) 叠音衍误，据「櫱惹(自攞反)矩攞野」(gajakulāya，象部族) 订正为 ja',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 75,
    zh: '拏',
    siddhamRef: '#SD-A54C',
    stoneIast: 'ṇā',
    correctedIast: 'ṇa',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A54C(ṇā) 误加长音（汉文无「引」注），据「阿迦藍沒㗚底𢈔跛哩怛囉拏迦哩寅」(akālaṃ mṛtyuparitrāṇakarīṃ) 订正为 ṇa',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 131,
    zh: '拏',
    siddhamRef: '#SD-A54C',
    stoneIast: 'ṇā',
    correctedIast: 'ṇa',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A54C(ṇā) 误加长音（汉文无「引」注），据「乙㗚史誐拏鉢囉設娑跢野」(ṛṣigaṇapraśastāya) 订正为 ṇa',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 147,
    zh: '拏',
    siddhamRef: '#SD-A54C',
    stoneIast: 'ṇā',
    correctedIast: 'ṇa',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A54C(ṇā) 误加长音（汉文无「引」注），据「跛囉尾你野三薄乞灑拏(鼻)迦囉」(paravidyāsaṃbhakṣaṇakara) 订正为 ṇa',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 182,
    zh: '底哩',
    siddhamRef: '#SD-CBE3',
    stoneIast: 'tṛ',
    correctedIast: 'tri',
    category: 'vowel-mismatch',
    noteZh: '原刻误作 #SD-CBE3(tṛ)，据「底哩(二合)部嚩曩滿拏攞」(tribhuvanamaṇḍala，三界曼荼罗) 订正为 tri',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 256,
    zh: '拏',
    siddhamRef: '#SD-A54C',
    stoneIast: 'ṇā',
    correctedIast: 'ṇa',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A54C(ṇā) 误加长音（汉文无「引」注），据「麼底哩誐拏娑呬夜野」(mātṛgaṇasahīyāya) 订正为 ṇa',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 322,
    zh: '妳',
    siddhamRef: '#SD-A575',
    stoneIast: 'de',
    correctedIast: 'ḍe',
    category: 'consonant-mismatch',
    noteZh: '原刻 #SD-A575(de) 齿音混顶音，据「薩嚩櫱嚕妳毗藥癹吒」(sarva garuḍebhyaḥ phaṭ，大鹏金翅鸟) 订正为 ḍe',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 331,
    zh: '畔',
    siddhamRef: '#SD-CACC',
    stoneIast: 'mbha',
    correctedIast: 'mbhā',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-CACC(mbha) 漏长音，据「薩嚩禁畔妳毗藥癹吒」(sarva kumbhāṇḍebhyaḥ phaṭ，鸠槃荼) 订正为 mbhā',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 345,
    zh: '儗𩕳',
    siddhamRef: '#SD-B34B',
    stoneIast: 'gni',
    correctedIast: 'ginī',
    category: 'consonant-mismatch',
    noteZh: '原刻 #SD-B34B(gni) 省音形讹，据「拶咄薄儗𩕳(二合、引)毗藥癹吒」(caturbhaginībhyaḥ phaṭ，四姊妹天女；*bhagnī 义为破碎) 订正为 ginī',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 379,
    zh: '惹',
    siddhamRef: '#SD-B5ED',
    stoneIast: 'rja',
    correctedIast: 'jjā',
    category: 'consonant-mismatch',
    noteZh: '原刻 #SD-B5ED(rja) 误作 rja，据「沫惹(引)賀囉」(majjāhārā，食髓鬼；参同经第228句) 订正为 jjā',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 435,
    zh: '穰',
    siddhamRef: '#SD-A4B7',
    stoneIast: 'jā',
    correctedIast: 'ja',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A4B7(jā) 与下字「伽」长音错位，据「穰伽戍藍」(jaṅghāśūlaṃ，胫痛) 订正为 ja',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 435,
    zh: '伽',
    siddhamRef: '#SD-C9A9',
    stoneIast: 'ṅgha',
    correctedIast: 'ṅghā',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-C9A9(ṅgha) 漏长音，据「穰伽戍藍」(jaṅghāśūlaṃ，胫痛) 订正为 ṅghā',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 462,
    zh: '拏',
    siddhamRef: '#SD-A4F2',
    stoneIast: 'ḍa',
    correctedIast: 'ṇa',
    category: 'consonant-mismatch',
    noteZh: '原刻 #SD-A4F2(ḍa) 误刻顶塞音，据「夜嚩納嚩娜捨𢈔惹曩辮怛𭋸拏」(yāvaddvādaśayojanābhyantareṇa，十二由旬内具格) 订正为 ṇa',
  },
  {
    xmlId: 'pF28p0006a1401',
    clauseIndex: 474,
    zh: '䭾',
    siddhamRef: '#SD-A57C',
    stoneIast: 'dhā',
    correctedIast: 'dha',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A57C(dhā) 误加长音，据「吠囉嚩日囉䭾𭋸」(vera vajradhare，持金刚呼格) 订正为 dha',
  },

  // === Wave-2A Audit: 60 Newly Verified Fangshan DB1 <cb:tt> Errata (F28n1071 Corpus-Wide) ===
  // Group A: Siddhaṃ tt↔nt, jj↔ñj, dd↔d Stone-Carving Confusions (11)
  {
    xmlId: 'pF28p0003b1901',
    clauseIndex: 4,
    zh: '諦',
    siddhamRef: '#SD-CF5B',
    stoneIast: 'tte',
    correctedIast: 'nte',
    category: 'consonant-mismatch',
    noteZh: '原刻 #SD-CF5B(tte) 悉昙 tt/nt 形讹，据「扇諦難諦」(śānte dānte) 订正为 nte',
  },
  {
    xmlId: 'pF28p0014b1701',
    clauseIndex: 73,
    zh: '底',
    siddhamRef: '#SD-CF57',
    stoneIast: 'tti',
    correctedIast: 'nti',
    category: 'consonant-mismatch',
    noteZh: '原刻 #SD-CF57(tti) 悉昙 tt/nt 形讹，据「乳紇挽底」(juhvanti) 订正为 nti',
  },
  {
    xmlId: 'pF28p0021a0801',
    clauseIndex: 30,
    zh: '帝',
    siddhamRef: '#SD-CF5B',
    stoneIast: 'tte',
    correctedIast: 'nte',
    category: 'consonant-mismatch',
    noteZh: '原刻 #SD-CF5B(tte) 悉昙 tt/nt 形讹，据「櫱底叄麼底訖囒帝」(gatisamatikrānte) 订正为 nte',
  },
  {
    xmlId: 'pF28p0030a1001',
    clauseIndex: 7,
    zh: '帝',
    siddhamRef: '#SD-CF5B',
    stoneIast: 'tte',
    correctedIast: 'nte',
    category: 'consonant-mismatch',
    noteZh: '原刻 #SD-CF5B(tte) 悉昙 tt/nt 形讹，据「扇帝難帝」(śānte dānte) 订正为 nte',
  },
  {
    xmlId: 'pF28p0030b0901',
    clauseIndex: 41,
    zh: '多',
    siddhamRef: '#SD-CF55',
    stoneIast: 'tta',
    correctedIast: 'nta',
    category: 'consonant-mismatch',
    noteZh: '原刻 #SD-CF55(tta) 悉昙 tt/nt 形讹，据「婆挽多迦」(bhavantaka) 订正为 nta',
  },
  {
    xmlId: 'pF28p0031b2001',
    clauseIndex: 11,
    zh: '帝',
    siddhamRef: '#SD-CF5B',
    stoneIast: 'tte',
    correctedIast: 'nte',
    category: 'consonant-mismatch',
    noteZh: '原刻 #SD-CF5B(tte) 悉昙 tt/nt 形讹，据《无量光如来根本陀罗尼》「阿蜜㗚多尾訖囒帝」(amṛtavikrānte) 订正为 nte',
  },
  {
    xmlId: 'pF28p0053a1701',
    clauseIndex: 116,
    zh: '擔',
    siddhamRef: '#SD-E543',
    stoneIast: 'ttāṃ',
    correctedIast: 'ntāṃ',
    category: 'consonant-mismatch',
    noteZh: '原刻 #SD-E543(ttāṃ) 悉昙 tt/nt 形讹，据《大随求陀罗尼》「鉢里演擔」(paryantāṃ) 订正为 ntāṃ',
  },
  {
    xmlId: 'pF28p0184b1801',
    clauseIndex: 21,
    zh: '底孕',
    siddhamRef: '#SD-CF57',
    stoneIast: 'tti',
    correctedIast: 'ntiṃ',
    category: 'consonant-mismatch',
    noteZh: '原刻 #SD-CF57(tti) 悉昙 tt/nt 形讹且漏随韵，据「娑嚩悉底扇底孕始𠕀矩嚕」(svasti śāntiṃ śivaṃ kuru) 订正为 ntiṃ',
  },
  {
    xmlId: 'pF28p0220b2101',
    clauseIndex: 156,
    zh: '跢',
    siddhamRef: '#SD-CF56',
    stoneIast: 'ttā',
    correctedIast: 'ntā',
    category: 'consonant-mismatch',
    noteZh: '原刻 #SD-CF56(ttā) 悉昙 tt/nt 形讹，据「訥難跢南」(durdāntānāṃ) 订正为 ntā',
  },
  {
    xmlId: 'pF28p0045a0201',
    clauseIndex: 52,
    zh: '惹',
    siddhamRef: '#SD-E149',
    stoneIast: 'jja',
    correctedIast: 'ñja',
    category: 'consonant-mismatch',
    noteZh: '原刻 #SD-E149(jja) 漏前鼻音，据《七俱胝准提大身陀罗尼》「伴惹伴惹」(bhañja bhañja) 订正为 ñja',
  },
  {
    xmlId: 'pF28p0102a0601',
    clauseIndex: 836,
    zh: '你',
    siddhamRef: '#SD-E2C5',
    stoneIast: 'ddi',
    correctedIast: 'dī',
    category: 'consonant-mismatch',
    noteZh: '原刻 #SD-E2C5(ddi) 误叠且漏长音，据上下文须弥山/大海句「摩賀難你毗藥」(mahānadībhyaḥ，诸大河) 订正为 dī',
  },

  // Group B: Missing / Corrupted Vowel Mātrās & Fanqie-Proven Vowel Errata (32)
  {
    xmlId: 'pF28p0005a0801',
    clauseIndex: 13,
    zh: '親',
    siddhamRef: '#SD-E55A',
    stoneIast: 'cce',
    correctedIast: 'cchi',
    category: 'vowel-mismatch',
    noteZh: '原刻误作 #SD-E55A(cce)，据「親娜親娜」(chinda chinda) 订正为 cchi',
  },
  {
    xmlId: 'pF28p0014b1701',
    clauseIndex: 58,
    zh: '謨',
    siddhamRef: '#SD-E043',
    stoneIast: 'mu',
    correctedIast: 'mo',
    category: 'vowel-mismatch',
    noteZh: '原刻误作 #SD-E043(mu)，据《大佛顶心陀罗尼》「阿謨伽癹吒」(amogha phaṭ) 订正为 mo',
  },
  {
    xmlId: 'pF28p0021a0801',
    clauseIndex: 58,
    zh: '畢𭋸',
    siddhamRef: '#SD-DA44',
    stoneIast: 'pra',
    correctedIast: 'pre',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-DA44(pra) 漏 e 韵，据「薩嚩沒道畢𭋸史跢枲」(sarvabuddhapreṣitāsi) 订正为 pre',
  },
  {
    xmlId: 'pF28p0027b0701',
    clauseIndex: 7,
    zh: '祢',
    siddhamRef: '#SD-E4BA',
    stoneIast: 'bda',
    correctedIast: 'bde',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-E4BA(bda) 漏 e 韵，据「矩嚕矩嚕攝祢曩」(kuru kuru śabdena) 订正为 bde',
  },
  {
    xmlId: 'pF28p0030b0901',
    clauseIndex: 3,
    zh: '拏',
    siddhamRef: '#SD-A551',
    stoneIast: 'ṇe',
    correctedIast: 'ṇā',
    category: 'vowel-mismatch',
    noteZh: '原刻误作 #SD-A551(ṇe)，据「左囉拏(引)囉尾引娜也」(caraṇāravindāya) 订正为 ṇā',
  },
  {
    xmlId: 'pF28p0035a3201',
    clauseIndex: 0,
    zh: '屈𱽧',
    siddhamRef: '#SD-A6B4',
    stoneIast: 'kṣa',
    correctedIast: 'kṣu',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A6B4(kṣa) 漏 u 韵，据《净眼王如来陀罗尼》「曩莫室作屈𱽧跛哩戍䭾曩囉惹也」(namaś cakṣuḥpariśodhanarājāya) 订正为 kṣu',
  },
  {
    xmlId: 'pF28p0035b2201',
    clauseIndex: 2,
    zh: '瑟置',
    siddhamRef: '#SD-CD51',
    stoneIast: 'ṣṭe',
    correctedIast: 'ṣṭi',
    category: 'vowel-mismatch',
    noteZh: '原刻误作 #SD-CD51(ṣṭe)，据三叠句「底㗚瑟置抳」(tṛṣṭiṇi/dṛṣṭiṇi) 订正为 ṣṭi',
  },
  {
    xmlId: 'pF28p0052a1401',
    clauseIndex: 42,
    zh: '藝',
    siddhamRef: '#SD-C97B',
    stoneIast: 'ṅga',
    correctedIast: 'ṅge',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-C97B(ṅga) 漏 e 韵，据「阿僧藝」(asaṅge) 订正为 ṅge',
  },
  {
    xmlId: 'pF28p0059b1101',
    clauseIndex: 75,
    zh: '訥',
    siddhamRef: '#SD-A56F',
    stoneIast: 'da',
    correctedIast: 'du',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A56F(da) 漏 u 韵，据《随求大心陀罗尼》「薩嚩訥瑟吒屹囉賀喃」(sarva duṣṭa grahāṇāṃ) 订正为 du',
  },
  {
    xmlId: 'pF28p0059b1101',
    clauseIndex: 86,
    zh: '致',
    siddhamRef: '#SD-A4E0',
    stoneIast: 'ṭe',
    correctedIast: 'ṭi',
    category: 'vowel-mismatch',
    noteZh: '原刻误作 #SD-A4E0(ṭe)，据次句「底致𩕳」(tiṭini) 订正「底致」为 ṭi',
  },
  {
    xmlId: 'pF28p0085a2101',
    clauseIndex: 26,
    zh: '跓',
    siddhamRef: '#SD-CF6D',
    stoneIast: 'ṭṭa',
    correctedIast: 'ṭo',
    category: 'vowel-mismatch',
    noteZh: '原刻重抄前字 #SD-CF6D(ṭṭa)，据唐注「知固反、引」及马头观音句「計娑囉攃吒娑跓跛」(kesarasaṭāṭopa) 订正为 ṭo',
  },
  {
    xmlId: 'pF28p0086a1701',
    clauseIndex: 51,
    zh: '母',
    siddhamRef: '#SD-A5ED',
    stoneIast: 'mo',
    correctedIast: 'mū',
    category: 'vowel-mismatch',
    noteZh: '原刻误作 #SD-A5ED(mo)，据「步多誐拏娑母(引)賀」(bhūtagaṇasamūha) 订正为 mū',
  },
  {
    xmlId: 'pF28p0098a0401',
    clauseIndex: 3,
    zh: '𭰖',
    siddhamRef: '#SD-A572',
    stoneIast: 'dī',
    correctedIast: 'de',
    category: 'vowel-mismatch',
    noteZh: '原刻误作 #SD-A572(dī)，据「嚩囉嚩囉𭰖」(vara varade) 订正为 de',
  },
  {
    xmlId: 'pF28p0098a2001',
    clauseIndex: 16,
    zh: '毗喻',
    siddhamRef: '#SD-A87C',
    stoneIast: 'bhyu',
    correctedIast: 'bhyo',
    category: 'vowel-mismatch',
    noteZh: '原刻误作 #SD-A87C(bhyu)，据「薩嚩步帝毗喻」(sarvabhūtebhyo) 订正为 bhyo',
  },
  {
    xmlId: 'pF28p0102a0601',
    clauseIndex: 677,
    zh: '耨',
    siddhamRef: '#SD-A57A',
    stoneIast: 'daḥ',
    correctedIast: 'duḥ',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A57A(daḥ) 漏 u 韵，据「耨娑嚩鉢難訥𩕳蜜擔」(duḥsvapnaṃ durnimittaṃ) 订正为 duḥ',
  },
  {
    xmlId: 'pF28p0113a1901',
    clauseIndex: 134,
    zh: '麼',
    siddhamRef: '#SD-E043',
    stoneIast: 'mu',
    correctedIast: 'ma',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-E043(mu) 衍 u 韵，据《不空羂索大心陀罗尼》叠句「麼囉麼囉」(mara mara) 订正为 ma',
  },
  {
    xmlId: 'pF28p0131a0401',
    clauseIndex: 9,
    zh: '納瞢',
    siddhamRef: '#SD-B1E1',
    stoneIast: 'dmo',
    correctedIast: 'dmā',
    category: 'vowel-mismatch',
    noteZh: '原刻误作 #SD-B1E1(dmo)，据「底哩鉢納瞢(二合、引)藝」(tripadmāṅge) 订正为 dmā',
  },
  {
    xmlId: 'pF28p0142a0901',
    clauseIndex: 142,
    zh: '拏',
    siddhamRef: '#SD-E5A1',
    stoneIast: 'ṇu',
    correctedIast: 'ḍa',
    category: 'vowel-mismatch',
    noteZh: '原刻误作 #SD-E5A1(ṇu)，据「多拏曩」(tāḍana) 订正为 ḍa',
  },
  {
    xmlId: 'pF28p0144a2001',
    clauseIndex: 77,
    zh: '訥',
    siddhamRef: '#SD-A56F',
    stoneIast: 'da',
    correctedIast: 'du',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A56F(da) 漏 u 韵，据「薩嚩麼囉𩕳訥瑟吒鉢囉沫㗚娜迦」(duṣṭapramardaka) 订正为 du',
  },
  {
    xmlId: 'pF28p0156a1301',
    clauseIndex: 19,
    zh: '𭰖',
    siddhamRef: '#SD-E4BA',
    stoneIast: 'bda',
    correctedIast: 'bde',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-E4BA(bda) 漏 e 韵，据「枳理枳攞攝𭰖」(kilikilā śabde) 订正为 bde',
  },
  {
    xmlId: 'pF28p0156b1401',
    clauseIndex: 5,
    zh: '底拽',
    siddhamRef: '#SD-A7D9',
    stoneIast: 'tyi',
    correctedIast: 'tya',
    category: 'vowel-mismatch',
    noteZh: '原刻误作 #SD-A7D9(tyi)，据「薩嚩鉢囉底拽體計」(sarvapratyarthike) 订正为 tya',
  },
  {
    xmlId: 'pF28p0165a1201',
    clauseIndex: 19,
    zh: '沒',
    siddhamRef: '#SD-A5E5',
    stoneIast: 'ma',
    correctedIast: 'mu',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A5E5(ma) 漏 u 韵，据《地藏十轮经陀罗尼》「鉢囉枳孃三沒底囉拏」(prajñāsamuttīrṇa) 订正为 mu',
  },
  {
    xmlId: 'pF28p0177a1801',
    clauseIndex: 9,
    zh: '你',
    siddhamRef: '#SD-A577',
    stoneIast: 'do',
    correctedIast: 'dī',
    category: 'vowel-mismatch',
    noteZh: '原刻误作 #SD-A577(do)，据原注反切「寧揖反、引」及「你鉢多茗伽」(dīptamegha) 订正为 dī',
  },
  {
    xmlId: 'pF28p0191a2401',
    clauseIndex: 17,
    zh: '藝引',
    siddhamRef: '#SD-A45A',
    stoneIast: 'gi',
    correctedIast: 'ge',
    category: 'vowel-mismatch',
    noteZh: '原刻误作 #SD-A45A(gi)，据「半曩藝引捺囉」(pannagendra) 订正为 ge',
  },
  {
    xmlId: 'pF28p0200a2701',
    clauseIndex: 10,
    zh: '輸',
    siddhamRef: '#SD-A66A',
    stoneIast: 'śo',
    correctedIast: 'śu',
    category: 'vowel-mismatch',
    noteZh: '原刻误作 #SD-A66A(śo)，据「爍訖底戍攞跛囉輸播捨曷娑跢野」(paraśu，战斧) 订正为 śu',
  },
  {
    xmlId: 'pF28p0210b0601',
    clauseIndex: 80,
    zh: '你',
    siddhamRef: '#SD-CA74',
    stoneIast: 'nde',
    correctedIast: 'ndi',
    category: 'vowel-mismatch',
    noteZh: '原刻误作 #SD-CA74(nde)，据原注反切「𭰖以反」及「難你計濕嚩囉」(nandikeśvara) 订正为 ndi',
  },
  {
    xmlId: 'pF28p0220b2101',
    clauseIndex: 156,
    zh: '訥',
    siddhamRef: '#SD-A56F',
    stoneIast: 'da',
    correctedIast: 'du',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-A56F(da) 漏 u 韵，据「訥難跢南」(durdāntānāṃ) 订正为 du',
  },
  {
    xmlId: 'pF28p0220b2101',
    clauseIndex: 167,
    zh: '䛧',
    siddhamRef: '#SD-A5E7',
    stoneIast: 'mi',
    correctedIast: 'me',
    category: 'vowel-mismatch',
    noteZh: '原刻误作 #SD-A5E7(mi)，据「蘇䛧嚕」(sumeru，须弥山) 订正为 me',
  },
  {
    xmlId: 'pF28p0232b2101',
    clauseIndex: 16,
    zh: '輸',
    siddhamRef: '#SD-A66A',
    stoneIast: 'śo',
    correctedIast: 'śu',
    category: 'vowel-mismatch',
    noteZh: '原刻误作 #SD-A66A(śo)，据后接两句「摩賀輸虜 / 輸虜輸虜他」(mahāśulu / śulu śulu) 订正为 śu',
  },
  {
    xmlId: 'pF28p0236a2701',
    clauseIndex: 1,
    zh: '帝',
    siddhamRef: '#SD-CF57',
    stoneIast: 'tti',
    correctedIast: 'tte',
    category: 'vowel-mismatch',
    noteZh: '原刻误作 #SD-CF57(tti)，据后接叠句「底理蜜帝 / 壹理底理蜜帝」(tilimite / ilitilimite) 订正为 tte',
  },
  {
    xmlId: 'pF28p0243b1701',
    clauseIndex: 54,
    zh: '你',
    siddhamRef: '#SD-A575',
    stoneIast: 'de',
    correctedIast: 'di',
    category: 'vowel-mismatch',
    noteZh: '原刻误作 #SD-A575(de)，据《大辩才天女陀罗尼》「曵路計薩底野嚩你曩」(ye loke satyavādinaḥ) 订正为 di',
  },
  {
    xmlId: 'pF28p0245b0301',
    clauseIndex: 1,
    zh: '劫',
    siddhamRef: '#SD-A446',
    stoneIast: 'ke',
    correctedIast: 'ka',
    category: 'vowel-mismatch',
    noteZh: '原刻误作 #SD-A446(ke)，据「親娜劫播攞野」(chinda kapālāya) 订正为 ka',
  },

  // Group C: Consonant, bodhyaṅga, Phantom/Missing Anusvāra & strī/skṛ Errata (17)
  {
    xmlId: 'pF28p0016b1201',
    clauseIndex: 102,
    zh: '曩',
    siddhamRef: '#SD-A54B',
    stoneIast: 'ṇa',
    correctedIast: 'na',
    category: 'consonant-mismatch',
    noteZh: '原刻 #SD-A54B(ṇa) 误作顶鼻音，据「䭾曩娜」(dhanada) 订正为 na',
  },
  {
    xmlId: 'pF28p0043a2601',
    clauseIndex: 13,
    zh: '鼻',
    siddhamRef: '#SD-CAC3',
    stoneIast: 'mbī',
    correctedIast: 'mbhī',
    category: 'consonant-mismatch',
    noteZh: '原刻 #SD-CAC3(mbī) 漏送气 h，据《仁王般若陀罗尼》「儼鼻囉努囉嚩誐係」(gambhīrānuravagahe) 订正为 mbhī',
  },
  {
    xmlId: 'pF28p0090a0501',
    clauseIndex: 14,
    zh: '契',
    siddhamRef: '#SD-C9AA',
    stoneIast: 'ṅghā',
    correctedIast: 'ṅkhe',
    category: 'consonant-mismatch',
    noteZh: '原刻误作 #SD-C9AA(ṅghā)，据「僧契也素哩也」(saṃkhyeya sūrya) 订正为 ṅkhe',
  },
  {
    xmlId: 'pF28p0097b1401',
    clauseIndex: 15,
    zh: '枳',
    siddhamRef: '#SD-CF6F',
    stoneIast: 'ṭṭi',
    correctedIast: 'kki',
    category: 'consonant-mismatch',
    noteZh: '原刻误作 #SD-CF6F(ṭṭi)，据「摘枳吽𠺁」(ṭakki hūṃ jaḥ) 订正为 kki',
  },
  {
    xmlId: 'pF28p0102a0601',
    clauseIndex: 271,
    zh: '地孕',
    siddhamRef: '#SD-A57D',
    stoneIast: 'dhi',
    correctedIast: 'dhya',
    category: 'consonant-mismatch',
    noteZh: '原刻 #SD-A57D(dhi) 漏下加 y，据「冒地孕(二合)誐嚩底」(bodhyaṅgavati) 订正为 dhya',
  },
  {
    xmlId: 'pF28p0102a0601',
    clauseIndex: 904,
    zh: '底哩',
    siddhamRef: '#SD-E36E',
    stoneIast: 'strī',
    correctedIast: 'stri',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-E36E(strī) 误加长音，据「曩莫底哩穆佉野」(namas trimukhāya，三面) 订正为 stri',
  },
  {
    xmlId: 'pF28p0102a0601',
    clauseIndex: 905,
    zh: '底哩',
    siddhamRef: '#SD-E36E',
    stoneIast: 'strī',
    correctedIast: 'stri',
    category: 'vowel-mismatch',
    noteZh: '原刻 #SD-E36E(strī) 误加长音，据「曩莫底哩曩演曩野」(namas trinayanāya，三目) 订正为 stri',
  },
  {
    xmlId: 'pF28p0113a1901',
    clauseIndex: 109,
    zh: '旎',
    siddhamRef: '#SD-E5E3',
    stoneIast: 'ṇḍiṃ',
    correctedIast: 'ṇḍi',
    category: 'phantom-anusvara',
    noteZh: '原刻 #SD-E5E3(ṇḍiṃ) 衍随韵，据《不空羂索大心陀罗尼》「鉢囉底滿旎多設哩囉」(pratimaṇḍitaśarīra) 订正为 ṇḍi',
  },
  {
    xmlId: 'pF28p0113a1901',
    clauseIndex: 167,
    zh: '地孕',
    siddhamRef: '#SD-A57D',
    stoneIast: 'dhi',
    correctedIast: 'dhya',
    category: 'consonant-mismatch',
    noteZh: '原刻 #SD-A57D(dhi) 漏下加 y，据「麼攞冐地孕(二合)誐」(balabodhyaṅga) 订正为 dhya',
  },
  {
    xmlId: 'pF28p0120b0801',
    clauseIndex: 55,
    zh: '左',
    siddhamRef: '#SD-C9CD',
    stoneIast: 'ñja',
    correctedIast: 'ñca',
    category: 'consonant-mismatch',
    noteZh: '原刻误作 #SD-C9CD(ñja)，据「䭾囉抳滿蕩左矩嚕」(dhāraṇī bandhañca kuru) 订正为 ñca',
  },
  {
    xmlId: 'pF28p0126b1801',
    clauseIndex: 176,
    zh: '劒',
    siddhamRef: '#SD-A440',
    stoneIast: 'ka',
    correctedIast: 'kaṃ',
    category: 'consonant-mismatch',
    noteZh: '原刻 #SD-A440(ka) 漏随韵，据《不空羂索最胜明王陀罗尼》「鉢囉劒比野」(prakampya) 订正为 kaṃ',
  },
  {
    xmlId: 'pF28p0133b0201',
    clauseIndex: 92,
    zh: '地孕',
    siddhamRef: '#SD-A57D',
    stoneIast: 'dhi',
    correctedIast: 'dhya',
    category: 'consonant-mismatch',
    noteZh: '原刻 #SD-A57D(dhi) 漏下加 y，据「摩攞冐地孕(二合)誐播羯㗚灑迦」(balabodhyaṅgāpakarṣaka) 订正为 dhya',
  },
  {
    xmlId: 'pF28p0161b0501',
    clauseIndex: 10,
    zh: '祢',
    siddhamRef: '#SD-A84E',
    stoneIast: 'nye',
    correctedIast: 'nde',
    category: 'consonant-mismatch',
    noteZh: '原刻误作 #SD-A84E(nye)，据《圣大势至菩萨陀罗尼》「娑他曩𩕳史演祢」(sthānaniṣyande) 订正为 nde',
  },
  {
    xmlId: 'pF28p0184b1801',
    clauseIndex: 21,
    zh: '扇',
    siddhamRef: '#SD-B7AF',
    stoneIast: 'rśa',
    correctedIast: 'śā',
    category: 'consonant-mismatch',
    noteZh: '原刻误作 #SD-B7AF(rśa)，据「娑嚩悉底扇底孕始𠕀矩嚕」(svasti śāntiṃ śivaṃ kuru) 订正为 śā',
  },
  {
    xmlId: 'pF28p0192a2601',
    clauseIndex: 220,
    zh: '訖哩',
    siddhamRef: '#SD-E0E5',
    stoneIast: 'skṛ',
    correctedIast: 'kṛ',
    category: 'consonant-mismatch',
    noteZh: '原刻 #SD-E0E5(skṛ) 衍 s 音，据「戍婆訖哩瑳曩南」(śubhakṛtsnānāṃ，遍净天) 订正为 kṛ',
  },
  {
    xmlId: 'pF28p0197a1601',
    clauseIndex: 14,
    zh: '底孕',
    siddhamRef: '#SD-CA58',
    stoneIast: 'nti',
    correctedIast: 'tyaṃ',
    category: 'consonant-mismatch',
    noteZh: '原刻误作 #SD-CA58(nti)，据「捏底孕(二合)屹囉憾」(nityaṃ grahaṃ) 订正为 tyaṃ',
  },
  {
    xmlId: 'pF28p0210b0601',
    clauseIndex: 56,
    zh: '尾孕',
    siddhamRef: '#SD-A658',
    stoneIast: 'vi',
    correctedIast: 'viṃ',
    category: 'consonant-mismatch',
    noteZh: '原刻 #SD-A658(vi) 漏随韵，据「阿瑟吒尾孕(二合)設底」(aṣṭāviṃśatī) 订正为 viṃ',
  },
];

// Normalize variant gaiji spellings for robust errata lookup across scripts
function normalizeLookupZh(zh: string): string {
  return zh
    .replace(/\s+/g, '')
    .replace(/發/g, '癹')
    .replace(/齊/g, '𪘨')
    .replace(/隸/g, '𭋸')
    .trim();
}

function normalizeSiddhamRefs(refs: string | string[]): string {
  const arr = Array.isArray(refs) ? refs : refs.split('+');
  return arr
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => (r.startsWith('#') ? r : `#${r}`))
    .join('+');
}

// Pre-indexed map: `${xmlId}|${normZh}|${normRef}` -> CbetaTtErratum[]
const ERRATA_INDEX = new Map<string, CbetaTtErratum[]>();
for (const entry of CBETA_TT_CORRECTIONS) {
  const key = `${entry.xmlId}|${normalizeLookupZh(entry.zh)}|${normalizeSiddhamRefs(entry.siddhamRef)}`;
  const list = ERRATA_INDEX.get(key);
  if (list) list.push(entry);
  else ERRATA_INDEX.set(key, [entry]);
}

/**
 * Look up a curated CBETA XML `<cb:tt>` erratum by `(xmlId, zh, siddhamRefs, clauseIndex?)`.
 * Matches exact `clauseIndex` first, then ±1 tolerance (covering pre-coalesced XML header offsets
 * without bleeding across distinct nearby clauses such as `pF28p0006a1401` c25 `tripura` vs c28 `mātṛgaṇa`),
 * or returns the unique erratum when only one exists for `(xmlId, zh, siddhamRefs)`.
 */
export function lookupCbetaTtErratum(
  xmlId: string,
  zh: string,
  siddhamRefs: string | string[],
  clauseIndex?: number
): CbetaTtErratum | undefined {
  const key = `${xmlId}|${normalizeLookupZh(zh)}|${normalizeSiddhamRefs(siddhamRefs)}`;
  const hits = ERRATA_INDEX.get(key);
  if (!hits || hits.length === 0) return undefined;
  if (clauseIndex !== undefined) {
    const exact = hits.find((h) => h.clauseIndex === clauseIndex);
    if (exact) return exact;
    const near = hits.find((h) => Math.abs(h.clauseIndex - clauseIndex) <= 1);
    if (near) return near;
    return undefined;
  }
  return hits.length === 1 ? hits[0] : undefined;
}

/* ============================================================================
 * 2. General Phonological Sanity Guard (`isPlausibleTtForChinese`)
 * ========================================================================== */

type VowelFamily = 'A' | 'I' | 'U' | 'E' | 'O' | 'R' | 'L' | '?';

function getIastFinalVowelFamily(iast: string): VowelFamily {
  const core = iast
    .toLowerCase()
    .replace(/m\u0310|[ṃṁḥ]+$/g, '')
    .trim();
  const m = core.match(/(ai|au|ā|ī|ū|ṝ|ḹ|e|o|a|i|u|ṛ|ḷ)[^aeiouāīūṛṝḷḹ]*$/);
  if (!m) return '?';
  switch (m[1]) {
    case 'a':
    case 'ā':
      return 'A';
    case 'i':
    case 'ī':
      return 'I';
    case 'u':
    case 'ū':
      return 'U';
    case 'e':
    case 'ai':
      return 'E';
    case 'o':
    case 'au':
      return 'O';
    case 'ṛ':
    case 'ṝ':
      return 'R';
    case 'ḷ':
    case 'ḹ':
      return 'L';
    default:
      return '?';
  }
}

const STRICT_VOWEL_EXPECT: Record<string, ReadonlySet<VowelFamily>> = {
  // Unambiguous -i / -ī nuclear chars (allow I, E, or R for 哩/史)
  弭: new Set<VowelFamily>(['I']),
  尾: new Set<VowelFamily>(['I']),
  鼻: new Set<VowelFamily>(['I']),
  抳: new Set<VowelFamily>(['I', 'E']),
  𩕳: new Set<VowelFamily>(['I', 'E']),
  底: new Set<VowelFamily>(['I', 'E']),
  致: new Set<VowelFamily>(['I', 'E']),
  置: new Set<VowelFamily>(['I', 'E']),
  枳: new Set<VowelFamily>(['I']),
  企: new Set<VowelFamily>(['I']),
  棄: new Set<VowelFamily>(['I']),
  枲: new Set<VowelFamily>(['I']),
  徙: new Set<VowelFamily>(['I']),
  私: new Set<VowelFamily>(['I']),
  唧: new Set<VowelFamily>(['I']),
  尒: new Set<VowelFamily>(['I']),
  體: new Set<VowelFamily>(['I', 'E']),
  // Unambiguous -u / -ū / -o nuclear chars
  母: new Set<VowelFamily>(['U', 'O']),
  覩: new Set<VowelFamily>(['U', 'O']),
  都: new Set<VowelFamily>(['U', 'O']),
  嚕: new Set<VowelFamily>(['U', 'O']),
  魯: new Set<VowelFamily>(['U', 'O']),
  努: new Set<VowelFamily>(['U', 'O']),
  弩: new Set<VowelFamily>(['U', 'O']),
  補: new Set<VowelFamily>(['U', 'O']),
  布: new Set<VowelFamily>(['U', 'O']),
  普: new Set<VowelFamily>(['U', 'O']),
  蘇: new Set<VowelFamily>(['U', 'O']),
  素: new Set<VowelFamily>(['U', 'O']),
  輸: new Set<VowelFamily>(['U', 'O']),
  戍: new Set<VowelFamily>(['U', 'O']),
  塢: new Set<VowelFamily>(['U', 'O']),
  烏: new Set<VowelFamily>(['U', 'O']),
  鄔: new Set<VowelFamily>(['U', 'O']),
  虎: new Set<VowelFamily>(['U', 'O']),
  呼: new Set<VowelFamily>(['U', 'O']),
  護: new Set<VowelFamily>(['U', 'O']),
  乳: new Set<VowelFamily>(['U', 'O']),
  祖: new Set<VowelFamily>(['U', 'O']),
  醋: new Set<VowelFamily>(['U', 'O']),
  穆: new Set<VowelFamily>(['U', 'O']),
  木: new Set<VowelFamily>(['U', 'O']),
  目: new Set<VowelFamily>(['U', 'O']),
  吽: new Set<VowelFamily>(['U']),
  // Unambiguous -e / -ai nuclear chars (allow E, I)
  帝: new Set<VowelFamily>(['E', 'I']),
  閉: new Set<VowelFamily>(['E', 'I']),
  陛: new Set<VowelFamily>(['E', 'I']),
  銘: new Set<VowelFamily>(['E', 'I']),
  茗: new Set<VowelFamily>(['E', 'I']),
  迷: new Set<VowelFamily>(['E', 'I']),
  計: new Set<VowelFamily>(['E']),
  細: new Set<VowelFamily>(['E']),
  曬: new Set<VowelFamily>(['E']),
  吠: new Set<VowelFamily>(['E']),
  砌: new Set<VowelFamily>(['E', 'I']),
  // Unambiguous -o / -au nuclear chars
  謨: new Set<VowelFamily>(['O', 'U']),
  慕: new Set<VowelFamily>(['O', 'U']),
  冒: new Set<VowelFamily>(['O', 'U']),
  冐: new Set<VowelFamily>(['O', 'U']),
  嚧: new Set<VowelFamily>(['O', 'U']),
};

const PURE_VOWEL_ZH = new Set([
  '阿', '遏', '頞', '安', '暗', '闇', '唵', '伊', '壹', '醫', '夷', '以', '已',
  '鄔', '塢', '烏', '惡', '𢙣', '奧', '傲', '愛', '哀', '曀', '翳', '印', '因',
  '引', '優', '鬱', '郁', '咽', '噁', '婀', '噎', '瓔', '嗢', '汙', '污', '縊',
  '盎', '搵', '郃', '沃', '於', '于', '乙', '啞',
]);

const STRICT_VOWEL_INITIAL_ZH = new Set([
  '阿', '遏', '頞', '暗', '闇', '唵', '伊', '壹', '醫', '鄔', '塢', '烏', '奧', '愛', '曀', '翳',
]);

const SIBILANT_SINGLE_ZH = new Set([
  '娑', '蘇', '素', '薩', '悉', '私', '枲', '徙', '細', '西',
  '沙', '捨', '舍', '施', '始', '尸', '史', '室', '濕', '輸', '戍',
]);

const PURE_NASAL_CODA_MARKERS = new Set([
  '寅', '滛', '淫', '滛', '孕', '引', '翼', '唵', '吽', '𤚥', '鑁', '鍐', '南', '喃', '藍', '覽', '擔', '𫬠', '囕', '𭊥', '㰠',
]);

/**
 * General phonological sanity validator for a CBETA `<cb:tt>` pair `(zh, iast)`.
 * Catches severe vowel-family contradictions, pure-vowel↔consonant swaps (`吻->u`, `鄔->ba`),
 * sibilant mismatches (`娑->tsa`, `戍->bhu`), swallowed multi-syllable `<cb:tt>` (`𠸪乞义->ra`,
 * `訥澁鉢囉->du`), and malformed IAST (`?` / PUA).
 */
export function isPlausibleTtForChinese(
  zh: string,
  iast: string
): { ok: boolean; reason?: string } {
  const cleanZh = normalizeLookupZh(zh);
  const cleanIast = iast.trim();
  if (!cleanZh || !cleanIast) {
    return { ok: false, reason: 'empty-zh-or-iast' };
  }
  if (/[?？□]/.test(cleanIast)) {
    return { ok: false, reason: `corrupted-iast(${cleanIast})` };
  }
  const chars = Array.from(cleanZh);
  const low = cleanIast.toLowerCase().replace(/m\u0310/g, 'ṃ');
  const isVowelInitialIast = /^[aeiouāīūṛṝḷḹ]/.test(low);

  // 1. Consonant Chinese char mapped to pure-vowel IAST (e.g. 吻 -> u)
  if (isVowelInitialIast && !PURE_VOWEL_ZH.has(chars[0])) {
    return { ok: false, reason: `cons-zh-to-vowel-iast(${cleanZh}->${cleanIast})` };
  }
  // 2. Pure-vowel single Chinese char mapped to consonant IAST (e.g. 鄔 -> ba)
  if (chars.length === 1 && STRICT_VOWEL_INITIAL_ZH.has(chars[0]) && !isVowelInitialIast) {
    return { ok: false, reason: `vowel-zh-to-cons-iast(${cleanZh}->${cleanIast})` };
  }
  // 3. Sibilant single Chinese char mapped to non-sibilant-initial IAST (e.g. 娑 -> tsa, 戍 -> bhu)
  // Allow Fangshan rśa/ṅsa/ṅśa/ṅsi/ṅsā orthographic clusters which still contain s/ś/ṣ
  if (chars.length === 1 && SIBILANT_SINGLE_ZH.has(chars[0]) && !/^(?:[sśṣ]|r[sśṣ]|ṅ[sśṣ])/.test(low)) {
    return { ok: false, reason: `sibilant-zh-mismatch(${cleanZh}->${cleanIast})` };
  }
  // 4. Strict nuclear vowel-family check on final Chinese char (e.g. 乞讖弭 -> kṣma, 母 -> ma)
  const lastChar = chars[chars.length - 1];
  const expectedVowels = STRICT_VOWEL_EXPECT[lastChar];
  if (expectedVowels && !(lastChar === '弭' && /^my[aā]$/.test(low))) {
    const gotVf = getIastFinalVowelFamily(cleanIast);
    // Allow consonant-only halanta ṭ/k/t (e.g. 吒=ṭ, 迦=k) only outside this strict set
    if (gotVf !== '?' && !expectedVowels.has(gotVf)) {
      return {
        ok: false,
        reason: `vowel-family-mismatch(${cleanZh}->${cleanIast}, expected ${[...expectedVowels].join('/')}, got ${gotVf})`,
      };
    }
  }
  // 5. Swallowed multi-syllable Chinese (3+ chars or 2+ chars without vocalic ṛ / nasal coda)
  //    mapped to a single-consonant syllable (e.g. 𠸪乞义 -> ra, 訥澁鉢囉 -> du, 巘惹 -> gaṃ)
  if (chars.length >= 3) {
    const core = low.replace(/[ṃṁḥ]+$/, '');
    const onset = (core.match(/^([^aeiouāīūṛṝḷḹ]*)/) || ['', ''])[1];
    const consList = onset.match(/kh|gh|ch|jh|ṭh|ḍh|th|dh|ph|bh|./g) || [];
    if (consList.length <= 1 && !/[ṛṝḷḹ]/.test(core)) {
      return { ok: false, reason: `swallowed-multi-char(${cleanZh}->${cleanIast})` };
    }
  } else if (chars.length === 2 && !PURE_NASAL_CODA_MARKERS.has(chars[1]) && chars[1] !== '引') {
    const core = low.replace(/[ṃṁḥ]+$/, '');
    const onset = (core.match(/^([^aeiouāīūṛṝḷḹ]*)/) || ['', ''])[1];
    const consList = onset.match(/kh|gh|ch|jh|ṭh|ḍh|th|dh|ph|bh|./g) || [];
    if (consList.length <= 1 && !/[ṛṝḷḹ]/.test(core) && !/[kṭt]$/.test(core)) {
      return { ok: false, reason: `collapsed-erhe(${cleanZh}->${cleanIast})` };
    }
  }

  return { ok: true };
}

/**
 * Stricter filter for `cleanSingleCharTt` single-character frequency voting so corrupted
 * glyphs, variant overlays (`吻->u`), geminates (`計->kke`, `置->ṭṭi`, `𱽧->cchu`), conjuncts
 * (`瑟->ṣṭa`, `㗚->rdhna`, `𠕀->rva`), and phantom anusvāra/visarga (`旎->ṇḍīṃ`, `僕->bhuḥ`)
 * never poison fallback mappings for unannotated clauses.
 */
export function isCleanSingleCharVoteCandidate(zh: string, iast: string): boolean {
  const cleanZh = normalizeLookupZh(zh);
  if (Array.from(cleanZh).length !== 1) return false;
  if (!isPlausibleTtForChinese(cleanZh, iast).ok) return false;
  const low = iast.trim().toLowerCase().replace(/m\u0310/g, 'ṃ');
  // Disallow bare vowelless consonants, trailing visarga, geminate/conjunct onsets
  if (!/[aeiouāīūṛṝḷḹ]/.test(low)) return false;
  if (low.endsWith('ḥ')) return false;
  const core = low.replace(/[ṃṁ]+$/, '');
  const onset = (core.match(/^([^aeiouāīūṛṝḷḹ]*)/) || ['', ''])[1];
  const consList = onset.match(/kh|gh|ch|jh|ṭh|ḍh|th|dh|ph|bh|./g) || [];
  if (consList.length > 1) return false;
  return true;
}

/* ============================================================================
 * 3. Unified `#CB*` Gaiji Map (Resolving All Conflicts Between Scripts)
 * ========================================================================== */

/**
 * Complete unified CBETA `#CB*` gaiji map reconciling `repair-sanskrit-reconstructions.ts`
 * and `repair-siddham-and-corpus.ts`, plus the 6 previously unmapped IDs
 * (`CB09306`, `CB03270`, `CB21942`, `CB30548`, `CB04360`, `CB11466`).
 */
export const CB_MANUAL_GAIJI_UNIFIED: Record<string, string> = {
  // Mandatory test invariants in m2-tier1-databases.test.ts:
  CB08859: '你',
  CB00576: '𩕳',

  // Resolved script conflicts (standardized to `db1_fangshan.json` plainChineseText forms):
  CB10324: '癹', // [癹-几+口] -> 癹 (phaṭ)
  CB28910: '癹', // [揆-天+(口/又)] -> 癹 (phaṭ)
  CB22870: '𪘨', // [齒*(〦/米)] -> 𪘨 (ṭe in akaṭe/vikaṭe)
  CB28914: '𭋸', // [(口*黎)-(暴-(日/共))+(恭-共)] -> 𭋸 (re in底𭋸/必𭋸/嚩日𭋸)
  CB28908: '你', // [(侮-母+小)/也] -> 你 (di/dya)
  CB28907: '暴', // [日*(田/恭)] -> 暴

  // Core F28n1071 composition-only #CB* IDs (including previously dropped 4 F28 + 2 DB2 IDs):
  CB03270: '哩', // [口*(口/口)] -> 哩 (in 物哩二合 = vṛ)
  CB04360: '儞', // DB2 T21n1336_072 (5x)
  CB07669: '拏', // [去/(冗-几+手)] -> 拏 (ṇa)
  CB09306: '穰', // [蘘-(口*口)] -> 穰 (jāṃ, F28n1071 2x)
  CB11466: '跢', // DB2 T21n1336_208 (1x)
  CB16765: '薩', // [薩-產+(辛/工)] -> 薩 (sa/sarva)
  CB21942: '淫', // [婬-壬+(工/山)] -> 淫 (F28n1071 7x)
  CB22577: '戍', // [戒-廾+人] -> 戍 (śu/śo)
  CB23120: '羂', // [(网-ㄨ)/(紿-口+月)] -> 羂 (pāśa)
  CB28744: '幢', // 幢 (dhvaja)
  CB28895: '泮', // [口*泮] -> 泮 (phaṭ)
  CB28905: '帥', // [(耜-耒)*巿] -> 帥
  CB28909: '韈', // [革*薎] -> 韈 (va/cakravarti)
  CB28911: '鑁', // [鍐-凶+(离-禸)] -> 鑁 (vaṃ)
  CB28912: '爾', // 爾 (ji/ni)
  CB28915: '毘', // [口*毘] -> 毘 (vi/bi)
  CB30548: '鑑', // [鋻-又+(前-刖+一)] -> 鑑 (F28n1071 1x)

  // Additional composition-only CB IDs in F24/F27/F28 & Taishō:
  CB22058: '籠',
  CB06902: '冑',
  CB00560: '𡀔',
  CB01060: '叱',
  CB01211: '𠸪',
  CB01454: '吒',
  CB01655: '薩',
  CB01811: '𡀔',
  CB02494: '𭌆',
  CB02641: '嚩',
  CB03229: '𤚥',
  CB03363: '𠰢',
  CB03412: '𠺁',
  CB03639: '馱',
  CB04178: '𠻴',
  CB04192: '𠼝',
  CB04602: '囉',
  CB04861: '泮',
  CB05085: '𡁠',
  CB05434: '𡂖',
  CB06608: '吒',
  CB08504: '吒',
  CB13556: '𠰢',
  CB13619: '𠸪',
  CB13792: '曩',
  CB14042: '𡀔',
  CB15398: '啒',
  CB15426: '𠸪',
  CB15435: '哩',
  CB15499: '𡀔',
  CB15548: '吒',
  CB15678: '瑟',
  CB15725: '𤚥',
  CB15971: '嚕',
  CB16060: '𠰢',
  CB16130: '吽',
  CB16818: '囉',
  CB17830: '𡀔',
};

/* ============================================================================
 * 4. `cbeta_sanskrit.json` & `CBETA_GAIJI_MAP` Registry Patches
 * ========================================================================== */

export interface GaijiRegistryPatch {
  id: string;
  iast?: string;
  romanized?: string;
  siddhamUnicode?: string;
  uniComposed?: string;
  devanagari?: string;
  isPunctuation?: boolean;
  reason: string;
}

export const GAIJI_REGISTRY_PATCHES: Record<string, GaijiRegistryPatch> = {
  'SD-CDB1': {
    id: 'SD-CDB1',
    iast: 'sto',
    romanized: 'sto',
    siddhamUnicode: '𑖭𑖿𑖝𑖺',
    uniComposed: '&#x115AD;&#x115BF;&#x1159D;&#x115BA;',
    devanagari: 'स्तो',
    reason: 'cbeta_sanskrit.json had vowel sign E (U+115B8 ste) contradicting romanized "sto" (U+115BA)',
  },
  'RJ-CD7C': {
    id: 'RJ-CD7C',
    iast: 'ś',
    romanized: 'ś',
    siddhamUnicode: '𑖫𑖿',
    devanagari: 'श्',
    reason: 'Strip trailing uncertain "?" from CBETA romanized "ś?"',
  },
  'SD-D7C4': {
    id: 'SD-D7C4',
    iast: '',
    romanized: '',
    siddhamUnicode: '𑗂',
    devanagari: '।',
    isPunctuation: true,
    reason: 'Taishō Siddhaṃ clause punctuation/danda mark (18x in T19n0974B), not a phonetic syllable',
  },
};

/**
 * CBETA `#SD-*` IDs where `cbeta_sanskrit.json` emits combining candrabindu `m̐` (`U+0310`)
 * while CBETA XML `<charDecl>` uses standard IAST `ṃ`, causing DB1↔shard drift.
 */
export const CANDRABINDU_TO_ANUSVARA_IDS: ReadonlySet<string> = new Set([
  'SD-E060', // hum̐ -> huṃ
  'SD-E074', // om̐ -> oṃ
  'SD-E17C', // hūm̐ -> hūṃ
  'SD-E1BE', // mam̐ -> maṃ
  'SD-E4FE', // vām̐ -> vāṃ
]);
