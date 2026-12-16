import type { QuestionItem, SlideDeck } from '../types/course';
import { escapeHtml, FINAL_COUNT, FINAL_SPAN, repo } from '../data/repository';
import { state } from '../state/store';
import { navigateToArchive, navigateToExplorer, navigateToSlide } from '../state/router';
import { parseYearEntity, type GraphEntity } from '../graphs/graphKit';
import { mountPdfReaderPane } from './pdfReaderPane';
import { icons } from './icons';

export interface GraphInspectorCallbacks {
  /** Select an entity (null = nothing). For a question, `parentId` is the topic/chapter/year it was opened from. */
  onFocus: (entity: GraphEntity | null, parentId?: string | null) => void;
}

function sourceMatches(q: QuestionItem): boolean {
  return state.expSource === 'all' || q.category === state.expSource;
}

const byPaperOrder = (a: QuestionItem, b: QuestionItem) =>
  a.setId.localeCompare(b.setId) || a.code.localeCompare(b.code, undefined, { numeric: true });

function questionRows(items: QuestionItem[]): string {
  return items
    .map(
      (q) => `
      <li class="clean-list-item">
        <button class="clean-row-btn" type="button" data-inline-q="${q.id}">
          <div>
            <span class="clean-row-title">${escapeHtml(q.label)}: ${escapeHtml(q.title)}</span>
            <span class="clean-row-sub">${escapeHtml(q.summary)}</span>
          </div>
          <span class="clean-row-right tabular">${q.marks ? q.marks + 'm · ' : ''}p.${q.questionStartPage}</span>
        </button>
      </li>`
    )
    .join('');
}

export function mountGraphInspector(
  inspector: HTMLElement,
  callbacks: GraphInspectorCallbacks
): void {
  // 1. Inline Question Study Mode right beside the Graph!
  if (
    state.expSelectedType === 'question' &&
    state.expSelectedId &&
    repo.questionById.has(state.expSelectedId)
  ) {
    const q = repo.questionById.get(state.expSelectedId)!;
    const parentId = state.expParentId || q.primaryTopicId;
    const parentYear = state.explorerLens === 'years' ? q.year : parseYearEntity(parentId);
    const parentTopic = parentYear === null ? repo.topicById.get(parentId) : undefined;
    const parentChapter = parentYear === null ? repo.chapterById.get(parentId) : undefined;

    const siblingQuestions =
      parentYear !== null
        ? repo.db.questions.filter((item) => item.year === parentYear && sourceMatches(item)).sort(byPaperOrder)
        : parentTopic
          ? [...(repo.questionsByTopic.get(parentTopic.id) ?? [q])].sort((a, b) => b.year - a.year)
          : parentChapter
            ? repo.db.questions
                .filter((item) =>
                  item.topicIds.some((tid) => repo.topicById.get(tid)?.chapterId === parentChapter.id)
                )
                .sort((a, b) => b.year - a.year)
            : [q];

    const parentEntity: GraphEntity | null =
      parentYear !== null
        ? { type: 'year', id: `year-${parentYear}` }
        : parentTopic
          ? { type: 'topic', id: parentTopic.id }
          : parentChapter
            ? { type: 'chapter', id: parentChapter.id }
            : null;

    mountPdfReaderPane(inspector, {
      question: q,
      siblingQuestions,
      docVariant: state.expDocVariant,
      pdfPage: state.expPdfPage,
      backLabel:
        parentYear !== null
          ? String(parentYear)
          : parentTopic
            ? parentTopic.title
            : parentChapter
              ? parentChapter.shortTitle
              : 'Overview',
      onBack: () => callbacks.onFocus(parentEntity),
      onSelectSibling: (nextQId) => callbacks.onFocus({ type: 'question', id: nextQId }, parentId),
      onChangeVariant: (variant, defaultPage) => {
        state.expDocVariant = variant;
        state.expPdfPage = defaultPage;
        mountGraphInspector(inspector, callbacks);
      },
      onChangePage: (newPage) => {
        state.expPdfPage = newPage;
      },
    });
    return;
  }

  // 2. Topic Selected
  if (
    state.expSelectedType === 'topic' &&
    state.expSelectedId &&
    repo.topicById.has(state.expSelectedId)
  ) {
    const t = repo.topicById.get(state.expSelectedId)!;
    const ch = repo.chapterById.get(t.chapterId);
    const linkedQuestions = [...(repo.questionsByTopic.get(t.id) ?? [])].sort(
      (a, b) => b.year - a.year || a.label.localeCompare(b.label)
    );

    const finals = linkedQuestions.filter((q) => q.category === 'final');
    const inclass = linkedQuestions.filter((q) => q.category === 'inclass');
    const homeworks = linkedQuestions.filter((q) => q.category === 'homework');
    const sisters = linkedQuestions.filter((q) => q.category === 'sister-exam');
    const connectedEdges = repo.db.edges.filter((e) => e.source === t.id || e.target === t.id);

    const slidePills =
      t.slideRanges.length > 0
        ? t.slideRanges
            .map(
              (sr) =>
                `<button class="nav-pill tabular" type="button" data-goto-slide="${sr.deckId}:${sr.startPage}">${icons.slides}<span>${escapeHtml(sr.label)}</span></button>`
            )
            .join('')
        : `<p class="meta-line">Legacy or sister-course exam topic (not in 2026 Fall core slide decks).</p>`;

    const neighborPills =
      connectedEdges.length > 0
        ? connectedEdges
            .map((e) => {
              const otherId = e.source === t.id ? e.target : e.source;
              const other = repo.topicById.get(otherId);
              if (!other) return '';
              const dir = e.source === t.id ? '→' : '←';
              return `<button class="nav-pill" type="button" data-focus-topic="${other.id}"><span>${dir} ${escapeHtml(other.title)} (${escapeHtml(e.label)})</span></button>`;
            })
            .join('')
        : `<p class="meta-line">Select any sibling node in ${escapeHtml(ch?.shortTitle ?? 'this chapter')} to compare.</p>`;

    const renderQGroup = (heading: string, items: QuestionItem[]) => {
      if (items.length === 0) return '';
      return `
        <div class="inspector-section">
          <h3 class="sub-heading tabular">${escapeHtml(heading)} (${items.length})</h3>
          <ul class="clean-list">${questionRows(items)}</ul>
        </div>
      `;
    };

    const yearsText =
      t.stats.finalYears.length > 0
        ? `Years tested: ${t.stats.finalYears.join(', ')}`
        : `No ${FINAL_SPAN} COMP5331 final appearances`;

    inspector.innerHTML = `
      <div class="inspector-body fade-enter">
        <div class="inspector-section">
          <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px">
            ${
              ch
                ? `<button class="btn-control btn-subtle" type="button" data-focus-chapter="${ch.id}">
                    ${icons.back}<span>${escapeHtml(ch.code + ' · ' + ch.shortTitle)}</span>
                  </button>`
                : '<span></span>'
            }
            <div class="btn-pair">
              ${
                state.explorerLens !== 'topics'
                  ? `<button class="btn-control is-active" type="button" data-drill-topic-lens="${t.id}">
                      ${icons.graph}<span>Open topic subgraph</span>
                    </button>`
                  : ''
              }
              <button class="btn-control" type="button" data-archive-topic="${t.id}">
                <span>Table list</span>${icons.external}
              </button>
            </div>
          </div>
          <h2 class="section-heading">${escapeHtml(t.title)}</h2>
          <p class="meta-line tabular">
            Tested in ${t.stats.finalYears.length}/${FINAL_COUNT} finals (${t.stats.finalCount} Qs · ${t.stats.finalMarks} marks) · ${t.stats.totalQuestions} linked questions
          </p>
          <p class="meta-line tabular">${escapeHtml(yearsText)}</p>
          <p class="body-copy">${escapeHtml(t.summary)}</p>
        </div>

        <div class="inspector-section">
          <h3 class="sub-heading">Lecture slides</h3>
          <div class="nav-pill-list">${slidePills}</div>
        </div>

        <div class="inspector-section">
          <h3 class="sub-heading">Connected topics</h3>
          <div class="nav-pill-list">${neighborPills}</div>
        </div>

        ${renderQGroup('COMP5331 final exam questions', finals)}
        ${renderQGroup('2026 Fall in-class exercises', inclass)}
        ${renderQGroup('Homework questions', homeworks)}
        ${renderQGroup('Sister course exam questions', sisters)}
      </div>
    `;
    bindInspectorLinks(inspector, callbacks, t.id);
    return;
  }

  // 3. Year selected
  const year = state.expSelectedType === 'year' ? parseYearEntity(state.expSelectedId) : null;
  if (year !== null) {
    const qs = repo.db.questions.filter((q) => q.year === year && sourceMatches(q)).sort(byPaperOrder);
    const papers = Array.from(new Set(qs.map((q) => q.setId)))
      .map((sid) => repo.db.sets.find((s) => s.id === sid))
      .filter(Boolean) as typeof repo.db.sets;
    const topicCounts = new Map<string, number>();
    for (const q of qs) for (const tid of q.topicIds) topicCounts.set(tid, (topicCounts.get(tid) ?? 0) + 1);
    const topTopics = [...topicCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([tid, n]) => ({ t: repo.topicById.get(tid), n }))
      .filter((x) => x.t);
    const marks = qs.reduce((sum, q) => sum + (q.marks ?? 0), 0);

    inspector.innerHTML = `
      <div class="inspector-body fade-enter">
        <div class="inspector-section">
          ${
            state.explorerLens === 'topics'
              ? ''
              : `<div style="margin-bottom:10px">
                  ${
                    state.explorerLens === 'overview'
                      ? `<button class="btn-control" type="button" data-drill-year-lens="${year}">${icons.graph}<span>Open in By year</span></button>`
                      : ''
                  }
                </div>`
          }
          <h2 class="section-heading tabular">${year}</h2>
          <p class="meta-line tabular">
            ${qs.length} question${qs.length === 1 ? '' : 's'} in ${papers.length} paper${papers.length === 1 ? '' : 's'}${marks ? ` · ${marks} marks in total` : ''}${state.expSource !== 'all' ? ' · filtered by source' : ''}
          </p>
        </div>

        ${
          topTopics.length
            ? `<div class="inspector-section">
                <h3 class="sub-heading">Topics tested this year</h3>
                <div class="nav-pill-list">
                  ${topTopics
                    .map(
                      ({ t, n }) =>
                        `<button class="nav-pill" type="button" data-focus-topic="${t!.id}"><i class="legend-dot" style="background:${repo.chapterById.get(t!.chapterId)?.color ?? '#94a3b8'}"></i><span>${escapeHtml(t!.title)} <span class="tabular">(${n})</span></span></button>`
                    )
                    .join('')}
                </div>
              </div>`
            : ''
        }

        ${papers
          .map((p) => {
            const items = qs.filter((q) => q.setId === p.id);
            return `
              <div class="inspector-section">
                <h3 class="sub-heading tabular">${escapeHtml(p.title)} (${items.length})</h3>
                <ul class="clean-list">${questionRows(items)}</ul>
              </div>`;
          })
          .join('')}
      </div>
    `;
    bindInspectorLinks(inspector, callbacks, state.expSelectedId!);
    return;
  }

  // 4. Chapter Selected
  if (
    state.expSelectedType === 'chapter' &&
    state.expSelectedId &&
    repo.chapterById.has(state.expSelectedId)
  ) {
    const ch = repo.chapterById.get(state.expSelectedId)!;
    const chTopics = repo.db.topics
      .filter((t) => t.chapterId === ch.id)
      .sort((a, b) => b.stats.finalYears.length - a.stats.finalYears.length);
    const chDecks = ch.decks.map((did) => repo.deckById.get(did)).filter(Boolean) as SlideDeck[];

    inspector.innerHTML = `
      <div class="inspector-body fade-enter">
        <div class="inspector-section">
          ${
            state.explorerLens !== 'topics'
              ? `<div style="margin-bottom:10px">
                  <button class="btn-control is-active" type="button" data-drill-chapter-lens="${ch.id}">
                    ${icons.graph}<span>Open chapter subgraph & questions →</span>
                  </button>
                </div>`
              : ''
          }
          <h2 class="section-heading">${escapeHtml(ch.code + ' · ' + ch.title)}</h2>
          <p class="meta-line tabular">
            ${chTopics.length} topics · ${ch.stats.finalQuestionCount} final exam questions (${ch.stats.finalTotalMarks} marks) · ${ch.stats.totalQuestionCount} total items
          </p>
          <p class="body-copy">${escapeHtml(ch.summary)}</p>
        </div>

        ${
          chDecks.length > 0
            ? `
            <div class="inspector-section">
              <h3 class="sub-heading">Chapter slide decks</h3>
              <div class="nav-pill-list">
                ${chDecks
                  .map(
                    (d) =>
                      `<button class="nav-pill tabular" type="button" data-goto-slide="${d.id}:1">${icons.slides}<span>${escapeHtml(d.id + ' ' + d.stem)} (${d.pageCount} slides)</span></button>`
                  )
                  .join('')}
              </div>
            </div>
          `
            : ''
        }

        <div class="inspector-section">
          <h3 class="sub-heading">Topics in this chapter</h3>
          <ul class="clean-list">
            ${chTopics
              .map(
                (t) => `
                <li class="clean-list-item">
                  <button class="clean-row-btn" type="button" data-focus-topic="${t.id}">
                    <div>
                      <span class="clean-row-title">${escapeHtml(t.title)}</span>
                      <span class="clean-row-sub">${escapeHtml(t.summary)}</span>
                    </div>
                    <span class="clean-row-right tabular">${t.stats.finalYears.length}/${FINAL_COUNT} yrs · ${t.stats.totalQuestions} Qs</span>
                  </button>
                </li>
              `
              )
              .join('')}
          </ul>
        </div>
      </div>
    `;
    bindInspectorLinks(inspector, callbacks, ch.id);
    return;
  }

  // 5. Default Course & Past-Exam Distribution Overview
  const topTopics = [...repo.db.topics]
    .filter((t) => t.stats.finalCount > 0)
    .sort(
      (a, b) =>
        b.stats.finalYears.length - a.stats.finalYears.length ||
        b.stats.finalMarks - a.stats.finalMarks
    )
    .slice(0, 14);
  const maxMarks = Math.max(1, ...topTopics.map((t) => t.stats.finalMarks));

  inspector.innerHTML = `
    <div class="inspector-body fade-enter">
      <div class="inspector-section">
        <h2 class="section-heading">Course & past-exam distribution</h2>
        <p class="meta-line tabular">
          ${FINAL_COUNT} COMP5331 Finals (${FINAL_SPAN}) · ${repo.db.decks.length} slide decks · ${repo.db.questions.length} indexed questions
        </p>
        <p class="body-copy">
          ${
            state.explorerLens === 'overview'
              ? 'Years and their questions sit on the left, the 13 chapters and their topics on the right. Select a year, question or topic to pull everything linked to it next to it. Questions open here.'
              : state.explorerLens === 'topics'
                ? 'Select a chapter or topic to bring its past questions around it. Questions open here. Drag nodes to rearrange the map.'
                : 'Select a year or paper to focus it, then a question to read it here.'
          }
        </p>
      </div>

      <div class="inspector-section">
        <h3 class="sub-heading">Most frequently tested final exam topics</h3>
        <ul class="clean-list">
          ${topTopics
            .map((t) => {
              const pct = Math.round((t.stats.finalMarks / maxMarks) * 100);
              return `
                <li class="clean-list-item">
                  <button class="clean-row-btn" type="button" data-drill-topic-lens="${t.id}">
                    <div style="flex:1;min-width:0">
                      <span class="clean-row-title">${escapeHtml(t.title)}</span>
                      <div class="freq-bar-track"><div class="freq-bar-fill" style="width:${pct}%"></div></div>
                    </div>
                    <span class="clean-row-right tabular">${t.stats.finalYears.length}/${FINAL_COUNT} yrs · ${t.stats.finalMarks}m</span>
                  </button>
                </li>
              `;
            })
            .join('')}
        </ul>
      </div>

      <div class="inspector-section">
        <h3 class="sub-heading">Chapters by exam coverage</h3>
        <ul class="clean-list">
          ${repo.db.chapters
            .map(
              (c) => `
              <li class="clean-list-item">
                <button class="clean-row-btn" type="button" data-drill-chapter-lens="${c.id}">
                  <div>
                    <span class="clean-row-title"><i class="legend-dot" style="background:${c.color}"></i>${escapeHtml(c.code + ' · ' + c.shortTitle)}</span>
                  </div>
                  <span class="clean-row-right tabular">${c.stats.finalQuestionCount} finals · ${c.stats.totalQuestionCount} total</span>
                </button>
              </li>
            `
            )
            .join('')}
        </ul>
      </div>
    </div>
  `;
  bindInspectorLinks(inspector, callbacks, undefined);
}

function bindInspectorLinks(
  inspector: HTMLElement,
  callbacks: GraphInspectorCallbacks,
  currentParentId?: string
): void {
  inspector.querySelectorAll<HTMLButtonElement>('[data-goto-slide]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [did, pg] = btn.dataset.gotoSlide!.split(':');
      navigateToSlide(did, parseInt(pg, 10) || 1);
    });
  });

  inspector.querySelectorAll<HTMLButtonElement>('[data-inline-q]').forEach((btn) => {
    btn.addEventListener('click', () => {
      callbacks.onFocus({ type: 'question', id: btn.dataset.inlineQ! }, currentParentId);
    });
  });

  inspector.querySelectorAll<HTMLButtonElement>('[data-focus-topic]').forEach((btn) => {
    btn.addEventListener('click', () => {
      callbacks.onFocus({ type: 'topic', id: btn.dataset.focusTopic! });
    });
  });

  inspector.querySelectorAll<HTMLButtonElement>('[data-focus-chapter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      callbacks.onFocus({ type: 'chapter', id: btn.dataset.focusChapter! });
    });
  });

  inspector.querySelectorAll<HTMLButtonElement>('[data-drill-year-lens]').forEach((btn) => {
    btn.addEventListener('click', () => {
      navigateToExplorer({ lens: 'years', entityId: `year-${btn.dataset.drillYearLens!}` });
    });
  });

  inspector.querySelectorAll<HTMLButtonElement>('[data-drill-topic-lens]').forEach((btn) => {
    btn.addEventListener('click', () => {
      navigateToExplorer({ lens: 'topics', entityId: btn.dataset.drillTopicLens! });
    });
  });

  inspector.querySelectorAll<HTMLButtonElement>('[data-drill-chapter-lens]').forEach((btn) => {
    btn.addEventListener('click', () => {
      navigateToExplorer({ lens: 'topics', entityId: btn.dataset.drillChapterLens! });
    });
  });

  inspector.querySelectorAll<HTMLButtonElement>('[data-archive-topic]').forEach((btn) => {
    btn.addEventListener('click', () => {
      navigateToArchive({ topicId: btn.dataset.archiveTopic! });
    });
  });
}
