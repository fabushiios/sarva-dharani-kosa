import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { isChunkLoadError, recoverFromChunkLoadError } from '../../core/network/chunkLoadRecovery';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  scopeLabel?: string;
  onReset?: () => void;
  resetKey?: string | number;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const msg = error instanceof Error ? error.message : String(error || '未知渲染异常');
    return { hasError: true, errorMessage: msg };
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, errorMessage: '' });
    }
  }

  componentDidCatch(error: unknown): void {
    if (typeof console !== 'undefined' && typeof console.error === 'function') {
      console.error('[ErrorBoundary]', this.props.scopeLabel || 'App', error);
    }
    if (isChunkLoadError(error)) {
      void recoverFromChunkLoadError(error);
    }
  }

  private handleRetry = (): void => {
    if (isChunkLoadError(this.state.errorMessage)) {
      void recoverFromChunkLoadError(new Error(this.state.errorMessage), { force: true });
      return;
    }
    this.setState({ hasError: false, errorMessage: '' });
    this.props.onReset?.();
  };

  private handleReload = (): void => {
    void recoverFromChunkLoadError(new Error(this.state.errorMessage || 'manual-reload'), {
      force: true,
    });
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const scope = this.props.scopeLabel || '当前模块';
    const isChunkError =
      isChunkLoadError(this.state.errorMessage) ||
      /dynamically imported module|Loading chunk/i.test(this.state.errorMessage);

    return (
      <div
        role="alert"
        className="section-panel"
        style={{
          margin: '1rem auto',
          maxWidth: '640px',
          padding: '1.35rem 1.5rem',
          borderLeft: '4px solid var(--accent-vermilion)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', marginBottom: '0.55rem' }}>
          <AlertTriangle size={18} color="var(--accent-vermilion)" />
          <h3 style={{ fontSize: '1.02rem', fontWeight: 700, margin: 0 }}>
            {scope}载入遇到异常
          </h3>
        </div>
        <p style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', lineHeight: 1.6, marginBottom: '0.75rem' }}>
          {isChunkError
            ? '检测到站点刚更新或网络连接短暂中断，重新加载页面即可恢复最新版本。'
            : '页面组件渲染时出现意外错误，您可以重试当前视图或刷新页面。'}
        </p>
        {this.state.errorMessage && (
          <pre
            style={{
              fontSize: '0.74rem',
              color: 'var(--text-muted)',
              background: 'var(--bg-elevated)',
              padding: '0.5rem 0.7rem',
              borderRadius: '6px',
              overflowX: 'auto',
              marginBottom: '0.85rem',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
            }}
          >
            {this.state.errorMessage}
          </pre>
        )}
        <div style={{ display: 'flex', gap: '0.55rem', flexWrap: 'wrap' }}>
          <button type="button" className="btn-scholarly primary" onClick={this.handleRetry}>
            <RotateCcw size={14} />
            <span>重试当前视图</span>
          </button>
          <button type="button" className="btn-scholarly" onClick={this.handleReload}>
            <span>刷新页面</span>
          </button>
        </div>
      </div>
    );
  }
}

export default ErrorBoundary;
