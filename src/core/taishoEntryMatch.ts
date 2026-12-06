import type { DharaniEntry } from '../types/kosaTypes';

const TAISHO_ID_RE = /T\d{2}n\d{4}[A-Za-z]?/g;

/**
 * An entry may stand in for a Taishō scripture's own page only when that scripture is
 * the entry's SOLE Taishō reference. Entries citing several scriptures are concordance
 * entries (same dhāraṇī across translations); showing one of them as "the" content of
 * a single scripture would misrepresent that scripture, so the scripture's own
 * CBETA-parsed blocks must be shown instead.
 */
export function isSoleScriptureEntry(
  e: Pick<DharaniEntry, 'taishoNo' | 'provenance'> & Partial<Pick<DharaniEntry, 'verses'>>,
  scriptureId: string
): boolean {
  // Reject bibliography/iconography pointer records (verses: []) so they never hijack
  // a Taishō Mikkyō scripture's dhāraṇī display (e.g. DB23 Hōbōgirin pointer records).
  if (Array.isArray(e.verses) && e.verses.length === 0) {
    return false;
  }
  const ids = new Set<string>(
    (e.taishoNo?.match(TAISHO_ID_RE) || []).map((id) => id.toLowerCase())
  );
  if (e.provenance?.cbetaId && /^T\d{2}n\d{4}[A-Za-z]?$/.test(e.provenance.cbetaId)) {
    ids.add(e.provenance.cbetaId.toLowerCase());
  }
  return ids.size === 1 && ids.has(scriptureId.toLowerCase());
}
