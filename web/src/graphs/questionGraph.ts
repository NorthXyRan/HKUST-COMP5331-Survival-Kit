import * as d3 from 'd3';
import type { Chapter, ProblemSet, QuestionItem, TopicNode } from '../types/course';
import { graphScaleFloor } from '../components/viewport';

export type QuestionGraphMode = 'year' | 'topic';

interface QGraphNode extends d3.SimulationNodeDatum {
  id: string;
  kind: 'year' | 'set' | 'topic' | 'question';
  groupId: string;
  label: string;
  tooltipTitle: string;
  tooltipMeta: string;
  baseColor: string;
  fillColor: string;
  strokeColor: string;
  radius: number;
  questionId?: string;
  topicId?: string;
  category?: string;
  anchorX: number;
  anchorY: number;
}

interface QGraphLink extends d3.SimulationLinkDatum<QGraphNode> {
  source: string | QGraphNode;
  target: string | QGraphNode;
  primary: boolean;
}

export interface QuestionGraphCallbacks {
  onSelectQuestion: (questionId: string) => void;
  onSelectTopic?: (topicId: string) => void;
}

function mixWithWhite(hex: string, ratio: number): string {
  return d3.interpolateRgb('#ffffff', hex)(Math.max(0, Math.min(1, ratio)));
}

export class QuestionGraphRenderer {
  private svg: d3.Selection<SVGSVGElement, unknown, null, undefined>;
  private gRoot: d3.Selection<SVGGElement, unknown, null, undefined>;
  private tooltip: HTMLDivElement;
  private zoomBehavior: d3.ZoomBehavior<SVGSVGElement, unknown>;
  private simulation: d3.Simulation<QGraphNode, QGraphLink> | null = null;
  private nodes: QGraphNode[] = [];
  private links: QGraphLink[] = [];

  private selectedQuestionId: string | null = null;
  private focusedGroupId: string | null = null;
  private overviewScale = 0.72;
  private currentScale = 0.72;
  private isProgrammaticZoom = false;

  private width = 860;
  private height = 620;
  private resizeObserver: ResizeObserver | null = null;

  constructor(
    private container: HTMLElement,
    private chapters: Chapter[],
    private topics: TopicNode[],
    private sets: ProblemSet[],
    private callbacks: QuestionGraphCallbacks
  ) {
    const rect = container.getBoundingClientRect();
    this.width = Math.max(360, rect.width || 860);
    this.height = Math.max(360, rect.height || 620);

    this.svg = d3
      .select(container)
      .append('svg')
      .attr('class', 'graph-svg')
      .attr('viewBox', `0 0 ${this.width} ${this.height}`);

    this.tooltip = document.createElement('div');
    this.tooltip.className = 'graph-tooltip';
    container.appendChild(this.tooltip);

    this.gRoot = this.svg.append('g');
    this.zoomBehavior = d3
      .zoom<SVGSVGElement, unknown>()
      .scaleExtent([graphScaleFloor(0.28, this.width), 3.2])
      .on('zoom', (event) => {
        this.gRoot.attr('transform', event.transform.toString());
        const prev = this.currentScale;
        this.currentScale = event.transform.k;
        if (!this.isProgrammaticZoom && event.sourceEvent) {
          if (
            this.focusedGroupId &&
            this.currentScale < prev &&
            this.currentScale <= this.overviewScale * 1.24
          ) {
            this.focusedGroupId = null;
          }
          this.updateLabelVisibility();
        }
      });

    this.svg.call(this.zoomBehavior);
    this.svg.on('click', (event) => {
      if (event.target === this.svg.node() && this.focusedGroupId) {
        this.focusedGroupId = null;
        this.fitToView(true);
        this.updateLabelVisibility();
      }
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
          const svgNode = this.svg.node();
          if (svgNode && !this.isProgrammaticZoom) {
            const cur = d3.zoomTransform(svgNode);
            this.isProgrammaticZoom = true;
            this.svg.call(
              this.zoomBehavior.transform,
              d3.zoomIdentity.translate(cur.x + dx, cur.y + dy).scale(cur.k)
            );
            this.isProgrammaticZoom = false;
          }
        });
      });
      this.resizeObserver.observe(container);
    }
  }

  public destroy(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.simulation?.stop();
  }

  public render(
    mode: QuestionGraphMode,
    questions: QuestionItem[],
    selectedQuestionId: string | null
  ): void {
    this.selectedQuestionId = selectedQuestionId;
    this.focusedGroupId = null;
    if (this.simulation) {
      this.simulation.stop();
    }
    this.gRoot.selectAll('*').remove();

    const chapterColor = new Map(this.chapters.map((c) => [c.id, c.color]));
    const topicById = new Map(this.topics.map((t) => [t.id, t]));
    const setById = new Map(this.sets.map((s) => [s.id, s]));

    this.nodes = [];
    this.links = [];

    if (mode === 'year') {
      const years = Array.from(new Set(questions.map((q) => q.year))).sort((a, b) => b - a);
      const cols = Math.max(2, Math.min(4, Math.ceil(Math.sqrt(years.length))));
      const spacingX = 310;
      const spacingY = 280;

      const yearAnchors = new Map<number, { x: number; y: number }>();
      years.forEach((yr, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const ax = (col - (cols - 1) / 2) * spacingX + this.width / 2;
        const ay = (row - (Math.ceil(years.length / cols) - 1) / 2) * spacingY + this.height / 2;
        yearAnchors.set(yr, { x: ax, y: ay });
        const yrCount = questions.filter((q) => q.year === yr).length;
        this.nodes.push({
          id: `year-${yr}`,
          kind: 'year',
          groupId: `year-${yr}`,
          label: String(yr),
          tooltipTitle: `${yr} Academic Year`,
          tooltipMeta: `${yrCount} indexed questions · Click to zoom in`,
          baseColor: '#567ea8',
          fillColor: '#6e849c',
          strokeColor: '#ffffff',
          radius: 24,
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
        const ya = yearAnchors.get(yr) || { x: this.width / 2, y: this.height / 2 };
        sids.forEach((sid, idx) => {
          const s = setById.get(sid);
          if (!s) return;
          const angle = (idx / Math.max(1, sids.length)) * Math.PI * 2 + Math.PI * 0.15;
          const ax = ya.x + Math.cos(angle) * 76;
          const ay = ya.y + Math.sin(angle) * 76;
          setAnchors.set(sid, { x: ax, y: ay });
          const sColor =
            s.category === 'final'
              ? '#567ea8'
              : s.category === 'inclass'
                ? '#679186'
                : s.category === 'homework'
                  ? '#967aa8'
                  : '#937162';
          this.nodes.push({
            id: `set-${sid}`,
            kind: 'set',
            groupId: `year-${yr}`,
            label: s.shortTitle,
            tooltipTitle: s.title,
            tooltipMeta: `${s.course} · Click to zoom into paper`,
            baseColor: sColor,
            fillColor: mixWithWhite(sColor, 0.2),
            strokeColor: sColor,
            radius: 13,
            category: s.category,
            anchorX: ax,
            anchorY: ay,
            x: ax,
            y: ay,
          });
          this.links.push({
            source: `year-${yr}`,
            target: `set-${sid}`,
            primary: true,
          });
        });
      }

      questions.forEach((q, idx) => {
        const sa = setAnchors.get(q.setId) || { x: this.width / 2, y: this.height / 2 };
        const topic = topicById.get(q.primaryTopicId);
        const qColor = topic ? chapterColor.get(topic.chapterId) || '#567ea8' : '#567ea8';
        const angle = (idx * 2.39996) % (Math.PI * 2);
        this.nodes.push({
          id: `q-${q.id}`,
          kind: 'question',
          groupId: `year-${q.year}`,
          label: q.code,
          tooltipTitle: `${q.label}: ${q.title}`,
          tooltipMeta: `${topic?.title ?? ''}${q.marks ? ' · ' + q.marks + ' marks' : ''} · PDF p.${q.questionStartPage}`,
          baseColor: qColor,
          fillColor: q.category === 'final' ? qColor : mixWithWhite(qColor, 0.22),
          strokeColor: q.category === 'final' ? '#ffffff' : qColor,
          radius: q.category === 'final' ? 8.5 : 7,
          questionId: q.id,
          category: q.category,
          anchorX: sa.x + Math.cos(angle) * 42,
          anchorY: sa.y + Math.sin(angle) * 42,
          x: sa.x + Math.cos(angle) * 38,
          y: sa.y + Math.sin(angle) * 38,
        });
        this.links.push({
          source: `set-${q.setId}`,
          target: `q-${q.id}`,
          primary: true,
        });
      });
    } else {
      const usedTopicIds = new Set<string>(questions.map((q) => q.primaryTopicId));
      const activeTopics = this.topics.filter((t) => usedTopicIds.has(t.id));
      const cols = Math.max(3, Math.ceil(Math.sqrt(activeTopics.length)));
      const spacingX = 255;
      const spacingY = 235;

      const topicAnchors = new Map<string, { x: number; y: number }>();
      activeTopics.forEach((t, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const ax = (col - (cols - 1) / 2) * spacingX + this.width / 2;
        const ay =
          (row - (Math.ceil(activeTopics.length / cols) - 1) / 2) * spacingY + this.height / 2;
        topicAnchors.set(t.id, { x: ax, y: ay });
        const count = questions.filter((q) => q.primaryTopicId === t.id).length;
        const baseHex = chapterColor.get(t.chapterId) || '#567ea8';
        this.nodes.push({
          id: `topic-${t.id}`,
          kind: 'topic',
          groupId: `topic-${t.id}`,
          label: t.title.length > 25 ? `${t.title.slice(0, 23)}...` : t.title,
          tooltipTitle: t.title,
          tooltipMeta: `${count} primary questions · Click to zoom cluster`,
          baseColor: baseHex,
          fillColor: baseHex,
          strokeColor: '#ffffff',
          radius: Math.min(27, 16 + Math.sqrt(count) * 2.6),
          topicId: t.id,
          anchorX: ax,
          anchorY: ay,
          x: ax,
          y: ay,
        });
      });

      const qByTopic = d3.group(questions, (q) => q.primaryTopicId);
      for (const [tid, tqs] of qByTopic.entries()) {
        const ta = topicAnchors.get(tid) || { x: this.width / 2, y: this.height / 2 };
        const topic = topicById.get(tid);
        const qColor = topic ? chapterColor.get(topic.chapterId) || '#567ea8' : '#567ea8';
        tqs.forEach((q, idx) => {
          // Keep top title arc above topic hub clear!
          const angle =
            tqs.length === 1
              ? Math.PI * 0.5
              : Math.PI * 0.12 + (idx / Math.max(1, tqs.length - 1)) * Math.PI * 0.76;
          const rDist = 56 + (idx % 2) * 18;
          this.nodes.push({
            id: `q-${q.id}`,
            kind: 'question',
            groupId: `topic-${tid}`,
            label: q.label.replace(' Final ', ' ').replace('20', ''),
            tooltipTitle: `${q.label}: ${q.title}`,
            tooltipMeta: `${q.semester}${q.marks ? ' · ' + q.marks + ' marks' : ''} · PDF p.${q.questionStartPage}`,
            baseColor: qColor,
            fillColor: q.category === 'final' ? qColor : mixWithWhite(qColor, 0.22),
            strokeColor: q.category === 'final' ? '#ffffff' : qColor,
            radius: q.category === 'final' ? 8.5 : 7,
            questionId: q.id,
            category: q.category,
            anchorX: ta.x + Math.cos(angle) * rDist,
            anchorY: ta.y + Math.sin(angle) * rDist,
            x: ta.x + Math.cos(angle) * rDist,
            y: ta.y + Math.sin(angle) * rDist,
          });
          this.links.push({
            source: `topic-${tid}`,
            target: `q-${q.id}`,
            primary: true,
          });
        });
      }
    }

    // Layered Z-order: links -> child nodes -> hub nodes -> child labels -> hub titles on top!
    const linkGroup = this.gRoot.append('g').attr('class', 'qg-links');
    const childNodeGroup = this.gRoot.append('g').attr('class', 'qg-child-nodes');
    const hubNodeGroup = this.gRoot.append('g').attr('class', 'qg-hub-nodes');
    const childLabelGroup = this.gRoot.append('g').attr('class', 'qg-child-labels');
    const hubLabelGroup = this.gRoot.append('g').attr('class', 'qg-hub-labels');

    const isHub = (n: QGraphNode) => n.kind === 'year' || n.kind === 'topic';
    const childNodes = this.nodes.filter((n) => !isHub(n));
    const hubNodes = this.nodes.filter(isHub);

    const linkEls = linkGroup
      .selectAll<SVGLineElement, QGraphLink>('line')
      .data(this.links)
      .join('line')
      .attr('stroke', '#cbd5e1')
      .attr('stroke-width', 1.15)
      .attr('stroke-opacity', 0.6);

    const childEls = childNodeGroup
      .selectAll<SVGGElement, QGraphNode>('g.qg-node')
      .data(childNodes, (d) => d.id)
      .join('g')
      .attr('class', 'qg-node')
      .attr('cursor', 'pointer');

    const hubEls = hubNodeGroup
      .selectAll<SVGGElement, QGraphNode>('g.qg-node')
      .data(hubNodes, (d) => d.id)
      .join('g')
      .attr('class', 'qg-node')
      .attr('cursor', 'pointer');

    const drawCore = (sel: d3.Selection<SVGGElement, QGraphNode, SVGGElement, unknown>) => {
      sel
        .append('circle')
        .attr('class', 'qg-core')
        .attr('r', (d) => d.radius)
        .attr('fill', (d) => d.fillColor)
        .attr('stroke', (d) =>
          d.questionId && d.questionId === this.selectedQuestionId ? '#0f172a' : d.strokeColor
        )
        .attr('stroke-width', (d) =>
          d.questionId && d.questionId === this.selectedQuestionId ? 3.2 : 2
        )
        .attr('stroke-dasharray', (d) => (d.category === 'sister-exam' ? '3 2' : null));
    };
    drawCore(childEls);
    drawCore(hubEls);

    const childLabels = childLabelGroup
      .selectAll<SVGTextElement, QGraphNode>('text.qg-label')
      .data(childNodes, (d) => d.id)
      .join('text')
      .attr('class', 'qg-label')
      .attr('text-anchor', 'middle')
      .attr('font-size', (d) => (d.kind === 'set' ? 10.5 : 9))
      .attr('font-weight', (d) => (d.kind === 'set' ? 700 : 600))
      .attr('fill', '#334155')
      .attr('paint-order', 'stroke')
      .attr('stroke', '#ffffff')
      .attr('stroke-width', 3)
      .attr('pointer-events', 'none')
      .text((d) => d.label);

    const hubLabels = hubLabelGroup
      .selectAll<SVGTextElement, QGraphNode>('text.qg-hub-label')
      .data(hubNodes, (d) => d.id)
      .join('text')
      .attr('class', 'qg-hub-label')
      .attr('text-anchor', 'middle')
      .attr('font-size', (d) => (d.kind === 'year' ? 14.5 : 12.5))
      .attr('font-weight', 700)
      .attr('fill', '#0f172a')
      .attr('paint-order', 'stroke')
      .attr('stroke', '#ffffff')
      .attr('stroke-width', 3.8)
      .attr('pointer-events', 'none')
      .text((d) => d.label);

    const bindEvents = (sel: d3.Selection<SVGGElement, QGraphNode, SVGGElement, unknown>) => {
      sel
        .on('click', (event, d) => {
          event.stopPropagation();
          if (d.kind === 'question' && d.questionId) {
            this.setSelectedQuestion(d.questionId);
            this.callbacks.onSelectQuestion(d.questionId);
          } else if (d.kind === 'year' || d.kind === 'topic' || d.kind === 'set') {
            if (this.focusedGroupId === d.groupId && d.kind !== 'set') {
              this.focusedGroupId = null;
              this.fitToView(true);
            } else {
              this.zoomToGroup(d.groupId);
            }
          }
        })
        .on('mouseenter', (event, d) => {
          this.tooltip.innerHTML = `
            <div><strong>${d.tooltipTitle}</strong></div>
            <div class="graph-tooltip-sub tabular">${d.tooltipMeta}</div>
          `;
          this.tooltip.classList.add('visible');
          const rect = this.container.getBoundingClientRect();
          this.tooltip.style.left = `${Math.max(90, Math.min(rect.width - 90, event.clientX - rect.left))}px`;
          this.tooltip.style.top = `${Math.max(48, event.clientY - rect.top)}px`;
        })
        .on('mousemove', (event) => {
          const rect = this.container.getBoundingClientRect();
          this.tooltip.style.left = `${Math.max(90, Math.min(rect.width - 90, event.clientX - rect.left))}px`;
          this.tooltip.style.top = `${Math.max(48, event.clientY - rect.top)}px`;
        })
        .on('mouseleave', () => {
          this.tooltip.classList.remove('visible');
        });
    };
    bindEvents(childEls);
    bindEvents(hubEls);

    const syncDom = () => {
      linkEls
        .attr('x1', (d) => (d.source as QGraphNode).x ?? 0)
        .attr('y1', (d) => (d.source as QGraphNode).y ?? 0)
        .attr('x2', (d) => (d.target as QGraphNode).x ?? 0)
        .attr('y2', (d) => (d.target as QGraphNode).y ?? 0);
      childEls.attr('transform', (d) => `translate(${d.x ?? 0},${d.y ?? 0})`);
      hubEls.attr('transform', (d) => `translate(${d.x ?? 0},${d.y ?? 0})`);
      childLabels
        .attr('x', (d) => d.x ?? 0)
        .attr('y', (d) => (d.y ?? 0) + d.radius + 12);
      hubLabels
        .attr('x', (d) => d.x ?? 0)
        .attr('y', (d) => (d.y ?? 0) - (d.radius + 10));
    };

    this.simulation = d3
      .forceSimulation<QGraphNode, QGraphLink>(this.nodes)
      .force(
        'link',
        d3
          .forceLink<QGraphNode, QGraphLink>(this.links)
          .id((d) => d.id)
          .distance((l) => ((l.source as QGraphNode).kind === 'year' ? 72 : 48))
          .strength(0.75)
      )
      .force(
        'charge',
        d3.forceManyBody<QGraphNode>().strength((d) =>
          isHub(d) ? -250 : d.kind === 'set' ? -110 : -45
        )
      )
      .force('collide', d3.forceCollide<QGraphNode>().radius((d) => d.radius + 10))
      .force(
        'x',
        d3.forceX<QGraphNode>((d) => d.anchorX).strength((d) => (d.kind === 'question' ? 0.25 : 0.5))
      )
      .force(
        'y',
        d3.forceY<QGraphNode>((d) => d.anchorY).strength((d) => (d.kind === 'question' ? 0.25 : 0.5))
      )
      .alphaDecay(0.05)
      .on('tick', syncDom);

    this.simulation.tick(110);
    this.simulation.stop();
    syncDom();

    setTimeout(() => {
      this.fitToView(false);
      this.updateLabelVisibility();
    }, 20);
  }

  private zoomToGroup(groupId: string): void {
    this.focusedGroupId = groupId;
    const members = this.nodes.filter((n) => n.groupId === groupId);
    if (members.length === 0) return;

    const xs = members.map((n) => n.x ?? 0);
    const ys = members.map((n) => n.y ?? 0);
    const minX = Math.min(...xs) - 85;
    const maxX = Math.max(...xs) + 85;
    const minY = Math.min(...ys) - 85;
    const maxY = Math.max(...ys) + 85;
    const bw = Math.max(160, maxX - minX);
    const bh = Math.max(160, maxY - minY);
    const scale = Math.min(2.3, Math.max(1.38, 0.85 * Math.min(this.width / bw, this.height / bh)));
    const tx = this.width / 2 - ((minX + maxX) / 2) * scale;
    const ty = this.height / 2 - ((minY + maxY) / 2) * scale;

    this.isProgrammaticZoom = true;
    this.svg
      .transition()
      .duration(440)
      .ease(d3.easeCubicOut)
      .call(this.zoomBehavior.transform, d3.zoomIdentity.translate(tx, ty).scale(scale))
      .on('end interrupt', () => {
        this.isProgrammaticZoom = false;
        this.updateLabelVisibility();
      });
    this.updateLabelVisibility();
  }

  private updateLabelVisibility(): void {
    const detailZoomed = this.currentScale >= this.overviewScale * 1.42;
    const fg = this.focusedGroupId;

    this.gRoot
      .selectAll<SVGGElement, QGraphNode>('g.qg-node')
      .attr('opacity', (d) => (fg && d.groupId !== fg ? 0.16 : 1));

    this.gRoot
      .selectAll<SVGTextElement, QGraphNode>('text.qg-hub-label')
      .attr('opacity', (d) => (fg && d.groupId !== fg ? 0.16 : 1));

    this.gRoot
      .selectAll<SVGTextElement, QGraphNode>('text.qg-label')
      .attr('opacity', (d) => {
        if (d.kind === 'set') return fg && d.groupId !== fg ? 0.16 : 1;
        if (d.questionId && d.questionId === this.selectedQuestionId) return 1;
        if (fg && d.groupId === fg) return 1;
        if (!fg && detailZoomed) return 1;
        return 0;
      });
  }

  public setSelectedQuestion(questionId: string | null): void {
    this.selectedQuestionId = questionId;
    this.gRoot
      .selectAll<SVGGElement, QGraphNode>('g.qg-node')
      .select('.qg-core')
      .attr('stroke', (d) =>
        d.questionId && d.questionId === questionId ? '#0f172a' : d.strokeColor
      )
      .attr('stroke-width', (d) =>
        d.questionId && d.questionId === questionId ? 3.4 : 2
      );
    this.updateLabelVisibility();
  }

  public fitToView(animate = true): void {
    if (this.nodes.length === 0) return;
    const xs = this.nodes.map((n) => n.x ?? 0);
    const ys = this.nodes.map((n) => n.y ?? 0);
    const minX = Math.min(...xs) - 85;
    const maxX = Math.max(...xs) + 85;
    const minY = Math.min(...ys) - 80;
    const maxY = Math.max(...ys) + 80;
    const bw = Math.max(150, maxX - minX);
    const bh = Math.max(150, maxY - minY);
    const scale = Math.min(1.2, Math.max(graphScaleFloor(0.32, this.width), 0.9 * Math.min(this.width / bw, this.height / bh)));
    this.overviewScale = scale;

    const tx = this.width / 2 - ((minX + maxX) / 2) * scale;
    const ty = this.height / 2 - ((minY + maxY) / 2) * scale;
    const transform = d3.zoomIdentity.translate(tx, ty).scale(scale);

    this.isProgrammaticZoom = true;
    if (animate) {
      this.svg
        .transition()
        .duration(380)
        .ease(d3.easeCubicOut)
        .call(this.zoomBehavior.transform, transform)
        .on('end interrupt', () => {
          this.isProgrammaticZoom = false;
          this.updateLabelVisibility();
        });
    } else {
      this.svg.call(this.zoomBehavior.transform, transform);
      this.isProgrammaticZoom = false;
    }
  }
}
