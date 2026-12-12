/**
 * edge-lib/geoSearchCore.js
 *
 * Zero-dependency, bilingual CJK + Sanskrit + CBETA/Taishō multi-signal search core
 * for the Sarva-Dhāraṇī-Kośa (梵音宝典, https://sarvakosa.com) GEO Machine API.
 *
 * Compatible with Cloudflare Pages Functions (Workers runtime) and Node 22 (Vitest).
 */

import { CANONICAL_ORIGIN, encodePathSegment } from './geoAssetLoader.js';

/**
 * Curated Buddhist Traditional Chinese & Japanese Shinjitai -> Simplified Chinese folding pairs.
 * Format: alternating pairs [sourceChar, targetSimplifiedChar] for O(1) Map build and zero regex overhead.
 */
const TRAD_TO_SIMP_PAIRS =
  '經经呪咒觀观嚴严藥药師师蔵藏蓮莲華华彌弥羅罗薩萨懺忏禪禅淨净無无壽寿勝胜' +
  '寶宝篋箧廣广聖圣義义曇昙仏佛國国業业滅灭願愿萬万護护頂顶蓋盖傘伞準准極极' +
  '樂乐圓圆覺觉維维詰诘論论釋释門门聲声聞闻緣缘諦谛蘊蕴識识剛刚壇坛說说誦诵' +
  '讀读書书寫写講讲譯译註注錄录傳传記记類类編编語语詞词辭辞韻韵響响嘆叹讚赞' +
  '稱称禮礼養养齋斋儀仪軌轨隨随轉转輪轮動动運运進进還还達达過过遠远邊边際际' +
  '開开關关閉闭顯显隱隐祕秘諸诸眾众億亿數数種种積积豐丰滿满盡尽窮穷實实體体' +
  '質质處处煩烦惱恼礙碍難难災灾禍祸惡恶獄狱餓饿殺杀盜盗斷断離离捨舍靈灵驗验' +
  '應应變变飛飞騰腾龍龙鳳凤獅狮馬马鳥鸟魚鱼陰阴陽阳雲云電电風风燈灯燭烛爐炉' +
  '鐘钟鈴铃鏡镜劍剑鉢钵錫锡頭头額额齒齿髮发鬚须軀躯臟脏脈脉氣气愛爱歡欢慶庆' +
  '榮荣麗丽莊庄飾饰優优純纯潔洁與与為为於于從从來来歸归皈归復复當当會会對对' +
  '專专獨独雙双兩两個个這这時时節节歲岁歷历東东長长輕轻淺浅內内舊旧臺台漢汉' +
  '遼辽齊齐陳陈晉晋趙赵學学習习術术藝艺醫医療疗癒愈寧宁穩稳濟济脫脱親亲屬属' +
  '賢贤貴贵財财貧贫贈赠報报徳德穢秽跡迹烏乌芻刍膩腻縛缚囉啰嚕噜蘇苏嚧噜紇纥' +
  '盧卢毘毗罥羂鉤钩鎖锁瓔璎瑪玛瑠琉硨砗銀银銅铜鐵铁場场閣阁樓楼廟庙宮宫園园' +
  '樹树葉叶發发啟启請请問问辯辩銘铭權权頓顿漸渐眞真偽伪執执繫系證证徹彻見见' +
  '點点畫画圖图鑄铸繪绘繡绣織织錦锦緞缎絲丝絹绢紙纸筆笔冊册軸轴頁页設设備备' +
  '辦办營营興兴熾炽燒烧燼烬煙烟號号題题標标條条項项統统總总彙汇雜杂別别異异' +
  '餘余殘残闕缺補补續续訂订経经観观厳严薬药広广円圆覚觉釈释竜龙霊灵浄净';

/** @type {Map<string, string>} */
const CJK_FOLD_MAP = new Map();
for (let i = 0; i + 1 < TRAD_TO_SIMP_PAIRS.length; i += 2) {
  const from = TRAD_TO_SIMP_PAIRS[i];
  const to = TRAD_TO_SIMP_PAIRS[i + 1];
  if (from !== to) {
    CJK_FOLD_MAP.set(from, to);
  }
}

/**
 * Explicit Sanskrit/IAST fallback character map (complements NFD combining-mark stripping).
 */
const SANSKRIT_EXTRA_MAP = new Map([
  ['ā', 'a'],
  ['ī', 'i'],
  ['ū', 'u'],
  ['ś', 's'],
  ['ṣ', 's'],
  ['ṇ', 'n'],
  ['ñ', 'n'],
  ['ṅ', 'n'],
  ['ṃ', 'm'],
  ['ṁ', 'm'],
  ['ḥ', 'h'],
  ['ṛ', 'r'],
  ['ṝ', 'r'],
  ['ḷ', 'l'],
  ['ḹ', 'l'],
  ['ṭ', 't'],
  ['ḍ', 'd'],
  ['ḵ', 'k'],
  ['ḻ', 'l'],
]);

export const MERIT_SLUG_TO_TAG_ZH = Object.freeze({
  'karma-purification': '消业灭罪',
  'merit-wisdom': '增长福慧',
  'awakening-wisdom': '开智证悟',
  'wish-fulfillment': '满愿成就',
  'protection-warding': '息灾护身',
  'pureland-rebirth': '超度往生',
  'obstacle-removal': '伏魔除障',
  'longevity-healing': '延寿愈病',
});

export const MERIT_TAG_ZH_TO_SLUG = Object.freeze(
  Object.fromEntries(Object.entries(MERIT_SLUG_TO_TAG_ZH).map(([slug, tag]) => [tag, slug]))
);

/**
 * Folds Sanskrit/IAST diacritics to plain lowercase ASCII while preserving non-Latin scripts.
 *
 * @param {string} input
 * @returns {string}
 */
export function foldSanskrit(input) {
  const lower = String(input || '').toLowerCase();
  if (!lower) return '';
  let stripped = lower.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  let out = '';
  for (let i = 0; i < stripped.length; i++) {
    const ch = stripped[i];
    out += SANSKRIT_EXTRA_MAP.get(ch) || ch;
  }
  return out;
}

/**
 * Folds Buddhist Traditional Chinese & Japanese Shinjitai variants to Simplified Chinese.
 *
 * @param {string} input
 * @returns {string}
 */
export function foldBuddhistChinese(input) {
  const str = String(input || '');
  if (!str) return '';
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    out += CJK_FOLD_MAP.get(ch) || ch;
  }
  return out;
}

/**
 * Full bilingual search normalizer: Sanskrit diacritic folding + Buddhist CJK Trad/Simp folding
 * + whitespace normalization.
 *
 * @param {string} input
 * @returns {string}
 */
export function normalizeSearchText(input) {
  if (!input) return '';
  const folded = foldBuddhistChinese(foldSanskrit(String(input)));
  return folded
    .replace(/[\u3000\s]+/g, ' ')
    .replace(/[·•・《》〈〉「」『』【】（）()\[\]《》,;，；。、:："'`!?！？]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Normalizes a merit tag or merit slug into a canonical Simplified Chinese MERIT_TAGS value
 * (or returns the folded tag string if custom).
 *
 * @param {string} rawTag
 * @returns {string}
 */
export function normalizeMeritTag(rawTag) {
  const trimmed = String(rawTag || '').trim();
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(MERIT_SLUG_TO_TAG_ZH, lower)) {
    return MERIT_SLUG_TO_TAG_ZH[lower];
  }
  const folded = foldBuddhistChinese(trimmed);
  if (Object.prototype.hasOwnProperty.call(MERIT_TAG_ZH_TO_SLUG, folded)) {
    return folded;
  }
  return folded;
}

/**
 * Parses exact CBETA IDs (`T08n0251`, `X01n0001`, `F28n1071`, `T8n251`, `canon:T08n0251`)
 * and Taishō shorthands (`T251`, `T0251`, `Taisho 251`, `大正藏251`, `No. 251`) from a query.
 *
 * @param {string} rawQuery
 * @returns {{ cbetaId: string | null, taishoNum: string | null, taishoSuffix: string, isPureIdQuery: boolean }}
 */
export function parseCanonicalIdQuery(rawQuery) {
  const trimmed = String(rawQuery || '').trim();
  if (!trimmed) {
    return { cbetaId: null, taishoNum: null, taishoSuffix: '', isPureIdQuery: false };
  }

  // 1. Exact or embedded CBETA ID (e.g. T08n0251, X01n0001, F28n1071, T19n1022A, T8n251)
  const exactCbeta = trimmed.match(
    /^(?:canon:|canon-scripture-)?([A-Z]{1,2})(\d{1,3})n([A-Z]?)(\d{3,4})([a-zA-Z]?)$/i
  );
  if (exactCbeta) {
    const col = exactCbeta[1].toUpperCase();
    const vol = exactCbeta[2].padStart(2, '0');
    const numPrefix = exactCbeta[3].toUpperCase();
    const num = exactCbeta[4].padStart(4, '0');
    const suffix = exactCbeta[5].toUpperCase();
    return {
      cbetaId: `${col}${vol}n${numPrefix}${num}${suffix}`,
      taishoNum: col === 'T' && !numPrefix ? num : null,
      taishoSuffix: col === 'T' ? suffix : '',
      isPureIdQuery: true,
    };
  }

  // 2. Pure Taishō shorthand (T251, T0251, T.251, T 251, Taisho 251, 大正藏251, 大正251, No.251)
  const exactTaisho = trimmed.match(
    /^(?:(?:T|Taish[oō])[\s._-]*|大正藏?(?:第)?|No\.?\s*)(\d{1,4})([a-zA-Z])?(?:号|號)?$/i
  );
  if (exactTaisho) {
    return {
      cbetaId: null,
      taishoNum: exactTaisho[1].padStart(4, '0'),
      taishoSuffix: (exactTaisho[2] || '').toUpperCase(),
      isPureIdQuery: true,
    };
  }

  // 3. Embedded CBETA ID inside multi-word query (e.g. "心经 T08n0251")
  const embeddedCbeta = trimmed.match(/\b([A-Z]{1,2})(\d{2,3})n([A-Z]?)(\d{4})([a-zA-Z]?)\b/i);
  if (embeddedCbeta) {
    const col = embeddedCbeta[1].toUpperCase();
    const vol = embeddedCbeta[2].padStart(2, '0');
    const numPrefix = embeddedCbeta[3].toUpperCase();
    const num = embeddedCbeta[4].padStart(4, '0');
    const suffix = embeddedCbeta[5].toUpperCase();
    return {
      cbetaId: `${col}${vol}n${numPrefix}${num}${suffix}`,
      taishoNum: col === 'T' && !numPrefix ? num : null,
      taishoSuffix: col === 'T' ? suffix : '',
      isPureIdQuery: false,
    };
  }

  // 4. Embedded Taishō shorthand inside multi-word query (e.g. "心经 T251" or "大正藏251 心经")
  const embeddedTaisho = trimmed.match(
    /(?:(?:\bT|\bTaish[oō])[\s._-]*|大正藏?(?:第)?)(\d{2,4})([a-zA-Z])?(?:号|號)?\b/i
  );
  if (embeddedTaisho) {
    return {
      cbetaId: null,
      taishoNum: embeddedTaisho[1].padStart(4, '0'),
      taishoSuffix: (embeddedTaisho[2] || '').toUpperCase(),
      isPureIdQuery: false,
    };
  }

  return { cbetaId: null, taishoNum: null, taishoSuffix: '', isPureIdQuery: false };
}

/**
 * Extracts normalized search tokens (splitting whitespace/punctuation, keeping CJK spans intact).
 *
 * @param {string} normalized
 * @returns {string[]}
 */
function tokenizeQuery(normalized) {
  if (!normalized) return [];
  const rawParts = normalized.split(/[\s/_-]+/).filter(Boolean);
  const tokens = [];
  for (let i = 0; i < rawParts.length; i++) {
    const p = rawParts[i];
    if (!tokens.includes(p)) {
      tokens.push(p);
    }
  }
  return tokens;
}

/**
 * WeakMap cache of pre-normalized search records per loaded `geo-search-index` object,
 * enabling sub-5ms queries in Cloudflare Workers with zero memory leak across test fixtures.
 *
 * @type {WeakMap<object, any>}
 */
const preparedIndexCache = new WeakMap();

function extractTaishoNumFromIdOrNo(idStr, noStr) {
  const candidates = [idStr, noStr];
  for (let i = 0; i < candidates.length; i++) {
    const raw = String(candidates[i] || '').trim();
    if (!raw) continue;
    const mCbeta = raw.match(/T\d{2}n(\d{4})([a-zA-Z]?)/i);
    if (mCbeta) {
      return { num: mCbeta[1], suffix: (mCbeta[2] || '').toUpperCase() };
    }
    const mNo = raw.match(/(?:^|\b)(?:T\.?\s*|No\.?\s*)(\d{1,4})([a-zA-Z]?)\b/i);
    if (mNo) {
      return { num: mNo[1].padStart(4, '0'), suffix: (mNo[2] || '').toUpperCase() };
    }
  }
  return { num: null, suffix: '' };
}

function isPrimaryTaishoSutraId(idUpper) {
  const m = idUpper.match(/^T(\d{2})N/);
  if (!m) return false;
  const vol = Number.parseInt(m[1], 10);
  return vol >= 1 && vol <= 21;
}

function prepareSearchIndex(index, dharaniAliases) {
  if (!index || typeof index !== 'object') {
    return { topics: [], dharanis: [], sutras: [], glossary: [], merits: [] };
  }
  const aliasRef = dharaniAliases && typeof dharaniAliases === 'object' ? dharaniAliases : null;
  const existing = preparedIndexCache.get(index);
  if (existing && existing.aliasRef === aliasRef) return existing;

  const aliasById = new Map();
  const aliasBySlug = new Map();
  if (Array.isArray(aliasRef?.featured)) {
    for (let i = 0; i < aliasRef.featured.length; i++) {
      const a = aliasRef.featured[i];
      if (!a || typeof a !== 'object') continue;
      if (a.entryId) aliasById.set(String(a.entryId), a);
      if (a.slug) aliasBySlug.set(String(a.slug).toLowerCase(), a);
    }
  }

  const topics = (Array.isArray(index.topics) ? index.topics : []).map((t) => {
    const slug = String(t.slug || '');
    const titleZh = String(t.titleZh || '');
    const titleEn = String(t.titleEn || '');
    const titleSkt = t.sanskritTerm ? String(t.sanskritTerm) : '';
    const tldrZh = String(t.tldrZh || '');
    const tldrEn = String(t.tldrEn || '');
    const keywords = Array.isArray(t.keywords) ? t.keywords.map(String) : [];

    const normTitles = [
      normalizeSearchText(titleZh),
      normalizeSearchText(titleEn),
      normalizeSearchText(titleSkt),
      normalizeSearchText(slug.replace(/-/g, ' ')),
    ].filter(Boolean);
    const normKeywords = keywords.map(normalizeSearchText).filter(Boolean);
    const normBody = normalizeSearchText(`${tldrZh} ${tldrEn} ${keywords.join(' ')}`);
    const normAll = `${normTitles.join(' ')} ${normBody}`.trim();

    return {
      raw: t,
      slugLower: slug.toLowerCase(),
      normTitles,
      normKeywords,
      normBody,
      normAll,
      compactAll: normAll.replace(/\s+/g, ''),
      primaryLen: Math.max(1, (normTitles[0] || '').length),
    };
  });

  const dharanis = (Array.isArray(index.dharanis) ? index.dharanis : []).map((d) => {
    const id = String(d.id || '');
    const slug = d.slug ? String(d.slug) : '';
    const alias = aliasById.get(id) || (slug ? aliasBySlug.get(slug.toLowerCase()) : null) || null;
    const t = String(d.t || '');
    const tS = String(d.tS || t);
    const skt = d.skt ? String(d.skt) : '';
    const en = d.en ? String(d.en) : '';
    const no = [d.no, alias?.taishoNo, alias?.cbetaId].filter(Boolean).join(' ');
    const db = String(d.db || '');
    const taisho = extractTaishoNumFromIdOrNo(id, no);
    const cbetaMatch = `${alias?.cbetaId || ''} ${id} ${no}`.match(
      /\b([A-Z]{1,2}\d{2,3}n[A-Z]?\d{4}[a-zA-Z]?)\b/i
    );

    const aliasKeywords = [
      ...(Array.isArray(alias?.keywordsZh) ? alias.keywordsZh : []),
      ...(Array.isArray(alias?.keywordsEn) ? alias.keywordsEn : []),
    ].map(String);

    const normTitles = [
      alias?.titleZh ? normalizeSearchText(alias.titleZh) : '',
      normalizeSearchText(tS),
      t !== tS ? normalizeSearchText(t) : '',
      alias?.titleSkt ? normalizeSearchText(alias.titleSkt) : '',
      normalizeSearchText(skt),
      alias?.titleEn ? normalizeSearchText(alias.titleEn) : '',
      normalizeSearchText(en),
      slug ? normalizeSearchText(slug.replace(/-/g, ' ')) : '',
    ].filter(Boolean);
    const normKeywords = aliasKeywords.map(normalizeSearchText).filter(Boolean);
    const normBody = normalizeSearchText(
      `${no} ${db} ${id} ${alias?.tldrZh || ''} ${alias?.tldrEn || ''} ${aliasKeywords.join(' ')}`
    );
    const normAll = `${normTitles.join(' ')} ${normBody}`.trim();

    return {
      raw: d,
      alias,
      idLower: id.toLowerCase(),
      slugLower: slug.toLowerCase(),
      cbetaUpper: cbetaMatch ? cbetaMatch[1].toUpperCase() : '',
      taishoNum: taisho.num,
      taishoSuffix: taisho.suffix,
      normTitles,
      normKeywords,
      normBody,
      normAll,
      compactAll: normAll.replace(/\s+/g, ''),
      primaryLen: Math.max(1, (normTitles[0] || '').length),
    };
  });

  const sutras = (Array.isArray(index.sutras) ? index.sutras : []).map((s) => {
    const id = String(s.id || '');
    const idUpper = id.toUpperCase();
    const t = String(s.t || '');
    const tS = String(s.tS || t);
    const by = s.by ? String(s.by) : '';
    const bulei = String(s.bulei || '');
    const mt = Array.isArray(s.mt) ? s.mt.map(String) : [];
    const taisho = extractTaishoNumFromIdOrNo(id, '');

    const normTitles = [
      normalizeSearchText(tS),
      t !== tS ? normalizeSearchText(t) : '',
    ].filter(Boolean);
    const normBody = normalizeSearchText(`${id} ${by} ${bulei} ${mt.join(' ')}`);
    const normAll = `${normTitles.join(' ')} ${normBody}`.trim();

    return {
      raw: s,
      idUpper,
      idLower: id.toLowerCase(),
      isPrimaryTaisho: isPrimaryTaishoSutraId(idUpper),
      taishoNum: taisho.num,
      taishoSuffix: taisho.suffix,
      normTitles,
      normBody,
      normAll,
      compactAll: normAll.replace(/\s+/g, ''),
      primaryLen: Math.max(1, (normTitles[0] || '').length),
    };
  });

  const glossary = (Array.isArray(index.glossary) ? index.glossary : []).map((g) => {
    const slug = String(g.slug || '');
    const iast = String(g.iast || '');
    const zh = String(g.zh || '');
    const en = g.en ? String(g.en) : '';
    const cat = String(g.cat || '');

    const normTitles = [
      normalizeSearchText(iast),
      normalizeSearchText(zh),
      normalizeSearchText(en),
      normalizeSearchText(slug.replace(/-/g, ' ')),
    ].filter(Boolean);
    const normBody = normalizeSearchText(`${cat}`);
    const normAll = `${normTitles.join(' ')} ${normBody}`.trim();

    return {
      raw: g,
      slugLower: slug.toLowerCase(),
      normTitles,
      normBody,
      normAll,
      compactAll: normAll.replace(/\s+/g, ''),
      primaryLen: Math.max(1, (normTitles[0] || '').length),
    };
  });

  const merits = (Array.isArray(index.merits) ? index.merits : []).map((m) => {
    const slug = String(m.slug || '');
    const tagZh = String(m.tagZh || '');
    const titleZh = String(m.titleZh || '');
    const titleEn = String(m.titleEn || '');

    const normTitles = [
      normalizeSearchText(tagZh),
      normalizeSearchText(titleZh),
      normalizeSearchText(titleEn),
      normalizeSearchText(slug.replace(/-/g, ' ')),
    ].filter(Boolean);
    const normBody = '';
    const normAll = normTitles.join(' ').trim();

    return {
      raw: m,
      slugLower: slug.toLowerCase(),
      normTitles,
      normBody,
      normAll,
      compactAll: normAll.replace(/\s+/g, ''),
      primaryLen: Math.max(1, (normTitles[0] || '').length),
    };
  });

  const prepared = { aliasRef, topics, dharanis, sutras, glossary, merits };
  preparedIndexCache.set(index, prepared);
  return prepared;
}

/**
 * Scores a prepared record against the normalized query & tokens.
 * Hierarchy: exact ID/slug > exact title > exact keyword > title prefix/suffix > title substring
 * > secondary body substring > multi-token match.
 */
function scoreTextMatch(entry, qNorm, qCompact, tokens) {
  let score = 0;
  let titleMatched = false;

  const titles = entry.normTitles;
  for (let i = 0; i < titles.length; i++) {
    const title = titles[i];
    if (!title) continue;
    if (title === qNorm || (qCompact.length >= 2 && title.replace(/\s+/g, '') === qCompact)) {
      score = Math.max(score, 900);
      titleMatched = true;
      break;
    }
    if (title.startsWith(qNorm)) {
      score = Math.max(score, 620);
      titleMatched = true;
    } else if (qNorm.length >= 2 && title.endsWith(qNorm)) {
      score = Math.max(score, 610);
      titleMatched = true;
    } else if (title.includes(qNorm)) {
      const coverage = Math.min(1, qNorm.length / Math.max(1, title.length));
      score = Math.max(score, 460 + Math.round(coverage * 110));
      titleMatched = true;
    } else if (qCompact.length >= 2 && title.replace(/\s+/g, '').includes(qCompact)) {
      const coverage = Math.min(1, qCompact.length / Math.max(1, title.replace(/\s+/g, '').length));
      score = Math.max(score, 440 + Math.round(coverage * 90));
      titleMatched = true;
    }
  }

  // Exact keyword match (topics & flagship dharanis)
  if (entry.normKeywords && entry.normKeywords.length > 0) {
    for (let i = 0; i < entry.normKeywords.length; i++) {
      const kw = entry.normKeywords[i];
      if (kw === qNorm) {
        score = Math.max(score, 780);
        break;
      }
      if (kw.includes(qNorm) && qNorm.length >= 2) {
        score = Math.max(score, 420);
      }
    }
  }

  // Secondary field substring match
  if (score === 0 && entry.normBody && qNorm.length >= 2) {
    if (entry.normBody.includes(qNorm)) {
      score = 240;
    } else if (qCompact.length >= 3 && entry.compactAll.includes(qCompact)) {
      score = 210;
    }
  }

  // Multi-token scoring
  if (tokens.length >= 2) {
    let matched = 0;
    let titleTokenMatches = 0;
    const joinedTitles = titles.join(' ');
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (entry.normAll.includes(tok) || entry.compactAll.includes(tok)) {
        matched++;
        if (joinedTitles.includes(tok)) {
          titleTokenMatches++;
        }
      }
    }
    if (matched === tokens.length) {
      const multiScore = 300 + titleTokenMatches * 85 + matched * 40;
      score = Math.max(score, multiScore);
      if (titleTokenMatches > 0) titleMatched = true;
    } else if (matched > 0 && score === 0) {
      const ratio = matched / tokens.length;
      if (ratio >= 0.5) {
        score = Math.round(130 * ratio + titleTokenMatches * 35);
      }
    }
  }

  if (titleMatched && score > 0) {
    // Prefer canonical shorter titles over long sub-commentaries when equally matched
    const brevityBonus = Math.max(0, 36 - Math.min(36, entry.primaryLen));
    score += brevityBonus;
  }

  return score;
}

function buildTopicHit(entry, score) {
  const t = entry.raw;
  const slug = String(t.slug || '');
  const canonicalUrl = `${CANONICAL_ORIGIN}/topic/${encodePathSegment(slug)}`;
  const snippet = [t.tldrZh, t.tldrEn].filter(Boolean).join(' — ');
  return {
    type: 'topic',
    id: slug,
    slug,
    titleZh: String(t.titleZh || ''),
    titleEn: String(t.titleEn || ''),
    ...(t.sanskritTerm ? { titleSkt: String(t.sanskritTerm) } : {}),
    snippet,
    score,
    canonicalUrl,
    markdownUrl: `${canonicalUrl}.md`,
    spaUrl: `${CANONICAL_ORIGIN}/?search=${encodeURIComponent(String(t.titleZh || t.titleEn || slug))}`,
    citeApiUrl: `${CANONICAL_ORIGIN}/api/geo/entity?type=topic&id=${encodeURIComponent(slug)}`,
    entityApiUrl: `${CANONICAL_ORIGIN}/api/geo/entity?type=topic&id=${encodeURIComponent(slug)}`,
    provenance: {
      source: 'Sarva-Dhāraṇī-Kośa Pan-Buddhist Topic Hub',
      slug,
    },
  };
}

function buildDharaniHit(entry, score) {
  const d = entry.raw;
  const alias = entry.alias;
  const id = String(d.id || '');
  const slug = d.slug ? String(d.slug) : '';
  const pathKey = slug || encodePathSegment(id);
  const canonicalUrl = `${CANONICAL_ORIGIN}/dharani/${pathKey}`;
  const titleZh = String(alias?.titleZh || d.tS || d.t || '');
  const titleEn = String(alias?.titleEn || d.en || '');
  const titleSkt = String(alias?.titleSkt || d.skt || '');
  const snippetParts = [];
  if (alias?.tldrZh) {
    snippetParts.push(String(alias.tldrZh));
  } else {
    if (titleSkt) snippetParts.push(titleSkt);
    if (d.no) snippetParts.push(String(d.no));
    if (d.db) snippetParts.push(`DB: ${d.db}`);
    if (d.ch === 1) snippetParts.push('48kHz Sanskrit Neural Audio');
  }

  return {
    type: 'dharani',
    id,
    ...(slug ? { slug } : {}),
    titleZh,
    titleEn,
    ...(titleSkt ? { titleSkt } : {}),
    snippet: snippetParts.join(' · ') || titleZh,
    score,
    canonicalUrl,
    markdownUrl: `${canonicalUrl}.md`,
    spaUrl: `${CANONICAL_ORIGIN}/?dharani=${encodeURIComponent(id)}`,
    citeApiUrl: `${CANONICAL_ORIGIN}/api/geo/cite?id=${encodeURIComponent(slug || id)}`,
    entityApiUrl: `${CANONICAL_ORIGIN}/api/geo/entity?type=dharani&id=${encodeURIComponent(slug || id)}`,
    provenance: {
      source: String(d.db || 'Sarva-Dhāraṇī-Kośa Corpus'),
      ...(alias?.taishoNo || d.no ? { taishoNo: String(alias?.taishoNo || d.no) } : {}),
      ...(alias?.cbetaId ? { cbetaId: String(alias.cbetaId) } : {}),
      chantable: d.ch === 1,
      flagship: Boolean(slug),
    },
  };
}

function buildSutraHit(entry, score) {
  const s = entry.raw;
  const id = String(s.id || '');
  const canonicalUrl = `${CANONICAL_ORIGIN}/sutra/${encodePathSegment(id)}`;
  const titleZh = String(s.tS || s.t || id);
  const snippetParts = [`CBETA ${id}`];
  if (s.by) snippetParts.push(String(s.by));
  if (s.bulei) snippetParts.push(String(s.bulei));
  if (Array.isArray(s.mt) && s.mt.length > 0) snippetParts.push(`功德: ${s.mt.join('、')}`);

  return {
    type: 'sutra',
    id,
    titleZh,
    titleEn: `CBETA ${id}${s.tS && s.tS !== id ? ` (${s.tS})` : ''}`,
    snippet: snippetParts.join(' · '),
    score,
    canonicalUrl,
    markdownUrl: `${canonicalUrl}.md`,
    spaUrl: `${CANONICAL_ORIGIN}/?sutra=${encodeURIComponent(id)}`,
    citeApiUrl: `${CANONICAL_ORIGIN}/api/geo/cite?id=${encodeURIComponent(id)}`,
    entityApiUrl: `${CANONICAL_ORIGIN}/api/geo/entity?type=sutra&id=${encodeURIComponent(id)}`,
    provenance: {
      source: 'CBETA Complete Buddhist Canon',
      cbetaId: id,
      bulei: String(s.bulei || ''),
      ...(s.by ? { translator: String(s.by) } : {}),
      hasVerifiedMerits: Boolean(s.hm),
      ...(Array.isArray(s.mt) && s.mt.length > 0 ? { meritTags: s.mt } : {}),
    },
  };
}

function buildGlossaryHit(entry, score) {
  const g = entry.raw;
  const slug = String(g.slug || '');
  const canonicalUrl = `${CANONICAL_ORIGIN}/glossary/${encodePathSegment(slug)}`;
  const titleZh = String(g.zh || '');
  const titleEn = String(g.en || '');
  const titleSkt = String(g.iast || '');
  const snippet = [titleSkt, titleZh, titleEn, g.cat ? `[${g.cat}]` : '']
    .filter(Boolean)
    .join(' · ');

  return {
    type: 'glossary',
    id: slug,
    slug,
    titleZh,
    titleEn,
    ...(titleSkt ? { titleSkt } : {}),
    snippet,
    score,
    canonicalUrl,
    markdownUrl: `${canonicalUrl}.md`,
    spaUrl: `${CANONICAL_ORIGIN}/?search=${encodeURIComponent(titleSkt || titleZh || slug)}`,
    citeApiUrl: `${CANONICAL_ORIGIN}/api/geo/entity?type=glossary&id=${encodeURIComponent(slug)}`,
    entityApiUrl: `${CANONICAL_ORIGIN}/api/geo/entity?type=glossary&id=${encodeURIComponent(slug)}`,
    provenance: {
      source: 'Sanskrit & Quadrilingual Buddhist Lexicon',
      category: String(g.cat || 'lexicon'),
    },
  };
}

function buildMeritHit(entry, score) {
  const m = entry.raw;
  const slug = String(m.slug || '');
  const tagZh = String(m.tagZh || '');
  const canonicalUrl = `${CANONICAL_ORIGIN}/merits/${encodePathSegment(slug)}`;
  const count = Number(m.count || 0);

  return {
    type: 'merit',
    id: slug,
    slug,
    titleZh: String(m.titleZh || tagZh),
    titleEn: String(m.titleEn || slug),
    snippet: `${tagZh} · ${count} 部原典核验经咒 (MERIT-SPEC v4.0)`,
    score,
    canonicalUrl,
    markdownUrl: `${canonicalUrl}.md`,
    spaUrl: `${CANONICAL_ORIGIN}/?merit=${encodeURIComponent(tagZh || slug)}`,
    citeApiUrl: `${CANONICAL_ORIGIN}/api/geo/cite?tag=${encodeURIComponent(tagZh || slug)}`,
    entityApiUrl: `${CANONICAL_ORIGIN}/api/geo/entity?type=merit&id=${encodeURIComponent(slug)}`,
    provenance: {
      source: 'MERIT-SPEC v4.0 Verified Quotes Index',
      tagZh,
      verifiedTextCount: count,
    },
  };
}

/**
 * Normalizes the `type` search parameter into one of the canonical values or `null` if invalid.
 *
 * @param {string | null | undefined} rawType
 * @returns {'all' | 'topic' | 'dharani' | 'sutra' | 'glossary' | 'merit' | null}
 */
export function normalizeSearchType(rawType) {
  const value = String(rawType || 'all').trim().toLowerCase();
  if (!value || value === 'all') return 'all';
  const map = {
    topic: 'topic',
    topics: 'topic',
    dharani: 'dharani',
    dharanis: 'dharani',
    mantra: 'dharani',
    mantras: 'dharani',
    sutra: 'sutra',
    sutras: 'sutra',
    canon: 'sutra',
    glossary: 'glossary',
    lexicon: 'glossary',
    term: 'glossary',
    terms: 'glossary',
    merit: 'merit',
    merits: 'merit',
  };
  return map[value] || null;
}

/**
 * Executes multi-signal bilingual search over `/seo/geo-search-index.json.gz`.
 *
 * @param {any} index Loaded `/seo/geo-search-index.json.gz` payload
 * @param {{ q: string, type?: string, limit?: number }} options
 */
export function searchGeoIndex(index, options) {
  const rawQuery = String(options?.q || '').trim();
  const type = normalizeSearchType(options?.type) || 'all';
  const limit = Math.max(1, Math.min(30, Number.parseInt(String(options?.limit ?? 10), 10) || 10));

  const qNorm = normalizeSearchText(rawQuery);
  const qLower = rawQuery.toLowerCase();
  const qCompact = qNorm.replace(/\s+/g, '');
  const tokens = tokenizeQuery(qNorm);
  const parsedId = parseCanonicalIdQuery(rawQuery);

  if (!qNorm && !parsedId.cbetaId && !parsedId.taishoNum) {
    return {
      query: rawQuery,
      normalizedQuery: '',
      detectedCanonicalId: null,
      type,
      limit,
      totalMatches: 0,
      results: [],
    };
  }

  const prepared = prepareSearchIndex(index, options?.dharaniAliases);
  const scored = [];

  // 1. Topics
  if (type === 'all' || type === 'topic') {
    for (let i = 0; i < prepared.topics.length; i++) {
      const entry = prepared.topics[i];
      let score = 0;
      if (entry.slugLower === qLower) {
        score = 1200;
      } else {
        score = scoreTextMatch(entry, qNorm, qCompact, tokens);
      }
      if (score > 0) {
        score += 45; // Editorial authority boost
        scored.push({ kind: 'topic', entry, score });
      }
    }
  }

  // 2. Merit categories
  if (type === 'all' || type === 'merit') {
    for (let i = 0; i < prepared.merits.length; i++) {
      const entry = prepared.merits[i];
      let score = 0;
      if (entry.slugLower === qLower) {
        score = 1200;
      } else {
        score = scoreTextMatch(entry, qNorm, qCompact, tokens);
      }
      if (score > 0) {
        score += 40;
        scored.push({ kind: 'merit', entry, score });
      }
    }
  }

  // 3. Dharanis
  if (type === 'all' || type === 'dharani') {
    for (let i = 0; i < prepared.dharanis.length; i++) {
      const entry = prepared.dharanis[i];
      let score = 0;

      if (entry.idLower === qLower || (entry.slugLower && entry.slugLower === qLower)) {
        score = 1220;
      } else {
        if (parsedId.cbetaId && entry.cbetaUpper === parsedId.cbetaId.toUpperCase()) {
          score = Math.max(score, 920);
        } else if (
          parsedId.taishoNum &&
          entry.taishoNum === parsedId.taishoNum &&
          (!parsedId.taishoSuffix || entry.taishoSuffix === parsedId.taishoSuffix)
        ) {
          score = Math.max(score, 820);
        }

        const textScore = scoreTextMatch(entry, qNorm, qCompact, tokens);
        score = Math.max(score, textScore);
      }

      if (score > 0) {
        if (entry.slugLower) score += 95; // Flagship alias boost
        if (entry.raw.ch === 1) score += 30; // Chantable Sanskrit audio boost
        scored.push({ kind: 'dharani', entry, score });
      }
    }
  }

  // 4. Sutras (CBETA Canon)
  if (type === 'all' || type === 'sutra') {
    const targetCbetaUpper = parsedId.cbetaId ? parsedId.cbetaId.toUpperCase() : '';
    for (let i = 0; i < prepared.sutras.length; i++) {
      const entry = prepared.sutras[i];
      let score = 0;

      if (
        entry.idLower === qLower ||
        (targetCbetaUpper && entry.idUpper === targetCbetaUpper)
      ) {
        score = 1260;
      } else if (
        parsedId.taishoNum &&
        entry.taishoNum === parsedId.taishoNum &&
        (!parsedId.taishoSuffix || entry.taishoSuffix === parsedId.taishoSuffix)
      ) {
        score = 980;
        if (entry.taishoSuffix && !parsedId.taishoSuffix && entry.taishoSuffix !== 'A') {
          score -= 15;
        }
      }

      if (score < 1200) {
        const textScore = scoreTextMatch(entry, qNorm, qCompact, tokens);
        score = Math.max(score, textScore);
      }

      if (score > 0) {
        if (entry.isPrimaryTaisho) score += 50; // Primary Taishō canonical sūtra/tantra boost (T01–T21)
        if (entry.raw.hm) score += 35; // Verified MERIT-SPEC v4.0 authority boost
        if (Array.isArray(entry.raw.mt) && entry.raw.mt.length > 0) score += 10;
        scored.push({ kind: 'sutra', entry, score });
      }
    }
  }

  // 5. Glossary
  if (type === 'all' || type === 'glossary') {
    for (let i = 0; i < prepared.glossary.length; i++) {
      const entry = prepared.glossary[i];
      let score = 0;
      if (entry.slugLower === qLower) {
        score = 1150;
      } else {
        score = scoreTextMatch(entry, qNorm, qCompact, tokens);
      }
      if (score > 0) {
        if (entry.normTitles[0] === qNorm || entry.normTitles[1] === qNorm) {
          score += 35;
        }
        scored.push({ kind: 'glossary', entry, score });
      }
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.entry.primaryLen - b.entry.primaryLen;
  });

  const top = scored.slice(0, limit).map((item) => {
    switch (item.kind) {
      case 'topic':
        return buildTopicHit(item.entry, item.score);
      case 'dharani':
        return buildDharaniHit(item.entry, item.score);
      case 'sutra':
        return buildSutraHit(item.entry, item.score);
      case 'glossary':
        return buildGlossaryHit(item.entry, item.score);
      case 'merit':
        return buildMeritHit(item.entry, item.score);
      default:
        return buildTopicHit(item.entry, item.score);
    }
  });

  return {
    query: rawQuery,
    normalizedQuery: qNorm,
    detectedCanonicalId:
      parsedId.cbetaId ||
      (parsedId.taishoNum ? `T*n${parsedId.taishoNum}${parsedId.taishoSuffix}` : null),
    type,
    limit,
    totalMatches: scored.length,
    results: top,
  };
}
