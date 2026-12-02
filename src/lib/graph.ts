// Attack graph helpers: parent normalisation and a tidy top-down tree layout.
// Pure functions (no DOM) so they can be unit tested.

export interface GraphStepLike {
  parentIndex?: number;
  edgeLabel?: string;
}

/**
 * Valid parent for every step. Missing (analyses cached before graphs
 * existed), out-of-range or forward references fall back to the previous
 * step, so the result is always a forest where parents precede children.
 */
export function normalizeParents(steps: GraphStepLike[]): number[] {
  return steps.map((s, i) => {
    if (i === 0) return -1;
    const p = s.parentIndex;
    if (p === -1) return -1; // an explicit extra root (rare; e.g. two independent entry points)
    if (typeof p === 'number' && Number.isInteger(p) && p >= 0 && p < i) return p;
    return i - 1;
  });
}

/** True when the steps form a single straight chain (each step's parent is the one before it). */
export function isLinear(steps: GraphStepLike[]): boolean {
  return normalizeParents(steps).every((p, i) => p === i - 1);
}

export interface LayoutOptions {
  nodeWidth: number;
  nodeHeight: number;
  gapX: number;
  gapY: number;
}

export interface LayoutNode {
  index: number;
  depth: number;
  x: number; // left
  y: number; // top
}

export interface LayoutEdge {
  from: number;
  to: number;
  label: string;
  /** Orthogonal path: parent bottom-center → down → across → child top-center. */
  points: [number, number][];
  /** Where to draw the edge label (center). */
  labelAt: [number, number];
}

export interface GraphLayout {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  width: number;
  height: number;
}

export const DEFAULT_LAYOUT: LayoutOptions = { nodeWidth: 236, nodeHeight: 108, gapX: 40, gapY: 76 };

export function layoutGraph(steps: GraphStepLike[], opts: LayoutOptions = DEFAULT_LAYOUT): GraphLayout {
  const parents = normalizeParents(steps);
  const children: number[][] = steps.map(() => []);
  const roots: number[] = [];
  parents.forEach((p, i) => (p === -1 ? roots.push(i) : children[p].push(i)));

  // Tidy tree: leaves take consecutive columns, parents sit centered over their children.
  const col = new Array<number>(steps.length).fill(0);
  const depth = new Array<number>(steps.length).fill(0);
  let nextLeaf = 0;
  const place = (i: number, d: number): void => {
    depth[i] = d;
    if (children[i].length === 0) {
      col[i] = nextLeaf++;
      return;
    }
    for (const c of children[i]) place(c, d + 1);
    const first = col[children[i][0]];
    const last = col[children[i][children[i].length - 1]];
    col[i] = (first + last) / 2;
  };
  for (const r of roots) place(r, 0);

  const stepX = opts.nodeWidth + opts.gapX;
  const stepY = opts.nodeHeight + opts.gapY;
  const nodes: LayoutNode[] = steps.map((_, i) => ({ index: i, depth: depth[i], x: col[i] * stepX, y: depth[i] * stepY }));

  const edges: LayoutEdge[] = [];
  parents.forEach((p, i) => {
    if (p === -1) return;
    const a = nodes[p];
    const b = nodes[i];
    const x1 = a.x + opts.nodeWidth / 2;
    const y1 = a.y + opts.nodeHeight;
    const x2 = b.x + opts.nodeWidth / 2;
    const y2 = b.y;
    const yMid = y1 + Math.min(18, (y2 - y1) / 3);
    const points: [number, number][] = x1 === x2 ? [[x1, y1], [x2, y2]] : [[x1, y1], [x1, yMid], [x2, yMid], [x2, y2]];
    // Label on the child's own vertical segment so siblings' labels never collide.
    const labelAt: [number, number] = [x2, x1 === x2 ? (y1 + y2) / 2 : (yMid + y2) / 2];
    edges.push({ from: p, to: i, label: steps[i].edgeLabel ?? '', points, labelAt });
  });

  const width = nodes.length ? Math.max(...nodes.map((n) => n.x)) + opts.nodeWidth : 0;
  const height = nodes.length ? Math.max(...nodes.map((n) => n.y)) + opts.nodeHeight : 0;
  return { nodes, edges, width, height };
}

/** SVG path string for an edge's points with small rounded corners. */
export function edgePath(points: [number, number][], radius = 8): string {
  if (points.length === 2) return `M${points[0][0]},${points[0][1]} L${points[1][0]},${points[1][1]}`;
  let d = `M${points[0][0]},${points[0][1]}`;
  for (let k = 1; k < points.length - 1; k++) {
    const [px, py] = points[k - 1];
    const [cx, cy] = points[k];
    const [nx, ny] = points[k + 1];
    const r = Math.min(radius, Math.abs(cx - px) / 2 || radius, Math.abs(cy - py) / 2 || radius, Math.abs(nx - cx) / 2 || radius, Math.abs(ny - cy) / 2 || radius);
    const inX = cx - Math.sign(cx - px) * r;
    const inY = cy - Math.sign(cy - py) * r;
    const outX = cx + Math.sign(nx - cx) * r;
    const outY = cy + Math.sign(ny - cy) * r;
    d += ` L${inX},${inY} Q${cx},${cy} ${outX},${outY}`;
  }
  const last = points[points.length - 1];
  return `${d} L${last[0]},${last[1]}`;
}
