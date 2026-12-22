/**
 * src/services/storage/lightPrefsStorage.ts
 *
 * Zero-dependency subset of localStorage persistence helpers needed on the
 * critical First-Screen boot path (`TheaterFastBoot`). Keeping this decoupled
 * from `languageCatalog.ts` prevents `opencc-js` (~50 KB) from entering the
 * initial bundle.
 */

const BOOKMARKS_KEY = 'sarva_dharani_bookmarks_v1';
const THEME_KEY = 'sarva_dharani_theme_v1';
const EXPERIENCE_MODE_KEY = 'sarva_experience_mode_v1';

export type StoredExperienceMode = 'theater' | 'scriptorium';

export function getLocalStorageSafe(): Storage | null {
  try {
    if (typeof localStorage !== 'undefined' && localStorage) {
      return localStorage;
    }
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // SecurityError in restricted or sandboxed browser contexts
  }
  return null;
}

export function loadBookmarks(): Set<string> {
  try {
    const storage = getLocalStorageSafe();
    const raw = storage?.getItem(BOOKMARKS_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(
      parsed.filter((item): item is string => typeof item === 'string' && item.length > 0)
    );
  } catch {
    return new Set();
  }
}

export function saveBookmarks(ids: Set<string>): void {
  try {
    getLocalStorageSafe()?.setItem(BOOKMARKS_KEY, JSON.stringify([...ids]));
  } catch {
    // ignore storage errors
  }
}

export function loadTheme(): 'light' | 'dark' {
  try {
    const val = getLocalStorageSafe()?.getItem(THEME_KEY);
    if (val === 'light' || val === 'dark') return val;
    return typeof window !== 'undefined' ? 'dark' : 'light';
  } catch {
    return typeof window !== 'undefined' ? 'dark' : 'light';
  }
}

export function saveTheme(theme: 'light' | 'dark'): void {
  try {
    getLocalStorageSafe()?.setItem(THEME_KEY, theme);
  } catch {
    // ignore
  }
}

export function loadExperienceMode(): StoredExperienceMode {
  try {
    const raw = getLocalStorageSafe()?.getItem(EXPERIENCE_MODE_KEY);
    if (raw === 'theater' || raw === 'scriptorium') return raw;
    return typeof window !== 'undefined' ? 'theater' : 'scriptorium';
  } catch {
    return typeof window !== 'undefined' ? 'theater' : 'scriptorium';
  }
}

export function saveExperienceMode(mode: StoredExperienceMode): void {
  try {
    getLocalStorageSafe()?.setItem(EXPERIENCE_MODE_KEY, mode);
  } catch {
    // ignore
  }
}
