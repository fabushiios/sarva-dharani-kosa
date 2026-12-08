/**
 * src/core/search/invertedIndex.ts
 *
 * High-performance, 100%-lossless hybrid inverted n-gram index + bounded LRU cache.
 *
 * Design:
 * - Flat 46,656-slot array for ASCII alnum 3-grams (`a-z0-9` -> `v0*1296 + v1*36 + v2`)
 *   with ZERO hash-table lookups and ZERO boxing.
 * - Flat 1,296-slot array for ASCII alnum 2-grams (`v0*36 + v1`) so 2-char ASCII queries
 *   (e.g. `om`, `t1`, `db`) also resolve via postings.
 * - Integer-keyed `Map<number, PostingList>` for CJK BMP (`0x2E80..0x9FFF`, `0xF900..0xFAFF`)
 *   and Tibetan (`0x0F00..0x0FFF`) 2-grams (`c0 * 65536 + c1`).
 * - Selective CJK 1-gram `Map<number, PostingList>` capped by saturation so rare/medium 1-char
 *   CJK queries (e.g. "楞", "伞", "箧") resolve in O(1) while stop-chars ("大", "经") saturate cleanly.
 * - Stop-gram saturation cap (`SATURATED` sentinel): ultra-common grams never allocate huge
 *   posting lists; during queries `SATURATED` grams are skipped safely, and if ALL query grams
 *   are saturated (or none extractable), queries return `null` so callers fall back to exact scan
 *   — guaranteeing 100% lossless recall.
 */

export type PostingList = number[] | Uint32Array;

const ASCII_3GRAM_SLOTS = 36 * 36 * 36; // 46,656
const ASCII_2GRAM_SLOTS = 36 * 36; // 1,296

// Tagged integer key namespaces (safe integers < 2^53)
const KEY_TAG_ASCII3 = 0x100000000; // + 0..46655
const KEY_TAG_ASCII2 = 0x200000000; // + 0..1295
const KEY_TAG_CJK1 = 0x300000000;   // + 0..65535
// Un-tagged 0..0xFFFFFFFF = CJK/Tibetan 2-gram (c0 * 65536 + c1)

const EMPTY_DOCS: number[] = [];
const SATURATED: number[] = [];

// ASCII charCode (0..127) -> 0..35 (0-9 => 0..9, a-z/A-Z => 10..35), -1 otherwise
const ALNUM_CODE = new Int8Array(128).fill(-1);
for (let c = 48; c <= 57; c++) ALNUM_CODE[c] = c - 48;
for (let c = 97; c <= 122; c++) ALNUM_CODE[c] = c - 97 + 10;
for (let c = 65; c <= 90; c++) ALNUM_CODE[c] = c - 65 + 10;

function isIndexable2GramChar(code: number): boolean {
  return (
    (code >= 0x2e80 && code < 0xa000) ||
    (code >= 0x0f00 && code < 0x1000) ||
    (code >= 0xf900 && code <= 0xfaff)
  );
}

function isIndexable1GramCjk(code: number): boolean {
  return (
    (code >= 0x3400 && code < 0xa000) ||
    (code >= 0xf900 && code <= 0xfaff)
  );
}

/**
 * Extracts lossless gram keys from a normalized substring needle.
 * Returns `null` if no indexable gram can be extracted (caller must treat as unconstrained).
 */
export function extractQueryGrams(needle: string, maxGrams = 14): number[] | null {
  const len = needle.length;
  if (len === 0) return null;

  if (len === 1) {
    const c0 = needle.charCodeAt(0);
    if (isIndexable1GramCjk(c0)) {
      return [KEY_TAG_CJK1 + c0];
    }
    return null;
  }

  const grams: number[] = [];
  let hasAscii3 = false;
  let firstAscii2 = -1;

  for (let i = 0; i < len; i++) {
    const c0 = needle.charCodeAt(i);
    if (c0 < 128) {
      const v0 = ALNUM_CODE[c0];
      if (v0 >= 0 && i + 1 < len) {
        const c1 = needle.charCodeAt(i + 1);
        if (c1 < 128) {
          const v1 = ALNUM_CODE[c1];
          if (v1 >= 0) {
            if (i + 2 < len) {
              const c2 = needle.charCodeAt(i + 2);
              if (c2 < 128) {
                const v2 = ALNUM_CODE[c2];
                if (v2 >= 0) {
                  hasAscii3 = true;
                  const key = KEY_TAG_ASCII3 + v0 * 1296 + v1 * 36 + v2;
                  if (!grams.includes(key)) grams.push(key);
                  continue;
                }
              }
            }
            if (!hasAscii3 && firstAscii2 === -1) {
              firstAscii2 = KEY_TAG_ASCII2 + v0 * 36 + v1;
            }
          }
        }
      }
    } else if (isIndexable2GramChar(c0) && i + 1 < len) {
      const c1 = needle.charCodeAt(i + 1);
      if (isIndexable2GramChar(c1)) {
        const key = c0 * 65536 + c1;
        if (!grams.includes(key)) grams.push(key);
      }
    }
  }

  if (grams.length === 0) {
    if (firstAscii2 !== -1) {
      return [firstAscii2];
    }
    // Single CJK char embedded with punctuation/spaces (e.g. "大 ")
    for (let i = 0; i < len; i++) {
      const c = needle.charCodeAt(i);
      if (isIndexable1GramCjk(c)) {
        return [KEY_TAG_CJK1 + c];
      }
    }
    return null;
  }

  if (grams.length <= maxGrams) return grams;

  // Evenly sample head/middle/tail grams for long pasted mantras
  const sampled: number[] = [];
  const step = (grams.length - 1) / (maxGrams - 1);
  for (let k = 0; k < maxGrams; k++) {
    sampled.push(grams[Math.round(k * step)]);
  }
  return sampled;
}

/**
 * Intersects two ascending sorted docId lists using adaptive galloping / two-pointer merge.
 */
export function intersectSortedLists(a: PostingList, b: PostingList): number[] {
  const alen = a.length;
  const blen = b.length;
  if (alen === 0 || blen === 0) return EMPTY_DOCS;
  if (alen > blen) return intersectSortedLists(b, a);

  const out: number[] = [];
  if (blen > alen * 8) {
    // Binary search each element of the shorter list into the longer list (narrowing low bound)
    let loStart = 0;
    for (let i = 0; i < alen; i++) {
      const target = a[i];
      let lo = loStart;
      let hi = blen - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        const mv = b[mid];
        if (mv === target) {
          out.push(target);
          loStart = mid + 1;
          break;
        }
        if (mv < target) lo = mid + 1;
        else hi = mid - 1;
      }
      if (loStart >= blen) break;
    }
    return out;
  }

  let i = 0;
  let j = 0;
  while (i < alen && j < blen) {
    const va = a[i];
    const vb = b[j];
    if (va === vb) {
      out.push(va);
      i++;
      j++;
    } else if (va < vb) {
      i++;
    } else {
      j++;
    }
  }
  return out;
}

/**
 * Unions multiple ascending sorted docId lists into a single deduplicated ascending array.
 */
export function unionSortedLists(lists: PostingList[]): number[] {
  if (lists.length === 0) return EMPTY_DOCS;
  if (lists.length === 1) {
    return Array.isArray(lists[0]) ? lists[0] : Array.from(lists[0]);
  }
  const seen = new Set<number>();
  for (let li = 0; li < lists.length; li++) {
    const arr = lists[li];
    for (let i = 0; i < arr.length; i++) {
      seen.add(arr[i]);
    }
  }
  if (seen.size === 0) return EMPTY_DOCS;
  const out = Array.from(seen);
  out.sort((x, y) => x - y);
  return out;
}

export class InvertedGramIndex {
  private readonly ascii3Postings: Array<PostingList | undefined> | null;
  private readonly ascii2Postings: Array<PostingList | undefined> | null;
  private readonly cjk2Postings = new Map<number, PostingList>();
  private readonly cjk1Postings: Map<number, PostingList> | null;
  private readonly ascii3LastDoc: Int32Array | null;
  private readonly ascii2LastDoc: Int32Array | null;
  private readonly maxPostingLen: number;
  private readonly maxCjk1PostingLen: number;
  private finalized = false;

  constructor(
    docCount: number,
    maxPostingLen = 1500,
    maxCjk1PostingLen = 1500,
    enableCjk1 = true,
    enableAscii = true
  ) {
    this.maxPostingLen = docCount > 2000 ? maxPostingLen : docCount + 1;
    this.maxCjk1PostingLen = docCount > 2000 ? maxCjk1PostingLen : docCount + 1;
    this.ascii3Postings = enableAscii ? new Array<PostingList | undefined>(ASCII_3GRAM_SLOTS) : null;
    this.ascii2Postings = enableAscii ? new Array<PostingList | undefined>(ASCII_2GRAM_SLOTS) : null;
    this.ascii3LastDoc = enableAscii ? new Int32Array(ASCII_3GRAM_SLOTS).fill(-1) : null;
    this.ascii2LastDoc = enableAscii ? new Int32Array(ASCII_2GRAM_SLOTS).fill(-1) : null;
    this.cjk1Postings = enableCjk1 ? new Map<number, PostingList>() : null;
  }

  /**
   * Indexes all selective CJK/Tibetan 1/2-grams and ASCII alnum 2/3-grams of `text` for `docId`.
   * MUST be called with non-decreasing `docId` (0, 1, ..., docCount - 1).
   */
  addText(docId: number, text: string, indexSingleCjk = true): void {
    const len = text.length;
    if (len === 0) return;

    const ascii3 = this.ascii3Postings;
    const ascii2 = this.ascii2Postings;
    const last3 = this.ascii3LastDoc;
    const last2 = this.ascii2LastDoc;
    const cjk2 = this.cjk2Postings;
    const cjk1 = indexSingleCjk ? this.cjk1Postings : null;
    const cap = this.maxPostingLen;
    const cap1 = this.maxCjk1PostingLen;

    for (let i = 0; i < len; i++) {
      const c0 = text.charCodeAt(i);
      if (c0 < 128) {
        if (ascii3 === null) continue;
        const v0 = ALNUM_CODE[c0];
        if (v0 >= 0 && i + 1 < len) {
          const c1 = text.charCodeAt(i + 1);
          if (c1 < 128) {
            const v1 = ALNUM_CODE[c1];
            if (v1 >= 0) {
              // ASCII 2-gram (check SATURATED first to skip saturated slots in 1 branch!)
              const slot2 = v0 * 36 + v1;
              const l2 = ascii2![slot2];
              if (l2 !== SATURATED && last2![slot2] !== docId) {
                last2![slot2] = docId;
                if (l2 === undefined) {
                  ascii2![slot2] = [docId];
                } else if (l2.length >= cap) {
                  ascii2![slot2] = SATURATED;
                } else {
                  (l2 as number[]).push(docId);
                }
              }
              // ASCII 3-gram
              if (i + 2 < len) {
                const c2 = text.charCodeAt(i + 2);
                if (c2 < 128) {
                  const v2 = ALNUM_CODE[c2];
                  if (v2 >= 0) {
                    const slot3 = slot2 * 36 + v2;
                    const l3 = ascii3[slot3];
                    if (l3 !== SATURATED && last3![slot3] !== docId) {
                      last3![slot3] = docId;
                      if (l3 === undefined) {
                        ascii3[slot3] = [docId];
                      } else if (l3.length >= cap) {
                        ascii3[slot3] = SATURATED;
                      } else {
                        (l3 as number[]).push(docId);
                      }
                    }
                  }
                }
              }
            }
          }
        }
      } else if (isIndexable2GramChar(c0)) {
        if (cjk1 !== null && isIndexable1GramCjk(c0)) {
          const l1 = cjk1.get(c0);
          if (l1 !== SATURATED) {
            if (l1 === undefined) {
              cjk1.set(c0, [docId]);
            } else if (l1[l1.length - 1] !== docId) {
              if (l1.length >= cap1) {
                cjk1.set(c0, SATURATED);
              } else {
                (l1 as number[]).push(docId);
              }
            }
          }
        }
        if (i + 1 < len) {
          const c1 = text.charCodeAt(i + 1);
          if (isIndexable2GramChar(c1)) {
            const key = c0 * 65536 + c1;
            const list = cjk2.get(key);
            if (list !== SATURATED) {
              if (list === undefined) {
                cjk2.set(key, [docId]);
              } else if (list[list.length - 1] !== docId) {
                if (list.length >= cap) {
                  cjk2.set(key, SATURATED);
                } else {
                  (list as number[]).push(docId);
                }
              }
            }
          }
        }
      }
    }
  }

  finalize(): void {
    this.finalized = true;
  }

  private getPosting(key: number): PostingList | undefined {
    if (key >= KEY_TAG_CJK1) {
      if (!this.cjk1Postings) return SATURATED;
      return this.cjk1Postings.get(key - KEY_TAG_CJK1);
    }
    if (key >= KEY_TAG_ASCII2) {
      if (!this.ascii2Postings) return SATURATED;
      return this.ascii2Postings[key - KEY_TAG_ASCII2];
    }
    if (key >= KEY_TAG_ASCII3) {
      if (!this.ascii3Postings) return SATURATED;
      return this.ascii3Postings[key - KEY_TAG_ASCII3];
    }
    return this.cjk2Postings.get(key);
  }

  /**
   * Returns a lossless ascending list of candidate `docId`s for a single substring needle,
   * or `null` if all extracted grams are saturated / none could be extracted.
   */
  querySubstring(needle: string): PostingList | null {
    const grams = extractQueryGrams(needle, 14);
    if (!grams) return null;
    return this.intersectGrams(grams);
  }

  /**
   * Returns a lossless ascending list of candidate `docId`s matching ALL tokens in `tokens`
   * (with optional OR alternatives `tokenAlts`), or `null` if no non-saturated gram exists.
   */
  queryTokens(q: string, tokens: string[], tokenAlts?: string[][]): PostingList | null {
    if (tokenAlts && tokenAlts.length > 0) {
      const perTokenCandidates: PostingList[] = [];
      for (let ti = 0; ti < tokenAlts.length; ti++) {
        const alts = tokenAlts[ti];
        const altLists: PostingList[] = [];
        let altUnconstrained = false;
        for (let ai = 0; ai < alts.length; ai++) {
          const cand = this.querySubstring(alts[ai]);
          if (cand === null) {
            altUnconstrained = true;
            break;
          }
          if (cand.length > 0) altLists.push(cand);
        }
        if (altUnconstrained) continue;
        if (altLists.length === 0) return EMPTY_DOCS;
        perTokenCandidates.push(altLists.length === 1 ? altLists[0] : unionSortedLists(altLists));
      }
      if (perTokenCandidates.length === 0) return null;
      if (perTokenCandidates.length === 1) return perTokenCandidates[0];
      perTokenCandidates.sort((a, b) => a.length - b.length);
      let acc: PostingList = perTokenCandidates[0];
      for (let i = 1; i < perTokenCandidates.length; i++) {
        acc = intersectSortedLists(acc, perTokenCandidates[i]);
        if (acc.length === 0) return EMPTY_DOCS;
      }
      return acc;
    }

    const src = tokens.length > 1 ? tokens : [q];
    const allGrams: number[] = [];
    for (let ti = 0; ti < src.length; ti++) {
      const g = extractQueryGrams(src[ti], 10);
      if (g) {
        for (let k = 0; k < g.length; k++) {
          if (!allGrams.includes(g[k])) allGrams.push(g[k]);
        }
      }
    }
    if (allGrams.length === 0) return null;
    return this.intersectGrams(allGrams);
  }

  private intersectGrams(grams: number[]): PostingList | null {
    const lists: PostingList[] = [];
    for (let i = 0; i < grams.length; i++) {
      const list = this.getPosting(grams[i]);
      if (list === undefined) return EMPTY_DOCS; // Guaranteed 0 matches
      if (list === SATURATED) continue; // High-frequency stop-gram: skip safely
      lists.push(list);
    }

    if (lists.length === 0) return null;
    if (lists.length === 1) return lists[0];

    lists.sort((a, b) => a.length - b.length);
    const maxLists = Math.min(lists.length, 6);
    let current: PostingList = lists[0];
    for (let li = 1; li < maxLists; li++) {
      current = intersectSortedLists(current, lists[li]);
      if (current.length === 0) return EMPTY_DOCS;
    }
    return current;
  }
}

/**
 * Compact O(1) bounded LRU cache backed by JS Map insertion order.
 */
export class LruCache<K, V> {
  private readonly map = new Map<K, V>();
  private readonly capacity: number;

  constructor(capacity = 256) {
    this.capacity = Math.max(1, capacity);
  }

  get(key: K): V | undefined {
    const val = this.map.get(key);
    if (val === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  set(key: K, val: V): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.capacity) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) {
        this.map.delete(oldest);
      }
    }
    this.map.set(key, val);
  }

  clear(): void {
    this.map.clear();
  }

  get size(): number {
    return this.map.size;
  }
}
