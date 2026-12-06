/**
 * src/core/sources/htmlText.ts — plain text of an HTML source file (GRETIL etc.), DOM-free.
 */
const NAMED_HTML_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  mdash: '—',
  ndash: '–',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  hellip: '…',
  copy: '©',
  reg: '®',
  trade: '™',
  middot: '·',
  bull: '•',
};

function safeFromCodePoint(cp: number, fallback: string): string {
  if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
    return fallback;
  }
  return String.fromCodePoint(cp);
}

export function htmlToText(html: string): string {
  return ((html.match(/<body[^>]*>([\s\S]*)<\/body>/i) || ['', html])[1] || html)
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h\d|li|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&([a-z]+);/gi, (m: string, name: string) => {
      const hit = NAMED_HTML_ENTITIES[name.toLowerCase()];
      return hit !== undefined ? hit : m;
    })
    .replace(/&#(\d+);/g, (m: string, d: string) => safeFromCodePoint(parseInt(d, 10), m))
    .replace(/&#x([0-9a-f]+);/gi, (m: string, h: string) => safeFromCodePoint(parseInt(h, 16), m))
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}
