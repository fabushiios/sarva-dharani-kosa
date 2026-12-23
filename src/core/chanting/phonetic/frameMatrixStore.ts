/**
 * src/core/chanting/phonetic/frameMatrixStore.ts
 *
 * Growable row-major store of per-frame vectors (e.g. 17 class log-probs or 127 token log-probs)
 * addressed by GLOBAL frame index (20 ms grid since session start). Rows may be overwritten
 * when a later sliding window revises recent posteriors.
 */

export class FrameMatrixStore {
  readonly width: number;
  private data: Float32Array;
  private base = 0; // global frame index of row 0
  /** Global frame index one past the last written row */
  length = 0;

  constructor(width: number, initialRows = 1024) {
    this.width = width;
    this.data = new Float32Array(width * initialRows);
  }

  get firstFrame(): number {
    return this.base;
  }

  write(startFrame: number, rows: Float32Array, numRows: number): void {
    if (numRows <= 0) return;
    if (this.length === 0 && this.base === 0 && startFrame > 0) {
      // empty store: start addressing at the first written frame
      this.base = startFrame;
      this.length = startFrame;
    }
    const w = this.width;
    const end = startFrame + numRows;
    const needed = (end - this.base) * w;
    if (needed > this.data.length) {
      const grown = new Float32Array(Math.max(needed, this.data.length * 2));
      grown.set(this.data);
      this.data = grown;
    }
    // Fill any gap with a "certain blank" row (index 0 = blank)
    for (let f = Math.max(this.length, this.base); f < startFrame; f++) {
      const dst = (f - this.base) * w;
      this.data.fill(-30, dst, dst + w);
      this.data[dst] = 0;
    }
    const srcSkip = Math.max(0, this.base - startFrame);
    if (srcSkip < numRows) {
      this.data.set(rows.subarray(srcSkip * w, numRows * w), (startFrame + srcSkip - this.base) * w);
    }
    if (end > this.length) this.length = end;
  }

  /** Backing array + element offset of global frame `f` (valid until the next write/drop). */
  view(f: number): { arr: Float32Array; off: number } {
    return { arr: this.data, off: (f - this.base) * this.width };
  }

  /** Copies global frames [f0, f1) into a fresh contiguous matrix (clamped to stored range). */
  slice(f0: number, f1: number): { data: Float32Array; startFrame: number; numFrames: number } {
    const a = Math.max(f0, this.base);
    const b = Math.min(f1, this.length);
    if (b <= a) return { data: new Float32Array(0), startFrame: a, numFrames: 0 };
    const w = this.width;
    return {
      data: this.data.slice((a - this.base) * w, (b - this.base) * w),
      startFrame: a,
      numFrames: b - a,
    };
  }

  /** Drops rows strictly older than global frame `f` (amortized; only compacts in big steps). */
  dropBefore(f: number, minDrop = 2048): void {
    const clamped = Math.min(f, this.length);
    const drop = clamped - this.base;
    if (drop < minDrop) return;
    const w = this.width;
    this.data.copyWithin(0, drop * w, (this.length - this.base) * w);
    this.base = clamped;
  }

  reset(): void {
    this.base = 0;
    this.length = 0;
  }
}
