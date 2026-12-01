import React, { useState, useMemo } from 'react';
import {
  ALL_DATABASES,
  verifyAllDatabasesIntegrity,
} from '../data/unifiedCorpusRegistry';

const CANON_TO_ADAPTER_DB_ID: Record<string, string> = {
  db1_fangshan: 'db1_fangshan',
  db2_taisho_ext: 'db2_taisho_ext',
  db3_dsbc_gretil: 'db3_dsbc_gretil',
  db4_84000: 'db4_84000',
  db5_buddhanexus: 'db5_buddhanexus',
  db6_sarit: 'db6_sarit',
  db7_cudl_hidas: 'db7_cudl_hidas',
  db8_polyglotta: 'db8_polyglotta',
  db9_rkts: 'db9_rkts',
  db10_all_nibs: 'db10_all_nibs',
  db11_idp_cetom: 'db11_idp_dunhuang',
  db12_ochs_muktabodha: 'db12_muktabodha_ochs',
  db13_jp_mikkyo_siddham: 'db13_jp_mikkyo_siddham',
  db14_utokyo_skt: 'db14_utokyo_skt',
  db15_shingon_visiblemantra: 'db15_shingon_visiblemantra',
  db16_sanskrit_tantra_ext: 'db16_sanskrit_tantra_ext',
  db17_sadhanamala: 'db17_sadhanamala',
  db18_ngmcp: 'db18_ngmcp',
  db19_titus_cetom: 'db19_titus_cetom',
  db20_sanskrit_lexicons: 'db20_sanskrit_lexicons',
  db21_gandhari: 'db21_gandhari',
  db22_sanskritdocuments: 'db22_sanskritdocuments',
  db23_sat_iconography_hbg: 'db23_sat_iconography_hbg',
  db24_jp_iiif_manuscripts: 'db24_jp_iiif_manuscripts',
  db25_koryo_tripitaka: 'db25_koryo_tripitaka',
  db26_bdrc_openpecha: 'db26_bdrc_openpecha',
  db27_otdo_dunhuang: 'db27_otdo_dunhuang',
  db28_lotsawa_house: 'db28_lotsawa_house',
  db29_turfan_silkroad: 'db29_turfan_silkroad',
  db30_suttacentral_paritta: 'db30_suttacentral_paritta',
};

interface DatabaseHubExplorerProps {
  activeAdapterDbId?: string;
  onSelectAdapterDbId?: (adapterDbId: string) => void;
}

function getTierBadgeStyle(tier: number): React.CSSProperties {
  if (tier === 1) {
    return {
      background: 'var(--accent-vermilion-soft)',
      color: 'var(--accent-vermilion)',
      border: '1px solid var(--accent-vermilion-border)',
    };
  }
  if (tier === 2) {
    return {
      background: 'var(--accent-lapis-soft)',
      color: 'var(--accent-lapis)',
      border: '1px solid var(--accent-lapis-border)',
    };
  }
  if (tier === 4) {
    return {
      background: 'rgba(16, 122, 92, 0.12)',
      color: 'var(--accent-jade)',
      border: '1px solid rgba(16, 122, 92, 0.35)',
    };
  }
  if (tier === 5) {
    return {
      background: 'rgba(124, 58, 237, 0.12)',
      color: '#7c3aed',
      border: '1px solid rgba(124, 58, 237, 0.35)',
    };
  }
  return {
    background: 'var(--accent-gold-soft)',
    color: 'var(--accent-gold)',
    border: '1px solid var(--accent-gold-border)',
  };
}

export function DatabaseHubExplorer({
  activeAdapterDbId = 'all',
  onSelectAdapterDbId,
}: DatabaseHubExplorerProps) {
  const [selectedTier, setSelectedTier] = useState<'all' | 1 | 2 | 3 | 4 | 5>('all');
  const [cardsCollapsed, setCardsCollapsed] = useState(false);

  const filteredDatabases = useMemo(() => {
    if (selectedTier === 'all') return ALL_DATABASES;
    return ALL_DATABASES.filter((db) => db.priorityTier === selectedTier);
  }, [selectedTier]);

  const integrityReport = useMemo(() => verifyAllDatabasesIntegrity(), []);
  const totalDbCount = ALL_DATABASES.length;

  return (
    <section
      className="dharani-hero-card"
      style={{ marginBottom: '0.65rem', padding: '0.95rem 1.15rem' }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '0.75rem',
        }}
      >
        <div style={{ minWidth: 0 }}>
          <h2 className="hero-title-zh" style={{ fontSize: '1.15rem', margin: 0 }}>
            全球 {totalDbCount} 大国际佛典、日本密教、藏传写本与梵巴利陀罗尼数据库总览
          </h2>
          <p
            style={{
              fontSize: '0.8rem',
              color: 'var(--text-secondary)',
              marginTop: '0.2rem',
              marginBottom: 0,
            }}
          >
            点选任一数据库卡片（DB1 房山石经 ～ DB30 巴利护卫经，涵盖梵汉藏巴利犍陀罗与丝路日韩写本），下方阅读器即刻按统一六体对照与 48kHz VITS 标准呈现 · 全库校验：
            <strong style={{ color: 'var(--accent-jade)' }}> {integrityReport.status}</strong> ({totalDbCount}/{totalDbCount})
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.38rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            className={`script-toggle-chip ${activeAdapterDbId === 'all' && selectedTier === 'all' ? 'active' : ''}`}
            onClick={() => {
              setSelectedTier('all');
              setCardsCollapsed(false);
              onSelectAdapterDbId?.('all');
            }}
          >
            全部 {totalDbCount} 库
          </button>
          <button
            type="button"
            className={`script-toggle-chip ${selectedTier === 1 ? 'active' : ''}`}
            onClick={() => {
              setSelectedTier(1);
              setCardsCollapsed(false);
            }}
          >
            Tier 1 (DB1–6)
          </button>
          <button
            type="button"
            className={`script-toggle-chip ${selectedTier === 2 ? 'active' : ''}`}
            onClick={() => {
              setSelectedTier(2);
              setCardsCollapsed(false);
            }}
          >
            Tier 2 (DB7–9)
          </button>
          <button
            type="button"
            className={`script-toggle-chip ${selectedTier === 3 ? 'active' : ''}`}
            onClick={() => {
              setSelectedTier(3);
              setCardsCollapsed(false);
            }}
          >
            Tier 3 (DB10–12)
          </button>
          <button
            type="button"
            className={`script-toggle-chip ${selectedTier === 4 ? 'active' : ''}`}
            onClick={() => {
              setSelectedTier(4);
              setCardsCollapsed(false);
            }}
          >
            Tier 4 (DB13–16 · 日本密教与梵本)
          </button>
          <button
            type="button"
            className={`script-toggle-chip ${selectedTier === 5 ? 'active' : ''}`}
            onClick={() => {
              setSelectedTier(5);
              setCardsCollapsed(false);
            }}
          >
            Tier 5 (DB17–30 · 国际全库扩展)
          </button>
          <button
            type="button"
            className="btn-scholarly"
            style={{ padding: '0.3rem 0.65rem', fontSize: '0.75rem' }}
            onClick={() => setCardsCollapsed((c) => !c)}
          >
            {cardsCollapsed ? `展开 ${totalDbCount} 库卡片 ▼` : '收起卡片专注阅读 ▲'}
          </button>
        </div>
      </div>

      {!cardsCollapsed && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 245px), 1fr))',
            gap: '0.6rem',
            marginTop: '0.5rem',
          }}
        >
          {filteredDatabases.map((db) => {
            const adapterId = CANON_TO_ADAPTER_DB_ID[db.id] || db.id;
            const isSelected = activeAdapterDbId === adapterId;
            return (
              <button
                key={db.id}
                type="button"
                onClick={() => {
                  onSelectAdapterDbId?.(adapterId);
                  if (typeof window !== 'undefined' && window.innerWidth <= 768) {
                    setCardsCollapsed(true);
                  }
                }}
                style={{
                  textAlign: 'left',
                  padding: '0.7rem 0.85rem',
                  borderRadius: 'var(--radius-sm)',
                  border: isSelected
                    ? '2px solid var(--accent-vermilion)'
                    : '1px solid var(--border-subtle)',
                  background: isSelected ? 'var(--accent-vermilion-soft)' : 'var(--bg-elevated)',
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.28rem',
                  transition: 'all 0.15s ease',
                  minWidth: 0,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '0.35rem',
                    flexWrap: 'wrap',
                  }}
                >
                  <span
                    style={{
                      fontSize: '0.68rem',
                      fontWeight: 700,
                      padding: '0.1rem 0.44rem',
                      borderRadius: '999px',
                      fontFamily: 'var(--font-mono)',
                      ...getTierBadgeStyle(db.priorityTier),
                    }}
                  >
                    DB{db.number} · Tier {db.priorityTier}
                  </span>
                  <span style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--accent-gold)' }}>
                    {db.totalRecordsCount.toLocaleString()} 条原典
                  </span>
                </div>
                <div style={{ fontSize: '0.86rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                  {db.nameZh}
                </div>
                <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                  {db.institution}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.24rem', marginTop: '0.12rem' }}>
                  {db.scriptsAvailable.map((sc) => (
                    <span
                      key={sc}
                      style={{
                        fontSize: '0.65rem',
                        padding: '0.06rem 0.34rem',
                        borderRadius: '4px',
                        background: 'var(--bg-surface)',
                        border: '1px solid var(--border-subtle)',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      {sc}
                    </span>
                  ))}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
export default DatabaseHubExplorer;
