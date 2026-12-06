/**
 * 本地持久化存储服务 (src/services/storageService.ts)
 * 管理：收藏夹、十维显示层级开关配置、用户通过四体编译器创建的自定义陀罗尼条目
 */

import type { DharaniItem } from '../types/dharani';

export interface DisplayLayerSettings {
  showSiddham: boolean;
  showDevanagari: boolean;
  showIast: boolean;
  showIpa: boolean;
  showTangTranslit: boolean;
  showModernPhonetic: boolean;
  showMeaningZh: boolean;
  showMeaningEn: boolean;
  showWordGloss: boolean;
  showProsodyMeter: boolean;
}

const FAVORITES_KEY = 'sarva_dharani_kosa_favorites_v2';
const LAYERS_KEY = 'sarva_dharani_kosa_layers_v2';
const CUSTOM_DHARANIS_KEY = 'sarva_dharani_kosa_custom_entries_v2';

export const DEFAULT_DISPLAY_LAYERS: DisplayLayerSettings = {
  showSiddham: true,
  showDevanagari: true,
  showIast: true,
  showIpa: true,
  showTangTranslit: true,
  showModernPhonetic: true,
  showMeaningZh: true,
  showMeaningEn: true,
  showWordGloss: true,
  showProsodyMeter: true
};

const DEFAULT_FAVORITES = ['nilakantha-dharani', 'usnisavijaya-dharani', 'prajnaparamita-hrdaya-sutra'];

function getLocalStorageSafe(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadFavorites(): string[] {
  const storage = getLocalStorageSafe();
  if (!storage) {
    return [...DEFAULT_FAVORITES];
  }
  try {
    const raw = storage.getItem(FAVORITES_KEY);
    if (!raw) return [...DEFAULT_FAVORITES];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_FAVORITES];
    return parsed.filter((id): id is string => typeof id === 'string');
  } catch {
    return [...DEFAULT_FAVORITES];
  }
}

export function saveFavorites(ids: string[]): void {
  const storage = getLocalStorageSafe();
  if (!storage) return;
  try {
    storage.setItem(FAVORITES_KEY, JSON.stringify(ids));
  } catch {
    // ignore storage errors
  }
}

export function loadDisplayLayers(): DisplayLayerSettings {
  const storage = getLocalStorageSafe();
  if (!storage) {
    return { ...DEFAULT_DISPLAY_LAYERS };
  }
  try {
    const raw = storage.getItem(LAYERS_KEY);
    if (!raw) return { ...DEFAULT_DISPLAY_LAYERS };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...DEFAULT_DISPLAY_LAYERS };
    }
    const obj = parsed as Record<string, unknown>;
    const merged: DisplayLayerSettings = { ...DEFAULT_DISPLAY_LAYERS };
    for (const key of Object.keys(DEFAULT_DISPLAY_LAYERS) as Array<keyof DisplayLayerSettings>) {
      if (typeof obj[key] === 'boolean') {
        merged[key] = obj[key] as boolean;
      }
    }
    return merged;
  } catch {
    return { ...DEFAULT_DISPLAY_LAYERS };
  }
}

export function saveDisplayLayers(layers: DisplayLayerSettings): void {
  const storage = getLocalStorageSafe();
  if (!storage) return;
  try {
    storage.setItem(LAYERS_KEY, JSON.stringify(layers));
  } catch {
    // ignore
  }
}

export function loadCustomDharanis(): DharaniItem[] {
  const storage = getLocalStorageSafe();
  if (!storage) {
    return [];
  }
  try {
    const raw = storage.getItem(CUSTOM_DHARANIS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is DharaniItem =>
        Boolean(item && typeof item === 'object' && !Array.isArray(item) && typeof (item as DharaniItem).id === 'string')
    );
  } catch {
    return [];
  }
}

export function saveCustomDharanis(entries: DharaniItem[]): void {
  const storage = getLocalStorageSafe();
  if (!storage) return;
  try {
    storage.setItem(CUSTOM_DHARANIS_KEY, JSON.stringify(entries));
  } catch {
    // ignore
  }
}
