import React from 'react';
import { GraduationCap, Volume2, BookOpen } from 'lucide-react';
import {
  SIDDHAM_VARNAMALA_VOWELS,
  SIDDHAM_CONSONANT_VARGAS,
  type VarnamalaLetter,
} from '../../core/sanskrit/transliterator';

interface SanskritPhoneticsAcademyProps {
  onPlaySyllable: (iast: string) => void;
}

export const SanskritPhoneticsAcademy: React.FC<SanskritPhoneticsAcademyProps> = ({
  onPlaySyllable,
}) => {
  const renderLetterCard = (letter: VarnamalaLetter) => (
    <button
      key={letter.iast}
      type="button"
      className="varna-cell"
      onClick={() => onPlaySyllable(letter.iast)}
      title={`点击听取 ${letter.iast} [${letter.ipa}] 发音 · 字门义理：${letter.bijaMeaningZh}`}
    >
      <span className="siddham-glyph" style={{ fontSize: '1.8rem', color: 'var(--accent-vermilion)' }}>
        {letter.siddham}
      </span>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.35rem' }}>
        <span className="devanagari-glyph" style={{ fontSize: '1.1rem', fontWeight: 600 }}>
          {letter.devanagari}
        </span>
        <span className="iast-text" style={{ fontSize: '0.95rem', fontWeight: 700, color: 'var(--accent-lapis)' }}>
          {letter.iast}
        </span>
      </div>
      <span className="ipa-text" style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
        [{letter.ipa}]
      </span>
      <span style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-primary)' }}>
        唐译：{letter.tangTranslitZh}
      </span>
      <span style={{ fontSize: '0.66rem', color: 'var(--accent-gold)', textAlign: 'center' }}>
        {letter.articulationMethodZh}
      </span>
      <span style={{ fontSize: '0.66rem', color: 'var(--text-secondary)', textAlign: 'center', lineHeight: 1.25 }}>
        {letter.bijaMeaningZh}
      </span>
      <span style={{ fontSize: '0.62rem', color: 'var(--text-muted)', display: 'inline-flex', alignItems: 'center', gap: '2px', marginTop: '2px' }}>
        <Volume2 size={10} /> 点击发声
      </span>
    </button>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <section className="section-panel">
        <div style={{ borderBottom: '1px solid var(--border-subtle)', paddingBottom: '0.85rem' }}>
          <h2 style={{ fontSize: '1.3rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <GraduationCap size={22} color="var(--accent-vermilion)" />
            <span>梵文声明学（Śikṣā）与唐密悉昙五十字母（Varṇamālā）发音及字门义理教室</span>
          </h2>
          <p style={{ fontSize: '0.86rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
            依据《大毗卢遮那成佛神变加持经·百字生品》（T18n0848）、不空三藏译《瑜伽金刚顶经释字母品》（T18n0880）及智广《悉昙字记》（T54n2132）构建。点击任意悉昙梵字即可触发 48kHz 神经梵语语音（VITS）发音。
          </p>
        </div>

        {/* Tang Dynasty Phonetic Annotation Guide */}
        <div className="hero-meta-grid">
          <div className="meta-box">
            <div className="meta-box-label">一、何谓「二合 / 三合」与小字轻拼（Saṃyukta &amp; Virāma）</div>
            <div>
              梵文复辅音连缀或止音收尾（Virāma）时，无元音辅音不可读成独立满拍汉字。现代标准梵音注音将其标为<strong>小字下标</strong>：如唐译「娑嚩(二合)诃」<strong>svāhā</strong> 记作 <sub className="phon-sub">斯</sub><strong>瓦哈</strong>，<strong>phaṭ</strong> 记作 <strong>帕</strong><sub className="phon-sub">特</sub>，使满字数与梵文音节（Akṣara）严格一一对应。
            </div>
          </div>
          <div className="meta-box">
            <div className="meta-box-label">二、何谓「引」（Dīrgha 长音 2摩多）</div>
            <div>
              梵文严格区分短元音（a, i, u，1拍 Laghu）与长元音（ā, ī, ū, e, o，2拍 Guru）。唐译本中标注「引」或加「阿」字，即代表长元音需延展满两拍。
            </div>
          </div>
          <div className="meta-box">
            <div className="meta-box-label">三、何谓「弹舌 / 转舌呼」（Retroflex &amp; Tap）</div>
            <div>
              唐译凡汉字左侧加「口」旁（如 <strong>啰、哩、噜</strong>）或注「转舌呼」，均对应梵文舌尖颤音/闪音 <strong>r / ṛ</strong>；凡注「顶音」对应卷舌音 <strong>ṭ, ṭh, ḍ, ḍh, ṇ</strong>。
            </div>
          </div>
          <div className="meta-box">
            <div className="meta-box-label">四、空点（ṃ / m̐）与涅槃点小字止声（ḥ）</div>
            <div>
              悉昙字顶圆点 <strong className="siddham-glyph">𑖀𑖽</strong> <strong>(ṃ, Anusvāra 空点)</strong> 与仰月点 <strong className="siddham-glyph">𑖀𑖼</strong> <strong>(m̐, Candrabindu)</strong> 收于同部位鼻腔共鸣；字侧双点 <strong className="siddham-glyph">𑖀𑖾</strong> <strong>(ḥ, Visarga 涅槃点)</strong> 于元音末轻送清气音，依前元音色彩标为小字下标（<strong>āḥ → 阿<sub className="phon-sub">赫</sub>、raḥ → 啦<sub className="phon-sub">赫</sub>、śāntiḥ → 善帝<sub className="phon-sub">希</sub>、āyuḥ → 阿尤<sub className="phon-sub">忽</sub></strong>）。
            </div>
          </div>
        </div>
      </section>

      {/* 16 Svara/Mātṛkā (+ Candrabindu) */}
      <section className="section-panel">
        <h3 style={{ fontSize: '1.1rem', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
          <BookOpen size={18} color="var(--accent-gold)" />
          <span>第一部：悉昙摩多韵母表（Svara · 14 元音 + 空点/涅槃点合 16 摩多，附仰月点）</span>
        </h3>
        <div className="varnamala-grid">
          {SIDDHAM_VARNAMALA_VOWELS.map(renderLetterCard)}
        </div>
      </section>

      {/* 34 Consonants (Vyañjana / 体文, including canonical 50th letter kṣa) grouped by Varga */}
      {SIDDHAM_CONSONANT_VARGAS.map((varga) => (
        <section key={varga.vargaNameSanskrit} className="section-panel">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: '0.5rem' }}>
            <h3 style={{ fontSize: '1.06rem', color: 'var(--text-primary)' }}>
              {varga.vargaNameZh} · <span className="iast-text" style={{ color: 'var(--accent-lapis)' }}>{varga.vargaNameSanskrit}</span>
            </h3>
            <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
              发音部位：{varga.placeZh}
            </span>
          </div>
          <div className="varnamala-grid">
            {varga.letters.map(renderLetterCard)}
          </div>
        </section>
      ))}
    </div>
  );
};
