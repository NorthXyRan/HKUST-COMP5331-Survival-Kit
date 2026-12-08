import type { ArchiveTab, DocVariant, ExplorerLens, PrimaryView } from '../types/course';
import { repo } from '../data/repository';

export type PdfFitMode = 'fit-width' | 'fit-page';

export interface AppState {
  view: PrimaryView;
  inspectorWidth: number;
  pdfFitMode: PdfFitMode;

  // 1. Explorer (Unified Graph x Question Study Workspace — defaults to Total Overview!)
  explorerLens: ExplorerLens;
  expChapterFilter: string;
  expHighFreqOnly: boolean;
  /** Question source shown in Overview and By year: all | final | homework | inclass | sister-exam. */
  expSource: string;
  expShowTopicQuestions: boolean;
  expSelectedId: string | null;
  expSelectedType: 'year' | 'chapter' | 'topic' | 'question' | null;
  expParentId: string | null;
  expDocVariant: DocVariant;
  expPdfPage: number;

  // 2. Paper Archive (Graph-free Structured Directory & Wide PDF Reader)
  archiveTab: ArchiveTab;
  arcSearch: string;
  arcCategory: string;
  arcYear: string;
  arcChapter: string;
  arcTopic: string;
  arcFormat: string;
  arcSelectedQuestionId: string | null;
  arcDocVariant: DocVariant;
  arcPdfPage: number;

  // 3. Lecture Slides
  slideDeckId: string;
  slidePage: number;
  slideStep: number;
  slideStepMode: boolean;
}

const firstQuestion = repo.db.questions[0] ?? null;

export const state: AppState = {
  view: 'explorer',
  inspectorWidth: 515,
  pdfFitMode: 'fit-width',

  explorerLens: 'overview',
  expChapterFilter: 'all',
  expHighFreqOnly: false,
  expSource: 'all',
  expShowTopicQuestions: true,
  expSelectedId: null,
  expSelectedType: null,
  expParentId: null,
  expDocVariant: 'question',
  expPdfPage: 1,

  archiveTab: 'questions',
  arcSearch: '',
  arcCategory: 'all',
  arcYear: 'all',
  arcChapter: 'all',
  arcTopic: 'all',
  arcFormat: 'all',
  arcSelectedQuestionId: firstQuestion?.id ?? null,
  arcDocVariant: 'question',
  arcPdfPage: firstQuestion?.questionStartPage ?? 1,

  slideDeckId: 'L02',
  slidePage: 1,
  slideStep: 1,
  slideStepMode: false,
};

type Listener = () => void;
const listeners = new Set<Listener>();

export function subscribeAppRender(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function triggerAppRender(): void {
  for (const fn of listeners) {
    fn();
  }
}

export function selectExplorerQuestion(questionId: string, parentTopicOrChapterId?: string): void {
  const q = repo.questionById.get(questionId);
  if (!q) return;
  if (parentTopicOrChapterId) {
    state.expParentId = parentTopicOrChapterId;
  } else if (state.expSelectedType && state.expSelectedType !== 'question') {
    state.expParentId = state.expSelectedId;
  } else if (!state.expParentId) {
    state.expParentId = q.primaryTopicId;
  }
  state.expSelectedId = q.id;
  state.expSelectedType = 'question';
  state.expDocVariant = 'question';
  state.expPdfPage = q.questionStartPage;
}

export function selectArchiveQuestion(questionId: string, resetFiltersIfHidden = true): void {
  const q = repo.questionById.get(questionId);
  if (!q) return;
  if (resetFiltersIfHidden) {
    state.arcCategory = 'all';
    state.arcYear = 'all';
    state.arcChapter = 'all';
    state.arcTopic = 'all';
    state.arcFormat = 'all';
    state.arcSearch = '';
  }
  state.arcSelectedQuestionId = q.id;
  state.arcDocVariant = 'question';
  state.arcPdfPage = q.questionStartPage;
}
