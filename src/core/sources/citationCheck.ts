/**
 * src/core/sources/citationCheck.ts
 *
 * Canonical scripture identifier parsing and official source URL builders
 * shared across CBETA TEI-P5 XML, CBETA Online, and GRETIL mirror resolvers.
 */
import type { DharaniEntry } from '../../types/kosaTypes';

export const CANON_ID_RE =
  /(?<![A-Za-z0-9])([A-Z]{1,3})(\d{2,3})n([A-Za-z]?\d{3,4}[A-Za-z]?)(?![A-Za-z0-9])/g;

export function parseCanonIds(...texts: Array<string | undefined>): string[] {
  const out: string[] = [];
  for (const t of texts) {
    for (const m of (t || '').matchAll(CANON_ID_RE)) if (!out.includes(m[0])) out.push(m[0]);
  }
  return out;
}

export function cbetaXmlUrl(id: string): string {
  const m = id.match(/^([A-Z]{1,3})(\d{2,3})n/);
  if (!m) return '';
  return `https://raw.githubusercontent.com/cbeta-org/xml-p5/master/${m[1]}/${m[1]}${m[2]}/${id}.xml`;
}

export function cbetaOnlineUrl(id: string): string {
  return `https://cbetaonline.dila.edu.tw/zh/${id}`;
}

/** Canon numbers cited by an entry, in citation order. */
export function citedCanonIds(entry: DharaniEntry): string[] {
  const p = entry.provenance || ({} as DharaniEntry['provenance']);
  return parseCanonIds(
    p.cbetaId,
    entry.taishoNo,
    entry.sutraSourceZh,
    p.editionCitation,
    p.cbetaRawXmlUrl,
    p.cbetaOnlineUrl,
    p.databaseBadgeZh
  );
}

/** File name of the Sanskrit witness an entry cites (GRETIL), if any. */
export function citedSanskritFile(entry: DharaniEntry): string | undefined {
  const u = entry.provenance?.gretilRawUrl;
  return u ? u.split('/').pop() || u : undefined;
}

/**
 * GRETIL page URL → CORS-readable GitHub mirror URL.
 * Only legacy `/gretil/1_sanskr/...` files exist in `INDOLOGY/GRETIL-mirror`; newer TEI plaintext
 * transformations under `/gretil/corpustei/...` live directly on `gretil.sub.uni-goettingen.de`
 * and are served via `/source-proxy/`.
 */
export function gretilMirrorUrl(u: string): string {
  if (/\/corpustei\//i.test(u)) {
    return u.replace(/^http:\/\//i, 'https://');
  }
  return u.replace(
    /^https?:\/\/gretil\.sub\.uni-goettingen\.de\//,
    'https://raw.githubusercontent.com/INDOLOGY/GRETIL-mirror/master/gretil.sub.uni-goettingen.de/'
  );
}
