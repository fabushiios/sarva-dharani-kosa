import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Link2,
  Loader2,
  Maximize2,
  Send,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import type { DharaniEntry } from '../../types/kosaTypes';
import type { CanonCatalogItem } from '../../core/canon/canonLibraryTypes';
import {
  extractReaderDisplayTitle,
  type CompanionTab,
} from '../../core/reader/readingPresentation';

export interface ReaderCompanionDrawerProps {
  open: boolean;
  activeTab: CompanionTab;
  onTabChange: (tab: CompanionTab) => void;
  onClose: () => void;
  entry: DharaniEntry;
  allEntries: DharaniEntry[];
  canonCatalog: CanonCatalogItem[];
  hasMeritIndicator?: boolean;
  hasReadableSource?: boolean;
  meritsBadgeText?: string | null;
  meritsContent?: React.ReactNode;
  originalContent?: React.ReactNode;
  linksContent?: React.ReactNode;
  onExpandFullAi?: (entry: DharaniEntry) => void;
}

interface CompanionChatMsg {
  id: string;
  role: 'user' | 'assistant';
  content: string;
}

export const InlineCompanionAiPane: React.FC<{
  entry: DharaniEntry;
  allEntries: DharaniEntry[];
  canonCatalog: CanonCatalogItem[];
  onExpandFullAi?: (entry: DharaniEntry) => void;
}> = React.memo(({ entry, allEntries, canonCatalog, onExpandFullAi }) => {
  const { shortTitle } = extractReaderDisplayTitle(entry.titleZh);
  const [messages, setMessages] = useState<CompanionChatMsg[]>([]);
  const [draft, setDraft] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [stageHint, setStageHint] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    abortRef.current?.abort();
    setMessages([]);
    setDraft('');
    setIsStreaming(false);
    setStageHint(null);
  }, [entry.id]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const quickPrompts = [
    `解析《${shortTitle}》的梵音发音要诀与轻重音律`,
    `结合本库原典说明《${shortTitle}》的核心功德与出处`,
    `用现代白话讲解《${shortTitle}》的大意与持诵要点`,
  ];

  const handleStop = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsStreaming(false);
    setStageHint(null);
  }, []);

  const handleAsk = useCallback(
    async (questionRaw: string) => {
      const q = questionRaw.trim();
      if (!q || isStreaming) return;

      const userMsg: CompanionChatMsg = {
        id: `u-${Date.now()}`,
        role: 'user',
        content: q,
      };
      const assistantId = `a-${Date.now() + 1}`;
      const historyForApi = [
        ...messages.slice(-6).map((m) => ({ role: m.role, content: m.content })),
        { role: 'user' as const, content: q },
      ];

      setMessages((prev) => [...prev, userMsg, { id: assistantId, role: 'assistant', content: '' }]);
      setDraft('');
      setIsStreaming(true);
      setStageHint('正在检索本库原典与功德依据…');

      const ctrl = new AbortController();
      abortRef.current = ctrl;

      try {
        const [{ retrieveWebsiteCorpusForQa }, { loadBuddhistQaSettings, streamBuddhistQaChat }] =
          await Promise.all([
            import('../../services/ai/sutraRagRetriever'),
            import('../../services/ai/buddhistQaService'),
          ]);

        const settings = loadBuddhistQaSettings();
        const retrieved = await retrieveWebsiteCorpusForQa({
          query: q,
          allEntries,
          canonCatalog,
          activeEntry: entry,
          includeActiveScripture: true,
          maxPassages: 4,
        });

        if (ctrl.signal.aborted) return;
        setStageHint('佛经大模型正在生成伴读解析…');

        await streamBuddhistQaChat({
          history: historyForApi,
          passages: retrieved.passages,
          activeScripture: retrieved.activeScripture,
          temperature: settings.temperature,
          customApiBaseUrl: settings.customApiBaseUrl,
          signal: ctrl.signal,
          onToken: (_delta, fullSoFar) => {
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, content: fullSoFar } : m))
            );
            bottomRef.current?.scrollIntoView({ block: 'nearest' });
          },
        });
      } catch (err) {
        if (!ctrl.signal.aborted) {
          const msg = err instanceof Error ? err.message : '伴读回答生成失败，请稍后重试。';
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? { ...m, content: m.content || `提示：${msg}` }
                : m
            )
          );
        }
      } finally {
        if (abortRef.current === ctrl) {
          abortRef.current = null;
        }
        setIsStreaming(false);
        setStageHint(null);
      }
    },
    [allEntries, canonCatalog, entry, isStreaming, messages]
  );

  return (
    <div className="companion-ai-pane">
      <div className="companion-ai-context-card">
        <div className="companion-ai-context-top">
          <span className="companion-ai-badge">
            <Sparkles size={13} />
            <span>MITRA 佛经伴读</span>
          </span>
          {onExpandFullAi && (
            <button
              type="button"
              className="companion-ai-expand-btn"
              onClick={() => onExpandFullAi(entry)}
              title="在完整佛经 AI 工作台中继续深度问答"
            >
              <Maximize2 size={12} />
              <span>全屏工作台</span>
            </button>
          )}
        </div>
        <div className="companion-ai-bound-title">
          已绑定当前典籍：<strong>《{shortTitle}》</strong>（{entry.taishoNo}）
        </div>
      </div>

      {messages.length === 0 ? (
        <div className="companion-ai-starters">
          <div className="companion-ai-starters-label">轻点直接发问（不离开当前诵读位置）：</div>
          {quickPrompts.map((prompt, idx) => (
            <button
              key={idx}
              type="button"
              className="companion-ai-starter-btn"
              onClick={() => void handleAsk(prompt)}
            >
              {prompt}
            </button>
          ))}
        </div>
      ) : (
        <div className="companion-ai-thread" role="log" aria-live="polite">
          {messages.map((m) => (
            <div key={m.id} className={`companion-ai-bubble is-${m.role}`}>
              {m.content || (isStreaming && m.role === 'assistant' ? '正在思考与引经据典…' : '')}
            </div>
          ))}
          {stageHint && (
            <div className="companion-ai-stage-hint">
              <Loader2 size={12} className="spin-icon" />
              <span>{stageHint}</span>
            </div>
          )}
          <div ref={bottomRef} />
        </div>
      )}

      <form
        className="companion-ai-composer"
        onSubmit={(e) => {
          e.preventDefault();
          void handleAsk(draft);
        }}
      >
        <input
          type="text"
          className="companion-ai-input"
          placeholder={`针对《${shortTitle}》提问…`}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          disabled={isStreaming}
        />
        {isStreaming ? (
          <button
            type="button"
            className="companion-ai-send-btn is-stop"
            onClick={handleStop}
            aria-label="停止生成"
            title="停止生成"
          >
            <Square size={13} />
          </button>
        ) : (
          <button
            type="submit"
            className="companion-ai-send-btn"
            disabled={!draft.trim()}
            aria-label="发送提问"
            title="发送提问"
          >
            <Send size={13} />
          </button>
        )}
      </form>
    </div>
  );
});

const ReaderCompanionDrawerInner: React.FC<ReaderCompanionDrawerProps> = ({
  open,
  activeTab,
  onTabChange,
  onClose,
  entry,
  allEntries,
  canonCatalog,
  hasMeritIndicator = false,
  hasReadableSource = false,
  meritsBadgeText,
  meritsContent,
  originalContent,
  linksContent,
  onExpandFullAi,
}) => {
  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        onClose();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <>
      <div
        className="companion-drawer-backdrop"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        id="reader-companion-drawer"
        className="reader-companion-drawer is-open"
        aria-label="右侧伴读与校勘抽屉"
      >
        <div className="mobile-sheet-grabber companion-mobile-grabber" aria-hidden="true" />
        <div className="companion-drawer-header">
          <div className="companion-drawer-tabs" role="tablist" aria-label="伴读视图切换">
            <button
              id="companion-tab-merits"
              type="button"
              role="tab"
              aria-selected={activeTab === 'merits'}
              className={`companion-tab-btn ${activeTab === 'merits' ? 'active' : ''}`}
              onClick={() => onTabChange('merits')}
            >
              <Sparkles size={13} />
              <span>功德</span>
              {hasMeritIndicator && !meritsBadgeText && (
                <span className="companion-tab-dot" aria-hidden="true" />
              )}
            </button>

            {hasReadableSource && (
              <button
                id="companion-tab-original"
                type="button"
                role="tab"
                aria-selected={activeTab === 'original'}
                className={`companion-tab-btn ${activeTab === 'original' ? 'active' : ''}`}
                onClick={() => onTabChange('original')}
              >
                <BookOpen size={13} />
                <span>原典</span>
              </button>
            )}

            <button
              id="companion-tab-links"
              type="button"
              role="tab"
              aria-selected={activeTab === 'links'}
              className={`companion-tab-btn ${activeTab === 'links' ? 'active' : ''}`}
              onClick={() => onTabChange('links')}
            >
              <Link2 size={13} />
              <span>双链</span>
            </button>

            <button
              id="companion-tab-ai"
              type="button"
              role="tab"
              aria-selected={activeTab === 'ai'}
              className={`companion-tab-btn ${activeTab === 'ai' ? 'active' : ''}`}
              onClick={() => onTabChange('ai')}
            >
              <Sparkles size={13} />
              <span>AI</span>
            </button>
          </div>

          <button
            id="btn-close-companion-drawer"
            type="button"
            className="companion-close-btn"
            onClick={onClose}
            aria-label="关闭伴读抽屉"
            title="关闭伴读抽屉 (Esc)"
          >
            <X size={15} />
          </button>
        </div>

        <div className="companion-drawer-body">
          {activeTab === 'merits' && meritsContent}
          {activeTab === 'original' &&
            (hasReadableSource ? (
              originalContent
            ) : (
              <div className="meta-box">
                <div className="meta-box-label">典籍提示</div>
                <div>本条目暂无独立原典正文源，可切至「双链」查看版本出处与关联证本。</div>
              </div>
            ))}
          {activeTab === 'links' && linksContent}
          {activeTab === 'ai' && (
            <InlineCompanionAiPane
              entry={entry}
              allEntries={allEntries}
              canonCatalog={canonCatalog}
              onExpandFullAi={onExpandFullAi}
            />
          )}
        </div>
      </aside>
    </>
  );
};

export const ReaderCompanionDrawer = React.memo(ReaderCompanionDrawerInner);
