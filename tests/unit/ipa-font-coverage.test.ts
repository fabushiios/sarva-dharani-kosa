import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';

import {
  iastToIpa,
  SIDDHAM_VARNAMALA_VOWELS,
  SIDDHAM_CONSONANT_VARGAS,
} from '../../src/core/sanskrit/transliterator';
import { analyzeSanskritProsody } from '../../src/core/sanskrit/prosody';
import { CONS_MATRIX, VOWEL_IPA_MAP } from '../../src/data/siddhamMatrix';

const ROOT = process.cwd();

const WOFF2_KNOWN_TAGS = [
  'cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca', 'prep',
  'CFF ', 'VORG', 'EBDT', 'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX', 'vhea', 'vmtx', 'BASE',
  'GDEF', 'GPOS', 'GSUB', 'EBSC', 'JSTF', 'MATH', 'CBDT', 'CBLC', 'COLR', 'CPAL', 'SVG ', 'sbix', 'acnt',
  'avar', 'bdat', 'bloc', 'bsln', 'cvar', 'fdsc', 'feat', 'fmtx', 'fvar', 'gvar', 'hsty', 'just', 'lcar',
  'mort', 'morx', 'opbd', 'prop', 'trak', 'Zapf', 'Silf', 'Glat', 'Gloc', 'Feat', 'Sill',
];

function readUIntBase128(buf: Buffer, pos: number): [number, number] {
  let accum = 0;
  for (let i = 0; i < 5; i++) {
    const b = buf[pos++];
    accum = (accum << 7) | (b & 0x7f);
    if ((b & 0x80) === 0) return [accum, pos];
  }
  throw new Error('Invalid WOFF2 UIntBase128');
}

function extractWoff2CmapCodepoints(buf: Buffer): Set<number> {
  expect(buf.subarray(0, 4).toString('ascii')).toBe('wOF2');
  const numTables = buf.readUInt16BE(12);
  let pos = 48;
  const tables: Array<{ tag: string; xformLen: number }> = [];
  for (let i = 0; i < numTables; i++) {
    const flags = buf[pos++];
    const tagIdx = flags & 0x3f;
    const xformVer = (flags >> 6) & 0x3;
    const tag = tagIdx === 63 ? buf.subarray(pos, pos + 4).toString('ascii') : WOFF2_KNOWN_TAGS[tagIdx];
    if (tagIdx === 63) pos += 4;
    let origLen: number;
    let xformLen: number;
    [origLen, pos] = readUIntBase128(buf, pos);
    const hasXformLen = tag === 'glyf' || tag === 'loca' ? xformVer === 0 : xformVer !== 0;
    if (hasXformLen) {
      [xformLen, pos] = readUIntBase128(buf, pos);
    } else {
      xformLen = origLen;
    }
    tables.push({ tag, xformLen });
  }
  const compLen = buf.readUInt32BE(20);
  const decomp = zlib.brotliDecompressSync(buf.subarray(pos, pos + compLen));
  let offset = 0;
  let cmapBuf: Buffer | null = null;
  for (const t of tables) {
    if (t.tag === 'cmap') {
      cmapBuf = decomp.subarray(offset, offset + t.xformLen);
      break;
    }
    offset += t.xformLen;
  }
  expect(cmapBuf).not.toBeNull();
  const codepoints = new Set<number>();
  const numSub = cmapBuf!.readUInt16BE(2);
  for (let i = 0; i < numSub; i++) {
    const subOff = cmapBuf!.readUInt32BE(4 + i * 8 + 4);
    const fmt = cmapBuf!.readUInt16BE(subOff);
    if (fmt === 4) {
      const segCount = cmapBuf!.readUInt16BE(subOff + 6) / 2;
      for (let s = 0; s < segCount; s++) {
        const endC = cmapBuf!.readUInt16BE(subOff + 14 + s * 2);
        const startC = cmapBuf!.readUInt16BE(subOff + 16 + segCount * 2 + s * 2);
        const idDelta = cmapBuf!.readInt16BE(subOff + 16 + segCount * 4 + s * 2);
        const idROPos = subOff + 16 + segCount * 6 + s * 2;
        const idRO = cmapBuf!.readUInt16BE(idROPos);
        if (startC === 0xffff) continue;
        for (let c = startC; c <= endC; c++) {
          let gid: number;
          if (idRO === 0) {
            gid = (c + idDelta) & 0xffff;
          } else {
            const gOff = idROPos + idRO + (c - startC) * 2;
            gid = cmapBuf!.readUInt16BE(gOff);
            if (gid !== 0) gid = (gid + idDelta) & 0xffff;
          }
          if (gid !== 0) codepoints.add(c);
        }
      }
    } else if (fmt === 12) {
      const nGroups = cmapBuf!.readUInt32BE(subOff + 12);
      for (let g = 0; g < nGroups; g++) {
        const startC = cmapBuf!.readUInt32BE(subOff + 16 + g * 12);
        const endC = cmapBuf!.readUInt32BE(subOff + 16 + g * 12 + 4);
        for (let c = startC; c <= endC; c++) codepoints.add(c);
      }
    }
  }
  return codepoints;
}

describe('Self-Hosted Gentium Plus IPA & IAST Webfont Coverage (Zero Tofu Regression)', () => {
  const fontFiles = [
    'GentiumPlus-Regular.woff2',
    'GentiumPlus-Bold.woff2',
    'GentiumPlus-Italic.woff2',
  ];

  it('bundles valid unmodified SIL Gentium Plus WOFF2 fonts and OFL license in public/fonts/', () => {
    expect(fs.existsSync(path.join(ROOT, 'public/fonts/GentiumPlus-LICENSE.txt'))).toBe(true);
    for (const file of fontFiles) {
      const fullPath = path.join(ROOT, 'public/fonts', file);
      expect(fs.existsSync(fullPath), `Missing ${file}`).toBe(true);
      const buf = fs.readFileSync(fullPath);
      expect(buf.subarray(0, 4).toString('ascii')).toBe('wOF2');
      expect(buf.length).toBeGreaterThan(100_000);
    }
  });

  it('covers 100% of Sanskrit IPA & IAST glyphs including U+02B0/U+02B1/U+02D0/U+032A/U+032F/U+0361/U+0310/U+2016', () => {
    const requiredStrings = [
      // Exact verse from user bug report (`tathāgatā yārhate`)
      'tathāgatā yārhate',
      iastToIpa('tathāgatā yārhate'),
      ...analyzeSanskritProsody('tathāgatā yārhate').map((s) => s.ipa),
      // Comprehensive Sanskrit phonemes, diphthongs, affricates, aspirates, candrabindu, double danda
      iastToIpa('oṃ namo bhagavate tathāgatāyārhate samyaksaṃbuddhāya ca cha ja jha ṭa ṭha ḍa ḍha ṇa ta tha da dha na pa pha ba bha ma ya ra la va śa ṣa sa ha ḻa kṛṣṇa kḷpta ai au hūm\u0310 ||'),
      'āīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣḻ ĀĪŪṚṜḶḸĒŌṂṀḤṄÑṬḌṆŚṢḺ m\u0310',
      ...SIDDHAM_VARNAMALA_VOWELS.map((v) => v.ipa),
      ...SIDDHAM_CONSONANT_VARGAS.flatMap((g) => g.letters.map((l) => l.ipa)),
      ...Object.values(VOWEL_IPA_MAP),
      ...Object.values(CONS_MATRIX).map((c) => c.ipa),
    ];

    const requiredCodepoints = new Set<number>();
    for (const s of requiredStrings) {
      for (const ch of s) {
        requiredCodepoints.add(ch.codePointAt(0)!);
      }
    }

    // Explicitly verify the exact codepoints that Google Fonts' Gentium Plus latin-ext subset strips
    for (const criticalCp of [0x02b0, 0x02b1, 0x02d0, 0x032a, 0x032f, 0x0361, 0x0310, 0x2016]) {
      expect(requiredCodepoints.has(criticalCp)).toBe(true);
    }

    for (const file of fontFiles) {
      const cmap = extractWoff2CmapCodepoints(fs.readFileSync(path.join(ROOT, 'public/fonts', file)));
      const missing = [...requiredCodepoints]
        .filter((cp) => !cmap.has(cp))
        .map((cp) => `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`);
      expect(missing, `${file} is missing IPA/IAST codepoints`).toEqual([]);
    }
  });

  it('wires self-hosted Gentium Plus and --font-ipa across HTML, CSS, and Canvas share posters without Google Fonts override', () => {
    const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    expect(indexHtml).toContain('/fonts/GentiumPlus-Regular.woff2');
    expect(indexHtml).not.toContain('Gentium+Plus');

    const indexCss = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');
    expect(indexCss).toContain("url('/fonts/GentiumPlus-Regular.woff2')");
    expect(indexCss).toContain("url('/fonts/GentiumPlus-Bold.woff2')");
    expect(indexCss).toContain("url('/fonts/GentiumPlus-Italic.woff2')");

    const tokensCss = fs.readFileSync(path.join(ROOT, 'src/styles/tokens.css'), 'utf8');
    expect(tokensCss).toMatch(/--font-iast:\s*'Gentium Plus'/);

    const readerCss = fs.readFileSync(path.join(ROOT, 'src/styles/reader.css'), 'utf8');
    expect(readerCss).toMatch(/\.script-content-ipa\s*\{[^}]*font-family:\s*var\(--font-iast\)/);
    expect(readerCss).toMatch(/\.syl-ipa\s*\{[^}]*font-family:\s*var\(--font-iast\)/);

    const origCss = fs.readFileSync(path.join(ROOT, 'src/styles/originalReader.css'), 'utf8');
    expect(origCss).toMatch(/\.scripture-dharani-phonetic-row\.is-ipa\s+\.scripture-dharani-phonetic-val\s*\{[^}]*font-family:\s*var\(--font-iast\)/);

    const posterTs = fs.readFileSync(path.join(ROOT, 'src/services/share/sharePosterRenderer.ts'), 'utf8');
    expect(posterTs).toContain('const FONT_STACK_IPA =');
    expect(posterTs).not.toMatch(/ipaFont\s*=\s*`[^`]*FONT_STACK_MONO/);
  });
});
