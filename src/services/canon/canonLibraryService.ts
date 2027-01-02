import type { CanonCatalogItem, CanonTextFile } from '../../core/canon/canonLibraryTypes';
import type { DharaniEntry, DharaniVerse } from '../../types/kosaTypes';
import { fetchAndParseCbetaXmlLive } from '../cbeta/cbetaLiveService';
import {
  buildWordGlossesFromIast,
  generateVerseChinesePhonetics,
} from '../../core/sanskrit/phoneticMapper';
import { translateSanskritVerse } from '../../core/sanskrit/sanskritLexicon';
import {
  CANON_CDN_BASE,
  CANON_CHINA_MIRROR_BASE,
  CBETA_COLLECTION_ZH,
  deleteLoadedCanonTextForSearch,
  fetchCanonGz,
  filterCatalog,
  getLoadedCanonCatalogSnapshot,
  loadCanonCatalog,
  registerLoadedCanonTextForSearch,
  searchCanonFullText,
  type CanonFullTextHit,
  type FilterCatalogOptions,
  type SearchCanonFullTextOptions,
} from './canonCatalogSearchService';
import { normalizeCbetaRareHanText } from '../../core/chinese/cbetaRareHanNormalizer';
import { normalizeCbetaLacunaAndCjkSpacing } from '../../core/chinese/cbetaOriginalDisplay';

export {
  CANON_CDN_BASE,
  CANON_CHINA_MIRROR_BASE,
  CBETA_COLLECTION_ZH,
  filterCatalog,
  getLoadedCanonCatalogSnapshot,
  loadCanonCatalog,
  searchCanonFullText,
  type CanonFullTextHit,
  type FilterCatalogOptions,
  type SearchCanonFullTextOptions,
};

const MAX_TEXT_CACHE_ENTRIES = 32;
const textCache = new Map<string, Promise<CanonTextFile>>();

function setBoundedCanonTextCache(id: string, p: Promise<CanonTextFile>): void {
  if (textCache.has(id)) {
    textCache.delete(id);
  }
  textCache.set(id, p);
  while (textCache.size > MAX_TEXT_CACHE_ENTRIES) {
    const oldest = textCache.keys().next().value;
    if (typeof oldest === 'string') {
      textCache.delete(oldest);
      deleteLoadedCanonTextForSearch(oldest);
    } else {
      break;
    }
  }
}

function normalizeCanonTextFile(doc: CanonTextFile): CanonTextFile {
  const normTitle = normalizeCbetaRareHanText(doc.title);
  const normByline = normalizeCbetaRareHanText(doc.byline);
  let parasChanged = false;
  const normParagraphs = doc.paragraphs.map((pair): [string, string] => {
    const [kind, text] = pair;
    if (typeof text !== 'string') return pair;
    const spacingNorm = normalizeCbetaLacunaAndCjkSpacing(text, { isDharani: kind === 'd' });
    const next = kind === 'd' ? spacingNorm : normalizeCbetaRareHanText(spacingNorm);
    if (next !== text) {
      parasChanged = true;
      return [kind, next];
    }
    return pair;
  });
  if (normTitle === doc.title && normByline === doc.byline && !parasChanged) {
    return doc;
  }
  return {
    ...doc,
    title: normTitle,
    byline: normByline,
    paragraphs: parasChanged ? normParagraphs : doc.paragraphs,
  };
}

export function loadCanonText(
  item: Pick<CanonCatalogItem, 'id' | 'collection'>
): Promise<CanonTextFile> {
  let p = textCache.get(item.id);
  if (p) {
    // Refresh LRU recency
    textCache.delete(item.id);
    textCache.set(item.id, p);
  }
  if (!p) {
    const col = item.collection || (item.id.match(/^[A-Z]+/) || ['T'])[0];
    p = fetchCanonGz<CanonTextFile>(`cbeta/${col}/${item.id}.json.gz`)
      .catch(async () => {
        const vol = (item.id.match(/^([A-Z]{1,3}\d{2,3})n/) || ['', ''])[1];
        const rawUrl = `https://raw.githubusercontent.com/cbeta-org/xml-p5/master/${col}/${vol}/${item.id}.xml`;
        const live = await fetchAndParseCbetaXmlLive(item.id, vol, rawUrl);
        const KIND = { head: 'h', text: 't', dharani: 'd' } as const;
        return {
          id: item.id,
          collection: col,
          vol,
          title: live.titleZh,
          byline: live.translator,
          url: rawUrl,
          paragraphs: live.fullParagraphs.map((fp) => [KIND[fp.kind], fp.text] as [string, string]),
          dharani: live.dharaniBlocks.map((b) => ({
            title: b.blockTitleZh,
            text: b.text,
            ...(b.siddhamText ? { siddham: b.siddhamText } : {}),
            ...(b.iastText ? { iast: b.iastText } : {}),
          })),
        } satisfies CanonTextFile;
      })
      .then((rawDoc) => {
        const t = normalizeCanonTextFile(rawDoc);
        registerLoadedCanonTextForSearch(item.id, t);
        return t;
      });
    p.catch(() => textCache.delete(item.id));
    setBoundedCanonTextCache(item.id, p);
  }
  return p;
}


function splitCanonDharaniClauses(rawText: string): string[] {
  const cleaned = rawText.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  const parts = cleaned
    .split(/[。！？；;｜|]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
  if (parts.length > 0) return parts;
  return [cleaned];
}

export function buildReaderEntryFromCanonItem(
  item: CanonCatalogItem,
  canonText?: CanonTextFile | null,
  _existingEntries: DharaniEntry[] = []
): DharaniEntry {
  const colNameZh = CBETA_COLLECTION_ZH[item.collection] || item.collection;
  const vol = item.vol || (item.id.match(/^([A-Z]{1,3}\d{2,3})n/) || ['', item.collection])[1];
  const xmlUrl = `https://raw.githubusercontent.com/cbeta-org/xml-p5/master/${item.collection}/${vol}/${item.id}.xml`;
  const onlineUrl = `https://cbetaonline.dila.edu.tw/zh/${item.id}`;

  // Strictly preserve ONLY what exists in THIS CBETA XML file itself.
  // Never graft Sanskrit verses from external databases (GRETIL / curated) onto a Chinese sutra;
  // related Sanskrit dhāraṇīs are linked via Obsidian-style [[wiki-links]] in the reader instead!
  const verses: DharaniVerse[] = [];

  if (canonText && canonText.dharani.length > 0) {
    let globalIdx = 1;
    for (let bIdx = 0; bIdx < canonText.dharani.length; bIdx++) {
      const blk = canonText.dharani[bIdx];
      const clauses = splitCanonDharaniClauses(blk.text);
      const hasOrigIast = Boolean(blk.iast && blk.iast.trim());
      const hasOrigSiddham = Boolean(
        blk.siddham && /[\u{11580}-\u{115FF}]/u.test(blk.siddham)
      );
      const rawIastClauses = hasOrigIast
        ? blk.iast!.split(/\s*\|\|?\s*/).map((s) => s.trim()).filter(Boolean)
        : [];

      clauses.forEach((clauseZh, cIdx) => {
        const clauseHasDbIast =
          hasOrigIast && (rawIastClauses.length === clauses.length || clauses.length === 1);
        const matchedIast = clauseHasDbIast
          ? rawIastClauses.length === clauses.length
            ? rawIastClauses[cIdx]
            : blk.iast!.trim()
          : '';

        const phon = clauseHasDbIast ? generateVerseChinesePhonetics(matchedIast) : null;
        const sem = clauseHasDbIast ? translateSanskritVerse(matchedIast) : null;
        const vNo = globalIdx++;

        verses.push({
          id: `canon-${item.id}-b${bIdx + 1}-v${cIdx + 1}`,
          index: vNo,
          iast: matchedIast,
          ...(hasOrigSiddham && clauses.length === 1 ? { siddhamOriginal: blk.siddham!.trim() } : {}),
          classicalTranslitZh: clauseZh || phon?.classicalTranslitZh || '',
          modernPhoneticZh: phon ? phon.modernPhoneticZh : '',
          meaningZh: sem ? sem.meaningZh : '',
          meaningEn: sem ? sem.meaningEn : '',
          tangNoteZh: blk.title
            ? `${blk.title}（第 ${cIdx + 1}/${clauses.length} 句）`
            : `本经第 ${bIdx + 1} 段古汉咒语 · 第 ${cIdx + 1}/${clauses.length} 句`,
          hanClauseKind: 'dharani',
          words: clauseHasDbIast ? buildWordGlossesFromIast(matchedIast) : [],
          fieldSources: {
            siddham: hasOrigSiddham && clauses.length === 1 ? 'db-original' : 'derived-reference',
            devanagari: 'derived-reference',
            iast: clauseHasDbIast ? 'db-original' : 'derived-reference',
            modernPhoneticZh: 'derived-reference',
            classicalTranslitZh: 'db-original',
            ipa: 'derived-reference',
            prosody: 'derived-reference',
            meaningZh: 'derived-reference',
            meaningEn: 'derived-reference',
            words: 'derived-reference',
          },
        });
      });
    }
  }

  const hasDharani = verses.length > 0 || item.dharani > 0;

  return {
    id: `canon-scripture-${item.id}`,
    titleZh: `《${item.title}》`,
    titleSanskritIast: `${item.id} · ${colNameZh} (${vol})`,
    titleEnglish: `CBETA Canon ${item.id} (${colNameZh})`,
    categoryId: 'prajna-sutra-hrdaya',
    taishoNo: `${item.id} (${vol})`,
    translatorZh: item.byline || colNameZh,
    sutraSourceZh: `《${colNameZh}》${vol} 册《${item.title}》(${item.id})`,
    deityZh: hasDharani ? `${colNameZh}含咒经文原典` : `${colNameZh}经论原典`,
    bijaIast: undefined,
    meritsAndSummaryZh: hasDharani
      ? `收录自 CBETA《${colNameZh}》（经号 ${item.id}，${item.byline || '古译'}，全经共 ${item.chars.toLocaleString()} 字）。本经为古汉文原典（含 ${canonText?.dharani.length || item.dharani} 段古汉咒语），严格保持原典原貌；若他库收录对应梵文陀罗尼，将在咒语处自动提供双向链接跳转。`
      : `收录自 CBETA《${colNameZh}》（经号 ${item.id}，${item.byline || '古译'}，全经共 ${item.chars.toLocaleString()} 字）。本经为纯经论原典，直接呈现完整原典经文。`,
    recitationTipsZh: '',
    provenance: {
      sourceType: 'CBETA-XML-P5',
      databaseBadgeZh: `CBETA 藏经 · ${colNameZh} ${item.id}`,
      cbetaId: item.id,
      cbetaRawXmlUrl: xmlUrl,
      cbetaOnlineUrl: onlineUrl,
      editionCitation: `CBETA ${colNameZh} Vol. ${vol}, No. ${item.id}: ${item.title} (${item.byline || ''})`,
      manuscriptNotesZh: `CBETA XML-P5 藏经全文库原典直读（全文 ${item.chars.toLocaleString()} 字${hasDharani ? `，含古汉咒语 ${item.dharani} 段` : '，无陀罗尼纯经文'}）。`,
    },
    verses,
  };
}
