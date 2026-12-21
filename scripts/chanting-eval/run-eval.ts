/**
 * scripts/chanting-eval/run-eval.ts
 *
 * Offline evaluation of the phonetic read-along engine on recorded / synthesized cases.
 * Simulates real-time streaming: audio is pushed in 40 ms chunks through ZipaStreamingFrontend
 * (ZIPA int8 via onnxruntime-node) into PhoneticChantSession, and metrics are computed from the
 * emitted progress / completion / score events.
 *
 * Besides the cases in cases.json, every clean recording is also replayed against a DIFFERENT
 * target line ("cross" negatives): the cursor must not advance when the user chants other text.
 *
 * Usage:
 *   ORT_NODE_DIR=~/chant-lab/node/node_modules/onnxruntime-node \
 *   ZIPA_MODEL=~/models/zipa/model.int8.onnx \
 *   npx tsx scripts/chanting-eval/run-eval.ts ~/chant-lab/eval \
 *       [--filter substr] [--json out.json] [--params '{"garbagePenalty":2}'] [--grid] [--quiet]
 *
 * onnxruntime-node is intentionally NOT a repo dependency; point ORT_NODE_DIR at any install.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getMandarinPinyinsForChar } from '../../src/core/chanting/chantingAlignmentEngine';
import { PhoneticChantSession } from '../../src/core/chanting/phonetic/phoneticChantSession';
import type { LexiconSyllableInput } from '../../src/core/chanting/phonetic/pronunciationLexicon';
import type { LineScore } from '../../src/core/chanting/phonetic/pronunciationScorer';
import {
  ZipaStreamingFrontend,
  type FrontendChunk,
  type ZipaRunner,
} from '../../src/core/chanting/phonetic/streamingFrontend';
import type { TrackerParams } from '../../src/core/chanting/phonetic/streamingRecitationTracker';

interface EvalSyllable {
  iast: string;
  phonetic: string;
  classical: string;
}
interface EvalLine {
  id: string;
  syllables: EvalSyllable[];
}
interface EvalCase {
  id: string;
  audio: string;
  durationMs: number;
  lineId: string;
  column: string;
  sylEndMs: number[] | null;
  expect: { mispronounced?: number[]; missed?: number[]; offScript?: boolean };
}
interface Job {
  id: string;
  kind: string;
  c: EvalCase;
  target: EvalLine;
  negative: boolean;
}

const args = process.argv.slice(2);
const flagVal = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const flagValues = new Set(['--filter', '--json', '--params', '--window'].map((f) => flagVal(f)).filter(Boolean));
const HERE = dirname(fileURLToPath(import.meta.url));
const HOME = process.env.HOME ?? '';
const evalDir = resolve(
  args.find((a) => !a.startsWith('--') && !flagValues.has(a)) ?? join(HOME, 'chant-lab/eval')
);
const filter = flagVal('--filter') ?? '';
const jsonOut = flagVal('--json') ?? '';
const baseParams: Partial<TrackerParams> = JSON.parse(flagVal('--params') ?? '{}');
const windowSec = flagVal('--window') ? Number(flagVal('--window')) : undefined;
const quiet = args.includes('--quiet');
const grid = args.includes('--grid');

const ortDir = process.env.ORT_NODE_DIR ?? join(HOME, 'chant-lab/node/node_modules/onnxruntime-node');
const modelPath = process.env.ZIPA_MODEL ?? join(HOME, 'models/zipa/model.int8.onnx');

const linesJson = JSON.parse(readFileSync(join(HERE, 'eval-lines.json'), 'utf8')) as { lines: EvalLine[] };
const allLines = linesJson.lines;
const linesById = new Map(allLines.map((l) => [l.id, l]));
const casesJson = JSON.parse(readFileSync(join(evalDir, 'cases.json'), 'utf8')) as { cases: EvalCase[] };

function toLexicon(line: EvalLine): LexiconSyllableInput[] {
  return line.syllables.map((s) => ({
    iastRaw: s.iast,
    modernCoreChars: [],
    modernSubChars: [],
    modernRaw: s.phonetic,
    classicalChars: Array.from(s.classical),
  }));
}

// Premature advance tolerance: completion may be decided up to this long before the
// (estimated) syllable end without counting as a false advance.
const EARLY_TOLERANCE_MS = 150;
const CROSS_KINDS = ['zh-phon-yunxi-n', 'zh-clas-xiaoxiao', 'zh-phon-xiaoxiao-fast', 'sa-ninada-n'];

function pickCrossTarget(line: EvalLine): EvalLine {
  const i = allLines.indexOf(line);
  for (let d = 4; d < 4 + allLines.length; d++) {
    const cand = allLines[(i + d) % allLines.length];
    if (cand === line) continue;
    if (cand.syllables[0].iast === line.syllables[0].iast) continue;
    if (cand.syllables[1]?.iast === line.syllables[1]?.iast) continue;
    return cand;
  }
  return allLines[(i + 1) % allLines.length];
}

interface CaseResult {
  id: string;
  kind: string;
  negative: boolean;
  lineCompleted: boolean;
  completionLatencyMs: number | null;
  sylLatencies: number[];
  falseAdvances: number;
  advancedSyllables: number;
  overshoot: boolean;
  errDetected: boolean | null;
  falseAlarms: number;
  scored: number;
  score: LineScore | null;
  meanInferMs: number;
  rtf: number;
}

interface CachedAudio {
  chunks: FrontendChunk[];
  audioSec: number;
}

function runSession(job: Job, cached: CachedAudio, params: Partial<TrackerParams>, verbose = false): CaseResult {
  const { c, target } = job;
  const nextLine = allLines[(allLines.indexOf(target) + 1) % allLines.length];
  const K = target.syllables.length;
  const completionMs: number[] = new Array(K + nextLine.syllables.length).fill(NaN);
  let lastGlobal = 0;
  let score: LineScore | null = null;
  let wallClockAudioMs = 0;
  const session = new PhoneticChantSession(
    [toLexicon(target), toLexicon(nextLine)],
    getMandarinPinyinsForChar,
    {
      onProgress: (p) => {
        if (verbose) console.log(`t=${Math.round(wallClockAudioMs)} line=${p.lineIdx} done=${p.completedInLine} best=${p.bestCompleted} fill=${p.activeFill.toFixed(2)} voiced=${p.isVoiced}`);
        for (let k = lastGlobal; k < p.globalCompleted; k++) completionMs[k] = wallClockAudioMs;
        lastGlobal = Math.max(lastGlobal, p.globalCompleted);
      },
      onLineScored: (e) => {
        if (e.lineIdx === 0) score = e.score;
      },
    },
    { tracker: params, disableScoring: job.negative }
  );
  let inferMsSum = 0;
  for (const ch of cached.chunks) {
    inferMsSum += ch.inferenceMs;
    // decision time = end of audio available + inference wall time
    wallClockAudioMs = ch.audioEndFrame * 20 + ch.inferenceMs;
    session.ingest(ch);
  }
  session.finish();

  const lineCompleted = Number.isFinite(completionMs[K - 1]);
  const sylLatencies: number[] = [];
  let falseAdvances = 0;
  if (!job.negative && c.sylEndMs) {
    for (let k = 0; k < K; k++) {
      if (!Number.isFinite(completionMs[k])) continue;
      const lat = completionMs[k] - c.sylEndMs[k];
      sylLatencies.push(lat);
      if (lat < -EARLY_TOLERANCE_MS) falseAdvances++;
    }
  }
  if (job.negative) falseAdvances += lastGlobal;
  const overshoot = !job.negative && lastGlobal > K;
  const completionLatencyMs =
    !job.negative && lineCompleted && c.sylEndMs ? completionMs[K - 1] - c.sylEndMs[K - 1] : null;

  let errDetected: boolean | null = null;
  let falseAlarms = 0;
  const sc = score as LineScore | null;
  if (sc) {
    const bad = new Set(sc.syllables.filter((s) => s.status === 'poor' || s.status === 'missed').map((s) => s.index));
    const expected = [...(c.expect.mispronounced ?? []), ...(c.expect.missed ?? [])];
    if (expected.length > 0) errDetected = expected.every((i) => bad.has(i));
    for (const i of bad) if (!expected.includes(i)) falseAlarms++;
  }
  return {
    id: job.id,
    kind: job.kind,
    negative: job.negative,
    lineCompleted,
    completionLatencyMs,
    sylLatencies,
    falseAdvances,
    advancedSyllables: lastGlobal,
    overshoot,
    errDetected,
    falseAlarms,
    scored: sc ? K : 0,
    score: sc,
    meanInferMs: cached.chunks.length ? inferMsSum / cached.chunks.length : 0,
    rtf: inferMsSum / 1000 / cached.audioSec,
  };
}

interface Summary {
  completionClean: number;
  completionErr: number;
  p50: number;
  p90: number;
  p99: number;
  falseAdvPos: number;
  negWithAdvance: number;
  negSyllables: number;
  negCount: number;
  overshoot: number;
  errDetect: number;
  falseAlarmRate: number;
  meanScore: number;
}

function summarize(results: CaseResult[]): Summary {
  const pos = results.filter((r) => !r.negative);
  const neg = results.filter((r) => r.negative);
  const clean = pos.filter((r) => !r.kind.startsWith('err-'));
  const err = pos.filter((r) => r.kind.startsWith('err-'));
  const lats = clean.flatMap((r) => r.sylLatencies).sort((a, b) => a - b);
  const q = (p: number) => (lats.length ? Math.round(lats[Math.min(lats.length - 1, Math.floor(p * lats.length))]) : NaN);
  const errCases = results.filter((r) => r.errDetected != null);
  const cleanScored = clean.filter((r) => r.score);
  const cleanSyl = cleanScored.reduce((s, r) => s + r.scored, 0);
  return {
    completionClean: clean.filter((r) => r.lineCompleted).length / Math.max(1, clean.length),
    completionErr: err.filter((r) => r.lineCompleted).length / Math.max(1, err.length),
    p50: q(0.5),
    p90: q(0.9),
    p99: q(0.99),
    falseAdvPos: pos.reduce((s, r) => s + r.falseAdvances, 0),
    negWithAdvance: neg.filter((r) => r.advancedSyllables >= 2).length,
    negSyllables: neg.reduce((s, r) => s + r.advancedSyllables, 0),
    negCount: neg.length,
    overshoot: pos.filter((r) => r.overshoot).length,
    errDetect: errCases.filter((r) => r.errDetected).length / Math.max(1, errCases.length),
    falseAlarmRate: cleanScored.reduce((s, r) => s + r.falseAlarms, 0) / Math.max(1, cleanSyl),
    meanScore: cleanScored.reduce((s, r) => s + (r.score?.overall ?? 0), 0) / Math.max(1, cleanScored.length),
  };
}

const pct = (x: number) => (100 * x).toFixed(1) + '%';

async function main() {
  const require = createRequire(import.meta.url);
  const ort = require(ortDir);
  const sess = await ort.InferenceSession.create(modelPath, { intraOpNumThreads: 2, graphOptimizationLevel: 'all' });
  const runner: ZipaRunner = async (feats, numFeatFrames) => {
    const x = new ort.Tensor('float32', feats, [1, numFeatFrames, 80]);
    const xl = new ort.Tensor('int64', BigInt64Array.from([BigInt(numFeatFrames)]), [1]);
    const out = await sess.run({ x, x_lens: xl });
    const n = Number((out.log_probs_len.data as BigInt64Array)[0]);
    return { logProbs: (out.log_probs.data as Float32Array).slice(0, n * 127), numOutFrames: n };
  };

  const cases = casesJson.cases.filter((c) => !filter || c.id.includes(filter));
  const jobs: Job[] = [];
  for (const c of cases) {
    const line = linesById.get(c.lineId)!;
    const kind = c.id.split('__')[1];
    jobs.push({ id: c.id, kind, c, target: line, negative: Boolean(c.expect.offScript) });
    if (CROSS_KINDS.includes(kind)) {
      const t = pickCrossTarget(line);
      jobs.push({ id: `${c.id}=>${t.id}`, kind: `cross-${kind}`, c, target: t, negative: true });
    }
  }

  // Run the acoustic frontend once per audio file (independent of decoder params)
  const cache = new Map<string, CachedAudio>();
  for (const c of cases) {
    const frontend = new ZipaStreamingFrontend(runner, windowSec ? { windowSec } : {});
    const buf = readFileSync(join(evalDir, c.audio));
    const pcm = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
    const chunks: FrontendChunk[] = [];
    const CHUNK = 640; // 40 ms
    for (let i = 0; i < pcm.length; i += CHUNK) {
      frontend.pushPcm(pcm.subarray(i, Math.min(pcm.length, i + CHUNK)));
      if (frontend.hasPendingHop()) {
        const ch = await frontend.step(false);
        if (ch) chunks.push(ch);
      }
    }
    const last = await frontend.step(true);
    if (last) chunks.push(last);
    cache.set(c.id, { chunks, audioSec: pcm.length / 16000 });
  }

  const debugId = flagVal('--debug');
  if (debugId) {
    const { greedyDecodeTokens } = await import('../../src/core/chanting/phonetic/phoneInventory');
    const { FrameMatrixStore } = await import('../../src/core/chanting/phonetic/frameMatrixStore');
    for (const j of jobs.filter((x) => x.id === debugId)) {
      const cached = cache.get(j.c.id)!;
      const st = new FrameMatrixStore(127);
      for (const ch of cached.chunks) st.write(ch.startFrame, ch.tokenLogProbs, ch.numFrames);
      const sl = st.slice(0, st.length);
      console.log('frames', sl.numFrames, 'greedy:', JSON.stringify(greedyDecodeTokens(sl.data, 0, sl.numFrames)));
      console.log('sylEndMs', j.c.sylEndMs?.map(Math.round).join(' '));
      const { scoreLinePronunciation } = await import('../../src/core/chanting/phonetic/pronunciationScorer');
      const { compileSyllablePronunciation } = await import('../../src/core/chanting/phonetic/pronunciationLexicon');
      const prons = toLexicon(j.target).map((x) => compileSyllablePronunciation(x, getMandarinPinyinsForChar));
      const sc = scoreLinePronunciation({ syllables: prons, tokenLogProbs: sl.data, numFrames: sl.numFrames });
      for (const sy of sc.syllables) console.log(`  [${sy.index}] ${j.target.syllables[sy.index].iast.padEnd(5)} ${sy.status} ${Math.round(sy.score)} reading=${sy.reading} heard=${sy.heard} frames=${sy.startFrame}-${sy.endFrame} ${sy.issues.map((i) => i.kind).join(',')}`);
      const r = runSession(j, cached, baseParams, true);
      console.log(JSON.stringify({ done: r.lineCompleted, adv: r.advancedSyllables, lat: r.sylLatencies.map(Math.round) }));
    }
    return;
  }

  if (grid) {
    const space: Partial<TrackerParams>[] = [];
    for (const garbagePenalty of [1.8, 2.2, 2.6])
      for (const midGarbageExtra of [0.8, 1.5, 2.2, 3.0])
        for (const acceptThreshold of [2.0, 2.5, 3.2])
          for (const confirmSyllables of [1, 2])
            space.push({ ...baseParams, garbagePenalty, midGarbageExtra, acceptThreshold, confirmSyllables });
    console.log('params | complete clean/err | lat p50/p90 | falseAdv(pos) | neg>=2 (syl) | overshoot | errDet | falseAlarm');
    for (const p of space) {
      const res = jobs.map((j) => runSession(j, cache.get(j.c.id)!, p));
      const s = summarize(res);
      console.log(
        `${JSON.stringify(p)} | ${pct(s.completionClean)}/${pct(s.completionErr)} | ${s.p50}/${s.p90} | ${s.falseAdvPos} | ${s.negWithAdvance}/${s.negCount} (${s.negSyllables}) | ${s.overshoot} | ${pct(s.errDetect)} | ${pct(s.falseAlarmRate)}`
      );
    }
    return;
  }

  const results = jobs.map((j) => runSession(j, cache.get(j.c.id)!, baseParams));
  if (!quiet) {
    for (const r of results) {
      const sc = r.score;
      const scoreStr = sc ? sc.syllables.map((s) => `${s.status[0]}${Math.round(s.score)}`).join(' ') : '-';
      console.log(
        `${r.id.padEnd(60)} ${r.negative ? `NEG adv=${r.advancedSyllables}` : `done=${r.lineCompleted ? 'Y' : 'N'} lat=${
          r.completionLatencyMs == null ? '  -' : Math.round(r.completionLatencyMs).toString().padStart(4)
        } fa=${r.falseAdvances} over=${r.overshoot ? 'Y' : 'N'} err=${
          r.errDetected == null ? '-' : r.errDetected ? 'Y' : 'N'
        } falarm=${r.falseAlarms} | ${scoreStr}`}`
      );
    }
  }
  const groups = new Map<string, CaseResult[]>();
  for (const r of results) {
    const g = r.kind.replace(/\d+$/, '');
    groups.set(g, [...(groups.get(g) ?? []), r]);
  }
  console.log('\n=== per group ===');
  for (const [g, rs] of groups) {
    const neg = rs[0].negative;
    console.log(
      `${g.padEnd(30)} n=${String(rs.length).padStart(2)} ` +
        (neg
          ? `advanced>=2: ${rs.filter((r) => r.advancedSyllables >= 2).length}, syllables advanced: ${rs.reduce((s, r) => s + r.advancedSyllables, 0)}`
          : `completed=${pct(rs.filter((r) => r.lineCompleted).length / rs.length)} overshoot=${rs.filter((r) => r.overshoot).length}`)
    );
  }
  const s = summarize(results);
  console.log('\n=== summary ===');
  console.log(`line completion clean / err-cases:   ${pct(s.completionClean)} / ${pct(s.completionErr)}`);
  console.log(`syllable latency ms p50/p90/p99:     ${s.p50} / ${s.p90} / ${s.p99}`);
  console.log(`premature advances (positives):      ${s.falseAdvPos}`);
  console.log(`negatives advancing >=2 syllables:   ${s.negWithAdvance}/${s.negCount} (total syllables ${s.negSyllables})`);
  console.log(`overshoot into next line:            ${s.overshoot}`);
  console.log(`error detection (sub/skip):          ${pct(s.errDetect)}`);
  console.log(`false alarms on clean syllables:     ${pct(s.falseAlarmRate)}`);
  console.log(`mean clean line score:               ${s.meanScore.toFixed(1)}`);
  console.log(
    `inference: mean ${(results.reduce((a, r) => a + r.meanInferMs, 0) / results.length).toFixed(0)} ms/window, RTF ${(results.reduce((a, r) => a + r.rtf, 0) / results.length).toFixed(2)}`
  );
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(results, null, 1));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
