/**
 * src/core/share/docxBookExporter.ts
 *
 * Zero-dependency ECMA-376 OOXML Microsoft Word / WPS (`.docx`) Ren Hui Cao Tang
 * (仁慧草堂) Chanting Book Exporter.
 *
 * Key typography & compatibility features:
 *  - Native OOXML `<w:ruby>` phonetic guide elements (`w:rubyPr` + `w:rt` + `w:rubyBase`)
 *    matching Microsoft Word's built-in 拼音指南 schema byte-for-byte — opens natively and
 *    remains 100% editable in Microsoft Word (Windows/macOS), WPS Office, and LibreOffice Writer.
 *  - Vermilion highlight (`#9E2A2B`) on Buddhist审音 overrides (`般若 bō rě`, `南謨 nā mó`,
 *    `白佛言 bó`, `囉 là`, `縛 wā`, `莎訶 suō hē`) and calm sepia (`#6B5A49`) on standard pinyin.
 *  - Inline *割註* (`(一)(二)`, `(二合)`, `(引)`, `(上聲下同)`, `(呼憾反)`) rendered cleanly as
 *    delicate small runs (9pt) WITHOUT `<w:ruby>`, faithful to authentic Buddhist woodblock/Ren Hui Cao Tang editions.
 *  - Traditional A4 double-ruled sutra page border (`<w:pgBorders w:val="double"/>`), centered
 *    sutra title block, clickable online 48kHz audio link, and 「本经佛经审音正读表」 appendix table.
 */

import type { HanSyllableToken } from '../chinese/buddhistG2p';
import {
  buildChantingBookFileName,
  shouldAnnotateHanToken,
  type ChantingBookDocument,
  type ChantingBookHanParagraphBlock,
  type ChantingBookRubyMode,
  type ChantingBookSanskritVerseBlock,
} from './chantingBookModel';
import { buildStoreZip } from './zipArchive';

export interface ExportedDocxBook {
  bytes: Uint8Array;
  blob: Blob;
  fileName: string;
}

const DOCX_MIME =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function xmlEscape(raw: string): string {
  return String(raw ?? '')
    // Remove illegal XML 1.0 control characters
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildTextRunXml(
  text: string,
  opts: {
    fontEastAsia?: string;
    fontAscii?: string;
    halfPts?: number;
    colorHex?: string;
    bold?: boolean;
    italic?: boolean;
    vertAlign?: 'superscript' | 'subscript';
  } = {}
): string {
  if (!text) return '';
  const east = opts.fontEastAsia || 'KaiTi';
  const ascii = opts.fontAscii || 'Times New Roman';
  const sz = opts.halfPts ?? 30; // 15pt default
  const color = opts.colorHex ? `<w:color w:val="${opts.colorHex}"/>` : '';
  const bold = opts.bold ? '<w:b/>' : '';
  const italic = opts.italic ? '<w:i/>' : '';
  const vert = opts.vertAlign ? `<w:vertAlign w:val="${opts.vertAlign}"/>` : '';

  return `<w:r><w:rPr><w:rFonts w:ascii="${xmlEscape(ascii)}" w:hAnsi="${xmlEscape(
    ascii
  )}" w:eastAsia="${xmlEscape(east)}" w:cs="${xmlEscape(
    ascii
  )}"/>${bold}${italic}${color}<w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/>${vert}</w:rPr><w:t xml:space="preserve">${xmlEscape(
    text
  )}</w:t></w:r>`;
}

/**
 * Emits a spec-compliant ECMA-376 `<w:ruby>` phonetic guide run placing tone-marked Pinyin
 * centered cleanly above a single Han character.
 */
function buildWordRubyXml(
  baseChar: string,
  pinyinMarked: string,
  opts: {
    baseHalfPts: number;
    rubyHalfPts: number;
    isOverride: boolean;
    baseFontEastAsia?: string;
    baseColorHex?: string;
  }
): string {
  const baseFont = opts.baseFontEastAsia || 'KaiTi';
  const baseColor = opts.baseColorHex || '1D1712';
  const rubyColor = opts.isOverride ? '9E2A2B' : '6B5A49';
  const rubyBold = opts.isOverride ? '<w:b/>' : '';
  const raiseHalfPts = Math.max(opts.baseHalfPts - 2, Math.round(opts.baseHalfPts * 0.94));

  return (
    `<w:ruby>` +
    `<w:rubyPr>` +
    `<w:rubyAlign w:val="center"/>` +
    `<w:hps w:val="${opts.rubyHalfPts}"/>` +
    `<w:hpsRaise w:val="${raiseHalfPts}"/>` +
    `<w:hpsBaseText w:val="${opts.baseHalfPts}"/>` +
    `<w:lid w:val="zh-CN"/>` +
    `</w:rubyPr>` +
    `<w:rt>` +
    `<w:r><w:rPr>` +
    `<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="SimSun"/>` +
    `${rubyBold}<w:color w:val="${rubyColor}"/>` +
    `<w:sz w:val="${opts.rubyHalfPts}"/><w:szCs w:val="${opts.rubyHalfPts}"/>` +
    `</w:rPr><w:t xml:space="preserve">${xmlEscape(pinyinMarked)}</w:t></w:r>` +
    `</w:rt>` +
    `<w:rubyBase>` +
    `<w:r><w:rPr>` +
    `<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="${xmlEscape(
      baseFont
    )}"/>` +
    `<w:color w:val="${baseColor}"/>` +
    `<w:sz w:val="${opts.baseHalfPts}"/><w:szCs w:val="${opts.baseHalfPts}"/>` +
    `</w:rPr><w:t xml:space="preserve">${xmlEscape(baseChar)}</w:t></w:r>` +
    `</w:rubyBase>` +
    `</w:ruby>`
  );
}

function buildHanTokensRunsXml(
  tokens: readonly HanSyllableToken[],
  rubyMode: ChantingBookRubyMode,
  opts: { baseHalfPts: number; rubyHalfPts: number; baseFontEastAsia?: string; baseColorHex?: string }
): string {
  const parts: string[] = [];
  let plainBuf = '';

  const flushPlain = () => {
    if (!plainBuf) return;
    parts.push(
      buildTextRunXml(plainBuf, {
        fontEastAsia: opts.baseFontEastAsia || 'KaiTi',
        halfPts: opts.baseHalfPts,
        colorHex: opts.baseColorHex || '1D1712',
      })
    );
    plainBuf = '';
  };

  for (const tok of tokens) {
    if (tok.isGloss) {
      flushPlain();
      const label = tok.glossLabel || tok.char;
      const wrapped =
        tok.glossKind === 'verse-num'
          ? `〔${label}〕`
          : tok.glossKind === 'editorial'
            ? label
            : `（${label}）`;
      const glossColor =
        tok.glossKind === 'conjunct'
          ? '9E3A16'
          : tok.glossKind === 'elongate'
            ? '176B53'
            : tok.glossKind === 'verse-num'
              ? '8A5F14'
              : '7B6B5D';
      parts.push(
        buildTextRunXml(wrapped, {
          fontEastAsia: 'SimSun',
          fontAscii: 'Calibri',
          halfPts: Math.max(16, Math.round(opts.baseHalfPts * 0.58)),
          colorHex: glossColor,
        })
      );
      continue;
    }

    if (shouldAnnotateHanToken(tok, rubyMode)) {
      flushPlain();
      parts.push(
        buildWordRubyXml(tok.char, tok.pinyinMarked, {
          baseHalfPts: opts.baseHalfPts,
          rubyHalfPts: opts.rubyHalfPts,
          isOverride: tok.isBuddhistOverride,
          baseFontEastAsia: opts.baseFontEastAsia,
          baseColorHex: opts.baseColorHex,
        })
      );
      continue;
    }

    plainBuf += tok.char;
  }

  flushPlain();
  return parts.join('');
}

function buildHanParagraphXml(
  block: ChantingBookHanParagraphBlock,
  rubyMode: ChantingBookRubyMode
): string {
  if (block.kind === 'head') {
    const runs = buildHanTokensRunsXml(block.tokens, rubyMode, {
      baseHalfPts: 36, // 18pt bold-like heading
      rubyHalfPts: 16,
      baseFontEastAsia: 'KaiTi',
      baseColorHex: '9E2A2B',
    });
    return (
      `<w:p>` +
      `<w:pPr>` +
      `<w:jc w:val="center"/>` +
      `<w:keepNext/>` +
      `<w:spacing w:before="280" w:after="160" w:line="460" w:lineRule="auto"/>` +
      `<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="4" w:color="D4B47C"/></w:pBdr>` +
      `</w:pPr>` +
      `${runs}` +
      `</w:p>`
    );
  }

  if (block.kind === 'dharani') {
    const runs = buildHanTokensRunsXml(block.tokens, rubyMode, {
      baseHalfPts: 32, // 16pt stately mantra size
      rubyHalfPts: 16, // 8pt ruby
      baseFontEastAsia: 'KaiTi',
      baseColorHex: '1D1712',
    });
    const lineHeight = rubyMode === 'off' ? 380 : 520;
    return (
      `<w:p>` +
      `<w:pPr>` +
      `<w:ind w:left="280" w:right="280"/>` +
      `<w:shd w:val="clear" w:color="auto" w:fill="FBF6EC"/>` +
      `<w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="B88B3A"/></w:pBdr>` +
      `<w:spacing w:before="140" w:after="160" w:line="${lineHeight}" w:lineRule="auto"/>` +
      `</w:pPr>` +
      `${runs}` +
      `</w:p>`
    );
  }

  // Standard classical sutra prose paragraph (first-line indent 2 chars, Ren Hui Cao Tang spacing)
  const runs = buildHanTokensRunsXml(block.tokens, rubyMode, {
    baseHalfPts: 30, // 15pt
    rubyHalfPts: 15, // 7.5pt
    baseFontEastAsia: 'KaiTi',
    baseColorHex: '1D1712',
  });
  const lineHeight = rubyMode === 'off' ? 380 : 500;
  return (
    `<w:p>` +
    `<w:pPr>` +
    `<w:ind w:firstLineChars="200" w:firstLine="600"/>` +
    `<w:spacing w:before="80" w:after="140" w:line="${lineHeight}" w:lineRule="auto"/>` +
    `</w:pPr>` +
    `${runs}` +
    `</w:p>`
  );
}

function buildSanskritVerseXml(
  block: ChantingBookSanskritVerseBlock,
  rubyMode: ChantingBookRubyMode
): string {
  const paras: string[] = [];
  const verseBadge = buildTextRunXml(`【第 ${block.verseNumber} 句】 `, {
    fontEastAsia: 'SimHei',
    fontAscii: 'Calibri',
    halfPts: 20,
    colorHex: '9E2A2B',
    bold: true,
  });

  let badgeEmitted = false;
  const takeBadge = () => {
    if (badgeEmitted) return '';
    badgeEmitted = true;
    return verseBadge;
  };

  if (block.siddham) {
    paras.push(
      `<w:p><w:pPr><w:spacing w:before="140" w:after="40" w:line="320" w:lineRule="auto"/><w:keepNext/></w:pPr>` +
        `${takeBadge()}` +
        `${buildTextRunXml(block.siddham, {
          fontAscii: 'Noto Sans Siddham',
          fontEastAsia: 'Noto Sans Siddham',
          halfPts: 34,
          colorHex: '171310',
        })}</w:p>`
    );
  }

  if (block.modernPhoneticZh) {
    paras.push(
      `<w:p><w:pPr><w:spacing w:before="40" w:after="40" w:line="320" w:lineRule="auto"/><w:keepNext/></w:pPr>` +
        `${takeBadge()}` +
        `${buildTextRunXml(block.modernPhoneticZh, {
          fontEastAsia: 'Microsoft YaHei',
          fontAscii: 'Calibri',
          halfPts: 26,
          colorHex: '1547B3',
          bold: true,
        })}</w:p>`
    );
  }

  if (block.iast) {
    paras.push(
      `<w:p><w:pPr><w:spacing w:before="30" w:after="40" w:line="280" w:lineRule="auto"/></w:pPr>` +
        `${takeBadge()}` +
        `${buildTextRunXml(block.iast, {
          fontAscii: 'Gentium Plus',
          fontEastAsia: 'SimSun',
          halfPts: 22,
          colorHex: '332B24',
          italic: true,
        })}</w:p>`
    );
  }

  if (block.devanagari) {
    paras.push(
      `<w:p><w:pPr><w:spacing w:before="30" w:after="40" w:line="300" w:lineRule="auto"/></w:pPr>` +
        `${takeBadge()}` +
        `${buildTextRunXml(block.devanagari, {
          fontAscii: 'Noto Sans Devanagari',
          fontEastAsia: 'SimSun',
          halfPts: 26,
          colorHex: '1D4E6B',
        })}</w:p>`
    );
  }

  if (block.classicalTokens && block.classicalTokens.length > 0) {
    const runs = buildHanTokensRunsXml(block.classicalTokens, rubyMode, {
      baseHalfPts: 28,
      rubyHalfPts: 14,
      baseFontEastAsia: 'KaiTi',
      baseColorHex: '9E2A2B',
    });
    paras.push(
      `<w:p><w:pPr><w:spacing w:before="60" w:after="40" w:line="${
        rubyMode === 'off' ? 320 : 460
      }" w:lineRule="auto"/></w:pPr>${takeBadge()}${runs}</w:p>`
    );
  }

  if (block.ipa) {
    paras.push(
      `<w:p><w:pPr><w:spacing w:before="20" w:after="40"/></w:pPr>` +
        `${buildTextRunXml(`/${block.ipa}/`, {
          fontAscii: 'Doulos SIL',
          halfPts: 19,
          colorHex: '7B6B5D',
        })}</w:p>`
    );
  }

  if (block.meaningZh) {
    paras.push(
      `<w:p><w:pPr><w:spacing w:before="30" w:after="40"/></w:pPr>` +
        `${buildTextRunXml(`意译：${block.meaningZh}`, {
          fontEastAsia: 'SimSun',
          halfPts: 21,
          colorHex: '1A7D47',
        })}</w:p>`
    );
  }

  if (block.meaningEn) {
    paras.push(
      `<w:p><w:pPr><w:spacing w:before="20" w:after="40"/></w:pPr>` +
        `${buildTextRunXml(block.meaningEn, {
          fontAscii: 'Times New Roman',
          halfPts: 19,
          colorHex: '52453A',
          italic: true,
        })}</w:p>`
    );
  }

  // Subtle horizontal separator between verses
  paras.push(
    `<w:p><w:pPr><w:spacing w:before="0" w:after="100"/><w:pBdr><w:bottom w:val="single" w:sz="4" w:space="1" w:color="E5DAC7"/></w:pBdr></w:pPr></w:p>`
  );
  return paras.join('');
}

function buildAuditGlossaryTableXml(doc: ChantingBookDocument): string {
  if (doc.auditGlossary.length === 0) return '';

  const headerRow =
    `<w:tr>` +
    ['佛经词语 / 咒字', '审音正读', '传统音义说明']
      .map(
        (label, idx) =>
          `<w:tc><w:tcPr><w:tcW w:w="${idx === 2 ? 4800 : 2100}" w:type="dxa"/>` +
          `<w:shd w:val="clear" w:color="auto" w:fill="F6EFE2"/></w:tcPr>` +
          `<w:p><w:pPr><w:spacing w:before="60" w:after="60"/></w:pPr>` +
          `${buildTextRunXml(label, {
            fontEastAsia: 'SimHei',
            halfPts: 20,
            colorHex: '8A5F14',
            bold: true,
          })}</w:p></w:tc>`
      )
      .join('') +
    `</w:tr>`;

  const dataRows = doc.auditGlossary
    .map(
      (item) =>
        `<w:tr>` +
        `<w:tc><w:tcPr><w:tcW w:w="2100" w:type="dxa"/></w:tcPr><w:p><w:pPr><w:spacing w:before="40" w:after="40"/></w:pPr>` +
        `${buildTextRunXml(item.text, {
          fontEastAsia: 'KaiTi',
          halfPts: 22,
          colorHex: '1D1712',
          bold: true,
        })}</w:p></w:tc>` +
        `<w:tc><w:tcPr><w:tcW w:w="2100" w:type="dxa"/></w:tcPr><w:p><w:pPr><w:spacing w:before="40" w:after="40"/></w:pPr>` +
        `${buildTextRunXml(item.pinyinMarked, {
          fontAscii: 'Calibri',
          halfPts: 20,
          colorHex: '9E2A2B',
          bold: true,
        })}</w:p></w:tc>` +
        `<w:tc><w:tcPr><w:tcW w:w="4800" w:type="dxa"/></w:tcPr><w:p><w:pPr><w:spacing w:before="40" w:after="40"/></w:pPr>` +
        `${buildTextRunXml(item.note || '汉传佛经审音正读', {
          fontEastAsia: 'SimSun',
          halfPts: 19,
          colorHex: '52453A',
        })}</w:p></w:tc>` +
        `</w:tr>`
    )
    .join('');

  return (
    `<w:p><w:pPr><w:spacing w:before="360" w:after="140"/><w:keepNext/>` +
    `<w:pBdr><w:top w:val="double" w:sz="6" w:space="6" w:color="B88B3A"/></w:pBdr></w:pPr>` +
    `${buildTextRunXml('附：本经佛经审音与难字正读校核表（依仁慧草堂 / 弘化社古音规范）', {
      fontEastAsia: 'SimHei',
      halfPts: 24,
      colorHex: '9E2A2B',
      bold: true,
    })}</w:p>` +
    `<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/>` +
    `<w:tblBorders>` +
    `<w:top w:val="single" w:sz="6" w:space="0" w:color="C9B48C"/>` +
    `<w:bottom w:val="single" w:sz="6" w:space="0" w:color="C9B48C"/>` +
    `<w:insideH w:val="single" w:sz="4" w:space="0" w:color="E5DAC7"/>` +
    `<w:left w:val="none"/><w:right w:val="none"/><w:insideV w:val="none"/>` +
    `</w:tblBorders></w:tblPr>${headerRow}${dataRows}</w:tbl>`
  );
}

function buildDocumentXml(doc: ChantingBookDocument): string {
  const rubyModeLabel =
    doc.rubyMode === 'all'
      ? '全字注音版（仁慧草堂式）'
      : doc.rubyMode === 'overrides'
        ? '难字审音注音版'
        : '清净原文版';

  const headerBlocks = [
    // Opening traditional homage line
    `<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="60" w:after="140"/></w:pPr>` +
      `${buildTextRunXml('南無本師釋迦牟尼佛', {
        fontEastAsia: 'KaiTi',
        halfPts: 24,
        colorHex: '8A5F14',
      })}</w:p>`,
    // Grand Sutra Title
    `<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="80" w:after="120"/>` +
      `<w:pBdr><w:bottom w:val="double" w:sz="6" w:space="8" w:color="9E2A2B"/></w:pBdr></w:pPr>` +
      `${buildTextRunXml(`《${doc.title}》`, {
        fontEastAsia: 'KaiTi',
        halfPts: 44, // 22pt
        colorHex: '9E2A2B',
        bold: true,
      })}</w:p>`,
    // Subtitle & Provenance
    `<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="80" w:after="100"/></w:pPr>` +
      `${buildTextRunXml(`${doc.subtitle} · ${rubyModeLabel}`, {
        fontEastAsia: 'SimSun',
        fontAscii: 'Calibri',
        halfPts: 20,
        colorHex: '52453A',
      })}</w:p>`,
    // Reading Legend Box (explaining Ren Hui Cao Tang *割註* convention)
    `<w:p><w:pPr><w:jc w:val="center"/><w:shd w:val="clear" w:color="auto" w:fill="FAF5EA"/>` +
      `<w:pBdr><w:top w:val="single" w:sz="4" w:space="4" w:color="DFC99B"/><w:bottom w:val="single" w:sz="4" w:space="4" w:color="DFC99B"/></w:pBdr>` +
      `<w:spacing w:before="60" w:after="220"/></w:pPr>` +
      `${buildTextRunXml(
        '【凡例】朱色注音为汉传佛经审音与唐密咒音正读；小号括号割註如〔一〕（二合）（引）（上聲）均为咒句序号与古音发声口诀，诵读时略过不读。',
        {
          fontEastAsia: 'SimSun',
          halfPts: 17,
          colorHex: '6B5A49',
        }
      )}</w:p>`,
  ].join('');

  const bodyBlocks = doc.blocks
    .map((blk) =>
      blk.type === 'han-paragraph'
        ? buildHanParagraphXml(blk, doc.rubyMode)
        : buildSanskritVerseXml(blk, doc.rubyMode)
    )
    .join('');

  const auditAppendix = buildAuditGlossaryTableXml(doc);

  // Colophon with clickable online 48kHz audio link
  const colophon =
    `<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="320" w:after="80"/>` +
    `<w:pBdr><w:top w:val="single" w:sz="4" w:space="6" w:color="D4B47C"/></w:pBdr></w:pPr>` +
    `${buildTextRunXml('梵音宝典 Sarva-Dhāraṇī-Kośa 敬制 · 48kHz 在线正音跟读：', {
      fontEastAsia: 'SimSun',
      fontAscii: 'Calibri',
      halfPts: 18,
      colorHex: '7B6B5D',
    })}` +
    `<w:hyperlink r:id="rIdAudioUrl" w:history="1">` +
    `${buildTextRunXml(doc.qrUrl, {
      fontAscii: 'Calibri',
      halfPts: 18,
      colorHex: '1547B3',
    })}` +
    `</w:hyperlink></w:p>`;

  // A4 page section properties (`11906 × 16838 dxa`) + double classic sutra border
  const sectPr =
    `<w:sectPr>` +
    `<w:pgSz w:w="11906" w:h="16838" w:orient="portrait"/>` +
    `<w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="680" w:footer="680" w:gutter="0"/>` +
    `<w:pgBorders w:offsetFrom="page">` +
    `<w:top w:val="double" w:sz="8" w:space="24" w:color="B88B3A"/>` +
    `<w:left w:val="double" w:sz="8" w:space="24" w:color="B88B3A"/>` +
    `<w:bottom w:val="double" w:sz="8" w:space="24" w:color="B88B3A"/>` +
    `<w:right w:val="double" w:sz="8" w:space="24" w:color="B88B3A"/>` +
    `</w:pgBorders>` +
    `</w:sectPr>`;

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<w:body>${headerBlocks}${bodyBlocks}${auditAppendix}${colophon}${sectPr}</w:body>` +
    `</w:document>`
  );
}

function buildContentTypesXml(): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
    `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
    `</Types>`
  );
}

function buildRootRelsXml(): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
    `</Relationships>`
  );
}

function buildDocumentRelsXml(audioUrl: string): string {
  const safeTarget = xmlEscape(audioUrl || 'https://sarvakosa.com');
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `<Relationship Id="rIdAudioUrl" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${safeTarget}" TargetMode="External"/>` +
    `</Relationships>`
  );
}

function buildStylesXml(): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:docDefaults>` +
    `<w:rPrDefault><w:rPr>` +
    `<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="KaiTi" w:cs="Times New Roman"/>` +
    `<w:sz w:val="30"/><w:szCs w:val="30"/><w:lang w:val="en-US" w:eastAsia="zh-CN"/>` +
    `</w:rPr></w:rPrDefault>` +
    `<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="420" w:lineRule="auto"/></w:pPr></w:pPrDefault>` +
    `</w:docDefaults>` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal">` +
    `<w:name w:val="Normal"/><w:qFormat/>` +
    `</w:style>` +
    `</w:styles>`
  );
}

/**
 * Generates a complete, valid Microsoft Word / WPS `.docx` chanting book archive
 * with native editable `<w:ruby>` phonetic guides and Ren Hui Cao Tang sutra formatting.
 */
export function buildChantingBookDocx(doc: ChantingBookDocument): ExportedDocxBook {
  const enc = new TextEncoder();
  const now = new Date();
  const bytes = buildStoreZip([
    { name: '[Content_Types].xml', data: enc.encode(buildContentTypesXml()), lastModified: now },
    { name: '_rels/.rels', data: enc.encode(buildRootRelsXml()), lastModified: now },
    {
      name: 'word/_rels/document.xml.rels',
      data: enc.encode(buildDocumentRelsXml(doc.qrUrl)),
      lastModified: now,
    },
    { name: 'word/styles.xml', data: enc.encode(buildStylesXml()), lastModified: now },
    { name: 'word/document.xml', data: enc.encode(buildDocumentXml(doc)), lastModified: now },
  ]);

  const blob = new Blob([bytes as BlobPart], { type: DOCX_MIME });
  const fileName = buildChantingBookFileName(doc.title, doc.rubyMode, 'docx');
  return { bytes, blob, fileName };
}
