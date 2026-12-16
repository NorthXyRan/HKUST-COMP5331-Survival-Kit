import type { ArchiveTab, QuestionItem } from '../types/course';
import { escapeHtml, FINAL_COUNT, formatCategoryLabel, repo } from '../data/repository';
import { selectArchiveQuestion, state } from '../state/store';
import { navigateToExplorer, navigateToSlide, updateHash } from '../state/router';
import { mountPdfReaderPane } from '../components/pdfReaderPane';
import { resolveAssetUrl } from '../services/pdfRenderer';
import { bindSplitter, clampInspectorWidth } from '../components/splitter';
import { enhanceSlidingPills } from '../components/slidingPill';
import { icons } from '../components/icons';
import { isPhoneLayout } from '../components/viewport';

// Phone layout: the reader is a full-screen sheet over the list instead of a side pane.
let readerSheetOpen = false;
let openReaderSheet: (() => void) | null = null;
let closeReaderSheet: (() => void) | null = null;

window.addEventListener('popstate', (e) => {
  const st = e.state as { arcReaderSheet?: boolean } | null;
  if (readerSheetOpen && !st?.arcReaderSheet) closeReaderSheet?.();
});

function getArchiveQuestions(): QuestionItem[] {
  const kw = state.arcSearch.trim().toLowerCase();
  return repo.db.questions.filter((q) => {
    if (state.arcCategory !== 'all' && q.category !== state.arcCategory) return false;
    if (state.arcYear !== 'all' && String(q.year) !== state.arcYear) return false;
    if (state.arcFormat !== 'all' && q.format !== state.arcFormat) return false;
    if (state.arcTopic !== 'all' && !q.topicIds.includes(state.arcTopic)) return false;
    if (state.arcChapter !== 'all') {
      const inChapter = q.topicIds.some(
        (tid) => repo.topicById.get(tid)?.chapterId === state.arcChapter
      );
      if (!inChapter) return false;
    }
    if (kw) {
      const hay = `${q.label} ${q.title} ${q.summary}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  });
}

export function renderArchiveView(container: HTMLElement): void {
  const filtered = getArchiveQuestions();
  if (
    filtered.length > 0 &&
    (!state.arcSelectedQuestionId || !filtered.some((q) => q.id === state.arcSelectedQuestionId))
  ) {
    selectArchiveQuestion(filtered[0].id, false);
  }

  const availableTopics = repo.db.topics.filter(
    (t) => state.arcChapter === 'all' || t.chapterId === state.arcChapter
  );

  const hasFilters =
    state.arcCategory !== 'all' ||
    state.arcYear !== 'all' ||
    state.arcChapter !== 'all' ||
    state.arcTopic !== 'all' ||
    state.arcFormat !== 'all' ||
    state.arcSearch.trim() !== '';

  container.className = 'workspace';
  container.style.setProperty('--inspector-w', `${clampInspectorWidth(state.inspectorWidth, 380)}px`);

  container.innerHTML = `
    <section class="pane-main">
      <div class="toolbar">
        <div class="toolbar-group">
          <div class="segmented" role="group" aria-label="Archive directory mode" data-pill-group="archive-tab">
            <button class="segmented-option tabular" type="button" aria-pressed="${state.archiveTab === 'questions'}" data-arc-tab="questions">Questions<span class="seg-count"> (${repo.db.questions.length})</span></button>
            <button class="segmented-option tabular" type="button" aria-pressed="${state.archiveTab === 'sets'}" data-arc-tab="sets">Full papers<span class="seg-count"> (${repo.db.sets.length})</span></button>
            <button class="segmented-option tabular" type="button" aria-pressed="${state.archiveTab === 'topics'}" data-arc-tab="topics">Topic matrix<span class="seg-count"> (${repo.db.topics.length})</span></button>
          </div>

          ${
            state.archiveTab === 'questions'
              ? `
              <input
                id="arc-keyword-input"
                class="filter-input"
                type="search"
                value="${escapeHtml(state.arcSearch)}"
                placeholder="Filter questions..."
                aria-label="Filter archive questions"
              />

              <select class="select-control" id="arc-cat-select" aria-label="Filter by source">
                <option value="all" ${state.arcCategory === 'all' ? 'selected' : ''}>All sources</option>
                <option value="final" ${state.arcCategory === 'final' ? 'selected' : ''}>COMP5331 Finals</option>
                <option value="inclass" ${state.arcCategory === 'inclass' ? 'selected' : ''}>2026F In-class</option>
                <option value="homework" ${state.arcCategory === 'homework' ? 'selected' : ''}>Homework</option>
                <option value="sister-exam" ${state.arcCategory === 'sister-exam' ? 'selected' : ''}>Sister courses</option>
              </select>

              <select class="select-control" id="arc-year-select" aria-label="Filter by year">
                <option value="all" ${state.arcYear === 'all' ? 'selected' : ''}>All years</option>
                ${repo.years.map((y) => `<option value="${y}" ${state.arcYear === String(y) ? 'selected' : ''}>${y}</option>`).join('')}
              </select>

              <select class="select-control" id="arc-chapter-select" aria-label="Filter by chapter">
                <option value="all" ${state.arcChapter === 'all' ? 'selected' : ''}>All chapters</option>
                ${repo.db.chapters.map((c) => `<option value="${c.id}" ${state.arcChapter === c.id ? 'selected' : ''}>${escapeHtml(c.code + ' · ' + c.shortTitle)}</option>`).join('')}
              </select>

              <select class="select-control" id="arc-topic-select" aria-label="Filter by topic">
                <option value="all" ${state.arcTopic === 'all' ? 'selected' : ''}>All topics</option>
                ${availableTopics.map((t) => `<option value="${t.id}" ${state.arcTopic === t.id ? 'selected' : ''}>${escapeHtml(t.title)}</option>`).join('')}
              </select>
            `
              : ''
          }
        </div>

        <div class="toolbar-group">
          ${
            state.archiveTab === 'questions'
              ? `<span class="toolbar-readout tabular">${filtered.length} matching</span>`
              : ''
          }
          ${
            state.archiveTab === 'questions' && hasFilters
              ? `<button class="btn-control" type="button" id="arc-reset-btn">${icons.reset}<span>Reset</span></button>`
              : ''
          }
        </div>
      </div>

      ${
        state.archiveTab === 'questions'
          ? buildQuestionsDirectoryHtml(filtered)
          : state.archiveTab === 'sets'
            ? buildFullPapersCatalogHtml()
            : buildTopicMatrixHtml()
      }
    </section>

    <div class="pane-splitter" id="pane-splitter" role="separator" aria-orientation="vertical"></div>

    <aside class="pane-inspector reader-sheet" id="arc-reader-sheet" aria-label="Question reader">
      <div class="sheet-bar">
        <button class="btn-control" type="button" id="arc-sheet-close">${icons.chevLeft}<span>Back to list</span></button>
      </div>
      <div class="reader-sheet-body" id="arc-reader-pane"></div>
    </aside>
  `;

  bindSplitter(container, 380);
  enhanceSlidingPills(container);

  const readerPane = container.querySelector<HTMLElement>('#arc-reader-pane')!;
  const readerSheet = container.querySelector<HTMLElement>('#arc-reader-sheet')!;
  readerSheetOpen = false;
  document.body.classList.remove('has-reader-sheet');

  const refreshReader = () => {
    const activeList = state.archiveTab === 'questions' ? filtered : repo.db.questions;
    const activeQ = state.arcSelectedQuestionId
      ? repo.questionById.get(state.arcSelectedQuestionId)
      : activeList[0];
    mountPdfReaderPane(readerPane, {
      question: activeQ,
      siblingQuestions: activeList,
      docVariant: state.arcDocVariant,
      pdfPage: state.arcPdfPage,
      onSelectSibling: (nextQId) => {
        selectArchiveQuestion(nextQId, false);
        updateHash(`archive/${state.archiveTab}/${nextQId}`);
        container
          .querySelectorAll<HTMLTableRowElement>('[data-arc-qrow]')
          .forEach((r) => r.classList.toggle('selected', r.dataset.arcQrow === nextQId));
        refreshReader();
      },
      onChangeVariant: (variant, defaultPage) => {
        state.arcDocVariant = variant;
        state.arcPdfPage = defaultPage;
        refreshReader();
      },
      onChangePage: (newPage) => {
        state.arcPdfPage = newPage;
      },
    });
  };

  openReaderSheet = () => {
    if (!isPhoneLayout()) return;
    if (!readerSheetOpen) {
      readerSheetOpen = true;
      window.history.pushState({ arcReaderSheet: true }, '', window.location.href);
    }
    readerSheet.classList.add('is-open');
    document.body.classList.add('has-reader-sheet');
  };
  closeReaderSheet = () => {
    readerSheetOpen = false;
    readerSheet.classList.remove('is-open');
    document.body.classList.remove('has-reader-sheet');
  };
  container.querySelector('#arc-sheet-close')?.addEventListener('click', () => {
    const st = window.history.state as { arcReaderSheet?: boolean } | null;
    if (st?.arcReaderSheet) window.history.back();
    else closeReaderSheet?.();
  });

  container.querySelectorAll<HTMLButtonElement>('[data-arc-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.archiveTab = btn.dataset.arcTab as ArchiveTab;
      updateHash(`archive/${state.archiveTab}`);
      renderArchiveView(container);
    });
  });

  container.querySelector<HTMLInputElement>('#arc-keyword-input')?.addEventListener('change', (e) => {
    state.arcSearch = (e.target as HTMLInputElement).value;
    renderArchiveView(container);
  });

  container.querySelector<HTMLSelectElement>('#arc-cat-select')?.addEventListener('change', (e) => {
    state.arcCategory = (e.target as HTMLSelectElement).value;
    renderArchiveView(container);
  });

  container.querySelector<HTMLSelectElement>('#arc-year-select')?.addEventListener('change', (e) => {
    state.arcYear = (e.target as HTMLSelectElement).value;
    renderArchiveView(container);
  });

  container.querySelector<HTMLSelectElement>('#arc-chapter-select')?.addEventListener('change', (e) => {
    state.arcChapter = (e.target as HTMLSelectElement).value;
    state.arcTopic = 'all';
    renderArchiveView(container);
  });

  container.querySelector<HTMLSelectElement>('#arc-topic-select')?.addEventListener('change', (e) => {
    state.arcTopic = (e.target as HTMLSelectElement).value;
    renderArchiveView(container);
  });

  container.querySelector('#arc-reset-btn')?.addEventListener('click', () => {
    state.arcSearch = '';
    state.arcCategory = 'all';
    state.arcYear = 'all';
    state.arcChapter = 'all';
    state.arcTopic = 'all';
    state.arcFormat = 'all';
    renderArchiveView(container);
  });

  container.querySelectorAll<HTMLTableRowElement>('[data-arc-qrow]').forEach((row) => {
    row.addEventListener('click', () => {
      const qid = row.dataset.arcQrow!;
      selectArchiveQuestion(qid, false);
      updateHash(`archive/questions/${qid}`);
      container
        .querySelectorAll<HTMLTableRowElement>('[data-arc-qrow]')
        .forEach((r) => r.classList.toggle('selected', r.dataset.arcQrow === qid));
      refreshReader();
      openReaderSheet?.();
    });
  });

  container.querySelectorAll<HTMLButtonElement>('[data-open-set-q1]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sid = btn.dataset.openSetQ1!;
      const firstInSet = repo.db.questions.find((q) => q.setId === sid);
      if (firstInSet) {
        selectArchiveQuestion(firstInSet.id, false);
        refreshReader();
        openReaderSheet?.();
      }
    });
  });

  container.querySelectorAll<HTMLButtonElement>('[data-filter-topic-qs]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tid = btn.dataset.filterTopicQs!;
      state.archiveTab = 'questions';
      state.arcCategory = 'all';
      state.arcYear = 'all';
      state.arcChapter = 'all';
      state.arcTopic = tid;
      const first = (repo.questionsByTopic.get(tid) ?? [])[0];
      if (first) selectArchiveQuestion(first.id, false);
      renderArchiveView(container);
    });
  });

  container.querySelectorAll<HTMLButtonElement>('[data-matrix-explorer]').forEach((btn) => {
    btn.addEventListener('click', () => {
      navigateToExplorer({ lens: 'topics', entityId: btn.dataset.matrixExplorer! });
    });
  });

  container.querySelectorAll<HTMLButtonElement>('[data-matrix-slide]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [did, pg] = btn.dataset.matrixSlide!.split(':');
      navigateToSlide(did, parseInt(pg, 10) || 1);
    });
  });

  if (isPhoneLayout()) {
    // Load the reader lazily on phones; it stays hidden until a row is tapped.
    let loaded = false;
    const baseOpen = openReaderSheet;
    openReaderSheet = () => {
      if (!loaded) {
        loaded = true;
        refreshReader();
      }
      baseOpen?.();
    };
  } else {
    refreshReader();
  }
}

function buildQuestionsDirectoryHtml(questions: QuestionItem[]): string {
  const sorted = [...questions].sort(
    (a, b) =>
      b.year - a.year ||
      a.setId.localeCompare(b.setId) ||
      a.code.localeCompare(b.code, undefined, { numeric: true })
  );

  return `
    <div class="table-scroll">
      <table class="data-table">
        <thead>
          <tr>
            <th>Question</th>
            <th>Title & summary</th>
            <th>Primary topic</th>
            <th>Marks</th>
            <th>Solution</th>
          </tr>
        </thead>
        <tbody>
          ${sorted
            .map((q) => {
              const t = repo.topicById.get(q.primaryTopicId);
              return `
                <tr class="clickable-row ${state.arcSelectedQuestionId === q.id ? 'selected' : ''}" data-arc-qrow="${q.id}">
                  <td class="tabular cell-id">
                    <strong>${escapeHtml(q.label)}</strong>
                    <div class="meta-line" style="margin:2px 0 0">${escapeHtml(formatCategoryLabel(q.category))}</div>
                  </td>
                  <td class="cell-main">
                    <strong>${escapeHtml(q.title)}</strong>
                    <div class="meta-line cell-summary" style="margin:2px 0 0">${escapeHtml(q.summary)}</div>
                  </td>
                  <td class="cell-chip">${escapeHtml(t?.title ?? q.primaryTopicId)}</td>
                  <td class="tabular cell-chip" data-label="Marks">${q.marks !== null ? q.marks : '-'}</td>
                  <td class="tabular cell-chip" data-label="Solution">${q.solutionPdf ? `Yes (p.${q.solutionStartPage ?? 1})` : 'Prompt only'}</td>
                </tr>
              `;
            })
            .join('')}
        </tbody>
      </table>
    </div>
  `;
}

function buildFullPapersCatalogHtml(): string {
  const rows = repo.db.sets
    .map((s) => {
      const setQs = repo.db.questions.filter((q) => q.setId === s.id);
      const totalMarks = setQs.reduce((acc, q) => acc + (q.marks ?? 0), 0);
      return `
        <tr>
          <td class="tabular cell-id">
            <strong>${escapeHtml(s.shortTitle)}</strong>
            <div class="meta-line" style="margin:2px 0 0">${escapeHtml(formatCategoryLabel(s.category))} · ${escapeHtml(s.course)}</div>
          </td>
          <td class="cell-main">
            <strong>${escapeHtml(s.title)}</strong>
            <div class="meta-line cell-summary" style="margin:2px 0 0">${escapeHtml(s.notes)}</div>
          </td>
          <td class="tabular cell-chip">${setQs.length} Qs${totalMarks > 0 ? ` · ${totalMarks}m` : ''}</td>
          <td class="cell-actions">
            <div class="toolbar-group">
              <button class="btn-control" type="button" data-open-set-q1="${s.id}"><span>Read inline</span></button>
              <a class="btn-control" href="${resolveAssetUrl(s.questionPdf)}" target="_blank" rel="noopener"><span>Paper</span>${icons.external}</a>
              ${
                s.solutionPdf
                  ? `<a class="btn-control" href="${resolveAssetUrl(s.solutionPdf)}" target="_blank" rel="noopener"><span>Solution</span>${icons.external}</a>`
                  : ''
              }
            </div>
          </td>
        </tr>
      `;
    })
    .join('');

  return `
    <div class="table-scroll">
      <table class="data-table">
        <thead>
          <tr>
            <th>Set</th>
            <th>Paper & notes</th>
            <th>Scope</th>
            <th>Documents</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

function buildTopicMatrixHtml(): string {
  const sorted = [...repo.db.topics].sort(
    (a, b) =>
      b.stats.finalYears.length - a.stats.finalYears.length ||
      b.stats.finalMarks - a.stats.finalMarks
  );

  const rows = sorted
    .map((t) => {
      const ch = repo.chapterById.get(t.chapterId);
      const firstSlide = t.slideRanges[0];
      return `
        <tr>
          <td class="cell-main">
            <strong>${escapeHtml(t.title)}</strong>
            <div class="meta-line" style="margin:2px 0 0">${escapeHtml(ch ? ch.code + ' · ' + ch.shortTitle : '')}</div>
          </td>
          <td class="tabular cell-chip" data-label="Finals">${t.stats.finalYears.length}/${FINAL_COUNT} yrs (${t.stats.finalMarks}m)</td>
          <td class="tabular cell-chip">${t.stats.totalQuestions} Qs</td>
          <td class="cell-actions">
            <div class="toolbar-group">
              <button class="btn-control" type="button" data-filter-topic-qs="${t.id}"><span>Drill ${t.stats.totalQuestions} Qs</span></button>
              <button class="btn-control" type="button" data-matrix-explorer="${t.id}">${icons.graph}<span>Subgraph</span></button>
              ${
                firstSlide
                  ? `<button class="btn-control tabular" type="button" data-matrix-slide="${firstSlide.deckId}:${firstSlide.startPage}">${icons.slides}<span>${escapeHtml(firstSlide.deckId)} p.${firstSlide.startPage}</span></button>`
                  : ''
              }
            </div>
          </td>
        </tr>
      `;
    })
    .join('');

  return `
    <div class="table-scroll">
      <table class="data-table">
        <thead>
          <tr>
            <th>Topic & chapter</th>
            <th>COMP5331 finals</th>
            <th>Total items</th>
            <th>Study actions</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}
