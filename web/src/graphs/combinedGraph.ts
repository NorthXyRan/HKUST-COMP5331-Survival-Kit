import * as d3 from 'd3';
import type { Chapter, QuestionItem, TopicEdge, TopicNode } from '../types/course';
import { graphScaleFloor } from '../components/viewport';

interface CombinedNode extends d3.SimulationNodeDatum {
  id: string;
  side: 'left' | 'right';
  kind: 'category' | 'year' | 'question' | 'chapter' | 'topic';
  groupId: string;
  label: string;
  tooltipTitle: string;
  tooltipMeta: string;
  color: string;
  radius: number;
  isBridge?: boolean;
  rawId: string;
  x: number;
  y: number;
}

interface CombinedLink {
  source: CombinedNode;
  target: CombinedNode;
  kind: 'cat-q' | 'year-q' | 'kg-hierarchy' | 'kg-edge' | 'cross-bridge';
}

export interface CombinedGraphCallbacks {
  onSelectTopicOrChapter: (id: string, type: 'chapter' | 'topic') => void;
  onSelectQuestion: (questionId: string) => void;
  onClearSelection: () => void;
}

const CATEGORY_META: Array<{ id: string; label: string; color: string; dx: number }> = [
  { id: 'final', label: 'Final Exam', color: '#567ea8', dx: -980 },
  { id: 'homework', label: 'Homework', color: '#679186', dx: -680 },
  { id: 'inclass', label: 'In-Class Exercise', color: '#967aa8', dx: -390 },
  { id: 'sister-exam', label: 'Sister Course', color: '#937162', dx: -140 },
];

const YEAR_SLOTS: Record<number, { x: number; y: number }> = {
  2026: { x: -1080, y: -155 },
  2025: { x: -790, y: -165 },
  2024: { x: -490, y: -160 },
  2023: { x: -245, y: -165 },
  2022: { x: -975, y: 120 },
  2021: { x: -700, y: 135 },
  2020: { x: -445, y: 135 },
  2019: { x: -195, y: 115 },
  2018: { x: -820, y: 385 },
  2017: { x: -510, y: 385 },
};

export class CombinedOverviewRenderer {
  private svg: d3.Selection<SVGSVGElement, unknown, null, undefined>;
  private gRoot: d3.Selection<SVGGElement, unknown, null, undefined>;
  private tooltip: HTMLDivElement;
  private zoomBehavior: d3.ZoomBehavior<SVGSVGElement, unknown>;

  private nodes: CombinedNode[] = [];
  private links: CombinedLink[] = [];
  private selectedNodeId: string | null = null;
  private hoveredNodeId: string | null = null;
  private focusedClusterId: string | null = null;
  private showAllCrossLinks = true;

  private overviewScale = 0.42;
  private currentScale = 0.42;
  private isProgrammaticZoom = false;
  private width = 1000;
  private height = 700;
  private resizeObserver: ResizeObserver | null = null;

  constructor(
    private container: HTMLElement,
    private chapters: Chapter[],
    private topics: TopicNode[],
    private edges: TopicEdge[],
    private questions: QuestionItem[],
    private callbacks: CombinedGraphCallbacks
  ) {
    const rect = container.getBoundingClientRect();
    this.width = Math.max(360, rect.width || 1000);
    this.height = Math.max(360, rect.height || 700);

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
      .scaleExtent([graphScaleFloor(0.22, this.width), 3.0])
      .on('zoom', (event) => {
        this.gRoot.attr('transform', event.transform.toString());
        const prev = this.currentScale;
        this.currentScale = event.transform.k;
        if (!this.isProgrammaticZoom && event.sourceEvent) {
          if (
            this.focusedClusterId &&
            this.currentScale < prev &&
            this.currentScale <= this.overviewScale * 1.28
          ) {
            this.focusedClusterId = null;
          }
          this.updateHighlightState();
        }
      });

    this.svg.call(this.zoomBehavior);
    this.svg.on('click', (event) => {
      if (event.target === this.svg.node()) {
        this.selectedNodeId = null;
        this.focusedClusterId = null;
        this.fitToView(true);
        this.updateHighlightState();
        this.callbacks.onClearSelection();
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
  }

  public render(showAllCrossLinks = true): void {
    this.showAllCrossLinks = showAllCrossLinks;
    this.gRoot.selectAll('*').remove();
    this.nodes = [];
    this.links = [];

    const nodeMap = new Map<string, CombinedNode>();
    const catColors = new Map(CATEGORY_META.map((c) => [c.id, c.color]));

    for (const cat of CATEGORY_META) {
      const count = this.questions.filter((q) => q.category === cat.id).length;
      const n: CombinedNode = {
        id: `cat-${cat.id}`,
        rawId: cat.id,
        side: 'left',
        kind: 'category',
        groupId: `cat-${cat.id}`,
        label: cat.label,
        tooltipTitle: cat.label,
        tooltipMeta: `${count} questions across archive`,
        color: cat.color,
        radius: 19,
        x: cat.dx,
        y: -430,
      };
      this.nodes.push(n);
      nodeMap.set(n.id, n);
    }

    const questionsByYear = d3.group(this.questions, (q) => q.year);
    for (const [yr, qs] of Array.from(questionsByYear.entries()).sort((a, b) => b[0] - a[0])) {
      const slot = YEAR_SLOTS[yr] || { x: -600, y: 0 };
      const yNode: CombinedNode = {
        id: `yr-${yr}`,
        rawId: String(yr),
        side: 'left',
        kind: 'year',
        groupId: `yr-${yr}`,
        label: String(yr),
        tooltipTitle: `${yr} Problem Archive`,
        tooltipMeta: `${qs.length} questions · Click to zoom year`,
        color: '#6e849c',
        radius: 25,
        x: slot.x,
        y: slot.y,
      };
      this.nodes.push(yNode);
      nodeMap.set(yNode.id, yNode);

      const innerCap = Math.min(12, qs.length);
      qs.forEach((q, idx) => {
        const isInner = idx < innerCap;
        const ringIdx = isInner ? idx : idx - innerCap;
        const ringTotal = isInner ? innerCap : Math.max(1, qs.length - innerCap);
        const ringR = isInner ? 58 : 96;
        // Start slightly off 12-o'clock so year heading above sphere stays clean
        const angle = (ringIdx / ringTotal) * Math.PI * 2 + Math.PI * 0.12;
        const qx = slot.x + Math.cos(angle) * ringR;
        const qy = slot.y + Math.sin(angle) * ringR;
        const qNode: CombinedNode = {
          id: `q-${q.id}`,
          rawId: q.id,
          side: 'left',
          kind: 'question',
          groupId: `yr-${yr}`,
          label: q.code,
          tooltipTitle: `${q.label}: ${q.title}`,
          tooltipMeta: `${q.semester}${q.marks ? ' · ' + q.marks + ' marks' : ''} · Click to study PDF`,
          color: catColors.get(q.category) || '#567ea8',
          radius: q.category === 'final' ? 6.8 : 5.6,
          x: qx,
          y: qy,
        };
        this.nodes.push(qNode);
        nodeMap.set(qNode.id, qNode);

        this.links.push({ source: yNode, target: qNode, kind: 'year-q' });
        const catNode = nodeMap.get(`cat-${q.category}`);
        if (catNode) {
          this.links.push({ source: catNode, target: qNode, kind: 'cat-q' });
        }
      });
    }

    const rightOffsetX = 680;
    const rightOffsetY = 20;
    const chapterPositions = new Map<string, { x: number; y: number; color: string }>();

    for (const ch of this.chapters) {
      const cx = rightOffsetX + ch.gridX * 0.96;
      const cy = rightOffsetY + ch.gridY * 0.98;
      chapterPositions.set(ch.id, { x: cx, y: cy, color: ch.color });
      const chNode: CombinedNode = {
        id: `kg-${ch.id}`,
        rawId: ch.id,
        side: 'right',
        kind: 'chapter',
        groupId: `kg-${ch.id}`,
        label: ch.shortTitle,
        tooltipTitle: `${ch.code} · ${ch.title}`,
        tooltipMeta: `${ch.stats.finalQuestionCount} final Qs · ${ch.stats.totalQuestionCount} total linked items`,
        color: ch.color,
        radius: 33,
        x: cx,
        y: cy,
      };
      this.nodes.push(chNode);
      nodeMap.set(chNode.id, chNode);
    }

    const topicsByCh = d3.group(this.topics, (t) => t.chapterId);
    const corridorSeen = new Map<string, number>();

    for (const [cid, chTopics] of topicsByCh.entries()) {
      const chPos = chapterPositions.get(cid)!;
      const locals = chTopics.filter((t) => t.kind !== 'cross-method');
      const bridges = chTopics.filter((t) => t.kind === 'cross-method');

      locals.forEach((t, idx) => {
        const n = locals.length;
        const angle =
          n === 1 ? Math.PI * 0.5 : Math.PI * 0.14 + (idx / Math.max(1, n - 1)) * Math.PI * 0.72;
        const orbitR = 76 + (idx % 2) * 14;
        const tx = chPos.x + Math.cos(angle) * orbitR;
        const ty = chPos.y + Math.sin(angle) * orbitR;
        const cleanShort =
          t.title.replace(/\s*\(.*?\)/g, '').split(':')[0].split('&')[0].trim() || t.title;
        const tNode: CombinedNode = {
          id: `kg-${t.id}`,
          rawId: t.id,
          side: 'right',
          kind: 'topic',
          groupId: `kg-${cid}`,
          label: cleanShort.length > 22 ? `${cleanShort.slice(0, 20)}...` : cleanShort,
          tooltipTitle: t.title,
          tooltipMeta: `Tested in ${t.stats.finalYears.length}/9 finals · ${t.stats.totalQuestions} total Qs`,
          color: chPos.color,
          radius: 8.5 + t.stats.heatScore * 5.5,
          isBridge: false,
          x: tx,
          y: ty,
        };
        this.nodes.push(tNode);
        nodeMap.set(tNode.id, tNode);
        const parentCh = nodeMap.get(`kg-${cid}`);
        if (parentCh) {
          this.links.push({ source: parentCh, target: tNode, kind: 'kg-hierarchy' });
        }
      });

      bridges.forEach((t) => {
        const targets = (t.bridgeTargets || [cid]).filter((tc) => chapterPositions.has(tc));
        let bx = chPos.x;
        let by = chPos.y + 92;
        if (targets.length >= 2) {
          bx = d3.mean(targets, (tc) => chapterPositions.get(tc)!.x) ?? chPos.x;
          by = d3.mean(targets, (tc) => chapterPositions.get(tc)!.y) ?? chPos.y;
          const key = [...targets].sort().join('-');
          const c = corridorSeen.get(key) ?? 0;
          corridorSeen.set(key, c + 1);
          if (c > 0) {
            bx += c * 46;
            by += (c % 2 === 0 ? -1 : 1) * 26;
          }
        }
        const bNode: CombinedNode = {
          id: `kg-${t.id}`,
          rawId: t.id,
          side: 'right',
          kind: 'topic',
          groupId: `kg-${cid}`,
          label: t.shortBridgeLabel || t.title.split(' ')[0],
          tooltipTitle: t.title,
          tooltipMeta: `Cross-chapter bridge · ${t.stats.totalQuestions} total Qs`,
          color: chPos.color,
          radius: 13.5,
          isBridge: true,
          x: bx,
          y: by,
        };
        this.nodes.push(bNode);
        nodeMap.set(bNode.id, bNode);

        for (const tc of targets) {
          const tcNode = nodeMap.get(`kg-${tc}`);
          if (tcNode) {
            this.links.push({ source: bNode, target: tcNode, kind: 'kg-edge' });
          }
        }
      });
    }

    for (const e of this.edges) {
      const s = nodeMap.get(`kg-${e.source}`);
      const t = nodeMap.get(`kg-${e.target}`);
      if (s && t) {
        this.links.push({ source: s, target: t, kind: 'kg-edge' });
      }
    }

    for (const q of this.questions) {
      const qNode = nodeMap.get(`q-${q.id}`);
      if (!qNode) continue;
      for (const tid of q.topicIds) {
        const tNode = nodeMap.get(`kg-${tid}`);
        if (tNode) {
          this.links.push({ source: qNode, target: tNode, kind: 'cross-bridge' });
        }
      }
    }

    // Explicit SVG Z-Layers: Links -> Child Circles -> Major Spheres -> Sub Labels -> Top Major Headings!
    const linkGroup = this.gRoot.append('g').attr('class', 'comb-links');
    const subCircleGroup = this.gRoot.append('g').attr('class', 'comb-sub-nodes');
    const majorCircleGroup = this.gRoot.append('g').attr('class', 'comb-major-nodes');
    const subLabelGroup = this.gRoot.append('g').attr('class', 'comb-sub-labels');
    const majorLabelGroup = this.gRoot.append('g').attr('class', 'comb-major-labels');

    const linkPaths = linkGroup
      .selectAll<SVGPathElement, CombinedLink>('path')
      .data(this.links)
      .join('path')
      .attr('fill', 'none')
      .attr('stroke', (l) => (l.kind === 'cross-bridge' ? '#94a3b8' : '#cbd5e1'));

    const isMajor = (n: CombinedNode) =>
      n.kind === 'chapter' || n.kind === 'year' || n.kind === 'category';

    const subNodesData = this.nodes.filter((n) => !isMajor(n));
    const majorNodesData = this.nodes.filter(isMajor);

    const subEls = subCircleGroup
      .selectAll<SVGGElement, CombinedNode>('g.comb-node')
      .data(subNodesData, (d) => d.id)
      .join('g')
      .attr('class', 'comb-node')
      .attr('cursor', 'grab');

    const majorEls = majorCircleGroup
      .selectAll<SVGGElement, CombinedNode>('g.comb-node')
      .data(majorNodesData, (d) => d.id)
      .join('g')
      .attr('class', 'comb-node')
      .attr('cursor', 'grab');

    const attachCircle = (sel: d3.Selection<SVGGElement, CombinedNode, SVGGElement, unknown>) => {
      sel
        .append('circle')
        .attr('class', 'comb-core')
        .attr('r', (d) => d.radius)
        .attr('fill', (d) => (d.isBridge ? '#f6f3fa' : d.color))
        .attr('stroke', (d) => (d.isBridge ? '#8a79a6' : '#ffffff'))
        .attr('stroke-width', (d) => (d.isBridge ? 2.4 : isMajor(d) ? 2.2 : 1.2));
    };
    attachCircle(subEls);
    attachCircle(majorEls);

    const subLabels = subLabelGroup
      .selectAll<SVGTextElement, CombinedNode>('text.comb-label')
      .data(subNodesData, (d) => d.id)
      .join('text')
      .attr('class', 'comb-label')
      .attr('text-anchor', 'middle')
      .attr('font-size', (d) => (d.isBridge ? 11.5 : 9.5))
      .attr('font-weight', 600)
      .attr('fill', '#334155')
      .attr('paint-order', 'stroke')
      .attr('stroke', '#ffffff')
      .attr('stroke-width', 3.2)
      .attr('pointer-events', 'none')
      .text((d) => d.label);

    const majorLabels = majorLabelGroup
      .selectAll<SVGTextElement, CombinedNode>('text.comb-major-label')
      .data(majorNodesData, (d) => d.id)
      .join('text')
      .attr('class', 'comb-major-label')
      .attr('text-anchor', 'middle')
      .attr('font-size', (d) => (d.kind === 'category' ? 13.5 : 15.5))
      .attr('font-weight', 700)
      .attr('fill', '#0f172a')
      .attr('paint-order', 'stroke')
      .attr('stroke', '#ffffff')
      .attr('stroke-width', 4.2)
      .attr('pointer-events', 'none')
      .text((d) => d.label);

    const syncGeometry = () => {
      linkPaths.attr('d', (l) => {
        const sx = l.source.x;
        const sy = l.source.y;
        const tx = l.target.x;
        const ty = l.target.y;
        if (l.kind === 'cross-bridge' || l.kind === 'cat-q') {
          const mx = (sx + tx) / 2;
          const cy = (sy + ty) / 2 - (l.kind === 'cross-bridge' ? 35 : 0);
          return `M${sx},${sy}Q${mx},${cy} ${tx},${ty}`;
        }
        return `M${sx},${sy}L${tx},${ty}`;
      });
      subEls.attr('transform', (d) => `translate(${d.x},${d.y})`);
      majorEls.attr('transform', (d) => `translate(${d.x},${d.y})`);
      subLabels
        .attr('x', (d) => d.x)
        .attr('y', (d) => d.y + (d.isBridge ? -(d.radius + 7) : d.radius + 11));
      majorLabels
        .attr('x', (d) => d.x)
        .attr('y', (d) => d.y - (d.radius + 12));
    };
    syncGeometry();

    const bindInteractions = (sel: d3.Selection<SVGGElement, CombinedNode, SVGGElement, unknown>) => {
      sel
        .on('click', (event, d) => {
          event.stopPropagation();
          this.selectedNodeId = d.id;
          if (d.kind === 'year' || d.kind === 'chapter') {
            if (this.focusedClusterId === d.groupId) {
              this.focusedClusterId = null;
              this.fitToView(true);
            } else {
              this.zoomToGroup(d.groupId);
            }
            if (d.kind === 'chapter') {
              this.callbacks.onSelectTopicOrChapter(d.rawId, 'chapter');
            }
          } else if (d.kind === 'topic') {
            this.callbacks.onSelectTopicOrChapter(d.rawId, 'topic');
          } else if (d.kind === 'question') {
            this.callbacks.onSelectQuestion(d.rawId);
          }
          this.updateHighlightState();
        })
        .on('mouseenter', (event, d) => {
          this.hoveredNodeId = d.id;
          this.tooltip.innerHTML = `
            <div><strong>${d.tooltipTitle}</strong></div>
            <div class="graph-tooltip-sub tabular">${d.tooltipMeta}</div>
          `;
          this.tooltip.classList.add('visible');
          const rect = this.container.getBoundingClientRect();
          this.tooltip.style.left = `${Math.max(90, Math.min(rect.width - 90, event.clientX - rect.left))}px`;
          this.tooltip.style.top = `${Math.max(48, event.clientY - rect.top)}px`;
          this.updateHighlightState();
        })
        .on('mousemove', (event) => {
          const rect = this.container.getBoundingClientRect();
          this.tooltip.style.left = `${Math.max(90, Math.min(rect.width - 90, event.clientX - rect.left))}px`;
          this.tooltip.style.top = `${Math.max(48, event.clientY - rect.top)}px`;
        })
        .on('mouseleave', () => {
          this.hoveredNodeId = null;
          this.tooltip.classList.remove('visible');
          this.updateHighlightState();
        });
    };
    bindInteractions(subEls);
    bindInteractions(majorEls);

    const drag = d3.drag<SVGGElement, CombinedNode>().on('drag', (event, d) => {
      const dx = event.x - d.x;
      const dy = event.y - d.y;
      d.x = event.x;
      d.y = event.y;
      if (d.kind === 'year' || d.kind === 'chapter') {
        for (const member of this.nodes) {
          if (member !== d && member.groupId === d.groupId && !member.isBridge) {
            member.x += dx;
            member.y += dy;
          }
        }
      }
      syncGeometry();
    });
    subEls.call(drag);
    majorEls.call(drag);

    setTimeout(() => {
      this.fitToView(false);
      this.updateHighlightState();
    }, 20);
  }

  public setShowAllCrossLinks(showAll: boolean): void {
    this.showAllCrossLinks = showAll;
    this.updateHighlightState();
  }

  private zoomToGroup(groupId: string): void {
    this.focusedClusterId = groupId;
    const members = this.nodes.filter((n) => n.groupId === groupId);
    if (members.length === 0) return;

    const xs = members.map((n) => n.x);
    const ys = members.map((n) => n.y);
    const minX = Math.min(...xs) - 95;
    const maxX = Math.max(...xs) + 95;
    const minY = Math.min(...ys) - 95;
    const maxY = Math.max(...ys) + 95;
    const bw = Math.max(180, maxX - minX);
    const bh = Math.max(180, maxY - minY);
    const scale = Math.min(2.1, Math.max(1.15, 0.82 * Math.min(this.width / bw, this.height / bh)));
    const tx = this.width / 2 - ((minX + maxX) / 2) * scale;
    const ty = this.height / 2 - ((minY + maxY) / 2) * scale;

    this.isProgrammaticZoom = true;
    this.svg
      .transition()
      .duration(460)
      .ease(d3.easeCubicOut)
      .call(this.zoomBehavior.transform, d3.zoomIdentity.translate(tx, ty).scale(scale))
      .on('end interrupt', () => {
        this.isProgrammaticZoom = false;
        this.updateHighlightState();
      });
    this.updateHighlightState();
  }

  private updateHighlightState(): void {
    const activeId = this.hoveredNodeId || this.selectedNodeId;
    const zoomedDetail = this.currentScale >= this.overviewScale * 1.55;

    const connectedIds = new Set<string>();
    if (activeId) {
      connectedIds.add(activeId);
      const seedNode = this.nodes.find((n) => n.id === activeId);
      const seedSet = new Set<string>([activeId]);
      if (seedNode && (seedNode.kind === 'chapter' || seedNode.kind === 'year')) {
        for (const n of this.nodes) {
          if (n.groupId === seedNode.groupId) {
            seedSet.add(n.id);
            connectedIds.add(n.id);
          }
        }
      }
      for (const l of this.links) {
        if (seedSet.has(l.source.id)) connectedIds.add(l.target.id);
        if (seedSet.has(l.target.id)) connectedIds.add(l.source.id);
      }
    }

    const nodeOpacity = (d: CombinedNode) => {
      if (activeId) return connectedIds.has(d.id) ? 1 : 0.16;
      if (this.focusedClusterId) return d.groupId === this.focusedClusterId ? 1 : 0.22;
      return 1;
    };

    this.gRoot
      .selectAll<SVGGElement, CombinedNode>('g.comb-node')
      .attr('opacity', nodeOpacity)
      .select<SVGCircleElement>('.comb-core')
      .attr('stroke', (d) =>
        d.id === this.selectedNodeId ? '#0f172a' : d.isBridge ? '#8a79a6' : '#ffffff'
      );

    this.gRoot
      .selectAll<SVGTextElement, CombinedNode>('text.comb-major-label')
      .attr('opacity', nodeOpacity);

    this.gRoot
      .selectAll<SVGTextElement, CombinedNode>('text.comb-label')
      .attr('opacity', (d) => {
        if (d.isBridge) return nodeOpacity(d);
        if (d.id === this.hoveredNodeId || d.id === this.selectedNodeId) return 1;
        if (activeId && connectedIds.has(d.id) && d.kind === 'topic') return 1;
        if (this.focusedClusterId && d.groupId === this.focusedClusterId) return 1;
        if (zoomedDetail) return 1;
        if (d.kind === 'question') return activeId ? (connectedIds.has(d.id) ? 0.9 : 0.08) : 0.72;
        return 0;
      });

    this.gRoot
      .selectAll<SVGPathElement, CombinedLink>('.comb-links path')
      .attr('stroke-opacity', (l) => {
        if (activeId) {
          const hit =
            connectedIds.has(l.source.id) &&
            connectedIds.has(l.target.id) &&
            (l.source.id === activeId ||
              l.target.id === activeId ||
              l.source.groupId === activeId ||
              l.target.groupId === activeId);
          if (hit) return l.kind === 'cross-bridge' ? 0.65 : 0.8;
          return 0.025;
        }
        if (l.kind === 'year-q' || l.kind === 'kg-hierarchy') return 0.55;
        if (l.kind === 'kg-edge') return 0.35;
        if (l.kind === 'cat-q') return 0.07;
        return this.showAllCrossLinks ? 0.065 : 0;
      })
      .attr('stroke', (l) => {
        if (activeId && l.kind === 'cross-bridge') {
          if (
            l.source.id === activeId ||
            l.target.id === activeId ||
            l.source.groupId === activeId ||
            l.target.groupId === activeId
          ) {
            return l.target.color || '#567ea8';
          }
        }
        return l.kind === 'cross-bridge' ? '#94a3b8' : '#cbd5e1';
      })
      .attr('stroke-width', (l) => {
        if (activeId && (l.source.id === activeId || l.target.id === activeId)) {
          return 1.9;
        }
        return l.kind === 'cross-bridge' ? 0.85 : 1.2;
      });
  }

  public fitToView(animate = true): void {
    if (this.nodes.length === 0) return;
    const xs = this.nodes.map((n) => n.x);
    const ys = this.nodes.map((n) => n.y);
    const minX = Math.min(...xs) - 105;
    const maxX = Math.max(...xs) + 115;
    const minY = Math.min(...ys) - 95;
    const maxY = Math.max(...ys) + 95;
    const bw = Math.max(300, maxX - minX);
    const bh = Math.max(300, maxY - minY);
    const scale = Math.min(1.0, Math.max(graphScaleFloor(0.24, this.width), 0.93 * Math.min(this.width / bw, this.height / bh)));
    this.overviewScale = scale;

    const tx = this.width / 2 - ((minX + maxX) / 2) * scale;
    const ty = this.height / 2 - ((minY + maxY) / 2) * scale;
    const transform = d3.zoomIdentity.translate(tx, ty).scale(scale);

    this.isProgrammaticZoom = true;
    if (animate) {
      this.svg
        .transition()
        .duration(420)
        .ease(d3.easeCubicOut)
        .call(this.zoomBehavior.transform, transform)
        .on('end interrupt', () => {
          this.isProgrammaticZoom = false;
          this.updateHighlightState();
        });
    } else {
      this.svg.call(this.zoomBehavior.transform, transform);
      this.isProgrammaticZoom = false;
    }
  }
}
