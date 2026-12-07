import { state } from '../state/store';

const MIN_LEFT_PANE_PX = 260;
const DEFAULT_SPLIT_PX = 515;

export function clampInspectorWidth(desiredWidth: number, minWidth = 340): number {
  const maxWidth = Math.max(minWidth, window.innerWidth - MIN_LEFT_PANE_PX);
  return Math.round(Math.max(minWidth, Math.min(maxWidth, desiredWidth)));
}

export function applyInspectorWidth(
  workspace: HTMLElement | null,
  desiredWidth: number,
  minWidth = 340
): number {
  const clamped = clampInspectorWidth(desiredWidth, minWidth);
  state.inspectorWidth = clamped;
  if (workspace) {
    workspace.style.setProperty('--inspector-w', `${clamped}px`);
  }
  return clamped;
}

export function isWideInspectorActive(): boolean {
  return state.inspectorWidth >= Math.round(window.innerWidth * 0.54);
}

export function toggleWideInspector(workspace: HTMLElement | null, minWidth = 340): boolean {
  const target = isWideInspectorActive()
    ? DEFAULT_SPLIT_PX
    : Math.round(window.innerWidth * 0.62);
  applyInspectorWidth(workspace, target, minWidth);
  return isWideInspectorActive();
}

export function bindSplitter(workspace: HTMLElement, minWidth = 340): void {
  const splitter = workspace.querySelector<HTMLElement>('#pane-splitter');
  if (!splitter) return;

  splitter.title = 'Drag to resize PDF pane (double-click to toggle wide view)';

  splitter.addEventListener('mousedown', (e) => {
    e.preventDefault();
    splitter.classList.add('dragging');
    document.body.classList.add('is-resizing-pane');

    const onMove = (ev: MouseEvent) => {
      applyInspectorWidth(workspace, window.innerWidth - ev.clientX, minWidth);
    };

    const onUp = () => {
      splitter.classList.remove('dragging');
      document.body.classList.remove('is-resizing-pane');
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });

  splitter.addEventListener('dblclick', () => {
    toggleWideInspector(workspace, minWidth);
  });
}
