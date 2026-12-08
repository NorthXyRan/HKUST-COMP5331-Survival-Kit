import type { DocVariant, QuestionItem } from '../types/course';
import { escapeHtml, formatCategoryLabel, repo } from '../data/repository';
import {
  renderPdfPageToDataUrl,
  resolveAssetUrl,
  warmAdjacentPages,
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

const MIN_SCALE = 0.25;
const MAX_SCALE = 4.5;
const STAGE_PAD = 24;

let activeRenderToken = 0;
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

      <div class="pdf-stage-wrap" id="active-pdf-stage-wrap">
        <div class="pdf-viewport" id="active-pdf-viewport" title="Drag to pan · Scroll or pinch to zoom · Double-click to zoom">
          <div class="pdf-status" id="active-pdf-status">Rendering high-resolution page...</div>
          <div class="pdf-sheet" id="active-pdf-sheet" hidden>
            <img class="pdf-page-img" id="active-pdf-img" alt="${escapeHtml(q.label)} PDF page" draggable="false" />
          </div>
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
          <button class="pdf-hud-mode" type="button" id="pdf-fit-page" title="Auto-fit entire page in view">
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
  const sheetEl = container.querySelector<HTMLElement>('#active-pdf-sheet')!;
  const imgEl = container.querySelector<HTMLImageElement>('#active-pdf-img')!;
  const zoomOutBtn = container.querySelector<HTMLButtonElement>('#pdf-zoom-out')!;
  const zoomInBtn = container.querySelector<HTMLButtonElement>('#pdf-zoom-in')!;
  const zoomReadoutBtn = container.querySelector<HTMLButtonElement>('#pdf-zoom-reset')!;
  const fitWidthBtn = container.querySelector<HTMLButtonElement>('#pdf-fit-width')!;
  const fitPageBtn = container.querySelector<HTMLButtonElement>('#pdf-fit-page')!;

  let livePage = opts.pdfPage;
  let totalPagesKnown = 999;
  let lastRenderedTargetWidth = 0;
  let rasterTimer: number | null = null;
  let animClearTimer: number | null = null;

  // Intrinsic PDF page geometry (in 72-DPI PDF points) & live 2D camera state
  let pagePtW = 595.28;
  let pagePtH = 841.89;
  let hasInitialGeometry = false;
  let activeFit: PdfFitMode | 'free' = state.pdfFitMode;
  let scale = 1;
  let tx = 0;
  let ty = 0;
  let lastVw = Math.max(200, viewportEl.clientWidth);
  let lastVh = Math.max(200, viewportEl.clientHeight);
  let pointerInsideStage = false;

  const computeDesiredBitmapWidth = (): number => {
    const dpr = Math.min(2.5, window.devicePixelRatio || 1.6);
    const displayCssWidth = pagePtW * scale;
    return Math.min(3840, Math.max(960, Math.round(displayCssWidth * dpr)));
  };

  const clampPan = (rawTx: number, rawTy: number, s: number): [number, number] => {
    const vw = Math.max(160, viewportEl.clientWidth);
    const vh = Math.max(160, viewportEl.clientHeight);
    const sw = pagePtW * s;
    const sh = pagePtH * s;
    const keepX = Math.min(96, Math.max(48, sw * 0.32));
    const keepY = Math.min(96, Math.max(48, sh * 0.25));
    const minTx = keepX - sw;
    const maxTx = vw - keepX;
    const minTy = keepY - sh;
    const maxTy = vh - keepY;
    return [
      Math.max(minTx, Math.min(maxTx, rawTx)),
      Math.max(minTy, Math.min(maxTy, rawTy)),
    ];
  };

  const syncHudUi = () => {
    zoomReadoutBtn.textContent = `${Math.round(scale * 100)}%`;
    zoomOutBtn.disabled = scale <= MIN_SCALE + 0.005;
    zoomInBtn.disabled = scale >= MAX_SCALE - 0.005;
    fitWidthBtn.classList.toggle('is-active', activeFit === 'fit-width');
    fitPageBtn.classList.toggle('is-active', activeFit === 'fit-page');
    fitWidthBtn.setAttribute('aria-pressed', String(activeFit === 'fit-width'));
    fitPageBtn.setAttribute('aria-pressed', String(activeFit === 'fit-page'));
  };

  const applyTransformDom = (animate = false) => {
    if (animClearTimer !== null) {
      window.clearTimeout(animClearTimer);
      animClearTimer = null;
    }
    if (animate) {
      sheetEl.classList.add('is-animating');
      animClearTimer = window.setTimeout(() => {
        sheetEl.classList.remove('is-animating');
        animClearTimer = null;
      }, 220);
    } else {
      sheetEl.classList.remove('is-animating');
    }
    sheetEl.style.width = `${pagePtW}px`;
    sheetEl.style.height = `${pagePtH}px`;
    sheetEl.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${scale.toFixed(5)})`;
    syncHudUi();
  };

  const scheduleHighResRaster = () => {
    if (!hasInitialGeometry) return;
    const desired = computeDesiredBitmapWidth();
    if (Math.abs(desired - lastRenderedTargetWidth) <= 140) return;
    if (rasterTimer !== null) window.clearTimeout(rasterTimer);
    rasterTimer = window.setTimeout(() => {
      rasterTimer = null;
      paintPage(false, false);
    }, 170);
  };

  const computeFitScale = (mode: PdfFitMode, vw: number, vh: number): number => {
    const availW = Math.max(120, vw - STAGE_PAD);
    const availH = Math.max(120, vh - STAGE_PAD);
    if (mode === 'fit-width') {
      return clampScale(availW / pagePtW);
    }
    return clampScale(Math.min(availW / pagePtW, availH / pagePtH));
  };

  const applyFit = (mode: PdfFitMode, animate = false) => {
    state.pdfFitMode = mode;
    activeFit = mode;
    const vw = Math.max(200, viewportEl.clientWidth);
    const vh = Math.max(200, viewportEl.clientHeight);
    scale = computeFitScale(mode, vw, vh);
    const sw = pagePtW * scale;
    const sh = pagePtH * scale;
    tx = (vw - sw) / 2;
    if (mode === 'fit-page') {
      ty = (vh - sh) / 2;
    } else {
      ty = sh <= vh - STAGE_PAD ? (vh - sh) / 2 : 12;
    }
    applyTransformDom(animate);
    scheduleHighResRaster();
  };

  const zoomAtPoint = (targetScale: number, cx: number, cy: number, animate = false) => {
    const nextScale = clampScale(targetScale);
    if (Math.abs(nextScale - scale) < 0.001 && activeFit === 'free') return;
    const px = (cx - tx) / scale;
    const py = (cy - ty) / scale;
    activeFit = 'free';
    scale = nextScale;
    [tx, ty] = clampPan(cx - px * scale, cy - py * scale, scale);
    applyTransformDom(animate);
    scheduleHighResRaster();
  };

  const paintPage = async (dimWhileUpdating: boolean, resetCameraToFit: boolean) => {
    const pageInd = container.querySelector<HTMLElement>('#pdf-page-indicator');
    const prevBtn = container.querySelector<HTMLButtonElement>('#pdf-prev-page');
    const nextBtn = container.querySelector<HTMLButtonElement>('#pdf-next-page');
    const openLink = container.querySelector<HTMLAnchorElement>('#pdf-raw-open');

    const token = ++activeRenderToken;
    const vw = Math.max(320, viewportEl.clientWidth);
    const dpr = Math.min(2.5, window.devicePixelRatio || 1.6);
    const targetWidth = hasInitialGeometry && !resetCameraToFit
      ? computeDesiredBitmapWidth()
      : Math.min(3840, Math.max(1120, Math.round((vw - STAGE_PAD) * dpr)));
    lastRenderedTargetWidth = targetWidth;

    if (dimWhileUpdating) {
      imgEl.classList.add('is-updating');
    }
    try {
      const res = await renderPdfPageToDataUrl(activePdfPath, livePage, targetWidth);
      if (token !== activeRenderToken) return;
      totalPagesKnown = res.pageCount;
      livePage = Math.max(1, Math.min(res.pageCount, livePage));

      const geometryChanged =
        !hasInitialGeometry ||
        Math.abs(res.width - pagePtW) > 0.5 ||
        Math.abs(res.height - pagePtH) > 0.5;
      pagePtW = res.width;
      pagePtH = res.height;
      hasInitialGeometry = true;

      imgEl.src = res.dataUrl;
      sheetEl.hidden = false;
      statusEl.hidden = true;

      if (resetCameraToFit || geometryChanged) {
        const modeToApply: PdfFitMode =
          activeFit === 'free' ? state.pdfFitMode : activeFit;
        applyFit(modeToApply, false);
      } else {
        applyTransformDom(false);
      }

      requestAnimationFrame(() => imgEl.classList.remove('is-updating'));
      if (pageInd) pageInd.textContent = `${livePage} / ${res.pageCount}`;
      if (prevBtn) prevBtn.disabled = livePage <= 1;
      if (nextBtn) nextBtn.disabled = livePage >= res.pageCount;
      if (openLink) openLink.href = `${resolveAssetUrl(activePdfPath)}#page=${livePage}`;
      warmAdjacentPages(activePdfPath, livePage, targetWidth);
    } catch (err) {
      if (token !== activeRenderToken) return;
      statusEl.hidden = false;
      sheetEl.hidden = true;
      statusEl.textContent = `Could not render PDF page (${(err as Error).message}).`;
    }
  };

  // Page stepper controls
  container.querySelector('#pdf-prev-page')?.addEventListener('click', () => {
    if (livePage > 1) {
      livePage -= 1;
      opts.onChangePage(livePage);
      activeFit = state.pdfFitMode;
      paintPage(true, true);
    }
  });

  container.querySelector('#pdf-next-page')?.addEventListener('click', () => {
    if (livePage < totalPagesKnown) {
      livePage += 1;
      opts.onChangePage(livePage);
      activeFit = state.pdfFitMode;
      paintPage(true, true);
    }
  });

  // Floating HUD buttons
  zoomInBtn.addEventListener('click', () => {
    zoomAtPoint(scale * 1.25, viewportEl.clientWidth / 2, viewportEl.clientHeight / 2, true);
  });

  zoomOutBtn.addEventListener('click', () => {
    zoomAtPoint(scale / 1.25, viewportEl.clientWidth / 2, viewportEl.clientHeight / 2, true);
  });

  zoomReadoutBtn.addEventListener('click', () => {
    const vw = Math.max(200, viewportEl.clientWidth);
    const vh = Math.max(200, viewportEl.clientHeight);
    activeFit = 'free';
    scale = 1;
    const sw = pagePtW;
    const sh = pagePtH;
    tx = (vw - sw) / 2;
    ty = sh <= vh - STAGE_PAD ? (vh - sh) / 2 : 12;
    applyTransformDom(true);
    scheduleHighResRaster();
  });

  fitWidthBtn.addEventListener('click', () => {
    applyFit('fit-width', true);
  });

  fitPageBtn.addEventListener('click', () => {
    applyFit('fit-page', true);
  });

  // Cursor-centered Wheel & Trackpad Pinch Zoom
  viewportEl.addEventListener(
    'wheel',
    (e) => {
      if (!hasInitialGeometry) return;
      e.preventDefault();
      const rect = viewportEl.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;

      let rawDelta = e.deltaY;
      if (e.deltaMode === 1) rawDelta *= 18;
      else if (e.deltaMode === 2) rawDelta *= 360;

      const factor = e.ctrlKey
        ? Math.exp(-rawDelta * 0.011)
        : Math.exp(-Math.max(-65, Math.min(65, rawDelta)) * 0.0045);

      zoomAtPoint(scale * factor, cx, cy, false);
    },
    { passive: false }
  );

  // Double-click smart zoom at cursor / restore fit
  viewportEl.addEventListener('dblclick', (e) => {
    if (!hasInitialGeometry) return;
    const rect = viewportEl.getBoundingClientRect();
    const cx = e.clientX - rect.left;
    const cy = e.clientY - rect.top;
    const fitW = computeFitScale('fit-width', viewportEl.clientWidth, viewportEl.clientHeight);
    if (activeFit !== 'free' || scale < fitW * 1.32) {
      zoomAtPoint(Math.max(scale * 1.85, fitW * 1.85), cx, cy, true);
    } else {
      applyFit(state.pdfFitMode, true);
    }
  });

  // 360-degree Drag Pan + 2-Finger Touch Pinch
  const activePointers = new Map<number, { x: number; y: number }>();

  viewportEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (!hasInitialGeometry) return;
    e.preventDefault();
    viewportEl.setPointerCapture(e.pointerId);
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    viewportEl.classList.add('is-dragging');
    sheetEl.classList.remove('is-animating');
  });

  viewportEl.addEventListener('pointermove', (e) => {
    const prev = activePointers.get(e.pointerId);
    if (!prev) return;

    if (activePointers.size === 1) {
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      [tx, ty] = clampPan(tx + dx, ty + dy, scale);
      applyTransformDom(false);
    } else if (activePointers.size === 2) {
      const entries = Array.from(activePointers.entries());
      const otherEntry = entries.find(([id]) => id !== e.pointerId);
      if (!otherEntry) return;
      const other = otherEntry[1];

      const oldMidX = (prev.x + other.x) / 2;
      const oldMidY = (prev.y + other.y) / 2;
      const oldDist = Math.hypot(prev.x - other.x, prev.y - other.y);

      const newPoint = { x: e.clientX, y: e.clientY };
      activePointers.set(e.pointerId, newPoint);

      const newMidX = (newPoint.x + other.x) / 2;
      const newMidY = (newPoint.y + other.y) / 2;
      const newDist = Math.hypot(newPoint.x - other.x, newPoint.y - other.y);

      const rect = viewportEl.getBoundingClientRect();
      const cx = newMidX - rect.left;
      const cy = newMidY - rect.top;

      tx += newMidX - oldMidX;
      ty += newMidY - oldMidY;
      if (oldDist > 8 && newDist > 8) {
        zoomAtPoint(scale * (newDist / oldDist), cx, cy, false);
      } else {
        [tx, ty] = clampPan(tx, ty, scale);
        applyTransformDom(false);
      }
    }
  });

  const endPointer = (e: PointerEvent) => {
    if (activePointers.has(e.pointerId)) {
      activePointers.delete(e.pointerId);
      try {
        viewportEl.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore if already released
      }
    }
    if (activePointers.size === 0) {
      viewportEl.classList.remove('is-dragging');
    }
  };

  viewportEl.addEventListener('pointerup', endPointer);
  viewportEl.addEventListener('pointercancel', endPointer);

  // Hover-scoped keyboard zoom shortcuts (+, -, 0)
  stageWrapEl.addEventListener('pointerenter', () => {
    pointerInsideStage = true;
  });
  stageWrapEl.addEventListener('pointerleave', () => {
    pointerInsideStage = false;
  });

  const onWindowKeyDown = (e: KeyboardEvent) => {
    if (!stageWrapEl.isConnected) return;
    if (!pointerInsideStage && !container.contains(document.activeElement)) return;
    const tag = (document.activeElement as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

    if ((e.key === '+' || e.key === '=') && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      zoomAtPoint(scale * 1.25, viewportEl.clientWidth / 2, viewportEl.clientHeight / 2, true);
    } else if (e.key === '-' && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      zoomAtPoint(scale / 1.25, viewportEl.clientWidth / 2, viewportEl.clientHeight / 2, true);
    } else if (e.key === '0' && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      applyFit(state.pdfFitMode, true);
    }
  };
  window.addEventListener('keydown', onWindowKeyDown);

  // Live auto-fit & centered resize observer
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

        const dvW = vw - lastVw;
        lastVw = vw;
        lastVh = vh;

        if (!hasInitialGeometry) return;

        if (activeFit === 'fit-page') {
          applyFit('fit-page', false);
        } else if (activeFit === 'fit-width') {
          const prevScale = scale;
          const nextScale = computeFitScale('fit-width', vw, vh);
          const ratio = prevScale > 0 ? nextScale / prevScale : 1;
          scale = nextScale;
          const sw = pagePtW * scale;
          const sh = pagePtH * scale;
          tx = (vw - sw) / 2;
          ty = sh <= vh - STAGE_PAD ? (vh - sh) / 2 : clampPan(tx, ty * ratio, scale)[1];
          applyTransformDom(false);
          scheduleHighResRaster();
        } else {
          [tx, ty] = clampPan(tx + dvW / 2, ty, scale);
          applyTransformDom(false);
          scheduleHighResRaster();
        }
      });
    });
    resizeObserver.observe(viewportEl);
  }

  activeCleanup = () => {
    resizeObserver?.disconnect();
    resizeObserver = null;
    window.removeEventListener('keydown', onWindowKeyDown);
    if (rasterTimer !== null) {
      window.clearTimeout(rasterTimer);
      rasterTimer = null;
    }
    if (animClearTimer !== null) {
      window.clearTimeout(animClearTimer);
      animClearTimer = null;
    }
  };

  paintPage(true, true);
}
