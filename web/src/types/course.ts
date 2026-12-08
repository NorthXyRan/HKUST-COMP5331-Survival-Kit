export type TopicKind = 'concept' | 'algorithm' | 'cross-method';
export type EdgeType = 'prerequisite' | 'extends' | 'contrasts' | 'cross-method';
export type QuestionCategory = 'final' | 'inclass' | 'homework' | 'sister-exam';
export type QuestionFormat = 'calculation' | 'proof' | 'concept' | 'multiple-choice' | 'mixed';
export type PrimaryView = 'explorer' | 'archive' | 'slides';
export type ExplorerLens = 'overview' | 'topics' | 'years';
export type ArchiveTab = 'questions' | 'sets' | 'topics';
export type DocVariant = 'question' | 'solution' | 'orig-question' | 'orig-solution';

export interface SlideRange {
  deckId: string;
  startPage: number;
  endPage: number;
  label: string;
}

export interface SlidePageMeta {
  page: number;
  title: string;
  topicIds: string[];
  stepPages: number[];
}

export interface SlideDeck {
  id: string;
  stem: string;
  title: string;
  chapterId: string;
  pdfPath: string;
  stepsPdfPath: string | null;
  sourcePath: string;
  pageCount: number;
  animatedSlideCount: number;
  slides: SlidePageMeta[];
}

export interface Chapter {
  id: string;
  code: string;
  title: string;
  shortTitle: string;
  decks: string[];
  color: string;
  gridX: number;
  gridY: number;
  summary: string;
  stats: {
    topicCount: number;
    finalQuestionCount: number;
    finalTotalMarks: number;
    totalQuestionCount: number;
  };
}

export interface TopicStats {
  finalCount: number;
  finalYears: number[];
  finalMarks: number;
  inclassCount: number;
  homeworkCount: number;
  sisterCount: number;
  totalQuestions: number;
  heatScore: number;
}

export interface TopicNode {
  id: string;
  chapterId: string;
  title: string;
  shortBridgeLabel?: string;
  bridgeTargets?: string[];
  kind: TopicKind;
  summary: string;
  slideRanges: SlideRange[];
  stats: TopicStats;
}

export interface TopicEdge {
  source: string;
  target: string;
  type: EdgeType;
  label: string;
}

export interface ProblemSet {
  id: string;
  year: number;
  semester: string;
  category: QuestionCategory;
  course: string;
  title: string;
  shortTitle: string;
  questionPdf: string;
  solutionPdf: string | null;
  originalQuestionPdf: string | null;
  originalSolutionPdf: string | null;
  notes: string;
}

export interface QuestionSubpart {
  part: string;
  summary: string;
  topicIds: string[];
}

export interface QuestionItem {
  id: string;
  setId: string;
  year: number;
  semester: string;
  category: QuestionCategory;
  course: string;
  code: string;
  label: string;
  title: string;
  marks: number | null;
  format: QuestionFormat;
  questionPdf: string;
  questionStartPage: number;
  questionEndPage: number;
  solutionPdf: string | null;
  solutionStartPage: number | null;
  solutionEndPage: number | null;
  originalQuestionPdf: string | null;
  originalSolutionPdf: string | null;
  topicIds: string[];
  primaryTopicId: string;
  slideLinks: SlideRange[];
  /** Kept in courseData.json but stripped from the browser bundle (see vite.config.ts). */
  subparts?: QuestionSubpart[];
  summary: string;
  errata: string | null;
}

export interface CourseDatabase {
  generatedAt: string;
  chapters: Chapter[];
  topics: TopicNode[];
  edges: TopicEdge[];
  decks: SlideDeck[];
  sets: ProblemSet[];
  questions: QuestionItem[];
}
