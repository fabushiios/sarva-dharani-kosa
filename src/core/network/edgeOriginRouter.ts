/**
 * src/core/network/edgeOriginRouter.ts
 *
 * Layer-2 Real-Time Per-User Multi-Origin Dynamic Router & Hedged Failover Engine
 * for Sarva-Dhāraṇī-Kośa (梵音宝典):
 *
 * Solves the real-world Mainland China three-carrier (Telecom / Unicom / Mobile) routing reality:
 * - Never hardcodes arbitrary "optimized IPs" (which break TLS SNI/certificates in browsers).
 * - Dynamically measures ALL verified legal HTTPS origins (e.g. Cloudflare `sarvakosa.com` vs
 *   Tencent EdgeOne `cn.sarvakosa.com`, plus any future TLS-verified carrier origins added to
 *   `/edge-routing.json` such as `ct.sarvakosa.com` / `cu.sarvakosa.com` / `cm.sarvakosa.com`)
 *   directly from the visitor's real browser, real city, real carrier, and real time window.
 * - Uses zero-Worker static `/edge-probe.json` with `cache: 'no-store'` (no query string) so
 *   both Cloudflare and EdgeOne answer directly from edge cache without origin-pull overhead.
 * - Short-term persistence (10-minute TTL in `localStorage`) invalidated automatically on
 *   network switch (`navigator.connection.change` / `online`) or circuit-breaker trips.
 * - Staggered request hedging for idempotent `GET`/`HEAD` requests: starts on the winning
 *   origin, automatically races the backup origin if headers stall past the adaptive hedge
 *   threshold or fail immediately, cancels the loser, and updates live EWMA health scores.
 * - Sequential failover (never double-fires!) for non-idempotent `POST` requests.
 * - Synchronizes active origin state to Service Worker (`public/sw.js` v19) so cached assets,
 *   lazy JS chunks, fonts, corpus shards, ONNX models, and navigation SWR all ride the fastest line.
 */

export type EdgeProvider = 'cloudflare' | 'edgeone' | 'carrier-edge' | 'custom';

export interface EdgeOriginDescriptor {
  id: string;
  origin: string;
  host: string;
  provider: EdgeProvider;
  labelZh: string;
  shortLabel: string;
  enabled: boolean;
  tlsVerified: boolean;
  priority: number;
}

export interface EdgeOriginStats {
  ewmaMs: number | null;
  lastRttMs: number | null;
  lastCheckedAt: number;
  lastSuccessAt: number;
  consecutiveFailures: number;
  circuitOpenUntil: number;
  totalSuccesses: number;
  totalFailures: number;
  lastError: string | null;
}

export interface EdgeRoutingCarrierRecommendation {
  nameZh: string;
  recommendedOriginId: string;
  fallbackOriginId: string;
  reason?: string;
  metrics?: Record<
    string,
    {
      successRate: number;
      p50Ms: number | null;
      p90Ms: number | null;
      sampleCount: number;
    }
  >;
}

export interface EdgeRoutingManifest {
  version: number;
  generatedAt: string;
  source?: string;
  probePath?: string;
  cacheTtlMs?: number;
  hedge?: {
    minDelayMs?: number;
    maxDelayMs?: number;
    ewmaMultiplier?: number;
  };
  origins: EdgeOriginDescriptor[];
  carriers?: Record<string, EdgeRoutingCarrierRecommendation>;
}

export type EdgeRouteMode = 'auto' | 'manual';

export interface EdgeRouterSnapshot {
  active: boolean;
  mode: EdgeRouteMode;
  pinnedOriginId: string | null;
  preferredOriginId: string;
  currentPageOrigin: string;
  origins: EdgeOriginDescriptor[];
  statsById: Record<string, EdgeOriginStats>;
  probing: boolean;
  lastProbeAt: number;
  hedgeRescues: number;
  failovers: number;
  manifestGeneratedAt: string | null;
}

export interface EdgeFetchOptions {
  timeoutMs?: number;
  hedgeDelayMs?: number;
  disableHedge?: boolean;
  /** Reject 200 text/html responses (prevents SPA fallback / ISP hijack winning races). Default true for non-HTML paths. */
  rejectHtml?: boolean;
  validateResponse?: (resp: Response) => boolean;
}

interface PersistedEdgeRouteState {
  version: number;
  mode: EdgeRouteMode;
  pinnedOriginId: string | null;
  preferredOriginId: string;
  updatedAt: number;
  networkKey: string;
  statsById: Record<string, EdgeOriginStats>;
}

interface BootProbeResult {
  id: string;
  origin: string;
  ok: boolean;
  rttMs: number | null;
  error?: string;
}

interface SarvaEdgeBootPayload {
  startedAt?: number;
  currentOrigin?: string;
  preferredOrigin?: string;
  preferredId?: string;
  results?: BootProbeResult[];
  probePromise?: Promise<BootProbeResult[]>;
}

export const EDGE_ROUTE_STORAGE_KEY = 'sarva_edge_route_v1';
export const EDGE_PROBE_PATH = '/edge-probe.json';
export const EDGE_ROUTING_MANIFEST_PATH = '/edge-routing.json';
export const EDGE_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes short-term memory
export const EDGE_PROBE_TIMEOUT_MS = 2400;
export const EDGE_MIN_HEDGE_DELAY_MS = 450;
export const EDGE_MAX_HEDGE_DELAY_MS = 1400;
export const EDGE_HEDGE_EWMA_MULTIPLIER = 1.8;
const CIRCUIT_BASE_COOLDOWN_MS = 60_000;
const CIRCUIT_MAX_COOLDOWN_MS = 300_000;
const HYSTERESIS_MIN_DIFF_MS = 40;
const HYSTERESIS_MIN_RATIO = 0.15;
const EWMA_ALPHA = 0.6;

export const PRODUCTION_MULTI_ORIGIN_HOSTS = new Set<string>([
  'sarvakosa.com',
  'www.sarvakosa.com',
  'cn.sarvakosa.com',
]);

export const DEFAULT_PRODUCTION_ORIGINS: readonly EdgeOriginDescriptor[] = [
  {
    id: 'cf',
    origin: 'https://sarvakosa.com',
    host: 'sarvakosa.com',
    provider: 'cloudflare',
    labelZh: 'Cloudflare 全球',
    shortLabel: 'CF',
    enabled: true,
    tlsVerified: true,
    priority: 1,
  },
  {
    id: 'eo',
    origin: 'https://cn.sarvakosa.com',
    host: 'cn.sarvakosa.com',
    provider: 'edgeone',
    labelZh: 'EdgeOne 亚太加速',
    shortLabel: 'EO',
    enabled: true,
    tlsVerified: true,
    priority: 2,
  },
];

function createEmptyStats(): EdgeOriginStats {
  return {
    ewmaMs: null,
    lastRttMs: null,
    lastCheckedAt: 0,
    lastSuccessAt: 0,
    consecutiveFailures: 0,
    circuitOpenUntil: 0,
    totalSuccesses: 0,
    totalFailures: 0,
    lastError: null,
  };
}

function nowMs(): number {
  return Date.now();
}

function perfNow(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function getNetworkFingerprint(): string {
  try {
    if (typeof navigator === 'undefined') return 'unknown';
    const nav = navigator as Navigator & {
      connection?: { type?: string; effectiveType?: string; downlink?: number };
    };
    const conn = nav.connection;
    if (!conn) return 'default';
    return `${conn.type || 'any'}:${conn.effectiveType || 'any'}`;
  } catch {
    return 'default';
  }
}

function isAllowedManagedHost(host: string): boolean {
  const lower = host.trim().toLowerCase();
  return lower === 'sarvakosa.com' || lower.endsWith('.sarvakosa.com');
}

function normalizeOriginUrl(raw: string): { origin: string; host: string } | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return { origin: parsed.origin, host: parsed.hostname.toLowerCase() };
  } catch {
    return null;
  }
}

function isHtmlContentType(resp: Response): boolean {
  const ct = (resp.headers?.get?.('content-type') || '').toLowerCase();
  return ct.includes('text/html') || ct.includes('application/xhtml');
}

function looksLikeHtmlPath(pathname: string): boolean {
  return pathname === '/' || pathname.endsWith('.html') || pathname.endsWith('.htm');
}

type EdgeRouterListener = (snapshot: EdgeRouterSnapshot) => void;

class EdgeOriginRouterEngine {
  private initialized = false;
  private active = false;
  private mode: EdgeRouteMode = 'auto';
  private pinnedOriginId: string | null = null;
  private preferredOriginId = 'cf';
  private currentPageOrigin = '';
  private origins: EdgeOriginDescriptor[] = [];
  private statsById: Record<string, EdgeOriginStats> = {};
  private probing = false;
  private inFlightProbe: Promise<EdgeRouterSnapshot> | null = null;
  private lastProbeAt = 0;
  private hedgeRescues = 0;
  private failovers = 0;
  private manifestGeneratedAt: string | null = null;
  private minHedgeDelayMs = EDGE_MIN_HEDGE_DELAY_MS;
  private maxHedgeDelayMs = EDGE_MAX_HEDGE_DELAY_MS;
  private hedgeEwmaMultiplier = EDGE_HEDGE_EWMA_MULTIPLIER;
  private listeners = new Set<EdgeRouterListener>();
  private cleanupHooks: Array<() => void> = [];
  private customOriginsOverride: EdgeOriginDescriptor[] | null = null;
  private cachedSnapshot: EdgeRouterSnapshot | null = null;

  public init(options?: { eagerBackgroundProbe?: boolean }): void {
    const pageOrigin =
      typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
    const pageHost =
      typeof window !== 'undefined' && window.location?.hostname
        ? window.location.hostname.toLowerCase()
        : '';

    if (this.initialized) {
      // Re-evaluate automatically if host/origin changed (e.g. test suites mutating window.location)
      if (!this.customOriginsOverride && pageOrigin !== this.currentPageOrigin) {
        this.resetForTests();
      } else {
        if (options?.eagerBackgroundProbe && this.active && !this.lastProbeAt && !this.probing) {
          void this.refreshManifestAndProbeIfStale();
        }
        return;
      }
    }
    this.initialized = true;

    this.currentPageOrigin = pageOrigin;

    if (this.customOriginsOverride && this.customOriginsOverride.length >= 2) {
      this.origins = this.customOriginsOverride.map((o) => ({ ...o }));
      this.active = true;
    } else if (PRODUCTION_MULTI_ORIGIN_HOSTS.has(pageHost)) {
      this.origins = this.buildProductionOrigins(pageHost, pageOrigin);
      this.active = this.origins.length >= 2;
    } else {
      this.origins = [];
      this.active = false;
    }

    for (const o of this.origins) {
      if (!this.statsById[o.id]) {
        this.statsById[o.id] = createEmptyStats();
      }
    }

    if (!this.active) {
      this.preferredOriginId = this.origins[0]?.id || 'cf';
      this.invalidateSnapshot();
      return;
    }

    // Default preferred origin starts with the page's current origin until telemetry proves otherwise
    const currentMatch = this.origins.find((o) => o.origin === pageOrigin || o.host === pageHost);
    this.preferredOriginId = currentMatch ? currentMatch.id : this.origins[0].id;

    // 1. Hydrate short-term persisted state (if valid TTL and same network fingerprint)
    this.hydratePersistedState();

    // 2. Adopt early inline <head> boot probe if present
    this.adoptBootProbe();

    // 3. Listen for network changes / online / SW controller changes
    this.attachBrowserListeners();

    // 4. Sync initial state to Service Worker
    this.syncStateToServiceWorker();

    // 5. Only run background manifest/probe automatically on explicit app boot (`initEdgeOriginRouter()`),
    //    never preempting a caller's first `edgeFetch()` request on lazy initialization.
    if (options?.eagerBackgroundProbe) {
      void this.refreshManifestAndProbeIfStale();
    }
    this.invalidateSnapshot();
  }

  private buildProductionOrigins(pageHost: string, pageOrigin: string): EdgeOriginDescriptor[] {
    return DEFAULT_PRODUCTION_ORIGINS.map((desc) => {
      if (desc.id === 'cf' && pageHost === 'www.sarvakosa.com' && pageOrigin) {
        return {
          ...desc,
          origin: pageOrigin,
          host: pageHost,
        };
      }
      return { ...desc };
    });
  }

  public configureForTest(options: {
    origins?: EdgeOriginDescriptor[];
    currentPageOrigin?: string;
    active?: boolean;
  }): void {
    this.resetForTests();
    this.customOriginsOverride = options.origins ? options.origins.map((o) => ({ ...o })) : null;
    this.initialized = true;
    this.currentPageOrigin = options.currentPageOrigin || options.origins?.[0]?.origin || '';
    this.origins = options.origins ? options.origins.map((o) => ({ ...o })) : [];
    this.active = options.active ?? this.origins.length >= 2;
    this.statsById = {};
    for (const o of this.origins) {
      this.statsById[o.id] = createEmptyStats();
    }
    this.preferredOriginId = this.origins[0]?.id || 'cf';
    this.invalidateSnapshot();
  }

  public resetForTests(): void {
    for (const fn of this.cleanupHooks) {
      try {
        fn();
      } catch {
        // ignore cleanup errors
      }
    }
    this.cleanupHooks = [];
    this.initialized = false;
    this.active = false;
    this.mode = 'auto';
    this.pinnedOriginId = null;
    this.preferredOriginId = 'cf';
    this.currentPageOrigin = '';
    this.origins = [];
    this.statsById = {};
    this.probing = false;
    this.inFlightProbe = null;
    this.lastProbeAt = 0;
    this.hedgeRescues = 0;
    this.failovers = 0;
    this.manifestGeneratedAt = null;
    this.minHedgeDelayMs = EDGE_MIN_HEDGE_DELAY_MS;
    this.maxHedgeDelayMs = EDGE_MAX_HEDGE_DELAY_MS;
    this.hedgeEwmaMultiplier = EDGE_HEDGE_EWMA_MULTIPLIER;
    this.customOriginsOverride = null;
    this.listeners.clear();
    this.invalidateSnapshot();
  }

  public isActive(): boolean {
    if (!this.initialized) this.init();
    return this.active && this.origins.length >= 2;
  }

  public getSnapshot(): EdgeRouterSnapshot {
    if (!this.initialized) this.init();
    if (!this.cachedSnapshot) {
      const clonedStats: Record<string, EdgeOriginStats> = {};
      for (const [k, v] of Object.entries(this.statsById)) {
        clonedStats[k] = { ...v };
      }
      this.cachedSnapshot = {
        active: this.active,
        mode: this.mode,
        pinnedOriginId: this.pinnedOriginId,
        preferredOriginId: this.preferredOriginId,
        currentPageOrigin: this.currentPageOrigin,
        origins: this.origins.map((o) => ({ ...o })),
        statsById: clonedStats,
        probing: this.probing,
        lastProbeAt: this.lastProbeAt,
        hedgeRescues: this.hedgeRescues,
        failovers: this.failovers,
        manifestGeneratedAt: this.manifestGeneratedAt,
      };
    }
    return this.cachedSnapshot;
  }

  public subscribe(listener: EdgeRouterListener): () => void {
    if (!this.initialized) this.init();
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private invalidateSnapshot(): void {
    this.cachedSnapshot = null;
  }

  private emit(): void {
    this.invalidateSnapshot();
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      try {
        listener(snap);
      } catch {
        // ignore subscriber errors
      }
    }
  }

  private hydratePersistedState(): void {
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
      const raw = window.localStorage.getItem(EDGE_ROUTE_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<PersistedEdgeRouteState>;
      if (!parsed || parsed.version !== 1) return;

      if (parsed.mode === 'manual' && typeof parsed.pinnedOriginId === 'string') {
        const exists = this.origins.some((o) => o.id === parsed.pinnedOriginId);
        if (exists) {
          this.mode = 'manual';
          this.pinnedOriginId = parsed.pinnedOriginId;
          this.preferredOriginId = parsed.pinnedOriginId;
        }
      }

      const ageMs = nowMs() - (typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0);
      const sameNet = !parsed.networkKey || parsed.networkKey === getNetworkFingerprint();
      if (ageMs >= 0 && ageMs <= EDGE_CACHE_TTL_MS && sameNet && parsed.statsById) {
        for (const o of this.origins) {
          const st = parsed.statsById[o.id];
          if (st && typeof st === 'object') {
            this.statsById[o.id] = {
              ...createEmptyStats(),
              ewmaMs: typeof st.ewmaMs === 'number' && Number.isFinite(st.ewmaMs) ? st.ewmaMs : null,
              lastRttMs:
                typeof st.lastRttMs === 'number' && Number.isFinite(st.lastRttMs) ? st.lastRttMs : null,
              lastCheckedAt: typeof st.lastCheckedAt === 'number' ? st.lastCheckedAt : 0,
              lastSuccessAt: typeof st.lastSuccessAt === 'number' ? st.lastSuccessAt : 0,
              consecutiveFailures:
                typeof st.consecutiveFailures === 'number' ? st.consecutiveFailures : 0,
              circuitOpenUntil: typeof st.circuitOpenUntil === 'number' ? st.circuitOpenUntil : 0,
              totalSuccesses: typeof st.totalSuccesses === 'number' ? st.totalSuccesses : 0,
              totalFailures: typeof st.totalFailures === 'number' ? st.totalFailures : 0,
              lastError: typeof st.lastError === 'string' ? st.lastError : null,
            };
          }
        }
        this.lastProbeAt = typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0;
        if (
          this.mode === 'auto' &&
          typeof parsed.preferredOriginId === 'string' &&
          this.origins.some((o) => o.id === parsed.preferredOriginId)
        ) {
          this.preferredOriginId = parsed.preferredOriginId;
        }
        this.recomputePreferredOrigin();
      }
    } catch {
      // ignore corrupted localStorage
    }
  }

  private persistState(): void {
    if (typeof window === 'undefined' || !window.localStorage || !this.active) return;
    try {
      const payload: PersistedEdgeRouteState = {
        version: 1,
        mode: this.mode,
        pinnedOriginId: this.pinnedOriginId,
        preferredOriginId: this.preferredOriginId,
        updatedAt: this.lastProbeAt || nowMs(),
        networkKey: getNetworkFingerprint(),
        statsById: this.statsById,
      };
      window.localStorage.setItem(EDGE_ROUTE_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // ignore quota/private-mode errors
    }
  }

  private adoptBootProbe(): void {
    if (typeof window === 'undefined') return;
    const boot = (window as unknown as { __SARVA_EDGE_BOOT__?: SarvaEdgeBootPayload })
      .__SARVA_EDGE_BOOT__;
    if (!boot) return;

    const applyResults = (results: BootProbeResult[]) => {
      if (!Array.isArray(results) || results.length === 0) return;
      let changed = false;
      for (const item of results) {
        const match = this.origins.find((o) => o.id === item.id || o.origin === item.origin);
        if (!match) continue;
        if (item.ok && typeof item.rttMs === 'number' && Number.isFinite(item.rttMs)) {
          this.recordSuccessInternal(match.id, item.rttMs);
          changed = true;
        } else if (!item.ok) {
          this.recordFailureInternal(match.id, item.error || 'boot-probe-failed');
          changed = true;
        }
      }
      if (changed) {
        this.lastProbeAt = nowMs();
        this.recomputePreferredOrigin();
        this.persistState();
        this.syncStateToServiceWorker();
        this.emit();
      }
    };

    if (Array.isArray(boot.results) && boot.results.length > 0) {
      applyResults(boot.results);
    } else if (boot.probePromise && typeof boot.probePromise.then === 'function') {
      this.probing = true;
      void boot.probePromise
        .then((res) => {
          this.probing = false;
          applyResults(res);
        })
        .catch(() => {
          this.probing = false;
          this.emit();
        });
    }
  }

  private attachBrowserListeners(): void {
    if (typeof window === 'undefined') return;

    if (typeof window.addEventListener === 'function') {
      const onOnline = () => {
        void this.probeAllOrigins(true);
      };
      window.addEventListener('online', onOnline);
      this.cleanupHooks.push(() => {
        if (typeof window.removeEventListener === 'function') {
          window.removeEventListener('online', onOnline);
        }
      });
    }

    try {
      const nav = navigator as Navigator & {
        connection?: EventTarget & { type?: string; effectiveType?: string };
      };
      if (nav.connection && typeof nav.connection.addEventListener === 'function') {
        const onConnChange = () => {
          // Network changed (e.g. Wi-Fi <-> 5G/4G): clear circuit breakers and re-probe immediately
          for (const st of Object.values(this.statsById)) {
            st.circuitOpenUntil = 0;
            st.consecutiveFailures = 0;
          }
          void this.probeAllOrigins(true);
        };
        nav.connection.addEventListener('change', onConnChange);
        this.cleanupHooks.push(() => nav.connection?.removeEventListener('change', onConnChange));
      }
    } catch {
      // ignore unsupported NetworkInformation API
    }

    try {
      if ('serviceWorker' in navigator && navigator.serviceWorker) {
        const onControllerChange = () => {
          this.syncStateToServiceWorker();
        };
        navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
        this.cleanupHooks.push(() =>
          navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange)
        );
      }
    } catch {
      // ignore unsupported SW API
    }
  }

  private async refreshManifestAndProbeIfStale(): Promise<void> {
    if (!this.active) return;

    // Fetch static `/edge-routing.json` to discover any newly enabled TLS-verified origins
    // (e.g. future `ct.sarvakosa.com` / `cu.sarvakosa.com` / `cm.sarvakosa.com`).
    try {
      const resp = await fetch(EDGE_ROUTING_MANIFEST_PATH, { cache: 'default' });
      if (resp && resp.ok && !isHtmlContentType(resp)) {
        const manifest = (await resp.json()) as Partial<EdgeRoutingManifest>;
        if (manifest && Array.isArray(manifest.origins)) {
          this.mergeManifestOrigins(manifest);
        }
      }
    } catch {
      // Manifest is optional enhancement; built-in CF + EO defaults stay active
    }

    const isStale = !this.lastProbeAt || nowMs() - this.lastProbeAt > EDGE_CACHE_TTL_MS;
    if (isStale && !this.probing) {
      void this.probeAllOrigins(false);
    }
  }

  public mergeManifestOrigins(manifest: Partial<EdgeRoutingManifest>): void {
    if (typeof manifest.generatedAt === 'string') {
      this.manifestGeneratedAt = manifest.generatedAt;
    }
    if (manifest.hedge) {
      if (typeof manifest.hedge.minDelayMs === 'number' && manifest.hedge.minDelayMs >= 150) {
        this.minHedgeDelayMs = manifest.hedge.minDelayMs;
      }
      if (typeof manifest.hedge.maxDelayMs === 'number' && manifest.hedge.maxDelayMs >= 300) {
        this.maxHedgeDelayMs = manifest.hedge.maxDelayMs;
      }
      if (typeof manifest.hedge.ewmaMultiplier === 'number' && manifest.hedge.ewmaMultiplier >= 1.1) {
        this.hedgeEwmaMultiplier = manifest.hedge.ewmaMultiplier;
      }
    }

    if (!Array.isArray(manifest.origins)) return;
    let added = false;
    for (const candidate of manifest.origins) {
      if (!candidate || !candidate.enabled || !candidate.tlsVerified) continue;
      if (typeof candidate.id !== 'string' || typeof candidate.origin !== 'string') continue;
      const norm = normalizeOriginUrl(candidate.origin);
      if (!norm || !isAllowedManagedHost(norm.host)) continue;
      if (this.origins.some((o) => o.id === candidate.id || o.host === norm.host)) continue;
      this.origins.push({
        id: candidate.id,
        origin: norm.origin,
        host: norm.host,
        provider: candidate.provider || 'carrier-edge',
        labelZh: candidate.labelZh || candidate.id,
        shortLabel: candidate.shortLabel || candidate.id.toUpperCase(),
        enabled: true,
        tlsVerified: true,
        priority: typeof candidate.priority === 'number' ? candidate.priority : 10,
      });
      this.statsById[candidate.id] = createEmptyStats();
      added = true;
    }
    if (added) {
      this.syncStateToServiceWorker();
      this.emit();
    }
  }

  public isCircuitOpen(originId: string, ts = nowMs()): boolean {
    const st = this.statsById[originId];
    return Boolean(st && st.circuitOpenUntil > ts);
  }

  public getRankedOrigins(): EdgeOriginDescriptor[] {
    if (!this.initialized) this.init();
    if (!this.active || this.origins.length === 0) return [];

    const ts = nowMs();

    if (this.mode === 'manual' && this.pinnedOriginId) {
      const pinned = this.origins.find((o) => o.id === this.pinnedOriginId);
      if (pinned) {
        const rest = this.origins
          .filter((o) => o.id !== pinned.id)
          .sort((a, b) => this.compareOrigins(a, b, ts));
        return [pinned, ...rest];
      }
    }

    const sorted = [...this.origins].sort((a, b) => this.compareOrigins(a, b, ts));

    // Keep current preferredOriginId first when healthy & still within hysteresis margin
    const prefIdx = sorted.findIndex((o) => o.id === this.preferredOriginId);
    if (prefIdx > 0) {
      const pref = sorted[prefIdx];
      const best = sorted[0];
      const prefStats = this.statsById[pref.id];
      const bestStats = this.statsById[best.id];
      if (
        !this.isCircuitOpen(pref.id, ts) &&
        prefStats?.ewmaMs !== null &&
        bestStats?.ewmaMs !== null &&
        prefStats.consecutiveFailures === 0
      ) {
        const diff = prefStats.ewmaMs - bestStats.ewmaMs;
        const ratio = prefStats.ewmaMs > 0 ? diff / prefStats.ewmaMs : 0;
        if (diff < HYSTERESIS_MIN_DIFF_MS || ratio < HYSTERESIS_MIN_RATIO) {
          sorted.splice(prefIdx, 1);
          sorted.unshift(pref);
        }
      }
    }

    return sorted;
  }

  private compareOrigins(a: EdgeOriginDescriptor, b: EdgeOriginDescriptor, ts: number): number {
    const aOpen = this.isCircuitOpen(a.id, ts);
    const bOpen = this.isCircuitOpen(b.id, ts);
    if (aOpen !== bOpen) return aOpen ? 1 : -1;

    const aSt = this.statsById[a.id];
    const bSt = this.statsById[b.id];

    const aScore = this.computeEffectiveScore(a, aSt);
    const bScore = this.computeEffectiveScore(b, bSt);
    if (aScore !== bScore) return aScore - bScore;

    // Tie-breaker: prefer current page origin to reuse existing HTTP/2 connection
    if (a.origin === this.currentPageOrigin) return -1;
    if (b.origin === this.currentPageOrigin) return 1;
    return a.priority - b.priority;
  }

  private computeEffectiveScore(desc: EdgeOriginDescriptor, st?: EdgeOriginStats): number {
    if (!st) return 2000 + desc.priority * 10;
    const baseMs = st.ewmaMs !== null ? st.ewmaMs : 1500 + desc.priority * 20;
    const failurePenalty = st.consecutiveFailures * 5000;
    return baseMs + failurePenalty;
  }

  private recomputePreferredOrigin(): void {
    const ranked = this.getRankedOrigins();
    if (ranked.length > 0) {
      this.preferredOriginId = ranked[0].id;
    }
  }

  private recordSuccessInternal(originId: string, rttMs: number): void {
    const st = this.statsById[originId] || (this.statsById[originId] = createEmptyStats());
    const clampedRtt = Math.max(1, Math.min(30_000, Math.round(rttMs)));
    st.ewmaMs =
      st.ewmaMs === null
        ? clampedRtt
        : Math.round(st.ewmaMs * (1 - EWMA_ALPHA) + clampedRtt * EWMA_ALPHA);
    st.lastRttMs = clampedRtt;
    st.lastCheckedAt = nowMs();
    st.lastSuccessAt = st.lastCheckedAt;
    st.consecutiveFailures = 0;
    st.circuitOpenUntil = 0;
    st.totalSuccesses += 1;
    st.lastError = null;
  }

  private recordFailureInternal(originId: string, reason: string): void {
    const st = this.statsById[originId] || (this.statsById[originId] = createEmptyStats());
    st.lastCheckedAt = nowMs();
    st.consecutiveFailures += 1;
    st.totalFailures += 1;
    st.lastError = reason;
    // Open circuit immediately on failure (60s -> 120s -> 240s -> max 300s) so broken carrier routes don't stall UX
    const cooldown = Math.min(
      CIRCUIT_MAX_COOLDOWN_MS,
      CIRCUIT_BASE_COOLDOWN_MS * Math.pow(2, Math.min(3, st.consecutiveFailures - 1))
    );
    st.circuitOpenUntil = st.lastCheckedAt + cooldown;
  }

  public recordSuccess(originId: string, rttMs: number): void {
    if (!this.active) return;
    this.recordSuccessInternal(originId, rttMs);
    this.recomputePreferredOrigin();
    this.persistState();
    this.syncStateToServiceWorker();
    this.emit();
  }

  public recordFailure(originId: string, reason: string): void {
    if (!this.active) return;
    this.recordFailureInternal(originId, reason);
    this.recomputePreferredOrigin();
    this.persistState();
    this.syncStateToServiceWorker();
    this.emit();
  }

  public setMode(mode: EdgeRouteMode, pinnedOriginId?: string | null): EdgeRouterSnapshot {
    if (!this.initialized) this.init();
    if (mode === 'manual' && pinnedOriginId && this.origins.some((o) => o.id === pinnedOriginId)) {
      this.mode = 'manual';
      this.pinnedOriginId = pinnedOriginId;
      this.preferredOriginId = pinnedOriginId;
      // Clear circuit breaker on manually pinned origin so user can force-test it
      const st = this.statsById[pinnedOriginId];
      if (st) st.circuitOpenUntil = 0;
    } else {
      this.mode = 'auto';
      this.pinnedOriginId = null;
      this.recomputePreferredOrigin();
    }
    this.persistState();
    this.syncStateToServiceWorker();
    this.emit();
    return this.getSnapshot();
  }

  public async probeAllOrigins(force = true): Promise<EdgeRouterSnapshot> {
    if (!this.initialized) this.init();
    if (!this.active || typeof fetch === 'undefined') {
      return this.getSnapshot();
    }
    if (!force && this.lastProbeAt && nowMs() - this.lastProbeAt < EDGE_CACHE_TTL_MS) {
      return this.getSnapshot();
    }
    if (this.inFlightProbe) {
      return this.inFlightProbe;
    }

    this.probing = true;
    this.emit();

    const run = (async () => {
      try {
        await Promise.all(
          this.origins.map(async (desc) => {
            const t0 = perfNow();
            const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const timer = ctrl ? setTimeout(() => ctrl.abort(), EDGE_PROBE_TIMEOUT_MS) : null;
            try {
              const resp = await fetch(`${desc.origin}${EDGE_PROBE_PATH}`, {
                method: 'GET',
                mode: 'cors',
                cache: 'no-store',
                credentials: 'omit',
                signal: ctrl?.signal,
              });
              const rttMs = Math.max(1, perfNow() - t0);
              if (!resp.ok) {
                this.recordFailureInternal(desc.id, `HTTP ${resp.status}`);
                return;
              }
              if (isHtmlContentType(resp)) {
                this.recordFailureInternal(desc.id, 'HTML hijack response');
                return;
              }
              const data = (await resp.json()) as { ok?: boolean };
              if (!data || data.ok !== true) {
                this.recordFailureInternal(desc.id, 'Invalid probe JSON');
                return;
              }
              this.recordSuccessInternal(desc.id, rttMs);
            } catch (err) {
              const msg =
                err instanceof Error
                  ? err.name === 'AbortError'
                    ? 'timeout'
                    : err.message || err.name
                  : 'network-error';
              this.recordFailureInternal(desc.id, msg);
            } finally {
              if (timer !== null) clearTimeout(timer);
            }
          })
        );

        this.lastProbeAt = nowMs();
        this.recomputePreferredOrigin();
        this.persistState();
        this.syncStateToServiceWorker();
      } finally {
        this.probing = false;
        this.inFlightProbe = null;
        this.emit();
      }
      return this.getSnapshot();
    })();

    this.inFlightProbe = run;
    return run;
  }

  public getAdaptiveHedgeDelayMs(overrideMs?: number): number {
    if (typeof overrideMs === 'number' && Number.isFinite(overrideMs) && overrideMs > 0) {
      return overrideMs;
    }
    const ranked = this.getRankedOrigins();
    const primary = ranked[0];
    const ewma = primary ? this.statsById[primary.id]?.ewmaMs : null;
    if (typeof ewma === 'number' && Number.isFinite(ewma) && ewma > 0) {
      return Math.max(
        this.minHedgeDelayMs,
        Math.min(this.maxHedgeDelayMs, Math.round(ewma * this.hedgeEwmaMultiplier))
      );
    }
    return 750;
  }

  public getPreferredOrigin(): string {
    if (!this.initialized) this.init();
    if (!this.active) return this.currentPageOrigin;
    const ranked = this.getRankedOrigins();
    return ranked[0]?.origin || this.currentPageOrigin;
  }

  /**
   * Resolves a relative path (or managed-origin absolute URL) into an ordered list of
   * multi-origin candidate URLs sorted by live browser performance.
   * Non-managed external URLs (e.g. Hugging Face, CBETA, GitHub) are returned untouched.
   */
  public resolveManagedPath(inputUrl: string): { managed: boolean; pathWithSearch: string } {
    if (!this.isActive()) {
      return { managed: false, pathWithSearch: inputUrl };
    }
    if (inputUrl.startsWith('/')) {
      return { managed: true, pathWithSearch: inputUrl };
    }
    try {
      const parsed = new URL(inputUrl);
      const match = this.origins.find(
        (o) => o.origin === parsed.origin || o.host === parsed.hostname.toLowerCase()
      );
      if (match) {
        return { managed: true, pathWithSearch: `${parsed.pathname}${parsed.search}` };
      }
    } catch {
      // ignore invalid URL
    }
    return { managed: false, pathWithSearch: inputUrl };
  }

  public expandCandidateUrls(urls: readonly string[]): string[] {
    if (!this.isActive()) {
      return [...urls];
    }
    const ranked = this.getRankedOrigins();
    const out: string[] = [];
    const seen = new Set<string>();
    const pushUnique = (u: string) => {
      if (!seen.has(u)) {
        seen.add(u);
        out.push(u);
      }
    };
    for (const raw of urls) {
      const resolved = this.resolveManagedPath(raw);
      if (resolved.managed) {
        for (const originDesc of ranked) {
          pushUnique(`${originDesc.origin}${resolved.pathWithSearch}`);
        }
      } else {
        pushUnique(raw);
      }
    }
    return out;
  }

  /**
   * Multi-origin adaptive fetch:
   * - Single-origin/non-managed URLs: zero-overhead passthrough to native `fetch()` with timeout.
   * - Managed `GET`/`HEAD` requests: starts on fastest healthy origin, hedges to backup origin
   *   after adaptive delay (or immediately on failure), cancels loser, updates live EWMA.
   * - Managed `POST` (or non-idempotent) requests: sequential failover only (never double-fires).
   */
  public async fetch(
    inputUrl: string,
    init?: RequestInit,
    options?: EdgeFetchOptions
  ): Promise<Response> {
    const resolved = this.resolveManagedPath(inputUrl);
    const timeoutMs = options?.timeoutMs ?? 15_000;

    if (!resolved.managed) {
      return this.singleFetchWithTimeout(inputUrl, init, timeoutMs);
    }

    const ranked = this.getRankedOrigins();
    if (ranked.length <= 1) {
      const target = ranked[0] ? `${ranked[0].origin}${resolved.pathWithSearch}` : inputUrl;
      return this.singleFetchWithTimeout(target, init, timeoutMs);
    }

    const method = (init?.method || 'GET').toUpperCase();
    const isIdempotent = method === 'GET' || method === 'HEAD';
    const pathnameOnly = resolved.pathWithSearch.split('?')[0] || '/';
    const rejectHtml = options?.rejectHtml ?? !looksLikeHtmlPath(pathnameOnly);

    const isValidResp = (resp: Response): boolean => {
      if (!resp || !resp.ok) return false;
      if (rejectHtml && isHtmlContentType(resp)) return false;
      if (options?.validateResponse && !options.validateResponse(resp)) return false;
      return true;
    };

    const preserveRelative = inputUrl.startsWith('/');

    // Non-idempotent requests (POST/PUT/etc.) OR hedge-disabled requests use sequential failover
    if (!isIdempotent || options?.disableHedge) {
      return this.sequentialMultiOriginFetch(
        ranked,
        resolved.pathWithSearch,
        preserveRelative,
        init,
        timeoutMs,
        isValidResp
      );
    }

    // Idempotent GET/HEAD requests use staggered hedged racing across top healthy origins
    return this.hedgedMultiOriginFetch(
      ranked,
      resolved.pathWithSearch,
      preserveRelative,
      init,
      timeoutMs,
      this.getAdaptiveHedgeDelayMs(options?.hedgeDelayMs),
      isValidResp
    );
  }

  private async singleFetchWithTimeout(
    url: string,
    init: RequestInit | undefined,
    timeoutMs: number
  ): Promise<Response> {
    if (typeof AbortController === 'undefined' || !timeoutMs || timeoutMs <= 0) {
      return init ? fetch(url, init) : fetch(url);
    }
    const ctrl = new AbortController();
    const externalSignal = init?.signal;
    const onExternalAbort = () => ctrl.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        ctrl.abort();
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      return await fetch(url, { ...(init || {}), signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  }

  private formatCandidateUrl(
    desc: EdgeOriginDescriptor,
    pathWithSearch: string,
    preserveRelative: boolean
  ): { url: string; isCrossOrigin: boolean } {
    const isCrossOrigin = Boolean(this.currentPageOrigin && desc.origin !== this.currentPageOrigin);
    if (!isCrossOrigin && preserveRelative) {
      return { url: pathWithSearch, isCrossOrigin: false };
    }
    return { url: `${desc.origin}${pathWithSearch}`, isCrossOrigin };
  }

  private async sequentialMultiOriginFetch(
    ranked: EdgeOriginDescriptor[],
    pathWithSearch: string,
    preserveRelative: boolean,
    init: RequestInit | undefined,
    timeoutMs: number,
    isValidResp: (resp: Response) => boolean
  ): Promise<Response> {
    let lastResp: Response | null = null;
    let lastErr: unknown = null;

    for (let i = 0; i < ranked.length; i++) {
      const desc = ranked[i];
      const { url, isCrossOrigin } = this.formatCandidateUrl(desc, pathWithSearch, preserveRelative);
      const t0 = perfNow();
      try {
        const resp = await this.singleFetchWithTimeout(
          url,
          {
            ...(init || {}),
            ...(isCrossOrigin ? { mode: 'cors' as RequestMode } : {}),
          },
          timeoutMs
        );
        const elapsed = perfNow() - t0;
        if (isValidResp(resp)) {
          this.recordSuccessInternal(desc.id, elapsed);
          if (i > 0) this.failovers += 1;
          this.recomputePreferredOrigin();
          this.persistState();
          this.syncStateToServiceWorker();
          this.emit();
          return resp;
        }
        lastResp = resp;
        if (resp.status >= 500 || resp.status === 0) {
          this.recordFailureInternal(desc.id, `HTTP ${resp.status}`);
        }
      } catch (err) {
        lastErr = err;
        // If caller explicitly aborted, do not fail over
        if (init?.signal?.aborted) {
          throw err;
        }
        this.recordFailureInternal(
          desc.id,
          err instanceof Error ? err.message || err.name : 'fetch-error'
        );
      }
    }

    this.recomputePreferredOrigin();
    this.persistState();
    this.syncStateToServiceWorker();
    this.emit();

    if (lastResp) return lastResp;
    throw lastErr instanceof Error ? lastErr : new Error('All edge origins failed');
  }

  private hedgedMultiOriginFetch(
    ranked: EdgeOriginDescriptor[],
    pathWithSearch: string,
    preserveRelative: boolean,
    init: RequestInit | undefined,
    timeoutMs: number,
    hedgeDelayMs: number,
    isValidResp: (resp: Response) => boolean
  ): Promise<Response> {
    const candidates = ranked.slice(0, 2);
    const remaining = ranked.slice(2);
    const externalSignal = init?.signal;

    return new Promise<Response>((resolve, reject) => {
      let settled = false;
      let launchedCount = 0;
      let completedCount = 0;
      let fallbackResp: Response | null = null;
      let lastErr: unknown = null;
      let hedgeTimer: ReturnType<typeof setTimeout> | null = null;
      const controllers: Array<AbortController | null> = [];

      const cleanupAll = (winnerIdx: number) => {
        if (hedgeTimer !== null) {
          clearTimeout(hedgeTimer);
          hedgeTimer = null;
        }
        for (let i = 0; i < controllers.length; i++) {
          if (i !== winnerIdx) {
            try {
              controllers[i]?.abort();
            } catch {
              // ignore abort error
            }
          }
        }
        if (externalSignal) {
          externalSignal.removeEventListener('abort', onExternalAbort);
        }
      };

      const onExternalAbort = () => {
        if (settled) return;
        settled = true;
        cleanupAll(-1);
        reject(new DOMException('The operation was aborted.', 'AbortError'));
      };

      if (externalSignal) {
        if (externalSignal.aborted) {
          onExternalAbort();
          return;
        }
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }

      const finishAllFailed = () => {
        if (settled) return;
        if (remaining.length > 0 && !externalSignal?.aborted) {
          settled = true;
          cleanupAll(-1);
          void this.sequentialMultiOriginFetch(
            remaining,
            pathWithSearch,
            preserveRelative,
            init,
            timeoutMs,
            isValidResp
          )
            .then(resolve)
            .catch(reject);
          return;
        }
        settled = true;
        cleanupAll(-1);
        this.recomputePreferredOrigin();
        this.persistState();
        this.syncStateToServiceWorker();
        this.emit();
        if (fallbackResp) {
          resolve(fallbackResp);
        } else {
          reject(lastErr instanceof Error ? lastErr : new Error('All edge origins failed'));
        }
      };

      const launchCandidate = (idx: number) => {
        if (settled || idx >= candidates.length || controllers[idx] !== undefined) return;
        const desc = candidates[idx];
        launchedCount += 1;
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        controllers[idx] = ctrl;
        const perReqTimer = ctrl && timeoutMs > 0 ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
        const { url, isCrossOrigin } = this.formatCandidateUrl(
          desc,
          pathWithSearch,
          preserveRelative
        );
        const t0 = perfNow();

        void fetch(url, {
          ...(init || {}),
          ...(isCrossOrigin ? { mode: 'cors' as RequestMode } : {}),
          signal: ctrl?.signal,
        })
          .then((resp) => {
            if (perReqTimer !== null) clearTimeout(perReqTimer);
            completedCount += 1;
            if (settled) return;
            const elapsed = perfNow() - t0;
            if (isValidResp(resp)) {
              settled = true;
              cleanupAll(idx);
              this.recordSuccessInternal(desc.id, elapsed);
              if (idx > 0) {
                this.hedgeRescues += 1;
              }
              this.recomputePreferredOrigin();
              this.persistState();
              this.syncStateToServiceWorker();
              this.emit();
              resolve(resp);
              return;
            }
            fallbackResp = resp;
            if (resp.status >= 500 || resp.status === 0) {
              this.recordFailureInternal(desc.id, `HTTP ${resp.status}`);
            }
            // Primary returned unusable status -> trigger backup immediately without waiting for hedge timer!
            if (idx === 0 && candidates.length > 1) {
              if (hedgeTimer !== null) {
                clearTimeout(hedgeTimer);
                hedgeTimer = null;
              }
              launchCandidate(1);
            }
            if (completedCount >= candidates.length) {
              finishAllFailed();
            }
          })
          .catch((err) => {
            if (perReqTimer !== null) clearTimeout(perReqTimer);
            completedCount += 1;
            if (settled) return;
            lastErr = err;
            this.recordFailureInternal(
              desc.id,
              err instanceof Error ? err.message || err.name : 'fetch-error'
            );
            // Primary failed immediately (e.g. ECONNRESET) -> launch backup immediately!
            if (idx === 0 && candidates.length > 1) {
              if (hedgeTimer !== null) {
                clearTimeout(hedgeTimer);
                hedgeTimer = null;
              }
              launchCandidate(1);
            }
            if (completedCount >= candidates.length || (launchedCount === candidates.length && completedCount >= launchedCount)) {
              finishAllFailed();
            }
          });
      };

      // Launch primary candidate immediately
      launchCandidate(0);

      // Schedule staggered hedge for backup candidate
      if (candidates.length > 1) {
        hedgeTimer = setTimeout(() => {
          hedgeTimer = null;
          launchCandidate(1);
        }, hedgeDelayMs);
      }
    });
  }

  public syncStateToServiceWorker(): void {
    if (!this.active || typeof navigator === 'undefined') return;
    try {
      const sw = navigator.serviceWorker?.controller;
      if (!sw) return;
      const ranked = this.getRankedOrigins();
      sw.postMessage({
        type: 'SARVA_EDGE_CONFIG',
        payload: {
          mode: this.mode,
          pinnedOriginId: this.pinnedOriginId,
          preferredOrigin: ranked[0]?.origin || this.currentPageOrigin,
          origins: ranked.map((o) => o.origin),
          hedgeDelayMs: this.getAdaptiveHedgeDelayMs(),
          updatedAt: nowMs(),
        },
      });
    } catch {
      // ignore SW postMessage errors
    }
  }
}

const routerSingleton = new EdgeOriginRouterEngine();

export function initEdgeOriginRouter(): void {
  routerSingleton.init({ eagerBackgroundProbe: true });
}

export function isMultiOriginRoutingActive(): boolean {
  return routerSingleton.isActive();
}

export function getEdgeRouterSnapshot(): EdgeRouterSnapshot {
  return routerSingleton.getSnapshot();
}

export function subscribeEdgeRouter(listener: EdgeRouterListener): () => void {
  return routerSingleton.subscribe(listener);
}

export function setEdgeRouteMode(
  mode: EdgeRouteMode,
  pinnedOriginId?: string | null
): EdgeRouterSnapshot {
  return routerSingleton.setMode(mode, pinnedOriginId);
}

export function reprobeEdgeOrigins(force = true): Promise<EdgeRouterSnapshot> {
  return routerSingleton.probeAllOrigins(force);
}

export function getPreferredEdgeOrigin(): string {
  return routerSingleton.getPreferredOrigin();
}

export function expandEdgeCandidateUrls(urls: readonly string[]): string[] {
  return routerSingleton.expandCandidateUrls(urls);
}

export function edgeFetch(
  inputUrl: string,
  init?: RequestInit,
  options?: EdgeFetchOptions
): Promise<Response> {
  return routerSingleton.fetch(inputUrl, init, options);
}

export function syncEdgeStateToServiceWorker(): void {
  routerSingleton.syncStateToServiceWorker();
}

export function configureEdgeRouterForTest(options: {
  origins?: EdgeOriginDescriptor[];
  currentPageOrigin?: string;
  active?: boolean;
}): void {
  routerSingleton.configureForTest(options);
}

export function resetEdgeRouterForTests(): void {
  routerSingleton.resetForTests();
}
