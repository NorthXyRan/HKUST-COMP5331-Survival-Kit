/** Breakpoint for the phone layout; keep in sync with `@media (max-width: 640px)` in layout.css. */
export const PHONE_QUERY = '(max-width: 640px)';

export function isPhoneLayout(): boolean {
  return window.matchMedia(PHONE_QUERY).matches;
}

/** Zoom-out floor for D3 graphs: phones need to go further out to fit the whole graph. */
export function graphScaleFloor(desktopFloor: number, stageWidth: number): number {
  return stageWidth < 700 ? Math.min(desktopFloor, 0.1) : desktopFloor;
}
