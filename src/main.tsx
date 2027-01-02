import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import './styles/base.css';
import './styles/theater-home.css';
import { ClientBootstrap } from './TheaterFastBoot';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { installChunkErrorRecovery } from './core/network/chunkLoadRecovery';

installChunkErrorRecovery();

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <ErrorBoundary scopeLabel="梵音宝典应用">
        <ClientBootstrap />
      </ErrorBoundary>
    </StrictMode>
  );
}

// Defer multi-origin edge router initialization until after First Paint so 36 KB router code
// never blocks initial Discovery Home hydration.
if (typeof window !== 'undefined') {
  window.requestAnimationFrame(() => {
    window.setTimeout(() => {
      void import('./core/network/edgeOriginRouter')
        .then((m) => m.initEdgeOriginRouter())
        .catch(() => {});
    }, 120);
  });
}
