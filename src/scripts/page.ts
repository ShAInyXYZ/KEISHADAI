import { Frame, Point, splitFrame, CutPoint, findClosestEdge, findClosestVertex, polygonArea, pointInPolygon, alignAxis } from './geometry';

import { PageFormat } from './formats';

let idCounter = 0;
function nextId(): number { return ++idCounter; }

/** Ensure idCounter is above all existing frame IDs and fix any duplicates */
export function syncIdCounter(pages: Page[]) {
  const seen = new Set<number>();
  for (const page of pages) {
    for (const frame of page.frames) {
      if (frame.id > idCounter) idCounter = frame.id;
      if (seen.has(frame.id)) {
        // Duplicate found — assign a new unique ID
        frame.id = nextId();
      }
      seen.add(frame.id);
    }
  }
}

export interface Page {
  id: number;
  format: PageFormat;
  frames: Frame[];
  margin: number;
  undoStack: Frame[][];
  redoStack: Frame[][];
}

/** Create a new page with one frame inset by margin — all 4 edges are outer */
export function createPage(format: PageFormat, margin = 100): Page {
  const frame: Frame = {
    id: nextId(),
    vertices: [
      { x: margin, y: margin },
      { x: format.width - margin, y: margin },
      { x: format.width - margin, y: format.height - margin },
      { x: margin, y: format.height - margin },
    ],
    outerEdges: [true, true, true, true], // all 4 edges are on the margin boundary
    selected: false,
    layers: [],
  };

  return {
    id: nextId(),
    format,
    frames: [frame],
    margin,
    undoStack: [],
    redoStack: [],
  };
}

/** Update margin — rescales all frame vertices proportionally */
export function setPageMargin(page: Page, newMargin: number) {
  const oldMargin = page.margin;
  if (oldMargin === newMargin) return;

  const fmt = page.format;
  const oldInnerW = fmt.width - oldMargin * 2;
  const oldInnerH = fmt.height - oldMargin * 2;
  const newInnerW = fmt.width - newMargin * 2;
  const newInnerH = fmt.height - newMargin * 2;

  if (oldInnerW <= 0 || oldInnerH <= 0 || newInnerW <= 0 || newInnerH <= 0) return;

  for (const frame of page.frames) {
    for (const v of frame.vertices) {
      v.x = ((v.x - oldMargin) / oldInnerW) * newInnerW + newMargin;
      v.y = ((v.y - oldMargin) / oldInnerH) * newInnerH + newMargin;
    }
  }

  page.margin = newMargin;
}

function pushUndo(page: Page) {
  page.undoStack.push(JSON.parse(JSON.stringify(page.frames)));
  page.redoStack = [];
  if (page.undoStack.length > 50) page.undoStack.shift();
}

export function undo(page: Page): boolean {
  if (page.undoStack.length === 0) return false;
  page.redoStack.push(JSON.parse(JSON.stringify(page.frames)));
  page.frames = page.undoStack.pop()!;
  return true;
}

export function redo(page: Page): boolean {
  if (page.redoStack.length === 0) return false;
  page.undoStack.push(JSON.parse(JSON.stringify(page.frames)));
  page.frames = page.redoStack.pop()!;
  return true;
}

/** Find which frame a point is inside */
export function frameAtPoint(page: Page, p: Point): Frame | null {
  for (let i = page.frames.length - 1; i >= 0; i--) {
    if (pointInPolygon(p, page.frames[i].vertices)) {
      return page.frames[i];
    }
  }
  return null;
}

/** Snap to nearest frame edge — prefers edges of the frame the cursor is inside */
export function snapToEdge(
  page: Page, canvasPoint: Point, threshold: number
): CutPoint | null {
  // First, find which frame the cursor is inside
  const insideFrame = frameAtPoint(page, canvasPoint);

  // If cursor is inside a frame, only snap to that frame's edges
  if (insideFrame) {
    const hit = findClosestEdge(canvasPoint, insideFrame, threshold);
    if (hit) {
      return {
        frameId: insideFrame.id,
        edgeIndex: hit.edgeIndex,
        t: hit.t,
        pos: hit.pos,
      };
    }
  }

  // Fallback: snap to any frame's edge (for when cursor is in the gutter)
  let best: (CutPoint & { dist: number }) | null = null;
  for (const frame of page.frames) {
    const hit = findClosestEdge(canvasPoint, frame, threshold);
    if (hit && (!best || hit.dist < best.dist)) {
      best = {
        frameId: frame.id,
        edgeIndex: hit.edgeIndex,
        t: hit.t,
        pos: hit.pos,
        dist: hit.dist,
      };
    }
  }

  return best;
}

/** Find closest vertex on any selected frame */
export function snapToVertex(
  page: Page, p: Point, threshold: number
): { frameId: number; vertexIndex: number } | null {
  for (const frame of page.frames) {
    if (!frame.selected) continue;
    const hit = findClosestVertex(p, frame, threshold);
    if (hit) return { frameId: frame.id, vertexIndex: hit.vertexIndex };
  }
  return null;
}

/**
 * Execute a cut with auto-straightening.
 */
export function executeCut(page: Page, c1: CutPoint, c2: CutPoint): boolean {
  if (c1.frameId !== c2.frameId) return false;
  if (c1.edgeIndex === c2.edgeIndex) return false;

  const frameIdx = page.frames.findIndex(f => f.id === c1.frameId);
  if (frameIdx === -1) return false;

  const frame = page.frames[frameIdx];

  // Align axis: if nearly same X or Y, snap to perfect h/v
  const snapped = alignAxis(c1.pos, c2.pos, 40);

  const adjustedC2: CutPoint = {
    ...c2,
    pos: snapped,
  };

  pushUndo(page);

  const [newA, newB] = splitFrame(frame, c1, adjustedC2, nextId);

  const areaA = Math.abs(polygonArea(newA.vertices));
  const areaB = Math.abs(polygonArea(newB.vertices));
  if (areaA < 100 || areaB < 100) {
    page.undoStack.pop();
    return false;
  }

  page.frames.splice(frameIdx, 1, newA, newB);

  // Insert cut points into neighboring frames that share those edges.
  insertPointIntoNeighbors(page, c1.pos);
  insertPointIntoNeighbors(page, adjustedC2.pos);

  // Validate all frames have consistent outerEdges arrays
  validateOuterEdges(page);

  return true;
}

/**
 * If a point lies on an edge of another frame (but isn't already a vertex),
 * insert it as a new vertex into that frame's polygon.
 * This keeps all frames' edges aligned at cut intersections.
 */
function insertPointIntoNeighbors(page: Page, pt: Point) {
  const epsilon = 2;

  for (const frame of page.frames) {
    // Skip if this frame already has a vertex at this point
    const alreadyHas = frame.vertices.some(
      v => Math.abs(v.x - pt.x) < epsilon && Math.abs(v.y - pt.y) < epsilon
    );
    if (alreadyHas) continue;

    // Check each edge to see if this point lies on it
    for (let i = 0; i < frame.vertices.length; i++) {
      const a = frame.vertices[i];
      const b = frame.vertices[(i + 1) % frame.vertices.length];

      // Check if pt is on segment a→b
      const { dist, t } = pointToSegmentResult(pt, a, b);
      if (dist < epsilon && t > 0.001 && t < 0.999) {
        // Insert the point between vertex i and i+1
        frame.vertices.splice(i + 1, 0, { ...pt });
        // Insert matching outerEdge entry — inherits the edge type of the edge we're splitting
        const edgeType = frame.outerEdges[i];
        frame.outerEdges.splice(i + 1, 0, edgeType);
        break; // only insert once per frame
      }
    }
  }
}

/**
 * Recalculate outerEdges for all frames based on actual geometry.
 * An edge is "outer" if its midpoint lies on the margin boundary.
 */
function validateOuterEdges(page: Page) {
  const m = page.margin;
  const w = page.format.width;
  const h = page.format.height;
  const epsilon = 3;

  for (const frame of page.frames) {
    // Ensure array length matches
    while (frame.outerEdges.length < frame.vertices.length) {
      frame.outerEdges.push(false);
    }
    frame.outerEdges.length = frame.vertices.length;

    // Recalculate: an edge is outer if BOTH endpoints sit on the same margin line
    for (let i = 0; i < frame.vertices.length; i++) {
      const a = frame.vertices[i];
      const b = frame.vertices[(i + 1) % frame.vertices.length];

      const aOnTop = Math.abs(a.y - m) < epsilon;
      const bOnTop = Math.abs(b.y - m) < epsilon;
      const aOnBottom = Math.abs(a.y - (h - m)) < epsilon;
      const bOnBottom = Math.abs(b.y - (h - m)) < epsilon;
      const aOnLeft = Math.abs(a.x - m) < epsilon;
      const bOnLeft = Math.abs(b.x - m) < epsilon;
      const aOnRight = Math.abs(a.x - (w - m)) < epsilon;
      const bOnRight = Math.abs(b.x - (w - m)) < epsilon;

      frame.outerEdges[i] = (
        (aOnTop && bOnTop) ||
        (aOnBottom && bOnBottom) ||
        (aOnLeft && bOnLeft) ||
        (aOnRight && bOnRight)
      );
    }
  }
}

function pointToSegmentResult(p: Point, a: Point, b: Point): { dist: number; t: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return { dist: Math.hypot(p.x - a.x, p.y - a.y), t: 0 };
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const cx = a.x + t * dx;
  const cy = a.y + t * dy;
  return { dist: Math.hypot(p.x - cx, p.y - cy), t };
}

/** The 4 outer margin corners — these are never draggable */
function getMarginCorners(page: Page): Point[] {
  const m = page.margin;
  const w = page.format.width;
  const h = page.format.height;
  return [
    { x: m, y: m },
    { x: w - m, y: m },
    { x: w - m, y: h - m },
    { x: m, y: h - m },
  ];
}

function isMarginCorner(page: Page, p: Point): boolean {
  const corners = getMarginCorners(page);
  const epsilon = 2;
  return corners.some(c => Math.abs(c.x - p.x) < epsilon && Math.abs(c.y - p.y) < epsilon);
}

/** Check which margin edge(s) a point sits on, returns constraint axis */
function getMarginConstraint(page: Page, p: Point): 'horizontal' | 'vertical' | null {
  const m = page.margin;
  const w = page.format.width;
  const h = page.format.height;
  const epsilon = 2;

  const onTop = Math.abs(p.y - m) < epsilon;
  const onBottom = Math.abs(p.y - (h - m)) < epsilon;
  const onLeft = Math.abs(p.x - m) < epsilon;
  const onRight = Math.abs(p.x - (w - m)) < epsilon;

  // On a horizontal margin edge → can only slide horizontally
  if (onTop || onBottom) return 'horizontal';
  // On a vertical margin edge → can only slide vertically
  if (onLeft || onRight) return 'vertical';

  return null;
}

/**
 * Collect unique directions of INNER (cut) edges passing through a vertex.
 * Only non-outer edges count — these are the cut lines the point should slide along.
 */
function getCutEdgeDirections(page: Page, pos: Point): Point[] {
  const epsilon = 2;
  const dirs: Point[] = [];

  for (const f of page.frames) {
    for (let i = 0; i < f.vertices.length; i++) {
      if (Math.abs(f.vertices[i].x - pos.x) < epsilon &&
          Math.abs(f.vertices[i].y - pos.y) < epsilon) {
        const n = f.vertices.length;
        const prevIdx = (i - 1 + n) % n;
        const nextIdx = (i + 1) % n;

        // Check edge from prev→this (edge index prevIdx)
        if (!f.outerEdges[prevIdx]) {
          addUniqueDir(dirs, pos, f.vertices[prevIdx]);
        }
        // Check edge from this→next (edge index i)
        if (!f.outerEdges[i]) {
          addUniqueDir(dirs, pos, f.vertices[nextIdx]);
        }
      }
    }
  }

  return dirs;
}

function addUniqueDir(dirs: Point[], from: Point, to: Point) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len < 1) return;
  const dir = { x: dx / len, y: dy / len };

  const isDuplicate = dirs.some(d => {
    const dot = d.x * dir.x + d.y * dir.y;
    return Math.abs(dot) > 0.95;
  });
  if (!isDuplicate) {
    dirs.push(dir);
  }
}

/**
 * Move a vertex and all coincident vertices on other frames.
 * Margin-edge points slide along their edge.
 * Interior points slide along the closest connected edge direction.
 */
export function moveSharedVertex(page: Page, frameId: number, vertexIndex: number, newPos: Point) {
  const frame = page.frames.find(f => f.id === frameId);
  if (!frame) return;

  const oldPos = frame.vertices[vertexIndex];
  const epsilon = 2;

  // Never move margin corners
  if (isMarginCorner(page, oldPos)) return;

  // Determine constraint
  const marginConstraint = getMarginConstraint(page, oldPos);
  let constrained: Point;

  if (marginConstraint === 'horizontal') {
    constrained = { x: newPos.x, y: oldPos.y };
  } else if (marginConstraint === 'vertical') {
    constrained = { x: oldPos.x, y: newPos.y };
  } else {
    // Interior vertex — slide along the cut edge it belongs to.
    // Find inner (non-outer) edges connected to this vertex — those are the cut lines.
    const cutDirs = getCutEdgeDirections(page, oldPos);
    if (cutDirs.length === 0) {
      constrained = { ...newPos };
    } else {
      const dx = newPos.x - oldPos.x;
      const dy = newPos.y - oldPos.y;
      const dragLen = Math.hypot(dx, dy);

      if (dragLen < 0.5) {
        constrained = { ...oldPos };
      } else {
        // Pick the cut direction that best matches the drag
        let bestDir = cutDirs[0];
        let bestDot = 0;
        for (const dir of cutDirs) {
          const dot = Math.abs(dir.x * dx + dir.y * dy);
          if (dot > bestDot) {
            bestDot = dot;
            bestDir = dir;
          }
        }
        const proj = bestDir.x * dx + bestDir.y * dy;
        constrained = {
          x: oldPos.x + bestDir.x * proj,
          y: oldPos.y + bestDir.y * proj,
        };
      }
    }
  }

  // Move on all frames that share this exact point
  for (const f of page.frames) {
    for (let i = 0; i < f.vertices.length; i++) {
      if (Math.abs(f.vertices[i].x - oldPos.x) < epsilon &&
          Math.abs(f.vertices[i].y - oldPos.y) < epsilon) {
        f.vertices[i] = { ...constrained };
      }
    }
  }
}

/** Snap a point to 10% ruler increments.
 *  When marginOffset > 0, percentages are relative to the frame area (inside margins).
 *  tolerance is a fraction (e.g. 0.02 for 2% of area size). */
export function snapToRuler(
  page: Page, p: Point, tolerance: number = 0.02, marginOffset: number = 0
): { snapped: Point; snapX: number | null; snapY: number | null } {
  const areaW = page.format.width - marginOffset * 2;
  const areaH = page.format.height - marginOffset * 2;
  const thrX = areaW * tolerance;
  const thrY = areaH * tolerance;

  let snapX: number | null = null;
  let snapY: number | null = null;
  let outX = p.x;
  let outY = p.y;

  // Check 10% increments (0%, 10%, 20% ... 100%) relative to the area
  for (let pct = 0; pct <= 100; pct += 10) {
    const rulerX = marginOffset + areaW * pct / 100;
    const rulerY = marginOffset + areaH * pct / 100;
    if (Math.abs(p.x - rulerX) < thrX) {
      outX = rulerX;
      snapX = pct;
    }
    if (Math.abs(p.y - rulerY) < thrY) {
      outY = rulerY;
      snapY = pct;
    }
  }

  return { snapped: { x: outX, y: outY }, snapX, snapY };
}

/** Push undo before starting a vertex drag */
export function beginVertexDrag(page: Page) {
  pushUndo(page);
}

/** Find closest vertex across ALL frames.
 *  Skips the 4 outer margin corners entirely (never selectable).
 *  When multiple frames share the same vertex position, prefer the frame
 *  whose centroid is closest to the click point. */
export function snapToAnyVertex(
  page: Page, p: Point, threshold: number
): { frameId: number; vertexIndex: number } | null {
  const marginCorners = getMarginCorners(page);
  const cornerEps = 2;

  // Collect all candidate vertex hits
  const candidates: { frameId: number; vertexIndex: number; dist: number }[] = [];
  for (const frame of page.frames) {
    for (let i = 0; i < frame.vertices.length; i++) {
      const v = frame.vertices[i];
      // Skip the 4 margin corners — never draggable/selectable
      const isCorner = marginCorners.some(c =>
        Math.abs(c.x - v.x) < cornerEps && Math.abs(c.y - v.y) < cornerEps
      );
      if (isCorner) continue;

      const dist = Math.hypot(p.x - v.x, p.y - v.y);
      if (dist < threshold) {
        candidates.push({ frameId: frame.id, vertexIndex: i, dist });
      }
    }
  }

  if (candidates.length === 0) return null;

  // Sort by distance to click point
  candidates.sort((a, b) => a.dist - b.dist);

  // Get the closest vertex position
  const bestFrame = page.frames.find(f => f.id === candidates[0].frameId)!;
  const bestPos = bestFrame.vertices[candidates[0].vertexIndex];

  // Filter to only candidates at that same vertex position (shared vertices)
  const shared = candidates.filter(c => {
    const f = page.frames.find(fr => fr.id === c.frameId)!;
    const v = f.vertices[c.vertexIndex];
    return Math.abs(v.x - bestPos.x) < cornerEps && Math.abs(v.y - bestPos.y) < cornerEps;
  });

  if (shared.length <= 1) return candidates[0];

  // Among shared vertices, pick the frame whose centroid is closest to the click
  let best = shared[0];
  let bestCentDist = Infinity;
  for (const c of shared) {
    const f = page.frames.find(fr => fr.id === c.frameId)!;
    let cx = 0, cy = 0;
    for (const v of f.vertices) { cx += v.x; cy += v.y; }
    cx /= f.vertices.length;
    cy /= f.vertices.length;
    const d = Math.hypot(p.x - cx, p.y - cy);
    if (d < bestCentDist) {
      bestCentDist = d;
      best = c;
    }
  }

  return best;
}

/** Delete a vertex from all frames that share it. Frames with < 3 vertices after deletion are removed. */
export function deleteSharedVertex(page: Page, frameId: number, vertexIndex: number): boolean {
  const frame = page.frames.find(f => f.id === frameId);
  if (!frame) return false;
  const pos = frame.vertices[vertexIndex];
  if (isMarginCorner(page, pos)) return false; // can't delete margin corners

  pushUndo(page);
  const epsilon = 2;

  // Remove matching vertex from all frames
  for (const f of page.frames) {
    for (let i = f.vertices.length - 1; i >= 0; i--) {
      if (Math.abs(f.vertices[i].x - pos.x) < epsilon && Math.abs(f.vertices[i].y - pos.y) < epsilon) {
        f.vertices.splice(i, 1);
        if (f.outerEdges.length > i) f.outerEdges.splice(i, 1);
      }
    }
  }

  // Remove frames that now have fewer than 3 vertices
  page.frames = page.frames.filter(f => f.vertices.length >= 3);

  return true;
}

export function frameAreaPercent(frame: Frame, format: PageFormat): number {
  const pageArea = format.width * format.height;
  return (Math.abs(polygonArea(frame.vertices)) / pageArea) * 100;
}
