/**
 * src/services/sources/universalSourceService.ts
 *
 * Universal All-Database Original Full-Text Loader & Parser:
 * Resolves and formats complete, un-truncated original texts across:
 * - CBETA Full Canon (`.json.gz` via `/hf-cdn/canon` + live TEI-P5 XML fallback)
 * - DB1 Fangshan Stone Canon (`F28n1071` + `/data/tier1/db1_fangshan.json`)
 * - DB2 Taishō Siddhaṃ T84 YAML (`bkkbooks`) & T54 / Ancient Dhāraṇīs (`/data/tier1/db2_taisho_ext.json`)
 * - DB3 Nepal DSBC (`820/2949` & `824/2953` IAST + Devanāgarī + `/source-proxy/` HTML) & Göttingen GRETIL
 * - DB4 84000 Kangyur Open TEI XML (cleanly extracting English translation, Tibetan/Sanskrit titles, mantras & notes)
 * - DB5 BuddhaNexus Segmented Sanskrit JSON (`[segnr] original`)
 * - DB6 SARIT Indology TEI-P5 XML (stripping `<rdg>` critical apparatus noise while preserving verses & loci)
 * - DB7 Cambridge CUDL Manuscripts (IIIF folio image previews + transcriptions) & Gergely Hidas Critical Editions
 * - DB8 Oslo Bibliotheca Polyglotta 4-Language Parallel Matrices (Sanskrit / Tibetan / Chinese / English)
 * - DB9 Vienna rKTs Derge Zungdu E-Texts (via `/source-proxy/` HTTP->HTTPS upgrade + Tibetan Unicode/EWTS)
 * - DB10 ALL-NIBS Newar & Kathmandu Asha Archives Diplomatic Folio Transcriptions
 * - DB11 IDP Silk Road XML, Vienna CEToM Brāhmī Line-by-Line Transcriptions & Dunhuang T85/ZW
 * - DB12 ERC DHARMA Critical Editions (STTS), Muktabodha Tantric Texts & Oxford OCHS Bījanighaṇṭu Full Verses
 */
import type { DharaniEntry } from '../../types/kosaTypes';
import { toProxiedSourceUrl, type EntrySourceRef } from '../../core/sources/entrySources';
import { htmlToText } from '../../core/sources/htmlText';
import { parseGretilHtmlDocument } from '../../core/sources/gretilParser';
import {
  fetchAndParseCbetaXmlLive,
  parseCbetaXml,
  type CbetaFullParagraph,
  type CbetaParagraphTtToken,
} from '../cbeta/cbetaLiveService';
import { loadCanonText } from '../canon/canonLibraryService';
import { isClassicalChineseOnlyEntry } from '../../core/provenance/fieldProvenance';
import { iastToSiddham } from '../../core/sanskrit/transliterator';
import { foldCjkVariant } from '../../core/search/cjkFold';
import { edgeFetch } from '../../core/network/edgeOriginRouter';
import { classifySanskritLineKind } from '../../core/theater/sutraChapterMantras';
import {
  cleanEsukhiaTibetanSource,
  extractCleanTibetanFromRawSnippet,
  extractWorkIdFromEntryId,
  groupTibetanClausesIntoParagraphs,
  isTibetanDominantText,
  resolveDergeCorpusTextUrl,
  segmentTibetanIntoClauses,
} from '../../core/tibetan/tibetanTextCleaner';

const LOCAL_BASELINE_GRETIL_FILES = new Set([
  'amoghapu.htm',
  'bsu003_u.htm',
  'bsu004_u.htm',
  'bsu007_u.htm',
  'bsu012_u.htm',
  'bsu017_u.htm',
  'bsu019_u.htm',
  'bsu035_u.htm',
  'dhvajkeu.htm',
  'ekmuhr_u.htm',
  'ganphrdu.htm',
  'grahmdhu.htm',
  'mahama_u.htm',
  'mahpratu.htm',
  'manivdhu.htm',
  'manjn1pu.htm',
  'maricdhu.htm',
  'mekhdh_u.htm',
  'mmayuvru.htm',
  'msitvatu.htm',
  'prajnhsu.htm',
  'psarkdhu.htm',
  'sarvttsu.htm',
  'tarb108u.htm',
  'vadhdhdu.htm',
  'vajvidhu.htm',
  'vjviddhu.htm',
]);

function normalizeGithubBlobToRawUrl(rawUrl: string): string {
  const m = rawUrl.match(/^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/([^/]+)\/(.+)$/i);
  if (!m) return rawUrl;
  return `https://raw.githubusercontent.com/${m[1]}/${m[2]}/${m[3]}/${m[4]}`;
}

export interface FolioPreviewItem {
  label: string;
  imageUrl: string;
  fullImageUrl?: string;
  viewerUrl?: string;
  captionZh?: string;
}

export interface UniversalLoadedSource {
  title: string;
  byline?: string;
  sourceBadgeZh?: string;
  lang: 'zh-Hant' | 'sa-Latn' | 'bo' | 'multi';
  paragraphs: CbetaFullParagraph[];
  folios?: FolioPreviewItem[];
}

const MAX_SOURCE_MEM_CACHE_ENTRIES = 48;
const MAX_JSON_SHARD_MEM_CACHE_ENTRIES = 12;
const MAX_IIIF_FOLIOS_MEM_CACHE_ENTRIES = 32;
const SOURCE_FETCH_TIMEOUT_MS = 15_000;
const sourceMemCache = new Map<string, Promise<UniversalLoadedSource>>();
const jsonShardMemCache = new Map<string, Promise<unknown>>();
const iiifFoliosMemCache = new Map<string, Promise<FolioPreviewItem[]>>();

function setBoundedMap<K, V>(map: Map<K, V>, key: K, val: V, maxSize: number): void {
  if (map.has(key)) map.delete(key);
  map.set(key, val);
  while (map.size > maxSize) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
    else break;
  }
}

async function fetchWithTimeout(url: string, timeoutMs = SOURCE_FETCH_TIMEOUT_MS): Promise<Response> {
  return edgeFetch(url, undefined, { timeoutMs, rejectHtml: false });
}

// Note: `raw.githubusercontent.com` is intentionally NOT direct-first because Mainland China
// connections frequently stall for 15s+ before timing out; `/source-proxy/` serves 7-day
// Cloudflare-edge-cached responses in ~150ms globally and falls back immediately to direct fetch
// on static hosts/tests where `/source-proxy/` is unmounted.
const CORS_FRIENDLY_HOSTS = [
  'dzkimgs.l.u-tokyo.ac.jp',
  'imgsrv.dhii.jp',
  'kokusho.nijl.ac.jp',
  'rmda.kulib.kyoto-u.ac.jp',
  'dsr.nii.ac.jp',
  'iiifpres.bdrc.io',
  'cudl.lib.cam.ac.uk',
  'suttacentral.net',
];

function isCorsFriendlyUrl(rawUrl: string): boolean {
  if (/^http:\/\//i.test(rawUrl)) return false;
  if (rawUrl.startsWith('/')) return true;
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return CORS_FRIENDLY_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

function isSpaIndexHtmlFallback(text: string): boolean {
  return (
    /^\s*<!doctype\s+html/i.test(text) &&
    (/<div\s+id=["']root["']/i.test(text) || /sarva-dharani-kosa/i.test(text))
  );
}

import { parseGzipOrJsonResponseOffThread } from '../../core/network/streamingJsonLoader';

async function fetchJsonOnce<T>(url: string): Promise<T | null> {
  let p = jsonShardMemCache.get(url);
  if (p) {
    jsonShardMemCache.delete(url);
    jsonShardMemCache.set(url, p);
  } else {
    p = fetchWithTimeout(url)
      .then(async (r) => {
        if (!r.ok) return null;
        const ct = (r.headers.get('content-type') || '').toLowerCase();
        if (ct.includes('text/html')) return null;
        if (typeof r.arrayBuffer === 'function') {
          const { data } = await parseGzipOrJsonResponseOffThread<unknown>(r);
          return data;
        }
        return (await r.json()) as unknown;
      })
      .catch(() => null)
      .then((res) => {
        if (res === null && jsonShardMemCache.get(url) === p) {
          jsonShardMemCache.delete(url);
        }
        return res;
      });
    setBoundedMap(jsonShardMemCache, url, p, MAX_JSON_SHARD_MEM_CACHE_ENTRIES);
  }
  return (await p) as T | null;
}

async function fetchTextWithProxyFallback(rawUrlInput: string): Promise<string> {
  const rawUrl = normalizeGithubBlobToRawUrl(rawUrlInput);
  const isHttpOnly = /^http:\/\//i.test(rawUrl);
  const directFirst = isCorsFriendlyUrl(rawUrl);

  const candidates = directFirst
    ? [rawUrl, ...(rawUrl.startsWith('/') ? [] : [toProxiedSourceUrl(rawUrl)])]
    : [toProxiedSourceUrl(rawUrl), ...(isHttpOnly ? [] : [rawUrl])];

  let lastErr: unknown;
  for (const candidate of candidates) {
    try {
      const resp = await fetchWithTimeout(candidate);
      if (!resp.ok) {
        lastErr = new Error(`HTTP ${resp.status}`);
        continue;
      }
      const text = await resp.text();
      if (!text || text.trim().length === 0) continue;
      if (candidate.startsWith('/source-proxy/') && isSpaIndexHtmlFallback(text)) {
        lastErr = new Error('Static host has no /source-proxy endpoint');
        continue;
      }
      return text;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('无法连接上游原典库');
}

function extractIiifLabel(raw: unknown, fallback: string): string {
  if (!raw) return fallback;
  if (typeof raw === 'string') return raw.trim() || fallback;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string' && item.trim()) return item.trim();
      if (item && typeof item === 'object' && '@value' in item) {
        const val = String((item as { '@value'?: unknown })['@value'] || '').trim();
        if (val) return val;
      }
    }
    return fallback;
  }
  if (typeof raw === 'object') {
    const rec = raw as Record<string, unknown>;
    for (const k of ['zh', 'ja', 'en', 'none', '@value']) {
      const v = rec[k];
      if (typeof v === 'string' && v.trim()) return v.trim();
      if (Array.isArray(v) && v.length > 0 && typeof v[0] === 'string' && v[0].trim()) {
        return v[0].trim();
      }
    }
    for (const v of Object.values(rec)) {
      if (Array.isArray(v) && v.length > 0 && typeof v[0] === 'string' && v[0].trim()) {
        return v[0].trim();
      }
    }
  }
  return fallback;
}

function normalizeIiifServiceId(service: unknown): string {
  if (!service) return '';
  if (Array.isArray(service)) {
    for (const item of service) {
      const id = normalizeIiifServiceId(item);
      if (id) return id;
    }
    return '';
  }
  if (typeof service === 'object') {
    const obj = service as Record<string, unknown>;
    const id = String(obj['@id'] || obj.id || '').trim();
    if (id && /^https?:\/\//i.test(id)) return id.replace(/\/+$/, '');
  }
  return '';
}

function buildSafeIiifUrl(serviceId: string, width: number): string {
  return `${serviceId}/full/${width},/0/default.jpg`;
}

function parseIiifManifestFolios(
  manifest: unknown,
  viewerUrl?: string,
  maxFolios = 24
): FolioPreviewItem[] {
  if (!manifest || typeof manifest !== 'object') return [];
  const doc = manifest as Record<string, unknown>;
  const out: FolioPreviewItem[] = [];

  // IIIF Presentation API v2: sequences[0].canvases[]
  const sequences = doc.sequences;
  if (Array.isArray(sequences) && sequences.length > 0) {
    const seq0 = sequences[0] as Record<string, unknown>;
    const canvases = Array.isArray(seq0?.canvases) ? seq0.canvases : [];
    for (let i = 0; i < canvases.length && out.length < maxFolios; i++) {
      const c = canvases[i] as Record<string, unknown>;
      const label = extractIiifLabel(c.label, `第 ${i + 1} 叶`);
      const images = Array.isArray(c.images) ? c.images : [];
      const res = (images[0] as Record<string, unknown> | undefined)?.resource as
        | Record<string, unknown>
        | undefined;
      const serviceId = normalizeIiifServiceId(res?.service);
      const rawThumb = c.thumbnail as Record<string, unknown> | string | undefined;
      const thumbUrl =
        typeof rawThumb === 'string'
          ? rawThumb
          : typeof rawThumb?.['@id'] === 'string'
            ? rawThumb['@id']
            : typeof rawThumb?.id === 'string'
              ? rawThumb.id
              : '';
      const rawResId = typeof res?.['@id'] === 'string' ? res['@id'] : '';
      const imageUrl =
        serviceId
          ? buildSafeIiifUrl(serviceId, 680)
          : thumbUrl && /^https?:\/\//i.test(thumbUrl)
            ? thumbUrl.replace(/\/full\/\d+,\//, '/full/680,/')
            : rawResId && /^https?:\/\//i.test(rawResId)
              ? rawResId.replace(/\/full\/full\//, '/full/680,/')
              : '';
      const fullImageUrl = serviceId
        ? buildSafeIiifUrl(serviceId, 1600)
        : rawResId && /^https?:\/\//i.test(rawResId)
          ? rawResId.replace(/\/full\/full\//, '/full/1600,/')
          : imageUrl;
      if (imageUrl) {
        out.push({
          label,
          imageUrl,
          fullImageUrl,
          viewerUrl: viewerUrl || fullImageUrl,
        });
      }
    }
    if (out.length > 0) return out;
  }

  // IIIF Presentation API v3: items[]
  const items = doc.items;
  if (Array.isArray(items) && items.length > 0) {
    for (let i = 0; i < items.length && out.length < maxFolios; i++) {
      const c = items[i] as Record<string, unknown>;
      const label = extractIiifLabel(c.label, `第 ${i + 1} 叶`);
      const thumbs = Array.isArray(c.thumbnail) ? c.thumbnail : c.thumbnail ? [c.thumbnail] : [];
      const thumbObj = thumbs[0] as Record<string, unknown> | undefined;
      const thumbUrl = typeof thumbObj?.id === 'string' ? thumbObj.id : '';
      const annPage = (Array.isArray(c.items) ? c.items[0] : null) as Record<string, unknown> | null;
      const ann0 = (Array.isArray(annPage?.items) ? annPage.items[0] : null) as
        | Record<string, unknown>
        | null;
      const body = ann0?.body as Record<string, unknown> | undefined;
      const serviceId = normalizeIiifServiceId(body?.service);
      const rawBodyId = typeof body?.id === 'string' ? body.id : '';
      const imageUrl =
        serviceId
          ? buildSafeIiifUrl(serviceId, 680)
          : thumbUrl && /^https?:\/\//i.test(thumbUrl)
            ? thumbUrl.replace(/\/full\/\d+,\//, '/full/680,/')
            : rawBodyId && /^https?:\/\//i.test(rawBodyId)
              ? rawBodyId.replace(/\/full\/![0-9,]+\//, '/full/680,/')
              : '';
      const fullImageUrl = serviceId
        ? buildSafeIiifUrl(serviceId, 1600)
        : rawBodyId && /^https?:\/\//i.test(rawBodyId)
          ? rawBodyId
          : imageUrl;
      if (imageUrl) {
        out.push({
          label,
          imageUrl,
          fullImageUrl,
          viewerUrl: viewerUrl || fullImageUrl,
        });
      }
    }
  }

  return out;
}

async function loadIiifManifestFolios(
  manifestUrl: string,
  viewerUrl?: string,
  maxFolios = 24
): Promise<FolioPreviewItem[]> {
  if (!manifestUrl || !/^https?:\/\//i.test(manifestUrl)) return [];
  const cacheKey = `${manifestUrl}|${maxFolios}`;
  let p = iiifFoliosMemCache.get(cacheKey);
  if (p) {
    iiifFoliosMemCache.delete(cacheKey);
    iiifFoliosMemCache.set(cacheKey, p);
  } else {
    p = (async () => {
      try {
        const text = await fetchTextWithProxyFallback(manifestUrl);
        const parsed = JSON.parse(text) as unknown;
        const folios = parseIiifManifestFolios(parsed, viewerUrl, maxFolios);
        if (folios.length === 0 && iiifFoliosMemCache.get(cacheKey) === p) {
          iiifFoliosMemCache.delete(cacheKey);
        }
        return folios;
      } catch {
        if (iiifFoliosMemCache.get(cacheKey) === p) {
          iiifFoliosMemCache.delete(cacheKey);
        }
        return [];
      }
    })();
    setBoundedMap(iiifFoliosMemCache, cacheKey, p, MAX_IIIF_FOLIOS_MEM_CACHE_ENTRIES);
  }
  return p;
}

interface SatZuzoAnnRecord {
  id: string;
  v: string;
  p: string;
  t: string;
  b: string;
  n: string;
  c: string;
  a?: string;
  by?: string;
}

interface SatZuzoTreatiseIndex {
  byTreatise: Map<string, SatZuzoAnnRecord[]>;
  treatiseMeta: Map<string, { id: string; vol: string; label: string; canvasCount: number; annotatedCanvases: number }>;
}

let satZuzoIndexPromise: Promise<SatZuzoIndex | null> | null = null;
type SatZuzoIndex = SatZuzoTreatiseIndex;

async function loadSatZuzoAnnotationIndex(): Promise<SatZuzoTreatiseIndex | null> {
  if (!satZuzoIndexPromise) {
    let p: Promise<SatZuzoIndex | null> | null = null;
    p = (async () => {
      const parts = await Promise.all([
        fetchJsonOnce<{ treatises?: Array<{ id: string; vol: string; label: string; canvasCount: number; annotatedCanvases: number }>; annotations?: SatZuzoAnnRecord[] }>('/data/tier5/db23_sat_zuzo_p1.json'),
        fetchJsonOnce<{ treatises?: Array<{ id: string; vol: string; label: string; canvasCount: number; annotatedCanvases: number }>; annotations?: SatZuzoAnnRecord[] }>('/data/tier5/db23_sat_zuzo_p2.json'),
        fetchJsonOnce<{ treatises?: Array<{ id: string; vol: string; label: string; canvasCount: number; annotatedCanvases: number }>; annotations?: SatZuzoAnnRecord[] }>('/data/tier5/db23_sat_zuzo_p3.json'),
        fetchJsonOnce<{ treatises?: Array<{ id: string; vol: string; label: string; canvasCount: number; annotatedCanvases: number }>; annotations?: SatZuzoAnnRecord[] }>('/data/tier5/db23_sat_zuzo_p4.json'),
      ]);
      const byTreatise = new Map<string, SatZuzoAnnRecord[]>();
      const treatiseMeta = new Map<string, { id: string; vol: string; label: string; canvasCount: number; annotatedCanvases: number }>();
      let totalLoaded = 0;
      for (const part of parts) {
        if (!part) continue;
        for (const tr of part.treatises || []) {
          treatiseMeta.set(tr.id, tr);
        }
        for (const ann of part.annotations || []) {
          totalLoaded++;
          let bucket = byTreatise.get(ann.t);
          if (!bucket) {
            bucket = [];
            byTreatise.set(ann.t, bucket);
          }
          bucket.push(ann);
        }
      }
      if (totalLoaded === 0) {
        if (satZuzoIndexPromise === p) satZuzoIndexPromise = null;
        return null;
      }
      return { byTreatise, treatiseMeta };
    })();
    satZuzoIndexPromise = p;
  }
  return satZuzoIndexPromise;
}

function buildSatZuzoImageUrl(v: string, p: string, region: string, width: string): string {
  return `https://dzkimgs.l.u-tokyo.ac.jp/iiifimgs/zuzoubu/${v}/${p}.tif/${region}/${width}/0/default.jpg`;
}

function extractInlineImageFolios(entry: DharaniEntry): FolioPreviewItem[] {
  const blob = `${entry.provenance.rawSnippet || ''}\n${entry.provenance.manuscriptNotesZh || ''}`;
  const urls = blob.match(/https?:\/\/[^\s|）)》」"']+(?:\/default\.jpg|\.(?:jpg|jpeg|png))/gi) || [];
  const seen = new Set<string>();
  const out: FolioPreviewItem[] = [];
  for (let i = 0; i < urls.length && out.length < 12; i++) {
    const u = urls[i];
    if (seen.has(u)) continue;
    seen.add(u);
    out.push({
      label: `${entry.titleZh.replace(/（[^）]*）$/, '')} · 图版 ${i + 1}`,
      imageUrl: u,
      fullImageUrl: u.replace(/\/300,\/0\/default\.jpg$/i, '/1200,/0/default.jpg'),
      viewerUrl: entry.provenance.cbetaOnlineUrl || u,
    });
  }
  return out;
}

function buildWitnessFallbackParagraphs(entry: DharaniEntry): CbetaFullParagraph[] {
  const chineseOnly = isClassicalChineseOnlyEntry(entry);
  const paras: CbetaFullParagraph[] = [];
  paras.push({
    kind: 'head',
    text: `${entry.titleZh} · ${entry.taishoNo}`,
  });
  if (entry.sutraSourceZh || entry.translatorZh) {
    paras.push({
      kind: 'text',
      text: `【所属数据库与出处】${entry.sutraSourceZh}（${entry.translatorZh}）`,
    });
  }
  const rawSnippet = (entry.provenance.rawSnippet || '').trim();
  const versesTotalChars = entry.verses.reduce(
    (acc, v) => acc + (v.classicalTranslitZh || v.iast || v.diplomaticOriginal || '').length,
    0
  );
  // NEVER truncate full `entry.verses` down to a shorter `rawSnippet`!
  if (entry.verses.length > 0 && versesTotalChars >= rawSnippet.length * 0.8) {
    paras.push({
      kind: 'head',
      text: `本数据库完整录文（共 ${entry.verses.length} 句）`,
    });
    for (const v of entry.verses) {
      const segments: string[] = [];
      if (v.diplomaticOriginal) segments.push(`【写本原貌】${v.diplomaticOriginal}`);
      if (!chineseOnly && v.siddhamOriginal) segments.push(`【悉昙原文】${v.siddhamOriginal}`);
      if (!chineseOnly && v.devanagariOriginal) segments.push(`【天城原文】${v.devanagariOriginal}`);
      if (v.fieldSources?.classicalTranslitZh === 'db-original' && v.classicalTranslitZh) {
        segments.push(chineseOnly ? v.classicalTranslitZh : `【汉译原载】${v.classicalTranslitZh}`);
      }
      if (!chineseOnly && (v.fieldSources?.iast === 'db-original' || segments.length === 0)) {
        const iastTxt = (v.iast || '').trim();
        if (iastTxt) {
          segments.push(segments.length === 0 ? iastTxt : `【梵文原文】${iastTxt}`);
        }
      }
      if (segments.length > 0) {
        const primaryText = v.classicalTranslitZh || v.iast || segments[0];
        const kind: CbetaFullParagraph['kind'] =
          v.hanClauseKind === 'head'
            ? 'head'
            : v.hanClauseKind === 'text'
              ? 'text'
              : v.hanClauseKind === 'dharani'
                ? 'dharani'
                : !chineseOnly && v.iast
                  ? classifySanskritLineKind(v.iast)
                  : /[\u0F00-\u0FFF]/.test(primaryText) && !/ཨོཾ|ཨོྃ|སྭཱཧཱ|ཧཱུྃ|ཕཊ/.test(primaryText)
                    ? 'text'
                    : 'dharani';
        paras.push({
          kind,
          text:
            segments.length === 1 && !v.diplomaticOriginal
              ? segments[0]
              : `[${String(v.index).padStart(2, '0')}] ${segments.join(' ｜ ')}`,
        });
      }
    }
  } else if (rawSnippet) {
    paras.push({
      kind: 'head',
      text: '本数据库原始录文',
    });
    for (const line of rawSnippet.split('\n').map((s) => s.trim()).filter(Boolean)) {
      paras.push({ kind: classifySanskritLineKind(line), text: line });
    }
  }
  if (entry.provenance.manuscriptNotesZh) {
    paras.push({
      kind: 'text',
      text: `【版本说明】${entry.provenance.manuscriptNotesZh}`,
    });
  }
  return paras;
}

function safeXmlCodePoint(cp: number, fallback: string): string {
  if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff) return fallback;
  return String.fromCodePoint(cp);
}

export function decodeXmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (m, h: string) => safeXmlCodePoint(parseInt(h, 16), m))
    .replace(/&#(\d+);/g, (m, d: string) => safeXmlCodePoint(parseInt(d, 10), m))
    .replace(/&amp;/g, '&');
}

function parseTei84000XmlToParagraphs(xml: string, fallbackTitle: string): UniversalLoadedSource {
  const cleaned = xml
    .replace(/<teiHeader[\s\S]*?<\/teiHeader>/gi, '')
    .replace(/<note[^>]*>[\s\S]*?<\/note>/gi, '');

  const titleMatch = xml.match(/<title[^>]*xml:lang="en"[^>]*>([\s\S]*?)<\/title>/i);
  const boTitleMatch = xml.match(/<title[^>]*xml:lang="bo(?:-Ltn)?"[^>]*>([\s\S]*?)<\/title>/i);
  const title = decodeXmlEntities((titleMatch?.[1] || fallbackTitle).replace(/<[^>]+>/g, '').trim());
  const byline = boTitleMatch
    ? `84000 Open TEI · ${decodeXmlEntities(boTitleMatch[1].replace(/<[^>]+>/g, '').trim())}`
    : '84000: Translating the Words of the Buddha';

  const paragraphs: CbetaFullParagraph[] = [];
  const blockRe = /<(head|p|lg)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(cleaned)) !== null) {
    const tag = m[1].toLowerCase();
    const attrs = m[2] || '';
    const inner = m[3] || '';
    const isMantra = /mantra|dharani/i.test(attrs) || /<foreign[^>]*mantra/i.test(inner);
    const text = decodeXmlEntities(
      inner
        .replace(/<l\b[^>]*>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    );
    if (!text) continue;
    paragraphs.push({
      kind: tag === 'head' ? 'head' : isMantra ? 'dharani' : 'text',
      text,
    });
  }

  return {
    title,
    byline,
    sourceBadgeZh: 'DB4 · 84000 甘珠尔 TEI 全文',
    lang: 'multi',
    paragraphs:
      paragraphs.length > 0
        ? paragraphs
        : htmlToText(xml)
            .split('\n')
            .map((t) => t.trim())
            .filter(Boolean)
            .map((text) => ({ kind: 'text' as const, text })),
  };
}

function parseSaritTeiXmlToParagraphs(xml: string, fallbackTitle: string): UniversalLoadedSource {
  const titleMatch = xml.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const title = decodeXmlEntities((titleMatch?.[1] || fallbackTitle).replace(/<[^>]+>/g, '').trim());
  const body = xml
    .replace(/<teiHeader[\s\S]*?<\/teiHeader>/gi, '')
    .replace(/<rdg\b[^>]*>[\s\S]*?<\/rdg>/gi, '')
    .replace(/<note\b[^>]*>[\s\S]*?<\/note>/gi, '')
    .replace(/<pb\b[^>]*n="([^"]+)"[^>]*\/?>/gi, ' [fol. $1] ')
    .replace(/<milestone\b[^>]*n="([^"]+)"[^>]*\/?>/gi, ' [§$1] ');

  const paragraphs: CbetaFullParagraph[] = [];
  const blockRe = /<(head|p|lg)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(body)) !== null) {
    const tag = m[1].toLowerCase();
    const text = decodeXmlEntities(
      m[2]
        .replace(/<l\b[^>]*>/gi, ' ')
        .replace(/<\/l>/gi, ' | ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    );
    if (!text) continue;
    const isMantra = /\b(?:oṃ|svāhā|phaṭ|hūṃ|tadyathā|namo)\b/i.test(text);
    paragraphs.push({
      kind: tag === 'head' ? 'head' : isMantra ? 'dharani' : 'text',
      text,
    });
  }

  return {
    title,
    byline: 'SARIT Indology TEI-P5 Critical Edition',
    sourceBadgeZh: 'DB6 · SARIT 梵本全文',
    lang: 'sa-Latn',
    paragraphs:
      paragraphs.length > 0
        ? paragraphs
        : htmlToText(body)
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean)
            .map((text) => ({ kind: 'text' as const, text })),
  };
}

interface Db1FangshanToken {
  tokenType: string;
  textZh: string;
  siddhamRef?: string;
  siddhamUnicode?: string;
  iast?: string;
  phoneticTags?: string[];
}

interface Db1FangshanRecord {
  id: string;
  workId: string;
  workTitle: string;
  compilerOrTranslator: string;
  juan: string | number;
  dharaniTitle: string;
  lbStart: string;
  plainChineseText: string;
  ttCount?: number;
  tokens?: Db1FangshanToken[];
}

function buildTtMetadataFromDb1Tokens(
  tokens?: Db1FangshanToken[]
): Pick<CbetaFullParagraph, 'siddhamLine' | 'cbetaIastLine' | 'ttTokens'> | null {
  if (!tokens || tokens.length === 0) return null;
  const ttTokens: CbetaParagraphTtToken[] = [];
  for (const tok of tokens) {
    if (tok.tokenType === 'phrase_number') {
      if (ttTokens.length > 0) {
        ttTokens[ttTokens.length - 1].clauseBreakAfter = true;
      }
      continue;
    }
    if (tok.tokenType !== 'cb_tt') continue;
    const cbetaIast = tok.iast?.trim() || undefined;
    const siddhamUnicode =
      tok.siddhamUnicode?.trim() || (cbetaIast ? iastToSiddham(cbetaIast) : undefined);
    if (!siddhamUnicode && !cbetaIast) continue;
    ttTokens.push({
      zh: tok.textZh || '',
      siddhamRef: tok.siddhamRef,
      siddhamUnicode,
      cbetaIast,
      phoneticTags: tok.phoneticTags && tok.phoneticTags.length > 0 ? tok.phoneticTags : undefined,
    });
  }
  if (ttTokens.length === 0) return null;

  const siddParts: string[] = [];
  const iastParts: string[] = [];
  ttTokens.forEach((t, idx) => {
    if (t.siddhamUnicode) siddParts.push(t.siddhamUnicode);
    if (t.cbetaIast) iastParts.push(t.cbetaIast);
    if (t.clauseBreakAfter && idx < ttTokens.length - 1) {
      siddParts.push('｜');
      iastParts.push('｜');
    }
  });

  return {
    siddhamLine: siddParts.length > 0 ? siddParts.join(' ') : undefined,
    cbetaIastLine: iastParts.length > 0 ? iastParts.join(' ') : undefined,
    ttTokens,
  };
}

function normalizeHanKey(raw: string): string {
  const stripped = raw
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/[^\p{Script=Han}]/gu, '');
  return foldCjkVariant(stripped);
}

async function enrichCbetaCanonParagraphsWithTt(
  workId: string,
  paragraphs: CbetaFullParagraph[],
  entry: DharaniEntry,
  canonDharani?: Array<{ text: string; siddham?: string; iast?: string }>
): Promise<CbetaFullParagraph[]> {
  // 1. If precompiled canonFile already has siddham/iast on dharani blocks, merge them
  if (canonDharani && canonDharani.some((d) => d.siddham || d.iast)) {
    const byKey = new Map<string, { siddham?: string; iast?: string }>();
    for (const d of canonDharani) {
      if (!d.siddham && !d.iast) continue;
      const k = normalizeHanKey(d.text).slice(0, 14);
      if (k.length >= 4 && !byKey.has(k)) {
        byKey.set(k, { siddham: d.siddham, iast: d.iast });
      }
    }
    for (const p of paragraphs) {
      if (p.kind !== 'dharani' || p.siddhamLine || p.cbetaIastLine) continue;
      const k = normalizeHanKey(p.text).slice(0, 14);
      const hit = byKey.get(k);
      if (hit) {
        if (hit.siddham) p.siddhamLine = hit.siddham;
        if (hit.iast) p.cbetaIastLine = hit.iast;
      }
    }
  }

  // 2. For Fangshan F-canon works (F28n1071, F27n1048, F27n1061..1064), attach exact <cb:tt> #SD-*
  //    Siddhaṃ glyphs & CBETA <charDecl> official Romanizations from cached db1_fangshan.json
  if (workId.startsWith('F')) {
    const db1 = await fetchJsonOnce<{ records?: Db1FangshanRecord[] }>('/data/tier1/db1_fangshan.json');
    const workRecs = (db1?.records || []).filter(
      (r) => r.workId === workId && r.tokens && r.tokens.some((t) => t.tokenType === 'cb_tt')
    );
    if (workRecs.length > 0) {
      const byHanPrefix = new Map<string, Db1FangshanRecord[]>();
      const byShortPrefix = new Map<string, Db1FangshanRecord[]>();
      const byTitle = new Map<string, Db1FangshanRecord[]>();
      for (const r of workRecs) {
        const keyFull = normalizeHanKey(r.plainChineseText);
        const key10 = keyFull.slice(0, 10);
        const key6 = keyFull.slice(0, 6);
        if (key10.length >= 3) {
          const arr = byHanPrefix.get(key10);
          if (arr) arr.push(r);
          else byHanPrefix.set(key10, [r]);
        }
        if (key6.length >= 3) {
          const arr6 = byShortPrefix.get(key6);
          if (arr6) arr6.push(r);
          else byShortPrefix.set(key6, [r]);
        }
        const titleKey = normalizeHanKey(r.dharaniTitle);
        if (titleKey.length >= 3) {
          const arrT = byTitle.get(titleKey);
          if (arrT) arrT.push(r);
          else byTitle.set(titleKey, [r]);
        }
      }

      let currentHeadKey = '';
      for (const p of paragraphs) {
        if (p.kind === 'head') {
          currentHeadKey = normalizeHanKey(p.text);
          continue;
        }
        if (p.kind !== 'dharani' || p.ttTokens) continue;
        const pKey = normalizeHanKey(p.text);
        const candidates =
          byHanPrefix.get(pKey.slice(0, 10)) ||
          byShortPrefix.get(pKey.slice(0, 6)) ||
          (currentHeadKey ? byTitle.get(currentHeadKey) : undefined);
        if (!candidates || candidates.length === 0) continue;
        const matched =
          candidates.length === 1
            ? candidates[0]
            : candidates.find(
                (c) => currentHeadKey && normalizeHanKey(c.dharaniTitle).includes(currentHeadKey)
              ) || candidates[0];
        const ttMeta = buildTtMetadataFromDb1Tokens(matched.tokens);
        if (ttMeta) {
          p.siddhamLine = ttMeta.siddhamLine;
          p.cbetaIastLine = ttMeta.cbetaIastLine;
          p.ttTokens = ttMeta.ttTokens;
        }
      }
    }
    return paragraphs;
  }

  // 3. For other CBETA scriptures (e.g. T20n1080, T20n1113B, T19n0974B, T19n1002) whose entry
  //    carries authentic cbetaInterlinearTokens, attach them onto the matching dharani paragraph
  const entryTokens = entry.provenance.cbetaInterlinearTokens;
  if (entry.provenance.cbetaId === workId && entryTokens && entryTokens.length > 0) {
    const ttTokens: CbetaParagraphTtToken[] = entryTokens
      .filter((t) => Boolean(t.siddham || t.iast))
      .map((t) => ({
        zh: t.zh || '',
        siddhamRef: t.sdRefs?.[0],
        siddhamUnicode: t.siddham || (t.iast ? iastToSiddham(t.iast) : undefined),
        cbetaIast: t.iast || undefined,
        phoneticTags: t.tangPronunciationNote ? [t.tangPronunciationNote] : undefined,
      }));
    if (ttTokens.length > 0) {
      const targetHan = normalizeHanKey(ttTokens.map((t) => t.zh).join('')).slice(0, 8);
      let bestP: CbetaFullParagraph | null = null;
      for (const p of paragraphs) {
        if (p.kind !== 'dharani' || p.ttTokens) continue;
        const pHan = normalizeHanKey(p.text);
        if (targetHan.length >= 3 && pHan.includes(targetHan)) {
          bestP = p;
          break;
        }
      }
      if (bestP) {
        bestP.ttTokens = ttTokens;
        bestP.siddhamLine = ttTokens.map((t) => t.siddhamUnicode).filter(Boolean).join(' ');
        bestP.cbetaIastLine = ttTokens.map((t) => t.cbetaIast).filter(Boolean).join(' ');
      }
    }
  }

  return paragraphs;
}

async function loadCbetaOrCanonSource(
  ref: EntrySourceRef,
  entry: DharaniEntry
): Promise<UniversalLoadedSource> {
  const col = (ref.id.match(/^[A-Z]+/) || ['T'])[0];
  try {
    const canonFile = await loadCanonText({ id: ref.id, collection: col });
    const KIND_MAP: Record<string, CbetaFullParagraph['kind']> = {
      h: 'head',
      t: 'text',
      d: 'dharani',
    };
    const baseParagraphs: CbetaFullParagraph[] = canonFile.paragraphs.map(([k, t]) => ({
      kind: KIND_MAP[k] || 'text',
      text: t,
    }));
    const enrichedParagraphs = await enrichCbetaCanonParagraphsWithTt(
      canonFile.id,
      baseParagraphs,
      entry,
      canonFile.dharani
    );
    return {
      title: `${canonFile.title} (${canonFile.id})`,
      byline: canonFile.byline,
      sourceBadgeZh: ref.sourceBadgeZh || `CBETA 藏经全文 (${canonFile.id})`,
      lang: 'zh-Hant',
      paragraphs: enrichedParagraphs,
    };
  } catch {
    const vol = (ref.id.match(/^([A-Z]{1,3}\d{2,3})n/) || ['', ''])[1];
    try {
      const xmlText = await fetchTextWithProxyFallback(ref.url);
      const parsed = parseCbetaXml(ref.id, vol, xmlText, ref.url);
      return {
        title: `${parsed.titleZh} (${parsed.id})`,
        byline: parsed.translator,
        sourceBadgeZh: ref.sourceBadgeZh || `CBETA XML-P5 (${parsed.id})`,
        lang: 'zh-Hant',
        paragraphs: parsed.fullParagraphs,
      };
    } catch {
      try {
        const live = await fetchAndParseCbetaXmlLive(ref.id, vol, ref.url);
        if (live.fullParagraphs.length > 0) {
          return {
            title: `${live.titleZh} (${live.id})`,
            byline: live.translator,
            sourceBadgeZh: ref.sourceBadgeZh || `CBETA (${live.id})`,
            lang: 'zh-Hant',
            paragraphs: live.fullParagraphs,
          };
        }
      } catch {
        // Fall through cleanly to local witness fallback paragraphs
      }
      return {
        title: entry.titleZh,
        byline: entry.translatorZh,
        sourceBadgeZh: ref.sourceBadgeZh,
        lang: 'zh-Hant',
        paragraphs: buildWitnessFallbackParagraphs(entry),
      };
    }
  }
}

async function loadSpecificSource(
  ref: EntrySourceRef,
  entry: DharaniEntry
): Promise<UniversalLoadedSource> {
  if (ref.kind === 'db1-fangshan-record') {
    const db1 = await fetchJsonOnce<{
      records?: Db1FangshanRecord[];
    }>('/data/tier1/db1_fangshan.json');

    const rawId = entry.id.replace(/^db1-fangshan-/, '');
    const records = db1?.records || [];
    const recIdx = records.findIndex((r) => r.id === rawId);
    if (recIdx >= 0) {
      const rec = records[recIdx];
      const recTtMeta = buildTtMetadataFromDb1Tokens(rec.tokens);
      const ttDesc =
        recTtMeta && recTtMeta.ttTokens
          ? ` · 含 ${recTtMeta.ttTokens.length} 组 CBETA XML <cb:tt> 原刻悉昙字及 <charDecl> 字表转写`
          : ' · 本条 CBETA 底本为纯古汉音译，无 <cb:tt> 悉昙字';

      const paragraphs: CbetaFullParagraph[] = [
        {
          kind: 'head',
          text: `${rec.dharaniTitle}`,
        },
        {
          kind: 'text',
          text: `【数据库】DB1 · 房山石经《${rec.workTitle}》（${rec.workId} · 卷${rec.juan} · 行号 ${rec.lbStart} · ${rec.compilerOrTranslator}${ttDesc}）`,
        },
      ];

      // Show exact original Chinese text + authentic CBETA <cb:tt> Siddhaṃ & <charDecl> Romanization
      paragraphs.push({
        kind: 'dharani',
        text: rec.plainChineseText,
        ...(recTtMeta || {}),
      });

      // Also include immediately following contiguous continuation block(s) if any share the exact same title
      // (F28n1071 0006a13 + 0006a14 are now coalesced upstream into one complete 487-clause record)
      let nextIdx = recIdx + 1;
      while (
        nextIdx < records.length &&
        records[nextIdx].workId === rec.workId &&
        records[nextIdx].dharaniTitle === rec.dharaniTitle &&
        nextIdx - recIdx <= 3
      ) {
        const cont = records[nextIdx];
        const contTtMeta = buildTtMetadataFromDb1Tokens(cont.tokens);
        paragraphs.push({
          kind: 'head',
          text: `同题接续段落（${cont.workId} · 卷${cont.juan} · 行号 ${cont.lbStart}）`,
        });
        paragraphs.push({
          kind: 'dharani',
          text: cont.plainChineseText,
          ...(contTtMeta || {}),
        });
        nextIdx++;
      }

      // If previous block shares the same title, also mention/show it for complete continuity
      if (
        recIdx > 0 &&
        records[recIdx - 1].workId === rec.workId &&
        records[recIdx - 1].dharaniTitle === rec.dharaniTitle
      ) {
        const prev = records[recIdx - 1];
        const prevTtMeta = buildTtMetadataFromDb1Tokens(prev.tokens);
        paragraphs.splice(2, 0, {
          kind: 'dharani',
          text: `【同题前序起句 · 行号 ${prev.lbStart}】${prev.plainChineseText}`,
          ...(prevTtMeta || {}),
        });
      }

      return {
        title: `${rec.dharaniTitle} (${rec.workId} 卷${rec.juan} ${rec.lbStart})`,
        byline: `${rec.compilerOrTranslator} · DB1 房山石经原库记录`,
        sourceBadgeZh: `DB1 · 房山石经 ${rec.workId} 卷${rec.juan}`,
        lang: 'zh-Hant',
        paragraphs,
      };
    }

    return {
      title: entry.titleZh,
      byline: entry.translatorZh,
      sourceBadgeZh: 'DB1 · 房山石经本条原文',
      lang: 'zh-Hant',
      paragraphs: buildWitnessFallbackParagraphs(entry),
    };
  }

  if (ref.kind === 'cbeta' || ref.kind === 'canon-gz') {
    return loadCbetaOrCanonSource(ref, entry);
  }

  if (ref.kind === 'witness-inline') {
    return {
      title: entry.titleZh,
      byline: entry.translatorZh,
      sourceBadgeZh: ref.sourceBadgeZh || '库藏原文录文',
      lang: 'multi',
      paragraphs: buildWitnessFallbackParagraphs(entry),
    };
  }

  if (ref.kind === 'dsbc') {
    // Combine local full un-truncated DSBC JSON with live DSBC HTML page when reachable
    const paragraphs: CbetaFullParagraph[] = [];
    const db3 = await fetchJsonOnce<{
      dharaniSamgrahaSections?: Array<{
        sectionNumber: number;
        titleIast: string;
        titleDevanagari?: string;
        paragraphsIast: string[];
        paragraphsDevanagari?: string[];
        colophonIast?: string;
      }>;
      dsbcBooks?: Array<{
        bookId: string | number;
        titleIast: string;
        fullTextExcerptIast?: string;
        extractedMantras?: string[];
      }>;
    }>('/data/tier1/db3_dsbc_gretil.json');

    const secMatch = entry.id.match(/^db3-dsbc-sec-(\d+)/);
    const bookMatch = entry.id.match(/^db3-dsbc-book-(.+)$/);
    if (secMatch && db3?.dharaniSamgrahaSections) {
      const sec = db3.dharaniSamgrahaSections.find((s) => s.sectionNumber === Number(secMatch[1]));
      if (sec) {
        paragraphs.push({
          kind: 'head',
          text: `Dhāraṇī Saṃgraha §${sec.sectionNumber}: ${sec.titleIast}${sec.titleDevanagari ? ` (${sec.titleDevanagari})` : ''}`,
        });
        sec.paragraphsIast.forEach((p) => paragraphs.push({ kind: 'dharani', text: p }));
        if (sec.paragraphsDevanagari && sec.paragraphsDevanagari.length > 0) {
          paragraphs.push({ kind: 'head', text: '天城文平行原典（Devanāgarī Witness 824/2953）' });
          sec.paragraphsDevanagari.forEach((p) => paragraphs.push({ kind: 'text', text: p }));
        }
        if (sec.colophonIast) {
          paragraphs.push({ kind: 'text', text: `Colophon: ${sec.colophonIast}` });
        }
      }
    } else if (bookMatch && db3?.dsbcBooks) {
      const bk = db3.dsbcBooks.find((b) => String(b.bookId) === bookMatch[1]);
      if (bk) {
        paragraphs.push({ kind: 'head', text: `${bk.titleIast} (DSBC Book #${bk.bookId})` });
        if (bk.fullTextExcerptIast) {
          bk.fullTextExcerptIast
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean)
            .forEach((l) => paragraphs.push({ kind: 'text', text: l }));
        }
        (bk.extractedMantras || []).forEach((m) => paragraphs.push({ kind: 'dharani', text: m }));
      }
    }

    try {
      const liveHtml = await fetchTextWithProxyFallback(ref.url);
      const cleanedLines = htmlToText(liveHtml)
        .split('\n')
        .map((t) => t.trim())
        .filter(
          (t) =>
            t.length > 2 &&
            !/^(?:Home|About|Canon|Search|Copyright|Contact|Login|Register|Digital Sanskrit Buddhist Canon|Menu|Skip to|Back to)/i.test(
              t
            )
        );
      if (cleanedLines.length > paragraphs.length) {
        if (paragraphs.length === 0) {
          paragraphs.push({ kind: 'head', text: entry.titleSanskritIast || entry.titleZh });
        } else {
          paragraphs.push({ kind: 'head', text: 'DSBC 在线原典整页全文' });
        }
        cleanedLines.forEach((line) =>
          paragraphs.push({
            kind: classifySanskritLineKind(line),
            text: line,
          })
        );
      }
    } catch {
      // Keep local full tier1 JSON paragraphs
    }

    return {
      title: entry.titleSanskritIast || entry.titleZh,
      byline: entry.translatorZh,
      sourceBadgeZh: 'DB3 · 尼泊尔 DSBC 梵文原典',
      lang: 'sa-Latn',
      paragraphs: paragraphs.length > 0 ? paragraphs : buildWitnessFallbackParagraphs(entry),
    };
  }

  if (ref.kind === 'tei-84000') {
    try {
      const xml = await fetchTextWithProxyFallback(ref.url);
      return parseTei84000XmlToParagraphs(xml, entry.titleEnglish || entry.titleZh);
    } catch {
      return {
        title: entry.titleZh,
        byline: entry.translatorZh,
        sourceBadgeZh: 'DB4 · 84000 藏密原典',
        lang: 'multi',
        paragraphs: buildWitnessFallbackParagraphs(entry),
      };
    }
  }

  if (ref.kind === 'buddhanexus-json') {
    try {
      const rawJsonText = await fetchTextWithProxyFallback(ref.url);
      const parsed = JSON.parse(rawJsonText) as Array<{
        segnr?: string;
        original?: string;
        text?: string;
      }>;
      if (Array.isArray(parsed) && parsed.length > 0) {
        const paragraphs: CbetaFullParagraph[] = [
          {
            kind: 'head',
            text: `${entry.titleSanskritIast} — 全卷共 ${parsed.length} 句段分词梵本原文`,
          },
          ...parsed
            .map((seg) => {
              const txt = (seg.original || seg.text || '').trim();
              if (!txt) return null;
              const isMantra = /\b(?:oṃ|svāhā|phaṭ|hūṃ|tadyathā)\b/i.test(txt);
              return {
                kind: (isMantra ? 'dharani' : 'text') as CbetaFullParagraph['kind'],
                text: seg.segnr ? `[${seg.segnr}] ${txt}` : txt,
              };
            })
            .filter((x): x is CbetaFullParagraph => x !== null),
        ];
        return {
          title: entry.titleSanskritIast || entry.titleZh,
          byline: 'BuddhaNexus Segmented Sanskrit Full Text',
          sourceBadgeZh: 'DB5 · BuddhaNexus 梵本全文',
          lang: 'sa-Latn',
          paragraphs,
        };
      }
    } catch {
      // fall through
    }
    return {
      title: entry.titleZh,
      byline: entry.translatorZh,
      sourceBadgeZh: 'DB5 · BuddhaNexus 梵本',
      lang: 'sa-Latn',
      paragraphs: buildWitnessFallbackParagraphs(entry),
    };
  }

  if (ref.kind === 'tei-sarit') {
    try {
      const xml = await fetchTextWithProxyFallback(ref.url);
      return parseSaritTeiXmlToParagraphs(xml, entry.titleSanskritIast || entry.titleZh);
    } catch {
      return {
        title: entry.titleZh,
        byline: entry.translatorZh,
        sourceBadgeZh: 'DB6 · SARIT 密续原典',
        lang: 'sa-Latn',
        paragraphs: buildWitnessFallbackParagraphs(entry),
      };
    }
  }

  if (ref.kind === 'hidas-edition' || ref.kind === 'cudl-json') {
    const db7 = await fetchJsonOnce<{
      hidasCriticalEditions?: Array<{
        id: string;
        titleSanskrit: string;
        editorCitation: string;
        manuscriptWitnesses: string[];
        tibetanParallelRef: string;
        extractedMantraIast?: string;
        segments: Array<{ sectionLabel?: string; textIast: string; apparatus?: string }>;
      }>;
      manuscripts?: Array<{
        cudlId: string;
        shelfLocator: string;
        title: string;
        dateDisplay: string;
        script: string;
        material: string;
        numberOfPages: number;
        viewerUrl: string;
        iiifManifestUrl?: string;
        sampleFolioImageUrls?: string[];
        sectionTitlesIast: string[];
        transcribedRubricsAndExcerpts: string[];
      }>;
    }>('/data/tier23/db7_cudl_hidas.json');

    if (ref.kind === 'hidas-edition' && db7?.hidasCriticalEditions) {
      const rawId = entry.id.replace(/^db7-hidas-/, '');
      const ed = db7.hidasCriticalEditions.find((x) => x.id === rawId);
      if (ed) {
        const paragraphs: CbetaFullParagraph[] = [
          {
            kind: 'head',
            text: `${ed.titleSanskrit} — Gergely Hidas 博士梵文贝叶经校勘全文`,
          },
          {
            kind: 'text',
            text: `【校勘底本】${ed.manuscriptWitnesses.join(' · ')} ｜ 【藏译对勘】${ed.tibetanParallelRef} ｜ 【校勘者】${ed.editorCitation}`,
          },
          ...ed.segments.map((seg, idx) => ({
            kind: (/\b(?:oṃ|svāhā|phaṭ|hūṃ|tadyathā)\b/i.test(seg.textIast)
              ? 'dharani'
              : 'text') as CbetaFullParagraph['kind'],
            text: `${seg.sectionLabel ? `[${seg.sectionLabel}] ` : `[§${idx + 1}] `}${seg.textIast}${seg.apparatus ? ` （校勘记：${seg.apparatus}）` : ''}`,
          })),
        ];
        return {
          title: ed.titleSanskrit,
          byline: ed.editorCitation,
          sourceBadgeZh: 'DB7 · 剑桥 Hidas 校勘全文',
          lang: 'sa-Latn',
          paragraphs,
        };
      }
    }

    if (db7?.manuscripts) {
      const cudlId = entry.id.replace(/^db7-cudl-ms-/, '');
      const ms = db7.manuscripts.find((x) => x.cudlId === cudlId);
      if (ms) {
        const folios: FolioPreviewItem[] = (ms.sampleFolioImageUrls || []).map((imgUrl, idx) => ({
          label: `${ms.shelfLocator} · 叶 ${idx + 1}`,
          imageUrl: imgUrl,
          viewerUrl: ms.viewerUrl,
        }));
        const paragraphs: CbetaFullParagraph[] = [
          {
            kind: 'head',
            text: `${ms.shelfLocator} 《${ms.title}》 (${ms.dateDisplay})`,
          },
          {
            kind: 'text',
            text: `【书体与材质】${ms.script} · ${ms.material} · 共 ${ms.numberOfPages} 页`,
          },
        ];
        if (ms.sectionTitlesIast.length > 0) {
          paragraphs.push({
            kind: 'head',
            text: `写本收录子品目总览（共 ${ms.sectionTitlesIast.length} 品）`,
          });
          paragraphs.push({
            kind: 'text',
            text: ms.sectionTitlesIast.map((t, i) => `${i + 1}. ${t}`).join(' ｜ '),
          });
        }
        if (ms.transcribedRubricsAndExcerpts.length > 0) {
          paragraphs.push({
            kind: 'head',
            text: '剑桥馆藏贝叶经外交转写与题跋原貌（Diplomatic Transcription）',
          });
          ms.transcribedRubricsAndExcerpts.forEach((line) =>
            paragraphs.push({ kind: 'dharani', text: line })
          );
        }
        return {
          title: `${ms.shelfLocator} · ${ms.title}`,
          byline: `Cambridge University Digital Library (${ms.dateDisplay})`,
          sourceBadgeZh: 'DB7 · 剑桥 CUDL 贝叶经原卷',
          lang: 'sa-Latn',
          paragraphs,
          folios: folios.length > 0 ? folios : undefined,
        };
      }
    }
  }

  if (ref.kind === 'polyglotta-parallel') {
    const db8 = await fetchJsonOnce<{
      volumes?: Array<{
        vid: number;
        titleSanskrit: string;
        titleZh: string;
        witnesses: string[];
        alignedRows: Array<{
          rowIndex: number;
          sectionRef?: string;
          cells: Array<{ lang: string; witnessLabel: string; text: string }>;
        }>;
      }>;
    }>('/data/tier23/db8_polyglotta.json');
    const vidMatch = entry.id.match(/vid-(\d+)/);
    const vol = db8?.volumes?.find((v) => v.vid === Number(vidMatch?.[1]));
    if (vol) {
      const paragraphs: CbetaFullParagraph[] = [
        {
          kind: 'head',
          text: `${vol.titleZh} (${vol.titleSanskrit}) — 共 ${vol.witnesses.length} 种梵藏汉英证本逐段平行原文`,
        },
        {
          kind: 'text',
          text: `【参校证本】${vol.witnesses.join(' 、 ')}`,
        },
      ];
      for (const row of vol.alignedRows) {
        paragraphs.push({
          kind: 'head',
          text: `对勘段 ${row.sectionRef || `#${row.rowIndex}`}`,
        });
        for (const cell of row.cells) {
          if (!cell.text || !cell.text.trim()) continue;
          const isMantra = /\b(?:oṃ|gate|svāhā|tadyathā|prajñe)\b|揭諦|般若波羅蜜多咒/i.test(
            cell.text
          );
          paragraphs.push({
            kind: isMantra ? 'dharani' : 'text',
            text: `【${cell.lang} · ${cell.witnessLabel}】${cell.text}`,
          });
        }
      }
      return {
        title: `${vol.titleZh} (Polyglotta vid=${vol.vid})`,
        byline: 'University of Oslo Bibliotheca Polyglotta',
        sourceBadgeZh: 'DB8 · 奥斯陆四语平行全文',
        lang: 'multi',
        paragraphs,
      };
    }
  }

  if (ref.kind === 'rkts-etext') {
    const paragraphs: CbetaFullParagraph[] = buildWitnessFallbackParagraphs(entry);
    try {
      const txt = await fetchTextWithProxyFallback(ref.url);
      const lines = txt
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length > 0) {
        return {
          title: entry.titleSanskritIast || entry.titleZh,
          byline: entry.translatorZh,
          sourceBadgeZh: 'DB9 · 维也纳 rKTs 德格版电子全文',
          lang: 'bo',
          paragraphs: [
            ...paragraphs.slice(0, 3),
            { kind: 'head', text: `rKTs 德格版《陀罗尼集》原卷电子全文（共 ${lines.length} 行）` },
            ...lines.map((line) => ({
              kind: (/\b(?:oM|svA|hUM|phaT|namo)\b/i.test(line)
                ? 'dharani'
                : 'text') as CbetaFullParagraph['kind'],
              text: line,
            })),
          ],
        };
      }
    } catch {
      // Fallback to local Tibetan Unicode + EWTS witness
    }
    return {
      title: entry.titleZh,
      byline: entry.translatorZh,
      sourceBadgeZh: 'DB9 · 维也纳 rKTs 藏文原典',
      lang: 'bo',
      paragraphs,
    };
  }

  if (ref.kind === 'all-nibs') {
    const db10 = await fetchJsonOnce<{
      manuscripts?: Array<{
        resourceId: string;
        titleIast: string;
        manuscriptArchiveRef?: string;
        diplomaticFolioExcerpt: string;
        normalizedIastExcerpt?: string;
        extractedMantras?: string[];
      }>;
      newarDharaniWitnesses?: Array<{
        id: string;
        titleNormalizedIast: string;
        titleDiplomaticNewar: string;
        diplomaticMantraNewar: string;
        normalizedMantraIast: string;
        orthographicNotes: string[];
      }>;
    }>('/data/tier23/db10_all_nibs.json');

    const paragraphs: CbetaFullParagraph[] = [];
    if (entry.id.startsWith('db10-nibs-newar-') && db10?.newarDharaniWitnesses) {
      const nwId = entry.id.replace(/^db10-nibs-newar-/, '');
      const nw = db10.newarDharaniWitnesses.find((x) => x.id === nwId);
      if (nw) {
        paragraphs.push({
          kind: 'head',
          text: `${nw.titleNormalizedIast} (${nw.titleDiplomaticNewar})`,
        });
        paragraphs.push({
          kind: 'dharani',
          text: `【尼瓦尔写本外交原貌 Diplomatic Newar】${nw.diplomaticMantraNewar}`,
        });
        paragraphs.push({
          kind: 'dharani',
          text: `【古典梵文校勘本 Normalized Sanskrit】${nw.normalizedMantraIast}`,
        });
        nw.orthographicNotes.forEach((n) =>
          paragraphs.push({ kind: 'text', text: `• 正字法对勘：${n}` })
        );
      }
    } else if (db10?.manuscripts) {
      const msId = entry.id.replace(/^db10-nibs-ms-/, '').replace(/-m\d+$/, '');
      const ms = db10.manuscripts.find((x) => x.resourceId === msId);
      if (ms) {
        paragraphs.push({
          kind: 'head',
          text: `ALL-NIBS ${ms.resourceId} · ${ms.titleIast} (${ms.manuscriptArchiveRef || 'Kathmandu Asha Archives'})`,
        });
        if (ms.diplomaticFolioExcerpt) {
          paragraphs.push({ kind: 'head', text: '写本叶码外交转写原文（Diplomatic Folio Text）' });
          ms.diplomaticFolioExcerpt
            .split(/(?=@\d+[ab]\b)/i)
            .map((s) => s.trim())
            .filter(Boolean)
            .forEach((p) => paragraphs.push({ kind: 'text', text: p }));
        }
        if (ms.normalizedIastExcerpt) {
          paragraphs.push({ kind: 'head', text: '标准梵文校勘全文（Normalized IAST）' });
          paragraphs.push({ kind: 'text', text: ms.normalizedIastExcerpt });
        }
        (ms.extractedMantras || []).forEach((m, i) =>
          paragraphs.push({ kind: 'dharani', text: `[真言 ${i + 1}] ${m}` })
        );
      }
    }
    return {
      title: entry.titleSanskritIast || entry.titleZh,
      byline: entry.translatorZh,
      sourceBadgeZh: 'DB10 · ALL-NIBS 梵文写本原文',
      lang: 'sa-Latn',
      paragraphs: paragraphs.length > 0 ? paragraphs : buildWitnessFallbackParagraphs(entry),
    };
  }

  if (ref.kind === 'cetom-witness' || ref.kind === 'idp-xml') {
    const db11 = await fetchJsonOnce<{
      cetomRecords?: Array<{
        cetomId: string;
        shelfmark: string;
        repository: string;
        findspot: string;
        script: string;
        diplomaticLines: Array<{ lineNum: string; transliteration: string }>;
        normalizedIastLines?: string[];
      }>;
      idpRecords?: Array<{
        id: string;
        pressmark: string;
        title: string;
        collectionSite: string;
        scriptAndLanguage: string;
        description: string;
        diplomaticTransliteration?: string;
        normalizedMantraIast?: string;
      }>;
    }>('/data/tier23/db11_idp_dunhuang.json');

    if (ref.kind === 'cetom-witness' && db11?.cetomRecords) {
      const cetId = entry.id.replace(/^db11-cetom-/, '');
      const cet = db11.cetomRecords.find((x) => x.cetomId === cetId);
      if (cet) {
        const paragraphs: CbetaFullParagraph[] = [
          {
            kind: 'head',
            text: `${cet.shelfmark}（${cet.findspot}出土 · ${cet.script}）逐行外交转写全文`,
          },
          {
            kind: 'text',
            text: `【馆藏机构】${cet.repository} ｜ 【出土地】${cet.findspot}`,
          },
          ...cet.diplomaticLines.map((l) => ({
            kind: 'dharani' as const,
            text: `[叶行 ${l.lineNum}] ${l.transliteration}`,
          })),
        ];
        if (cet.normalizedIastLines && cet.normalizedIastLines.length > 0) {
          paragraphs.push({ kind: 'head', text: '古典梵语对勘还原全文（Parallel Sanskrit Restoration）' });
          cet.normalizedIastLines.forEach((l, i) =>
            paragraphs.push({ kind: 'text', text: `[${i + 1}] ${l}` })
          );
        }
        return {
          title: `CEToM ${cet.shelfmark}`,
          byline: cet.repository,
          sourceBadgeZh: 'DB11 · CEToM 西域婆罗谜残卷',
          lang: 'sa-Latn',
          paragraphs,
        };
      }
    }
    return {
      title: entry.titleZh,
      byline: entry.translatorZh,
      sourceBadgeZh: 'DB11 · 西域丝路写卷原文',
      lang: 'sa-Latn',
      paragraphs: buildWitnessFallbackParagraphs(entry),
    };
  }

  if (ref.kind === 'ochs-lexicon') {
    const db12 = await fetchJsonOnce<{
      ochsLexiconManuscripts?: Array<{
        slug: string;
        ochsNumber: number;
        titleSanskrit: string;
        verses: Array<{
          verseNumber: number;
          chapterOrSection?: string;
          sanskritIast: string;
          targetBijaSyllables: string[];
        }>;
      }>;
    }>('/data/tier23/db12_muktabodha_ochs.json');
    const slug = entry.id.replace(/^db12-ochs-/, '');
    const ochs = db12?.ochsLexiconManuscripts?.find((x) => x.slug === slug);
    if (ochs) {
      return {
        title: `${ochs.titleSanskrit} (Oxford OCHS #${ochs.ochsNumber})`,
        byline: 'Oxford Centre for Hindu Studies (OCHS) Tantric Manuscript Library',
        sourceBadgeZh: `DB12 · 牛津 OCHS #${ochs.ochsNumber} 全本`,
        lang: 'sa-Latn',
        paragraphs: [
          {
            kind: 'head',
            text: `《${ochs.titleSanskrit}》全本无截断梵文原颂（共 ${ochs.verses.length} 颂）`,
          },
          ...ochs.verses.map((v) => ({
            kind: 'dharani' as const,
            text: `[颂 ${v.verseNumber}${v.chapterOrSection ? ` · ${v.chapterOrSection}` : ''}] ${v.sanskritIast}${v.targetBijaSyllables.length > 0 ? `  （所释种子字：${v.targetBijaSyllables.join(', ')}）` : ''}`,
          })),
        ],
      };
    }
  }

  if (ref.kind === 'sat-zuzo-iiif') {
    // 1. DB23 SAT Taishō Zuzō Treatise entries (`db23-zuzo-*`): full coordinate annotations + live IIIF crops & full plates
    if (entry.id.startsWith('db23-zuzo-')) {
      const treatiseId = entry.id.replace(/^db23-zuzo-/, '');
      const idx = await loadSatZuzoAnnotationIndex();
      const anns = idx?.byTreatise.get(treatiseId) || [];
      const meta = idx?.treatiseMeta.get(treatiseId);
      if (anns.length > 0) {
        const viewerUrl = entry.provenance.cbetaOnlineUrl || `https://dzkimgs.l.u-tokyo.ac.jp/SATi/images.php?vol=${anns[0].v}`;
        const folios: FolioPreviewItem[] = [];
        const seenPlates = new Set<string>();
        const cropLimit = 36;
        for (const ann of anns) {
          if (folios.length < cropLimit && ann.b && /^\d+(?:\.\d+)?,\d+(?:\.\d+)?,\d+(?:\.\d+)?,\d+(?:\.\d+)?$/.test(ann.b)) {
            const nameLabel = ann.n || ann.c || '密教图相';
            folios.push({
              label: `${nameLabel}（${ann.c || '图相'} · 巻${ann.v} 图版 ${ann.p}）`,
              imageUrl: buildSatZuzoImageUrl(ann.v, ann.p, ann.b, '680,'),
              fullImageUrl: buildSatZuzoImageUrl(ann.v, ann.p, ann.b, '1400,'),
              viewerUrl,
              captionZh: [ann.a ? ann.a.slice(0, 96) : '', ann.by ? `标注：${ann.by}` : '']
                .filter(Boolean)
                .join(' ｜ '),
            });
          }
          seenPlates.add(`${ann.v}/${ann.p}`);
        }
        // Append full-plate whole-page images so the user can inspect full Taishō Zuzō context alongside crops
        let plateAdded = 0;
        for (const vp of seenPlates) {
          if (plateAdded >= 12) break;
          const [v, p] = vp.split('/');
          folios.push({
            label: `全幅原版图版（大正图像部 巻${v} · 第 ${p} 页）`,
            imageUrl: buildSatZuzoImageUrl(v, p, 'full', '760,'),
            fullImageUrl: buildSatZuzoImageUrl(v, p, 'full', '1600,'),
            viewerUrl,
            captionZh: '东京大学 SAT 大正图像部整页原版扫描（CC BY-SA 4.0）',
          });
          plateAdded++;
        }

        const paragraphs: CbetaFullParagraph[] = [
          {
            kind: 'head',
            text: `${meta?.label || entry.titleZh}（大正新脩大藏经图像部 巻${anns[0].v} · 共 ${anns.length} 条细粒度坐标标注）`,
          },
          {
            kind: 'text',
            text: `【所属数据库与授权】${entry.sutraSourceZh}（${entry.translatorZh}）｜涵盖 ${meta?.canvasCount || seenPlates.size} 幅图版、${seenPlates.size} 幅标注页。点击上方任意高清图版即可放大精览。`,
          },
          {
            kind: 'head',
            text: `诸尊图相特征与翻刻标注明细（全部 ${anns.length} 条）`,
          },
        ];

        for (let i = 0; i < anns.length; i++) {
          const ann = anns[i];
          const isHonkoku = ann.c === '翻刻';
          const headerPart = `[${String(i + 1).padStart(2, '0')}] ${ann.n || ann.c || '未题名'}（分类：${ann.c || '未分类'} · 巻${ann.v} 图版 ${ann.p}${ann.by ? ` · 标注者：${ann.by}` : ''}）`;
          if (isHonkoku) {
            paragraphs.push({
              kind: 'dharani',
              text: `${headerPart}${ann.a ? `\n【翻刻/属性】${ann.a}` : ''}`,
            });
          } else {
            paragraphs.push({
              kind: 'text',
              text: ann.a ? `${headerPart}\n【图相特征】${ann.a}` : headerPart,
            });
          }
        }

        return {
          title: entry.titleZh,
          byline: entry.translatorZh,
          sourceBadgeZh: `DB23 · SAT 图像部 巻${anns[0].v} (${anns.length}条标注)`,
          lang: 'zh-Hant',
          folios,
          paragraphs,
        };
      }
    }

    // 2. DB23 SAT Omeka S items with zuzoubu IIIF manifests (`db23-omeka-*`)
    if (entry.id.startsWith('db23-omeka-') && ref.url && /^https?:\/\//i.test(ref.url)) {
      const folios = await loadIiifManifestFolios(ref.url, entry.provenance.cbetaOnlineUrl || ref.onlineUrl, 24);
      return {
        title: entry.titleZh,
        byline: entry.translatorZh,
        sourceBadgeZh: ref.sourceBadgeZh || 'DB23 · SAT Omeka S 图谱',
        lang: 'zh-Hant',
        folios: folios.length > 0 ? folios : extractInlineImageFolios(entry),
        paragraphs: buildWitnessFallbackParagraphs(entry),
      };
    }

    // 3. DB13 SAT Zuzō Volume overview (`db13-sat-zuzo-vol-*`)
    const db13 = await fetchJsonOnce<{
      satZuzoVolumes?: Array<{
        vol: string;
        label: string;
        totalCanvases: number;
        annotatedCanvases: number;
        treatiseCount: number;
        treatises: Array<{ label: string; canvasCount: number }>;
        viewerUrl: string;
      }>;
    }>('/data/tier4/db13_jp_mikkyo_siddham.json');
    const volNo = entry.id.replace(/^db13-sat-zuzo-vol-/, '');
    const vol = db13?.satZuzoVolumes?.find((v) => v.vol === volNo);
    if (vol) {
      const manifestUrl = entry.provenance.gretilRawUrl || `https://dzkimgs.l.u-tokyo.ac.jp/iiif/zuzoubu/${vol.vol}/manifestm3.json`;
      const folios = await loadIiifManifestFolios(manifestUrl, vol.viewerUrl, 18);
      return {
        title: vol.label,
        byline: `University of Tokyo SAT Taishō Zuzō DB · ${vol.totalCanvases} 页 / ${vol.annotatedCanvases} 标注页`,
        sourceBadgeZh: `DB13 · SAT 图像部第 ${vol.vol} 卷`,
        lang: 'zh-Hant',
        folios: folios.length > 0 ? folios : undefined,
        paragraphs: [
          {
            kind: 'head',
            text: `${vol.label}（共收录 ${vol.treatiseCount} 种日本密教图像・悉昙种子・诸尊真言典籍）`,
          },
          ...vol.treatises.map((t, i) => ({
            kind: 'text' as const,
            text: `[${String(i + 1).padStart(2, '0')}] ${t.label}（IIIF 图版 ${t.canvasCount} 页）`,
          })),
        ],
      };
    }

    const fallbackFolios =
      ref.url && /manifest/i.test(ref.url)
        ? await loadIiifManifestFolios(ref.url, entry.provenance.cbetaOnlineUrl, 16)
        : extractInlineImageFolios(entry);
    return {
      title: entry.titleZh,
      byline: entry.translatorZh,
      sourceBadgeZh: ref.sourceBadgeZh,
      lang: 'zh-Hant',
      folios: fallbackFolios.length > 0 ? fallbackFolios : undefined,
      paragraphs: buildWitnessFallbackParagraphs(entry),
    };
  }

  if (ref.kind === 'utokyo-skt-iiif') {
    const manifestUrl =
      entry.provenance.gretilRawUrl && /manifest/i.test(entry.provenance.gretilRawUrl)
        ? entry.provenance.gretilRawUrl
        : ref.url && /manifest/i.test(ref.url)
          ? ref.url
          : '';
    const viewerUrl = entry.provenance.cbetaOnlineUrl || ref.onlineUrl;

    // Cat V DB14 UTokyo Full Expansion (`cat5-db14-ms-*`)
    if (entry.id.startsWith('cat5-db14-')) {
      const [cat5Db14, folios] = await Promise.all([
        fetchJsonOnce<{
          entries?: Array<{
            id: string;
            msId: string;
            slug: string;
            title: string;
            manifestUrl: string;
            viewerUrl: string;
            canvasCount: number;
            matsunamiNo?: string;
            script?: string;
            material?: string;
            itemTitles?: string[];
            rubricVerses?: string[];
          }>;
        }>('/data/tier5/cat5_db14_utokyo_ext.json'),
        manifestUrl ? loadIiifManifestFolios(manifestUrl, viewerUrl, 24) : Promise.resolve([]),
      ]);
      const rec = cat5Db14?.entries?.find((x) => x.id === entry.id);
      const loadedFolios =
        folios.length > 0
          ? folios
          : rec?.manifestUrl
            ? await loadIiifManifestFolios(rec.manifestUrl, rec.viewerUrl || viewerUrl, 24)
            : [];
      if (rec) {
        const paragraphs: CbetaFullParagraph[] = [
          {
            kind: 'head',
            text: `${rec.title}（${rec.msId}${rec.matsunamiNo ? ` · ${rec.matsunamiNo}` : ''}）`,
          },
          {
            kind: 'text',
            text: `【馆藏】东京大学综合图书馆梵文写本库 ｜ 【字体】${rec.script || '梵文写本'} ｜ 【材质】${rec.material || '贝叶/古纸'} ｜ 【IIIF 图版】共 ${rec.canvasCount} 叶`,
          },
        ];
        if (rec.itemTitles && rec.itemTitles.length > 0) {
          paragraphs.push({ kind: 'head', text: `写本收录子典目（共 ${rec.itemTitles.length} 部）` });
          rec.itemTitles.forEach((t, i) => {
            paragraphs.push({ kind: 'text', text: `[${String(i + 1).padStart(2, '0')}] ${t}` });
          });
        }
        if (rec.rubricVerses && rec.rubricVerses.length > 0) {
          paragraphs.push({ kind: 'head', text: '写本实录梵文首题/咒句/跋文' });
          rec.rubricVerses.forEach((rv, i) => {
            paragraphs.push({ kind: 'dharani', text: `[${String(i + 1).padStart(2, '0')}] ${rv}` });
          });
        }
        return {
          title: `${rec.title} (${rec.msId})`,
          byline: `University of Tokyo General Library · ${rec.canvasCount} IIIF Folios`,
          sourceBadgeZh: `DB14 · 东大梵本 ${rec.msId}`,
          lang: 'sa-Latn',
          folios: loadedFolios.length > 0 ? loadedFolios : undefined,
          paragraphs,
        };
      }
      return {
        title: entry.titleSanskritIast || entry.titleZh,
        byline: entry.translatorZh,
        sourceBadgeZh: ref.sourceBadgeZh,
        lang: 'sa-Latn',
        folios: loadedFolios.length > 0 ? loadedFolios : undefined,
        paragraphs: buildWitnessFallbackParagraphs(entry),
      };
    }

    const [db14, folios] = await Promise.all([
      fetchJsonOnce<{
        manuscripts?: Array<{
          id: string;
          matsunamiNo: string;
          altIdno?: string;
          titleSanskrit: string;
          collection: string;
          scriptDesc: string;
          material: string;
          extent: string;
          rubricIast?: string;
          finalRubricIast?: string;
          sanskritClauses: string[];
          manifestUrl?: string;
          viewerUrl: string;
        }>;
      }>('/data/tier4/db14_utokyo_skt.json'),
      manifestUrl ? loadIiifManifestFolios(manifestUrl, viewerUrl, 24) : Promise.resolve([]),
    ]);
    const msId = entry.id.replace(/^db14-/, '');
    const ms = db14?.manuscripts?.find((x) => x.id === msId);
    if (ms) {
      const loadedFolios =
        folios.length > 0
          ? folios
          : ms.manifestUrl
            ? await loadIiifManifestFolios(ms.manifestUrl, ms.viewerUrl, 24)
            : [];
      const paragraphs: CbetaFullParagraph[] = [
        {
          kind: 'head',
          text: `${ms.titleSanskrit} (${ms.matsunamiNo}${ms.altIdno ? ` / ${ms.altIdno}` : ''})`,
        },
        {
          kind: 'text',
          text: `【馆藏】${ms.collection} ｜ 【字体】${ms.scriptDesc} ｜ 【材质】${ms.material} ｜ 【卷幅】${ms.extent}`,
        },
      ];
      if (ms.rubricIast) {
        paragraphs.push({ kind: 'head', text: '写本首题归敬梵文（Opening Rubric）' });
        paragraphs.push({ kind: 'dharani', text: ms.rubricIast });
      }
      if (ms.finalRubricIast) {
        paragraphs.push({ kind: 'head', text: '写本跋文梵文（Colophon / Final Rubric）' });
        paragraphs.push({ kind: 'dharani', text: ms.finalRubricIast });
      }
      return {
        title: `${ms.titleSanskrit} (${ms.matsunamiNo})`,
        byline: `University of Tokyo General Library · ${ms.collection}`,
        sourceBadgeZh: `DB14 · 东大梵本 ${ms.matsunamiNo}`,
        lang: 'sa-Latn',
        folios: loadedFolios.length > 0 ? loadedFolios : undefined,
        paragraphs,
      };
    }
    return {
      title: entry.titleSanskritIast || entry.titleZh,
      byline: entry.translatorZh,
      sourceBadgeZh: ref.sourceBadgeZh,
      lang: 'sa-Latn',
      folios: folios.length > 0 ? folios : undefined,
      paragraphs: buildWitnessFallbackParagraphs(entry),
    };
  }

  if (ref.kind === 'visible-mantra') {
    try {
      const html = await fetchTextWithProxyFallback(ref.url);
      const lines = htmlToText(html)
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length > 2);
      if (lines.length > 0) {
        return {
          title: entry.titleZh,
          byline: 'Visible Mantra (visiblemantra.org · Jayarava)',
          sourceBadgeZh: 'DB15 · Visible Mantra 原文',
          lang: 'sa-Latn',
          paragraphs: lines.map((line) => ({
            kind: /\b(?:oṃ|svāhā|hūṃ|phaṭ|hrīḥ|namaḥ|namo|gate|tāre)\b/i.test(line)
              ? ('dharani' as const)
              : ('text' as const),
            text: line,
          })),
        };
      }
    } catch {
      // Fall back to local archive record
    }
    return {
      title: entry.titleZh,
      byline: entry.translatorZh,
      sourceBadgeZh: 'DB15 · Visible Mantra 悉昙真言',
      lang: 'sa-Latn',
      paragraphs: buildWitnessFallbackParagraphs(entry),
    };
  }

  if (ref.kind === 'tier4-json') {
    if (entry.id.startsWith('db15-jp-shingon-')) {
      const db15 = await fetchJsonOnce<{
        shingonCycleRecords?: Array<{
          id: string;
          cycleZh: string;
          titleZh: string;
          titleSanskritIast: string;
          cbetaId: string;
          jpReading: string;
          iast: string;
          siddham: string;
          classicalTranslitZh: string;
          editionNote: string;
        }>;
      }>('/data/tier4/db15_shingon_visiblemantra.json');
      const recId = entry.id.replace(/^db15-/, '');
      const rec = db15?.shingonCycleRecords?.find((x) => x.id === recId);
      if (rec) {
        return {
          title: `${rec.titleZh} (${rec.cbetaId})`,
          byline: `日本真言宗・台密悉昙传承 ｜ ${rec.cycleZh}`,
          sourceBadgeZh: `DB15 · 真言悉昙 (${rec.cbetaId})`,
          lang: 'multi',
          paragraphs: [
            { kind: 'head', text: `${rec.titleZh} · ${rec.titleSanskritIast}` },
            { kind: 'dharani', text: `【悉昙原字】${rec.siddham}` },
            { kind: 'dharani', text: `【梵文 IAST】${rec.iast}` },
            { kind: 'dharani', text: `【大正藏古汉音译 (${rec.cbetaId})】${rec.classicalTranslitZh}` },
            { kind: 'text', text: `【日本真言宗假名传诵】${rec.jpReading}` },
            { kind: 'text', text: `【文献校勘出处】${rec.editionNote}` },
          ],
        };
      }
    }
    if (entry.id.startsWith('db16-dm-ext-')) {
      const db16 = await fetchJsonOnce<{
        dharmaMitraRecords?: Array<{
          id: string;
          filename: string;
          titleIast: string;
          titleZh: string;
          cbetaId: string;
          extractedMantrasIast: string[];
        }>;
      }>('/data/tier4/db16_sanskrit_tantra_ext.json');
      const recId = entry.id.replace(/^db16-/, '');
      const rec = db16?.dharmaMitraRecords?.find((x) => x.id === recId);
      if (rec) {
        return {
          title: `${rec.titleZh} (${rec.titleIast})`,
          byline: `DharmaMitra Academic Sanskrit Corpus · ${rec.filename}`,
          sourceBadgeZh: 'DB16 · 学界校勘梵本',
          lang: 'sa-Latn',
          paragraphs: [
            {
              kind: 'head',
              text: `${rec.titleIast}（共提取 ${rec.extractedMantrasIast.length} 段学界校勘梵文真言/颂文）`,
            },
            ...rec.extractedMantrasIast.map((m, i) => ({
              kind: 'dharani' as const,
              text: `[${String(i + 1).padStart(2, '0')}] ${m}`,
            })),
          ],
        };
      }
    }
    return {
      title: entry.titleZh,
      byline: entry.translatorZh,
      sourceBadgeZh: ref.sourceBadgeZh,
      lang: 'multi',
      paragraphs: buildWitnessFallbackParagraphs(entry),
    };
  }

  if (
    ref.kind === 'tier5-json' ||
    ref.kind === 'ngmcp-catalog' ||
    ref.kind === 'titus-html' ||
    ref.kind === 'gandhari-xml' ||
    ref.kind === 'otdo-iiif' ||
    ref.kind === 'openpecha-text' ||
    ref.kind === 'suttacentral-json' ||
    ref.kind === 'turfan-dta' ||
    ref.kind === 'kokusho-iiif' ||
    ref.kind === 'ritk-koryo'
  ) {
    const langMap: Record<string, 'zh-Hant' | 'sa-Latn' | 'bo' | 'multi'> = {
      'otdo-iiif': 'bo',
      'openpecha-text': 'bo',
      'kokusho-iiif': 'zh-Hant',
      'ritk-koryo': 'zh-Hant',
      'ngmcp-catalog': 'sa-Latn',
      'titus-html': 'sa-Latn',
      'gandhari-xml': 'sa-Latn',
      'turfan-dta': 'sa-Latn',
      'suttacentral-json': 'multi',
      'tier5-json': 'multi',
    };
    const resolvedLang = ref.langHint || langMap[ref.kind] || 'multi';

    // DB24 Japan IIIF Manuscripts (`kokusho-iiif`): live IIIF v2/v3 folio gallery (Kokusho / Kyoto RMDA / Toyo Bunko DSR)
    if (ref.kind === 'kokusho-iiif') {
      const manifestUrl =
        ref.url && /manifest/i.test(ref.url)
          ? ref.url
          : entry.provenance.gretilRawUrl && /manifest/i.test(entry.provenance.gretilRawUrl)
            ? entry.provenance.gretilRawUrl
            : '';
      const folios = manifestUrl
        ? await loadIiifManifestFolios(manifestUrl, entry.provenance.cbetaOnlineUrl || ref.onlineUrl, 24)
        : [];
      return {
        title: entry.titleZh,
        byline: entry.translatorZh,
        sourceBadgeZh: ref.sourceBadgeZh || entry.provenance.databaseBadgeZh,
        lang: 'zh-Hant',
        folios: folios.length > 0 ? folios : undefined,
        paragraphs: buildWitnessFallbackParagraphs(entry),
      };
    }

    // DB23 Hōbōgirin TEI full trilingual bibliographic card (`db23-hbg-*`)
    if (entry.id.startsWith('db23-hbg-')) {
      const hbg = await fetchJsonOnce<{
        records?: Array<{
          id: string;
          taishoNo: string;
          cbetaId: string;
          titleZh: string;
          titleJaLatn?: string;
          titleZhLatn?: string;
          sanskritTitleClean?: string;
          sanskritTitleRaw?: string;
          sanskritStatus?: string;
          nanjoNo?: string;
          koryoNo?: string;
          manjiRef?: string;
          note?: string;
          translators?: Array<{ nameZh?: string; nameSa?: string; nameJa?: string; workPeriod?: string }>;
        }>;
      }>('/data/tier5/db23_hobogirin.json');
      const hbgId = entry.id.replace(/^db23-hbg-/, '');
      const rec = hbg?.records?.find((r) => r.id === hbgId || r.cbetaId === hbgId);
      if (rec) {
        const paragraphs: CbetaFullParagraph[] = [
          {
            kind: 'head',
            text: `《${rec.titleZh}》（法宝义林 Hōbōgirin · ${rec.cbetaId} / 大正藏 No.${rec.taishoNo}）`,
          },
          {
            kind: 'text',
            text: [
              rec.titleJaLatn ? `【日文读音】${rec.titleJaLatn}` : '',
              rec.titleZhLatn ? `【汉语拼音】${rec.titleZhLatn}` : '',
              rec.sanskritTitleClean || rec.sanskritTitleRaw
                ? `【还原/实存梵题】${rec.sanskritTitleClean || rec.sanskritTitleRaw}${rec.sanskritStatus ? ` (${rec.sanskritStatus})` : ''}`
                : '',
            ]
              .filter(Boolean)
              .join(' ｜ '),
          },
        ];
        if (rec.translators && rec.translators.length > 0) {
          paragraphs.push({ kind: 'head', text: '法宝义林考证译者与年代' });
          for (const tr of rec.translators) {
            paragraphs.push({
              kind: 'text',
              text: [
                tr.nameZh || '',
                tr.nameSa ? `梵名：${tr.nameSa}` : '',
                tr.nameJa ? `日读：${tr.nameJa}` : '',
                tr.workPeriod ? `年代：${tr.workPeriod}` : '',
              ]
                .filter(Boolean)
                .join(' ｜ '),
            });
          }
        }
        const xrefs = [
          rec.nanjoNo ? `南条目录 ${rec.nanjoNo}` : '',
          rec.koryoNo ? `高丽藏 ${rec.koryoNo}` : '',
          rec.manjiRef ? `卍续藏 ${rec.manjiRef}` : '',
        ].filter(Boolean);
        if (xrefs.length > 0) {
          paragraphs.push({ kind: 'text', text: `【诸藏目录对勘】${xrefs.join(' · ')}` });
        }
        if (rec.note) {
          paragraphs.push({ kind: 'head', text: 'Hōbōgirin TEI 完整著录原注' });
          paragraphs.push({ kind: 'text', text: rec.note });
        }
        return {
          title: entry.titleZh,
          byline: entry.translatorZh,
          sourceBadgeZh: `DB23 · 法宝义林 ${rec.cbetaId}`,
          lang: 'zh-Hant',
          paragraphs,
        };
      }
    }

    // DB23 SAT Omeka S (`db23-omeka-*`) with live IIIF manifest images
    if (entry.id.startsWith('db23-omeka-')) {
      const manifestUrl =
        entry.provenance.gretilRawUrl && /manifest/i.test(entry.provenance.gretilRawUrl)
          ? entry.provenance.gretilRawUrl
          : '';
      const folios = manifestUrl
        ? await loadIiifManifestFolios(manifestUrl, entry.provenance.cbetaOnlineUrl || ref.onlineUrl, 24)
        : [];
      return {
        title: entry.titleZh,
        byline: entry.translatorZh,
        sourceBadgeZh: ref.sourceBadgeZh || 'DB23 · SAT Omeka S',
        lang: 'zh-Hant',
        folios: folios.length > 0 ? folios : undefined,
        paragraphs: buildWitnessFallbackParagraphs(entry),
      };
    }

    // DB25 Koryŏ Tripitaka full Dongguk KABC woodblock record (`db25-*`)
    if (ref.kind === 'ritk-koryo' && entry.id.startsWith('db25-')) {
      const db25 = await fetchJsonOnce<{
        records?: Array<{
          id: string;
          kId: string;
          titleZh: string;
          titleKo?: string;
          sanskritTitle?: string;
          woodblockRange?: string;
          fascicleCount?: number;
          taishoIds?: string[];
          tohokuIds?: string[];
          nanjioIds?: string[];
          excerptZh?: string;
          mantras?: Array<{
            fascicle?: number;
            paranum?: string;
            classicalChinese?: string;
            hangulReading?: string;
          }>;
        }>;
      }>('/data/tier5/db25_koryo_tripitaka.json');
      const kId = entry.id.replace(/^db25-/, '');
      const rec = db25?.records?.find((r) => r.kId === kId || r.id === kId);
      if (rec) {
        const paragraphs: CbetaFullParagraph[] = [
          { kind: 'head', text: `《${rec.titleZh}》（高丽大藏经再雕本 ${rec.kId}${rec.titleKo ? ` · ${rec.titleKo}` : ''}）` },
          {
            kind: 'text',
            text: [
              rec.woodblockRange ? `【海印寺经板号】${rec.woodblockRange}` : '',
              rec.fascicleCount ? `【卷数】全 ${rec.fascicleCount} 卷` : '',
              rec.sanskritTitle ? `【Lancaster 梵题参考】${rec.sanskritTitle}` : '',
              rec.taishoIds?.length ? `【大正藏对勘】${rec.taishoIds.join(', ')}` : '',
              rec.tohokuIds?.length ? `【藏文德格版】${rec.tohokuIds.join(', ')}` : '',
            ]
              .filter(Boolean)
              .join(' ｜ '),
          },
        ];
        if (rec.excerptZh) {
          paragraphs.push({ kind: 'head', text: '海印寺再雕木刻经文摘录' });
          paragraphs.push({ kind: 'text', text: rec.excerptZh });
        }
        if (rec.mantras && rec.mantras.length > 0) {
          paragraphs.push({ kind: 'head', text: `高丽藏原载真言陀罗尼与谚文音读（共 ${rec.mantras.length} 段）` });
          rec.mantras.forEach((m, i) => {
            const body = [
              `[${String(i + 1).padStart(2, '0')}${m.fascicle ? ` · 卷${m.fascicle}` : ''}${m.paranum ? ` ${m.paranum}` : ''}] ${m.classicalChinese || ''}`,
              m.hangulReading ? `【韩国佛典谚文音读】${m.hangulReading}` : '',
            ]
              .filter(Boolean)
              .join('\n');
            paragraphs.push({ kind: 'dharani', text: body });
          });
        }
        return {
          title: entry.titleZh,
          byline: entry.translatorZh,
          sourceBadgeZh: `DB25 · 高丽大藏经 ${rec.kId}`,
          lang: 'zh-Hant',
          paragraphs,
        };
      }
    }

    // DB27 OTDO Dunhuang Old Tibetan complete diplomatic + Unicode passages + Gallica/IDP IIIF folios
    if (ref.kind === 'otdo-iiif' && entry.id.startsWith('db27-otdo-')) {
      const db27 = await fetchJsonOnce<{
        witnessRecords?: Array<{
          id: string;
          classification?: string;
          contentSummaryEn?: string;
          noteEn?: string;
          referencesEn?: string[];
          latinUrl?: string;
          tibetanUrl?: string;
          iiifFolios?: Array<{
            iiifImageServiceUrl: string;
            provider?: string;
            startLineId?: string;
            endLineId?: string;
          }>;
          extractedPassages?: Array<{
            lineRange?: string;
            diplomaticLatin?: string;
            tibetanUnicode?: string;
          }>;
        }>;
      }>('/data/tier5/db27_otdo_dunhuang.json');
      const otdoId = entry.id.replace(/^db27-otdo-/, '');
      const rec = db27?.witnessRecords?.find(
        (w) => w.id === otdoId || w.id.replace(/[^a-zA-Z0-9_-]+/g, '_') === otdoId
      );
      if (rec) {
        const folios: FolioPreviewItem[] = (rec.iiifFolios || []).slice(0, 24).map((f, i) => {
          const base = f.iiifImageServiceUrl.replace(/\/+$/, '');
          const isGallica = /gallica\.bnf\.fr/i.test(base);
          const suffix = isGallica ? '/full/680,/0/native.jpg' : '/full/680,/0/default.jpg';
          const fullSuffix = isGallica ? '/full/1600,/0/native.jpg' : '/full/1600,/0/default.jpg';
          return {
            label: `${rec.id} · 第 ${i + 1} 叶${f.startLineId ? ` (${f.startLineId}–${f.endLineId || ''})` : ''}`,
            imageUrl: `${base}${suffix}`,
            fullImageUrl: `${base}${fullSuffix}`,
            viewerUrl: rec.tibetanUrl || rec.latinUrl || `${base}/info.json`,
            captionZh: f.provider === 'gallica-bnf' ? '法国国家图书馆 BnF Gallica 敦煌写卷原拍' : '敦煌古藏文写卷 IIIF 原拍',
          };
        });
        const paragraphs: CbetaFullParagraph[] = [
          { kind: 'head', text: `敦煌古藏文写卷 ${rec.id} — ${rec.contentSummaryEn || entry.titleZh}` },
          {
            kind: 'text',
            text: `【OTDO 归类】${rec.classification || 'Old Tibetan Witness'}${rec.noteEn ? ` ｜ ${rec.noteEn}` : ''}`,
          },
        ];
        if (rec.extractedPassages && rec.extractedPassages.length > 0) {
          rec.extractedPassages.forEach((p, i) => {
            paragraphs.push({
              kind: 'head',
              text: `写卷原貌段落 ${i + 1}${p.lineRange ? ` (${p.lineRange})` : ''}${p.tibetanUnicode ? ' · 古藏文 Unicode 原貌' : ''}`,
            });
            if (p.tibetanUnicode) {
              paragraphs.push({ kind: 'dharani', text: p.tibetanUnicode });
            }
            if (p.diplomaticLatin) {
              paragraphs.push({ kind: 'text', text: `【OTDO 严密拉丁转写】\n${p.diplomaticLatin}` });
            }
          });
        }
        return {
          title: entry.titleZh,
          byline: entry.translatorZh,
          sourceBadgeZh: `DB27 · OTDO ${rec.id}`,
          lang: 'bo',
          folios: folios.length > 0 ? folios : undefined,
          paragraphs,
        };
      }
    }

    // DB18 NGMCP complete manuscript descriptive catalog card (`db18-ms-*`)
    if (ref.kind === 'ngmcp-catalog' && entry.id.startsWith('db18-ms-')) {
      const db18 = await fetchJsonOnce<{
        records?: Array<{
          id: string;
          reelNo?: string;
          title?: string;
          subject?: string;
          language?: string;
          script?: string;
          material?: string;
          folios?: string;
          state?: string;
          author?: string;
          dateOfCopying?: string;
          accessionNo?: string;
          placeOfDeposit?: string;
          beginningExcerpt?: string;
          endExcerpt?: string;
          colophonExcerpt?: string;
          extractedMantrasIast?: string[];
        }>;
      }>('/data/tier5/db18_ngmcp.json');
      const rec = db18?.records?.find((r) => r.id === entry.id);
      if (rec) {
        const paragraphs: CbetaFullParagraph[] = [
          { kind: 'head', text: `${rec.title || entry.titleSanskritIast || entry.titleZh}（NGMCP Reel ${rec.reelNo || entry.taishoNo}）` },
          {
            kind: 'text',
            text: [
              rec.subject ? `【学科部类】${rec.subject}` : '',
              rec.language ? `【语言】${rec.language}` : '',
              rec.script ? `【字体】${rec.script}` : '',
              rec.material ? `【材质】${rec.material}` : '',
              rec.folios ? `【叶数】${rec.folios}` : '',
              rec.dateOfCopying ? `【写本年代】${rec.dateOfCopying}` : '',
              rec.placeOfDeposit ? `【馆藏地】${rec.placeOfDeposit}${rec.accessionNo ? ` (${rec.accessionNo})` : ''}` : '',
            ]
              .filter(Boolean)
              .join(' ｜ '),
          },
        ];
        if (rec.beginningExcerpt) {
          paragraphs.push({ kind: 'head', text: '写本卷首录文（Beginning / Incipit）' });
          paragraphs.push({ kind: 'dharani', text: rec.beginningExcerpt });
        }
        if (rec.endExcerpt) {
          paragraphs.push({ kind: 'head', text: '写本卷尾录文（End / Explicit）' });
          paragraphs.push({ kind: 'text', text: rec.endExcerpt });
        }
        if (rec.colophonExcerpt) {
          paragraphs.push({ kind: 'head', text: '写本题记跋文（Colophon）' });
          paragraphs.push({ kind: 'text', text: rec.colophonExcerpt });
        }
        if (rec.extractedMantrasIast && rec.extractedMantrasIast.length > 0) {
          paragraphs.push({ kind: 'head', text: `写本实录梵文咒句（共 ${rec.extractedMantrasIast.length} 句）` });
          rec.extractedMantrasIast.forEach((m, i) => {
            paragraphs.push({ kind: 'dharani', text: `[${String(i + 1).padStart(2, '0')}] ${m}` });
          });
        }
        return {
          title: entry.titleZh,
          byline: entry.translatorZh,
          sourceBadgeZh: `DB18 · NGMCP ${rec.reelNo || ''}`.trim(),
          lang: 'sa-Latn',
          paragraphs,
        };
      }
    }

    // DB30 SuttaCentral Bilara Pali Paritta full JSON (`suttacentral-json`)
    if (ref.kind === 'suttacentral-json' && ref.url && /^https?:\/\//i.test(ref.url)) {
      try {
        const rawJson = await fetchTextWithProxyFallback(ref.url);
        const obj = JSON.parse(rawJson) as Record<string, string>;
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          const entries = Object.entries(obj).filter(
            ([, val]) => typeof val === 'string' && val.trim().length > 0
          );
          if (entries.length > 0) {
            const paragraphs: CbetaFullParagraph[] = entries.map(([segId, txt]) => {
              const clean = txt.trim();
              const isHead = /:0(?:\.\d+)?$/.test(segId);
              return {
                kind: isHead ? ('head' as const) : ('text' as const),
                text: clean,
              };
            });
            return {
              title: entry.titleSanskritIast || entry.titleZh,
              byline: entry.translatorZh,
              sourceBadgeZh: ref.sourceBadgeZh || 'DB30 · SuttaCentral 巴利护卫经全文',
              lang: 'sa-Latn',
              paragraphs,
            };
          }
        }
      } catch {
        // Fall through cleanly to untruncated local witness record
      }
    }

    if (
      ref.url &&
      /^https?:\/\//i.test(ref.url) &&
      (ref.kind === 'openpecha-text' || ref.kind === 'turfan-dta' || ref.kind === 'titus-html')
    ) {
      try {
        const workIdHint = extractWorkIdFromEntryId(entry.id);
        const isIiifManifestUrl = /iiifpres\.bdrc\.io|\/manifest(?:$|[?#])/i.test(ref.url);
        const textFetchUrl =
          ref.kind === 'openpecha-text' && workIdHint && isIiifManifestUrl
            ? resolveDergeCorpusTextUrl(workIdHint)
            : ref.kind === 'openpecha-text' && workIdHint && !/\.txt(?:$|[?#])/i.test(ref.url)
              ? resolveDergeCorpusTextUrl(workIdHint)
              : ref.url;

        const [rawText, folios] = await Promise.all([
          fetchTextWithProxyFallback(textFetchUrl).catch(() => ''),
          ref.kind === 'openpecha-text' && isIiifManifestUrl
            ? loadIiifManifestFolios(ref.url, entry.provenance.cbetaOnlineUrl || ref.onlineUrl, 24).catch(() => [])
            : Promise.resolve([] as FolioPreviewItem[]),
        ]);

        const trimmedRaw = rawText.trim();
        const isJsonPayload = trimmedRaw.startsWith('{') && trimmedRaw.includes('@context');
        if (trimmedRaw && !isJsonPayload) {
          const stripped = /<html|<body|<p\b/i.test(trimmedRaw) ? htmlToText(trimmedRaw) : trimmedRaw;
          if (resolvedLang === 'bo' || isTibetanDominantText(stripped)) {
            const cleanedTib = cleanEsukhiaTibetanSource(stripped, workIdHint);
            if (cleanedTib) {
              const clauses = segmentTibetanIntoClauses(cleanedTib, 11);
              const paragraphs = groupTibetanClausesIntoParagraphs(clauses, 4);
              if (paragraphs.length > 0) {
                return {
                  title: entry.titleSanskritIast || entry.titleZh,
                  byline: entry.translatorZh,
                  sourceBadgeZh: ref.sourceBadgeZh || entry.provenance.databaseBadgeZh,
                  lang: 'bo',
                  folios: folios.length > 0 ? folios : undefined,
                  paragraphs,
                };
              }
            }
          }
          const lines = stripped
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean);
          if (lines.length > 0) {
            return {
              title: entry.titleSanskritIast || entry.titleZh,
              byline: entry.translatorZh,
              sourceBadgeZh: ref.sourceBadgeZh || entry.provenance.databaseBadgeZh,
              lang: resolvedLang,
              folios: folios.length > 0 ? folios : undefined,
              paragraphs: lines.map((line) => ({
                kind: /[\u0F00-\u0FFF]/.test(line)
                  ? /ཨོཾ|ཨོྃ|སྭཱཧཱ|ཧཱུྃ|ཕཊ/.test(line)
                    ? ('dharani' as const)
                    : ('text' as const)
                  : classifySanskritLineKind(line),
                text: line,
              })),
            };
          }
        } else if (folios.length > 0) {
          return {
            title: entry.titleZh,
            byline: entry.translatorZh,
            sourceBadgeZh: ref.sourceBadgeZh || entry.provenance.databaseBadgeZh,
            lang: resolvedLang,
            folios,
            paragraphs: buildWitnessFallbackParagraphs(entry),
          };
        }
      } catch {
        // Fall through to structured local witness record
      }
    }

    const fallbackFolios = extractInlineImageFolios(entry);
    return {
      title: entry.titleZh,
      byline: entry.translatorZh,
      sourceBadgeZh: ref.sourceBadgeZh || entry.provenance.databaseBadgeZh,
      lang: resolvedLang,
      folios: fallbackFolios.length > 0 ? fallbackFolios : undefined,
      paragraphs: buildWitnessFallbackParagraphs(entry),
    };
  }

  if (ref.kind === 'dharma-muktabodha' || ref.kind === 'bkkbooks-yaml') {
    try {
      const rawTxt = await fetchTextWithProxyFallback(ref.url);
      const lines = rawTxt
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      return {
        title: entry.titleSanskritIast || entry.titleZh,
        byline: entry.translatorZh,
        sourceBadgeZh: ref.sourceBadgeZh || '原典全文',
        lang: ref.kind === 'bkkbooks-yaml' ? 'zh-Hant' : 'sa-Latn',
        paragraphs: lines.map((line) => ({
          kind:
            /^#|^title:|^chapter/i.test(line)
              ? ('head' as const)
              : ref.kind === 'bkkbooks-yaml'
                ? /\b(?:oṃ|svāhā|phaṭ|hūṃ|namo)\b/i.test(line)
                  ? ('dharani' as const)
                  : ('text' as const)
                : classifySanskritLineKind(line),
          text: line,
        })),
      };
    } catch {
      return {
        title: entry.titleZh,
        byline: entry.translatorZh,
        sourceBadgeZh: ref.sourceBadgeZh,
        lang: ref.kind === 'bkkbooks-yaml' ? 'zh-Hant' : 'sa-Latn',
        paragraphs: buildWitnessFallbackParagraphs(entry),
      };
    }
  }

  // Standard GRETIL HTML/TXT witness (cleanly strips copyright/encoding/TEI headers while keeping full Sanskrit body)
  try {
    const fileBase = (entry.provenance.gretilFile || ref.url.split('/').pop() || '').toLowerCase();
    let html = '';
    if (fileBase && LOCAL_BASELINE_GRETIL_FILES.has(fileBase)) {
      try {
        const localResp = await fetchWithTimeout(`/data/baseline/gretil/${fileBase}`, 8_000);
        if (localResp.ok) {
          const localTxt = await localResp.text();
          if (localTxt && localTxt.length >= 80 && !isSpaIndexHtmlFallback(localTxt)) {
            html = localTxt;
          }
        }
      } catch {
        // Fall through to remote mirror / proxy
      }
    }
    if (!html) {
      html = await fetchTextWithProxyFallback(ref.url);
    }
    const parsed = parseGretilHtmlDocument(html);
    const title = parsed.title || ref.id;
    const byline =
      parsed.headerLines.slice(0, 3).join(' · ') ||
      'Göttingen Register of Electronic Texts in Indian Languages (GRETIL)';
    const sourceLines = parsed.bodyLines.length > 0 ? parsed.bodyLines : parsed.clauses;
    const paragraphs: CbetaFullParagraph[] = sourceLines
      .map((t) => t.trim())
      .filter(Boolean)
      .map((t) => ({
        kind: classifySanskritLineKind(t),
        text: t,
      }));
    return {
      title,
      byline,
      sourceBadgeZh: ref.sourceBadgeZh || 'GRETIL 梵文原典',
      lang: 'sa-Latn',
      paragraphs: paragraphs.length > 0 ? paragraphs : buildWitnessFallbackParagraphs(entry),
    };
  } catch {
    return {
      title: entry.titleSanskritIast || entry.titleZh,
      byline: entry.translatorZh,
      sourceBadgeZh: ref.sourceBadgeZh || '库藏原文录文',
      lang: 'sa-Latn',
      paragraphs: buildWitnessFallbackParagraphs(entry),
    };
  }
}

export function loadUniversalOriginalSource(
  ref: EntrySourceRef,
  entry: DharaniEntry
): Promise<UniversalLoadedSource> {
  const cacheKey = `${ref.kind}|${ref.id}|${ref.url}|${entry.id}`;
  let p = sourceMemCache.get(cacheKey);
  if (p) {
    // Refresh LRU recency
    sourceMemCache.delete(cacheKey);
    sourceMemCache.set(cacheKey, p);
    return p;
  }
  p = loadSpecificSource(ref, entry);
  p.catch(() => {
    if (sourceMemCache.get(cacheKey) === p) {
      sourceMemCache.delete(cacheKey);
    }
  });
  sourceMemCache.set(cacheKey, p);
  while (sourceMemCache.size > MAX_SOURCE_MEM_CACHE_ENTRIES) {
    const oldestKey = sourceMemCache.keys().next().value;
    if (typeof oldestKey === 'string') {
      sourceMemCache.delete(oldestKey);
    } else {
      break;
    }
  }
  return p;
}
