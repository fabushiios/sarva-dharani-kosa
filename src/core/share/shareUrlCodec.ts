/**
 * src/core/share/shareUrlCodec.ts
 *
 * Builds & parses QR-code deep links so scanning a shared Dhāraṇī poster jumps
 * directly to the corresponding scripture & verse and starts 48kHz audio playback.
 */

import type { DharaniEntry, DharaniVerse } from '../../types/kosaTypes';
import type {
  AudioEngineMode,
  SanskritVoiceGender,
} from '../../services/audio/sanskritAudioEngine';
import { generateVerseChinesePhonetics } from '../sanskrit/phoneticMapperCore';

export interface ShareDeepLinkPayload {
  entryId: string;
  listen: boolean;
  verseIndex: number | null;
  singleVerse: boolean;
  voice?: SanskritVoiceGender;
  mode?: AudioEngineMode;
  customTitleZh?: string;
  customIast?: string;
  customDeityZh?: string;
}

const VALID_MODES = new Set<AudioEngineMode>([
  'programmatic-sanskrit-48k',
  'programmatic-sanskrit-vedic',
  'programmatic-sanskrit-hall',
  'neural-vits-48k',
  'neural-resonance-hall',
  'neural-vedic-chant',
  'studio-vocal-chant',
  'mandarin-phonetic-guide',
  'indic-devanagari-tts',
]);

export const OFFICIAL_SITE_BASE_URL = 'https://sarvakosa.com/';

export function getDefaultShareBaseUrl(): string {
  if (typeof window === 'undefined') {
    return OFFICIAL_SITE_BASE_URL;
  }
  const proto = window.location?.protocol;
  if (proto !== 'http:' && proto !== 'https:') {
    return OFFICIAL_SITE_BASE_URL;
  }
  return `${window.location.origin}/`;
}

export const MAX_QR_SHARE_URL_BYTES = 340;

const utf8ByteLength = (str: string): number => new TextEncoder().encode(str).length;

function sliceCodePoints(str: string, maxCp: number): string {
  return Array.from(str).slice(0, Math.max(0, maxCp)).join('');
}

function parseSafeHttpBaseUrl(rawBase: string): URL {
  try {
    const candidate = new URL(rawBase);
    if (candidate.protocol === 'http:' || candidate.protocol === 'https:') {
      return candidate;
    }
  } catch {
    // Fall through to safe default base URL
  }
  return new URL(getDefaultShareBaseUrl());
}

export interface ShareUrlBuildParams {
  baseUrl?: string;
  entry: DharaniEntry;
  listen?: boolean;
  startVerseIndex?: number | null;
  singleVerse?: boolean;
  voice?: SanskritVoiceGender;
  mode?: AudioEngineMode;
}

export interface ShareUrlFitResult {
  url: string;
  urlByteLength: number;
  embeddedCustomIast: boolean;
  isLocalDraftTooLongForQr: boolean;
}

export function analyzeCustomShareUrlFit(params: ShareUrlBuildParams): ShareUrlFitResult {
  const rawBase = (params.baseUrl || getDefaultShareBaseUrl()).trim();
  const urlObj = parseSafeHttpBaseUrl(rawBase);

  // Clear stale share parameters before encoding
  urlObj.searchParams.delete('dharani');
  urlObj.searchParams.delete('listen');
  urlObj.searchParams.delete('v');
  urlObj.searchParams.delete('single');
  urlObj.searchParams.delete('voice');
  urlObj.searchParams.delete('mode');
  urlObj.searchParams.delete('ct');
  urlObj.searchParams.delete('ci');
  urlObj.searchParams.delete('cd');

  urlObj.searchParams.set('dharani', params.entry.id);

  if (params.listen !== false) {
    urlObj.searchParams.set('listen', '1');
  }

  if (typeof params.startVerseIndex === 'number' && params.startVerseIndex > 0) {
    urlObj.searchParams.set('v', String(params.startVerseIndex));
  }

  if (params.singleVerse) {
    urlObj.searchParams.set('single', '1');
  }

  if (params.voice === 'female') {
    urlObj.searchParams.set('voice', 'female');
  }

  if (params.mode && params.mode !== 'neural-vits-48k') {
    urlObj.searchParams.set('mode', params.mode);
  }

  let embeddedCustomIast = false;
  let isLocalDraftTooLongForQr = false;

  // If sharing a local user-compiled custom mantra, embed compact IAST strictly within the
  // UTF-8 QR byte budget so scanning on another device always works without overflowing QR capacity.
  // Use `\n` between verses so internal single daṇḍas (`|`) never split a verse on decode.
  if (params.entry.categoryId === 'custom' && params.entry.verses.length > 0) {
    const joinedIast = params.entry.verses
      .map((v) => v.iast.trim())
      .filter(Boolean)
      .join('\n');
    if (joinedIast.length > 0) {
      urlObj.searchParams.set('ci', joinedIast);
      if (utf8ByteLength(urlObj.toString()) <= MAX_QR_SHARE_URL_BYTES) {
        embeddedCustomIast = true;
        // Fit as much of the title (`ct`) as stays cleanly within MAX_QR_SHARE_URL_BYTES
        const cleanTitle = params.entry.titleZh.trim();
        for (const maxCp of [28, 18, 12, 8, 5]) {
          const candidateTitle = sliceCodePoints(cleanTitle, maxCp);
          if (!candidateTitle) break;
          urlObj.searchParams.set('ct', candidateTitle);
          if (utf8ByteLength(urlObj.toString()) <= MAX_QR_SHARE_URL_BYTES) {
            break;
          }
          urlObj.searchParams.delete('ct');
        }
      } else {
        urlObj.searchParams.delete('ci');
        urlObj.searchParams.delete('ct');
        isLocalDraftTooLongForQr = true;
      }
    }
  }

  const url = urlObj.toString();
  return {
    url,
    urlByteLength: utf8ByteLength(url),
    embeddedCustomIast,
    isLocalDraftTooLongForQr,
  };
}

export function buildDharaniShareUrl(params: ShareUrlBuildParams): string {
  return analyzeCustomShareUrlFit(params).url;
}

export function parseShareDeepLinkFromSearch(search: string): ShareDeepLinkPayload | null {
  if (!search) return null;
  const sp = new URLSearchParams(search.startsWith('?') ? search : `?${search}`);
  const entryId = (sp.get('dharani') || '').trim();
  const customIast = (sp.get('ci') || '').trim();
  if (!entryId && !customIast) return null;

  const listenRaw = sp.get('listen') ?? sp.get('autoplay');
  const listen = listenRaw === '1' || listenRaw === 'true';

  const vRaw = sp.get('v') ?? sp.get('verse');
  let verseIndex: number | null = null;
  if (vRaw !== null && vRaw.trim() !== '') {
    const parsed = Number.parseInt(vRaw, 10);
    if (!Number.isNaN(parsed) && parsed >= 0) {
      verseIndex = parsed;
    }
  }

  const singleVerse = sp.get('single') === '1';
  const voiceParam = sp.get('voice');
  const voice: SanskritVoiceGender | undefined =
    voiceParam === 'female' ? 'female' : voiceParam === 'male' ? 'male' : undefined;

  const modeParam = sp.get('mode') as AudioEngineMode | null;
  const mode: AudioEngineMode | undefined =
    modeParam && VALID_MODES.has(modeParam) ? modeParam : undefined;

  const customTitleZh = (sp.get('ct') || '').trim() || undefined;
  const customDeityZh = (sp.get('cd') || '').trim() || undefined;

  return {
    entryId: entryId || `shared-custom-${Date.now()}`,
    listen,
    verseIndex,
    singleVerse,
    voice,
    mode,
    customTitleZh,
    customIast: customIast || undefined,
    customDeityZh,
  };
}

export function synthesizeEntryFromCustomDeepLink(
  payload: ShareDeepLinkPayload
): DharaniEntry | null {
  if (!payload.customIast) return null;

  // Prefer unambiguous newline-delimited verses (new links), preserving internal single daṇḍas `|`.
  // Fall back to legacy `|` splitting ONLY when no newline delimiter is present.
  const rawLines = /[\r\n]/.test(payload.customIast)
    ? payload.customIast
        .split(/\r?\n+/)
        .map((s) => s.trim())
        .filter(Boolean)
    : payload.customIast
        .split(/\s*\|\s*(?=[a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂṀḤṄÑṬḌṆŚṢ])/g)
        .map((s) => s.trim())
        .filter(Boolean);

  const lines = rawLines.length > 0 ? rawLines : [payload.customIast];

  const verses: DharaniVerse[] = lines.map((lineIast, idx) => {
    const modernPhoneticZh = generateVerseChinesePhonetics(lineIast, false).modernPhoneticZh;
    const classicalTranslitZh = '';
    return {
      id: `${payload.entryId}-v-${idx + 1}`,
      index: idx + 1,
      iast: lineIast,
      classicalTranslitZh,
      modernPhoneticZh,
      meaningZh: '扫码分享自订编译陀罗尼真言',
      meaningEn: 'Shared Sanskrit Dhāraṇī Mantra',
      words: [],
      fieldSources: {
        siddham: 'derived-reference',
        devanagari: 'derived-reference',
        iast: 'derived-reference',
        modernPhoneticZh: 'derived-reference',
        classicalTranslitZh: 'derived-reference',
        ipa: 'derived-reference',
        prosody: 'derived-reference',
        meaningZh: 'derived-reference',
        meaningEn: 'derived-reference',
        words: 'derived-reference',
      },
    };
  });

  return {
    id: payload.entryId,
    titleZh: payload.customTitleZh || '扫码分享梵文真言',
    titleSanskritIast: lines[0] || 'Sanskrit Dhāraṇī',
    titleEnglish: 'Shared Sanskrit Mantra',
    categoryId: 'custom',
    taishoNo: '扫码直达',
    translatorZh: '梵音宝典实时编译分享',
    sutraSourceZh: '二维码分享自定义编译真言',
    deityZh: payload.customDeityZh || '诸佛菩萨总持',
    meritsAndSummaryZh: '通过梵音宝典手机分享海报二维码直达，支持 48,000 Hz 神经梵音在线持诵聆听。',
    recitationTipsZh: '点击上方播放按钮或任意音节卡片即可聆听标准古典梵语发音。',
    provenance: {
      sourceType: 'LOCAL-USER-DRAFT',
      editionCitation: 'Sarva-Dhāraṇī-Kośa QR Shared Edition',
      manuscriptNotesZh: '由分享海报二维码还原之梵文真言条目。',
    },
    verses,
  };
}
