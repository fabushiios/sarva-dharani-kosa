/**
 * src/core/search/invertedIndex.ts
 *
 * Ultra-fast, zero-false-negative hybrid inverted n-gram index:
 * - Flat 46,656-slot array for ASCII alnum 3-grams (`a-z0-9` -> `v0*1296 + v1*36 + v2`)
 *   with ZERO hash-table lookups and ZERO boxing!
 * - Integer-keyed `Map<number, number[]>` for CJK BMP (`0x2E80..0x9FFF`, `0xF900..0xFAFF`)
 *   and Tibetan (`0x0F00..0x0FFF`) 2-grams (never indexing surrogate pairs or punctuation!).
 * - Stop-gram saturation cap (`maxPostingLen`, default 1,500 docs): ultra-common grams
 *   (e.g. "陀罗", "一切", "sar", "ara") are promoted to a `SATURATED` sentinel so they never
 *   allocate 14,789-element arrays or stall V8 GC. During queries, `SATURATED` grams are
 *   ignored cleanly; if ALL query grams are saturated (or none can be extracted), queries
 *   return `null` so callers fall back to exact linear scan — preserving 100% lossless recall!
 */

const ASCII_3GRAM_SLOTS = 36 * 36 * 36; // 46,656
const ASCII_KEY_TAG = 0x100000000;
const EMPTY_NUMS: number[] = [];
const SATURATED: number[] = [];

// Lookup table: ASCII charCode (0..127) -> 0..35 (0-9 => 0..9, a-z/A-Z => 10..35), -1 otherwise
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

/**
 * Extracts selective gram keys from a normalized substring needle.
 * Returns `null` if no lossless gram can be extracted (caller must treat as unconstrained).
 */
export function extractQueryGrams(needle: string, maxGrams = 14): number[] | null {
  const len = needle.length;
  if (len < 2) return null;

  const grams: number[] = [];
  for (let i = 0; i < len; i++) {
    const c0 = needle.charCodeAt(i);
    if (c0 < 128) {
      const v0 = ALNUM_CODE[c0];
      if (v0 >= 0 && i + 2 < len) {
        const c1 = needle.charCodeAt(i + 1);
        const c2 = needle.charCodeAt(i + 2);
        if (c1 < 128 && c2 < 128) {
          const v1 = ALNUM_CODE[c1];
          const v2 = ALNUM_CODE[c2];
          if (v1 >= 0 && v2 >= 0) {
            const key = ASCII_KEY_TAG + v0 * 1296 + v1 * 36 + v2;
            if (!grams.includes(key)) grams.push(key);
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

  if (grams.length === 0) return null;
  if (grams.length <= maxGrams) return grams;

  // Evenly sample across the needle (head, middle, tail) for long pasted mantras
  const sampled: number[] = [];
  const step = (grams.length - 1) / (maxGrams - 1);
  for (let k = 0; k < maxGrams; k++) {
    sampled.push(grams[Math.round(k * step)]);
  }
  return sampled;
}

export class InvertedGramIndex {
  private readonly asciiPostings: Array<number[] | undefined>;
  private readonly cjkPostings = new Map<number, number[]>();
  private readonly docCount: number;
  private readonly maxPostingLen: number;
  private readonly mark: Int32Array;
  private stamp = 0;

  constructor(docCount: number, maxPostingLen = 1500) {
    this.docCount = docCount;
    this.maxPostingLen = docCount > 2000 ? maxPostingLen : docCount + 1;
    this.asciiPostings = new Array<number[] | undefined>(ASCII_3GRAM_SLOTS);
    this.mark = new Int32Array(Math.max(1, docCount));
  }

  /**
   * Indexes all selective CJK/Tibetan 2-grams and ASCII alnum 3-grams of `text` for `docId`.
   * MUST be called with non-decreasing `docId` (0, 1, ..., docCount - 1).
   */
  addText(docId: number, text: string): void {
    const len = text.length;
    if (len < 2) return;
    const asciiPostings = this.asciiPostings;
    const cjkPostings = this.cjkPostings;
    const cap = this.maxPostingLen;

    for (let i = 0; i < len; i++) {
      const c0 = text.charCodeAt(i);
      if (c0 < 128) {
        const v0 = ALNUM_CODE[c0];
        if (v0 >= 0 && i + 2 < len) {
          const c1 = text.charCodeAt(i + 1);
          if (c1 < 128) {
            const v1 = ALNUM_CODE[c1];
            if (v1 >= 0) {
              const c2 = text.charCodeAt(i + 2);
              if (c2 < 128) {
                const v2 = ALNUM_CODE[c2];
                if (v2 >= 0) {
                  const slot = v0 * 1296 + v1 * 36 + v2;
                  const list = asciiPostings[slot];
                  if (list === SATURATED) continue;
                  if (list === undefined) {
                    asciiPostings[slot] = [docId];
                  } else if (list[list.length - 1] !== docId) {
                    if (list.length >= cap) {
                      asciiPostings[slot] = SATURATED;
                    } else {
                      list.push(docId);
                    }
                  }
                }
              }
            }
          }
        }
      } else if (isIndexable2GramChar(c0) && i + 1 < len) {
        const c1 = text.charCodeAt(i + 1);
        if (isIndexable2GramChar(c1)) {
          const key = c0 * 65536 + c1;
          const list = cjkPostings.get(key);
          if (list === SATURATED) continue;
          if (list === undefined) {
            cjkPostings.set(key, [docId]);
          } else if (list[list.length - 1] !== docId) {
            if (list.length >= cap) {
              cjkPostings.set(key, SATURATED);
            } else {
              list.push(docId);
            }
          }
        }
      }
    }
  }

  private getPosting(key: number): number[] | undefined {
    if (key >= ASCII_KEY_TAG) {
      return this.asciiPostings[key - ASCII_KEY_TAG];
    }
    return this.cjkPostings.get(key);
  }

  /**
   * Returns a lossless sorted array of candidate `docId`s for a single substring needle,
   * or `null` if all extracted grams are saturated / none could be extracted.
   */
  querySubstring(needle: string): number[] | null {
    const grams = extractQueryGrams(needle, 14);
    if (!grams) return null;
    return this.intersectGrams(grams);
  }

  /**
   * Returns a lossless sorted array of candidate `docId`s matching ALL tokens in `tokens`
   * (or `q` when `tokens.length <= 1`), or `null` if no non-saturated gram exists.
   */
  queryTokens(q: string, tokens: string[]): number[] | null {
    const allGrams: number[] = [];
    const src = tokens.length > 1 ? tokens : [q];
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

  private intersectGrams(grams: number[]): number[] | null {
    const lists: number[][] = [];
    for (let i = 0; i < grams.length; i++) {
      const list = this.getPosting(grams[i]);
      if (list === undefined) return EMPTY_NUMS; // Guaranteed 0 matches!
      if (list === SATURATED) continue; // High-frequency stop-gram: skip without losing recall
      lists.push(list);
    }

    if (lists.length === 0) return null; // Every gram was saturated -> caller falls back to scan
    if (lists.length === 1) return lists[0];

    // Sort shortest posting list first so intersections shrink immediately!
    lists.sort((a, b) => a.length - b.length);
    const maxLists = Math.min(lists.length, 6);

    let current = lists[0];
    for (let li = 1; li < maxLists; li++) {
      const next = lists[li];
      const out: number[] = [];
      let a = 0;
      let b = 0;
      const alen = current.length;
      const blen = next.length;

      if (blen > alen * 8) {
        for (; a < alen; a++) {
          const target = current[a];
          let lo = b;
          let hi = blen - 1;
          while (lo <= hi) {
            const mid = (lo + hi) >>> 1;
            const v = next[mid];
            if (v === target) {
              out.push(target);
              b = mid + 1;
              break;
            } else if (v < target) {
              lo = mid + 1;
            } else {
              hi = mid - 1;
            }
          }
          if (lo >= blen) break;
        }
      } else {
        while (a < alen && b < blen) {
          const va = current[a];
          const vb = next[b];
          if (va === vb) {
            out.push(va);
            a++;
            b++;
          } else if (va < vb) {
            a++;
          } else {
            b++;
          }
        }
      }

      if (out.length === 0) return EMPTY_NUMS;
      current = out;
    }

    return current;
  }

  /**
   * Deduplicates and unions multiple candidate arrays using a zero-alloc stamp buffer.
   */
  unionInto(lists: number[][]): number[] {
    if (lists.length === 0) return EMPTY_NUMS;
    if (lists.length === 1) return lists[0];
    let st = ++this.stamp;
    if (st >= 0x7fffffff) {
      this.mark.fill(0);
      st = this.stamp = 1;
    }
    const mark = this.mark;
    const out: number[] = [];
    for (let i = 0; i < lists.length; i++) {
      const list = lists[i];
      for (let k = 0; k < list.length; k++) {
        const id = list[k];
        if (id < this.docCount && mark[id] !== st) {
          mark[id] = st;
          out.push(id);
        }
      }
    }
    return out;
  }

  /**
   * Intersects two unsorted/sorted docId lists using the stamp buffer.
   */
  intersectTwo(a: number[], b: number[]): number[] {
    if (a.length === 0 || b.length === 0) return EMPTY_NUMS;
    const small = a.length <= b.length ? a : b;
    const large = a.length <= b.length ? b : a;
    let st = ++this.stamp;
    if (st >= 0x7fffffff) {
      this.mark.fill(0);
      st = this.stamp = 1;
    }
    const mark = this.mark;
    for (let i = 0; i < small.length; i++) {
      const id = small[i];
      if (id < this.docCount) mark[id] = st;
    }
    const out: number[] = [];
    for (let i = 0; i < large.length; i++) {
      const id = large[i];
      if (id < this.docCount && mark[id] === st) {
        mark[id] = 0;
        out.push(id);
      }
    }
    return out;
  }
}
