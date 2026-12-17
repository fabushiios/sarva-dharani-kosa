import React from 'react';

/**
 * Exact vector outline of Siddhaṃ Oṃ (𑖌𑖼, U+1158C + U+115BC with authentic GPOS
 * mark-to-base anchor positioning dx=+266) extracted from Google Noto Sans Siddham.
 *
 * Why inline SVG instead of raw text inside `.brand-seal`:
 * Noto Sans Siddham's font vertical metrics span [-1030 .. +1000] UPM (to accommodate
 * deep vertical stacked conjuncts), whereas 𑖌𑖼 sits entirely in [+6 .. +995] above
 * the baseline. Rendering 𑖌𑖼 as CSS text in a tight square container forces the
 * candrabindu dot (𑖼) past the top border while leaving the bottom half blank.
 * This SVG maps the exact ink bounding box symmetrically into viewBox="0 0 100 100"
 * with 14% top/bottom optical padding so it is pixel-centered on every OS and DPR.
 */
export const SIDDHAM_OM_BASE_PATH =
  'M59.86 86Q52.37 86 45.52 81.16Q38.68 76.32 34.17 65.98Q32.71 62.56 31.18 60.19Q29.65 57.83 27.58 56.01Q25.5 54.19 22.3 52.37L23.25 50.11Q27.32 52 30.31 53.79Q33.29 55.57 35.51 57.64Q37.73 59.72 39.52 62.59Q41.3 65.47 42.97 69.55Q44.43 73.19 45.74 75.33Q47.05 77.48 48.47 78.57Q49.89 79.67 51.67 79.99Q53.46 80.32 55.93 80.32Q61.03 80.32 64.09 77.63Q67.14 74.93 67.14 70.71Q67.14 67.29 65.32 65.51Q63.5 63.72 60.96 63.72Q58.92 63.72 57.46 64.52Q56.01 65.32 54.55 66.85L48 62.27L63.29 46.18Q60.45 46.11 58.23 45.38Q56.01 44.65 54.11 43.92Q52.22 43.19 50.62 43.19Q47.05 43.19 47.05 46.47Q47.05 47.63 47.78 48.69Q48.51 49.75 49.53 50.55L48.58 52.07Q43.78 50.62 41.77 48.4Q39.77 46.18 39.77 43.19Q39.77 40.21 41.41 38.57Q43.05 36.93 46.03 36.93Q48.22 36.93 50.18 37.62Q52.15 38.32 54.51 39.04Q56.88 39.77 60.16 39.77Q62.7 39.77 65.76 38.93Q68.82 38.1 71.15 36.71L77.7 41.3L60.59 59.35Q63.94 60.37 67.04 62.59Q70.13 64.81 72.13 67.73Q74.13 70.64 74.13 73.84Q74.13 77.41 72.35 80.14Q70.57 82.87 67.36 84.43Q64.16 86 59.86 86Z';

export const SIDDHAM_OM_MARK_PATH =
  'M55.71 23.9 49.09 19.39 55.93 14 62.49 18.59ZM57.97 32.13Q53.97 32.13 50.36 30.16Q46.76 28.2 43.12 24.41L45.01 22.74Q47.78 25.14 49.89 26.16Q52 27.18 54.19 27.18Q57.03 27.18 59.86 25.58Q62.7 23.97 65.4 21.28L71.95 25.87Q68.82 28.71 65.32 30.42Q61.83 32.13 57.97 32.13Z';

export const BrandSealIcon: React.FC<{ className?: string }> = ({ className = 'brand-seal-svg' }) => (
  <svg
    className={className}
    viewBox="0 0 100 100"
    width="100%"
    height="100%"
    fill="currentColor"
    aria-hidden="true"
    focusable="false"
  >
    <path d={SIDDHAM_OM_BASE_PATH} />
    <path d={SIDDHAM_OM_MARK_PATH} />
  </svg>
);
