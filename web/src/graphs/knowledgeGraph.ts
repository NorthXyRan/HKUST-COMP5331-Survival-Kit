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
  sourceGlyph,
  sourceStyle,
  type GraphEntity,
  type LabelSpec,
  type Pt,
  type SelectOptions,
} from './graphKit';

interface SimNode extends d3.SimulationNodeDatum {
  id: string;
  nodeType: 'chapter' | 'topic';
  chapterId: string;
  title: string;
  shortLabel: string;
  metaText: string;
  baseColor: string;
  radius: number;
  heatScore: number;
  yearHits: number;
  isCrossMethod: boolean;
  userPinned: boolean;
  anchorX: number;
  anchorY: number;
}

interface SimLink extends d3.SimulationLinkDatum<SimNode> {
  source: string | SimNode;
  target: string | SimNode;
  kind: 'hierarchy' | 'bridge-chapter' | 'prerequisite' | 'extends' | 'contrasts' | 'cross-method';
  label: string;
}

interface QuestionSatellite {
  id: string;
  questionId: string;
  topicId: string;
  shortCode: string;
  fullTitle: string;
  metaText: string;
  category: string;
  color: string;
  originX: number;
  originY: number;
  x: number;
  y: number;
}

export interface KnowledgeGraphCallbacks {
  onSelectNode: (id: string | null, nodeType: 'chapter' | 'topic' | null) => void;
  onSelectQuestion: (questionId: string, parentTopicId: string) => void;
}

const INK = '#0f172a';
const LINK = '#c3ccd8';
const MAX_FRAME_SCALE = 1.6;
const SAT_R = 7;

function linkEnd(v: string | SimNode): string {
  return typeof v === 'string' ? v : v.id;
}

export class KnowledgeGraphRenderer {
  private svg: d3.Selection<SVGSVGElement, unknown, null, undefined>;
  private gRoot: d3.Selection<SVGGElement, unknown, null, undefined>;

  // Bottom-to-top painter layers
  private gRegions!: d3.Selection<SVGGElement, unknown, null, undefined>;
  private gLinks!: d3.Selection<SVGGElement, unknown, null, undefined>;
  private gQuestionLinks!: d3.Selection<SVGGElement, unknown, null, undefined>;
  private gTopicNodes!: d3.Selection<SVGGElement, unknown, null, undefined>;
  private gChapterNodes!: d3.Selection<SVGGElement, unknown, null, undefined>;
  private gQuestionNodes!: d3.Selection<SVGGElement, unknown, null, undefined>;
  private gLabels!: d3.Selection<SVGGElement, unknown, null, undefined>;

  private labelSel: d3.Selection<SVGTextElement, LabelSpec, SVGGElement, unknown> | null = null;
  private regionSel: d3.Selection<SVGCircleElement, SimNode, SVGGElement, unknown> | null = null;

  private tooltip: HTMLDivElement;
  private zoomBehavior: d3.ZoomBehavior<SVGSVGElement, unknown>;
  private camera: GraphCamera;
  private simulation: d3.Simulation<SimNode, SimLink> | null = null;
  private nodes: SimNode[] = [];
  private links: SimLink[] = [];
  private activeSatellites: QuestionSatellite[] = [];

  private selectedId: string | null = null;
  private selectedQuestionId: string | null = null;
  private focusedChapterId: string | null = null;
  private filterChapterId: string | null = null;
  private hoveredId: string | null = null;
  private showTopicQuestions = true;

  private width = 960;
  private height = 680;
  private resizeObserver: ResizeObserver | null = null;
  private scheduleLabels: () => void;

  constructor(
    private container: HTMLElement,
    private chapters: Chapter[],
    private topics: TopicNode[],
    private edges: TopicEdge[],
    private questionsByTopic: Map<string, QuestionItem[]>,
    private callbacks: KnowledgeGraphCallbacks
  ) {
    const rect = container.getBoundingClientRect();
    this.width = Math.max(320, rect.width || 960);
    this.height = Math.max(320, rect.height || 680);

    this.svg = d3
      .select(container)
      .append('svg')
      .attr('class', 'graph-svg')
      .attr('viewBox', `0 0 ${this.width} ${this.height}`);

    this.tooltip = document.createElement('div');
    this.tooltip.className = 'graph-tooltip';
    container.appendChild(this.tooltip);

    this.gRoot = this.svg.append('g');
    this.initLayers();
    this.scheduleLabels = rafThrottle(() => this.layoutLabels());

    this.zoomBehavior = d3
      .zoom<SVGSVGElement, unknown>()
      .scaleExtent([graphScaleFloor(0.3, this.width), 3.4])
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
      if (event.target !== this.svg.node() || !this.selectedId) return;
      this.select(null, { camera: 'none' });
      this.callbacks.onSelectNode(null, null);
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

  private initLayers(): void {
    this.gRoot.selectAll('*').remove();
    this.gRegions = this.gRoot.append('g').attr('class', 'kg-layer-regions');
    this.gLinks = this.gRoot.append('g').attr('class', 'kg-layer-links');
    this.gQuestionLinks = this.gRoot.append('g').attr('class', 'kg-layer-qlinks');
    this.gTopicNodes = this.gRoot.append('g').attr('class', 'kg-layer-topics');
    this.gChapterNodes = this.gRoot.append('g').attr('class', 'kg-layer-chapters');
    this.gQuestionNodes = this.gRoot.append('g').attr('class', 'kg-layer-questions');
    this.gLabels = this.gRoot.append('g').attr('class', 'kg-layer-labels');
  }

  public setShowTopicQuestions(enabled: boolean): void {
    this.showTopicQuestions = enabled;
    this.renderQuestionSatellites();
  }

  public setHighlightedQuestion(questionId: string | null): void {
    this.selectedQuestionId = questionId;
    this.gQuestionNodes
      .selectAll<SVGGElement, QuestionSatellite>('g.q-sat')
      .select('.q-sat-shape')
      .attr('stroke', (d) => (d.questionId === questionId ? INK : sourceStyle(d.category, d.color).stroke))
      .attr('stroke-width', (d) =>
        d.questionId === questionId ? 2.6 : sourceStyle(d.category, d.color).strokeWidth
      );
  }

  public render(filterChapterId: string, highFreqOnly: boolean, showQuestions = true): void {
    this.showTopicQuestions = showQuestions;
    if (this.simulation) {
      this.simulation.stop();
    }
    this.initLayers();
    this.selectedId = null;
    this.selectedQuestionId = null;
    this.activeSatellites = [];

    const activeChapters = this.chapters.filter(
      (c) => filterChapterId === 'all' || c.id === filterChapterId
    );
    const activeChapterIds = new Set(activeChapters.map((c) => c.id));

    const visibleTopics = this.topics.filter((t) => {
      if (!activeChapterIds.has(t.chapterId)) return false;
      if (highFreqOnly && t.stats.finalYears.length < 3) return false;
      return true;
    });

    const visibleChapters = activeChapters.filter(
      (c) => visibleTopics.some((t) => t.chapterId === c.id) || filterChapterId === c.id
    );

    this.filterChapterId = filterChapterId !== 'all' ? filterChapterId : null;
    this.focusedChapterId = this.filterChapterId;

    const chapterById = new Map(this.chapters.map((c) => [c.id, c]));
    const cx = this.width / 2;
    const cy = this.height / 2;

    const chapterAnchors = new Map<string, { x: number; y: number }>();
    visibleChapters.forEach((ch) => {
      const x = visibleChapters.length === 1 ? cx : cx + ch.gridX;
      const y = visibleChapters.length === 1 ? cy : cy + ch.gridY;
      chapterAnchors.set(ch.id, { x, y });
    });

    this.nodes = [];
    for (const ch of visibleChapters) {
      const anchor = chapterAnchors.get(ch.id) || { x: cx, y: cy };
      const r = 30 + Math.min(8, Math.sqrt(ch.stats.finalQuestionCount) * 1.4);
      this.nodes.push({
        id: ch.id,
        nodeType: 'chapter',
        chapterId: ch.id,
        title: `${ch.code} · ${ch.title}`,
        shortLabel: ch.shortTitle,
        metaText: `${ch.stats.topicCount} topics · ${ch.stats.finalQuestionCount} final questions (${ch.stats.finalTotalMarks} marks)`,
        baseColor: ch.color,
        radius: r,
        heatScore: 1,
        yearHits: ch.stats.finalQuestionCount,
        isCrossMethod: false,
        userPinned: false,
        anchorX: anchor.x,
        anchorY: anchor.y,
        x: anchor.x,
        y: anchor.y,
      });
    }

    const topicsByChapter = d3.group(visibleTopics, (t) => t.chapterId);
    const bridgeCorridorCounts = new Map<string, number>();

    for (const [cid, chTopics] of topicsByChapter.entries()) {
      const chAnchor = chapterAnchors.get(cid) || { x: cx, y: cy };
      const chColor = chapterById.get(cid)?.color || '#679186';
      const localTopics = chTopics.filter((t) => t.kind !== 'cross-method');
      const bridgeTopics = chTopics.filter((t) => t.kind === 'cross-method');

      localTopics.forEach((t, idx) => {
        // Fan topics over the lower arc so the chapter title above the sphere stays clear.
        const n = localTopics.length;
        const startAngle = Math.PI * 0.14;
        const endAngle = Math.PI * 0.86;
        const angle =
          n === 1 ? Math.PI * 0.5 : startAngle + (idx / Math.max(1, n - 1)) * (endAngle - startAngle);
        const orbitR = 90 + (idx % 2) * 18;
        const ax = chAnchor.x + Math.cos(angle) * orbitR;
        const ay = chAnchor.y + Math.sin(angle) * orbitR;
        const yearHits = t.stats.finalYears.length;
        const r = 9 + t.stats.heatScore * 6;

        const cleanShort =
          t.title.replace(/\s*\(.*?\)/g, '').split(':')[0].split('&')[0].trim() || t.title;

        this.nodes.push({
          id: t.id,
          nodeType: 'topic',
          chapterId: cid,
          title: t.title,
          shortLabel: cleanShort.length > 26 ? `${cleanShort.slice(0, 24)}…` : cleanShort,
          metaText:
            yearHits > 0
              ? `Tested in ${yearHits}/${FINAL_COUNT} finals (${t.stats.finalMarks} marks) · ${t.stats.totalQuestions} questions`
              : `${t.stats.totalQuestions} homework / in-class questions`,
          baseColor: chColor,
          radius: r,
          heatScore: t.stats.heatScore,
          yearHits,
          isCrossMethod: false,
          userPinned: false,
          anchorX: ax,
          anchorY: ay,
          x: ax,
          y: ay,
        });
      });

      bridgeTopics.forEach((t) => {
        const targets = (t.bridgeTargets || [cid]).filter((tc) => chapterAnchors.has(tc));
        let bx = chAnchor.x;
        let by = chAnchor.y + 108;
        if (targets.length >= 2) {
          bx = d3.mean(targets, (tc) => chapterAnchors.get(tc)!.x) ?? chAnchor.x;
          by = d3.mean(targets, (tc) => chapterAnchors.get(tc)!.y) ?? chAnchor.y;
          const key = [...targets].sort().join('-');
          const seen = bridgeCorridorCounts.get(key) ?? 0;
          bridgeCorridorCounts.set(key, seen + 1);
          if (seen > 0) {
            bx += seen * 52;
            by += (seen % 2 === 0 ? -1 : 1) * 30;
          }
        }
        const yearHits = t.stats.finalYears.length;
        this.nodes.push({
          id: t.id,
          nodeType: 'topic',
          chapterId: cid,
          title: t.title,
          shortLabel: t.shortBridgeLabel || t.title.split(' ')[0],
          metaText: `Links ${targets.length} chapters · Tested in ${yearHits}/${FINAL_COUNT} finals (${t.stats.finalMarks} marks)`,
          baseColor: chColor,
          radius: 12,
          heatScore: t.stats.heatScore,
          yearHits,
          isCrossMethod: true,
          userPinned: false,
          anchorX: bx,
          anchorY: by,
          x: bx,
          y: by,
        });
      });
    }

    const nodeIds = new Set(this.nodes.map((n) => n.id));
    this.links = [];

    for (const t of visibleTopics) {
      if (nodeIds.has(t.chapterId)) {
        this.links.push({ source: t.chapterId, target: t.id, kind: 'hierarchy', label: 'contains' });
      }
      if (t.kind === 'cross-method' && t.bridgeTargets) {
        for (const targetChap of t.bridgeTargets) {
          if (targetChap !== t.chapterId && nodeIds.has(targetChap)) {
            this.links.push({ source: t.id, target: targetChap, kind: 'bridge-chapter', label: 'bridges to' });
          }
        }
      }
    }

    for (const e of this.edges) {
      if (nodeIds.has(e.source) && nodeIds.has(e.target)) {
        this.links.push({ source: e.source, target: e.target, kind: e.type, label: e.label });
      }
    }

    const chapterNodesData = this.nodes.filter((n) => n.nodeType === 'chapter');
    const topicNodesData = this.nodes.filter((n) => n.nodeType === 'topic');

    this.regionSel = this.gRegions
      .selectAll<SVGCircleElement, SimNode>('circle')
      .data(chapterNodesData, (d) => d.id)
      .join('circle')
      .attr('class', 'g-fade')
      .attr('fill', (d) => d.baseColor)
      .attr('fill-opacity', 0.065);

    const linkPaths = this.gLinks
      .selectAll<SVGLineElement, SimLink>('line')
      .data(this.links)
      .join('line')
      .attr('class', 'g-fade')
      .attr('stroke', (d) => (d.kind === 'bridge-chapter' || d.kind === 'cross-method' ? '#b8b0cc' : LINK))
      .attr('stroke-width', (d) => (d.kind === 'hierarchy' ? 1.3 : 1.15))
      .attr('stroke-dasharray', (d) => (d.kind === 'hierarchy' ? null : d.kind === 'contrasts' ? '4 4' : '3 3'));

    const topicEls = this.gTopicNodes
      .selectAll<SVGGElement, SimNode>('g.topic-node')
      .data(topicNodesData, (d) => d.id)
      .join('g')
      .attr('class', 'topic-node g-fade')
      .attr('cursor', 'pointer');

    topicEls
      .append('circle')
      .attr('class', 'node-core')
      .attr('r', (d) => d.radius)
      .attr('fill', (d) => (d.isCrossMethod ? '#ffffff' : d.baseColor))
      .attr('stroke', (d) => (d.isCrossMethod ? '#8a79a6' : '#ffffff'))
      .attr('stroke-width', (d) => (d.isCrossMethod ? 2.4 : 1.5));

    topicEls
      .filter((d) => !d.isCrossMethod && d.yearHits >= 2)
      .append('text')
      .attr('class', 'node-badge tabular')
      .attr('text-anchor', 'middle')
      .attr('dy', '0.35em')
      .attr('font-size', 8.5)
      .attr('font-weight', 700)
      .attr('fill', '#ffffff')
      .attr('pointer-events', 'none')
      .text((d) => `${d.yearHits}y`);

    const chapterEls = this.gChapterNodes
      .selectAll<SVGGElement, SimNode>('g.chapter-node')
      .data(chapterNodesData, (d) => d.id)
      .join('g')
      .attr('class', 'chapter-node g-fade')
      .attr('cursor', 'pointer');

    chapterEls
      .append('circle')
      .attr('class', 'node-core')
      .attr('r', (d) => d.radius)
      .attr('fill', (d) => d.baseColor)
      .attr('stroke', '#ffffff')
      .attr('stroke-width', 2.4);

    this.labelSel = this.gLabels
      .selectAll<SVGTextElement, LabelSpec>('text')
      .data(this.nodes.map((n) => this.labelSpec(n, 1)))
      .join('text')
      .attr('class', 'g-label')
      .attr('fill', (_d, i) => (this.nodes[i].nodeType === 'chapter' ? INK : '#334155'))
      .style('opacity', 0);

    const bindNodeInteractions = (sel: d3.Selection<SVGGElement, SimNode, SVGGElement, unknown>) => {
      sel
        .on('click', (event, d) => {
          event.stopPropagation();
          if (this.selectedId === d.id && !this.selectedQuestionId) return;
          this.selectNode(d, 'frame');
          this.callbacks.onSelectNode(d.id, d.nodeType);
        })
        .on('mouseenter', (event, d) => {
          this.hoveredId = d.id;
          this.showTooltip(event, d.title, d.metaText);
          this.updateVisualHierarchy();
        })
        .on('mousemove', (event) => this.moveTooltip(event))
        .on('mouseleave', () => {
          this.hoveredId = null;
          this.hideTooltip();
          this.updateVisualHierarchy();
        });
    };

    bindNodeInteractions(chapterEls);
    bindNodeInteractions(topicEls);

    // Sticky free drag
    const drag = d3
      .drag<SVGGElement, SimNode>()
      .clickDistance(4)
      .on('start', (event, d) => {
        if (!event.active && this.simulation) this.simulation.alphaTarget(0.22).restart();
        d.fx = d.x;
        d.fy = d.y;
      })
      .on('drag', (event, d) => {
        const dx = event.x - (d.x ?? event.x);
        const dy = event.y - (d.y ?? event.y);
        d.fx = event.x;
        d.fy = event.y;
        d.anchorX = event.x;
        d.anchorY = event.y;
        d.userPinned = true;

        if (d.nodeType === 'chapter') {
          for (const child of this.nodes) {
            if (child.nodeType === 'topic' && child.chapterId === d.id && !child.isCrossMethod && !child.userPinned) {
              child.anchorX += dx;
              child.anchorY += dy;
              if (child.x !== undefined) child.x += dx;
              if (child.y !== undefined) child.y += dy;
            }
          }
        }
        this.repositionQuestionSatellites();
      })
      .on('end', (event, d) => {
        if (!event.active && this.simulation) this.simulation.alphaTarget(0);
        d.fx = d.x;
        d.fy = d.y;
        this.repositionQuestionSatellites();
      });

    chapterEls.call(drag);
    topicEls.call(drag);

    // Keep topics out of the strip right above each chapter sphere, where its title sits.
    const enforceChapterTitleClearance = () => {
      for (const ch of chapterNodesData) {
        const cxPos = ch.x ?? ch.anchorX;
        const cyPos = ch.y ?? ch.anchorY;
        const boxHalfW = Math.max(80, ch.shortLabel.length * 4.6);
        const boxTop = cyPos - ch.radius - 36;
        const boxBottom = cyPos - ch.radius + 8;

        for (const t of topicNodesData) {
          if (t.userPinned) continue;
          const tx = t.x ?? t.anchorX;
          const ty = t.y ?? t.anchorY;
          if (Math.abs(tx - cxPos) < boxHalfW && ty > boxTop && ty < boxBottom) {
            t.y = boxBottom + 8;
            if (t.vy !== undefined && t.vy < 0) t.vy = 0;
            const sign = tx >= cxPos ? 1 : -1;
            t.x = tx + sign * 4;
          }
        }
      }
    };

    const syncPositionsToDom = () => {
      enforceChapterTitleClearance();

      linkPaths
        .attr('x1', (d) => (d.source as SimNode).x ?? 0)
        .attr('y1', (d) => (d.source as SimNode).y ?? 0)
        .attr('x2', (d) => (d.target as SimNode).x ?? 0)
        .attr('y2', (d) => (d.target as SimNode).y ?? 0);

      topicEls.attr('transform', (d) => `translate(${d.x ?? 0},${d.y ?? 0})`);
      chapterEls.attr('transform', (d) => `translate(${d.x ?? 0},${d.y ?? 0})`);
      this.syncRegions();
      this.scheduleLabels();
    };

    this.simulation = d3
      .forceSimulation<SimNode, SimLink>(this.nodes)
      .force(
        'link',
        d3
          .forceLink<SimNode, SimLink>(this.links)
          .id((d) => d.id)
          .distance((l) => (l.kind === 'hierarchy' ? 88 : l.kind === 'bridge-chapter' ? 150 : 138))
          .strength((l) => (l.kind === 'hierarchy' ? 0.52 : l.kind === 'bridge-chapter' ? 0.14 : 0.07))
      )
      .force('charge', d3.forceManyBody<SimNode>().strength((d) => (d.nodeType === 'chapter' ? -390 : -150)))
      .force(
        'collide',
        d3
          .forceCollide<SimNode>()
          .radius((d) => (d.nodeType === 'chapter' ? d.radius + 28 : d.radius + 18))
          .iterations(3)
      )
      .force(
        'x',
        d3.forceX<SimNode>((d) => d.anchorX).strength((d) =>
          d.nodeType === 'chapter' ? 0.85 : d.isCrossMethod ? 0.62 : 0.46
        )
      )
      .force(
        'y',
        d3.forceY<SimNode>((d) => d.anchorY).strength((d) =>
          d.nodeType === 'chapter' ? 0.85 : d.isCrossMethod ? 0.62 : 0.46
        )
      )
      .alphaDecay(0.045)
      .on('tick', syncPositionsToDom);

    this.simulation.tick(140);
    this.simulation.stop();
    syncPositionsToDom();
    // Style before the first layout read, so nothing fades in from full opacity.
    this.updateVisualHierarchy();

    this.fitToView(false);
    if (this.focusedChapterId) {
      this.renderQuestionSatellites();
      this.camera.frame(this.focusBox(), MAX_FRAME_SCALE, { instant: true });
    }
    this.updateVisualHierarchy();
  }

  private syncRegions(): void {
    if (!this.regionSel) return;
    const reach = new Map<string, number>();
    for (const n of this.nodes) {
      if (n.nodeType !== 'topic' || n.isCrossMethod) continue;
      const ch = this.nodes.find((c) => c.id === n.chapterId);
      if (!ch) continue;
      const d = Math.hypot((n.x ?? 0) - (ch.x ?? 0), (n.y ?? 0) - (ch.y ?? 0)) + n.radius;
      reach.set(ch.id, Math.max(reach.get(ch.id) ?? 0, d));
    }
    this.regionSel
      .attr('cx', (d) => d.x ?? 0)
      .attr('cy', (d) => d.y ?? 0)
      .attr('r', (d) => Math.max(d.radius + 20, (reach.get(d.id) ?? 0) + 14));
  }

  /* -------- Question satellites around the focused subgraph -------- */

  private computeSatellites(): QuestionSatellite[] {
    if (!this.showTopicQuestions || !this.focusedChapterId) return [];

    const activeTopicNode =
      this.selectedId ? this.nodes.find((n) => n.id === this.selectedId && n.nodeType === 'topic') : null;

    const chapterNode = this.nodes.find((n) => n.id === this.focusedChapterId);
    const chX = chapterNode?.x ?? this.width / 2;
    const chY = chapterNode?.y ?? this.height / 2;

    const targetTopics = activeTopicNode
      ? [activeTopicNode]
      : this.nodes.filter((n) => n.nodeType === 'topic' && n.chapterId === this.focusedChapterId);

    const satellites: QuestionSatellite[] = [];
    const perTopicCap = activeTopicNode ? 26 : 5;

    for (const tNode of targetTopics) {
      const tx = tNode.x ?? tNode.anchorX;
      const ty = tNode.y ?? tNode.anchorY;
      // Point away from the chapter sphere, never straight up into its title.
      let outAngle = Math.atan2(ty - chY, tx - chX);
      if (!Number.isFinite(outAngle) || (tx === chX && ty === chY)) outAngle = Math.PI * 0.5;
      if (outAngle > -Math.PI * 0.78 && outAngle < -Math.PI * 0.22) {
        outAngle = outAngle < -Math.PI * 0.5 ? -Math.PI * 0.82 : -Math.PI * 0.18;
      }

      const rawQs = [...(this.questionsByTopic.get(tNode.id) ?? [])].sort((a, b) => {
        const rank = (c: string) => (c === 'final' ? 0 : c === 'inclass' ? 1 : c === 'homework' ? 2 : 3);
        return rank(a.category) - rank(b.category) || b.year - a.year;
      });
      const slice = rawQs.slice(0, perTopicCap);
      if (slice.length === 0) continue;

      // Rings of growing radius; each ring holds as many as fit at ~30 units apart.
      let placed = 0;
      let ring = 0;
      const span = activeTopicNode ? Math.PI * 1.5 : Math.PI * 0.9;
      while (placed < slice.length) {
        const dist = tNode.radius + 44 + ring * 38;
        const step = 40 / dist;
        const cap = Math.max(1, Math.floor(span / step) + 1);
        const count = Math.min(cap, slice.length - placed);
        for (let j = 0; j < count; j++) {
          const q = slice[placed + j];
          const angle = outAngle + (j - (count - 1) / 2) * step;
          satellites.push({
            id: `sat-${tNode.id}-${q.id}`,
            questionId: q.id,
            topicId: tNode.id,
            shortCode: questionBadge(q, true),
            fullTitle: `${q.label}: ${q.title}`,
            metaText: `${q.semester}${q.marks ? ' · ' + q.marks + ' marks' : ''}`,
            category: q.category,
            color: tNode.baseColor,
            originX: tx,
            originY: ty,
            x: tx + Math.cos(angle) * dist,
            y: ty + Math.sin(angle) * dist,
          });
        }
        placed += count;
        ring++;
      }
    }

    this.relaxSatellites(satellites);
    return satellites;
  }

  /** Push satellites (glyph + label below) off each other and off graph nodes. */
  private relaxSatellites(sats: QuestionSatellite[]): void {
    if (sats.length === 0) return;
    const W = 44;
    const H = 30;
    for (let iter = 0; iter < 80; iter++) {
      let moved = false;
      for (let i = 0; i < sats.length; i++) {
        for (let j = i + 1; j < sats.length; j++) {
          const a = sats[i];
          const b = sats[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const ox = W - Math.abs(dx);
          const oy = H - Math.abs(dy);
          if (ox > 0 && oy > 0) {
            moved = true;
            if (ox < oy) {
              const s = (dx >= 0 ? 1 : -1) * ox * 0.5;
              a.x -= s;
              b.x += s;
            } else {
              const s = (dy >= 0 ? 1 : -1) * oy * 0.5;
              a.y -= s;
              b.y += s;
            }
          }
        }
        const s = sats[i];
        // Keep clear of the topic names printed under each topic (about 11px text at focus zoom).
        for (const n of this.nodes) {
          if (n.nodeType !== 'topic' || n.chapterId !== this.focusedChapterId) continue;
          const lx = n.x ?? 0;
          const ly = (n.y ?? 0) + (n.isCrossMethod ? -(n.radius + 10) : n.radius + 10);
          const ox = n.shortLabel.length * 3.3 + 6 + W / 2 - Math.abs(s.x - lx);
          const oy = 8 + H / 2 - Math.abs(s.y - ly);
          if (ox > 0 && oy > 0) {
            moved = true;
            if (ox < oy) s.x += (s.x >= lx ? 1 : -1) * ox;
            else s.y += (s.y >= ly ? 1 : -1) * oy;
          }
        }
        for (const n of this.nodes) {
          const dx = s.x - (n.x ?? 0);
          const dy = s.y - (n.y ?? 0);
          const d = Math.hypot(dx, dy) || 0.01;
          const min = n.radius + SAT_R + 8;
          if (d < min) {
            moved = true;
            s.x += (dx / d) * (min - d);
            s.y += (dy / d) * (min - d);
          }
        }
      }
      if (!moved) break;
    }
  }

  private renderQuestionSatellites(): void {
    this.activeSatellites = this.computeSatellites();

    const qLinks = this.gQuestionLinks
      .selectAll<SVGLineElement, QuestionSatellite>('line.q-sat-link')
      .data(this.activeSatellites, (d) => d.id);

    qLinks.exit().transition().duration(160).attr('stroke-opacity', 0).remove();

    qLinks
      .enter()
      .append('line')
      .attr('class', 'q-sat-link')
      .attr('x1', (d) => d.originX)
      .attr('y1', (d) => d.originY)
      .attr('x2', (d) => d.originX)
      .attr('y2', (d) => d.originY)
      .attr('stroke', (d) => d.color)
      .attr('stroke-width', 1)
      .attr('stroke-opacity', 0)
      .merge(qLinks)
      .transition()
      .duration(320)
      .ease(d3.easeCubicOut)
      .attr('x1', (d) => d.originX)
      .attr('y1', (d) => d.originY)
      .attr('x2', (d) => d.x)
      .attr('y2', (d) => d.y)
      .attr('stroke-opacity', 0.38);

    const qEls = this.gQuestionNodes
      .selectAll<SVGGElement, QuestionSatellite>('g.q-sat')
      .data(this.activeSatellites, (d) => d.id);

    qEls.exit().transition().duration(160).attr('opacity', 0).remove();

    const enter = qEls
      .enter()
      .append('g')
      .attr('class', 'q-sat')
      .attr('cursor', 'pointer')
      .attr('opacity', 0)
      .attr('transform', (d) => `translate(${d.originX},${d.originY})`)
      .on('click', (event, d) => {
        event.stopPropagation();
        this.setHighlightedQuestion(d.questionId);
        this.callbacks.onSelectQuestion(d.questionId, d.topicId);
      })
      .on('mouseenter', (event, d) => this.showTooltip(event, d.fullTitle, d.metaText))
      .on('mousemove', (event) => this.moveTooltip(event))
      .on('mouseleave', () => this.hideTooltip());

    enter
      .append('path')
      .attr('class', 'q-sat-shape')
      .attr('d', (d) => sourceGlyph(d.category, SAT_R))
      .attr('fill', (d) => sourceStyle(d.category, d.color).fill)
      .attr('stroke-dasharray', (d) => sourceStyle(d.category, d.color).dash);

    enter
      .append('text')
      .attr('text-anchor', 'middle')
      .attr('y', SAT_R + 10)
      .attr('font-size', 8.5)
      .attr('font-weight', 600)
      .attr('fill', '#3b4a5e')
      .attr('paint-order', 'stroke')
      .attr('stroke', '#ffffff')
      .attr('stroke-width', 2.8)
      .attr('stroke-linejoin', 'round')
      .attr('pointer-events', 'none')
      .text((d) => d.shortCode);

    enter
      .merge(qEls)
      .transition()
      .duration(340)
      .ease(d3.easeCubicOut)
      .attr('opacity', 1)
      .attr('transform', (d) => `translate(${d.x},${d.y})`);

    this.setHighlightedQuestion(this.selectedQuestionId);
  }

  private repositionQuestionSatellites(): void {
    if (this.activeSatellites.length === 0) return;
    this.activeSatellites = this.computeSatellites();
    const byId = new Map(this.activeSatellites.map((s) => [s.id, s]));

    this.gQuestionLinks
      .selectAll<SVGLineElement, QuestionSatellite>('line.q-sat-link')
      .each(function (d) {
        const u = byId.get(d.id);
        if (u) d3.select(this).attr('x1', u.originX).attr('y1', u.originY).attr('x2', u.x).attr('y2', u.y);
      });

    this.gQuestionNodes
      .selectAll<SVGGElement, QuestionSatellite>('g.q-sat')
      .each(function (d) {
        const u = byId.get(d.id);
        if (u) d3.select(this).attr('transform', `translate(${u.x},${u.y})`);
      });
  }

  /* -------- Highlight & labels -------- */

  private bridged(): Set<string> | null {
    const focus = this.focusedChapterId;
    if (!focus) return null;
    const ids = new Set<string>([focus]);
    for (const n of this.nodes) if (n.chapterId === focus) ids.add(n.id);
    for (const l of this.links) {
      const s = linkEnd(l.source);
      const t = linkEnd(l.target);
      if (!ids.has(s) && !ids.has(t)) continue;
      const sNode = l.source as SimNode;
      const tNode = l.target as SimNode;
      if (sNode.isCrossMethod || tNode.isCrossMethod || (this.selectedId && (s === this.selectedId || t === this.selectedId))) {
        ids.add(s);
        ids.add(t);
      }
    }
    return ids;
  }

  private hoverSet(): Set<string> | null {
    if (!this.hoveredId || this.focusedChapterId) return null;
    const ids = new Set<string>([this.hoveredId]);
    for (const l of this.links) {
      const s = linkEnd(l.source);
      const t = linkEnd(l.target);
      if (s === this.hoveredId) ids.add(t);
      if (t === this.hoveredId) ids.add(s);
    }
    for (const n of this.nodes) if (n.chapterId === this.hoveredId) ids.add(n.id);
    return ids;
  }

  private isLit(d: SimNode, bridged: Set<string> | null, hover: Set<string> | null): boolean {
    if (hover) return hover.has(d.id);
    if (bridged) return bridged.has(d.id);
    return true;
  }

  private updateVisualHierarchy(): void {
    const bridged = this.bridged();
    const hover = this.hoverSet();
    const k = this.camera.current().k;

    this.gChapterNodes
      .selectAll<SVGGElement, SimNode>('g.chapter-node')
      .style('opacity', (d) => (this.isLit(d, bridged, hover) ? 1 : 0.16))
      .select<SVGCircleElement>('.node-core')
      .attr('stroke', (d) => (d.id === this.selectedId ? INK : '#ffffff'))
      .attr('stroke-width', (d) => (d.id === this.selectedId ? 3.2 : d.id === this.hoveredId ? 3.2 : 2.4));

    this.gTopicNodes
      .selectAll<SVGGElement, SimNode>('g.topic-node')
      .style('opacity', (d) => (this.isLit(d, bridged, hover) ? 1 : 0.16))
      .select<SVGCircleElement>('.node-core')
      .attr('stroke', (d) => (d.id === this.selectedId ? INK : d.isCrossMethod ? '#8a79a6' : '#ffffff'))
      .attr('stroke-width', (d) =>
        d.id === this.selectedId ? 3 : d.id === this.hoveredId ? 2.6 : d.isCrossMethod ? 2.4 : 1.5
      );

    this.gTopicNodes
      .selectAll<SVGGElement, SimNode>('g.topic-node')
      .select<SVGTextElement>('.node-badge')
      .style('opacity', (d) => ((bridged && d.chapterId === this.focusedChapterId) || k >= 1.1 ? 1 : 0));

    this.regionSel?.style('opacity', (d) => (this.isLit(d, bridged, hover) ? 1 : 0.3));

    this.gLinks
      .selectAll<SVGLineElement, SimLink>('line')
      .style('stroke-opacity', (l) => {
        const s = linkEnd(l.source);
        const t = linkEnd(l.target);
        if (this.hoveredId && (s === this.hoveredId || t === this.hoveredId)) return 0.9;
        if (this.selectedId && (s === this.selectedId || t === this.selectedId)) return 0.85;
        if (hover) return hover.has(s) && hover.has(t) ? 0.6 : 0.05;
        if (bridged) return bridged.has(s) && bridged.has(t) ? 0.6 : 0.05;
        if (l.kind === 'hierarchy') return 0.6;
        if (l.kind === 'bridge-chapter' || l.kind === 'cross-method') return 0.4;
        return 0.22;
      })
      .attr('stroke-width', (l) => {
        const s = linkEnd(l.source);
        const t = linkEnd(l.target);
        const hot =
          (this.hoveredId && (s === this.hoveredId || t === this.hoveredId)) ||
          (this.selectedId && (s === this.selectedId || t === this.selectedId));
        return hot ? 2 : l.kind === 'hierarchy' ? 1.3 : 1.15;
      });

    this.scheduleLabels();
  }

  private labelSpec(n: SimNode, k: number, bridged: Set<string> | null = null, hover: Set<string> | null = null): LabelSpec {
    const lit = this.isLit(n, bridged, hover);
    const chapter = n.nodeType === 'chapter';
    let priority = 0;
    let alpha = 1;
    if (n.id === this.selectedId) priority = 1000;
    else if (n.id === this.hoveredId) priority = 900;
    else if (chapter) {
      priority = lit ? 500 : 80;
      alpha = lit ? 1 : 0.4;
    } else if (!lit) priority = 0;
    else if (bridged || hover) priority = 300 + n.heatScore * 20;
    else if (k >= (n.isCrossMethod ? 0.5 : 0.62)) priority = 100 + n.heatScore * 40;

    return {
      key: n.id,
      x: n.x ?? 0,
      y: n.y ?? 0,
      r: n.radius,
      text: n.shortLabel,
      px: chapter ? 14 * Math.max(0.8, Math.min(1, k / 0.8)) : 11.5,
      weight: chapter ? 700 : n.isCrossMethod ? 600 : 550,
      side: chapter || n.isCrossMethod ? 'above' : 'below',
      priority,
      alpha,
    };
  }

  private layoutLabels(): void {
    if (!this.labelSel) return;
    const t = this.camera.current();
    const bridged = this.bridged();
    const hover = this.hoverSet();
    this.labelSel.data(this.nodes.map((n) => this.labelSpec(n, t.k, bridged, hover)));
    placeLabels(this.labelSel, t, this.camera.viewport());
  }

  /* -------- Selection & camera -------- */

  private focusBox() {
    const pts: Pt[] = [];
    const sel = this.selectedId ? this.nodes.find((n) => n.id === this.selectedId) : null;
    if (sel && sel.nodeType === 'topic') {
      pts.push({ x: sel.x ?? 0, y: sel.y ?? 0, r: sel.radius + 24 });
      const ch = this.nodes.find((n) => n.id === sel.chapterId);
      if (ch) pts.push({ x: ch.x ?? 0, y: (ch.y ?? 0) - ch.radius - 26, r: 10 });
    } else {
      for (const n of this.nodes) {
        if (n.chapterId === this.focusedChapterId && !n.isCrossMethod) {
          pts.push({ x: n.x ?? 0, y: n.y ?? 0, r: n.radius + (n.nodeType === 'chapter' ? 30 : 22) });
        }
      }
    }
    for (const s of this.activeSatellites) pts.push({ x: s.x, y: s.y, r: 24 });
    return boxOf(pts, 20);
  }

  private selectNode(node: SimNode, mode: NonNullable<SelectOptions['camera']>): void {
    if (!this.selectedId && (mode === 'frame' || mode === 'restore')) this.camera.remember();
    this.selectedId = node.id;
    this.selectedQuestionId = null;
    this.focusedChapterId = node.chapterId;
    this.renderQuestionSatellites();
    if (mode === 'frame' || mode === 'instant') {
      this.camera.frame(this.focusBox(), MAX_FRAME_SCALE, { instant: mode === 'instant' });
    }
    this.updateVisualHierarchy();
  }

  /**
   * Sync the graph to the explorer's selection. A question focuses its parent topic or chapter
   * (`parentId`, else its first topic on this graph) and marks the question among the satellites.
   */
  public select(entity: GraphEntity | null, opts: SelectOptions = {}, parentId?: string | null): void {
    const mode = opts.camera ?? 'frame';
    if (!entity || entity.type === 'year') {
      this.selectedId = null;
      this.selectedQuestionId = null;
      this.focusedChapterId = this.filterChapterId;
      this.renderQuestionSatellites();
      if (mode === 'restore') {
        if (!this.camera.restore()) this.fitToView(true);
      } else {
        this.camera.forget();
      }
      this.updateVisualHierarchy();
      return;
    }

    if (entity.type === 'question') {
      const candidates = [parentId, ...(this.questionTopics(entity.id) ?? [])];
      const host = candidates
        .map((id) => (id ? this.nodes.find((n) => n.id === id) : undefined))
        .find(Boolean);
      if (host) {
        if (this.selectedId !== host.id) this.selectNode(host, mode);
        else if (mode === 'instant') this.camera.frame(this.focusBox(), MAX_FRAME_SCALE, { instant: true });
      }
      this.setHighlightedQuestion(entity.id);
      return;
    }

    const node = this.nodes.find((n) => n.id === entity.id);
    if (node) this.selectNode(node, mode);
  }

  private questionTopics(questionId: string): string[] | null {
    for (const [tid, qs] of this.questionsByTopic) {
      if (qs.some((q) => q.id === questionId)) {
        const q = qs.find((x) => x.id === questionId)!;
        return [q.primaryTopicId, ...q.topicIds.filter((t) => t !== q.primaryTopicId), tid];
      }
    }
    return null;
  }

  public fitToView(animate = true): void {
    const box = boxOf(
      this.nodes.map((n) => ({ x: n.x ?? 0, y: n.y ?? 0, r: n.radius + 26 })),
      40
    );
    if (!box) return;
    this.camera.forget();
    this.camera.moveTo(this.camera.fit(box, 1.2), !animate);
  }

  private showTooltip(event: MouseEvent, title: string, sub: string): void {
    this.tooltip.innerHTML = `
      <div><strong>${title}</strong></div>
      <div class="graph-tooltip-sub tabular">${sub}</div>
    `;
    this.tooltip.classList.add('visible');
    this.moveTooltip(event);
  }

  private moveTooltip(event: MouseEvent): void {
    const rect = this.container.getBoundingClientRect();
    const x = Math.max(90, Math.min(rect.width - 90, event.clientX - rect.left));
    const y = Math.max(48, event.clientY - rect.top);
    this.tooltip.style.left = `${x}px`;
    this.tooltip.style.top = `${y}px`;
  }

  private hideTooltip(): void {
    this.tooltip.classList.remove('visible');
  }
}
