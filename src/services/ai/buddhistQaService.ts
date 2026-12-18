/**
 * src/services/ai/buddhistQaService.ts
 *
 * Frontend Streaming Client & Auto Keep-Alive Beacon for the Hugging Face MITRA-Qwen3.5
 * Buddhist Sutra Q&A API (`buddhist-nlp/mitra-qwen35-it`):
 *   - Routes through same-origin `/qa-api` edge proxy first, then dedicated Hugging Face Space
 *     (`bhrum108/sarva-dharani-kosa-buddhist-qa` by default, or user-configured Space ID)
 *   - Sends 20-minute 0-GPU-cost `/api/qa/health` keep-alive beacons during active study sessions
 *   - Provides structured local-corpus RAG preview fallback if remote Space is warming up or not yet deployed
 */
import type {
  ActiveScripturePayload,
  RagRetrievedPassage,
} from './sutraRagRetriever';
import { expandEdgeCandidateUrls } from '../../core/network/edgeOriginRouter';

export const DEFAULT_HF_QA_SPACE_ID = 'bhrum108/sarva-dharani-kosa-buddhist-qa';

export function normalizeSpaceInputToBaseUrl(rawInput: string): string {
  const trimmed = String(rawInput || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.href.replace(/\/+$/, '');
      }
      return '';
    } catch {
      return '';
    }
  }
  // Reject dangerous or non-HTTP schemes like javascript:, data:, file:, ftp:
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    return '';
  }
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(trimmed)) {
    const slug = trimmed.replace(/\//g, '-').toLowerCase();
    return `https://${slug}.hf.space`;
  }
  // Bare domain (e.g. my-space.hf.space or localhost:7860) -> safely normalize to https/http
  if (/^(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/.*)?$/i.test(trimmed)) {
    return `http://${trimmed}`;
  }
  if (/^[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?(?:\/.*)?$/i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return '';
}

function resolveDefaultHfQaUrl(): string {
  const envObj =
    typeof import.meta !== 'undefined'
      ? (import.meta as unknown as { env?: Record<string, string> }).env
      : undefined;
  if (envObj?.VITE_HF_QA_API_URL) {
    return normalizeSpaceInputToBaseUrl(envObj.VITE_HF_QA_API_URL);
  }
  const spaceId = envObj?.VITE_HF_QA_SPACE_ID || DEFAULT_HF_QA_SPACE_ID;
  return normalizeSpaceInputToBaseUrl(spaceId);
}

export const DEFAULT_HF_QA_SPACE_URL = resolveDefaultHfQaUrl();

const QA_SETTINGS_STORAGE_KEY = 'sarva_kosa_buddhist_qa_settings_v1';

export interface BuddhistQaSettings {
  customApiBaseUrl: string;
  temperature: number;
  enableWebsiteRag: boolean;
  focusActiveScripture: boolean;
}

export interface QaChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  model?: string;
  citations?: RagRetrievedPassage[];
  isOfflineFallback?: boolean;
}

export interface QaSpaceHealthStatus {
  online: boolean;
  checking: boolean;
  model: string;
  endpointUsed: string;
  backendMode?: string;
  latencyMs?: number;
  errorHint?: string;
}

export function loadBuddhistQaSettings(): BuddhistQaSettings {
  const defaults: BuddhistQaSettings = {
    customApiBaseUrl: '',
    temperature: 0.25,
    enableWebsiteRag: true,
    focusActiveScripture: true,
  };
  if (typeof window === 'undefined') return defaults;
  try {
    const raw = window.localStorage.getItem(QA_SETTINGS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<BuddhistQaSettings>;
    return {
      customApiBaseUrl:
        typeof parsed.customApiBaseUrl === 'string' ? parsed.customApiBaseUrl.trim() : '',
      temperature:
        typeof parsed.temperature === 'number' &&
        parsed.temperature >= 0.05 &&
        parsed.temperature <= 1.0
          ? parsed.temperature
          : 0.25,
      enableWebsiteRag: parsed.enableWebsiteRag !== false,
      focusActiveScripture: parsed.focusActiveScripture !== false,
    };
  } catch {
    return defaults;
  }
}

export function saveBuddhistQaSettings(settings: BuddhistQaSettings): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(QA_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage quota errors
  }
}

function getCandidateApiBases(customBaseUrl = ''): string[] {
  const normalizedCustom = normalizeSpaceInputToBaseUrl(customBaseUrl);
  if (normalizedCustom) {
    return [normalizedCustom];
  }
  const list: string[] = [];
  if (typeof window !== 'undefined' && window.location?.origin) {
    list.push(`${window.location.origin}/qa-api`);
  }
  list.push(DEFAULT_HF_QA_SPACE_URL);
  return expandEdgeCandidateUrls(list);
}

let qaKeepAliveStarted = false;
let qaKeepAliveCustomBase = '';

export function startBuddhistQaKeepAliveBeacon(customBaseUrl = ''): void {
  qaKeepAliveCustomBase = customBaseUrl;
  if (qaKeepAliveStarted || typeof window === 'undefined' || typeof fetch === 'undefined') {
    return;
  }
  const host = (window.location?.hostname || '').toLowerCase();
  const isStaticHf = host.endsWith('.static.hf.space');
  const isLocal = host === 'localhost' || host === '127.0.0.1';
  // On Cloudflare Pages origins using the default HF Space, `.github/workflows/hf-keepalive.yml`
  // already pings the QA Space every 30 min at 0 Cloudflare Worker cost.
  if (!customBaseUrl && host && !isStaticHf && !isLocal) {
    return;
  }
  qaKeepAliveStarted = true;

  const fire = async () => {
    if (typeof window === 'undefined' || typeof fetch === 'undefined') {
      return;
    }
    const ts = Date.now();
    // Ping candidates sequentially and stop only when a genuine JSON health response confirms status === 'ok'
    // (avoiding false-positive 200 HTML SPA fallback on static mirrors).
    for (const base of getCandidateApiBases(qaKeepAliveCustomBase)) {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 10_000) : null;
      try {
        const resp = await fetch(`${base}/api/qa/health?keepalive=${ts}`, {
          method: 'GET',
          mode: 'cors',
          cache: 'no-store',
          signal: ctrl?.signal,
        });
        if (!resp.ok) continue;
        const ct = (resp.headers.get('content-type') || '').toLowerCase();
        if (!ct.includes('application/json')) continue;
        const data = (await resp.json()) as { status?: string };
        if (data?.status === 'ok') {
          return;
        }
      } catch {
        // try next candidate
      } finally {
        if (timer !== null) clearTimeout(timer);
      }
    }
  };

  const bootTimer = setTimeout(() => {
    void fire().catch(() => {});
  }, 500);
  if (typeof (bootTimer as unknown as { unref?: () => void })?.unref === 'function') {
    (bootTimer as unknown as { unref: () => void }).unref();
  }
  const timer = setInterval(() => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return;
    }
    void fire().catch(() => {});
  }, 20 * 60 * 1000);

  if (typeof (timer as unknown as { unref?: () => void })?.unref === 'function') {
    (timer as unknown as { unref: () => void }).unref();
  }
}

export async function checkBuddhistQaHealth(customBaseUrl = ''): Promise<QaSpaceHealthStatus> {
  const bases = getCandidateApiBases(customBaseUrl);
  let lastError = '';

  for (const base of bases) {
    const t0 = Date.now();
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const controller = new AbortController();
      timer = setTimeout(() => controller.abort(), 8500);
      const resp = await fetch(`${base}/api/qa/health?t=${t0}`, {
        method: 'GET',
        mode: 'cors',
        cache: 'no-store',
        signal: controller.signal,
      });
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (!resp.ok) {
        lastError = `HTTP ${resp.status}`;
        continue;
      }
      const ct = (resp.headers.get('content-type') || '').toLowerCase();
      if (!ct.includes('application/json')) {
        lastError = 'Non-JSON response';
        continue;
      }
      const data = (await resp.json()) as {
        status?: string;
        model?: string;
        backendMode?: string;
      };
      if (data.status === 'ok') {
        return {
          online: true,
          checking: false,
          model: data.model || 'buddhist-nlp/mitra-qwen35-it',
          backendMode: data.backendMode,
          endpointUsed: base,
          latencyMs: Date.now() - t0,
        };
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  return {
    online: false,
    checking: false,
    model: 'buddhist-nlp/mitra-qwen35-it',
    endpointUsed: normalizeSpaceInputToBaseUrl(customBaseUrl) || DEFAULT_HF_QA_SPACE_URL,
    errorHint: lastError || 'Space 尚未推送上线或正在冷启动唤醒',
  };
}

function buildLocalCorpusFallbackAnswer(
  question: string,
  passages: RagRetrievedPassage[],
  activeScripture: ActiveScripturePayload | null
): string {
  const lines: string[] = [];
  lines.push(
    '【提示】远端 Hugging Face 微调佛经模型推理服务当前正在冷启动唤醒或暂时不可达。已先为您从本网站数据库（CBETA 全藏经与全球多语种权威梵典库）完成实时检索：'
  );
  lines.push('');

  if (activeScripture) {
    lines.push(`【当前聚焦经典】${activeScripture.titleZh}（${activeScripture.taishoNo}）`);
    if (activeScripture.originalExcerpt) {
      lines.push(activeScripture.originalExcerpt.slice(0, 400));
      lines.push('');
    }
  }

  if (passages.length > 0) {
    lines.push(`【检索命中的本库原典证据（共 ${passages.length} 条）】`);
    passages.forEach((p, idx) => {
      lines.push(
        `${idx + 1}. ${p.title}（${p.badge}${p.translator ? ` · ${p.translator}` : ''}）\n${p.snippet}`
      );
    });
    lines.push('');
    lines.push(
      '点击下方任意引用卡片的「在阅读器中打开」即可直看原卷全文；请稍候片刻重试或点击右上角刷新状态以重新连接 `buddhist-nlp/mitra-qwen35-it` 佛经大模型。'
    );
  } else {
    lines.push(
      `未在当前本地分片中直接命中「${question}」。您可以尝试输入具体经名（如《金刚经》《心经》《大悲咒》）、经号（如 T08n0235、F28n1071）或梵文词根，或在右上角「HF API 配置」中填写自定义 Hugging Face Space 地址。`
    );
  }
  return lines.join('\n');
}

export interface StreamBuddhistQaParams {
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  passages: RagRetrievedPassage[];
  activeScripture: ActiveScripturePayload | null;
  temperature: number;
  customApiBaseUrl?: string;
  signal?: AbortSignal;
  onToken: (delta: string, fullSoFar: string) => void;
  onMeta?: (modelId: string, citations?: RagRetrievedPassage[]) => void;
  onCitations?: (citations: RagRetrievedPassage[]) => void;
}

class QaRemoteStreamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QaRemoteStreamError';
  }
}

function normalizeServerCitations(raw: unknown): RagRetrievedPassage[] {
  if (!Array.isArray(raw)) return [];
  const out: RagRetrievedPassage[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const title = typeof rec.title === 'string' ? rec.title.trim() : '';
    const snippet = typeof rec.snippet === 'string' ? rec.snippet.trim() : '';
    if (!title && !snippet) continue;
    const sourceKindRaw = typeof rec.sourceKind === 'string' ? rec.sourceKind : 'kosa-entry';
    const sourceKind: RagRetrievedPassage['sourceKind'] =
      sourceKindRaw === 'active-reader' || sourceKindRaw === 'canon-scripture'
        ? sourceKindRaw
        : 'kosa-entry';
    out.push({
      id: `srv-cit-${i}-${String(rec.canonId || rec.entryId || i)}`,
      sourceKind,
      entryId: typeof rec.entryId === 'string' ? rec.entryId : undefined,
      canonId: typeof rec.canonId === 'string' ? rec.canonId : undefined,
      title: title || String(rec.canonId || '原典引用'),
      badge: typeof rec.badge === 'string' && rec.badge ? rec.badge : '网站原典库',
      translator: typeof rec.translator === 'string' ? rec.translator : '',
      snippet,
      url: typeof rec.url === 'string' ? rec.url : undefined,
    });
  }
  return out;
}

export async function streamBuddhistQaChat(
  params: StreamBuddhistQaParams
): Promise<{
  content: string;
  model: string;
  isOfflineFallback: boolean;
  serverCitations?: RagRetrievedPassage[];
}> {
  const {
    history,
    passages,
    activeScripture,
    temperature,
    customApiBaseUrl = '',
    signal,
    onToken,
    onMeta,
    onCitations,
  } = params;

  const bases = getCandidateApiBases(customApiBaseUrl);
  const ragPayload = passages.map((p) => ({
    entryId: p.entryId || '',
    canonId: p.canonId || '',
    title: p.title,
    badge: p.badge,
    translator: p.translator,
    snippet: p.snippet,
    url: p.url || '',
  }));

  let lastRemoteStreamError: Error | null = null;

  for (const base of bases) {
    try {
      const resp = await fetch(`${base}/api/qa/chat`, {
        method: 'POST',
        mode: 'cors',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream, application/json',
        },
        body: JSON.stringify({
          messages: history,
          ragContext: ragPayload,
          activeScripture,
          enableServerRag: true,
          stream: true,
          temperature,
          maxTokens: 1024,
        }),
        signal,
      });

      if (!resp.ok) continue;

      const ct = (resp.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('text/html')) continue;

      if (ct.includes('application/json')) {
        const json = (await resp.json()) as {
          answer?: string;
          model?: string;
          citations?: unknown;
        };
        const ans = (json.answer || '').trim();
        const serverCitations = normalizeServerCitations(json.citations);
        if (ans) {
          onMeta?.(json.model || 'buddhist-nlp/mitra-qwen35-it', serverCitations);
          if (serverCitations.length > 0) {
            onCitations?.(serverCitations);
          }
          onToken(ans, ans);
          return {
            content: ans,
            model: json.model || 'buddhist-nlp/mitra-qwen35-it',
            isOfflineFallback: false,
            ...(serverCitations.length > 0 ? { serverCitations } : {}),
          };
        }
        continue;
      }

      if (!resp.body) continue;

      const reader = resp.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let accumulated = '';
      let activeModel = 'buddhist-nlp/mitra-qwen35-it';
      let serverCitations: RagRetrievedPassage[] = [];

      const processRawEventBlock = (rawEv: string) => {
        for (const line of rawEv.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const dataStr = trimmed.slice(5).trim();
          if (!dataStr || dataStr === '[DONE]') continue;
          let ev: {
            type?: string;
            model?: string;
            content?: string;
            error?: string;
            citations?: unknown;
          };
          try {
            ev = JSON.parse(dataStr);
          } catch {
            // Ignore malformed or partial JSON frame
            continue;
          }
          if (ev.type === 'meta') {
            if (ev.model) {
              activeModel = ev.model;
            }
            const parsedCitations = normalizeServerCitations(ev.citations);
            if (parsedCitations.length > 0) {
              serverCitations = parsedCitations;
              onCitations?.(parsedCitations);
            }
            onMeta?.(activeModel, serverCitations.length > 0 ? serverCitations : undefined);
          } else if (ev.type === 'delta' && ev.content) {
            accumulated += ev.content;
            onToken(ev.content, accumulated);
          } else if (ev.type === 'error' && ev.error) {
            throw new QaRemoteStreamError(ev.error);
          }
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          buffer += decoder.decode();
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split(/\r?\n\r?\n/);
        buffer = events.pop() || '';
        for (const rawEv of events) {
          processRawEventBlock(rawEv);
        }
      }

      // Flush any trailing SSE frame that ended at EOF without a final blank line
      if (buffer.trim()) {
        processRawEventBlock(buffer);
      }

      if (accumulated.trim()) {
        return {
          content: accumulated.trim(),
          model: activeModel,
          isOfflineFallback: false,
          ...(serverCitations.length > 0 ? { serverCitations } : {}),
        };
      }
    } catch (err) {
      if (signal?.aborted) {
        throw err;
      }
      if (err instanceof QaRemoteStreamError) {
        lastRemoteStreamError = err;
        break;
      }
    }
  }

  if (lastRemoteStreamError) {
    throw lastRemoteStreamError;
  }

  const latestUserQuestion =
    [...history].reverse().find((m) => m.role === 'user')?.content || '';
  const fallback = buildLocalCorpusFallbackAnswer(latestUserQuestion, passages, activeScripture);
  onToken(fallback, fallback);
  return {
    content: fallback,
    model: 'local-corpus-rag-fallback',
    isOfflineFallback: true,
  };
}
