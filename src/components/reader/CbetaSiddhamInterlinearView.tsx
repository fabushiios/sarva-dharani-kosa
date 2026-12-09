import React, { useMemo } from 'react';
import { Sparkles, Volume2 } from 'lucide-react';
import type { CbetaInterlinearToken } from '../../data/kosa-generated/cbetaAuthRecords';
import { iastToSiddham, siddhamToIast } from '../../core/sanskrit/transliterator';
import { ProvenanceBadge } from '../common/ProvenanceBadge';

interface CbetaSiddhamInterlinearViewProps {
  cbetaId?: string;
  titleZh: string;
  tokens: CbetaInterlinearToken[];
  onPlaySyllable: (iast: string) => void;
}

const NON_IAST_STRIP_RE = /[^a-zāīūṛṝḷḹṅñṭḍṇśṣṃṁḥ]/g;

interface PreparedInterlinearToken {
  sdRefs: string[];
  rawIast: string;
  hasOriginalSiddham: boolean;
  displaySiddham: string;
  canSpeak: boolean;
  zh: string;
  tangPronunciationNote?: string;
  tangMeaningGloss?: string;
}

const CbetaSiddhamInterlinearViewInner: React.FC<CbetaSiddhamInterlinearViewProps> = ({
  cbetaId,
  titleZh,
  tokens,
  onPlaySyllable,
}) => {
  const preparedTokens = useMemo<PreparedInterlinearToken[]>(() => {
    return tokens.map((tok) => {
      const sdRefs = Array.isArray(tok.sdRefs) ? tok.sdRefs : [];
      const rawSiddham = (tok.siddham || '').trim();
      const rawIast = (tok.iast || '').trim();
      let isPartialMapping = false;
      if (rawSiddham && rawIast && sdRefs.length >= 2) {
        const cleanIast = rawIast.toLowerCase().replace(NON_IAST_STRIP_RE, '');
        if (cleanIast.length >= 4) {
          const backIast = siddhamToIast(rawSiddham)
            .toLowerCase()
            .replace(NON_IAST_STRIP_RE, '');
          // E.g. T20n1113B `kuru` (`SD-A444,SD-A642`) where SD-A642 was unmapped -> `rawSiddham` only encodes `ku`
          isPartialMapping = backIast.length > 0 && backIast.length <= cleanIast.length - 2;
        }
      }
      const hasOriginalSiddham = Boolean(rawSiddham.length > 0 && !isPartialMapping);
      const displaySiddham =
        (hasOriginalSiddham ? rawSiddham : rawIast ? iastToSiddham(rawIast) : rawSiddham) || '◌';
      return {
        sdRefs,
        rawIast,
        hasOriginalSiddham,
        displaySiddham,
        canSpeak: Boolean(rawIast),
        zh: tok.zh || '（梵符）',
        tangPronunciationNote: tok.tangPronunciationNote,
        tangMeaningGloss: tok.tangMeaningGloss,
      };
    });
  }, [tokens]);

  return (
    <section className="cbeta-interlinear-panel" aria-label="CBETA 悉昙梵汉逐字对音矩阵">
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '0.75rem',
          borderBottom: '1px solid var(--border-subtle)',
          paddingBottom: '0.8rem',
        }}
      >
        <div>
          <h3 style={{ fontSize: '1.08rem', color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
            <Sparkles size={17} color="var(--accent-vermilion)" />
            <span>
              CBETA 权威原典《{cbetaId ? `${cbetaId} · ${titleZh}` : titleZh}》悉昙梵字与汉文逐字对音矩阵（共 {tokens.length} 字元）
            </span>
            <ProvenanceBadge
              state="db-original"
              compact
              customLabel="● 原典 <cb:tt> 梵汉对音与唐注"
              customTooltip="【库藏原文】逐字汉音、#SD-* 悉昙字码及唐代三藏法师注音均直接取自 CBETA TEI-P5 原典。"
            />
          </h3>
          <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '0.2rem' }}>
            直接解析自 <code>cbeta-org/xml-p5</code> 原典中的 <code>&lt;cb:tt&gt;</code> 梵汉对音标签与{' '}
            <code>cbeta_sanskrit.json</code> 官方悉昙字库（#SD-*），完整保留唐代三藏法师注音（二合、引、转舌）与原典夹注；若个别字码缺Unicode字形，则标以虚线框「◇ 字形参考」。点击任一字格可发声。
          </p>
        </div>
      </div>

      <div className="interlinear-tokens-grid">
        {preparedTokens.map((tok, idx) => (
          <button
            key={`${cbetaId}-tt-${idx}`}
            type="button"
            disabled={!tok.canSpeak}
            className="interlinear-token-card"
            style={
              tok.hasOriginalSiddham
                ? { borderLeft: '3px solid var(--accent-vermilion)' }
                : { borderStyle: 'dashed' }
            }
            onClick={() => tok.canSpeak && onPlaySyllable(tok.rawIast)}
            title={`CBETA 字码: ${tok.sdRefs.join(', ') || 'SD'} (${
              tok.hasOriginalSiddham ? '原典 #SD-* 悉昙字形' : '据 IAST 转写补全参考字形'
            })${tok.canSpeak ? ` | 点击听取 ${tok.rawIast} 发音` : ''}`}
          >
            <span className="it-index">#{idx + 1} · {tok.sdRefs[0] || 'SD'}</span>
            <span className="it-siddham">{tok.displaySiddham}</span>
            {!tok.hasOriginalSiddham && (
              <ProvenanceBadge
                state="derived-reference"
                compact
                customLabel="◇ 字形参考"
                customTooltip="原字码未完整映射 Unicode 悉昙字符，此字形由系统据 IAST 自动转写补全，仅供参考。"
              />
            )}
            <span className="it-iast">{tok.rawIast || '—'}</span>
            <span className="it-zh">{tok.zh}</span>
            {tok.tangPronunciationNote && (
              <span className="it-note">唐注：{tok.tangPronunciationNote}</span>
            )}
            {tok.tangMeaningGloss && (
              <span className="it-gloss">{tok.tangMeaningGloss}</span>
            )}
            {tok.canSpeak && (
              <span style={{ fontSize: '0.62rem', color: 'var(--text-muted)', display: 'inline-flex', alignItems: 'center', gap: '2px' }}>
                <Volume2 size={10} /> 发音
              </span>
            )}
          </button>
        ))}
      </div>
    </section>
  );
};

export const CbetaSiddhamInterlinearView = React.memo(CbetaSiddhamInterlinearViewInner);
export default CbetaSiddhamInterlinearView;
