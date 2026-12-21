// Debug: offline Viterbi best path over a 2-line window for one eval audio (prints segments).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { getMandarinPinyinsForChar } from '../../src/core/chanting/chantingAlignmentEngine';
import { FrameMatrixStore } from '../../src/core/chanting/phonetic/frameMatrixStore';
import { PHONE_CLASS_COUNT, PHONE_CLASS_LABELS, tokenMatrixToClassMatrix } from '../../src/core/chanting/phonetic/phoneInventory';
import { compileSyllablePronunciation } from '../../src/core/chanting/phonetic/pronunciationLexicon';
import { DEFAULT_DECODER_PARAMS, NEG_INF, buildRecitationGraph, garbageEmission, viterbiStep } from '../../src/core/chanting/phonetic/recitationGraph';
import { ZipaStreamingFrontend } from '../../src/core/chanting/phonetic/streamingFrontend';

const [audioId, ...lineIds] = process.argv.slice(2);
const params = { ...DEFAULT_DECODER_PARAMS, ...JSON.parse(process.env.PARAMS ?? '{}') };
const HOME = process.env.HOME!;
const evalDir = join(HOME, 'chant-lab/eval');
const lines = JSON.parse(readFileSync(new URL('./eval-lines.json', import.meta.url), 'utf8')).lines as any[];

async function main() {
  const ort = createRequire(import.meta.url)(join(HOME, 'chant-lab/node/node_modules/onnxruntime-node'));
  const sess = await ort.InferenceSession.create(join(HOME, 'models/zipa/model.int8.onnx'));
  const fe = new ZipaStreamingFrontend(async (feats, n) => {
    const out = await sess.run({ x: new ort.Tensor('float32', feats, [1, n, 80]), x_lens: new ort.Tensor('int64', BigInt64Array.from([BigInt(n)]), [1]) });
    const m = Number(out.log_probs_len.data[0]);
    return { logProbs: (out.log_probs.data as Float32Array).slice(0, m * 127), numOutFrames: m };
  });
  const buf = readFileSync(join(evalDir, audioId + '.f32'));
  const pcm = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  const st = new FrameMatrixStore(127);
  for (let i = 0; i < pcm.length; i += 640) {
    fe.pushPcm(pcm.subarray(i, i + 640));
    if (fe.hasPendingHop()) { const c = await fe.step(false); if (c) st.write(c.startFrame, c.tokenLogProbs, c.numFrames); }
  }
  const c = await fe.step(true); if (c) st.write(c.startFrame, c.tokenLogProbs, c.numFrames);
  const sl = st.slice(0, st.length);
  const cls = tokenMatrixToClassMatrix(sl.data, sl.numFrames);
  const syls: string[] = [];
  const dec = lineIds.flatMap((id) => lines.find((l) => l.id === id).syllables.map((s: any) => {
    syls.push(s.iast);
    const p = compileSyllablePronunciation({ iastRaw: s.iast, modernCoreChars: [], modernSubChars: [], modernRaw: s.phonetic, classicalChars: Array.from(s.classical) }, getMandarinPinyinsForChar);
    return { variants: p.variants.map((v) => ({ classes: v.phones.map((x) => x.cls), cost: v.cost })) };
  }));
  const g = buildRecitationGraph(dec, params);
  const S = g.numStates, T = sl.numFrames;
  const back = new Int32Array(T * S);
  let prev = new Float64Array(S).fill(NEG_INF), next = new Float64Array(S);
  prev[0] = 0; prev[1] = 0;
  for (let f = 0; f < T; f++) {
    const off = f * PHONE_CLASS_COUNT;
    const garb = garbageEmission(cls, off, params.garbagePenalty);
    const midGarb = garbageEmission(cls, off, params.garbagePenalty + (params.midGarbageExtra ?? 0));
    viterbiStep(g, prev, next, cls, off, garb, 0, S, back, f * S, midGarb);
    [prev, next] = [next, prev];
  }
  let s = 0; for (let i = 0; i < S; i++) if (prev[i] > prev[s]) s = i;
  console.log('end state syl', g.syl[s], 'score', prev[s].toFixed(1), ' JG0 score', prev[1].toFixed(1), 'JB0', prev[0].toFixed(1));
  const path: number[] = new Array(T);
  for (let f = T - 1; f >= 0; f--) { path[f] = s; const b = back[f * S + s]; s = b >= 0 ? b : s; }
  let segStart = 0;
  const kindName = ['JB', 'JG', 'TOK', 'iB'];
  for (let f = 1; f <= T; f++) {
    if (f === T || path[f] !== path[segStart]) {
      const st0 = path[segStart];
      const lab = g.label[st0];
      let em = 0;
      for (let q = segStart; q < f; q++) { const off = q * PHONE_CLASS_COUNT; em += lab < 0 ? garbageEmission(cls, off, params.garbagePenalty) : lab === 0 ? cls[off] * g.blankScale : cls[off + lab]; }
      if (!(g.kind[st0] <= 1 && lab >= 0 && em > -0.5 && g.kind[st0] === 0)) {
        console.log(`f${segStart}-${f - 1} syl${g.syl[st0]}(${syls[g.syl[st0]] ?? 'END'}) ${kindName[g.kind[st0]]} ${lab < 0 ? 'garb' : PHONE_CLASS_LABELS[lab]} emit=${em.toFixed(2)}`);
      }
      segStart = f;
    }
  }
}
main();
