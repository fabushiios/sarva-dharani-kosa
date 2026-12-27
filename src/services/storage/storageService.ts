import type { DharaniEntry, ScriptVisibilityConfig } from '../../types/kosaTypes';
import {
  isValidScriptureLangCode,
  type ScriptureLangCode,
} from '../../core/translations/languageCatalog';
import {
  getLocalStorageSafe,
  loadBookmarks,
  saveBookmarks,
  loadTheme,
  saveTheme,
  loadExperienceMode,
  saveExperienceMode,
  type StoredExperienceMode,
} from './lightPrefsStorage';

export {
  loadBookmarks,
  saveBookmarks,
  loadTheme,
  saveTheme,
  loadExperienceMode,
  saveExperienceMode,
  type StoredExperienceMode,
};

const CUSTOM_DHARANIS_KEY = 'sarva_dharani_custom_entries_v1';
const SCRIPT_CONFIG_KEY = 'sarva_dharani_script_config_v1';

export const SCRIPTURE_LANG_KEY = 'sarva_scripture_lang_v1';
export const SCRIPTURE_BILINGUAL_KEY = 'sarva_scripture_bilingual_v1';
export const SCRIPTURE_PREFS_CHANGE_EVENT = 'sarva:scripture-prefs-change';

export interface ScripturePrefsChangeDetail {
  lang?: ScriptureLangCode;
  bilingual?: boolean;
}

function dispatchScripturePrefsChange(detail: ScripturePrefsChangeDetail): void {
  try {
    if (
      typeof window !== 'undefined' &&
      typeof window.dispatchEvent === 'function' &&
      typeof CustomEvent === 'function'
    ) {
      window.dispatchEvent(new CustomEvent(SCRIPTURE_PREFS_CHANGE_EVENT, { detail }));
    }
  } catch {
    // Ignore event dispatch errors in non-DOM or restricted environments
  }
}

export const DEFAULT_SCRIPT_CONFIG: ScriptVisibilityConfig = {
  showFullCombinedSummary: true,
  showDevanagari: true,
  showSiddham: true,
  showIast: true,
  showIpa: true,
  showProsodyMeter: true,
  showClassicalZh: true,
  showModernPhoneticZh: true,
  showPhoneticIastBracket: false,
  showMeaningZh: true,
  showMeaningEn: true,
  showWordGloss: true,
  hideDerivedReference: false,
  showRainbowLineGuide: true,
};

function isValidStoredDharaniEntry(item: unknown): item is DharaniEntry {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
  const rec = item as Partial<DharaniEntry>;
  return (
    typeof rec.id === 'string' &&
    rec.id.trim().length > 0 &&
    typeof rec.titleZh === 'string' &&
    Array.isArray(rec.verses) &&
    rec.provenance !== null &&
    typeof rec.provenance === 'object'
  );
}

export function loadCustomDharanis(): DharaniEntry[] {
  try {
    const storage = getLocalStorageSafe();
    const raw = storage?.getItem(CUSTOM_DHARANIS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidStoredDharaniEntry);
  } catch {
    return [];
  }
}

export function saveCustomDharanis(entries: DharaniEntry[]): void {
  try {
    getLocalStorageSafe()?.setItem(CUSTOM_DHARANIS_KEY, JSON.stringify(entries));
  } catch {
    // ignore
  }
}

export function loadScriptConfig(): ScriptVisibilityConfig {
  try {
    const storage = getLocalStorageSafe();
    const raw = storage?.getItem(SCRIPT_CONFIG_KEY);
    if (!raw) return DEFAULT_SCRIPT_CONFIG;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return DEFAULT_SCRIPT_CONFIG;
    }
    const merged: ScriptVisibilityConfig = { ...DEFAULT_SCRIPT_CONFIG };
    const src = parsed as Record<string, unknown>;
    for (const key of Object.keys(DEFAULT_SCRIPT_CONFIG) as Array<keyof ScriptVisibilityConfig>) {
      if (typeof src[key] === 'boolean') {
        merged[key] = src[key] as boolean;
      }
    }
    return merged;
  } catch {
    return DEFAULT_SCRIPT_CONFIG;
  }
}

export function saveScriptConfig(config: ScriptVisibilityConfig): void {
  try {
    getLocalStorageSafe()?.setItem(SCRIPT_CONFIG_KEY, JSON.stringify(config));
  } catch {
    // ignore
  }
}

export function loadScriptureLang(): ScriptureLangCode {
  try {
    const storage = getLocalStorageSafe();
    if (!storage) return 'original';
    const raw = storage.getItem(SCRIPTURE_LANG_KEY);
    return isValidScriptureLangCode(raw) ? raw : 'original';
  } catch {
    return 'original';
  }
}

export function saveScriptureLang(lang: ScriptureLangCode): void {
  const safe: ScriptureLangCode = isValidScriptureLangCode(lang) ? lang : 'original';
  try {
    const storage = getLocalStorageSafe();
    storage?.setItem(SCRIPTURE_LANG_KEY, safe);
  } catch {
    // ignore QuotaExceededError / SecurityError
  }
  dispatchScripturePrefsChange({ lang: safe });
}

export function loadScriptureBilingual(): boolean {
  try {
    const storage = getLocalStorageSafe();
    if (!storage) return false;
    const raw = storage.getItem(SCRIPTURE_BILINGUAL_KEY);
    return raw === 'true' || raw === '1';
  } catch {
    return false;
  }
}

export function saveScriptureBilingual(enabled: boolean): void {
  const safe = Boolean(enabled);
  try {
    const storage = getLocalStorageSafe();
    storage?.setItem(SCRIPTURE_BILINGUAL_KEY, safe ? 'true' : 'false');
  } catch {
    // ignore QuotaExceededError / SecurityError
  }
  dispatchScripturePrefsChange({ bilingual: safe });
}

const READING_MODE_KEY = 'sarva_reading_mode_v2';
const READER_LAYOUT_KEY = 'sarva_reader_layout_v2';
const CHANT_SOFT_GUIDE_KEY = 'sarva_chant_soft_guide_v2';

export type StoredReadingMode = 'chant' | 'study' | 'philology';
export type StoredReaderViewLayout = 'flow' | 'cards';

export function loadReadingMode(): StoredReadingMode {
  try {
    const raw = getLocalStorageSafe()?.getItem(READING_MODE_KEY);
    if (raw === 'chant' || raw === 'study' || raw === 'philology') return raw;
    return 'chant';
  } catch {
    return 'chant';
  }
}

export function saveReadingMode(mode: StoredReadingMode): void {
  try {
    getLocalStorageSafe()?.setItem(READING_MODE_KEY, mode);
  } catch {
    // ignore
  }
}

export function loadReaderViewLayout(): StoredReaderViewLayout {
  try {
    const raw = getLocalStorageSafe()?.getItem(READER_LAYOUT_KEY);
    if (raw === 'flow' || raw === 'cards') return raw;
    return 'flow';
  } catch {
    return 'flow';
  }
}

export function saveReaderViewLayout(layout: StoredReaderViewLayout): void {
  try {
    getLocalStorageSafe()?.setItem(READER_LAYOUT_KEY, layout);
  } catch {
    // ignore
  }
}

export function loadChantSoftGuide(): boolean {
  try {
    return getLocalStorageSafe()?.getItem(CHANT_SOFT_GUIDE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function saveChantSoftGuide(enabled: boolean): void {
  try {
    getLocalStorageSafe()?.setItem(CHANT_SOFT_GUIDE_KEY, enabled ? 'true' : 'false');
  } catch {
    // ignore
  }
}

const THEATER_SEARCH_HISTORY_KEY = 'sarva_theater_search_history_v1';
const MAX_THEATER_SEARCH_HISTORY = 10;

export function loadTheaterSearchHistory(): string[] {
  try {
    const raw = getLocalStorageSafe()?.getItem(THEATER_SEARCH_HISTORY_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .slice(0, MAX_THEATER_SEARCH_HISTORY);
  } catch {
    return [];
  }
}

export function saveTheaterSearchHistory(items: readonly string[]): void {
  try {
    const cleaned = items
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, MAX_THEATER_SEARCH_HISTORY);
    getLocalStorageSafe()?.setItem(THEATER_SEARCH_HISTORY_KEY, JSON.stringify(cleaned));
  } catch {
    // ignore
  }
}

export function pushTheaterSearchHistory(query: string): string[] {
  const q = query.trim();
  const prev = loadTheaterSearchHistory();
  if (!q) return prev;
  const next = [q, ...prev.filter((item) => item !== q)].slice(0, MAX_THEATER_SEARCH_HISTORY);
  saveTheaterSearchHistory(next);
  return next;
}

export function removeTheaterSearchHistoryItem(query: string): string[] {
  const q = query.trim();
  const next = loadTheaterSearchHistory().filter((item) => item !== q);
  saveTheaterSearchHistory(next);
  return next;
}

const RECITATION_SETTINGS_KEY = 'sarva_recitation_settings_v1';

export interface StoredRecitationSettings {
  unitsPerLine: number;
  useOriginalVerses: boolean;
  countdownSeconds: number;
}

const DEFAULT_STORED_RECITATION_SETTINGS: StoredRecitationSettings = {
  unitsPerLine: 8,
  useOriginalVerses: false,
  countdownSeconds: 5,
};

export function loadRecitationSettings(): StoredRecitationSettings {
  try {
    const raw = getLocalStorageSafe()?.getItem(RECITATION_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_STORED_RECITATION_SETTINGS };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...DEFAULT_STORED_RECITATION_SETTINGS };
    }
    const rec = parsed as Partial<StoredRecitationSettings>;
    const unitsPerLine =
      typeof rec.unitsPerLine === 'number' && Number.isFinite(rec.unitsPerLine)
        ? Math.max(2, Math.min(24, Math.round(rec.unitsPerLine)))
        : DEFAULT_STORED_RECITATION_SETTINGS.unitsPerLine;
    const countdownSeconds =
      typeof rec.countdownSeconds === 'number' && Number.isFinite(rec.countdownSeconds)
        ? Math.max(1, Math.min(30, Math.round(rec.countdownSeconds)))
        : DEFAULT_STORED_RECITATION_SETTINGS.countdownSeconds;
    const useOriginalVerses = Boolean(rec.useOriginalVerses);
    return { unitsPerLine, useOriginalVerses, countdownSeconds };
  } catch {
    return { ...DEFAULT_STORED_RECITATION_SETTINGS };
  }
}

export function saveRecitationSettings(settings: StoredRecitationSettings): void {
  try {
    const safe: StoredRecitationSettings = {
      unitsPerLine: Math.max(2, Math.min(24, Math.round(settings.unitsPerLine))),
      useOriginalVerses: Boolean(settings.useOriginalVerses),
      countdownSeconds: Math.max(1, Math.min(30, Math.round(settings.countdownSeconds))),
    };
    getLocalStorageSafe()?.setItem(RECITATION_SETTINGS_KEY, JSON.stringify(safe));
  } catch {
    // ignore storage errors
  }
}

const CHANTING_SETTINGS_KEY = 'sarva_chanting_settings_v1';

export interface StoredChantingSettings {
  engine: 'auto' | 'asr-zh' | 'asr-sa' | 'acoustic';
  recognitionMode?: 'programmatic' | 'model';
  sensitivity: 'gentle' | 'balanced' | 'sensitive';
  pronunciationStandard: 'auto' | 'any-column' | 'sanskrit-strict' | 'iast' | 'modern' | 'classical';
  practiceMode?: 'flow' | 'coach';
  noiseDefense?: 'auto' | 'quiet';
  colorTheme: 'vermilion-indigo' | 'jade-slate' | 'gold-cobalt';
  videoAspect: '16:9' | '9:16';
  autoAdvance: boolean;
}

const DEFAULT_STORED_CHANTING_SETTINGS: StoredChantingSettings = {
  engine: 'auto',
  recognitionMode: 'programmatic',
  sensitivity: 'balanced',
  pronunciationStandard: 'auto',
  practiceMode: 'flow',
  noiseDefense: 'auto',
  colorTheme: 'vermilion-indigo',
  videoAspect: '16:9',
  autoAdvance: true,
};

export function loadChantingSettings(): StoredChantingSettings {
  try {
    const raw = getLocalStorageSafe()?.getItem(CHANTING_SETTINGS_KEY);
    if (!raw) {
      notifyChantingModeSync(DEFAULT_STORED_CHANTING_SETTINGS.recognitionMode, false);
      return { ...DEFAULT_STORED_CHANTING_SETTINGS };
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...DEFAULT_STORED_CHANTING_SETTINGS };
    }
    const rec = parsed as Partial<StoredChantingSettings>;
    // Always use unified on-device follow-along ('auto'); legacy mode selections are retired.
    const engine: StoredChantingSettings['engine'] = 'auto';
    const recognitionMode: StoredChantingSettings['recognitionMode'] =
      rec.recognitionMode === 'model' || rec.recognitionMode === 'programmatic'
        ? rec.recognitionMode
        : DEFAULT_STORED_CHANTING_SETTINGS.recognitionMode;
    const sensitivity =
      rec.sensitivity === 'gentle' ||
      rec.sensitivity === 'balanced' ||
      rec.sensitivity === 'sensitive'
        ? rec.sensitivity
        : DEFAULT_STORED_CHANTING_SETTINGS.sensitivity;
    const pronunciationStandard =
      rec.pronunciationStandard === 'auto' ||
      rec.pronunciationStandard === 'any-column' ||
      rec.pronunciationStandard === 'sanskrit-strict' ||
      rec.pronunciationStandard === 'iast' ||
      rec.pronunciationStandard === 'modern' ||
      rec.pronunciationStandard === 'classical'
        ? rec.pronunciationStandard
        : DEFAULT_STORED_CHANTING_SETTINGS.pronunciationStandard;
    const practiceMode: StoredChantingSettings['practiceMode'] =
      rec.practiceMode === 'coach' || rec.practiceMode === 'flow'
        ? rec.practiceMode
        : DEFAULT_STORED_CHANTING_SETTINGS.practiceMode;
    const noiseDefense: StoredChantingSettings['noiseDefense'] =
      rec.noiseDefense === 'quiet' || rec.noiseDefense === 'auto'
        ? rec.noiseDefense
        : DEFAULT_STORED_CHANTING_SETTINGS.noiseDefense;
    const colorTheme =
      rec.colorTheme === 'vermilion-indigo' ||
      rec.colorTheme === 'jade-slate' ||
      rec.colorTheme === 'gold-cobalt'
        ? rec.colorTheme
        : DEFAULT_STORED_CHANTING_SETTINGS.colorTheme;
    const videoAspect =
      rec.videoAspect === '16:9' || rec.videoAspect === '9:16'
        ? rec.videoAspect
        : DEFAULT_STORED_CHANTING_SETTINGS.videoAspect;
    const autoAdvance =
      typeof rec.autoAdvance === 'boolean'
        ? rec.autoAdvance
        : DEFAULT_STORED_CHANTING_SETTINGS.autoAdvance;
    notifyChantingModeSync(recognitionMode, false);
    return {
      engine,
      recognitionMode,
      sensitivity,
      pronunciationStandard,
      practiceMode,
      noiseDefense,
      colorTheme,
      videoAspect,
      autoAdvance,
    };
  } catch {
    return { ...DEFAULT_STORED_CHANTING_SETTINGS };
  }
}

type ChantingModeSyncHook = (mode: 'programmatic' | 'model', fromSave: boolean) => void;
const chantingModeSyncHooks = new Set<ChantingModeSyncHook>();

export function registerChantingModeSyncHook(hook: ChantingModeSyncHook): () => void {
  chantingModeSyncHooks.add(hook);
  return () => chantingModeSyncHooks.delete(hook);
}

function notifyChantingModeSync(mode: 'programmatic' | 'model' | undefined, fromSave: boolean): void {
  const resolved = mode === 'model' ? 'model' : 'programmatic';
  for (const h of chantingModeSyncHooks) {
    try {
      h(resolved, fromSave);
    } catch {
      // ignore hook errors
    }
  }
}

export function saveChantingSettings(settings: StoredChantingSettings): void {
  notifyChantingModeSync(settings.recognitionMode, true);
  try {
    getLocalStorageSafe()?.setItem(CHANTING_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage errors
  }
}

const THEATER_PARALLEL_COLS_KEY = 'sarva_theater_parallel_cols_v1';

/**
 * Persisted toggle for desktop multi-column parallel display (`多列显示`).
 * Defaults to `false` so both mobile and desktop open in unified multi-line Siddhaṃ
 * display with IAST ruby above and small aligned annotations below.
 */
export function loadTheaterParallelColumns(): boolean {
  try {
    const raw = getLocalStorageSafe()?.getItem(THEATER_PARALLEL_COLS_KEY);
    return raw === 'true' || raw === '1';
  } catch {
    return false;
  }
}

export function saveTheaterParallelColumns(enabled: boolean): void {
  try {
    getLocalStorageSafe()?.setItem(THEATER_PARALLEL_COLS_KEY, enabled ? 'true' : 'false');
  } catch {
    // ignore storage errors
  }
}
