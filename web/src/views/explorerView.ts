import type { ExplorerLens } from '../types/course';
import { escapeHtml, repo } from '../data/repository';
import { selectExplorerQuestion, state } from '../state/store';
import { updateHash } from '../state/router';
import { KnowledgeGraphRenderer } from '../graphs/knowledgeGraph';
import { CombinedOverviewRenderer } from '../graphs/combinedGraph';
import { QuestionGraphRenderer } from '../graphs/questionGraph';
import { mountGraphInspector, type GraphInspectorCallbacks } from '../components/graphInspector';
import { bindSplitter, clampInspectorWidth } from '../components/splitter';
import { enhanceSlidingPills } from '../components/slidingPill';
import { icons } from '../components/icons';
import { isPhoneLayout } from '../components/viewport';

/** On phones the inspector sits below the graph: bring the question reader into view. */
function revealInspectorOnPhone(inspector: HTMLElement): void {
  if (!isPhoneLayout()) return;
  requestAnimationFrame(() => inspector.scrollIntoView({ behavior: 'smooth', block: 'start' }));
}

let kgRenderer: KnowledgeGraphRenderer | null = null;
let combRenderer: CombinedOverviewRenderer | null = null;
let ygRenderer: QuestionGraphRenderer | null = null;

export function renderExplorerView(container: HTMLElement): void {
  const chapterOptions = repo.db.chapters
    .map(
      (c) =>
        `<option value="${c.id}" ${state.expChapterFilter === c.id ? 'selected' : ''}>${escapeHtml(c.code + ' · ' + c.shortTitle)}</option>`
    )
    .join('');

  const yearQuestions = repo.db.questions.filter(
    (q) => state.expYearCategory === 'all' || q.category === state.expYearCategory
  );

  container.className = 'workspace';
  container.style.setProperty('--inspector-w', `${clampInspectorWidth(state.inspectorWidth, 340)}px`);

  container.innerHTML = `
    <section class="pane-main">
      <div class="toolbar">
        <div class="toolbar-group">
          <div class="segmented" role="group" aria-label="Explorer graph perspective" data-pill-group="explorer-lens">
            <button class="segmented-option" type="button" aria-pressed="${state.explorerLens === 'overview'}" data-exp-lens="overview">Total overview</button>
            <button class="segmented-option" type="button" aria-pressed="${state.explorerLens === 'topics'}" data-exp-lens="topics">By topic</button>
            <button class="segmented-option" type="button" aria-pressed="${state.explorerLens === 'years'}" data-exp-lens="years">By year</button>
          </div>

          ${
            state.explorerLens === 'overview'
              ? `
              <select class="select-control" id="comb-links-select" aria-label="Cross-graph links visibility">
                <option value="all" ${state.expShowAllCrossLinks ? 'selected' : ''}>Cross-links: All relationships</option>
                <option value="selected" ${!state.expShowAllCrossLinks ? 'selected' : ''}>Cross-links: Selected node only</option>
              </select>
              <span class="toolbar-readout tabular">${repo.db.chapters.length + repo.db.topics.length + repo.db.questions.length + 14} nodes</span>
            `
              : state.explorerLens === 'topics'
                ? `
                <select class="select-control" id="exp-chapter-select" aria-label="Filter by chapter">
                  <option value="all" ${state.expChapterFilter === 'all' ? 'selected' : ''}>All 13 chapters</option>
                  ${chapterOptions}
                </select>

                <select class="select-control" id="exp-freq-select" aria-label="Filter by exam frequency">
                  <option value="all" ${!state.expHighFreqOnly ? 'selected' : ''}>All ${repo.db.topics.length} topics</option>
                  <option value="core" ${state.expHighFreqOnly ? 'selected' : ''}>Core exam topics (3+ finals)</option>
                </select>

                <button
                  class="btn-control ${state.expShowTopicQuestions ? 'is-active' : ''}"
                  type="button"
                  id="exp-toggle-qsat-btn"
                  aria-pressed="${state.expShowTopicQuestions}"
                >
                  <span>Subgraph questions: ${state.expShowTopicQuestions ? 'On' : 'Off'}</span>
                </button>
              `
                : `
                <select class="select-control" id="exp-year-cat-select" aria-label="Filter timeline by source">
                  <option value="all" ${state.expYearCategory === 'all' ? 'selected' : ''}>All sources (${repo.db.questions.length})</option>
                  <option value="final" ${state.expYearCategory === 'final' ? 'selected' : ''}>COMP5331 Finals</option>
                  <option value="inclass" ${state.expYearCategory === 'inclass' ? 'selected' : ''}>2026F In-class</option>
                  <option value="homework" ${state.expYearCategory === 'homework' ? 'selected' : ''}>Homework</option>
                  <option value="sister-exam" ${state.expYearCategory === 'sister-exam' ? 'selected' : ''}>Sister courses</option>
                </select>
                <span class="toolbar-readout tabular">${yearQuestions.length} questions</span>
              `
          }
        </div>

        <div class="toolbar-group">
          <button class="btn-control" type="button" id="exp-fit-btn">${icons.fit}<span>Fit view</span></button>
          <button class="btn-control" type="button" id="exp-reset-layout-btn">${icons.reset}<span>Reset layout</span></button>
          ${state.expSelectedId ? `<button class="btn-control" type="button" id="exp-clear-btn"><span>Overview</span></button>` : ''}
        </div>
      </div>

      <div class="graph-stage" id="explorer-stage">
        <div class="graph-legend-bar">
          ${
            state.explorerLens === 'overview'
              ? `<span>Left: 2017-2026 Problem Archive · Right: 13-Chapter Knowledge Graph</span>
                 <span>Click any year or chapter to zoom in · Click any question to read PDF</span>`
              : state.explorerLens === 'topics'
                ? `<span>Click a chapter or topic to zoom in & reveal linked question nodes · Scroll out to return · Drag freely</span>
                   <span>Hollow ring = cross-chapter bridge</span>`
                : `<span>Click any year or paper hub to zoom in & show question numbers · Click any question to read PDF</span>`
          }
        </div>
      </div>
    </section>

    <div class="pane-splitter" id="pane-splitter" role="separator" aria-orientation="vertical"></div>

    <aside class="pane-inspector" id="explorer-inspector"></aside>
  `;

  bindSplitter(container);
  enhanceSlidingPills(container);

  const inspector = container.querySelector<HTMLElement>('#explorer-inspector')!;
  const stage = container.querySelector<HTMLElement>('#explorer-stage')!;

  const inspectorCallbacks: GraphInspectorCallbacks = {
    onFocusTopic: (tid) => {
      state.expSelectedId = tid;
      state.expSelectedType = 'topic';
      state.expParentId = tid;
      updateHash(`explorer/${state.explorerLens}/${tid}`);
      if (kgRenderer && state.explorerLens === 'topics') {
        kgRenderer.setSelected(tid, true);
      }
      mountGraphInspector(inspector, inspectorCallbacks);
    },
    onFocusChapter: (cid) => {
      state.expSelectedId = cid;
      state.expSelectedType = 'chapter';
      state.expParentId = cid;
      updateHash(`explorer/${state.explorerLens}/${cid}`);
      if (kgRenderer && state.explorerLens === 'topics') {
        kgRenderer.setSelected(cid, true);
      }
      mountGraphInspector(inspector, inspectorCallbacks);
    },
    onHighlightQuestionOnGraph: (qid) => {
      kgRenderer?.setHighlightedQuestion(qid);
      ygRenderer?.setSelectedQuestion(qid);
    },
  };

  // Lens switching
  container.querySelectorAll<HTMLButtonElement>('[data-exp-lens]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.explorerLens = btn.dataset.expLens as ExplorerLens;
      const idSuffix = state.expSelectedId ? `/${state.expSelectedId}` : '';
      updateHash(`explorer/${state.explorerLens}${idSuffix}`);
      renderExplorerView(container);
    });
  });

  container.querySelector<HTMLSelectElement>('#comb-links-select')?.addEventListener('change', (e) => {
    state.expShowAllCrossLinks = (e.target as HTMLSelectElement).value === 'all';
    combRenderer?.setShowAllCrossLinks(state.expShowAllCrossLinks);
  });

  container.querySelector<HTMLSelectElement>('#exp-chapter-select')?.addEventListener('change', (e) => {
    state.expChapterFilter = (e.target as HTMLSelectElement).value;
    if (state.expChapterFilter !== 'all') {
      state.expSelectedId = state.expChapterFilter;
      state.expSelectedType = 'chapter';
      state.expParentId = state.expChapterFilter;
    }
    renderExplorerView(container);
  });

  container.querySelector<HTMLSelectElement>('#exp-freq-select')?.addEventListener('change', (e) => {
    state.expHighFreqOnly = (e.target as HTMLSelectElement).value === 'core';
    renderExplorerView(container);
  });

  container.querySelector<HTMLButtonElement>('#exp-toggle-qsat-btn')?.addEventListener('click', (e) => {
    state.expShowTopicQuestions = !state.expShowTopicQuestions;
    const btn = e.currentTarget as HTMLButtonElement;
    btn.classList.toggle('is-active', state.expShowTopicQuestions);
    btn.setAttribute('aria-pressed', String(state.expShowTopicQuestions));
    btn.innerHTML = `<span>Subgraph questions: ${state.expShowTopicQuestions ? 'On' : 'Off'}</span>`;
    kgRenderer?.setShowTopicQuestions(state.expShowTopicQuestions);
  });

  container.querySelector<HTMLSelectElement>('#exp-year-cat-select')?.addEventListener('change', (e) => {
    state.expYearCategory = (e.target as HTMLSelectElement).value;
    renderExplorerView(container);
  });

  container.querySelector('#exp-clear-btn')?.addEventListener('click', () => {
    state.expSelectedId = null;
    state.expSelectedType = null;
    state.expParentId = null;
    updateHash(`explorer/${state.explorerLens}`);
    if (kgRenderer && state.explorerLens === 'topics') {
      kgRenderer.resetZoomOnly(true);
      mountGraphInspector(inspector, inspectorCallbacks);
    } else {
      renderExplorerView(container);
    }
  });

  // Mount the active lens renderer
  kgRenderer?.destroy();
  combRenderer?.destroy();
  ygRenderer?.destroy();
  kgRenderer = null;
  combRenderer = null;
  ygRenderer = null;

  if (state.explorerLens === 'overview') {
    combRenderer = new CombinedOverviewRenderer(
      stage,
      repo.db.chapters,
      repo.db.topics,
      repo.db.edges,
      repo.db.questions,
      {
        onSelectTopicOrChapter: (id, type) => {
          state.expSelectedId = id;
          state.expSelectedType = type;
          state.expParentId = id;
          updateHash(`explorer/overview/${id}`);
          mountGraphInspector(inspector, inspectorCallbacks);
        },
        onSelectQuestion: (qid) => {
          const q = repo.questionById.get(qid);
          selectExplorerQuestion(qid, q?.primaryTopicId);
          updateHash(`explorer/overview/${qid}`);
          mountGraphInspector(inspector, inspectorCallbacks);
          revealInspectorOnPhone(inspector);
        },
        onClearSelection: () => {
          state.expSelectedId = null;
          state.expSelectedType = null;
          state.expParentId = null;
          updateHash('explorer/overview');
          mountGraphInspector(inspector, inspectorCallbacks);
        },
      }
    );
    combRenderer.render(state.expShowAllCrossLinks);

    container.querySelector('#exp-fit-btn')?.addEventListener('click', () => {
      combRenderer?.fitToView(true);
    });
    container.querySelector('#exp-reset-layout-btn')?.addEventListener('click', () => {
      combRenderer?.render(state.expShowAllCrossLinks);
    });
  } else if (state.explorerLens === 'topics') {
    kgRenderer = new KnowledgeGraphRenderer(
      stage,
      repo.db.chapters,
      repo.db.topics,
      repo.db.edges,
      repo.questionsByTopic,
      {
        onSelectNode: (id, nodeType) => {
          state.expSelectedId = id;
          state.expSelectedType = nodeType;
          state.expParentId = id;
          updateHash(id ? `explorer/topics/${id}` : 'explorer/topics');
          mountGraphInspector(inspector, inspectorCallbacks);
        },
        onSelectQuestion: (qid, parentTopicId) => {
          selectExplorerQuestion(qid, parentTopicId);
          updateHash(`explorer/topics/${qid}`);
          mountGraphInspector(inspector, inspectorCallbacks);
          revealInspectorOnPhone(inspector);
        },
      }
    );
    kgRenderer.render(state.expChapterFilter, state.expHighFreqOnly, state.expShowTopicQuestions);

    if (state.expSelectedId) {
      if (state.expSelectedType === 'question') {
        const focusTarget =
          state.expParentId || repo.questionById.get(state.expSelectedId)?.primaryTopicId || null;
        if (focusTarget) {
          kgRenderer.setSelected(focusTarget, true);
          kgRenderer.setHighlightedQuestion(state.expSelectedId);
        }
      } else {
        kgRenderer.setSelected(state.expSelectedId, true);
      }
    }

    container.querySelector('#exp-fit-btn')?.addEventListener('click', () => {
      state.expSelectedId = null;
      state.expSelectedType = null;
      state.expParentId = null;
      updateHash('explorer/topics');
      kgRenderer?.resetZoomOnly(true);
      mountGraphInspector(inspector, inspectorCallbacks);
    });

    container.querySelector('#exp-reset-layout-btn')?.addEventListener('click', () => {
      state.expSelectedId = null;
      state.expSelectedType = null;
      state.expParentId = null;
      state.expChapterFilter = 'all';
      state.expHighFreqOnly = false;
      updateHash('explorer/topics');
      renderExplorerView(container);
    });
  } else {
    ygRenderer = new QuestionGraphRenderer(
      stage,
      repo.db.chapters,
      repo.db.topics,
      repo.db.sets,
      {
        onSelectQuestion: (qid) => {
          const q = repo.questionById.get(qid);
          selectExplorerQuestion(qid, q?.primaryTopicId);
          updateHash(`explorer/years/${qid}`);
          mountGraphInspector(inspector, inspectorCallbacks);
          revealInspectorOnPhone(inspector);
        },
      }
    );
    ygRenderer.render(
      'year',
      yearQuestions,
      state.expSelectedType === 'question' ? state.expSelectedId : null
    );

    container.querySelector('#exp-fit-btn')?.addEventListener('click', () => {
      ygRenderer?.fitToView(true);
    });
    container.querySelector('#exp-reset-layout-btn')?.addEventListener('click', () => {
      ygRenderer?.render(
        'year',
        yearQuestions,
        state.expSelectedType === 'question' ? state.expSelectedId : null
      );
    });
  }

  mountGraphInspector(inspector, inspectorCallbacks);
}
