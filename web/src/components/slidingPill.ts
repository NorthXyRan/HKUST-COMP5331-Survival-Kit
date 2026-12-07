interface PillMetrics {
  left: number;
  width: number;
  index: number;
}

const lastMetricsByGroup = new Map<string, PillMetrics>();
const pendingRafByThumb = new WeakMap<HTMLElement, number>();
let globalListenersBound = false;

function findOptions(groupEl: HTMLElement): HTMLElement[] {
  return Array.from(
    groupEl.querySelectorAll<HTMLElement>('.nav-tab, .segmented-option')
  );
}

function findActiveIndex(options: HTMLElement[]): number {
  return options.findIndex(
    (btn) =>
      btn.getAttribute('aria-selected') === 'true' ||
      btn.getAttribute('aria-pressed') === 'true'
  );
}

function ensureThumb(groupEl: HTMLElement): HTMLElement {
  let thumb = groupEl.querySelector<HTMLElement>(':scope > .sliding-pill-thumb');
  if (!thumb) {
    thumb = document.createElement('span');
    thumb.className = 'sliding-pill-thumb';
    thumb.setAttribute('aria-hidden', 'true');
    groupEl.prepend(thumb);
  }
  return thumb;
}

export function syncSinglePillGroup(groupEl: HTMLElement, forceSnap = false): void {
  const key = groupEl.dataset.pillGroup;
  if (!key) return;

  const options = findOptions(groupEl);
  const activeIndex = findActiveIndex(options);
  const thumb = ensureThumb(groupEl);

  if (activeIndex < 0) {
    thumb.style.opacity = '0';
    return;
  }

  const activeBtn = options[activeIndex];
  const targetWidth = activeBtn.offsetWidth;
  const targetLeft = activeBtn.offsetLeft;
  if (targetWidth <= 0) return;

  const next: PillMetrics = {
    left: targetLeft,
    width: targetWidth,
    index: activeIndex,
  };
  const prev = lastMetricsByGroup.get(key);
  thumb.style.opacity = '1';

  const shouldAnimate =
    !forceSnap &&
    prev !== undefined &&
    prev.index !== next.index &&
    (Math.abs(prev.left - next.left) > 0.5 || Math.abs(prev.width - next.width) > 0.5);

  const pending = pendingRafByThumb.get(thumb);
  if (pending !== undefined) {
    cancelAnimationFrame(pending);
    pendingRafByThumb.delete(thumb);
  }

  if (!shouldAnimate) {
    thumb.style.transition = 'none';
    thumb.style.width = `${next.width}px`;
    thumb.style.transform = `translate3d(${next.left}px, 0, 0)`;
    void thumb.getBoundingClientRect();
    thumb.style.transition = '';
  } else {
    const isFreshThumb = !thumb.style.transform;
    if (isFreshThumb) {
      thumb.style.transition = 'none';
      thumb.style.width = `${prev.width}px`;
      thumb.style.transform = `translate3d(${prev.left}px, 0, 0)`;
      void thumb.getBoundingClientRect();
      const rafId = requestAnimationFrame(() => {
        pendingRafByThumb.delete(thumb);
        thumb.style.transition = '';
        thumb.style.width = `${next.width}px`;
        thumb.style.transform = `translate3d(${next.left}px, 0, 0)`;
      });
      pendingRafByThumb.set(thumb, rafId);
    } else {
      thumb.style.transition = '';
      thumb.style.width = `${next.width}px`;
      thumb.style.transform = `translate3d(${next.left}px, 0, 0)`;
    }
  }

  lastMetricsByGroup.set(key, next);
}

export function enhanceSlidingPills(root: ParentNode = document, forceSnap = false): void {
  bindGlobalPillResync();
  const groups = root.querySelectorAll<HTMLElement>('[data-pill-group]');
  groups.forEach((groupEl) => syncSinglePillGroup(groupEl, forceSnap));
  if (root instanceof HTMLElement && root.hasAttribute('data-pill-group')) {
    syncSinglePillGroup(root, forceSnap);
  }
}

export function resyncMountedSlidingPills(): void {
  enhanceSlidingPills(document, true);
}

function bindGlobalPillResync(): void {
  if (globalListenersBound || typeof window === 'undefined') return;
  globalListenersBound = true;

  window.addEventListener('resize', () => {
    requestAnimationFrame(() => resyncMountedSlidingPills());
  });

  if (typeof document !== 'undefined' && 'fonts' in document) {
    (document as Document & { fonts: FontFaceSet }).fonts.ready
      .then(() => {
        requestAnimationFrame(() => resyncMountedSlidingPills());
      })
      .catch(() => {});
  }
}
