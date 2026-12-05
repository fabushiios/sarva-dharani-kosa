/**
 * tests/unit/audit-fix-translations.test.ts
 *
 * Regression suite for Phase 2 Wave 2A Translation, OpenCC, CBETA Live Parsing,
 * Citation Regex, Canon Search Buckets, Lazy Script Font Loader, and Modal/Switcher UI fixes.
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi, afterEach } from 'vitest';
import { CANON_ID_RE, cbetaXmlUrl, parseCanonIds } from '../../src/core/sources/citationCheck';
import { collectEntrySources } from '../../src/core/sources/entrySources';
import { buildReaderEntryFromCanonItem } from '../../src/services/canon/canonLibraryService';
import {
  parseCbetaXml,
  reconstructIastFromChineseTranslit,
} from '../../src/services/cbeta/cbetaLiveService';
import {
  convertTradToSimp,
  mapUtf16SpanAcrossConvertedText,
} from '../../src/core/translations/languageCatalog';
import {
  __resetScriptFontLoaderForTests,
  ensureScriptFontLoaded,
} from '../../src/services/translations/scriptureTranslationService';
import {
  collectSearchBucketIds,
  hashGramToBucket,
} from '../../scripts/build-canon-library';
import { normalizeSearchText } from '../../src/core/search/searchEngine';
import { ScriptureLanguageSwitcher } from '../../src/components/reader/ScriptureLanguageSwitcher';
import { OriginalFullTextModal } from '../../src/components/reader/OriginalFullTextModal';

describe('Wave 2A audit regression: CBETA canon IDs & XML title gaiji parsing', () => {
  it('matches all letter-prefixed CBETA IDs (B00na001, J01nA042, ZW11na064, GA000na001) in CANON_ID_RE & collectEntrySources', () => {
    const ids = ['B00na001', 'J01nA042', 'ZW11na064', 'GA000na001', 'T08n0251', 'T19n0974B'];
    const parsed = parseCanonIds(ids.join(' / '));
    expect(parsed).toEqual(ids);
    expect(CANON_ID_RE.global).toBe(true);

    expect(cbetaXmlUrl('B00na001')).toBe(
      'https://raw.githubusercontent.com/cbeta-org/xml-p5/master/B/B00/B00na001.xml'
    );
    expect(cbetaXmlUrl('GA000na001')).toBe(
      'https://raw.githubusercontent.com/cbeta-org/xml-p5/master/GA/GA000/GA000na001.xml'
    );

    for (const sample of [
      { id: 'B00na001', collection: 'B', vol: 'B00', title: '大藏經補編總目錄', byline: '藍吉富', chars: 5000, dharani: 0 },
      { id: 'J01nA042', collection: 'J', vol: 'J01', title: '嘉興藏某經', byline: '', chars: 2000, dharani: 0 },
      { id: 'ZW11na064', collection: 'ZW', vol: 'ZW11', title: '藏外佛教文獻', byline: '', chars: 3000, dharani: 0 },
      { id: 'GA000na001', collection: 'GA', vol: 'GA000', title: '中國佛寺志編輯說明', byline: '', chars: 1200, dharani: 0 },
    ]) {
      const entry = buildReaderEntryFromCanonItem(sample, null);
      const sources = collectEntrySources(entry);
      expect(sources.some((s) => s.kind === 'cbeta' && s.id === sample.id)).toBe(true);
    }
  });

  it('resolves CBETA <g ref="#CB..."/> gaiji inside <title> and <byline> instead of falling back to bare ID', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<TEI xmlns="http://www.tei-c.org/ns/1.0" xmlns:cb="http://www.cbeta.org/ns/1.0">
  <teiHeader>
    <fileDesc>
      <titleStmt>
        <title level="m" xml:lang="zh-Hant">火<g ref="#CB00292"/>供養儀軌</title>
        <author>唐 <g ref="#CB00292"/>師譯</author>
      </titleStmt>
    </fileDesc>
    <encodingDesc>
      <charDecl>
        <char xml:id="CB00292">
          <mapping type="unicode">U+24656</mapping>
        </char>
      </charDecl>
    </encodingDesc>
  </teiHeader>
  <text><body><p>爾時世尊說此儀軌。</p></body></text>
</TEI>`;
    const parsed = parseCbetaXml('T18n0913', 'T18', xml, 'https://example.org/T18n0913.xml');
    expect(parsed.titleZh).toBe('火𤙖供養儀軌');
    expect(parsed.translator).toBe('唐 𤙖師譯');
  });

  it('reconstructIastFromChineseTranslit never emits fabricated fallback mantra on empty input', () => {
    expect(reconstructIastFromChineseTranslit('')).toBe('');
    expect(reconstructIastFromChineseTranslit('（二合）')).toBe('');
    const valid = reconstructIastFromChineseTranslit('南無三滿多沒馱喃 唵 娑嚩賀');
    expect(valid).toContain('oṃ');
    expect(valid).toContain('svāhā');
  });
});

describe('Wave 2A audit regression: OpenCC Buddhist proper nouns & CBETA variants', () => {
  it('protects Buddhist proper nouns with 乾 (*qián*) while still simplifying dry 干 (*gān*)', () => {
    expect(convertTradToSimp('摩訶目乾連')).toBe('摩诃目乾连');
    expect(convertTradToSimp('大目乾連')).toBe('大目乾连');
    expect(convertTradToSimp('一切乾闥婆')).toBe('一切乾闼婆');
    expect(convertTradToSimp('乾闥阿修羅')).toBe('乾闼阿修罗');
    expect(convertTradToSimp('一切乾𭔞眾')).toBe('一切乾𭔞众');
    expect(convertTradToSimp('尼乾他等')).toBe('尼乾他等');
    expect(convertTradToSimp('由乾陀羅山後')).toBe('由乾陀罗山后');
    expect(convertTradToSimp('乾提羅王子')).toBe('乾提罗王子');
    expect(convertTradToSimp('王名乾基羅')).toBe('王名乾基罗');
    expect(convertTradToSimp('乾陀鬼病')).toBe('乾陀鬼病');
    expect(convertTradToSimp('亘乾維而獻款')).toBe('亘乾维而献款');
    expect(convertTradToSimp('乘乾握紀')).toBe('乘乾握纪');

    // Genuine "dry" words must still convert to 干
    expect(convertTradToSimp('喉脣乾燥')).toBe('喉唇干燥');
    expect(convertTradToSimp('愛河乾枯')).toBe('爱河干枯');
    expect(convertTradToSimp('便當陰乾')).toBe('便当阴干');
    expect(convertTradToSimp('取乾薑末')).toBe('取干姜末');
  });

  it('normalizes high-frequency CBETA historical variants with strict 1:1 span length preservation', () => {
    const sample = '婬欲勅勑瑠璃華菓竝挍陁羅尼懴悔襍癈粧燄敍尠嬾皷詶';
    const conv = convertTradToSimp(sample);
    expect(conv).toBe('淫欲敕敕琉璃华果并校陀罗尼忏悔杂废妆焰叙鲜懒鼓酬');
    expect(Array.from(conv).length).toBe(Array.from(sample).length);
    const [s, e] = mapUtf16SpanAcrossConvertedText(sample, conv, 4, 6);
    expect(conv.slice(s, e)).toBe('琉璃');
  });
});

describe('Wave 2A audit regression: Canon body-text bucket indexing', () => {
  it('indexes both title and body-clause bigrams so famous Buddhist body phrases hit their bucket', () => {
    const heartTitle = '般若波羅蜜多心經';
    const heartBody =
      '觀自在菩薩行深般若波羅蜜多時，照見五蘊皆空，度一切苦厄。舍利子，色不異空，空不異色，色即是空，空即是色。';
    const heartBuckets = new Set(collectSearchBucketIds(heartTitle, heartBody));
    for (const phrase of ['色即是空', '觀自在菩薩', '般若波羅蜜多心經']) {
      const normQ = normalizeSearchText(phrase).replace(/\s+/g, '');
      const chars = Array.from(normQ);
      const bucket = hashGramToBucket(chars[0] + chars[1]);
      expect(heartBuckets.has(bucket), `Expected bucket ${bucket} for query ${phrase}`).toBe(true);
    }

    const diamondTitle = '金剛般若波羅蜜經';
    const diamondBody = '須菩提！諸菩薩摩訶薩應如是生清淨心，不應住色生心，應無所住而生其心。';
    const diamondBuckets = new Set(collectSearchBucketIds(diamondTitle, diamondBody));
    const normDiamond = normalizeSearchText('應無所住而生其心').replace(/\s+/g, '');
    const dChars = Array.from(normDiamond);
    expect(diamondBuckets.has(hashGramToBucket(dChars[0] + dChars[1]))).toBe(true);
  });
});

describe('Wave 2A audit regression: Lazy non-Latin script font loader & UI components', () => {
  afterEach(() => {
    __resetScriptFontLoaderForTests();
    vi.unstubAllGlobals();
  });

  it('lazy-loads Noto stylesheets only for complex non-Latin scripts and deduplicates requests', () => {
    const appended: Array<{ rel: string; href: string; attrs: Record<string, string> }> = [];
    const mockDoc = {
      head: {
        querySelector: (sel: string) =>
          appended.find((el) => sel.includes(`"${el.attrs['data-sarva-script-font']}"`)) ?? null,
        appendChild: (el: { rel: string; href: string; attrs: Record<string, string> }) => {
          appended.push(el);
        },
      },
      createElement: () => {
        const el = {
          rel: '',
          href: '',
          attrs: {} as Record<string, string>,
          setAttribute(k: string, v: string) {
            this.attrs[k] = v;
          },
        };
        return el;
      },
    };
    vi.stubGlobal('document', mockDoc);

    expect(ensureScriptFontLoaded('original')).toBe(false);
    expect(ensureScriptFontLoaded('lzh-Hans')).toBe(false);
    expect(ensureScriptFontLoaded('zh-modern')).toBe(false);
    expect(ensureScriptFontLoaded('en')).toBe(false);
    expect(appended.length).toBe(0);

    expect(ensureScriptFontLoaded('bo')).toBe(true);
    expect(ensureScriptFontLoaded('bo')).toBe(false); // deduplicated
    expect(ensureScriptFontLoaded('ar')).toBe(true);
    expect(ensureScriptFontLoaded('hi')).toBe(true);
    expect(ensureScriptFontLoaded('ne')).toBe(false); // shares devanagari key with hi
    expect(appended.map((x) => x.attrs['data-sarva-script-font'])).toEqual([
      'tibetan',
      'arabic',
      'devanagari',
    ]);
  });

  it('ScriptureLanguageSwitcher renders ARIA 1.2 combobox and 索引未加载 when manifestUnavailable=true', () => {
    const html = renderToStaticMarkup(
      React.createElement(ScriptureLanguageSwitcher, {
        selectedLang: 'original',
        onSelectLang: () => {},
        bilingual: false,
        onToggleBilingual: () => {},
        scriptureId: 'T08n0251',
        availableLanguages: [],
        manifestLoading: false,
        manifestUnavailable: true,
        defaultOpen: true,
      })
    );
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('索引未加载');
  });

  it('OriginalFullTextModal renders accessible dialog with aria-labelledby and accepts forwarded optional props', () => {
    const canonEntry = buildReaderEntryFromCanonItem(
      { id: 'T08n0251', collection: 'T', vol: 'T08', title: '般若波羅蜜多心經', byline: '玄奘譯', chars: 300, dharani: 1 },
      null
    );
    const html = renderToStaticMarkup(
      React.createElement(OriginalFullTextModal, {
        entry: canonEntry,
        onClose: () => {},
        allEntries: [canonEntry],
        onOpenWikiLinkEntry: () => {},
        meritProfile: null,
        meritIndex: null,
      })
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-labelledby="');
    expect(html).toContain('般若波羅蜜多心經');
  });
});
