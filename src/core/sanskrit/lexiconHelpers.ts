/**
 * src/core/sanskrit/lexiconHelpers.ts
 *
 * Lightweight zero-data Sanskrit token normalization and placeholder meaning
 * detection helpers shared across provenance checks, Theater boot, and the full
 * Sanskrit morphological lexicon (avoiding pulling the 577 KB lexicon dictionary
 * onto the initial Home / Theater critical path).
 */

const GEMINATE_AFTER_R_RE = /r(?:kk|gg|cc|jj|ṭṭ|ḍḍ|ṇṇ|tt|dd|nn|pp|bb|mm|yy|vv|śś|ṣṣ|ss)/;
const IMPOSSIBLE_NASAL_RE = /jṇ|[ṇn][cj]|ṅ[hśṣs]/;

export function normalizeSanskritToken(raw: string): string {
  let s = raw
    .toLowerCase()
    .replace(/m\u0310|ṃ\u0310|\u0310/g, 'ṃ')
    .replace(/[ṁ]/g, 'ṃ')
    .replace(/^'+/, 'a') // Initial avagraha ('mitābhāya -> amitābhāya)
    .replace(/'/g, 'a')
    .replace(/[^a-zāīūṛṝḷḹḻṅñṭḍṇśṣṃḥ]/g, '');

  if (!s) return '';

  // Normalize phonotactically impossible nasal clusters from CBETA/manuscript transcription (jṇ->jñ, ṇc/nc->ñc, ṅh/ṅś/ṅs->ṃh/ṃś/ṃs)
  if (IMPOSSIBLE_NASAL_RE.test(s)) {
    s = s
      .replace(/jṇ/g, 'jñ')
      .replace(/[ṇn]([cj])/g, 'ñ$1')
      .replace(/ṅ([hśṣs])/g, 'ṃ$1');
  }

  // Pāṇini 8.4.46: optional gemination of a consonant immediately after r (sarvva -> sarva, dharmma -> dharma, kīrtti -> kīrti, durgga -> durga)
  if (s.indexOf('r') !== -1 && GEMINATE_AFTER_R_RE.test(s)) {
    s = s.replace(/r([kgcjṭḍṇtdnpbmyvśṣs])\1/g, 'r$1');
  }

  return s;
}

export const PROVENANCE_PLACEHOLDER_RE =
  /^(?:出自|【GRETIL|【84000\s*权威咒义对译】|【第[一二三四五六七八九十]+.*品.*牛津大学\s*Gergely\s*Hidas|《.*》原典陀罗尼第\s*\d+\s*段|From\s+(?:CBETA|Taishō|Nepal\s+DSBC|DSBC|BuddhaNexus|SARIT|Gergely\s+Hidas|Cambridge|Vienna|ALL-NIBS|IDP|CEToM|ERC\s+DHARMA|Oxford\s+OCHS|Muktabodha|[^\n]*\(Verse\s+\d+\))|Extracted\s+directly\s+from|Sanskrit\s+mantra\/verse\s+extracted\s+from|Mantra\s+\d+\s+from\s+84000|Bibliotheca\s+Polyglotta\s*\(vid=|\[\s*Section\s+\d+.*Critical\s+Sanskrit\s+edition|Taishō\s+T\d+.*Dhāraṇī\s+Segment)/i;

export function isProvenancePlaceholderMeaning(meaning: string | undefined): boolean {
  if (!meaning || !meaning.trim()) return true;
  return PROVENANCE_PLACEHOLDER_RE.test(meaning.trim());
}
