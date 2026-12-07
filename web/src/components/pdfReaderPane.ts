import type { DocVariant, QuestionItem } from '../types/course';
import { escapeHtml, formatCategoryLabel, repo } from '../data/repository';
import {
  renderPdfPageToDataUrl,
  resolveAssetUrl,
  warmAdjacentPages,
} from '../services/pdfRenderer';
import { navigateToExplorer, navigateToSlide } from '../state/router';
import { icons } from './icons';
import { enhanceSlidingPills } from './slidingPill';
import { isWideInspectorActive, toggleWideInspector } from './splitter';

export interface PdfReaderMountOptions {
  question: QuestionItem | undefined;
  siblingQuestions: QuestionItem[];
  docVariant: DocVariant;
  pdfPage: number;
  backLabel?: string;
  onBack?: () => void;
  onSelectSibling: (questionId: string) => void;
  onChangeVariant: (variant: DocVariant, defaultPage: number) => void;
  onChangePage: (newPage: number) => void;
}

let activeRenderToken = 0;
let activeResizeObserver: ResizeObserver | null = null;
let resizeTimer: number | null = null;
let lastMountedQuestionId: string | null = null;

export function getQuestionPdfTarget(
  q: QuestionItem,
  variant: DocVariant
): { path: string; defaultPage: number } {
  if (variant === 'solution' && q.solutionPdf) {
    return { path: q.solutionPdf, defaultPage: q.solutionStartPage ?? 1 };
  }
  if (variant === 'orig-question' && q.originalQuestionPdf) {
    return { path: q.originalQuestionPdf, defaultPage: 1 };
  }
  if (variant === 'orig-solution' && q.originalSolutionPdf) {
    return { path: q.originalSolutionPdf, defaultPage: 1 };
  }
  return { path: q.questionPdf, defaultPage: q.questionStartPage };
}

export function mountPdfReaderPane(
  container: HTMLElement,
  opts: PdfReaderMountOptions
): void {
  activeResizeObserver?.disconnect();
  activeResizeObserver = null;
  if (resizeTimer !== null) {
    window.clearTimeout(resizeTimer);
    resizeTimer = null;
  }

  const q = opts.question;
  if (!q) {
    container.innerHTML = `
      <div class="inspector-body fade-enter">
        <h2 class="section-heading">No matching question</h2>
        <p class="body-copy">Adjust the active filters to inspect past exam, homework, or in-class questions.</p>
      </div>
    `;
    return;
  }

  const currentIdx = opts.siblingQuestions.findIndex((item) => item.id === q.id);
  const prevQ = currentIdx > 0 ? opts.siblingQuestions[currentIdx - 1] : null;
  const nextQ =
    currentIdx >= 0 && currentIdx < opts.siblingQuestions.length - 1
      ? opts.siblingQuestions[currentIdx + 1]
      : null;

  const { path: activePdfPath } = getQuestionPdfTarget(q, opts.docVariant);
  const rawPdfUrl = `${resolveAssetUrl(activePdfPath)}#page=${opts.pdfPage}`;
  const isViewingSolution =
    opts.docVariant === 'solution' || opts.docVariant === 'orig-solution';
  const wideActive = isWideInspectorActive();

  const topicPills = q.topicIds
    .map((tid) => {
      const t = repo.topicById.get(tid);
      return t
        ? `<button class="nav-pill" type="button" data-reader-topic="${t.id}">${icons.graph}<span>${escapeHtml(t.title)}</span></button>`
        : '';
    })
    .join('');

  const slidePills = q.slideLinks
    .map(
      (sl) =>
        `<button class="nav-pill tabular" type="button" data-reader-slide="${sl.deckId}:${sl.startPage}">${icons.slides}<span>${escapeHtml(sl.label)}</span></button>`
    )
    .join('');

  const metaParts = [
    formatCategoryLabel(q.category),
    q.marks !== null ? `${q.marks}m` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const animateShell = lastMountedQuestionId !== q.id;
  lastMountedQuestionId = q.id;

  container.innerHTML = `
    <div class="pdf-reader-shell ${animateShell ? 'fade-enter' : ''}">
      <div class="pdf-reader-header">
        <div class="reader-top-nav">
          <div class="reader-identity">
            ${
              opts.backLabel
                ? `<button class="btn-control btn-subtle" type="button" id="reader-back-btn">
                    ${icons.back}<span>${escapeHtml(opts.backLabel)}</span>
                  </button>`
                : ''
            }
            <span class="reader-q-badge tabular">${escapeHtml(q.label)}</span>
            <span class="reader-q-meta tabular">${escapeHtml(metaParts)}</span>
          </div>

          <div class="btn-pair">
            <button class="btn-control" type="button" data-step-q="${prevQ?.id ?? ''}" ${!prevQ ? 'disabled' : ''}>${icons.chevLeft}<span>Prev Q</span></button>
            <button class="btn-control" type="button" data-step-q="${nextQ?.id ?? ''}" ${!nextQ ? 'disabled' : ''}><span>Next Q</span>${icons.chevRight}</button>
          </div>
        </div>

        ${
          topicPills || slidePills
            ? `<div class="nav-pill-list">${topicPills}${slidePills}</div>`
            : ''
        }

        ${
          isViewingSolution && q.errata
            ? `<div class="errata-notice"><strong>Official solution note:</strong> ${escapeHtml(q.errata)}</div>`
            : ''
        }
      </div>

      <div class="pdf-reader-controls">
        <div class="segmented" role="group" aria-label="Document version" data-pill-group="pdf-doc-variant">
          <button class="segmented-option tabular" type="button" aria-pressed="${opts.docVariant === 'question'}" data-doc-variant="question">
            Question (p.${q.questionStartPage})
          </button>
          ${
            q.solutionPdf
              ? `<button class="segmented-option tabular" type="button" aria-pressed="${opts.docVariant === 'solution'}" data-doc-variant="solution">
                  Solution (p.${q.solutionStartPage ?? 1})
                </button>`
              : ''
          }
          ${
            q.originalQuestionPdf
              ? `<button class="segmented-option" type="button" aria-pressed="${opts.docVariant === 'orig-question'}" data-doc-variant="orig-question">
                  Original scan
                </button>`
              : ''
          }
          ${
            !q.originalQuestionPdf && q.originalSolutionPdf
              ? `<button class="segmented-option" type="button" aria-pressed="${opts.docVariant === 'orig-solution'}" data-doc-variant="orig-solution">
                  Original key
                </button>`
              : ''
          }
        </div>

        <div class="toolbar-group">
          <div class="stepper-group">
            <button class="btn-icon" type="button" id="pdf-prev-page" aria-label="Previous PDF page" ${opts.pdfPage <= 1 ? 'disabled' : ''}>${icons.chevLeft}</button>
            <span class="stepper-readout tabular" id="pdf-page-indicator">Page ${opts.pdfPage}</span>
            <button class="btn-icon" type="button" id="pdf-next-page" aria-label="Next PDF page">${icons.chevRight}</button>
          </div>
          <button
            class="btn-control ${wideActive ? 'is-active' : ''}"
            type="button"
            id="pdf-wide-toggle"
            aria-pressed="${wideActive}"
            title="Toggle wide PDF reading layout (or drag the divider)"
          >
            ${icons.expandWide}<span>${wideActive ? 'Split' : 'Wide'}</span>
          </button>
          <a class="btn-control" id="pdf-raw-open" href="${rawPdfUrl}" target="_blank" rel="noopener">
            <span>PDF</span>${icons.external}
          </a>
        </div>
      </div>

      <div class="pdf-viewport" id="active-pdf-viewport">
        <div class="pdf-status" id="active-pdf-status">Rendering high-resolution page...</div>
        <img class="pdf-page-img" id="active-pdf-img" alt="${escapeHtml(q.label)} PDF page" hidden />
      </div>
    </div>
  `;

  enhanceSlidingPills(container, animateShell);

  container.querySelector('#reader-back-btn')?.addEventListener('click', () => {
    opts.onBack?.();
  });

  container.querySelectorAll<HTMLButtonElement>('[data-reader-topic]').forEach((btn) => {
    btn.addEventListener('click', () =>
      navigateToExplorer({ lens: 'topics', entityId: btn.dataset.readerTopic! })
    );
  });

  container.querySelectorAll<HTMLButtonElement>('[data-reader-slide]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [did, pg] = btn.dataset.readerSlide!.split(':');
      navigateToSlide(did, parseInt(pg, 10) || 1);
    });
  });

  container.querySelectorAll<HTMLButtonElement>('[data-step-q]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.dataset.stepQ;
      if (targetId) opts.onSelectSibling(targetId);
    });
  });

  container.querySelectorAll<HTMLButtonElement>('[data-doc-variant]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const v = btn.dataset.docVariant as DocVariant;
      const target = getQuestionPdfTarget(q, v);
      opts.onChangeVariant(v, target.defaultPage);
    });
  });

  const syncWideToggleUi = () => {
    const wideBtn = container.querySelector<HTMLButtonElement>('#pdf-wide-toggle');
    if (!wideBtn) return;
    const nowWide = isWideInspectorActive();
    wideBtn.classList.toggle('is-active', nowWide);
    wideBtn.setAttribute('aria-pressed', String(nowWide));
    const labelSpan = wideBtn.querySelector('span');
    if (labelSpan) labelSpan.textContent = nowWide ? 'Split' : 'Wide';
  };

  container.querySelector<HTMLButtonElement>('#pdf-wide-toggle')?.addEventListener('click', () => {
    const workspace = container.closest<HTMLElement>('.workspace');
    toggleWideInspector(workspace);
    syncWideToggleUi();
  });

  let livePage = opts.pdfPage;
  let totalPagesKnown = 999;
  let lastRenderedTargetWidth = 0;

  const computeTargetWidth = (viewport: HTMLElement): number => {
    const dpr = Math.min(2.4, window.devicePixelRatio || 1.6);
    const cssWidth = Math.min(1120, Math.max(420, viewport.clientWidth - 28));
    return Math.min(2400, Math.max(960, Math.round(cssWidth * dpr)));
  };

  const paintPage = async (dimWhileUpdating = true) => {
    const viewport = container.querySelector<HTMLElement>('#active-pdf-viewport');
    const statusEl = container.querySelector<HTMLElement>('#active-pdf-status');
    const imgEl = container.querySelector<HTMLImageElement>('#active-pdf-img');
    const pageInd = container.querySelector<HTMLElement>('#pdf-page-indicator');
    const prevBtn = container.querySelector<HTMLButtonElement>('#pdf-prev-page');
    const nextBtn = container.querySelector<HTMLButtonElement>('#pdf-next-page');
    const openLink = container.querySelector<HTMLAnchorElement>('#pdf-raw-open');
    if (!viewport || !statusEl || !imgEl) return;

    const token = ++activeRenderToken;
    const targetWidth = computeTargetWidth(viewport);
    lastRenderedTargetWidth = targetWidth;

    if (dimWhileUpdating) {
      imgEl.classList.add('is-updating');
    }
    try {
      const res = await renderPdfPageToDataUrl(activePdfPath, livePage, targetWidth);
      if (token !== activeRenderToken) return;
      totalPagesKnown = res.pageCount;
      livePage = Math.max(1, Math.min(res.pageCount, livePage));
      imgEl.src = res.dataUrl;
      imgEl.hidden = false;
      requestAnimationFrame(() => imgEl.classList.remove('is-updating'));
      statusEl.hidden = true;
      if (pageInd) pageInd.textContent = `${livePage} / ${res.pageCount}`;
      if (prevBtn) prevBtn.disabled = livePage <= 1;
      if (nextBtn) nextBtn.disabled = livePage >= res.pageCount;
      if (openLink) openLink.href = `${resolveAssetUrl(activePdfPath)}#page=${livePage}`;
      warmAdjacentPages(activePdfPath, livePage, targetWidth);
    } catch (err) {
      if (token !== activeRenderToken) return;
      statusEl.hidden = false;
      imgEl.hidden = true;
      statusEl.textContent = `Could not render PDF page (${(err as Error).message}).`;
    }
  };

  container.querySelector('#pdf-prev-page')?.addEventListener('click', () => {
    if (livePage > 1) {
      livePage -= 1;
      opts.onChangePage(livePage);
      paintPage(true);
    }
  });

  container.querySelector('#pdf-next-page')?.addEventListener('click', () => {
    if (livePage < totalPagesKnown) {
      livePage += 1;
      opts.onChangePage(livePage);
      paintPage(true);
    }
  });

  const viewportEl = container.querySelector<HTMLElement>('#active-pdf-viewport');
  if (viewportEl && typeof ResizeObserver !== 'undefined') {
    activeResizeObserver = new ResizeObserver(() => {
      requestAnimationFrame(() => {
        if (!viewportEl.isConnected) {
          activeResizeObserver?.disconnect();
          return;
        }
        syncWideToggleUi();
        const nextTargetWidth = computeTargetWidth(viewportEl);
        if (Math.abs(nextTargetWidth - lastRenderedTargetWidth) > 120) {
          if (resizeTimer !== null) window.clearTimeout(resizeTimer);
          resizeTimer = window.setTimeout(() => {
            paintPage(false);
          }, 180);
        }
      });
    });
    activeResizeObserver.observe(viewportEl);
  }

  paintPage(true);
}
