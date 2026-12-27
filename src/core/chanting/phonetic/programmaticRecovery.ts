import { PhoneClass as C, PHONE_CLASS_COUNT, tokenMatrixToClassMatrix } from './phoneInventory';
import type { SyllablePronunciation } from './pronunciationLexicon';

interface Peak { cls: number; frame: number; end: number; strength: number }

function onsetScore(want: number, heard: number): number {
  if (want === heard) return 1;
  const stop = (p: number) => p >= C.P && p <= C.K;
  const nasal = (p: number) => p === C.N || p === C.M;
  if (stop(want) && stop(heard)) return 0.65;
  if (nasal(want) && nasal(heard)) return 0.8;
  if (want === C.V && heard === C.U) return 0.9;
  if (want === C.P && (heard === C.V || heard === C.U)) return 0.65;
  if (want === C.S && heard === C.F) return 0.7;
  return 0;
}

/** Local second pass for weak consonants. Only consume ordered, independent vowel
 * nuclei from the current line. Never supply speaker enrollment or scoring labels. */
export function recoverProgress(tokens: Float32Array, speech: Float32Array,
  expected: SyllablePronunciation[], atStart: boolean): number {
  const matrix = tokenMatrixToClassMatrix(tokens, speech.length);
  const peaks: Peak[] = [];
  for (let f = 0; f < speech.length; f++) {
    if (!(speech[f] >= 0.35)) continue;
    let cls = 0;
    let strength = -1.85;
    for (let j = 1; j < PHONE_CLASS_COUNT; j++) {
      const value = matrix[f * PHONE_CLASS_COUNT + j];
      if (value > strength) { strength = value; cls = j; }
    }
    if (!cls) continue;
    const prev = peaks[peaks.length - 1];
    if (prev && prev.cls === cls && f - prev.end <= 4) {
      prev.end = f;
      prev.strength = Math.max(prev.strength, strength);
    } else peaks.push({ cls, frame: f, end: f, strength });
  }
  const last = peaks.length - 1;
  if (last < 1 || peaks[last].end < speech.length - 4) return 0;
  const shapes = expected.map(s => {
    const phones = s.variants[0]?.phones ?? [];
    let nucleus = phones.findIndex(p => p.cls >= C.A && p.cls <= C.U);
    if (phones[nucleus]?.cls === C.I && phones[nucleus + 1]?.cls === C.A) nucleus++;
    // An akṣara may attach the preceding liquid coda to this onset (rva).
    const onset = nucleus > 1 && phones[0]?.cls === C.L ? phones[1].cls : phones[0]?.cls;
    return { onset, vowel: phones[nucleus]?.cls, nucleus,
      glide: nucleus > 1 && phones[nucleus - 1]?.cls === C.V,
      palatal: nucleus > 1 && phones[nucleus - 1]?.cls === C.I };
  });
  const match = (k: number, j: number, floor: number) => {
    const s = shapes[k];
    const p = peaks[j];
    if (!s || s.nucleus < 1 || p.cls !== s.vowel || p.strength < -1.25) return -1;
    let score = 0;
    for (let i = j - 1; i >= floor && p.frame - peaks[i].end <= 10; i--) {
      score = Math.max(score, onsetScore(s.onset, peaks[i].cls));
      if (s.glide && (peaks[i].cls === C.V || peaks[i].cls === C.U)) score = Math.max(score, 0.95);
      if (s.palatal && peaks[i].cls === C.I) score = Math.max(score, 0.95);
      if (s.onset === C.T && s.vowel === C.I && peaks[i].cls === C.L) score = Math.max(score, 0.7);
      if (peaks[i].cls <= C.U && !((s.onset === C.V && peaks[i].cls === C.O) || (s.onset === C.S && peaks[i].cls === C.U))) break;
    }
    return score;
  };
  if (shapes.length > 1) {
    // A repeated nucleus after a nasal onset can carry a released final (e.g. maḥ).
    if (shapes[0].onset === C.N && shapes[1].onset === C.M &&
        shapes[0].vowel === C.A && shapes[1].vowel === C.A && peaks[last].cls === C.A) {
      for (let j = last - 1; j >= 2 && peaks[last].frame - peaks[j].frame <= 16; j--) {
        if (match(1, j, 0) < 1 || peaks[last].frame - peaks[j].frame < 5) continue;
        for (let i = j - 2; i >= 0 && peaks[j].frame - peaks[i].frame <= 15; i--) {
          if (match(0, i, 0) >= 0 && match(1, j, i + 1) === 1) return 2;
        }
      }
    }
    for (let i = last - 1; i >= 0; i--) {
      const dt = peaks[last].frame - peaks[i].frame;
      if (dt > 48) break;
      if (dt < 5 || last - i > 5) continue;
      const a = match(0, i, 0);
      const b = match(1, last, i + 1);
      if (a < 0 || b < 0) continue;
      // A long unmatched prefix often means a restarted phrase. Require an
      // exact onset before using a weak pair from the end of that replay.
      if (a < 1 && b < 1 && peaks.slice(0, i).filter(p => p.cls <= C.U).length > 2) continue;
      if (!b && !peaks.slice(i + 1, last).some(p => p.cls > C.U && p.cls !== C.M && p.cls !== C.N)) continue;
      const same = shapes[0].vowel === shapes[1].vowel;
      if (a + b >= (same ? 1.6 : 0.65) && (!same || b >= 0.65)) return 2;
    }
  }
  if (!atStart && shapes[0]?.onset !== C.M && match(0, last, 0) >= (shapes[0]?.onset === C.S ? 0.7 : 0.9)) return 1;
  return 0;
}
