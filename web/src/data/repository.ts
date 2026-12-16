import rawCourseData from './courseData.json';
import type {
  Chapter,
  CourseDatabase,
  ProblemSet,
  QuestionItem,
  SlideDeck,
  TopicNode,
} from '../types/course';

export interface SearchHit {
  kind: 'topic' | 'question' | 'slide';
  title: string;
  meta: string;
  targetId: string;
  page?: number;
}

class CourseRepository {
  public readonly db: CourseDatabase;
  public readonly chapterById: Map<string, Chapter>;
  public readonly topicById: Map<string, TopicNode>;
  public readonly deckById: Map<string, SlideDeck>;
  public readonly setById: Map<string, ProblemSet>;
  public readonly questionById: Map<string, QuestionItem>;
  public readonly questionsByTopic: Map<string, QuestionItem[]>;
  public readonly years: number[];
  /** Years with a COMP5331 final in the data, oldest first. */
  public readonly finalYears: number[];

  constructor(data: CourseDatabase) {
    this.db = data;
    this.chapterById = new Map(data.chapters.map((c) => [c.id, c]));
    this.topicById = new Map(data.topics.map((t) => [t.id, t]));
    this.deckById = new Map(data.decks.map((d) => [d.id, d]));
    this.setById = new Map(data.sets.map((s) => [s.id, s]));
    this.questionById = new Map(data.questions.map((q) => [q.id, q]));

    this.questionsByTopic = new Map();
    for (const t of data.topics) {
      this.questionsByTopic.set(t.id, []);
    }
    for (const q of data.questions) {
      for (const tid of q.topicIds) {
        this.questionsByTopic.get(tid)?.push(q);
      }
    }

    this.years = Array.from(new Set(data.questions.map((q) => q.year))).sort((a, b) => b - a);
    this.finalYears = Array.from(
      new Set(data.sets.filter((s) => s.category === 'final').map((s) => s.year))
    ).sort((a, b) => a - b);
  }

  public getSlideTotalSteps(deck: SlideDeck, page: number): number {
    const meta = deck.slides[page - 1];
    if (!meta || !deck.stepsPdfPath || !meta.stepPages || meta.stepPages.length === 0) {
      return 1;
    }
    return meta.stepPages.length + 1;
  }

  public filterQuestions(filters: {
    category: string;
    year: string;
    chapter: string;
    topic: string;
  }): QuestionItem[] {
    return this.db.questions.filter((q) => {
      if (filters.category !== 'all' && q.category !== filters.category) return false;
      if (filters.year !== 'all' && String(q.year) !== filters.year) return false;
      if (filters.topic !== 'all' && !q.topicIds.includes(filters.topic)) return false;
      if (filters.chapter !== 'all') {
        const inChapter = q.topicIds.some(
          (tid) => this.topicById.get(tid)?.chapterId === filters.chapter
        );
        if (!inChapter) return false;
      }
      return true;
    });
  }

  public search(rawQuery: string, limit = 24): SearchHit[] {
    const q = rawQuery.trim().toLowerCase();
    if (!q) return [];
    const hits: SearchHit[] = [];

    for (const t of this.db.topics) {
      if (
        t.id.toLowerCase().includes(q) ||
        t.title.toLowerCase().includes(q) ||
        t.summary.toLowerCase().includes(q)
      ) {
        const ch = this.chapterById.get(t.chapterId);
        hits.push({
          kind: 'topic',
          title: t.title,
          meta: `Topic · ${ch ? ch.code + ' ' + ch.shortTitle : ''} · ${t.stats.finalYears.length}/${this.finalYears.length} finals`,
          targetId: t.id,
        });
      }
      if (hits.length >= 7) break;
    }

    for (const item of this.db.questions) {
      if (
        item.label.toLowerCase().includes(q) ||
        item.title.toLowerCase().includes(q) ||
        item.summary.toLowerCase().includes(q)
      ) {
        hits.push({
          kind: 'question',
          title: `${item.label}: ${item.title}`,
          meta: `${formatCategoryLabel(item.category)} · ${item.semester}${item.marks ? ' · ' + item.marks + ' marks' : ''}`,
          targetId: item.id,
        });
      }
      if (hits.length >= 16) break;
    }

    for (const d of this.db.decks) {
      for (const s of d.slides) {
        if (s.title.toLowerCase().includes(q) || d.title.toLowerCase().includes(q)) {
          hits.push({
            kind: 'slide',
            title: `${d.id} ${d.stem} · Slide ${s.page}: ${s.title}`,
            meta: `Lecture slide · ${d.title}`,
            targetId: d.id,
            page: s.page,
          });
          if (hits.length >= limit) break;
        }
      }
      if (hits.length >= limit) break;
    }

    return hits;
  }
}

export function formatCategoryLabel(cat: string): string {
  if (cat === 'final') return 'Final exam';
  if (cat === 'inclass') return 'In-class';
  if (cat === 'homework') return 'Homework';
  if (cat === 'sister-exam') return 'Sister course';
  return cat;
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export const repo = new CourseRepository(rawCourseData as unknown as CourseDatabase);

/** Number of finals and their year span, e.g. 10 and "2017-2026". */
export const FINAL_COUNT = repo.finalYears.length;
export const FINAL_SPAN = `${repo.finalYears[0]}-${repo.finalYears[repo.finalYears.length - 1]}`;
