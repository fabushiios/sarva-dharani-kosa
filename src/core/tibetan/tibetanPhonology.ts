/**
 * src/core/tibetan/tibetanPhonology.ts
 *
 * Classical / Lhasa liturgical Tibetan syllable parser, EWTS/Wylie transliterator,
 * Sanskrit-in-Tibetan mantra detector, Chinese phonetic guide generator, IPA+tone,
 * and strict 1-to-1 single-nucleus IAST TTS mapper for the 48kHz neural chanting engine.
 */

import { analyzeSanskritProsody } from '../sanskrit/prosody';
import { normalizeTibetanUnicode } from './tibetanTextCleaner';

export interface TibetanSyllableAnalysis {
  index: number; // 1-based syllable index
  tibetan: string; // exact syllable grapheme without trailing punctuation/tsheg
  trailingMark: string; // '་' | '།' | '། །' | '' for faithful visual rendering
  leadingMark: string; // e.g. '༄༅། །' attached to first syllable if present
  wylie: string; // accurate EWTS / Wylie (e.g. 'dkon', 'mchog', 'gsum')
  phoneticLatin: string; // readable THL/Lhasa liturgical pronunciation (e.g. 'kön', 'chok', 'sum')
  phoneticZh: string; // accurate Chinese phonetic approximation ('贡', '却', '松', '扎', '西')
  ipa: string; // IPA with tone mark (e.g. 'kǿn', 'tɕʰòk', 'súm')
  tone: 'high' | 'low';
  ttsIast: string; // STRICTLY 1-vowel-nucleus token compatible with analyzeSanskritProsody & 52-phone TTS
  isSanskritLoan: boolean;
}

export interface TibetanVerseEnrichment {
  diplomaticOriginal: string;
  tibetanPhoneticLatin: string;
  tibetanWylie: string;
  tibetanTtsIast: string;
  modernPhoneticZh: string;
  syllables: TibetanSyllableAnalysis[];
}

interface TibetanStack {
  raw: string;
  base: string; // main Unicode consonant U+0F40..U+0F6C
  subjoined: string[]; // normalized to base consonant chars U+0F40..U+0F6C
  vowels: string[]; // U+0F71..U+0F81 marks
  anusvara: '' | 'ṃ' | 'm̐';
  visarga: boolean;
  virama: boolean;
}

// ============================================================================
// Tibetan Unicode Tables
// ============================================================================

const BASE_TO_EWTS: Record<string, string> = {
  '\u0F40': 'k',
  '\u0F41': 'kh',
  '\u0F42': 'g',
  '\u0F44': 'ng',
  '\u0F45': 'c',
  '\u0F46': 'ch',
  '\u0F47': 'j',
  '\u0F49': 'ny',
  '\u0F4A': 'T',
  '\u0F4B': 'Th',
  '\u0F4C': 'D',
  '\u0F4E': 'N',
  '\u0F4F': 't',
  '\u0F50': 'th',
  '\u0F51': 'd',
  '\u0F53': 'n',
  '\u0F54': 'p',
  '\u0F55': 'ph',
  '\u0F56': 'b',
  '\u0F58': 'm',
  '\u0F59': 'ts',
  '\u0F5A': 'tsh',
  '\u0F5B': 'dz',
  '\u0F5D': 'w',
  '\u0F5E': 'zh',
  '\u0F5F': 'z',
  '\u0F60': "'",
  '\u0F61': 'y',
  '\u0F62': 'r',
  '\u0F63': 'l',
  '\u0F64': 'sh',
  '\u0F65': 'Sh',
  '\u0F66': 's',
  '\u0F67': 'h',
  '\u0F68': 'a',
  '\u0F6A': 'r', // fixed-form RA
};

const BASE_TO_SKT: Record<string, string> = {
  '\u0F40': 'k',
  '\u0F41': 'kh',
  '\u0F42': 'g',
  '\u0F44': 'ṅ',
  '\u0F45': 'c',
  '\u0F46': 'ch',
  '\u0F47': 'j',
  '\u0F49': 'ñ',
  '\u0F4A': 'ṭ',
  '\u0F4B': 'ṭh',
  '\u0F4C': 'ḍ',
  '\u0F4E': 'ṇ',
  '\u0F4F': 't',
  '\u0F50': 'th',
  '\u0F51': 'd',
  '\u0F53': 'n',
  '\u0F54': 'p',
  '\u0F55': 'ph',
  '\u0F56': 'b',
  '\u0F58': 'm',
  '\u0F59': 'c',
  '\u0F5A': 'ch',
  '\u0F5B': 'j',
  '\u0F5D': 'v',
  '\u0F5E': 'ś',
  '\u0F5F': 'z',
  '\u0F60': '',
  '\u0F61': 'y',
  '\u0F62': 'r',
  '\u0F63': 'l',
  '\u0F64': 'ś',
  '\u0F65': 'ṣ',
  '\u0F66': 's',
  '\u0F67': 'h',
  '\u0F68': '',
  '\u0F6A': 'r',
};

const VOWEL_TO_EWTS: Record<string, string> = {
  '\u0F71': 'A',
  '\u0F72': 'i',
  '\u0F74': 'u',
  '\u0F7A': 'e',
  '\u0F7B': 'ai',
  '\u0F7C': 'o',
  '\u0F7D': 'au',
  '\u0F80': '-i',
};

const SUBJOINED_TO_BASE: Record<string, string> = {
  '\u0F90': '\u0F40',
  '\u0F91': '\u0F41',
  '\u0F92': '\u0F42',
  '\u0F94': '\u0F44',
  '\u0F95': '\u0F45',
  '\u0F96': '\u0F46',
  '\u0F97': '\u0F47',
  '\u0F99': '\u0F49',
  '\u0F9A': '\u0F4A',
  '\u0F9B': '\u0F4B',
  '\u0F9C': '\u0F4C',
  '\u0F9E': '\u0F4E',
  '\u0F9F': '\u0F4F',
  '\u0FA0': '\u0F50',
  '\u0FA1': '\u0F51',
  '\u0FA3': '\u0F53',
  '\u0FA4': '\u0F54',
  '\u0FA5': '\u0F55',
  '\u0FA6': '\u0F56',
  '\u0FA8': '\u0F58',
  '\u0FA9': '\u0F59',
  '\u0FAA': '\u0F5A',
  '\u0FAB': '\u0F5B',
  '\u0FAD': '\u0F5D',
  '\u0FAE': '\u0F5E',
  '\u0FAF': '\u0F5F',
  '\u0FB0': '\u0F60',
  '\u0FB1': '\u0F61',
  '\u0FB2': '\u0F62',
  '\u0FB3': '\u0F63',
  '\u0FB4': '\u0F64',
  '\u0FB5': '\u0F65',
  '\u0FB6': '\u0F66',
  '\u0FB7': '\u0F67',
  '\u0FB8': '\u0F68',
  '\u0FBA': '\u0F5D',
  '\u0FBB': '\u0F61',
  '\u0FBC': '\u0F62',
};

const TIBETAN_PREFIXES = new Set(['\u0F42', '\u0F51', '\u0F56', '\u0F58', '\u0F60']); // ག ད བ མ འ
const TIBETAN_SUFFIXES = new Set([
  '\u0F42', '\u0F44', '\u0F51', '\u0F53', '\u0F56', '\u0F58', '\u0F60', '\u0F62', '\u0F63', '\u0F66',
]); // ག ང ད ན བ མ འ ར ལ ས
const TIBETAN_POST_SUFFIXES = new Set(['\u0F66', '\u0F51']); // ས ད
const SANSKRIT_ONLY_BASES = new Set(['\u0F4A', '\u0F4B', '\u0F4C', '\u0F4E', '\u0F65']); // ཊ ཋ ཌ ཎ ཥ
const VOICED_LOW_BARE = new Set([
  '\u0F42', '\u0F47', '\u0F51', '\u0F56', '\u0F5B', '\u0F5E', '\u0F5F', '\u0F60', '\u0F61', '\u0F62', '\u0F63', '\u0F5D',
]); // ག ཇ ད བ ཛ ཞ ཟ འ ཡ ར ལ ཝ
const SONORANT_ROOTS = new Set(['\u0F44', '\u0F49', '\u0F53', '\u0F58', '\u0F61', '\u0F62', '\u0F63']); // ང ཉ ན མ ཡ ར ལ

// Valid native Tibetan stacked root combinations (`superscribed + root`)
const NATIVE_SUPERSCRIBED: Record<string, Set<string>> = {
  '\u0F62': new Set(['\u0F40', '\u0F42', '\u0F44', '\u0F47', '\u0F49', '\u0F4F', '\u0F51', '\u0F53', '\u0F56', '\u0F58', '\u0F59', '\u0F5B']),
  '\u0F63': new Set(['\u0F40', '\u0F42', '\u0F44', '\u0F45', '\u0F47', '\u0F4F', '\u0F51', '\u0F54', '\u0F56', '\u0F67']),
  '\u0F66': new Set(['\u0F40', '\u0F42', '\u0F44', '\u0F49', '\u0F4F', '\u0F51', '\u0F53', '\u0F54', '\u0F56', '\u0F58', '\u0F59']),
};

// Valid native Tibetan prefix + root combinations (for unambiguous disambiguation)
const NATIVE_PREFIX_ROOTS: Record<string, Set<string>> = {
  '\u0F42': new Set(['\u0F45', '\u0F49', '\u0F4F', '\u0F51', '\u0F53', '\u0F59', '\u0F5E', '\u0F5F', '\u0F61', '\u0F64', '\u0F66']),
  '\u0F51': new Set(['\u0F40', '\u0F42', '\u0F44', '\u0F54', '\u0F56', '\u0F58']),
  '\u0F56': new Set(['\u0F40', '\u0F42', '\u0F45', '\u0F4F', '\u0F51', '\u0F59', '\u0F5E', '\u0F5F', '\u0F64', '\u0F66', '\u0F62', '\u0F63']),
  '\u0F58': new Set(['\u0F41', '\u0F42', '\u0F44', '\u0F46', '\u0F47', '\u0F49', '\u0F50', '\u0F51', '\u0F53', '\u0F5A', '\u0F5B']),
  '\u0F60': new Set(['\u0F41', '\u0F42', '\u0F46', '\u0F47', '\u0F50', '\u0F51', '\u0F55', '\u0F56', '\u0F5A', '\u0F5B']),
};

const VALID_YA_SUB = new Set(['\u0F40', '\u0F41', '\u0F42', '\u0F54', '\u0F55', '\u0F56', '\u0F58']);
const VALID_RA_SUB = new Set([
  '\u0F40', '\u0F41', '\u0F42', '\u0F4F', '\u0F50', '\u0F51', '\u0F53', '\u0F54', '\u0F55', '\u0F56', '\u0F58', '\u0F64', '\u0F66', '\u0F67',
]);
const VALID_LA_SUB = new Set(['\u0F40', '\u0F42', '\u0F56', '\u0F5F', '\u0F62', '\u0F66']);

// ============================================================================
// High-Frequency Exact Overrides for Canonical Sanskrit Loans & Mantras
// ============================================================================

const EXACT_SYLLABLE_OVERRIDES: Record<
  string,
  {
    wylie: string;
    latin: string;
    zh: string;
    ipa: string;
    tone: 'high' | 'low';
    tts: string;
    skt?: boolean;
  }
> = {
  'ཨོཾ': { wylie: 'oM', latin: 'oṃ', zh: '嗡', ipa: 'óːm', tone: 'high', tts: 'oṃ', skt: true },
  'ཨོྃ': { wylie: 'oM~', latin: 'oṃ', zh: '嗡', ipa: 'óːm', tone: 'high', tts: 'oṃ', skt: true },
  'ཧཱུྃ': { wylie: 'hUM', latin: 'hūṃ', zh: '吽', ipa: 'húːm', tone: 'high', tts: 'hūṃ', skt: true },
  'ཧཱུཾ': { wylie: 'hUM', latin: 'hūṃ', zh: '吽', ipa: 'húːm', tone: 'high', tts: 'hūṃ', skt: true },
  'ཧུཾ': { wylie: 'huM', latin: 'huṃ', zh: '吽', ipa: 'húm', tone: 'high', tts: 'hūṃ', skt: true },
  'ཨཱཿ': { wylie: 'AH', latin: 'āḥ', zh: '阿', ipa: 'áːh', tone: 'high', tts: 'āḥ', skt: true },
  'ཧྲཱིཿ': { wylie: 'hrIH', latin: 'hrīḥ', zh: '舍利', ipa: 'hríːh', tone: 'high', tts: 'hrīḥ', skt: true },
  'ཕཊ': { wylie: 'phaT', latin: 'phaṭ', zh: '帕', ipa: 'pʰáʈ', tone: 'high', tts: 'phaṭ', skt: true },
  'སྭཱ': { wylie: 'swA', latin: 'svā', zh: '梭', ipa: 'swáː', tone: 'high', tts: 'svā', skt: true },
  'སྭ': { wylie: 'swa', latin: 'sva', zh: '梭', ipa: 'swá', tone: 'high', tts: 'sva', skt: true },
  'ཧཱ': { wylie: 'hA', latin: 'hā', zh: '哈', ipa: 'háː', tone: 'high', tts: 'hā', skt: true },
  'ཏྲི': { wylie: 'tri', latin: 'tri', zh: '帝', ipa: 'ʈí', tone: 'high', tts: 'tri', skt: true },
  'ཏྲཻ': { wylie: 'trai', latin: 'trai', zh: '帝', ipa: 'ʈái', tone: 'high', tts: 'trai', skt: true },
  'སྟི': { wylie: 'sti', latin: 'sti', zh: '谛', ipa: 'stí', tone: 'high', tts: 'sti', skt: true },
  'གཱ': { wylie: 'gA', latin: 'gā', zh: '伽', ipa: 'gáː', tone: 'low', tts: 'gā', skt: true },
  'ཐཱ': { wylie: 'thA', latin: 'thā', zh: '他', ipa: 'tʰáː', tone: 'high', tts: 'thā', skt: true },
  'ཤྲཱི': { wylie: 'shrI', latin: 'śrī', zh: '室利', ipa: 'ɕríː', tone: 'high', tts: 'śrī', skt: true },
  'ཙྪ': { wylie: 'ts+tsha', latin: 'tsha', zh: '擦', ipa: 'tsʰá', tone: 'high', tts: 'cha', skt: true },
  'ཛྲ': { wylie: 'dz+ra', latin: 'jra', zh: '杂', ipa: 'dʑrà', tone: 'low', tts: 'jra', skt: true },
  'ཏྣ': { wylie: 't+na', latin: 'tna', zh: '那', ipa: 'tná', tone: 'high', tts: 'tna', skt: true },
  'དྨ': { wylie: 'd+ma', latin: 'dma', zh: '玛', ipa: 'dmà', tone: 'low', tts: 'dma', skt: true },
  'དྨེ': { wylie: 'd+me', latin: 'dme', zh: '美', ipa: 'dmè', tone: 'low', tts: 'dme', skt: true },
  'དྡྷི': { wylie: 'd+dhi', latin: 'ddhi', zh: '地', ipa: 'ddʰì', tone: 'low', tts: 'ddhi', skt: true },
  'བྷྲཱུྃ': { wylie: 'bhrUM', latin: 'bhrūṃ', zh: '勃噜', ipa: 'bʰrùːm', tone: 'low', tts: 'bhrūṃ', skt: true },
  'ཏྲཱཾ': { wylie: 'trAM', latin: 'trāṃ', zh: '张', ipa: 'ʈáːm', tone: 'high', tts: 'trāṃ', skt: true },
  'ཎི': { wylie: 'Ni', latin: 'ṇi', zh: '尼', ipa: 'ɳì', tone: 'low', tts: 'ṇi', skt: true },
  'ཀྵ': { wylie: 'k+Sha', latin: 'kṣa', zh: '格沙', ipa: 'kʂá', tone: 'high', tts: 'kṣa', skt: true },
  'བཀྲ': { wylie: 'bkra', latin: 'ṭa', zh: '扎', ipa: 'ʈá', tone: 'high', tts: 'ṭa' },
  'ཤིས': { wylie: 'shis', latin: 'shi', zh: '西', ipa: 'ɕí', tone: 'high', tts: 'śi' },
  'དཀོན': { wylie: 'dkon', latin: 'kön', zh: '贡', ipa: 'kǿn', tone: 'high', tts: 'kon' },
  'མཆོག': { wylie: 'mchog', latin: 'chok', zh: '却', ipa: 'tɕʰók', tone: 'high', tts: 'chok' },
  'གསུམ': { wylie: 'gsum', latin: 'sum', zh: '松', ipa: 'súm', tone: 'high', tts: 'sum' },
  'ཚིགས': { wylie: 'tshigs', latin: 'tsik', zh: '齐', ipa: 'tsʰík', tone: 'high', tts: 'chik' },
  'བཅད': { wylie: 'bcad', latin: 'cé', zh: '杰', ipa: 'tɕé', tone: 'high', tts: 'ce' },
  'ཕྱག': { wylie: 'phyag', latin: 'chak', zh: '恰', ipa: 'tɕʰák', tone: 'high', tts: 'chak' },
  'འཚལ': { wylie: "'tshal", latin: 'tshel', zh: '策', ipa: 'tsʰél', tone: 'high', tts: 'chel' },
  'རྒྱ': { wylie: 'rgya', latin: 'gya', zh: '加', ipa: 'ɟà', tone: 'low', tts: 'gya' },
  'རྒྱལ': { wylie: 'rgyal', latin: 'gyel', zh: '杰', ipa: 'ɟèl', tone: 'low', tts: 'gyel' },
  'ཆོས': { wylie: 'chos', latin: 'chö', zh: '曲', ipa: 'tɕʰǿ', tone: 'high', tts: 'cho' },
  'རྗེ': { wylie: 'rje', latin: 'jé', zh: '杰', ipa: 'dʑè', tone: 'low', tts: 'je' },
  'བྱིན': { wylie: 'byin', latin: 'jin', zh: '金', ipa: 'tɕʰìn', tone: 'low', tts: 'jin' },
  'བརླབས': { wylie: 'brlabs', latin: 'lap', zh: '拉', ipa: 'láp', tone: 'high', tts: 'lap' },
  'བདུད': { wylie: 'bdud', latin: 'dü', zh: '度', ipa: 'dỳ', tone: 'low', tts: 'du' },
  'བགེགས': { wylie: 'bgegs', latin: 'gek', zh: '格', ipa: 'gèk', tone: 'low', tts: 'gek' },
  'དབང': { wylie: 'dbang', latin: 'wang', zh: '旺', ipa: 'wàŋ', tone: 'low', tts: 'vaṅ' },
  'དབུས': { wylie: 'dbus', latin: 'ü', zh: '郁', ipa: 'ý', tone: 'high', tts: 'u' },
  'དབྱངས': { wylie: 'dbyangs', latin: 'yang', zh: '央', ipa: 'jàŋ', tone: 'low', tts: 'yaṅ' },
  'སངས': { wylie: 'sangs', latin: 'sang', zh: '桑', ipa: 'sáŋ', tone: 'high', tts: 'saṅ' },
  'རྒྱས': { wylie: 'rgyas', latin: 'gyé', zh: '杰', ipa: 'ɟè', tone: 'low', tts: 'gye' },
  'སྐད': { wylie: 'skad', latin: 'ké', zh: '格', ipa: 'ké', tone: 'high', tts: 'ke' },
  'བོད': { wylie: 'bod', latin: 'bö', zh: '博', ipa: 'bø̀', tone: 'low', tts: 'bo' },
  'རྫོགས': { wylie: 'rdzogs', latin: 'dzok', zh: '佐', ipa: 'dzòk', tone: 'low', tts: 'jok' },
  'བསྒྱུར': { wylie: 'bsgyur', latin: 'gyur', zh: '久', ipa: 'ɟùr', tone: 'low', tts: 'gyur' },
  'སྟེ': { wylie: 'ste', latin: 'té', zh: '德', ipa: 'té', tone: 'high', tts: 'te' },
  'བདེན': { wylie: 'bden', latin: 'den', zh: '敦', ipa: 'dèn', tone: 'low', tts: 'den' },
  'བླ': { wylie: 'bla', latin: 'la', zh: '拉', ipa: 'lá', tone: 'high', tts: 'la' },
  'བློ': { wylie: 'blo', latin: 'lo', zh: '洛', ipa: 'ló', tone: 'high', tts: 'lo' },
  'བློས': { wylie: 'blos', latin: 'lö', zh: '洛', ipa: 'lǿ', tone: 'high', tts: 'lo' },
  'མཛད': { wylie: 'mdzad', latin: 'dzé', zh: '贼', ipa: 'dzè', tone: 'low', tts: 'je' },
  'ལྷ': { wylie: 'lha', latin: 'lha', zh: '拉', ipa: 'l̥á', tone: 'high', tts: 'lha' },
  'གྲུབ': { wylie: 'grub', latin: 'ḍup', zh: '竹', ipa: 'ɖùp', tone: 'low', tts: 'ḍup' },
  'འགྲུབ': { wylie: "'grub", latin: 'ḍup', zh: '竹', ipa: 'ɖùp', tone: 'low', tts: 'ḍup' },
  'དཔལ': { wylie: 'dpal', latin: 'pel', zh: '贝', ipa: 'pél', tone: 'high', tts: 'pel' },
  'སྤྱན': { wylie: 'spyan', latin: 'cen', zh: '坚', ipa: 'tɕén', tone: 'high', tts: 'cen' },
  'སྔོ': { wylie: 'sngo', latin: 'ngo', zh: '俄', ipa: 'ŋó', tone: 'high', tts: 'ṅo' },
  'སྡུག': { wylie: 'sdug', latin: 'duk', zh: '度', ipa: 'dùk', tone: 'low', tts: 'duk' },
  'བསྔལ': { wylie: 'bsngal', latin: 'ngel', zh: '鄂', ipa: 'ŋél', tone: 'high', tts: 'ṅel' },
  'སྙིང': { wylie: 'snying', latin: 'nying', zh: '宁', ipa: 'ɲíŋ', tone: 'high', tts: 'ñiṅ' },
  'རིན': { wylie: 'rin', latin: 'rin', zh: '仁', ipa: 'rìn', tone: 'low', tts: 'rin' },
  'ཆེན': { wylie: 'chen', latin: 'chen', zh: '钦', ipa: 'tɕʰén', tone: 'high', tts: 'chen' },
  'ཤོག': { wylie: 'shog', latin: 'shok', zh: '秀', ipa: 'ɕók', tone: 'high', tts: 'śok' },
  'ཞུ': { wylie: 'zhu', latin: 'shu', zh: '殊', ipa: 'ɕù', tone: 'low', tts: 'śu' },
  'ཟླ': { wylie: 'zla', latin: 'da', zh: '达', ipa: 'dà', tone: 'low', tts: 'da' },
  'བཞུགས': { wylie: 'bzhugs', latin: 'shuk', zh: '殊', ipa: 'ɕùk', tone: 'low', tts: 'śuk' },
  'བཞིན': { wylie: 'bzhin', latin: 'shin', zh: '信', ipa: 'ɕìn', tone: 'low', tts: 'śin' },
  'འདུན': { wylie: "'dun", latin: 'dün', zh: '顿', ipa: 'dỳn', tone: 'low', tts: 'dun' },
  'འཚོ': { wylie: "'tsho", latin: 'tsho', zh: '措', ipa: 'tsʰó', tone: 'high', tts: 'cho' },
  'མཁྱེན': { wylie: 'mkhyen', latin: 'khyen', zh: '钦', ipa: 'cʰén', tone: 'high', tts: 'khyen' },
  'གྱུར': { wylie: 'gyur', latin: 'gyur', zh: '久', ipa: 'ɟùr', tone: 'low', tts: 'gyur' },
  'མཚན': { wylie: 'mtshan', latin: 'tshen', zh: '参', ipa: 'tsʰén', tone: 'high', tts: 'chen' },
  'འཕེལ': { wylie: "'phel", latin: 'phel', zh: '佩', ipa: 'pʰél', tone: 'high', tts: 'phel' },
  'དགེ': { wylie: 'dge', latin: 'gé', zh: '格', ipa: 'gè', tone: 'low', tts: 'ge' },
  'འབར': { wylie: "'bar", latin: 'bar', zh: '巴', ipa: 'bàr', tone: 'low', tts: 'bar' },
  'དགྲ': { wylie: 'dgra', latin: 'ḍa', zh: '扎', ipa: 'ɖà', tone: 'low', tts: 'ḍa' },
  'སྐྱོན': { wylie: 'skyon', latin: 'kyön', zh: '炯', ipa: 'cǿn', tone: 'high', tts: 'kyon' },
  'སྐྱིད': { wylie: 'skyid', latin: 'kyi', zh: '吉', ipa: 'cí', tone: 'high', tts: 'kyi' },
  'བྲལ': { wylie: 'bral', latin: 'ḍel', zh: '哲', ipa: 'ɖèl', tone: 'low', tts: 'ḍel' },
  'ཚོགས': { wylie: 'tshogs', latin: 'tshok', zh: '措', ipa: 'tsʰók', tone: 'high', tts: 'chok' },
  'བསམ': { wylie: 'bsam', latin: 'sam', zh: '桑', ipa: 'sám', tone: 'high', tts: 'sam' },
  'རྟག': { wylie: 'rtag', latin: 'tak', zh: '达', ipa: 'ták', tone: 'high', tts: 'tak' },
  'གནས': { wylie: 'gnas', latin: 'né', zh: '内', ipa: 'né', tone: 'high', tts: 'ne' },
  'གནོད': { wylie: 'gnod', latin: 'nö', zh: '诺', ipa: 'nǿ', tone: 'high', tts: 'no' },
  'སྲུང': { wylie: 'srung', latin: 'sung', zh: '松', ipa: 'súŋ', tone: 'high', tts: 'suṅ' },
  'སྲས': { wylie: 'sras', latin: 'sé', zh: '色', ipa: 'sé', tone: 'high', tts: 'se' },
  'རྩི': { wylie: 'rtsi', latin: 'tsi', zh: '孜', ipa: 'tsí', tone: 'high', tts: 'ci' },
  'གཏན': { wylie: 'gtan', latin: 'ten', zh: '丹', ipa: 'tén', tone: 'high', tts: 'ten' },
  'སྟོན': { wylie: 'ston', latin: 'tön', zh: '敦', ipa: 'tǿn', tone: 'high', tts: 'ton' },
  'སྡེས': { wylie: 'sdes', latin: 'dé', zh: '德', ipa: 'dè', tone: 'low', tts: 'de' },
  'ལྡན': { wylie: 'ldan', latin: 'den', zh: '丹', ipa: 'dèn', tone: 'low', tts: 'den' },
  'བསྟན': { wylie: 'bstan', latin: 'ten', zh: '丹', ipa: 'tén', tone: 'high', tts: 'ten' },
  'བསྒྲུབ': { wylie: 'bsgrub', latin: 'ḍup', zh: '竹', ipa: 'ɖùp', tone: 'low', tts: 'ḍup' },
  'བསྒྲུབས': { wylie: 'bsgrubs', latin: 'ḍup', zh: '竹', ipa: 'ɖùp', tone: 'low', tts: 'ḍup' },
  'ཀུན': { wylie: 'kun', latin: 'kün', zh: '衮', ipa: 'kýn', tone: 'high', tts: 'kun' },
  'གྱི': { wylie: 'gyi', latin: 'gyi', zh: '吉', ipa: 'ɟì', tone: 'low', tts: 'gyi' },
  'གྱིས': { wylie: 'gyis', latin: 'gyi', zh: '吉', ipa: 'ɟì', tone: 'low', tts: 'gyi' },
  'ཀྱི': { wylie: 'kyi', latin: 'kyi', zh: '吉', ipa: 'cí', tone: 'high', tts: 'kyi' },
  'ཀྱིས': { wylie: 'kyis', latin: 'kyi', zh: '吉', ipa: 'cí', tone: 'high', tts: 'kyi' },
  'ཡི': { wylie: 'yi', latin: 'yi', zh: '依', ipa: 'jì', tone: 'low', tts: 'yi' },
  'ཡིས': { wylie: 'yis', latin: 'yi', zh: '依', ipa: 'jì', tone: 'low', tts: 'yi' },
  'འི': { wylie: "'i", latin: 'i', zh: '依', ipa: 'ì', tone: 'low', tts: 'i' },
  'འོ': { wylie: "'o", latin: 'o', zh: '喔', ipa: 'ò', tone: 'low', tts: 'o' },
  'འང': { wylie: "'ang", latin: 'ang', zh: '昂', ipa: 'àŋ', tone: 'low', tts: 'aṅ' },
  'འམ': { wylie: "'am", latin: 'am', zh: '阿', ipa: 'àm', tone: 'low', tts: 'am' },
  'མེད': { wylie: 'med', latin: 'mé', zh: '美', ipa: 'mè', tone: 'low', tts: 'me' },
  'ནད': { wylie: 'nad', latin: 'né', zh: '内', ipa: 'nè', tone: 'low', tts: 'ne' },
  'དེས': { wylie: 'des', latin: 'dé', zh: '德', ipa: 'dè', tone: 'low', tts: 'de' },
  'བཅོམ': { wylie: 'bcom', latin: 'com', zh: '炯', ipa: 'tɕóm', tone: 'high', tts: 'com' },
  'བདེ': { wylie: 'bde', latin: 'dé', zh: '德', ipa: 'dè', tone: 'low', tts: 'de' },
  'མཁན': { wylie: 'mkhan', latin: 'khen', zh: '堪', ipa: 'kʰén', tone: 'high', tts: 'khen' },
  'ལེགས': { wylie: 'legs', latin: 'lek', zh: '雷', ipa: 'lèk', tone: 'low', tts: 'lek' },
};

// Chinese phonetic matrix covering (onsetKey, vowelBase, codaClass)
const ZH_SYLLABLE_TABLE: Record<string, string> = {
  // Pure vowels
  a: '阿', ā: '阿', i: '依', ī: '依', u: '乌', ū: '乌', e: '诶', é: '诶', o: '喔', ö: '额', ü: '郁',
  am: '昂', an: '安', ang: '昂', ak: '阿', ap: '阿', ar: '阿尔', al: '阿',
  im: '因', in: '因', ing: '英', ik: '依', ip: '依', ir: '伊尔', il: '依',
  um: '嗡', un: '温', ung: '翁', uk: '乌', up: '乌', ur: '乌尔', ul: '乌',
  em: '恩', en: '恩', eng: '嗯', ek: '厄', ep: '厄', er: '额', el: '额',
  om: '嗡', on: '温', ong: '嗡', ok: '奥', op: '奥', or: '奥', ol: '奥',
  // Core consonants (exact concise traditional Buddhist Tibetan transliterations)
  ka: '嘎', ki: '吉', ku: '古', ke: '格', ko: '果', kan: '甘', kang: '冈', kar: '嘎', kal: '格', kam: '甘', kak: '嘎', kap: '嘎',
  kon: '贡', kong: '贡', kok: '果', kop: '果', kor: '果', kol: '果', kun: '衮', kung: '贡', kuk: '古', kup: '古', kur: '古', kul: '古',
  ken: '根', keng: '根', kek: '格', kep: '格', ker: '格', kel: '格', kin: '金', king: '京', kik: '吉', kir: '吉', kil: '吉', kim: '金',
  kha: '卡', khi: '启', khu: '库', khe: '客', kho: '阔', khan: '坎', khang: '康', khar: '卡', khal: '客', kham: '坎',
  khon: '空', khong: '空', khok: '阔', khor: '阔', khun: '昆', khung: '空', khuk: '库', khen: '肯', khek: '客', khin: '钦',
  ga: '伽', gi: '吉', gu: '古', ge: '格', go: '果', gan: '甘', gang: '冈', gar: '嘎', gal: '格', gam: '甘', gak: '嘎', gap: '嘎',
  gon: '贡', gong: '贡', gok: '果', gor: '果', gol: '果', gun: '衮', gung: '贡', guk: '古', gup: '古', gur: '古', gul: '古',
  gen: '根', gek: '格', ger: '格', gel: '格', gin: '金', ging: '京', gik: '吉',
  kya: '甲', kyi: '吉', kyu: '久', kye: '杰', kyo: '觉', kyan: '坚', kyang: '江', kyon: '炯', kyun: '郡', kyok: '却', kyen: '坚', kyin: '金',
  khya: '恰', khyi: '启', khyu: '丘', khye: '切', khyo: '却', khyen: '钦', khyan: '千', khyang: '强',
  gya: '加', gyi: '吉', gyu: '久', gye: '杰', gyo: '觉', gyan: '坚', gyang: '江', gyon: '炯', gyun: '郡', gyur: '久', gyel: '杰', gyen: '坚',
  nga: '俄', ngi: '尼', ngu: '乌', nge: '鄂', ngo: '俄', ngan: '安', ngang: '昂', ngon: '贡', ngok: '果', ngel: '鄂', ngen: '恩', ngak: '俄',
  ca: '加', ci: '基', cu: '久', ce: '杰', co: '觉', can: '坚', cang: '江', cen: '坚', cel: '杰', cin: '金', cing: '京', cuk: '久', cun: '俊',
  cha: '恰', chi: '启', chu: '楚', che: '切', cho: '曲', chan: '阐', chang: '强', chen: '钦', chek: '切', chon: '群', chok: '却', chung: '穷', chun: '群', chul: '楚',
  ja: '佳', ji: '基', ju: '久', je: '杰', jo: '觉', jan: '坚', jang: '江', jen: '坚', jin: '金', jing: '京', jok: '却', jon: '炯', jung: '穷',
  nya: '尼亚', nyi: '尼', nyu: '纽', nye: '涅', nyo: '纽', nyan: '年', nyang: '酿', nyin: '宁', nying: '宁', nyon: '纽', nyen: '年',
  ta: '达', ti: '谛', tu: '度', te: '德', to: '多', tan: '丹', tang: '当', tar: '达', tal: '德', tam: '丹', tak: '达', tap: '达',
  ten: '丹', tek: '德', ter: '德', tel: '德', tin: '丁', ting: '丁', tik: '谛', tir: '谛', ton: '敦', tong: '东', tok: '多', tun: '顿', tung: '东', tuk: '度',
  tha: '他', thi: '提', thu: '图', the: '特', tho: '托', than: '坦', thang: '汤', thar: '塔', thal: '特', tham: '坦',
  then: '坦', thek: '特', thin: '亭', thok: '托', thon: '通', thong: '通', thun: '吞', thung: '通', thuk: '图', thup: '图',
  da: '达', di: '谛', du: '度', de: '德', do: '多', dan: '丹', dang: '当', dar: '达', dal: '德', dam: '丹', dak: '达', dap: '达',
  den: '丹', dek: '德', der: '德', del: '德', din: '丁', ding: '丁', dik: '谛', dir: '谛', don: '顿', dong: '东', dok: '多', dun: '顿', dung: '东', duk: '度', dup: '度',
  na: '那', ni: '尼', nu: '努', ne: '内', no: '诺', nan: '南', nang: '囊', nar: '纳', nal: '内', nam: '南', nak: '纳', nap: '纳',
  nen: '嫩', nek: '内', nel: '内', nin: '宁', ning: '宁', non: '农', nong: '农', nok: '诺', nun: '农', nung: '农', nuk: '努',
  pa: '巴', pi: '比', pu: '布', pe: '贝', po: '波', pan: '班', pang: '邦', par: '巴', pal: '贝', pam: '班', pak: '巴', pap: '巴',
  pen: '本', pek: '贝', pel: '贝', pin: '宾', ping: '兵', pon: '奔', pong: '崩', pok: '波', pun: '奔', pung: '崩', puk: '布', pup: '布',
  pha: '帕', phi: '皮', phu: '普', phe: '佩', pho: '颇', phan: '潘', phang: '庞', phar: '帕', pham: '潘',
  phen: '佩', phel: '佩', phin: '品', phok: '颇', phon: '彭', phong: '彭', phun: '喷', phung: '彭', phuk: '普',
  ba: '巴', bi: '比', bu: '布', be: '贝', bo: '博', ban: '班', bang: '邦', bar: '巴', bal: '贝', bam: '班', bak: '巴', bap: '巴',
  ben: '本', bek: '贝', bel: '贝', bin: '宾', bing: '兵', bon: '本', bong: '崩', bok: '博', bun: '奔', bung: '崩', buk: '布', bup: '布',
  ma: '玛', mi: '米', mu: '母', me: '美', mo: '摩', man: '曼', mang: '芒', mar: '玛', mal: '美', mam: '曼', mak: '玛', map: '玛',
  men: '门', mek: '美', mel: '美', min: '敏', ming: '明', mon: '门', mong: '蒙', mok: '摩', mun: '门', mung: '蒙', muk: '母',
  tsa: '匝', tsi: '孜', tsu: '祖', tse: '泽', tso: '佐', tsan: '赞', tsang: '藏', tsen: '赞', tsik: '齐', tsin: '津', tsok: '佐', tson: '尊', tsong: '宗', tsun: '尊',
  tsha: '擦', tshi: '次', tshu: '粗', tshe: '策', tsho: '措', tshan: '参', tshang: '仓', tshen: '参', tshel: '策', tshok: '措', tshon: '村', tshong: '聪',
  dza: '杂', dzi: '资', dzu: '祖', dze: '泽', dzo: '佐', dzan: '赞', dzang: '藏', dzen: '赞', dzok: '佐',
  wa: '哇', wi: '维', wu: '乌', we: '威', wo: '喔', wan: '万', wang: '旺', wen: '文',
  zha: '夏', zhi: '西', zhu: '殊', zhe: '协', zho: '修', zhan: '贤', zhang: '祥', zhen: '贤', zhin: '信', zhuk: '殊', zhon: '修',
  za: '杂', zi: '资', zu: '苏', ze: '泽', zo: '佐', zan: '赞', zang: '藏', zen: '赞', zin: '津', zok: '佐', zon: '尊', zong: '宗',
  ya: '亚', yi: '依', yu: '优', ye: '耶', yo: '约', yan: '延', yang: '央', yen: '延', yin: '因', ying: '英', yon: '庸', yong: '勇', yok: '约', yum: '雍', yun: '云',
  ra: '拉', ri: '日', ru: '如', re: '瑞', ro: '若', ran: '然', rang: '让', rar: '拉', ram: '然', rak: '拉',
  ren: '仁', rin: '仁', ring: '仁', rok: '若', ron: '荣', rong: '荣', run: '润', rung: '荣', ruk: '如',
  la: '拉', li: '利', lu: '路', le: '雷', lo: '洛', lan: '兰', lang: '朗', lar: '拉', lam: '兰', lak: '拉', lap: '拉',
  len: '兰', lek: '雷', lin: '林', ling: '林', lon: '隆', long: '隆', lok: '洛', lun: '伦', lung: '隆', luk: '路',
  sha: '夏', shi: '西', shu: '殊', she: '协', sho: '秀', shan: '贤', shang: '香', shen: '贤', shing: '兴', shin: '信', shok: '秀', shon: '秀', shung: '雄',
  sa: '萨', si: '西', su: '苏', se: '色', so: '梭', san: '桑', sang: '桑', sar: '萨', sal: '色', sam: '桑', sak: '萨', sap: '萨',
  sen: '森', sek: '色', sel: '色', sin: '信', sing: '星', son: '松', song: '松', sok: '梭', sun: '孙', sung: '松', suk: '苏', sup: '苏',
  ha: '哈', hi: '希', hu: '呼', he: '黑', ho: '火', han: '汗', hang: '航', hen: '哼', hin: '欣', hok: '霍', hon: '宏', hung: '吽', huk: '呼',
  lha: '拉', lhi: '利', lhu: '路', lhe: '雷', lho: '洛',
  'ṭa': '扎', 'ṭi': '帝', 'ṭu': '竹', 'ṭe': '哲', 'ṭo': '卓', 'ṭam': '张', 'ṭan': '占', 'ṭak': '扎', 'ṭel': '哲', 'ṭuk': '竹', 'ṭok': '卓',
  'ṭha': '察', 'ṭhi': '赤', 'ṭhu': '处', 'ṭhe': '彻', 'ṭho': '绰',
  'ḍa': '扎', 'ḍi': '帝', 'ḍu': '竹', 'ḍe': '哲', 'ḍo': '卓', 'ḍup': '竹', 'ḍel': '哲', 'ḍöl': '卓', 'ḍak': '扎', 'ḍang': '章',
  'ṇa': '那', 'ṇi': '尼', 'ṇu': '努', 'ṇe': '内', 'ṇo': '诺',
  'ṣa': '沙', 'ṣi': '西', 'ṣu': '殊', 'ṣe': '协', 'ṣo': '秀',
  'ṣṭa': '吒', 'ṣṭi': '谛', 'ṣṭu': '竹', 'ṣṭe': '哲', 'ṣṭo': '卓', 'ṣṇa': '那', 'ṣṇi': '尼', 'ṣya': '沙',
  sta: '答', stu: '度', ste: '德', sto: '多', stha: '他', sthi: '提', sthā: '他', spa: '巴', ska: '嘎', sma: '玛', sna: '那', sya: '萨', sra: '萨',
  'kṣa': '恰', 'kṣi': '启', 'kṣu': '楚', 'kṣe': '切', 'kṣo': '却',
  'jña': '嘉', 'jñi': '吉', 'jñu': '久', 'jñe': '杰', 'jño': '觉',
  pra: '巴', pri: '比', pru: '布', pre: '贝', pro: '波',
  bra: '巴', bri: '比', bru: '布',
  dra: '扎', dri: '帝', dru: '竹',
  kra: '嘎', kri: '吉', kru: '古',
  gra: '伽', gri: '吉', gru: '古',
  tra: '扎', tru: '竹', tre: '哲', tro: '卓',
  bha: '巴', bhi: '比', bhu: '布', bhe: '贝', bho: '博',
  dha: '达', dhi: '谛', dhu: '度', dhe: '德', dho: '多',
  gha: '伽', ghi: '吉', ghu: '古', ghe: '格', gho: '果',
  jha: '佳', jhi: '基',
  'śra': '室拉', 'śri': '室利', 'śru': '室噜', 'śva': '室哇',
  vya: '亚', dya: '亚', tya: '达', ndha: '达', ndhi: '谛', mbha: '巴', 'ṇḍa': '达',
  ddha: '达', ddhi: '谛', ccha: '恰', ttha: '他', tna: '那', pta: '达', kta: '达', nta: '达', nda: '达', mpa: '巴', mba: '巴',
  'ṅga': '伽', 'ñca': '加', 'ñja': '佳',
  va: '哇', vi: '维', vu: '乌', ve: '威', vo: '喔',
  sva: '梭', svā: '梭', tri: '帝', sti: '谛', jra: '杂', dma: '玛', dme: '美', hra: '舍', hri: '利', hrī: '舍利',
};

const ONSET_ZH_FALLBACK: Record<string, string> = {
  k: '嘎', kh: '卡', g: '伽', ky: '吉', khy: '恰', gy: '加', ng: '俄',
  c: '加', ch: '恰', j: '佳', ny: '尼',
  'ṭ': '扎', 'ṭh': '察', 'ḍ': '扎', 'ṇ': '那', 'ś': '夏', 'ṣ': '沙',
  t: '达', th: '他', d: '达', n: '那',
  p: '巴', ph: '帕', b: '巴', m: '玛',
  ts: '匝', tsh: '擦', dz: '杂',
  v: '哇', w: '哇', zh: '夏', z: '杂', y: '亚', r: '拉', l: '拉', lh: '拉', sh: '夏', s: '萨', h: '哈', '': '',
};

const VOWEL_ZH_FALLBACK: Record<string, string> = {
  a: '阿', ā: '阿', i: '依', ī: '依', u: '乌', ū: '乌', e: '诶', é: '诶', o: '喔', ö: '额', ü: '郁',
};

function lookupChinesePhonetic(latin: string): string {
  const clean = latin
    .toLowerCase()
    .replace(/ā/g, 'a')
    .replace(/ī/g, 'i')
    .replace(/ū/g, 'u')
    .replace(/é/g, 'e')
    .replace(/ṃ|m̐/g, 'm')
    .replace(/ḥ/g, '')
    .replace(/ñ/g, 'ny')
    .replace(/ṅ/g, 'ng')
    .replace(/ś/g, 'sh')
    .replace(/[^a-zṭḍṇṣöü]/g, '');
  if (!clean) return '阿';
  if (ZH_SYLLABLE_TABLE[clean]) return ZH_SYLLABLE_TABLE[clean];

  // Try umlaut-normalized fallback (`ö` -> `o`, `ü` -> `u`)
  const norm = clean.replace(/ö/g, 'o').replace(/ü/g, 'u');
  if (ZH_SYLLABLE_TABLE[norm]) return ZH_SYLLABLE_TABLE[norm];

  // Universal consonant-cluster matcher so Sanskrit conjuncts never fall back to '阿'
  const m = norm.match(/^([^aeiou]*)([aeiou])(.*)$/);
  if (m) {
    const onset = m[1] || '';
    const v = m[2] || 'a';
    const coda = m[3] || '';
    const codaFirst = coda.slice(0, 1);

    const exactCandidates = [
      `${onset}${v}${coda}`,
      codaFirst ? `${onset}${v}${codaFirst}` : '',
      `${onset}${v}`,
    ];
    for (const key of exactCandidates) {
      if (key && ZH_SYLLABLE_TABLE[key]) return ZH_SYLLABLE_TABLE[key];
    }

    // Progressively reduce conjunct onset tails (e.g. `kṣṭa` -> `ṣṭa` -> `ṭa`)
    for (let k = 1; k < onset.length; k++) {
      const tail = onset.slice(k);
      if (ZH_SYLLABLE_TABLE[`${tail}${v}${coda}`]) return ZH_SYLLABLE_TABLE[`${tail}${v}${coda}`];
      if (codaFirst && ZH_SYLLABLE_TABLE[`${tail}${v}${codaFirst}`]) {
        return ZH_SYLLABLE_TABLE[`${tail}${v}${codaFirst}`];
      }
      if (ZH_SYLLABLE_TABLE[`${tail}${v}`]) return ZH_SYLLABLE_TABLE[`${tail}${v}`];
      if (ONSET_ZH_FALLBACK[tail]) return ONSET_ZH_FALLBACK[tail];
    }

    // Direct onset fallback before pure vowel fallback
    if (ONSET_ZH_FALLBACK[onset]) return ONSET_ZH_FALLBACK[onset];
    if (onset.length >= 2 && ONSET_ZH_FALLBACK[onset.slice(0, 2)]) {
      return ONSET_ZH_FALLBACK[onset.slice(0, 2)];
    }
    if (onset.length >= 1 && ONSET_ZH_FALLBACK[onset[0]]) {
      return ONSET_ZH_FALLBACK[onset[0]];
    }
    if (VOWEL_ZH_FALLBACK[v]) return VOWEL_ZH_FALLBACK[v];
  }
  return '阿';
}

// ============================================================================
// Stack Parser (splits a Tibetan Unicode syllable into grapheme stacks)
// ============================================================================

function parseTibetanStacks(rawSyl: string): TibetanStack[] {
  const stacks: TibetanStack[] = [];
  let i = 0;
  while (i < rawSyl.length) {
    const ch = rawSyl[i];
    const code = ch.charCodeAt(0);
    if (code >= 0x0F40 && code <= 0x0F6C) {
      const stack: TibetanStack = {
        raw: ch,
        base: ch,
        subjoined: [],
        vowels: [],
        anusvara: '',
        visarga: false,
        virama: false,
      };
      i++;
      while (i < rawSyl.length) {
        const next = rawSyl[i];
        const nc = next.charCodeAt(0);
        if (SUBJOINED_TO_BASE[next]) {
          stack.subjoined.push(SUBJOINED_TO_BASE[next]);
          stack.raw += next;
          i++;
        } else if (next === '\u0F7E') {
          stack.anusvara = 'ṃ';
          stack.raw += next;
          i++;
        } else if (next === '\u0F82' || next === '\u0F83') {
          stack.anusvara = 'm̐';
          stack.raw += next;
          i++;
        } else if (next === '\u0F7F') {
          stack.visarga = true;
          stack.raw += next;
          i++;
        } else if (next === '\u0F84') {
          stack.virama = true;
          stack.raw += next;
          i++;
        } else if (nc >= 0x0F71 && nc <= 0x0F81) {
          stack.vowels.push(next);
          stack.raw += next;
          i++;
        } else {
          break;
        }
      }
      stacks.push(stack);
    } else {
      i++;
    }
  }
  return stacks;
}

function stackToEwts(st: TibetanStack, includeInherentA = false): string {
  const parts: string[] = [];
  const baseStr = BASE_TO_EWTS[st.base] ?? '';
  if (st.base === '\u0F68' && st.vowels.length > 0 && st.subjoined.length === 0) {
    // Vowel-bearing A-chen (`ཨི` -> `i`, `ཨོ` -> `o`, `ཨཱ` -> `A`)
  } else {
    parts.push(baseStr);
  }
  for (let j = 0; j < st.subjoined.length; j++) {
    const sub = st.subjoined[j];
    const subStr = BASE_TO_EWTS[sub] ?? '';
    if (j === 0 && (sub === '\u0F61' || sub === '\u0F62' || sub === '\u0F63' || sub === '\u0F5D')) {
      parts.push(subStr);
    } else if (
      j === 0 &&
      NATIVE_SUPERSCRIBED[st.base]?.has(sub)
    ) {
      parts.push(subStr);
    } else {
      parts.push(`+${subStr}`);
    }
  }
  if (st.vowels.length === 0) {
    if (includeInherentA && !st.virama && st.base !== '\u0F68') {
      parts.push('a');
    }
  } else {
    const hasAa = st.vowels.includes('\u0F71');
    const rest = st.vowels.filter((v) => v !== '\u0F71');
    if (hasAa && rest.length === 0) {
      parts.push('A');
    } else if (hasAa && rest.length === 1) {
      if (rest[0] === '\u0F72') parts.push('I');
      else if (rest[0] === '\u0F74') parts.push('U');
      else parts.push(`A${VOWEL_TO_EWTS[rest[0]] ?? ''}`);
    } else {
      for (const v of st.vowels) parts.push(VOWEL_TO_EWTS[v] ?? '');
    }
  }
  if (st.anusvara === 'ṃ') parts.push('M');
  else if (st.anusvara === 'm̐') parts.push('~M');
  if (st.visarga) parts.push('H');
  return parts.join('');
}

function isSanskritStack(st: TibetanStack): boolean {
  if (SANSKRIT_ONLY_BASES.has(st.base)) return true;
  if (st.subjoined.some((s) => SANSKRIT_ONLY_BASES.has(s))) return true;
  if (st.vowels.includes('\u0F71') || st.vowels.includes('\u0F7B') || st.vowels.includes('\u0F7D')) return true;
  if (st.anusvara || st.visarga || st.virama) return true;
  if (st.subjoined.length >= 2) {
    const isNativeThree =
      NATIVE_SUPERSCRIBED[st.base]?.has(st.subjoined[0]) &&
      (st.subjoined[1] === '\u0F61' || st.subjoined[1] === '\u0F62');
    if (!isNativeThree) return true;
  }
  if (st.subjoined.length === 1) {
    const sub = st.subjoined[0];
    const isSup = NATIVE_SUPERSCRIBED[st.base]?.has(sub);
    const isYa = sub === '\u0F61' && VALID_YA_SUB.has(st.base);
    const isRa = sub === '\u0F62' && VALID_RA_SUB.has(st.base);
    const isLa = sub === '\u0F63' && VALID_LA_SUB.has(st.base);
    const isWa = sub === '\u0F5D';
    if (!isSup && !isYa && !isRa && !isLa && !isWa) return true;
    // Sanskrit `སྭ` (`sva`) is treated as loan unless common Tibetan word
    if (sub === '\u0F5D' && st.base === '\u0F66') return true;
  }
  return false;
}

/**
 * Checks whether a sequence of stacks can be interpreted as a single valid native
 * Tibetan syllable (prefix? + root + suffix? + post-suffix?).
 */
function canBeSingleNativeSyllable(stacks: TibetanStack[]): boolean {
  if (stacks.length === 0) return false;
  if (stacks.some(isSanskritStack)) return false;
  if (stacks.length === 1) return true;
  if (stacks.length > 4) return false;

  // In native Tibetan, only the ROOT stack may carry a vowel or subjoined stack
  const vowelOrSubIndices: number[] = [];
  for (let i = 0; i < stacks.length; i++) {
    if (stacks[i].vowels.length > 0 || stacks[i].subjoined.length > 0) {
      vowelOrSubIndices.push(i);
    }
  }
  if (vowelOrSubIndices.length > 1) return false;
  if (vowelOrSubIndices.length === 1) {
    const ri = vowelOrSubIndices[0];
    // Root can be index 0 (no prefix) or index 1 (with valid prefix)
    if (ri > 1) return false;
    if (ri === 1) {
      const pref = stacks[0].base;
      const root = stacks[1].base;
      if (!TIBETAN_PREFIXES.has(pref)) return false;
      if (stacks[1].subjoined.length === 0 && !NATIVE_PREFIX_ROOTS[pref]?.has(root)) {
        // Exception: `བ` + `རླ`/`སྒ`/`བླ` etc. handled via subjoined.length > 0
        return false;
      }
    }
    const suffixCount = stacks.length - 1 - ri;
    if (suffixCount > 2) return false;
    if (suffixCount >= 1 && !TIBETAN_SUFFIXES.has(stacks[ri + 1].base)) return false;
    if (suffixCount === 2 && !TIBETAN_POST_SUFFIXES.has(stacks[ri + 2].base)) return false;
    return true;
  }

  // No vowels and no subjoined: check if 2..4 bare stacks form valid native orthography
  if (stacks.length === 2) {
    return (
      TIBETAN_SUFFIXES.has(stacks[1].base) ||
      Boolean(NATIVE_PREFIX_ROOTS[stacks[0].base]?.has(stacks[1].base))
    );
  }
  if (stacks.length === 3) {
    const p = stacks[0].base;
    const r = stacks[1].base;
    const s = stacks[2].base;
    const asPrefix = Boolean(NATIVE_PREFIX_ROOTS[p]?.has(r)) && TIBETAN_SUFFIXES.has(s);
    const asDoubleSuffix = TIBETAN_SUFFIXES.has(r) && TIBETAN_POST_SUFFIXES.has(s);
    return asPrefix || asDoubleSuffix;
  }
  if (stacks.length === 4) {
    return (
      Boolean(NATIVE_PREFIX_ROOTS[stacks[0].base]?.has(stacks[1].base)) &&
      TIBETAN_SUFFIXES.has(stacks[2].base) &&
      TIBETAN_POST_SUFFIXES.has(stacks[3].base)
    );
  }
  return false;
}

/**
 * Ensures any emitted `ttsIast` token maps to STRICTLY 1 syllable under `analyzeSanskritProsody`
 * so audio karaoke timestamps lock 1-to-1 with every displayed Tibetan syllable!
 */
export function ensureSingleNucleusTtsIast(candidate: string): string {
  const clean = (candidate || '').toLowerCase().replace(/[^a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ]/g, '').trim();
  if (!clean) return 'a';
  const syls = analyzeSanskritProsody(clean);
  if (syls.length === 1) return clean;
  if (syls.length > 1) return syls[0].iast || 'a';
  // No vowel nucleus detected -> append inherent 'a'
  const withA = `${clean}a`;
  const retry = analyzeSanskritProsody(withA);
  return retry.length === 1 ? withA : 'a';
}

function toTtsIastFromLatin(latin: string): string {
  let s = latin
    .toLowerCase()
    .replace(/ö/g, 'o')
    .replace(/ü/g, 'u')
    .replace(/é/g, 'e')
    .replace(/tsh/g, 'ch')
    .replace(/ts/g, 'c')
    .replace(/dz/g, 'j')
    .replace(/ng/g, 'ṅ')
    .replace(/ny/g, 'ñ')
    .replace(/zh/g, 'ś')
    .replace(/sh/g, 'ś')
    .replace(/w/g, 'v')
    .replace(/m̐/g, 'ṃ');
  // Avoid invalid word-final `l`/`r`? Sanskrit TTS handles `l`/`r`/`k`/`p`/`t`/`n`/`m`/`ṅ`/`ṃ` cleanly.
  return ensureSingleNucleusTtsIast(s);
}

// ============================================================================
// Single-Stack Sanskrit Loan Analyzer
// ============================================================================

function analyzeSanskritSingleStack(
  st: TibetanStack,
  trailingMark: string,
  leadingMark: string,
  index: number
): TibetanSyllableAnalysis {
  const override = EXACT_SYLLABLE_OVERRIDES[st.raw];
  if (override) {
    return {
      index,
      tibetan: st.raw,
      trailingMark,
      leadingMark,
      wylie: override.wylie,
      phoneticLatin: override.latin,
      phoneticZh: override.zh,
      ipa: override.ipa,
      tone: override.tone,
      ttsIast: ensureSingleNucleusTtsIast(override.tts),
      isSanskritLoan: true,
    };
  }

  let onset = '';
  const hasAa = st.vowels.includes('\u0F71');
  const otherVowels = st.vowels.filter((v) => v !== '\u0F71');
  const baseCons = BASE_TO_SKT[st.base] ?? '';

  if (st.base === '\u0F68' && otherVowels.length > 0 && st.subjoined.length === 0) {
    onset = '';
  } else {
    onset = baseCons;
  }

  for (const sub of st.subjoined) {
    onset += BASE_TO_SKT[sub] ?? '';
  }

  let vowel = 'a';
  if (otherVowels.length === 0) {
    vowel = hasAa ? 'ā' : 'a';
  } else if (otherVowels[0] === '\u0F72') {
    vowel = hasAa ? 'ī' : 'i';
  } else if (otherVowels[0] === '\u0F74') {
    vowel = hasAa ? 'ū' : 'u';
  } else if (otherVowels[0] === '\u0F7A') {
    vowel = 'e';
  } else if (otherVowels[0] === '\u0F7B') {
    vowel = 'ai';
  } else if (otherVowels[0] === '\u0F7C') {
    vowel = 'o';
  } else if (otherVowels[0] === '\u0F7D') {
    vowel = 'au';
  } else if (otherVowels[0] === '\u0F80') {
    vowel = 'i';
  }

  const coda = st.anusvara ? st.anusvara : st.visarga ? 'ḥ' : '';
  const latin = `${onset}${vowel}${coda}` || 'a';
  const isHigh = !VOICED_LOW_BARE.has(st.base) || st.subjoined.length > 0;
  const ipa = `${onset}${vowel}${coda}`
    .replace(/ś/g, 'ɕ')
    .replace(/ṣ/g, 'ʂ')
    .replace(/ñ/g, 'ɲ')
    .replace(/ṅ/g, 'ŋ')
    .replace(/ṭ/g, 'ʈ')
    .replace(/ḍ/g, 'ɖ')
    .replace(/ṇ/g, 'ɳ')
    .replace(/ṃ/g, 'm')
    .replace(/ḥ/g, 'h');

  const ttsBase = st.virama ? `${onset}a` : `${onset}${vowel}${coda === 'm̐' ? 'ṃ' : coda}`;

  return {
    index,
    tibetan: st.raw,
    trailingMark,
    leadingMark,
    wylie: stackToEwts(st, true),
    phoneticLatin: latin,
    phoneticZh: lookupChinesePhonetic(latin),
    ipa,
    tone: isHigh ? 'high' : 'low',
    ttsIast: ensureSingleNucleusTtsIast(ttsBase),
    isSanskritLoan: true,
  };
}

// ============================================================================
// Single Native Tibetan Syllable Phonology Analyzer
// ============================================================================

function computeNativeOnsetAndTone(
  hasPrefix: boolean,
  prefixBase: string,
  rootStack: TibetanStack
): { onset: string; ipaOnset: string; tone: 'high' | 'low' } {
  const b = rootStack.base;
  const subs = rootStack.subjoined;
  const hasSuper =
    subs.length >= 1 && Boolean(NATIVE_SUPERSCRIBED[b]?.has(subs[0]));
  const effRoot = hasSuper ? subs[0] : b;
  const tailSubs = hasSuper ? subs.slice(1) : subs;
  const hasModifier = hasPrefix || hasSuper;

  // Special `དབ` (`dba`, `dbya`) liturgical readings
  if (prefixBase === '\u0F51' && effRoot === '\u0F56' && !hasSuper) {
    if (tailSubs[0] === '\u0F61') return { onset: 'y', ipaOnset: 'j', tone: 'low' };
    if (tailSubs[0] === '\u0F62') return { onset: 'r', ipaOnset: 'r', tone: 'low' };
    return { onset: 'w', ipaOnset: 'w', tone: 'low' };
  }

  // Subscribed `ལ` (`kla/gla/bla/rla/sla` -> high `l`; `zla` -> low `d`)
  if (tailSubs[0] === '\u0F63') {
    if (effRoot === '\u0F5F') return { onset: 'd', ipaOnset: 'd', tone: 'low' };
    return { onset: 'l', ipaOnset: 'l', tone: 'high' };
  }

  // Subscribed `ར` (`kra/tra/pra` -> `ṭ`, `khra/thra/phra` -> `ṭh`, `gra/dra/bra` -> `ḍ`)
  if (tailSubs[0] === '\u0F62') {
    if (effRoot === '\u0F40' || effRoot === '\u0F4F' || effRoot === '\u0F54') {
      return { onset: 'ṭ', ipaOnset: 'ʈ', tone: 'high' };
    }
    if (effRoot === '\u0F41' || effRoot === '\u0F50' || effRoot === '\u0F55') {
      return { onset: 'ṭh', ipaOnset: 'ʈʰ', tone: 'high' };
    }
    if (effRoot === '\u0F42' || effRoot === '\u0F51' || effRoot === '\u0F56') {
      return { onset: 'ḍ', ipaOnset: 'ɖ', tone: 'low' };
    }
    if (effRoot === '\u0F66') return { onset: 's', ipaOnset: 's', tone: 'high' };
    if (effRoot === '\u0F64') return { onset: 'sh', ipaOnset: 'ɕ', tone: 'high' };
    if (effRoot === '\u0F67') return { onset: 'hr', ipaOnset: 'hr', tone: 'high' };
    if (effRoot === '\u0F58') return { onset: 'm', ipaOnset: 'm', tone: 'low' };
  }

  // Subscribed `ཡ` (`kya/khya/gya`, `pya/phya/bya` -> `c/ch/j`, `mya` -> `ny`)
  if (tailSubs[0] === '\u0F61') {
    if (effRoot === '\u0F40') return { onset: 'ky', ipaOnset: 'c', tone: 'high' };
    if (effRoot === '\u0F41') return { onset: 'khy', ipaOnset: 'cʰ', tone: 'high' };
    if (effRoot === '\u0F42') return { onset: 'gy', ipaOnset: 'ɟ', tone: 'low' };
    if (effRoot === '\u0F54') return { onset: 'c', ipaOnset: 'tɕ', tone: 'high' };
    if (effRoot === '\u0F55') return { onset: 'ch', ipaOnset: 'tɕʰ', tone: 'high' };
    if (effRoot === '\u0F56') return { onset: 'j', ipaOnset: 'dʑ', tone: 'low' };
    if (effRoot === '\u0F58') return { onset: 'ny', ipaOnset: 'ɲ', tone: hasModifier ? 'high' : 'low' };
  }

  // Special `ལྷ` (`lha`)
  if (b === '\u0F63' && subs[0] === '\u0F67') {
    return { onset: 'lha'.slice(0, 2), ipaOnset: 'l̥', tone: 'high' };
  }

  const tone: 'high' | 'low' =
    SONORANT_ROOTS.has(effRoot)
      ? hasModifier
        ? 'high'
        : 'low'
      : VOICED_LOW_BARE.has(effRoot)
        ? 'low'
        : 'high';

  const map: Record<string, [string, string]> = {
    '\u0F40': ['k', 'k'],
    '\u0F41': ['kh', 'kʰ'],
    '\u0F42': ['g', 'g'],
    '\u0F44': ['ng', 'ŋ'],
    '\u0F45': ['c', 'tɕ'],
    '\u0F46': ['ch', 'tɕʰ'],
    '\u0F47': ['j', 'dʑ'],
    '\u0F49': ['ny', 'ɲ'],
    '\u0F4F': ['t', 't'],
    '\u0F50': ['th', 'tʰ'],
    '\u0F51': ['d', 'd'],
    '\u0F53': ['n', 'n'],
    '\u0F54': ['p', 'p'],
    '\u0F55': ['ph', 'pʰ'],
    '\u0F56': ['b', 'b'],
    '\u0F58': ['m', 'm'],
    '\u0F59': ['ts', 'ts'],
    '\u0F5A': ['tsh', 'tsʰ'],
    '\u0F5B': ['dz', 'dz'],
    '\u0F5D': ['w', 'w'],
    '\u0F5E': ['sh', 'ɕ'], // `ཞ` voiced->low `sh`
    '\u0F5F': ['s', 's'],  // `ཟ` low `s`
    '\u0F60': ['', ''],
    '\u0F61': ['y', 'j'],
    '\u0F62': ['r', 'r'],
    '\u0F63': ['l', 'l'],
    '\u0F64': ['sh', 'ɕ'],
    '\u0F66': ['s', 's'],
    '\u0F67': ['h', 'h'],
    '\u0F68': ['', ''],
  };
  const [onset, ipaOnset] = map[effRoot] ?? ['', ''];
  return { onset, ipaOnset, tone };
}

function analyzeSingleNativeTibetan(
  rawSyl: string,
  stacks: TibetanStack[],
  trailingMark: string,
  leadingMark: string,
  index: number
): TibetanSyllableAnalysis {
  const override = EXACT_SYLLABLE_OVERRIDES[rawSyl];
  if (override) {
    return {
      index,
      tibetan: rawSyl,
      trailingMark,
      leadingMark,
      wylie: override.wylie,
      phoneticLatin: override.latin,
      phoneticZh: override.zh,
      ipa: override.ipa,
      tone: override.tone,
      ttsIast: ensureSingleNucleusTtsIast(override.tts),
      isSanskritLoan: Boolean(override.skt),
    };
  }

  // Locate root stack index (0 or 1)
  let rootIdx = 0;
  if (stacks.length >= 2) {
    const firstHasVS = stacks[0].vowels.length > 0 || stacks[0].subjoined.length > 0;
    const secondHasVS = stacks[1].vowels.length > 0 || stacks[1].subjoined.length > 0;
    if (!firstHasVS && secondHasVS && TIBETAN_PREFIXES.has(stacks[0].base)) {
      rootIdx = 1;
    } else if (
      !firstHasVS &&
      !secondHasVS &&
      stacks.length >= 3 &&
      NATIVE_PREFIX_ROOTS[stacks[0].base]?.has(stacks[1].base)
    ) {
      rootIdx = 1;
    } else if (
      !firstHasVS &&
      !secondHasVS &&
      stacks.length === 2 &&
      !TIBETAN_SUFFIXES.has(stacks[1].base) &&
      NATIVE_PREFIX_ROOTS[stacks[0].base]?.has(stacks[1].base)
    ) {
      rootIdx = 1;
    }
  }

  const hasPrefix = rootIdx === 1;
  const prefixBase = hasPrefix ? stacks[0].base : '';
  const rootStack = stacks[rootIdx];
  const suffixBase = rootIdx + 1 < stacks.length ? stacks[rootIdx + 1].base : '';

  const { onset, ipaOnset, tone } = computeNativeOnsetAndTone(hasPrefix, prefixBase, rootStack);

  // Base vowel
  let vowel = 'a';
  if (rootStack.vowels.includes('\u0F72')) vowel = 'i';
  else if (rootStack.vowels.includes('\u0F74')) vowel = 'u';
  else if (rootStack.vowels.includes('\u0F7A')) vowel = 'e';
  else if (rootStack.vowels.includes('\u0F7C')) vowel = 'o';

  // Suffix phonology & vowel umlaut (Lhasa / liturgical standard)
  let coda = '';
  let ipaCoda = '';
  if (suffixBase === '\u0F42') {
    coda = 'k';
    ipaCoda = 'k';
  } else if (suffixBase === '\u0F44') {
    coda = 'ng';
    ipaCoda = 'ŋ';
  } else if (suffixBase === '\u0F56') {
    coda = 'p';
    ipaCoda = 'p';
  } else if (suffixBase === '\u0F58') {
    coda = 'm';
    ipaCoda = 'm';
  } else if (suffixBase === '\u0F62') {
    coda = 'r';
    ipaCoda = 'r';
  } else if (suffixBase === '\u0F63') {
    coda = 'l';
    ipaCoda = 'l';
    if (vowel === 'a') vowel = 'e';
    else if (vowel === 'o') vowel = 'ö';
    else if (vowel === 'u') vowel = 'ü';
  } else if (suffixBase === '\u0F53') {
    coda = 'n';
    ipaCoda = 'n';
    if (vowel === 'a') vowel = 'e';
    else if (vowel === 'o') vowel = 'ö';
    else if (vowel === 'u') vowel = 'ü';
  } else if (suffixBase === '\u0F51' || suffixBase === '\u0F66') {
    // Silent final -d / -s with fronting umlaut
    if (vowel === 'a') vowel = 'é';
    else if (vowel === 'o') vowel = 'ö';
    else if (vowel === 'u') vowel = 'ü';
  }

  // Handle `འི` / `འོ` contractions appended to root (e.g. `བའི` -> `wé`, `པའི` -> `pé`)
  const latin = `${onset}${vowel}${coda}` || 'a';
  const ipaVowelBase =
    vowel === 'ö' ? 'ø' : vowel === 'ü' ? 'y' : vowel === 'é' ? 'e' : vowel;
  const toneMark = tone === 'high' ? '\u0301' : '\u0300';
  const ipa = `${ipaOnset}${ipaVowelBase}${toneMark}${ipaCoda}`;
  const wylie = stacks
    .map((st, idx) => {
      const seg = stackToEwts(st, idx === rootIdx);
      if (idx === 0 && hasPrefix && st.base === '\u0F42' && rootStack.base === '\u0F61') {
        return `${seg}.`;
      }
      return seg;
    })
    .join('');

  return {
    index,
    tibetan: rawSyl,
    trailingMark,
    leadingMark,
    wylie,
    phoneticLatin: latin,
    phoneticZh: lookupChinesePhonetic(latin),
    ipa,
    tone,
    ttsIast: toTtsIastFromLatin(latin),
    isSanskritLoan: false,
  };
}

// ============================================================================
// Public Verse-Level Analysis API
// ============================================================================

const LEADING_YIG_MGO_RE = /^([༄༅༆༇༈༉༊]+[\s།༎་]*)\s*/;

/**
 * Segments a cleaned Tibetan clause into 1-to-1 aligned `TibetanSyllableAnalysis[]` items.
 * Handles both native Tibetan syllables (e.g. `དཀོན་མཆོག་གསུམ`) and multi-base Sanskrit
 * mantra/loan clusters (e.g. `རཏྣ` -> `[ར]` + `[ཏྣ]`, `བཛྲ` -> `[བ]` + `[ཛྲ]`, `པདྨ` -> `[པ]` + `[དྨ]`),
 * guaranteeing `analyzeSanskritProsody(s.ttsIast).length === 1` for EVERY syllable!
 */
export function analyzeTibetanSyllables(rawClause: string): TibetanSyllableAnalysis[] {
  const clean = normalizeTibetanUnicode(rawClause || '').trim();
  if (!clean) return [];

  let leadingOrnament = '';
  let body = clean;
  const yigMatch = clean.match(LEADING_YIG_MGO_RE);
  if (yigMatch && yigMatch[1]) {
    leadingOrnament = yigMatch[1].trim();
    body = clean.slice(yigMatch[0].length).trim();
  }

  // Extract raw syllable + its immediately following punctuation (`་` / `།` / `། །` / ` `)
  const tokenRe = /([\u0F40-\u0FBC\u0F71-\u0F84]+)([་༌།༎༏༐\s]*)/g;
  const out: TibetanSyllableAnalysis[] = [];
  let match: RegExpExecArray | null;
  let inSanskritSegment = false;
  let sanskritSegCount = 0;
  let prevEndedDoubleShad = false;
  const recentRaw: string[] = [];

  while ((match = tokenRe.exec(body)) !== null) {
    const rawSyl = match[1];
    const trailing = match[2] || '';
    const stacks = parseTibetanStacks(rawSyl);
    if (stacks.length === 0) continue;

    if (
      inSanskritSegment &&
      (rawSyl === 'བོད' || (prevEndedDoubleShad && sanskritSegCount >= 1 && !stacks.some(isSanskritStack)))
    ) {
      inSanskritSegment = false;
      sanskritSegCount = 0;
    }

    const firstLead = out.length === 0 ? leadingOrnament : '';
    const exactHit = EXACT_SYLLABLE_OVERRIDES[rawSyl];

    const shouldUseNative = inSanskritSegment
      ? Boolean(exactHit && !exactHit.skt && rawSyl === 'བོད')
      : Boolean(exactHit || canBeSingleNativeSyllable(stacks));

    if (inSanskritSegment && exactHit && exactHit.skt) {
      out.push(
        analyzeSingleNativeTibetan(rawSyl, stacks, trailing, firstLead, out.length + 1)
      );
      sanskritSegCount++;
    } else if (shouldUseNative) {
      out.push(
        analyzeSingleNativeTibetan(rawSyl, stacks, trailing, firstLead, out.length + 1)
      );
    } else {
      // Sanskrit mantra/title/loan syllable or multi-syllable tsheg cluster
      if (rawSyl === 'ཕཊ' || rawSyl === 'བནྡེ' || rawSyl === 'མིཏྲ') {
        if (rawSyl === 'ཕཊ') {
          out.push(
            analyzeSanskritSingleStack(
              { ...stacks[0], raw: 'ཕཊ' },
              trailing,
              firstLead,
              out.length + 1
            )
          );
          if (inSanskritSegment) sanskritSegCount++;
          recentRaw.push(rawSyl);
          if (recentRaw.length > 4) recentRaw.shift();
          prevEndedDoubleShad = /།\s*།|༎/.test(trailing);
          continue;
        }
        if (rawSyl === 'བནྡེ') {
          out.push({
            index: out.length + 1,
            tibetan: 'བ',
            trailingMark: '',
            leadingMark: firstLead,
            wylie: 'ba',
            phoneticLatin: 'ban',
            phoneticZh: '班',
            ipa: 'bán',
            tone: 'low',
            ttsIast: 'ban',
            isSanskritLoan: true,
          });
          out.push({
            index: out.length + 1,
            tibetan: 'ནྡེ',
            trailingMark: trailing,
            leadingMark: '',
            wylie: 'n+de',
            phoneticLatin: 'de',
            phoneticZh: '德',
            ipa: 'dè',
            tone: 'low',
            ttsIast: 'de',
            isSanskritLoan: true,
          });
          if (inSanskritSegment) sanskritSegCount++;
          recentRaw.push(rawSyl);
          if (recentRaw.length > 4) recentRaw.shift();
          prevEndedDoubleShad = /།\s*།|༎/.test(trailing);
          continue;
        }
      }

      for (let k = 0; k < stacks.length; k++) {
        const st = stacks[k];
        const isLast = k === stacks.length - 1;
        const lead = k === 0 ? firstLead : '';
        const trail = isLast ? trailing : '';
        out.push(analyzeSanskritSingleStack(st, trail, lead, out.length + 1));
      }
      if (inSanskritSegment) sanskritSegCount++;
    }

    recentRaw.push(rawSyl);
    if (recentRaw.length > 4) recentRaw.shift();
    if (
      recentRaw.length === 4 &&
      recentRaw[0] === 'རྒྱ' &&
      recentRaw[1] === 'གར' &&
      recentRaw[2] === 'སྐད' &&
      recentRaw[3] === 'དུ'
    ) {
      inSanskritSegment = true;
      sanskritSegCount = 0;
    }
    prevEndedDoubleShad = /།\s*།|༎/.test(trailing);
  }

  return out;
}

/**
 * Computes complete Sanskrit-parity enrichment fields for a cleaned Tibetan clause.
 */
export function buildTibetanVerseEnrichment(cleanTibetan: string): TibetanVerseEnrichment {
  const diplomaticOriginal = normalizeTibetanUnicode(cleanTibetan || '').trim();
  const syllables = analyzeTibetanSyllables(diplomaticOriginal);
  return {
    diplomaticOriginal,
    tibetanPhoneticLatin: syllables.map((s) => s.phoneticLatin).join(' '),
    tibetanWylie: syllables.map((s) => s.wylie).join(' '),
    tibetanTtsIast: syllables.map((s) => s.ttsIast).join(' '),
    modernPhoneticZh: syllables.map((s) => s.phoneticZh).join(' '),
    syllables,
  };
}

const TIBETAN_LITURGICAL_TTS_OVERRIDES: Record<string, string> = {
  'ཨོཾ': 'oṃ',
  'ཨོྃ': 'oṃ',
  'ཨཱཿ': 'ā',
  'ཧཱུཾ': 'hūṅ',
  'ཧཱུྃ': 'hūṅ',
  'ཧུཾ': 'hūṅ',
  'ཧྲཱིཿ': 'hrī',
  'ཕཊ': 'pe',
  'སྭཱ': 'so',
  'སྭ': 'so',
  'དྨ': 'ma',
  'དྨེ': 'me',
  'ཛྲ': 'ja',
  'རྦ': 'va',
  'རྭ': 'va',
  'སྠཱ': 'tā',
  'སྠ': 'ta',
  'ཀྵ': 'śa',
  'ཀྵཱ': 'śā',
  'ཥྚཱ': 'tā',
  'ཥྚ': 'ta',
  'ཧྞཱ': 'nā',
  'ཧྞ': 'na',
};

/**
 * Generates authentic **Tibetan liturgical mantra pronunciation** (藏传密咒持诵读音)
 * for TTS synthesis while preserving strict 1-to-1 syllable alignment with `analyzeTibetanSyllables`
 * and `analyzeSanskritProsody`:
 * - De-aspirates voiced aspirates (`bh→b`, `gh→g`, `dh→d`, `jh→j`, `ḍh→d`)
 * - Softens retroflexes (`ṭh→th`, `ṭ→t`, `ḍ→d`, `ṇ→n`, `ṣ→ś`)
 * - Drops Sanskrit breathy final visarga (`āḥ→ā`, `ḥ→''`)
 * - Converts non-`oṃ` final anusvāra `ṃ` to velar `ṅ` (`suṃ→suṅ`, `nāṃ→nāṅ`, `hūṃ→hūṅ`)
 * - Maps iconic Tibetan chant forms (`phaṭ→pe`, `svā→so`, `dme→me`, `kṣa→śa`, `rva→va`, `sthā→tā`, `ṣṭa→ta`)
 */
export function buildTibetanLiturgicalTtsIast(cleanTibetan: string): string {
  const diplomaticOriginal = normalizeTibetanUnicode(cleanTibetan || '').trim();
  if (!diplomaticOriginal) return '';
  const syllables = analyzeTibetanSyllables(diplomaticOriginal);
  return syllables
    .map((syl) => {
      if (!syl.isSanskritLoan) return syl.ttsIast;
      const raw = normalizeTibetanUnicode(syl.tibetan).trim();
      const override = TIBETAN_LITURGICAL_TTS_OVERRIDES[raw];
      if (override) return ensureSingleNucleusTtsIast(override);

      let s = (syl.ttsIast || '').toLowerCase();
      // Preserve sacred oṃ
      if (s === 'oṃ' || s === 'om') return 'oṃ';
      // Simplify Tibetan-liturgical clusters before single-char softenings
      s = s
        .replace(/rva/g, 'va')
        .replace(/rvā/g, 'vā')
        .replace(/sth/g, 't')
        .replace(/kṣ/g, 'ś')
        .replace(/ṣṭ/g, 't')
        .replace(/hṇ/g, 'n')
        .replace(/dhm/g, 'm')
        // De-aspirate voiced aspirates
        .replace(/bh/g, 'b')
        .replace(/gh/g, 'g')
        .replace(/dh/g, 'd')
        .replace(/jh/g, 'j')
        .replace(/ḍh/g, 'd')
        // Soften retroflexes
        .replace(/ṭh/g, 'th')
        .replace(/ṭ/g, 't')
        .replace(/ḍ/g, 'd')
        .replace(/ṇ/g, 'n')
        .replace(/ṣ/g, 'ś')
        // Drop Sanskrit breathy final visarga
        .replace(/ḥ$/g, '')
        // Convert non-oṃ final anusvāra to velar -ng (ṅ)
        .replace(/ṃ$/g, 'ṅ');
      return ensureSingleNucleusTtsIast(s);
    })
    .join(' ');
}
