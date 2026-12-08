import * as d3 from 'd3';
import type { Chapter, QuestionItem, TopicEdge, TopicNode } from '../types/course';
import { graphScaleFloor } from '../components/viewport';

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

function compactQuestionBadge(q: QuestionItem): string {
  const yr2 = String(q.year).slice(-2);
  if (q.category === 'final') return `${yr2}F ${q.code}`;
  if (q.category === 'inclass') {
    const exMatch = q.label.match(/Ex\d+/i);
    const ex = exMatch ? exMatch[0] : 'Ex';
    return q.label.includes(' Q') ? `${ex} ${q.code}` : `${yr2}F ${ex}`;
  }
  if (q.category === 'homework') {
    const hwMatch = q.label.match(/HW\d+/i);
    return `${yr2}F ${hwMatch ? hwMatch[0] : 'HW'} ${q.code}`;
  }
  return `${yr2} ${q.course.slice(0, 4)} ${q.code}`;
}

export class KnowledgeGraphRenderer {
  private svg: d3.Selection<SVGSVGElement, unknown, null, undefined>;
  private gRoot: d3.Selection<SVGGElement, unknown, null, undefined>;

  // Explicit bottom-to-top SVG painter layers so Chapter titles ALWAYS sit on top!
  private gLinks!: d3.Selection<SVGGElement, unknown, null, undefined>;
  private gQuestionLinks!: d3.Selection<SVGGElement, unknown, null, undefined>;
  private gTopicNodes!: d3.Selection<SVGGElement, unknown, null, undefined>;
  private gQuestionNodes!: d3.Selection<SVGGElement, unknown, null, undefined>;
  private gChapterNodes!: d3.Selection<SVGGElement, unknown, null, undefined>;
  private gSubLabels!: d3.Selection<SVGGElement, unknown, null, undefined>;
  private gChapterLabels!: d3.Selection<SVGGElement, unknown, null, undefined>;

  private tooltip: HTMLDivElement;
  private zoomBehavior: d3.ZoomBehavior<SVGSVGElement, unknown>;
  private simulation: d3.Simulation<SimNode, SimLink> | null = null;
  private nodes: SimNode[] = [];
  private links: SimLink[] = [];
  private activeSatellites: QuestionSatellite[] = [];

  private selectedId: string | null = null;
  private selectedQuestionId: string | null = null;
  private focusedChapterId: string | null = null;
  private hoveredId: string | null = null;
  private showTopicQuestions = true;

  private overviewScale = 0.7;
  private currentScale = 0.7;
  private isProgrammaticZoom = false;

  private width = 960;
  private height = 680;
  private resizeObserver: ResizeObserver | null = null;

  constructor(
    private container: HTMLElement,
    private chapters: Chapter[],
    private topics: TopicNode[],
    private edges: TopicEdge[],
    private questionsByTopic: Map<string, QuestionItem[]>,
    private callbacks: KnowledgeGraphCallbacks
  ) {
    const rect = container.getBoundingClientRect();
    this.width = Math.max(360, rect.width || 960);
    this.height = Math.max(360, rect.height || 680);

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

    this.zoomBehavior = d3
      .zoom<SVGSVGElement, unknown>()
      .scaleExtent([graphScaleFloor(0.32, this.width), 3.4])
      .on('zoom', (event) => {
        this.gRoot.attr('transform', event.transform.toString());
        const prevScale = this.currentScale;
        this.currentScale = event.transform.k;

        if (!this.isProgrammaticZoom && event.sourceEvent) {
          if (
            this.focusedChapterId &&
            this.currentScale < prevScale &&
            this.currentScale <= this.overviewScale * 1.24
          ) {
            this.focusedChapterId = null;
            this.selectedId = null;
            this.selectedQuestionId = null;
            this.renderQuestionSatellites();
            this.callbacks.onSelectNode(null, null);
          }
          this.updateVisualHierarchy();
        }
      });

    this.svg.call(this.zoomBehavior);
    this.svg.on('click', (event) => {
      if (event.target === this.svg.node()) {
        this.resetZoomOnly(true);
        this.callbacks.onSelectNode(null, null);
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

  private initLayers(): void {
    this.gRoot.selectAll('*').remove();
    this.gLinks = this.gRoot.append('g').attr('class', 'kg-layer-links');
    this.gQuestionLinks = this.gRoot.append('g').attr('class', 'kg-layer-qlinks');
    this.gTopicNodes = this.gRoot.append('g').attr('class', 'kg-layer-topics');
    this.gQuestionNodes = this.gRoot.append('g').attr('class', 'kg-layer-questions');
    this.gChapterNodes = this.gRoot.append('g').attr('class', 'kg-layer-chapters');
    this.gSubLabels = this.gRoot.append('g').attr('class', 'kg-layer-sublabels');
    this.gChapterLabels = this.gRoot.append('g').attr('class', 'kg-layer-chapter-labels');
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
      .attr('stroke', (d) => (d.questionId === questionId ? '#0f172a' : d.category === 'final' ? '#ffffff' : d.color))
      .attr('stroke-width', (d) => (d.questionId === questionId ? 2.8 : 1.6));
  }

  public render(filterChapterId: string, highFreqOnly: boolean, showQuestions = true): void {
    this.showTopicQuestions = showQuestions;
    if (this.simulation) {
      this.simulation.stop();
    }
    this.initLayers();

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

    this.focusedChapterId = filterChapterId !== 'all' ? filterChapterId : null;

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
      const r = 36 + Math.min(8, Math.sqrt(ch.stats.finalQuestionCount) * 1.4);
      this.nodes.push({
        id: ch.id,
        nodeType: 'chapter',
        chapterId: ch.id,
        title: `${ch.code} · ${ch.title}`,
        shortLabel: ch.shortTitle,
        metaText: `${ch.stats.topicCount} topics · ${ch.stats.finalQuestionCount} final Qs (${ch.stats.finalTotalMarks}m)`,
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
        // Fan satellites strictly in the lower/side arc [0.14*PI, 0.86*PI] so 12-o'clock title crown stays 100% open!
        const n = localTopics.length;
        const startAngle = Math.PI * 0.14;
        const endAngle = Math.PI * 0.86;
        const angle =
          n === 1 ? Math.PI * 0.5 : startAngle + (idx / Math.max(1, n - 1)) * (endAngle - startAngle);
        const orbitR = 90 + (idx % 2) * 18;
        const ax = chAnchor.x + Math.cos(angle) * orbitR;
        const ay = chAnchor.y + Math.sin(angle) * orbitR;
        const yearHits = t.stats.finalYears.length;
        const r = 10 + t.stats.heatScore * 6.5;

        const cleanShort =
          t.title.replace(/\s*\(.*?\)/g, '').split(':')[0].split('&')[0].trim() || t.title;

        this.nodes.push({
          id: t.id,
          nodeType: 'topic',
          chapterId: cid,
          title: t.title,
          shortLabel: cleanShort.length > 25 ? `${cleanShort.slice(0, 23)}...` : cleanShort,
          metaText:
            yearHits > 0
              ? `Tested in ${yearHits}/9 finals (${t.stats.finalMarks}m) · ${t.stats.totalQuestions} linked Qs`
              : `${t.stats.totalQuestions} homework/in-class items`,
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
          metaText: `Cross-chapter bridge · Tested in ${yearHits}/9 finals (${t.stats.finalMarks}m)`,
          baseColor: chColor,
          radius: 15,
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
        this.links.push({
          source: t.chapterId,
          target: t.id,
          kind: 'hierarchy',
          label: 'contains',
        });
      }
      if (t.kind === 'cross-method' && t.bridgeTargets) {
        for (const targetChap of t.bridgeTargets) {
          if (targetChap !== t.chapterId && nodeIds.has(targetChap)) {
            this.links.push({
              source: t.id,
              target: targetChap,
              kind: 'bridge-chapter',
              label: 'bridges to',
            });
          }
        }
      }
    }

    for (const e of this.edges) {
      if (nodeIds.has(e.source) && nodeIds.has(e.target)) {
        this.links.push({
          source: e.source,
          target: e.target,
          kind: e.type,
          label: e.label,
        });
      }
    }

    const chapterNodesData = this.nodes.filter((n) => n.nodeType === 'chapter');
    const topicNodesData = this.nodes.filter((n) => n.nodeType === 'topic');

    // Layer 1: Links
    const linkPaths = this.gLinks
      .selectAll<SVGLineElement, SimLink>('line')
      .data(this.links)
      .join('line')
      .attr('stroke', (d) =>
        d.kind === 'bridge-chapter' || d.kind === 'cross-method' ? '#b8b0cc' : '#cbd5e1'
      )
      .attr('stroke-width', (d) =>
        d.kind === 'hierarchy' ? 1.35 : d.kind === 'bridge-chapter' ? 1.45 : 1.15
      )
      .attr('stroke-dasharray', (d) => (d.kind === 'contrasts' ? '4 4' : null));

    // Layer 3: Topic circles
    const topicEls = this.gTopicNodes
      .selectAll<SVGGElement, SimNode>('g.topic-node')
      .data(topicNodesData, (d) => d.id)
      .join('g')
      .attr('class', 'topic-node')
      .attr('cursor', 'grab');

    topicEls
      .append('circle')
      .attr('class', 'node-core')
      .attr('r', (d) => d.radius)
      .attr('fill', (d) => (d.isCrossMethod ? '#f6f3fa' : d.baseColor))
      .attr('stroke', (d) => (d.isCrossMethod ? '#8a79a6' : '#ffffff'))
      .attr('stroke-width', (d) => (d.isCrossMethod ? 2.6 : 1.6));

    topicEls
      .filter((d) => !d.isCrossMethod && d.yearHits >= 2)
      .append('text')
      .attr('class', 'node-badge')
      .attr('text-anchor', 'middle')
      .attr('dy', '0.35em')
      .attr('font-size', 8.5)
      .attr('font-weight', 700)
      .attr('fill', '#ffffff')
      .attr('pointer-events', 'none')
      .text((d) => `${d.yearHits}y`);

    // Layer 5: Chapter spheres (above topic circles!)
    const chapterEls = this.gChapterNodes
      .selectAll<SVGGElement, SimNode>('g.chapter-node')
      .data(chapterNodesData, (d) => d.id)
      .join('g')
      .attr('class', 'chapter-node')
      .attr('cursor', 'grab');

    chapterEls
      .append('circle')
      .attr('class', 'node-core')
      .attr('r', (d) => d.radius)
      .attr('fill', (d) => d.baseColor)
      .attr('stroke', '#ffffff')
      .attr('stroke-width', 2.4);

    // Layer 6: Topic & Bridge Labels (in separate layer above spheres, below Chapter Titles!)
    const topicLabelEls = this.gSubLabels
      .selectAll<SVGTextElement, SimNode>('text.topic-label')
      .data(topicNodesData, (d) => d.id)
      .join('text')
      .attr('class', 'topic-label')
      .attr('text-anchor', 'middle')
      .attr('font-size', (d) => (d.isCrossMethod ? 12 : 11))
      .attr('font-weight', (d) => (d.isCrossMethod ? 600 : 500))
      .attr('fill', '#334155')
      .attr('paint-order', 'stroke')
      .attr('stroke', '#ffffff')
      .attr('stroke-width', 3.6)
      .attr('stroke-linejoin', 'round')
      .attr('pointer-events', 'none')
      .text((d) => d.shortLabel);

    // Layer 7 (ABSOLUTE TOPMOST): Chapter Big Titles — NEVER occluded by any circle or sub-label!
    const chapterLabelEls = this.gChapterLabels
      .selectAll<SVGTextElement, SimNode>('text.chapter-title-label')
      .data(chapterNodesData, (d) => d.id)
      .join('text')
      .attr('class', 'chapter-title-label')
      .attr('text-anchor', 'middle')
      .attr('font-size', 16)
      .attr('font-weight', 700)
      .attr('fill', '#0f172a')
      .attr('paint-order', 'stroke')
      .attr('stroke', '#ffffff')
      .attr('stroke-width', 4.5)
      .attr('stroke-linejoin', 'round')
      .attr('pointer-events', 'none')
      .text((d) => d.shortLabel);

    // Shared interaction handlers for chapters and topics
    const bindNodeInteractions = (sel: d3.Selection<SVGGElement, SimNode, SVGGElement, unknown>) => {
      sel
        .on('click', (event, d) => {
          event.stopPropagation();
          this.selectedQuestionId = null;
          if (d.nodeType === 'chapter') {
            if (this.focusedChapterId === d.id && this.selectedId === d.id) {
              this.resetZoomOnly(true);
              this.callbacks.onSelectNode(null, null);
            } else {
              this.selectedId = d.id;
              this.focusedChapterId = d.id;
              this.renderQuestionSatellites();
              this.focusChapterCluster(d.id, true);
              this.callbacks.onSelectNode(d.id, 'chapter');
            }
          } else {
            this.selectedId = d.id;
            this.focusedChapterId = d.chapterId;
            this.renderQuestionSatellites();
            this.focusTopicWithQuestions(d, true);
            this.callbacks.onSelectNode(d.id, 'topic');
          }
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

    // Sticky Free Drag
    const drag = d3
      .drag<SVGGElement, SimNode>()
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
            if (
              child.nodeType === 'topic' &&
              child.chapterId === d.id &&
              !child.isCrossMethod &&
              !child.userPinned
            ) {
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

    // Custom force: strictly keep child satellites out of the Chapter Title Exclusion Zone above each Chapter sphere!
    const enforceChapterTitleClearance = () => {
      for (const ch of chapterNodesData) {
        const cxPos = ch.x ?? ch.anchorX;
        const cyPos = ch.y ?? ch.anchorY;
        const boxHalfW = Math.max(92, ch.shortLabel.length * 5.2);
        const boxTop = cyPos - ch.radius - 44;
        const boxBottom = cyPos - ch.radius + 10;

        for (const t of topicNodesData) {
          if (t.userPinned) continue;
          const tx = t.x ?? t.anchorX;
          const ty = t.y ?? t.anchorY;
          if (Math.abs(tx - cxPos) < boxHalfW && ty > boxTop && ty < boxBottom) {
            // Push cleanly below the title exclusion box and slightly outward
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

      topicLabelEls
        .attr('x', (d) => d.x ?? 0)
        .attr('y', (d) => (d.y ?? 0) + (d.isCrossMethod ? -(d.radius + 8) : d.radius + 14));

      chapterLabelEls
        .attr('x', (d) => d.x ?? 0)
        .attr('y', (d) => (d.y ?? 0) - (d.radius + 14));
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
      .force(
        'charge',
        d3.forceManyBody<SimNode>().strength((d) => (d.nodeType === 'chapter' ? -390 : -150))
      )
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

    setTimeout(() => {
      if (this.selectedId) {
        this.setSelected(this.selectedId, true);
      } else if (this.focusedChapterId) {
        this.renderQuestionSatellites();
        this.focusChapterCluster(this.focusedChapterId, false);
      } else {
        this.fitToView(false);
      }
      this.updateVisualHierarchy();
    }, 20);
  }

  /* -------- Question Satellites Blooming Around Focused Sub-Graphs -------- */

  private computeSatellites(): QuestionSatellite[] {
    if (!this.showTopicQuestions || !this.focusedChapterId) return [];

    const activeTopicNode =
      this.selectedId && !this.selectedId.startsWith('C')
        ? this.nodes.find((n) => n.id === this.selectedId)
        : null;

    const chapterNode = this.nodes.find((n) => n.id === this.focusedChapterId);
    const chX = chapterNode?.x ?? this.width / 2;
    const chY = chapterNode?.y ?? this.height / 2;

    const targetTopics = activeTopicNode
      ? [activeTopicNode]
      : this.nodes.filter((n) => n.nodeType === 'topic' && n.chapterId === this.focusedChapterId);

    const satellites: QuestionSatellite[] = [];
    const perTopicCap = activeTopicNode ? 18 : 5;

    for (const tNode of targetTopics) {
      const tx = tNode.x ?? tNode.anchorX;
      const ty = tNode.y ?? tNode.anchorY;
      // Outward vector pointing away from the Chapter sphere so question satellites never cross the center!
      let outAngle = Math.atan2(ty - chY, tx - chX);
      if (!Number.isFinite(outAngle)) outAngle = Math.PI * 0.5;
      // Avoid pointing straight up into the 12-o'clock Chapter Title!
      if (outAngle > -Math.PI * 0.78 && outAngle < -Math.PI * 0.22) {
        outAngle = outAngle < -Math.PI * 0.5 ? -Math.PI * 0.82 : -Math.PI * 0.18;
      }

      const rawQs = [...(this.questionsByTopic.get(tNode.id) ?? [])].sort((a, b) => {
        const rank = (c: string) => (c === 'final' ? 0 : c === 'inclass' ? 1 : c === 'homework' ? 2 : 3);
        return rank(a.category) - rank(b.category) || b.year - a.year;
      });
      const slice = rawQs.slice(0, perTopicCap);
      if (slice.length === 0) continue;

      const innerCap = activeTopicNode ? 9 : 5;
      slice.forEach((q, idx) => {
        const isSecondRing = idx >= innerCap;
        const ringIdx = isSecondRing ? idx - innerCap : idx;
        const ringCount = isSecondRing ? slice.length - innerCap : Math.min(innerCap, slice.length);
        const arcSpan = activeTopicNode
          ? Math.min(Math.PI * 1.45, Math.max(0.65, (ringCount - 1) * 0.34))
          : Math.min(Math.PI * 0.92, Math.max(0.45, (ringCount - 1) * 0.3));
        const offset =
          ringCount === 1 ? 0 : -arcSpan / 2 + (ringIdx / Math.max(1, ringCount - 1)) * arcSpan;
        const angle = outAngle + offset;
        const dist = (isSecondRing ? 94 : 58) + tNode.radius;

        satellites.push({
          id: `sat-${tNode.id}-${q.id}`,
          questionId: q.id,
          topicId: tNode.id,
          shortCode: compactQuestionBadge(q),
          fullTitle: `${q.label}: ${q.title}`,
          metaText: `${q.semester}${q.marks ? ' · ' + q.marks + ' marks' : ''} · Click to view PDF & solution`,
          category: q.category,
          color: tNode.baseColor,
          originX: tx,
          originY: ty,
          x: tx + Math.cos(angle) * dist,
          y: ty + Math.sin(angle) * dist,
        });
      });
    }

    return satellites;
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
      .attr('stroke-dasharray', '2.5 2.5')
      .attr('stroke-opacity', 0)
      .merge(qLinks)
      .transition()
      .duration(280)
      .ease(d3.easeCubicOut)
      .attr('x1', (d) => d.originX)
      .attr('y1', (d) => d.originY)
      .attr('x2', (d) => d.x)
      .attr('y2', (d) => d.y)
      .attr('stroke-opacity', 0.45);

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
        this.selectedQuestionId = d.questionId;
        this.setHighlightedQuestion(d.questionId);
        this.callbacks.onSelectQuestion(d.questionId, d.topicId);
      })
      .on('mouseenter', (event, d) => {
        this.showTooltip(event, d.fullTitle, d.metaText);
      })
      .on('mousemove', (event) => this.moveTooltip(event))
      .on('mouseleave', () => this.hideTooltip());

    // Rounded pill/circle shape differentiated by question category
    enter
      .append('rect')
      .attr('class', 'q-sat-shape')
      .attr('x', -7)
      .attr('y', -7)
      .attr('width', 14)
      .attr('height', 14)
      .attr('rx', (d) => (d.category === 'inclass' ? 3.5 : 7))
      .attr('fill', (d) =>
        d.category === 'final' ? d.color : d3.interpolateRgb('#ffffff', d.color)(0.22)
      )
      .attr('stroke', (d) =>
        d.questionId === this.selectedQuestionId
          ? '#0f172a'
          : d.category === 'final'
            ? '#ffffff'
            : d.color
      )
      .attr('stroke-width', (d) => (d.questionId === this.selectedQuestionId ? 2.8 : 1.6));

    enter
      .append('text')
      .attr('text-anchor', 'middle')
      .attr('y', 16)
      .attr('font-size', 8.5)
      .attr('font-weight', 600)
      .attr('fill', '#334155')
      .attr('paint-order', 'stroke')
      .attr('stroke', '#ffffff')
      .attr('stroke-width', 2.8)
      .attr('pointer-events', 'none')
      .text((d) => d.shortCode);

    enter
      .merge(qEls)
      .transition()
      .duration(300)
      .ease(d3.easeCubicOut)
      .attr('opacity', 1)
      .attr('transform', (d) => `translate(${d.x},${d.y})`);
  }

  private repositionQuestionSatellites(): void {
    if (this.activeSatellites.length === 0) return;
    this.activeSatellites = this.computeSatellites();
    const byId = new Map(this.activeSatellites.map((s) => [s.id, s]));

    this.gQuestionLinks
      .selectAll<SVGLineElement, QuestionSatellite>('line.q-sat-link')
      .each(function (d) {
        const u = byId.get(d.id);
        if (u) {
          d3.select(this)
            .attr('x1', u.originX)
            .attr('y1', u.originY)
            .attr('x2', u.x)
            .attr('y2', u.y);
        }
      });

    this.gQuestionNodes
      .selectAll<SVGGElement, QuestionSatellite>('g.q-sat')
      .each(function (d) {
        const u = byId.get(d.id);
        if (u) {
          d3.select(this).attr('transform', `translate(${u.x},${u.y})`);
        }
      });
  }

  private isSemanticDetailZoomed(): boolean {
    return this.currentScale >= this.overviewScale * 1.4;
  }

  private updateVisualHierarchy(): void {
    const zoomedIn = this.isSemanticDetailZoomed();
    const focusChapter = this.focusedChapterId;
    const activeFocusId = this.hoveredId || this.selectedId;

    const bridgedIds = new Set<string>();
    if (focusChapter) {
      bridgedIds.add(focusChapter);
      for (const n of this.nodes) {
        if (n.chapterId === focusChapter) bridgedIds.add(n.id);
      }
      for (const l of this.links) {
        const s = typeof l.source === 'string' ? l.source : l.source.id;
        const t = typeof l.target === 'string' ? l.target : l.target.id;
        if (bridgedIds.has(s) || bridgedIds.has(t)) {
          const sNode = l.source as SimNode;
          const tNode = l.target as SimNode;
          if (
            sNode.isCrossMethod ||
            tNode.isCrossMethod ||
            (activeFocusId && (s === activeFocusId || t === activeFocusId))
          ) {
            bridgedIds.add(s);
            bridgedIds.add(t);
          }
        }
      }
    }

    const hoverConnected = new Set<string>();
    if (this.hoveredId) {
      hoverConnected.add(this.hoveredId);
      for (const l of this.links) {
        const s = typeof l.source === 'string' ? l.source : l.source.id;
        const t = typeof l.target === 'string' ? l.target : l.target.id;
        if (s === this.hoveredId) hoverConnected.add(t);
        if (t === this.hoveredId) hoverConnected.add(s);
      }
    }

    const calcNodeOpacity = (d: SimNode): number => {
      if (this.hoveredId && !focusChapter) {
        return hoverConnected.has(d.id) || d.chapterId === this.hoveredId ? 1 : 0.25;
      }
      if (focusChapter) {
        return d.chapterId === focusChapter || bridgedIds.has(d.id) ? 1 : 0.15;
      }
      return 1;
    };

    this.gChapterNodes
      .selectAll<SVGGElement, SimNode>('g.chapter-node')
      .attr('opacity', calcNodeOpacity)
      .select<SVGCircleElement>('.node-core')
      .attr('stroke', (d) => (d.id === this.selectedId ? '#0f172a' : '#ffffff'))
      .attr('stroke-width', (d) => (d.id === this.selectedId ? 3.4 : 2.4));

    this.gTopicNodes
      .selectAll<SVGGElement, SimNode>('g.topic-node')
      .attr('opacity', calcNodeOpacity)
      .select<SVGCircleElement>('.node-core')
      .attr('stroke', (d) =>
        d.id === this.selectedId ? '#0f172a' : d.isCrossMethod ? '#8a79a6' : '#ffffff'
      )
      .attr('stroke-width', (d) =>
        d.id === this.selectedId ? 3.4 : d.isCrossMethod ? 2.6 : 1.6
      );

    this.gTopicNodes
      .selectAll<SVGGElement, SimNode>('g.topic-node')
      .select<SVGTextElement>('.node-badge')
      .attr('opacity', (d) => ((focusChapter && d.chapterId === focusChapter) || zoomedIn ? 1 : 0));

    // Chapter Titles ALWAYS on top, fading only distant unfocused chapters
    this.gChapterLabels
      .selectAll<SVGTextElement, SimNode>('text.chapter-title-label')
      .attr('opacity', calcNodeOpacity);

    // Topic labels only reveal when chapter is focused, zoomed in, hovered, or cross-chapter bridge!
    this.gSubLabels
      .selectAll<SVGTextElement, SimNode>('text.topic-label')
      .attr('opacity', (d) => {
        if (d.isCrossMethod) return focusChapter && !bridgedIds.has(d.id) ? 0.15 : 1;
        if (d.id === this.hoveredId || d.id === this.selectedId) return 1;
        if (focusChapter) {
          return d.chapterId === focusChapter || bridgedIds.has(d.id) ? 1 : 0;
        }
        return zoomedIn ? 1 : 0;
      });

    this.gLinks
      .selectAll<SVGLineElement, SimLink>('line')
      .attr('stroke-opacity', (l) => {
        const s = typeof l.source === 'string' ? l.source : l.source.id;
        const t = typeof l.target === 'string' ? l.target : l.target.id;
        if (this.hoveredId && (s === this.hoveredId || t === this.hoveredId)) return 0.92;
        if (this.selectedId && (s === this.selectedId || t === this.selectedId)) return 0.88;
        if (focusChapter) {
          return bridgedIds.has(s) && bridgedIds.has(t) ? 0.68 : 0.05;
        }
        if (l.kind === 'hierarchy') return 0.62;
        if (l.kind === 'bridge-chapter' || l.kind === 'cross-method') return 0.42;
        return zoomedIn ? 0.32 : 0.14;
      })
      .attr('stroke-width', (l) => {
        const s = typeof l.source === 'string' ? l.source : l.source.id;
        const t = typeof l.target === 'string' ? l.target : l.target.id;
        if (
          (this.hoveredId && (s === this.hoveredId || t === this.hoveredId)) ||
          (this.selectedId && (s === this.selectedId || t === this.selectedId))
        ) {
          return 2.2;
        }
        return l.kind === 'hierarchy' ? 1.35 : 1.2;
      });
  }

  public focusChapterCluster(chapterId: string, animate = true): void {
    this.focusedChapterId = chapterId;
    const clusterNodes = this.nodes.filter((n) => n.chapterId === chapterId);
    if (clusterNodes.length === 0) return;

    const xs = [
      ...clusterNodes.map((n) => n.x ?? 0),
      ...this.activeSatellites.map((s) => s.x),
    ];
    const ys = [
      ...clusterNodes.map((n) => n.y ?? 0),
      ...this.activeSatellites.map((s) => s.y),
    ];
    const minX = Math.min(...xs) - 105;
    const maxX = Math.max(...xs) + 105;
    const minY = Math.min(...ys) - 105;
    const maxY = Math.max(...ys) + 105;

    const bw = Math.max(220, maxX - minX);
    const bh = Math.max(220, maxY - minY);
    const scale = Math.min(2.0, Math.max(1.26, 0.84 * Math.min(this.width / bw, this.height / bh)));
    const tx = this.width / 2 - ((minX + maxX) / 2) * scale;
    const ty = this.height / 2 - ((minY + maxY) / 2) * scale;

    this.applyTransform(d3.zoomIdentity.translate(tx, ty).scale(scale), animate ? 480 : 0);
    this.updateVisualHierarchy();
  }

  private focusTopicWithQuestions(topicNode: SimNode, animate = true): void {
    const chNode = this.nodes.find((n) => n.id === topicNode.chapterId);
    const ptsX = [topicNode.x ?? 0, ...this.activeSatellites.map((s) => s.x)];
    const ptsY = [topicNode.y ?? 0, ...this.activeSatellites.map((s) => s.y)];
    if (chNode) {
      ptsX.push(chNode.x ?? 0);
      ptsY.push((chNode.y ?? 0) - chNode.radius - 24);
    }

    const minX = Math.min(...ptsX) - 100;
    const maxX = Math.max(...ptsX) + 100;
    const minY = Math.min(...ptsY) - 85;
    const maxY = Math.max(...ptsY) + 95;
    const bw = Math.max(220, maxX - minX);
    const bh = Math.max(220, maxY - minY);
    const scale = Math.min(2.15, Math.max(1.32, 0.84 * Math.min(this.width / bw, this.height / bh)));
    const tx = this.width / 2 - ((minX + maxX) / 2) * scale;
    const ty = this.height / 2 - ((minY + maxY) / 2) * scale;

    this.applyTransform(d3.zoomIdentity.translate(tx, ty).scale(scale), animate ? 460 : 0);
    this.updateVisualHierarchy();
  }

  public setSelected(nodeId: string | null, panToNode = false): void {
    this.selectedId = nodeId;
    this.selectedQuestionId = null;
    if (!nodeId) {
      this.focusedChapterId = null;
      this.renderQuestionSatellites();
      if (panToNode) this.fitToView(true);
      this.updateVisualHierarchy();
      return;
    }

    const target = this.nodes.find((n) => n.id === nodeId);
    if (target) {
      this.focusedChapterId = target.chapterId;
      this.renderQuestionSatellites();
      if (panToNode) {
        if (target.nodeType === 'chapter') {
          this.focusChapterCluster(target.id, true);
        } else {
          this.focusTopicWithQuestions(target, true);
        }
      }
    }
    this.updateVisualHierarchy();
  }

  public resetZoomOnly(animate = true): void {
    this.focusedChapterId = null;
    this.selectedId = null;
    this.selectedQuestionId = null;
    this.renderQuestionSatellites();
    this.fitToView(animate);
    this.updateVisualHierarchy();
  }

  public fitToView(animate = true): void {
    if (this.nodes.length === 0) return;
    const xs = this.nodes.map((n) => n.x ?? 0);
    const ys = this.nodes.map((n) => n.y ?? 0);
    const minX = Math.min(...xs) - 100;
    const maxX = Math.max(...xs) + 100;
    const minY = Math.min(...ys) - 95;
    const maxY = Math.max(...ys) + 90;
    const bw = Math.max(180, maxX - minX);
    const bh = Math.max(180, maxY - minY);
    const scale = Math.min(1.18, Math.max(graphScaleFloor(0.38, this.width), 0.92 * Math.min(this.width / bw, this.height / bh)));
    this.overviewScale = scale;

    const tx = this.width / 2 - ((minX + maxX) / 2) * scale;
    const ty = this.height / 2 - ((minY + maxY) / 2) * scale;
    this.applyTransform(d3.zoomIdentity.translate(tx, ty).scale(scale), animate ? 420 : 0);
  }

  private applyTransform(transform: d3.ZoomTransform, durationMs: number): void {
    if (durationMs > 0) {
      this.isProgrammaticZoom = true;
      this.svg
        .transition()
        .duration(durationMs)
        .ease(d3.easeCubicOut)
        .call(this.zoomBehavior.transform, transform)
        .on('end interrupt', () => {
          this.isProgrammaticZoom = false;
          this.updateVisualHierarchy();
        });
    } else {
      this.isProgrammaticZoom = true;
      this.svg.call(this.zoomBehavior.transform, transform);
      this.isProgrammaticZoom = false;
    }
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
