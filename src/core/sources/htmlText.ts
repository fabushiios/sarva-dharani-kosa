/**
 * src/core/sources/htmlText.ts — plain text of an HTML source file (GRETIL etc.), DOM-free.
 */
function safeFromCodePoint(cp: number, fallback: string): string {
  if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff) return fallback;
  return String.fromCodePoint(cp);
}

export function htmlToText(html: string): string {
  return ((html.match(/<body[^>]*>([\s\S]*)<\/body>/i) || ['', html])[1] || html)
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h\d|li|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (m: string, d: string) => safeFromCodePoint(parseInt(d, 10), m))
    .replace(/&#x([0-9a-f]+);/gi, (m: string, h: string) => safeFromCodePoint(parseInt(h, 16), m))
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}
