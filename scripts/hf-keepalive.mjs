#!/usr/bin/env node
/**
 * scripts/hf-keepalive.mjs
 *
 * Automated Keep-Alive, Auto-Wake & Inference Warmup Script for Sarva-Dhāraṇī-Kośa on Hugging Face:
 *   1. MITRA-Qwen3.5 Buddhist Sutra Q&A Space (`HF_QA_SPACE_ID`, default `bhrum108/sarva-dharani-kosa-buddhist-qa`)
 *   2. Neural TTS API ZeroGPU Space (`bhrum108/sarva-dharani-kosa-tts-api`)
 *   3. Frontend Static Space (`bhrum108/sarva-dharani-kosa`)
 *   4. TTS Model & Cloud Corpus CDN (`bhrum108/sarva-dharani-kosa-tts`)
 *
 * Prevents Hugging Face 48-hour inactivity hibernation, automatically wakes any SLEEPING/PAUSED/STOPPED
 * Space via the Hub API, and pings `/api/qa/health` (0s ZeroGPU cost) every 30 minutes.
 */

const SPACE_ID = process.env.HF_SPACE_ID || 'bhrum108/sarva-dharani-kosa';
const TTS_SPACE_ID = process.env.HF_TTS_SPACE_ID || 'bhrum108/sarva-dharani-kosa-tts-api';
const QA_SPACE_ID = process.env.HF_QA_SPACE_ID || 'bhrum108/sarva-dharani-kosa-buddhist-qa';
const MODEL_ID = process.env.HF_MODEL_ID || 'bhrum108/sarva-dharani-kosa-tts';

const SPACE_LIVE_URL =
  process.env.HF_SPACE_LIVE_URL || 'https://bhrum108-sarva-dharani-kosa.static.hf.space';
const TTS_API_URL =
  process.env.HF_TTS_API_URL || 'https://bhrum108-sarva-dharani-kosa-tts-api.hf.space';
const QA_API_URL =
  process.env.HF_QA_API_URL ||
  `https://${QA_SPACE_ID.trim().replace(/\//g, '-').toLowerCase()}.hf.space`;

const HF_TOKEN = process.env.HF_TOKEN || '';
const authHeaders = HF_TOKEN ? { Authorization: `Bearer ${HF_TOKEN}` } : {};

const DEFAULT_TIMEOUT_MS = Number(process.env.KEEPALIVE_TIMEOUT_MS || 20_000);

async function pingEndpoint(
  label,
  url,
  method = 'GET',
  extraHeaders = {},
  body = undefined,
  options = {}
) {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, keepBody = false } = options;
  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method,
      headers: {
        'User-Agent': 'Sarva-Dharani-Kosa-KeepAlive/2.2',
        ...extraHeaders,
      },
      body,
      redirect: 'follow',
      signal: controller.signal,
    });
    const elapsedMs = Date.now() - start;
    if (!keepBody) {
      await res.body?.cancel?.().catch(() => {});
    }
    const statusIcon = res.ok ? '✓' : '!';
    console.log(`[KEEPALIVE] ${statusIcon} ${label} -> HTTP ${res.status} (${elapsedMs}ms) [${url}]`);
    return { ok: res.ok, status: res.status, res: keepBody ? res : null };
  } catch (err) {
    const elapsedMs = Date.now() - start;
    console.warn(`[KEEPALIVE] ! ${label} -> FAILED (${elapsedMs}ms): ${err.message}`);
    return { ok: false, status: 0, res: null };
  } finally {
    clearTimeout(timer);
  }
}

async function checkAndAutoWakeSpace(spaceId, label) {
  await pingEndpoint(
    `${label} Landing Page`,
    `https://huggingface.co/spaces/${spaceId}`,
    'GET',
    authHeaders
  );

  const apiRes = await pingEndpoint(
    `${label} Hub Runtime Status`,
    `https://huggingface.co/api/spaces/${spaceId}`,
    'GET',
    authHeaders,
    undefined,
    { keepBody: true }
  );

  if (apiRes.ok && apiRes.res) {
    try {
      const info = await apiRes.res.json();
      const stage = info?.runtime?.stage || 'RUNNING';
      console.log(`[KEEPALIVE] Space "${spaceId}" runtime stage: ${stage}`);

      if (
        HF_TOKEN &&
        (stage === 'SLEEPING' ||
          stage === 'PAUSED' ||
          stage === 'STOPPED' ||
          stage === 'RUNTIME_ERROR')
      ) {
        console.log(
          `[KEEPALIVE] Space "${spaceId}" is in ${stage} state — triggering automatic wake/restart...`
        );
        await pingEndpoint(
          `${label} Auto-Wake Restart`,
          `https://huggingface.co/api/spaces/${spaceId}/restart`,
          'POST',
          authHeaders
        );
      }
      return true;
    } catch {
      // ignore JSON parse issues
    }
  }
  return false;
}

async function checkAndWakeAll() {
  console.log(
    `=== Sarva-Dhāraṇī-Kośa Hugging Face Auto Keep-Alive (${new Date().toISOString()}) ===`
  );
  const criticalFailures = [];
  const checkCritical = (name, result) => {
    if (!result.ok) {
      criticalFailures.push(`${name} (HTTP ${result.status})`);
    }
  };

  // 1. Check & auto-wake MITRA-Qwen3.5 Buddhist Sutra Q&A Space + Neural TTS Space + Static Space
  await checkAndAutoWakeSpace(
    QA_SPACE_ID,
    'MITRA-Qwen3.5 Buddhist Sutra Q&A Space'
  );
  await checkAndAutoWakeSpace(TTS_SPACE_ID, 'Neural TTS API ZeroGPU Space');
  await checkAndAutoWakeSpace(SPACE_ID, 'Static Web App Space');

  // 2. Ping MITRA-Qwen3.5 Buddhist Q&A Space 0-GPU-cost health & RAG search warmup endpoints
  // Always execute critical health check even if the Hub metadata API call above transiently failed.
  await pingEndpoint('Buddhist Q&A Root', `${QA_API_URL}/`, 'GET');
  const qaHealth = await pingEndpoint('Buddhist Q&A /api/qa/health', `${QA_API_URL}/api/qa/health`, 'GET');
  checkCritical('Buddhist Q&A /api/qa/health', qaHealth);
  await pingEndpoint(
    'Buddhist Q&A Corpus RAG Index Warmup',
    `${QA_API_URL}/api/qa/search?q=${encodeURIComponent('金刚经')}&top_k=2`,
    'GET'
  );

  // 3. Ping & warm up the Live 48kHz Classical Sanskrit Neural VITS API ZeroGPU Space
  await pingEndpoint('Neural TTS API Root', `${TTS_API_URL}/`, 'GET');
  const ttsHealth = await pingEndpoint('Neural TTS API /api/health', `${TTS_API_URL}/api/health`, 'GET');
  checkCritical('Neural TTS API /api/health', ttsHealth);
  await pingEndpoint(
    'Neural TTS Warmup Syllable oṃ (male)',
    `${TTS_API_URL}/api/syllable/oM?voice=male&format=json`,
    'GET',
    {},
    undefined,
    { timeoutMs: 45_000 }
  );
  await pingEndpoint(
    'Neural TTS Warmup Syllable oṃ (female)',
    `${TTS_API_URL}/api/syllable/oM?voice=female&format=json`,
    'GET',
    {},
    undefined,
    { timeoutMs: 45_000 }
  );
  await pingEndpoint(
    'Neural TTS Warmup Verse /api/tts',
    `${TTS_API_URL}/api/tts`,
    'POST',
    { 'Content-Type': 'application/json' },
    JSON.stringify({
      text: 'gate gate pāragate pārasaṃgate bodhi svāhā',
      script: 'auto',
      voice: 'male',
      rate: 1.0,
      response_format: 'json',
    }),
    { timeoutMs: 45_000 }
  );

  // 4. Ping Live Static Web App & Standalone Phonetic Engine
  const liveWeb = await pingEndpoint('Live Web App (index.html)', `${SPACE_LIVE_URL}/index.html`, 'GET');
  checkCritical('Live Web App (index.html)', liveWeb);
  await pingEndpoint(
    'Standalone Phonetic Engine v3.0',
    `${SPACE_LIVE_URL}/sanskrit_phonetic_engine.html`,
    'HEAD'
  );

  // 5. Warm up 48kHz Sanskrit Neural VITS ONNX Model + Cloud Corpus Search Index CDN endpoints
  const modelBase = `https://huggingface.co/${MODEL_ID}/resolve/main`;
  const vocabRes = await pingEndpoint('TTS Vocab JSON', `${modelBase}/vocabs.json`, 'GET');
  checkCritical('TTS Vocab JSON', vocabRes);
  const manifestRes = await pingEndpoint('Cloud Corpus Manifest', `${modelBase}/corpus/manifest.json`, 'GET');
  checkCritical('Cloud Corpus Manifest', manifestRes);
  await pingEndpoint(
    'Cloud Search Index Gzip Shard',
    `${modelBase}/corpus/search-index-v1.json.gz`,
    'HEAD'
  );
  await pingEndpoint(
    'TTS Male ONNX Model (Range 0-1023)',
    `${modelBase}/onnx_mobile/sa.onnx`,
    'GET',
    { Range: 'bytes=0-1023' }
  );
  await pingEndpoint(
    'TTS Female ONNX Model (Range 0-1023)',
    `${modelBase}/onnx_mobile/sa_female.onnx`,
    'GET',
    { Range: 'bytes=0-1023' }
  );

  // 6. Ping Model Repo API to keep model activity fresh
  await pingEndpoint(
    'HF Model API Status',
    `https://huggingface.co/api/models/${MODEL_ID}`,
    'GET',
    authHeaders
  );

  if (criticalFailures.length > 0) {
    console.error(`[KEEPALIVE] ✗ Critical endpoint outages detected: ${criticalFailures.join(', ')}`);
    process.exitCode = 1;
    return;
  }

  console.log('=== Keep-Alive Completed Successfully ===');
}

checkAndWakeAll().catch((err) => {
  console.error('[KEEPALIVE] Unhandled error:', err);
  process.exitCode = 1;
});
