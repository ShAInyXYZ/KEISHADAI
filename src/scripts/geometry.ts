/** 2D point */
export interface Point {
  x: number;
  y: number;
}

/** Layer inside a frame */
export type BlendMode = 'normal' | 'multiply' | 'screen' | 'overlay' | 'soft-light' | 'hard-light' | 'difference';

export type BalloonStyle = 'speech' | 'thought' | 'shout' | 'whisper' | 'narration' | 'sfx';

export interface Layer {
  id: number;
  name: string;
  type: 'empty' | 'image' | 'generated' | 'balloon';
  imageData?: string; // data URL or file path
  opacity: number;
  visible: boolean;
  locked?: boolean;
  blendMode?: BlendMode;
  // Balloon-specific
  balloonStyle?: BalloonStyle;
  balloonText?: string;
  balloonFontSize?: number;   // font size in page units (default 28)
  balloonTailTipX?: number;   // tail tip offset from balloon center (page units)
  balloonTailTipY?: number;
  balloonTailWidth?: number;  // tail base half-width (page units, default 10)
}

/** A frame is a polygon with typed edges and layers */
export interface Frame {
  id: number;
  vertices: Point[];
  /** Per-edge: true = outer (margin boundary), false = inner (cut edge) */
  outerEdges: boolean[];
  selected: boolean;
  layers: Layer[];
}

/** A cut point on a frame edge */
export interface CutPoint {
  frameId: number;
  edgeIndex: number;
  t: number;
  pos: Point;
}

/** Distance from point to line segment */
export function pointToSegment(
  p: Point, a: Point, b: Point
): { dist: number; closest: Point; t: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return { dist: Math.hypot(p.x - a.x, p.y - a.y), closest: a, t: 0 };
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const closest = { x: a.x + t * dx, y: a.y + t * dy };
  return { dist: Math.hypot(p.x - closest.x, p.y - closest.y), closest, t };
}

/** Check if point is inside polygon (ray casting) */
export function pointInPolygon(p: Point, verts: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = verts.length - 1; i < verts.length; j = i++) {
    const xi = verts[i].x, yi = verts[i].y;
    const xj = verts[j].x, yj = verts[j].y;
    if ((yi > p.y) !== (yj > p.y) && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Compute polygon area (signed) */
export function polygonArea(verts: Point[]): number {
  let area = 0;
  for (let i = 0; i < verts.length; i++) {
    const j = (i + 1) % verts.length;
    area += verts[i].x * verts[j].y;
    area -= verts[j].x * verts[i].y;
  }
  return area / 2;
}

/** Find closest edge of a frame to a point. skipOuter=true skips margin edges. */
export function findClosestEdge(
  p: Point, frame: Frame, maxDist: number, skipOuter = false
): { edgeIndex: number; t: number; pos: Point; dist: number } | null {
  const verts = frame.vertices;
  let best: { edgeIndex: number; t: number; pos: Point; dist: number } | null = null;

  for (let i = 0; i < verts.length; i++) {
    if (skipOuter && frame.outerEdges[i]) continue;
    const j = (i + 1) % verts.length;
    const { dist, closest, t } = pointToSegment(p, verts[i], verts[j]);
    if (dist < maxDist && (!best || dist < best.dist)) {
      best = { edgeIndex: i, t, pos: closest, dist };
    }
  }
  return best;
}

/** Find closest vertex of a frame to a point */
export function findClosestVertex(
  p: Point, frame: Frame, maxDist: number
): { vertexIndex: number; dist: number } | null {
  let best: { vertexIndex: number; dist: number } | null = null;
  for (let i = 0; i < frame.vertices.length; i++) {
    const v = frame.vertices[i];
    const dist = Math.hypot(p.x - v.x, p.y - v.y);
    if (dist < maxDist && (!best || dist < best.dist)) {
      best = { vertexIndex: i, dist };
    }
  }
  return best;
}

/**
 * If two points are nearly aligned on one axis (within threshold pixels),
 * equalize that axis so the line becomes perfectly horizontal or vertical.
 * threshold is in page units.
 */
export function alignAxis(p1: Point, p2: Point, threshold: number): Point {
  if (threshold <= 0) return p2;
  const dx = Math.abs(p2.x - p1.x);
  const dy = Math.abs(p2.y - p1.y);

  // Nearly same Y → snap horizontal
  if (dy < threshold) return { x: p2.x, y: p1.y };
  // Nearly same X → snap vertical
  if (dx < threshold) return { x: p1.x, y: p2.y };

  return p2;
}

/**
 * Split a frame into two frames along a cut line.
 * Tracks outer vs inner edges properly.
 */
export function splitFrame(
  frame: Frame, cut1: CutPoint, cut2: CutPoint, nextId: () => number
): [Frame, Frame] {
  const verts = frame.vertices;
  const outer = frame.outerEdges;
  const n = verts.length;

  let c1 = cut1;
  let c2 = cut2;
  if (c1.edgeIndex > c2.edgeIndex || (c1.edgeIndex === c2.edgeIndex && c1.t > c2.t)) {
    [c1, c2] = [c2, c1];
  }

  // Build polygon A: cut1 → edges → cut2 → (cut edge back)
  const polyA: Point[] = [{ ...c1.pos }];
  const outerA: boolean[] = [];

  // Edge from c1.pos along remainder of c1's edge
  outerA.push(outer[c1.edgeIndex]); // inherits outer status
  for (let i = c1.edgeIndex + 1; i <= c2.edgeIndex; i++) {
    polyA.push({ ...verts[i % n] });
    if (i < c2.edgeIndex) {
      outerA.push(outer[i % n]);
    } else {
      outerA.push(outer[i % n]); // partial edge to c2
    }
  }
  polyA.push({ ...c2.pos });
  outerA.push(false); // the cut edge itself — always inner

  // Build polygon B: cut2 → edges → cut1 → (cut edge back)
  const polyB: Point[] = [{ ...c2.pos }];
  const outerB: boolean[] = [];

  outerB.push(outer[c2.edgeIndex]); // remainder of c2's edge
  for (let i = c2.edgeIndex + 1; i < n + c1.edgeIndex + 1; i++) {
    polyB.push({ ...verts[i % n] });
    if (i < n + c1.edgeIndex) {
      outerB.push(outer[i % n]);
    } else {
      outerB.push(outer[i % n]); // partial edge to c1
    }
  }
  polyB.push({ ...c1.pos });
  outerB.push(false); // the cut edge — always inner

  return [
    { id: nextId(), vertices: polyA, outerEdges: outerA, selected: false, layers: [] },
    { id: nextId(), vertices: polyB, outerEdges: outerB, selected: false, layers: [] },
  ];
}

/**
 * Inset polygon with per-edge gutter using offset line intersection.
 * Outer edges (on margin) get 0 inset — their lines stay put.
 * Inner edges (cut lines) get halfGutter inset.
 * Each vertex is the intersection of its two adjacent offset lines.
 */
export function insetPolygonPerEdge(
  verts: Point[], outerEdges: boolean[], halfGutter: number
): Point[] {
  if (verts.length < 3) return verts;
  const n = verts.length;

  // Build offset lines: for each edge, compute the line shifted inward by its gutter
  const lines: { a: Point; b: Point }[] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const g = outerEdges[i] ? 0 : halfGutter;

    if (g === 0) {
      // No offset — line stays at original edge
      lines.push({ a: { ...verts[i] }, b: { ...verts[j] } });
    } else {
      // Offset inward by g
      const dx = verts[j].x - verts[i].x;
      const dy = verts[j].y - verts[i].y;
      const len = Math.hypot(dx, dy);
      if (len < 1e-8) {
        lines.push({ a: { ...verts[i] }, b: { ...verts[j] } });
        continue;
      }
      // Inward normal (for CW winding this points inward)
      const nx = -dy / len * g;
      const ny = dx / len * g;
      lines.push({
        a: { x: verts[i].x + nx, y: verts[i].y + ny },
        b: { x: verts[j].x + nx, y: verts[j].y + ny },
      });
    }
  }

  // Each vertex of the inset polygon = intersection of line[prevEdge] and line[currEdge]
  const result: Point[] = [];
  for (let i = 0; i < n; i++) {
    const prevEdge = (i - 1 + n) % n;
    const currEdge = i;
    const pt = lineIntersection(
      lines[prevEdge].a, lines[prevEdge].b,
      lines[currEdge].a, lines[currEdge].b
    );
    if (pt) {
      result.push(pt);
    } else {
      // Lines are parallel/collinear (T-junction from insertPointIntoNeighbors).
      // Just use the midpoint of the two offset lines' closest points to the vertex.
      // Both lines are offset the same direction, so pick either one's closest point.
      const g = outerEdges[currEdge] ? 0 : halfGutter;
      if (g === 0) {
        result.push({ ...verts[i] });
      } else {
        // Offset perpendicular to the edge direction
        const dx = verts[(i + 1) % n].x - verts[i].x;
        const dy = verts[(i + 1) % n].y - verts[i].y;
        const len = Math.hypot(dx, dy);
        if (len < 1e-8) {
          result.push({ ...verts[i] });
        } else {
          result.push({
            x: verts[i].x + (-dy / len) * g,
            y: verts[i].y + (dx / len) * g,
          });
        }
      }
    }
  }

  return result;
}

/** Intersect two lines (each defined by two points). Returns null if parallel. */
function lineIntersection(a1: Point, a2: Point, b1: Point, b2: Point): Point | null {
  const d1x = a2.x - a1.x, d1y = a2.y - a1.y;
  const d2x = b2.x - b1.x, d2y = b2.y - b1.y;
  const cross = d1x * d2y - d1y * d2x;
  if (Math.abs(cross) < 1e-10) return null;
  const t = ((b1.x - a1.x) * d2y - (b1.y - a1.y) * d2x) / cross;
  return { x: a1.x + t * d1x, y: a1.y + t * d1y };
}

/**
 * Compute reading order for frames.
 * Returns an array mapping frame index → reading order number (1-based).
 *
 * Algorithm: cluster frames into rows by top-edge Y proximity,
 * sort rows top-to-bottom, sort within rows by X (RTL or LTR).
 */
export function computeReadingOrder(frames: Frame[], rtl: boolean): number[] {
  if (frames.length === 0) return [];

  // Compute bounding boxes
  const bboxes = frames.map(f => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const v of f.vertices) {
      if (v.x < minX) minX = v.x;
      if (v.y < minY) minY = v.y;
      if (v.x > maxX) maxX = v.x;
      if (v.y > maxY) maxY = v.y;
    }
    return { minX, minY, maxX, maxY, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
  });

  // Find average frame height to set the row clustering threshold
  const avgHeight = bboxes.reduce((s, b) => s + (b.maxY - b.minY), 0) / bboxes.length;
  const rowThreshold = avgHeight * 0.3; // frames within 30% of avg height are same row

  // Sort all frames by their top-edge Y
  const sorted = frames.map((_, i) => i).sort((a, b) => bboxes[a].minY - bboxes[b].minY);

  // Cluster into rows by top-edge proximity
  const rows: number[][] = [];
  let currentRow: number[] = [sorted[0]];
  let rowTopY = bboxes[sorted[0]].minY;

  for (let i = 1; i < sorted.length; i++) {
    const idx = sorted[i];
    const topY = bboxes[idx].minY;

    if (topY - rowTopY < rowThreshold) {
      // Same row
      currentRow.push(idx);
    } else {
      // New row
      rows.push(currentRow);
      currentRow = [idx];
      rowTopY = topY;
    }
  }
  rows.push(currentRow);

  // Sort within each row by X
  for (const row of rows) {
    row.sort((a, b) => {
      return rtl
        ? bboxes[b].cx - bboxes[a].cx
        : bboxes[a].cx - bboxes[b].cx;
    });
  }

  // Flatten into reading order
  const order = new Array(frames.length).fill(0);
  let num = 1;
  for (const row of rows) {
    for (const idx of row) {
      order[idx] = num++;
    }
  }

  return order;
}

function normalizeVec(v: Point): Point {
  const len = Math.hypot(v.x, v.y);
  return len > 1e-8 ? { x: v.x / len, y: v.y / len } : { x: 0, y: 0 };
}
