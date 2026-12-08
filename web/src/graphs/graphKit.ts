import * as d3 from 'd3';
import type { QuestionCategory } from '../types/course';

/* Shared pieces for the three explorer graphs: camera, label placement and source glyphs. */

export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface Pt {
  x: number;
  y: number;
  r?: number;
}

export function boxOf(points: Pt[], pad = 0): Box | null {
  if (points.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    const r = p.r ?? 0;
    minX = Math.min(minX, p.x - r);
    minY = Math.min(minY, p.y - r);
    maxX = Math.max(maxX, p.x + r);
    maxY = Math.max(maxY, p.y + r);
  }
  return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
}

export function reducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

export interface Viewport {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * Camera for a d3-zoom'd SVG whose viewBox equals the container size (1 unit = 1 CSS px).
 * Frames boxes inside the area left free by the breadcrumb (top) and legend (bottom) overlays,
 * skips moves when the target is already comfortably in view, and remembers where the user was
 * before a selection so Esc can return there.
 */
export class GraphCamera {
  private home: d3.ZoomTransform | null = null;

  constructor(
    private svg: d3.Selection<SVGSVGElement, unknown, null, undefined>,
    private zoom: d3.ZoomBehavior<SVGSVGElement, unknown>,
    private container: HTMLElement,
    private size: () => { width: number; height: number }
  ) {}

  current(): d3.ZoomTransform {
    return d3.zoomTransform(this.svg.node()!);
  }

  viewport(): Viewport {
    const { width, height } = this.size();
    const crumbs = this.container.querySelector<HTMLElement>('.graph-crumbs');
    const legend = this.container.querySelector<HTMLElement>('.graph-legend-bar');
    const top = crumbs && crumbs.offsetHeight > 0 ? crumbs.offsetTop + crumbs.offsetHeight + 6 : 12;
    const bottom =
      legend && legend.offsetHeight > 0 ? Math.max(12, height - legend.offsetTop + 6) : 12;
    const y1 = Math.max(top + 120, height - bottom);
    return { x0: 12, y0: Math.min(top, height - 140), x1: width - 12, y1: Math.min(height, y1) };
  }

  fit(box: Box, maxScale: number): d3.ZoomTransform {
    const v = this.viewport();
    const vw = Math.max(60, v.x1 - v.x0);
    const vh = Math.max(60, v.y1 - v.y0);
    const bw = Math.max(1, box.maxX - box.minX);
    const bh = Math.max(1, box.maxY - box.minY);
    const [lo, hi] = this.zoom.scaleExtent();
    const k = Math.max(lo, Math.min(hi, maxScale, Math.min(vw / bw, vh / bh)));
    const cx = (box.minX + box.maxX) / 2;
    const cy = (box.minY + box.maxY) / 2;
    return d3.zoomIdentity.translate((v.x0 + v.x1) / 2 - cx * k, (v.y0 + v.y1) / 2 - cy * k).scale(k);
  }

  /** True when the whole box is inside the free viewport at a scale of at least `minScale`. */
  shows(box: Box, minScale: number): boolean {
    const t = this.current();
    if (t.k < minScale) return false;
    const v = this.viewport();
    const [x0, y0] = t.apply([box.minX, box.minY]);
    const [x1, y1] = t.apply([box.maxX, box.maxY]);
    return x0 >= v.x0 - 1 && y0 >= v.y0 - 1 && x1 <= v.x1 + 1 && y1 <= v.y1 + 1;
  }

  /** Bring a box into view. Does nothing when it is already visible at a readable scale. */
  frame(box: Box | null, maxScale: number, opts: { force?: boolean; instant?: boolean } = {}): void {
    if (!box) return;
    const target = this.fit(box, maxScale);
    if (!opts.force && this.shows(box, target.k * 0.78)) return;
    this.moveTo(target, opts.instant);
  }

  moveTo(target: d3.ZoomTransform, instant = false): void {
    const cur = this.current();
    const { width, height } = this.size();
    const c0 = cur.invert([width / 2, height / 2]);
    const c1 = target.invert([width / 2, height / 2]);
    const dist = Math.hypot(c1[0] - c0[0], c1[1] - c0[1]) * Math.min(cur.k, target.k);
    const dz = Math.abs(Math.log2(target.k / cur.k));
    if (dist < 1 && dz < 0.01) return;
    if (instant || reducedMotion()) {
      this.svg.interrupt();
      this.svg.call(this.zoom.transform, target);
      return;
    }
    // Unnamed transition: any wheel/drag gesture interrupts it, so the camera never fights the user.
    const duration = Math.round(Math.max(300, Math.min(600, 260 + dist * 0.32 + dz * 150)));
    this.svg
      .transition()
      .duration(duration)
      .ease(d3.easeCubicInOut)
      .call(this.zoom.transform, target);
  }

  /** Remember the view before the first selection (no-op while one is already remembered). */
  remember(): void {
    if (!this.home) this.home = this.current();
  }

  forget(): void {
    this.home = null;
  }

  /** Return to the remembered view; false when there is none. */
  restore(): boolean {
    if (!this.home) return false;
    const t = this.home;
    this.home = null;
    this.moveTo(t);
    return true;
  }
}

/* ---------------- Labels ---------------- */

export type LabelSide = 'above' | 'below' | 'right' | 'left';

export interface LabelSpec {
  key: string;
  /** Node centre and radius in graph units. */
  x: number;
  y: number;
  r: number;
  text: string;
  px: number;
  weight: number;
  side: LabelSide;
  priority: number;
  /** Opacity when shown (default 1), for context labels that should stay quiet. */
  alpha?: number;
}

export function estimateTextWidth(text: string, px: number, weight: number): number {
  return text.length * px * (weight >= 600 ? 0.6 : 0.56);
}

/**
 * Constant-screen-size labels with greedy collision avoidance: higher priority wins,
 * a label is hidden when it would overlap an already placed one (in screen space).
 * Writes font-size, halo width, position and visibility to each text element.
 */
export function placeLabels(
  sel: d3.Selection<SVGTextElement, LabelSpec, SVGGElement, unknown>,
  t: d3.ZoomTransform,
  view: Viewport
): void {
  const placed: Array<[number, number, number, number]> = [];
  const shown = new Set<string>();
  const specs = sel.data().slice().sort((a, b) => b.priority - a.priority);
  const gap = 5;

  for (const s of specs) {
    if (s.priority <= 0) continue;
    const [sx, sy] = t.apply([s.x, s.y]);
    const rr = s.r * t.k;
    const w = estimateTextWidth(s.text, s.px, s.weight);
    const h = s.px * 1.15;
    let x0: number;
    let y0: number;
    if (s.side === 'above') {
      x0 = sx - w / 2;
      y0 = sy - rr - gap - h;
    } else if (s.side === 'below') {
      x0 = sx - w / 2;
      y0 = sy + rr + gap - 1;
    } else if (s.side === 'right') {
      x0 = sx + rr + gap;
      y0 = sy - h / 2;
    } else {
      x0 = sx - rr - gap - w;
      y0 = sy - h / 2;
    }
    const x1 = x0 + w;
    const y1 = y0 + h;
    // Off-screen labels neither show nor block.
    if (x1 < view.x0 - 40 || x0 > view.x1 + 40 || y1 < -40 || y0 > view.y1 + 80) continue;
    let hit = false;
    for (const b of placed) {
      if (x0 < b[2] + 2 && x1 > b[0] - 2 && y0 < b[3] + 1 && y1 > b[1] - 1) {
        hit = true;
        break;
      }
    }
    if (hit && s.priority < 1000) continue;
    placed.push([x0, y0, x1, y1]);
    shown.add(s.key);
  }

  const k = t.k;
  sel.each(function (s) {
    const el = d3.select(this);
    const visible = shown.has(s.key);
    el.style('opacity', visible ? (s.alpha ?? 1) : 0);
    if (!visible) return;
    const fs = s.px / k;
    const off = (s.r * k + gap) / k;
    el.attr('font-size', fs).attr('stroke-width', 3.2 / k).attr('font-weight', s.weight);
    if (s.side === 'above') {
      el.attr('text-anchor', 'middle').attr('x', s.x).attr('y', s.y - off - fs * 0.28);
    } else if (s.side === 'below') {
      el.attr('text-anchor', 'middle').attr('x', s.x).attr('y', s.y + off + fs * 0.82);
    } else if (s.side === 'right') {
      el.attr('text-anchor', 'start').attr('x', s.x + off).attr('y', s.y + fs * 0.35);
    } else {
      el.attr('text-anchor', 'end').attr('x', s.x - off).attr('y', s.y + fs * 0.35);
    }
    el.text(s.text);
  });
}

/** Run `fn` at most once per animation frame. */
export function rafThrottle(fn: () => void): () => void {
  let queued = false;
  return () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      fn();
    });
  };
}

/* ---------------- Question source glyphs ---------------- */
/* One encoding in every graph: colour = chapter, shape = where the question comes from. */

export function circlePath(r: number): string {
  return `M${-r},0a${r},${r} 0 1,0 ${2 * r},0a${r},${r} 0 1,0 ${-2 * r},0Z`;
}

function roundedSquarePath(r: number): string {
  const s = r * 0.9;
  const c = r * 0.34;
  return (
    `M${-s + c},${-s}H${s - c}Q${s},${-s} ${s},${-s + c}V${s - c}Q${s},${s} ${s - c},${s}` +
    `H${-s + c}Q${-s},${s} ${-s},${s - c}V${-s + c}Q${-s},${-s} ${-s + c},${-s}Z`
  );
}

export function sourceGlyph(category: QuestionCategory | string, r: number): string {
  return category === 'inclass' ? roundedSquarePath(r) : circlePath(r);
}

export function tint(hex: string, amount: number): string {
  return d3.interpolateRgb('#ffffff', hex)(amount);
}

export interface GlyphStyle {
  fill: string;
  stroke: string;
  strokeWidth: number;
  dash: string | null;
}

export function sourceStyle(category: QuestionCategory | string, color: string): GlyphStyle {
  if (category === 'final') return { fill: color, stroke: '#ffffff', strokeWidth: 1.3, dash: null };
  if (category === 'sister-exam') {
    return { fill: '#ffffff', stroke: color, strokeWidth: 1.6, dash: '2.2 1.6' };
  }
  return { fill: tint(color, 0.22), stroke: color, strokeWidth: 1.5, dash: null };
}

export const SOURCE_LABELS: Record<string, string> = {
  final: 'Final',
  homework: 'Homework',
  inclass: 'In-class',
  'sister-exam': 'Sister course',
};

/** Legend row for the four source shapes, drawn in neutral ink. */
export function sourceLegendHtml(): string {
  const ink = '#526277';
  const glyph = (cat: string) => {
    const st = sourceStyle(cat, ink);
    return `<svg class="legend-glyph" viewBox="-7 -7 14 14" aria-hidden="true"><path d="${sourceGlyph(cat, 5)}" fill="${st.fill}" stroke="${st.stroke}" stroke-width="${st.strokeWidth}" ${st.dash ? `stroke-dasharray="${st.dash}"` : ''}/></svg>`;
  };
  return ['final', 'homework', 'inclass', 'sister-exam']
    .map((c) => `<span class="legend-item">${glyph(c)}${SOURCE_LABELS[c]}</span>`)
    .join('');
}

/** Short question tag: "Q9", "HW1 Q2", "Ex01 Q1", "1942 Q1"; with the year prefixed when shown away from its year. */
export function questionBadge(
  q: { year: number; category: string; code: string; label: string; course: string },
  withYear = false
): string {
  const yr = withYear ? `${String(q.year).slice(-2)}${q.category === 'final' ? 'F' : ''} ` : '';
  if (q.category === 'final') return `${yr}${q.code}`;
  if (q.category === 'inclass') return `${yr}${q.label.match(/Ex\d+/i)?.[0] ?? 'Ex'} ${q.code}`;
  if (q.category === 'homework') return `${yr}${q.label.match(/HW\d+/i)?.[0] ?? 'HW'} ${q.code}`;
  return `${yr}${q.course.slice(4)} ${q.code}`;
}

/* ---------------- Selection contract shared with the explorer ---------------- */

export type GraphEntityType = 'year' | 'chapter' | 'topic' | 'question';

export interface GraphEntity {
  type: GraphEntityType;
  /** Question/topic/chapter id, or `year-2021` for a year. */
  id: string;
}

/**
 * frame: move the camera only if the selection is not already readable on screen.
 * instant: same, without animation (used right after a re-render).
 * none: leave the camera alone. restore: go back to where the user was before selecting.
 */
export interface SelectOptions {
  camera?: 'frame' | 'instant' | 'none' | 'restore';
}

export function yearEntityId(year: number): string {
  return `year-${year}`;
}

export function parseYearEntity(id: string | null | undefined): number | null {
  const m = id ? /^year-(\d{4})$/.exec(id) : null;
  return m ? Number(m[1]) : null;
}
