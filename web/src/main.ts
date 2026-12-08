import './styles/tokens.css';
import './styles/controls.css';
import './styles/layout.css';

import type { PrimaryView } from './types/course';
import { state, subscribeAppRender } from './state/store';
import { syncStateFromHash } from './state/router';
import {
  bindTopbarEvents,
  buildTopbarHtml,
  syncTopbarActiveTab,
} from './components/topbar';
import { handleExplorerKeydown, renderExplorerView } from './views/explorerView';
import { renderArchiveView } from './views/archiveView';
import { handleSlidesKeydown, renderSlidesView } from './views/slidesView';
import { preloadPdfEngine } from './services/pdfRenderer';

let shellInitialized = false;
let lastRenderedView: PrimaryView | null = null;

function ensureAppShell(app: HTMLElement): HTMLElement {
  if (!shellInitialized) {
    app.innerHTML = `
      ${buildTopbarHtml()}
      <main id="workspace-container" class="workspace"></main>
    `;
    bindTopbarEvents(app);
    shellInitialized = true;
  }
  return app.querySelector<HTMLElement>('#workspace-container')!;
}

function renderApp(): void {
  const app = document.querySelector<HTMLElement>('#app');
  if (!app) return;

  const workspace = ensureAppShell(app);
  syncTopbarActiveTab(app);

  const viewChanged = lastRenderedView !== null && lastRenderedView !== state.view;
  lastRenderedView = state.view;

  if (state.view === 'explorer') {
    renderExplorerView(workspace);
  } else if (state.view === 'archive') {
    renderArchiveView(workspace);
  } else {
    renderSlidesView(workspace);
  }

  if (viewChanged) {
    workspace.classList.remove('view-enter');
    void workspace.offsetWidth;
    workspace.classList.add('view-enter');
  }
}

window.addEventListener('keydown', (e) => {
  const activeTag = (document.activeElement as HTMLElement | null)?.tagName;
  const inInput = activeTag === 'INPUT' || activeTag === 'SELECT' || activeTag === 'TEXTAREA';

  if (e.key === '/' && !inInput) {
    e.preventDefault();
    document.querySelector<HTMLInputElement>('#global-search-input')?.focus();
    return;
  }

  if (inInput) return;

  if (state.view === 'slides') {
    handleSlidesKeydown(e);
  } else if (state.view === 'explorer') {
    handleExplorerKeydown(e);
  }
});

window.addEventListener('hashchange', () => {
  syncStateFromHash();
  renderApp();
});

subscribeAppRender(renderApp);
syncStateFromHash();
renderApp();

// Fetch PDF.js after the first screen has painted, so opening a PDF later is instant.
const idle = window.requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 1500));
idle(() => preloadPdfEngine());
