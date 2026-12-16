import * as d3 from 'd3';
import type { Chapter, QuestionItem, TopicEdge, TopicNode } from '../types/course';
import { graphScaleFloor } from '../components/viewport';
import { FINAL_COUNT } from '../data/repository';
import {
  GraphCamera,
  boxOf,
  placeLabels,
  questionBadge,
  rafThrottle,
  reducedMotion,
  sourceGlyph,
  sourceStyle,
  yearEntityId,
  type GraphEntity,
  type LabelSpec,
  type Pt,
  type SelectOptions,
} from './graphKit';

type Kind = 'year' | 'question' | 'chapter' | 'topic';

interface CNode {
  id: string;
  /** Entity id shared with the explorer: question/topic/chapter id or `year-2021`. */
  rawId: string;
  kind: Kind;
  groupId: string;
  label: string;
  badge: string;
  tooltipTitle: string;
  tooltipMeta: string;
  color: string;
  radius: number;
  category?: string;
  isBridge?: boolean;
  /** For a question: its year hub (labels point away from it). */
  hub?: CNode;
  heat: number;
  homeX: number;
  homeY: number;
  x: number;
  y: number;
}

interface CLink {
  source: CNode;
  target: CNode;
  kind: 'year-q' | 'hier' | 'kg-edge' | 'cross';
}

interface Region {
  hub: CNode;
  r: number;
  fill: string;
  opacity: number;
}

export interface CombinedGraphCallbacks {
  onSelect: (entity: GraphEntity | null) => void;
}

const YEAR_SLOTS: Record<number, { x: number; y: number }> = {
  2026: { x: -1080, y: -175 },
  2025: { x: -790, y: -175 },
  2024: { x: -500, y: -175 },
  2023: { x: -225, y: -175 },
  2022: { x: -1000, y: 110 },
  2021: { x: -715, y: 110 },
  2020: { x: -440, y: 110 },
  2019: { x: -165, y: 110 },
  2018: { x: -850, y: 385 },
  2017: { x: -560, y: 385 },
};

const YEAR_HUB = '#5b6b80';
const INK = '#0f172a';
const LINK = '#c3ccd8';
const MAX_FRAME_SCALE = 1.5;

/** Spread n items over concentric rings whose capacity grows with circumference. */
function ringSlots(n: number): Array<{ r: number; a: number }> {
  const radii = [54, 84, 114, 144];
  const caps = radii.map((r) => Math.floor((2 * Math.PI * r) / 22));
  let rings = 1;
  while (rings < radii.length && caps.slice(0, rings).reduce((a, b) => a + b, 0) < n) rings++;
  const capTotal = caps.slice(0, rings).reduce((a, b) => a + b, 0);
  const counts = caps.slice(0, rings).map((c) => Math.floor((c / capTotal) * n));
  let left = n - counts.reduce((a, b) => a + b, 0);
  for (let i = rings - 1; left > 0; i = (i - 1 + rings) % rings, left--) counts[i]++;
  const out: Array<{ r: number; a: number }> = [];
  counts.forEach((c, i) => {
    for (let j = 0; j < c; j++) {
      out.push({ r: radii[i], a: -Math.PI / 2 + ((j + 0.5) / c) * Math.PI * 2 + i * 0.21 });
    }
  });
  return out;
}

export class CombinedOverviewRenderer {
  private svg: d3.Selection<SVGSVGElement, unknown, null, undefined>;
  private gRoot: d3.Selection<SVGGElement, unknown, null, undefined>;
  private tooltip: HTMLDivElement;
  private zoomBehavior: d3.ZoomBehavior<SVGSVGElement, unknown>;
  private camera: GraphCamera;

  private nodes: CNode[] = [];
  private links: CLink[] = [];
  private regions: Region[] = [];
  private byRaw = new Map<string, CNode>();
  private questions: QuestionItem[] = [];

  private selected: CNode | null = null;
  private hovered: CNode | null = null;
  private connected: Set<CNode> | null = null;
  private seed: Set<CNode> | null = null;
  private pulled = new Map<CNode, { x: number; y: number }>();

  private nodeSel!: d3.Selection<SVGGElement, CNode, SVGGElement, unknown>;
  private linkSel!: d3.Selection<SVGPathElement, CLink, SVGGElement, unknown>;
  private regionSel!: d3.Selection<SVGCircleElement, Region, SVGGElement, unknown>;
  private labelSel!: d3.Selection<SVGTextElement, LabelSpec, SVGGElement, unknown>;
  private selRing!: d3.Selection<SVGCircleElement, unknown, null, undefined>;

  private width = 1000;
  private height = 700;
  private resizeObserver: ResizeObserver | null = null;
  private scheduleLabels: () => void;

  constructor(
    private container: HTMLElement,
    private chapters: Chapter[],
    private topics: TopicNode[],
    private edges: TopicEdge[],
    private callbacks: CombinedGraphCallbacks
  ) {
    const rect = container.getBoundingClientRect();
    this.width = Math.max(320, rect.width || 1000);
    this.height = Math.max(320, rect.height || 700);

    this.svg = d3
      .select(container)
      .append('svg')
      .attr('class', 'graph-svg')
      .attr('viewBox', `0 0 ${this.width} ${this.height}`);

    this.tooltip = document.createElement('div');
    this.tooltip.className = 'graph-tooltip';
    container.appendChild(this.tooltip);

    this.gRoot = this.svg.append('g');
    this.scheduleLabels = rafThrottle(() => this.layoutLabels());

    this.zoomBehavior = d3
      .zoom<SVGSVGElement, unknown>()
      .scaleExtent([graphScaleFloor(0.2, this.width), 3.2])
      .on('zoom', (event) => {
        this.gRoot.attr('transform', event.transform.toString());
        this.scheduleLabels();
      });
    this.svg.call(this.zoomBehavior).on('dblclick.zoom', null);
    this.camera = new GraphCamera(this.svg, this.zoomBehavior, container, () => ({
      width: this.width,
      height: this.height,
    }));

    // Blank click: deselect only, the camera stays where the user put it.
    this.svg.on('click', (event) => {
      if (event.target !== this.svg.node() || !this.selected) return;
      this.select(null, { camera: 'none' });
      this.callbacks.onSelect(null);
    });

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (!entry) return;
        const newW = Math.max(240, Math.round(entry.contentRect.width));
        const newH = Math.max(240, Math.round(entry.contentRect.height));
        requestAnimationFrame(() => {
          if (!this.container.isConnected) {
            this.resizeObserver?.disconnect();
            return;
          }
          if (Math.abs(newW - this.width) < 2 && Math.abs(newH - this.height) < 2) return;
          const dx = (newW - this.width) / 2;
          const dy = (newH - this.height) / 2;
          this.width = newW;
          this.height = newH;
          this.svg.attr('viewBox', `0 0 ${this.width} ${this.height}`);
          const cur = this.camera.current();
          this.svg.call(
            this.zoomBehavior.transform,
            d3.zoomIdentity.translate(cur.x + dx, cur.y + dy).scale(cur.k)
          );
        });
      });
      this.resizeObserver.observe(container);
    }
  }

  public destroy(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.svg.interrupt();
    this.gRoot.interrupt('layout');
  }

  public render(questions: QuestionItem[]): void {
    this.questions = questions;
    this.gRoot.selectAll('*').remove();
    this.nodes = [];
    this.links = [];
    this.regions = [];
    this.byRaw.clear();
    this.selected = null;
    this.hovered = null;
    this.pulled.clear();

    const topicById = new Map(this.topics.map((t) => [t.id, t]));
    const chapterColor = new Map(this.chapters.map((c) => [c.id, c.color]));
    const add = (n: CNode) => {
      this.nodes.push(n);
      this.byRaw.set(n.rawId, n);
      return n;
    };

    /* Left: years with their questions in rings */
    const questionsByYear = d3.group(questions, (q) => q.year);
    for (const [yr, qs] of Array.from(questionsByYear.entries()).sort((a, b) => b[0] - a[0])) {
      const slot = YEAR_SLOTS[yr] ?? { x: -600, y: 600 };
      const hub = add({
        id: `yr-${yr}`,
        rawId: yearEntityId(yr),
        kind: 'year',
        groupId: `yr-${yr}`,
        label: String(yr),
        badge: String(yr),
        tooltipTitle: `${yr}`,
        tooltipMeta: `${qs.length} question${qs.length === 1 ? '' : 's'}`,
        color: YEAR_HUB,
        radius: 24,
        heat: 1,
        homeX: slot.x,
        homeY: slot.y,
        x: slot.x,
        y: slot.y,
      });

      const ordered = [...qs].sort(
        (a, b) => a.setId.localeCompare(b.setId) || a.code.localeCompare(b.code, undefined, { numeric: true })
      );
      const slots = ringSlots(ordered.length);
      let outer = 54;
      ordered.forEach((q, i) => {
        const s = slots[i];
        outer = Math.max(outer, s.r);
        const topic = topicById.get(q.primaryTopicId);
        const x = slot.x + Math.cos(s.a) * s.r;
        const y = slot.y + Math.sin(s.a) * s.r;
        const qn = add({
          id: `q-${q.id}`,
          rawId: q.id,
          kind: 'question',
          groupId: hub.groupId,
          hub,
          label: questionBadge(q),
          badge: questionBadge(q, true),
          tooltipTitle: `${q.label}: ${q.title}`,
          tooltipMeta: `${topic?.title ?? ''}${q.marks ? ' · ' + q.marks + ' marks' : ''}`,
          color: (topic && chapterColor.get(topic.chapterId)) || '#567ea8',
          radius: q.category === 'final' ? 6.6 : 5.6,
          category: q.category,
          heat: 0,
          homeX: x,
          homeY: y,
          x,
          y,
        });
        this.links.push({ source: hub, target: qn, kind: 'year-q' });
      });
      this.regions.push({ hub, r: outer + 24, fill: '#e3e9f1', opacity: 0.55 });
    }

    /* Right: chapters with their topics */
    const rightX = 700;
    const rightY = 20;
    const chapterNode = new Map<string, CNode>();
    for (const ch of this.chapters) {
      const x = rightX + ch.gridX * 0.96;
      const y = rightY + ch.gridY * 0.98;
      chapterNode.set(
        ch.id,
        add({
          id: `kg-${ch.id}`,
          rawId: ch.id,
          kind: 'chapter',
          groupId: `kg-${ch.id}`,
          label: ch.shortTitle,
          badge: ch.shortTitle,
          tooltipTitle: `${ch.code} · ${ch.title}`,
          tooltipMeta: `${ch.stats.topicCount} topics · ${ch.stats.finalQuestionCount} final questions`,
          color: ch.color,
          radius: 26,
          heat: 1,
          homeX: x,
          homeY: y,
          x,
          y,
        })
      );
    }

    const corridorSeen = new Map<string, number>();
    for (const [cid, chTopics] of d3.group(this.topics, (t) => t.chapterId).entries()) {
      const hub = chapterNode.get(cid);
      if (!hub) continue;
      const locals = chTopics.filter((t) => t.kind !== 'cross-method');
      const bridges = chTopics.filter((t) => t.kind === 'cross-method');
      let reach = 60;
      locals.forEach((t, idx) => {
        const n = locals.length;
        const angle = n === 1 ? Math.PI * 0.5 : Math.PI * 0.12 + (idx / (n - 1)) * Math.PI * 0.76;
        const orbit = 70 + (idx % 2) * 18;
        const x = hub.x + Math.cos(angle) * orbit;
        const y = hub.y + Math.sin(angle) * orbit;
        const r = 7 + t.stats.heatScore * 5;
        reach = Math.max(reach, orbit + r);
        const clean = t.title.replace(/\s*\(.*?\)/g, '').split(':')[0].split('&')[0].trim() || t.title;
        const label = clean.length > 26 ? `${clean.slice(0, 24)}…` : clean;
        const tn = add({
          id: `kg-${t.id}`,
          rawId: t.id,
          kind: 'topic',
          groupId: hub.groupId,
          label,
          badge: label,
          tooltipTitle: t.title,
          tooltipMeta: `Tested in ${t.stats.finalYears.length}/${FINAL_COUNT} finals · ${t.stats.totalQuestions} questions`,
          color: hub.color,
          radius: r,
          heat: t.stats.heatScore,
          homeX: x,
          homeY: y,
          x,
          y,
        });
        this.links.push({ source: hub, target: tn, kind: 'hier' });
      });
      this.regions.push({ hub, r: reach + 18, fill: hub.color, opacity: 0.09 });

      bridges.forEach((t) => {
        const targets = (t.bridgeTargets || [cid]).filter((tc) => chapterNode.has(tc));
        let x = hub.x;
        let y = hub.y + 100;
        if (targets.length >= 2) {
          x = d3.mean(targets, (tc) => chapterNode.get(tc)!.x) ?? hub.x;
          y = d3.mean(targets, (tc) => chapterNode.get(tc)!.y) ?? hub.y;
          const key = [...targets].sort().join('-');
          const c = corridorSeen.get(key) ?? 0;
          corridorSeen.set(key, c + 1);
          if (c > 0) {
            x += c * 46;
            y += (c % 2 === 0 ? -1 : 1) * 26;
          }
        }
        const bn = add({
          id: `kg-${t.id}`,
          rawId: t.id,
          kind: 'topic',
          groupId: `bridge-${t.id}`,
          label: t.shortBridgeLabel || t.title.split(' ')[0],
          badge: t.shortBridgeLabel || t.title.split(' ')[0],
          tooltipTitle: t.title,
          tooltipMeta: `Links ${targets.length} chapters · ${t.stats.totalQuestions} questions`,
          color: hub.color,
          radius: 10,
          isBridge: true,
          heat: t.stats.heatScore,
          homeX: x,
          homeY: y,
          x,
          y,
        });
        for (const tc of targets) {
          this.links.push({ source: bn, target: chapterNode.get(tc)!, kind: 'kg-edge' });
        }
      });
    }

    for (const e of this.edges) {
      const s = this.byRaw.get(e.source);
      const t = this.byRaw.get(e.target);
      if (s && t) this.links.push({ source: s, target: t, kind: 'kg-edge' });
    }

    for (const q of questions) {
      const qn = this.byRaw.get(q.id);
      if (!qn) continue;
      for (const tid of q.topicIds) {
        const tn = this.byRaw.get(tid);
        if (tn) this.links.push({ source: qn, target: tn, kind: 'cross' });
      }
    }

    this.arrangeForStage();
    this.draw();
    // Style before the first layout read, so nothing fades in from full opacity.
    this.applyHighlight();
    this.fitToView(false);
  }

  /**
   * Years and chapters sit side by side on wide stages. On tall stages (narrow windows, phones)
   * they are stacked, years on top, whichever arrangement gives the larger zoom.
   */
  private arrangeForStage(): void {
    const left = this.nodes.filter((n) => n.kind === 'year' || n.kind === 'question');
    const right = this.nodes.filter((n) => n.kind === 'chapter' || n.kind === 'topic');
    const lb = boxOf(left.map((n) => ({ x: n.homeX, y: n.homeY, r: n.radius })), 40);
    const rb = boxOf(right.map((n) => ({ x: n.homeX, y: n.homeY, r: n.radius })), 40);
    if (!lb || !rb) return;
    const lw = lb.maxX - lb.minX;
    const lh = lb.maxY - lb.minY;
    const rw = rb.maxX - rb.minX;
    const rh = rb.maxY - rb.minY;
    const gap = 60;
    const sideK = Math.min(this.width / (lw + rw + gap), this.height / Math.max(lh, rh));
    const stackK = Math.min(this.width / Math.max(lw, rw), this.height / (lh + rh + gap));
    if (stackK <= sideK) return;
    const shift = (nodes: CNode[], dx: number, dy: number) => {
      for (const n of nodes) {
        n.homeX += dx;
        n.homeY += dy;
        n.x = n.homeX;
        n.y = n.homeY;
      }
    };
    shift(left, -(lb.minX + lb.maxX) / 2, -lb.maxY - gap / 2);
    shift(right, -(rb.minX + rb.maxX) / 2, -rb.minY + gap / 2);
  }

  private draw(): void {
    const regionLayer = this.gRoot.append('g').attr('class', 'g-regions');
    const linkLayer = this.gRoot.append('g').attr('class', 'g-links');
    const nodeLayer = this.gRoot.append('g').attr('class', 'g-nodes');
    const ringLayer = this.gRoot.append('g').attr('class', 'g-sel');
    const labelLayer = this.gRoot.append('g').attr('class', 'g-labels');

    this.regionSel = regionLayer
      .selectAll<SVGCircleElement, Region>('circle')
      .data(this.regions)
      .join('circle')
      .attr('class', 'g-fade')
      .attr('r', (d) => d.r)
      .attr('fill', (d) => d.fill)
      .attr('fill-opacity', (d) => d.opacity);

    this.linkSel = linkLayer
      .selectAll<SVGPathElement, CLink>('path')
      .data(this.links)
      .join('path')
      .attr('class', 'g-fade')
      .attr('fill', 'none')
      .attr('stroke', LINK)
      .attr('stroke-dasharray', (l) => (l.kind === 'kg-edge' ? '3 3' : null));

    // Questions first, then topics, hubs last so they sit on top.
    const order: Record<Kind, number> = { question: 0, topic: 1, year: 2, chapter: 2 };
    const drawOrder = [...this.nodes].sort((a, b) => order[a.kind] - order[b.kind]);

    this.nodeSel = nodeLayer
      .selectAll<SVGGElement, CNode>('g.g-node')
      .data(drawOrder, (d) => d.id)
      .join('g')
      .attr('class', 'g-node g-fade')
      .attr('cursor', 'pointer');

    this.nodeSel.each(function (d) {
      const g = d3.select(this);
      if (d.kind === 'question') {
        const st = sourceStyle(d.category ?? 'final', d.color);
        g.append('path')
          .attr('class', 'g-core')
          .attr('d', sourceGlyph(d.category ?? 'final', d.radius))
          .attr('fill', st.fill)
          .attr('stroke', st.stroke)
          .attr('stroke-width', st.strokeWidth)
          .attr('stroke-dasharray', st.dash);
      } else if (d.isBridge) {
        g.append('circle')
          .attr('class', 'g-core')
          .attr('r', d.radius)
          .attr('fill', '#ffffff')
          .attr('stroke', '#8a79a6')
          .attr('stroke-width', 2.2);
      } else {
        g.append('circle')
          .attr('class', 'g-core')
          .attr('r', d.radius)
          .attr('fill', d.color)
          .attr('stroke', '#ffffff')
          .attr('stroke-width', d.kind === 'topic' ? 1.4 : 2.4);
      }
    });

    this.selRing = ringLayer
      .append('circle')
      .attr('class', 'g-sel-ring')
      .attr('fill', 'none')
      .attr('stroke', INK)
      .attr('stroke-width', 2)
      .style('opacity', 0);

    this.labelSel = labelLayer
      .selectAll<SVGTextElement, LabelSpec>('text')
      .data(this.nodes.map((n) => this.labelSpec(n)))
      .join('text')
      .attr('class', 'g-label')
      .attr('fill', (_d, i) => (this.nodes[i].kind === 'question' ? '#3b4a5e' : INK))
      .style('opacity', 0);

    this.nodeSel
      .on('click', (event, d) => {
        event.stopPropagation();
        if (this.selected === d) return;
        const entity: GraphEntity = { type: d.kind, id: d.rawId };
        this.select(entity);
        this.callbacks.onSelect(entity);
      })
      .on('mouseenter', (event, d) => {
        this.hovered = d;
        this.tooltip.innerHTML = `<div><strong>${d.tooltipTitle}</strong></div><div class="graph-tooltip-sub tabular">${d.tooltipMeta}</div>`;
        this.tooltip.classList.add('visible');
        this.moveTooltip(event);
        this.applyHighlight();
      })
      .on('mousemove', (event) => this.moveTooltip(event))
      .on('mouseleave', () => {
        this.hovered = null;
        this.tooltip.classList.remove('visible');
        this.applyHighlight();
      });

    const drag = d3
      .drag<SVGGElement, CNode>()
      .clickDistance(4)
      .on('start', () => this.gRoot.interrupt('layout'))
      .on('drag', (event, d) => {
        const dx = event.dx;
        const dy = event.dy;
        const move = (n: CNode) => {
          n.x += dx;
          n.y += dy;
          const target = this.pulled.get(n);
          if (target) {
            target.x = n.x;
            target.y = n.y;
          } else {
            n.homeX += dx;
            n.homeY += dy;
          }
        };
        move(d);
        if ((d.kind === 'year' || d.kind === 'chapter') && !this.pulled.has(d)) {
          for (const m of this.nodes) {
            if (m !== d && m.groupId === d.groupId && !this.pulled.has(m)) move(m);
          }
        }
        this.syncGeometry();
      });
    this.nodeSel.call(drag);

    this.syncGeometry();
  }

  private moveTooltip(event: MouseEvent): void {
    const rect = this.container.getBoundingClientRect();
    this.tooltip.style.left = `${Math.max(90, Math.min(rect.width - 90, event.clientX - rect.left))}px`;
    this.tooltip.style.top = `${Math.max(48, event.clientY - rect.top)}px`;
  }

  private syncGeometry(): void {
    this.nodeSel.attr('transform', (d) => `translate(${d.x},${d.y})`);
    this.regionSel.attr('cx', (d) => d.hub.x).attr('cy', (d) => d.hub.y);
    this.linkSel.attr('d', (l) => {
      const { x: sx, y: sy } = l.source;
      const { x: tx, y: ty } = l.target;
      if (l.kind === 'cross' || l.kind === 'kg-edge') {
        const mx = (sx + tx) / 2;
        const my = (sy + ty) / 2;
        const bend = l.kind === 'cross' ? 0.1 : 0.16;
        const cx = mx - (ty - sy) * bend;
        const cy = my + (tx - sx) * bend;
        return `M${sx},${sy}Q${cx},${cy} ${tx},${ty}`;
      }
      return `M${sx},${sy}L${tx},${ty}`;
    });
    if (this.selected) {
      this.selRing.attr('cx', this.selected.x).attr('cy', this.selected.y);
    }
    this.scheduleLabels();
  }

  /* ---------------- Selection ---------------- */

  public select(entity: GraphEntity | null, opts: SelectOptions = {}): void {
    const mode = opts.camera ?? 'frame';
    const node = entity ? (this.byRaw.get(entity.id) ?? null) : null;
    const hadSelection = this.selected !== null;
    this.selected = node;

    if (!node) {
      this.pulled.clear();
      this.animateLayout(mode === 'instant');
      if (mode === 'restore') {
        if (!this.camera.restore()) this.fitToView(true);
      } else {
        this.camera.forget();
      }
      this.applyHighlight();
      return;
    }

    if (!hadSelection && mode !== 'instant') this.camera.remember();
    this.pulled = this.computePull(node);
    this.animateLayout(mode === 'instant');
    this.applyHighlight();
    if (mode === 'frame' || mode === 'instant') {
      this.camera.frame(this.selectionBox(node), MAX_FRAME_SCALE, { instant: mode === 'instant' });
    }
  }

  /** Linked nodes that move next to the selection so the whole answer fits on one screen. */
  private computePull(node: CNode): Map<CNode, { x: number; y: number }> {
    const out = new Map<CNode, { x: number; y: number }>();
    // Portrait stages (phones) get fewer, taller columns.
    const tall = this.height > this.width * 1.1;
    const chapterOrder = new Map(this.chapters.map((c, i) => [`kg-${c.id}`, i]));
    const topicSort = (a: CNode, b: CNode) =>
      (chapterOrder.get(a.groupId) ?? 99) - (chapterOrder.get(b.groupId) ?? 99) || b.heat - a.heat;

    const crossTargets = (qs: Set<CNode>) => {
      const set = new Set<CNode>();
      for (const l of this.links) if (l.kind === 'cross' && qs.has(l.source)) set.add(l.target);
      return [...set];
    };

    const columns = (items: CNode[], x0: number, cy: number, dir: 1 | -1, perCol: number, gapX: number, gapY: number) => {
      const cols = Math.ceil(items.length / perCol);
      items.forEach((n, i) => {
        const col = Math.floor(i / perCol);
        const row = i % perCol;
        const rowsInCol = Math.min(perCol, items.length - col * perCol);
        out.set(n, { x: x0 + dir * col * gapX, y: cy + (row - (rowsInCol - 1) / 2) * gapY });
      });
      return cols;
    };

    if (node.kind === 'question') {
      const topics = crossTargets(new Set([node])).sort(topicSort);
      const hub = this.nodes.find((n) => n.kind === 'year' && n.groupId === node.groupId);
      const x0 = (hub?.homeX ?? node.homeX) + 200;
      columns(topics, x0, node.homeY, 1, tall ? 10 : 8, 230, 44);
    } else if (node.kind === 'year') {
      const qs = new Set(this.nodes.filter((n) => n.kind === 'question' && n.groupId === node.groupId));
      const topics = crossTargets(qs).sort(topicSort);
      columns(topics, node.homeX + 210, node.homeY, 1, tall ? Math.max(12, Math.ceil(topics.length / 2)) : 12, 230, 36);
    } else if (node.kind === 'topic') {
      const qs = this.links
        .filter((l) => l.kind === 'cross' && l.target === node)
        .map((l) => l.source)
        .sort((a, b) => b.rawId.localeCompare(a.rawId));
      // Order by year (newest first), then paper and question number.
      const qById = new Map(this.questions.map((q) => [q.id, q]));
      qs.sort((a, b) => {
        const qa = qById.get(a.rawId)!;
        const qb = qById.get(b.rawId)!;
        return qb.year - qa.year || qa.setId.localeCompare(qb.setId) || qa.code.localeCompare(qb.code, undefined, { numeric: true });
      });
      columns(qs, node.homeX - 190, node.homeY, -1, tall ? Math.max(10, Math.ceil(qs.length / 2)) : 10, 96, 30);
    }
    return out;
  }

  private animateLayout(instant: boolean): void {
    const targets = this.nodes.map((n) => this.pulled.get(n) ?? { x: n.homeX, y: n.homeY });
    const moving = this.nodes.some((n, i) => Math.abs(n.x - targets[i].x) > 0.5 || Math.abs(n.y - targets[i].y) > 0.5);
    if (!moving) return;
    if (instant || reducedMotion()) {
      this.gRoot.interrupt('layout');
      this.nodes.forEach((n, i) => {
        n.x = targets[i].x;
        n.y = targets[i].y;
      });
      this.syncGeometry();
      return;
    }
    this.gRoot
      .transition('layout')
      .duration(520)
      .ease(d3.easeCubicInOut)
      .tween('layout', () => {
        const starts = this.nodes.map((n) => ({ x: n.x, y: n.y }));
        return (t: number) => {
          this.nodes.forEach((n, i) => {
            n.x = starts[i].x + (targets[i].x - starts[i].x) * t;
            n.y = starts[i].y + (targets[i].y - starts[i].y) * t;
          });
          this.syncGeometry();
        };
      });
  }

  private selectionBox(node: CNode) {
    const pts: Pt[] = [];
    const at = (n: CNode): Pt => {
      const p = this.pulled.get(n);
      return { x: p ? p.x : n.homeX, y: p ? p.y : n.homeY, r: n.radius };
    };
    if (node.kind === 'chapter' || node.kind === 'year') {
      for (const n of this.nodes) if (n.groupId === node.groupId) pts.push(at(n));
    } else {
      pts.push(at(node));
      const hub = this.nodes.find(
        (n) => (n.kind === 'year' || n.kind === 'chapter') && n.groupId === node.groupId
      );
      if (hub) pts.push(at(hub));
      // A cross-chapter topic belongs to every chapter it links.
      if (node.isBridge) {
        for (const l of this.links) {
          if (l.kind === 'kg-edge' && l.source === node && l.target.kind === 'chapter') pts.push(at(l.target));
        }
      }
    }
    for (const [n, p] of this.pulled) {
      pts.push({ x: p.x, y: p.y, r: n.radius });
      // Leave room for the label that sits beside a pulled node.
      if (n.kind === 'topic') pts.push({ x: p.x + 150, y: p.y });
      if (n.kind === 'question') pts.push({ x: p.x - 60, y: p.y });
    }
    return boxOf(pts, 34);
  }

  /* ---------------- Highlight & labels ---------------- */

  private computeConnected(active: CNode): { seed: Set<CNode>; connected: Set<CNode> } {
    const seed = new Set<CNode>([active]);
    if (active.kind === 'year' || active.kind === 'chapter') {
      for (const n of this.nodes) if (n.groupId === active.groupId) seed.add(n);
    }
    const connected = new Set<CNode>(seed);
    for (const l of this.links) {
      if (seed.has(l.source)) connected.add(l.target);
      if (seed.has(l.target)) connected.add(l.source);
    }
    // Keep the parent hub of every lit node visible for orientation.
    for (const n of [...connected]) {
      if (n.kind === 'question' || (n.kind === 'topic' && !n.isBridge)) {
        const hub = this.nodes.find(
          (h) => (h.kind === 'year' || h.kind === 'chapter') && h.groupId === n.groupId
        );
        if (hub) connected.add(hub);
      }
    }
    return { seed, connected };
  }

  private applyHighlight(): void {
    const active = this.selected ?? this.hovered;
    if (active) {
      const r = this.computeConnected(active);
      this.seed = r.seed;
      this.connected = r.connected;
    } else {
      this.seed = null;
      this.connected = null;
    }
    const lit = this.connected;
    const seed = this.seed;

    this.nodeSel.style('opacity', (d) => (!lit || lit.has(d) ? 1 : 0.12));
    this.regionSel.style('opacity', (d) => (!lit || lit.has(d.hub) ? 1 : 0.22));

    this.linkSel
      .style('stroke-opacity', (l) => {
        if (!lit || !seed) {
          if (l.kind === 'cross') return 0;
          return l.kind === 'kg-edge' ? 0.32 : 0.5;
        }
        const touches = seed.has(l.source) || seed.has(l.target);
        if (!touches || !lit.has(l.source) || !lit.has(l.target)) return l.kind === 'cross' ? 0 : 0.06;
        return l.kind === 'cross' ? 0.6 : 0.75;
      })
      .attr('stroke', (l) => (lit && l.kind === 'cross' ? l.target.color : LINK))
      .attr('stroke-width', (l) => (l.kind === 'cross' ? 1.3 : 1.1));

    this.nodeSel
      .select<SVGElement>('.g-core')
      .attr('stroke-width', (d) =>
        d === this.hovered ? 2.6 : d.isBridge ? 2.2 : d.kind === 'question' ? sourceStyle(d.category ?? '', d.color).strokeWidth : d.kind === 'topic' ? 1.4 : 2.4
      );

    if (this.selected) {
      this.selRing
        .attr('cx', this.selected.x)
        .attr('cy', this.selected.y)
        .attr('r', this.selected.radius + 4.5)
        .style('opacity', 1);
    } else {
      this.selRing.style('opacity', 0);
    }
    this.scheduleLabels();
  }

  private labelSpec(n: CNode, k = 0.4): LabelSpec {
    const lit = this.connected;
    const pulled = this.pulled.has(n);
    const dim = !!lit && !lit.has(n);
    let priority = 0;
    if (n === this.selected) priority = 1000;
    else if (n === this.hovered) priority = 900;
    else if (dim) priority = 0;
    else if (n.kind === 'year' || n.kind === 'chapter') priority = 500;
    else if (pulled) priority = 420;
    else if (n.kind === 'topic') {
      if (lit) priority = 300 + n.heat * 10;
      else if (k >= (n.isBridge ? 0.42 : 0.52)) priority = 120 + n.heat * 20;
    } else if (n.kind === 'question') {
      if (lit && this.seed?.has(n)) priority = 260;
      else if (lit && k >= 0.6) priority = 200;
      else if (k >= 0.95) priority = 60;
    }

    const hub = n.kind === 'year' || n.kind === 'chapter';
    let side: LabelSpec['side'] = hub || n.isBridge ? 'above' : 'below';
    if (pulled) side = n.kind === 'topic' ? 'right' : 'left';
    else if (n.hub) {
      const dx = n.x - n.hub.x;
      const dy = n.y - n.hub.y;
      side = Math.abs(dy) >= Math.abs(dx) * 0.8 ? (dy < 0 ? 'above' : 'below') : dx < 0 ? 'left' : 'right';
    }
    return {
      key: n.id,
      x: n.x,
      y: n.y,
      r: n.radius,
      text: pulled && n.kind === 'question' ? n.badge : n.label,
      // Hub names shrink a little when zoomed far out so neighbouring chapters can all be named.
      px: hub ? 13.5 * Math.max(0.8, Math.min(1, k / 0.7)) : n.kind === 'question' ? 10.5 : 11.5,
      weight: hub ? 700 : 600,
      side,
      priority,
    };
  }

  private layoutLabels(): void {
    if (!this.labelSel) return;
    const t = this.camera.current();
    this.labelSel.data(this.nodes.map((n) => this.labelSpec(n, t.k)));
    placeLabels(this.labelSel, t, this.camera.viewport());
  }

  /* ---------------- Camera ---------------- */

  public fitToView(animate = true): void {
    const box = boxOf(
      this.nodes.map((n) => ({ x: n.homeX, y: n.homeY, r: n.radius })),
      40
    );
    if (!box) return;
    this.camera.forget();
    this.camera.moveTo(this.camera.fit(box, 1), !animate);
  }
}
