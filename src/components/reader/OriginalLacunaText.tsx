import React from 'react';
import {
  splitTextByLacunaRuns,
  type CbetaLacunaStats,
  type LacunaDisplayMode,
} from '../../core/chinese/cbetaOriginalDisplay';

/**
 * Decorates `□` (U+25A1) lacuna runs inside an already-sliced text segment
 * without modifying underlying `p.text` or shifting merit highlight offsets.
 */
export function renderLacunaDecoratedSegment(
  text: string,
  keyPrefix: string,
  mode: LacunaDisplayMode = 'compact'
): React.ReactNode {
  if (!text || !text.includes('□')) {
    return text;
  }
  const segments = splitTextByLacunaRuns(text);
  return segments.map((seg, idx) => {
    if (seg.type === 'text') {
      return <React.Fragment key={`${keyPrefix}-t-${idx}`}>{seg.text}</React.Fragment>;
    }
    const label = seg.count === 1 ? '原卷缺1字' : `原卷缺${seg.count}字`;
    const tooltip =
      seg.count === 1
        ? 'CBETA 校勘记：此处原卷漫漶缺 1 字（非字体缺字）'
        : `CBETA 校勘记：此处原卷漫漶缺 ${seg.count} 字（非字体缺字）`;
    if (mode === 'raw') {
      return (
        <span
          key={`${keyPrefix}-l-${idx}`}
          className="orig-lacuna-raw"
          data-lacuna-count={seg.count}
          title={tooltip}
        >
          {seg.raw}
        </span>
      );
    }
    return (
      <span
        key={`${keyPrefix}-l-${idx}`}
        className={seg.count === 1 ? 'orig-lacuna-chip is-single' : 'orig-lacuna-chip'}
        data-lacuna-count={seg.count}
        title={tooltip}
        aria-label={label}
      >
        {seg.count === 1 ? '缺' : `缺${seg.count}字`}
      </span>
    );
  });
}

export interface OriginalLacunaNoticeBannerProps {
  stats: CbetaLacunaStats;
  mode: LacunaDisplayMode;
  onToggleMode: () => void;
}

/**
 * Notice banner clarifying that `□` markers represent authentic CBETA Dunhuang/
 * ancient manuscript lacunae (`残卷缺字`), not broken fonts, with a toggle to
 * inspect the raw `□` runs verbatim.
 */
export const OriginalLacunaNoticeBanner: React.FC<OriginalLacunaNoticeBannerProps> = ({
  stats,
  mode,
  onToggleMode,
}) => {
  if (!stats || stats.charCount === 0) return null;

  return (
    <div className="orig-lacuna-notice" role="note" dir="ltr">
      <span className="orig-lacuna-notice-text">
        本卷为古写本残卷，依 CBETA 校勘记有{' '}
        <strong>{stats.runCount.toLocaleString()}</strong> 处缺文（共{' '}
        <strong>{stats.charCount.toLocaleString()}</strong> 字），非字体缺字。
      </span>
      <button
        type="button"
        className="orig-lacuna-toggle-btn"
        onClick={onToggleMode}
        aria-pressed={mode === 'raw'}
      >
        {mode === 'raw' ? '折叠缺字标注' : '显示原貌 □'}
      </button>
    </div>
  );
};
