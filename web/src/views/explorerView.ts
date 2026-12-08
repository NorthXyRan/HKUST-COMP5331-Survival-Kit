import type { ExplorerLens, QuestionItem } from '../types/course';
import { escapeHtml, repo } from '../data/repository';
import { selectExplorerQuestion, state } from '../state/store';
import { navigateToExplorer, updateHash } from '../state/router';
import { KnowledgeGraphRenderer } from '../graphs/knowledgeGraph';
import { CombinedOverviewRenderer } from '../graphs/combinedGraph';
import { QuestionGraphRenderer } from '../graphs/questionGraph';
import {
  circlePath,
  parseYearEntity,
  sourceLegendHtml,
  type GraphEntity,
  type GraphEntityType,
  type SelectOptions,
} from '../graphs/graphKit';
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
/** Bound to the mounted explorer (main.ts only routes Esc here while it is showing). */
let focusFromOutside: ((entity: GraphEntity | null, parentId?: string | null) => void) | null = null;
let crumbTrailNow: () => Crumb[] = () => [];

const LENS_LABEL: Record<ExplorerLens, string> = {
  overview: 'Overview',
  topics: 'By topic',
  years: 'By year',
};

/** Which selections each lens can show. */
const LENS_TYPES: Record<ExplorerLens, GraphEntityType[]> = {
  overview: ['year', 'chapter', 'topic', 'question'],
  topics: ['chapter', 'topic', 'question'],
  years: ['year', 'question'],
};

const SOURCES: Array<{ id: string; label: string }> = [
  { id: 'all', label: 'All sources' },
  { id: 'final', label: 'Finals' },
  { id: 'homework', label: 'Homework' },
  { id: 'inclass', label: 'In-class' },
  { id: 'sister-exam', label: 'Sister courses' },
];

interface Crumb {
  label: string;
  entity: GraphEntity | null;
  parentId?: string | null;
}

function currentEntity(): GraphEntity | null {
  return state.expSelectedId && state.expSelectedType
    ? { type: state.expSelectedType, id: state.expSelectedId }
    : null;
}

function sourceQuestions(): QuestionItem[] {
  return repo.db.questions.filter((q) => state.expSource === 'all' || q.category === state.expSource);
}

/** The topic/chapter/year a question is shown under in the current lens. */
function effectiveParent(q: QuestionItem): string {
  const p = state.expParentId;
  if (state.explorerLens === 'years') return `year-${q.year}`;
  const isYear = parseYearEntity(p) !== null;
  if (state.explorerLens === 'topics') {
    return p && !isYear && (repo.topicById.has(p) || repo.chapterById.has(p)) ? p : q.primaryTopicId;
  }
  return p ?? `year-${q.year}`;
}

/** Parent for a question picked on the overview graph: the current focus if it links to it, else its year. */
function overviewParentFor(q: QuestionItem): string {
  const ctx = state.expSelectedType === 'question' ? state.expParentId : state.expSelectedId;
  if (ctx) {
    const year = parseYearEntity(ctx);
    if (year !== null && year === q.year) return ctx;
    if (repo.topicById.has(ctx) && q.topicIds.includes(ctx)) return ctx;
    if (repo.chapterById.has(ctx) && q.topicIds.some((t) => repo.topicById.get(t)?.chapterId === ctx)) return ctx;
  }
  return `year-${q.year}`;
}

function crumbTrail(): Crumb[] {
  const trail: Crumb[] = [{ label: LENS_LABEL[state.explorerLens], entity: null }];
  const chapterCrumb = (cid: string | undefined) => {
    const ch = cid ? repo.chapterById.get(cid) : undefined;
    if (ch) trail.push({ label: ch.shortTitle, entity: { type: 'chapter', id: ch.id } });
  };
  const topicCrumb = (tid: string) => {
    const t = repo.topicById.get(tid);
    if (!t) return;
    chapterCrumb(t.chapterId);
    trail.push({ label: t.title, entity: { type: 'topic', id: t.id } });
  };
  const id = state.expSelectedId;
  switch (state.expSelectedType) {
    case 'year':
      trail.push({ label: String(parseYearEntity(id)), entity: { type: 'year', id: id! } });
      break;
    case 'chapter':
      chapterCrumb(id!);
      break;
    case 'topic':
      topicCrumb(id!);
      break;
    case 'question': {
      const q = repo.questionById.get(id!);
      if (!q) break;
      const parent = effectiveParent(q);
      const year = parseYearEntity(parent);
      if (year !== null) trail.push({ label: String(year), entity: { type: 'year', id: parent } });
      else if (repo.topicById.has(parent)) topicCrumb(parent);
      else chapterCrumb(parent);
      trail.push({ label: q.label, entity: { type: 'question', id: q.id }, parentId: parent });
      break;
    }
  }
  return trail;
}

/** Esc walks one step up the breadcrumb; at the top it clears and returns the camera. */
export function handleExplorerKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Escape' || e.metaKey || e.ctrlKey || e.altKey || !focusFromOutside) return;
  const trail = crumbTrailNow();
  if (trail.length < 2) return;
  e.preventDefault();
  const up = trail[trail.length - 2];
  focusFromOutside(up.entity, up.parentId);
}

function legendHtml(): string {
  const hint = '<span class="legend-hint">Esc steps back</span>';
  if (state.explorerLens === 'overview') {
    return `${sourceLegendHtml()}<span class="legend-note">Colour shows the chapter</span>${hint}`;
  }
  if (state.explorerLens === 'topics') {
    const ring = `<svg class="legend-glyph" viewBox="-7 -7 14 14" aria-hidden="true"><path d="${circlePath(5)}" fill="#fff" stroke="#8a79a6" stroke-width="2"/></svg>`;
    return `<span class="legend-item">${ring}Cross-chapter topic</span><span class="legend-item"><b class="legend-badge tabular">3y</b>Finals it appeared in</span>${state.expShowTopicQuestions ? sourceLegendHtml() : ''}${hint}`;
  }
  const paper = `<svg class="legend-glyph" viewBox="-7 -7 14 14" aria-hidden="true"><path d="${circlePath(5)}" fill="#fff" stroke="#8b9ab0" stroke-width="2"/></svg>`;
  return `<span class="legend-item">${paper}Paper</span>${sourceLegendHtml()}<span class="legend-note">Colour shows the chapter</span>${hint}`;
}

export function renderExplorerView(container: HTMLElement): void {
  const chapterOptions = repo.db.chapters
    .map(
      (c) =>
        `<option value="${c.id}" ${state.expChapterFilter === c.id ? 'selected' : ''}>${escapeHtml(c.code + ' · ' + c.shortTitle)}</option>`
    )
    .join('');

  const questions = sourceQuestions();
  const countFor = (id: string) =>
    id === 'all' ? repo.db.questions.length : repo.db.questions.filter((q) => q.category === id).length;
  const sourceSelect = `
    <select class="select-control" id="exp-source-select" aria-label="Question source">
      ${SOURCES.map((s) => `<option value="${s.id}" ${state.expSource === s.id ? 'selected' : ''}>${s.label} (${countFor(s.id)})</option>`).join('')}
    </select>`;

  // Drop a selection the new lens cannot show.
  if (state.expSelectedType && !LENS_TYPES[state.explorerLens].includes(state.expSelectedType)) {
    state.expSelectedId = null;
    state.expSelectedType = null;
    state.expParentId = null;
  }
  // A question hidden by the source filter cannot stay selected on Overview / By year.
  if (
    state.expSelectedType === 'question' &&
    state.explorerLens !== 'topics' &&
    !questions.some((q) => q.id === state.expSelectedId)
  ) {
    state.expSelectedId = null;
    state.expSelectedType = null;
    state.expParentId = null;
  }

  container.className = 'workspace';
  container.style.setProperty('--inspector-w', `${clampInspectorWidth(state.inspectorWidth, 340)}px`);

  const lensControls =
    state.explorerLens === 'topics'
      ? `
        <select class="select-control" id="exp-chapter-select" aria-label="Chapter">
          <option value="all" ${state.expChapterFilter === 'all' ? 'selected' : ''}>All 13 chapters</option>
          ${chapterOptions}
        </select>
        <select class="select-control" id="exp-freq-select" aria-label="Topics shown">
          <option value="all" ${!state.expHighFreqOnly ? 'selected' : ''}>All ${repo.db.topics.length} topics</option>
          <option value="core" ${state.expHighFreqOnly ? 'selected' : ''}>Topics in 3+ finals</option>
        </select>
        <button class="btn-control ${state.expShowTopicQuestions ? 'is-active' : ''}" type="button" id="exp-toggle-qsat-btn" aria-pressed="${state.expShowTopicQuestions}">
          <span>Show questions</span>
        </button>`
      : `${sourceSelect}<span class="toolbar-readout tabular">${questions.length} questions</span>`;

  container.innerHTML = `
    <section class="pane-main">
      <div class="toolbar">
        <div class="toolbar-group">
          <div class="segmented" role="group" aria-label="Graph view" data-pill-group="explorer-lens">
            ${(Object.keys(LENS_LABEL) as ExplorerLens[])
              .map(
                (lens) =>
                  `<button class="segmented-option" type="button" aria-pressed="${state.explorerLens === lens}" data-exp-lens="${lens}">${LENS_LABEL[lens]}</button>`
              )
              .join('')}
          </div>
          ${lensControls}
        </div>
        <div class="toolbar-group">
          <button class="btn-control btn-icon-only" type="button" id="exp-fit-btn" title="Fit view" aria-label="Fit view">${icons.fit}</button>
          <button class="btn-control btn-icon-only" type="button" id="exp-reset-layout-btn" title="Reset layout" aria-label="Reset layout">${icons.reset}</button>
        </div>
      </div>

      <div class="graph-stage" id="explorer-stage">
        <nav class="graph-crumbs" id="exp-crumbs" aria-label="Graph location"></nav>
        <div class="graph-legend-bar">${legendHtml()}</div>
      </div>
    </section>

    <div class="pane-splitter" id="pane-splitter" role="separator" aria-orientation="vertical"></div>

    <aside class="pane-inspector" id="explorer-inspector"></aside>
  `;

  bindSplitter(container);
  enhanceSlidingPills(container);

  const inspector = container.querySelector<HTMLElement>('#explorer-inspector')!;
  const stage = container.querySelector<HTMLElement>('#explorer-stage')!;
  const crumbsEl = container.querySelector<HTMLElement>('#exp-crumbs')!;

  const renderCrumbs = () => {
    const trail = crumbTrail();
    crumbsEl.innerHTML = trail
      .map((c, i) =>
        i === trail.length - 1
          ? `<span class="graph-crumb is-current" aria-current="location">${escapeHtml(c.label)}</span>`
          : `<button class="graph-crumb" type="button" data-crumb="${i}">${escapeHtml(c.label)}</button>`
      )
      .join('<span class="graph-crumb-sep" aria-hidden="true">›</span>');
    crumbsEl.classList.toggle('is-root', trail.length === 1);
    crumbsEl.querySelectorAll<HTMLButtonElement>('[data-crumb]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const c = trail[Number(btn.dataset.crumb)];
        focus(c.entity, c.parentId);
      });
    });
  };

  /** State, hash, inspector and breadcrumb after the selection changed. */
  const commit = () => {
    updateHash(`explorer/${state.explorerLens}${state.expSelectedId ? `/${state.expSelectedId}` : ''}`);
    renderCrumbs();
    mountGraphInspector(inspector, inspectorCallbacks);
    if (state.expSelectedType === 'question') revealInspectorOnPhone(inspector);
  };

  const setSelection = (entity: GraphEntity | null, parentId?: string | null) => {
    if (!entity) {
      state.expSelectedId = null;
      state.expSelectedType = null;
      state.expParentId = null;
    } else if (entity.type === 'question') {
      selectExplorerQuestion(entity.id, parentId ?? undefined);
    } else {
      state.expSelectedId = entity.id;
      state.expSelectedType = entity.type;
      state.expParentId = entity.id;
    }
  };

  const syncGraph = (camera: SelectOptions['camera']) => {
    const entity = currentEntity();
    if (combRenderer) combRenderer.select(entity, { camera });
    else if (kgRenderer) kgRenderer.select(entity, { camera }, state.expParentId);
    else if (ygRenderer) ygRenderer.select(entity, { camera });
  };

  /** Selection from outside the graph: inspector links, breadcrumb, Esc. */
  const focus = (entity: GraphEntity | null, parentId?: string | null) => {
    if (entity && !LENS_TYPES[state.explorerLens].includes(entity.type)) {
      navigateToExplorer({ lens: entity.type === 'year' ? 'years' : 'topics', entityId: entity.id });
      return;
    }
    setSelection(entity, parentId);
    commit();
    syncGraph(entity ? 'frame' : 'restore');
  };
  focusFromOutside = focus;
  crumbTrailNow = crumbTrail;

  const inspectorCallbacks: GraphInspectorCallbacks = { onFocus: focus };

  // Lens switching keeps a selection the new lens can show.
  container.querySelectorAll<HTMLButtonElement>('[data-exp-lens]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const lens = btn.dataset.expLens as ExplorerLens;
      if (lens === state.explorerLens) return;
      state.explorerLens = lens;
      if (state.expSelectedType === 'question') {
        const q = repo.questionById.get(state.expSelectedId!);
        if (q) state.expParentId = effectiveParent(q);
      }
      renderExplorerView(container);
      updateHash(`explorer/${state.explorerLens}${state.expSelectedId ? `/${state.expSelectedId}` : ''}`);
    });
  });

  container.querySelector<HTMLSelectElement>('#exp-source-select')?.addEventListener('change', (e) => {
    state.expSource = (e.target as HTMLSelectElement).value;
    renderExplorerView(container);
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
    kgRenderer?.setShowTopicQuestions(state.expShowTopicQuestions);
    container.querySelector('.graph-legend-bar')!.innerHTML = legendHtml();
  });

  // Mount the active lens renderer
  kgRenderer?.destroy();
  combRenderer?.destroy();
  ygRenderer?.destroy();
  kgRenderer = null;
  combRenderer = null;
  ygRenderer = null;

  renderCrumbs();

  if (state.explorerLens === 'overview') {
    combRenderer = new CombinedOverviewRenderer(stage, repo.db.chapters, repo.db.topics, repo.db.edges, {
      onSelect: (entity) => {
        if (entity?.type === 'question') {
          const q = repo.questionById.get(entity.id)!;
          setSelection(entity, overviewParentFor(q));
        } else {
          setSelection(entity);
        }
        commit();
      },
    });
    combRenderer.render(questions);
  } else if (state.explorerLens === 'topics') {
    kgRenderer = new KnowledgeGraphRenderer(stage, repo.db.chapters, repo.db.topics, repo.db.edges, repo.questionsByTopic, {
      onSelectNode: (id, nodeType) => {
        setSelection(id && nodeType ? { type: nodeType, id } : null);
        commit();
      },
      onSelectQuestion: (qid, parentTopicId) => {
        setSelection({ type: 'question', id: qid }, parentTopicId);
        commit();
      },
    });
    kgRenderer.render(state.expChapterFilter, state.expHighFreqOnly, state.expShowTopicQuestions);
  } else {
    ygRenderer = new QuestionGraphRenderer(stage, repo.db.chapters, repo.db.topics, repo.db.sets, {
      onSelect: (entity) => {
        const q = entity?.type === 'question' ? repo.questionById.get(entity.id) : undefined;
        setSelection(entity, q ? `year-${q.year}` : undefined);
        commit();
      },
    });
    ygRenderer.render(questions);
  }
  syncGraph('instant');

  container.querySelector('#exp-fit-btn')?.addEventListener('click', () => {
    combRenderer?.fitToView(true);
    kgRenderer?.fitToView(true);
    ygRenderer?.fitToView(true);
  });

  container.querySelector('#exp-reset-layout-btn')?.addEventListener('click', () => {
    if (combRenderer) combRenderer.render(questions);
    if (kgRenderer) kgRenderer.render(state.expChapterFilter, state.expHighFreqOnly, state.expShowTopicQuestions);
    if (ygRenderer) ygRenderer.render(questions);
    syncGraph('instant');
  });

  mountGraphInspector(inspector, inspectorCallbacks);
}

