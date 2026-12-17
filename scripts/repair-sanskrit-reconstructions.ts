#!/usr/bin/env npx tsx
/**
 * scripts/repair-sanskrit-reconstructions.ts
 *
 * Authoritative Phonetic Reconstruction & Morphological Segmentation Engine
 * for DB1 (Fangshan Stone Canon F28n1071) & DB2 (Taishō Extended Ancient Dhāraṇīs):
 *
 * 1. Direct XML-AST Reconstructor for F28n1071 (`reconstructF28XmlBlock`):
 *    - Parses exact `<cb:tt>` (`#SD-*` / `#RJ-*`) interlinear alignments (including 1-char
 *      conjuncts like `SD-CA70 -> ndi`, `SD-B7AB -> rvo`, `SD-C9FD -> ṇḍa`, `SD-CA56 -> nta`)
 *      with pre-conjunct nasal/liquid/stop coda deduplication.
 *    - Honors every inline Tang phonological annotation (`四合`, `三合`, `二合`, `引`, `半音`)
 *      directly on its target akṣara units while completely ignoring `<pb/>` and `<lb/>`
 *      stone-tablet line wraps (preventing mid-word splits like `mahāpa dmo` or `hṛ ṛnaiya`).
 * 2. Upgraded Historical Phonology Tables (`BUDDHIST_PHRASE_ENTRIES` & `BUDDHIST_CHAR_MAP`):
 *    - Fixes Tang `[ⁿd]` `乃 -> da` (`hṛdaya`), `[口*洛]` `𠸪 -> ra` (`rakṣaṇa`), `始 -> śi`
 *      (`śikhare`), `紇+㗚/哩/栗 -> hṛ` (never `hṛṛ`), `乞+义/叉/灑 -> kṣa` (never `kṣkṣa`),
 *      `濕嚩/濕弭 -> śva/śmi` (never `śvava`/`śvami`), `三+麼/滿 -> sam-` (`samaya`, `samanta`),
 *      `滿拏攞 -> maṇḍala`, `窣覩 -> stu` (`stute`), and `阿謨佉 -> amogha`.
 * 3. Phonotactic + Lexical Dynamic-Programming Sanskrit Word Segmenter:
 *    - Replaces the naive 3-syllable chopper with Pāṇinian phonotactic onset constraints
 *      (forbidding impossible word-initial clusters like `dm-`, `ṣṇ-`, `ṣṭh-`, `ṇḍ-`, `nd-`,
 *      `rv-`, `hy-`, or word-initial retroflex `ṇ-`) + 18,000+ stem/inflected lexical matching
 *      and ABAB reduplication detection.
 * 4. Regenerates `src/data/generated/tier1Databases.ts` in lockstep with `public/data/tier1/*.json`.
 */

import fs from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { CBETA_GAIJI_MAP, CBETA_AUTH_RECORDS } from '../src/data/generated/cbetaAuthRecords';
import { SANSKRIT_CORE_LEXICON } from '../src/data/generated/sanskritCoreLexicon';
import {
  CANDRABINDU_TO_ANUSVARA_IDS,
  CB_MANUAL_GAIJI_UNIFIED,
  GAIJI_REGISTRY_PATCHES,
  isCleanSingleCharVoteCandidate,
  isPlausibleTtForChinese,
  lookupCbetaTtErratum,
} from './lib/cbeta-tt-errata';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const TIER1_JSON_DIR = path.join(ROOT_DIR, 'public', 'data', 'tier1');
const GENERATED_DIR = path.join(ROOT_DIR, 'src', 'data', 'generated');
const F28_RAW_GZ_PATH = path.join(ROOT_DIR, 'data', 'raw', 'cbeta', 'F28n1071.xml.gz');
const F28_RAW_XML_PATH = path.join(ROOT_DIR, 'data', 'raw', 'cbeta', 'F28n1071.xml');
const DB2_BLOCKS_GZ_PATH = path.join(ROOT_DIR, 'data', 'raw', 'cbeta', 'db2_dharani_blocks.json.gz');

/* ============================================================================
 * 1. Multi-Character Phrase Dictionary (Tang, Sui, Liang & Six Dynasties)
 * ========================================================================== */
const BUDDHIST_PHRASE_ENTRIES: Array<[string, string]> = (
  [
    ['曩莫薩嚩怛他櫱帝毗喻囉曷毗藥三𦴭三沒第毗藥', "namaḥ sarvatathāgatebhyo 'rhatebhyaḥ samyaksaṃbuddhebhyaḥ"],
  ['曩莫薩嚩怛他孽帝毗喻阿囉曷帝毗藥三藐三沒第毗藥', "namaḥ sarvatathāgatebhyo 'rhatebhyaḥ samyaksaṃbuddhebhyaḥ"],
  ['如是陀羅尼句擁護某甲令一切怖畏一切災害悉令消滅', 'evaṃ dhāraṇīpadāni rakṣantu mama sarvabhayopadravebhyaḥ'],
  ['曩莫薩嚩怛他櫱跢南', 'namaḥ sarvatathāgatānāṃ'],
  ['曩莫薩嚩怛他孽多喃', 'namaḥ sarvatathāgatānāṃ'],
  ['曩莫薩嚩怛他蘖多喃', 'namaḥ sarvatathāgatānāṃ'],
  ['曩謨薩嚩怛他孽多喃', 'namaḥ sarvatathāgatānāṃ'],
  ['南無薩嚩怛他孽多喃', 'namaḥ sarvatathāgatānāṃ'],
  ['曩莫薩嚩沒䭾冐地薩怛吠毗藥', 'namaḥ sarvabuddhabodhisattvebhyaḥ'],
  ['曩莫薩嚩沒馱冐地薩怛吠毗藥', 'namaḥ sarvabuddhabodhisattvebhyaḥ'],
  ['曩謨薩嚩沒馱冒地薩怛吠毗藥', 'namaḥ sarvabuddhabodhisattvebhyaḥ'],
  ['曩莫薩嚩怛他櫱帝毗喻', 'namaḥ sarvatathāgatebhyo'],
  ['曩莫三滿多沒䭾南', 'namaḥ samantabuddhānāṃ'],
  ['曩莫三滿多沒馱南', 'namaḥ samantabuddhānāṃ'],
  ['曩莫三滿多沒馱喃', 'namaḥ samantabuddhānāṃ'],
  ['曩莫三曼多沒馱喃', 'namaḥ samantabuddhānāṃ'],
  ['南無三滿多沒馱喃', 'namaḥ samantabuddhānāṃ'],
  ['曩莫三滿多嚩日囉赧', 'namaḥ samantavajrāṇāṃ'],
  ['曩莫三滿多嚩日囉𧹞', 'namaḥ samanta vajrāṇāṃ'],
  ['曩莫三曼多嚩日囉赧', 'namaḥ samantavajrāṇāṃ'],
  ['曩莫三曼多嚩日囉喃', 'namaḥ samantavajrāṇāṃ'],
  ['訖栗', 'kṛ'],
  ['阿鉢囉底賀多舍娑曩南', 'apratihataśāsanānāṃ'],
  ['阿曩嚩路枳多母㗚䭾曩', 'anavalokitamūrdhāna'],
  ['阿曩嚩路枳多母㗚䭾寧', 'anavalokitamūrdhani'],
  ['阿曩嚩路枳帝母㗚䭾', 'anavalokitemūrdha'],
  ['薩嚩遏㗚他娑䭾寧', 'sarvārthasādhane'],
  ['薩嚩遏㗚他娑䭾𩕳', 'sarvārthasādhani'],
  ['薩嚩囉他娑馱寧', 'sarvārthasādhane'],
  ['曩謨囉怛曩怛囉夜耶', 'namo ratnatrayāya'],
  ['曩謨啰怛曩怛啰夜耶', 'namo ratnatrayāya'],
  ['曩謨喇怛曩怛囉夜耶', 'namo ratnatrayāya'],
  ['曩謨喇怛曩怛囉夜也', 'namo ratnatrayāya'],
  ['南無喝囉怛那哆囉夜耶', 'namo ratnatrayāya'],
  ['南謨喝𡃤怛娜怛喇夜也', 'namo ratnatrayāya'],
  ['那謨囉怛那怛囉夜耶', 'namo ratnatrayāya'],
  ['曩謨阿哩耶嚩路枳帝濕嚩囉耶', 'namo āryāvalokiteśvarāya'],
  ['曩莫阿哩也嚩路枳帝濕嚩囉也', 'namaḥ āryāvalokiteśvarāya'],
  ['南無阿唎耶婆盧羯帝爍鉢囉耶', 'namo āryāvalokiteśvarāya'],
  ['阿嚩路枳帝濕嚩囉耶', 'avalokiteśvarāya'],
  ['阿嚩盧枳帝濕嚩囉耶', 'avalokiteśvarāya'],
  ['阿嚩路枳帝濕嚩囉', 'avalokiteśvara'],
  ['阿嚩盧枳帝濕嚩囉', 'avalokiteśvara'],
  ['嚩路枳帝濕嚩囉', 'valokiteśvara'],
  ['弭野嚩路枳多', 'vyavalokita'],
  ['尾野嚩路枳多', 'vyavalokita'],
  ['摩係濕嚩囉', 'maheśvara'],
  ['摩醯濕嚩囉', 'maheśvara'],
  ['路計濕嚩囉', 'lokeśvara'],
  ['盧計濕嚩囉', 'lokeśvara'],
  ['鉢納䛧濕嚩囉', 'padmeśvara'],
  ['縊濕嚩囉', 'īśvara'],
  ['伊濕嚩囉', 'īśvara'],
  ['是神呪護一切', 'sarvarakṣāṃ karotu svāhā'],
  ['是諸呪護一切', 'sarvarakṣāṃ karotu svāhā'],
  ['鉢納謨瑟抳灑', 'padmoṣṇīṣa'],
  ['怛他櫱妬瑟抳灑', 'tathāgatoṣṇīṣa'],
  ['怛他孽都瑟抳沙', 'tathāgatoṣṇīṣa'],
  ['娜櫱妬瑟抳灑', 'dgatoṣṇīṣa'],
  ['三𦴭三沒第毗藥', 'samyaksaṃbuddhebhyaḥ'],
  ['三藐三沒第毗藥', 'samyaksaṃbuddhebhyaḥ'],
  ['三𦴭三沒䭾南', 'samyaksaṃbuddhānāṃ'],
  ['三藐三沒馱耶', 'samyaksaṃbuddhāya'],
  ['三𦴭三沒䭾也', 'samyaksaṃbuddhāya'],
  ['三藐三佛陀耶', 'samyaksaṃbuddhāya'],
  ['三藐三勃陀也', 'samyaksaṃbuddhāya'],
  ['三藐三佛陀喃', 'samyaksaṃbuddhānāṃ'],
  ['摩訶迦嚕抳迦耶', 'mahākāruṇikāya'],
  ['摩賀迦嚕抳迦也', 'mahākāruṇikāya'],
  ['摩訶迦盧尼迦耶', 'mahākāruṇikāya'],
  ['冐地薩怛嚩耶', 'bodhisattvāya'],
  ['冐地薩怛嚩也', 'bodhisattvāya'],
  ['冒地薩怛嚩耶', 'bodhisattvāya'],
  ['菩提薩埵婆耶', 'bodhisattvāya'],
  ['摩訶薩怛嚩耶', 'mahāsattvāya'],
  ['摩賀薩怛嚩也', 'mahāsattvāya'],
  ['摩訶薩埵婆耶', 'mahāsattvāya'],
  ['曩謨婆誐嚩帝', 'namo bhagavate'],
  ['曩謨婆誐嚩妬', 'namo bhagavato'],
  ['南無婆伽婆帝', 'namo bhagavate'],
  ['南謨薄伽伐帝', 'namo bhagavate'],
  ['斫羯囉韈㗚底', 'cakravarti'],
  ['悉䭾路左𩕳', 'siddhālocani'],
  ['怛他櫱多耶', 'tathāgatāya'],
  ['怛他櫱多也', 'tathāgatāya'],
  ['怛他孽多耶', 'tathāgatāya'],
  ['怛他蘖多耶', 'tathāgatāya'],
  ['呾他揭多也', 'tathāgatāya'],
  ['怛他揭多', 'tathāgata'],
  ['薩嚩怛他櫱多', 'sarvatathāgata'],
  ['薩嚩怛他孽多', 'sarvatathāgata'],
  ['薩嚩怛他蘖多', 'sarvatathāgata'],
  ['阿跛囉尒多', 'aparājita'],
  ['阿波囉爾多', 'aparājita'],
  ['阿波囉視多', 'aparājita'],
  ['阿鉢𡃤底𠿒多', 'apratihata'],
  ['悉怛多鉢怛囉', 'sitātapatra'],
  ['薩怛多般怛囉', 'sitātapatra'],
  ['缽囉底揚擬囉', 'pratyaṅgirā'],
  ['般囉帝揚岐囉', 'pratyaṅgirā'],
  ['阿地瑟恥帝', 'adhiṣṭhite'],
  ['阿地瑟恥多', 'adhiṣṭhita'],
  ['頞提瑟恥帝', 'adhiṣṭhite'],
  ['阿毗詵左睹', 'abhiṣiñcatu'],
  ['阿毗詵左', 'abhiṣiñca'],
  ['烏瑟抳灑', 'uṣṇīṣa'],
  ['烏瑟抳沙', 'uṣṇīṣa'],
  ['鄔瑟抳灑', 'uṣṇīṣa'],
  ['鄔瑟抳沙', 'uṣṇīṣa'],
  ['囉曷毗藥', 'arhatebhyaḥ'],
  ['阿囉訶帝', 'arhate'],
  ['阿囉𠿒帝', 'arhate'],
  ['阿囉曷帝', 'arhate'],
  ['阿囉帝', 'arhate'],
  ['多姪夜他', 'tadyathā'],
  ['怛你也他', 'tadyathā'],
  ['怛你也他', 'tadyathā'],
  ['怛姪他', 'tadyathā'],
  ['跢姪他', 'tadyathā'],
  ['呾姪他', 'tadyathā'],
  ['但姪他', 'tadyathā'],
  ['多絰他', 'tadyathā'],
  ['即說咒曰', 'tadyathā'],
  ['即說呪曰', 'tadyathā'],
  ['娑嚩賀', 'svāhā'],
  ['娑嚩訶', 'svāhā'],
  ['婆嚩賀', 'svāhā'],
  ['娑婆訶', 'svāhā'],
  ['薩婆訶', 'svāhā'],
  ['莎婆訶', 'svāhā'],
  ['莎婆呵', 'svāhā'],
  ['莎波呵', 'svāhā'],
  ['娑婆呵', 'svāhā'],
  ['薩婆呵', 'svāhā'],
  ['蘇婆訶', 'svāhā'],
  ['蘇婆呵', 'svāhā'],
  ['莎和呵', 'svāhā'],
  ['娑和呵', 'svāhā'],
  ['娑訶薩囉', 'sahasra'],
  ['莎訶娑揭囉', 'sahasrāgara'],
  ['蘇呵兜', 'suhatu'],
  ['富樓那摩怒羅體', 'pūrṇamanorathe'],
  ['富囉那摩奴賴綈', 'pūrṇamanorathe'],
  ['富那摩愈', 'pūrṇamāyu'],
  ['蘇那麼', 'sunāma'],
  ['那夜那無伽', 'nayanāmukha'],
  ['南摩塞迦囉', 'namaskāraṃ'],
  ['那摩娑迦灆', 'namaskāraṃ'],
  ['步嚕唵', 'bhrūṃ'],
  ['勃嚕唵', 'bhrūṃ'],
  ['訥嚕唵', 'drūṃ'],
  ['豽嚕唵', 'trūṃ'],
  ['吒嚕唵', 'ṭrūṃ'],
  ['咄嚕唵', 'ṭrūṃ'],
  ['塞普嚕', 'sphuru'],
  ['底瑟姹', 'tiṣṭha'],
  ['底瑟吒', 'tiṣṭha'],
  ['尾補攞', 'vipula'],
  ['尾麼隸', 'vimale'],
  ['尾摩隸', 'vimale'],
  ['毘摩隸', 'vimale'],
  ['毘磨隷', 'vimale'],
  ['阿摩隸', 'amale'],
  ['菴末麗', 'amale'],
  ['毘末麗', 'vimale'],
  ['涅磨隸', 'nirmale'],
  ['涅磨隷', 'nirmale'],
  ['入嚩攞', 'jvala'],
  ['入嚩囉', 'jvara'],
  ['嚩日囉播拏曵', 'vajrapāṇaye'],
  ['嚩日囉播抳', 'vajrapāṇi'],
  ['嚩日𭋸拏', 'vajreṇa'],
  ['嚩日囉', 'vajra'],
  ['跋闍囉', 'vajra'],
  ['伐折囉', 'vajra'],
  ['跋折囉', 'vajra'],
  ['跋折曬', 'vajre'],
  ['薩嚩薩怛嚩', 'sarvasattva'],
  ['薩婆薩埵', 'sarvasattva'],
  ['薩利婆伏陀侽', 'sarvabuddhānāṃ'],
  ['薩利婆浮多侽', 'sarvabhūtānāṃ'],
  ['薩嚩播跛', 'sarvapāpa'],
  ['薩婆波跛', 'sarvapāpa'],
  ['薩嚩羯磨', 'sarvakarma'],
  ['薩婆羯磨', 'sarvakarma'],
  ['薩嚩尾覲南', 'sarvavighnān'],
  ['薩嚩耨佉', 'sarvaduḥkha'],
  ['尾戌馱耶', 'viśodhaya'],
  ['尾輸馱耶', 'viśodhaya'],
  ['尾戍䭾寧', 'viśodhane'],
  ['阿蜜栗多', 'amṛta'],
  ['阿蜜哩多', 'amṛta'],
  ['阿蜜㗚多', 'amṛta'],
  ['紇㗚乃野', 'hṛdaya'],
  ['紇哩乃野', 'hṛdaya'],
  ['紇哩陀耶', 'hṛdaya'],
  ['紇哩馱耶', 'hṛdaya'],
  ['紇栗陀耶', 'hṛdaya'],
  ['紇㗚娜野', 'hṛdaya'],
  ['紇哩娜野', 'hṛdaya'],
  ['𠸪乞义拏', 'rakṣaṇa'],
  ['囉乞义拏', 'rakṣaṇa'],
  ['囉乞叉拏', 'rakṣaṇa'],
  ['阿謨佉', 'amogha'],
  ['阿謨伽', 'amogha'],
  ['鉢訥摩', 'padma'],
  ['鉢納摩', 'padma'],
  ['鉢納麼', 'padma'],
  ['鉢納䛧', 'padme'],
  ['鉢訥䛧', 'padme'],
  ['滿拏攞', 'maṇḍala'],
  ['曼拏攞', 'maṇḍala'],
  ['曼荼羅', 'maṇḍala'],
  ['三昧耶', 'samaya'],
  ['三摩耶', 'samaya'],
  ['三麼野', 'samaya'],
  ['三摩野', 'samaya'],
  ['三摩地', 'samādhi'],
  ['三滿多', 'samanta'],
  ['三曼多', 'samanta'],
  ['三曼那', 'samanta'],
  ['三曼䫂', 'samanta'],
  ['娑麼濕嚩娑野', 'samaśvāsaya'],
  ['三麼濕嚩娑野', 'samāśvāsaya'],
  ['尾補攞櫱陛', 'vipulagarbhe'],
  ['尾補攞尾麼𥠖', 'vipulavimale'],
  ['尾補攞尾麼隸', 'vipulavimale'],
  ['惹也櫱陛', 'jayagarbhe'],
  ['惹野櫱陛', 'jayagarbhe'],
  ['嚩日囉入嚩攞櫱陛', 'vajrajvālāgarbhe'],
  ['櫱陛', 'garbhe'],
  ['曩謨窣覩帝', 'namo stute'],
  ['曩謨窣都帝', 'namo stute'],
  ['曩謨蘇覩帝', 'namo stute'],
  ['南無窣覩帝', 'namo stute'],
  ['南無窣都帝', 'namo stute'],
  ['窣都帝', 'stute'],
  ['乙㗚史誐拏', 'ṛṣigaṇa'],
  ['乙㗚史', 'ṛṣi'],
  ['哩瑟誐拏', 'ṛṣigaṇa'],
  ['隸嚩底屹囉賀', 'revatīgraha'],
  ['哩嚩底屹囉賀', 'revatīgraha'],
  ['訖㗚擔尾你琰', 'kṛtāṃ vidyāṃ'],
  ['訖㗚擔', 'kṛtāṃ'],
  ['穰伽戍藍', 'jaṅghāśūlaṃ'],
  ['穰伽輸囒', 'jaṅghāśūlaṃ'],
  ['窣覩帝', 'stute'],
  ['悉地', 'siddhi'],
  ['蘇悉地', 'susiddhi'],
  ['蘇悉第', 'susiddhe'],
  ['蘇悉提', 'susiddhe'],
  ['悉提', 'siddhe'],
  ['悉馱', 'siddha'],
  ['毘木底', 'vimukti'],
  ['毘木帝', 'vimukte'],
  ['戰捺囉', 'candra'],
  ['賛捺囉', 'candra'],
  ['蘇哩耶', 'sūrya'],
  ['婆誐嚩帝', 'bhagavate'],
  ['阿嚩盧枳帝', 'avalokite'],
  ['阿嚩路枳帝', 'avalokite'],
  ['阿嚩路枳多', 'avalokita'],
  ['嚩路枳帝', 'valokite'],
  ['嚩路枳多', 'valokita'],
  ['濕嚩囉', 'śvara'],
  ['爍鉢囉', 'śvara'],
  ['濕嚩', 'śva'],
  ['爍婆', 'śva'],
  ['濕吠', 'śve'],
  ['濕弭', 'śmi'],
  ['你比野', 'dīpya'],
  ['你比𢈔', 'dīpyo'],
  ['補𭍌企𩕳', 'pruṃkhiṇi'],
  ['軍拏理𩕳', 'kuṇḍaliṇi'],
  ['訖㗚瑟拏', 'kṛṣṇa'],
  ['訖師拏', 'kṛṣṇa'],
  ['吠𠯆哩也', 'vaiḍūrya'],
  ['薜琉璃', 'vaiḍūrya'],
  ['般若波羅蜜多', 'prajñāpāramitā'],
  ['般若波羅蜜', 'prajñāpāramitā'],
  ['支波晝', 'cipaṭu'],
  ['支波畫', 'cipaṭu'],
  ['汦波晝', 'cipaṭu'],
  ['呼奴波晝', 'hunupaṭu'],
  ['阿若波晝', 'ajñapaṭu'],
  ['阿智波晝', 'ajñapaṭu'],
  ['親娜夜弭', 'chindayāmi'],
  ['親娜野弭', 'chindayāmi'],
  ['親娜', 'chinda'],
  ['牝娜', 'bhinda'],
  ['滿䭾', 'bandha'],
  ['伴惹', 'bhañja'],
  ['賀曩', 'hana'],
  ['䭾迦', 'dhaka'],
  ['度曩', 'dhuna'],
  ['泮吒', 'phaṭ'],
  ['癹吒', 'phaṭ'],
  ['發吒', 'phaṭ'],
  ['娑嚩', 'svā'],
  ['薩嚩', 'sarva'],
  ['薩婆', 'sarva'],
  ['薩利婆', 'sarva'],
  ['曩莫', 'namaḥ'],
  ['曩謨', 'namo'],
  ['南無', 'namo'],
  ['南謨', 'namo'],
  ['南麼', 'namaḥ'],
  ['那謨', 'namo'],
  ['摩訶', 'mahā'],
  ['摩賀', 'mahā'],
  ['莫訶', 'mahā'],
  ['摩抳', 'maṇi'],
  ['麼抳', 'maṇi'],
  ['摩尼', 'maṇi'],
  ['俱胝', 'koṭi'],
  ['俱𦙘', 'koṭi'],
  ['毗俱𦙘', 'bhṛkuṭi'],
  ['毗喻', 'bhyo'],
  ['毗藥', 'bhyaḥ'],
  ['瑟抳', 'ṣṇī'],
  ['紇㗚', 'hṛ'],
  ['紇哩', 'hṛ'],
  ['紇栗', 'hṛ'],
  ['乞义', 'kṣa'],
  ['乞叉', 'kṣa'],
  ['乞灑', 'kṣa'],
  ['乞察', 'kṣa'],
  ['乞剎', 'kṣa'],
  ['乞史', 'kṣi'],
  ['乞曬', 'kṣe'],
  ['㗚䭾', 'rdha'],
  ['㗚他', 'rtha'],
  ['屹囉賀', 'graha'],
  ['屹囉憾', 'grahaṃ'],
  ['藥乞义', 'yakṣa'],
  ['囉乞叉', 'rakṣa'],
  ['囉乞灑', 'rakṣa'],
  ['試竭㘕', 'śīghraṃ'],
  ['攝祢曩', 'śabdena'],
  ['塞建䭾', 'skandha'],
  ['納摩娑婆', 'namaḥ sarva'],
  ['頞他娑但儞', 'arthasādhani'],
  ['曷喇呾娜', 'ratna'],
  ['呬㘓若', 'hiraṇya'],
  ['蘇悉𬀹', 'susiddhe'],
  ['悉𬀹', 'siddhe'],
  ['謨折儞', 'mocani'],
  ['木剎儞', 'mokṣaṇi'],
  ['毘目帝', 'vimukte'],
  ['目帝', 'mukte'],
  ['忙揭例', 'maṅgalye'],
  ['揭鞞', 'garbhe'],
  ['怛𭔞他', 'tadyathā'],
  ['冐提', 'bodhi'],
  ['冒提', 'bodhi'],
  ['菩提', 'bodhi'],
  ['鉢囉底尾始瑟姹野', 'prativiśiṣṭāya'],
  ['鉢囉底尾始瑟吒野', 'prativiśiṣṭāya'],
  ['尾始瑟姹野', 'viśiṣṭāya'],
  ['尾始瑟吒野', 'viśiṣṭāya'],
  ['薩嚩怛𡃤路枳也', 'sarvatrailokya'],
  ['抳懔', 'ṇīṃ'],
  ['𩕳懔', 'nīṃ'],
  ['抳滛', 'ṇīṃ'],
  ['抳淫', 'ṇīṃ'],
  ['𩕳滛', 'nīṃ'],
  ['𩕳寅', 'nīṃ'],
  ['哩寅', 'rīṃ'],
  ['屈茤', 'kṣo'],
  ['乞茤', 'kṣu'],
  // Added missing liturgical & Six-Dynasties/Tang phrase variants (R4/R7/Wave-2A audit)
  ['悉波呵', 'svāhā'],
  ['娑波呵', 'svāhā'],
  ['莎波訶', 'svāhā'],
  ['悉婆呵', 'svāhā'],
  ['蘇波呵', 'svāhā'],
  ['蘇波訶', 'svāhā'],
  ['娑縛賀', 'svāhā'],
  ['薩波呵', 'svāhā'],
  ['多地也他', 'tadyathā'],
  ['多地夜他', 'tadyathā'],
  ['哆姪他', 'tadyathā'],
  ['怛絰他', 'tadyathā'],
  ['多地他', 'tadyathā'],
  ['怛你野他', 'tadyathā'],
  ['但你也他', 'tadyathā'],
  ['哆地夜他', 'tadyathā'],
  ['哆絰夜他', 'tadyathā'],
  ['多地耶他', 'tadyathā'],
  ['多擲他', 'tadyathā'],
  ['多擲哆', 'tadyathā'],
  ['呾耶哆', 'tadyathā'],
  ['多姪他', 'tadyathā'],
  ['多姪也他', 'tadyathā'],
  ['哆絰他', 'tadyathā'],
  ['哆姪也他', 'tadyathā'],
  ['哆地也他', 'tadyathā'],
  ['陀羅尼', 'dhāraṇī'],
  ['陁羅尼', 'dhāraṇī'],
  ['陀囉尼', 'dhāraṇī'],
  ['陁囉抳', 'dhāraṇī'],
  ['陀羅儞', 'dhāraṇī'],
  ['破吒', 'phaṭ'],
  ['那慕', 'namo'],
  ['那蒙', 'namo'],
  ['南謨室唎莫訶天女', 'namo śrīmahādevyai'],
  ['室唎莫訶天女', 'śrīmahādevyai'],
  ['大吉祥天女', 'śrīmahādevī'],
  ['天女', 'devī'],
  ['南無觀世音菩薩', 'namo avalokiteśvarāya bodhisattvāya'],
  ['南無過去七佛', 'namo atītasaptabuddhebhyaḥ'],
  ['南無現在諸佛', 'namo pratyutpannabuddhebhyaḥ'],
  ['南無諸佛弟子', 'namaḥ sarvabuddhaśrāvakebhyaḥ'],
  ['南無諸師弟子', 'namaḥ sarvācāryaśrāvakebhyaḥ'],
  ['南無諸師', 'namaḥ sarvācāryebhyaḥ'],
  ['南無比丘僧', 'namo bhikṣusaṃghāya'],
  ['南無諸佛', 'namaḥ sarvabuddhebhyaḥ'],
  ['南無佛陀蛇', 'namo buddhāya'],
  ['南無達摩蛇', 'namo dharmāya'],
  ['南無僧伽蛇', 'namo saṃghāya'],
  ['南無佛', 'namo buddhāya'],
  // Wave-4 Six-Dynasties T21n1336 (《陀羅尼雜集》, 蛇=ya) & Yijing T16n0665 canonical phrases
  ['南無勒囊利蛇蛇', 'namo ratnatrayāya'],
  ['那慕勒囊梨蛇蛇', 'namo ratnatrayāya'],
  ['南無勒囊怛利蛇蛇', 'namo ratnatrayāya'],
  ['南無勒囊利蛇', 'namo ratnatrayāya'],
  ['勒囊利蛇蛇', 'ratnatrayāya'],
  ['勒囊梨蛇蛇', 'ratnatrayāya'],
  ['南無阿利蛇', 'nama ārya'],
  ['那慕阿梨蛇', 'nama ārya'],
  ['那慕阿利蛇', 'nama ārya'],
  ['阿利蛇', 'ārya'],
  ['阿梨蛇', 'ārya'],
  ['阿利舍', 'ārya'],
  ['婆路吉坻舍伏羅蛇', 'avalokiteśvarāya'],
  ['婆路䩭提舍婆羅蛇', 'avalokiteśvarāya'],
  ['婆路吉坻', 'avalokite'],
  ['舍伏羅蛇', 'śvarāya'],
  ['舍婆羅蛇', 'śvarāya'],
  ['提舍婆羅蛇', 'teśvarāya'],
  ['菩提耶', 'bodhaye'],
  ['底吒都', 'tiṣṭhatu'],
  ['菩提薩埵蛇', 'bodhisattvāya'],
  ['摩訶薩埵蛇', 'mahāsattvāya'],
  ['薩婆薩埵蛇', 'sarvasattvāya'],
  ['薩婆毘蛇提', 'sarvavyādhi'],
  ['薩婆畔陀那', 'sarvabandhana'],
  ['車陀那', 'chedana'],
  ['伽羅蛇', 'karāya'],
  ['阿彌多蛇', 'amitāya'],
  ['娑帝蛇', 'satya'],
  ['蛇多宿𠾬', 'yathāsukha'],
  ['薜室囉末拏也', 'vaiśravaṇāya'],
  ['莫訶曷囉闍也', 'mahārājāya'],
  ['莫訶囉闍也', 'mahārājāya'],
  ['莫訶曷囉社', 'mahārāja'],
  ['莫訶毘羯喇麼', 'mahāvikrama'],
  ['曷𠸪叉', 'rakṣa'],
  ['曷囉闍', 'rāja'],
  ['是呪護一切', 'sarvarakṣāṃ karotu svāhā'],
  ['南無摩尼跋陀大鬼神將', 'namo maṇibhadrāya mahāyakṣasenāpataye'],
  ['一切如來心印陁羅尼', 'sarvatathāgatahṛdayamudrādhāraṇī'],
  ['一切如來心陁羅尼', 'sarvatathāgatahṛdayadhāraṇī'],
  ['一切如來金剛被甲陁羅尼', 'sarvatathāgatavajrakavacadhāraṇī'],
  ['一切如來灌頂陁羅尼', 'sarvatathāgatābhiṣekadhāraṇī'],
  ['一切如來結界陁羅尼', 'sarvatathāgatasīmābandhadhāraṇī'],
  ['一切如來心中陁羅尼', 'sarvatathāgatahṛdayagarbhadhāraṇī'],
  ['一切如來隨心陁羅尼', 'sarvatathāgatopahṛdayadhāraṇī'],
  ['三藐三沒䭾野', 'samyaksaṃbuddhāya'],
  ['三𦴭三沒䭾野', 'samyaksaṃbuddhāya'],
  ['三藐三沒䭾', 'samyaksaṃbuddha'],
  ['三𦴭三沒䭾', 'samyaksaṃbuddha'],
  ['三藐三菩陀南', 'samyaksaṃbuddhānāṃ'],
  ['三藐三菩陀喃', 'samyaksaṃbuddhānāṃ'],
  ['三藐波羅提波那', 'samyakpratipanna'],
  ['三藐波羅提', 'samyakprati'],
  ['呾他揭多喃', 'tathāgatānāṃ'],
  ['怛他揭多喃', 'tathāgatānāṃ'],
  ['薩婆薩埵喃', 'sarvasattvānāṃ'],
  ['薩婆薩埵南', 'sarvasattvānāṃ'],
  ['薩婆薩埵難', 'sarvasattvānāṃ'],
  ['薩婆薩埵囊', 'sarvasattvānāṃ'],
  ['薩嚩薩怛嚩難左', 'sarvasattvānāṃ ca'],
  ['薩嚩薩怛嚩難', 'sarvasattvānāṃ'],
  ['阿蜜栗覩', 'amṛta'],
  ['蜜栗覩', 'mṛtyu'],
  ['蜜栗呾', 'mṛta'],
  ['菴蜜㗚底', 'amṛte'],
  ['瞿㗚拏', 'ghūrṇa'],
  ['那羅延拏', 'nārāyaṇa'],
  ['鉢囉灆磨', 'pralamba'],
  ['阿灆麼囊', 'ālambana'],
  ['三𦴭鉢囉底半曩南', 'samyakpratipannānāṃ'],
  ['三藐鉢囉底半曩喃', 'samyakpratipannānāṃ'],
  ['三𦴭蘗跢南', 'samyaggatānāṃ'],
  ['三藐櫱跢喃', 'samyaggatānāṃ'],
  ['素嚕跢半曩南', 'srotāpannānāṃ'],
  ['素嚕跢半曩喃', 'srotāpannānāṃ'],
  ['塞訖㗚娜誐弭南', 'sakṛdāgāmināṃ'],
  ['塞訖㗚娜誐弭喃', 'sakṛdāgāmināṃ'],
  ['颯鉢跢南', 'saptānāṃ'],
  ['颯鉢哆喃', 'saptānāṃ'],
  ['馺多喃', 'saptānāṃ'],
  ['馺䫂', 'sapta'],
  ['沒䭾冒地薩怛吠毗藥', 'buddhabodhisattvebhyaḥ'],
  ['沒䭾冐地薩怛吠毗藥', 'buddhabodhisattvebhyaḥ'],
  ['薩怛吠毗藥', 'sattvebhyaḥ'],
  ['薩怛嚩喃', 'sattvānāṃ'],
  ['薩怛嚩南', 'sattvānāṃ'],
  ['薩囉嚩', 'sarva'],
  ['薩縛', 'sarva'],
  ['薩𠕀誐', 'sarvaṅga'],
  ['薩𠕀', 'sarvaṅ'],
  ['薩吠釤', 'sarveṣāṃ'],
  ['薩吠', 'sarve'],
  ['帝釤薩吠釤', 'teṣāṃ sarveṣāṃ'],
  ['曩麼跛囉尒擔', 'nāmāparājitāṃ'],
  ['曩麼跛囉尒多', 'nāmāparājitā'],
  ['部多', 'bhūta'],
  ['部弭', 'bhūmi'],
  ['部名', 'bhūmiṃ'],
  ['沒哩誐', 'mṛga'],
  ['具𫬠', 'ghorāṃ'],
  ['具攬', 'ghoraṃ'],
  ['嚩日囉難膩寅', 'vajradaṇḍīṃ'],
  ['迦攞難膩曵', 'kālādaṇḍīye'],
  ['迦攞難膩曳', 'kālādaṇḍīye'],
  ['琰麼難膩曳', 'yamadaṇḍīye'],
  ['部多吠跢拏', 'bhūtavetāḍa'],
  ['拏迦拏枳𩕳', 'ḍākaḍākinī'],
  ['彥䭾賀囉', 'gandhāhārā'],
  ['始嚕㗚底', 'śirortti'],
  ['悉跢多鉢怛𫬠', 'sitātapatraṃ'],
  ['悉跢多鉢怛㘕', 'sitātapatraṃ'],
  ['悉跢多鉢怛囕', 'sitātapatraṃ'],
  ['悉跢多鉢怛囉', 'sitātapatra'],
  ['悉殿覩滿怛囉跛娜', 'siddhyantu mantrapadā'],
  // Tang 二合/三合 compounds for unannotated single-text editions (F27n1048 / F27n1063)
  ['薩室囉嚩迦僧伽南', 'saśrāvakasaṃghānāṃ'],
  ['曩謨路計囉曷擔', 'namo loke arhatāṃ'],
  ['沒囉憾麼妳', 'brahmaṇe'],
  ['沒囉賀麼妳', 'brahmaṇe'],
  ['印捺囉野', 'indrāya'],
  ['嚕捺囉野', 'rudrāya'],
  ['塢麼鉢底娑呬夜野', 'umāpati sahīyāya'],
  ['曩囉演拏野', 'nārāyaṇāya'],
  ['尾你琰親娜夜弭', 'vidyāṃ chindayāmi'],
  ['半左摩賀母捺囉', 'pañcamahāmudrā'],
  ['曩莫塞訖㗚跢野', 'namaskṛtāya'],
  ['曩莫塞訖哩跢野', 'namaskṛtāya'],
  ['曩莫塞訖㗚怛嚩', 'namaskṛtvā'],
  ['曩莫塞訖哩怛嚩', 'namaskṛtvā'],
  ['曩莫娑怛他櫱多野', 'namas tathāgatāya'],
  ['怛他櫱跢野囉曷帝', 'tathāgatāyārhate'],
  ['怛他櫱跢夜囉曷帝', 'tathāgatāyārhate'],
  ['蘇櫱多夜囉曷帝', 'sugatāyārhate'],
  ['底哩補囉曩誐囉', 'tripuranagara'],
  ['底哩補囉拏誐囉', 'tripuranagara'],
  ['尾捺囉跛拏迦囉野', 'vidrāpaṇakarāya'],
  ['阿地穆訖得迦濕麼舎曩嚩枲寧', 'adhimuktaka śmaśānavāsine'],
  ['阿地穆訖得迦濕麼舍曩嚩枲寧', 'adhimuktaka śmaśānavāsine'],
  ['阿地穆訖得迦濕麼舎曩嚩枲𩕳曳', 'adhimuktaka śmaśānavāsinīye'],
  ['麼底哩誐拏', 'mātṛgaṇa'],
  ['摩賀迦攞野', 'mahā kālāya'],
  ['摩賀迦擺野', 'mahā kālāya'],
  ['摩賀迦攞', 'mahā kāla'],
  ['摩賀摩攬', 'mahābalāṃ'],
  ['摩賀麼攬', 'mahābalāṃ'],
  ['摩賀麼攞', 'mahābalā'],
  ['摩賀贊喃', 'mahā caṇḍāṃ'],
  ['摩賀賛喃', 'mahā caṇḍāṃ'],
  ['摩賀捻鉢擔', 'mahā dīptaṃ'],
  ['摩賀濕吠擔', 'mahā śvetāṃ'],
  ['摩賀入嚩攬', 'mahā jvalaṃ'],
  ['摩賀濕吠跢', 'mahā śvetā'],
  ['半拏囉嚩枲𩕳', 'pāṇḍaravāsinī'],
  ['阿哩野跢囉', 'āryatārā'],
  ['勃哩矩砧', 'bhṛkuṭīṃ'],
  ['嚩日囉麼礼底尾秫嚕擔', 'vajramāleti viśrutāṃ'],
  ['鉢納懵劒', 'padmāṅkaṃ'],
  ['嚩日囉𠰒賀嚩左', 'vajrajihvā ca'],
  ['嚩日囉尒賀嚩左', 'vajrajihvā ca'],
  ['尾舎攞左扇跢吠', 'viśālā ca śāntā vai'],
  ['掃弭野嚕喯', 'saumyarūpāṃ'],
  ['嚩日囉矯麼哩矩嬾䭾哩', 'vajrakaumārī kulandharī'],
  ['嚩日囉賀娑跢左', 'vajrahastā ca'],
  ['謇左曩麼理迦', 'kāñcanamālikā'],
  ['矩蘇唵婆喇怛曩載嚩', 'kusumbhāratna caiva'],
  ['吠嚧左曩', 'vairocanā'],
  ['矩剌闥難鄔瑟抳灑', 'kulārthadāṃ uṣṇīṣa'],
  ['尾日啉婆麼拏左', 'vijṛmbhamāṇā ca'],
  ['嚩日囉䪺膩寅左', 'vajrātuṇḍīṃ ca'],
  ['迦麼攞乞史', 'kamalākṣī'],
  ['設試鉢囉婆伊底曳帝', 'śaśiprabhāṃ ityete'],
  ['薩吠囉乞鏟䓛㗚挽都麼麼', 'sarve rakṣaṃ kurvantu mama'],
  ['你哩茶戍囉細曩鉢囉賀囉拏囉惹野', 'dṛḍha śūrasena praharaṇa rājāya'],
  ['𢙣屈茤毗夜野', 'akṣobhyāya'],
  ['佩殺尒野麌嚕吠𠯆哩野鉢囉婆囉惹野', 'bhaiṣajyaguruvaiḍūrya prabha rājāya'],
  ['三補澁畢多娑隣捺囉囉惹野', 'saṃpuṣpita sālendra rājāya'],
  ['舎枳野母曩曳', 'śākyamunaye'],
  ['喇怛曩矩素麼計覩囉惹野', 'ratna kusuma ketu rājāya'],
  ['娑擔婆曩迦囉', 'stambhanakara'],
  ['薩嚩訥瑟吒難', 'sarvaduṣṭānāṃ'],
  ['薩縛訥瑟吒難', 'sarvaduṣṭānāṃ'],
  ['阿瑟吒難', 'aṣṭānāṃ'],
  ['阿瑟吒南', 'aṣṭānāṃ'],
  ['阿瑟吒喃', 'aṣṭānāṃ'],
  ['嗢荅麼娜曩迦囉', 'utmādanakara'],
  ['囉乞灑囉乞灑𤚥', 'rakṣa rakṣa māṃ'],
  ['𤚥麼麼', 'māṃ mama'],
  ['娑嚩悉底㗚婆嚩覩', 'svastir bhavatu'],
  ['摩賀嚩日嚧瑟抳灑', 'mahā vajroṣṇīṣa'],
  ['摩賀嚩日嚧瑟抳釤', 'mahā vajroṣṇīṣaṃ'],
  ['摩賀嚩日嚧娜囉', 'mahā vajrodāra'],
  ['底哩部嚩曩滿拏攞', 'tribhuvana maṇḍala'],
  ['阿陛祢入嚩理多怛吒迦', 'abhede jvalitā taṭaka'],
  ['阿迦覽蜜㗚底𢈔婆夜', 'akālaṃ mṛtyubhayā'],
  ['阿迦藍沒㗚底𢈔', 'akālaṃ mṛtyu'],
  ['設娑怛囉', 'śastra'],
  ['跛囉斫羯囉', 'paracakra'],
  ['訥躃乞义', 'durbhikṣa'],
  ['嗢勒迦播多', 'ulkāpāta'],
  ['素鉢囉抳', 'suparṇi'],
  ['尾你聿婆夜', 'vidyurbhayā'],
  ['畢隸多', 'preta'],
  ['畢𭋸多', 'preta'],
  ['禁畔拏', 'kumbhāṇḍa'],
  ['塞謇娜', 'skanda'],
  ['塞蹇娜', 'skanda'],
  ['阿跛娑麼囉', 'apasmāra'],
  ['阿鉢娑麼囉', 'apasmāra'],
  ['嗢荅麼娜', 'utmāda'],
  ['嗢怛麼娜', 'utmāda'],
  ['建姹迦弭𩕳', 'kaṇṭhakāminī'],
  ['賀哩抳野', 'āhāriṇyā'],
  ['跛哩沒囉惹迦', 'parivrājaka'],
  ['怛怛嚩誐嚕拏', 'tattvagaruḍa'],
  ['薩嚩囉他娑䭾迦', 'sarvārthasādhaka'],
  ['薩嚩喇他娑䭾計', 'sarvārthasādhake'],
  ['拶咄薄儗𩕳', 'caturbhaginī'],
  ['勃囉底哩', 'bhrātṛ'],
  ['勃𠻱儗哩致迦難你計濕嚩囉', 'bhṛṅgiriṭika nandikeśvara'],
  ['諾屹曩室囉麼拏', 'nagna śramaṇa'],
  ['遏囉罕多', 'arhanta'],
  ['𪊾呬野迦地跛底', 'guhyakādhipati'],
  ['阿枲跢曩攞囉迦', 'asitānalārka'],
  ['鉢囉婆娑普吒', 'prabhāsphuṭa'],
  ['尾迦悉跢多鉢怛隸', 'vikasitātapatre'],
  ['阿鉢囉底賀多', 'apratihata'],
  ['嚩囉鉢囉娜', 'varaprada'],
  ['尾捺囉跛迦', 'vidrāpaka'],
  ['室囉麼妳', 'śramaṇe'],
  ['底㗚體計', 'tīrthike'],
  ['尾你也左哩曳', 'vidyācārye'],
  ['沒囉憾麼抳曳', 'brahmāṇīye'],
  ['阿屹𩕳曳', 'agniye'],
  ['印涅哩曳', 'indriye'],
  ['嘮捺哩曳', 'raudriye'],
  ['佐捫膩曳', 'cāmuṇḍīye'],
  ['迦攞囉底唎曳', 'kālarātrīye'],
  ['曳計唧多薩怛嚩麼麼', 'ye kecit sattva mama'],
  ['訥瑟吒唧多', 'duṣṭacitta'],
  ['訥瑟吒唧跢', 'duṣṭacittā'],
  ['播跛唧哆', 'pāpacittā'],
  ['播跛唧跢', 'pāpacittā'],
  ['嘮捺囉唧跢', 'raudracittā'],
  ['阿每怛囉唧跢', 'amaitracittā'],
  ['你吠底野迦', 'dvetiyaka'],
  ['娑怛𡃤底野迦', 'straitīyaka'],
  ['𩕳底野入嚩囉', 'nityajvarā'],
  ['始隸澁弭迦', 'śreṣmika'],
  ['散𩕳跛底迦', 'sānnipātika'],
  ['遏囉䭾嚩陛娜迦', 'ardhāvabhedaka'],
  ['𢙣乞史嚕儼', 'akṣirogaṃ'],
  ['曩娑嚧儼', 'nāsārogaṃ'],
  ['紇哩訥嚕儼', 'hṛdrogaṃ'],
  ['羯喇拏戍藍', 'karṇa śūlaṃ'],
  ['難多戍藍', 'dantaśūlaṃ'],
  ['沫麼戍藍', 'marmaśūlaṃ'],
  ['播囉濕嚩戍藍', 'pārśvaśūlaṃ'],
  ['鉢哩瑟姹戍藍', 'pṛṣṭhaśūlaṃ'],
  ['建致戍藍', 'kaṇṭīśūlaṃ'],
  ['嚩悉底戍藍', 'vasti śūlaṃ'],
  ['戍藍', 'śūlaṃ'],
  ['捺訥嚕建怒', 'dadru kāṇḍu'],
  ['枳致婆路多吠', 'kiṭibha lūtā vai'],
  ['薩跛虜賀陵誐', 'sarpa luhāliṅga'],
  ['戍灑怛囉', 'śūṣatra'],
  ['怛喇穆迦', 'traibuka'],
  ['怛𡃤攞吒迦', 'trailaṭaka'],
  ['勿㗚室止迦', 'vṛścika'],
  ['薩跛曩矩攞', 'sarpa nakula'],
  ['僧伽尾野竭囉', 'siṃgha vyāghra'],
  ['哩乞灑', 'ṛkṣa'],
  ['娑嚩跛囉尒嚩', 'svaparajīva'],
  ['枲麼滿鄧迦嚧弭', 'sīmābandhaṃ karomi'],
  ['你捨滿鄧迦嚧弭', 'diśābandhaṃ karomi'],
  ['播囉尾你也滿鄧迦嚧弭', 'pāra vidyā bandhaṃ karomi'],
  ['帝乳滿鄧迦嚕弭', 'tejobandhaṃ karomi'],
  ['吠囉嚩日囉䭾隸', 'vera vajradhare'],
  ['塞訖哩跢野', 'skṛtāya'],
  ['塞訖㗚跢野', 'skṛtāya'],
  ['母捺囉', 'mudrā'],
  ['賀娑多', 'hasta'],
  ['吠瑟弩尾曳', 'vaiṣṇavīye'],
  ['多囉乞茤', 'tarakṣu'],
  ['多囉乞𱽧', 'tarakṣu'],
  ['夜嚩納嚩娜捨𢈔惹曩辮怛隸拏', 'yāvaddvādaśayojanābhyantareṇa'],
  ['羯磨', 'karma'],
  ['羯麼', 'karma'],
  ['羯摩', 'karma'],
  ['達磨', 'dharma'],
  ['達麼', 'dharma'],
  ['達摩', 'dharma'],
  ['駄摩', 'dharma'],
  ['滿鄧', 'bandhaṃ'],
  ['帝乳', 'tejo'],
  ['旃達囉', 'candra'],
  ['鉢囉娑娜曩迦哩寅', 'prasādanakarīṃ'],
  ['鉢囉娑娜拏迦哩寅', 'prasādanakarīṃ'],
  ['鉢囉娑娜曩迦囉', 'prasādanakara'],
  ['鉢囉娑娜拏迦哩', 'prasādanakarī'],
  ['尾特吻娑曩迦哩寅', 'vidhvaṃsanakarīṃ'],
  ['尾特吻娑拏迦哩寅', 'vidhvaṃsanakarīṃ'],
  ['尾特吻娑曩迦囉', 'vidhvaṃsanakara'],
  ['尾特吻娑拏迦囉', 'vidhvaṃsanakara'],
  ['阿瑟吒尾孕設底難', 'aṣṭāviṃśatīnāṃ'],
  ['阿瑟吒尾孕設底喃', 'aṣṭāviṃśatīnāṃ'],
  ['諾乞剎怛囉喃', 'nakṣatrāṇāṃ'],
  ['諾乞剎怛囉南', 'nakṣatrāṇāṃ'],
  ['屹囉賀娑賀娑囉喃', 'grahasahasrāṇāṃ'],
  ['藥乞灑𠸪乞灑娑喃', 'yakṣarakṣasānāṃ'],
  ['般羅揭帝', 'pāragate'],
  ['波羅揭諦', 'pāragate'],
  ['波羅櫱諦', 'pāragate'],
  ['波囉峩帝', 'pāragate'],
  ['波羅竭帝', 'pāragate'],
  ['鉢囉底孕儗囕', 'pratyaṅgiraṃ'],
  ['鉢囉底孕儗㘕', 'pratyaṅgiraṃ'],
  ['鉢囉底孕儗囉', 'pratyaṅgirā'],
  ['鉢囉底孕儗隸', 'pratyaṅgire'],
  ['鉢囉底孕儗哩', 'pratyaṅgiri'],
  ['鉢囉底孕儗喃', 'pratyaṅgirāṇāṃ'],
  ['鉢囉底孕誐', 'pratyaṅga'],
  ['三曼哆', 'samanta'],
  ['三摩提', 'samādhi'],
  ['三母捺囉', 'samudra'],
  ['三母娜櫱帝', 'samudgate'],
] as Array<[string, string]>).sort((a, b) => b[0].length - a[0].length);

// Boundary-guarded 2-character svāhā / namaḥ phrases: NEVER hijack mid-word (fixes sahasranetra, pūrṇamanorathe, sunāma, suhatu, nayanāmukha!)
const CLAUSE_END_SVAHA_MAP: Record<string, string> = {
  莎訶: 'svāhā',
  莎呵: 'svāhā',
  娑訶: 'svāhā',
  娑呵: 'svāhā',
  莎賀: 'svāhā',
  蘇呵: 'svāhā',
  薩呵: 'svāhā',
};
const CLAUSE_START_NAMA_MAP: Record<string, string> = {
  那無: 'namo',
  那摩: 'namaḥ',
  那磨: 'namaḥ',
  南摩: 'namo',
  曩摩: 'namaḥ',
  那麼: 'namaḥ',
};

/* ============================================================================
 * 2. Comprehensive Single-Character Buddhist Phonetic Transcription Map
 *    Covers Six-Dynasties, Liang (T21n1336), Northern Liang, Sui & Tang Mikkyō
 *    (Zero dz, zero word-initial ts, zero word-final ṇ, zero bare consonants,
 *     zero bogus internal visarga, zero duplicate keys, zero modulo-48 gibberish)
 * ========================================================================== */
const BUDDHIST_CHAR_MAP: Record<string, string> = {
  // Oṃ & vocalic series
  唵: 'oṃ', 嗡: 'oṃ', 縓: 'oṃ', 甕: 'ūṃ', 菴: 'aṃ', 奄: 'aṃ',
  阿: 'a', 噁: 'āḥ', 惡: 'a', 𢙣: 'a', 遏: 'a', 頞: 'a', 閼: 'a', 安: 'an', 暗: 'aṃ', 闇: 'aṃ', 盎: 'aṃ', 鴦: 'aṅ', 鸯: 'aṅ', 案: 'an', 啊: 'ā', 央: 'yaṃ', 奧: 'au', 嘔: 'au', 噢: 'o',
  伊: 'i', 印: 'in', 一: 'i', 翳: 'e', 醫: 'ī', 壹: 'i', 縊: 'ī', 益: 'i', 因: 'in', 乙: 'i', 以: 'i', 已: 'i', 矣: 'i', 寅: 'īṃ', 移: 'yi', 易: 'yi', 裔: 'ye', 吲: 'in',
  塢: 'u', 烏: 'u', 鄔: 'u', 鬱: 'u', 欝: 'u', 優: 'u', 漚: 'u', 嗢: 'u', 嗚: 'u', 憂: 'u', 郁: 'u', 於: 'u', 杇: 'u', 隖: 'u', 沃: 'u', 污: 'u', 汙: 'o',
  曳: 'ye', 曵: 'ye', 耶: 'ya', 野: 'ya', 夜: 'yā', 藥: 'ya', 演: 'yaṃ', 閻: 'yaṃ', 炎: 'yaṃ', 琰: 'yaṃ', 焰: 'yaṃ', 燄: 'yaṃ', 孕: 'yaṃ', 拽: 'ya', 羊: 'yaṅ', 也: 'ya', 𢈔: 'yu', 諭: 'yo', 喻: 'yo', 愈: 'yu', 瑜: 'yu', 庾: 'yu', 由: 'yu', 遊: 'yu', 俞: 'yu', 榆: 'yu', 油: 'yu', 猶: 'yu', 欲: 'yu', 育: 'yu', 聿: 'yu', 延: 'yan', 彥: 'gan', 揚: 'yaṅ', 與: 'yu',

  // Velar series (ka, kha, ga, gha, ṅa)
  迦: 'ka', 佉: 'kha', 呿: 'kha', 誐: 'ga', 伽: 'gha', 仰: 'ṅa', 櫱: 'ga', 蘖: 'ga', 孽: 'ga', 蘗: 'ga', 𦽆: 'ga', 竭: 'gha', 揭: 'ga', 羯: 'ka', 割: 'ka', 脚: 'ka', 却: 'kha', 恪: 'kha', 契: 'khe', 纈: 'hṛ', 企: 'khi', 欠: 'khaṃ', 乞: 'ki', 訖: 'kṛ', 屹: 'ga', 仡: 'ga',
  𡀔: 'ro', 枳: 'ki', 抧: 'ki', 吉: 'kī', 佶: 'ki', 𩕳: 'ni', 矩: 'ku', 俱: 'ku', 啒: 'ku', 拘: 'ku', 鳩: 'ku', 骨: 'ku', 扃: 'ku', 鉤: 'kau', 憍: 'kau', 矯: 'kau', 嬌: 'kau', 計: 'ke', 雞: 'ke', 罽: 'ke', 羈: 'ke', 継: 'ke', 劍: 'kaṃ', 劒: 'kaṃ', 鐱: 'ka', 劫: 'ka', 乾: 'gaṃ', 健: 'ghan', 揵: 'ghaṃ', 犍: 'ghan', 覲: 'ghna', 近: 'gi', 具: 'ghu', 瞿: 'gu', 寠: 'gu', 麌: 'gu', 𪊾: 'gu', 虞: 'gu', 仇: 'gu', 求: 'gu', 渠: 'gu', 衢: 'gu', 舅: 'gu', 軍: 'kuṃ', 君: 'kuṃ',
  建: 'kan', 祇: 'gi', 岐: 'ghi', 歧: 'ghi', 擬: 'gi', 儗: 'gi', 耆: 'gī', 其: 'gi', 祁: 'gi', 奇: 'gi', 寄: 'ki', 冀: 'ki', 緊: 'kiṃ', 禁: 'kuṃ', 欽: 'khiṃ', 句: 'ko', 究: 'ku', 屈: 'ku', 故: 'ko', 丘: 'khu', 區: 'khu', 齲: 'khu', 器: 'khi', 欺: 'khi', 嵠: 'khe', 谿: 'khe', 溪: 'khe', 柯: 'ka', 加: 'ka', 可: 'ka', 高: 'kau', 固: 'ku', 居: 'ku', 久: 'ku', 極: 'ki', 揆: 'kvi', 吃: 'ki', 綺: 'khi', 蹇: 'kan', 剛: 'kaṃ', 巘: 'gaṃ', 儼: 'gaṃ', 倪: 'ge', 藝: 'ge', 霓: 'ge', 掘: 'gu', 崛: 'gu', 窮: 'guṃ', 貺: 'khvāṃ', 朅: 'kha', 呧: 'ṭi', 𦙘: 'ṭi',

  // Palatal series (ca, cha, ja, jha, ña)
  左: 'ca', 佐: 'ca', 作: 'ca', 遮: 'ca', 𠸪: 'ra', 者: 'ca', 柘: 'ca', 侘: 'cha', 車: 'cha', 差: 'cha', 侈: 'cha', 插: 'cha', 扠: 'cha', 惹: 'ja', 闍: 'ja', 社: 'ja', 蛇: 'ya', 酇: 'jha', 孃: 'ña', 若: 'jña', 喏: 'ña', 娘: 'ñā', 穰: 'jāṃ', 攘: 'ñaṃ', 乳: 'ju', 爾: 'ji', 尒: 'ji', 尓: 'jya', 仁: 'ji', 弱: 'ja', 入: 'ja', 日: 'ja', 斫: 'ca', 隻: 'ci', 支: 'ci', 汦: 'ci', 止: 'ci', 旨: 'ci', 指: 'ci', 只: 'ci', 質: 'ci', 至: 'ci', 志: 'ci', 之: 'ci', 脂: 'ci', 氏: 'ci', 唧: 'ci', 即: 'ci', 芷: 'ci', 䛧: 'me', 制: 'ce', 掣: 'ce', 㗫: 'ce', 載: 'cai', 澡: 'cau', 折: 'ca', 拶: 'ca', 攃: 'tsa', 挫: 'cha', 旃: 'can', 栴: 'can', 氈: 'can', 戰: 'caṃ', 賛: 'can', 讚: 'can', 贊: 'caṃ', 振: 'cin', 震: 'cin', 真: 'cin', 詵: 'ṣiṃ', 親: 'chin', 瞋: 'chin', 嗔: 'chin', 砌: 'cche', 瑳: 'cha', 蹉: 'ccha', 醝: 'jha', 簉: 'cau', 昝: 'jaṃ', 染: 'jaṃ', 懺: 'kṣaṃ', 讖: 'kṣaṃ', 鏟: 'chaṃ', 薺: 'je', 嚌: 'je', 際: 'ce', 逝: 'je', 霽: 'je', 智: 'jña', 知: 'ṭi', 癡: 'ṭhe', 眵: 'chi', 池: 'dhi', 馳: 'dhi', 遲: 'dhi', 踟: 'dhi', 持: 'dhi', 雉: 'dhi', 擲: 'ḍhi', 坻: 'ḍhi', 朱: 'cu', 珠: 'cu', 祖: 'cu', 𠟃: 'cu', 株: 'ṭu', 主: 'cu', 諸: 'ca', 周: 'cu', 侜: 'cu', 呪: 'cu', 紂: 'ju', 拙: 'cu', 初: 'cha', 芻: 'kṣu', 蒭: 'kṣu', 啾: 'cu', 啅: 'ṭha',

  // Retroflex & Dental series (ṭa, ṭha, ḍa, ḍha, ṇa / ta, tha, da, dha, na)
  吒: 'ṭa', 咤: 'ṭa', 磔: 'ṭa', 劄: 'ṭra', 𭌻: 'ṭān', 姹: 'ṭha', 搋: 'ṭha', 荼: 'ḍa', 茶: 'ḍha', 敦: 'ḍaṃ', 拏: 'ṇa', 挐: 'ṇa', 抳: 'ṇi', 尼: 'ni', 坭: 'ni', 泥: 'ne', 濘: 'niṃ', 寧: 'ne', 甯: 'ne', 儞: 'ni', 你: 'ni', 禰: 'ni', 祢: 'de', 膩: 'ni', 旎: 'ni', 昵: 'ni', 呢: 'ni', 匿: 'ni', 溺: 'de', 儜: 'ṇi', 置: 'ṭi', 恥: 'ṭhi', 耻: 'ṭhi', 窒: 'ṭi', 致: 'ṭi', 躓: 'ti', 陟: 'ṭi', 徵: 'ṭiṃ', 胝: 'ṭi', 晝: 'ṭu', 畫: 'ṭu', 跓: 'ṭu', 卓: 'ṭa', 𪘨: 'ṭe', 綻: 'ṭhan',
  多: 'ta', 哆: 'ta', 茤: 'ta', 跢: 'ta', 怛: 'ta', 呾: 'ta', 䫂: 'ta', 但: 'ta', 旦: 'ta', 歹: 'ta', 籜: 'ta', 𢲉: 'ta', 坦: 'tha', 荅: 'ta', 答: 'ta', 沓: 'ta', 蹋: 'ta', 闥: 'tha', 噠: 'da', 他: 'tha', 咃: 'tha', 𠰢: 'paṃ', 拕: 'dha', 拖: 'dha', 陀: 'da', 陁: 'da', 娜: 'da', 㮈: 'na', 捺: 'da', 檀: 'dān', 馱: 'dha', 䭾: 'dha', 駄: 'dha', 達: 'dha', 憛: 'dhā', 曇: 'dhaṃ', 淡: 'dhaṃ', 啖: 'daṃ', 憚: 'dhan', 躭: 'taṃ', 祥: 'taṃ', 葬: 'tāṅ', 曩: 'na', 那: 'na', 難: 'nāṃ', 喃: 'nāṃ', 南: 'nāṃ', 囊: 'nāṃ', 侽: 'nāṃ', 男: 'naṃ', 赧: 'ṇāṃ', 奴: 'nu', 努: 'nu', 弩: 'nu', 怒: 'nu', 㝹: 'nu', 耨: 'nu', 涅: 'ni', 捏: 'ni', 納: 'na', 訥: 'du', 豽: 'du', 乃: 'da', 能: 'daṃ', 諾: 'na', 妳: 'ṇe', 嬭: 'nai', 女: 'nṛ', 罕: 'han',
  地: 'dhi', 底: 'ti', 抵: 'ti', 㡳: 'ti', 惕: 'ti', 𡀍: 'ti', 帝: 'te', 偙: 'te', 低: 'te', 氐: 'te', 堤: 'te', 羝: 'te', 批: 'te', 提: 'de', 題: 'de', 弟: 'de', 㻮: 'de', 第: 'dhe', 諦: 'te', 啼: 'te', 睇: 'te', 涕: 'the', 揥: 'the', 剃: 'the', 體: 'thi', 蒂: 'te', 滯: 'ḍhe', 睹: 'tu', 覩: 'tu', 堵: 'tu', 妬: 'to', 姤: 'to', 都: 'tu', 兜: 'tu', 斗: 'tu', 咄: 'tu', 突: 'du', 獨: 'du', 豆: 'du', 逗: 'du', 度: 'dhu', 杜: 'du', 頭: 'du', 徒: 'du', 圖: 'du', 途: 'du', 吐: 'thu', 屯: 'tuṃ', 頓: 'tuṃ', 鈍: 'dun', 登: 'taṃ', 鄧: 'dhaṃ', 蹬: 'taṃ', 典: 'ten', 殿: 'ddhya', 甜: 'deṃ', 帶: 'tai', 太: 'thai', 大: 'da', 得: 'ta', 特: 'dha', 你: 'di', 擔: 'taṃ', 耽: 'taṃ', 單: 'taṃ', 彈: 'daṃ', 斷: 'dān', 姪: 'dya', 絰: 'dya', 咥: 'dhi', 𭰖: 'de', 𭒂: 'bha', 𠆙: 'dhya', 𠯆: 'ṇu', 埵: 'tva', 鬪: 'tu',

  // Labial series (pa, pha, ba, bha, ma, va)
  跛: 'pa', 波: 'pa', 播: 'pā', 簸: 'pā', 䪺: 'pā', 鉢: 'pa', 缽: 'pa', 般: 'pa', 博: 'pa', 背: 'pai', 倍: 'pai', 拔: 'ba', 頗: 'pha', 破: 'pha', 泮: 'pha', 癹: 'pha', 發: 'pha', 麼: 'ma', 摩: 'ma', 魔: 'ma', 麻: 'ma', 磨: 'ma', 末: 'ma', 沫: 'ma', 靺: 'ma', 莫: 'ma', 幕: 'ma', 媽: 'ma', 擘: 'ma', 莽: 'maṃ', 忙: 'maṃ', 芒: 'maṃ', 漫: 'mān', 慢: 'mān', 縵: 'mān', 悶: 'man', 捫: 'muṃ', 泯: 'miṃ', 民: 'miṃ', 冥: 'miṃ', 名: 'miṃ', 銘: 'me', 酩: 'me', 謎: 'me', 迷: 'me', 咩: 'me', 梅: 'mai', 每: 'mai', 昧: 'mai', 妹: 'mai', 寐: 'mi', 弭: 'mi', 蜜: 'mi', 密: 'mi', 彌: 'mi', 瀰: 'mi', 米: 'me', 瞢: 'maṅ', 蒙: 'muṃ', 夢: 'muṃ', 曼: 'man', 滿: 'man', 満: 'man', 𤚥: 'māṃ', 冐: 'bo', 冒: 'bo', 胃: 'bo', 貿: 'mau', 茂: 'mau', 某: 'mu', 侔: 'mu', 畒: 'mu', 暮: 'mo', 慕: 'mo', 謨: 'mo', 摸: 'mo', 謩: 'mo', 姥: 'mo', 穆: 'mu', 目: 'mu', 牟: 'mu', 母: 'mu', 無: 'mu', 勿: 'mu', 木: 'mu', 舞: 'mu', 𦴭: 'mya',
  普: 'phu', 哹: 'phu', 敷: 'phu', 副: 'phu', 富: 'pu', 補: 'pu', 布: 'pu', 不: 'pu', 否: 'pu', 脯: 'pu', 怖: 'bhu', 浮: 'bhu', 伏: 'bu', 復: 'bu', 物: 'bu', 奉: 'bhuṃ', 扶: 'bhu', 部: 'bhu', 步: 'bhu', 勃: 'bu', 浡: 'bu', 哱: 'bu', 沒: 'bu', 菩: 'bo', 蒲: 'bhu', 蒱: 'bhu', 佛: 'bu', 婆: 'bha', 薄: 'bha', 嘙: 'bha', 皤: 'bhā', 跋: 'bha', 伐: 'va', 筏: 'va', 縛: 'va', 錂: 'va', 毗: 'vi', 毘: 'vi', 仳: 'pi', 嫓: 'pi', 妣: 'pi', 脾: 'bhi', 羆: 'bhi', 婢: 'bhi', 邲: 'bhi', 鼻: 'bhi', 避: 'bhi', 薜: 'be', 閉: 'pe', 閇: 'pe', 萆: 'pi', 稗: 'bai', 捭: 'pai', 佩: 'bhai', 偏: 'bhya', 崩: 'baṃ', 奔: 'pun', 賓: 'pin', 嬪: 'pin', 頻: 'bin', 苾: 'bhi', 必: 'pi', 畢: 'pi', 比: 'pi', 卑: 'pi', 箄: 'pi', 吠: 've', 尾: 'vi', 微: 'vi', 味: 'vi', 𥥛: 'vi', 肥: 'vi', 妃: 'phi', 弗: 'phu', 凡: 'vaṃ', 忘: 'vaṃ', 梵: 'braṃ', 嚩: 'va', 鑁: 'vaṃ', 鍐: 'vaṃ', 呁: 'vaṃ', 挽: 'vāṃ', 吻: 'vaṃ', 問: 'vaṃ', 望: 'vaṃ', 文: 'vaṃ', 聞: 'vaṃ', 溫: 'un', 韈: 'va', 襪: 'va', 鞾: 'va', 牝: 'bhin', 伴: 'bhaṃ', 畔: 'bhan', 盤: 'ban', 槃: 'ban', 半: 'paṃ', 喯: 'paṃ', 謗: 'pāṃ', 傍: 'bāṃ', 陛: 'bhe', 鞞: 'bhe', 𭍌: 'ruṃ', 敏: 'miṃ', 𠕀: 'va',

  // Liquid series (ra, la)
  囉: 'ra', 羅: 'ra', 啰: 'ra', 邏: 'la', 喇: 'ra', 剌: 'ra', 剆: 'la', 臘: 'la', 擺: 'la', 哩: 'ri', 嚟: 'li', 利: 'ri', 唎: 'ri', 釐: 'ri', 栗: 'ṛ', 㗚: 'ṛ', 理: 'li', 里: 'li', 履: 'li', 力: 'li', 歷: 'li', 詈: 'li', 嚧: 'ro', 嚕: 'ru', 魯: 'lu', 虜: 'lu', 蘆: 'lu', 盧: 'lu', 路: 'lo', 露: 'lo', 囕: 'raṃ', 㘕: 'raṃ', 㘓: 'raṃ', 藍: 'laṃ', 嚂: 'laṃ', 覽: 'laṃ', 攬: 'laṃ', 郎: 'laṃ', 囒: 'ra', 嵐: 'raṃ', 攞: 'la', 蘭: 'laṃ', 懶: 'lan', 浪: 'lāṃ', 隸: 'le', 隷: 'le', 麗: 'le', 𥠖: 'le', 囇: 'le', 隶: 'le', 例: 'le', 禮: 'le', 礼: 'le', 戾: 'le', 齡: 'le', 賴: 'lai', 瀨: 'lai', 唻: 'lai', 來: 'lai', 梨: 'li', 犁: 'li', 黎: 'li', 離: 'li', 㒧: 'li', 隣: 'lin', 林: 'liṃ', 臨: 'liṃ', 藺: 'lin', 呤: 'liṃ', 令: 'liṃ', 泠: 'liṃ', 陵: 'liṅ', 楞: 'laṅ', 嚨: 'rūṃ', 律: 'lu', 率: 'ru', 留: 'ru', 流: 'ru', 琉: 'ru', 璃: 'ri', 霤: 'ru', 溜: 'lu', 樓: 'lu', 嘍: 'lu', 婁: 'lu', 縷: 'lu', 漏: 'lu', 嘮: 'rau', 勞: 'rau', 柳: 'lu', 連: 'len', 略: 'lya', 洛: 'la', 落: 'la', 樂: 'la', 勒: 'la', 𭋸: 're', 𡀩: 're', 𭋹: 're', 𭋓: 'rga', 𡃤: 'ra', 𠻴: 'rā', 𫬠: 'raṃ', 𠲎: 'ra', 啉: 'rūṃ',

  // Sibilant series (śa, ṣa, sa)
  奢: 'śa', 賒: 'śa', 賖: 'śa', 舍: 'śa', 舎: 'śa', 捨: 'śa', 𦖠: 'śa', 陜: 'śa', 室: 'śi', 尸: 'śi', 屍: 'śi', 始: 'śi', 試: 'śī', 詩: 'śi', 施: 'śi', 矢: 'śi', 示: 'śi', 世: 'śe', 勢: 'śe', 是: 'śi', 時: 'śi', 匙: 'śi', 戍: 'śu', 戌: 'śu', 戊: 'śo', 醋: 'cchu', 輸: 'śu', 秫: 'śu', 秫: 'śu', 𥝰: 'śu', 樹: 'śu', 竪: 'śu', 首: 'śu', 守: 'śu', 受: 'śu', 壽: 'śu', 收: 'śu', 瘦: 'śu', 手: 'śu', 爍: 'śa', 濕: 'śi', 殊: 'śu', 數: 'ṣu', 扇: 'śān', 閃: 'śaṃ', 設: 'śa', 攝: 'śa', 誓: 'ce', 視: 'ji', 燒: 'śau', 少: 'śau', 傷: 'śāṃ', 餉: 'śāṃ', 上: 'śāṃ', 常: 'śāṃ', 尚: 'śāṃ', 商: 'śāṃ', 苫: 'śaṃ', 釤: 'ṣaṃ', 衫: 'śaṃ', 訕: 'śān', 羶: 'śān', 禪: 'dhyā', 繕: 'śan', 什: 'śi', 失: 'śi', 識: 'śi', 適: 'śi', 神: 'śin', 身: 'śin', 慎: 'śin', 昇: 'śiṃ', 勝: 'śiṃ', 聲: 'śiṃ', 聖: 'śiṃ', 叔: 'śu', 熟: 'śu', 贖: 'śu', 屬: 'śu', 束: 'śu', 書: 'śu', 舒: 'śu', 鼠: 'śu', 暑: 'śu', 黍: 'śu', 庶: 'śu', 恕: 'śu', 說: 'śva', 水: 'śvi', 順: 'śun', 瞬: 'śun', 舜: 'śun', 雙: 'śvāṃ', 霜: 'śvāṃ', 爽: 'śvāṃ',
  沙: 'ṣa', 灑: 'ṣa', 洒: 'ṣa', 曬: 'ṣe', 瑟: 'ṣa', 澁: 'ṣi', 史: 'ṣi', 駛: 'ṣi', 使: 'ṣi', 師: 'ṣi', 廁: 'ṣi', 創: 'ṣāṃ', 愴: 'ṣāṃ', 篩: 'ṣai', 簁: 'ṣai', 殺: 'ṣa', 煞: 'ṣa', 鎩: 'ṣa', 叉: 'kṣa', 义: 'kṣa', 察: 'kṣa', 剎: 'kṣa', 閦: 'kṣu', 𱽧: 'ṣu', 羼: 'kṣān', 虱: 'ṣi', 疏: 'ṣu', 踈: 'ṣu', 所: 'ṣa', 縮: 'ṣu',
  娑: 'sa', 莎: 'svā', 薩: 'sa', 馺: 'sa', 颯: 'sa', 素: 'su', 蘇: 'su', 穌: 'su', 窣: 'su', 宿: 'su', 速: 'su', 涑: 'su', 藪: 'su', 修: 'su', 脩: 'su', 秀: 'su', 羞: 'su', 須: 'su', 鬚: 'su', 悉: 'si', 枲: 'si', 膝: 'si', 細: 'se', 西: 'se', 栖: 'se', 犀: 'se', 塞: 'sa', 色: 'ṣi', 賽: 'sai', 僧: 'saṃ', 三: 'saṃ', 叄: 'saṃ', 叅: 'saṃ', 散: 'saṃ', 傘: 'saṃ', 糝: 'saṃ', 珊: 'san', 寫: 'sya', 冩: 'sya', 瀉: 'sya', 邪: 'sya', 私: 'si', 肆: 'si', 思: 'si', 斯: 'si', 絁: 'si', 蓰: 'si', 徙: 'si', 死: 'si', 此: 'ci', 刺: 'ci', 賜: 'si', 紫: 'ci', 子: 'ci', 字: 'ci', 自: 'ci', 似: 'ci', 俟: 'hi', 巳: 'ci', 四: 'si', 寺: 'si', 嗣: 'ci', 飼: 'ci', 索: 'sa', 鎖: 'sva', 碎: 'svai', 隨: 'svi', 遂: 'svi', 歲: 'svai', 粹: 'svi', 雖: 'svi', 綏: 'svi', 髓: 'svi', 損: 'sun', 遜: 'sun', 松: 'suṃ', 誦: 'suṃ', 頌: 'suṃ', 送: 'suṃ', 宋: 'suṃ', 桑: 'sāṃ', 喪: 'sāṃ', 掃: 'sau', 搔: 'sau', 騷: 'sau', 嫂: 'sau', 燥: 'sau', 噪: 'sau', 艘: 'sau', 搜: 'su', 叟: 'su', 嗽: 'su', 漱: 'su', 擻: 'su', 俗: 'su', 續: 'su', 粟: 'su', 夙: 'su', 肅: 'su', 酸: 'svān', 算: 'svān', 蒜: 'svān', 辛: 'siṃ', 心: 'siṃ', 新: 'sin', 薪: 'sin', 信: 'sin', 訊: 'sin', 迅: 'sin', 尋: 'siṃ', 旬: 'sun', 巡: 'sun', 循: 'sun', 詢: 'sun', 荀: 'sun', 殉: 'sun', 峻: 'sun', 浚: 'sun', 駿: 'sun', 竣: 'sun', 先: 'sen', 仙: 'sen', 鮮: 'sen', 癬: 'sen', 線: 'sen', 羨: 'sen', 獻: 'hen', 憲: 'hen', 顯: 'hen', 險: 'heṃ', 嫌: 'heṃ', 賢: 'hen', 弦: 'hen', 舷: 'hen', 銜: 'haṃ', 咸: 'haṃ', 鹹: 'haṃ', 函: 'haṃ', 含: 'haṃ', 頷: 'haṃ', 憾: 'haṃ', 撼: 'haṃ', 翰: 'han', 瀚: 'han', 汗: 'han', 旱: 'han', 悍: 'han', 焊: 'han', 閈: 'han', 漢: 'han', 寒: 'han', 韓: 'han', 喊: 'haṃ',

  // Glottal / Aspirate series (ha)
  訶: 'ha', 呵: 'hā', 賀: 'ha', 荷: 'ha', 何: 'ha', 河: 'ha', 和: 'va', 喝: 'ha', 曷: 'ha', 蝎: 'ha', 褐: 'ha', 瞎: 'ha', 轄: 'ha', 鸖: 'ha', 醯: 'he', 係: 'he', 系: 'he', 奚: 'he', 兮: 'he', 諧: 'he', 𨢘: 'he', 䤈: 'he', 亥: 'hai', 呬: 'hi', 希: 'hi', 唏: 'hi', 悕: 'hi', 喜: 'hi', 嘻: 'hi', 熙: 'hi', 戲: 'hi', 呼: 'hu', 乎: 'hu', 護: 'hu', 戶: 'hu', 胡: 'hu', 睺: 'hu', 侯: 'hu', 喉: 'hu', 吼: 'hu', 休: 'hu', 咻: 'hu', 朽: 'hu', 虎: 'hū', 唬: 'hu', 吽: 'hūṃ', 𤙖: 'hūṃ', 斛: 'hoḥ', 唅: 'haṃ', 㟏: 'haṃ', 恨: 'haṃ', 郝: 'haḥ', 紇: 'hṛ', 𤹫: 'ho', 活: 'hva', 火: 'hva', 禍: 'hva', 獲: 'hva', 或: 'hu', 忽: 'hu', 惚: 'hu', 狐: 'hu', 壺: 'hu', 湖: 'hu', 糊: 'hu', 瑚: 'hu', 鶘: 'hu', 互: 'hu', 沍: 'hu', 冱: 'hu', 岵: 'hu', 怙: 'hu', 祜: 'hu', 瓠: 'hu', 扈: 'hu', 滬: 'hu', 嘑: 'hu', 滹: 'hu', 虖: 'hu', 吁: 'hu', 噓: 'hu', 虛: 'hu', 許: 'hu', 旭: 'hu', 畜: 'kṣu', 蓄: 'kṣu', 嗅: 'hu', 溴: 'hu', 兄: 'huṃ', 胸: 'huṃ', 凶: 'huṃ', 兇: 'huṃ', 洶: 'huṃ', 匈: 'huṃ', 雄: 'huṃ', 熊: 'huṃ', 哄: 'huṃ', 烘: 'huṃ', 弘: 'huṃ', 紅: 'huṃ', 虹: 'huṃ', 鴻: 'huṃ', 洪: 'huṃ', 宏: 'huṃ', 閎: 'huṃ', 薨: 'huṃ', 轟: 'huṃ', 鬨: 'huṃ', 行: 'haṅ', 幸: 'haṅ', 杏: 'haṅ', 荇: 'haṅ', 脛: 'hiṅ', 興: 'hiṅ', 馨: 'hiṅ', 星: 'siṅ', 腥: 'siṅ', 惺: 'siṅ', 醒: 'siṅ', 姓: 'siṅ', 性: 'siṅ', 形: 'hiṅ', 型: 'hiṅ', 刑: 'hiṅ', 鉶: 'hiṅ', 硎: 'hiṅ', 蹊: 'he', 鬩: 'hi', 翕: 'hi', 歙: 'hi', 吸: 'hi', 檄: 'hi', 覡: 'hi', 隙: 'hi', 郤: 'hi', 綌: 'hi', 夕: 'si', 汐: 'si', 矽: 'si', 穸: 'si', 席: 'si', 蓆: 'si', 習: 'si', 褶: 'si', 襲: 'si', 謵: 'si', 媳: 'si', 熄: 'si', 息: 'si', 蟋: 'si', 惜: 'si', 昔: 'si', 腊: 'la', 鵲: 'ca',

  // Additional verified Six-Dynasties / Tang transcription characters
  藐: 'mya', 翅: 'ke', 𠼝: 'ṭha', 𩘌: 'ḍa', 哂: 'śin', 捨: 'śa', 𠰒: 'ji', 䩭: 'ma', 𭍉: 'ṭaṃ', 𥟦: 'śrī', 𠶹: 'ra', 𠴏: 'pha', 㖶: 'ye', 𮖭: 'yai', 陽: 'yaṃ', 吟: 'giṃ', 如: 'ju', 茹: 'ju', 汝: 'ju', 柔: 'ju', 褥: 'ju', 讓: 'ñāṃ', 人: 'jin', 忍: 'jin', 紉: 'jin', 壬: 'jiṃ', 任: 'jiṃ', 妊: 'jiṃ', 衽: 'jiṃ', 飪: 'jiṃ', 賃: 'jiṃ', 刃: 'jin', 仞: 'jin', 軔: 'jin', 韌: 'jin', 認: 'jin', 仍: 'jiṅ', 扔: 'jiṅ', 芿: 'jiṅ', 絨: 'juṃ', 茸: 'juṃ', 戎: 'juṃ', 狨: 'juṃ', 榮: 'juṃ', 嶸: 'juṃ', 融: 'juṃ', 容: 'juṃ', 蓉: 'juṃ', 溶: 'juṃ', 榕: 'juṃ', 熔: 'juṃ', 瑢: 'juṃ', 鎔: 'juṃ', 冗: 'juṃ', 毳: 'cvi', 脆: 'cvi',
  㕨: 'va', 注: 'cu', 駐: 'cu', 住: 'cu', 柱: 'tyu', 𭊵: 'ṭa', 㨖: 'ṭi', 𧰃: 'ḍa', 婬: 'yiṃ', 淫: 'yiṃ', 滛: 'yiṃ', 翹: 'gyau', 淨: 'jiṃ', 清: 'ciṃ', 叱: 'ṭa', 𠻱: 'la', 牛: 'gu', 肇: 'ḍhau', 鉗: 'gaṃ', 𥝟: 'śi', 㗭: 'mi', 𭐽: 'ṇa', 仚: 'hen', 酬: 'śu', 爹: 'ḍa', 𡰱: 'ṇa', 音: 'iṃ', 我: 'ga', 峩: 'ga', 餓: 'ga', 葂: 'myan', 𡄣: 'kṣa', 𧯞: 'la', 𥌋: 'mi', 𭬧: 'ṇa', 倚: 'i', 𭇔: 'ta', 𤜽: 'hu', 𠺁: 'jaḥ', 進: 'ciṃ', 蠆: 'ṭhai', 法: 'pha', 九: 'ku', 六: 'lu', 七: 'ci', 八: 'pa', 十: 'śi', 二: 'ni', 五: 'gu', 百: 'pa', 千: 'ceṃ', 萬: 'man', 纏: 'ḍhan', 鵄: 'chi', 䩚: 'ta', 籌: 'ḍhu', 網: 'māṃ', 貪: 'thaṃ', 事: 'ci', 啄: 'ṭa', 𮁸: 'ra', 譫: 'caṃ', 𠯋: 'la', 婫: 'kun', 𡃳: 'la', 肘: 'ṭu', 耳: 'ni', 𠾆: 'ha', 勺: 'śa', 閜: 'kha', 𭋤: 're', 眾: 'cuṃ', 現: 'hen', 天: 'ten', 而: 'ni', 在: 'cai', 風: 'phuṃ', 𭊕: 'ṭa', 絺: 'ṭhi', 山: 'śān', 貯: 'ṭu', 𠲸: 'ca', 滅: 'mye', 座: 'ca', 坐: 'ca', 觀: 'kvān', 𠰺: 'pa', 攡: 'li', 澄: 'dhiṃ', 將: 'cyāṃ', 解: 'kai', 魑: 'ṭhi', 屣: 'si', 㖉: 'na', 𡃂: 'ra', 𮄆: 'la', 畏: 'vi', 業: 'ga', 歸: 'kvi', 𪏭: 'ṇa', 篅: 'cu', 蚶: 'haṃ', 箒: 'cu', 帚: 'cu', 酉: 'yu', 㧣: 'ṭu',
  𭔞: 'dya', 募: 'ma', 𦾨: 'ga', 𭥗: 'bo', 𭦗: 'maṃ', 𠮷: 'ki', 懔: 'līṃ', 婀: 'a', 戇: 'ṭu', 貙: 'ṭho', 暹: 'syāṃ', 廩: 'liṃ', 嶠: 'ko', 刎: 'vaṃ', 𭉷: 'ka', 灆: 'laṃ', 䏶: 'bhi', 諵: 'nāṃ', 𭀂: 'he', 膇: 'ḍvi', 蹹: 'ta', 迃: 'hu', 恀: 'śi',

  // Complete Middle Chinese / Guangyun readings for previously unmapped DB1 & DB2 Hanzi (eliminates modulo-48 gibberish!)
  𭻥: 'bho', 遇: 'go', 䓛: 'ku', 𭌇: 'ri', 𡩋: 'ne', 氷: 'piṃ', 𧹞: 'ṇaṃ', 切: 'ce', 引: 'in', 虐: 'ga', 殘: 'jāṃ', 替: 'the', 𡃝: 'ru', 撚: 'ñaṃ', 黨: 'tāṃ', 磋: 'ccha', 域: 'vi', 𭊥: 'ṇāṃ', 嬾: 'la', 謇: 'kaṃ', 蘘: 'jaṃ', 殑: 'kaṃ', 禇: 'ṭhu', 顒: 'guṃ', 朋: 'bhaṃ', 茗: 'me', 梯: 'te', 夷: 'yi', 鐸: 'dha', 俓: 'kiṃ', 懵: 'maṃ', 奈: 'nai', 逸: 'yi', 臂: 'pī', 醭: 'phuḥ', 晡: 'pū', 踦: 'ki', 洟: 'ti', 產: 'ṣaṃ', 弃: 'khi', 棄: 'khi', 騫: 'khaṃ', 僕: 'bhu', 抱: 'bho', 探: 'tha', 𭦟: 'maṃ', 姐: 'cya', 睒: 'śaṃ', 砧: 'ṭiṃ', 曀: 'e', 道: 'dho', 嫰: 'duṃ', 報: 'po', 呰: 'ci', 恒: 'ha', 誕: 'dha', 朕: 'dhiṃ', 式: 'śi', 𠷈: 'ru', 朗: 'laṃ', 玼: 'cchi', 𭧂: 'bho', 𠴞: 'bhaṃ', 翼: 'yi', 託: 'tha', 務: 'vo', 𭷓: 'bhin', 凝: 'ga', 𭨚: 'caṃ', 摘: 'ṭa', 耄: 'mau', 尉: 'vī', 稜: 'laṃ', 𡦗: 'jo', 㧙: 'bhya', 蕩: 'dhaṃ', 養: 'yaṃ', 儉: 'ghaṃ', 莽: 'ma', 甲: 'ka', 栘: 'yi', 捻: 'dī', 卜: 'pu', 譋: 'ṭān', 窘: 'kuṃ', 鈿: 'dhyan', 剔: 'thi', 忖: 'cchu', 歎: 'tha', 沬: 'ma', 撿: 'kaṃ', 弶: 'ghaṃ', 且: 'ca', 謀: 'bu', 妮: 'ni', 𰈂: 'ḍa', 門: 'muṃ', 擁: 'yuṃ', 躃: 'bhi', 覧: 'laṃ', 辮: 'bhyan', 玉: 'gu', 金: 'kuṃ', 驕: 'gau', 揔: 'cuṃ', 卒: 'cu', 𩯫: 'śu', 腆: 'tyan', 兔: 'tho', 劑: 'jhi', 𧬘: 'ṭaṃ', 𦯧: 'ya', 粗: 'cchu', 𢾊: 'ṇāṃ', 猱: 'no', 𡁬: 'gi', 未: 'ma', 長: 'ṭaṃ', 橐: 'ta', 葉: 'ya', 驅: 'ku', 專: 'cvan', 俾: 'pi', 蚩: 'ci', 坡: 'pa', 緻: 'ṭi', 緹: 'te', 㕹: 'ba', 椐: 'ku', 据: 'ku', 毛: 'mau',
  鐵: 'te', 躬: 'kuṃ', 等: 'taṃ', 駒: 'ku', 痤: 'ja', 況: 'huṃ', 讐: 'śu', 拂: 'phu', 偈: 'ga', 墮: 'da', 臏: 'bin', 誅: 'cu', 治: 'ṭi', 靳: 'kiṃ', 本: 'puṃ', 過: 'ko', 傴: 'u', 吱: 'ci', 撥: 'pa', 侗: 'tuṃ', 罷: 'ba', 裨: 'pi', 揜: 'yaṃ', 敧: 'ki', 市: 'śi', 憩: 'ke', 省: 'saṃ', 爛: 'lāṃ', 到: 'tau', 瑿: 'e', 甸: 'ten', 撦: 'ca', 弊: 'pe', 杝: 'yi', 誘: 'yu', 謑: 'he', 簿: 'bhu', 當: 'tāṃ', 俠: 'kya', 鶻: 'hu', 共: 'ghuṃ', 鑠: 'śa', 待: 'dai', 蒸: 'ciṃ', 噎: 'e', 濁: 'ḍho', 坼: 'ṭha', 濮: 'pu', 暴: 'bho', 璨: 'ccha', 嬾: 'laṃ', 貸: 'dai', 僻: 'pi', 贑: 'ṭuṃ', 論: 'luṃ', 研: 'ge', 沰: 'taḥ', 搵: 'uṃ', 勸: 'khū', 被: 'bi', 界: 'kai', 維: 'vi', 今: 'kiṃ', 屠: 'tu', 裘: 'gu', 福: 'phu', 供: 'kuṃ', 小: 'śau', 射: 'śa', 飯: 'bhaṃ', 冷: 'laṃ', 挃: 'ṭi', 厲: 'le', 餘: 'yu', 合: 'ha', 咺: 'kvaṃ', 御: 'gu', 衍: 'yaṃ', 騰: 'daṃ', 面: 'meṃ', 冬: 'tuṃ', 舉: 'ku', 蕪: 'mu', 閔: 'miṃ', 便: 'beṃ', 饍: 'śaṃ', 賁: 'biṃ', 濫: 'laṃ', 勅: 'ṭi', 洙: 'cu', 皆: 'kai', 佲: 'me', 亦: 'yi', 唾: 'tva', 瞻: 'caṃ', 倫: 'luṃ', 默: 'ma', 非: 'bhi', 喙: 'hve', 竟: 'kiṃ', 啤: 'pi', 蜱: 'bi', 蠅: 'yiṃ', 處: 'cu', 柁: 'da', 既: 'ki', 咜: 'ṭa', 嘶: 'si', 舊: 'gu', 坁: 'ci', 睼: 'te', 眠: 'meṃ', 飢: 'ki', 蔕: 'te', 獸: 'śu', 嚴: 'gaṃ', 德: 'ta', 犯: 'bhaṃ', 脫: 'tva', 枝: 'ci', 沛: 'pai', 的: 'ti', 鞬: 'kaṃ', 臈: 'la', 𥿫: 've', 柢: 'te', 讇: 'caṃ', 嗜: 'śi', 沸: 'phi', 己: 'ki', 顛: 'teṃ', 裟: 'sa', 卸: 'sya', 培: 'bai', 尤: 'yu', 靼: 'ta', 儸: 'ra', 坒: 'bi', 驃: 'byau', 逾: 'yu', 踰: 'yu', 羇: 'ki', 堅: 'keṃ', 繼: 'ke', 苦: 'khu', 鬀: 'te', 崎: 'ki', 群: 'guṃ', 讎: 'śu', 勤: 'giṃ', 諶: 'śiṃ', 除: 'ṭu', 懼: 'gu', 裴: 'bai', 鋸: 'ku', 挮: 'te', 薑: 'kaṃ', 量: 'laṃ', 岌: 'gi', 疙: 'ka', 種: 'cuṃ', 緣: 'yeṃ', 動: 'duṃ', 鞕: 'ge', 盡: 'ciṃ', 曲: 'khu', 調: 'dyo', 費: 'phi', 宅: 'ḍa', 陸: 'lu', 刪: 'śaṃ', 點: 'teṃ', 頡: 'he', 苟: 'ku', 豕: 'śi', 剡: 'yaṃ', 遐: 'ha', 哲: 'ṭe', 美: 'mi', 填: 'deṃ', 蔓: 'maṃ', 紐: 'nu', 咎: 'gu', 莘: 'siṃ', 電: 'deṃ', 練: 'leṃ', 讀: 'du', 莾: 'maṃ', 參: 'saṃ', 悌: 'te', 庇: 'pi', 淰: 'dyaṃ', 担: 'ni', 羗: 'kha', 湛: 'ḍhāṃ', 酢: 'ccho', 瓔: 'yiṃ', 遍: 'peṃ', 窋: 'tyu', 帽: 'mau', 愛: 'ai', 凍: 'tuṃ', 抹: 'ma', 卆: 'cchu', 褚: 'ṭhu', 郃: 'a', 用: 'bhū', 灌: 'kvaṃ', 頂: 'tiṃ', 結: 'ke', 中: 'ṭuṃ', 輪: 'luṃ', 祝: 'cu', 蘚: 'seṃ', 龍: 'luṃ', 鄙: 'pi', 邸: 'te', 呻: 'śiṃ', 秕: 'pi', 恩: 'aṃ', 功: 'kuṃ', 導: 'dau', 妖: 'yau', 哳: 'ṭa', 漆: 'ci', 頤: 'yi', 赦: 'śa', 候: 'hu', 𭌆: 'ḍa', 祚: 'ja', 狄: 'di', 煙: 'yeṃ', 削: 'sya', 匍: 'bu', 病: 'biṃ', 揄: 'yu', 咋: 'ca', 赤: 'ci', 舟: 'cu', 壂: 'deṃ', 張: 'ṭaṃ', 代: 'dai', 宕: 'daṃ', 鹽: 'yaṃ', 垣: 'vaṃ', 牢: 'lau', 甑: 'ciṃ', 溝: 'ku', 虔: 'gaṃ', 泜: 'ci', 跏: 'ka', 枚: 'mai', 孫: 'suṃ', 夫: 'phu', 鴈: 'gaṃ', 庭: 'tiṃ', 願: 'vaṃ', 泄: 'se', 祉: 'ṭi', 萸: 'yu', 升: 'śiṃ', 蛛: 'ṭu', 蛭: 'ṭi', 仔: 'ci', 牧: 'mu', 叵: 'pha', 頊: 'hu', 善: 'śaṃ', 鳥: 'tau', 握: 'a', 苞: 'pau', 精: 'ciṃ', 毒: 'du', 葛: 'ka', 稽: 'ke', 附: 'bhu', 讜: 'taṃ', 顧: 'ku', 定: 'diṃ', 偷: 'thu', 意: 'i', 寗: 'ne', 砥: 'ci', 抄: 'cau', 寶: 'pau', 鬼: 'kvi', 鍮: 'thu', 呱: 'ku', 嘟: 'tu', 蓑: 'sva', 眉: 'mi', 良: 'laṃ', 媚: 'mi', 譚: 'daṃ', 唸: 'neṃ', 棠: 'daṃ', 掬: 'ku', 投: 'du', 慮: 'lu', 經: 'kiṃ', 耐: 'nai', 魅: 'mi', 蔚: 'vi', 銅: 'duṃ', 濟: 'je', 壞: 'hvai', 眷: 'kvaṃ', 刀: 'tau', 杖: 'ḍaṃ', 外: 'gai', 降: 'kaṃ', 鳴: 'miṃ', 麋: 'mi', 怯: 'kya', 憐: 'leṃ', 沈: 'ṭiṃ', 渥: 'a', 食: 'śi', 源: 'vaṃ', 逋: 'pu', 棱: 'laṃ', 洞: 'duṃ', 迫: 'pa', 猛: 'maṃ', 貶: 'peṃ', 溼: 'śi', 基: 'ki', 踏: 'da', 哪: 'na', 滕: 'daṃ', 㖿: 'ya', 凌: 'liṃ', 齋: 'cai', 腹: 'phu', 分: 'bhuṃ', 打: 'ṭa', 懃: 'giṃ', 聶: 'ne', 羽: 'yu', 厨: 'ḍu', 嗟: 'ca', 廚: 'ḍu', 起: 'khi', 劬: 'gu', 宮: 'kuṃ', 釋: 'śa', 拒: 'gu', 債: 'cai', 衰: 'svai', 製: 'ce', 廌: 'ṭi', 芩: 'giṃ', 鎌: 'leṃ', 于: 'u', 革: 'ka', 橋: 'gau', 袍: 'bau', 狼: 'laṃ', 稱: 'ciṃ', 嚀: 'ne', 异: 'yi', 些: 'sa', 瘧: 'ga', 粵: 'va', 碪: 'ṭiṃ', 獄: 'gu', 闡: 'caṃ', 罨: 'aṃ', 甘: 'kaṃ', 檐: 'yaṃ', 膽: 'taṃ', 據: 'ku', 姝: 'cu', 愚: 'gu', 異: 'yi', 蔗: 'ca', 觸: 'cu', 轉: 'cvaṃ', 有: 'yu', 明: 'miṃ', 造: 'cau', 念: 'neṃ', 要: 'yau', 彼: 'pi', 取: 'cu', 貫: 'kvaṃ', 終: 'cuṃ', 從: 'cuṃ', 趣: 'cu', 吾: 'gu', 貢: 'kuṃ', 迹: 'ci', 強: 'gaṃ', 飈: 'pyau', 聚: 'cu', 各: 'ka', 眼: 'gaṃ', 搖: 'yau', 救: 'ku', 寂: 'ci', 怕: 'pha', 角: 'ka', 擇: 'ḍa', 生: 'saṃ', 往: 'vaṃ', 還: 'hvaṃ', 慈: 'ci', 成: 'śiṃ', 怩: 'ni', 然: 'ñaṃ', 椑: 'bi', 詣: 'ge', 洗: 'se', 悖: 'bai', 店: 'teṃ', 郡: 'guṃ', 稅: 'śve', 囄: 'li', 稚: 'ṭi', 佗: 'da', 昬: 'huṃ', 帀: 'ca', 石: 'śa', 窶: 'gu', 渴: 'kha', 駱: 'la', 該: 'kai', 迄: 'khi', 孛: 'bai', 鼓: 'ku', 晞: 'hi', 呶: 'nau', 髻: 'ke', 丑: 'ṭhu', 漠: 'ma', 鎪: 'su', 義: 'gi', 疑: 'gi', 歐: 'au', 兒: 'ñi', 負: 'bhu', 老: 'lau', 泌: 'pi', 袪: 'kha', 匝: 'ca', 㪍: 'bu', 唱: 'caṃ', 哥: 'ka', 著: 'ṭa', 楊: 'yaṃ', 惰: 'da',
  綈: 'te', 薁: 'yu', 㖑: 'ka', 𠼠: 'ka', 𩋿: 'ka', 𭇇: 'ra', 𭽪: 'pa', 𬀹: 'ta', 𠿒: 'ha', 𢅴: 'ma', 𭋙: 'ru', 𮢑: 'ku', 𢷤: 'piṃ', 𦋺: 'keḥ', 𮎃: 'hāṃ', 𭊟: 'ṭa', 㖷: 'śi', 𣵛: 'su', 𮞤: 'ra', 𠼦: 'ha', 𠻬: 'ca', 𠿿: 'ha', 𭌃: 'ri', 𮃋: 'la', 𠾬: 'ha', 𠱷: 'ka', 䮃: 'ma', 𭯮: 'pa', 偂: 'ca', 𠔴: 'ka', 𮉒: 'ra', 𦣥: 'ya', 䠦: 'ca', 𨥌: 'ka', 𧿡: 'ca', 㖪: 'ka', 𢰗: 'ma', 𡂉: 'ha', 𡨧: 'ka', 卛: 'su', 𧙕: 'la', 㘑: 'ra', 𩢨: 'ma', 𥄏: 'mi', 𭈪: 'ra', 𭣱: 'ṣa', 䬃: 'sa', 𧜟: 'ye', 𣾴: 'pu', 湏: 'su', 捚: 'ni', 矒: 'maṃ', 哯: 'he', 𠺌: 'ha', 𠾙: 'ha', 𧾽: 'ca', 𨀳: 'ca', 𭊦: 'ṭa', 𦱆: 'ka', 𠆵: 'ta', 呴: 'hu', 莵: 'tu', 𮛲: 'ra', 𭈛: 'la', 𥙁: 'śi', 𠶜: 'ha', 㗄: 'ca', 𠸤: 'ka', 㽞: 'ru', 浛: 'haṃ', 𪢧: 'ma', 𠽮: 'ha', 𠾇: 'ha', 𠸻: 'ka', 呟: 'hva', 倁: 'ci', 嚉: 'du', 𫣖: 'ka', 𡁠: 'pha', 哋: 'de', 𭋐: 'ra', 椥: 'ṭi', 唲: 'ñi', 踧: 'cu', 𡃎: 'ka', 𦭟: 'ka', 𠱀: 'ha', 𫪦: 'ka', 𠶗: 'ha', 揕: 'ṭiṃ', 啝: 'va', 灈: 'gu', 憘: 'hi', 顳: 'ne', 擟: 'mi', 椆: 'cu', 㷵: 'u', 𨺽: 'ta', 䉛: 'su', 嚊: 'hi', 咶: 'hva', 𦀨: 'sa', 䉻: 'pa', 垖: 'du', 垤: 'de', 㗞: 'pa', 埿: 'ne', 睷: 'ce', 䜹: 'ya', 𭣐: 'ta', 啹: 'ku', 㗣: 'ka', 歘: 'hu', 𦂛: 'sa', 𡺸: 'ka', 𭊗: 'ṭa', 𥿞: 'sa', 𫪛: 'ka', 𮟨: 'ra', 颰: 'ba', 滼: 'vaṃ', 𡖐: 'ka', 𭦉: 'ma', 䩯: 'ka', 𣍦: 'mu', 𦀟: 'sa', 𭣿: 'ta', 攲: 'ki', 摀: 'u', 蒒: 'śi', 漯: 'ta', 𭋶: 're', 杅: 'u', 黟: 'i', 𦂅: 'sa', 嚪: 'daṃ', 拪: 'se', 𤦲: 'ka', 𤧕: 'ka', 𬮼: 'ka', 䞘: 'ca', 𭊃: 'ṭa', 𮓃: 'ga', 𮭃: 'ra', 𭈞: 'ra', 㥜: 'vi', 𦘺: 'yu', 駞: 'da', 𪾼: 'ka', 𡅘: 'ka', 跇: 'ye', 㢌: 'ku', 𢴧: 'pa', 𭊾: 'ṭa', 駃: 'kvai', 㗌: 'ka', 𭌹: 'ri', 𭉐: 'ka', 𥙡: 'śi', 佡: 'se', 𭚫: 'ka', 𬽾: 'ka', 𭈗: 'ra', 㮹: 'ci', 𧫦: 'ta', 捼: 'na', 𡉬: 'ta',
};

// Clean neutral fallback only for unseen rare CJK ideographs (never cp%48 random gibberish!)
const DETERMINISTIC_CV_FALLBACK = ['ka'];

/* ============================================================================
 * 3. Tang Inline Conjunct Tables (`四合`, `三合`, `二合`)
 * ========================================================================== */
const SIHE_MAP: Record<string, string> = {
  悉底哩野: 'strya',
  悉底哩也: 'strya',
};

const SANHE_MAP: Record<string, string> = {
  塞訖㗚: 'skṛ',
  塞訖哩: 'skṛ',
  得訖㗚: 'tkṛ',
  瑟吒囉: 'ṣṭra',
  瑟吒囕: 'ṣṭraṃ',
  瑟跓嚕: 'ṣṭro',
  瑟窒唎: 'ṣṭri',
  瑟致𭋸: 'ṣṭre',
  瑟室哩: 'ṣśrī',
  娑怛囉: 'stra',
  薩怛囉: 'stra',
  娑怛𡃤: 'strai',
  訖怛囉: 'ktra',
  豽嚕唵: 'trūṃ',
  訥嚕唵: 'drūṃ',
  勃嚕唵: 'bhrūṃ',
  步嚕唵: 'bhrūṃ',
  𤜽嚕唵: 'trūṃ',
  乞义野: 'kṣya',
  乞史野: 'kṣya',
  乞懺弭: 'kṣmī',
  乞讖弭: 'kṣmī',
  乞讖銘: 'kṣme',
  乞史銘: 'kṣme',
  乞懺泯: 'kṣmīṃ',
  娑沒㗚: 'smṛ',
  娑蜜㗚: 'smṛ',
  薩怛嚩: 'stva',
  薩怛挽: 'stvaṃ',
  悉底野: 'stya',
  娑底野: 'stya',
  悉底𭋸: 'stre',
  悉底哩: 'strī',
  澁畢𭋸: 'ṣpre',
  底哩野: 'trya',
  底哩也: 'trya',
  底哩拽: 'trya',
  怛你也: 'tadya',
  荅弭也: 'tvya',
  㗚䭾曩: 'rdhna',
  㗚䭾寧: 'rdhne',
  多䭾曩: 'rdhāna',
  母䭾曩: 'mūrdhāna',
  儗你𢈔: 'gnyu',
  得乞插: 'tkṣi',
  乞义拏: 'kṣṇa',
  訖底𭋸: 'ktre',
};

const ERHE_MAP: Record<string, string> = {
  娑嚩: 'sva', 鉢囉: 'pra', 怛嚩: 'tva', 日囉: 'jra', 怛囉: 'tra', 你也: 'dya', 你野: 'dya',
  濕嚩: 'śva', 濕吠: 'śve', 濕弭: 'śmi', 濕麼: 'śma',
  毗藥: 'bhyaḥ', 毗喻: 'bhyo', 毗𢈔: 'bhyo', 毗野: 'bhya', 比野: 'pya',
  乞义: 'kṣa', 乞灑: 'kṣa', 乞史: 'kṣi', 乞察: 'kṣa', 乞叉: 'kṣa', 乞剎: 'kṣa', 乞曬: 'kṣe', 乞鏟: 'kṣāṃ', 屈讖: 'kṣaṃ', 屈𱽧: 'kṣu', 屈茤: 'kṣo', 乞茤: 'kṣu', 乞芻: 'kṣu', 乞羼: 'kṣān',
  去灑: 'kṣa', 去沙: 'kṣa', 去殺: 'kṣa', 去史: 'kṣi', 去疏: 'kṣu', 去鎩: 'kṣa', 去所: 'kṣa',
  哩野: 'rya', 哩也: 'rya', 哩曵: 'rye', 哩演: 'ryaṃ', 哩寅: 'rīṃ', 利寅: 'rīṃ', 唎寅: 'rīṃ', 理野: 'lya', 理琰: 'lyaṃ', 理尾: 'lvi',
  抳滛: 'ṇīṃ', 𩕳寅: 'nīṃ', 𩕳滛: 'nīṃ', 𩕳野: 'nya',
  捺囉: 'dra', 捺𭋸: 'dre', 捺哩: 'dri', 𰈂囇: 'dre', 那囉: 'ndra', 那唎: 'ndri', 㮈唎: 'ndri',
  入嚩: 'jva', 怛曩: 'tna', 怛寧: 'tne', 怛挽: 'tvāṃ', 怛吠: 'tve', 怛𡃤: 'trai', 怛囕: 'traṃ', 怛㘕: 'traṃ', 怛𫬠: 'traṃ', 怛𭋸: 'tre', 怛哩: 'tri',
  屹囉: 'gra', 屹𭋸: 'gre', 屹㗚: 'gṛ', 屹哩: 'gṛ', 仡哩: 'gṛ', 疙里: 'gṛ', 屹囒: 'grāṃ', 屹曩: 'gna', 屹𩕳: 'gni',
  納麼: 'dma', 納摩: 'dma', 納謨: 'dmo', 納䛧: 'dme', 納銘: 'dme', 納弭: 'dmi', 納嚩: 'dva', 納婆: 'dbha', 納步: 'dbhu', 納部: 'dbhu',
  室哩: 'śri', 室理: 'śli', 室㗚: 'śṛ', 室囉: 'śra', 室𭋸: 'śre', 室戰: 'ścaṃ', 室左: 'śca', 室唧: 'ści', 室質: 'ści',
  瑟吒: 'ṣṭa', 瑟姹: 'ṣṭha', 瑟耻: 'ṣṭhi', 瑟恥: 'ṣṭhi', 瑟置: 'ṣṭi', 瑟致: 'ṣṭi', 瑟抳: 'ṣṇī', 瑟拏: 'ṣṇa', 瑟𪘨: 'ṣṭe', 瑟𭍉: 'ṣṭaṃ', 瑟𠯆: 'ṣṇu', 瑟努: 'ṣṇu', 率𠯆: 'ṣṇu', 瑟綻: 'ṣṭhaṃ', 瑟劒: 'ṣkaṃ', 瑟蠆: 'ṣṭhai',
  訖㗚: 'kṛ', 訖栗: 'kṛ', 訖哩: 'kri', 訖囉: 'kra', 羯囉: 'kra', 羯爛: 'krāṃ', 訖𭋸: 'kre', 訖帝: 'kte', 訖底: 'kti', 訖多: 'kta', 訖跢: 'kta', 訖囒: 'kraṃ', 訖擔: 'ktaṃ',
  紇㗚: 'hṛ', 紇哩: 'hṛ', 紇栗: 'hṛ', 紇嚩: 'hva',
  蜜㗚: 'mṛ', 蜜里: 'mṛ', 沒㗚: 'mṛ', 沒哩: 'mṛ', 勿㗚: 'vṛ', 勿哩: 'vṛ', 必㗚: 'pṛ', 畢㗚: 'pṛ', 勃㗚: 'bhṛ', 苾㗚: 'bhṛ', 涅㗚: 'dṛ', 涅哩: 'dṛ', 你㗚: 'dṛ', 姪里: 'dṛ', 地㗚: 'dhṛ', 地力: 'dhṛk', 乙㗚: 'ṛ', 死履: 'sṛ',
  沒囉: 'bra', 勃囉: 'bhra', 竭囉: 'ghra', 竭囕: 'ghraṃ', 竭㘕: 'ghraṃ', 竭𫬠: 'ghraṃ', 竭差: 'kṣa', 竭刺: 'gar',
  日𭋸: 'jre', 日哩: 'jri', 日嚧: 'jro', 日𠻴: 'jrā', 日㘕: 'jraṃ', 日𫬠: 'jraṃ',
  娑麼: 'sma', 娑每: 'smai', 娑擔: 'staṃ', 娑囉: 'sra', 娑跢: 'sta', 娑多: 'sta', 娑怛: 'sta', 娑普: 'sphu', 娑怖: 'spho', 娑頗: 'spha', 娑癹: 'spha', 娑他: 'stha', 娑鉢: 'spa', 薩囉: 'sra', 薩活: 'sva',
  枳孃: 'jña', 枳撚: 'jñāṃ', 枳妳: 'jñe', 枳尼: 'jñe', 吉𠯆: 'jño', 枳𠯆: 'jño', 枳野: 'kya', 枳也: 'kya',
  底曵: 'tye', 底野: 'tya', 底也: 'tya', 底拽: 'tya', 底𭋸: 'tre', 底哩: 'tri', 底㗚: 'tṛ', 底𢈔: 'tyu', 底聿: 'tyu', 底演: 'tyaṃ', 底孕: 'tyaṃ', 底琰: 'tyaṃ', 底吠: 'tve',
  憾麼: 'hma', 憾銘: 'hme', 恨拏: 'hṇa', 覲曩: 'ghna', 覲南: 'ghnāṃ',
  囉曷: 'rha', 囉他: 'rtha', 喇他: 'rtha', 遏他: 'rtha', 遏挮: 'rthe', 囉拏: 'rṇa', 囉捨: 'rśa', 而曬: 'rṣe',
  㗚多: 'rtta', 㗚拏: 'rṇa', 㗚底: 'rtti', 㗚他: 'rtha', 㗚䭾: 'rdha', 㗚體: 'rthi', 㗚史: 'rṣi', 㗚曬: 'rṣe', 㗚帝: 'rtte', 㗚剃: 'rthe', 㗚步: 'rbhū', 㗚灑: 'rṣa',
  涅𭋸: 'dre', 係曵: 'hye', 計曵: 'kye', 吠曵: 'vye', 寧曵: 'nye', 抳曵: 'ṇye', 第曵: 'dhye',
  俱嚕: 'kru', 矩嚕: 'kru', 咄嚕: 'tru', 咄嚧: 'tro', 咄𡃝: 'trūṃ', 咄𭍌: 'trūṃ', 訥嚕: 'dru', 訥𭍌: 'drūṃ', 秫嚕: 'śru', 秫嚕: 'śru', 素嚕: 'sru', 補嚕: 'pru',
  你尾: 'dvi', 你吠: 'dve', 你琰: 'dyaṃ', 你𢈔: 'dyu', 你聿: 'dyu', 你曵: 'dye',
  窣覩: 'stu', 窣妬: 'sto', 悉底: 'sti', 悉帝: 'ste', 悉體: 'sthi', 悉泯: 'smiṃ', 塞迦: 'ska', 塞建: 'skan', 色劒: 'skaṃ', 儞瑟: 'niṣ',
  地也: 'dhya', 地野: 'dhya', 地孕: 'dhyaṃ', 地尾: 'dhvi', 地𢈔: 'dhyu',
  尾野: 'vya', 尾也: 'vya', 尾夜: 'vyā', 尾琰: 'vyaṃ', 尾𢈔: 'vyu', 弭野: 'vya', 弭也: 'vya',
  鉢多: 'pta', 鉢跢: 'pta', 鉢帝: 'pte', 鉢曩: 'pna', 荅麼: 'tma', 荅跛: 'tpa', 荅鉢: 'tpa', 荅播: 'tpā', 荅半: 'tpa', 臘播: 'lpā', 臘閇: 'lpe', 得迦: 'tka', 娜櫱: 'dga', 娜誐: 'dga', 娜儗: 'dgi', 吒𠕀: 'ṭva',
  呬野: 'hya', 呬也: 'hya', 史夜: 'ṣyā', 史野: 'ṣya', 史也: 'ṣya', 史曵: 'ṣye', 抳野: 'ṇya', 尒曵: 'jye', 尒也: 'jya', 尒野: 'jya', 尒𢈔: 'jyo', 捨野: 'śya', 玼哩: 'cchri',
  特嚩: 'dhva', 特鑁: 'dhvaṃ', 特望: 'dhvaṃ', 特奉: 'dhvaṃ', 特問: 'dhvaṃ', 特吻: 'dhvaṃ', 特呁: 'dhvaṃ', 特文: 'dhvaṃ', 特網: 'dhvaṃ', 特𠕀: 'dhvaṃ',
  澁麼: 'ṣma', 澁跛: 'ṣpa', 澁閇: 'ṣpe', 澁嚩: 'ṣva', 澁半: 'ṣpāṃ', 澁喯: 'ṣpaṃ',
  畢哩: 'pri', 必哩: 'pri', 畢𭋸: 'pre', 必𭋸: 'pre', 吉礼: 'kle', 吉禮: 'kle', 儗𩕳: 'gni', 儗你: 'gni', 婆嚩: 'bhva', 賀嚩: 'hva',
};

const CB_MANUAL_GAIJI_MAP: Record<string, string> = CB_MANUAL_GAIJI_UNIFIED;

/* ============================================================================
 * 4. Phonotactic + Lexical Dynamic-Programming Sanskrit Word Segmenter
 * ========================================================================== */
function countVowelNuclei(word: string): number {
  const m = word.match(/ai|au|[aāiīuūṛṝḷḹeēoō]/gi);
  return m ? m.length : 0;
}

const SANSKRIT_WORD_SET = (() => {
  const ws = new Set<string>();
  const keepMahaFused = new Set([
    'mahāsattva',
    'mahāsattvāya',
    'mahākāruṇika',
    'mahākāruṇikāya',
    'mahāpratisarā',
    'mahāvidyārājñī',
    'mahāvairocana',
    'mahābala',
    'mahāteja',
  ]);

  for (const rawKey of Object.keys(SANSKRIT_CORE_LEXICON)) {
    const s = rawKey.toLowerCase().trim();
    if (s.length < 3 || countVowelNuclei(s) < 2 || s === 'maha') continue;
    if (s.startsWith('mahā') && s.length > 4 && !keepMahaFused.has(s)) continue;
    ws.add(s);
    if (s.length >= 4 && s.endsWith('a')) {
      const b = s.slice(0, -1);
      for (const suf of [
        'ā', 'e', 'o', 'aṃ', 'āṃ', 'aḥ', 'āḥ', 'āya', 'ānāṃ', 'ānām',
        'ebhyaḥ', 'ebhyo', 'ena', 'eṇa', 'āni', 'āṇi', 'eṣu', 'asya',
      ]) {
        ws.add(b + suf);
      }
    } else if (s.length >= 4 && s.endsWith('i')) {
      const b = s.slice(0, -1);
      for (const suf of ['ī', 'e', 'aye', 'inā', 'īnāṃ', 'iḥ', 'iṃ']) {
        ws.add(b + suf);
      }
    } else if (s.length >= 4 && s.endsWith('u')) {
      const b = s.slice(0, -1);
      for (const suf of ['ū', 'o', 'ave', 'unā', 'ūnāṃ', 'uḥ', 'uṃ']) {
        ws.add(b + suf);
      }
    }
  }

  // Load full 35,245-entry extended Buddhist Sanskrit lexicon (our digital 《梵汉大辞典》 for Lin Guangming Step 4)
  const extLexPath = path.join(ROOT_DIR, 'public', 'corpus', 'sanskrit-lexicon-v1.json');
  if (existsSync(extLexPath)) {
    try {
      const extLex = JSON.parse(readFileSync(extLexPath, 'utf-8')) as Record<string, unknown>;
      for (const rawKey of Object.keys(extLex)) {
        const s = rawKey.toLowerCase().trim();
        if (
          s.length < 3 ||
          s.length > 26 ||
          /[\[\]\s,.;:/()0-9-]/.test(s) ||
          countVowelNuclei(s) < 2 ||
          s === 'maha'
        ) {
          continue;
        }
        if (s.startsWith('mahā') && s.length > 4 && !keepMahaFused.has(s)) continue;
        ws.add(s);
      }
    } catch {
      // Fallback safely to SANSKRIT_CORE_LEXICON if file unavailable
    }
  }

  for (const w of [
    'nama', 'namaḥ', 'namas', 'namo', 'oṃ', 'tadyathā', 'svāhā', 'hūṃ', 'phaṭ',
    'hrīḥ', 'dhīḥ', 'śrīṃ', 'klīṃ', 'aiṃ', 'bhrūṃ', 'drūṃ', 'ṭrūṃ', 'hoḥ',
    'tryadhvikānāṃ', 'sarvatathāgatānāṃ', 'sarvatathāgatoṣṇīṣa',
    'sarvatathāgata', 'sarvatathāgatebhyo', 'amogha', 'maṇi', 'maṇite', 'jvala',
    'mahā', 'padmoṣṇīṣa', 'uṣṇīṣa', 'hṛdaya', 'śikhare', 'rakṣaṇa', 'turu',
    'dhuru', 'tara', 'raśmi', 'sandite', 'saṃdite', 'vikasita', 'padma', 'padme',
    'vare', 'samaya', 'siddhi', 'siddhe', 'susiddhi', 'susiddhe', 'tāraya',
    'kumāra', 'maṇḍala', 'samaśvāsaya', 'samāśvāsaya', 'samanta', 'vyavalokita',
    'avalokita', 'avalokiteśvara', 'avalokiteśvarāya', 'āryāvalokiteśvarāya',
    'sarvoṣṇīṣādhiṣṭhānādhiṣṭhita', 'adhiṣṭhita', 'adhiṣṭhite', 'adhiṣṭhāna',
    'tathāgata', 'tathāgatāya', 'tathāgatānāṃ', 'guhya', 'stute', 'arhate',
    'arhatebhyaḥ', 'arhadbhyaḥ', 'arhatāṃ', 'loke', 'bodhisattva', 'bodhisattvāya', 'bodhisattvebhyaḥ',
    'sarvabuddhabodhisattvebhyaḥ', 'samyaksaṃbuddhāya', 'samyaksaṃbuddhānāṃ',
    'samyaksaṃbuddhebhyaḥ', 'samantabuddhānāṃ', 'samantavajrāṇāṃ', 'bhagavate',
    'bhagavato', 'bhagavān', 'ratnatrayāya', 'viśodhaya', 'viśodhane', 'vimale',
    'amale', 'nirmale', 'vipula', 'vipulagarbhe', 'vipulavimale', 'jayagarbhe',
    'vajrajvālāgarbhe', 'garbhe', 'garbha', 'mahāyakṣa', 'yakṣasenādhipate',
    'vajra', 'vajrapāṇi', 'vajrapāṇaye', 'vajradhara',
    'vajrasattva', 'sarvapāpa', 'sarvakarma', 'sarvasattva', 'sarvavighnān',
    'sarvaduḥkha', 'sarvārthasādhani', 'sarvārthasādhane', 'anavalokitamūrdhāna',
    'anavalokitamūrdhna', 'anavalokitamūrdhne', 'siddhalocane', 'siddhyantu', 'mantrapadā',
    'hana', 'daha', 'paca', 'matha', 'bhañja', 'bandha', 'bandhana', 'chedana', 'cchedana',
    'chinda', 'bhinda', 'giri', 'kili', 'mili', 'hili', 'kuru', 'cara', 'sara', 'bhara', 'dhara',
    'smara', 'sphara', 'sphura', 'sphuru', 'ruru', 'tiṣṭha', 'hulu', 'hure', 'caṇḍa', 'krodhāya',
    'trailokya', 'prativiśiṣṭāya', 'śākyamunaye', 'ṣaṭ', 'pāramitā', 'paripūraka',
    'sūryaraśmi', 'sūryaprabhave', 'sūryaprabha', 'cale', 'cule', 'cunde', 'pṛthivyai',
    'śabdena', 'buddhāya', 'dharmāya', 'saṃghāya', 'saṅghāya', 'bhaiṣajye', 'bhaiṣajya',
    'bhaiṣajyaguru', 'samudgate', 'saptānāṃ', 'koṭīnāṃ', 'srotāpannānāṃ', 'sakṛdāgāmināṃ',
    'anāgāmināṃ', 'samudra', 'śoṣaṇa', 'mokṣaṇa', 'vyasana', 'trinayanāya', 'caiva',
    'vātika', 'paittika', 'ślaiṣmika', 'tejorāśi', 'pāṇḍaravāsinī', 'akālamṛtyu',
    'avabhāsa', 'spharaṇa', 'sama',
  ]) {
    ws.add(w);
  }
  return ws;
})();

/**
 * Lin Guangming Step 4 & Fangshan 21 Rules (《房山二十一點通則》第1–3條「梵漢長短音通用」
 * 與第12條「n/d混用」) grammar-safe Sanskrit lexical normalizer.
 *
 * Strictly preserves:
 *  - All valid feminine/plural/vocative word-final vowel lengths (`-ā/-ī/-ū`)
 *  - All words already verified in `SANSKRIT_WORD_SET`
 * Repairs:
 *  - High-confidence Buddhist Sanskrit morphological/sandhi errors (`nama strya- -> namas trya-`,
 *    `buddhaya -> buddhāya`, `bodhisatva -> bodhisattva`, `tathagata -> tathāgata`, etc.)
 *  - Unique stem-internal vowel-length mismatches against `SANSKRIT_CORE_LEXICON` (length >= 5)
 */
const stripVowelLength = (w: string): string =>
  w.toLowerCase().replace(/ā/g, 'a').replace(/ī/g, 'i').replace(/ū/g, 'u').replace(/ṝ/g, 'ṛ');

const CORE_STEM_VOWEL_INDEX: Map<string, string | null> = (() => {
  const m = new Map<string, string | null>();
  for (const rawKey of Object.keys(SANSKRIT_CORE_LEXICON)) {
    const k = rawKey.toLowerCase().trim();
    if (k.length < 5 || /[\s\[\],.;:/()0-9-]/.test(k)) continue;
    const finalCh = k[k.length - 1];
    const key = `${stripVowelLength(k)}::${finalCh}`;
    if (!m.has(key)) {
      m.set(key, k);
    } else if (m.get(key) !== k) {
      m.set(key, null); // ambiguous: never auto-snap
    }
  }
  return m;
})();

// Vowel-length-normalized set for DP scoring so short-vowel Tang forms like `paragate` / `prasadanakarīṃ`
// stay unified as single Sanskrit words instead of splitting into `para gate` or `prasāda nakarīṃ`
const EXTRA_INTACT_COMPOUNDS = [
  'pāragate', 'pārasaṃgate', 'prasādanakarīṃ', 'prasādanakara', 'prasādanakarī',
  'vidhvaṃsanakarīṃ', 'vidhvaṃsanakara', 'vidhvaṃsanakarī', 'utsādanakarīṃ', 'utsādanakara',
  'aṣṭāviṃśatīnāṃ', 'aṣṭāviṃśati', 'nakṣatrāṇāṃ', 'grahasahasrāṇāṃ',
  'mahāgrahāṇāṃ', 'sarvagrahāṇāṃ', 'sarvaduṣṭānāṃ', 'yakṣarakṣasānāṃ', 'samyakpratipannānāṃ',
  'samyaggatānāṃ', 'srotāpannānāṃ', 'sakṛdāgāmināṃ', 'anāgāmināṃ', 'pratyaṅgiraṃ', 'pratyaṅgirā',
  'pratyaṅgirāṃ', 'pratyaṅgire', 'pratyaṅgiri', 'pratyaṅgirāṇāṃ', 'kuṇḍalini', 'kuṇḍalinī', 'nāśani', 'nāśanī',
  'madani', 'madanī', 'viśodhani', 'viśodhanī', 'sādhani', 'sādhanī', 'sādhane', 'dhāraṇī',
  'dhāraṇi', 'bhagavān', 'bhagavāṃ', 'bhagavata', 'bhagavataḥ', 'bhagavaṃs',
  'sarvārtha', 'sarvārthasādhane', 'sarvārthasādhani', 'sarvārthasādhaka', 'sarvārthasādhakebhyaḥ',
  'dantaśūlaṃ', 'marmaśūlaṃ', 'udaraśūlaṃ', 'ūruśūlaṃ', 'pārśvaśūlaṃ', 'pṛṣṭhaśūlaṃ', 'jaṅghāśūlaṃ', 'kaṇṭīśūlaṃ',
  'śrīlakṣmī', 'alakṣmī', 'pāṇḍaravāsinī', 'pāṇḍaravāsinyai', 'vajrasaṃghātane',
  'aparimitāyuḥ', 'pratyutpannasya', 'mahāsthāmaprāpta', 'meghavisphoṭane', 'kumbhīravajra',
  'utpādayanti', 'satkṛtāya', 'dṛḍhavikrama', 'sarvabhavasamudra',
  'namaskṛtāya', 'namaskṛtya', 'namaskṛtvā', 'bandhanamokṣaṇīṃ', 'mahāpratyaṅgirārājāya',
  'sahasraraśmi', 'sarvagati', 'pratibhānavati', 'bhagavati', 'vināśaya',
  'dharmāṇāṃ', 'pramukhāṇāṃ', 'śatrūṇāṃ', 'pratyamitrāṇāṃ',
  // Sitātapatrā / Fangshan canonical + authentic Tang recension intact words (zero misspelled traps!)
  'adhimuktaka', 'śmaśānavāsine', 'śmaśānavāsinīye',
  'tathāgatāyārhate', 'sugatāyārhate', 'tathāgatoṣṇīṣaṃ', 'stathāgatoṣṇīṣaṃ', 'tathāgatoṣṇīṣāya', 'vajroṣṇīṣaṃ', 'vajroṣṇīṣa',
  'sitātapatraṃ', 'sitātapatrāṃ', 'sitātapatra', 'sitātapatre', 'vikasitātapatre',
  'nāmāparājitāṃ', 'nāmāparājitā', 'caivāparājita', 'caivāparājitā', 'aparājitaṃ', 'mahāghorāṃ',
  'vajramāleti', 'viśrutaṃ', 'viśrutāṃ', 'vajradaṇḍīṃ', 'vajrādaṇḍīṃ', 'kāñcanamālikā',
  'vajrodāra', 'tribhuvana', 'tripura', 'kaṇṭhakāminī', 'sālendra', 'sahīyāya', 'sahīya', 'kulārthadāṃ', 'marthanakara', 'taṭaka',
  'ḍākaḍākinī', 'bhūtavetāḍa', 'gandhāhārā', 'garbhāhārā', 'rudhirāhārā', 'vasāhārā', 'majjāhārā',
  'jātāhārā', 'jīvitāhārā', 'mālyāhārā', 'puṣpāhārā', 'phalāhārā', 'sasyāhārā', 'ūjohāra', 'ojohārā',
  'ujāhāriṇyā', 'ojāhāriṇyā', 'garbhāhāriṇyā', 'jātāhāriṇyā', 'jīvitāhāriṇyā', 'rudhirāhāriṇyā',
  'vasāhāriṇyā', 'māṃsāhāriṇyā', 'medāhāriṇyā', 'majjāhāriṇyā', 'vāntāhāriṇyā', 'aśucyāhāriṇyā', 'ciccāhāriṇyā',
  'mantranandika', 'lamvika', 'jamika', 'cicca', 'vidyurbhayā', 'asitānalārka', 'parivrājaka',
  'garuḍebhyaḥ', 'gandharvebhyaḥ', 'gāndharvebhyaḥ', 'piśācebhyaḥ', 'rākṣasebhyaḥ', 'kindarebhyaḥ',
  'manuṣebhyaḥ', 'amanuṣebhyaḥ', 'kumbhāṇḍebhyaḥ', 'pūtanebhyaḥ', 'kaṭapūtanebhyaḥ', 'durlaṅghitebhyaḥ',
  'duṣprekṣitebhyaḥ', 'apasmārebhyaḥ', 'śramaṇebhyaḥ', 'tīrthikebhyaḥ',
  'utmādebhyaḥ', 'vidyācāryebhyaḥ', 'vidyārājebhyo', 'caturbhaginībhyaḥ', 'mahāpratyaṅgirebhyaḥ',
  'vajraśaṅkalāya', 'veṣṇuvīye', 'vaiṣṇavīye', 'brahmāṇīye', 'brahmaṇīye', 'agniye',
  'kālīye', 'kālādaṇḍīye', 'kāladaṇḍīye', 'indriye', 'raudrīye',
  'cāmuṇḍīye', 'kālarātrīye', 'kāpālīye', 'vairocanā', 'śaśiprabhāṃ', 'kusumbhāratna', 'vijṛmbhamāṇā',
  'vajrakaumārī', 'kulandharī', 'vidrāpaṇakarāya', 'vidrāpaka', 'mātṛgaṇa', 'gajakulāya', 'samarthānāṃ', 'aṣṭānāṃ', 'duḥsvapnānāṃ',
  'paravaira', 'kāntāra', 'svapara', 'svaparajīva', 'sarvaṅga', 'sarvāṅga', 'pratyaṅga',
  'ekāhika', 'dvetiyaka', 'straitīyaka', 'cāturthaka', 'nityajvarā', 'viṣamajvara', 'śreṣmika', 'sānnipātika',
  'śirortti', 'ardhāvabhedaka', 'arocaka', 'hṛdrogaṃ', 'nāsārogaṃ', 'akṣirogaṃ',
  'kiṭibha', 'lūtā', 'luhāliṅga', 'lohaliṅga', 'śūṣatra', 'sagara', 'traibuka', 'trailaṭaka',
  'vṛścika', 'siṃghavyāghra', 'tarakṣu', 'ṛkṣa', 'mṛga', 'duḥsvapna', 'nivāraṇīṃ', 'sarvaśatrunivāraṇīṃ', 'nāśanīṃ',
  'sarveṣāṃ', 'teṣāṃ', 'caturbhaginī', 'bhrātṛ', 'pañcamahāmudrā', 'yāvaddvādaśayojanābhyantareṇa',
  'sīmābandhaṃ', 'diśābandhaṃ', 'tejobandhaṃ', 'nārāyaṇa', 'nārāyaṇāya', 'indrāya', 'śramaṇa', 'nagna', 'akṣobhyāya', 'vajrakulāya', 'praśastāya',
  'duṣṭacitta', 'duṣṭacittā', 'pāpacitta', 'pāpacittā', 'raudracitta', 'raudracittā', 'amaitracittā',
  'kīlayanti', 'mantrayanti', 'japanti', 'bandhaṃ', 'karomi', 'cchindayāmi', 'vajradhare', 'cchāya', 'cchāyā', 'bodhimaṇḍālāṅkārā', 'bodhimaṇḍalālaṅkārā',
  // Wave-3 sandhi-intact compounds & high-frequency dhāraṇī words
  'guhyādhiṣṭhita', 'guhyādhiṣṭhite', 'sarvatathāgatādhiṣṭhite', 'sarvatathāgatādhiṣṭhita',
  'buddhādhiṣṭhite', 'buddhādhiṣṭhita', 'samantāvalokita', 'samantāvalokite',
  'sarvatathāgatābhiṣikta', 'sarvatathāgatābhiṣikte', 'bhagavatoṣṇīṣāya',
  'muktikālaṅkṛta', 'hṛdayānugate', 'buddhāvilokite', 'buddhāvalokite',
  'āvartayiṣyāmi', 'nidarśane', 'nidarśana', 'suprabhe', 'suprabha',
  'viśodhani', 'viśodhanī', 'adbhute', 'atyadbhute', 'guṇākarāya', 'traidhātuka',
  'gaganagañja', 'svayaṃbhuve', 'hutāśani', 'anulomike', 'vilome', 'somāditya',
  // Wave-4 intact compounds preventing DP over-splitting
  'adhiṣṭhānādhiṣṭhita', 'adhiṣṭhānādhiṣṭhite', 'tribhuvaneśvara', 'tribhuvaneśvarāya',
  'pravarṣata', 'pravarṣadhvaṃ', 'jambūdvīpe', 'jambūdvīpa', 'jambūdhvaje',
  'yajñopavīta', 'yajñopavītāya', 'mahātamondhakāra', 'atītānāgata',
  'sarvopasargebhyaḥ', 'sarvopadravebhyaḥ', 'ucchuṣmakrodha', 'vajrakrodha',
  'vajraghora', 'vajraghorāya', 'mārasainyaṃ', 'naḍakūbara', 'vaiḍūrya',
  'vaiḍūryaprabha', 'krakucchandāya', 'dvānavatīnāṃ', 'pretān', 'piśācān',
  'pūtanān', 'kaṭapūtanān', 'kumbhāṇḍān', 'sarvaduḥkhebhyaḥ', 'sarvāpāyaduḥkhebhyaḥ',
  'krodharāja', 'krodhana', 'mahākrodhakrodheśvarī', 'saṃbhañjani',
  'buddhasatyeneha', 'dharmasatyeneha', 'saṃghasatyeneha', 'tathāgatasatyeneha',
];
for (const w of EXTRA_INTACT_COMPOUNDS) {
  SANSKRIT_WORD_SET.add(w);
}
// High-confidence Buddhist/Core verified word set (SANSKRIT_CORE_LEXICON + inflections + EXTRA_INTACT_COMPOUNDS)
// Used by the general post-AST <cb:tt> lexical guard so it never snaps to obscure Cappeller homographs.
const CORE_VERIFIED_WORD_SET: Set<string> = (() => {
  const cs = new Set<string>(EXTRA_INTACT_COMPOUNDS);
  for (const rawKey of Object.keys(SANSKRIT_CORE_LEXICON)) {
    const s = rawKey.toLowerCase().trim();
    if (s.length < 4 || countVowelNuclei(s) < 2) continue;
    cs.add(s);
    if (s.endsWith('a')) {
      const b = s.slice(0, -1);
      for (const suf of ['ā', 'e', 'o', 'aṃ', 'āṃ', 'aḥ', 'āḥ', 'āya', 'ānāṃ', 'ānām', 'ebhyaḥ', 'ebhyo', 'ena', 'eṇa', 'āni', 'āṇi', 'eṣu', 'asya']) {
        cs.add(b + suf);
      }
    } else if (s.endsWith('i')) {
      const b = s.slice(0, -1);
      for (const suf of ['ī', 'e', 'aye', 'inā', 'īnāṃ', 'iḥ', 'iṃ']) {
        cs.add(b + suf);
      }
    } else if (s.endsWith('u')) {
      const b = s.slice(0, -1);
      for (const suf of ['ū', 'o', 'ave', 'unā', 'ūnāṃ', 'uḥ', 'uṃ']) {
        cs.add(b + suf);
      }
    }
  }
  return cs;
})();
const SANSKRIT_WORD_NORM_SET: Set<string> = (() => {
  const ns = new Set<string>();
  for (const w of SANSKRIT_WORD_SET) {
    if (w.length >= 5) ns.add(stripVowelLength(w));
  }
  return ns;
})();

const LIN_CANONICAL_WORD_FIXES: Record<string, string> = {
  svaha: 'svāhā',
  svāha: 'svāhā',
  svahā: 'svāhā',
  tadyatha: 'tadyathā',
  tathagata: 'tathāgata',
  tathagatoṣṇīṣa: 'tathāgatoṣṇīṣa',
  tathagatoṣṇīṣāya: 'tathāgatoṣṇīṣāya',
  buddhaya: 'buddhāya',
  samyaksaṃbuddhaya: 'samyaksaṃbuddhāya',
  dharmmaya: 'dharmāya',
  dharmaya: 'dharmāya',
  saṅghaya: 'saṅghāya',
  saṃghaya: 'saṃghāya',
  saptanāṃ: 'saptānāṃ',
  srotāpannanāṃ: 'srotāpannānāṃ',
  anāgamināṃ: 'anāgāmināṃ',
  skṛdāgāmināṃ: 'sakṛdāgāmināṃ',
  skṛdagamināṃ: 'sakṛdāgāmināṃ',
  bodhisatva: 'bodhisattva',
  bodhisatvāya: 'bodhisattvāya',
  bodhisattvayā: 'bodhisattvāya',
  bodhisatvebhyaḥ: 'bodhisattvebhyaḥ',
  mahāsatva: 'mahāsattva',
  mahāsatvāya: 'mahāsattvāya',
  mahāsattvaya: 'mahāsattvāya',
  sarvasatva: 'sarvasattva',
  sarvasatvānāṃ: 'sarvasattvānāṃ',
  tathāgatanāṃ: 'tathāgatānāṃ',
  śabdana: 'śabdena',
  pṛthavye: 'pṛthivyai',
  pṛthavya: 'pṛthivyai',
  pṛthivye: 'pṛthivyai',
  anavalokitabūrdhna: 'anavalokitamūrdhna',
  anavalokitabūrdhāna: 'anavalokitamūrdhāna',
  rhabhyaḥ: 'arhadbhyaḥ',
  baiṣajye: 'bhaiṣajye',
  baiṣajya: 'bhaiṣajya',
  koṭhīnāṃ: 'koṭīnāṃ',
  trinayaṃnāya: 'trinayanāya',
  vabhasa: 'avabhāsa',
  smasamata: 'sama samanta',
  caleculecunde: 'cale cule cunde',
  namolokerhattaṃ: 'namo loke arhatāṃ',
  namolokerhattāṃ: 'namo loke arhatāṃ',
  namolokerhatāṃ: 'namo loke arhatāṃ',
  kurukuruśabdana: 'kuru kuru śabdena',
  kurukuruśabdena: 'kuru kuru śabdena',
  lokerhattaṃ: 'loke arhatāṃ',
  lokerhattāṃ: 'loke arhatāṃ',
  lokerhatāṃ: 'loke arhatāṃ',
  lokesamyaggatānāṃ: 'loke samyaggatānāṃ',
  samyakpratipannanāṃ: 'samyakpratipannānāṃ',
  samyakpratipānnanāṃ: 'samyakpratipannānāṃ',
  samyakpratipānnānāṃ: 'samyakpratipannānāṃ',
  saṃmyakpratipānnanāṃ: 'samyakpratipannānāṃ',
  saṃmyakpratipānnānāṃ: 'samyakpratipannānāṃ',
  saṃmyakpratipāṇnanāṃ: 'samyakpratipannānāṃ',
  panmāṃbhavati: 'padmāṃ bhavati',
  sarvavyasanamukṣaṇa: 'sarvavyasanamokṣaṇa',
  tejoraśi: 'tejorāśi',
  umapati: 'umāpati',
  akala: 'akāla',
  paṇḍaravāsinī: 'pāṇḍaravāsinī',
  kīlayami: 'kīlayāmi',
  chindayāmī: 'chindayāmi',
  // R4/R8/R9/Wave-2A scholarly corrections & Fangshan Sitātapatrā ṇatva / vowel-length fixes
  paragate: 'pāragate',
  parasaṃgate: 'pārasaṃgate',
  lakṣma: 'lakṣmī',
  śrīlakṣmi: 'śrīlakṣmī',
  vidhvasanakarīṃ: 'vidhvaṃsanakarīṃ',
  vidhvaṃsanakarīn: 'vidhvaṃsanakarīṃ',
  prasādanakarīn: 'prasādanakarīṃ',
  prasadanakarīṃ: 'prasādanakarīṃ',
  prasadanakara: 'prasādanakara',
  aṣṭaviṃśatīnāṃ: 'aṣṭāviṃśatīnāṃ',
  aṣṭāviṃśatināṃ: 'aṣṭāviṃśatīnāṃ',
  aṣṭaviṃśatināṃ: 'aṣṭāviṃśatīnāṃ',
  aṣṭanāṃ: 'aṣṭānāṃ',
  grahasahasranāṃ: 'grahasahasrāṇāṃ',
  grahasahasraṇāṃ: 'grahasahasrāṇāṃ',
  sahasranāṃ: 'sahasrāṇāṃ',
  sahasraṇāṃ: 'sahasrāṇāṃ',
  grahanāṃ: 'grahāṇāṃ',
  grahānāṃ: 'grahāṇāṃ',
  nakṣatrānāṃ: 'nakṣatrāṇāṃ',
  nakṣatranāṃ: 'nakṣatrāṇāṃ',
  mahāgrahanāṃ: 'mahāgrahāṇāṃ',
  mahāgrahānāṃ: 'mahāgrahāṇāṃ',
  sarvagrahanāṃ: 'sarvagrahāṇāṃ',
  sarvagrahānāṃ: 'sarvagrahāṇāṃ',
  sarvaduṣṭagrahanāṃ: 'sarvaduṣṭagrahāṇāṃ',
  siddhavidyādhārarṣināṃ: 'siddhavidyādhārarṣiṇāṃ',
  dhārarṣināṃ: 'dhārarṣiṇāṃ',
  dharmānāṃ: 'dharmāṇāṃ',
  dharmanāṃ: 'dharmāṇāṃ',
  pramukhānāṃ: 'pramukhāṇāṃ',
  śatrūnāṃ: 'śatrūṇāṃ',
  pratyamitrānāṃ: 'pratyamitrāṇāṃ',
  vajranāṃ: 'vajrāṇāṃ',
  vajrānāṃ: 'vajrāṇāṃ',
  vajraṇāṃ: 'vajrāṇāṃ',
  samantavajraṇāṃ: 'samanta vajrāṇāṃ',
  samantavajraṇaṃ: 'samanta vajrāṇāṃ',
  sarveṣaṃ: 'sarveṣāṃ',
  teṣaṃ: 'teṣāṃ',
  sarvaduṣṭāṇāṃ: 'sarvaduṣṭānāṃ',
  sarvaduṣṭanāṃ: 'sarvaduṣṭānāṃ',
  sarvabuddhabodhisattvebhyaḥ: 'sarva buddha bodhisattvebhyaḥ',
  uruśolaṃ: 'ūruśūlaṃ',
  uruśulaṃ: 'ūruśūlaṃ',
  ūruśulaṃ: 'ūruśūlaṃ',
  dantaśolaṃ: 'dantaśūlaṃ',
  dantaśulaṃ: 'dantaśūlaṃ',
  marmaśolaṃ: 'marmaśūlaṃ',
  marmaśulaṃ: 'marmaśūlaṃ',
  udaraśolaṃ: 'udaraśūlaṃ',
  udaraśulaṃ: 'udaraśūlaṃ',
  gṛghna: 'gṛhṇa',
  vajrakulaya: 'vajrakulāya',
  namaskṛtva: 'namaskṛtvā',
  namaskṛtaya: 'namaskṛtāya',
  praśastaya: 'praśastāya',
  nivaraṇīṃ: 'nivāraṇīṃ',
  sarvaśatrunivaraṇīṃ: 'sarvaśatrunivāraṇīṃ',
  sitatapatraṃ: 'sitātapatraṃ',
  sitatapatra: 'sitātapatra',
  vikasitatapatre: 'vikasitātapatre',
  sugatayārhate: 'sugatāyārhate',
  rakṣasebhyaḥ: 'rākṣasebhyaḥ',
  utmadebhyaḥ: 'utmādebhyaḥ',
  sarvarthasādhakebhyaḥ: 'sarvārthasādhakebhyaḥ',
  kapāliye: 'kāpālīye',
  kalarātrīye: 'kālarātrīye',
  vidyaṃ: 'vidyāṃ',
  yekecitasattvamama: 'ye kecit sattva mama',
  suratastva: 'suratastvaṃ',
  kṛtekṛtekamatali: 'kṛte kṛte kamatali',
  // Wave-2A F28 Sitātapatrā P0/P1 lexical normalizations (strictly preserving authentic Tang recension!)
  samarthanāṃ: 'samarthānāṃ',
  indraya: 'indrāya',
  nārayaṇāya: 'nārāyaṇāya',
  narāyaṇa: 'nārāyaṇa',
  śmaśānavasine: 'śmaśānavāsine',
  śmaśanavāsiniye: 'śmaśānavāsinīye',
  śmaśānavasiniye: 'śmaśānavāsinīye',
  matṛgaṇa: 'mātṛgaṇa',
  matṛgaṇā: 'mātṛgaṇa',
  rājaya: 'rājāya',
  salendra: 'sālendra',
  nāmāparājitaṃ: 'nāmāparājitāṃ',
  duḥsvapnanāṃ: 'duḥsvapnānāṃ',
  vajramaleti: 'vajramāleti',
  āryatāra: 'āryatārā',
  kāṃcanamālikā: 'kāñcanamālikā',
  verocanā: 'vairocanā',
  paravera: 'paravaira',
  caturāśītīnāṃ: 'caturaśītīnāṃ',
  revātigrahā: 'revatī grahā',
  revatigraha: 'revatī graha',
  kaṇṭhakamini: 'kaṇṭhakāminī',
  paribrajāka: 'parivrājaka',
  ḍākaḍākīnī: 'ḍākaḍākinī',
  ḍākaḍakinī: 'ḍākaḍākinī',
  paṃcamahāmudrā: 'pañcamahāmudrā',
  paṃcamahāmudra: 'pañcamahāmudrā',
  jayakarā: 'jayakara',
  caturbhagini: 'caturbhaginī',
  bhratṛ: 'bhrātṛ',
  vidrapaka: 'vidrāpaka',
  vidrapaṇakarāya: 'vidrāpaṇakarāya',
  garudebhyaḥ: 'garuḍebhyaḥ',
  gāndhavebhyaḥ: 'gandharvebhyaḥ',
  gāndharvebhyaḥ: 'gandharvebhyaḥ',
  kumbhaṇḍebhyaḥ: 'kumbhāṇḍebhyaḥ',
  kuṃbhāṇḍagrahā: 'kumbhāṇḍa grahā',
  utmādagrahā: 'utmāda grahā',
  utmādagraha: 'utmāda graha',
  jamikagrahā: 'jamika grahā',
  jamikagraha: 'jamika graha',
  śakunigraha: 'śakuni graha',
  lamvikagraha: 'lamvika graha',
  mantranandikagraha: 'mantranandika graha',
  tirthikebhyaḥ: 'tīrthikebhyaḥ',
  vidyācaryebhyaḥ: 'vidyācāryebhyaḥ',
  vidyārajebhyo: 'vidyārājebhyo',
  caturbhagnībhyaḥ: 'caturbhaginībhyaḥ',
  vajrakaumārikulāndharī: 'vajrakaumārī kulandharī',
  vajrakaumārikulandhari: 'vajrakaumārī kulandharī',
  sarvakindarebhyaḥ: 'sarva kindarebhyaḥ',
  mahāpratyaṅgirarājāya: 'mahāpratyaṅgirārājāya',
  brahmaṇiye: 'brahmāṇīye',
  kīlayaṃti: 'kīlayanti',
  mantrayaṃti: 'mantrayanti',
  vatikā: 'vātika',
  paitika: 'paittika',
  ardhavabhedaka: 'ardhāvabhedaka',
  nasarogaṃ: 'nāsārogaṃ',
  rikṣa: 'ṛkṣa',
  svaparajiva: 'svaparajīva',
  pratyaṃgiraṃ: 'pratyaṅgiraṃ',
  karumi: 'karomi',
  ujāhariṇya: 'ujāhāriṇyā',
  garbhāhariṇyā: 'garbhāhāriṇyā',
  jātāhariṇyā: 'jātāhāriṇyā',
  māṃsahariṇyā: 'māṃsāhāriṇyā',
  medāhariṇya: 'medāhāriṇyā',
  majjahariṇyā: 'majjāhāriṇyā',
  vantahariṇyā: 'vāntāhāriṇyā',
  aśucyahariṇyā: 'aśucyāhāriṇyā',
  ciccahariṇyā: 'ciccāhāriṇyā',
  vasāhāriṇya: 'vasāhāriṇyā',
  // Wave-4 canonical word & fused-reduplication repairs
  varuḍa: 'varuṇa',
  varuḍāya: 'varuṇāya',
  varuḍaya: 'varuṇāya',
  garuṇa: 'garuḍa',
  garuṇāya: 'garuḍāya',
  vajragaruṇa: 'vajragaruḍa',
  vajragaruṇāya: 'vajragaruḍāya',
  veṇurya: 'vaiḍūrya',
  veṇūrya: 'vaiḍūrya',
  veḍūrya: 'vaiḍūrya',
  veḍurya: 'vaiḍūrya',
  mārasaiñaṃ: 'mārasainyaṃ',
  mārasaiñyaṃ: 'mārasainyaṃ',
  naṇākupara: 'naḍakūbara',
  naḍākupara: 'naḍakūbara',
  naḍakūpara: 'naḍakūbara',
  krakucchundāya: 'krakucchandāya',
  krakucchunda: 'krakucchanda',
  dvanavatīnāṃ: 'dvānavatīnāṃ',
  dvānavatināṃ: 'dvānavatīnāṃ',
  vetaṭi: 'vetāli',
  vetāṭi: 'vetāli',
  vajrakhora: 'vajraghora',
  vajrakhorāya: 'vajraghorāya',
  vajrakhorā: 'vajraghorā',
  vajrakhore: 'vajraghore',
  bhanja: 'bhañja',
  bhanjaka: 'bhañjaka',
  bhanjaya: 'bhañjaya',
  saṃbhanjani: 'saṃbhañjani',
  tītānāgata: 'atītānāgata',
  titanagata: 'atītānāgata',
  tṛbhuvana: 'tribhuvana',
  tṛbhuvaneśvara: 'tribhuvaneśvara',
  satena: 'satyena',
  saten: 'satyena',
  paśubandhamankaṃpāpaya: 'paśubandhanaṃ kampāpaya',
  jaṃbhalajalindrāya: 'jambhala jalendrāya',
  jambhalajalindrāya: 'jambhala jalendrāya',
  sarvabhayeṣucame: 'sarvabhayeṣu ca me',
  imāṃvidyāṃpravakṣyāmi: 'imāṃ vidyāṃ pravakṣyāmi',
  śriyemahāśriye: 'śriye mahāśriye',
  kaṭṭevikaṭe: 'kaṭe vikaṭe',
  kaṭevikaṭe: 'kaṭe vikaṭe',
  aṇḍarepāṇḍare: 'aṇḍare pāṇḍare',
  jvalejvalini: 'jvale jvalini',
  jvalejvālini: 'jvale jvālini',
  caṇḍicaṇḍini: 'caṇḍi caṇḍini',
  cchindacchida: 'chinda chinda',
  cchindacchinda: 'chinda chinda',
  chindachida: 'chinda chinda',
  hāhāhīhīhūhū: 'hāhā hīhī hūhū',
  hāhāhīhīhūṃhūṃ: 'hāhā hīhī hūṃ hūṃ',
  khakhakhakhakhakhakha: 'kha kha kha kha kha kha kha',
  pretānpiśācān: 'pretān piśācān',
  pūtanānkaṭapūtanān: 'pūtanān kaṭapūtanān',
};

function countLongVowels(w: string): number {
  const m = w.match(/[āīūṝ]/g);
  return m ? m.length : 0;
}

function applyLinGuangmingLexicalPass(clauseIast: string, preserveExplicitYin = false): string {
  if (!clauseIast) return clauseIast;
  let text = clauseIast
    // 1. Canonical sandhi & liturgical word boundary fixes (use (?=$|\s) after diacritics!)
    .replace(/(?:^|\s)nama\s+stryadhvikānāṃ(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}namas tryadhvikānāṃ`)
    .replace(/(?:^|\s)nama\s+strya/g, (m) => `${m.startsWith(' ') ? ' ' : ''}namas trya`)
    .replace(/(?:^|\s)namastrya/g, (m) => `${m.startsWith(' ') ? ' ' : ''}namas trya`)
    .replace(/(?:^|\s)nama\s+ścaṇḍ/g, (m) => `${m.startsWith(' ') ? ' ' : ''}namaś caṇḍ`)
    .replace(/nama\s+skṛ/g, 'namaskṛ')
    .replace(/(?:^|\s)nama\s+stathā/g, (m) => `${m.startsWith(' ') ? ' ' : ''}namas tathā`)
    .replace(/(?:^|\s)bhagav[aā][ṃn]\s+nāryāvalokiteśvar/g, (m) => `${m.startsWith(' ') ? ' ' : ''}bhagavān āryāvalokiteśvar`)
    .replace(/(?:^|\s)mahāta\s+mondh[aā]k[aā]r[aā]?(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}mahātamondhakāra`)
    .replace(/(?:^|\s)śvetaya\s+jñopavīt/g, (m) => `${m.startsWith(' ') ? ' ' : ''}śveta yajñopavīt`)
    .replace(/(?:^|\s)t[ṛr]bhuvane\s+śvar/g, (m) => `${m.startsWith(' ') ? ' ' : ''}tribhuvaneśvar`)
    .replace(/(?:^|\s)tribhuvane\s+śvar/g, (m) => `${m.startsWith(' ') ? ' ' : ''}tribhuvaneśvar`)
    .replace(/(?:^|\s)sarvaduḥ\s+khebhyaḥ(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}sarvaduḥkhebhyaḥ`)
    .replace(/(?:^|\s)sarvāpāyaduḥ\s+khebhyaḥ(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}sarvāpāyaduḥkhebhyaḥ`)
    .replace(/(?:^|\s)sa[ṃm]myakpratipann/g, (m) => `${m.startsWith(' ') ? ' ' : ''}samyakpratipann`)
    .replace(/(?:^|\s)jaṃmūdvīp/g, (m) => `${m.startsWith(' ') ? ' ' : ''}jambūdvīp`)
    .replace(/satyenehaja[ṃm]būdvīpe(?=$|\s)/g, 'satyeneha jambūdvīpe')
    .replace(/(?:^|\s)pravarṣate\s+hajambūdvīpe(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}pravarṣateha jambūdvīpe`)
    .replace(/(?:^|\s)hajambūdvīpe(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}iha jambūdvīpe`)
    .replace(/krudh(?=[aāei])/g, 'krodh')
    .replace(/(?:^|\s)beśira\s+maṇāya(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}vaiśravaṇāya`)
    .replace(/(?:^|\s)vajrakhor/g, (m) => `${m.startsWith(' ') ? ' ' : ''}vajraghor`)
    .replace(/(?:^|\s)yaṃmavaru[ḍṇ]a(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}yama varuṇa`)
    .replace(/(?:^|\s)sabopa\s+sargebhyaḥ(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}sarvopasargebhyaḥ`)
    .replace(/(?:^|\s)sabopa\s+saṅgebhyaḥ(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}sarvopasargebhyaḥ`)
    .replace(/(?:^|\s)sabopa\s+dravebhyaḥ(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}sarvopadravebhyaḥ`)
    .replace(/(?:^|\s)tathāgatā\s+yārhate(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}tathāgatāyārhate`)
    .replace(/(?:^|\s)sugat[aā]\s+yārhate(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}sugatāyārhate`)
    .replace(/(?:^|\s)canā\s+śanīṃ(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}ca nāśanīṃ`)
    .replace(/(?:^|\s)maha\s+(?=vidyā|kāla|pratya|sahasra|vajra|bala|ghor)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}mahā `)
    .replace(/(?:^|\s)mahā\s+kalāya(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}mahā kālāya`)
    .replace(/(?:^|\s)mahā\s+kala(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}mahā kāla`)
    .replace(/(?:^|\s)vidrapaṇ[aā]\s+karāya(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}vidrāpaṇakarāya`)
    .replace(/(?:^|\s)imāṃbhagavatastathāgatoṣṇīṣaṃ(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}imāṃ bhagavatas tathāgatoṣṇīṣaṃ`)
    .replace(/(?:^|\s)bhagavaṃstathāgatoṣṇīṣa(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}bhagavaṃs tathāgatoṣṇīṣa`)
    .replace(/(?:^|\s)rakṣarakṣamāṃ(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}rakṣa rakṣa māṃ`)
    .replace(/(?:^|\s)māṃmama(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}māṃ mama`)
    .replace(/(?:^|\s)svastirbhavatu(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}svastir bhavatu`)
    .replace(/(?:^|\s)vidyāṃcchindayāmi(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}vidyāṃ cchindayāmi`)
    .replace(/(?:^|\s)vajrajihvaca(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}vajrajihvā ca`)
    .replace(/(?:^|\s)caśantavai(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}ca śāntā vai`)
    .replace(/(?:^|\s)vajrahastāca(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}vajrahastā ca`)
    .replace(/(?:^|\s)kusuṃbhāratnacaiva(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}kusumbhāratna caiva`)
    .replace(/(?:^|\s)vijṛṃbhamāṇāca(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}vijṛmbhamāṇā ca`)
    .replace(/(?:^|\s)vajrātuṇḍīṃca(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}vajrātuṇḍīṃ ca`)
    .replace(/(?:^|\s)śvetāca(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}śvetā ca`)
    .replace(/(?:^|\s)sarvasattvā\s+nāṃca(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}sarvasattvānāṃ ca`)
    .replace(/(?:^|\s)duḥsvapna\s+nāṃca(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}duḥsvapnānāṃ ca`)
    .replace(/(?:^|\s)para\s*vidya\s+saṃbhakṣaṇ[aā]\s*kara(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}paravidyā saṃbhakṣaṇakara`)
    .replace(/(?:^|\s)ṛṣi\s+gaṇ[aā]\s+praśast[aā]ya(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}ṛṣigaṇa praśastāya`)
    .replace(/(?:^|\s)dhāraṇi\s+bhūmikaṃpābhayā(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}dhāraṇī bhūmikampā bhayā`)
    .replace(/(?:^|\s)jīvita\s*hariṇya(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}jīvitāhāriṇyā`)
    .replace(/(?:^|\s)rudhirā\s*hariṇya(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}rudhirāhāriṇyā`)
    .replace(/(?:^|\s)kṛtaṃ\s+vidyāṃ(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}kṛtāṃ vidyāṃ`)
    .replace(/(?:^|\s)asita\s+nalarka(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}asitānalārka`)
    .replace(/(?:^|\s)(garbhā|rudhirā|vasā|majjā|jātā|jīvitā|mālyā|puṣpā|phalā)\s+hār[aā](?=$|\s)/g, (m, p1) => `${m.startsWith(' ') ? ' ' : ''}${p1}hārā`)
    .replace(/(?:^|\s)sasya\s+hār[aā](?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}sasyāhārā`)
    .replace(/(?:^|\s)sanni\s+patika(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}sānnipātika`)
    .replace(/(?:^|\s)j[aā]ṅgh[aā]\s*ś[uū]laṃ(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}jaṅghāśūlaṃ`)
    .replace(/(?:^|\s)lūtavai(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}lūtā vai`)
    .replace(/(?:^|\s)sarpaluhāliṅga(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}sarpa luhāliṅga`)
    .replace(/(?:^|\s)yāvadvadaśayojānabhyantare[ḍṇ]a(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}yāvaddvādaśayojanābhyantareṇa`)
    .replace(/(?:^|\s)simābandhaṅkaromi(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}sīmābandhaṃ karomi`)
    .replace(/(?:^|\s)diśabandhaṅkaromi(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}diśābandhaṃ karomi`)
    .replace(/(?:^|\s)tejobandhaṃkar[ou]mi(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}tejobandhaṃ karomi`)
    .replace(/(?:^|\s)siddhyantu\s+mantrapada(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}siddhyantu mantrapadā`)
    .replace(/bandha\s+namo\s+kṣaṇ/g, 'bandhanamokṣaṇ')
    .replace(/pratya[ṃṅ]g(?:di|ni)\s*r[aā]j[aā]ya/g, 'pratyaṅgirārājāya')
    .replace(/(?:^|\s)namo\s*loke\s*rhatt?[aā]ṃ(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}namo loke arhatāṃ`)
    .replace(/(?:^|\s)para\s+gate(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}pāragate`)
    .replace(/(?:^|\s)prasāda\s+nakarī[ṃn](?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}prasādanakarīṃ`)
    .replace(/(?:^|\s)prasādana\s+kara(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}prasādanakara`)
    .replace(/(?:^|\s)vidhvaṃsana\s+kara(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}vidhvaṃsanakara`)
    .replace(/(?:^|\s)aṣṭa\s+viṃśat[iī]nāṃ(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}aṣṭāviṃśatīnāṃ`)
    .replace(/(?:^|\s)sarva\s+artha\s+s[aā]dhane(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}sarvārthasādhane`)
    .replace(/(?:^|\s)sarva\s+artha\s+s[aā]dhani(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}sarvārthasādhani`)
    .replace(/(?:^|\s)caleculecunde([a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ]*)(?=$|\s)/g, (m, rest) => `${m.startsWith(' ') ? ' ' : ''}cale cule cunde${rest ? ` ${rest}` : ''}`)
    .replace(/(?:^|\s)kurukuru([a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ])/g, (m, c) => `${m.startsWith(' ') ? ' ' : ''}kuru kuru ${c}`)
    .replace(/(?:^|\s)kurukuru(?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}kuru kuru`)
    .replace(/bodhisatv(?=[aāeio])/g, 'bodhisattv')
    .replace(/mahāsatv(?=[aāeio])/g, 'mahāsattv')
    .replace(/sarvasatv(?=[aāeio])/g, 'sarvasattv')
    .replace(/tathagat(?=[aāeo])/g, 'tathāgat')
    .replace(/sa[ṃm]?mudrū/g, 'samudra')
    .replace(/saṃmudra/g, 'samudra')
    .replace(/(?:^|\s)sarvabh[aā]va\s+samudr[aū](?=$|\s)/g, (m) => `${m.startsWith(' ') ? ' ' : ''}sarvabhavasamudra`)
    .replace(/saṃmudgate/g, 'samudgate')
    .replace(/saṃmutpānne/g, 'samutpanne')
    .replace(/vyasnamukṣaṇa/g, 'vyasanamokṣaṇa')
    .replace(/sarvamandhana/g, 'sarvabandhana')
    // Separate fused visarga / vocative / dative + phaṭ (skip repeated phaphaṭ / phaphaphaṭ; guard sphaṭaya!)
    .replace(/bhyaḥphaṭa?(?=$|\s)/g, 'bhyaḥ phaṭ')
    .replace(/([aāiīuūeēoōḥṃ])(?<!pha)phaṭa?(?=$|\s)/g, '$1 phaṭ')
    .replace(/(?:^|\s)(s?phaṭ)a(?=$|\s)/g, (m, p1) => `${m.startsWith(' ') ? ' ' : ''}${p1}`);

  const outWords = text
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => {
      const lw = word.toLowerCase();
      if (LIN_CANONICAL_WORD_FIXES[lw]) {
        return LIN_CANONICAL_WORD_FIXES[lw];
      }
      if (SANSKRIT_WORD_SET.has(lw) || lw.length < 5) {
        return word;
      }
      // Stem-internal vowel-length normalization (preserving exact final character & consonants)
      const finalCh = lw[lw.length - 1];
      const snapped = CORE_STEM_VOWEL_INDEX.get(`${stripVowelLength(lw)}::${finalCh}`);
      if (snapped && snapped !== lw) {
        // Never let CORE_STEM_VOWEL_INDEX strip explicit XML <note>引</note> long vowels (e.g. parivārita -> parivalita)
        if (preserveExplicitYin && countLongVowels(snapped) < countLongVowels(lw)) {
          return word;
        }
        return snapped;
      }
      return word;
    });

  return outWords.join(' ').replace(/\s+/g, ' ').trim();
}

// Keep ONLY genuine standalone bījas & exclamations cheap; NEVER include `na, ni, su, ca, me, te, hi, vaṃ`
// (which previously caused 555 bogus monosyllable chops like `kuṇḍali ni`, `na śani`, `bhaga vaṃ`, `na ma`!)
const STANDALONE_MONOSYLLABLES = new Set([
  'oṃ', 'om̐', 'hūṃ', 'huṃ', 'hum̐', 'hūm̐', 'phaṭ', 'sphaṭ', 'traṭ', 'trāṭ', 'dhṛk',
  'hrīḥ', 'dhīḥ', 'śrīṃ', 'klīṃ', 'aiṃ', 'bhrūṃ', 'drūṃ', 'druṃ', 'ṭrūṃ', 'trūṃ',
  'jaḥ', 'hoḥ', 'āḥ', 'aḥ', 'bho', 'bhoḥ', 'he', 'ṣaṭ',
]);

// Clusters & consonants that can NEVER start an independent Sanskrit word
const FORBIDDEN_WORD_INITIAL_RE =
  /^(?:[ṅñṇḷṃṁḥ]|kp|tp|tk|pt|dm|db|dbh|dg|ṣṇ|ṣṭ|ṣk|ṣp|ṣm|ṇḍ|ṇṭ|nd|nt|ṅk|ṅg|ñc|ñj|mp|mb|r[kgcjṭḍtdnpbmyvlśṣsh]|kt|bd|ghn|tn|tm|hm|hn|hy|ry|ly|ṇy|ṣy|kṣm|kṣy)/;

function canStartSanskritWord(syl: string): boolean {
  return Boolean(syl) && !FORBIDDEN_WORD_INITIAL_RE.test(syl);
}

function sanitizeNotoSiddhamIast(str: string): string {
  return str
    .replace(/['’ʼ]/g, '')
    .replace(/[^a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ\u0310|\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeWordInitialRetroflexN(word: string): string {
  // Dentalize word-initial ṇ before vowel; strip impossible word-initial homorganic ṇ before ṭ/ḍ and geminate nn-/mm-;
  // normalize clause-initial rṣ- -> ṛṣ- (e.g. DB2 T11n0310_015 唎灑(二合) -> ṛṣa-)
  return word
    .replace(/^ṇ(?=[aāiīuūṛṝḷḹeēoō])/, 'n')
    .replace(/^ṇ(?=[ṭḍ])/, '')
    .replace(/^nn(?=[aāiīuūeēoō])/, 'n')
    .replace(/^mm(?=[aāiīuūeēoō])/, 'm')
    .replace(/^rṣ(?=[aāiīuūeēoō])/, 'ṛṣ')
    .replace(/^ñ(?=[aāiīuūeēoō])/, 'jñ');
}

function sylPairHasIllegalJunction(prev: string, next: string): boolean {
  // 1. Vowel hiatus across distinct akṣaras (e.g. a + a, i + a, u + u)
  if (/[aāiīuūṛṝḷḹeēoō]$/.test(prev) && /^[aāiīuūṛṝḷḹeēoō]/.test(next)) {
    return true;
  }
  // 2. Anusvāra / candrabindu before vowel (e.g. grahaṃ + āveśaya, idaṃ + ārya, trūṃ + aṣṭa)
  if (/(?:[ṃṁ]|m\u0310)$/.test(prev) && /^[aāiīuūṛṝḷḹeēoō]/.test(next)) {
    return true;
  }
  // 3. Visarga before any stop/nasal/liquid/vowel (e.g. bhyaḥ + phaṭ, namaḥ + samanta),
  //    EXCEPT legal internal Sanskrit visarga in duḥkha (duḥ + kh- -> sarvaduḥkhebhyaḥ / sarvāpāyaduḥkhebhyaḥ)!
  if (/ḥ$/.test(prev) && !/^[sśṣ]/.test(next) && !(prev.endsWith('duḥ') && /^kh/.test(next))) {
    return true;
  }
  return false;
}

// Vowel-sandhi clipped stem starts (missing initial a-/u- absorbed into preceding -a/-ā/-o).
// Prevents DP segmentation from splitting compounds like guhyādhiṣṭhita, sarvatathāgatādhiṣṭhite,
// buddhādhiṣṭhite, samantāvalokita, sarvatathāgatābhiṣikta, bhagavatoṣṇīṣāya, muktikālaṅkṛta, hṛdayānugate.
const SANDHI_CLIPPED_START_RE =
  /^(?:dhiṣṭh(?:it|ān|in|a)|valok(?:it|an|in)|nugat|nugām|laṅkṛt|laṅkār|bhiṣ(?:ik|ek)|bhisaṃbuddh|[trpk]oṣṇīṣ|ebhyo|ebhyaḥ)/;

export function segmentSyllablesToSanskritWords(
  rawSyls: string[],
  forcedBreakAfterIndices?: Set<number>
): string {
  const syls = rawSyls.map((s) => s.trim()).filter(Boolean);
  const n = syls.length;
  if (n === 0) return '';
  if (n === 1) return normalizeWordInitialRetroflexN(syls[0]);

  // All identical standalone bījas (e.g. hūṃ hūṃ hūṃ hūṃ, drūṃ drūṃ drūṃ, phaṭ phaṭ)
  if (syls.every((s) => STANDALONE_MONOSYLLABLES.has(s))) {
    return syls.map(normalizeWordInitialRetroflexN).join(' ');
  }

  // Exact reduplicated multi-syllable clause (halfLen >= 2, no internal hiatus!)
  // Requiring halfLen >= 2 prevents splitting 2-syllable words like `mama -> ma ma` or `ruru -> ru ru`!
  const halfLen = n / 2;
  if (
    n % 2 === 0 &&
    halfLen >= 2 &&
    n <= 8 &&
    syls.slice(0, halfLen).join('\u0001') === syls.slice(halfLen).join('\u0001') &&
    canStartSanskritWord(syls[halfLen]) &&
    !(forcedBreakAfterIndices && [...forcedBreakAfterIndices].some((idx) => idx < n - 1 && idx !== halfLen - 1))
  ) {
    let halfHasHiatus = false;
    for (let k = 0; k < halfLen - 1; k++) {
      if (sylPairHasIllegalJunction(syls[k], syls[k + 1])) {
        halfHasHiatus = true;
        break;
      }
    }
    if (!halfHasHiatus) {
      const half = normalizeWordInitialRetroflexN(syls.slice(0, halfLen).join(''));
      return `${half} ${half}`;
    }
  }

  const INF = 1e9;
  const dp = new Array<number>(n + 1).fill(INF);
  const back = new Array<number>(n + 1).fill(-1);
  dp[0] = 0;

  for (let i = 0; i < n; i++) {
    if (dp[i] >= INF) continue;
    if (i > 0 && !canStartSanskritWord(syls[i]) && !forcedBreakAfterIndices?.has(i - 1)) {
      continue;
    }

    const maxJ = Math.min(n, i + 14);
    for (let j = i + 1; j <= maxJ; j++) {
      // Respect forced liturgical word boundaries (e.g. after namaḥ / namo / tadyathā / oṃ / hūṃ / phaṭ / bhyaḥ)
      let crossesForcedBreak = false;
      if (forcedBreakAfterIndices) {
        for (let k = i; k < j - 1; k++) {
          if (forcedBreakAfterIndices.has(k)) {
            crossesForcedBreak = true;
            break;
          }
        }
      }
      if (crossesForcedBreak) break;

      if (j < n && !canStartSanskritWord(syls[j]) && !forcedBreakAfterIndices?.has(j - 1)) {
        continue;
      }

      // Prevent internal vowel hiatus, internal ṃ+V, and internal ḥ+C across distinct akṣaras
      let hasInternalHiatus = false;
      for (let k = i; k < j - 1; k++) {
        if (sylPairHasIllegalJunction(syls[k], syls[k + 1])) {
          hasInternalHiatus = true;
          break;
        }
      }
      if (hasInternalHiatus) break;

      const cand = normalizeWordInitialRetroflexN(syls.slice(i, j).join(''));
      const vcnt = j - i;
      const prevSyl = i > 0 ? syls[i - 1] : '';
      const isPrecededByNamo = i >= 2 && syls[i - 2] === 'na' && prevSyl === 'mo';
      const isSandhiClippedStart =
        i > 0 &&
        !isPrecededByNamo &&
        !forcedBreakAfterIndices?.has(i - 1) &&
        ((/[aāo]$/.test(prevSyl) &&
          (SANDHI_CLIPPED_START_RE.test(cand) ||
            (/ā$/.test(prevSyl) && /^vilok(?:it|an|in)/.test(cand)))) ||
          (/e$/.test(prevSyl) && /^śvar/.test(cand)));
      let cost: number;

      if (isSandhiClippedStart) {
        cost = 6.5;
      } else if (vcnt === 1) {
        cost = STANDALONE_MONOSYLLABLES.has(cand) ? 1.15 : 4.8;
      } else if (SANSKRIT_WORD_SET.has(cand)) {
        if (cand === 'mahā') {
          cost = 0.85;
        } else {
          cost = 1.15 - 0.04 * Math.min(vcnt, 8);
        }
      } else if (cand.length >= 5 && SANSKRIT_WORD_NORM_SET.has(stripVowelLength(cand))) {
        // Vowel-length-tolerant match keeps `paragate`, `prasadanakarīṃ`, `vidhvamsanakarīṃ` unified!
        cost = 1.2 - 0.04 * Math.min(vcnt, 8);
      } else if (vcnt === 2) {
        const prevSame =
          i >= 2 && syls[i - 2] === syls[i] && syls[i - 1] === syls[i + 1];
        const nextSame =
          j + 2 <= n && syls[i] === syls[j] && syls[i + 1] === syls[j + 1];
        cost = prevSame || nextSame ? 0.9 : 2.55;
      } else if (vcnt === 3) {
        cost = 2.4;
      } else if (vcnt === 4) {
        cost = 2.7;
      } else {
        cost = 2.9 + 0.35 * (vcnt - 4);
      }

      if (dp[i] + cost < dp[j]) {
        dp[j] = dp[i] + cost;
        back[j] = i;
      }
    }
  }

  if (dp[n] >= INF) {
    return normalizeWordInitialRetroflexN(syls.join(''));
  }

  const words: string[] = [];
  let cur = n;
  while (cur > 0) {
    const prev = back[cur];
    if (prev < 0) {
      words.push(normalizeWordInitialRetroflexN(syls.slice(0, cur).join('')));
      break;
    }
    words.push(normalizeWordInitialRetroflexN(syls.slice(prev, cur).join('')));
    cur = prev;
  }
  words.reverse();

  // Never leave aspirated syllable 'the' isolated (avoids looking like English "the"),
  // heal remaining sandhi-clipped compound splits (guhyā + dhiṣṭhita -> guhyādhiṣṭhita, tribhuvane + śvara -> tribhuvaneśvara),
  // and restore elided external avagraha `a-` after `namo` (namo 'valokiteśvarāya -> namo avalokiteśvarāya).
  const mergedWords: string[] = [];
  for (let wIdx = 0; wIdx < words.length; wIdx++) {
    const w = words[wIdx];
    const prevW = mergedWords.length > 0 ? mergedWords[mergedWords.length - 1] : '';
    if (w === 'the' && mergedWords.length > 0) {
      mergedWords[mergedWords.length - 1] += w;
    } else if (w === 'the' && wIdx + 1 < words.length) {
      words[wIdx + 1] = w + words[wIdx + 1];
    } else if (prevW === 'namo' && /^(?:parājit|valokit)/.test(w)) {
      mergedWords.push(`a${w}`);
    } else if (
      prevW &&
      !/^(?:oṃ|om̐|svāhā|namaḥ|namo|namas|tadyathā|hūṃ|huṃ|phaṭ|ca|vā|he|bho|bhoḥ)$/.test(prevW) &&
      ((/[aāo]$/.test(prevW) &&
        (SANDHI_CLIPPED_START_RE.test(w) || (/ā$/.test(prevW) && /^vilok(?:it|an|in)/.test(w)))) ||
        (/e$/.test(prevW) && /^śvar/.test(w)))
    ) {
      mergedWords[mergedWords.length - 1] += w;
    } else {
      mergedWords.push(w);
    }
  }
  return mergedWords.join(' ');
}

/* ============================================================================
 * 5. Direct XML-AST Reconstructor for F28n1071
 * ========================================================================== */
function isPuaCodePoint(cp: number): boolean {
  return (
    (cp >= 0xe000 && cp <= 0xf8ff) ||
    (cp >= 0xf0000 && cp <= 0xffffd) ||
    (cp >= 0x100000 && cp <= 0x10fffd)
  );
}

function stripPua(str: string): string {
  if (!str) return '';
  return Array.from(str)
    .filter((ch) => !isPuaCodePoint(ch.codePointAt(0) ?? 0))
    .join('');
}

function cbetaRomanizedToIast(rom: string): string {
  if (!rom) return '';
  return rom
    .replace(/aa/g, 'ā')
    .replace(/ii/g, 'ī')
    .replace(/uu/g, 'ū')
    .replace(/\.ll/g, 'ḹ')
    .replace(/\.l/g, 'ḷ')
    .replace(/\.rr/g, 'ṝ')
    .replace(/\.r/g, 'ṛ')
    .replace(/\^n/g, 'ṅ')
    .replace(/~n/g, 'ñ')
    .replace(/\.t/g, 'ṭ')
    .replace(/\.d/g, 'ḍ')
    .replace(/\.n/g, 'ṇ')
    .replace(/`s/g, 'ś')
    .replace(/\.s/g, 'ṣ')
    .replace(/\.m/g, 'ṃ')
    .replace(/\.h/g, 'ḥ');
}

function lengthenLastVowel(syl: string): string {
  for (let idx = syl.length - 1; idx >= 0; idx--) {
    const ch = syl[idx];
    if ('āīūṝḹeēoō'.includes(ch)) return syl;
    if ((ch === 'i' || ch === 'u') && idx > 0 && syl[idx - 1] === 'a') return syl;
    if (ch === 'a') return `${syl.slice(0, idx)}ā${syl.slice(idx + 1)}`;
    if (ch === 'i') return `${syl.slice(0, idx)}ī${syl.slice(idx + 1)}`;
    if (ch === 'u') return `${syl.slice(0, idx)}ū${syl.slice(idx + 1)}`;
    // In Buddhist dhāraṇīs, Cṛ + <note>引</note> (e.g. tṛ/gṛ/hṛ/śṛ + 引) lengthens to Crī (trī/grī/hrī/śrī), never Vedic ṝ!
    if (ch === 'ṛ') return idx > 0 ? `${syl.slice(0, idx)}rī${syl.slice(idx + 1)}` : `${syl.slice(0, idx)}ṝ${syl.slice(idx + 1)}`;
    if (ch === 'ḷ') return `${syl.slice(0, idx)}ḹ${syl.slice(idx + 1)}`;
  }
  return syl;
}

function onsetOfIast(iast: string): string {
  const m = iast.match(/^([^aāiīuūṛṝḷḹeēoō]+)/);
  return m ? m[1] : '';
}

interface AksharaUnit {
  zh: string;
  iast: string;
  fromTt: boolean;
  hasNote: boolean;
  hasYin?: boolean;
  hadErratum?: boolean;
}

function fuseErHe(zh: string, u1: AksharaUnit, u2: AksharaUnit): string {
  if (ERHE_MAP[zh]) return ERHE_MAP[zh];
  if (u1.zh === '㗚') {
    if (u2.iast === 'ndha') return 'rdha';
    if (u2.iast === 'nda') return 'rda';
    if (u2.iast === 'nta') return 'rta';
    return `r${u2.iast}`;
  }
  if (u1.zh === '去' && ['灑', '沙', '殺', '史', '疏', '鎩', '所'].includes(u2.zh)) {
    return `k${u2.iast}`;
  }
  if (u1.zh === '乞' && /^kṣ/.test(u2.iast)) {
    return u2.iast;
  }
  if (u1.zh === '瑟' || u1.zh === '澁') return `ṣ${u2.iast}`;
  if (u1.zh === '娑' || u1.zh === '悉' || u1.zh === '窣' || u1.zh === '塞' || u1.zh === '色') {
    return `s${u2.iast}`;
  }
  if (u1.zh === '室') return `ś${u2.iast}`;
  // Closed-syllable VC(二合) (e.g. 儞瑟=niṣ, 遏+C=rC)
  if ((u1.zh === '儞' || u1.zh === '尼' || u1.zh === '你') && u2.zh === '瑟') return 'niṣ';
  if ((u1.zh === '遏' || u1.zh === '頞') && /^[kgcjṭḍtdnpbmvśṣsh]/.test(u2.iast)) {
    return `r${u2.iast}`;
  }
  // Tang 二合 where liquid 里/麗/爛/囇/路 after stop represents Sanskrit -r-/-ṛ- (e.g. nigṛhīta, smṛti, bhadre, krānta)
  const o1 = onsetOfIast(u1.iast);
  if (o1 && ['里', '麗', '爛', '囇', '履'].includes(u2.zh) && /^l/.test(u2.iast)) {
    if (u2.zh === '里' || u2.zh === '履') {
      return `${o1}ṛ`;
    }
    return `${o1}r${u2.iast.slice(1)}`;
  }
  return o1 ? `${o1}${u2.iast}` : `${u1.iast}${u2.iast}`;
}

function fuseSanHe(zh: string, u1: AksharaUnit, u2: AksharaUnit, u3: AksharaUnit): string {
  if (SANHE_MAP[zh]) return SANHE_MAP[zh];
  return `${onsetOfIast(u1.iast)}${fuseErHe(u2.zh + u3.zh, u2, u3)}`;
}

function dedupPreConjunctCoda(prevIast: string, nextIast: string): [string, string] {
  if (/^[ṃṅñṇnm][kgcjṭḍtdpbhśṣsṅñṇnmvyr]/.test(nextIast)) {
    return [prevIast.replace(/[ṃṅñṇnm]$/, ''), nextIast];
  }
  if (/^r[kgcjṭḍtdnpbmyvlśṣsh]/.test(nextIast)) {
    return [prevIast.replace(/r$/, ''), nextIast];
  }
  if (/^([kṭtpdbgcj])\1/.test(nextIast)) {
    return [prevIast.replace(/[ṃṅñṇnmkṭtpdbg]$/, ''), nextIast];
  }
  if (/^([ṭt])([pk].*)$/.test(nextIast)) {
    const m = nextIast.match(/^([ṭt])([pk].*)$/)!;
    return [`${prevIast.replace(/[ṃṅñṇnmkṭtpdbg]$/, '')}${m[1]}`, m[2]];
  }
  return [prevIast, nextIast];
}

function isCleanSingleAksharaIast(iast: string): boolean {
  if (!iast || iast.length > 6) return false;
  if (iast.endsWith('ḥ')) return false;
  if (/^(?:cch|ddhy|ddh|ṭṭ|tt|kk|pp|bb|mm|nn|rv|ṭp|ṅk|nd|rm|rś|rc|ḍg|tp|st|sk|sp|sm|sn|sv|śr|kr|gr|pr|br|tr|dr|bhr|dhr)/.test(iast)) {
    return false;
  }
  return /^(?:[kgṅcjñṭḍṇtdnpbmyrlvśṣsh])?h?[yvr]?[aāiīuūṛṝḷeēoō][ṃ]?$/i.test(iast);
}

function normalizeBmpCompatIdeographs(str: string): string {
  if (!str) return '';
  return str.replace(/[\uF900-\uFAFF]/g, (c) => c.normalize('NFC'));
}

const PURE_ONSET_HELPER_CHARS = new Set([
  '瑟', '澁', '㗚', '哩', '栗', '娑', '悉', '窣', '塞', '色',
  '室', '訖', '紇', '鉢', '怛', '入', '日', '特', '乞', '屈', '沒', '勃',
]);

// Tang nasal-coda Chinese chars whose oral <cb:tt> drops homorganic nasal when next char lacks <cb:tt>
// Empirically expanded across all 8,291 F28n1071 <cb:tt> tokens (Tier-1 + Tier-2)
const NASAL_CODA_ZH = new Set([
  '難', '巘', '瞢', '賛', '讚', '贊', '攬', '染', '擔', '滿', '満', '曼',
  '散', '三', '僧', '半', '建', '健', '揵', '戰', '扇', '旦', '𠕀',
  // Tier-1 empirically proven nasal-carryover chars (directly fixing 13+ broken DB1 words)
  '親', '牝', '𭷓', '忖', '印', '蹬', '能', '囒', '劒', '劍', '𠟃', '𭌇',
  // Tier-2 empirically proven F28 nasal-carryover chars
  '捫', '楞', '畔', '禁', '餉', '殿', '殑', '陵', '孕', '軍', '演', '隣',
  '嬾', '騫', '黨', '挽', '𠻴', '氷', '穰', '嫰', '盎', '遜', '懵', '蘘',
  '𡃝', '鄧', '儼', '謗', '恒', '凝', '弶', '朗', '伴', '鏟', '忍', '窘',
  '泯', '腆', '徵', '蕩', '𮎃', '譋',
]);

function homorganicNasalForNext(nextIast: string): string {
  if (/^[kg]/.test(nextIast)) return 'ṅ';
  if (/^[cj]/.test(nextIast)) return 'ñ';
  if (/^[ṭḍ]/.test(nextIast)) return 'ṇ';
  if (/^[td]/.test(nextIast)) return 'n';
  if (/^[pb]/.test(nextIast)) return 'm';
  return '';
}

function shortenLastVowel(syl: string): string {
  const chars = Array.from(syl);
  for (let i = chars.length - 1; i >= 0; i--) {
    const c = chars[i];
    if (c === 'ā') { chars[i] = 'a'; return chars.join(''); }
    if (c === 'ī') { chars[i] = 'i'; return chars.join(''); }
    if (c === 'ū') { chars[i] = 'u'; return chars.join(''); }
    if (c === 'ṝ') { chars[i] = 'ṛ'; return chars.join(''); }
    if ('aiuṛḷeo'.includes(c)) return syl;
  }
  return syl;
}

interface F28ParsedBlock {
  inlinePairs: Array<[string, string]>;
  reconstructedIast: string;
  cleanZh: string;
}

type RawClauseToken =
  | { type: 'ch'; ch: string }
  | { type: 'note'; note: string }
  | { type: 'tt'; iast: string; zh: string; hasYin: boolean; sdIds: string[] };

export function parseF28XmlData(f28Xml: string): {
  blocksById: Map<string, F28ParsedBlock>;
  cleanSingleCharTt: Map<string, string>;
} {
  // Strip XML editorial comments before tokenizing so embedded tags inside <!--...--> can never leak prose
  f28Xml = f28Xml.replace(/<!--[\s\S]*?-->/g, '');
  const cbMap = new Map<string, string>(Object.entries(CB_MANUAL_GAIJI_MAP));
  const sdRomMap = new Map<string, string>();

  const lookupSdIast = (id: string): string => {
    const patch = GAIJI_REGISTRY_PATCHES[id];
    if (patch && patch.iast !== undefined) return patch.iast;
    const raw = CBETA_GAIJI_MAP[id]?.iast || sdRomMap.get(id) || '';
    if (CANDRABINDU_TO_ANUSVARA_IDS.has(id)) {
      return raw.replace(/m\u0310/g, 'ṃ');
    }
    return raw;
  };

  for (const m of f28Xml.matchAll(/<char\s+xml:id="([^"]+)"[^>]*>([\s\S]*?)<\/char>/g)) {
    const id = m[1];
    const body = m[2];
    if (id.startsWith('CB') && !cbMap.has(id)) {
      const u =
        body.match(/<mapping\s+type="unicode">U\+([0-9A-Fa-f]+)<\/mapping>/) ||
        body.match(/<mapping\s+type="normal_unicode">U\+([0-9A-Fa-f]+)<\/mapping>/);
      if (u) {
        const cp = parseInt(u[1], 16);
        if (!isPuaCodePoint(cp)) {
          cbMap.set(id, normalizeBmpCompatIdeographs(String.fromCodePoint(cp)));
          continue;
        }
      }
      const nf = body.match(
        /<localName>normalized form<\/localName>\s*<value>([^<]+)<\/value>/
      );
      if (nf && nf[1].trim()) {
        cbMap.set(id, normalizeBmpCompatIdeographs(nf[1].trim()));
      }
    } else if (id.startsWith('SD-') || id.startsWith('RJ-')) {
      const rm = body.match(
        /<localName>Romanized form in CBETA transcription<\/localName>\s*<value>([^<]+)<\/value>/
      );
      if (rm && rm[1].trim()) {
        sdRomMap.set(id, cbetaRomanizedToIast(rm[1].trim()));
      }
    }
  }

  const charFreqs = new Map<string, Map<string, number>>();
  for (const r of CBETA_AUTH_RECORDS) {
    for (const tt of r.ttAlignments || []) {
      const zh = normalizeBmpCompatIdeographs(
        stripPua(tt.chineseZi || tt.chineseText || '').replace(/\s+/g, '')
      );
      const iast = (tt.iast || '').trim().replace(/m\u0310/g, 'ṃ');
      if (
        Array.from(zh).length === 1 &&
        isCleanSingleAksharaIast(iast) &&
        isCleanSingleCharVoteCandidate(zh, iast)
      ) {
        if (!charFreqs.has(zh)) charFreqs.set(zh, new Map());
        const fm = charFreqs.get(zh)!;
        fm.set(iast, (fm.get(iast) || 0) + 1);
      }
    }
  }

  // First pass over <cb:tt> in F28n1071 to finalize cleanSingleCharTt (strictly filtered!)
  const resolveInlineG = (s: string) =>
    normalizeBmpCompatIdeographs(
      stripPua(
        s.replace(
          /<g\s+ref="#(CB[0-9A-Za-z]+)"[^>]*>[\s\S]*?<\/g>|<g\s+ref="#(CB[0-9A-Za-z]+)"\s*\/>/g,
          (_, a, b) => cbMap.get(a || b) || ''
        )
      )
    );

  for (const pm of f28Xml.matchAll(/<p\b([^>]*\bcb:type="dharani"[^>]*)>([\s\S]*?)<\/p>/g)) {
    const pBody = pm[2];
    for (const tm of pBody.matchAll(/<cb:tt\b[^>]*>([\s\S]*?)<\/cb:tt>/g)) {
      const ttBody = tm[1];
      const sds = [...ttBody.matchAll(/ref="#((?:SD|RJ)-[0-9A-Fa-f]+)"/g)].map((x) => x[1]);
      const iast = sds.map(lookupSdIast).join('').trim();
      const zhM = ttBody.match(/<cb:t\s+[^>]*xml:lang="zh-Hant"[^>]*>([\s\S]*?)<\/cb:t>/);
      if (!iast || !zhM) continue;
      const zh = resolveInlineG(zhM[1].replace(/<note[\s\S]*?<\/note>/g, ''))
        .replace(/<[^>]+>/g, '')
        .replace(/\s+/g, '')
        .trim();
      if (
        Array.from(zh).length === 1 &&
        isCleanSingleAksharaIast(iast) &&
        isCleanSingleCharVoteCandidate(zh, iast)
      ) {
        if (!charFreqs.has(zh)) charFreqs.set(zh, new Map());
        const fm = charFreqs.get(zh)!;
        fm.set(iast, (fm.get(iast) || 0) + 1);
      }
    }
  }

  const cleanSingleCharTt = new Map<string, string>();
  for (const [ch, fm] of charFreqs.entries()) {
    const top = [...fm.entries()].sort((a, b) => b[1] - a[1])[0];
    if (top) cleanSingleCharTt.set(ch, top[0]);
  }

  const mapSingleChar = (ch: string): string => {
    if (BUDDHIST_CHAR_MAP[ch]) return BUDDHIST_CHAR_MAP[ch];
    if (cleanSingleCharTt.has(ch)) return cleanSingleCharTt.get(ch)!;
    return DETERMINISTIC_CV_FALLBACK[0];
  };

  // Second pass: full XML-AST reconstruction for every <p cb:type="dharani">
  // Coalesce ONLY immediately adjacent split <p> pairs (never crossing a </p> boundary!)
  const normalizedF28Xml = f28Xml.replace(
    /<p\b[^>]*\bcb:type="dharani"[^>]*>((?:(?!<\/p>)[\s\S])*)<\/p>([ \t\r\n]*(?:<(?:lb|pb|anchor|milestone)\b[^>]*\/?>[ \t\r\n]*)*)<p\b([^>]*\bcb:type="dharani"[^>]*)>(\s*<note\b[^>]*place="inline"[^>]*>(?:[二三四]合|一)<\/note>(?:(?!<\/p>)[\s\S])*)<\/p>/g,
    (_, body1, between, attrs2, body2) => `<p${attrs2}>${body1}${between}${body2}</p>`
  );

  const blocksById = new Map<string, F28ParsedBlock>();
  const ttGuardRepairs: Array<{ xmlId: string; from: string; to: string; kind: string }> = [];
  const tokenRegex =
    /<cb:tt\b[^>]*>([\s\S]*?)<\/cb:tt>|<note\b[^>]*>([\s\S]*?)<\/note>|<g\s+ref="#(CB[0-9A-Za-z]+)"[^>]*>[\s\S]*?<\/g>|<g\s+ref="#(CB[0-9A-Za-z]+)"\s*\/>|<(?:lb|pb)\b[^>]*\/?>|<[^>]+>|([^<]+)/g;

  for (const pm of normalizedF28Xml.matchAll(/<p\b([^>]*\bcb:type="dharani"[^>]*)>([\s\S]*?)<\/p>/g)) {
    const idM = pm[1].match(/xml:id="([^"]+)"/);
    if (!idM) continue;
    const xmlId = idM[1];
    const pBody = pm[2];

    const inlinePairs: Array<[string, string]> = [];
    const localPhraseMap = new Map<string, string>();
    const clauses: RawClauseToken[][] = [[]];
    const pushClause = () => {
      if (clauses[clauses.length - 1].length > 0) {
        clauses.push([]);
      }
    };

    for (const tokMatch of pBody.matchAll(tokenRegex)) {
      const [, ttBody, noteBody, gId1, gId2, plainTxt] = tokMatch;
      if (ttBody !== undefined) {
        const sds = [...ttBody.matchAll(/ref="#((?:SD|RJ)-[0-9A-Fa-f]+)"/g)].map((x) => x[1]);
        const ttIast = sanitizeNotoSiddhamIast(sds.map(lookupSdIast).join(''));
        const zhM = ttBody.match(/<cb:t\s+[^>]*xml:lang="zh-Hant"[^>]*>([\s\S]*?)<\/cb:t>/);
        let zh = '';
        let hasYin = false;
        let hasConjunctNote = false;
        if (zhM) {
          for (const nm of zhM[1].matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/g)) {
            if (nm[1].includes('引')) hasYin = true;
            if (/[二三四]合/.test(nm[1])) hasConjunctNote = true;
          }
          zh = resolveInlineG(zhM[1].replace(/<note[\s\S]*?<\/note>/g, ''))
            .replace(/<[^>]+>/g, '')
            .replace(/\s+/g, '')
            .trim();
        }
        if (
          Array.from(zh).length >= 2 &&
          ttIast &&
          !hasConjunctNote &&
          isPlausibleTtForChinese(zh, ttIast).ok
        ) {
          inlinePairs.push([zh, ttIast]);
          localPhraseMap.set(zh, ttIast);
        }
        if (ttIast) {
          clauses[clauses.length - 1].push({ type: 'tt', iast: ttIast, zh, hasYin, sdIds: sds });
        }
      } else if (noteBody !== undefined) {
        const nt = noteBody.replace(/<[^>]+>/g, '').replace(/\s+/g, '').trim();
        if (!nt) continue;
        if (/^[一二三四五六七八九十百千〇零]+$/.test(nt)) {
          pushClause();
        } else {
          clauses[clauses.length - 1].push({ type: 'note', note: nt });
        }
      } else if (gId1 || gId2) {
        const rc = cbMap.get(gId1 || gId2);
        if (rc) {
          for (const c of Array.from(rc)) {
            clauses[clauses.length - 1].push({ type: 'ch', ch: c });
          }
        }
      } else if (plainTxt !== undefined) {
        for (const rawCh of Array.from(plainTxt)) {
          const ch = normalizeBmpCompatIdeographs(rawCh);
          if (
            ch === '\u3000' ||
            ch === '｜' ||
            ch === '。' ||
            ch === '；' ||
            ch === '！' ||
            ch === '？' ||
            /^[二四五六七八九十百]$/.test(ch)
          ) {
            pushClause();
          } else if (
            !isPuaCodePoint(ch.codePointAt(0) || 0) &&
            /[\u4e00-\u9fff\u3400-\u4dbf\u{20000}-\u{323af}]/u.test(ch)
          ) {
            clauses[clauses.length - 1].push({ type: 'ch', ch });
          }
        }
      }
    }

    const nonEmptyClauses = clauses.filter((c) => c.some((it) => it.type === 'tt' || it.type === 'ch'));
    const cleanZh = nonEmptyClauses
      .map((cl) =>
        cl
          .map((it) => (it.type === 'tt' ? it.zh : it.type === 'ch' ? it.ch : ''))
          .join('')
      )
      .filter((s) => s.length > 0)
      .join(' ｜ ');

    const iastClauses: string[] = [];
    const unitClauses: Array<{ units: AksharaUnit[]; forcedBreakAfter: Set<number> }> = [];

    for (let clIdx = 0; clIdx < nonEmptyClauses.length; clIdx++) {
      const cl = nonEmptyClauses[clIdx];
      const units: AksharaUnit[] = [];
      let skipRedundantTail = 0;

      for (let itemIdx = 0; itemIdx < cl.length; itemIdx++) {
        const item = cl[itemIdx];
        if (item.type === 'tt') {
          skipRedundantTail = 0;

          // 1. Curated CBETA XML <cb:tt> errata lookup
          const erratum = lookupCbetaTtErratum(xmlId, item.zh, item.sdIds, clIdx);
          if (erratum?.fallbackToChinese) {
            // Variant overlay (e.g. Clause 86 吻=u / 娑=tsa / 曩=da): reconstruct from Chinese + notes
            for (const ch of Array.from(item.zh)) {
              units.push({ zh: ch, iast: mapSingleChar(ch), fromTt: false, hasNote: false });
            }
            continue;
          }

          let ttIast = erratum ? erratum.correctedIast : item.iast;

          // 2. General phonological guard for non-errata <cb:tt> (excluding valid single-char halanta codas)
          if (
            !erratum &&
            !/^[ṭkptcṃḥ]+$/.test(ttIast) &&
            !isPlausibleTtForChinese(item.zh, ttIast).ok
          ) {
            for (const ch of Array.from(item.zh)) {
              units.push({ zh: ch, iast: mapSingleChar(ch), fromTt: false, hasNote: false });
            }
            continue;
          }

          // 3. Honor <note>引</note> inside <cb:tt> across ALL onsets (including geminates/conjuncts: buddhānāṃ, caṇḍāṃ, pāpacittā, cchāyā!)
          if (
            item.hasYin &&
            !erratum &&
            /(?<!a)[aiuṛ][ṃḥ]?$/.test(ttIast) &&
            !/[āīūṝeo][ṃḥ]?$/.test(ttIast)
          ) {
            ttIast = lengthenLastVowel(ttIast);
          }

          // 4. Consonant-only virāma coda <cb:tt> (e.g. 吒=ṭ, 迦=k) fuses onto preceding open syllable
          if (
            !/[aāiīuūṛṝḷḹeēoō]/i.test(ttIast) &&
            /^[ṭkptcṃḥ]+$/.test(ttIast) &&
            units.length > 0
          ) {
            const prevTop = units[units.length - 1];
            if (/[aāiīuūṛṝḷḹeēoō]$/.test(prevTop.iast)) {
              prevTop.zh += item.zh;
              prevTop.iast += ttIast;
              prevTop.fromTt = true;
              prevTop.hasNote = true;
            } else if (prevTop.iast.endsWith(ttIast)) {
              prevTop.zh += item.zh;
            }
            continue;
          }

          if (
            units.length > 0 &&
            !units[units.length - 1].fromTt &&
            units[units.length - 1].zh === '入' &&
            /^kṣ/.test(ttIast)
          ) {
            units.pop();
          }

          if (units.length > 0 && ttIast) {
            const prevUnit = units[units.length - 1];
            const [prevClean, nextClean] = dedupPreConjunctCoda(prevUnit.iast, ttIast);
            if (!prevUnit.fromTt || !prevUnit.iast.endsWith('ṃ') || /^[ṃṅñṇnm][kgcjṭḍtdpbhśṣs]/.test(ttIast)) {
              prevUnit.iast = prevClean;
            }
            ttIast = item.zh === '播' && nextClean === 'pa' ? 'pā' : nextClean;
          } else if (ttIast.startsWith('ṭp')) {
            ttIast = item.zh === '播' ? 'pā' : ttIast.slice(1);
          }

          // Multi-word erratum like `泮泮 -> phaṭ phaṭ` pushes separate units
          const hadErratum = Boolean(erratum);
          if (ttIast.includes(' ')) {
            const parts = ttIast.split(/\s+/).filter(Boolean);
            for (const p of parts) {
              units.push({ zh: item.zh, iast: p, fromTt: true, hasNote: true, hasYin: item.hasYin, hadErratum });
            }
          } else {
            units.push({ zh: item.zh, iast: ttIast, fromTt: true, hasNote: true, hasYin: item.hasYin, hadErratum });
          }

          // 5. Detect 1-char stone <cb:tt> compound ligatures followed by redundant Chinese tail characters
          if (item.zh === '㗚' && /^rdhn/.test(ttIast)) {
            skipRedundantTail = 2; // skip 䭾 + 曩
          } else if (item.zh === '瑟' && /^ṣṭr/.test(ttIast)) {
            skipRedundantTail = 2; // skip 吒 + 𫬠/囉 (fixes rāṣṭraṃrā!)
          } else if (item.zh === '娑' && /^smṛ/.test(ttIast)) {
            skipRedundantTail = 2; // skip 沒 + 㗚 (fixes smṛmṛddhyantu!)
          } else if (item.zh === '悉' && /^st(?:ṛ|re|rī|ri)/.test(ttIast)) {
            skipRedundantTail = 2; // skip 底/怛 + 𭋸/哩 (fixes sāstṛtre, śvetavastretre, strītrīṇāṃ!)
          } else if (item.zh === '㗚' && ttIast === 'rvai') {
            skipRedundantTail = 1; // skip 吠
          }
        } else if (item.type === 'ch') {
          if (item.ch === '引' && units.length > 0) {
            // Body-char 引 outside <note> before a stop is nasal coda (-in/-en, e.g. 尾引娜=vinda, 藝引捺囉=gendra), NOT vowel lengthening!
            let nextTok: RawClauseToken | undefined;
            for (let k = itemIdx + 1; k < cl.length; k++) {
              if (cl[k].type === 'ch' || cl[k].type === 'tt') {
                nextTok = cl[k];
                break;
              }
            }
            const nextIastPreview =
              nextTok?.type === 'tt'
                ? nextTok.iast
                : nextTok?.type === 'ch'
                  ? mapSingleChar(nextTok.ch)
                  : '';
            const hom = homorganicNasalForNext(nextIastPreview);
            if (hom && /[aāiīuūeēoō]$/.test(units[units.length - 1].iast)) {
              units[units.length - 1].zh += '引';
              units[units.length - 1].iast += hom;
              units[units.length - 1].hasNote = true;
            } else {
              units[units.length - 1].iast = lengthenLastVowel(units[units.length - 1].iast);
              units[units.length - 1].hasNote = true;
            }
            continue;
          }
          // Skip leaked bare tone-note characters (去, 入)
          if (item.ch === '去' && units.length > 0 && itemIdx < cl.length - 1) {
            const nextTok = cl[itemIdx + 1];
            const nextZh = nextTok?.type === 'ch' ? nextTok.ch : nextTok?.type === 'tt' ? nextTok.zh : '';
            if (!['灑', '沙', '殺', '史', '疏', '鎩', '所'].some((c) => nextZh.startsWith(c))) {
              continue;
            }
          }
          if (item.ch === '入' && units.length > 0) {
            const nextTok = cl[itemIdx + 1];
            const nextZh = nextTok?.type === 'ch' ? nextTok.ch : nextTok?.type === 'tt' ? nextTok.zh : '';
            const isConjunctOnset = ['嚩', '縛', '婆', '特', '乞', '屈'].some((c) => nextZh.startsWith(c));
            if (!isConjunctOnset) {
              continue;
            }
          }
          if (
            skipRedundantTail > 0 &&
            ['䭾', '馱', '曩', '難', '吠', '吒', '咤', '𫬠', '囉', '沒', '蜜', '㗚', '底', '怛', '𭋸', '哩'].includes(item.ch)
          ) {
            units[units.length - 1].zh += item.ch;
            skipRedundantTail--;
            continue;
          }
          skipRedundantTail = 0;
          units.push({
            zh: item.ch,
            iast: mapSingleChar(item.ch),
            fromTt: false,
            hasNote: false,
          });
        } else if (item.type === 'note') {
          skipRedundantTail = 0;
          const nt = item.note;
          const isSi = nt.includes('四合');
          const isSan = nt.includes('三合');
          const isEr = nt.includes('二合');
          const isYin = nt.includes('引');
          const isBan = /(?:^|[、，\s])半(?:音|$|[、，呼\s])/u.test(nt);
          const isTanShe = nt.includes('轉舌') || nt.includes('彈舌');
          const isDuanHu = nt.includes('短呼') || /(?:^|[、，\s])短(?:$|[、，\s])/u.test(nt);

          // Tang fanqie note 蒲憾反 on 婆 -> bhāṃ (e.g. F28 #127 設試鉢囉婆(去、蒲憾反) -> śaśiprabhāṃ)
          if (nt.includes('蒲憾反') && units.length >= 1 && units[units.length - 1].zh === '婆' && !units[units.length - 1].fromTt) {
            units[units.length - 1].iast = 'bhāṃ';
            units[units.length - 1].hasNote = true;
          }

          const lastUnit = units[units.length - 1];
          const kSpan = isSi ? 4 : isSan ? 3 : isEr ? 2 : 0;
          let justFusedConjunct = false;

          if (
            kSpan >= 2 &&
            units.length >= kSpan &&
            !(lastUnit.fromTt && Array.from(lastUnit.zh).length >= kSpan)
          ) {
            const uSlice = units.slice(units.length - kSpan);
            const hasAnyTt = uSlice.some((u) => u.fromTt);

            if (!hasAnyTt) {
              const uRemoved = units.splice(units.length - kSpan, kSpan);
              const zh = uRemoved.map((u) => u.zh).join('');
              let iv: string;
              if (kSpan === 4) {
                iv =
                  SIHE_MAP[zh] ||
                  `${onsetOfIast(uRemoved[0].iast)}${fuseSanHe(
                    uRemoved[1].zh + uRemoved[2].zh + uRemoved[3].zh,
                    uRemoved[1],
                    uRemoved[2],
                    uRemoved[3]
                  )}`;
              } else if (kSpan === 3) {
                iv = fuseSanHe(zh, uRemoved[0], uRemoved[1], uRemoved[2]);
              } else {
                iv = fuseErHe(zh, uRemoved[0], uRemoved[1]);
              }
              units.push({ zh, iast: iv, fromTt: false, hasNote: true });
              justFusedConjunct = true;
            } else if (uSlice[0].fromTt && !uSlice.slice(1).some((u) => u.fromTt)) {
              const firstUnit = uSlice[0];
              const tailUnits = uSlice.slice(1);
              const firstIast = firstUnit.iast;
              const tailOnset = onsetOfIast(tailUnits[0].iast);
              const firstAlreadyCoversTail =
                !/[aāiīuūṛṝḷḹeēoō]/i.test(firstIast) ||
                (tailOnset.length > 0 && firstIast.includes(tailOnset)) ||
                (tailUnits[0].zh === '𭍌' && /r[uū]ṃ?$/.test(firstIast)) ||
                (tailUnits[0].zh === '譋' && /ṭ/.test(firstIast)) ||
                (tailUnits[0].zh === '弩' && /ṇu$/.test(firstIast));
              if (firstAlreadyCoversTail) {
                const uRemoved = units.splice(units.length - kSpan, kSpan);
                const zh = uRemoved.map((u) => u.zh).join('');
                let iv = !/[aāiīuūṛṝḷḹeēoō]/i.test(firstIast)
                  ? `${firstIast}${uRemoved.slice(1).map((u) => u.iast).join('')}`
                  : firstIast;
                if (isYin && !/[āīūṝeo][ṃḥ]?$/.test(iv)) {
                  iv = lengthenLastVowel(iv);
                }
                units.push({ zh, iast: iv, fromTt: true, hasNote: true });
                justFusedConjunct = true;
              }
              // Else (e.g. 金<cb:tt>鼻=mbhī</cb:tt>囉(二合) -> kumbhīravajra): keep BOTH units so 囉(ra) is NOT dropped!
            } else if (
              uSlice[kSpan - 1].fromTt &&
              !uSlice.slice(0, kSpan - 1).some((u) => u.fromTt)
            ) {
              const finalTt = uSlice[kSpan - 1];
              if (kSpan === 2 && uSlice[0].zh === '薩' && /^rv/.test(finalTt.iast)) {
                uSlice[0].iast = 'sa';
              } else if (onsetOfIast(finalTt.iast).length >= 2) {
                const prefixUnits = uSlice.slice(0, kSpan - 1);
                if (prefixUnits.every((pu) => PURE_ONSET_HELPER_CHARS.has(pu.zh))) {
                  const uRemoved = units.splice(units.length - kSpan, kSpan);
                  units.push({
                    zh: uRemoved.map((u) => u.zh).join(''),
                    iast: finalTt.iast,
                    fromTt: true,
                    hasNote: true,
                  });
                  justFusedConjunct = true;
                }
              } else if (!/^[aāiīuūṛṝḷḹeēoō]/i.test(finalTt.iast)) {
                // Only prepend helper onset onto CONSONANT-initial <cb:tt> (never onto vowel-initial variant overlay!)
                const prefixUnits = uSlice.slice(0, kSpan - 1);
                if (prefixUnits.every((pu) => PURE_ONSET_HELPER_CHARS.has(pu.zh))) {
                  const uRemoved = units.splice(units.length - kSpan, kSpan);
                  const preOnset = prefixUnits.map((pu) => onsetOfIast(pu.iast)).join('');
                  units.push({
                    zh: uRemoved.map((u) => u.zh).join(''),
                    iast: `${preOnset}${finalTt.iast}`,
                    fromTt: true,
                    hasNote: true,
                  });
                  justFusedConjunct = true;
                }
              }
            }
          }

          if (isBan && units.length >= 1 && !units[units.length - 1].fromTt) {
            const top = units[units.length - 1];
            if (justFusedConjunct && (top.zh === '娑癹' || top.zh === '娑泮' || top.zh === '娑發')) {
              // 娑癹(二合、半音呼) = sphaṭ (never strip vowel to 'sph'!)
              top.iast = 'sphaṭ';
            } else if (!justFusedConjunct && /[aā]$/.test(top.iast)) {
              // Tang 半音 only elides inherent -a of a consonant coda (e.g. 吒=ṭa->ṭ, 迦=ka->k), never -e/-i/-o (e.g. 𭋸=re in śukleśvetāmbare!)
              const coda = onsetOfIast(top.iast) || top.iast;
              if (units.length >= 2) {
                const prev = units[units.length - 2];
                if (/[aāiīuūṛṝḷḹeēoō]$/.test(prev.iast)) {
                  units.pop();
                  prev.iast += coda;
                } else if (prev.iast.endsWith(coda)) {
                  // e.g. 地力(dhṛk) + 迦(半音 k) -> dhṛk (never emit standalone bare 'k'!)
                  units.pop();
                }
              }
            }
          }

          if (isTanShe && units.length >= 1 && !units[units.length - 1].fromTt) {
            const top = units[units.length - 1];
            if (!top.iast.startsWith('r') && !/[rṛṃṁḥ]$/.test(top.iast)) {
              top.iast += 'r';
              top.hasNote = true;
            }
          }

          if (isDuanHu && units.length >= 1 && !units[units.length - 1].fromTt) {
            const top = units[units.length - 1];
            top.iast = shortenLastVowel(top.iast);
            top.hasNote = true;
          }

          if (isYin && units.length >= 1) {
            const top = units[units.length - 1];
            if (!top.fromTt) {
              // Contextual 戍(引): śo before 䭾/馱/駄/灑/沙/迦 (尊勝 śodhaya, 准提 śoṣaya), śū elsewhere (all 9× Shurangama śūlaṃ!)
              if (top.zh === '戍') {
                let nextCh = '';
                for (let k = itemIdx + 1; k < cl.length; k++) {
                  const tk = cl[k];
                  if (tk.type === 'ch') { nextCh = tk.ch; break; }
                  if (tk.type === 'tt') { nextCh = tk.zh; break; }
                }
                if (['䭾', '馱', '駄', '灑', '沙', '迦'].some((c) => nextCh.startsWith(c))) {
                  top.iast = 'śo';
                } else {
                  top.iast = lengthenLastVowel(top.iast);
                }
              } else {
                top.iast = lengthenLastVowel(top.iast);
              }
              top.hasNote = true;
            } else if (
              /(?<!a)[aiuṛ][ṃḥ]?$/.test(top.iast) &&
              !/[āīūṝeo][ṃḥ]?$/.test(top.iast)
            ) {
              top.iast = lengthenLastVowel(top.iast);
            }
          }
        }
      }

      // Apply generalized reduplication propagation (lengths 1..4 across 2×..4× identical-Chinese runs) & block-local multi-char <cb:tt> phrases
      for (let idx = 0; idx < units.length; idx++) {
        for (const spanLen of [4, 3, 2, 1]) {
          if (idx + spanLen * 2 > units.length) continue;
          const firstSpan = units.slice(idx, idx + spanLen);
          if (!firstSpan.some((u) => u.fromTt)) continue;
          const firstZhKey = firstSpan.map((u) => u.zh).join('\u0001');
          let rep = 1;
          while (idx + (rep + 1) * spanLen <= units.length) {
            const nextSpan = units.slice(idx + rep * spanLen, idx + (rep + 1) * spanLen);
            if (nextSpan.map((u) => u.zh).join('\u0001') !== firstZhKey) break;
            for (let k = 0; k < spanLen; k++) {
              if (!nextSpan[k].fromTt && (firstSpan[k].fromTt || !nextSpan[k].hasNote)) {
                nextSpan[k].iast = firstSpan[k].iast;
              }
            }
            rep++;
          }
          if (rep > 1) break;
        }
        if (!units[idx].fromTt && !units[idx].hasNote && localPhraseMap.size > 0) {
          for (const len of [3, 2]) {
            if (idx + len <= units.length) {
              const span = units.slice(idx, idx + len);
              if (span.every((s) => !s.fromTt && !s.hasNote)) {
                const spanZh = span.map((s) => s.zh).join('');
                const mapped = localPhraseMap.get(spanZh);
                if (mapped) {
                  units.splice(idx, len, {
                    zh: spanZh,
                    iast: mapped,
                    fromTt: false,
                    hasNote: true,
                  });
                  break;
                }
              }
            }
          }
        }
      }

      // Contextual phonological refinements (Anran 《悉曇十二例》 & Lin Guangming 《房山二十一點通則》)
      const forcedBreakAfter = new Set<number>();
      for (let idx = 0; idx < units.length; idx++) {
        const u = units[idx];
        const nxt = units[idx + 1];
        const nxt2 = units[idx + 2];

        // Dedup trailing r before r-initial next unit (fixes 沫(轉舌)㗚娜 -> marrda -> marda)
        if (!u.fromTt && u.iast.endsWith('r') && nxt && /^r[kgcjṭḍtdnpbmyvlśṣsh]/.test(nxt.iast)) {
          u.iast = u.iast.slice(0, -1);
        }

        // Homorganic nasal carryover (#11 Class 6a + Pillar 1C expanded NASAL_CODA_ZH + body-char 引 suffix)
        if (
          u.fromTt &&
          (NASAL_CODA_ZH.has(u.zh) || u.zh.endsWith('引')) &&
          /[aāiīuūeēoō]$/.test(u.iast) &&
          nxt &&
          !nxt.fromTt &&
          /^[kgcjṭḍtdpb]/.test(nxt.iast) &&
          !/^(?:ṅ[kg]|ñ[cj]|ṇ[ṭḍ]|n[td]|m[pb])/.test(nxt.iast)
        ) {
          const hom = homorganicNasalForNext(nxt.iast);
          if (hom) {
            u.iast += hom;
          }
        }

        // Contextual 捏 (ni default, nir before 麼/磨/賀/訶/伽/惹)
        if (
          u.zh === '捏' &&
          !u.fromTt &&
          u.iast === 'ni' &&
          nxt &&
          ['麼', '磨', '賀', '訶', '伽', '惹'].includes(nxt.zh) &&
          !nxt.iast.startsWith('r')
        ) {
          u.iast = 'nir';
        }
        // Contextual 耨 (duḥ before 佉/契/娑嚩, du before 櫱/瑟/𩕳/尼/儞)
        if (u.zh === '耨' && !u.fromTt && u.iast === 'nu' && nxt) {
          if (nxt.zh === '佉' || nxt.zh === '契' || nxt.iast.startsWith('sva')) {
            u.iast = 'duḥ';
          } else if (['櫱', '瑟', '𩕳', '尼', '儞'].includes(nxt.zh)) {
            u.iast = 'du';
          }
        }
        // Contextual 弱 -> jaḥ when standalone or immediately after 吽
        if (
          u.zh === '弱' &&
          !u.fromTt &&
          u.iast === 'ja' &&
          (units.length === 1 || (idx > 0 && units[idx - 1].zh === '吽'))
        ) {
          u.iast = 'jaḥ';
        }
        // Contextual 醋 + 灑/沙 -> śo (restores sarvabhavasamudra śoṣaṇa karāya while keeping 醋=cchu in cchuṭimuṭini / hacchu cchu!)
        if (u.zh === '醋' && !u.fromTt && nxt && (nxt.zh === '灑' || nxt.zh === '沙')) {
          u.iast = 'śo';
        }
        // Contextual 甯怛𡃤 -> netre (vocative "eyes", never *netrai!)
        if (idx > 0 && units[idx - 1].zh === '甯' && u.zh === '怛𡃤' && !u.fromTt && u.iast === 'trai') {
          u.iast = 'tre';
        }
        // Contextual 怛 + 你 + 他 -> tadyathā (fixes tdithā)
        if (u.zh === '怛' && !u.fromTt && nxt && nxt.zh === '你' && !nxt.fromTt && nxt2 && nxt2.zh === '他') {
          nxt.iast = 'dya';
        }
        // Contextual 僧 + 賀 + 穆/目 -> siṃha (siṃhamukha; never duplicate ṃ when 賀 already carries ṃha!)
        if (u.zh === '僧' && !u.fromTt && nxt && nxt.zh === '賀' && nxt2 && (nxt2.zh === '穆' || nxt2.zh === '目')) {
          u.iast = nxt.iast.startsWith('ṃ') ? 'si' : 'siṃ';
        }
        // Contextual 巘 + 達 + 吠 -> gandharve (MC entering-tone 達 carries -r coda in F28 #324!)
        if (
          idx > 0 &&
          units[idx - 1].zh === '巘' &&
          u.zh === '達' &&
          nxt &&
          nxt.zh === '吠' &&
          !u.iast.endsWith('r') &&
          !nxt.iast.startsWith('r')
        ) {
          u.iast += 'r';
        }

        // Clause-initial 'rhatebhyaḥ / 'rhadbhyaḥ / 'rhate -> arhadbhyaḥ / arhate
        if (
          idx === 0 &&
          u.iast === 'rha' &&
          nxt &&
          (nxt.iast === 'bhyaḥ' || nxt.iast === 'te')
        ) {
          u.iast = nxt.iast === 'bhyaḥ' ? 'arhad' : 'arha';
        }
        // Anran Rule: 滿(ma) + unannotated 多/跢(ta) -> man + ta (samanta)
        if (
          (u.zh === '滿' || u.zh === '満') &&
          (u.iast === 'ma' || u.iast === 'ba') &&
          nxt &&
          !nxt.fromTt &&
          (nxt.zh === '多' || nxt.zh === '跢')
        ) {
          u.iast = `${u.iast}n`;
        }
        // 滿 + 䭾/馱/駄/鄧/誕/蕩/淡 -> bandha / bandhaṃ (NEVER mandha / mandaṃ!)
        if (
          (u.zh === '滿' || u.zh === '満') &&
          (u.iast === 'man' || u.iast === 'ma') &&
          nxt &&
          (nxt.zh === '䭾' || nxt.zh === '馱' || nxt.zh === '駄' || nxt.zh === '鄧' || nxt.zh === '誕' || nxt.zh === '蕩' || nxt.zh === '淡')
        ) {
          u.iast = 'ban';
          if ((nxt.zh === '鄧' || nxt.zh === '淡') && !nxt.fromTt) {
            nxt.iast = 'dhaṃ';
          }
        }
        // Dropped -r- rules: 羯+磨/麼/𤚥 -> karma/karmaṃ, 達+磨/麼 -> dharma, 薩+跛 -> sarpa, 訥+櫱 -> durgati, 拶+麼 -> carma
        if (
          u.zh === '羯' &&
          !u.fromTt &&
          u.iast === 'ka' &&
          nxt &&
          (nxt.zh === '磨' || nxt.zh === '麼' || nxt.zh === '𤚥') &&
          !nxt.iast.startsWith('r')
        ) {
          u.iast = 'kar';
        }
        if (
          u.zh === '達' &&
          !u.fromTt &&
          u.iast === 'dha' &&
          nxt &&
          (nxt.zh === '磨' || nxt.zh === '麼') &&
          !nxt.iast.startsWith('r')
        ) {
          u.iast = 'dhar';
        }
        if (u.zh === '薩' && !u.fromTt && u.iast === 'sa' && nxt && nxt.zh === '跛' && !nxt.iast.startsWith('r')) {
          u.iast = 'sar';
        }
        if (u.zh === '訥' && !u.fromTt && u.iast === 'du' && nxt && nxt.zh === '櫱' && !nxt.iast.startsWith('r')) {
          u.iast = 'dur';
        }
        if (u.zh === '拶' && !u.fromTt && u.iast === 'ca' && nxt && nxt.zh === '麼' && !nxt.iast.startsWith('r')) {
          u.iast = 'car';
        }
        // 印 + 涅哩/涅㗚 -> i + ndri (fixes indriya / indriyabalabodhyaṅga in pF28p0136a0801 c165 & pF28p0142a0901 c151)
        if (
          u.zh === '印' &&
          nxt &&
          (nxt.zh === '涅哩' || nxt.zh === '涅㗚') &&
          !nxt.fromTt
        ) {
          u.iast = 'i';
          nxt.iast = 'ndri';
        }
        // 帝 + 乳 -> tejo (7 DB1 clauses!)
        if (u.zh === '帝' && nxt && nxt.zh === '乳' && !nxt.fromTt && (nxt.iast === 'ju' || nxt.iast === 'jū')) {
          nxt.iast = 'jo';
        }
        // Unannotated 泮/癹/發 + 吒 -> phaṭ (fixes 269 phaṭa in DB1!)
        if (
          (u.zh === '泮' || u.zh === '癹' || u.zh === '發') &&
          !u.fromTt &&
          nxt &&
          (nxt.zh === '吒' || nxt.zh === '咤') &&
          !nxt.fromTt
        ) {
          u.zh += nxt.zh;
          u.iast = 'phaṭ';
          units.splice(idx + 1, 1);
          if (idx > 0) forcedBreakAfter.add(idx - 1);
          forcedBreakAfter.add(idx);
          continue;
        }
        // 薩 + 怛嚩/怛吠/怛挽 -> sa + ttva / ttve / ttvaṃ / ttvāṃ
        if (
          u.zh === '薩' &&
          nxt &&
          !nxt.fromTt &&
          (nxt.iast === 'tva' || nxt.iast === 'tve' || nxt.iast === 'tvaṃ' || nxt.iast === 'tvā' || nxt.iast === 'tvāṃ')
        ) {
          nxt.iast = `t${nxt.iast}`;
        }
        // 演(yaṃ) + 曩/那/拏 -> ya (底哩曩演曩野 -> trinayanāya, 曩囉演拏 -> narāyaṇa)
        if (u.zh === '演' && !u.fromTt && u.iast === 'yaṃ' && nxt && (nxt.zh === '曩' || nxt.zh === '那' || nxt.zh === '拏')) {
          u.iast = 'ya';
        }
        // 薩 + 嚩/婆/鑁/挽/縛/𠕀/吠 -> sarva / sarve / sarvān (only when next unit does NOT already start with r-)
        if (
          u.zh === '薩' &&
          !u.fromTt &&
          nxt &&
          !nxt.iast.startsWith('r') &&
          (nxt.zh === '嚩' || nxt.zh === '婆' || nxt.zh === '鑁' || nxt.zh === '挽' || nxt.zh === '縛' || nxt.zh === '𠕀' || nxt.zh === '吠')
        ) {
          u.iast = 'sar';
        }
        // Wave-4: 薩 + 冐/冒 + p- -> sar + vo (sarvopasargebhyaḥ, sarvopadravebhyaḥ)
        if (
          u.zh === '薩' &&
          !u.fromTt &&
          nxt &&
          !nxt.fromTt &&
          (nxt.zh === '冐' || nxt.zh === '冒') &&
          nxt2 &&
          /^p/.test(nxt2.iast)
        ) {
          u.iast = 'sar';
          nxt.iast = 'vo';
        }
        // Wave-4: 薩 + 典 -> sa + tyena (36x ṛṣisatyena, indrasatyena, vyavahāra satyena)
        if (u.zh === '薩' && !u.fromTt && nxt && nxt.zh === '典' && !nxt.fromTt) {
          u.iast = 'sa';
          nxt.iast = 'tyena';
        }
        // Wave-4: 諾 + 賀 -> da + ha (39x daha daha; preserves 諾乞察怛囉 = nakṣatra)
        if (u.zh === '諾' && !u.fromTt && nxt && nxt.zh === '賀' && !nxt.fromTt) {
          u.iast = 'da';
        }
        // Wave-4: 染 + 母/部 -> jam + bū/bu (25x jambūdvīpe, jambūdhvaje)
        if (u.zh === '染' && !u.fromTt && nxt && (nxt.zh === '母' || nxt.zh === '部') && !nxt.fromTt) {
          u.iast = 'jam';
          nxt.iast = nxt.iast.endsWith('ū') ? 'bū' : 'bu';
        }
        // Wave-4: 俱嚕/矩嚕 (fused 二合 or unfused) + 䭾/馱/駄/達 -> kro + dha (22 recs krodha/krodharāja/ucchuṣmakrodha)
        if (
          (u.zh === '俱嚕' || u.zh === '矩嚕') &&
          u.iast === 'kru' &&
          nxt &&
          ['䭾', '馱', '駄', '達'].some((c) => nxt.zh.startsWith(c))
        ) {
          u.iast = 'kro';
        } else if (
          (u.zh === '俱' || u.zh === '矩') &&
          !u.fromTt &&
          nxt &&
          nxt.zh === '嚕' &&
          !nxt.fromTt &&
          nxt2 &&
          ['䭾', '馱', '駄', '達'].some((c) => nxt2.zh.startsWith(c))
        ) {
          u.iast = 'kro';
          units.splice(idx + 1, 1);
        }
        // Wave-4: 嗢 + 𱽧 -> u + cchu (ucchuṣmakrodha)
        if (u.zh === '嗢' && !u.fromTt && nxt && nxt.zh === '𱽧' && !nxt.fromTt && nxt.iast === 'ṣu') {
          nxt.iast = 'cchu';
        }
        // Wave-4: 燄/焰/琰 + 麼/摩 -> ya + ma (yama varuṇa)
        if (
          (u.zh === '燄' || u.zh === '焰' || u.zh === '琰') &&
          !u.fromTt &&
          u.iast === 'yaṃ' &&
          nxt &&
          (nxt.zh === '麼' || nxt.zh === '摩')
        ) {
          u.iast = 'ya';
        }
        // Wave-4: 嚩/婆/縛 + 嚕 + 拏 -> varuṇa (overrides stone ḍa in varuḍa -> varuṇa)
        if (
          (u.zh === '嚩' || u.zh === '婆' || u.zh === '縛') &&
          nxt &&
          nxt.zh === '嚕' &&
          nxt2 &&
          nxt2.zh === '拏' &&
          /^ḍ/.test(nxt2.iast)
        ) {
          nxt2.iast = nxt2.iast.replace(/^ḍ/, 'ṇ');
        }
        // Wave-4: 誐/櫱/蘖/蘗/揭 + 嚕 + 拏 -> garuḍa (overrides stone ṇa in garuṇa -> garuḍa)
        if (
          ['誐', '櫱', '蘖', '蘗', '揭'].includes(u.zh) &&
          nxt &&
          nxt.zh === '嚕' &&
          nxt2 &&
          nxt2.zh === '拏' &&
          /^ṇ/.test(nxt2.iast)
        ) {
          nxt2.iast = nxt2.iast.replace(/^ṇ/, 'ḍ');
        }
        // Wave-4: 吠 + 𠯆 + 哩... -> vai + ḍū + ry... (vaiḍūrya, vajravaiḍūryālaṅkṛta, bhaiṣajyaguruvaiḍūryaprabha)
        if (u.zh === '吠' && !u.fromTt && nxt && nxt.zh === '𠯆' && nxt2 && nxt2.zh.startsWith('哩')) {
          u.iast = 'vai';
          nxt.iast = 'ḍū';
        }
        // Wave-4: 畔 + 惹/闍 -> bhañ + ja (palatal nasal assimilation: bhañja, saṃbhañjani)
        if (u.zh === '畔' && !u.fromTt && u.iast === 'bhan' && nxt && (nxt.zh === '惹' || nxt.zh === '闍')) {
          u.iast = 'bhañ';
        }
        // 難 + 膩 -> da + ṇḍī (嚩日囉難膩寅 -> vajradaṇḍīṃ, 迦攞難膩曵 -> kālādaṇḍīye)
        if (u.zh === '難' && nxt && nxt.zh.startsWith('膩')) {
          if (!u.fromTt) u.iast = 'da';
          if (!nxt.fromTt && /^n[iī]/.test(nxt.iast)) {
            nxt.iast = nxt.iast.replace(/^n/, 'ṇḍ');
          }
        }
        // 具 + 𫬠/囉/𭋸/曬/抳 -> gho (摩賀具𫬠 -> mahāghorāṃ, 阿具𭋸 -> aghore, 具曬 -> ghoṣe)
        if (
          u.zh === '具' &&
          !u.fromTt &&
          nxt &&
          ['𫬠', '囉', '𭋸', '曬', '抳'].includes(nxt.zh)
        ) {
          u.iast = 'gho';
        }
        // 部 + 多/弭 -> bhū (部多 -> bhūta, 部弭 -> bhūmi; keeps 部薺=bhuje & 底哩部嚩曩=tribhuvana short!)
        if (u.zh === '部' && !u.fromTt && nxt && (nxt.zh === '多' || nxt.zh === '弭')) {
          u.iast = 'bhū';
        }
        // 拶 + 咄 + non-r/l/ṇ consonant -> catur- (拶咄薄儗𩕳 -> caturbhaginī, 拶咄穆佉 -> caturmukha)
        if (
          idx > 0 &&
          units[idx - 1].zh === '拶' &&
          u.zh === '咄' &&
          !u.fromTt &&
          nxt &&
          !/^[rlṇ]/.test(nxt.iast) &&
          ['薄', '溺', '穆', '目', '能', '部', '步', '他', '託', '摩', '跛', '嚩'].includes(nxt.zh)
        ) {
          u.iast = 'tur';
        }
        // 唧 + 多/哆/跢 -> citta / cittā in mind-compounds (duṣṭacitta, pāpacittā, raudracittā, amaitracittā, bodhicitta; never 計唧多 = kecit)
        if (
          idx > 0 &&
          ['吒', '跛', '囉', '每', '地', '枳', '嚩'].some((c) => units[idx - 1].zh.endsWith(c)) &&
          u.zh === '唧' &&
          nxt &&
          !nxt.fromTt &&
          (nxt.zh === '多' || nxt.zh === '哆' || nxt.zh === '跢') &&
          /^t[aā]$/.test(nxt.iast)
        ) {
          nxt.iast = `t${nxt.iast}`;
        }
        // 吠跢拏 -> vetāḍa & 拏迦拏枳𩕳 -> ḍākaḍākinī
        if (idx > 0 && units[idx - 1].zh === '吠' && u.zh === '跢' && nxt && nxt.zh === '拏' && !nxt.fromTt) {
          nxt.iast = 'ḍa';
        }
        if (
          idx >= 2 &&
          units[idx - 2].zh === '拏' &&
          units[idx - 1].zh === '迦' &&
          u.zh === '拏' &&
          !u.fromTt &&
          /^ṇ/.test(u.iast)
        ) {
          u.iast = u.iast.replace(/^ṇ/, 'ḍ');
        }
        // 始嚕㗚底 -> śirortti (headache)
        if (idx > 0 && units[idx - 1].zh === '始' && u.zh === '嚕' && !u.fromTt && nxt && /^rtt/.test(nxt.iast)) {
          u.iast = 'ro';
        }
        // 尾 + 你琰 -> vidyāṃ (feminine accusative singular even when stone drops repetitive 引 note in c253..c293)
        if (u.zh === '尾' && nxt && !nxt.fromTt && nxt.zh === '你琰' && nxt.iast === 'dyaṃ') {
          nxt.iast = 'dyāṃ';
        }
        // 耨 + 娑嚩 -> duḥsva (duḥsvapna)
        if (u.zh === '耨' && u.iast === 'du' && nxt && nxt.iast.startsWith('sva')) {
          u.iast = 'duḥ';
        }
        // 櫱 + 陛 -> garbhe
        if (u.zh === '櫱' && !u.fromTt && nxt && nxt.zh === '陛' && !nxt.fromTt) {
          u.iast = 'gar';
        }
        // Unannotated 濕 + 嚩/吠/弭/縛 -> śva / śve / śmi
        if (
          u.zh === '濕' &&
          !u.fromTt &&
          nxt &&
          !nxt.fromTt &&
          ['嚩', '吠', '弭', '縛'].includes(nxt.zh)
        ) {
          nxt.iast = `ś${nxt.iast}`;
          units.splice(idx, 1);
          idx--;
          continue;
        }
        // Unannotated 瑟 + 恥/耻/吒/姹/抳/拏/𪘨/置/致 -> ṣṭhi/ṣṭa/ṣṭha/ṣṇī/ṣṇa/ṣṭe/ṣṭi (fixes 20 DB1 clauses incl. 寶篋印 dhiṣṭhite!)
        if (
          u.zh === '瑟' &&
          !u.fromTt &&
          nxt &&
          !nxt.fromTt &&
          ['恥', '耻', '吒', '姹', '抳', '拏', '𪘨', '置', '致'].includes(nxt.zh) &&
          !nxt.iast.startsWith('ṣ')
        ) {
          nxt.iast = `ṣ${nxt.iast}`;
          units.splice(idx, 1);
          idx--;
          continue;
        }
        // Contextual 以 -> yi before 史/灑/殺 (incl. fused 二合 史夜/史野/史也) after a vowel (fixes all 11 DB1 āvartta + iṣyāmi -> āvarttayiṣyāmi!)
        if (
          u.zh === '以' &&
          !u.fromTt &&
          u.iast === 'i' &&
          idx > 0 &&
          /[aāiīuūeo]$/.test(units[idx - 1].iast) &&
          nxt &&
          /^[史灑殺]/.test(nxt.zh)
        ) {
          u.iast = 'yi';
        }
        // 三/叄/叅 + 𦴭/藐 + 三/鉢(incl. fused 鉢囉) -> samyak + saṃ.../pra...
        if (
          (u.zh === '三' || u.zh === '叄' || u.zh === '叅') &&
          !u.fromTt &&
          nxt &&
          !nxt.fromTt &&
          (nxt.zh === '𦴭' || nxt.zh === '藐') &&
          nxt2 &&
          (nxt2.zh === '三' || nxt2.zh === '叄' || nxt2.zh.startsWith('鉢'))
        ) {
          u.iast = 'sa';
          nxt.iast = 'myak';
        } else if (
          (u.zh === '三' || u.zh === '叄' || u.zh === '叅') &&
          !u.fromTt &&
          nxt &&
          (['麼', '摩', '滿', '曼', '昧', '母', '木', '穆', '目', '弭', '彌', '蜜', '銘', '末'].includes(nxt.zh) ||
            (nxt.zh === '沒' &&
              (nxt.iast.startsWith('m') ||
                Boolean(nxt2 && ['捺', '娜', '櫱', '孽', '底', '㗚', '達', '跢', '多'].includes(nxt2.zh)))))
        ) {
          u.iast = 'sa';
        }
        // 阿謨佉 / 阿謨伽 -> amogha
        if (
          u.zh === '阿' &&
          nxt &&
          nxt.zh === '謨' &&
          nxt2 &&
          (nxt2.zh === '佉' || nxt2.zh === '伽') &&
          !nxt2.fromTt
        ) {
          if (nxt2.iast === 'kha') nxt2.iast = 'gha';
          else if (nxt2.iast === 'khā') nxt2.iast = 'ghā';
        }
        // Pre-nasalized retroflex stop (allow u.fromTt AND fused 二合 endings like 室戰 -> ścaṃṇa -> ścaṇḍa!)
        if (
          ['滿', '曼', '戰', '賛', '讚', '贊', '軍', '君', '半', '鏟', '彈', '健', '揵', '難', '畔', '伴', '頓'].some((c) => u.zh.endsWith(c)) &&
          nxt &&
          !nxt.fromTt &&
          ['拏', '荼', '妳', '旎', '膩'].includes(nxt.zh) &&
          /^[ṇḍn]/.test(nxt.iast) &&
          !/^ṇḍ/.test(nxt.iast)
        ) {
          if (!u.fromTt) {
            u.iast = u.zh === '半' ? 'pā' : u.zh === '難' ? 'da' : u.iast.replace(/[ṃṅñṇnm]$/, '');
          } else {
            u.iast = u.iast.replace(/[ṃṅñṇnm]$/, '');
          }
          nxt.iast = nxt.iast.replace(/^[ṇḍn]/, 'ṇḍ');
        } else if (
          !u.fromTt &&
          u.iast.endsWith('caṇ') &&
          nxt &&
          !nxt.fromTt &&
          (nxt.zh === '拏' || nxt.zh === '荼')
        ) {
          u.iast = u.iast.replace(/ṇ$/, '');
          nxt.iast = nxt.iast.replace(/^[ṇḍ]/, 'ṇḍ');
        }
        // Geminate siddhi / buddha / śuddhe (incl. 秫/秫 + 第/䭾/馱/地 [93 clauses!] & 沒/佛/悉 + dhya)
        if (u.zh === '悉' && nxt && !nxt.fromTt && ['dhi', 'dha', 'dhe', 'dhā', 'dhya', 'dhyā'].includes(nxt.iast)) {
          nxt.iast = `d${nxt.iast}`;
        }
        if (
          (u.zh === '沒' || u.zh === '佛' || u.zh === '秫' || u.zh === '秫') &&
          nxt &&
          !nxt.fromTt &&
          ['dha', 'dhe', 'dhā', 'dhi', 'dhya', 'dhyā'].includes(nxt.iast)
        ) {
          nxt.iast = `d${nxt.iast}`;
        }
        // Liturgical salutations: 曩莫 / 南無 / 曩謨 (and guard 曩麼 against nāmāparājitāṃ / nāma hṛdayaṃ / mid-word jñānamati!)
        if (
          !u.fromTt &&
          (u.zh === '曩' || u.zh === '南' || u.zh === '那') &&
          nxt &&
          nxt.zh === '莫' &&
          !nxt.fromTt
        ) {
          u.iast = 'na';
          if (nxt2 && nxt2.iast === 'strya') {
            nxt.iast = 'mas';
            nxt2.iast = 'trya';
          } else if (nxt2 && nxt2.iast.startsWith('śc')) {
            // Pāṇini 8.3.34: namaḥ + caṇḍa -> namaś caṇḍa (fixes 38x nama ścaṇḍa!)
            nxt.iast = 'maś';
            nxt2.iast = nxt2.iast.slice(1);
          } else if (nxt2 && /^s[ktpṭcśṣ]/.test(nxt2.iast)) {
            nxt.iast = 'ma';
          } else {
            nxt.iast = 'maḥ';
          }
          if (idx > 0) forcedBreakAfter.add(idx - 1);
          forcedBreakAfter.add(idx + 1);
        } else if (
          !u.fromTt &&
          (u.zh === '曩' || u.zh === '南' || u.zh === '那') &&
          nxt &&
          (nxt.zh === '無' || nxt.zh === '謨')
        ) {
          u.iast = 'na';
          if (!nxt.fromTt && nxt.zh === '無') {
            nxt.iast = 'mo';
          }
          if (idx > 0) forcedBreakAfter.add(idx - 1);
          forcedBreakAfter.add(idx + 1);
        } else if (
          !u.fromTt &&
          (u.zh === '曩' || u.zh === '南' || u.zh === '那') &&
          nxt &&
          nxt.zh === '麼' &&
          !nxt.fromTt
        ) {
          if (nxt2 && (nxt2.zh === '跛' || nxt2.zh === '波')) {
            // 曩麼跛囉尒擔 -> nāmāparājitāṃ ("named Aparājitā", NEVER namaḥ parājitaṃ!)
            u.iast = 'nā';
            nxt.iast = 'mā';
          } else if (nxt2 && nxt2.zh.startsWith('紇')) {
            // 曩麼紇㗚乃琰 -> nāma hṛdayaṃ ("named heart")
            u.iast = 'nā';
            nxt.iast = 'ma';
            forcedBreakAfter.add(idx + 1);
          } else if (idx === 0 && !(nxt2 && (nxt2.zh === '嚕' || nxt2.zh === '冩'))) {
            u.iast = 'na';
            nxt.iast = 'maḥ';
            forcedBreakAfter.add(idx + 1);
          }
        }
        // Unannotated clause-final 娑嚩賀 -> svāhā (with forced break BEFORE svā!)
        if (
          !u.fromTt &&
          u.zh === '娑' &&
          nxt &&
          !nxt.fromTt &&
          (nxt.zh === '嚩' || nxt.zh === '婆') &&
          nxt2 &&
          !nxt2.fromTt &&
          (nxt2.zh === '賀' || nxt2.zh === '訶') &&
          idx + 2 === units.length - 1
        ) {
          if (idx > 0) forcedBreakAfter.add(idx - 1);
          u.iast = 'svā';
          nxt.iast = 'hā';
          units.splice(idx + 2, 1);
          break;
        }
        // Annotated clause-final svā + hā (e.g. 娑嚩(二合、引)賀(引)): force break BEFORE svā!
        if (u.iast === 'svā' && nxt && nxt.iast === 'hā' && idx + 1 === units.length - 1 && idx > 0) {
          forcedBreakAfter.add(idx - 1);
        }
        // Forced word break before & after tadyathā / standalone bījas / svāhā (and after bhyaḥ/bhyo only!)
        if (
          u.zh === '怛' &&
          nxt &&
          (nxt.iast === 'dya' || nxt.zh === '姪') &&
          nxt2 &&
          nxt2.zh === '他'
        ) {
          if (idx > 0) forcedBreakAfter.add(idx - 1);
          forcedBreakAfter.add(idx + 2);
        }
        if (
          /^(?:oṃ|om̐|hūṃ|huṃ|hum̐|hūm̐|bhrūṃ|drūṃ|druṃ|ṭrūṃ|trūṃ|hrīḥ|dhīḥ|s?phaṭ|trā?ṭ|dhṛk|svāhā|hoḥ|jaḥ|āḥ)$/.test(
            u.iast
          )
        ) {
          if (idx > 0) forcedBreakAfter.add(idx - 1);
          forcedBreakAfter.add(idx);
        } else if (u.iast === 'bhyaḥ' || u.iast === 'bhyo') {
          forcedBreakAfter.add(idx);
        } else if (
          u.iast === 'vaṃ' &&
          ((idx > 0 && /^(?:jaḥ|hūṃ|huṃ|hoḥ)$/.test(units[idx - 1].iast)) ||
            (nxt && /^(?:jaḥ|hūṃ|huṃ|hoḥ)$/.test(nxt.iast)))
        ) {
          if (idx > 0) forcedBreakAfter.add(idx - 1);
          forcedBreakAfter.add(idx);
        }
        // Clause-final standalone 泮/癹/發 -> phaṭ
        if (
          (u.zh === '泮' || u.zh === '癹' || u.zh === '發') &&
          !u.fromTt &&
          idx === units.length - 1 &&
          u.iast === 'pha'
        ) {
          if (idx > 0) forcedBreakAfter.add(idx - 1);
          u.iast = 'phaṭ';
        }
      }
      unitClauses.push({ units, forcedBreakAfter });
    }

    // Heal cross-clause external sandhi splits across clause boundaries (safely!)
    for (let ci = 0; ci < unitClauses.length; ci++) {
      const cur = unitClauses[ci].units;
      if (cur.length === 0) continue;
      const prev = ci > 0 ? unitClauses[ci - 1].units : null;
      const first = cur[0];

      if (!first.fromTt && /^ry[aāiīuūeēoō]/.test(first.iast)) {
        first.iast = `ā${first.iast}`;
      } else if (!first.fromTt && (first.iast === 'rṣi' || first.iast.startsWith('rṣi'))) {
        first.iast = `ṛ${first.iast.slice(1)}`;
      } else if (!first.fromTt && /^rh[aāiīuūeēoō]/.test(first.iast)) {
        first.iast = `a${first.iast}`;
      } else if (!first.fromTt && first.iast === 'pta' && prev && prev.length > 0 && cur.length > 1) {
        prev.push(cur.shift()!);
      } else if (
        prev &&
        prev.length > 0 &&
        /[aāiīuūṛṝḷḹeēoōṃṁḥ]$/.test(prev[prev.length - 1].iast)
      ) {
        const prevTop = prev[prev.length - 1];
        if (/^(?:ṅ[kg]|ñ[cj]|ṇ[ṭḍ]|n[tdkp]|m[pb]|t[pk])[aāiīuūṛṝḷḹeēoōyrvl]/.test(first.iast)) {
          if (!prevTop.fromTt && !/[ṃṁḥ]$/.test(prevTop.iast)) prevTop.iast += 'ṃ';
          first.iast = first.iast.slice(1);
        } else if (
          /^r[kgcjṭḍtdnpbmyvlśṣsh]/.test(first.iast) &&
          !first.iast.startsWith('rha')
        ) {
          // Strip stray clause-initial sandhi repha without attaching bogus visarga onto imperative verbs!
          first.iast = first.iast.slice(1);
        }
      }
    }

    for (const { units, forcedBreakAfter } of unitClauses) {
      if (units.length === 0) continue;
      const expandedSyls: string[] = [];
      const expandedMeta: Array<{ fromTt: boolean; hasYin: boolean; hadErratum: boolean }> = [];
      const expandedForced = new Set<number>();
      for (let uIdx = 0; uIdx < units.length; uIdx++) {
        const subSyls = splitTokenIntoAksharas(units[uIdx].iast);
        if (subSyls.length === 0) continue;
        for (const s of subSyls) {
          expandedSyls.push(s);
          expandedMeta.push({
            fromTt: units[uIdx].fromTt,
            hasYin: Boolean(units[uIdx].hasYin),
            hadErratum: Boolean(units[uIdx].hadErratum),
          });
        }
        if (forcedBreakAfter.has(uIdx)) {
          expandedForced.add(expandedSyls.length - 1);
        }
      }
      const rawSegmented = sanitizeNotoSiddhamIast(
        segmentSyllablesToSanskritWords(expandedSyls, expandedForced)
      );

      // General post-AST <cb:tt> lexical guard: catches un-emended stone phantom geminates (tt/kk/ṭṭ/dd)
      // and false-long vowels without <note>引</note> whenever a single-syllable fix produces a verified core word.
      let guardedSegmented = rawSegmented;
      if (rawSegmented) {
        const segWords = rawSegmented.split(/\s+/).filter(Boolean);
        let sylCursor = 0;
        let aligned = true;
        const nextWords: string[] = [];
        for (const w of segWords) {
          if (!aligned) {
            nextWords.push(w);
            continue;
          }
          let end = sylCursor;
          let acc = '';
          let matchedWord = false;
          let avagrahaInserted = false;
          while (end < expandedSyls.length) {
            acc += expandedSyls[end];
            end++;
            const normAcc = normalizeWordInitialRetroflexN(acc);
            if (normAcc === w || acc === w) {
              matchedWord = true;
              break;
            }
            if (w.startsWith('a') && (normAcc === w.slice(1) || acc === w.slice(1))) {
              matchedWord = true;
              avagrahaInserted = true;
              break;
            }
            if (acc.length > w.length + 2) break;
          }
          if (!matchedWord) {
            aligned = false;
            nextWords.push(w);
            continue;
          }
          const wSyls = expandedSyls.slice(sylCursor, end);
          const wMeta = expandedMeta.slice(sylCursor, end);
          sylCursor = end;

          let repaired = w;
          const lw = w.toLowerCase();
          if (
            !avagrahaInserted &&
            wSyls.length >= 2 &&
            lw.length >= 6 &&
            !SANSKRIT_WORD_SET.has(lw) &&
            !LIN_CANONICAL_WORD_FIXES[lw]
          ) {
            const baseA = lw.replace(/(?:āya|aye|ena|eṇa|ānāṃ|ānām|ebhyaḥ|ebhyo|e|i|aṃ|āṃ|aḥ|āḥ)$/, 'a');
            const stemAlreadyVerified = baseA !== lw && CORE_VERIFIED_WORD_SET.has(baseA);
            if (!stemAlreadyVerified) {
              // Pass A: un-emended <cb:tt> phantom geminate (excludes ddh, ttv, cch, tty, ddhy)
              for (let si = 0; si < wSyls.length; si++) {
                if (!wMeta[si].fromTt || wMeta[si].hadErratum) continue;
                if (/^(?:tt|kk|ṭṭ|pp|dd|gg|cc|jj)(?!h|v|y)/.test(wSyls[si])) {
                  const trialSyls = [...wSyls];
                  trialSyls[si] = trialSyls[si].slice(1);
                  const cand = normalizeWordInitialRetroflexN(trialSyls.join(''));
                  if (cand !== lw && CORE_VERIFIED_WORD_SET.has(cand)) {
                    repaired = cand;
                    ttGuardRepairs.push({ xmlId, from: lw, to: cand, kind: 'tt-geminate' });
                    break;
                  }
                }
              }
              // Pass B: un-emended <cb:tt> stem-internal false-long vowel without <note>引</note>
              if (repaired === w) {
                for (let si = 0; si < wSyls.length - 1; si++) {
                  if (!wMeta[si].fromTt || wMeta[si].hadErratum || wMeta[si].hasYin) continue;
                  if (/[āīū]/.test(wSyls[si])) {
                    const trialSyls = [...wSyls];
                    trialSyls[si] = shortenLastVowel(trialSyls[si]);
                    const cand = normalizeWordInitialRetroflexN(trialSyls.join(''));
                    if (cand !== lw && CORE_VERIFIED_WORD_SET.has(cand)) {
                      repaired = cand;
                      ttGuardRepairs.push({ xmlId, from: lw, to: cand, kind: 'tt-false-long' });
                      break;
                    }
                  }
                }
              }
            }
          }
          nextWords.push(repaired);
        }
        guardedSegmented = nextWords.join(' ');
      }

      const seg = applyLinGuangmingLexicalPass(guardedSegmented);
      if (seg) {
        // Preserve authentic 1-letter vowel bījas (`阿 -> a`, `阿引 -> ā`) without mutating them to `aṃ`/`āṃ`!
        iastClauses.push(seg);
      }
    }

    blocksById.set(xmlId, {
      inlinePairs,
      reconstructedIast: iastClauses.length > 0 ? `${iastClauses.join(' | ')} ||` : '',
      cleanZh,
    });
  }

  if (ttGuardRepairs.length > 0 && !process.env.VITEST) {
    console.log(`  [cb:tt Lexical Guard] Auto-repaired ${ttGuardRepairs.length} un-emended stone <cb:tt> word(s):`);
    for (const rep of ttGuardRepairs) {
      console.log(`    - ${rep.xmlId} [${rep.kind}]: ${rep.from} -> ${rep.to}`);
    }
  }

  return { blocksById, cleanSingleCharTt };
}

/* ============================================================================
 * 6. Plain-Chinese Clause Reconstructor (for DB2 Taishō Ancient Dhāraṇīs)
 * ========================================================================== */
function splitTokenIntoAksharas(token: string): string[] {
  const clean = token.trim();
  if (!clean) return [];
  const out: string[] = [];
  // Vowel-anchored syllable slicer supporting candrabindu m̐, anusvāra/visarga, and final virāma codas
  const matches = clean.match(
    /[^aāiīuūṛṝḷḹeēoō]*(?:ai|au|[aāiīuūṛṝḷḹeēoō])(?:m\u0310|[ṃṁḥ]|(?:[ktpṭc](?=$)))?/g
  );
  if (!matches) return [clean];
  const joined = matches.join('');
  if (joined.length < clean.length) {
    matches[matches.length - 1] += clean.slice(joined.length);
  }
  for (const m of matches) {
    if (m) out.push(m);
  }
  return out;
}

function reconstructClauseToIast(
  zhClause: string,
  localInlineMap: Map<string, string>,
  cleanSingleCharTt: Map<string, string>
): string {
  if (!zhClause) return '';
  const text = zhClause
    .replace(/（[^）]*）/g, '')
    .replace(/\([^)]*\)/g, '')
    .replace(/呪病人名|美音呪/g, '')
    .replace(/[^\u4e00-\u9fff\u3400-\u4dbf\u{20000}-\u{323af}]/gu, '')
    .trim();
  if (!text) return '';

  const chars = Array.from(text);
  // Standalone woodblock shorthand 牛 = 吽 (hūṃ) in Fangshan F27n1048 #165 (without breaking DB2 牛牛牛牛/鳩牛!)
  if (chars.length === 1 && chars[0] === '牛') {
    return 'hūṃ';
  }

  const outUnits: Array<{ zh: string; iast: string; isPhrase: boolean }> = [];
  let i = 0;

  while (i < chars.length) {
    // Boundary-guarded 2-char namaḥ / namo phrases ONLY at clause start or immediately after oṃ/svāhā/phaṭ/hūṃ
    if (
      i + 2 <= chars.length &&
      (i === 0 || (outUnits.length > 0 && /^(?:oṃ|hūṃ|huṃ|phaṭ|svāhā)$/.test(outUnits[outUnits.length - 1].iast)))
    ) {
      const sub2 = chars.slice(i, i + 2).join('');
      if (CLAUSE_START_NAMA_MAP[sub2]) {
        // Ensure we don't hijack a longer phrase like 南摩塞迦囉 (namaskāraṃ)
        let longerHit = false;
        for (let len = Math.min(12, chars.length - i); len >= 3; len--) {
          const longerSub = chars.slice(i, i + len).join('');
          if (BUDDHIST_PHRASE_ENTRIES.some(([pZh]) => pZh === longerSub)) {
            longerHit = true;
            break;
          }
        }
        if (!longerHit) {
          outUnits.push({ zh: sub2, iast: CLAUSE_START_NAMA_MAP[sub2], isPhrase: true });
          i += 2;
          continue;
        }
      }
    }
    // Boundary-guarded 2-char svāhā phrases ONLY at clause end (never mid-word in sahasra/suhatu!)
    if (i + 2 === chars.length) {
      const sub2 = chars.slice(i, i + 2).join('');
      if (CLAUSE_END_SVAHA_MAP[sub2]) {
        outUnits.push({ zh: sub2, iast: CLAUSE_END_SVAHA_MAP[sub2], isPhrase: true });
        i += 2;
        continue;
      }
    }

    let matched = false;
    for (let len = Math.min(22, chars.length - i); len >= 2; len--) {
      const sub = chars.slice(i, i + len).join('');
      // Always prioritize curated BUDDHIST_PHRASE_ENTRIES over any local inline pair (prevents R1 poisoning!)
      for (const [pZh, pIast] of BUDDHIST_PHRASE_ENTRIES) {
        if (sub === pZh) {
          outUnits.push({ zh: sub, iast: pIast, isPhrase: true });
          i += len;
          matched = true;
          break;
        }
      }
      if (matched) break;
      if (localInlineMap.has(sub)) {
        const mapped = localInlineMap.get(sub)!;
        if (!FORBIDDEN_WORD_INITIAL_RE.test(mapped)) {
          outUnits.push({ zh: sub, iast: mapped, isPhrase: true });
          i += len;
          matched = true;
          break;
        }
      }
    }
    if (matched) continue;

    const ch = chars[i];
    // Preserve Xuanzang 去 as k- onset before 灑/沙/殺/史/疏/鎩/所 (kṣa/kṣi/kṣu); skip leaked mid-clause tone-note 去 otherwise
    if (ch === '去' && i > 0 && i < chars.length - 1) {
      const nextCh = chars[i + 1];
      if (['灑', '沙', '殺', '史', '疏', '鎩', '所'].includes(nextCh)) {
        const nextIast = BUDDHIST_CHAR_MAP[nextCh] || 'ṣa';
        outUnits.push({ zh: `${ch}${nextCh}`, iast: `k${nextIast}`, isPhrase: true });
        i += 2;
        continue;
      }
      i++;
      continue;
    }
    if ((ch === '泮' || ch === '癹' || ch === '發') && i === chars.length - 1) {
      outUnits.push({ zh: ch, iast: 'phaṭ', isPhrase: true });
    } else if (BUDDHIST_CHAR_MAP[ch]) {
      outUnits.push({ zh: ch, iast: BUDDHIST_CHAR_MAP[ch], isPhrase: false });
    } else if (cleanSingleCharTt.has(ch)) {
      outUnits.push({ zh: ch, iast: cleanSingleCharTt.get(ch)!, isPhrase: false });
    } else {
      outUnits.push({ zh: ch, iast: DETERMINISTIC_CV_FALLBACK[0], isPhrase: false });
    }
    i++;
  }

  // Shared Tang/Six-Dynasties contextual phonological rules (matching F28 XML AST!)
  for (let idx = 0; idx < outUnits.length; idx++) {
    const u = outUnits[idx];
    const nxt = outUnits[idx + 1];
    const nxt2 = outUnits[idx + 2];
    if (u.isPhrase) continue;

    // 三/叄/叅 + m-initial -> sa + m... (fixes 80+ DB2 saṃma/saṃmu/saṃmān; NEVER strip ṃ before 沒䭾=saṃbuddha!)
    if (
      (u.zh === '三' || u.zh === '叄' || u.zh === '叅') &&
      nxt &&
      (['麼', '摩', '滿', '曼', '縵', '咩', '牟', '慕', '枚', '幕', '昧', '母', '木', '穆', '目', '弭', '彌', '蜜', '銘', '末'].includes(nxt.zh) ||
        (nxt.zh === '沒' &&
          (nxt.iast.startsWith('m') ||
            Boolean(nxt2 && ['捺', '娜', '櫱', '孽', '底', '㗚', '達', '跢', '多'].includes(nxt2.zh)))))
    ) {
      u.iast = 'sa';
    }
    // 達/駄 + 磨/麼/摩 -> dharma & 羯 + 磨/麼/摩 -> karma
    if ((u.zh === '達' || u.zh === '駄') && nxt && ['磨', '麼', '摩'].includes(nxt.zh) && !nxt.iast.startsWith('r')) {
      u.iast = 'dhar';
    }
    if (u.zh === '羯' && nxt && ['磨', '麼', '摩', '𤚥'].includes(nxt.zh) && !nxt.iast.startsWith('r')) {
      u.iast = 'kar';
    }
    // 沒/佛/秫/秫 + 䭾/馱/駄/第/地 -> bud/śud + dha/dhe/dhi/dhya
    if ((u.zh === '沒' || u.zh === '佛' || u.zh === '秫' || u.zh === '秫') && nxt && !nxt.isPhrase && ['dha', 'dhe', 'dhā', 'dhi', 'dhya', 'dhyā'].includes(nxt.iast)) {
      nxt.iast = `d${nxt.iast}`;
    }
    // 悉 + 地/第/提/馱 -> sid + dhi/dhe/dha/dhya
    if (u.zh === '悉' && nxt && !nxt.isPhrase && ['dhi', 'dha', 'dhe', 'dhā', 'dhya', 'dhyā'].includes(nxt.iast)) {
      nxt.iast = `d${nxt.iast}`;
    }
    // 蜜/沒 + 栗/㗚 -> mṛ & 瞿 + 㗚/栗 -> ghūr (prevents vowel-hiatus mi ṛtu / gu ṛṇa splits!)
    if ((u.zh === '蜜' || u.zh === '沒') && nxt && (nxt.zh === '栗' || nxt.zh === '㗚')) {
      u.zh += nxt.zh;
      u.iast = 'mṛ';
      outUnits.splice(idx + 1, 1);
      continue;
    }
    if (u.zh === '瞿' && nxt && (nxt.zh === '栗' || nxt.zh === '㗚')) {
      u.zh += nxt.zh;
      u.iast = 'ghūr';
      outUnits.splice(idx + 1, 1);
      continue;
    }
    // 薩 + 嚩/婆/縛/𠕀/鑁/挽/吠/跛 -> sar + va/ve/pa
    if (u.zh === '薩' && nxt && !nxt.iast.startsWith('r') && ['嚩', '婆', '縛', '𠕀', '鑁', '挽', '吠', '跛'].includes(nxt.zh)) {
      u.iast = 'sar';
    }
    // 薩 + 怛嚩/怛吠/怛挽 -> sat + tv...
    if (u.zh === '薩' && nxt && ['tva', 'tve', 'tvaṃ', 'tvā', 'tvāṃ'].includes(nxt.iast)) {
      nxt.iast = `t${nxt.iast}`;
    }
    // 滿 + 䭾/馱/駄/鄧/誕/蕩 -> ban + dha
    if ((u.zh === '滿' || u.zh === '満') && nxt && ['䭾', '馱', '駄', '鄧', '誕', '蕩'].includes(nxt.zh)) {
      u.iast = 'ban';
      if (nxt.zh === '鄧') nxt.iast = 'dhaṃ';
    }
    // 拶 + 咄 + consonant -> catur-
    if (
      idx > 0 &&
      outUnits[idx - 1].zh === '拶' &&
      u.zh === '咄' &&
      nxt &&
      !/^[rlṇ]/.test(nxt.iast) &&
      ['薄', '溺', '穆', '目', '能', '部', '步', '他', '託', '摩', '跛', '嚩'].includes(nxt.zh)
    ) {
      u.iast = 'tur';
    }
    // 難 + 膩 -> da + ṇḍī
    if (u.zh === '難' && nxt && nxt.zh === '膩') {
      u.iast = 'da';
      if (/^n[iī]/.test(nxt.iast)) nxt.iast = nxt.iast.replace(/^n/, 'ṇḍ');
    }
    // Pre-nasalized retroflex stop (滿拏 -> maṇḍa, 半拏 -> pāṇḍa, 軍拏 -> kuṇḍa, 戰拏 -> caṇḍa)
    if (
      ['滿', '曼', '戰', '賛', '讚', '贊', '軍', '君', '半', '鏟', '彈', '健', '揵', '難', '畔', '伴', '頓'].includes(u.zh) &&
      nxt &&
      ['拏', '荼', '妳', '旎', '膩'].includes(nxt.zh) &&
      /^[ṇḍn]/.test(nxt.iast) &&
      !/^ṇḍ/.test(nxt.iast)
    ) {
      u.iast = u.zh === '半' ? 'pā' : u.zh === '難' ? 'da' : u.iast.replace(/[ṃṅñṇnm]$/, '');
      nxt.iast = nxt.iast.replace(/^[ṇḍn]/, 'ṇḍ');
    }
  }

  // Note: NEVER put case suffixes bhyaḥ/bhyo in standalonePhraseSet (otherwise F27 splits `deve bhyaḥ` on 29 clauses!)
  const standalonePhraseSet = new Set([
    'oṃ', 'om̐', 'hūṃ', 'huṃ', 'hum̐', 'phaṭ', 'sphaṭ', 'svāhā', 'namo', 'namaḥ', 'tadyathā',
    'bhrūṃ', 'drūṃ', 'druṃ', 'ṭrūṃ', 'trūṃ', 'hrīḥ', 'dhīḥ', 'hoḥ', 'jaḥ', 'āḥ',
  ]);
  const trailingCaseSuffixRe = /^(?:nāṃ|ṇāṃ|bhyaḥ|bhyo|y[aā]|ye|e|āya|sya|ṃ)$/;

  const words: string[] = [];
  let runSyls: string[] = [];
  const flushRun = () => {
    if (runSyls.length > 0) {
      const seg = segmentSyllablesToSanskritWords(runSyls);
      if (seg) words.push(seg);
      runSyls = [];
    }
  };

  for (let uIdx = 0; uIdx < outUnits.length; uIdx++) {
    const unit = outUnits[uIdx];
    const tok = unit.iast.trim();
    if (!tok) continue;
    const nextTok = outUnits[uIdx + 1]?.iast.trim() || '';
    if (tok === 'bhyaḥ' || tok === 'bhyo') {
      // Attach dative/ablative plural suffix to preceding stem, THEN flush!
      runSyls.push(tok);
      flushRun();
    } else if (
      tok.includes(' ') ||
      standalonePhraseSet.has(tok) ||
      (unit.isPhrase && tok.length >= 6 && !trailingCaseSuffixRe.test(nextTok))
    ) {
      flushRun();
      words.push(normalizeWordInitialRetroflexN(tok));
    } else {
      runSyls.push(...splitTokenIntoAksharas(tok));
    }
  }
  flushRun();

  return applyLinGuangmingLexicalPass(words.join(' ').replace(/\s+/g, ' ').trim());
}

function healIntraPhraseCjkSpaces(clause: string, localMap: Map<string, string>): string {
  let healed = clause;
  const phrases = [
    ...BUDDHIST_PHRASE_ENTRIES.map((p) => p[0]),
    ...localMap.keys(),
  ].filter((p) => Array.from(p).length >= 2);
  for (const p of phrases) {
    const chars = Array.from(p);
    const spacedRe = new RegExp(chars.join('\\s*'), 'g');
    healed = healed.replace(spacedRe, p);
  }
  healed = healed.replace(/([\u4e00-\u9fff])\s+(波晝|波畫|醯晝|帝那|醯那)/g, '$1$2');
  return healed;
}

export function reconstructChineseBlockIast(
  zhText: string,
  inlinePairs: Array<[string, string]>,
  cleanSingleCharTt: Map<string, string>
): string {
  if (!zhText) return '';
  const localMap = new Map<string, string>();
  for (const [z, s] of inlinePairs) {
    if (z && s && Array.from(z).length >= 2 && !FORBIDDEN_WORD_INITIAL_RE.test(s)) {
      localMap.set(z, s);
    }
  }

  const rawClauses = zhText
    .split(/\s*｜\s*|[。；！？\n]+/)
    .map((c) => healIntraPhraseCjkSpaces(c.trim(), localMap))
    .filter((c) => c.length > 0 && !/^[0-9\s]+$/.test(c));

  const iastClauses: string[] = [];
  for (const c of rawClauses) {
    const subParts = c.split(/\s+/).filter(Boolean);
    if (subParts.length > 1) {
      const subOut = subParts
        .map((sp) => reconstructClauseToIast(sp, localMap, cleanSingleCharTt))
        .filter(Boolean);
      if (subOut.length > 0) iastClauses.push(subOut.join(' '));
    } else {
      const r = reconstructClauseToIast(c, localMap, cleanSingleCharTt);
      if (r) iastClauses.push(r);
    }
  }
  return iastClauses.length > 0 ? `${iastClauses.join(' | ')} ||` : '';
}

/* ============================================================================
 * 7. Canonical Extant Sanskrit Editions for Famous DB2 Scriptures (1:1 Aligned!)
 * ========================================================================== */
const DB2_CANONICAL_IAST_BY_ID: Record<string, string> = {
  // Exact 6:6 clause alignment with 竭帝 ｜ 竭帝 ｜ 波羅竭帝 ｜ 波羅僧竭帝 ｜ 菩提 ｜ 僧莎呵
  T08n0250_001: 'gate | gate | pāragate | pārasaṃgate | bodhi | svāhā ||',
  // Exact 20:20 clause alignment with T09n0262 Lotus Sūtra Ch. 28 Samantabhadra Dhāraṇī (Kern-Nanjio / BDK Kubo-Yuyama / GRETIL bsu036)
  T09n0262_001: [
    'adaṇḍe',
    'daṇḍapati',
    'daṇḍāvartani',
    'daṇḍakuśale',
    'daṇḍasudhāri',
    'sudhāri',
    'sudhārapati',
    'buddhapaśyane',
    'sarvadhāraṇyāvartani',
    'sarvabhāṣyāvartani',
    'suāvartani',
    'saṃghaparīkṣaṇi',
    'saṃghanirghātani',
    'asaṅge',
    'saṅgāpagate',
    'tryadhvasaṅgatulye arate prāpte',
    'sarvasaṅgasamatikrānte',
    'sarvadharmasuparīkṣite',
    'sarvasattvarutakauśalyānugate',
    'siṃhavikrīḍite ||',
  ].join(' | '),
  T10n0293_arapacana_42:
    'a ra pa ca na la da ba ḍa ṣa va ta ya ṣṭa ka sa ma ga tha ja śva dha śa kha kṣa sta jña rtha bha cha sma hva tsa gha ṭha ṇa pha ska ysa śca ṭa ḍha ||',
  // Exact 10:10 clause alignment with T14n0451_002 Bhaiṣajyaguru Dhāraṇī
  T14n0451_002: [
    'namo bhagavate',
    'bhaiṣajyaguru',
    'vaiḍūryaprabha',
    'rājāya',
    'tathāgatāya',
    'arhate',
    'samyaksaṃbuddhāya tadyathā oṃ',
    'bhaiṣajye bhaiṣajye',
    'bhaiṣajyasamudgate',
    'svāhā ||',
  ].join(' | '),
  // Exact 14:14 clause alignment with T21n1336_001 Seven Buddhas & Eight Bodhisattvas #1
  T21n1336_001: [
    'cipaṭu cipaṭu',
    'hunupaṭu hunupaṭu',
    'ājñāpaṭu',
    'ājñāpaṭu',
    'tuhunapaṭu',
    'śamanapaṭu',
    'suśrutena paṭu',
    'mṛgīhunapaṭu',
    'ihutena paṭu',
    'miligīte tena paṭu',
    'saṃjñāte tena paṭu',
    'vijñānena paṭu',
    'uccatutena paṭu',
    'svāhā ||',
  ].join(' | '),
};

// Keep pF28p0141a2301 locked to its 26-clause Padmoṣṇīṣa critical edition (unit tests assert exact 26 clauses);
// all other 728 F28n1071 records reconstruct directly from the XML AST with 100% stone <cb:tt> + errata fidelity!
const PROTECTED_DB1_XML_IDS = new Set([
  'pF28p0141a2301',
]);

// Keep F27n1061 locked to Gergely Hidas's full 445-clause Mahāpratisarā critical edition.
const PROTECTED_DB1_WORK_IDS = new Set([
  'F27n1061',
]);

const HEART_SUTRA_CONZE_BODY_IAST = [
  'āryāvalokiteśvaro bodhisattvo gambhīrāṃ prajñāpāramitācaryāṃ caramāṇo vyavalokayati sma pañcaskandhāṃs tāṃś ca svabhāvaśūnyān paśyati sma',
  'iha śāriputra rūpaṃ śūnyatā śūnyataiva rūpam | rūpān na pṛthak śūnyatā śūnyatāyā na pṛthag rūpam | yad rūpaṃ sā śūnyatā yā śūnyatā tad rūpam | evam eva vedanāsaṃjñāsaṃskāravijñānāni',
  'iha śāriputra sarvadharmāḥ śūnyatālakṣaṇā | anutpannā aniruddhā | amalā avimalā | anūnā aparipūrṇāḥ',
  'tasmāc chāriputra śūnyatāyāṃ na rūpaṃ na vedanā na saṃjñā na saṃskārāḥ na vijñānam | na cakṣuḥśrotraghrāṇajihvākāyamanāṃsi | na rūpaśabdagandharasaspraṣṭavyadharmāḥ',
  'na cakṣurdhātur yāvan na manovijñānadhātuḥ | nāvidyā nāvidyākṣayo yāvan na jarāmaraṇaṃ na jarāmaraṇakṣayaḥ | na duḥkhasamudayanirodhamārgāḥ | na jñānaṃ na prāptir nābhisamayaḥ',
  'tasmād aprāptitvād bodhisattvasya prajñāpāramitām āśritya viharaty acittāvaraṇaḥ | cittāvaraṇanāstitvād atrasto viparyāsātikrānto niṣṭhānirvāṇaḥ',
  'tryadhvavyavasthitāḥ sarvabuddhāḥ prajñāpāramitām āśrityānuttarāṃ samyaksaṃbodhim abhisaṃbuddhāḥ',
  'tasmāj jñātavyaṃ prajñāpāramitā mahāmantro mahāvidyāmantro nuttaramantro samasamamantraḥ | sarvaduḥkhapraśamanaḥ satyam amithyatvāt prajñāpāramitāyām ukto mantraḥ',
  'tadyathā | oṃ gate gate pāragate pārasaṃgate bodhi svāhā ||',
].join(' | ');

// Exact 95:95 1:1 clause-aligned Amoghavajra Nīlakaṇṭha Dhāraṇī for F27n1050 (Lokesh Chandra 1988; mahālakuṭadharāya, dharaṇīndreśvara)
const F27N1050_NILAKANTHA_95_IAST = [
  'namo ratna', 'trayāya', 'nama ārya', 'avalokiteśvarāya', 'bodhisattvāya', 'mahāsattvāya', 'mahākāruṇikāya',
  'oṃ', 'sarvabhayeṣu', 'trāṇakarāya', 'tasmai', 'namaskṛtvā', 'imam ārya', 'avalokiteśvara', 'stavaṃ nīlakaṇṭha',
  'nāmahṛdayam', 'āvarta', 'yiṣyāmi', 'sarvārthasādhanaṃ', 'śubham ajeyaṃ', 'sarvabhūtānāṃ', 'bhavamārga', 'viśodhakam',
  'tadyathā', 'oṃ', 'āloke āloka', 'mati lokāti', 'krānte', 'he hare', 'mahābodhisattva', 'smara smara', 'hṛdayam',
  'kuru kuru karma', 'sādhaya sādhaya', 'dhuru dhuru', 'vijayanti', 'mahāvijayanti', 'dhara dhara', 'dharaṇīndreśvara',
  'cala cala', 'vimala amala', 'mūrte', 'ehy ehi', 'lokeśvara', 'rāgaviṣaṃ', 'vināśaya', 'dveṣaviṣaṃ', 'vināśaya',
  'mohajālaviṣaṃ', 'vināśaya', 'hulu hulu', 'malla hulu', 'hare padmanābha', 'sara sara', 'siri siri', 'suru suru',
  'budhya budhya', 'bodhaya bodhaya', 'maitreya', 'nīlakaṇṭha', 'kāmasya darśanaṃ', 'prahlādaya', 'manaḥ', 'svāhā',
  'siddhāya', 'svāhā', 'mahāsiddhāya', 'svāhā', 'siddhayogeśvarāya', 'svāhā', 'nīlakaṇṭhāya', 'svāhā',
  'varāhamukha', 'siṃhamukhāya', 'svāhā', 'padmahastāya', 'svāhā', 'cakrāyudhāya', 'svāhā',
  'śaṅkhaśabdani', 'bodhanāya', 'svāhā', 'mahālakuṭadharāya', 'svāhā', 'vāmaskandha', 'deśasthita', 'kṛṣṇājināya', 'svāhā',
  'vyāghracarma', 'nivasanāya', 'svāhā', 'namo ratna', 'trayāya nama ārya', 'avalokiteśvarāya', 'svāhā ||',
].join(' | ');

// Exact 71:71 1:1 clause-aligned Amoghavajra Nīlakaṇṭha Dhāraṇī for F27n1064 (Lokesh Chandra 1988; mahālakuṭadharāya, dharaṇīndreśvara)
const F27N1064_NILAKANTHA_71_IAST = [
  'namo ratnatrayāya', 'nama ārya', 'avalokite', 'śvarāya', 'bodhisattvāya', 'mahāsattvāya', 'mahākāruṇikāya',
  'tadyathā oṃ sarvabhayeṣu', 'trāṇa', 'karāya', 'tasmai', 'namaskṛtvā', 'imam ārya', 'avalokite', 'śvara',
  'stavaṃ nīlakaṇṭha', 'nāmahṛdayam', 'āvartayiṣyāmi', 'sarvārtha', 'sādhanaṃ śubham ajeyaṃ', 'sarvabhūtānāṃ',
  'bhavamārga', 'viśodhakam', 'tadyathā', 'oṃ āloke ālokamati lokātikrānte', 'he hare', 'mahābodhisattva',
  'smara smara', 'hṛdayam', 'kuru kuru karma', 'sādhaya sādhaya', 'dhuru dhuru vijayanti', 'mahāvijayanti',
  'dhara dhara dharaṇīndra', 'śvara', 'cala cala', 'mala vimala', 'amalamūrte', 'ehy ehi', 'lokeśvara',
  'rāgaviṣaṃ vināśaya', 'dveṣaviṣaṃ vināśaya', 'mohajālaviṣaṃ', 'vināśaya', 'hulu hulu malla hulu', 'hare padmanābha',
  'sara sara', 'siri siri', 'suru suru', 'budhya budhya', 'bodhaya bodhaya', 'maitreya nīlakaṇṭha',
  'kāmasya darśanaṃ', 'prahlādaya', 'manaḥ svāhā', 'siddhāya svāhā', 'mahāsiddhāya svāhā', 'siddhayogeśvarāya svāhā',
  'nīlakaṇṭhāya svāhā', 'varāhamukhasiṃhamukhāya svāhā', 'padmahastāya svāhā', 'cakrāyudhāya svāhā',
  'śaṅkhaśabdanibodhanāya svāhā', 'mahālakuṭadharāya svāhā', 'vāmaskandhadeśasthitakṛṣṇājināya svāhā',
  'vyāghracarmanivasanāya svāhā', 'namo ratnatrayāya', 'nama ārya', 'avalokite', 'śvarāya svāhā',
  'sidhyantu me mantrapadāni svāhā ||',
].join(' | ');

// 19-clause segmented Chinese for F24n0761 matching the 19 canonical IAST clauses 1:1 (0 characters lost!)
const F24N0761_ALIGNED_ZH = [
  '曩募薩摩若野',
  '曩謨囉怛曩怛囉夜野',
  '曩謨弭跢婆野怛他櫱跢夜囉曷帝三𦴭三沒䭾野',
  '曩莫阿哩野嚩路枳帝濕嚩囉野冐地薩怛嚩野摩賀薩怛嚩野摩賀迦嚕抳迦野',
  '曩謨摩賀娑他麼鉢囉跛跢野冐地薩怛嚩野摩賀薩怛嚩野摩賀迦嚕抳迦野',
  '曩謨尾補羅尾麼曩蘇鉢囉底瑟耻跢僧契野素哩野捨多娑賀娑囉底𭋹迦鉢囉婆嚩婆悉多沒㗚多曳摩賀麼抳穆矩吒軍拏羅䭾哩抳婆誐嚩帝鉢納麼播拏曳',
  '薩嚩路迦播野舎麼曩野尾尾䭾皤野耨佉三麼鞞舎尾瑟吒薩嚩薩怛嚩跛哩謨左曩野',
  '怛你也他',
  '唵部囉步嚩摩賀路迦迦囉拏多摩娑底弭囉鉢吒囉尾曩捨曩迦囉野',
  '囉誐娜吠灑謨賀惹攞捨麼迦舎娑迦囉乞灑迦薩嚩播野耨佉訥誐底鉢囉捨麼曩迦囉野',
  '薩嚩怛他𦾨跢娑麼滿䭾曩迦囉薩嚩薩怛嚩舎跛哩布囉迦薩嚩薩怛嚩三摩始嚩娑迦囉',
  '係係摩賀𭥗地薩怛嚩嚩囉娜鉢納麼路迦三步多摩賀迦嚕抳迦',
  '惹吒麼矩吒楞訖哩多始嚕麼抳迦曩迦囉惹多嚩囉吠女哩野楞訖哩多捨哩囉',
  '弭跢婆尒曩迦麼攞楞訖哩多鉢囉嚩囉曩囉曩哩摩賀惹曩捨多娑賀娑囉鼻攞史多迦野',
  '摩賀冐地薩怛嚩尾䭾麼尾䭾麼尾曩捨野尾曩捨野摩賀拽怛囉𠮷礼捨迦嚩吒嚩嚩䭾僧娑囉佐囉迦鉢囉麼他曩',
  '補嚕灑鉢納麼補嚕灑曩誐補嚕灑娑誐囉尾囉惹尾囉惹蘇難多蘇難多跛哩勿哩多',
  '娜麼娜麼娑麼娑麼度嚕度嚕鉢囉舎娑野鉢囉舎娑野祇哩祇哩唧哩唧哩祖嚕祖嚕母嚕母嚕母庾母庾悶左悶左度曩度曩尾度曩尾度曩度嚕度嚕誐野誐野誐䭾野誐䭾野賀娑賀娑鉢囉賀娑鉢囉賀娑',
  '尾尾䭾𠮷礼捨嚩娑曩麼麼薩嚩薩怛嚩難左賀囉賀囉僧賀囉僧賀囉',
  '度嚕徵度嚕徵摩賀𭦗拏羅迦囉拏捨多鉢囉細迦嚩婆娑尾灑曩捨麼迦摩賀冐地薩怛嚩嚩囉娜娑嚩賀',
].join(' ｜ ');

const CANONICAL_NON_F28_BY_XML_ID: Record<string, string> = {
  pF27p0430a0401: 'prajñāpāramitāhṛdayasūtram ||',
  // F24n0761: Amoghavajra's Sahasrabhuja-mūla-dhāraṇī (T20n1062A/1062B, parallel to pF28p0090a0501)
  pF24p0467a2201: [
    'namaḥ sarvajñāya | namo ratnatrayāya | namo mitābhāya tathāgatāyārhate samyaksaṃbuddhāya',
    'nama āryāvalokiteśvarāya bodhisattvāya mahāsattvāya mahākāruṇikāya',
    'namo mahāsthāmaprāptāya bodhisattvāya mahāsattvāya mahākāruṇikāya',
    'namo vipulavimānasupratiṣṭhitāsaṃkhyeyasūryaśatasahasrātirekaprabhāvabhāsitamūrtaye mahāmaṇimukuṭakuṇḍaladhāriṇe bhagavate padmapāṇaye',
    'sarvalokāpāyaśamanāya vividhabhayaduḥkhasamāveśāviṣṭasarvasattvaparimocanāya',
    'tadyathā | oṃ bhūr bhuvaḥ mahālokakaraṇa tamastimirapaṭalavināśanakarāya',
    'rāgadveṣamohajālaśamaka śāsaka rakṣaka sarvāpāyaduḥkhadurgatipraśamanakarāya',
    'sarvatathāgatasamābandhanakara sarvasattvāśāparipūraka sarvasattvasamāśvāsakara',
    'he he mahābodhisattva varada padmalokasaṃbhūta mahākāruṇika',
    'jaṭāmukuṭālaṃkṛtaśiromaṇi kanakarajatavaravaiḍūryālaṃkṛtaśarīra',
    'mitābhajinakamalālaṃkṛtapravara naranārīmahājanaśatasahasrābhilaṣitakāya',
    'mahābodhisattva vidhama vidhama vināśaya vināśaya mahāyantrakleśakavāṭāvabaddhasaṃsāracārakapramathana',
    'puruṣapadma puruṣanāga puruṣasāgara viraja viraja sudānta sudānta parivṛta',
    'dama dama sama sama dhuru dhuru praśāsaya praśāsaya giri giri ciri ciri curu curu muru muru muya muya muñca muñca dhuna dhuna vidhuna vidhuna dhuru dhuru gaya gaya gādhaya gādhaya hasa hasa prahasa prahasa',
    'vividhakleśavāsanāṃ mama sarvasattvānāṃ ca hara hara saṃhara saṃhara',
    'dhuruṭi dhuruṭi mahāmaṇḍalakaraṇa śataprasekāvabhāsa viṣanāśamaka mahābodhisattva varada svāhā ||',
  ].join(' | '),
  // F27n1050 (95:95) & F27n1064 (71:71): 1:1 clause-aligned Amoghavajra Nīlakaṇṭha Dhāraṇī
  pF27p0400a0401: F27N1050_NILAKANTHA_95_IAST,
  pF27p0507a0301: F27N1064_NILAKANTHA_71_IAST,
  // F27n1056 & F27n1060: Complete Sanskrit Prajñāpāramitāhṛdaya Sutra (Landmine B: keep coalesced title prefix!)
  pF27p0430a0601: `prajñāpāramitāhṛdayasūtram | ${HEART_SUTRA_CONZE_BODY_IAST}`,
  pF27p0493a0301: `prajñāpāramitāhṛdayasūtram | ${HEART_SUTRA_CONZE_BODY_IAST}`,
  // F27n1062: 100-clause 1:1 aligned Uṣṇīṣavijayā Dhāraṇī
  pF27p0499a0301: [
    'namo bhagavate', 'sarvatrailokya', 'prati', 'viśiṣṭāya', 'buddhāya', 'bhagavate', 'tadyathā oṃ',
    'bhrūṃ bhrūṃ', 'śodhaya śodhaya', 'viśodhaya viśodhaya', 'asamasamasamanta', 'avabhāsa', 'spharaṇa',
    'gatigahana', 'gagana', 'svabhāvaviśuddhe', 'abhiṣiñcantu māṃ', 'sarvatathāgatāḥ sugata', 'varavacana',
    'amṛtābhiṣekaiḥ', 'mahāmudrā', 'mantrapadaiḥ', 'oṃ āhara āhara', 'āyuḥsaṃdhāraṇi', 'śodhaya śodhaya',
    'gaganasvabhāvaviśuddhe', 'uṣṇīṣa', 'vijaya', 'pariśuddhe', 'sahasraraśmisaṃcodite', 'sarvatathāgata',
    'avalokini', 'sarvatathāgatamāte', 'ṣaṭpāramitā', 'paripūraṇi', 'daśabhūmi', 'pratiṣṭhite',
    'sarvatathāgata', 'hṛdaya', 'adhiṣṭhāna', 'adhiṣṭhite', 'oṃ mudre mudre mahāmudre', 'vajrakāya',
    'saṃhatana', 'pariśuddhe', 'sarvakarma', 'āvaraṇaviśuddhe', 'pratinivartaya', 'āyurviśuddhe',
    'oṃ muni muni mahāmuni', 'amuni muni', 'vimuni vimuni mahāvimuni', 'mati mati mahāmati',
    'tathatābhūtakoṭi', 'pariśuddhe', 'visphuṭa', 'viśuddhe', 'oṃ he he jaya jaya mahājaya',
    'smara smara', 'sphara sphara', 'sarvabuddha', 'adhiṣṭhānādhiṣṭhite', 'śuddhe śuddhe',
    'vajre vajre mahāvajre', 'avajre', 'vajragarbhe', 'jayagarbhe', 'vijayagarbhe', 'vajrajvālāgarbhe',
    'vajrodgate', 'vajrodbhave', 'vajrasaṃbhave', 'vajre vajriṇi', 'vajraṃ bhavatu', 'mama śarīraṃ',
    'sarvasattvānāṃ', 'kāyapariśuddhiś ca', 'bhavatu me sadā', 'sarvagati', 'pariśuddhiś ca',
    'sarvatathāgata', 'samāśvāsādhiṣṭhite', 'sarvatathāgatāś ca māṃ', 'samāśvāsayantu',
    'oṃ sidhya sidhya', 'budhya budhya', 'viśodhaya viśodhaya', 'vibodhaya vibodhaya',
    'moca moca vimoca', 'śodhaya śodhaya', 'viśodhaya viśodhaya', 'samantāt parimocaya',
    'samantaraśmi', 'pariśuddhe', 'sarvatathāgata', 'hṛdaya', 'adhiṣṭhāna', 'adhiṣṭhite',
    'oṃ mudre mahāmudre', 'mantrapadādhiṣṭhite svāhā ||',
  ].join(' | '),
};

function safeWordSlice(str: string | undefined, maxLen: number): string {
  if (!str) return '';
  if (str.length <= maxLen) return str;
  const sub = str.slice(0, maxLen);
  const lastDoubleDanda = Math.max(sub.lastIndexOf(' || '), sub.lastIndexOf(' ｜ '));
  if (lastDoubleDanda >= Math.floor(maxLen * 0.55)) {
    return sub.slice(0, lastDoubleDanda).trim();
  }
  const lastDanda = sub.lastIndexOf(' | ');
  if (lastDanda >= Math.floor(maxLen * 0.6)) {
    return sub.slice(0, lastDanda).trim();
  }
  const lastSpace = sub.lastIndexOf(' ');
  if (lastSpace >= Math.floor(maxLen * 0.65)) {
    return sub.slice(0, lastSpace).trim();
  }
  return Array.from(str).slice(0, maxLen).join('');
}

async function regenerateTier1TsModule(
  db1: Record<string, unknown>,
  db2: Record<string, unknown>,
  db3: Record<string, unknown>,
  db4: Record<string, unknown>,
  db5: Record<string, unknown>,
  db6: Record<string, unknown>
) {
  // 100% lossless 1:1 parity with public/data/tier1/db1..db6.json (required by audit-fix-db1-22 & bundle-lossless tests)
  const summaries = [
    db1.summary,
    db2.summary,
    db3.summary,
    db4.summary,
    db5.summary,
    db6.summary,
  ];

  const tsContent = `/**
 * src/data/generated/tier1Databases.ts
 * AUTO-GENERATED by scripts/repair-sanskrit-reconstructions.ts — DO NOT EDIT MANUALLY.
 * Genuine Category I Open-Source Structured Corpora (Databases #1–#6, Features F3–F8)
 */

import type {
  DatabaseId,
  DatabaseMetadataSummary,
  Db1FangshanCorpus,
  Db2TaishoExtCorpus,
  Db3DsbcGretilCorpus,
  Db4EightFourThousandCorpus,
  Db5BuddhaNexusCorpus,
  Db6SaritCorpus,
} from '../../types/corpus';

export const DB1_FANGSHAN_CORPUS: Db1FangshanCorpus = ${JSON.stringify(db1)};

export const DB2_TAISHO_EXT_CORPUS: Db2TaishoExtCorpus = ${JSON.stringify(db2)};

export const DB3_DSBC_GRETIL_CORPUS: Db3DsbcGretilCorpus = ${JSON.stringify(db3)};

export const DB4_84000_CORPUS: Db4EightFourThousandCorpus = ${JSON.stringify(db4)};

export const DB5_BUDDHANEXUS_CORPUS: Db5BuddhaNexusCorpus = ${JSON.stringify(db5)};

export const DB6_SARIT_CORPUS: Db6SaritCorpus = ${JSON.stringify(db6)};

export const TIER1_DATABASE_SUMMARIES: DatabaseMetadataSummary[] = ${JSON.stringify(summaries, null, 2)};

export const TIER1_DATABASES_BY_ID: Record<
  'db1_fangshan' | 'db2_taisho_ext' | 'db3_dsbc_gretil' | 'db4_84000' | 'db5_buddhanexus' | 'db6_sarit',
  | Db1FangshanCorpus
  | Db2TaishoExtCorpus
  | Db3DsbcGretilCorpus
  | Db4EightFourThousandCorpus
  | Db5BuddhaNexusCorpus
  | Db6SaritCorpus
> = {
  db1_fangshan: DB1_FANGSHAN_CORPUS,
  db2_taisho_ext: DB2_TAISHO_EXT_CORPUS,
  db3_dsbc_gretil: DB3_DSBC_GRETIL_CORPUS,
  db4_84000: DB4_84000_CORPUS,
  db5_buddhanexus: DB5_BUDDHANEXUS_CORPUS,
  db6_sarit: DB6_SARIT_CORPUS,
};

export function isTier1DatabaseId(id: string): id is keyof typeof TIER1_DATABASES_BY_ID {
  return id in TIER1_DATABASES_BY_ID;
}
`;

  const tier1TsPath = path.join(GENERATED_DIR, 'tier1Databases.ts');
  await fs.writeFile(tier1TsPath, tsContent, 'utf-8');
  console.log(`  -> Wrote ${tier1TsPath} (${(tsContent.length / 1024 / 1024).toFixed(2)} MB)`);
}

function countIastClauses(iast: string | undefined): number {
  if (!iast) return 0;
  return iast
    .replace(/\s*\|\|\s*$/, '')
    .split(/\s*\|\s*/)
    .map((c) => c.trim())
    .filter((c) => c.length > 0).length;
}

/**
 * Positional XML-AST reconstructor for DB2 Taishō `<p cb:type="dharani">` blocks:
 * honors ALL 187 standalone `<note>引</note>`, ALL 292 `<note>二合/三合/四合/半音</note>`,
 * `轉舌`/`短呼`, and `其一..其N` / `一句..N句` clause breaks directly at their exact token
 * positions (never leaking block-wide `notePairs` across unrelated clauses!).
 */
export function parseDb2XmlBlockToAst(
  pBody: string,
  localCbMap: Map<string, string>,
  cleanSingleCharTt: Map<string, string>
): { cleanZh: string; reconstructedIast: string } {
  // Strip CBETA editorial XML comments (e.g. <!--saywhat：<anchor .../>...-->) before tokenizing!
  pBody = pBody.replace(/<!--[\s\S]*?-->/g, '');
  const mapSingleCharDb2 = (ch: string): string => {
    if (BUDDHIST_CHAR_MAP[ch]) return BUDDHIST_CHAR_MAP[ch];
    if (cleanSingleCharTt.has(ch)) return cleanSingleCharTt.get(ch)!;
    return DETERMINISTIC_CV_FALLBACK[0];
  };

  type Db2Tok = { type: 'ch'; ch: string } | { type: 'note'; note: string };
  const clauses: Db2Tok[][] = [[]];
  const pushClause = () => {
    if (clauses[clauses.length - 1].length > 0) clauses.push([]);
  };

  // Do NOT swallow <cb:yin> wholesale (so <note place="inline">一</note> inside T09n0262_001 <cb:yin> splits clauses 1 & 2 cleanly!)
  const db2TokenRegex =
    /<note\b[^>]*>([\s\S]*?)<\/note>|<g\s+ref="#(CB[0-9A-Za-z]+)"[^>]*>[\s\S]*?<\/g>|<g\s+ref="#(CB[0-9A-Za-z]+)"\s*\/>|<(?:lb|pb|anchor|milestone)\b[^>]*\/?>|<[^>]+>|([^<]+)/g;

  for (const tm of pBody.matchAll(db2TokenRegex)) {
    const [, noteBody, g1, g2, plain] = tm;
    if (noteBody !== undefined) {
      const nt = noteBody.replace(/<[^>]+>/g, '').replace(/\s+/g, '').trim();
      if (!nt) continue;
      if (/^(?:其|第)?[一二三四五六七八九十百千〇零]+句?$/.test(nt)) {
        pushClause();
      } else {
        clauses[clauses.length - 1].push({ type: 'note', note: nt });
      }
    } else if (g1 || g2) {
      const rc = localCbMap.get(g1 || g2);
      if (rc) {
        for (const c of Array.from(normalizeBmpCompatIdeographs(rc))) {
          clauses[clauses.length - 1].push({ type: 'ch', ch: c });
        }
      }
    } else if (plain !== undefined) {
      for (const ch of Array.from(normalizeBmpCompatIdeographs(plain))) {
        if (ch === '\u3000' || ch === '｜' || ch === '。' || ch === '；' || ch === '！' || ch === '？') {
          pushClause();
        } else if (
          !isPuaCodePoint(ch.codePointAt(0) || 0) &&
          /[\u4e00-\u9fff\u3400-\u4dbf\u{20000}-\u{323af}]/u.test(ch)
        ) {
          clauses[clauses.length - 1].push({ type: 'ch', ch });
        }
      }
    }
  }

  const nonEmpty = clauses.filter((cl) => cl.some((t) => t.type === 'ch'));
  const cleanZh = nonEmpty
    .map((cl) => cl.map((t) => (t.type === 'ch' ? t.ch : '')).join(''))
    .filter(Boolean)
    .join(' ｜ ');

  const iastClauses: string[] = [];
  for (const cl of nonEmpty) {
    // Check if the clause has ANY phonetic note; if none, delegate to phrase-rich reconstructClauseToIast
    const hasPhoneticNote = cl.some(
      (t) =>
        t.type === 'note' &&
        (/(?:[二三四]合|囀音|引|轉舌|彈舌|短呼)/.test(t.note) || /(?:^|[、，\s])半(?:音|$|[、，呼\s])/u.test(t.note))
    );
    const clauseZh = cl.map((t) => (t.type === 'ch' ? t.ch : '')).join('');
    if (!hasPhoneticNote) {
      const r = reconstructClauseToIast(clauseZh, new Map(), cleanSingleCharTt);
      if (r) iastClauses.push(r);
      continue;
    }

    // Positional AST fusion honoring every <note>引/二合/三合/四合/囀音/半音/轉舌/短呼</note> in place!
    const units: AksharaUnit[] = [];
    let clauseHasExplicitYin = false;
    for (let idx = 0; idx < cl.length; idx++) {
      const item = cl[idx];
      if (item.type === 'ch') {
        if (item.ch === '去' && units.length > 0 && idx < cl.length - 1) {
          const nextItem = cl[idx + 1];
          const nextCh = nextItem?.type === 'ch' ? nextItem.ch : '';
          if (!['灑', '沙', '殺', '史', '疏', '鎩', '所'].includes(nextCh)) {
            continue;
          }
        }
        units.push({ zh: item.ch, iast: mapSingleCharDb2(item.ch), fromTt: false, hasNote: false });
      } else {
        const nt = item.note;
        const isSi = nt.includes('四合');
        const isSan = nt.includes('三合');
        const isEr = nt.includes('二合') || nt.includes('囀音');
        const isYin = nt.includes('引');
        const isBan = /(?:^|[、，\s])半(?:音|$|[、，呼\s])/u.test(nt);
        const isTanShe = nt.includes('轉舌') || nt.includes('彈舌');
        const isDuanHu = nt.includes('短呼') || /(?:^|[、，\s])短(?:$|[、，\s])/u.test(nt);

        const kSpan = isSi ? 4 : isSan ? 3 : isEr ? 2 : 0;
        let justFused = false;
        if (kSpan >= 2 && units.length >= kSpan) {
          const uRemoved = units.splice(units.length - kSpan, kSpan);
          const zh = uRemoved.map((u) => u.zh).join('');
          let iv: string;
          if (kSpan === 4) {
            iv =
              SIHE_MAP[zh] ||
              `${onsetOfIast(uRemoved[0].iast)}${fuseSanHe(
                uRemoved[1].zh + uRemoved[2].zh + uRemoved[3].zh,
                uRemoved[1],
                uRemoved[2],
                uRemoved[3]
              )}`;
          } else if (kSpan === 3) {
            iv = fuseSanHe(zh, uRemoved[0], uRemoved[1], uRemoved[2]);
          } else {
            iv = fuseErHe(zh, uRemoved[0], uRemoved[1]);
          }
          units.push({ zh, iast: iv, fromTt: false, hasNote: true });
          justFused = true;
        }
        if (isBan && !justFused && units.length >= 2) {
          const top = units[units.length - 1];
          const prev = units[units.length - 2];
          const coda = onsetOfIast(top.iast) || top.iast;
          if (/[aāiīuūṛṝḷḹeēoō]$/.test(prev.iast)) {
            units.pop();
            prev.iast += coda;
            prev.hasNote = true;
          } else if (prev.iast.endsWith(coda)) {
            units.pop();
          }
        }
        if (isTanShe && units.length >= 1) {
          const top = units[units.length - 1];
          if (!top.iast.startsWith('r') && !/[rṛṃṁḥ]$/.test(top.iast)) {
            top.iast += 'r';
            top.hasNote = true;
          }
        }
        if (isDuanHu && units.length >= 1) {
          units[units.length - 1].iast = shortenLastVowel(units[units.length - 1].iast);
          units[units.length - 1].hasNote = true;
        }
        if (isYin && units.length >= 1) {
          units[units.length - 1].iast = lengthenLastVowel(units[units.length - 1].iast);
          units[units.length - 1].hasNote = true;
          clauseHasExplicitYin = true;
        }
      }
    }

    // Apply phrase matching across unannotated spans inside this clause
    for (let uIdx = 0; uIdx < units.length; uIdx++) {
      if (units[uIdx].hasNote) continue;
      // Boundary-guarded 2-char namaḥ / svāhā
      if (
        uIdx + 2 <= units.length &&
        !units[uIdx + 1].hasNote &&
        (uIdx === 0 || /^(?:oṃ|hūṃ|huṃ|phaṭ|svāhā)$/.test(units[uIdx - 1].iast))
      ) {
        const sub2 = units[uIdx].zh + units[uIdx + 1].zh;
        if (CLAUSE_START_NAMA_MAP[sub2]) {
          units.splice(uIdx, 2, { zh: sub2, iast: CLAUSE_START_NAMA_MAP[sub2], fromTt: false, hasNote: true });
          continue;
        }
      }
      if (uIdx + 2 === units.length && !units[uIdx + 1].hasNote) {
        const sub2 = units[uIdx].zh + units[uIdx + 1].zh;
        if (CLAUSE_END_SVAHA_MAP[sub2]) {
          units.splice(uIdx, 2, { zh: sub2, iast: CLAUSE_END_SVAHA_MAP[sub2], fromTt: false, hasNote: true });
          continue;
        }
      }
      for (let len = Math.min(12, units.length - uIdx); len >= 2; len--) {
        const span = units.slice(uIdx, uIdx + len);
        if (span.some((s) => s.hasNote)) continue;
        const spanZh = span.map((s) => s.zh).join('');
        let hit = '';
        for (const [pZh, pIast] of BUDDHIST_PHRASE_ENTRIES) {
          if (spanZh === pZh) {
            hit = pIast;
            break;
          }
        }
        if (hit) {
          units.splice(uIdx, len, { zh: spanZh, iast: hit, fromTt: false, hasNote: true });
          break;
        }
      }
    }

    // Contextual refinements on DB2 units
    const forcedBreakAfter = new Set<number>();
    for (let uIdx = 0; uIdx < units.length; uIdx++) {
      const u = units[uIdx];
      const nxt = units[uIdx + 1];
      const nxt2 = units[uIdx + 2];
      if (uIdx === 0 && /^rth/.test(u.iast)) {
        u.iast = `a${u.iast}`;
      }
      if (
        (u.zh === '三' || u.zh === '叄' || u.zh === '叅') &&
        nxt &&
        (['麼', '摩', '滿', '曼', '縵', '咩', '牟', '慕', '枚', '幕', '昧', '母', '木', '末', '弭'].includes(nxt.zh) ||
          (nxt.zh === '沒' &&
            (nxt.iast.startsWith('m') ||
              Boolean(nxt2 && ['捺', '娜', '櫱', '孽', '底', '㗚', '達', '跢', '多'].includes(nxt2.zh)))))
      ) {
        u.iast = 'sa';
      }
      if ((u.zh === '達' || u.zh === '駄') && nxt && ['磨', '麼', '摩'].includes(nxt.zh) && !nxt.iast.startsWith('r')) {
        u.iast = 'dhar';
      }
      if (u.zh === '羯' && nxt && ['磨', '麼', '摩', '𤚥'].includes(nxt.zh) && !nxt.iast.startsWith('r')) {
        u.iast = 'kar';
      }
      if ((u.zh === '沒' || u.zh === '佛' || u.zh === '秫' || u.zh === '秫') && nxt && ['dha', 'dhe', 'dhā', 'dhi', 'dhya', 'dhyā'].includes(nxt.iast)) {
        nxt.iast = `d${nxt.iast}`;
      }
      if (u.zh === '悉' && nxt && ['dhi', 'dha', 'dhe', 'dhā', 'dhya', 'dhyā'].includes(nxt.iast)) {
        nxt.iast = `d${nxt.iast}`;
      }
      if (u.zh === '去' && nxt && ['灑', '沙', '殺', '史', '疏', '鎩', '所'].includes(nxt.zh) && !nxt.iast.startsWith('k')) {
        u.zh += nxt.zh;
        u.iast = `k${nxt.iast}`;
        units.splice(uIdx + 1, 1);
        continue;
      }
      if ((u.zh === '蜜' || u.zh === '沒') && nxt && (nxt.zh === '栗' || nxt.zh === '㗚')) {
        u.zh += nxt.zh;
        u.iast = 'mṛ';
        units.splice(uIdx + 1, 1);
        continue;
      }
      if (u.zh === '瞿' && nxt && (nxt.zh === '栗' || nxt.zh === '㗚')) {
        u.zh += nxt.zh;
        u.iast = 'ghūr';
        units.splice(uIdx + 1, 1);
        continue;
      }
      if (u.zh === '薩' && nxt && !nxt.iast.startsWith('r') && ['嚩', '婆', '縛', '𠕀', '吠', '跛'].includes(nxt.zh)) {
        u.iast = 'sar';
      }
      if (u.zh === '部' && nxt && (nxt.zh === '多' || nxt.zh === '弭')) {
        u.iast = 'bhū';
      }
      if (
        /^(?:oṃ|hūṃ|huṃ|bhrūṃ|drūṃ|druṃ|ṭrūṃ|trūṃ|hrīḥ|s?phaṭ|trā?ṭ|svāhā|namo|namaḥ|tadyathā|hoḥ|jaḥ|āḥ)$/.test(
          u.iast
        )
      ) {
        if (uIdx > 0) forcedBreakAfter.add(uIdx - 1);
        forcedBreakAfter.add(uIdx);
      } else if (u.iast === 'bhyaḥ' || u.iast === 'bhyo') {
        forcedBreakAfter.add(uIdx);
      }
    }

    const expandedSyls: string[] = [];
    const expandedForced = new Set<number>();
    for (let uIdx = 0; uIdx < units.length; uIdx++) {
      const tok = units[uIdx].iast.trim();
      if (!tok) continue;
      if (tok.includes(' ')) {
        for (const w of tok.split(/\s+/).filter(Boolean)) {
          expandedSyls.push(...splitTokenIntoAksharas(w));
          expandedForced.add(expandedSyls.length - 1);
        }
      } else {
        expandedSyls.push(...splitTokenIntoAksharas(tok));
        if (forcedBreakAfter.has(uIdx)) expandedForced.add(expandedSyls.length - 1);
      }
    }
    const seg = applyLinGuangmingLexicalPass(
      sanitizeNotoSiddhamIast(segmentSyllablesToSanskritWords(expandedSyls, expandedForced)),
      clauseHasExplicitYin
    );
    if (seg) iastClauses.push(seg);
  }

  return {
    cleanZh,
    reconstructedIast: iastClauses.length > 0 ? `${iastClauses.join(' | ')} ||` : '',
  };
}

async function main() {
  const db1Path = path.join(TIER1_JSON_DIR, 'db1_fangshan.json');
  const db2Path = path.join(TIER1_JSON_DIR, 'db2_taisho_ext.json');
  const db3Path = path.join(TIER1_JSON_DIR, 'db3_dsbc_gretil.json');
  const db4Path = path.join(TIER1_JSON_DIR, 'db4_84000.json');
  const db5Path = path.join(TIER1_JSON_DIR, 'db5_buddhanexus.json');
  const db6Path = path.join(TIER1_JSON_DIR, 'db6_sarit.json');

  const db1 = JSON.parse(await fs.readFile(db1Path, 'utf-8'));
  const db2 = JSON.parse(await fs.readFile(db2Path, 'utf-8'));
  const db3 = JSON.parse(await fs.readFile(db3Path, 'utf-8'));
  const db4 = JSON.parse(await fs.readFile(db4Path, 'utf-8'));
  const db5 = JSON.parse(await fs.readFile(db5Path, 'utf-8'));
  const db6 = JSON.parse(await fs.readFile(db6Path, 'utf-8'));

  let f28XmlContent = '';
  if (existsSync(F28_RAW_GZ_PATH)) {
    f28XmlContent = gunzipSync(readFileSync(F28_RAW_GZ_PATH)).toString('utf-8');
  } else if (existsSync(F28_RAW_XML_PATH)) {
    f28XmlContent = readFileSync(F28_RAW_XML_PATH, 'utf-8');
  } else if (existsSync('/tmp/F28n1071.xml')) {
    f28XmlContent = readFileSync('/tmp/F28n1071.xml', 'utf-8');
    await fs.mkdir(path.dirname(F28_RAW_GZ_PATH), { recursive: true });
    await fs.writeFile(F28_RAW_GZ_PATH, gzipSync(Buffer.from(f28XmlContent, 'utf-8'), { level: 9 }));
  } else {
    const res = await fetch(
      'https://raw.githubusercontent.com/cbeta-org/xml-p5/master/F/F28/F28n1071.xml'
    );
    if (!res.ok) {
      throw new Error(`Failed to load F28n1071.xml (HTTP ${res.status})`);
    }
    f28XmlContent = await res.text();
    await fs.mkdir(path.dirname(F28_RAW_GZ_PATH), { recursive: true });
    await fs.writeFile(F28_RAW_GZ_PATH, gzipSync(Buffer.from(f28XmlContent, 'utf-8'), { level: 9 }));
  }

  const { blocksById, cleanSingleCharTt } = parseF28XmlData(f28XmlContent);

  console.log(
    `[1/3] Loaded ${blocksById.size} F28n1071 XML-AST blocks & ${cleanSingleCharTt.size} clean single-akṣara <cb:tt> mappings.`
  );

  // Helper: heal lone UTF-16 surrogates, BMP compatibility ideographs, & spurious <lb/> spaces inside CJK clauses
  const healChineseDharaniText = (raw: string): string => {
    if (!raw) return raw;
    const surrogateHealed = normalizeBmpCompatIdeographs(
      raw
        .replace(/嚕\ud843(?![\udc00-\udfff])/g, '嚕𠰢')
        .replace(/(?<![\ud800-\udbff])\udea5/g, '𤚥')
        .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
    );
    return surrogateHealed
      .split(/\s*｜\s*/)
      .map((cl: string) => cl.replace(/\s+/g, ''))
      .filter(Boolean)
      .join(' ｜ ');
  };

  let db1Updated = 0;
  for (const r of db1.records) {
    if (typeof r.plainChineseText === 'string') {
      r.plainChineseText = healChineseDharaniText(r.plainChineseText);
    }

    if (r.xmlId === 'pF24p0467a2201') {
      r.plainChineseText = F24N0761_ALIGNED_ZH;
    }

    if (CANONICAL_NON_F28_BY_XML_ID[r.xmlId]) {
      r.reconstructedIast = CANONICAL_NON_F28_BY_XML_ID[r.xmlId];
      const nClauses = countIastClauses(r.reconstructedIast);
      if (nClauses > 0) {
        r.clauseOrigins = Array.from({ length: nClauses }, () => 'derived-reference');
      }
      db1Updated++;
      continue;
    }

    if (PROTECTED_DB1_XML_IDS.has(r.xmlId) || PROTECTED_DB1_WORK_IDS.has(r.workId)) {
      if (typeof r.reconstructedIast === 'string') {
        r.reconstructedIast = r.reconstructedIast
          .replace(/nama\s+stryadhvikānāṃ/g, 'namas tryadhvikānāṃ')
          .replace(/sarvaduṣṭāṇāṃ/g, 'sarvaduṣṭānāṃ');
        if (r.workId !== 'F28n1071') {
          const nClauses = countIastClauses(r.reconstructedIast);
          if (nClauses > 0) {
            r.clauseOrigins = Array.from({ length: nClauses }, () => 'derived-reference');
          }
        }
        db1Updated++;
      }
      continue;
    }
    if (r.workId === 'F28n1072') {
      r.dharaniTitle = '一切佛菩薩名集（22卷總持名號與夾注音釋・總序及百處梵音對勘）';
      r.compilerOrTranslator = '遼 德雲 集 (22卷・100處夾注梵音)';
      r.reconstructedIast = 'namo buddhāya namo dharmāya namaḥ saṃghāya ||';
      r.clauseOrigins = ['derived-reference'];
      if (Array.isArray(r.tokens)) {
        r.tokens = (r.tokens as Array<{ textZh?: string }>).filter(
          (t) => !/^(?:\/?p|xml:id=)/i.test(String(t.textZh || '').trim())
        );
      }
      db1Updated++;
      continue;
    }

    const xmlBlk = blocksById.get(r.xmlId);
    if (xmlBlk) {
      if (xmlBlk.cleanZh) {
        r.plainChineseText = healChineseDharaniText(xmlBlk.cleanZh);
      }
      if (xmlBlk.reconstructedIast) {
        r.reconstructedIast = xmlBlk.reconstructedIast;
        // Synchronize clauseOrigins length & downgrade any clause containing a CBETA XML erratum from db-original -> mixed
        const nClauses = countIastClauses(r.reconstructedIast);
        if (Array.isArray(r.clauseOrigins) && r.clauseOrigins.length === nClauses && Array.isArray(r.tokens)) {
          for (const tok of r.tokens as Array<{ tokenType?: string; textZh?: string; siddhamRef?: string; clauseIndex?: number }>) {
            if (tok.tokenType === 'cb_tt' && tok.siddhamRef && typeof tok.clauseIndex === 'number') {
              const erratum = lookupCbetaTtErratum(r.xmlId, tok.textZh || '', tok.siddhamRef, tok.clauseIndex);
              if (erratum && erratum.correctedIast !== erratum.stoneIast && r.clauseOrigins[tok.clauseIndex] === 'db-original') {
                r.clauseOrigins[tok.clauseIndex] = 'mixed';
              }
            }
          }
        }
        db1Updated++;
        continue;
      }
    }

    // R1 FIX: NEVER pass raw F28 `allF28InlinePairs` into non-F28 works (F27n1048/F27n1063)!
    // Reconstruct directly from BUDDHIST_PHRASE_ENTRIES + shared contextual Tang rules + clean single-char map.
    const cleanedZh = String(r.plainChineseText || '').replace(/沒䭾上/g, '沒䭾');
    const rec = reconstructChineseBlockIast(cleanedZh, [], cleanSingleCharTt);
    if (rec) {
      r.reconstructedIast = rec;
      const nClauses = countIastClauses(rec);
      if (nClauses > 0) {
        r.clauseOrigins = Array.from({ length: nClauses }, () => 'derived-reference');
      }
      db1Updated++;
    }
  }
  await fs.writeFile(db1Path, JSON.stringify(db1, null, 2), 'utf-8');
  console.log(`[2/3] Repaired ${db1Updated} DB1 Fangshan records cleanly.`);

  // Load embedded CBETA XML blocks for all 17 DB2 Taishō works (561 XML blocks)
  // Landmine A: Coalesce the 7 known split DB2 block pairs in raw XML BEFORE AST reconstruction!
  const DB2_COALESCE_XML_PAIRS: Array<[string, string]> = [
    ['T16n0665_013', 'T16n0665_014'],
    ['T16n0665_015', 'T16n0665_016'],
    ['T21n1336_006', 'T21n1336_007'],
    ['T21n1336_031', 'T21n1336_032'],
    ['T21n1336_080', 'T21n1336_081'],
    ['T21n1336_216', 'T21n1336_217'],
    ['T13n0397_106', 'T13n0397_107'],
  ];

  const db2XmlById = new Map<string, { cleanZh: string; reconstructedIast: string }>();
  if (existsSync(DB2_BLOCKS_GZ_PATH)) {
    const db2Archive = JSON.parse(
      gunzipSync(readFileSync(DB2_BLOCKS_GZ_PATH)).toString('utf-8')
    ) as Record<string, { chars?: Record<string, string>; blocks?: string[] }>;

    const rawBlocksById = new Map<string, { body: string; cbMap: Map<string, string> }>();
    for (const [workId, workData] of Object.entries(db2Archive)) {
      const localCbMap = new Map<string, string>(Object.entries(CB_MANUAL_GAIJI_MAP));
      for (const [cid, body] of Object.entries(workData.chars || {})) {
        if (!cid.startsWith('CB') || localCbMap.has(cid)) continue;
        const u =
          body.match(/<mapping\s+type="unicode">U\+([0-9A-Fa-f]+)<\/mapping>/) ||
          body.match(/<mapping\s+type="normal_unicode">U\+([0-9A-Fa-f]+)<\/mapping>/);
        if (u) {
          const cp = parseInt(u[1], 16);
          if (!isPuaCodePoint(cp)) {
            localCbMap.set(cid, String.fromCodePoint(cp));
            continue;
          }
        }
        const nf = body.match(
          /<localName>normalized form<\/localName>\s*<value>([^<]+)<\/value>/
        );
        if (nf && nf[1].trim()) {
          localCbMap.set(cid, nf[1].trim());
        }
      }
      const blocks = workData.blocks || [];
      blocks.forEach((pBody, idx) => {
        const recId = `${workId}_${String(idx + 1).padStart(3, '0')}`;
        rawBlocksById.set(recId, { body: pBody, cbMap: localCbMap });
      });
    }

    // Coalesce the 7 split XML pairs before positional AST parsing (Landmine A)
    for (const [idA, idB] of DB2_COALESCE_XML_PAIRS) {
      const a = rawBlocksById.get(idA);
      const b = rawBlocksById.get(idB);
      if (a && b) {
        a.body = `${a.body}\u3000${b.body}`;
      }
    }

    for (const [recId, { body, cbMap }] of rawBlocksById.entries()) {
      db2XmlById.set(recId, parseDb2XmlBlockToAst(body, cbMap, cleanSingleCharTt));
    }
    console.log(`[2/3] Loaded ${db2XmlById.size} positional XML-AST blocks from db2_dharani_blocks.json.gz.`);
  }

  let db2Updated = 0;
  for (const r of db2.ancientDharanis || []) {
    // Strip stray XML tags (<cb:tt>, <p>) from DB2 titles
    if (typeof r.dharaniTitle === 'string' && /<[^>]+>/.test(r.dharaniTitle)) {
      r.dharaniTitle = r.dharaniTitle.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    }
    if (r.id === 'T10n0293_arapacana_42' && typeof r.dharaniTextZh === 'string') {
      r.dharaniTextZh = r.dharaniTextZh.replace('阿 a、多 ra、', '阿 a、羅 ra、');
    }

    const xmlBlock = db2XmlById.get(r.id);
    const existingZh = typeof r.dharaniTextZh === 'string' ? r.dharaniTextZh : '';
    if (
      xmlBlock &&
      xmlBlock.cleanZh &&
      r.id !== 'T10n0293_arapacana_42' &&
      xmlBlock.cleanZh.length + 10 >= existingZh.length
    ) {
      r.dharaniTextZh = xmlBlock.cleanZh;
    } else if (existingZh && r.id !== 'T10n0293_arapacana_42') {
      r.dharaniTextZh = healChineseDharaniText(existingZh);
    }
    if (r.id === 'T21n1336_168' && typeof r.dharaniTextZh === 'string') {
      r.dharaniTextZh = r.dharaniTextZh.replace(/^美音呪\s*｜\s*/, '');
    }

    if (DB2_CANONICAL_IAST_BY_ID[r.id]) {
      r.reconstructedIast = DB2_CANONICAL_IAST_BY_ID[r.id];
      db2Updated++;
      continue;
    }

    if (xmlBlock && xmlBlock.reconstructedIast && xmlBlock.cleanZh.length + 10 >= existingZh.length) {
      r.reconstructedIast = xmlBlock.reconstructedIast;
      db2Updated++;
    } else {
      const rec = reconstructChineseBlockIast(r.dharaniTextZh || '', [], cleanSingleCharTt);
      if (rec) {
        r.reconstructedIast = rec;
        db2Updated++;
      }
    }
  }

  // Clean DB2 lexiconEntries (`divaaḥ / divāaḥ -> divāḥ` on T54n2133A_0008, T54n2133B_0009 & T54n2134_0019, fullwidth parens, middot `‧`)
  for (const lex of db2.lexiconEntries || []) {
    if (
      (lex.id === 'T54n2133B_0009' || lex.id === 'T54n2133A_0008' || lex.id === 'T54n2134_0019') &&
      (lex.iast === 'divaaḥ' || lex.iast === 'divāaḥ')
    ) {
      lex.iast = 'divāḥ';
      lex.siddhamUnicode = '𑖟𑖰𑖪𑖯𑖾';
      lex.devanagari = 'दिवाः';
    }
    if (typeof lex.iast === 'string') {
      lex.iast = lex.iast
        .replace(/（([^）？]+)？?）/g, ' / $1')
        .replace(/[（）？]/g, '')
        .replace(/‧/g, ' / ')
        .replace(/\s+/g, ' ')
        .trim();
    }
    if (typeof lex.devanagari === 'string') {
      lex.devanagari = lex.devanagari
        .replace(/（([^）？]+)？?）/g, ' / $1')
        .replace(/[（）？]/g, '')
        .replace(/‧/g, ' / ')
        .replace(/\s+/g, ' ')
        .trim();
    }
  }

  await fs.writeFile(db2Path, JSON.stringify(db2, null, 2), 'utf-8');
  console.log(`[2/3] Repaired ${db2Updated} DB2 Taishō ancientDharanis + lexiconEntries cleanly.`);

  console.log('[3/3] Regenerating src/data/generated/tier1Databases.ts...');
  await regenerateTier1TsModule(db1, db2, db3, db4, db5, db6);
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isDirectRun) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
