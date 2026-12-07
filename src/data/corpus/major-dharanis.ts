/**
 * src/data/corpus/major-dharanis.ts
 * Six Core Great & Fundamental Long Dhāraṇīs (四大咒與根本長咒)
 */

import type { DharaniItem, DharaniVerse, WordGloss } from '../../types/dharani';
import {
  iastToSlp1,
  slp1ToDevanagari,
  slp1ToSiddhamUnicode,
  iastToIpa
} from '../../core/transliterator';
import { analyzeSanskritLine } from '../../core/prosody';

function makeWord(
  sanskrit: string,
  tangPhonetic: string,
  meaningZh: string,
  meaningEn: string,
  rootOrStem?: string,
  grammar?: string,
  tangInlineNote?: string
): WordGloss {
  const slp = iastToSlp1(sanskrit, 'strict');
  return {
    sanskrit,
    devanagari: slp1ToDevanagari(slp),
    siddham: slp1ToSiddhamUnicode(slp),
    rootOrStem,
    grammar,
    tangPhonetic,
    meaningZh,
    meaningEn,
    ...(tangInlineNote ? { tangInlineNote } : {})
  };
}

function makeVerse(
  verseNumber: number,
  sectionTitle: string,
  iast: string,
  tangChinese: string,
  meaningZh: string,
  meaningEn: string,
  tangPhoneticNotes: string[],
  words: WordGloss[]
): DharaniVerse {
  const slp = iastToSlp1(iast, 'strict');
  const analysis = analyzeSanskritLine(iast, { mode: 'strict', longMarkSymbol: '～' });
  const modernApprox = analysis.words.map((w) => w.wordModernPhonetic).join(' ');
  return {
    verseNumber,
    sectionTitle,
    iast,
    devanagari: slp1ToDevanagari(slp),
    siddham: slp1ToSiddhamUnicode(slp),
    ipa: iastToIpa(iast),
    tangChinese,
    modernApprox,
    meaningZh,
    meaningEn,
    tangPhoneticNotes,
    words
  };
}

export const MAJOR_DHARANIS: DharaniItem[] = [
  {
    id: 'nilakantha-dharani',
    titleZh: '千手千眼觀世音菩薩廣大圓滿無礙大悲心陀羅尼',
    shortTitleZh: '大悲咒',
    titleSanskrit: 'Nīlakaṇṭha-mahākāruṇika-hṛdaya-dhāraṇī',
    titleDevanagari: slp1ToDevanagari(iastToSlp1('Nīlakaṇṭha-mahākāruṇika-hṛdaya-dhāraṇī', 'strict')),
    titleSiddham: slp1ToSiddhamUnicode(iastToSlp1('Nīlakaṇṭha-mahākāruṇika-hṛdaya-dhāraṇī', 'strict')),
    titleTibetan: 'འཕགས་པ་སྤྱན་རས་གཟིགས་དབང་ཕྱུག་མགྲིན་པ་སྔོན་པོ་ཅན་གྱི་གཟུངས།',
    titleEn: 'Great Compassion Dhāraṇī of the Blue-Necked Avalokiteśvara',
    category: 'major-dharanis',
    deity: '千手千眼觀世音菩薩 (Sahasrabhuja-Avalokiteśvara / Nīlakaṇṭha Lokeśvara)',
    taishoId: 'T20n1060',
    translator: '唐・伽梵達摩 (Bhagavaddharma) 譯 / 唐・不空 (Amoghavajra) 對勘',
    period: '初唐至盛唐 (7th–8th Century CE)',
    summaryZh:
      '漢傳與藏傳佛教最核心之觀音法門根本總持。唐代有伽梵達摩84句通行本（T20n1060）、金剛智廣本（T20n1061）、不空三藏慈悲對音本（T20n1064）及《青頸大悲心陀羅尼》（T20n1113B，附334組悉曇梵漢對音）。',
    ritualBenefits:
      '滅除百千萬億劫生死重罪，臨命終時十方諸佛皆來授手，不墮三惡道，現世所求一切善願悉皆果遂。',
    cbetaInterlinearXmlId: 'T20n1113B',
    verses: [
      makeVerse(
        1,
        '初段・三寶與大悲觀音歸敬文 (Namaskāra)',
        'namo ratnatrayāya | nama āryāvalokiteśvarāya bodhisattvāya mahāsattvāya mahākāruṇikāya |',
        '南無喝囉怛那哆囉夜耶。南無阿唎耶。婆盧羯帝爍鉢囉耶。菩提薩埵婆耶。摩訶薩埵婆耶。摩訶迦盧尼迦耶。',
        '歸命三寶！歸命聖觀自在菩薩摩訶薩、具足大悲心者！',
        'Homage to the Triple Gem! Homage to the Noble Avalokiteśvara, Bodhisattva, Mahāsattva, the Greatly Compassionate One!',
        ['二合', '引'],
        [
          makeWord('namo', '南無', '歸命、敬禮', 'Homage to', 'namas-', 'Indecl. (不變詞)'),
          makeWord('ratnatrayāya', '喝囉怛那哆囉夜耶', '三寶', 'to the Three Jewels', 'ratna-traya-', 'Dat. Sg. Neut. (第四格・為格)', '二合'),
          makeWord('nama', '南無', '敬禮', 'Homage to', 'namas-', 'Indecl. (連音省ḥ)'),
          makeWord('āryāvalokiteśvarāya', '阿唎耶婆盧羯帝爍鉢囉耶', '聖觀自在', 'to Noble Avalokiteśvara', 'ārya-avalokita-īśvara-', 'Dat. Sg. Masc. (第四格)', '二合'),
          makeWord('bodhisattvāya', '菩提薩埵婆耶', '覺有情（菩薩）', 'to the Bodhisattva', 'bodhi-sattva-', 'Dat. Sg. Masc.'),
          makeWord('mahāsattvāya', '摩訶薩埵婆耶', '大有情（摩訶薩）', 'to the Great Being', 'mahā-sattva-', 'Dat. Sg. Masc.'),
          makeWord('mahākāruṇikāya', '摩訶迦盧尼迦耶', '具大悲心者', 'to the Greatly Compassionate One', 'mahā-kāruṇika-', 'Dat. Sg. Masc.')
        ]
      ),
      makeVerse(
        2,
        '二段・青頸觀音本尊禮讚（T20n1060 參校不空本節錄）(Nīlakaṇṭha Invocation)',
        'oṃ sarva-bhayeṣu trāṇa-karāya tasmai namaskṛtvā imam āryāvalokiteśvara-stavaṃ nīlakaṇṭha-nāma-hṛdayam āvartayiṣyāmi |',
        '唵。薩皤囉罰曳。數怛那怛寫。南無悉吉慄埵伊蒙阿唎耶。婆盧吉帝室佛囉楞馱婆。南無那囉謹墀。',
        '唵！於一切怖畏中作救護者，我頂禮彼已，今當宣說聖觀自在禮讚名曰青頸大悲心咒！（註：依 Lokesh Chandra 1988 暨不空譯本/房山石經 F27n1050 校訂 sarva-bhayeṣu trāṇa-karāya tasmai 及 āvartayiṣyāmi，對應 T20n1060 音譯「薩皤囉罰曳 數怛那怛寫」；中段 sarvārthasādhanaṃ 至 bhavamārgaviśodhakam 從略，銜接下段根本咒心）',
        'Oṃ! Having bowed to Him who grants protection in all fears (sarva-bhayeṣu trāṇa-karāya tasmai), I shall now recite this hymn of Noble Avalokiteśvara called the Blue-Necked Heart Dhāraṇī! (Critically collated after Lokesh Chandra 1988 & Amoghavajra F27n1050.)',
        ['二合', '引'],
        [
          makeWord('oṃ', '唵', '三身無上法界體性種子字', 'Sacred Praṇava seed syllable', 'oṃ', 'Bīja'),
          makeWord('sarva-bhayeṣu trāṇa-karāya tasmai', '薩皤囉罰曳數怛那怛寫', '於一切怖畏中作救護者，歸命彼尊（依 Lokesh Chandra 1988 暨不空本「薩嚩婆曳數怛囉拏迦囉野怛寫銘」校訂，對應 T20n1060 略譯「薩皤囉罰曳數怛那怛寫」）', 'to Him who grants protection in all fears (critical Lokesh Chandra / Amoghavajra reading)', 'sarva-bhaya- + trāṇa-kara- + tad-', 'Loc. Pl. + Dat. Sg.'),
          makeWord('namaskṛtvā', '南無悉吉慄埵', '頂禮已', 'having paid homage', 'namas-√kṛ-', 'Absolutive (絕對分詞)', '二合'),
          makeWord('nīlakaṇṭha', '那囉謹墀', '青頸尊（吞飲世間苦毒化成青頸）', 'the Blue-Necked One', 'nīla-kaṇṭha-', 'Voc./Stem')
        ]
      ),
      makeVerse(
        3,
        '三段・大悲根本咒心（伽梵達摩 T20n1060 核心節錄，Hṛdaya Mantra）',
        'tadyathā oṃ avaloka lokātīta kālātīta ehy ehi mahābodhisattva sarva sarva mala mala mahā-mala kuru kuru karma dhuru dhuru vijayate mahāvijayate dhara dhara dharaṇī-īśvarāya cala cala mama vimala-mūrte ehy ehi śina śina ārṣaṃ pracali viṣa viṣaṃ praṇāśaya hulu hulu malla hulu hulu hrīḥ sāra sāra siri siri suru suru bodhiya bodhiya bodhaya bodhaya maitreya nīlakaṇṭha darśanena prahlādaya manaḥ svāhā siddhāya svāhā mahāsiddhāya svāhā siddha-yogeśvarāya svāhā nīlakaṇṭhāya svāhā |',
        '怛姪他。唵。阿婆盧醯。盧迦帝。迦羅帝。夷醯唎。摩訶菩提薩埵。薩婆薩婆。摩囉摩囉。摩訶摩囉。俱盧俱盧羯蒙。度盧度盧罰闍耶帝。摩訶罰闍耶帝。陀囉陀囉。地唎尼。室佛囉耶。遮囉遮囉。摩麼罰摩囉。穆帝隸。伊醯伊醯。室那室那。阿囉嘇佛囉舍利。罰沙罰嘇。佛囉舍耶。呼嚧呼嚧摩囉。呼嚧呼嚧醯利。娑囉娑囉。悉唎悉唎。蘇嚧蘇嚧。菩提夜菩提夜。菩馱夜菩馱夜。彌帝唎夜。那囉謹墀。地利瑟尼那。波夜摩那。娑婆訶。悉陀夜。娑婆訶。摩訶悉陀夜。娑婆訶。悉陀喻藝。室皤囉耶。娑婆訶。那囉謹墀。娑婆訶。',
        '即說咒曰：唵！觀照世間、超越世間與時劫者！善來善來，大菩薩！淨除一切塵垢，作持事業，得大尊勝，持地自在尊，離垢清淨身，摧滅一切三毒煩惱（viṣa viṣaṃ praṇāśaya），令發菩提、令覺菩提，大慈青頸尊，願以現見慈容令心歡喜（darśanena prahlādaya manaḥ），圓滿成就，娑婆訶！向成就者、大成就者、悉地瑜伽自在尊、青頸尊，娑婆訶！（節錄至第58句；全本末段含不空本/Lokesh Chandra 校訂之 mahālakuṭa-dharāya svāhā「執大金剛棒者」等讚禮句）',
        'Namely: Oṃ! O Observer who transcends the world and time! Come, come, Great Bodhisattva! Perform the action, triumph, hold fast O Lord of the Earth, stainless form, destroy all poisons (viṣa viṣaṃ praṇāśaya), awaken bodhi, O benevolent Blue-Necked One, gladden my mind by Thy vision (darśanena prahlādaya manaḥ), svāhā! To the accomplished one, to the Lord of Siddha-Yoga, to the Blue-Necked One, svāhā! (Core excerpt of the 84-clause T20n1060 recension.)',
        ['二合', '引', '彈舌呼'],
        [
          makeWord('tadyathā', '怛姪他', '即說咒曰、所謂', 'namely, thus', 'tad-yathā', 'Indecl.'),
          makeWord('avaloka', '阿婆盧醯', '觀照者', 'O Observer', 'ava-√lok-', 'Voc. Sg. Masc.'),
          makeWord('lokātīta', '盧迦帝', '超越世間者', 'O World-Transcending One', 'loka-atīta-', 'Voc. Sg. Masc.'),
          makeWord('kālātīta', '迦羅帝', '超越時劫者', 'O Transcender of Time', 'kāla-atīta-', 'Voc. Sg. Masc.'),
          makeWord('ehy ehi', '伊醯伊醯', '善來、善來（召請）', 'Come, come!', 'ā-√i-', '2nd Sg. Imperative'),
          makeWord('kuru kuru karma', '俱盧俱盧羯蒙', '作持、作持事業', 'Perform, perform the action!', '√kṛ- + karman-', 'Imperative + Acc. Sg.'),
          makeWord('dharaṇī-īśvarāya', '地唎尼室佛囉耶', '持地自在尊（析詞記為 dharaṇī-īśvarāya 以對應 T20n1060「地唎尼。室佛囉耶」句讀，合音作 dharaṇīśvarāya；不空本/Lokesh Chandra 作 dharaṇīndhareśvara）', 'to the Lord of the Earth (sandhi: dharaṇīśvarāya; Amoghavajra/Lokesh Chandra: dharaṇīndhareśvara)', 'dharaṇī-īśvara-', 'Dat. Sg. Masc.'),
          makeWord('viṣa viṣaṃ praṇāśaya', '罰沙罰嘇佛囉舍耶', '摧滅一切煩惱諸毒（依 Lokesh Chandra 1988 校訂，對應不空本貪瞋癡三毒 vināśaya）', 'Destroy, utterly destroy all poisons!', 'viṣa- + pra-√naś- (caus.)', 'Acc. Sg. + 2nd Sg. Imperative'),
          makeWord('bodhaya bodhaya', '菩馱夜菩馱夜', '令覺悟、令開敷菩提', 'Awaken, awaken!', '√budh- (caus.)', '2nd Sg. Imperative'),
          makeWord('maitreya', '彌帝唎夜', '具大慈心者', 'O Benevolent One', 'maitreya-', 'Voc. Sg. Masc.'),
          makeWord('darśanena prahlādaya manaḥ', '地利瑟尼那波夜摩那', '願以示現慈容令我心生歡喜（依 Lokesh Chandra 1988 校訂；不空本 F27n1050 作 kāmasya darśanaṃ prahlādaya manaḥ）', 'Gladden my mind by Thy vision!', 'darśana- + pra-√hlād- + manas-', 'Inst. Sg. + 2nd Sg. Impv. + Acc. Sg.'),
          makeWord('svāhā', '娑婆訶', '圓滿吉祥成就', 'Hail! May it be accomplished!', 'svāhā', 'Indecl. Mantra Terminus')
        ]
      )
    ],
    authoritativeSource: {
      cbetaXmlId: 'T20n1113B',
      cbetaRawUrl: 'https://raw.githubusercontent.com/cbeta-org/xml-p5/master/T/T20/T20n1113B.xml',
      taishoLocation: 'T20, no. 1060, p. 106c–107b; T20, no. 1113B, p. 498a–501b',
      sanskritEditionCitation:
        'Sylvain Lévi / DSBC 820/2949 (Nīlakaṇṭha-nāma-hṛdaya) & CEToM THT 3187 (Kizil Brāhmī MS)',
      tangPhoneticNotes: ['二合', '引', '彈舌'],
      rawExcerpt: '<cb:tt><cb:t xml:lang="sa-Sidd"><g ref="#SD-A5A9"/></cb:t><cb:t xml:lang="zh-Hant">南</cb:t></cb:tt>',
      crossRefs: {
        taishoIds: ['T20n1060', 'T20n1064', 'T20n1113B'],
        fangshanIds: ['F28n1071', 'F24n0761', 'F27n1050', 'F27n1064'],
        tohokuIds: ['Toh 679', 'Toh 902'],
        rktsIds: ['K679', 'D679', 'D902'],
        dsbcIds: ['820/2949', '824/2953'],
        buddhaNexusIds: ['K12n2949u'],
        idpOrCetomIds: ['THT 3187', 'Pelliot tibétain 42']
      }
    }
  },
  {
    id: 'surangama-dharani',
    titleZh: '大佛頂如來放光悉怛多般怛囉大神力都攝一切咒王陀羅尼',
    shortTitleZh: '楞嚴咒',
    titleSanskrit: 'Śūraṅgama-tathāgatoṣṇīṣa-sitātapatrā-mahāpratyaṅgirā-dhāraṇī',
    titleDevanagari: slp1ToDevanagari(iastToSlp1('Śūraṅgama-tathāgatoṣṇīṣa-sitātapatrā-mahāpratyaṅgirā-dhāraṇī', 'strict')),
    titleSiddham: slp1ToSiddhamUnicode(iastToSlp1('Śūraṅgama-tathāgatoṣṇīṣa-sitātapatrā-mahāpratyaṅgirā-dhāraṇī', 'strict')),
    titleTibetan: 'དེ་བཞིན་གཤེགས་པའི་གཙུག་ཏོར་ནས་བྱུང་བའི་གདུགས་དཀར་པོ་ཅན་གཞན་གྱིས་མི་ཐུབ་པ་ཕྱིར་ཟློག་པ་ཆེན་མོ།',
    titleEn: 'Great Śūraṅgama Tathāgata-Uṣṇīṣa Sitātapatrā Mahāpratyaṅgirā Dhāraṇī',
    category: 'major-dharanis',
    deity: '釋迦牟尼佛頂化佛・大白傘蓋佛母 (Tathāgatoṣṇīṣa-Sitātapatrā)',
    taishoId: 'T19n0945',
    translator: '唐・般剌蜜帝 (Pramiti) 譯（參校唐・不空 T19n0975《法要》、元・沙囉巴 T19n0976、元・真智 T19n0977 大白傘蓋諸譯本）',
    period: '唐神龍元年 (705 CE)',
    summaryZh:
      '《大佛頂首楞嚴經》卷七所載「咒中之王」，全咒分五會（毘盧真法會、釋尊應化會、觀音合同會、金剛藏折攝會、文殊弘傳會），與梵本《一切如來白傘蓋大佛頂大迴遮母陀羅尼》（bsu004_u.htm）及房山石經《釋教最上乘秘密藏陀羅尼集》同源互證。以下為五會核心節錄。',
    ritualBenefits:
      '十方如來依此咒心成無上正遍知覺，降伏天魔外道，破除一切諸惡咒術，成就首楞嚴王三昧。',
    gretilRecordId: 'gretil-bsu004',
    verses: [
      makeVerse(
        1,
        '第一會・毘盧真法會（五部如來與諸聖眾歸命・節錄）',
        'namas tathāgata-sugatāyārhate samyaksaṃbuddhāya | sarva-tathāgata-buddha-koṭyuṣṇīṣaṃ | namaḥ sarva-buddha-bodhisattvebhyaḥ | namaḥ saptānāṃ samyaksaṃbuddha-koṭīnāṃ sa-śrāvaka-saṃghānām | namo loke \'rhatāṃ | namaḥ srotāpannānāṃ | namaḥ sakṛdāgāmināṃ | namo \'nāgāminām | namo bhagavate tathāgata-kulāya | namaḥ padma-kulāya | namo vajra-kulāya | namo maṇi-kulāya | namo gaja-kulāya |',
        '南無薩怛他蘇伽多耶。阿囉訶帝。三藐三菩陀寫。薩怛他佛陀俱胝瑟尼釤。南無薩婆勃陀勃地薩跢鞞弊。南無薩多南。三藐三勃陀俱知喃。娑舍囉婆迦僧伽喃。南無盧雞阿羅漢哆喃。南無蘇盧多波那喃。南無娑羯唎陀伽彌喃。南無阿那伽彌喃。南無婆伽婆帝多他伽跢俱囉耶。南無般頭摩俱囉耶。南無跋闍羅俱囉耶。南無摩尼俱囉耶。南無伽闍俱囉耶。',
        '歸命如來、善逝、應供、正遍知！歸命一切如來佛頂！歸命一切諸佛菩薩！歸命七俱胝正等正覺暨聲聞僧伽！歸命世間諸阿羅漢、須陀洹、斯陀含、阿那含！歸命如來部、蓮華部、金剛部、寶部、象部（伽闍部）五部聖眾！',
        'Homage to the Tathāgata, Sugata, Arhat, Perfectly Awakened One, and the Uṣṇīṣa of koṭis of Buddhas! Homage to all Buddhas and Bodhisattvas! Homage to the seven koṭis of Perfectly Awakened Buddhas together with the Saṃgha of Śrāvakas! Homage to the Arhats, Stream-enterers, Once-returners, Non-returners, and the Five Families (Tathāgata, Padma, Vajra, Maṇi, Gaja/Elephant)!',
        ['二合', '引'],
        [
          makeWord('namaḥ', '南無', '歸命、頂禮', 'Homage to', 'namas-', 'Indecl.'),
          makeWord('sarva-buddha-bodhisattvebhyaḥ', '薩婆勃陀勃地薩跢鞞弊', '一切諸佛菩薩眾', 'to all Buddhas and Bodhisattvas', 'sarva-buddha-bodhisattva-', 'Dat. Pl. Masc. (第四格複數)', '二合'),
          makeWord('saptānāṃ', '薩多南', '七數之', 'of the seven', 'saptan-', 'Gen. Pl. (第六格・屬格)'),
          makeWord('samyaksaṃbuddha-koṭīnāṃ', '三藐三勃陀俱知喃', '正遍知百千萬億眾', 'of koṭis of Perfectly Awakened Ones', 'samyak-saṃbuddha-koṭi-', 'Gen. Pl.'),
          makeWord('gaja-kulāya', '伽闍俱囉耶', '象部（白象大勢力部）', 'to the Elephant (Gaja) Family', 'gaja-kula-', 'Dat. Sg. Neut.')
        ]
      ),
      makeVerse(
        2,
        '第一會・五大心咒與大白傘蓋無能勝總持 (Pañca-Hṛdaya & Sitātapatrā)',
        'ebhyo namaskṛtvā imāṃ bhagavataḥ sarva-tathāgatoṣṇīṣaṃ sitātapatraṃ nāma aparājitāṃ pratyaṅgirāṃ | sarva-bhūta-graha-nigraha-karaṇīṃ | para-vidyā-chedanīṃ | akāla-mṛtyu-paritrāṇa-karīṃ | sarva-bandhana-mokṣaṇīṃ | sarva-duṣṭa-duḥsvapna-nivāraṇīṃ | caturaśītīnāṃ graha-sahasrāṇāṃ vidhvaṃsana-karīṃ |',
        '帝瓢南無薩羯唎多。翳曇婆伽婆多。薩怛他伽都瑟尼釤。薩怛多般怛㘕。南無阿婆囉視耽。般囉帝揚岐囉。薩囉婆部多揭囉訶。尼羯囉訶揭迦囉訶尼。跋囉毖地耶叱陀儞。阿迦囉蜜唎柱。般唎怛囉耶儜揭唎。薩囉婆槃陀那目叉尼。薩囉婆突瑟吒。突悉乏般那儞伐囉尼。赭都囉失帝南。羯囉訶娑訶薩囉若闍。毘多崩娑那羯唎。',
        '頂禮如上諸聖已，宣說世尊一切如來佛頂大白傘蓋無能勝大迴遮母：能降伏一切部多鬼神、斷除一切外道惡咒（叱陀你）、救護非時橫死（阿迦囉蜜唎柱般唎怛囉耶儜揭唎）、解脫一切繫縛、摧壞八萬四千星曜魔障！',
        'Having bowed to these, I proclaim the Invincible Pratyaṅgirā called the White Parasol of the Uṣṇīṣa of All Tathāgatas: subduing all spirits, severing hostile spells (chedanī), rescuing from untimely death (akālamṛtyu-paritrāṇakarī), releasing all bonds, and crushing 84,000 planetary demons!',
        ['五大心咒', '二合'],
        [
          makeWord('sitātapatraṃ', '薩怛多般怛㘕', '大白傘蓋佛頂', 'White Parasol', 'sitātapatrā-', 'Acc. Sg. Fem.'),
          makeWord('para-vidyā-chedanīṃ', '跋囉毖地耶叱陀儞', '斷除他方惡咒者（五大心咒首句）', 'Severer of hostile spells', 'para-vidyā-chedanī-', 'Acc. Sg. Fem.'),
          makeWord('akāla-mṛtyu-paritrāṇa-karīṃ', '阿迦囉蜜唎柱般唎怛囉耶儜揭唎', '救護非時橫死者（五大心咒核心）', 'Rescuer from untimely death', 'akāla-mṛtyu-paritrāṇa-karī-', 'Acc. Sg. Fem.')
        ]
      ),
      makeVerse(
        3,
        '第二會・釋尊應化會（虎𤙖都嚧雍摧伏群魔心咒）',
        'oṃ ṛṣi-gaṇa-praśaste sarva-tathāgatoṣṇīṣa-sitātapatre hūṃ ṭrūṃ jambhana-karī | hūṃ ṭrūṃ stambhana-karī | hūṃ ṭrūṃ para-vidyā-saṃbhakṣaṇa-karī | hūṃ ṭrūṃ sarva-yakṣa-rākṣasa-grahāṇāṃ vidhvaṃsana-karī | hūṃ ṭrūṃ rakṣa rakṣa māṃ |',
        '烏𤙖。唎瑟揭拏。般剌舍悉多。薩怛他伽都瑟尼釤。虎𤙖都嚧雍。瞻婆那。虎𤙖都嚧雍。悉耽婆那。虎𤙖都嚧雍。波羅瑟地耶三般叉拏羯囉。虎𤙖都嚧雍。薩婆藥叉喝囉剎娑。揭囉訶若闍。毘騰崩薩那羯囉。虎𤙖都嚧雍。囉叉。',
        '唵！眾仙讚歎之一切如來佛頂大白傘蓋尊！吽、都嚧雍，鎮伏！吽、都嚧雍，制止！吽、都嚧雍，吞啖一切外道惡咒！吽、都嚧雍，摧壞一切藥叉羅剎鬼神！吽、都嚧雍，護持於我！',
        'Oṃ! O White Parasol of the Uṣṇīṣa of All Tathāgatas, praised by the sages! Hūṃ ṭrūṃ, Crusher! Hūṃ ṭrūṃ, Immobilizer! Hūṃ ṭrūṃ, Devourer of hostile spells! Hūṃ ṭrūṃ, Destroyer of all Yakṣas and Rākṣasas! Hūṃ ṭrūṃ, protect me!',
        ['二合', '三合'],
        [
          makeWord('hūṃ ṭrūṃ', '虎𤙖都嚧雍', '金剛佛頂摧破結界種子字', 'Vajra-Uṣṇīṣa seed syllables', 'hūṃ ṭrūṃ', 'Bīja'),
          makeWord('jambhana-karī', '瞻婆那', '能作鎮伏摧破者', 'Crusher of obstacles', 'jambhana-karī-', 'Nom. Sg. Fem.'),
          makeWord('stambhana-karī', '悉耽婆那', '能作制止結縛者', 'Immobilizer of hostile forces', 'stambhana-karī-', 'Nom. Sg. Fem.')
        ]
      ),
      makeVerse(
        4,
        '第三會・觀音合同會（千臂大迴遮母與金剛劍橛斬咒・節錄）',
        'bhagavan sarva-tathāgatoṣṇīṣa pratyaṅgire mahā-sahasra-bhuje sahasra-śīrṣe koṭi-sahasra-netre abhedye jvalita-ṭaṃkāri mahā-vajrodhara tribhuvana-maṇḍala oṃ svastir bhavatu mama | vidyāṃ chindayāmy asinā kīlayāmi vajreṇa |',
        '婆伽梵。薩怛他伽都瑟尼釤。波囉點闍吉唎。摩訶娑訶薩囉勃樹。娑訶薩囉室唎沙。俱知娑訶薩泥帝㘑。阿弊提視婆唎多。吒吒甖迦。摩訶跋闍嚧陀囉。帝唎菩婆那曼茶囉。烏𤙖。莎悉帝薄婆都。麼麼。毘陀耶叱陀你阿悉那。枳攞野弭嚩日禮拏。',
        '世尊一切如來佛頂大迴遮母，千臂、千頭、百千萬億眼，不可破壞熾焰雷震（abhedye jvalita-ṭaṃkāri），大持金剛三界曼荼羅尊！唵！願我恒得吉祥安樂！我今以智慧利劍斬斷一切惡咒（chindayāmy asinā），以金剛橛釘伏邪術（kīlayāmi vajreṇa）！',
        'O Blessed One, Uṣṇīṣa of All Tathāgatas, Pratyaṅgirā of a thousand arms, a thousand heads, and koṭis of thousands of eyes, indestructible blazing thunderbolt-sounder (abhedye jvalita-ṭaṃkāri), Mahāvajrodhara, Maṇḍala of the Three Worlds: Oṃ, may well-being be mine! I sever hostile spells with the wisdom-sword (chindayāmy asinā) and pin them down with the Vajra-peg (kīlayāmi vajreṇa)!',
        ['二合', '引'],
        [
          makeWord('bhagavan', '婆伽梵', '世尊、薄伽梵', 'O Blessed One', 'bhagavat-', 'Voc. Sg. Masc.'),
          makeWord('abhedye jvalita-ṭaṃkāri', '阿弊提視婆唎多', '不可破壞熾焰威耀（參校 GRETIL bsu004_u.htm: abhedye jvalitaṭaṃkāri，對應 T19n0945「阿弊提視婆唎多 吒吒甖迦」）', 'O Indestructible One, Blazing Thunderbolt-Sounder (collated w/ bsu004_u.htm)', 'abhedya- + jvalita-ṭaṃkārī-', 'Voc. Sg. Fem.'),
          makeWord('tribhuvana-maṇḍala', '帝唎菩婆那曼茶囉', '三界大曼荼羅', 'Maṇḍala of the Three Worlds', 'tri-bhuvana-maṇḍala-', 'Voc./Stem'),
          makeWord('vidyāṃ chindayāmy asinā', '毘陀耶叱陀你阿悉那', '以智慧劍斬斷彼惡咒（參校 bsu004_u.htm）', 'I sever the spell with a sword', 'vidyā- + √chid- + asi-', '1st Sg. Pres. + Inst. Sg.'),
          makeWord('kīlayāmi vajreṇa', '枳攞野弭嚩日禮拏', '以金剛橛釘伏（參校 bsu004_u.htm）', 'I nail down with a vajra-peg', '√kīl- + vajra-', '1st Sg. Pres. + Inst. Sg.')
        ]
      ),
      makeVerse(
        5,
        '第四會・金剛藏折攝會（五部金剛光焰護身印）',
        'namo bhagavate sarva-tathāgatoṣṇīṣa-sitātapatre | jvala jvala dhaka dhaka vidhaka vidhaka dara dara vidara vidara chinda chinda bhinda bhinda hūṃ hūṃ phaṭ phaṭ svāhā |',
        '南無婆伽婆帝。薩怛他伽都瑟尼釤。薩怛多般怛囉。入婆囉入婆囉。陀迦陀迦。毘陀迦毘陀迦。陀囉陀囉。毘陀囉毘陀囉。嗔陀嗔陀。頻陀頻陀。虎𤙖虎𤙖。泮吒泮吒。娑訶。',
        '歸命世尊一切如來佛頂大白傘蓋尊！熾然放光、焚燒魔障、劈裂邪網、斬斷無明、粉碎結縛！吽、吽！泮吒、泮吒！娑訶！',
        'Homage to Bhagavatī Sitātapatrā! Blaze, blaze! Burn, burn! Split, cleave, cut, shatter! Hūṃ hūṃ phaṭ phaṭ svāhā!',
        ['二合', '破障音'],
        [
          makeWord('jvala jvala', '入婆囉入婆囉', '熾然放光', 'Blaze, blaze!', '√jval-', '2nd Sg. Imperative'),
          makeWord('chinda chinda bhinda bhinda', '嗔陀嗔陀頻陀頻陀', '斬斷、劈碎一切魔網', 'Cut, cut! Split, split!', '√chid- / √bhid-', '2nd Sg. Imperative')
        ]
      ),
      makeVerse(
        6,
        '第五會・文殊弘傳會（十二由旬結界與大佛頂根本咒心・參校 F28n1071 節錄）',
        'dvādaśayojanābhyantareṇa dig-bandhaṃ karomi | tadyathā oṃ anale anale viśade viśade vīra vajradhare bandha bandhani vajrapāṇi phaṭ hūṃ trūṃ phaṭ svāhā |',
        '度嚩娜舍諭惹曩毗演多隸拏。提伽槃陀。迦嚕弭。怛姪他。唵。阿那隸阿那隸。毘舍提毘舍提。鞞囉跋闍囉陀唎。槃陀槃陀你。跋闍囉謗尼泮。虎信都嚧甕泮。莎訶。',
        '於十二由旬內結金剛界，一切諸惡鬼神不得侵入！即說咒心曰：唵！光明熾盛、光明熾盛，清淨無垢、清淨無垢，大勇猛持金剛者，結縛、結縛彼魔障，金剛手摧破！吽！敕嚕姆！泮！圓滿成就！（註：前導十二由旬結界句與雙疊「阿那隸阿那隸 毘舍提毘舍提」參校唐・不空系白傘蓋本 F28n1071 / T19n0976；T19n0945 原文單作「跢姪他 唵 阿那隸 毘舍提」）',
        'Within twelve yojanas I establish the directional boundary! Namely: Oṃ! O Fiery Radiance, O Pure Clarity, O Heroic Holder of the Vajra! Bind, bind! O Vajrapāṇi, shatter (phaṭ)! Hūṃ! Trūṃ! Phaṭ! Svāhā! (Introductory 12-yojana boundary & doubled anale/viśade collated with Tang Sitātapatrā F28n1071/T19n0976; T19n0945 reads single anale viśade.)',
        ['二合', '引', '破障音'],
        [
          makeWord('tadyathā', '怛姪他', '即說咒曰', 'namely, thus', 'tad-yathā', 'Indecl.'),
          makeWord('oṃ', '唵', '法界體性種子字', 'Sacred seed syllable Oṃ', 'oṃ', 'Bīja'),
          makeWord('anale', '阿那隸', '智火熾盛尊', 'O Fiery One / Unobstructed Flame', 'anala-', 'Voc. Sg. Fem.'),
          makeWord('viśade', '毘舍提', '清淨無垢離塵尊', 'O Pure and Stainless One', 'viśadā-', 'Voc. Sg. Fem.'),
          makeWord('vīra', '鞞囉', '大勇猛無畏尊', 'O Heroic One', 'vīra-', 'Voc. Sg.'),
          makeWord('vajradhare', '跋闍囉陀唎', '持金剛杵者', 'O Holder of the Vajra', 'vajra-dharā-', 'Voc. Sg.', '二合'),
          makeWord('bandha bandhani', '槃陀槃陀你', '結界縛魔、能結縛母', 'Bind! O Binder of obstacles!', '√bandh-', 'Imperative + Voc. Sg.'),
          makeWord('vajrapāṇi', '跋闍囉謗尼', '金剛手菩薩', 'O Vajrapāṇi', 'vajra-pāṇi-', 'Voc. Sg.'),
          makeWord('phaṭ', '泮', '摧破一切無明魔障', 'Shatter! Destroy obstacles!', 'phaṭ', 'Astramantra Bīja'),
          makeWord('hūṃ', '虎信', '金剛部大菩提心種子字', 'Vajra seed syllable Hūṃ', 'hūṃ', 'Bīja'),
          makeWord('trūṃ', '都嚧甕', '大佛頂金剛光網種子字', 'Uṣṇīṣa-cakra seed syllable Trūṃ', 'trūṃ', 'Bīja', '二合'),
          makeWord('svāhā', '莎訶', '究竟圓滿成就', 'Hail! Accomplished!', 'svāhā', 'Indecl.')
        ]
      )
    ],
    authoritativeSource: {
      cbetaXmlId: 'T19n0945',
      cbetaRawUrl: 'https://raw.githubusercontent.com/cbeta-org/xml-p5/master/T/T19/T19n0945.xml',
      taishoLocation: 'T19, no. 945, p. 139a–141b',
      gretilId: 'bsu004_u.htm',
      gretilRawUrl: 'https://raw.githubusercontent.com/INDOLOGY/GRETIL-mirror/master/gretil.sub.uni-goettingen.de/gretil/1_sanskr/4_rellit/buddh/bsu004_u.htm',
      sanskritEditionCitation:
        'Ngawang Samten & Janardan Pandey (2002), Āryatathāgatoṣṇīṣasitātapatrāparājitāmahāpratyaṅgirāparamasiddhanāmadhāraṇī',
      tangPhoneticNotes: ['二合', '三合', '引'],
      rawExcerpt: '怛姪他唵阿那隸毘舍提鞞囉跋闍囉陀唎槃陀槃陀你跋闍囉謗尼泮虎信都嚧甕泮莎訶',
      crossRefs: {
        taishoIds: ['T19n0945', 'T19n0975', 'T19n0976', 'T19n0977'],
        fangshanIds: ['F27n1048', 'F27n1063', 'F28n1071'],
        tohokuIds: ['Toh 590', 'Toh 591', 'Toh 983'],
        rktsIds: ['K590', 'K591', 'D591', 'D983'],
        dsbcIds: ['20/222', '820/2949'],
        gretilIds: ['bsu004_u.htm'],
        buddhaNexusIds: ['K12bsu004_u']
      }
    }
  },
  {
    id: 'usnisavijaya-dharani',
    titleZh: '佛頂尊勝陀羅尼',
    shortTitleZh: '尊勝咒',
    titleSanskrit: 'Sarvadurgatipariśodhana-uṣṇīṣavijayā-dhāraṇī',
    titleDevanagari: slp1ToDevanagari(iastToSlp1('Sarvadurgatipariśodhana-uṣṇīṣavijayā-dhāraṇī', 'strict')),
    titleSiddham: slp1ToSiddhamUnicode(iastToSlp1('Sarvadurgatipariśodhana-uṣṇīṣavijayā-dhāraṇī', 'strict')),
    titleTibetan: 'ངན་འགྲོ་ཐམས་ཅད་ཡོངས་སུ་སྦྱོང་བ་གཙུག་ཏོར་རྣམ་པར་རྒྱལ་མའི་གཟུངས།',
    titleEn: 'Uṣṇīṣavijayā Dhāraṇī for Purifying All Evil Destinies',
    category: 'major-dharanis',
    deity: '尊勝佛頂尊・佛頂尊勝佛母 (Uṣṇīṣavijayā)',
    taishoId: 'T19n0974B',
    translator: '唐・悉曇梵漢對音本《佛頂尊勝陀羅尼》（T19n0974B，原題闕譯人，傳統歸不空系；參校佛陀波利譯本 T19n0967 及不空譯《念誦儀軌法》T19n0972）',
    period: '盛唐 (8th Century CE)',
    summaryZh:
      '唐代石經幢刻經最廣之無上總持。大正藏《佛頂尊勝陀羅尼》（T19n0974B，原題闕譯人，屬唐代不空系悉曇對音本，與不空譯《佛頂尊勝陀羅尼念誦儀軌法》T19n0972 相承）完整保存470組 `<cb:tt>` 悉曇梵字與漢語音譯、義釋夾注對照，為考訂唐代長安悉曇音系之最高權威文獻。以下節錄初段啟請與末段心印。',
    ritualBenefits:
      '淨除一切惡道，消滅百千劫積集重障，增延壽命，若書寫安於高幢、高山或塔中，影映塵沾皆得解脫惡趣。',
    cbetaInterlinearXmlId: 'T19n0974B',
    verses: [
      makeVerse(
        1,
        '初段・歸敬最勝世尊與根本灌頂啟請（核心節錄，Namaskāra & Abhiṣeka）',
        'namo bhagavate trailokyaprativiśiṣṭāya buddhāya bhagavate | tadyathā oṃ viśodhaya viśodhaya sama-sama samantāvabhāsa-spharaṇa-gati-gahana-svabhāva-viśuddhe abhiṣiñcatu māṃ sugata-vara-vacana amṛtābhiṣekair mahāmudrā-mantra-padaiḥ |',
        '曩謨婆誐嚩帝。怛賴路枳也。鉢囉底尾始瑟吒耶。沒馱耶。婆誐嚩帝。怛你也他。唵。尾戌馱也。尾戌馱也。娑摩娑摩。三滿多嚩婆娑。娑破囉拏。揭底伽訶曩。娑嚩婆嚩尾戌第。阿鼻詵左睹𤚥。蘇蘖多嚩囉嚩左曩。阿蜜慄多鼻矖罽。摩訶曼怛囉跛乃。',
        '歸命世尊、三界最勝無比佛陀世尊！即說咒曰：唵！極善清淨、極善清淨！平等無二、普照十方遍滿六趣深密自性清淨者！唯願以善逝妙言、甘露灌頂及大印真言句為我灌頂！（以下中段 āhara āhara 至 mahāmudre svāhā 從略）',
        'Homage to the Blessed One, the Buddha supreme throughout the Three Worlds! Namely: Oṃ! Purify, purify! Equal and balanced, naturally pure throughout all dense paths pervaded by universal light! Consecrate me with the supreme words of the Sugata, with ambrosial consecrations and great mudrā-mantra phrases! (Middle body abridged.)',
        ['二合', '引'],
        [
          makeWord('namo bhagavate', '曩謨婆誐嚩帝', '歸命世尊', 'Homage to the Blessed One', 'namas- + bhagavat-', 'Dat. Sg. Masc.', '二合'),
          makeWord('trailokyaprativiśiṣṭāya', '怛賴路枳也鉢囉底尾始瑟吒耶', '三界中最極殊勝者', 'to Him who is supreme in the three worlds', 'trailokya-prativiśiṣṭa-', 'Dat. Sg. Masc.', '二合、引'),
          makeWord('viśodhaya', '尾戌馱也', '能淨除者、令清淨', 'O Purifier! Purify!', 'vi-√śudh-', '2nd Sg. Imperative (Caus.)'),
          makeWord('sama-sama', '娑摩娑摩', '平等無二（T19n0974B 原刻作娑麼娑麼）', 'Equal, balanced', 'sama-', 'Voc./Stem'),
          makeWord('svabhāva-viśuddhe', '娑嚩婆嚩尾戌第', '自性清淨尊', 'O One of pure intrinsic nature', 'svabhāva-viśuddhā-', 'Voc. Sg. Fem.', '二合'),
          makeWord('abhiṣiñcatu māṃ', '阿鼻詵左睹𤚥', '唯願為我灌頂', 'May You consecrate me!', 'abhi-√ṣic- + mad-', '3rd Sg. Imperative + Acc. Sg.')
        ]
      ),
      makeVerse(
        2,
        '二段・末段金剛堅固淨身與大印結願（T19n0974B / T19n0967 末段暨佛頂心印）',
        'vajre vajra-garbhe vajraṃ bhavatu mama śarīraṃ sarva-sattvānāṃ ca kāya-pari-viśuddhe | sarva-gati-pariśuddhe | sarva-tathāgatāś ca me samāśvāsayantu | sarva-tathāgata-samāśvāsādhiṣṭhite budhya budhya vibudhya vibudhya bodhaya bodhaya vibodhaya vibodhaya samanta-pariśuddhe sarva-tathāgata-hṛdayādhiṣṭhānādhiṣṭhita-mahāmudre svāhā | oṃ bhrūṃ svāhā |',
        '嚩日哩。嚩日囉蘖陛。嚩日囕。婆嚩覩麼麼舍哩囕。薩嚩薩怛嚩難左迦野跛哩尾戍第。薩嚩誐底跛哩戍第。薩嚩怛他蘖多室者銘三麼濕嚩娑演覩。薩嚩怛他蘖多三麼濕嚩娑地瑟恥帝。沒地野沒地野。尾沒地野尾沒地野。冒馱野冒馱野。尾冒馱野尾冒馱野。三滿多跛哩戍第。薩嚩怛他蘖多紇哩娜野地瑟姹曩地瑟恥多摩賀母捺隸。娑嚩賀。唵。勃籠。娑嚩賀。',
        '金剛尊、金剛胎藏尊！願我身及一切有情之身皆成金剛堅固、究竟清淨！一切諸趣遍清淨尊！願一切如來悉皆安慰於我！一切如來安慰加持所加持者，覺悟、普遍覺悟，令開悟、令普遍開悟，普遍清淨尊，一切如來心加持所加持之大契印尊，娑嚩賀！唵，勃籠（附誦尊勝一字佛頂心印），娑嚩賀！',
        'O Vajra, Vajra-Womb! May my body and the bodies of all sentient beings become like a vajra, completely purified! O Purifier of all destinies! May all Tathāgatas console me! Blessed by the consolation of all Tathāgatas: awaken, fully awaken, enlighten, thoroughly enlighten! O Universally Pure Great Seal empowered by the heart-blessing of all Tathāgatas, svāhā! Oṃ bhrūṃ svāhā!',
        ['二合', '三合', '引'],
        [
          makeWord('vajra-garbhe', '嚩日囉蘖陛', '金剛胎藏尊', 'O Vajra-Womb', 'vajra-garbhā-', 'Voc. Sg. Fem.', '二合'),
          makeWord('sarva-gati-pariśuddhe', '薩嚩誐底跛哩戍第', '一切六趣惡道遍清淨尊', 'O Complete Purifier of all destinies', 'sarva-gati-pariśuddhā-', 'Voc. Sg. Fem.', '二合'),
          makeWord('samāśvāsayantu', '三麼濕嚩娑演覩', '願悉皆慰喻加持', 'May they console and reassure!', 'sam-ā-√śvas- (caus.)', '3rd Pl. Imperative', '二合'),
          makeWord('sarva-tathāgata-hṛdayādhiṣṭhānādhiṣṭhita-mahāmudre', '薩嚩怛他蘖多紇哩娜野地瑟姹曩地瑟恥多摩賀母捺隸', '一切如來心加持所加持大契印尊', 'O Great Seal empowered by the heart-blessing of all Tathāgatas', 'sarva-tathāgata-hṛdaya-adhiṣṭhāna-adhiṣṭhita-mahāmudrā-', 'Voc. Sg. Fem.', '二合'),
          makeWord('bhrūṃ', '勃籠', '一字金輪尊勝佛頂種子字', 'Uṣṇīṣavijayā / Ekākṣara seed syllable Bhrūṃ', 'bhrūṃ', 'Bīja', '二合、引')
        ]
      )
    ],
    authoritativeSource: {
      cbetaXmlId: 'T19n0974B',
      cbetaRawUrl: 'https://raw.githubusercontent.com/cbeta-org/xml-p5/master/T/T19/T19n0974B.xml',
      taishoLocation: 'T19, no. 974B, p. 384b–385c',
      sanskritEditionCitation:
        'Tang Siddhaṃ-Chinese Interlinear Edition (T19n0974B, 470 <cb:tt> pairs; cf. Amoghavajra T19n0972) & Cambridge CUL MS Add. 1680.8.1 / MS Add. 1447',
      tangPhoneticNotes: ['二合', '引', '三合'],
      rawExcerpt: '<cb:tt><cb:t xml:lang="sa-Sidd"><g ref="#SD-A5A9"/></cb:t><cb:t xml:lang="zh-Hant">曩</cb:t></cb:tt>',
      crossRefs: {
        taishoIds: ['T19n0974B', 'T19n0974E', 'T19n0972', 'T19n0967'],
        fangshanIds: ['F27n1062', 'F28n1071'],
        tohokuIds: ['Toh 597', 'Toh 984'],
        rktsIds: ['K597', 'D597', 'D984'],
        dsbcIds: ['820/2949'],
        cudlMsIds: ['MS-ADD-01680-00008-00001', 'MS-ADD-01326']
      }
    }
  },
  {
    id: 'sitatapatra-dharani',
    titleZh: '一切如來白傘蓋大佛頂陀羅尼',
    shortTitleZh: '大白傘蓋佛母咒',
    titleSanskrit: 'Ārya-tathāgatoṣṇīṣa-sitātapatrāparājitā-mahāpratyaṅgirā-dhāraṇī',
    titleDevanagari: slp1ToDevanagari(iastToSlp1('Ārya-tathāgatoṣṇīṣa-sitātapatrāparājitā-mahāpratyaṅgirā-dhāraṇī', 'strict')),
    titleSiddham: slp1ToSiddhamUnicode(iastToSlp1('Ārya-tathāgatoṣṇīṣa-sitātapatrāparājitā-mahāpratyaṅgirā-dhāraṇī', 'strict')),
    titleTibetan: 'འཕགས་པ་དེ་བཞིན་གཤེགས་པའི་གཙུག་ཏོར་ནས་བྱུང་བའི་གདུགས་དཀར་མོ་ཅན་གཞན་གྱིས་མི་ཐུབ་མ་ཕྱིར་ཟློག་པ་ཆེན་མོ།',
    titleEn: 'Noble Sitātapatrā Aparājitā Mahāpratyaṅgirā Dhāraṇī',
    category: 'major-dharanis',
    deity: '一切如來頂髻大白傘蓋無敵佛母 (Sitātapatrā Aparājitā)',
    taishoId: 'T19n0976',
    translator: '元・沙囉巴 (Prajñāśrī / Shes rab dpal) 譯（T19n0976）；參校唐・不空譯《法要》（T19n0975）及元・真智譯本（T19n0977）',
    period: '盛唐至元代 (8th–14th Century CE)',
    summaryZh:
      '從釋迦牟尼如來無見頂相化現之大白傘蓋佛母根本大迴遮法，梵本完存於尼泊爾 DSBC (20/222) 及 GRETIL (bsu004_u.htm)，德格版甘珠爾 Toh 591/983 亦有精密對勘。',
    ritualBenefits:
      '迴遮八萬四千災障、惡星變怪、非時橫死及一切怨敵厭禱咒詛，護國息災最極威猛。',
    gretilRecordId: 'gretil-bsu004',
    verses: [
      makeVerse(
        1,
        '初段・大白傘蓋無能勝佛母歸敬與迴遮本誓 (Sitātapatrā Namaskāra)',
        'namaḥ sarva-buddha-bodhisattvebhyaḥ | oṃ namaḥ sarva-tathāgatoṣṇīṣa-sitātapatrāparājitā-pratyaṅgirāyai | sarva-bhūta-graha-nigraha-karaṇīṃ para-vidyā-chedanīṃ akāla-mṛtyu-paritrāṇa-karīṃ sarva-bandhana-mokṣaṇīṃ svāhā |',
        '曩莫薩嚩沒馱冒地薩怛吠毘藥。唵。曩莫薩嚩怛他蘗都瑟尼沙。悉怛多鉢怛囉。阿婆囉視多。鉢囉底揚岐囉曳。薩嚩部多揭囉訶。尼揭囉訶迦囉抳。鉢囉尾你也叱陀儞。阿迦囉蜜慄柱。鉢哩怛囉拏迦哩。薩嚩槃陀那目叉抳。娑嚩訶。',
        '歸命一切諸佛菩薩！唵！頂禮一切如來佛頂大白傘蓋無能勝大迴遮母！能降伏一切部多鬼神、斷除一切外道惡咒、救護一切非時橫死、解脫一切繫縛枷鎖，娑嚩訶！',
        'Homage to all Buddhas and Bodhisattvas! Oṃ! Homage to the Invincible Pratyaṅgirā, the White Parasol of the Uṣṇīṣa of All Tathāgatas, who subdues all spirits, severs hostile spells, rescues from untimely death, and releases from all bonds, svāhā!',
        ['二合', '引'],
        [
          makeWord('sitātapatrāparājitā', '悉怛多鉢怛囉阿婆囉視多', '大白傘蓋無能勝佛母', 'Invincible White Parasol', 'sitātapatrā-aparājitā-', 'Voc./Stem Fem.'),
          makeWord('para-vidyā-chedanīṃ', '鉢囉尾你也叱陀儞', '斷除他方惡咒者', 'Severer of hostile spells', 'para-vidyā-chedanī-', 'Acc. Sg. Fem.')
        ]
      ),
      makeVerse(
        2,
        '二段・大白傘蓋堅甲根本心咒 (Sitātapatrā Kavaca & Hṛdaya)',
        'oṃ sarva-tathāgatoṣṇīṣa-sitātapatre hūṃ druṃ hrīḥ ṣṭauṃ | jambhanī-karīṃ stambhanī-karīṃ mohanī-karīṃ para-vidyā-saṃbhakṣaṇa-karīṃ sarva-duṣṭānāṃ stambhana-karīṃ svāhā | hūṃ mama hūṃ ni svāhā |',
        '唵。薩嚩怛他蘖多烏瑟尼沙。悉怛多鉢怛隸。吽。都嚧雍。紇哩。瑟吒吽。瞻婆那迦哩。悉耽婆那迦哩。謨訶那迦哩。鉢囉尾你也三般叉拏迦哩。薩嚩訥瑟吒喃悉耽婆那迦哩。娑嚩訶。吽。摩摩。吽。尼。娑嚩訶。',
        '唵！一切如來佛頂大白傘蓋尊！吽！都嚧雍！紇哩！瑟吒吽！能作鎮伏、能作制止、能令迷悶、能吞啖一切外道惡咒、能制伏一切惡暴有情者，娑嚩訶！吽！護我（mama）！吽！尼！娑嚩訶！',
        'Oṃ! O White Parasol of the Uṣṇīṣa of all Tathāgatas! Hūṃ druṃ hrīḥ ṣṭauṃ! She who crushes, immobilizes, confounds, and devours hostile spells, immobilizing all wicked beings, svāhā! Hūṃ mama hūṃ ni svāhā!',
        ['二合', '三合', '引'],
        [
          makeWord('sarva-tathāgatoṣṇīṣa-sitātapatre', '薩嚩怛他蘖多烏瑟尼沙悉怛多鉢怛隸', '一切如來頂髻白傘蓋佛母', 'O White Parasol of all Tathāgata-Uṣṇīṣas', 'sarva-tathāgata-uṣṇīṣa-sitātapatrā-', 'Voc. Sg. Fem.', '二合'),
          makeWord('jambhanī-karīṃ', '瞻婆那迦哩', '能作摧伏者', 'Maker of crushing/subduing', 'jambhanī-karī-', 'Acc. Sg. Fem.'),
          makeWord('stambhanī-karīṃ', '悉耽婆那迦哩', '能作制止結縛者', 'Maker of immobilization', 'stambhanī-karī-', 'Acc. Sg. Fem.', '二合'),
          makeWord('para-vidyā-saṃbhakṣaṇa-karīṃ', '鉢囉尾你也三般叉拏迦哩', '能吞啖他方惡咒者', 'Devourer of hostile spells', 'para-vidyā-saṃbhakṣaṇa-karī-', 'Acc. Sg. Fem.'),
          makeWord('mama', '摩摩', '於我、護我（行者自稱）', 'of me / for me', 'mad-', 'Gen./Dat. Sg. (第六/四格)')
        ]
      ),
      makeVerse(
        3,
        '三段・千輻金輪護身結界隨心真言 (Upahṛdaya Rakṣā)',
        'tadyathā oṃ anale anale khasame khasame vīre vīre saumye saumye sarva-buddhādhiṣṭhānādhiṣṭhite sarva-tathāgatoṣṇīṣa-sitātapatre sarva-duṣṭa-cittānāṃ hūṃ phaṭ svāhā |',
        '怛你也他。唵。阿那隸阿那隸。佉娑謎佉娑謎。尾隸尾隸。蘇謎蘇謎。薩嚩沒馱地瑟姹那地瑟恥帝。薩嚩怛他蘗都瑟尼沙悉怛多鉢怛隸。薩嚩訥瑟吒質多喃。吽。泮吒。娑嚩訶。',
        '即說咒曰：唵！智火熾盛、等虛空界、勇猛無畏（vīre）、寂靜調柔、一切諸佛加持所加持之一切如來佛頂大白傘蓋尊！摧破一切惡心怨害者，吽！泮吒！娑嚩訶！',
        'Namely: Oṃ! O Fiery One, Equal to the Sky, Heroic (vīre), Gentle, blessed with the empowerment of all Buddhas, O Sitātapatrā, shatter all wicked-minded ones, hūṃ phaṭ svāhā!',
        ['二合', '破障音'],
        [
          makeWord('khasame', '佉娑謎', '等虛空無礙尊', 'O One Equal to Space', 'khasamā-', 'Voc. Sg. Fem.'),
          makeWord('vīre', '尾隸', '勇猛無畏尊（對勘 bsu004_u.htm: vīre 2）', 'O Heroic One', 'vīrā-', 'Voc. Sg. Fem.'),
          makeWord('sarva-buddhādhiṣṭhānādhiṣṭhite', '薩嚩沒馱地瑟姹那地瑟恥帝', '一切諸佛加持所加持尊', 'O One empowered by the blessing of all Buddhas', 'sarva-buddha-adhiṣṭhāna-adhiṣṭhitā-', 'Voc. Sg. Fem.')
        ]
      )
    ],
    authoritativeSource: {
      cbetaXmlId: 'T19n0976',
      cbetaRawUrl: 'https://raw.githubusercontent.com/cbeta-org/xml-p5/master/T/T19/T19n0976.xml',
      taishoLocation: 'T19, no. 976, p. 399a–404c',
      gretilId: 'bsu004_u.htm',
      gretilRawUrl: 'https://raw.githubusercontent.com/INDOLOGY/GRETIL-mirror/master/gretil.sub.uni-goettingen.de/gretil/1_sanskr/4_rellit/buddh/bsu004_u.htm',
      sanskritEditionCitation:
        'Ngawang Samten & Janardan Pandey (2002), DSBC Sutra no. 4 (bsu004_u.htm) & 84000 Toh 591/983',
      tangPhoneticNotes: ['二合', '三合', '引'],
      rawExcerpt: 'tadyathā om anane 2 khakhane 2 vīṣama 2 vīre 2 maunya 2 śānte 2 dānte 2 vajradhara bandhabandhani vajrapāṇe phaṭ',
      crossRefs: {
        taishoIds: ['T19n0975', 'T19n0976', 'T19n0977', 'T19n0945'],
        fangshanIds: ['F27n1048', 'F27n1063'],
        tohokuIds: ['Toh 591', 'Toh 983'],
        rktsIds: ['K591', 'D591', 'D983'],
        dsbcIds: ['20/222'],
        gretilIds: ['bsu004_u.htm'],
        buddhaNexusIds: ['K12bsu004_u'],
        cudlMsIds: ['MS-ADD-01326']
      }
    }
  },
  {
    id: 'mahapratisara-dharani',
    titleZh: '普遍光明清淨熾盛如意寶印心無能勝大明王大隨求陀羅尼',
    shortTitleZh: '大隨求陀羅尼',
    titleSanskrit: 'Mahāpratisarā-mahāvidyārājñī-dhāraṇī',
    titleDevanagari: slp1ToDevanagari(iastToSlp1('Mahāpratisarā-mahāvidyārājñī-dhāraṇī', 'strict')),
    titleSiddham: slp1ToSiddhamUnicode(iastToSlp1('Mahāpratisarā-mahāvidyārājñī-dhāraṇī', 'strict')),
    titleTibetan: 'འཕགས་པ་སོ་སོར་འབྲང་མ་ཆེན་མོ་ཞེས་བྱ་བའི་གཟུངས།',
    titleEn: 'Great Queen of Vidyās Mahāpratisarā Dhāraṇī',
    category: 'major-dharanis',
    deity: '大隨求佛母（五護陀羅尼之首）(Mahāpratisarā Mahāvidyārājñī)',
    taishoId: 'T20n1153',
    translator: '唐・不空三藏 (Amoghavajra) 譯',
    period: '盛唐 (8th Century CE)',
    summaryZh:
      '印度與尼泊爾佛教「五護陀羅尼」（Pañcarakṣā）之首部大經。不空三藏譯本（T20n1153）保存3,688個 `#SD-*` 悉曇梵字，Gergely Hidas 教授（2012）據劍橋與牛津貝葉寫本完成梵文精校本（mahpratu.htm）。',
    ritualBenefits:
      '隨眾生所求一切世出世間悉地無不果遂，佩帶此咒能除一切罪障、雷電火災、王難刀兵，臨終決定往生極樂。',
    cbetaInterlinearXmlId: 'T20n1153',
    gretilRecordId: 'gretil-mahpratu',
    verses: [
      makeVerse(
        1,
        '初段・根本真言核心句（節錄，Mūla-Vidyā）',
        'namaḥ sarva-tathāgatebhyo \'rhadbhyaḥ samyaksaṃbuddhebhyaḥ | oṃ vipula-garbhe vipula-vimale jaya-garbhe vajra-jvālā-garbhe gati-gahane gagana-viśodhani sarva-pāpa-viśodhani oṃ guṇavati gagana-vicāriṇi giri-giri gamari-gamari gaha-gaha gārgari-gārgari gagari-gagari gambhāri-gambhāri gabhīre-gabhīre svāhā |',
        '南無薩嚩怛他蘗帝毘藥。阿囉𠿒毘藥。三藐三佛陀毘藥。唵。毘補攞蘗陛。毘補攞尾摩隸。惹耶蘗陛。嚩日囉入嚩攞蘗陛。蘗底蘗訶儞。蘗蘗那尾戌陀儞。薩嚩播波尾戌陀儞。唵。窶拏嚩底。蘗蘗那尾左哩儞。儗哩儗哩。誐麼哩誐麼哩。虐賀虐賀。蘖誐哩蘖誐哩。誐誐哩誐誐哩。儼婆哩儼婆哩。誐毘隸誐毘隸。娑嚩訶。',
        '歸命一切如來、應供、正遍知！唵！廣博胎藏尊、廣博無垢尊、尊勝胎藏尊、金剛火焰胎藏尊、深密行道尊、淨除虛空尊、淨除一切罪障尊！唵！具足功德母、遊行虛空母、甚深無量尊，娑嚩訶！',
        'Homage to all Tathāgatas, Arhats, Perfectly Awakened Ones! Oṃ! O Vast Womb, Vast Stainless One, Victorious Womb, Vajra-Flame Womb, Deep Path, Sky-Purifier, Purifier of all sins! Oṃ! O Virtuous One coursing through the sky, profound and fathomless, svāhā!',
        ['二合', '引'],
        [
          makeWord('vipula-garbhe', '毘補攞蘗陛', '廣博胎藏母', 'O Vast Womb / Matrix', 'vipula-garbhā-', 'Voc. Sg. Fem.', '二合'),
          makeWord('vipula-vimale', '毘補攞尾摩隸', '廣大離垢清淨母', 'O Vast Stainless One', 'vipula-vimalā-', 'Voc. Sg. Fem.'),
          makeWord('vajra-jvālā-garbhe', '嚩日囉入嚩攞蘗陛', '金剛熾焰胎藏母', 'O Matrix of Vajra-Flames', 'vajra-jvālā-garbhā-', 'Voc. Sg. Fem.', '二合'),
          makeWord('sarva-pāpa-viśodhani', '薩嚩播波尾戌陀儞', '淨除一切罪業母', 'O Purifier of all evil karmas', 'sarva-pāpa-viśodhanī-', 'Voc. Sg. Fem.', '二合')
        ]
      ),
      makeVerse(
        2,
        '二段・大隨求隨心真言 (Upahṛdaya Mantra)',
        'oṃ bhara bhara saṃbhara saṃbhara indriya-viśodhani hūṃ hūṃ ruru cale svāhā |',
        '唵。婆囉婆囉。三婆囉三婆囉。印捺哩耶尾戌馱儞。吽吽。嚕嚕。左隸。娑嚩訶。',
        '唵！任持、任持，積集資糧、積集資糧，清淨諸根尊！吽、吽！光明疾速妙行母，娑嚩訶！',
        'Oṃ! Sustain, sustain! Accumulate, accumulate! O Purifier of the faculties! Hūṃ hūṃ! O Radiant Swift-Moving One, svāhā!',
        ['二合', '引'],
        [
          makeWord('bhara bhara', '婆囉婆囉', '護持、任持', 'Sustain, support!', '√bhṛ-', '2nd Sg. Imperative'),
          makeWord('saṃbhara saṃbhara', '三婆囉三婆囉', '圓滿積集福智資糧', 'Accumulate, bring together!', 'sam-√bhṛ-', '2nd Sg. Imperative'),
          makeWord('indriya-viśodhani', '印捺哩耶尾戌馱儞', '清淨六根者', 'O Purifier of the sense-faculties', 'indriya-viśodhanī-', 'Voc. Sg. Fem.', '二合'),
          makeWord('ruru cale', '嚕嚕左隸', '光明妙行尊', 'O Radiant Moving One', 'ruru-calā-', 'Voc. Sg. Fem.')
        ]
      )
    ],
    authoritativeSource: {
      cbetaXmlId: 'T20n1153',
      cbetaRawUrl: 'https://raw.githubusercontent.com/cbeta-org/xml-p5/master/T/T20/T20n1153.xml',
      taishoLocation: 'T20, no. 1153, p. 616a–637b',
      gretilId: 'mahpratu.htm',
      gretilRawUrl: 'https://raw.githubusercontent.com/INDOLOGY/GRETIL-mirror/master/gretil.sub.uni-goettingen.de/gretil/1_sanskr/4_rellit/buddh/mahpratu.htm',
      sanskritEditionCitation:
        'Gergely Hidas (2012), Mahāpratisarā-Mahāvidyārājñī: The Great Amulet, Great Queen of Spells (mahpratu.htm / psarkdhu.htm)',
      tangPhoneticNotes: ['二合', '三合', '引'],
      rawExcerpt: '<p xml:lang="sa-Sidd" cb:type="dharani"><g ref="#SD-A5A9"/></p>',
      crossRefs: {
        taishoIds: ['T20n1153', 'T20n1154'],
        fangshanIds: ['F27n1061', 'F28n1071'],
        tohokuIds: ['Toh 561'],
        rktsIds: ['K561', 'D561'],
        dsbcIds: ['10'],
        gretilIds: ['mahpratu.htm', 'psarkdhu.htm'],
        buddhaNexusIds: ['K12mahpratu'],
        cudlMsIds: ['MS-ADD-01326', 'MS-ADD-01680-00008-00002']
      }
    }
  },
  {
    id: 'guhyadhatukaranda-dharani',
    titleZh: '一切如來心秘密全身舍利寶篋印陀羅尼',
    shortTitleZh: '寶篋印陀羅尼',
    titleSanskrit: 'Sarvatathāgatādhiṣṭhāna-hṛdaya-guhyadhātukaraṇḍa-mudrā-dhāraṇī',
    titleDevanagari: slp1ToDevanagari(iastToSlp1('Sarvatathāgatādhiṣṭhāna-hṛdaya-guhyadhātukaraṇḍa-mudrā-dhāraṇī', 'strict')),
    titleSiddham: slp1ToSiddhamUnicode(iastToSlp1('Sarvatathāgatādhiṣṭhāna-hṛdaya-guhyadhātukaraṇḍa-mudrā-dhāraṇī', 'strict')),
    titleTibetan: 'དེ་བཞིན་གཤེགས་པ་ཐམས་ཅད་ཀྱི་བྱིན་གྱིས་བརླབས་ཀྱི་སྙིང་པོ་གསང་བ་རིང་བསྲེལ་གྱི་ཟ་མ་ཏོག་ཅེས་བྱ་བའི་གཟུངས།',
    titleEn: 'Dhāraṇī of the Seal of the Casket of Secret Relics of the Heart-Blessing of All Tathāgatas',
    category: 'major-dharanis',
    deity: '十方三世一切如來全身舍利寶塔 (Sarvatathāgata-Guhyadhātukaraṇḍa)',
    taishoId: 'T19n1022A',
    translator: '唐・不空三藏 (Amoghavajra) 譯',
    period: '盛唐 (8th Century CE)',
    summaryZh:
      '漢傳與日本密教造塔供養最核心之陀羅尼（如杭州雷峰塔吳越王錢俶藏經、日本770年《百萬塔陀羅尼》CUDL PR-FG-00870）。T19n1022A 附有262個 `#SD-*` 悉曇梵字，84000 佛典工程（Toh 507, 883）亦已完成標準梵藏英對勘。以下節錄初段歸命與末段結願句。',
    ritualBenefits:
      '安置此咒於塔像中，即同十方三世一切如來全身舍利聚於一塔，禮拜右繞即滅五無間罪，速證菩提。',
    cbetaInterlinearXmlId: 'T19n1022A',
    verses: [
      makeVerse(
        1,
        '初段・三世如來歸命與法輪莊嚴句（初段節錄，Tryadhvika-Tathāgata Homage）',
        'namas tryadhvikānāṃ sarva-tathāgatānām | oṃ bhuvi bhavanavare vacare | caṭa caṭa culu culu | dhara dhara sarva-tathāgata-dhātu-dhare padmaṃ bhavati jaya-vare mucule smara tathāgata-dharmacakra-pravartana vajra-bodhi-maṇḍalālaṃkārālaṃkṛte sarva-tathāgatādhiṣṭhite bodhaya bodhaya bodhi bodhi budhya budhya saṃbodhani saṃbodhaya |',
        '那莫悉怛哩野地尾迦南。薩嚩怛他蘗多南。唵。部尾婆嚩娜嚩隸。嚩者𠼝。左吒左吒。祖嚕祖嚕。馱囉馱囉。薩嚩怛他蘗多馱睹馱隸。鉢納𤚥婆嚩底。惹也嚩隸。畝祖犁。娑摩囉。怛他蘗多達磨斫迦囉鉢囉嚩栗多娜。嚩日囉冒地曼拏楞迦囉楞訖慄帝。薩嚩怛他蘗多地瑟恥帝。冒馱也冒馱也。冒地冒地。沒馱沒馱。參冒馱儞參冒馱也。',
        '歸命三世一切如來！唵！於大地勝妙宮殿中、勝妙行處，震動顯現，總持一切如來舍利法界者！蓮花開敷、最勝尊、解脫母（mucule），憶念如來轉妙法輪，金剛菩提道場嚴飾莊嚴，一切如來威神加持，令覺悟、令開敷正覺！（中段 cala cala 至 sarva-tathāgata-hṛdaya-vajriṇi 從略，銜接下段末段）',
        'Homage to all Tathāgatas of the three times! Oṃ! In the supreme abode on earth, vacare, caṭa caṭa culu culu, dhara dhara, O Holder of the relics of all Tathāgatas! Padmaṃ bhavati jayavare mucule, remember the turning of the Dharma-wheel of the Tathāgatas, adorned with the ornaments of the vajra bodhimaṇḍa, blessed by all Tathāgatas: awaken, awaken, enlighten, enlighten! (Middle section abridged.)',
        ['二合', '三合', '引'],
        [
          makeWord('tryadhvikānāṃ', '悉怛哩野地尾迦南', '三世（過去現在未來）之', 'of the three times', 'tri-adhvika-', 'Gen. Pl. Masc.', '三合'),
          makeWord('vacare', '嚩者𠼝', '行處・言說勝處（T19n1022A 原刻作嚩者𠼝）', 'vacare (T19n1022A witness)', 'vacara-', 'Voc. Sg. Fem.'),
          makeWord('mucule', '畝祖犁', '解脫母（T19n1022A 原刻作畝祖犁）', 'O Liberating One (mucule)', 'muculā-', 'Voc. Sg. Fem.'),
          makeWord('sarva-tathāgata-dhātu-dhare', '薩嚩怛他蘗多馱睹馱隸', '任持一切如來舍利法界者', 'O Holder of the relics of all Tathāgatas', 'sarva-tathāgata-dhātu-dharā-', 'Voc. Sg. Fem.', '二合'),
          makeWord('tathāgata-dharmacakra-pravartana', '怛他蘗多達磨斫迦囉鉢囉嚩栗多娜', '如來轉妙法輪', 'turning the Dharma-wheel of the Tathāgata', 'tathāgata-dharmacakra-pravartana-', 'Voc./Stem', '二合'),
          makeWord('sarva-tathāgatādhiṣṭhite', '薩嚩怛他蘗多地瑟恥帝', '一切如來加持尊', 'O One blessed by all Tathāgatas', 'sarva-tathāgata-adhiṣṭhitā-', 'Voc. Sg. Fem.', '二合')
        ]
      ),
      makeVerse(
        2,
        '末段・如來秘密舍利印與寶塔莊嚴結願（T19n1022A / Toh 507 末段，Guhyadhātu-Stūpa Mudrā）',
        'saṃbhara saṃbhara sarva-tathāgata-guhya-dhāraṇī-mudre | buddhe subuddhe | sarva-tathāgatādhiṣṭhita-dhātu-garbhe svāhā | samayādhiṣṭhite svāhā | sarva-tathāgata-hṛdaya-dhātu-mudre svāhā | supratiṣṭhita-stūpe tathāgatādhiṣṭhite huru huru hūṃ hūṃ svāhā | oṃ sarva-tathāgatoṣṇīṣa-dhātu-mudrāṇi sarva-tathāgataṃ sa-dhātu-vibhūṣitādhiṣṭhite hūṃ hūṃ svāhā |',
        '參婆囉參婆囉。薩嚩怛他蘖多麌呬野馱囉抳畝涅犁。沒悌蘇沒悌。薩嚩怛他蘖多地瑟恥多馱覩蘖陛。娑嚩訶。參摩耶地瑟恥帝。娑嚩訶。薩嚩怛他蘖多紇哩那野馱覩畝捺𠼝。娑嚩訶。蘇鉢囉底瑟恥多薩覩閉。怛他蘖多地瑟恥帝。戶嚕戶嚕。吽吽。娑嚩訶。唵。薩嚩怛他蘖多塢瑟抳沙馱都畝捺囉尼。薩嚩怛他蘖單。娑馱都尾部使多地瑟恥帝。吽吽。娑嚩訶。',
        '積集資糧、積集資糧，一切如來秘密總持契印尊！覺者、善覺者！一切如來加持舍利胎藏尊，娑嚩訶！三昧耶加持尊，娑嚩訶！一切如來心舍利契印尊，娑嚩訶！善安立寶塔、如來威神加持尊，疾速成就，吽、吽，娑嚩訶！唵！一切如來頂髻舍利契印，一切如來全身舍利莊嚴加持尊，吽、吽，娑嚩訶！',
        'Accumulate, accumulate, O Seal of the Secret Dhāraṇī of All Tathāgatas! O Awakened, Well-Awakened One! O Relic-Womb blessed by all Tathāgatas, svāhā! O Blessed by the Samaya, svāhā! O Heart-Relic Seal of All Tathāgatas, svāhā! O Well-Established Stūpa blessed by the Tathāgatas, huru huru hūṃ hūṃ svāhā! Oṃ! O Uṣṇīṣa-Relic Seals of All Tathāgatas, blessed and adorned with the relics of all Tathāgatas, hūṃ hūṃ svāhā!',
        ['二合', '引'],
        [
          makeWord('sarva-tathāgata-guhya-dhāraṇī-mudre', '薩嚩怛他蘖多麌呬野馱囉抳畝涅犁', '一切如來秘密陀羅尼契印尊', 'O Seal of the Secret Dhāraṇī of All Tathāgatas', 'sarva-tathāgata-guhya-dhāraṇī-mudrā-', 'Voc. Sg. Fem.', '二合'),
          makeWord('dhātu-garbhe', '馱覩蘖陛', '舍利胎藏尊', 'O Relic-Womb', 'dhātu-garbhā-', 'Voc. Sg. Fem.', '二合'),
          makeWord('supratiṣṭhita-stūpe', '蘇鉢囉底瑟恥多薩覩閉', '善安立全身舍利寶塔尊', 'O Well-Established Stūpa', 'supratiṣṭhita-stūpa-', 'Loc./Voc. Sg.', '二合'),
          makeWord('sa-dhātu-vibhūṣitādhiṣṭhite', '娑馱都尾部使多地瑟恥帝', '具足全身舍利莊嚴加持尊', 'O One adorned and blessed with relics', 'sa-dhātu-vibhūṣita-adhiṣṭhitā-', 'Voc. Sg. Fem.', '二合')
        ]
      )
    ],
    authoritativeSource: {
      cbetaXmlId: 'T19n1022A',
      cbetaRawUrl: 'https://raw.githubusercontent.com/cbeta-org/xml-p5/master/T/T19/T19n1022A.xml',
      taishoLocation: 'T19, no. 1022A, p. 710a–712b',
      sanskritEditionCitation:
        'Amoghavajra Siddhaṃ Edition (T19n1022A, 262 #SD-* glyphs) & 84000 Open TEI (UT22084-088-001, Toh 507 & Toh 883)',
      tangPhoneticNotes: ['二合', '三合', '引'],
      rawExcerpt: '<p xml:lang="sa-Sidd" cb:type="dharani" xml:id="pT19p0712a1801"><g ref="#SD-A5A9"/></p>',
      crossRefs: {
        taishoIds: ['T19n1022A', 'T19n1022B'],
        fangshanIds: ['F28n1071'],
        tohokuIds: ['Toh 507', 'Toh 883'],
        rktsIds: ['K507', 'D507', 'D883'],
        cudlMsIds: ['MS-ADD-01680-00008-00003', 'PR-FG-00870']
      }
    }
  }
];
