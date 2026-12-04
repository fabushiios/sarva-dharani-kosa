/**
 * tests/e2e/heirloom_translations/lib/mock_llm_server.mjs
 *
 * Ephemeral `127.0.0.1:0` OpenAI-compatible HTTP mock LLM server for opaque-box
 * E2E testing of `colab/run_batch_scripture_translation.py`.
 *
 * Capabilities:
 * - Implements `GET /health` and `POST /v1/chat/completions`.
 * - 100% wire-compatible with Step 0 context cards, Pass 1 `zh-modern` batch &
 *   single-unit prompts, Pass 2 `en` / Mitra multi-target prompts, Pass 3
 *   `world26` prompts across all 28 static-DB languages, and LLM provisional
 *   dhāraṇī IAST reconstruction prompts.
 * - Records every incoming request payload including sampling params (`min_p`,
 *   `top_k`, `repeat_last_n`, `repeat_penalty`, `temperature`, `top_p`,
 *   `max_tokens`, `chat_template_kwargs`).
 * - Programmable fault injection (`enqueueFault`, `setHandler`,
 *   `setCrashAfterRequests`) for retry self-healing, Gemma-4 thinking-channel
 *   stripping, Step 0 conflict/failure, and `.partial/` checkpoint/resume tests.
 */

import http from 'node:http';
import {
  LANG_TRANSLATION_BANKS,
  synthesizeParagraphTranslation,
} from './fixtures.mjs';

const EN_NAME_TO_LANG = Object.freeze({
  'modern simplified chinese': 'zh-modern',
  'simplified chinese': 'zh-modern',
  chinese: 'zh-modern',
  english: 'en',
  japanese: 'ja',
  korean: 'ko',
  vietnamese: 'vi',
  thai: 'th',
  tibetan: 'bo',
  burmese: 'my',
  myanmar: 'my',
  sinhala: 'si',
  khmer: 'km',
  lao: 'lo',
  hindi: 'hi',
  'cyrillic mongolian': 'mn',
  mongolian: 'mn',
  nepali: 'ne',
  tamil: 'ta',
  french: 'fr',
  german: 'de',
  spanish: 'es',
  portuguese: 'pt',
  italian: 'it',
  russian: 'ru',
  arabic: 'ar',
  indonesian: 'id',
  malay: 'ms',
  dutch: 'nl',
  polish: 'pl',
  turkish: 'tr',
  ukrainian: 'uk',
});

const SANSKRIT_MANTRA_TOKENS = [
  { word: 'oṃ', sylls: 1 },
  { word: 'namo', sylls: 2 },
  { word: 'bhagavate', sylls: 4 },
  { word: 'vairocana', sylls: 4 },
  { word: 'mahāmudrā', sylls: 4 },
  { word: 'maṇi', sylls: 2 },
  { word: 'padma', sylls: 2 },
  { word: 'jvāla', sylls: 2 },
  { word: 'pravartaya', sylls: 4 },
  { word: 'vajrasattva', sylls: 4 },
  { word: 'tathāgatāya', sylls: 5 },
  { word: 'amṛta', sylls: 3 },
  { word: 'siddhi', sylls: 2 },
  { word: 'svāhā', sylls: 2 },
  { word: 'hūṃ', sylls: 1 },
];

function synthesizeProvisionalIast(promptText) {
  // Extract the Chinese dhāraṇī block from the reconstruction prompt
  const parts = promptText.split(/\n\n+/);
  const tail = parts[parts.length - 1] || promptText;
  const cjk = tail.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g) || [];
  const targetSylls = Math.max(4, Math.min(180, cjk.length || 8));

  const words = ['oṃ'];
  let sylls = 1;
  let idx = 1;
  while (sylls + 2 < targetSylls) {
    const tok = SANSKRIT_MANTRA_TOKENS[idx % (SANSKRIT_MANTRA_TOKENS.length - 2) + 1];
    words.push(tok.word);
    sylls += tok.sylls;
    idx += 1;
  }
  words.push('svāhā');
  return words.join(' ');
}

function detectTargetLangFromPrompt(promptText, systemText) {
  const combined = `${systemText}\n${promptText}`;

  // 1. Explicit Pass 3 `Output ONLY the plain-text <Lang> translation:`
  const mOut = /Output\s+ONLY\s+the\s+plain-text\s+([A-Za-z ]+?)\s+translation\s*:/i.exec(promptText);
  if (mOut) {
    const code = EN_NAME_TO_LANG[mOut[1].trim().toLowerCase()];
    if (code) return code;
  }

  // 2. Pass 2 / Mitra `Provide your translation in <Lang>:`
  const mMitra = /Provide\s+your\s+translation\s+in\s+([A-Za-z ]+?)\s*:/i.exec(promptText);
  if (mMitra) {
    const code = EN_NAME_TO_LANG[mMitra[1].trim().toLowerCase()];
    if (code) return code;
  }

  // 3. Pass 3 header `Translate the following Buddhist scripture passage into <Lang>`
  const mInto = /Translate\s+the\s+following\s+Buddhist\s+scripture\s+passage\s+into\s+([A-Za-z ]+?)(?:\s+at\b|\s*\.|\s*$)/i.exec(
    promptText,
  );
  if (mInto) {
    const code = EN_NAME_TO_LANG[mInto[1].trim().toLowerCase()];
    if (code) return code;
  }

  // 4. System prompt fallback `producing publication-grade <Lang> translations`
  const mSys = /publication-grade\s+([A-Za-z ]+?)\s+translations/i.exec(combined);
  if (mSys) {
    const code = EN_NAME_TO_LANG[mSys[1].trim().toLowerCase()];
    if (code) return code;
  }

  // 5. Chinese modern prompts
  if (
    combined.includes('现代简体汉语白话文') ||
    combined.includes('现代汉语白话文') ||
    combined.includes('学术白话文')
  ) {
    return 'zh-modern';
  }

  return 'en';
}

function classifyRequest(messages) {
  const systemText = messages
    .filter((m) => m.role === 'system')
    .map((m) => String(m.content || ''))
    .join('\n');
  const promptText = messages
    .filter((m) => m.role !== 'system')
    .map((m) => String(m.content || ''))
    .join('\n');
  const combined = `${systemText}\n${promptText}`;

  if (
    promptText.includes('全经宏观语境与统一术语卡') ||
    (promptText.includes('"summaryZh"') && promptText.includes('"summaryEn"'))
  ) {
    return { stage: 'step0', detectedLang: 'zh-modern', systemText, promptText };
  }

  if (
    promptText.includes('Reconstruct the standard Sanskrit IAST transcription') ||
    promptText.includes('Buddhist Sanskrit philologist')
  ) {
    return { stage: 'dharani_reconstruct', detectedLang: 'sa-Latn', systemText, promptText };
  }

  if (
    promptText.includes('"scriptureId"') &&
    promptText.includes('"items"') &&
    combined.includes('白话')
  ) {
    return { stage: 'zh-modern-batch', detectedLang: 'zh-modern', systemText, promptText };
  }

  if (
    (promptText.includes('段落类型：') && promptText.includes('原文：')) ||
    combined.includes('学术白话文全译专家')
  ) {
    return { stage: 'zh-modern-single', detectedLang: 'zh-modern', systemText, promptText };
  }

  const detectedLang = detectTargetLangFromPrompt(promptText, systemText);
  if (promptText.includes('Here is a piece of text to translate:')) {
    return { stage: 'mitra', detectedLang, systemText, promptText };
  }

  if (promptText.includes('[Original Classical Chinese]:')) {
    return { stage: 'world26', detectedLang, systemText, promptText };
  }

  return { stage: 'unknown', detectedLang, systemText, promptText };
}

function extractBalancedJsonFromEnd(text) {
  const lastClose = text.lastIndexOf('}');
  if (lastClose < 0) return null;
  // Walk backward to find matching opening brace of the outermost payload JSON
  let depth = 0;
  let inStr = false;
  let escaped = false;
  for (let i = lastClose; i >= 0; i -= 1) {
    const ch = text[i];
    if (inStr) {
      if (ch === '"' && !escaped) {
        // Count preceding backslashes
        let bs = 0;
        for (let j = i - 1; j >= 0 && text[j] === '\\'; j -= 1) bs += 1;
        if (bs % 2 === 0) inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
      escaped = false;
    } else if (ch === '}') {
      depth += 1;
    } else if (ch === '{') {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(i, lastClose + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function extractSourceLzh(stage, promptText) {
  if (stage === 'zh-modern-single') {
    const idx = promptText.lastIndexOf('原文：\n');
    return idx >= 0 ? promptText.slice(idx + '原文：\n'.length).trim() : promptText;
  }
  if (stage === 'mitra') {
    const marker = 'Here is a piece of text to translate:';
    const startIdx = promptText.lastIndexOf(marker);
    if (startIdx >= 0) {
      let rest = promptText.slice(startIdx + marker.length);
      const endMatch = /\nProvide\s+(?:only\s+the\s+plain-text|your\s+translation)/i.exec(rest);
      if (endMatch) rest = rest.slice(0, endMatch.index);
      return rest.trim();
    }
  }
  if (stage === 'world26') {
    const marker = '[Original Classical Chinese]:\n';
    const startIdx = promptText.indexOf(marker);
    if (startIdx >= 0) {
      let rest = promptText.slice(startIdx + marker.length);
      const nextSection = /\n\n(?:\[Reference |Correction required:|Output ONLY)/i.exec(rest);
      if (nextSection) rest = rest.slice(0, nextSection.index);
      return rest.trim();
    }
  }
  return promptText.slice(-300).trim();
}

function matchesFault(matcher, reqRecord) {
  if (matcher === null || matcher === undefined) return true;
  if (typeof matcher === 'function') return Boolean(matcher(reqRecord));
  if (matcher instanceof RegExp) {
    return matcher.test(reqRecord.promptText) || matcher.test(reqRecord.systemText);
  }
  if (typeof matcher === 'string') {
    return (
      reqRecord.stage === matcher ||
      reqRecord.detectedLang === matcher ||
      reqRecord.promptText.includes(matcher) ||
      reqRecord.systemText.includes(matcher)
    );
  }
  return false;
}

/**
 * Start an ephemeral OpenAI-compatible mock LLM HTTP server on `127.0.0.1:0`.
 *
 * Options:
 * - `handler`: optional custom `(reqRecord, defaultRespond) => string | { status, content, rawBody }`
 * - `step0Card`: optional default Step 0 JSON card object
 * - `crashAfterRequests`: optional integer N; requests 1..N succeed, request N+1+ returns HTTP 500
 * - `crashMatchStages`: optional array of stages counted toward `crashAfterRequests`
 */
export async function startMockLlmServer(options = {}) {
  const requests = [];
  const faultQueue = [];
  let customHandler = typeof options.handler === 'function' ? options.handler : null;
  let crashAfter =
    typeof options.crashAfterRequests === 'number' ? options.crashAfterRequests : null;
  let crashMatchStages = Array.isArray(options.crashMatchStages)
    ? new Set(options.crashMatchStages)
    : null;
  let crashStatus = options.crashStatus || 500;
  let crashCountedCalls = 0;

  let callSeq = 0;
  const srcIndexByLang = new Map();

  function getStableParaIndex(lang, srcLzh) {
    let map = srcIndexByLang.get(lang);
    if (!map) {
      map = new Map();
      srcIndexByLang.set(lang, map);
    }
    if (!map.has(srcLzh)) {
      map.set(srcLzh, map.size);
    }
    return map.get(srcLzh);
  }

  function buildDefaultContent(reqRecord) {
    const { stage, detectedLang, promptText } = reqRecord;

    if (stage === 'step0') {
      const card = options.step0Card || {
        summaryZh: '本经记述毗卢遮那如来与诸大菩萨演说清净陀罗尼法门的缘起与功德利益。',
        summaryEn:
          'This scripture records Vairocana Tathāgata teaching the pure dhāraṇī practice and its benefits to the assembly.',
        tone: '庄严密教大乘经体',
        speakers: [
          { lzh: '毘盧遮那', zh: '毗卢遮那', en: 'Vairocana', role: '主佛' },
          { lzh: '觀自在菩薩', zh: '观自在菩萨', en: 'Bodhisattva Avalokiteśvara', role: '请法大士' },
        ],
        glossary: [
          { lzh: '三昧耶', zh: '三昧耶', en: 'samaya' },
          { lzh: '母陀羅尼', zh: '佛母陀罗尼', en: 'mātṛkā-dhāraṇī' },
        ],
      };
      return typeof card === 'string' ? card : JSON.stringify(card);
    }

    if (stage === 'dharani_reconstruct') {
      return synthesizeProvisionalIast(promptText);
    }

    if (stage === 'zh-modern-batch') {
      const payload = extractBalancedJsonFromEnd(promptText);
      const bank = LANG_TRANSLATION_BANKS['zh-modern'];
      const translations = {};
      const items = Array.isArray(payload?.items) ? payload.items : [];
      for (let i = 0; i < items.length; i += 1) {
        const it = items[i];
        const keyMatch = /^p?(\d+)(?::(\d+))?$/.exec(String(it.key || ''));
        const idx = keyMatch
          ? Number(keyMatch[1]) + Number(keyMatch[2] || 0)
          : getStableParaIndex('zh-modern', `${it.key}:${it.text}`);
        const text = synthesizeParagraphTranslation(
          'zh-modern',
          it.kind || 't',
          String(it.text || ''),
          idx,
        );
        translations[String(it.key)] = text;
      }
      const resp = { translations };
      if (payload?.translateMeta) {
        resp.title = bank.title;
        resp.byline = payload.bylineOriginal ? bank.byline : '';
      }
      return JSON.stringify(resp);
    }

    const lang = LANG_TRANSLATION_BANKS[detectedLang] ? detectedLang : 'en';
    const srcLzh = extractSourceLzh(stage, promptText);
    const isHeading =
      promptText.includes('经卷标题/品名') ||
      promptText.includes('scripture title, fascicle heading') ||
      promptText.includes('This is a scripture title or heading');
    const isGatha =
      promptText.includes('诗偈（必须用换行符') ||
      promptText.includes('This passage is Buddhist verse (gāthā)') ||
      promptText.includes('This is Buddhist verse (gāthā)');

    const kind = isHeading ? 'h' : 't';
    const idx = getStableParaIndex(lang, srcLzh);

    if (isHeading) {
      const bank = LANG_TRANSLATION_BANKS[lang];
      // Distinguish translator byline vs title slightly if src mentions 譯
      if (srcLzh.includes('譯') && bank.byline) {
        return bank.byline;
      }
      return bank.title;
    }

    // If prompt explicitly marks gāthā, ensure multi-line output even when source
    // used spaces/punctuation instead of '\n'
    if (isGatha) {
      const bank = LANG_TRANSLATION_BANKS[lang];
      const lineCount = Math.max(
        4,
        srcLzh
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean).length,
      );
      const lines = [];
      for (let i = 0; i < lineCount; i += 1) {
        lines.push(bank.verses[(idx + i) % bank.verses.length]);
      }
      return lines.join('\n');
    }

    return synthesizeParagraphTranslation(lang, kind, srcLzh, idx);
  }

  const server = http.createServer((req, res) => {
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');

    if (req.method === 'GET' && (urlObj.pathname === '/health' || urlObj.pathname === '/v1/health')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }

    if (req.method === 'POST' && urlObj.pathname.endsWith('/chat/completions')) {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', async () => {
        try {
          const rawText = Buffer.concat(chunks).toString('utf8');
          const body = JSON.parse(rawText || '{}');
          const messages = Array.isArray(body.messages) ? body.messages : [];
          const info = classifyRequest(messages);
          callSeq += 1;

          const reqRecord = {
            callIndex: callSeq,
            timestamp: new Date().toISOString(),
            method: req.method,
            path: urlObj.pathname,
            stage: info.stage,
            detectedLang: info.detectedLang,
            model: body.model ?? null,
            messages,
            systemText: info.systemText,
            promptText: info.promptText,
            temperature: body.temperature,
            top_p: body.top_p,
            top_k: body.top_k,
            min_p: body.min_p,
            repeat_last_n: body.repeat_last_n,
            repeat_penalty: body.repeat_penalty,
            max_tokens: body.max_tokens,
            chat_template_kwargs: body.chat_template_kwargs,
            rawBody: body,
          };
          requests.push(reqRecord);

          // Check crashAfterRequests counter
          if (crashAfter !== null) {
            const countsForCrash = !crashMatchStages || crashMatchStages.has(reqRecord.stage);
            if (countsForCrash) {
              crashCountedCalls += 1;
              if (crashCountedCalls > crashAfter) {
                res.writeHead(crashStatus, { 'Content-Type': 'application/json' });
                res.end(
                  JSON.stringify({
                    error: {
                      message: `Simulated server crash after ${crashAfter} requests (call #${crashCountedCalls})`,
                      type: 'simulated_crash',
                    },
                  }),
                );
                return;
              }
            }
          }

          // Check queued one-shot faults first
          let faultResult = null;
          for (let i = 0; i < faultQueue.length; i += 1) {
            if (matchesFault(faultQueue[i].matcher, reqRecord)) {
              const [fault] = faultQueue.splice(i, 1);
              faultResult =
                typeof fault.response === 'function'
                  ? await fault.response(reqRecord, () => buildDefaultContent(reqRecord))
                  : fault.response;
              break;
            }
          }

          let outcome = faultResult;
          if (outcome === null && customHandler) {
            outcome = await customHandler(reqRecord, () => buildDefaultContent(reqRecord));
          }
          if (outcome === null || outcome === undefined) {
            outcome = buildDefaultContent(reqRecord);
          }

          if (typeof outcome === 'string') {
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(
              JSON.stringify({
                id: `mock-cmpl-${callSeq}`,
                object: 'chat.completion',
                model: body.model || 'mock-llm',
                choices: [
                  {
                    index: 0,
                    message: { role: 'assistant', content: outcome },
                    finish_reason: 'stop',
                  },
                ],
              }),
            );
            return;
          }

          const status = Number(outcome.status || 200);
          const headers = {
            'Content-Type': 'application/json; charset=utf-8',
            ...(outcome.headers || {}),
          };
          res.writeHead(status, headers);
          if (outcome.rawBody !== undefined) {
            res.end(
              typeof outcome.rawBody === 'string'
                ? outcome.rawBody
                : JSON.stringify(outcome.rawBody),
            );
          } else if (status >= 400) {
            res.end(
              JSON.stringify({
                error: { message: outcome.content || `Simulated HTTP ${status}` },
              }),
            );
          } else {
            res.end(
              JSON.stringify({
                id: `mock-cmpl-${callSeq}`,
                object: 'chat.completion',
                model: body.model || 'mock-llm',
                choices: [
                  {
                    index: 0,
                    message: { role: 'assistant', content: String(outcome.content ?? '') },
                    finish_reason: 'stop',
                  },
                ],
              }),
            );
          }
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: String(err) } }));
        }
      });
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: `Not found: ${req.method} ${urlObj.pathname}` } }));
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;
  const apiBase = `${baseUrl}/v1`;

  return {
    server,
    port,
    baseUrl,
    apiBase,
    requests,

    /**
     * Queue a one-shot fault response.
     * - `enqueueFault(response)` matches the next request unconditionally.
     * - `enqueueFault(matcher, response)` matches when `matcher` (string|RegExp|fn) matches.
     */
    enqueueFault(matcherOrResponse, maybeResponse) {
      if (arguments.length === 1) {
        faultQueue.push({ matcher: null, response: matcherOrResponse });
      } else {
        faultQueue.push({ matcher: matcherOrResponse, response: maybeResponse });
      }
    },

    /** Replace or clear the custom request handler. */
    setHandler(fn) {
      customHandler = typeof fn === 'function' ? fn : null;
    },

    /**
     * Configure server to return HTTP 500 once more than `n` matching requests have arrived
     * (`n === null` disables crash mode).
     */
    setCrashAfterRequests(n, opts = {}) {
      crashAfter = typeof n === 'number' ? n : null;
      crashCountedCalls = 0;
      crashStatus = opts.status || 500;
      crashMatchStages = Array.isArray(opts.matchStages) ? new Set(opts.matchStages) : null;
    },

    clearFaults() {
      faultQueue.length = 0;
      crashAfter = null;
      crashCountedCalls = 0;
    },

    resetRequests() {
      requests.length = 0;
    },

    async close() {
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
