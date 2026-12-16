import type { SlideDeck } from '../types/course';
import { escapeHtml, FINAL_COUNT, formatCategoryLabel, repo } from '../data/repository';
import { state } from '../state/store';
import {
  navigateToExplorer,
  navigateToSlide,
  updateHash,
} from '../state/router';
import {
  renderPdfPageToDataUrl,
  resolveAssetUrl,
  warmAdjacentPages,
} from '../services/pdfRenderer';
import { icons } from '../components/icons';
import { enhanceSlidingPills } from '../components/slidingPill';

let slideRenderToken = 0;

export function renderSlidesView(container: HTMLElement): void {
  const deck = repo.deckById.get(state.slideDeckId) ?? repo.db.decks[0];
  state.slideDeckId = deck.id;
  state.slidePage = Math.max(1, Math.min(deck.pageCount, state.slidePage));
  const totalSteps = repo.getSlideTotalSteps(deck, state.slidePage);
  state.slideStep = Math.max(1, Math.min(totalSteps, state.slideStep));

  container.className = 'workspace slides-layout';
  container.innerHTML = `
    <aside class="slides-rail">
      <div class="slides-rail-top">
        <select class="select-control" id="slides-deck-select" aria-label="Select lecture slide deck">
          ${repo.db.decks
            .map(
              (d) =>
                `<option value="${d.id}" ${d.id === deck.id ? 'selected' : ''}>${escapeHtml(d.id + ' · ' + d.stem)} (${d.pageCount}p)</option>`
            )
            .join('')}
        </select>
      </div>
      <div class="slides-outline-list" id="slides-outline-list">
        <div class="slide-outline-thumb" id="slide-outline-thumb" aria-hidden="true"></div>
        ${deck.slides
          .map((s) => {
            const sc = (s.stepPages?.length ?? 0) + 1;
            return `
            <button
              class="slide-outline-btn"
              type="button"
              aria-current="${s.page === state.slidePage}"
              data-slide-jump="${s.page}"
            >
              <span class="slide-num tabular">${String(s.page).padStart(2, '0')}</span>
              <span class="slide-title-text">${escapeHtml(s.title)}${sc > 1 ? ` · ${sc} steps` : ''}</span>
            </button>
          `;
          })
          .join('')}
      </div>
    </aside>

    <section class="slides-stage-pane">
      <div class="toolbar">
        <div class="toolbar-group">
          <div class="stepper-group" aria-label="Slide page navigation">
            <button class="btn-icon" type="button" id="slide-prev-btn" aria-label="Previous slide" ${state.slidePage <= 1 ? 'disabled' : ''}>${icons.chevLeft}</button>
            <span class="stepper-readout tabular" id="slide-counter-text">
              Slide ${state.slidePage} / ${deck.pageCount}
            </span>
            <button class="btn-icon" type="button" id="slide-next-btn" aria-label="Next slide" ${state.slidePage >= deck.pageCount ? 'disabled' : ''}>${icons.chevRight}</button>
          </div>

          <div class="stepper-group" aria-label="Intra-slide animation steps">
            <button class="btn-icon" type="button" id="anim-prev-btn" aria-label="Previous animation step" ${totalSteps <= 1 || state.slideStep <= 1 ? 'disabled' : ''}>${icons.stepUp}</button>
            <span class="stepper-readout tabular" id="anim-step-text">
              ${totalSteps > 1 ? `Anim ${state.slideStep} / ${totalSteps}` : 'Static slide'}
            </span>
            <button class="btn-icon" type="button" id="anim-next-btn" aria-label="Next animation step" ${totalSteps <= 1 ? 'disabled' : ''}>${icons.stepDown}</button>
          </div>
        </div>

        <div class="toolbar-group">
          <div class="segmented" role="group" aria-label="Slide animation start mode" data-pill-group="slides-anim-mode">
            <button class="segmented-option" type="button" aria-pressed="${!state.slideStepMode}" data-slide-mode="full">Full slide</button>
            <button class="segmented-option" type="button" aria-pressed="${state.slideStepMode}" data-slide-mode="step">Present<span class="kbd-hint"> (↑/↓)</span></button>
          </div>
          <a class="btn-control" id="slide-open-pdf-link" href="${resolveAssetUrl(deck.pdfPath)}#page=${state.slidePage}" target="_blank" rel="noopener">
            <span>PDF</span>${icons.external}
          </a>
          <a class="btn-control" href="${resolveAssetUrl(deck.sourcePath)}" download>
            ${icons.download}<span>PPT</span>
          </a>
        </div>
      </div>

      <div class="slides-stage-canvas" id="slides-stage-canvas">
        <div class="pdf-status" id="slide-loading-status">Loading slide...</div>
        <img class="slide-frame-img" id="slide-frame-img" alt="${escapeHtml(deck.title)} slide ${state.slidePage}" hidden />
      </div>
    </section>

    <aside class="slides-context-pane" id="slides-context-pane">
      ${buildSlideContextHtml(deck, state.slidePage)}
    </aside>
  `;

  container.querySelector<HTMLSelectElement>('#slides-deck-select')?.addEventListener('change', (e) => {
    navigateToSlide((e.target as HTMLSelectElement).value, 1);
  });

  container.querySelectorAll<HTMLButtonElement>('[data-slide-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextStepMode = btn.dataset.slideMode === 'step';
      if (state.slideStepMode === nextStepMode) return;
      state.slideStepMode = nextStepMode;
      const total = repo.getSlideTotalSteps(deck, state.slidePage);
      state.slideStep = state.slideStepMode ? 1 : total;
      container.querySelectorAll<HTMLButtonElement>('[data-slide-mode]').forEach((b) => {
        const active = (b.dataset.slideMode === 'step') === state.slideStepMode;
        b.setAttribute('aria-pressed', String(active));
      });
      enhanceSlidingPills(container);
      updateSlideToolbarControls(container, deck);
      paintActiveSlide(container, deck);
    });
  });

  container.querySelectorAll<HTMLButtonElement>('[data-slide-jump]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setSlidePageFast(container, deck, parseInt(btn.dataset.slideJump!, 10));
    });
  });

  container.querySelector('#slide-prev-btn')?.addEventListener('click', () => {
    if (state.slidePage > 1) setSlidePageFast(container, deck, state.slidePage - 1);
  });

  container.querySelector('#slide-next-btn')?.addEventListener('click', () => {
    if (state.slidePage < deck.pageCount) setSlidePageFast(container, deck, state.slidePage + 1);
  });

  container.querySelector('#anim-prev-btn')?.addEventListener('click', () => {
    stepSlideAnimation(container, deck, -1);
  });

  container.querySelector('#anim-next-btn')?.addEventListener('click', () => {
    stepSlideAnimation(container, deck, 1);
  });

  bindStageTouchGestures(container);
  enhanceSlidingPills(container, true);
  scrollActiveSlideIntoView(container, true);
  bindSlideContextEvents(container);
  paintActiveSlide(container, deck);
}

/** Previous/next slide, crossing into the neighbouring deck at either end. */
function goToAdjacentSlide(workspace: HTMLElement, deck: SlideDeck, delta: 1 | -1): void {
  const deckIdx = repo.db.decks.findIndex((d) => d.id === deck.id);
  if (delta === 1) {
    if (state.slidePage < deck.pageCount) {
      setSlidePageFast(workspace, deck, state.slidePage + 1);
    } else if (deckIdx < repo.db.decks.length - 1) {
      navigateToSlide(repo.db.decks[deckIdx + 1].id, 1);
    }
  } else if (state.slidePage > 1) {
    setSlidePageFast(workspace, deck, state.slidePage - 1);
  } else if (deckIdx > 0) {
    const prevDeck = repo.db.decks[deckIdx - 1];
    navigateToSlide(prevDeck.id, prevDeck.pageCount);
  }
}

/**
 * Touch: swipe left/right changes slide; tap the right side to advance one animation
 * step (or to the next slide once all steps are shown), tap the left side to go back.
 */
function bindStageTouchGestures(container: HTMLElement): void {
  const stage = container.querySelector<HTMLElement>('#slides-stage-canvas');
  if (!stage) return;
  let start: { x: number; y: number; t: number; id: number } | null = null;

  stage.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch' || !e.isPrimary) return;
    start = { x: e.clientX, y: e.clientY, t: e.timeStamp, id: e.pointerId };
  });
  stage.addEventListener('pointercancel', () => {
    start = null;
  });
  stage.addEventListener('pointerup', (e) => {
    if (!start || e.pointerId !== start.id) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    const dt = e.timeStamp - start.t;
    start = null;

    const deck = repo.deckById.get(state.slideDeckId);
    if (!deck) return;

    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      goToAdjacentSlide(container, deck, dx < 0 ? 1 : -1);
      return;
    }
    if (Math.abs(dx) > 10 || Math.abs(dy) > 10 || dt > 500) return;

    const rect = stage.getBoundingClientRect();
    const forward = e.clientX - rect.left > rect.width * 0.4;
    const totalSteps = repo.getSlideTotalSteps(deck, state.slidePage);
    if (forward) {
      if (state.slideStep < totalSteps) stepSlideAnimation(container, deck, 1);
      else goToAdjacentSlide(container, deck, 1);
    } else if (state.slideStep > 1 && totalSteps > 1) {
      stepSlideAnimation(container, deck, -1);
    } else {
      goToAdjacentSlide(container, deck, -1);
    }
  });
}

export function handleSlidesKeydown(e: KeyboardEvent): void {
  const deck = repo.deckById.get(state.slideDeckId);
  const workspace = document.querySelector<HTMLElement>('#workspace-container');
  if (!deck || !workspace) return;

  if (e.key === 'ArrowRight') {
    e.preventDefault();
    goToAdjacentSlide(workspace, deck, 1);
  } else if (e.key === 'ArrowLeft') {
    e.preventDefault();
    goToAdjacentSlide(workspace, deck, -1);
  } else if (e.key === 'ArrowDown') {
    e.preventDefault();
    stepSlideAnimation(workspace, deck, 1);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    stepSlideAnimation(workspace, deck, -1);
  }
}

function updateSlideToolbarControls(container: HTMLElement, deck: SlideDeck): void {
  const totalSteps = repo.getSlideTotalSteps(deck, state.slidePage);
  const counter = container.querySelector('#slide-counter-text');
  if (counter) counter.textContent = `Slide ${state.slidePage} / ${deck.pageCount}`;

  const prevBtn = container.querySelector<HTMLButtonElement>('#slide-prev-btn');
  const nextBtn = container.querySelector<HTMLButtonElement>('#slide-next-btn');
  if (prevBtn) prevBtn.disabled = state.slidePage <= 1;
  if (nextBtn) nextBtn.disabled = state.slidePage >= deck.pageCount;

  const animPrev = container.querySelector<HTMLButtonElement>('#anim-prev-btn');
  const animNext = container.querySelector<HTMLButtonElement>('#anim-next-btn');
  const animText = container.querySelector('#anim-step-text');
  if (animText) {
    animText.textContent = totalSteps > 1 ? `Anim ${state.slideStep} / ${totalSteps}` : 'Static slide';
  }
  if (animPrev) animPrev.disabled = totalSteps <= 1 || state.slideStep <= 1;
  if (animNext) animNext.disabled = totalSteps <= 1;

  const pdfLink = container.querySelector<HTMLAnchorElement>('#slide-open-pdf-link');
  if (pdfLink) {
    pdfLink.href = `${resolveAssetUrl(deck.pdfPath)}#page=${state.slidePage}`;
  }
}

function setSlidePageFast(container: HTMLElement, deck: SlideDeck, nextPage: number): void {
  const clamped = Math.max(1, Math.min(deck.pageCount, nextPage));
  const totalSteps = repo.getSlideTotalSteps(deck, clamped);
  state.slidePage = clamped;
  state.slideStep = state.slideStepMode ? 1 : totalSteps;
  updateHash(`slides/${deck.id}/${state.slidePage}`);

  updateSlideToolbarControls(container, deck);

  container.querySelectorAll<HTMLButtonElement>('[data-slide-jump]').forEach((btn) => {
    const isCurrent = parseInt(btn.dataset.slideJump!, 10) === state.slidePage;
    btn.setAttribute('aria-current', String(isCurrent));
  });

  scrollActiveSlideIntoView(container, false);

  const contextPane = container.querySelector<HTMLElement>('#slides-context-pane');
  if (contextPane) {
    contextPane.innerHTML = buildSlideContextHtml(deck, state.slidePage);
    bindSlideContextEvents(container);
  }

  paintActiveSlide(container, deck);
}

function stepSlideAnimation(container: HTMLElement, deck: SlideDeck, delta: 1 | -1): void {
  const totalSteps = repo.getSlideTotalSteps(deck, state.slidePage);
  if (totalSteps <= 1) return;

  if (delta === 1) {
    state.slideStep = state.slideStep < totalSteps ? state.slideStep + 1 : 1;
  } else {
    if (state.slideStep > 1) state.slideStep -= 1;
    else return;
  }

  updateSlideToolbarControls(container, deck);
  paintActiveSlide(container, deck);
}

function scrollActiveSlideIntoView(container: HTMLElement, snapThumb = false): void {
  const activeBtn = container.querySelector<HTMLElement>('[data-slide-jump][aria-current="true"]');
  const thumb = container.querySelector<HTMLElement>('#slide-outline-thumb');
  if (activeBtn && thumb) {
    if (snapThumb) {
      thumb.style.transition = 'none';
      thumb.style.height = `${activeBtn.offsetHeight}px`;
      thumb.style.transform = `translate3d(0, ${activeBtn.offsetTop}px, 0)`;
      void getComputedStyle(thumb).transform;
      thumb.style.transition = '';
    } else {
      thumb.style.height = `${activeBtn.offsetHeight}px`;
      thumb.style.transform = `translate3d(0, ${activeBtn.offsetTop}px, 0)`;
    }
  }
  activeBtn?.scrollIntoView({ block: 'nearest' });
}

function buildSlideContextHtml(deck: SlideDeck, page: number): string {
  const slideMeta = deck.slides[page - 1];
  const totalSteps = repo.getSlideTotalSteps(deck, page);
  const exactTopics = repo.db.topics.filter((t) =>
    t.slideRanges.some(
      (sr) => sr.deckId === deck.id && page >= sr.startPage && page <= sr.endPage
    )
  );
  const deckTopics = repo.db.topics.filter((t) =>
    t.slideRanges.some((sr) => sr.deckId === deck.id)
  );
  const activeTopicIds = new Set((exactTopics.length > 0 ? exactTopics : deckTopics).map((t) => t.id));

  const directQuestions = repo.db.questions.filter((q) =>
    q.slideLinks.some((sl) => sl.deckId === deck.id && page >= sl.startPage && page <= sl.endPage)
  );
  const topicQuestions = repo.db.questions.filter(
    (q) =>
      !directQuestions.some((dq) => dq.id === q.id) &&
      q.topicIds.some((tid) => activeTopicIds.has(tid))
  );

  const combinedQuestions = [...directQuestions, ...topicQuestions]
    .sort((a, b) => b.year - a.year)
    .slice(0, 22);

  return `
    <div class="inspector-body fade-enter">
      <div class="inspector-section">
        <h2 class="section-heading">${escapeHtml(deck.id + ' · ' + deck.title)}</h2>
        <p class="meta-line tabular">
          Slide ${page} of ${deck.pageCount}${totalSteps > 1 ? ` · ${totalSteps} animation steps (↑/↓)` : ''} · ${escapeHtml(slideMeta?.title ?? '')}
        </p>
      </div>

      <div class="inspector-section">
        <h3 class="sub-heading">Knowledge graph topics on this slide</h3>
        <div class="nav-pill-list">
          ${
            (exactTopics.length > 0 ? exactTopics : deckTopics)
              .map(
                (t) =>
                  `<button class="nav-pill" type="button" data-slide-topic="${t.id}">${icons.graph}<span>${escapeHtml(t.title)} (${t.stats.finalYears.length}/${FINAL_COUNT} yrs)</span></button>`
              )
              .join('') || `<p class="meta-line">Overview slide</p>`
          }
        </div>
      </div>

      <div class="inspector-section">
        <h3 class="sub-heading tabular">Linked exam, homework & in-class questions (${combinedQuestions.length})</h3>
        ${
          combinedQuestions.length > 0
            ? `
            <ul class="clean-list">
              ${combinedQuestions
                .map(
                  (q) => `
                  <li class="clean-list-item">
                    <button class="clean-row-btn" type="button" data-slide-question="${q.id}">
                      <div>
                        <span class="clean-row-title">${escapeHtml(q.label)}: ${escapeHtml(q.title)}</span>
                        <span class="clean-row-sub">${escapeHtml(q.summary)}</span>
                      </div>
                      <span class="clean-row-right tabular">${q.marks ? q.marks + 'm' : formatCategoryLabel(q.category)}</span>
                    </button>
                  </li>
                `
                )
                .join('')}
            </ul>
          `
            : `<p class="meta-line">No past exam questions directly mapped to this introductory deck.</p>`
        }
      </div>
    </div>
  `;
}

function bindSlideContextEvents(container: HTMLElement): void {
  const pane = container.querySelector<HTMLElement>('#slides-context-pane');
  if (!pane) return;

  pane.querySelectorAll<HTMLButtonElement>('[data-slide-topic]').forEach((btn) => {
    btn.addEventListener('click', () =>
      navigateToExplorer({ lens: 'topics', entityId: btn.dataset.slideTopic! })
    );
  });

  pane.querySelectorAll<HTMLButtonElement>('[data-slide-question]').forEach((btn) => {
    btn.addEventListener('click', () =>
      navigateToExplorer({ entityId: btn.dataset.slideQuestion! })
    );
  });
}

async function paintActiveSlide(container: HTMLElement, deck: SlideDeck): Promise<void> {
  const stage = container.querySelector<HTMLElement>('#slides-stage-canvas');
  const statusEl = container.querySelector<HTMLElement>('#slide-loading-status');
  const imgEl = container.querySelector<HTMLImageElement>('#slide-frame-img');
  if (!stage || !statusEl || !imgEl) return;

  const token = ++slideRenderToken;
  const dpr = Math.min(2.2, window.devicePixelRatio || 1.5);
  const targetWidth = Math.max(1120, Math.round(stage.clientWidth * dpr));

  const slideMeta = deck.slides[state.slidePage - 1];
  const totalSteps = repo.getSlideTotalSteps(deck, state.slidePage);
  const isIntermediateStep =
    totalSteps > 1 &&
    state.slideStep < totalSteps &&
    Boolean(deck.stepsPdfPath) &&
    Boolean(slideMeta?.stepPages?.[state.slideStep - 1]);

  const pdfToRender = isIntermediateStep ? deck.stepsPdfPath! : deck.pdfPath;
  const pageToRender = isIntermediateStep
    ? slideMeta!.stepPages[state.slideStep - 1]
    : state.slidePage;

  imgEl.classList.add('is-updating');
  try {
    const res = await renderPdfPageToDataUrl(pdfToRender, pageToRender, targetWidth);
    if (token !== slideRenderToken) return;
    imgEl.src = res.dataUrl;
    imgEl.hidden = false;
    requestAnimationFrame(() => imgEl.classList.remove('is-updating'));
    statusEl.hidden = true;

    warmAdjacentPages(deck.pdfPath, state.slidePage, targetWidth);
    if (deck.stepsPdfPath && slideMeta?.stepPages?.length) {
      const nextStepIdx = state.slideStep < totalSteps ? state.slideStep : 0;
      const warmPage = slideMeta.stepPages[nextStepIdx];
      if (warmPage) {
        renderPdfPageToDataUrl(deck.stepsPdfPath, warmPage, targetWidth).catch(() => {});
      }
    }
  } catch (err) {
    if (token !== slideRenderToken) return;
    statusEl.hidden = false;
    imgEl.hidden = true;
    statusEl.textContent = `Could not render slide (${(err as Error).message}).`;
  }
}
