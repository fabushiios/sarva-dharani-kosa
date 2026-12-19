import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import './styles/base.css';
import './styles/layout.css';
import './styles/reader.css';
import './styles/components.css';
import './styles/originalReader.css';
import './styles/buddhistAiQa.css';
import './styles/scriptorium.css';
import './styles/theater.css';
import App from './App';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { initEdgeOriginRouter } from './core/network/edgeOriginRouter';

initEdgeOriginRouter();

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <ErrorBoundary scopeLabel="梵音宝典应用">
        <App />
      </ErrorBoundary>
    </StrictMode>
  );
}
