import * as d3 from 'd3';
import type { Chapter, ProblemSet, QuestionItem, TopicNode } from '../types/course';
import { graphScaleFloor } from '../components/viewport';
import {
  GraphCamera,
  boxOf,
  placeLabels,
  questionBadge,
  rafThrottle,
  sourceGlyph,
  sourceStyle,
  yearEntityId,
  type GraphEntity,
  type LabelSpec,
  type SelectOptions,
} from './graphKit';

interface QNode extends d3.SimulationNodeDatum {
  id: string;
  kind: 'year' | 'set' | 'question';
  /** `yr-2021` for everything in that year. */
  groupId: string;
  setId?: string;
  label: string;
  tooltipTitle: string;
  tooltipMeta: string;
  color: string;
  radius: number;
  questionId?: string;
  year: number;
  category?: string;
  anchorX: number;
  anchorY: number;
}

interface QLink extends d3.SimulationLinkDatum<QNode> {
  source: string | QNode;
  target: string | QNode;
}

export interface QuestionGraphCallbacks {
  onSelect: (entity: GraphEntity | null) => void;
}

const INK = '#0f172a';
const YEAR_HUB = '#5b6b80';
const LINK = '#c3ccd8';
const MAX_FRAME_SCALE = 1.8;

/** "2021S COMP1942 Final" → "COMP1942 Final", "26F Ex01" → "Ex01": the year is already on the hub. */
function setTag(s: ProblemSet): string {
  return s.shortTitle.replace(/^\d{2,4}[FS]\s+/, '');
}

export class QuestionGraphRenderer {
  private svg: d3.Selection<SVGSVGElement, unknown, null, undefined>;
  private gRoot: d3.Selection<SVGGElement, unknown, null, undefined>;
  private tooltip: HTMLDivElement;
  private zoomBehavior: d3.ZoomBehavior<SVGSVGElement, unknown>;
  private camera: GraphCamera;
  private simulation: d3.Simulation<QNode, QLink> | null = null;
  private nodes: QNode[] = [];
  private links: QLink[] = [];

  private nodeSel: d3.Selection<SVGGElement, QNode, SVGGElement, unknown> | null = null;
  private linkSel: d3.Selection<SVGLineElement, QLink, SVGGElement, unknown> | null = null;
  private regionSel: d3.Selection<SVGCircleElement, QNode, SVGGElement, unknown> | null = null;
  private labelSel: d3.Selection<SVGTextElement, LabelSpec, SVGGElement, unknown> | null = null;
  private selRing: d3.Selection<SVGCircleElement, unknown, null, undefined> | null = null;

  private selectedQuestionId: string | null = null;
  private focusedGroupId: string | null = null;
  private focusedSetId: string | null = null;
  private hovered: QNode | null = null;

  private width = 860;
  private height = 620;
  private resizeObserver: ResizeObserver | null = null;
  private scheduleLabels: () => void;

  constructor(
    private container: HTMLElement,
    private chapters: Chapter[],
    private topics: TopicNode[],
    private sets: ProblemSet[],
    private callbacks: QuestionGraphCallbacks
  ) {
    const rect = container.getBoundingClientRect();
    this.width = Math.max(320, rect.width || 860);
    this.height = Math.max(320, rect.height || 620);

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
      .scaleExtent([graphScaleFloor(0.28, this.width), 3.2])
      .on('zoom', (event) => {
        this.gRoot.attr('transform', event.transform.toString());
        this.scheduleLabels();
      });

    this.svg.call(this.zoomBehavior).on('dblclick.zoom', null);
    this.camera = new GraphCamera(this.svg, this.zoomBehavior, container, () => ({
      width: this.width,
      height: this.height,
    }));

    // Blank click: deselect only, the camera stays put.
    this.svg.on('click', (event) => {
      if (event.target !== this.svg.node()) return;
      if (!this.focusedGroupId && !this.selectedQuestionId) return;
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
    this.simulation?.stop();
    this.svg.interrupt();
  }

  public render(questions: QuestionItem[]): void {
    this.selectedQuestionId = null;
    this.focusedGroupId = null;
    this.focusedSetId = null;
    this.simulation?.stop();
    this.gRoot.selectAll('*').remove();

    const chapterColor = new Map(this.chapters.map((c) => [c.id, c.color]));
    const topicById = new Map(this.topics.map((t) => [t.id, t]));
    const setById = new Map(this.sets.map((s) => [s.id, s]));

    this.nodes = [];
    this.links = [];

    const years = Array.from(new Set(questions.map((q) => q.year))).sort((a, b) => b - a);
    const cols = Math.max(1, Math.min(4, Math.ceil(Math.sqrt(years.length))));
    const rows = Math.ceil(years.length / cols);
    const spacingX = 330;
    const spacingY = 300;

    const yearAnchors = new Map<number, { x: number; y: number }>();
    years.forEach((yr, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const ax = (col - (cols - 1) / 2) * spacingX;
      const ay = (row - (rows - 1) / 2) * spacingY;
      yearAnchors.set(yr, { x: ax, y: ay });
      const yrCount = questions.filter((q) => q.year === yr).length;
      this.nodes.push({
        id: `year-${yr}`,
        kind: 'year',
        groupId: `yr-${yr}`,
        label: String(yr),
        tooltipTitle: String(yr),
        tooltipMeta: `${yrCount} question${yrCount === 1 ? '' : 's'}`,
        color: YEAR_HUB,
        radius: 24,
        year: yr,
        anchorX: ax,
        anchorY: ay,
        x: ax,
        y: ay,
      });
    });

    const activeSetIds = Array.from(new Set(questions.map((q) => q.setId)));
    const setAnchors = new Map<string, { x: number; y: number }>();
    const setsByYear = d3.group(activeSetIds, (sid) => setById.get(sid)?.year ?? 2026);

    for (const [yr, sids] of setsByYear.entries()) {
      const ya = yearAnchors.get(yr) ?? { x: 0, y: 0 };
      const ringR = Math.max(74, sids.length * 8.5);
      sids.forEach((sid, idx) => {
        const s = setById.get(sid);
        if (!s) return;
        const angle = (idx / Math.max(1, sids.length)) * Math.PI * 2 + Math.PI * 0.15;
        const ax = ya.x + Math.cos(angle) * ringR;
        const ay = ya.y + Math.sin(angle) * ringR;
        setAnchors.set(sid, { x: ax, y: ay });
        const n = questions.filter((q) => q.setId === sid).length;
        this.nodes.push({
          id: `set-${sid}`,
          kind: 'set',
          groupId: `yr-${yr}`,
          setId: sid,
          label: setTag(s),
          tooltipTitle: s.title,
          tooltipMeta: `${s.course} · ${n} question${n === 1 ? '' : 's'}`,
          color: '#94a3b8',
          radius: 10,
          year: yr,
          category: s.category,
          anchorX: ax,
          anchorY: ay,
          x: ax,
          y: ay,
        });
        this.links.push({ source: `year-${yr}`, target: `set-${sid}` });
      });
    }

    questions.forEach((q, idx) => {
      const sa = setAnchors.get(q.setId) ?? { x: 0, y: 0 };
      const topic = topicById.get(q.primaryTopicId);
      const angle = (idx * 2.39996) % (Math.PI * 2);
      this.nodes.push({
        id: `q-${q.id}`,
        kind: 'question',
        groupId: `yr-${q.year}`,
        setId: q.setId,
        label: questionBadge(q),
        tooltipTitle: `${q.label}: ${q.title}`,
        tooltipMeta: `${topic?.title ?? ''}${q.marks ? ' · ' + q.marks + ' marks' : ''}`,
        color: (topic && chapterColor.get(topic.chapterId)) || '#567ea8',
        radius: q.category === 'final' ? 7.5 : 6.5,
        questionId: q.id,
        year: q.year,
        category: q.category,
        anchorX: sa.x + Math.cos(angle) * 40,
        anchorY: sa.y + Math.sin(angle) * 40,
        x: sa.x + Math.cos(angle) * 36,
        y: sa.y + Math.sin(angle) * 36,
      });
      this.links.push({ source: `set-${q.setId}`, target: `q-${q.id}` });
    });

    const regionLayer = this.gRoot.append('g').attr('class', 'g-regions');
    const linkGroup = this.gRoot.append('g').attr('class', 'g-links');
    const nodeGroup = this.gRoot.append('g').attr('class', 'g-nodes');
    const ringLayer = this.gRoot.append('g').attr('class', 'g-sel');
    const labelGroup = this.gRoot.append('g').attr('class', 'g-labels');

    const yearNodes = this.nodes.filter((n) => n.kind === 'year');
    this.regionSel = regionLayer
      .selectAll<SVGCircleElement, QNode>('circle')
      .data(yearNodes, (d) => d.id)
      .join('circle')
      .attr('class', 'g-fade')
      .attr('fill', '#e3e9f1')
      .attr('fill-opacity', 0.55);

    this.linkSel = linkGroup
      .selectAll<SVGLineElement, QLink>('line')
      .data(this.links)
      .join('line')
      .attr('class', 'g-fade')
      .attr('stroke', LINK)
      .attr('stroke-width', 1.1);

    const order = { question: 0, set: 1, year: 2 } as const;
    this.nodeSel = nodeGroup
      .selectAll<SVGGElement, QNode>('g.g-node')
      .data([...this.nodes].sort((a, b) => order[a.kind] - order[b.kind]), (d) => d.id)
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
      } else if (d.kind === 'set') {
        g.append('circle')
          .attr('class', 'g-core')
          .attr('r', d.radius)
          .attr('fill', '#ffffff')
          .attr('stroke', '#8b9ab0')
          .attr('stroke-width', 2);
      } else {
        g.append('circle')
          .attr('class', 'g-core')
          .attr('r', d.radius)
          .attr('fill', d.color)
          .attr('stroke', '#ffffff')
          .attr('stroke-width', 2.4);
      }
    });

    this.selRing = ringLayer
      .append('circle')
      .attr('fill', 'none')
      .attr('stroke', INK)
      .attr('stroke-width', 2)
      .style('opacity', 0);

    this.labelSel = labelGroup
      .selectAll<SVGTextElement, LabelSpec>('text')
      .data(this.nodes.map((n) => this.labelSpec(n, 1)))
      .join('text')
      .attr('class', 'g-label')
      .attr('fill', (_d, i) => (this.nodes[i].kind === 'question' ? '#3b4a5e' : INK))
      .style('opacity', 0);

    this.nodeSel
      .on('click', (event, d) => {
        event.stopPropagation();
        if (d.kind === 'question' && d.questionId) {
          if (d.questionId === this.selectedQuestionId) return;
          const entity: GraphEntity = { type: 'question', id: d.questionId };
          this.select(entity);
          this.callbacks.onSelect(entity);
        } else if (d.kind === 'year') {
          if (this.focusedGroupId === d.groupId && !this.selectedQuestionId && !this.focusedSetId) return;
          const entity: GraphEntity = { type: 'year', id: yearEntityId(d.year) };
          this.select(entity);
          this.callbacks.onSelect(entity);
        } else if (d.kind === 'set') {
          // A paper narrows the frame to itself; the inspector shows its year.
          if (!this.focusedGroupId) this.camera.remember();
          this.selectedQuestionId = null;
          this.focusedGroupId = d.groupId;
          this.focusedSetId = d.setId ?? null;
          this.updateHighlight();
          this.camera.frame(this.boxFor((n) => n.setId === d.setId), MAX_FRAME_SCALE);
          this.callbacks.onSelect({ type: 'year', id: yearEntityId(d.year) });
        }
      })
      .on('mouseenter', (event, d) => {
        this.hovered = d;
        this.tooltip.innerHTML = `<div><strong>${d.tooltipTitle}</strong></div><div class="graph-tooltip-sub tabular">${d.tooltipMeta}</div>`;
        this.tooltip.classList.add('visible');
        this.moveTooltip(event);
        this.updateHighlight();
      })
      .on('mousemove', (event) => this.moveTooltip(event))
      .on('mouseleave', () => {
        this.hovered = null;
        this.tooltip.classList.remove('visible');
        this.updateHighlight();
      });

    const syncDom = () => {
      this.linkSel!
        .attr('x1', (d) => (d.source as QNode).x ?? 0)
        .attr('y1', (d) => (d.source as QNode).y ?? 0)
        .attr('x2', (d) => (d.target as QNode).x ?? 0)
        .attr('y2', (d) => (d.target as QNode).y ?? 0);
      this.nodeSel!.attr('transform', (d) => `translate(${d.x ?? 0},${d.y ?? 0})`);
      this.syncRegions();
      this.syncRing();
      this.scheduleLabels();
    };

    this.simulation = d3
      .forceSimulation<QNode, QLink>(this.nodes)
      .force(
        'link',
        d3
          .forceLink<QNode, QLink>(this.links)
          .id((d) => d.id)
          .distance((l) => ((l.source as QNode).kind === 'year' ? 72 : 44))
          .strength(0.75)
      )
      .force(
        'charge',
        d3.forceManyBody<QNode>().strength((d) => (d.kind === 'year' ? -250 : d.kind === 'set' ? -110 : -45))
      )
      .force('collide', d3.forceCollide<QNode>().radius((d) => d.radius + (d.kind === 'question' ? 9 : 12)))
      .force('x', d3.forceX<QNode>((d) => d.anchorX).strength((d) => (d.kind === 'question' ? 0.25 : 0.5)))
      .force('y', d3.forceY<QNode>((d) => d.anchorY).strength((d) => (d.kind === 'question' ? 0.25 : 0.5)))
      .alphaDecay(0.05)
      .on('tick', syncDom);

    this.simulation.tick(120);
    this.simulation.stop();
    syncDom();

    const drag = d3
      .drag<SVGGElement, QNode>()
      .clickDistance(4)
      .on('drag', (event, d) => {
        const move = (n: QNode) => {
          n.x = (n.x ?? 0) + event.dx;
          n.y = (n.y ?? 0) + event.dy;
        };
        move(d);
        if (d.kind === 'year') this.nodes.forEach((n) => n !== d && n.groupId === d.groupId && move(n));
        if (d.kind === 'set') this.nodes.forEach((n) => n.kind === 'question' && n.setId === d.setId && move(n));
        syncDom();
      });
    this.nodeSel.call(drag);

    // Style before the first layout read, so nothing fades in from full opacity.
    this.updateHighlight();
    this.fitToView(false);
  }

  private syncRegions(): void {
    const reach = new Map<string, number>();
    for (const n of this.nodes) {
      if (n.kind === 'year') continue;
      const hub = this.nodes.find((h) => h.kind === 'year' && h.groupId === n.groupId);
      if (!hub) continue;
      const d = Math.hypot((n.x ?? 0) - (hub.x ?? 0), (n.y ?? 0) - (hub.y ?? 0)) + n.radius;
      reach.set(n.groupId, Math.max(reach.get(n.groupId) ?? 0, d));
    }
    this.regionSel
      ?.attr('cx', (d) => d.x ?? 0)
      .attr('cy', (d) => d.y ?? 0)
      .attr('r', (d) => (reach.get(d.groupId) ?? 40) + 18);
  }

  private syncRing(): void {
    const sel = this.selectedQuestionId ? this.nodes.find((n) => n.questionId === this.selectedQuestionId) : null;
    if (!this.selRing) return;
    if (sel) {
      this.selRing
        .attr('cx', sel.x ?? 0)
        .attr('cy', sel.y ?? 0)
        .attr('r', sel.radius + 4.5)
        .style('opacity', 1);
    } else {
      this.selRing.style('opacity', 0);
    }
  }

  private moveTooltip(event: MouseEvent): void {
    const rect = this.container.getBoundingClientRect();
    this.tooltip.style.left = `${Math.max(90, Math.min(rect.width - 90, event.clientX - rect.left))}px`;
    this.tooltip.style.top = `${Math.max(48, event.clientY - rect.top)}px`;
  }

  private isLit(d: QNode): boolean {
    if (!this.focusedGroupId) return true;
    if (d.groupId !== this.focusedGroupId) return false;
    if (this.focusedSetId && d.kind !== 'year') return d.setId === this.focusedSetId;
    return true;
  }

  private updateHighlight(): void {
    this.nodeSel?.style('opacity', (d) => (this.isLit(d) ? 1 : 0.14));
    this.regionSel?.style('opacity', (d) => (!this.focusedGroupId || d.groupId === this.focusedGroupId ? 1 : 0.35));
    this.linkSel?.style('stroke-opacity', (l) => {
      const s = l.source as QNode;
      const t = l.target as QNode;
      return this.isLit(s) && this.isLit(t) ? 0.6 : 0.06;
    });
    this.nodeSel
      ?.select<SVGElement>('.g-core')
      .attr('stroke-width', (d) =>
        d === this.hovered ? 2.6 : d.kind === 'question' ? sourceStyle(d.category ?? '', d.color).strokeWidth : d.kind === 'set' ? 2 : 2.4
      );
    this.syncRing();
    this.scheduleLabels();
  }

  private labelSpec(n: QNode, k: number): LabelSpec {
    const lit = this.isLit(n);
    const focused = !!this.focusedGroupId && lit;
    let priority = 0;
    if (n.questionId && n.questionId === this.selectedQuestionId) priority = 1000;
    else if (n === this.hovered) priority = 900;
    else if (n.kind === 'year') priority = lit ? 500 : 60;
    else if (!lit) priority = 0;
    else if (n.kind === 'set') priority = focused || k >= 0.5 ? 300 : 0;
    else if (focused && k >= 0.7) priority = 200;
    else if (k >= 1.15) priority = 80;

    return {
      key: n.id,
      x: n.x ?? 0,
      y: n.y ?? 0,
      r: n.radius,
      text: n.label,
      px: n.kind === 'year' ? 14 : n.kind === 'set' ? 11.5 : 10.5,
      weight: n.kind === 'question' ? 600 : 700,
      side: n.kind === 'year' ? 'above' : 'below',
      priority,
      alpha: n.kind === 'year' && !lit ? 0.4 : 1,
    };
  }

  private layoutLabels(): void {
    if (!this.labelSel) return;
    const t = this.camera.current();
    this.labelSel.data(this.nodes.map((n) => this.labelSpec(n, t.k)));
    placeLabels(this.labelSel, t, this.camera.viewport());
  }

  private boxFor(pred: (n: QNode) => boolean) {
    return boxOf(
      this.nodes.filter(pred).map((n) => ({ x: n.x ?? 0, y: n.y ?? 0, r: n.radius + (n.kind === 'year' ? 30 : 18) })),
      16
    );
  }

  public select(entity: GraphEntity | null, opts: SelectOptions = {}): void {
    const mode = opts.camera ?? 'frame';
    let group: string | null = null;
    let qid: string | null = null;
    if (entity?.type === 'year') {
      group = `yr-${entity.id.replace('year-', '')}`;
    } else if (entity?.type === 'question') {
      const n = this.nodes.find((x) => x.questionId === entity.id);
      if (n) {
        group = n.groupId;
        qid = entity.id;
      }
    }
    if (group && !this.nodes.some((n) => n.groupId === group)) group = null;

    const had = !!this.focusedGroupId;
    this.focusedSetId = null;
    if (!group) {
      this.focusedGroupId = null;
      this.selectedQuestionId = null;
      this.updateHighlight();
      if (mode === 'restore') {
        if (!this.camera.restore()) this.fitToView(true);
      } else {
        this.camera.forget();
      }
      return;
    }
    if (!had && mode === 'frame') this.camera.remember();
    this.focusedGroupId = group;
    this.selectedQuestionId = qid;
    this.updateHighlight();
    if (mode === 'frame' || mode === 'instant') {
      this.camera.frame(this.boxFor((n) => n.groupId === group), MAX_FRAME_SCALE, { instant: mode === 'instant' });
    }
  }

  /** Mark a question (e.g. picked from the inspector's sibling list) without moving the camera. */
  public setSelectedQuestion(questionId: string | null): void {
    const n = questionId ? this.nodes.find((x) => x.questionId === questionId) : null;
    this.selectedQuestionId = n ? questionId : null;
    if (n) this.focusedGroupId = n.groupId;
    this.focusedSetId = null;
    this.updateHighlight();
  }

  public fitToView(animate = true): void {
    const box = this.boxFor(() => true);
    if (!box) return;
    // Room for the soft year discs around each cluster.
    box.minX -= 20;
    box.maxX += 20;
    box.minY -= 20;
    box.maxY += 20;
    this.camera.forget();
    this.camera.moveTo(this.camera.fit(box, 1.2), !animate);
  }
}
