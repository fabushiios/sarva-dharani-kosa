import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';

import {
  MAJOR_DHARANIS,
  TEN_SMALL_DHARANIS,
  BUDDHAS_BODHISATTVAS_DHARANIS,
  BASELINE_CURATED_DHARANIS,
  CURATED_SEED_SYLLABLES,
} from '../../src/data/corpus';
import { DHARANI_CATEGORIES } from '../../src/data/categories';
import { CORPUS_AUTHORITATIVE_STATS } from '../../src/data/corpusStats';
import { hanUnits, locateSpan } from '../../src/core/sources/textAlignment';
import { htmlToText } from '../../src/core/sources/htmlText';
import { resolveVerseMixedSegments } from '../../src/core/provenance/fieldProvenance';
import {
  findSanskritLinksForEntry,
  findSanskritLinksForParagraph,
  findBacklinksForSanskritEntry,
} from '../../src/core/links/mantraWikiLinkEngine';
import { findMeritWikiLinksForEntry } from '../../src/core/links/meritWikiLinkEngine';
import { isTranslatorBylineHeading } from '../../src/core/merits/meritHighlighter';
import type { DharaniEntry, DharaniVerse } from '../../src/types/kosaTypes';
import type { MeritsIndexPayload, MeritsCatalogPatchPayload } from '../../src/services/corpus/meritsService';

const ROOT = process.cwd();

function readGzJson<T>(relPath: string): T {
  const buf = fs.readFileSync(path.join(ROOT, relPath));
  return JSON.parse(zlib.gunzipSync(buf).toString('utf8')) as T;
}

function makeSyntheticEntry(partial: Partial<DharaniEntry> & { id: string; titleZh: string }): DharaniEntry {
  return {
    id: partial.id,
    categoryId: partial.categoryId || 'global-12db-canon',
    titleZh: partial.titleZh,
    titleSanskritIast: partial.titleSanskritIast || '',
    deityZh: partial.deityZh || '',
    sutraSourceZh: partial.sutraSourceZh || '',
    translatorZh: partial.translatorZh || '',
    dynastyZh: partial.dynastyZh || '',
    taishoNo: partial.taishoNo || '',
    bijaIast: partial.bijaIast || 'oṃ',
    bijaSiddham: partial.bijaSiddham || '𑖌𑖽',
    bijaDevanagari: partial.bijaDevanagari || 'ॐ',
    meritsAndSummaryZh: partial.meritsAndSummaryZh || '',
    recitationTipsZh: partial.recitationTipsZh || '',
    tags: partial.tags || [],
    verses: partial.verses || [],
    provenance: partial.provenance || {
      databaseId: 'db16_sanskrit_tantra_ext',
      editionCitation: 'Test',
    },
  };
}

describe('Phase-2A Audit Fixes — Curated Dhāraṇīs, Registry, Core Engines, Wiki-Links & Merits Bundles', () => {
  const byId = new Map(BASELINE_CURATED_DHARANIS.map((e) => [e.id, e]));

  describe('1. Curated Dhāraṇīs & Bījas Philological Alignment', () => {
    it('major-dharanis.ts fixes Śūraṅgama, Sitātapatrā, Nīlakaṇṭha, Uṣṇīṣavijayā, Mahāpratisarā & Guhyadhātukaraṇḍa', () => {
      expect(MAJOR_DHARANIS).toHaveLength(6);

      const surangama = byId.get('surangama-dharani')!;
      expect(surangama.verses[0].tangChinese).toContain('薩跢');
      expect(surangama.verses[0].tangChinese).not.toContain('薩蕀');
      expect(surangama.verses[0].meaningZh).toContain('象部');
      expect(surangama.verses[0].meaningZh).not.toContain('羯磨部');
      // v4 IAST matches 3rd assembly opening & WordGloss tangPhonetics appear verbatim in tangChinese
      expect(surangama.verses[3].iast).toMatch(/^bhagavan\s+sarva-tathāgatoṣṇīṣa/i);
      for (const w of surangama.verses[3].words) {
        expect(surangama.verses[3].tangChinese).toContain(w.tangPhonetic);
      }
      // v6 Chinese aligned to dvādaśayojanābhyantareṇa dig-bandhaṃ karomi
      expect(surangama.verses[5].tangChinese).not.toContain('突瑟吒質多');
      expect(surangama.verses[5].tangChinese).toContain('提伽槃陀');

      const sita = byId.get('sitatapatra-dharani')!;
      expect(sita.translator).toContain('Prajñāśrī');
      expect(sita.translator).not.toContain('Śāntibhadra');
      expect(sita.verses[1].tangChinese).toContain('三般叉拏');
      expect(sita.verses[1].tangChinese).not.toContain('吞啖');
      expect(sita.verses[1].tangChinese).toContain('薩嚩訥瑟吒喃悉耽婆那迦哩');
      expect(sita.verses[2].iast).toContain('vīre vīre');
      expect(sita.verses[2].iast).not.toContain('vaire');

      const nilakantha = byId.get('nilakantha-dharani')!;
      expect(nilakantha.verses[2].iast).toContain('sarva sarva');
      expect(nilakantha.verses[2].iast).not.toContain('sarva-sarpa');
      expect(nilakantha.verses[2].iast).toContain('dharaṇī-īśvarāya');
      expect(nilakantha.verses[2].iast).not.toContain('dharaṇī-rāja');
      expect(nilakantha.verses[2].iast).toContain('kālātīta');
      expect(nilakantha.verses[2].iast).not.toContain('kṛṣṇa-sarpa-kṛta-yajñopavīta');

      const usnisa = byId.get('usnisavijaya-dharani')!;
      expect(usnisa.taishoId).toBe('T19n0974B');
      expect(usnisa.authoritativeSource.taishoLocation).toBe('T19, no. 974B, p. 384b–385c');
      expect(usnisa.verses[0].iast).toContain('sama-sama');
      expect(usnisa.verses[0].iast).not.toContain('asama-sama');
      expect(usnisa.authoritativeSource.crossRefs.taishoIds).toContain('T19n0972');

      const pratisara = byId.get('mahapratisara-dharani')!;
      expect(pratisara.verses[0].tangChinese).toContain('儗哩儗哩');
      expect(pratisara.verses[0].tangChinese).toContain('誐毘隸誐毘隸');
      expect(pratisara.verses[1].sectionTitle).toContain('Upahṛdaya');
      expect(pratisara.verses[1].sectionTitle).not.toContain('Aṣṭākṣara');

      const guhya = byId.get('guhyadhatukaranda-dharani')!;
      expect(guhya.verses[0].iast).toContain('vacare');
      expect(guhya.verses[0].iast).toContain('mucule');
      expect(guhya.verses[0].iast).toContain('maṇḍalālaṃkārālaṃkṛte');
    });

    it('ten-small-dharanis.ts fixes all 10 entries citations, translators, Fangshan IDs & alignments', () => {
      expect(TEN_SMALL_DHARANIS).toHaveLength(10);

      const cm = byId.get('cintamanicakra-dharani')!;
      expect(cm.authoritativeSource.crossRefs.taishoIds).toContain('T20n1081');
      expect(cm.verses[0].tangChinese).toContain('嚩囉娜');
      expect(cm.verses[0].tangChinese).not.toContain('跋陀');
      expect(cm.verses[0].tangChinese).not.toContain('嚕嚕嚕嚕');

      const guna = byId.get('guna-ratnasila-dharani')!;
      expect(guna.period).toContain('西夏');
      expect(guna.verses[0].tangChinese).toContain('南無佛馱耶');

      const cundi = byId.get('mahacundi-dharani')!;
      expect(cundi.cbetaInterlinearXmlId).toBeUndefined();
      expect(cundi.verses[0].tangChinese).not.toContain('稽首皈依');
      expect(cundi.authoritativeSource.sanskritEditionCitation).toContain('Amoghavajra (T20n1076)');
      expect(cundi.authoritativeSource.sanskritEditionCitation).toContain('Divākara (T20n1077)');
      expect(cundi.authoritativeSource.crossRefs.fangshanIds).not.toContain('F27n1060');

      const aparimita = byId.get('aparimitayur-jnana-dharani')!;
      expect(aparimita.taishoId).toBe('T19n0937');
      expect(aparimita.authoritativeSource.taishoLocation).toContain('p. 82a');

      const bhai = byId.get('bhaisajyaguru-abhisecani-dharani')!;
      expect(bhai.gretilRecordId).toBeUndefined();
      expect(bhai.authoritativeSource.taishoLocation).toContain('p. 405a04');
      expect(bhai.verses[0].tangChinese).toContain('摩訶鞞殺逝');

      const sapta = byId.get('sapta-atitabuddha-karasaniya-dharani')!;
      expect(sapta.titleSanskrit).not.toContain('karasaniya');
      expect(sapta.verses[0].iast).toContain('dhāraṇīte niharīte');

      const sukh = byId.get('sukhavat-vyuha-dharani')!;
      expect(sukh.verses[0].iast).toContain('amṛta-siddha-saṃbhave');
      expect(sukh.translator).not.toContain('Amoghavajra');
      expect(sukh.summaryZh).toContain('T12n0370');

      const sri = byId.get('sri-mahadevi-dharani')!;
      expect(sri.gretilRecordId).toBeUndefined();
      expect(sri.cbetaInterlinearXmlId).toBeUndefined();
      expect(sri.authoritativeSource.crossRefs.taishoIds).not.toContain('T16n0663');
      expect(sri.authoritativeSource.crossRefs.taishoIds).not.toContain('T21n1252');
      expect(sri.authoritativeSource.crossRefs.taishoIds).toContain('T21n1252a');
      expect(sri.authoritativeSource.rawExcerpt).toContain('波利富樓那遮利');
    });

    it('buddhas-bodhisattvas.ts & CURATED_SEED_SYLLABLES fix Taishō IDs, witnesses, alignments & bīja attributions', () => {
      expect(BUDDHAS_BODHISATTVAS_DHARANIS).toHaveLength(12);
      expect(CURATED_SEED_SYLLABLES).toHaveLength(12);

      const heart = byId.get('prajnaparamita-hrdaya-mantra')!;
      expect(heart.authoritativeSource.crossRefs.taishoIds).toContain('T08n0256');
      expect(heart.authoritativeSource.crossRefs.polyglottaVids).toContain('vid=697');
      expect(heart.authoritativeSource.crossRefs.polyglottaVids).not.toContain('vid=689');
      expect(heart.verses[0].tangChinese).toContain('怛姪他');
      expect(heart.verses[0].tangChinese).toContain('唵');

      const amogha = byId.get('amoghapasa-vairocana-mahaprabha-mantra')!;
      expect(amogha.gretilRecordId).toBeUndefined();
      expect(amogha.verses[0].tangChinese).toContain('摩賀');
      expect(amogha.verses[0].tangChinese).toContain('鉢囉韈哆野');

      const ekadasa = byId.get('ekadasamukha-avalokitesvara-dharani')!;
      expect(ekadasa.translator).toContain('耶舍崛多');
      expect(ekadasa.summaryZh).toContain('T20n1070');
      expect(ekadasa.summaryZh).toContain('T20n1071');
      expect(ekadasa.summaryZh).toContain('T20n1069');

      const manju = byId.get('manjusri-pancaksara-mantra')!;
      expect(manju.translator).toContain('施護');
      expect(manju.translator).toContain('T20n1190');
      expect(manju.authoritativeSource.crossRefs.taishoIds).toContain('T20n1190');

      const tara = byId.get('aryatara-mulamantra')!;
      expect(tara.gretilRecordId).toBeUndefined();
      expect(tara.titleSanskrit).toBe('Ārya-tārā-mūlamantra');

      const marici = byId.get('marici-dharani')!;
      expect(marici.authoritativeSource.crossRefs.taishoIds).toContain('T21n1255b');
      expect(marici.authoritativeSource.crossRefs.taishoIds).not.toContain('T21n1255B');
      expect(marici.verses[0].words[0].grammar).not.toContain('Nom. + 2nd Sg.');

      const mayuri = byId.get('mahamayuri-vidyarajni-dharani')!;
      expect(mayuri.verses[0].tangChinese).toContain('薩嚩阿那囉他鉢囉舍摩儞');
      expect(mayuri.verses[0].tangChinese).toContain('薩嚩怛囉阿鉢囉底訶帝');

      const vajra = byId.get('vajravidarana-dharani')!;
      expect(vajra.verses[0].tangChinese).toContain('尼攞嚩日囉蘇嚩日囉耶');

      const ekaksara = byId.get('ekaksara-usnisacakra-mantra')!;
      expect(ekaksara.authoritativeSource.crossRefs.polyglottaVids).toBeUndefined();
      expect(ekaksara.summaryZh).not.toContain('vid=685');

      const bijaById = new Map(CURATED_SEED_SYLLABLES.map((b) => [b.id, b]));
      expect(bijaById.get('bija-dhih')!.kukaiT84Note).toContain('金剛頂經曼殊室利菩薩五字心陀羅尼品');
      expect(bijaById.get('bija-dhih')!.kukaiT84Note).not.toContain('文殊五字瑜伽');

      const krim = bijaById.get('bija-krim')!;
      expect(krim.kukaiT84Note).not.toContain('悉曇字記');
      expect(krim.deity).toContain('Kālī');
      expect(krim.aksaraMukhaMeaning).toContain('hūṃ');

      const klim = bijaById.get('bija-klim')!;
      expect(klim.kukaiT84Note).not.toContain('瑜祇經');
      expect(klim.deity).toContain('Kāma');
      expect(klim.aksaraMukhaMeaning).toContain('hūṃ');
      expect(klim.aksaraMukhaMeaning).toContain('hrīḥ');
    });
  });

  describe('2. Categories, Registry & Corpus Stats Integrity', () => {
    it('fixes Siddhaṃ bhrūṃ (bha U+115A5), dhāraṇī (ī U+115B1), T16n0665 title, and XML count', () => {
      const cat12 = DHARANI_CATEGORIES.find((c) => c.id === 'global-12db-canon')!;
      expect(cat12.bijaSiddham).toBe('𑖥𑖿𑖨𑖳𑖼');
      expect(cat12.bijaSiddham.codePointAt(0)).toBe(0x115a5);

      const regSrc = fs.readFileSync(path.join(ROOT, 'src/data/unifiedCorpusRegistry.ts'), 'utf8');
      expect(regSrc).toContain("sanskritIast: 'dhāraṇī (धारणी)'");
      expect(regSrc).toContain("siddhamUnicode: '𑖠𑖯𑖨𑖜𑖱'");
      expect(regSrc).not.toContain("siddhamUnicode: '𑖠𑖯𑖨𑖜𑖰'");
      expect(regSrc).toContain("T09n0262: { workTitle: '妙法蓮華經陀羅尼品第二十六', fanqieNoteCount: 14, ttAlignmentCount: 132 }");
      expect(regSrc).toContain("T16n0665: { workTitle: '金光明最勝王經', fanqieNoteCount: 92 }");
      expect(regSrc).not.toContain("T16n0665: { workTitle: '合部金光明經'");

      expect(CORPUS_AUTHORITATIVE_STATS.cbetaDownloadedXmlCount).toBe(19);
    });
  });

  describe('3. Core Text Alignment, HTML Entity Decoding & Mixed Provenance', () => {
    it('locateSpan handles astral CJK Ext-B characters without splitting UTF-16 surrogate pairs', () => {
      const target = '虎𤙖都嚧雍。阿鼻詵左睹𤚥';
      const span = locateSpan(hanUnits('虎𤙖'), hanUnits(target), 2);
      expect(span).not.toBeNull();
      const sliced = target.slice(span!.start, span!.end);
      expect(sliced).toBe('虎𤙖');
      // Verify full surrogate pair preserved (no lone high surrogate)
      expect(sliced.charCodeAt(sliced.length - 1)).toBe('𤙖'.charCodeAt(1));
    });

    it('htmlToText decodes common GRETIL named entities and rejects UTF-16 surrogate codepoints', () => {
      const out = htmlToText('<p>Sūtra &mdash; &ldquo;Oṃ&rdquo; &ndash; &hellip; &copy; &#55296; &#x11580;</p>');
      expect(out).toContain('—');
      expect(out).toContain('“Oṃ”');
      expect(out).toContain('–');
      expect(out).toContain('…');
      expect(out).toContain('©');
      expect(out).toContain('&#55296;');
      expect(out).toContain('𑖀');
      expect(out).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    });

    it('resolveVerseMixedSegments preserves db-original provenance on non-akṣara mixed fields', () => {
      const v: DharaniVerse = {
        id: 'db1-fangshan-mixed-test',
        index: 1,
        iast: 'namo ratnatrayāya',
        classicalTranslitZh: '南無喝囉怛那哆囉夜耶',
        modernPhoneticZh: '那摩 喇特那 特喇呀呀',
        meaningZh: '归命三宝',
        meaningEn: 'Homage to the Triple Gem',
        words: [],
        originalIastTokens: ['na', 'mo'],
        fieldSources: {
          iast: 'mixed',
          siddham: 'mixed',
          devanagari: 'mixed',
          classicalTranslitZh: 'mixed',
          modernPhoneticZh: 'mixed',
          meaningZh: 'mixed',
          meaningEn: 'mixed',
          ipa: 'derived-reference',
          prosody: 'derived-reference',
          words: 'mixed',
        },
      };
      for (const field of ['classicalTranslitZh', 'modernPhoneticZh', 'meaningZh', 'meaningEn'] as const) {
        const segs = resolveVerseMixedSegments(v, field);
        expect(segs).toHaveLength(1);
        expect(segs[0].origin).toBe('db-original');
      }
    });
  });

  describe('4. Wiki-Link Engines Precision (Zero False-Positive Cross-Bleed)', () => {
    const gretilHeart = makeSyntheticEntry({
      id: 'canonical-gretil-prajnaparamita-hrdaya',
      categoryId: 'gretil-canonical',
      titleZh: '【梵本原典】般若波羅蜜多心經',
      titleSanskritIast: 'Prajñāpāramitāhṛdaya',
      taishoNo: 'T08n0251',
      verses: [
        {
          id: 'heart-v1',
          index: 1,
          iast: 'tadyathā oṃ gate gate pāragate pārasaṃgate bodhi svāhā',
          classicalTranslitZh: '怛姪他唵揭帝揭帝般羅揭帝般羅僧揭帝菩提莎婆訶',
          modernPhoneticZh: '',
          meaningZh: '',
          meaningEn: '',
          words: [],
          fieldSources: {
            iast: 'db-original',
            siddham: 'derived-reference',
            devanagari: 'derived-reference',
            classicalTranslitZh: 'db-original',
            modernPhoneticZh: 'derived-reference',
            ipa: 'derived-reference',
            prosody: 'derived-reference',
            meaningZh: 'derived-reference',
            meaningEn: 'derived-reference',
            words: 'derived-reference',
          },
        },
      ],
      provenance: { databaseId: 'gretil_canon', cbetaId: 'T08n0251', editionCitation: 'GRETIL' },
    });

    const gretilVajra = makeSyntheticEntry({
      id: 'canonical-gretil-vajravidarana',
      categoryId: 'gretil-canonical',
      titleZh: '【梵本原典】佛說金剛摧碎陀羅尼',
      titleSanskritIast: 'Vajravidāraṇā-nāma-dhāraṇī',
      taishoNo: 'T21n1416',
      verses: [
        {
          id: 'vv-v1',
          index: 1,
          iast: 'namaś caṇḍavajrapāṇaye tadyathā oṃ trūṭa trūṭa troṭaya',
          classicalTranslitZh: '南無室戰拏嚩日囉播拏曳怛姪他唵咄嚕吒咄嚕吒',
          modernPhoneticZh: '',
          meaningZh: '',
          meaningEn: '',
          words: [],
          fieldSources: {
            iast: 'db-original',
            siddham: 'derived-reference',
            devanagari: 'derived-reference',
            classicalTranslitZh: 'db-original',
            modernPhoneticZh: 'derived-reference',
            ipa: 'derived-reference',
            prosody: 'derived-reference',
            meaningZh: 'derived-reference',
            meaningEn: 'derived-reference',
            words: 'derived-reference',
          },
        },
      ],
      provenance: { databaseId: 'gretil_canon', cbetaId: 'T21n1416', editionCitation: 'GRETIL' },
    });

    const gretilMarici = makeSyntheticEntry({
      id: 'canonical-gretil-marici-dharani',
      categoryId: 'gretil-canonical',
      titleZh: '【梵本原典】佛說摩利支天菩薩陀羅尼經',
      titleSanskritIast: 'Āryamārīcīnāmadhāraṇī',
      taishoNo: 'T21n1255a',
      verses: [
        {
          id: 'marici-v1',
          index: 1,
          iast: 'tadyathā oṃ arkamasi markamasi antardhānamasi svāhā',
          classicalTranslitZh: '怛姪他唵遏迦摩私末迦摩私安怛陀那摩私娑嚩訶',
          modernPhoneticZh: '',
          meaningZh: '',
          meaningEn: '',
          words: [],
          fieldSources: {
            iast: 'db-original',
            siddham: 'derived-reference',
            devanagari: 'derived-reference',
            classicalTranslitZh: 'db-original',
            modernPhoneticZh: 'derived-reference',
            ipa: 'derived-reference',
            prosody: 'derived-reference',
            meaningZh: 'derived-reference',
            meaningEn: 'derived-reference',
            words: 'derived-reference',
          },
        },
      ],
      provenance: { databaseId: 'gretil_canon', cbetaId: 'T21n1255a', editionCitation: 'GRETIL' },
    });

    const db17Vajradhara = makeSyntheticEntry({
      id: 'db17-s002',
      titleZh: '成就法鬘 第2法 · Visamayarājakalpoktā vajradharasaṃgītā stutiḥ',
      titleSanskritIast: 'Visamayarājakalpoktā vajradharasaṃgītā stutiḥ',
      verses: [
        {
          id: 'db17-s002-v1',
          index: 1,
          iast: 'oṃ vajradhara hūṃ svāhā',
          classicalTranslitZh: '',
          modernPhoneticZh: '',
          meaningZh: '',
          meaningEn: '',
          words: [],
          fieldSources: {
            iast: 'db-original',
            siddham: 'derived-reference',
            devanagari: 'derived-reference',
            classicalTranslitZh: 'derived-reference',
            modernPhoneticZh: 'derived-reference',
            ipa: 'derived-reference',
            prosody: 'derived-reference',
            meaningZh: 'derived-reference',
            meaningEn: 'derived-reference',
            words: 'derived-reference',
          },
        },
      ],
      provenance: { databaseId: 'db17_sadhanamala', editionCitation: 'Sādhanamālā #2' },
    });

    const miniCorpus = [gretilHeart, gretilVajra, gretilMarici, db17Vajradhara];

    it('mantraWikiLinkEngine blocks Heart Sūtra bleed on 十一面神呪心經, Vajrakumāra bleed on Vajravidāraṇā, and Sādhanamālā cross-bleed', () => {
      const ekLinks = findSanskritLinksForParagraph({
        paragraphText: '怛姪他唵達囉達囉地利地利吐露吐露',
        headingAbove: '十一面神呪心經',
        sourceCbetaId: 'T20n1071',
        sourceTitle: '十一面神呪心經',
        allEntries: miniCorpus,
      });
      expect(ekLinks.some((l) => l.targetEntry.id === gretilHeart.id)).toBe(false);

      const vkLinks = findSanskritLinksForParagraph({
        paragraphText: '唵阿蜜哩帝吽癹吒',
        headingAbove: '聖迦抳忿怒金剛童子菩薩成就儀軌經',
        sourceCbetaId: 'T21n1222A',
        sourceTitle: '聖迦抳忿怒金剛童子菩薩成就儀軌經',
        allEntries: miniCorpus,
      });
      expect(vkLinks.some((l) => l.targetEntry.id === gretilVajra.id)).toBe(false);

      const vvLinks = findSanskritLinksForParagraph({
        paragraphText: '南無室戰拏嚩日囉播拏曳怛姪他唵咄嚕吒咄嚕吒',
        headingAbove: '金剛摧碎陀羅尼',
        sourceCbetaId: 'T21n1416',
        sourceTitle: '金剛摧碎陀羅尼',
        allEntries: miniCorpus,
      });
      expect(vvLinks.some((l) => l.targetEntry.id === gretilVajra.id)).toBe(true);

      const bl = findBacklinksForSanskritEntry(db17Vajradhara, miniCorpus, []);
      expect(bl.some((b) => b.id === gretilMarici.id)).toBe(false);

      // Boundary-safe 地天: SAT Zuzō iconography entry `db23-zuzo-zuzo-09-r91` links to DB15 Pṛthivī,
      // while unrelated prose/headings containing 天地 / 大地天人 / 大地天龙八部 must NOT falsely link!
      const db15Prthivi = makeSyntheticEntry({
        id: 'db15-jp-shingon-12deva-prthivi-long',
        titleZh: '堅牢地天心真言（《堅牢地天儀軌》長咒・日本東密悉曇對勘）',
        titleSanskritIast: 'Dṛḍha-pṛthivī-devatā Mahā-hṛdaya-mantra (T21n1286)',
        taishoNo: 'T21n1286',
        verses: [
          {
            id: 'prthivi-v1',
            index: 1,
            iast: 'namaḥ samantabuddhānāṃ | oṃ prabharatne śrī samanta adha adha ado ado pṛthivī pṛthivīye svāhā',
            classicalTranslitZh: '曩莫三曼多母馱南唵鉢羅婆囉怛儞設哩三曼多阿馱阿馱阿豆阿豆比里底毘比里底毘曳莎訶',
            modernPhoneticZh: '',
            meaningZh: '',
            meaningEn: '',
            words: [],
            fieldSources: {
              iast: 'db-original',
              siddham: 'db-original',
              devanagari: 'derived-reference',
              classicalTranslitZh: 'db-original',
              modernPhoneticZh: 'derived-reference',
              ipa: 'derived-reference',
              prosody: 'derived-reference',
              meaningZh: 'derived-reference',
              meaningEn: 'derived-reference',
              words: 'derived-reference',
            },
          },
        ],
        provenance: { databaseId: 'db15_shingon_visiblemantra', cbetaId: 'T21n1286', editionCitation: 'DB15' },
      });
      const corpusWithPrthivi = [...miniCorpus, db15Prthivi];

      const ditenIcon = makeSyntheticEntry({
        id: 'db23-zuzo-zuzo-09-r91',
        titleZh: '地天（SAT大正图像部 巻09）',
        sutraSourceZh: '大正新脩大藏经图像部 巻09 · 地天',
        verses: [],
        provenance: {
          databaseId: 'db23_sat_iconography_hbg',
          editionCitation: 'SAT Zuzō Vol. 09',
          rawSnippet: '【SAT大正图像部 巻09】地天\n代表诸尊/图目：地天',
        },
      });
      const ditenLinks = findSanskritLinksForEntry(ditenIcon, corpusWithPrthivi, 4);
      expect(ditenLinks.some((l) => l.targetEntry.id === db15Prthivi.id)).toBe(true);

      const proseFalsePos = findSanskritLinksForParagraph({
        paragraphText: '爾時十方大地天人阿修羅一切天地神祇聞佛所說皆大歡喜',
        headingAbove: '天地感應大地天人品',
        sourceCbetaId: 'T01n0001',
        sourceTitle: '長阿含經大地天龍八部記',
        allEntries: corpusWithPrthivi,
      });
      expect(proseFalsePos.some((l) => l.targetEntry.id === db15Prthivi.id)).toBe(false);
    });

    it('meritWikiLinkEngine fixes Pali clusters (no N26n0009/N26n0011), Ratnolkā (no T21n1341), and Kurukullā (no Hevajra bleed)', () => {
      const v2 = readGzJson<MeritsIndexPayload>('public/corpus/merits-index-v2.json.gz');

      const kp5 = makeSyntheticEntry({
        id: 'db30-sc-kp5',
        titleZh: '《大吉祥經》（小誦5）',
        titleSanskritIast: 'Maṅgalasutta',
        provenance: { databaseId: 'db30_pali_paritta', editionCitation: 'SuttaCentral kp5' },
      });
      const kp5Links = findMeritWikiLinksForEntry({ entry: kp5, meritIndex: v2 });
      expect(kp5Links.map((l) => l.targetCanonId)).toEqual(['N26n0008']);

      const kp9 = makeSyntheticEntry({
        id: 'db30-sc-kp9',
        titleZh: '《應作慈愛經》（小誦9）',
        titleSanskritIast: 'Karaṇīyamettasutta',
        provenance: { databaseId: 'db30_pali_paritta', editionCitation: 'SuttaCentral kp9' },
      });
      const kp9Links = findMeritWikiLinksForEntry({ entry: kp9, meritIndex: v2 });
      expect(kp9Links.some((l) => l.targetCanonId === 'N26n0011')).toBe(false);
      expect(kp9Links.some((l) => l.targetCanonId === 'N26n0008')).toBe(true);
      expect(kp9Links.some((l) => l.targetCanonId === 'N05n0003')).toBe(true);

      const ratnolka = makeSyntheticEntry({
        id: 'db4-84000-ratnolka-test',
        titleZh: 'Ratnolkādhāraṇī (TOH145)',
        titleSanskritIast: 'Ratnolkādhāraṇī',
        provenance: { databaseId: 'db4_84000', editionCitation: '84000 Toh 145' },
      });
      const ratLinks = findMeritWikiLinksForEntry({ entry: ratnolka, meritIndex: v2 });
      expect(ratLinks[0]?.targetCanonId).toBe('T10n0299');
      expect(ratLinks.some((l) => l.targetCanonId === 'T21n1341')).toBe(false);

      const kurukulla = makeSyntheticEntry({
        id: 'db17-s171',
        titleZh: '成就法鬘 第171法 · Kurukullāsādhana',
        titleSanskritIast: 'Kurukullāsādhana',
        provenance: { databaseId: 'db17_sadhanamala', editionCitation: 'Sādhanamālā #171' },
      });
      const kkLinks = findMeritWikiLinksForEntry({ entry: kurukulla, meritIndex: v2 });
      expect(kkLinks.some((l) => l.targetCanonId === 'T18n0892')).toBe(false);
    });
  });

  describe('5. Cleaned Merits Bundles (v2, catalog-patch & v1)', () => {
    const v2 = readGzJson<MeritsIndexPayload>('public/corpus/merits-index-v2.json.gz');
    const patch = readGzJson<MeritsCatalogPatchPayload>('public/corpus/merits-catalog-patch.json.gz');
    const v1 = readGzJson<MeritsIndexPayload>('public/corpus/merits-index-v1.json.gz');

    it('merits-index-v2.json.gz eliminates prompt-example leakage, numeral errors, non-Buddhist genres, bylines & duplicates', () => {
      // 1. Zero 僧伽吒法义 leakage in the 5 affected scriptures
      for (const k of ['canon:T01n0034', 'canon:T01n0005', 'canon:T04n0194', 'canon:T11n0312', 'canon:T20n1045b']) {
        expect(JSON.stringify(v2.entries[k])).not.toContain('僧伽吒');
      }
      // In MERIT-SPEC v4.0, T01n0034 (法海經 — Āgama ocean-metaphor vinaya discourse) is
      // classified hasMerits=false with 0 leakage (or if positive, must describe 法海 rather than 僧伽吒).
      const t34 = v2.entries['canon:T01n0034'];
      expect(!t34.hasMerits || (t34.summaryZh || '').includes('法海') || (t34.summaryZh || '').includes('僧法')).toBe(true);

      // 2. GRETIL numeral & spell-quote fixes
      const kv = v2.entries['canonical-gretil-karandavyuha'];
      expect(kv.summaryZh).toContain('八万四千法蕴');
      expect(kv.summaryZh).toContain('一百零八三昧');
      expect(kv.summaryZh).not.toContain('四万八千');
      expect(kv.summaryZh).not.toContain('八十一');

      const gm = v2.entries['canonical-gretil-grahamatrka'];
      expect(gm.summaryZh).toContain('九十九年');
      expect(gm.summaryZh).not.toContain('九十岁');

      const mp = v2.entries['canonical-gretil-mahapratisara'];
      expect(mp.hasMerits).toBe(false);
      expect(mp.evidenceQuotes).toEqual([]);

      // 3. Non-Buddhist texts reclassified to rule-non-merit-genre
      for (const k of [
        'canon:T54n2140',
        'canon:T54n2141A',
        'canon:T54n2141B',
        'canon:T54n2142',
        'canon:T54n2144',
        'canon:F29n1098',
        'canon:F29n1099',
        'canon:B28n0158',
      ]) {
        expect(v2.entries[k].hasMerits).toBe(false);
        expect(v2.entries[k].provenance).toBe('rule-non-merit-genre');
        expect(patch.entries[k]).toBeUndefined();
      }

      // 4. Zero translator bylines in sectionHeading & zero duplicate verbatim quotes within any entry
      let bylines = 0;
      let dups = 0;
      let withMerits = 0;
      let verifiedQuotes = 0;
      for (const prof of Object.values(v2.entries)) {
        if (prof.hasMerits) withMerits++;
        const seen = new Set<string>();
        for (const q of prof.evidenceQuotes || []) {
          if (q.verified) verifiedQuotes++;
          if (q.sectionHeading && isTranslatorBylineHeading(q.sectionHeading)) bylines++;
          const qt = (q.quote || '').trim();
          if (qt) {
            if (seen.has(qt)) dups++;
            seen.add(qt);
          }
        }
      }
      expect(bylines).toBe(0);
      expect(dups).toBe(0);

      // 5. Exact v2.stats & catalog-patch parity
      expect(v2.stats?.totalProcessed).toBe(Object.keys(v2.entries).length);
      expect(v2.stats?.withMeritsCount).toBe(withMerits);
      expect(v2.stats?.verifiedQuoteCount).toBe(verifiedQuotes);
      expect(Object.keys(patch.entries).length).toBe(withMerits);
      expect(patch.entries['canonical-gretil-karandavyuha']?.s).toBe(kv.summaryZh);
    });

    it('merits-index-v1.json.gz has zero paraIndex<0 quotes, zero word-salad quotes, zero 0-quote hasMerits, and exact stats', () => {
      let badPidx = 0;
      let salad = 0;
      let zeroQuoteHasMerits = 0;
      let withMerits = 0;
      let verifiedQuotes = 0;
      for (const prof of Object.values(v1.entries)) {
        if (prof.hasMerits) {
          withMerits++;
          if (!prof.evidenceQuotes || prof.evidenceQuotes.length === 0) zeroQuoteHasMerits++;
        }
        for (const q of prof.evidenceQuotes || []) {
          if (q.verified) verifiedQuotes++;
          if (typeof q.paraIndex !== 'number' || q.paraIndex < 0) badPidx++;
          if (q.quote.includes('·') && /折叠皮肤|最上真言离言说|清净离诸尘垢/.test(q.quote)) salad++;
        }
      }
      expect(badPidx).toBe(0);
      expect(salad).toBe(0);
      expect(zeroQuoteHasMerits).toBe(0);
      expect(v1.stats?.withMeritsCount).toBe(withMerits);
      expect(v1.stats?.verifiedQuoteCount).toBe(verifiedQuotes);
    });
  });
});
