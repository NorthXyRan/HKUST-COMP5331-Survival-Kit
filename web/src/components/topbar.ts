import type { PrimaryView } from '../types/course';
import { escapeHtml, repo } from '../data/repository';
import { state } from '../state/store';
import {
  navigateToArchive,
  navigateToExplorer,
  navigateToSlide,
} from '../state/router';
import { enhanceSlidingPills } from './slidingPill';
import { icons } from './icons';

const GITHUB_REPO_URL = 'https://github.com/NorthXyRan/HKUST-COMP5331-Survival-Kit';

export function buildTopbarHtml(): string {
  return `
    <header class="topbar">
      <a class="brand-group" href="#explorer/overview" data-nav-root="explorer">
        <span class="brand-wordmark">COMP5331</span>
        <span class="brand-subtitle">Knowledge Discovery in Databases · HKUST Survival Kit</span>
      </a>

      <nav class="nav-tabs" role="tablist" aria-label="Primary views" data-pill-group="primary-nav">
        <button class="nav-tab" role="tab" aria-selected="${state.view === 'explorer'}" data-switch-view="explorer">
          Explorer
        </button>
        <button class="nav-tab" role="tab" aria-selected="${state.view === 'archive'}" data-switch-view="archive">
          Paper Archive
        </button>
        <button class="nav-tab" role="tab" aria-selected="${state.view === 'slides'}" data-switch-view="slides">
          Lecture Slides
        </button>
      </nav>

      <div class="topbar-right">
        <div class="global-search-wrap">
          <input
            id="global-search-input"
            class="global-search-input"
            type="search"
            placeholder="Search topics, slides, or questions (/)"
            autocomplete="off"
            aria-label="Search topics, slides, or past questions"
          />
          <div id="global-search-dropdown" class="search-dropdown" hidden></div>
        </div>

        <a
          class="github-repo-link"
          href="${GITHUB_REPO_URL}"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="View source repository on GitHub"
          title="View on GitHub"
        >
          ${icons.github}
        </a>
      </div>
    </header>
  `;
}

let outsideSearchListenerBound = false;

export function bindTopbarEvents(root: HTMLElement): void {
  root.querySelector('[data-nav-root="explorer"]')?.addEventListener('click', (e) => {
    e.preventDefault();
    navigateToExplorer({ lens: 'overview', entityId: null });
  });

  root.querySelectorAll<HTMLButtonElement>('[data-switch-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const v = btn.dataset.switchView as PrimaryView;
      if (v === 'explorer') {
        navigateToExplorer();
      } else if (v === 'archive') {
        navigateToArchive();
      } else if (v === 'slides') {
        navigateToSlide(state.slideDeckId, state.slidePage);
      }
    });
  });

  const searchInput = root.querySelector<HTMLInputElement>('#global-search-input');
  const dropdown = root.querySelector<HTMLDivElement>('#global-search-dropdown');
  if (!searchInput || !dropdown) return;

  const runSearch = () => {
    const q = searchInput.value.trim();
    if (!q) {
      dropdown.hidden = true;
      dropdown.innerHTML = '';
      return;
    }

    const hits = repo.search(q, 24);
    if (hits.length === 0) {
      dropdown.innerHTML = `<div class="search-result-item"><div class="search-result-meta">No matching topics, questions, or slides.</div></div>`;
      dropdown.hidden = false;
      return;
    }

    dropdown.innerHTML = hits
      .map(
        (h, idx) => `
        <button class="search-result-item" type="button" data-search-idx="${idx}">
          <div class="search-result-title">${escapeHtml(h.title)}</div>
          <div class="search-result-meta tabular">${escapeHtml(h.meta)}</div>
        </button>
      `
      )
      .join('');
    dropdown.hidden = false;

    dropdown.querySelectorAll<HTMLButtonElement>('[data-search-idx]').forEach((el) => {
      el.addEventListener('click', () => {
        const hit = hits[Number(el.dataset.searchIdx)];
        dropdown.hidden = true;
        searchInput.value = '';
        if (!hit) return;
        if (hit.kind === 'topic') {
          navigateToExplorer({ lens: 'topics', entityId: hit.targetId });
        } else if (hit.kind === 'question') {
          navigateToExplorer({ entityId: hit.targetId });
        } else if (hit.kind === 'slide') {
          navigateToSlide(hit.targetId, hit.page ?? 1);
        }
      });
    });
  };

  searchInput.addEventListener('input', runSearch);
  searchInput.addEventListener('focus', () => {
    if (searchInput.value.trim()) runSearch();
  });

  if (!outsideSearchListenerBound) {
    outsideSearchListenerBound = true;
    document.addEventListener('click', (e) => {
      const inp = document.querySelector('#global-search-input');
      const dd = document.querySelector<HTMLDivElement>('#global-search-dropdown');
      if (inp && dd && !inp.contains(e.target as Node) && !dd.contains(e.target as Node)) {
        dd.hidden = true;
      }
    });
  }

  enhanceSlidingPills(root, true);
}

export function syncTopbarActiveTab(root: ParentNode): void {
  const nav = root.querySelector<HTMLElement>('[data-pill-group="primary-nav"]');
  if (!nav) return;
  nav.querySelectorAll<HTMLButtonElement>('[data-switch-view]').forEach((btn) => {
    const isActive = btn.dataset.switchView === state.view;
    btn.setAttribute('aria-selected', String(isActive));
  });
  enhanceSlidingPills(nav, false);
}
