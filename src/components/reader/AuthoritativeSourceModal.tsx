import React, { useEffect } from 'react';
import { X, ExternalLink, ShieldCheck, FileCode, BookOpen } from 'lucide-react';
import type { DharaniEntry } from '../../types/kosaTypes';

interface AuthoritativeSourceModalProps {
  entry: DharaniEntry;
  onClose: () => void;
  onOpenFullText?: () => void;
}

function isSafeHttpUrl(url?: string): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function formatProvenanceExternalLinkLabel(
  url: string,
  slot: 'online' | 'xml' | 'raw',
  opts: { cbetaId?: string; gretilFile?: string; databaseBadgeZh?: string } = {}
): string {
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    host = '';
  }

  if (host.includes('cbetaonline.dila.edu.tw') || host.includes('cbeta.org')) {
    return opts.cbetaId
      ? `打开 CBETA Online 电子佛典阅读 (${opts.cbetaId})`
      : '打开 CBETA Online 电子佛典阅读';
  }
  if (host.includes('github.com') && url.toLowerCase().includes('cbeta')) {
    return '核验 CBETA GitHub TEI-P5 原始 XML';
  }
  if (host.includes('gretil') || host.includes('uni-goettingen.de') || url.toLowerCase().includes('gretil')) {
    return opts.gretilFile
      ? `核验德国哥廷根大学 GRETIL 梵文原典 (${opts.gretilFile})`
      : '核验德国哥廷根大学 GRETIL 梵文原典';
  }
  if (host.includes('84000.co')) {
    return '打开 84000 佛典翻译库原文';
  }
  if (host.includes('cudl.lib.cam.ac.uk')) {
    return '打开剑桥大学图书馆 CUDL 写本原件';
  }
  if (host.includes('hf.uio.no')) {
    return '打开奥斯陆大学 Bibliotheca Polyglotta 对勘库';
  }
  if (host.includes('rkts') || host.includes('oeaw.ac.at') || host.includes('kacen.org')) {
    return '打开维也纳大学 rKTs 藏文甘珠尔源库';
  }
  if (host.includes('u-tokyo.ac.jp') || host.includes('satdb')) {
    return '打开东京大学 SAT / 梵文写本馆藏页';
  }
  if (host.includes('kanripo.org')) {
    return '打开汉籍リポジトリ (Kanripo) 典籍原文';
  }
  if (host.includes('suttacentral.net')) {
    return '打开 SuttaCentral 巴利圣典源页';
  }
  if (host.includes('gandhari.org')) {
    return '打开华盛顿大学 Gandhārī 犍陀罗语库';
  }
  if (host.includes('lotsawahouse.org')) {
    return '打开 Lotsawa House 藏传仪轨源页';
  }
  if (host.includes('bdrc.io') || host.includes('openpecha')) {
    return '打开 BDRC / OpenPecha 藏文典籍库';
  }
  if (host.includes('dsbcproject.org')) {
    return '打开 DSBC 佛教梵典数字化库';
  }
  if (host.includes('dharmamitra.org') || host.includes('buddhanexus.net')) {
    return '打开 DharmaMitra / BuddhaNexus 语料库';
  }
  if (host.includes('visiblemantra.org')) {
    return '打开 Visible Mantra 悉昙真言典藏';
  }
  if (host.includes('muktabodha.org') || host.includes('ochs.org.uk') || host.includes('huma-num.fr')) {
    return '打开 Muktabodha / OCHS / DHARMA 原典源页';
  }
  if (host.includes('uni-hamburg.de') || host.includes('ngmcp')) {
    return '打开汉堡大学 NGMCP 尼泊尔写本目录';
  }
  if (host.includes('titus.uni-frankfurt.de') || host.includes('cetom.univie.ac.at')) {
    return '打开 TITUS / CEToM 语料库源页';
  }
  if (host.includes('sanskritdocuments.org')) {
    return '打开 Sanskrit Documents 梵文原典库';
  }
  if (host.includes('idp.') || host.includes('gallica.bnf.fr') || host.includes('bl.uk')) {
    return '打开国际敦煌项目 (IDP) 馆藏原件';
  }
  if (host.includes('otdo.aa-ken.jp')) {
    return '打开东京外大 OTDO 古藏文敦煌库';
  }
  if (host.includes('sutra.re.kr') || host.includes('dongguk.edu')) {
    return '打开高丽大藏经数字典藏';
  }
  if (host.includes('kokusho.nijl.ac.jp') || host.includes('ndl.go.jp') || host.includes('kyoto-u.ac.jp')) {
    return '打开日本馆藏写本 IIIF 原件';
  }

  const badge = opts.databaseBadgeZh?.trim();
  if (slot === 'xml') {
    return badge ? `核验 ${badge} 原始 XML / 数据源` : `核验原始数据源 (${host || '原典'})`;
  }
  if (slot === 'raw') {
    const suffix = opts.gretilFile ? ` (${opts.gretilFile})` : host ? ` (${host})` : '';
    return badge ? `核验 ${badge} 源典原文${suffix}` : `核验源典原文${suffix}`;
  }
  const suffix = opts.cbetaId ? ` (${opts.cbetaId})` : host ? ` (${host})` : '';
  return badge ? `打开 ${badge} 官方原典页${suffix}` : `打开权威源库原典页${suffix}`;
}

export const AuthoritativeSourceModal: React.FC<AuthoritativeSourceModalProps> = ({
  entry,
  onClose,
  onOpenFullText,
}) => {
  const { provenance } = entry;
  const databaseBadgeZh = (entry as DharaniEntry & { databaseBadgeZh?: string }).databaseBadgeZh;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      className="modal-backdrop"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`权威学术原典数据溯源核验 · ${entry.titleZh}`}
    >
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <ShieldCheck size={20} color="var(--accent-vermilion)" />
            <h3 style={{ fontSize: '1.05rem', fontWeight: 700 }}>
              权威学术原典数据溯源核验 · {entry.titleZh}
            </h3>
          </div>
          <button
            id="close-provenance-modal-btn"
            type="button"
            className="btn-scholarly"
            onClick={onClose}
          >
            <X size={16} />
            <span>关闭</span>
          </button>
        </div>

        <div className="modal-body">
          <div className="meta-box">
            <div className="meta-box-label">数据来源类型 (Provenance Classification)</div>
            <div style={{ fontWeight: 600, color: 'var(--accent-vermilion)' }}>
              {provenance.sourceType} · 典籍编号：{entry.taishoNo}
            </div>
          </div>

          {onOpenFullText && (
            <div>
              <button id="provenance-open-fulltext-btn" type="button" className="btn-scholarly gold" onClick={onOpenFullText}>
                <BookOpen size={14} />
                <span>查看原文全文（自动定位本咒所在段落）</span>
              </button>
            </div>
          )}

          <div className="meta-box">
            <div className="meta-box-label">版本与学术校勘出处 (Critical Edition Citation)</div>
            <div style={{ fontFamily: 'var(--font-iast)', fontSize: '0.92rem' }}>
              {provenance.editionCitation}
            </div>
          </div>

          <div className="meta-box">
            <div className="meta-box-label">本地已下载原典与校勘说明</div>
            <div>{provenance.manuscriptNotesZh}</div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem' }}>
            {isSafeHttpUrl(provenance.cbetaOnlineUrl) && (
              <a
                href={provenance.cbetaOnlineUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-scholarly primary"
              >
                <ExternalLink size={14} />
                <span>
                  {formatProvenanceExternalLinkLabel(provenance.cbetaOnlineUrl, 'online', {
                    cbetaId: provenance.cbetaId,
                    databaseBadgeZh,
                  })}
                </span>
              </a>
            )}
            {isSafeHttpUrl(provenance.cbetaRawXmlUrl) && (
              <a
                href={provenance.cbetaRawXmlUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-scholarly"
              >
                <FileCode size={14} />
                <span>
                  {formatProvenanceExternalLinkLabel(provenance.cbetaRawXmlUrl, 'xml', {
                    cbetaId: provenance.cbetaId,
                    databaseBadgeZh,
                  })}
                </span>
              </a>
            )}
            {isSafeHttpUrl(provenance.gretilRawUrl) && (
              <a
                href={provenance.gretilRawUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-scholarly gold"
              >
                <ExternalLink size={14} />
                <span>
                  {formatProvenanceExternalLinkLabel(provenance.gretilRawUrl, 'raw', {
                    gretilFile: provenance.gretilFile,
                    databaseBadgeZh,
                  })}
                </span>
              </a>
            )}
          </div>

          {provenance.rawSnippet && (
            <div>
              <div
                style={{
                  fontSize: '0.78rem',
                  fontWeight: 600,
                  color: 'var(--text-secondary)',
                  marginBottom: '0.35rem',
                }}
              >
                本地已下载之权威原典报文摘要（Raw Downloaded Source Excerpt）：
              </div>
              <pre className="raw-code-block">{provenance.rawSnippet}</pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
