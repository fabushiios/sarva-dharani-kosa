/**
 * src/core/chanting/phonetic/kaldiFbank.ts
 *
 * Bit-faithful TypeScript port of lhotse's Kaldi-compatible 80-bin log-Mel filterbank
 * (`FbankConfig(num_filters=80, dither=0.0, snip_edges=False)`), which is the exact
 * front-end the ZIPA phone recognizer was trained with.
 *
 *   16 kHz float PCM in [-1, 1]  ->  (numFrames x 80) log-Mel energies, 10 ms hop / 25 ms window
 *
 * Pipeline per frame (matches lhotse `Wav2Win` + `Wav2LogFilterBank`):
 *   reflect-pad edges (snip_edges=False) -> remove DC -> pre-emphasis 0.97 (replicate pad)
 *   -> Povey window (Hann^0.85) -> zero-pad to 512 -> |FFT|^2 -> Kaldi mel banks (20..7600 Hz)
 *   -> log(max(x, float32 eps)).
 *
 * Pure, allocation-light and dependency-free so it runs identically in a Web Worker, Node
 * evaluation harness, and unit tests.
 */

export const FBANK_SAMPLE_RATE = 16000;
export const FBANK_NUM_BINS = 80;
export const FBANK_FRAME_SHIFT = 160; // 10 ms
export const FBANK_FRAME_LENGTH = 400; // 25 ms
const FFT_SIZE = 512;
const NUM_FFT_BINS = FFT_SIZE / 2; // Nyquist bin carries zero mel weight in lhotse
const PREEMPH = 0.97;
const LOW_FREQ = 20;
const HIGH_FREQ = -400; // relative to Nyquist -> 7600 Hz
const FLOAT32_EPS = 1.1920928955078125e-7;
/** Exact Kaldi log-Mel value of a pure-silence frame (`Math.log(FLOAT32_EPS)`). */
export const FBANK_SILENCE_VALUE = Math.log(FLOAT32_EPS);

let cachedWindow: Float64Array | null = null;
let cachedMel: { start: Int32Array; weights: Float64Array[] } | null = null;
let cachedTwiddle: { cos: Float64Array; sin: Float64Array; rev: Uint16Array } | null = null;

function poveyWindow(): Float64Array {
  if (cachedWindow) return cachedWindow;
  const n = FBANK_FRAME_LENGTH;
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    // torch.hann_window(periodic=False) ** 0.85
    const hann = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
    w[i] = Math.pow(hann, 0.85);
  }
  cachedWindow = w;
  return w;
}

const lin2mel = (f: number): number => 1127.0 * Math.log(1 + f / 700);

function melBanks(): { start: Int32Array; weights: Float64Array[] } {
  if (cachedMel) return cachedMel;
  const nyquist = FBANK_SAMPLE_RATE / 2;
  const high = HIGH_FREQ <= 0 ? HIGH_FREQ + nyquist : HIGH_FREQ;
  const binWidth = FBANK_SAMPLE_RATE / FFT_SIZE;
  const melLow = lin2mel(LOW_FREQ);
  const melHigh = lin2mel(high);
  const delta = (melHigh - melLow) / (FBANK_NUM_BINS + 1);
  const start = new Int32Array(FBANK_NUM_BINS);
  const weights: Float64Array[] = [];
  for (let b = 0; b < FBANK_NUM_BINS; b++) {
    const left = melLow + b * delta;
    const center = melLow + (b + 1) * delta;
    const right = melLow + (b + 2) * delta;
    let first = -1;
    const row: number[] = [];
    for (let k = 0; k < NUM_FFT_BINS; k++) {
      const mel = lin2mel(binWidth * k);
      const up = (mel - left) / (center - left);
      const down = (right - mel) / (right - center);
      const v = Math.max(0, Math.min(up, down));
      if (v > 0) {
        if (first < 0) first = k;
        row.length = k - first + 1;
        row[k - first] = v;
      }
    }
    start[b] = Math.max(0, first);
    const wRow = new Float64Array(row.length);
    for (let i = 0; i < row.length; i++) wRow[i] = row[i] ?? 0;
    weights.push(wRow);
  }
  cachedMel = { start, weights };
  return cachedMel;
}

function twiddles(): { cos: Float64Array; sin: Float64Array; rev: Uint16Array } {
  if (cachedTwiddle) return cachedTwiddle;
  const n = FFT_SIZE;
  const cos = new Float64Array(n / 2);
  const sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((-2 * Math.PI * i) / n);
    sin[i] = Math.sin((-2 * Math.PI * i) / n);
  }
  const bits = Math.log2(n);
  const rev = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    rev[i] = r;
  }
  cachedTwiddle = { cos, sin, rev };
  return cachedTwiddle;
}

/** In-place iterative radix-2 complex FFT of size FFT_SIZE. */
function fft512(re: Float64Array, im: Float64Array): void {
  const { cos, sin, rev } = twiddles();
  const n = FFT_SIZE;
  for (let i = 0; i < n; i++) {
    const j = rev[i];
    if (j > i) {
      let t = re[i];
      re[i] = re[j];
      re[j] = t;
      t = im[i];
      im[i] = im[j];
      im[j] = t;
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;
    for (let startIdx = 0; startIdx < n; startIdx += size) {
      for (let k = 0; k < half; k++) {
        const wr = cos[k * step];
        const wi = sin[k * step];
        const a = startIdx + k;
        const b = a + half;
        const tr = re[b] * wr - im[b] * wi;
        const ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
}

/** Number of fbank frames lhotse produces for `numSamples` with snip_edges=False. */
export function fbankFrameCount(numSamples: number): number {
  return Math.floor((numSamples + Math.floor(FBANK_FRAME_SHIFT / 2)) / FBANK_FRAME_SHIFT);
}

const _fbankFrame = new Float64Array(FBANK_FRAME_LENGTH);
const _fbankRe = new Float64Array(FFT_SIZE);
const _fbankIm = new Float64Array(FFT_SIZE);
const _fbankPow = new Float64Array(NUM_FFT_BINS);

/**
 * Computes a single 80-bin Kaldi log-Mel frame into `out[outOffset .. outOffset + 79]`
 * for frame index `f` within a reflect-padded signal `pcm` of `numSamples` samples.
 */
export function computeKaldiFbankSingleFrame(
  pcm: Float32Array,
  numSamples: number,
  f: number,
  numFrames: number,
  out: Float32Array,
  outOffset: number
): void {
  const win = poveyWindow();
  const { start: melStart, weights: melW } = melBanks();
  const padLeft = Math.floor((FBANK_FRAME_LENGTH - FBANK_FRAME_SHIFT) / 2); // 120
  const newNumSamples = (numFrames - 1) * FBANK_FRAME_SHIFT + FBANK_FRAME_LENGTH;
  const padRight = newNumSamples - numSamples - padLeft;

  const frame = _fbankFrame;
  const re = _fbankRe;
  const im = _fbankIm;
  const pow = _fbankPow;

  const base = f * FBANK_FRAME_SHIFT;
  let mean = 0;
  if (base >= padLeft && base + FBANK_FRAME_LENGTH <= numSamples + padLeft) {
    // Fast interior path: zero boundary branches
    const startSample = base - padLeft;
    for (let i = 0; i < FBANK_FRAME_LENGTH; i++) {
      const v = pcm[startSample + i];
      frame[i] = v;
      mean += v;
    }
  } else {
    for (let i = 0; i < FBANK_FRAME_LENGTH; i++) {
      const s = base + i - padLeft;
      let v: number;
      if (s < 0) {
        const m = -s - 1;
        v = m < numSamples ? pcm[m] : 0;
      } else if (s >= numSamples) {
        if (padRight <= 0) {
          v = 0;
        } else {
          const m = numSamples - 1 - (s - numSamples);
          v = m >= 0 ? pcm[m] : 0;
        }
      } else {
        v = pcm[s];
      }
      frame[i] = v;
      mean += v;
    }
  }
  mean /= FBANK_FRAME_LENGTH;
  for (let i = 0; i < FBANK_FRAME_LENGTH; i++) frame[i] -= mean;

  // Pre-emphasis with replicate padding: y[0] = x[0] - c*x[0]
  for (let i = FBANK_FRAME_LENGTH - 1; i >= 1; i--) frame[i] -= PREEMPH * frame[i - 1];
  frame[0] -= PREEMPH * frame[0];

  for (let i = 0; i < FBANK_FRAME_LENGTH; i++) {
    re[i] = frame[i] * win[i];
    im[i] = 0;
  }
  re.fill(0, FBANK_FRAME_LENGTH, FFT_SIZE);
  im.fill(0, FBANK_FRAME_LENGTH, FFT_SIZE);

  fft512(re, im);
  for (let k = 0; k < NUM_FFT_BINS; k++) pow[k] = re[k] * re[k] + im[k] * im[k];

  for (let b = 0; b < FBANK_NUM_BINS; b++) {
    const w = melW[b];
    const s0 = melStart[b];
    let acc = 0;
    for (let i = 0; i < w.length; i++) acc += w[i] * pow[s0 + i];
    out[outOffset + b] = Math.log(Math.max(acc, FLOAT32_EPS));
  }
}

/**
 * Computes the (numFrames x 80) row-major log-Mel filterbank for 16 kHz mono PCM.
 */
export function computeKaldiFbank(pcm: Float32Array): { data: Float32Array; numFrames: number } {
  const numSamples = pcm.length;
  const numFrames = fbankFrameCount(numSamples);
  const out = new Float32Array(numFrames * FBANK_NUM_BINS);
  if (numFrames <= 0) return { data: out, numFrames: 0 };

  for (let f = 0; f < numFrames; f++) {
    computeKaldiFbankSingleFrame(pcm, numSamples, f, numFrames, out, f * FBANK_NUM_BINS);
  }
  return { data: out, numFrames };
}
