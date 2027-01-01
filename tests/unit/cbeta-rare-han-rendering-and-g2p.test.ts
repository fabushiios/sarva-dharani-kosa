import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  lookupCbetaRareHanNorm,
  normalizeCbetaRareHanText,
} from '../../src/core/chinese/cbetaRareHanNormalizer';
import {
  analyzeBuddhistChineseG2p,
  ensureUnihanPinyinLoaded,
} from '../../src/core/chinese/buddhistG2p';
import {
  getMandarinPinyinsForChar,
  buildChantingLineTarget,
} from '../../src/core/chanting/chantingAlignmentEngine';
import { buildSemanticTheaterVerseSegments } from '../../src/core/theater/theaterInterlinear';
import { resolveTheaterVerseDisplay } from '../../src/core/theater/theaterFeed';
import { parseCbetaXml } from '../../src/services/cbeta/cbetaLiveService';

const ROOT = process.cwd();

/**
 * Minimal pure-Node WOFF2 cmap extractor (reads Format 4 + Format 12 subtables from
 * Brotli-compressed WOFF2 payload) to guarantee our bundled `SarvaRareHan-*-v2.woff2`
 * fonts physically contain every critical CBETA rare glyph.
 */
function extractWoff2Codepoints(filePath: string): Set<number> {
  const buf = fs.readFileSync(filePath);
  expect(buf.subarray(0, 4).toString('ascii'), `${path.basename(filePath)} must be valid WOFF2`).toBe(
    'wOF2'
  );
  const numTables = buf.readUInt16BE(12);
  const totalCompressedSize = buf.readUInt32BE(20);
  const knownTags = [
    'cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm',
    'glyf', 'loca', 'prep', 'CFF ', 'VORG', 'EBDT', 'EBLC', 'gasp', 'hdmx', 'kern',
    'LTSH', 'PCLT', 'VDMX', 'vhea', 'vmtx', 'BASE', 'GDEF', 'GPOS', 'GSUB', 'EBSC',
    'JSTF', 'MATH', 'CBDT', 'CBLC', 'COLR', 'CPAL', 'SVG ', 'sbix', 'acnt', 'avar',
    'bdat', 'bloc', 'bsln', 'cvar', 'fdsc', 'feat', 'fmtx', 'fvar', 'gvar', 'hsty',
    'just', 'lcar', 'mort', 'morx', 'opbd', 'prop', 'trak', 'Zapf', 'Silf', 'Glat',
    'Gloc', 'Feat', 'Sill',
  ];

  const readBase128 = (off: number): [number, number] => {
    let accum = 0;
    for (let i = 0; i < 5; i++) {
      const d = buf[off++];
      accum = (accum << 7) | (d & 0x7f);
      if ((d & 0x80) === 0) return [accum, off];
    }
    throw new Error('Malformed WOFF2 UIntBase128');
  };

  let off = 48;
  let streamOff = 0;
  const tables: Array<{ tag: string; origLen: number; xformLen: number; streamOff: number }> = [];
  for (let i = 0; i < numTables; i++) {
    const flags = buf[off++];
    const tagIdx = flags & 0x3f;
    const xformVer = (flags >> 6) & 3;
    let tag: string;
    if (tagIdx === 63) {
      tag = buf.toString('ascii', off, off + 4);
      off += 4;
    } else {
      tag = knownTags[tagIdx];
    }
    let origLen: number;
    [origLen, off] = readBase128(off);
    let xformLen = origLen;
    const hasXformLen =
      ((tag === 'glyf' || tag === 'loca') && xformVer === 0) ||
      (tag !== 'glyf' && tag !== 'loca' && xformVer !== 0);
    if (hasXformLen) {
      [xformLen, off] = readBase128(off);
    }
    tables.push({ tag, origLen, xformLen, streamOff });
    streamOff += xformLen;
  }

  const decomp = zlib.brotliDecompressSync(buf.subarray(off, off + totalCompressedSize));
  const cmapEntry = tables.find((t) => t.tag === 'cmap');
  expect(cmapEntry).toBeDefined();
  const cmap = decomp.subarray(cmapEntry!.streamOff, cmapEntry!.streamOff + cmapEntry!.origLen);
  const numSub = cmap.readUInt16BE(2);
  const cps = new Set<number>();
  for (let i = 0; i < numSub; i++) {
    const subOff = cmap.readUInt32BE(4 + i * 8 + 4);
    const fmt = cmap.readUInt16BE(subOff);
    if (fmt === 12) {
      const nGroups = cmap.readUInt32BE(subOff + 12);
      for (let g = 0; g < nGroups; g++) {
        const start = cmap.readUInt32BE(subOff + 16 + g * 12);
        const end = cmap.readUInt32BE(subOff + 16 + g * 12 + 4);
        for (let cp = start; cp <= end; cp++) cps.add(cp);
      }
    } else if (fmt === 4) {
      const segCount = cmap.readUInt16BE(subOff + 6) / 2;
      for (let s = 0; s < segCount; s++) {
        const end = cmap.readUInt16BE(subOff + 14 + s * 2);
        const start = cmap.readUInt16BE(subOff + 16 + segCount * 2 + s * 2);
        if (start === 0xffff) break;
        for (let cp = start; cp <= end; cp++) cps.add(cp);
      }
    }
  }
  return cps;
}

describe('CBETA rare Han normalization, G2P/chanting coverage, and zero-tofu webfonts', () => {
  it('normalizes CBETA Ext-A/Ext-B woodblock variants (e.g. T10n0279 𪗇 -> 臍) to standard BMP characters while preserving common BMP and esoteric dhāraṇī glyphs', () => {
    expect(normalizeCbetaRareHanText('大精進金剛𪗇菩薩摩訶薩、')).toBe('大精進金剛臍菩薩摩訶薩、');
    expect(normalizeCbetaRareHanText('輪𪗇天王、受生善根𢔌無癡惑、雙臂𦟛長、𦓷除愛草、凡所𤻲治、刀山高𡺲、䟽勒國')).toBe(
      '輪臍天王、受生善根俾無癡惑、雙臂傭長、耘除愛草、凡所療治、刀山高峻、疏勒國'
    );
    expect(lookupCbetaRareHanNorm('𪗇')).toBe('臍');
    expect(lookupCbetaRareHanNorm('䟽')).toBe('疏');

    // Unmapped rare CJK chars (no official CBETA norm) and esoteric dhāraṇī glyphs remain untouched
    expect(normalizeCbetaRareHanText('彼關𨷲世界中')).toBe('彼關𨷲世界中');
    expect(normalizeCbetaRareHanText('怛你也他 𠼝𡀔𤚥')).toBe('怛你也他 𠼝𡀔𤚥');
    expect(lookupCbetaRareHanNorm('你')).toBeUndefined();

    // Common BMP characters never altered and hit O(1) identity fast-path
    const bmpLine = '香焰光幢菩薩摩訶薩、頮面清淨';
    expect(normalizeCbetaRareHanText(bmpLine)).toBe(bmpLine);
  });

  it('normalizes prose & headings inside parseCbetaXml while keeping dhāraṇī transliteration glyphs authentic', () => {
    const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
<TEI xmlns="http://www.tei-c.org/ns/1.0" xmlns:cb="http://www.cbeta.org/ns/1.0">
  <teiHeader>
    <fileDesc>
      <titleStmt><title level="m" xml:lang="zh-Hant">大方廣佛華嚴經</title></titleStmt>
    </fileDesc>
    <encodingDesc>
      <charDecl>
        <char xml:id="CB00620">
          <charProp><localName>normalized form</localName><value>臍</value></charProp>
          <mapping type="unicode">U+2A5C7</mapping>
        </char>
        <char xml:id="CB08859">
          <charProp><localName>normalized form</localName><value>你</value></charProp>
          <mapping type="unicode">U+2F804</mapping>
        </char>
      </charDecl>
    </encodingDesc>
  </teiHeader>
  <text><body>
    <p>大精進金剛<g ref="#CB00620">𪗇</g>菩薩摩訶薩、彼關𨷲世界中。</p>
    <p cb:type="dharani">怛<g ref="#CB08859">你</g>也他娑嚩賀</p>
  </body></text>
</TEI>`;

    const parsed = parseCbetaXml('T10n0279', 'T10', sampleXml, 'https://example.invalid/T10n0279.xml');
    const prose = parsed.fullParagraphs.find((p) => p.kind === 'text');
    const dharani = parsed.fullParagraphs.find((p) => p.kind === 'dharani');
    expect(prose?.text).toBe('大精進金剛臍菩薩摩訶薩、彼關𨷲世界中。');
    expect(dharani?.text).toContain('怛你也他');
  });

  it('produces toned pinyin, phonemes, safe homophones, and chanting targets for both normalized and raw CBETA rare characters', async () => {
    await ensureUnihanPinyinLoaded();

    // Normalized line (default runtime path for T10n0279 line 185)
    const g2pNorm = analyzeBuddhistChineseG2p('大精進金剛臍菩薩摩訶薩、');
    const qiTok = g2pNorm.tokens.find((t) => t.char === '臍');
    expect(qiTok?.isHan).toBe(true);
    expect(qiTok?.pinyinNumbered).toBe('qi2');
    expect(qiTok?.pinyinMarked).toBe('qí');
    expect(qiTok?.kokoroPhonemes.length).toBeGreaterThan(0);

    // Raw un-normalized rare variants + Tang Esoteric [口*X] glyphs STILL resolve exact pinyin + safe BMP homophones!
    const rawLine = '大精進金剛𪗇菩薩、關𨷲、𢔌、𦓷、𤻲、𡺲、䟽、𠼐、𭌆、𡆗、𭊃';
    const g2pRaw = analyzeBuddhistChineseG2p(rawLine);
    const expected: Record<string, string> = {
      '𪗇': 'qi2',
      '𨷲': 'yue4',
      '𢔌': 'bi3',
      '𦓷': 'yun2',
      '𤻲': 'liao2',
      '𡺲': 'jun4',
      '䟽': 'shu1',
      '𠼐': 'li2',
      '𭌆': 'he1',
      '𡆗': 'luo2',
      '𭊃': 'fan4',
    };
    for (const [ch, py] of Object.entries(expected)) {
      const tok = g2pRaw.tokens.find((t) => t.char === ch);
      expect(tok, `token missing for ${ch}`).toBeDefined();
      expect(tok!.isHan).toBe(true);
      expect(tok!.pinyinNumbered, `wrong pinyin for ${ch}`).toBe(py);
      expect(tok!.pinyinMarked.length, `empty marked pinyin for ${ch}`).toBeGreaterThan(0);
      expect(tok!.kokoroPhonemes.length, `empty kokoro phonemes for ${ch}`).toBeGreaterThan(0);
      expect(getMandarinPinyinsForChar(ch).length, `empty chanting pinyin for ${ch}`).toBeGreaterThan(0);
    }
    expect(g2pRaw.homophoneSafeText).toContain('臍');
    expect(g2pRaw.homophoneSafeText).not.toContain('𪗇');
    expect(g2pRaw.homophoneSafeText).not.toContain('𨷲');

    // Chanting alignment targets for T10n0279 line 185 (both normalized and raw) have zero empty-pinyin units
    const layerFlags = {
      showSiddham: false,
      showPhonetic: false,
      showIast: false,
      showClassical: true,
      showDevanagari: false,
      showMeaning: false,
    };
    for (const lineText of ['大精進金剛臍菩薩摩訶薩、', '大精進金剛𪗇菩薩摩訶薩、', '彼關𨷲世界中']) {
      const verse = {
        id: 'v1',
        index: 1,
        iast: '',
        classicalTranslitZh: lineText,
      };
      const segs = buildSemanticTheaterVerseSegments({
        verse,
        verseIdx: 0,
        display: resolveTheaterVerseDisplay(verse),
        layers: layerFlags,
      });
      expect(segs.length).toBeGreaterThan(0);
      const target = buildChantingLineTarget(segs[0]);
      expect(target.units.length).toBeGreaterThan(0);
      for (const u of target.units) {
        expect(
          u.corePinyins.length,
          `chanting unit ${u.classicalChars.join('')} in "${lineText}" must have pinyin`
        ).toBeGreaterThan(0);
      }
    }
  });

  it('ships valid, versioned WOFF2 Sarva Rare Han chunks covering all T10n0279 and esoteric CBETA rare glyphs', () => {
    const indexCss = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');
    const urls = Array.from(
      indexCss.matchAll(/url\('(\/fonts\/SarvaRareHan-[^']+-v2\.woff2)'\)/g),
      (m) => m[1]
    );
    expect(urls.length).toBe(8);

    const allCovered = new Set<number>();
    for (const rel of urls) {
      const fullPath = path.join(ROOT, 'public', rel.replace(/^\//, ''));
      expect(fs.existsSync(fullPath), `missing font asset ${rel}`).toBe(true);
      const sizeBytes = fs.statSync(fullPath).size;
      expect(sizeBytes, `${rel} should stay lightweight (<2.5 MiB)`).toBeLessThan(2.5 * 1024 * 1024);
      for (const cp of extractWoff2Codepoints(fullPath)) {
        allCovered.add(cp);
      }
    }

    // Must cover every single T10n0279 rare glyph + classic CBETA esoteric dhāraṇī glyphs
    const requiredRareGlyphs = [
      '𪗇', '𨷲', '𢔌', '𦟛', '𦓷', '𤻲', '𡺲', '䟽',
      '你', '𠼝', '𡀔', '𤚥', '𡃤', '𠸪', '𠰢', '𠺁', '𩕳', '𡅏', '𭌆',
    ];
    for (const ch of requiredRareGlyphs) {
      const cp = ch.codePointAt(0)!;
      expect(
        allCovered.has(cp),
        `Sarva Rare Han v2 WOFF2 chunks must cover ${ch} (U+${cp.toString(16).toUpperCase()})`
      ).toBe(true);
    }
    expect(allCovered.size).toBeGreaterThanOrEqual(22_000);
  });
});
