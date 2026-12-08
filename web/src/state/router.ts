import type { ArchiveTab, ExplorerLens } from '../types/course';
import { repo } from '../data/repository';
import { parseYearEntity } from '../graphs/graphKit';
import {
  selectArchiveQuestion,
  selectExplorerQuestion,
  state,
  triggerAppRender,
} from './store';

export function updateHash(hash: string): void {
  const target = `#${hash}`;
  if (window.location.hash !== target) {
    window.history.pushState(null, '', target);
  }
}

export function syncStateFromHash(): void {
  const raw = window.location.hash.replace(/^#\/?/, '').trim();
  if (!raw) {
    state.view = 'explorer';
    state.explorerLens = 'overview';
    return;
  }
  const parts = raw.split('/').map(decodeURIComponent);
  const head = parts[0];

  if (head === 'explorer' || head === 'graph') {
    state.view = 'explorer';
    // The hash is the source of truth for the selection (e.g. after the browser's back button).
    state.expSelectedId = null;
    state.expSelectedType = null;
    state.expParentId = null;
    const sub = parts[1];
    if (!sub || sub === 'overview' || sub === 'combined') {
      state.explorerLens = 'overview';
      if (parts[2]) applyExplorerEntity(parts[2]);
    } else if (sub === 'topics') {
      state.explorerLens = 'topics';
      if (parts[2]) applyExplorerEntity(parts[2]);
    } else if (sub === 'years') {
      state.explorerLens = 'years';
      if (parts[2]) applyExplorerEntity(parts[2]);
    } else {
      applyExplorerEntity(sub);
    }
  } else if (head === 'archive' || head === 'bank') {
    state.view = 'archive';
    const sub = parts[1];
    if (sub === 'sets' || sub === 'topics' || sub === 'questions') {
      state.archiveTab = sub as ArchiveTab;
      if (parts[2] && repo.questionById.has(parts[2])) {
        selectArchiveQuestion(parts[2], false);
      }
    } else if (sub && repo.questionById.has(sub)) {
      state.archiveTab = 'questions';
      selectArchiveQuestion(sub, false);
    }
  } else if (head === 'slides') {
    state.view = 'slides';
    if (parts[1] && repo.deckById.has(parts[1])) {
      const deck = repo.deckById.get(parts[1])!;
      state.slideDeckId = deck.id;
      const p = parseInt(parts[2] || '1', 10);
      state.slidePage = Number.isFinite(p) ? Math.max(1, Math.min(deck.pageCount, p)) : 1;
      const total = repo.getSlideTotalSteps(deck, state.slidePage);
      state.slideStep = state.slideStepMode ? 1 : total;
    }
  }
}

function applyExplorerEntity(entityId: string): void {
  if (parseYearEntity(entityId) !== null) {
    state.expSelectedId = entityId;
    state.expSelectedType = 'year';
    state.expParentId = entityId;
  } else if (repo.topicById.has(entityId)) {
    state.expSelectedId = entityId;
    state.expSelectedType = 'topic';
    state.expParentId = entityId;
  } else if (repo.chapterById.has(entityId)) {
    state.expSelectedId = entityId;
    state.expSelectedType = 'chapter';
    state.expParentId = entityId;
  } else if (repo.questionById.has(entityId)) {
    const q = repo.questionById.get(entityId)!;
    selectExplorerQuestion(q.id, q.primaryTopicId);
  }
}

export function navigateToExplorer(opts?: {
  lens?: ExplorerLens;
  entityId?: string | null;
}): void {
  state.view = 'explorer';
  if (opts?.lens) {
    state.explorerLens = opts.lens;
  }
  if (opts?.entityId !== undefined) {
    if (opts.entityId === null) {
      state.expSelectedId = null;
      state.expSelectedType = null;
      state.expParentId = null;
    } else if (parseYearEntity(opts.entityId) !== null) {
      state.expSelectedId = opts.entityId;
      state.expSelectedType = 'year';
      state.expParentId = opts.entityId;
    } else if (repo.topicById.has(opts.entityId)) {
      const t = repo.topicById.get(opts.entityId)!;
      state.expSelectedId = t.id;
      state.expSelectedType = 'topic';
      state.expParentId = t.id;
      if (state.expChapterFilter !== 'all' && t.chapterId !== state.expChapterFilter) {
        state.expChapterFilter = 'all';
      }
      if (state.expHighFreqOnly && t.stats.finalYears.length < 3) {
        state.expHighFreqOnly = false;
      }
    } else if (repo.chapterById.has(opts.entityId)) {
      state.expSelectedId = opts.entityId;
      state.expSelectedType = 'chapter';
      state.expParentId = opts.entityId;
    } else if (repo.questionById.has(opts.entityId)) {
      selectExplorerQuestion(opts.entityId);
    }
  }

  const lensPart = state.explorerLens;
  const idPart = state.expSelectedId ? `/${state.expSelectedId}` : '';
  updateHash(`explorer/${lensPart}${idPart}`);
  triggerAppRender();
}

export function navigateToArchive(opts?: {
  tab?: ArchiveTab;
  questionId?: string;
  topicId?: string;
}): void {
  state.view = 'archive';
  if (opts?.tab) {
    state.archiveTab = opts.tab;
  }
  if (opts?.topicId && repo.topicById.has(opts.topicId)) {
    state.archiveTab = 'questions';
    state.arcCategory = 'all';
    state.arcYear = 'all';
    state.arcChapter = 'all';
    state.arcFormat = 'all';
    state.arcSearch = '';
    state.arcTopic = opts.topicId;
    const qs = repo.questionsByTopic.get(opts.topicId) ?? [];
    if (qs.length > 0) {
      selectArchiveQuestion(qs[0].id, false);
    }
  } else if (opts?.questionId && repo.questionById.has(opts.questionId)) {
    state.archiveTab = 'questions';
    selectArchiveQuestion(opts.questionId, true);
  }

  updateHash(
    state.archiveTab === 'questions' && state.arcSelectedQuestionId
      ? `archive/questions/${state.arcSelectedQuestionId}`
      : `archive/${state.archiveTab}`
  );
  triggerAppRender();
}

export function navigateToSlide(deckId: string, page = 1): void {
  const deck = repo.deckById.get(deckId);
  if (!deck) return;
  state.view = 'slides';
  state.slideDeckId = deck.id;
  state.slidePage = Math.max(1, Math.min(deck.pageCount, page));
  const total = repo.getSlideTotalSteps(deck, state.slidePage);
  state.slideStep = state.slideStepMode ? 1 : total;
  updateHash(`slides/${deck.id}/${state.slidePage}`);
  triggerAppRender();
}
