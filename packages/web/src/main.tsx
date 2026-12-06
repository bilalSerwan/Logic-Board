import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { startConnection } from './state/store';
import './theme/tokens.css';
import './theme/app.css';

declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string | string[];
  }
}
// Fonts are served by the LogicBoard server (copied from the Excalidraw package), not a CDN.
window.EXCALIDRAW_ASSET_PATH = `${location.origin}/`;

startConnection();
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
