import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DharaniEntry, ScriptVisibilityConfig } from '../../src/types/kosaTypes';
import type { PlaybackState } from '../../src/services/audio/sanskritAudioEngine';
import {
  buildChantingBookFromEntry,
  buildChantingBookFromHanParagraphs,
} from '../../src/core/share/chantingBookModel';
import { buildChantingBookDocx } from '../../src/core/share/docxBookExporter';
import {
  buildJpegPagesPdfBytes,
  buildPrintableVectorChantingBookHtml,
} from '../../src/core/share/pdfBookExporter';
import {
  buildDefaultPosterLayers,
  extractEntrySiddhamBlocks,
  planDharaniSharePosterPages,
  type TextMeasureContext,
} from '../../src/services/share/sharePosterRenderer';
import { DharaniShareModal } from '../../src/components/share/DharaniShareModal';
import { HanSutraRecitationToolbarTrigger } from '../../src/components/reader/HanSutraRecitationBar';

const SAMPLE_HAN_SUTRA_ENTRY: DharaniEntry = {
  id: 'cbeta-T19n1006',
  titleZh: '大方廣菩薩藏文殊師利根本儀軌經',
  titleSanskritIast: '',
  titleEnglish: 'Mañjuśrīmūlakalpa',
  categoryId: 'prajna-sutra-hrdaya',
  taishoNo: 'T19n1006',
  translatorZh: '唐 不空譯',
  sutraSourceZh: '大正藏第十九冊',
  deityZh: '文殊師利菩薩',
  meritsAndSummaryZh: '',
  recitationTipsZh: '',
  provenance: {
    sourceType: 'CBETA-XML-P5',
    cbetaId: 'T19n1006',
    databaseBadgeZh: 'CBETA 大正藏 T19n1006',
    editionCitation: 'CBETA 2024.R2, T19, no. 1006',
    manuscriptNotesZh: '原典精校',
  },
  verses: [
    {
      id: 'v1',
      index: 1,
      iast: '',
      classicalTranslitZh: '爾時世尊告文殊師利言：阿難白佛言，般若波羅蜜多。',
      modernPhoneticZh: '',
      meaningZh: '',
      meaningEn: '',
      hanClauseKind: 'text',
      words: [],
    },
    {
      id: 'v2',
      index: 2,
      iast: '',
      classicalTranslitZh: '南謨囉怛那(二合)怛囉(二合)夜耶(一)南謨阿唎耶(二)莎訶(引)(三)',
      modernPhoneticZh: '',
      meaningZh: '',
      meaningEn: '',
      hanClauseKind: 'dharani',
      words: [],
    },
    {
      id: 'v3',
      index: 3,
      iast: '',
      classicalTranslitZh: '唵(引)嚩日囉(二合)薩怛嚩(二合)阿(引)(四)',
      modernPhoneticZh: '',
      meaningZh: '',
      meaningEn: '',
      hanClauseKind: 'dharani',
      words: [],
    },
  ],
};

const SAMPLE_SANSKRIT_ENTRY: DharaniEntry = {
  id: 'heart-sutra-mantra',
  titleZh: '般若波羅蜜多心經真言',
  titleSanskritIast: 'Prajñāpāramitā Hṛdaya Mantra',
  titleEnglish: 'Heart Sutra Mantra',
  categoryId: 'prajna-sutra-hrdaya',
  taishoNo: 'T08n0251',
  translatorZh: '唐 玄奘譯',
  sutraSourceZh: '大正藏第八冊',
  deityZh: '般若佛母',
  meritsAndSummaryZh: '',
  recitationTipsZh: '',
  provenance: {
    sourceType: 'CBETA+GRETIL',
    cbetaId: 'T08n0251',
    databaseBadgeZh: 'CBETA + GRETIL',
    editionCitation: 'T08n0251',
    manuscriptNotesZh: '',
  },
  verses: [
    {
      id: 's1',
      index: 1,
      iast: 'gate gate pāragate pārasaṃgate bodhi svāhā',
      classicalTranslitZh: '揭諦揭諦 波羅揭諦 波羅僧揭諦 菩提薩婆訶',
      modernPhoneticZh: '嘎帝 嘎帝 巴拉嘎帝 巴拉桑嘎帝 博迪 斯瓦哈',
      meaningZh: '去吧，去吧，去到彼岸，共赴彼岸，觉悟圆满！',
      meaningEn: 'Gone, gone, gone beyond, gone utterly beyond, awakening, svāhā!',
      words: [],
    },
  ],
};

const DEFAULT_SCRIPT_CONFIG: ScriptVisibilityConfig = {
  showFullCombinedSummary: true,
  showDevanagari: true,
  showSiddham: true,
  showIast: true,
  showIpa: false,
  showProsodyMeter: false,
  showClassicalZh: true,
  showModernPhoneticZh: true,
  showPhoneticIastBracket: false,
  showMeaningZh: true,
  showMeaningEn: false,
  showWordGloss: false,
  showRainbowLineGuide: true,
};

const DEFAULT_PLAYBACK_STATE: PlaybackState = {
  isPlaying: false,
  currentEntryId: null,
  activeVerseIndex: null,
  activeWordIndex: null,
  mode: 'neural-vits-48k',
  voice: 'female',
  rate: 1,
  loopVerse: false,
  loopAll: false,
  availableVoices: [],
  neuralStatus: 'idle',
  neuralProgress: 0,
  neuralStatusText: '',
} as unknown as PlaybackState;

describe('Ren Hui Cao Tang Chanting Book Export (Word .docx, A4 PDF, Printable Vector HTML & Posters)', () => {
  it('compiles Classical Chinese sutras into ChantingBookDocument with Ren Hui Cao Tang audit glossary and zero gloss ruby', () => {
    const doc = buildChantingBookFromEntry({
      entry: SAMPLE_HAN_SUTRA_ENTRY,
      rubyMode: 'all',
      qrUrl: 'https://sarvakosa.com/?sutra=T19n1006',
    });

    expect(doc.isClassicalChineseBook).toBe(true);
    expect(doc.title).toContain('大方廣菩薩藏文殊師利根本儀軌經');
    expect(doc.provenanceBadge).toBe('T19n1006');
    expect(doc.blocks.length).toBeGreaterThanOrEqual(2);
    expect(doc.totalSpokenHanCount).toBeGreaterThan(25);

    // Ensure key Buddhist overrides & mantra readings are captured in audit glossary
    const auditChars = doc.auditGlossary.map((a) => `${a.text}:${a.pinyinMarked}`);
    expect(auditChars.some((s) => s.includes('白') && s.includes('bó'))).toBe(true);
    expect(auditChars.some((s) => s.includes('般') && s.includes('bō'))).toBe(true);
    expect(auditChars.some((s) => s.includes('囉') && s.includes('là'))).toBe(true);

    // Verify inline glosses like (二合), (引), (一) are preserved as gloss tokens and NEVER have ruby
    const dharaniBlock = doc.blocks.find(
      (b) => b.type === 'han-paragraph' && b.kind === 'dharani'
    );
    expect(dharaniBlock).toBeDefined();
    if (dharaniBlock && dharaniBlock.type === 'han-paragraph') {
      const glossTokens = dharaniBlock.tokens.filter((t) => t.isGloss);
      expect(glossTokens.length).toBeGreaterThanOrEqual(5);
      for (const gt of glossTokens) {
        expect(gt.isHan).toBe(false);
        expect(gt.pinyinMarked).toBe('');
      }
      const nanTok = dharaniBlock.tokens.find((t) => t.char === '南');
      expect(nanTok?.pinyinMarked).toBe('nā');
      const moTok = dharaniBlock.tokens.find((t) => t.char === '謨');
      expect(moTok?.pinyinMarked).toBe('mó');
    }
  });

  it('compiles raw CBETA reader paragraphs via buildChantingBookFromHanParagraphs', () => {
    const doc = buildChantingBookFromHanParagraphs({
      title: '佛說阿彌陀經',
      subtitle: '姚秦 鳩摩羅什譯 · CBETA T12n0366',
      provenanceBadge: 'T12n0366',
      rubyMode: 'overrides',
      paragraphs: [
        { paraIndex: 0, kind: 'head', text: '佛說阿彌陀經' },
        { paraIndex: 1, kind: 'text', text: '如是我聞，一時佛在舍衛國祇樹給孤獨園，南無阿彌陀佛。' },
      ],
    });

    expect(doc.blocks.length).toBe(2);
    expect(doc.rubyMode).toBe('overrides');
    expect(doc.auditGlossary.some((a) => a.text.includes('阿') || a.text.includes('南'))).toBe(true);
  });

  it('builds a valid ECMA-376 Word (.docx) archive with native <w:ruby>, double borders, hyperlink, and audit table', () => {
    const doc = buildChantingBookFromEntry({
      entry: SAMPLE_HAN_SUTRA_ENTRY,
      rubyMode: 'all',
      qrUrl: 'https://sarvakosa.com/?sutra=T19n1006',
    });
    const res = buildChantingBookDocx(doc);

    expect(res.fileName.endsWith('.docx')).toBe(true);
    expect(res.bytes.length).toBeGreaterThan(2000);
    // ZIP PK\x03\x04 magic signature
    expect(res.bytes[0]).toBe(0x50);
    expect(res.bytes[1]).toBe(0x4b);
    expect(res.bytes[2]).toBe(0x03);
    expect(res.bytes[3]).toBe(0x04);

    // Validate ZIP structure and XML well-formedness of EVERY OOXML part with Python stdlib zipfile + ElementTree
    const tmpFile = path.join(os.tmpdir(), `sarva-test-${Date.now()}.docx`);
    fs.writeFileSync(tmpFile, res.bytes);
    try {
      const pyScript = `
import sys, zipfile, xml.etree.ElementTree as ET
with zipfile.ZipFile(sys.argv[1], 'r') as zf:
    bad = zf.testzip()
    assert bad is None, f"Corrupt zip entry: {bad}"
    names = sorted(zf.namelist())
    required = [
        '[Content_Types].xml',
        '_rels/.rels',
        'word/_rels/document.xml.rels',
        'word/styles.xml',
        'word/document.xml',
    ]
    for r in required:
        assert r in names, f"Missing OOXML part: {r}"
    for n in names:
        if n.endswith('.xml') or n.endswith('.rels'):
            ET.fromstring(zf.read(n))
    doc_xml = zf.read('word/document.xml').decode('utf-8')
    assert '<w:ruby>' in doc_xml, "Missing native <w:ruby> guides"
    assert '<w:rt>' in doc_xml and '<w:rubyBase>' in doc_xml, "Missing ruby rt/rubyBase"
    assert 'nā' in doc_xml and 'mó' in doc_xml and 'bó' in doc_xml, "Missing Buddhist overrides in ruby"
    assert 'w:val="double"' in doc_xml, "Missing A4 double sutra border"
    assert '<w:tbl>' in doc_xml, "Missing Buddhist audit glossary table"
    assert '<w:hyperlink' in doc_xml, "Missing clickable online audio hyperlink"
    # Verify inline gloss (二合) is NOT wrapped in <w:ruby>
    root = ET.fromstring(doc_xml)
    ns = {'w': 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'}
    for rb in root.findall('.//w:ruby', ns):
        txt = ''.join(rb.itertext())
        assert '二合' not in txt and '引' not in txt, f"Inline gloss wrongly inside <w:ruby>: {txt}"
    print("OOXML_OK", len(root.findall('.//w:ruby', ns)))
`;
      const out = execFileSync('python3', ['-c', pyScript, tmpFile], { encoding: 'utf-8' }).trim();
      expect(out.startsWith('OOXML_OK')).toBe(true);
      const rubyCount = Number(out.split(' ')[1]);
      expect(rubyCount).toBeGreaterThanOrEqual(25);
    } finally {
      fs.unlinkSync(tmpFile);
    }
  });

  it('builds valid multi-script Sanskrit Word (.docx) chanting books cleanly', () => {
    const doc = buildChantingBookFromEntry({
      entry: SAMPLE_SANSKRIT_ENTRY,
      rubyMode: 'all',
      layers: {
        showSiddham: true,
        showDevanagari: true,
        showIast: true,
        showModernPhoneticZh: true,
        showClassicalZh: true,
        showMeaningZh: true,
      },
    });
    const res = buildChantingBookDocx(doc);
    expect(res.fileName).toContain('般若波羅蜜多心經真言');
    expect(res.fileName.endsWith('.docx')).toBe(true);
    const decoded = new TextDecoder().decode(res.bytes);
    expect(decoded).toContain('gate gate pāragate');
    expect(decoded).toContain('<w:ruby>');
  });

  it('writes spec-compliant ISO 32000-1 %PDF-1.4 binary with /Catalog, /Pages, /DCTDecode, xref and %%EOF', () => {
    // Minimal dummy JPEG payload (SOI + EOI) to test PDF binary container assembly
    const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
    const pdfBytes = buildJpegPagesPdfBytes(
      [
        { jpegBytes: fakeJpeg, widthPx: 1240, heightPx: 1754 },
        { jpegBytes: fakeJpeg, widthPx: 1240, heightPx: 1754 },
      ],
      { title: 'T19n1006 Chanting Book' }
    );

    const ascii = new TextDecoder('latin1').decode(pdfBytes);
    expect(ascii.startsWith('%PDF-1.4\n')).toBe(true);
    expect(ascii).toContain('/Type /Catalog');
    expect(ascii).toContain('/Type /Pages');
    expect(ascii).toContain('/Count 2');
    expect(ascii).toContain('/Filter /DCTDecode');
    expect(ascii).toContain('/MediaBox [ 0 0 595.28 841.89 ]');
    expect(ascii).toContain('xref\n');
    expect(ascii).toContain('startxref\n');
    expect(ascii.trimEnd().endsWith('%%EOF')).toBe(true);
  });

  it('generates printable A4 vector HTML chanting book with <ruby>, small gloss badges, SVG QR, and audit table', () => {
    const doc = buildChantingBookFromEntry({
      entry: SAMPLE_HAN_SUTRA_ENTRY,
      rubyMode: 'all',
      qrUrl: 'https://sarvakosa.com/?sutra=T19n1006',
    });
    const html = buildPrintableVectorChantingBookHtml(doc);

    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('@page');
    expect(html).toContain('size: A4 portrait');
    expect(html).toContain('<ruby class="rc-ruby');
    expect(html).toContain('<rt>nā</rt>');
    expect(html).toContain('<rt>mó</rt>');
    expect(html).toContain('<rt>bó</rt>');
    expect(html).toContain('rc-gloss is-conjunct');
    expect(html).toContain('rc-gloss is-elongate');
    expect(html).toContain('<svg ');
    expect(html).toContain('本经佛经审音与难字正读校核表');
  });

  it('plans Classical Chinese share posters with Ren Hui Cao Tang Ruby atoms and gloss badges', () => {
    const layers = buildDefaultPosterLayers(true);
    expect(layers.hanRubyMode).toBe('all');

    const mockCtx: TextMeasureContext = {
      font: '24px sans-serif',
      measureText(text: string): TextMetrics {
        const m = this.font.match(/(\d+(?:\.\d+)?)px/);
        const fs = m ? Number(m[1]) : 24;
        let w = 0;
        for (const ch of Array.from(text)) {
          const cp = ch.codePointAt(0) ?? 0x20;
          w += cp >= 0x3400 ? fs * 0.98 : fs * 0.54;
        }
        return { width: w } as TextMetrics;
      },
    };

    const blocks = extractEntrySiddhamBlocks(SAMPLE_HAN_SUTRA_ENTRY, [0, 1, 2], false);
    const plan = planDharaniSharePosterPages(
      {
        entry: SAMPLE_HAN_SUTRA_ENTRY,
        selectedVerseIndices: [0, 1, 2],
        selectedBlockIds: null,
        allBlocks: blocks,
        layers,
        ratio: '9:16',
        theme: 'xuan-light',
        layoutStyle: 'compact-interlinear',
        qrUrl: 'https://sarvakosa.com/?sutra=T19n1006',
        voiceLabelZh: '古典女声',
        modeLabelZh: '48kHz 神经正音',
      },
      mockCtx
    );

    expect(plan.totalPages).toBeGreaterThanOrEqual(1);
    const firstPage = plan.pages[0];
    expect(firstPage.compactBands.length).toBeGreaterThan(0);
    const hasRubyBand = firstPage.compactBands.some(
      (b) =>
        b.hasHanRuby &&
        b.tokens.some(
          (t) =>
            (t.hanRubyAtoms && t.hanRubyAtoms.some((a) => a.showRuby)) ||
            (t.wrappedHanRubyLines && t.wrappedHanRubyLines.flat().some((a) => a.showRuby))
        )
    );
    expect(hasRubyBand).toBe(true);
  });

  it('renders PDF / Word chanting book export controls cleanly in DharaniShareModal & HanSutraRecitationToolbarTrigger SSR', () => {
    const modalHtml = renderToStaticMarkup(
      React.createElement(DharaniShareModal, {
        entry: SAMPLE_HAN_SUTRA_ENTRY,
        scriptConfig: DEFAULT_SCRIPT_CONFIG,
        playbackState: DEFAULT_PLAYBACK_STATE,
        initialVerseIndex: 1,
        theme: 'light',
        onClose: () => {},
      })
    );

    expect(modalHtml).toContain('id="share-chanting-book-export-card"');
    expect(modalHtml).toContain('id="share-book-export-pdf-btn"');
    expect(modalHtml).toContain('id="share-book-export-word-btn"');
    expect(modalHtml).toContain('id="share-book-print-vector-btn"');
    expect(modalHtml).toContain('id="share-ruby-mode-all-btn"');
    // Opened from single focal verse -> defaults book scope to full sutra!
    expect(modalHtml).toContain('id="share-book-scope-full-btn"');
    expect(modalHtml).toContain('整部全文 (3句)');

    const toolbarHtml = renderToStaticMarkup(
      React.createElement(HanSutraRecitationToolbarTrigger, {
        isPlaying: false,
        isLoading: false,
        rubyMode: 'off',
        onTogglePlay: () => {},
        onCycleRubyMode: () => {},
        exportBookMeta: {
          title: '大方廣菩薩藏文殊師利根本儀軌經',
          subtitle: '唐 不空譯 · CBETA T19n1006',
          provenanceBadge: 'T19n1006',
          paragraphs: [{ paraIndex: 0, kind: 'dharani', text: '南謨囉怛那(二合)莎訶(引)' }],
        },
      })
    );

    expect(toolbarHtml).toContain('han-book-export-trigger');
    expect(toolbarHtml).toContain('念诵本');
  });
});
