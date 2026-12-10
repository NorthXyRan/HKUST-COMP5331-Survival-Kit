import type { DocVariant, QuestionItem } from '../types/course';
import { escapeHtml, formatCategoryLabel, repo } from '../data/repository';
import {
  getPdfDocumentGeometry,
  mountPdfPageTextLayer,
  renderPdfPageToDataUrl,
  resolveAssetUrl,
  type PdfPageSize,
} from '../services/pdfRenderer';
import { navigateToExplorer, navigateToSlide } from '../state/router';
import { state, type PdfFitMode } from '../state/store';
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

interface PageCardRecord {
  pageNum: number;
  ptWidth: number;
  ptHeight: number;
  cardEl: HTMLDivElement;
  imgEl: HTMLImageElement;
  textLayerEl: HTMLDivElement;
  renderedWidth: number;
  inflightWidth: number;
  textLayerMounted: boolean;
  textLayerInflight: boolean;
  textLayerHandle: {
    updateScale: (nextScale: number) => void;
    cancel: () => void;
  } | null;
}

const MIN_SCALE = 0.3;
const MAX_SCALE = 4.25;
const STAGE_PAD = 28;

let activeSessionToken = 0;
let activeCleanup: (() => void) | null = null;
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

function clampScale(s: number): number {
  return Math.max(MIN_SCALE, Math.min(MAX_SCALE, s));
}

export function mountPdfReaderPane(
  container: HTMLElement,
  opts: PdfReaderMountOptions
): void {
  activeCleanup?.();
  activeCleanup = null;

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

  const sessionToken = ++activeSessionToken;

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
            Question<span class="seg-count"> (p.${q.questionStartPage})</span>
          </button>
          ${
            q.solutionPdf
              ? `<button class="segmented-option tabular" type="button" aria-pressed="${opts.docVariant === 'solution'}" data-doc-variant="solution">
                  Solution<span class="seg-count"> (p.${q.solutionStartPage ?? 1})</span>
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
          <span class="pdf-page-pill tabular" id="pdf-page-indicator" title="Scroll continuously through all pages">
            p. ${opts.pdfPage}
          </span>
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

      <div class="pdf-stage-wrap" id="active-pdf-stage-wrap">
        <div class="pdf-viewport" id="active-pdf-viewport">
          <div class="pdf-status" id="active-pdf-status">Loading high-resolution document...</div>
          <div class="pdf-stack" id="active-pdf-stack" hidden></div>
        </div>

        <div class="pdf-zoom-hud" role="toolbar" aria-label="PDF zoom and fit controls">
          <button class="pdf-hud-btn" type="button" id="pdf-zoom-out" aria-label="Zoom out" title="Zoom out (-)">
            ${icons.zoomOut}
          </button>
          <button class="pdf-hud-readout tabular" type="button" id="pdf-zoom-reset" title="Reset to 100% actual size">
            100%
          </button>
          <button class="pdf-hud-btn" type="button" id="pdf-zoom-in" aria-label="Zoom in" title="Zoom in (+)">
            ${icons.zoomIn}
          </button>
          <span class="pdf-hud-sep" aria-hidden="true"></span>
          <button class="pdf-hud-mode" type="button" id="pdf-fit-width" title="Auto-fit page width">
            Fit width
          </button>
          <button class="pdf-hud-mode" type="button" id="pdf-fit-page" title="Auto-fit full page in view">
            Fit page
          </button>
        </div>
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

  const stageWrapEl = container.querySelector<HTMLElement>('#active-pdf-stage-wrap')!;
  const viewportEl = container.querySelector<HTMLElement>('#active-pdf-viewport')!;
  const statusEl = container.querySelector<HTMLElement>('#active-pdf-status')!;
  const stackEl = container.querySelector<HTMLElement>('#active-pdf-stack')!;
  const pageIndEl = container.querySelector<HTMLElement>('#pdf-page-indicator')!;
  const openLinkEl = container.querySelector<HTMLAnchorElement>('#pdf-raw-open')!;
  const zoomOutBtn = container.querySelector<HTMLButtonElement>('#pdf-zoom-out')!;
  const zoomInBtn = container.querySelector<HTMLButtonElement>('#pdf-zoom-in')!;
  const zoomReadoutBtn = container.querySelector<HTMLButtonElement>('#pdf-zoom-reset')!;
  const fitWidthBtn = container.querySelector<HTMLButtonElement>('#pdf-fit-width')!;
  const fitPageBtn = container.querySelector<HTMLButtonElement>('#pdf-fit-page')!;

  const pageRecords: PageCardRecord[] = [];
  const nearPages = new Set<number>();
  let totalPages = 1;
  let currentVisiblePage = opts.pdfPage;
  let refPageSize: PdfPageSize = { width: 595.28, height: 841.89 };
  let isReady = false;

  let activeFit: PdfFitMode | 'free' = state.pdfFitMode;
  let scale = 1;
  let lastVw = Math.max(200, viewportEl.clientWidth);
  let lastVh = Math.max(200, viewportEl.clientHeight);
  let pointerInsideStage = false;
  let spaceKeyHeld = false;
  let rasterTimer: number | null = null;
  let scrollRafId: number | null = null;
  let intersectionObserver: IntersectionObserver | null = null;

  const syncHudUi = () => {
    zoomReadoutBtn.textContent = `${Math.round(scale * 100)}%`;
    zoomOutBtn.disabled = scale <= MIN_SCALE + 0.005;
    zoomInBtn.disabled = scale >= MAX_SCALE - 0.005;
    fitWidthBtn.classList.toggle('is-active', activeFit === 'fit-width');
    fitPageBtn.classList.toggle('is-active', activeFit === 'fit-page');
    fitWidthBtn.setAttribute('aria-pressed', String(activeFit === 'fit-width'));
    fitPageBtn.setAttribute('aria-pressed', String(activeFit === 'fit-page'));
  };

  const syncPageIndicator = (pageNum: number) => {
    const clamped = Math.max(1, Math.min(totalPages, pageNum));
    currentVisiblePage = clamped;
    pageIndEl.textContent = `p. ${clamped} / ${totalPages}`;
    openLinkEl.href = `${resolveAssetUrl(activePdfPath)}#page=${clamped}`;
    opts.onChangePage(clamped);
  };

  const computeFitScale = (mode: PdfFitMode): number => {
    const vw = Math.max(200, viewportEl.clientWidth);
    const vh = Math.max(200, viewportEl.clientHeight);
    const availW = Math.max(140, vw - STAGE_PAD);
    const availH = Math.max(140, vh - STAGE_PAD);
    if (mode === 'fit-width') {
      return clampScale(availW / refPageSize.width);
    }
    return clampScale(
      Math.min(availW / refPageSize.width, availH / refPageSize.height)
    );
  };

  const applyScaleToAllCards = (nextScale: number) => {
    scale = clampScale(nextScale);
    stackEl.style.setProperty('--scale-factor', String(scale));
    for (const rec of pageRecords) {
      rec.cardEl.style.width = `${Math.round(rec.ptWidth * scale)}px`;
      rec.cardEl.style.height = `${Math.round(rec.ptHeight * scale)}px`;
      rec.textLayerHandle?.updateScale(scale);
    }
    syncHudUi();
  };

  const computeDesiredBitmapWidth = (rec: PageCardRecord): number => {
    const dpr = Math.min(2.5, window.devicePixelRatio || 1.6);
    return Math.min(3840, Math.max(960, Math.round(rec.ptWidth * scale * dpr)));
  };

  const ensureTextLayerMounted = (rec: PageCardRecord) => {
    if (rec.textLayerMounted || rec.textLayerInflight) return;
    rec.textLayerInflight = true;
    mountPdfPageTextLayer(activePdfPath, rec.pageNum, rec.textLayerEl, scale)
      .then((handle) => {
        if (sessionToken !== activeSessionToken) {
          handle.cancel();
          return;
        }
        rec.textLayerInflight = false;
        rec.textLayerMounted = true;
        rec.textLayerHandle = handle;
        // Sync in case scale changed while text stream was parsing
        handle.updateScale(scale);
      })
      .catch(() => {
        rec.textLayerInflight = false;
      });
  };

  const renderSingleCardIfNeeded = (rec: PageCardRecord) => {
    ensureTextLayerMounted(rec);

    const desired = computeDesiredBitmapWidth(rec);
    if (rec.renderedWidth >= desired - 130) return;
    if (rec.inflightWidth >= desired - 130) return;

    rec.inflightWidth = desired;
    renderPdfPageToDataUrl(activePdfPath, rec.pageNum, desired)
      .then((res) => {
        if (sessionToken !== activeSessionToken) return;
        rec.inflightWidth = 0;
        // The page scrolled far away while rendering: leave it unloaded.
        if (!nearPages.has(rec.pageNum)) return;
        if (desired >= rec.renderedWidth - 40) {
          rec.renderedWidth = desired;
          rec.imgEl.src = res.dataUrl;
          rec.imgEl.hidden = false;
        }
      })
      .catch(() => {
        rec.inflightWidth = 0;
      });
  };

  const refreshVisibleBitmaps = (immediate = false) => {
    if (!isReady) return;
    if (rasterTimer !== null) {
      window.clearTimeout(rasterTimer);
      rasterTimer = null;
    }
    const run = () => {
      rasterTimer = null;
      const ordered = Array.from(nearPages).sort(
        (a, b) => Math.abs(a - currentVisiblePage) - Math.abs(b - currentVisiblePage)
      );
      if (ordered.length === 0 && pageRecords[currentVisiblePage - 1]) {
        nearPages.add(currentVisiblePage);
        ordered.push(currentVisiblePage);
      }
      for (const pNum of ordered) {
        const rec = pageRecords[pNum - 1];
        if (rec) renderSingleCardIfNeeded(rec);
      }
    };
    if (immediate) {
      run();
    } else {
      rasterTimer = window.setTimeout(run, 175);
    }
  };

  const findAnchorCardAtViewportPoint = (
    cx: number,
    cy: number
  ): {
    rec: PageCardRecord;
    fracX: number;
    fracY: number;
  } | null => {
    if (pageRecords.length === 0) return null;
    const docX = viewportEl.scrollLeft + cx;
    const docY = viewportEl.scrollTop + cy;

    let best = pageRecords[0];
    let bestDist = Infinity;
    for (const rec of pageRecords) {
      const top = rec.cardEl.offsetTop;
      const bottom = top + rec.cardEl.offsetHeight;
      const dist = docY < top ? top - docY : docY > bottom ? docY - bottom : 0;
      if (dist < bestDist) {
        bestDist = dist;
        best = rec;
        if (dist === 0) break;
      }
    }

    const w = Math.max(1, best.cardEl.offsetWidth);
    const h = Math.max(1, best.cardEl.offsetHeight);
    const fracX = (docX - best.cardEl.offsetLeft) / w;
    const fracY = (docY - best.cardEl.offsetTop) / h;
    return { rec: best, fracX, fracY };
  };

  const zoomAroundViewportPoint = (
    targetScale: number,
    cx: number,
    cy: number,
    nextFitMode: PdfFitMode | 'free' = 'free'
  ) => {
    if (!isReady) return;
    const clamped = clampScale(targetScale);
    const anchor = findAnchorCardAtViewportPoint(cx, cy);

    activeFit = nextFitMode;
    if (nextFitMode !== 'free') {
      state.pdfFitMode = nextFitMode;
    }

    applyScaleToAllCards(clamped);

    if (anchor) {
      const newDocX =
        anchor.rec.cardEl.offsetLeft + anchor.fracX * anchor.rec.cardEl.offsetWidth;
      const newDocY =
        anchor.rec.cardEl.offsetTop + anchor.fracY * anchor.rec.cardEl.offsetHeight;
      viewportEl.scrollLeft = Math.max(0, newDocX - cx);
      viewportEl.scrollTop = Math.max(0, newDocY - cy);
    }

    refreshVisibleBitmaps(false);
  };

  const applyFitPreservingReadingSpot = (mode: PdfFitMode) => {
    if (!isReady) return;
    const cx = viewportEl.clientWidth / 2;
    const cy = Math.min(120, viewportEl.clientHeight * 0.25);
    const nextScale = computeFitScale(mode);
    zoomAroundViewportPoint(nextScale, cx, cy, mode);
    viewportEl.scrollLeft = Math.max(
      0,
      (viewportEl.scrollWidth - viewportEl.clientWidth) / 2
    );
  };

  const scrollToPageTop = (pageNum: number) => {
    const rec = pageRecords[Math.max(0, Math.min(pageRecords.length - 1, pageNum - 1))];
    if (!rec) return;
    viewportEl.scrollTop = Math.max(0, rec.cardEl.offsetTop - 12);
    viewportEl.scrollLeft = Math.max(
      0,
      (viewportEl.scrollWidth - viewportEl.clientWidth) / 2
    );
    syncPageIndicator(rec.pageNum);
  };

  // Detect active visible page continuously while scrolling
  viewportEl.addEventListener('scroll', () => {
    if (!isReady || scrollRafId !== null) return;
    scrollRafId = requestAnimationFrame(() => {
      scrollRafId = null;
      const probeY = viewportEl.scrollTop + viewportEl.clientHeight * 0.28;
      let detected = currentVisiblePage;
      let minDist = Infinity;
      for (const rec of pageRecords) {
        const top = rec.cardEl.offsetTop;
        const bottom = top + rec.cardEl.offsetHeight;
        const dist = probeY < top ? top - probeY : probeY > bottom ? probeY - bottom : 0;
        if (dist < minDist) {
          minDist = dist;
          detected = rec.pageNum;
          if (dist === 0) break;
        }
      }
      if (detected !== currentVisiblePage) {
        syncPageIndicator(detected);
      }
    });
  });

  // Floating Zoom & Auto-Fit HUD buttons
  zoomInBtn.addEventListener('click', () => {
    zoomAroundViewportPoint(
      scale * 1.25,
      viewportEl.clientWidth / 2,
      viewportEl.clientHeight / 2,
      'free'
    );
  });

  zoomOutBtn.addEventListener('click', () => {
    zoomAroundViewportPoint(
      scale / 1.25,
      viewportEl.clientWidth / 2,
      viewportEl.clientHeight / 2,
      'free'
    );
  });

  zoomReadoutBtn.addEventListener('click', () => {
    zoomAroundViewportPoint(
      1,
      viewportEl.clientWidth / 2,
      viewportEl.clientHeight / 2,
      'free'
    );
  });

  fitWidthBtn.addEventListener('click', () => {
    applyFitPreservingReadingSpot('fit-width');
  });

  fitPageBtn.addEventListener('click', () => {
    applyFitPreservingReadingSpot('fit-page');
  });

  // Pinch-to-zoom / Cmd+Ctrl+Wheel zoom (leaving unmodified wheel for smooth native multi-page scrolling!)
  viewportEl.addEventListener(
    'wheel',
    (e) => {
      if (!isReady) return;
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const rect = viewportEl.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;

      let rawDelta = e.deltaY;
      if (e.deltaMode === 1) rawDelta *= 18;
      else if (e.deltaMode === 2) rawDelta *= 360;

      const factor = e.ctrlKey
        ? Math.exp(-rawDelta * 0.011)
        : Math.exp(-Math.max(-70, Math.min(70, rawDelta)) * 0.005);

      zoomAroundViewportPoint(scale * factor, cx, cy, 'free');
    },
    { passive: false }
  );

  // Mozilla PDF.js anti-flicker `.selecting` class while dragging text selection
  const clearSelectingState = () => {
    stackEl
      .querySelectorAll<HTMLElement>('.textLayer.selecting')
      .forEach((el) => el.classList.remove('selecting'));
  };
  window.addEventListener('mouseup', clearSelectingState);

  // Optional Hand-Pan (Space + Left-Drag or Middle-Mouse Drag) + 2-Finger Touch Pinch
  // Normal Left-Mouse Drag is left 100% free for native text selection & copying!
  const activePanPointers = new Map<number, { x: number; y: number }>();

  viewportEl.addEventListener('pointerdown', (e) => {
    if (!isReady) return;
    if (e.pointerType === 'mouse') {
      const isHandPan = e.button === 1 || (e.button === 0 && spaceKeyHeld);
      if (!isHandPan) return;
    } else if (e.pointerType === 'touch') {
      // Single-finger touch scrolls natively; only capture when 2nd touch finger arrives for pinch
      activePanPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (activePanPointers.size < 2) return;
    }

    e.preventDefault();
    try {
      viewportEl.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if capture unsupported
    }
    activePanPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    viewportEl.classList.add('is-dragging');
  });

  viewportEl.addEventListener('pointermove', (e) => {
    const prev = activePanPointers.get(e.pointerId);
    if (!prev) return;

    if (e.pointerType === 'mouse' && activePanPointers.size === 1) {
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      activePanPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      viewportEl.scrollLeft -= dx;
      viewportEl.scrollTop -= dy;
    } else if (activePanPointers.size === 2) {
      const entries = Array.from(activePanPointers.entries());
      const otherEntry = entries.find(([id]) => id !== e.pointerId);
      if (!otherEntry) return;
      const other = otherEntry[1];

      const oldMidX = (prev.x + other.x) / 2;
      const oldMidY = (prev.y + other.y) / 2;
      const oldDist = Math.hypot(prev.x - other.x, prev.y - other.y);

      const newPoint = { x: e.clientX, y: e.clientY };
      activePanPointers.set(e.pointerId, newPoint);

      const newMidX = (newPoint.x + other.x) / 2;
      const newMidY = (newPoint.y + other.y) / 2;
      const newDist = Math.hypot(newPoint.x - other.x, newPoint.y - other.y);

      viewportEl.scrollLeft -= newMidX - oldMidX;
      viewportEl.scrollTop -= newMidY - oldMidY;

      if (oldDist > 8 && newDist > 8) {
        const rect = viewportEl.getBoundingClientRect();
        zoomAroundViewportPoint(
          scale * (newDist / oldDist),
          newMidX - rect.left,
          newMidY - rect.top,
          'free'
        );
      }
    }
  });

  const endPanPointer = (e: PointerEvent) => {
    if (activePanPointers.has(e.pointerId)) {
      activePanPointers.delete(e.pointerId);
      try {
        viewportEl.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
    }
    if (activePanPointers.size === 0) {
      viewportEl.classList.remove('is-dragging');
    }
  };

  viewportEl.addEventListener('pointerup', endPanPointer);
  viewportEl.addEventListener('pointercancel', endPanPointer);

  // Hover-scoped keyboard shortcuts (+, -, 0, and Spacebar temporary hand-pan)
  stageWrapEl.addEventListener('pointerenter', () => {
    pointerInsideStage = true;
  });
  stageWrapEl.addEventListener('pointerleave', () => {
    pointerInsideStage = false;
  });

  const onWindowKeyDown = (e: KeyboardEvent) => {
    if (!stageWrapEl.isConnected || !isReady) return;
    if (!pointerInsideStage && !container.contains(document.activeElement)) return;
    const tag = (document.activeElement as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

    if (e.code === 'Space' && !e.metaKey && !e.ctrlKey && pointerInsideStage) {
      e.preventDefault();
      spaceKeyHeld = true;
      viewportEl.classList.add('is-space-pan');
      return;
    }

    if ((e.key === '+' || e.key === '=') && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      zoomAroundViewportPoint(
        scale * 1.25,
        viewportEl.clientWidth / 2,
        viewportEl.clientHeight / 2,
        'free'
      );
    } else if (e.key === '-' && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      zoomAroundViewportPoint(
        scale / 1.25,
        viewportEl.clientWidth / 2,
        viewportEl.clientHeight / 2,
        'free'
      );
    } else if (e.key === '0' && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      applyFitPreservingReadingSpot(state.pdfFitMode);
    }
  };

  const onWindowKeyUp = (e: KeyboardEvent) => {
    if (e.code === 'Space' && spaceKeyHeld) {
      spaceKeyHeld = false;
      viewportEl.classList.remove('is-space-pan');
    }
  };

  window.addEventListener('keydown', onWindowKeyDown);
  window.addEventListener('keyup', onWindowKeyUp);

  // Live pane resize observer: auto-adapts page sizes when in Fit width / Fit page mode
  let resizeObserver: ResizeObserver | null = null;
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      requestAnimationFrame(() => {
        if (!viewportEl.isConnected) {
          resizeObserver?.disconnect();
          return;
        }
        syncWideToggleUi();
        const vw = Math.max(200, viewportEl.clientWidth);
        const vh = Math.max(200, viewportEl.clientHeight);
        if (Math.abs(vw - lastVw) < 1 && Math.abs(vh - lastVh) < 1) return;
        lastVw = vw;
        lastVh = vh;

        if (!isReady) return;

        if (activeFit === 'fit-width' || activeFit === 'fit-page') {
          applyFitPreservingReadingSpot(activeFit);
        } else {
          refreshVisibleBitmaps(false);
        }
      });
    });
    resizeObserver.observe(viewportEl);
  }

  // Build continuous multi-page stack with selectable TextLayer and jump directly to opts.pdfPage
  getPdfDocumentGeometry(activePdfPath)
    .then((geom) => {
      if (sessionToken !== activeSessionToken) return;
      totalPages = geom.pageCount;
      const startPage = Math.max(1, Math.min(totalPages, opts.pdfPage));
      refPageSize = geom.pages[startPage - 1] ?? geom.pages[0] ?? refPageSize;

      const frag = document.createDocumentFragment();
      for (let i = 0; i < geom.pages.length; i++) {
        const pageNum = i + 1;
        const sz = geom.pages[i];

        const cardEl = document.createElement('div');
        cardEl.className = 'pdf-page-card';
        cardEl.dataset.pdfPage = String(pageNum);

        const badgeEl = document.createElement('span');
        badgeEl.className = 'pdf-card-placeholder tabular';
        badgeEl.textContent = `p. ${pageNum}`;

        const imgEl = document.createElement('img');
        imgEl.className = 'pdf-page-img';
        imgEl.alt = `${q.label} page ${pageNum}`;
        imgEl.draggable = false;
        imgEl.decoding = 'async';
        imgEl.hidden = true;

        const textLayerEl = document.createElement('div');
        textLayerEl.className = 'textLayer';
        textLayerEl.addEventListener('mousedown', () => {
          textLayerEl.classList.add('selecting');
        });

        cardEl.appendChild(badgeEl);
        cardEl.appendChild(imgEl);
        cardEl.appendChild(textLayerEl);
        frag.appendChild(cardEl);

        pageRecords.push({
          pageNum,
          ptWidth: sz.width,
          ptHeight: sz.height,
          cardEl,
          imgEl,
          textLayerEl,
          renderedWidth: 0,
          inflightWidth: 0,
          textLayerMounted: false,
          textLayerInflight: false,
          textLayerHandle: null,
        });
      }

      stackEl.innerHTML = '';
      stackEl.appendChild(frag);
      stackEl.hidden = false;
      statusEl.hidden = true;
      isReady = true;

      activeFit = state.pdfFitMode;
      applyScaleToAllCards(computeFitScale(activeFit));
      scrollToPageTop(startPage);

      for (const p of [startPage, startPage + 1, startPage - 1]) {
        const rec = pageRecords[p - 1];
        if (rec) {
          nearPages.add(rec.pageNum);
          renderSingleCardIfNeeded(rec);
        }
      }

      if (typeof IntersectionObserver !== 'undefined') {
        intersectionObserver = new IntersectionObserver(
          (entries) => {
            if (sessionToken !== activeSessionToken) return;
            for (const entry of entries) {
              const pNum = Number((entry.target as HTMLElement).dataset.pdfPage);
              if (!pNum) continue;
              if (entry.isIntersecting) {
                nearPages.add(pNum);
                const rec = pageRecords[pNum - 1];
                if (rec) renderSingleCardIfNeeded(rec);
              } else {
                nearPages.delete(pNum);
                // Drop the decoded bitmap of pages far off screen; the render cache brings it back quickly.
                const rec = pageRecords[pNum - 1];
                if (rec && rec.renderedWidth > 0) {
                  rec.imgEl.removeAttribute('src');
                  rec.imgEl.hidden = true;
                  rec.renderedWidth = 0;
                }
              }
            }
          },
          {
            root: viewportEl,
            rootMargin: '800px 0px',
          }
        );
        for (const rec of pageRecords) {
          intersectionObserver.observe(rec.cardEl);
        }
      }
    })
    .catch((err) => {
      if (sessionToken !== activeSessionToken) return;
      statusEl.hidden = false;
      stackEl.hidden = true;
      statusEl.textContent = `Could not load PDF document (${(err as Error).message}).`;
    });

  activeCleanup = () => {
    resizeObserver?.disconnect();
    resizeObserver = null;
    intersectionObserver?.disconnect();
    intersectionObserver = null;
    window.removeEventListener('keydown', onWindowKeyDown);
    window.removeEventListener('keyup', onWindowKeyUp);
    window.removeEventListener('mouseup', clearSelectingState);
    for (const rec of pageRecords) {
      rec.textLayerHandle?.cancel();
    }
    if (rasterTimer !== null) {
      window.clearTimeout(rasterTimer);
      rasterTimer = null;
    }
    if (scrollRafId !== null) {
      cancelAnimationFrame(scrollRafId);
      scrollRafId = null;
    }
  };
}
