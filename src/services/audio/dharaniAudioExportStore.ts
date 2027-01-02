/**
 * src/services/audio/dharaniAudioExportStore.ts
 *
 * Shared reactive coordinator for Dharani MP3 & WAV audio export across
 * `DharaniReader` (top hero bar) and `AudioPlayerBar` (bottom recitation bar).
 */
import { useState, useEffect, useCallback } from 'react';
import type { DharaniVerse } from '../../types/kosaTypes';
import { sanitizeDharaniFileBaseName } from '../../core/share/filenameSanitizer';
import type {
  AudioExportFormat,
  AudioExportProgress,
  ExportedDharaniAudio,
} from './audioExportEncoder';
import {
  getVerseSpeakableIast,
  sanskritAudioEngine,
  type AudioEngineMode,
  type SanskritVoiceGender,
} from './sanskritAudioEngine';

function buildDharaniAudioFileNameLocal(
  dharaniTitle: string | undefined | null,
  format: AudioExportFormat = 'mp3',
  fallbackTitle = '陀罗尼音频'
): string {
  const ext = format === 'wav' ? 'wav' : 'mp3';
  return `${sanitizeDharaniFileBaseName(dharaniTitle, fallbackTitle)}.${ext}`;
}

async function triggerBrowserAudioDownloadLazy(
  blob: Blob,
  fileName: string,
  existingObjectUrl?: string
): Promise<string> {
  const mod = await import('./audioExportEncoder');
  return mod.triggerBrowserAudioDownload(blob, fileName, existingObjectUrl);
}

export interface ActiveAudioExportJob {
  entryId: string;
  signature: string;
  dharaniTitle: string;
  format: AudioExportFormat;
  progress: AudioExportProgress;
}

interface DharaniAudioExportSnapshot {
  activeJob: ActiveAudioExportJob | null;
  version: number;
}

type ExportListener = (snapshot: DharaniAudioExportSnapshot) => void;

const PERSISTENT_EXPORT_CACHE_BUCKET = 'sarva-dharani-exported-audio-v1';
const PERSISTENT_EXPORT_CACHE_MAX_ENTRIES = 16;
const PERSISTENT_EXPORT_URL_PREFIX = 'https://sarva-export-cache.local/v1/';

function buildPersistentExportCacheUrl(signature: string, format: AudioExportFormat): string {
  const fullKey = `${signature}|${format}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < fullKey.length; i++) {
    const c = fullKey.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + ((i & 0xff) << 3);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${PERSISTENT_EXPORT_URL_PREFIX}${format}_${(h1 >>> 0).toString(36)}_${(h2 >>> 0).toString(36)}_${fullKey.length}`;
}

class DharaniAudioExportStore {
  private activeJob: ActiveAudioExportJob | null = null;
  private activeAbortController: AbortController | null = null;
  private version = 0;
  private listeners: Set<ExportListener> = new Set();

  private cacheBySignature: Map<
    string,
    Partial<Record<AudioExportFormat, ExportedDharaniAudio>>
  > = new Map();
  private latestFormatByEntryId: Map<string, AudioExportFormat> = new Map();
  private errorByEntryId: Map<string, string> = new Map();
  private persistentCacheHost: unknown = null;
  private persistentCachePromise: Promise<Cache | null> | null = null;

  private openPersistentExportCache(): Promise<Cache | null> {
    if (typeof caches === 'undefined' || typeof Response === 'undefined') {
      return Promise.resolve(null);
    }
    if (this.persistentCachePromise && this.persistentCacheHost === caches) {
      return this.persistentCachePromise;
    }
    this.persistentCacheHost = caches;
    this.persistentCachePromise = caches
      .open(PERSISTENT_EXPORT_CACHE_BUCKET)
      .catch(() => null);
    return this.persistentCachePromise;
  }

  private async readPersistentExportedAudio(
    signature: string,
    format: AudioExportFormat,
    dharaniTitle: string,
    fileName: string
  ): Promise<ExportedDharaniAudio | null> {
    try {
      const cache = await this.openPersistentExportCache();
      if (!cache) return null;
      const cacheUrl = buildPersistentExportCacheUrl(signature, format);
      const res = await cache.match(cacheUrl);
      if (!res) return null;
      const storedSig = res.headers?.get?.('X-Export-Signature') || '';
      if (storedSig !== `${signature}|${format}`) {
        return null;
      }
      const ab = await res.arrayBuffer();
      if (!ab || ab.byteLength < 64) return null;
      const mimeType: 'audio/mpeg' | 'audio/wav' =
        format === 'wav' ? 'audio/wav' : 'audio/mpeg';
      const blob = new Blob([ab], { type: mimeType });
      const url =
        typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
          ? URL.createObjectURL(blob)
          : '';
      const durationSec = Number(res.headers?.get?.('X-Duration-Sec') || 0) || 0;
      const sampleRate = Number(res.headers?.get?.('X-Sample-Rate') || 48000) || 48000;
      const model =
        decodeURIComponent(res.headers?.get?.('X-Model') || '') ||
        'bhrum108/sarva-dharani-kosa-tts:onnx_mobile/sa.onnx';
      return {
        blob,
        url,
        format,
        mimeType,
        fileName,
        dharaniTitle,
        durationSec,
        sampleRate,
        model,
      };
    } catch {
      return null;
    }
  }

  private async writePersistentExportedAudio(
    signature: string,
    exported: ExportedDharaniAudio
  ): Promise<void> {
    try {
      const cache = await this.openPersistentExportCache();
      if (!cache) return;
      const ab = await exported.blob.arrayBuffer();
      if (!ab || ab.byteLength < 64) return;
      const cacheUrl = buildPersistentExportCacheUrl(signature, exported.format);
      await cache.put(
        cacheUrl,
        new Response(ab, {
          headers: {
            'Content-Type': exported.mimeType,
            'X-Export-Signature': `${signature}|${exported.format}`,
            'X-Duration-Sec': String(exported.durationSec || 0),
            'X-Sample-Rate': String(exported.sampleRate || 48000),
            'X-Model': encodeURIComponent(exported.model || ''),
          },
        })
      );
      if (typeof cache.keys === 'function') {
        const allKeys = await cache.keys();
        if (allKeys.length > PERSISTENT_EXPORT_CACHE_MAX_ENTRIES) {
          const excess = allKeys.length - PERSISTENT_EXPORT_CACHE_MAX_ENTRIES;
          for (let i = 0; i < excess; i++) {
            await cache.delete(allKeys[i]);
          }
        }
      }
    } catch {
      // Ignore quota or private-mode CacheStorage errors
    }
  }

  public subscribe(listener: ExportListener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getSnapshot(): DharaniAudioExportSnapshot {
    return {
      activeJob: this.activeJob ? { ...this.activeJob } : null,
      version: this.version,
    };
  }

  private notify() {
    this.version++;
    const snap = this.getSnapshot();
    this.listeners.forEach((fn) => fn(snap));
  }

  private hashVersesContent(verses?: DharaniVerse[]): string {
    if (!verses || verses.length === 0) return '';
    let h = 2166136261;
    for (let i = 0; i < verses.length; i++) {
      const s = verses[i]?.iast || '';
      for (let j = 0; j < s.length; j++) {
        h ^= s.charCodeAt(j);
        h = Math.imul(h, 16777619);
      }
      h ^= 0x7c;
      h = Math.imul(h, 16777619);
    }
    return `|v${verses.length}_${(h >>> 0).toString(36)}`;
  }

  public buildSignature(params: {
    entryId: string;
    voice: string;
    rate: number;
    mode: string;
    verses?: DharaniVerse[];
  }): string {
    const modeBucket =
      params.mode === 'studio-vocal-chant'
        ? 'chant'
        : params.mode === 'programmatic-sanskrit-48k'
          ? 'prog-sanskrit'
          : params.mode === 'programmatic-sanskrit-vedic'
            ? 'prog-vedic'
            : params.mode === 'programmatic-sanskrit-hall'
              ? 'prog-hall'
              : params.mode === 'neural-resonance-hall'
                ? 'neural-hall'
                : params.mode === 'neural-vedic-chant'
                  ? 'neural-vedic'
                  : 'neural';
    const verseTag = this.hashVersesContent(params.verses);
    return `${params.entryId}|${params.voice}|${params.rate.toFixed(2)}|${modeBucket}${verseTag}`;
  }

  private scheduleRevokeObjectUrl(url: string | undefined): void {
    if (!url || typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return;
    // Defer revocation so any in-progress browser download or audio element still finishes cleanly
    const timer = setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore
      }
    }, 60_000);
    if (typeof (timer as unknown as { unref?: () => void })?.unref === 'function') {
      (timer as unknown as { unref: () => void }).unref();
    }
  }

  public getCachedExports(signature: string): {
    mp3?: ExportedDharaniAudio;
    wav?: ExportedDharaniAudio;
  } {
    const rec = this.cacheBySignature.get(signature);
    return {
      mp3: rec?.mp3,
      wav: rec?.wav,
    };
  }

  public getLatestExportForEntry(
    entryId: string,
    signature: string
  ): ExportedDharaniAudio | null {
    const rec = this.cacheBySignature.get(signature);
    if (!rec) return null;
    const preferred = this.latestFormatByEntryId.get(entryId);
    if (preferred && rec[preferred]) {
      return rec[preferred] ?? null;
    }
    return rec.mp3 ?? rec.wav ?? null;
  }

  public getErrorForEntry(entryId: string): string | null {
    return this.errorByEntryId.get(entryId) ?? null;
  }

  private storeExportedAudio(signature: string, exported: ExportedDharaniAudio) {
    if (!this.cacheBySignature.has(signature) && this.cacheBySignature.size >= 8) {
      let oldestKey: string | undefined;
      for (const key of this.cacheBySignature.keys()) {
        if (!this.activeJob || !key.startsWith(`${this.activeJob.entryId}|`)) {
          oldestKey = key;
          break;
        }
      }
      if (!oldestKey) {
        oldestKey = this.cacheBySignature.keys().next().value;
      }
      if (oldestKey) {
        const evicted = this.cacheBySignature.get(oldestKey);
        if (evicted) {
          this.scheduleRevokeObjectUrl(evicted.mp3?.url);
          this.scheduleRevokeObjectUrl(evicted.wav?.url);
        }
        this.cacheBySignature.delete(oldestKey);
      }
    }
    const existing = this.cacheBySignature.get(signature) ?? {};
    const prevSameFmt = existing[exported.format];
    if (prevSameFmt?.url && prevSameFmt.url !== exported.url) {
      this.scheduleRevokeObjectUrl(prevSameFmt.url);
    }
    existing[exported.format] = exported;
    this.cacheBySignature.set(signature, existing);
  }

  public async downloadAudio(params: {
    entryId: string;
    dharaniTitle: string;
    verses: DharaniVerse[];
    format?: AudioExportFormat;
    rate: number;
    voice: string;
    mode: string;
  }): Promise<ExportedDharaniAudio | null> {
    const format: AudioExportFormat = params.format === 'wav' ? 'wav' : 'mp3';
    const signature = this.buildSignature(params);
    const exactFileName = buildDharaniAudioFileNameLocal(params.dharaniTitle, format);

    // 1. Synchronous 0ms download fast-path if this exact audio is already in RAM cache
    const cached = this.cacheBySignature.get(signature)?.[format];
    if (cached) {
      const updatedCached: ExportedDharaniAudio =
        cached.fileName === exactFileName
          ? cached
          : { ...cached, fileName: exactFileName, dharaniTitle: params.dharaniTitle };
      this.storeExportedAudio(signature, updatedCached);
      this.latestFormatByEntryId.set(params.entryId, format);
      this.errorByEntryId.delete(params.entryId);
      await triggerBrowserAudioDownloadLazy(
        updatedCached.blob,
        updatedCached.fileName,
        updatedCached.url
      );
      this.notify();
      return updatedCached;
    }

    // 2. Persistent CacheStorage fast-path (< 5ms instant download even after browser reload!)
    const persisted = await this.readPersistentExportedAudio(
      signature,
      format,
      params.dharaniTitle,
      exactFileName
    );
    if (persisted) {
      this.storeExportedAudio(signature, persisted);
      this.latestFormatByEntryId.set(params.entryId, format);
      this.errorByEntryId.delete(params.entryId);
      await triggerBrowserAudioDownloadLazy(persisted.blob, persisted.fileName, persisted.url);
      this.notify();
      return persisted;
    }

    // Ignore duplicate click on the exact same in-flight job (matching full signature & format)
    if (
      this.activeJob &&
      this.activeJob.signature === signature &&
      this.activeJob.format === format
    ) {
      return null;
    }

    // Cancel any stale job from another entry/signature/format
    if (this.activeAbortController) {
      this.activeAbortController.abort();
      this.activeAbortController = null;
    }

    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this.activeAbortController = ctrl;
    this.errorByEntryId.delete(params.entryId);
    this.activeJob = {
      entryId: params.entryId,
      signature,
      dharaniTitle: params.dharaniTitle,
      format,
      progress: {
        phase: 'synthesizing',
        completedChunks: 0,
        totalChunks: Math.max(1, params.verses.length),
        percent: 3,
      },
    };
    this.notify();

    const safeVoice: SanskritVoiceGender = params.voice === 'female' ? 'female' : 'male';
    const safeMode = params.mode as AudioEngineMode;

    try {
      const exported = await sanskritAudioEngine.exportDharaniAudio({
        verses: params.verses,
        dharaniTitle: params.dharaniTitle,
        format,
        rate: params.rate,
        voice: safeVoice,
        mode: safeMode,
        signal: ctrl?.signal,
        onProgress: (progress) => {
          if (ctrl?.signal.aborted) return;
          if (this.activeAbortController === ctrl && this.activeJob?.signature === signature) {
            this.activeJob = {
              ...this.activeJob,
              progress,
            };
            this.notify();
          }
        },
      });

      if (ctrl?.signal.aborted || this.activeAbortController !== ctrl) {
        if (
          exported.url &&
          typeof URL !== 'undefined' &&
          typeof URL.revokeObjectURL === 'function'
        ) {
          try {
            URL.revokeObjectURL(exported.url);
          } catch {
            // ignore revoke error
          }
        }
        return null;
      }

      this.storeExportedAudio(signature, exported);
      this.latestFormatByEntryId.set(params.entryId, format);
      this.activeJob = null;
      this.activeAbortController = null;
      this.notify();

      await triggerBrowserAudioDownloadLazy(exported.blob, exported.fileName, exported.url);
      void this.writePersistentExportedAudio(signature, exported);
      return exported;
    } catch (err) {
      if (ctrl?.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        if (this.activeAbortController === ctrl) {
          this.activeJob = null;
          this.activeAbortController = null;
          this.notify();
        }
        return null;
      }
      const message =
        err instanceof Error && err.message
          ? err.message
          : '梵音合成服务暂时繁忙，请稍后重试';
      if (this.activeAbortController === ctrl) {
        this.errorByEntryId.set(params.entryId, `音频导出未完成：${message}`);
        this.activeJob = null;
        this.activeAbortController = null;
        this.notify();
      }
      return null;
    }
  }
}

export const dharaniAudioExportStore = new DharaniAudioExportStore();

export function useDharaniAudioExport(params: {
  entryId: string;
  dharaniTitle: string;
  verses: DharaniVerse[];
  rate: number;
  voice: string;
  mode: string;
}) {
  const [, setVersion] = useState<number>(0);

  useEffect(() => {
    return dharaniAudioExportStore.subscribe((snap) => {
      setVersion(snap.version);
    });
  }, []);

  const signature = dharaniAudioExportStore.buildSignature({
    entryId: params.entryId,
    voice: params.voice,
    rate: params.rate,
    mode: params.mode,
    verses: params.verses,
  });

  const snap = dharaniAudioExportStore.getSnapshot();
  const isExportingThisEntry = snap.activeJob?.entryId === params.entryId;
  const activeProgress = isExportingThisEntry ? snap.activeJob?.progress ?? null : null;
  const exportingFormat = isExportingThisEntry ? snap.activeJob?.format ?? null : null;

  const cached = dharaniAudioExportStore.getCachedExports(signature);
  const latestExported = dharaniAudioExportStore.getLatestExportForEntry(
    params.entryId,
    signature
  );
  const exportError = dharaniAudioExportStore.getErrorForEntry(params.entryId);

  const triggerDownload = useCallback(
    (format: AudioExportFormat = 'mp3') => {
      void dharaniAudioExportStore.downloadAudio({
        entryId: params.entryId,
        dharaniTitle: params.dharaniTitle,
        verses: params.verses,
        format,
        rate: params.rate,
        voice: params.voice,
        mode: params.mode,
      });
    },
    [
      params.entryId,
      params.dharaniTitle,
      params.verses,
      params.rate,
      params.voice,
      params.mode,
    ]
  );

  return {
    isExporting: isExportingThisEntry,
    exportingFormat,
    progress: activeProgress,
    exportedMp3: cached.mp3 ?? null,
    exportedWav: cached.wav ?? null,
    latestExported,
    exportError,
    expectedMp3FileName: buildDharaniAudioFileNameLocal(params.dharaniTitle, 'mp3'),
    expectedWavFileName: buildDharaniAudioFileNameLocal(params.dharaniTitle, 'wav'),
    triggerDownload,
  };
}
