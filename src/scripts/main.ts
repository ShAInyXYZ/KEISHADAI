import { PAGE_FORMATS, PageFormat } from './formats';
import { upgradeDropdowns } from './dropdown';
import { STYLE_PRESETS, STYLE_CATEGORIES, StylePreset } from './style-presets';
import { CutPoint, Point, Frame, Layer, computeReadingOrder, alignAxis, insetPolygonPerEdge } from './geometry';
import { createPage, Page, snapToEdge, snapToAnyVertex, snapToRuler, executeCut, undo, redo, frameAtPoint, frameAreaPercent, setPageMargin, moveSharedVertex, beginVertexDrag, deleteSharedVertex, syncIdCounter } from './page';
import { RenderState, render, fitPage, screenToPage, renderThumbnail, PageOverlay, FrameOverlay, LayerTransformMap, CaseModeState } from './renderer';

// ── State ──
interface StoryboardChapter {
  label: string;
  pages: Page[];
}

let storyboardChapters: StoryboardChapter[] = [];
let currentChapterIdx = 0;
let pages: Page[] = []; // alias for active chapter's pages
let currentPageIdx = 0;
let gutter = 40;
let margin = 100;

function currentStoryboardChapter(): StoryboardChapter {
  return storyboardChapters[currentChapterIdx];
}

function syncPagesAlias() {
  if (storyboardChapters[currentChapterIdx]) {
    pages = storyboardChapters[currentChapterIdx].pages;
  }
}

/**
 * Snapshot reading order → layers mapping before a cut/merge.
 * Call before the operation, then call reassignLayersByReadingOrder after.
 */
let preOpLayerMap: Record<number, typeof pages[0]['frames'][0]['layers']> = {};

function snapshotLayersByReadingOrder(page: Page) {
  const rtl = page.format.readingOrder === 'rtl';
  const ro = computeReadingOrder(page.frames, rtl);
  preOpLayerMap = {};
  for (let i = 0; i < page.frames.length; i++) {
    preOpLayerMap[ro[i]] = page.frames[i].layers;
  }
}

/**
 * After a cut/merge, reassign layers from the pre-operation snapshot
 * so layers follow reading order numbers, not frame objects.
 */
function reassignLayersByReadingOrder(page: Page) {
  const rtl = page.format.readingOrder === 'rtl';
  const ro = computeReadingOrder(page.frames, rtl);
  for (let i = 0; i < page.frames.length; i++) {
    const order = ro[i];
    page.frames[i].layers = preOpLayerMap[order] || [];
  }
  preOpLayerMap = {};
}

// ── Case mode ──
let caseMode = false;
let caseModeFrameId: number | null = null;
let caseModeFrameRef: Frame | null = null; // direct reference, avoids duplicate ID issues

/** Get the current case mode frame — uses direct reference to avoid duplicate ID issues */
function getCaseModeFrame(): Frame | null {
  if (!caseMode) return null;
  // Verify the ref is still valid in the current page
  if (caseModeFrameRef && currentPage().frames.includes(caseModeFrameRef)) {
    return caseModeFrameRef;
  }
  // Fallback to ID lookup
  return getCaseModeFrame() || null;
}
let selectedLayerIdx: number | null = null;

// ── Layer delete undo stack ──
const deletedLayerStack: { frameId: number; idx: number; layer: any }[] = [];

// ── Layer transform state ──

interface LayerTransform {
  offsetX: number;
  offsetY: number;
  scaleX: number;
  scaleY: number;
}
// Per-layer transforms keyed by layer id
const layerTransforms: Record<number, LayerTransform> = {};

/** Snap a layer bbox edge to the nearest case/frame edge.
 *  Returns adjusted offsets so the image snaps when close to a case boundary. */
function snapLayerToFrame(
  frame: Frame, layerBBox: { x: number; y: number; w: number; h: number },
  offsetX: number, offsetY: number, threshold: number
): { offsetX: number; offsetY: number } {
  const { fMinX, fMinY, fW, fH } = getFrameInsetBBox(frame);
  const fMaxX = fMinX + fW;
  const fMaxY = fMinY + fH;

  const lMinX = layerBBox.x, lMaxX = layerBBox.x + layerBBox.w;
  const lMinY = layerBBox.y, lMaxY = layerBBox.y + layerBBox.h;

  let snapDx = 0, snapDy = 0;
  let bestDx = Infinity, bestDy = Infinity;

  // Horizontal snaps: layer edges to frame edges
  for (const lx of [lMinX, lMaxX]) {
    for (const fx of [fMinX, fMaxX]) {
      const d = Math.abs(lx - fx);
      if (d < threshold && d < bestDx) { bestDx = d; snapDx = fx - lx; }
    }
  }
  // Vertical snaps: layer edges to frame edges
  for (const ly of [lMinY, lMaxY]) {
    for (const fy of [fMinY, fMaxY]) {
      const d = Math.abs(ly - fy);
      if (d < threshold && d < bestDy) { bestDy = d; snapDy = fy - ly; }
    }
  }

  return { offsetX: offsetX + snapDx, offsetY: offsetY + snapDy };
}

// ── DOM ──
const canvas = document.getElementById('pageCanvas') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;
const viewport = document.getElementById('canvasViewport') as HTMLElement;
const rulerTop = document.getElementById('rulerTop') as HTMLElement;
const rulerLeft = document.getElementById('rulerLeft') as HTMLElement;
const rulerModeFrameBtn = document.getElementById('rulerModeFrame') as HTMLButtonElement;
const rulerModeCanvasBtn = document.getElementById('rulerModeCanvas') as HTMLButtonElement;
let rulerMode: 'frame' | 'canvas' = 'frame';
const pageList = document.getElementById('pageList') as HTMLElement;
const formatSelect = document.getElementById('formatSelect') as HTMLSelectElement;
const fontSelect = document.getElementById('fontSelect') as HTMLSelectElement;
const gutterSlider = document.getElementById('gutterSlider') as HTMLInputElement;
const gutterValue = document.getElementById('gutterValue') as HTMLElement;
const marginSlider = document.getElementById('marginSlider') as HTMLInputElement;
const marginValue = document.getElementById('marginValue') as HTMLElement;

// Status elements
const statusFrames = document.getElementById('statusFrames')!;
const statusZoom = document.getElementById('statusZoom')!;
const statusCursor = document.getElementById('statusCursor')!;
const statusHint = document.getElementById('statusHint')!;

// Properties
const propFormat = document.getElementById('propFormat')!;
const propSize = document.getElementById('propSize')!;
const propFrameIdx = document.getElementById('propFrameIdx')!;
const propFrameVerts = document.getElementById('propFrameVerts')!;
const propFrameArea = document.getElementById('propFrameArea')!;
const propCutPoints = document.getElementById('propCutPoints')!;

// Toolbar buttons
const toolSelect = document.getElementById('toolSelect')!;
const toolCut = document.getElementById('toolCut')!;
const addPageBtn = document.getElementById('addPage')!;
const deletePageBtn = document.getElementById('deletePage')!;
const undoBtn = document.getElementById('undoBtn')!;
const redoBtn = document.getElementById('redoBtn')!;

// ── Render state ──
const rs: RenderState = {
  canvas,
  ctx,
  scale: 1,
  offsetX: 0,
  offsetY: 0,
  gutter,
  hoveredFrameId: null,
  cutPoints: [],
  snapPreview: null,
  hoveredEdge: null,
  cutTargetFrameId: null,
  draggingVertex: null,
  hoveredVertex: null,
  tool: 'select',
  fontFamily: 'CC Wild Words',
  rulerSnapX: null as number | null,
  rulerSnapY: null as number | null,
};

// ── Cut state ──
let cutPoint1: CutPoint | null = null;
let cutPoint2Preview: CutPoint | null = null;

// ── Titlebar ──
document.getElementById('titlebarMinimize')?.addEventListener('click', () => {
  (window as any).electronAPI?.windowMinimize?.();
});
document.getElementById('titlebarMaximize')?.addEventListener('click', () => {
  (window as any).electronAPI?.windowMaximize?.();
});
document.getElementById('titlebarClose')?.addEventListener('click', () => {
  (window as any).electronAPI?.windowClose?.();
});

// ── Init ──
function init() {
  const format = PAGE_FORMATS[formatSelect.value] || PAGE_FORMATS.manga;

  // Initialize storyboard chapters — one per scenario chapter, or default 1
  storyboardChapters = [];
  if (typeof scenarioData !== 'undefined' && scenarioData.chapters.length > 0) {
    for (const ch of scenarioData.chapters) {
      storyboardChapters.push({
        label: ch.label || `Chapter ${storyboardChapters.length + 1}`,
        pages: [createPage(format, margin)],
      });
    }
  } else {
    storyboardChapters.push({
      label: 'Chapter 1',
      pages: [createPage(format, margin)],
    });
  }

  currentChapterIdx = 0;
  syncPagesAlias();
  currentPageIdx = 0;
  resetView();
  updateAll();
}

function currentPage(): Page {
  return pages[currentPageIdx];
}

// ── Canvas sizing ──
function resizeCanvas() {
  const dpr = window.devicePixelRatio || 1;
  const rect = viewport.getBoundingClientRect();
  canvas.width = rect.width * dpr;
  canvas.height = rect.height * dpr;
  canvas.style.width = `${rect.width}px`;
  canvas.style.height = `${rect.height}px`;
}

function resetView() {
  resizeCanvas();
  const dpr = window.devicePixelRatio || 1;
  const page = currentPage();
  const fit = fitPage(canvas, page.format.width, page.format.height);
  rs.scale = fit.scale / dpr;
  rs.offsetX = fit.offsetX / dpr;
  rs.offsetY = fit.offsetY / dpr;
}

// ── Scenario overlay builder ──
// Parses scenario text for current chapter, groups sequences by @pg: tags,
// then maps storyboard page index to the right scenario page.
// Frame reading order N → @seq:N within that page.

interface ParsedSeq { num: number; name: string; description: string; dialogues: string[]; }
interface ParsedPage { num: number; name: string; seqs: ParsedSeq[]; }

function parseChapterPages(chapterText: string): ParsedPage[] {
  const pages: ParsedPage[] = [];
  let currentPg: ParsedPage = { num: 1, name: '', seqs: [] };
  let currentSeq: ParsedSeq | null = null;

  for (const line of chapterText.split('\n')) {
    const trimmed = line.trim();

    // Chapter tag — skip
    if (trimmed.match(/^@ch:\d+/)) continue;

    // Page tag — start new page
    const pgMatch = trimmed.match(/^@pg:(\d+)\s*(.*)/);
    if (pgMatch) {
      if (currentSeq) currentPg.seqs.push(currentSeq);
      if (currentPg.seqs.length > 0 || pages.length === 0) {
        if (pages.length > 0 || currentPg.seqs.length > 0) pages.push(currentPg);
      }
      currentPg = { num: parseInt(pgMatch[1]), name: pgMatch[2]?.trim() || '', seqs: [] };
      currentSeq = null;
      continue;
    }

    // Sequence tag
    const seqMatch = trimmed.match(/^@seq:(\d+)\s*(.*)/);
    if (seqMatch) {
      if (currentSeq) currentPg.seqs.push(currentSeq);
      currentSeq = {
        num: parseInt(seqMatch[1]),
        name: seqMatch[2]?.trim() || '',
        description: '',
        dialogues: [],
      };
      continue;
    }

    if (!currentSeq || trimmed === '') continue;

    // Dialogue
    if (trimmed.startsWith('> ')) {
      const cleaned = trimmed.slice(2).replace(/#(?:char|env|prop|group|sfx):/g, '');
      currentSeq.dialogues.push(cleaned);
    } else if (!currentSeq.description) {
      currentSeq.description = trimmed.replace(/#(?:char|env|prop|group|sfx):/g, '');
    }
  }

  if (currentSeq) currentPg.seqs.push(currentSeq);
  if (currentPg.seqs.length > 0) pages.push(currentPg);
  return pages;
}

function buildPageOverlay(): PageOverlay | undefined {
  if (!scenarioData) return undefined;
  const sCh = scenarioData.chapters[currentChapterIdx];
  if (!sCh) return undefined;

  const chapterLabel = sCh.label || `Chapter ${currentChapterIdx + 1}`;

  // Gather all text from this chapter's scenario
  const fullText = sCh.pages.flatMap(p => p.sequences.map(s => s.text)).join('\n');
  const parsedPages = parseChapterPages(fullText);

  // Map storyboard page index to parsed page
  const pp = parsedPages[currentPageIdx];
  if (!pp) return { pageLabel: `Page ${currentPageIdx + 1}`, chapterLabel, frames: [] };

  const pageLabel = pp.name ? `Page ${pp.num} — ${pp.name}` : `Page ${pp.num}`;

  // Build frame overlays indexed by sequence number (reading order)
  const frames: FrameOverlay[] = [];
  for (const seq of pp.seqs) {
    const label = seq.name ? `Seq ${seq.num} — ${seq.name}` : `Seq ${seq.num}`;
    frames.push({ seqLabel: label, dialogues: seq.dialogues, description: seq.description });
  }

  return { pageLabel, chapterLabel, frames };
}

// ── Render ──
function buildCaseModeState(): CaseModeState | undefined {
  if (!caseMode || caseModeFrameId === null) return undefined;
  const frame = getCaseModeFrame();
  const layerId = (frame && selectedLayerIdx !== null && frame.layers[selectedLayerIdx])
    ? frame.layers[selectedLayerIdx].id : null;
  return { frameId: caseModeFrameId, layerId };
}

function updateAll() {
  rs.gutter = gutter;
  render(rs, currentPage(), buildPageOverlay(), layerTransforms, buildCaseModeState());
  updateSidebar();
  updateProperties();
  updateStatus();
}

function updateRulers() {
  const page = currentPage();
  const pw = page.format.width;
  const ph = page.format.height;
  // Ruler bar always sticks to the full canvas edges
  const pageLeft = rs.offsetX;
  const pageTop = rs.offsetY;
  const pageW = pw * rs.scale;
  const pageH = ph * rs.scale;

  rulerTop.style.display = 'block';
  rulerTop.style.left = `${pageLeft}px`;
  rulerTop.style.top = `${pageTop - 26 - 6}px`;
  rulerTop.style.width = `${pageW}px`;

  rulerLeft.style.display = 'block';
  rulerLeft.style.left = `${pageLeft - 26 - 6}px`;
  rulerLeft.style.top = `${pageTop}px`;
  rulerLeft.style.height = `${pageH}px`;

  // Ticks: in frame mode, positioned relative to the frame area (inside margins)
  // In canvas mode, positioned relative to the full page
  const m = rulerMode === 'frame' ? page.margin : 0;
  const areaW = pw - m * 2;
  const areaH = ph - m * 2;

  let topHTML = '';
  for (let pct = 10; pct <= 100; pct += 10) {
    const pageX = m + areaW * pct / 100;
    const pos = (pageX / pw) * 100; // convert to % of ruler width
    const active = rs.rulerSnapX === pct ? ' active' : '';
    topHTML += `<div class="ruler-tick${active}" style="left:${pos}%"><span class="ruler-tick-label">${pct}</span></div>`;
  }
  rulerTop.innerHTML = topHTML;

  let leftHTML = '';
  for (let pct = 10; pct <= 100; pct += 10) {
    const pageY = m + areaH * pct / 100;
    const pos = (pageY / ph) * 100; // convert to % of ruler height
    const active = rs.rulerSnapY === pct ? ' active' : '';
    leftHTML += `<div class="ruler-tick${active}" style="top:${pos}%"><span class="ruler-tick-label">${pct}</span></div>`;
  }
  rulerLeft.innerHTML = leftHTML;
}

function redraw() {
  rs.gutter = gutter;
  render(rs, currentPage(), buildPageOverlay(), layerTransforms, buildCaseModeState());
  updateRulers();
  updateStatus();
}

// ── Sidebar ──
function switchChapter(idx: number) {
  if (idx < 0 || idx >= storyboardChapters.length) return;
  currentChapterIdx = idx;
  syncPagesAlias();
  currentPageIdx = 0;
  clearCutState();
  resetView();
  updateAll();
}

function updateSidebar() {
  pageList.innerHTML = '';
  const navHost = document.getElementById('sbChapterNavHost') as HTMLElement;
  if (navHost) navHost.innerHTML = '';
  const ch = storyboardChapters[currentChapterIdx];
  if (!ch) return;

  // Chapter nav bar: ◀ Chapter Label (count) ▶
  const nav = document.createElement('div');
  nav.className = 'sb-chapter-nav';

  const prevBtn = document.createElement('button');
  prevBtn.className = 'sb-chapter-arrow';
  prevBtn.textContent = '‹';
  prevBtn.disabled = currentChapterIdx === 0;
  prevBtn.addEventListener('click', (e) => { e.stopPropagation(); switchChapter(currentChapterIdx - 1); });

  const nextBtn = document.createElement('button');
  nextBtn.className = 'sb-chapter-arrow';
  nextBtn.textContent = '›';
  nextBtn.disabled = currentChapterIdx === storyboardChapters.length - 1;
  nextBtn.addEventListener('click', (e) => { e.stopPropagation(); switchChapter(currentChapterIdx + 1); });

  const labelBtn = document.createElement('button');
  labelBtn.className = 'sb-chapter-label-btn';
  labelBtn.innerHTML = `<span class="sb-chapter-label">${ch.label}</span><span class="sb-chapter-count">${ch.pages.length}</span>`;

  // Dropdown on click
  labelBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const existing = document.querySelector('.sb-chapter-dropdown');
    if (existing) { existing.remove(); return; }

    const dropdown = document.createElement('div');
    dropdown.className = 'sb-chapter-dropdown';
    storyboardChapters.forEach((c, ci) => {
      const item = document.createElement('div');
      item.className = `sb-chapter-dropdown-item${ci === currentChapterIdx ? ' active' : ''}`;
      item.innerHTML = `<span>${c.label}</span><span class="sb-chapter-count">${c.pages.length}</span>`;
      item.addEventListener('click', () => { switchChapter(ci); });
      dropdown.appendChild(item);
    });
    nav.after(dropdown);

    // Close on outside click
    const close = (ev: MouseEvent) => {
      if (!dropdown.contains(ev.target as Node)) {
        dropdown.remove();
        document.removeEventListener('click', close);
      }
    };
    setTimeout(() => document.addEventListener('click', close), 0);
  });

  nav.appendChild(prevBtn);
  nav.appendChild(labelBtn);
  nav.appendChild(nextBtn);
  if (navHost) navHost.appendChild(nav);
  else pageList.appendChild(nav);

  // Page thumbnails for active chapter
  ch.pages.forEach((page, i) => {
    const div = document.createElement('div');
    div.className = `page-thumb${i === currentPageIdx ? ' active' : ''}`;
    const c = document.createElement('canvas');
    renderThumbnail(c, page, gutter);
    div.appendChild(c);
    const label = document.createElement('span');
    label.className = 'page-thumb-label';
    label.textContent = `${i + 1}`;
    div.appendChild(label);
    div.addEventListener('click', () => {
      currentPageIdx = i;
      clearCutState();
      resetView();
      updateAll();
    });
    pageList.appendChild(div);
  });
}

// ── Properties ──
function updateProperties() {
  const page = currentPage();
  const fmt = page.format;
  propFormat.textContent = fmt.name;
  propSize.textContent = `${fmt.width} × ${fmt.height}`;

  const selected = page.frames.find(f => f.selected);
  if (selected) {
    propFrameIdx.textContent = `${page.frames.indexOf(selected) + 1}`;
    propFrameVerts.textContent = `${selected.vertices.length}`;
    propFrameArea.textContent = `${frameAreaPercent(selected, fmt).toFixed(1)}%`;
  } else {
    propFrameIdx.textContent = '–';
    propFrameVerts.textContent = '–';
    propFrameArea.textContent = '–';
  }

  propCutPoints.textContent = `${cutPoint1 ? 1 : 0}`;
}

function updateStatus() {
  const page = currentPage();
  statusFrames.textContent = `Frames: ${page.frames.length}`;
  const zoomPct = Math.round(rs.scale * (window.devicePixelRatio || 1) * 100);
  statusZoom.textContent = `${zoomPct}%`;

  if (rs.tool === 'cut') {
    if (cutPoint1) {
      statusHint.textContent = 'Click another edge to cut · Esc to cancel';
    } else {
      statusHint.textContent = 'Click a frame edge to place anchor';
    }
  } else {
    if (rs.draggingVertex) {
      statusHint.textContent = 'Dragging anchor · Release to place';
    } else {
      statusHint.textContent = 'Click frame to select · Drag anchors to edit · C for cut';
    }
  }
}

// ── Tool switching ──
function setTool(tool: RenderState['tool']) {
  rs.tool = tool;
  clearCutState();

  toolSelect.classList.toggle('active', tool === 'select');
  toolCut.classList.toggle('active', tool === 'cut');

  canvas.style.cursor = tool === 'cut' ? 'crosshair' : 'default';
  redraw();
}

toolSelect.addEventListener('click', () => setTool('select'));
toolCut.addEventListener('click', () => setTool('cut'));

// ── Cut state ──
function clearCutState() {
  cutPoint1 = null;
  cutPoint2Preview = null;
  rs.cutPoints = [];
  rs.snapPreview = null;
  rs.hoveredEdge = null;
  rs.cutTargetFrameId = null;
  updateProperties();
}

// ── Mouse handling ──
function getCanvasPos(e: MouseEvent): Point {
  const rect = canvas.getBoundingClientRect();
  return { x: e.clientX - rect.left, y: e.clientY - rect.top };
}

canvas.addEventListener('mousemove', (e) => {
  const screenPos = getCanvasPos(e);
  const pagePos = screenToPage(rs, screenPos.x, screenPos.y);

  statusCursor.textContent = `${Math.round(pagePos.x)}, ${Math.round(pagePos.y)}`;

  const page = currentPage();

  // Case mode: cursor feedback for layer bbox
  if (caseMode && selectedLayerIdx !== null) {
    const frame = getCaseModeFrame();
    if (frame && frame.layers[selectedLayerIdx]) {
      const layer = frame.layers[selectedLayerIdx];
      let cursorSet = false;

      // Check tail marker hover for balloon layers
      if (layer.type === 'balloon' && layer.balloonText && (layer.balloonStyle === 'speech' || layer.balloonStyle === 'thought' || !layer.balloonStyle)) {
        const lt = layerTransforms[layer.id] || { offsetX: 0, offsetY: 0, scaleX: 1, scaleY: 1 };
        const fb = getFrameInsetBBox(frame);
        const sf = lt.scaleX || 1;
        const fontSize = (layer.balloonFontSize || 28) * sf;
        const cx = fb.fMinX + fb.fW / 2 + (lt.offsetX || 0);
        const cy = fb.fMinY + fb.fH / 2 + (lt.offsetY || 0);
        ctx.font = `bold ${fontSize}px '${rs.fontFamily}', sans-serif`;
        const lines = layer.balloonText.split('\n');
        const lineHeight = fontSize * 1.3;
        let maxLW = 0;
        for (const l of lines) { const w = ctx.measureText(l).width; if (w > maxLW) maxLW = w; }
        const bh = lines.length * lineHeight + fontSize * 0.6 * 2;
        const by = cy - bh / 2;
        const tipX = cx + (layer.balloonTailTipX || 0);
        const tipY = by + bh + (layer.balloonTailTipY || fontSize * 1.2);
        if (Math.hypot(pagePos.x - tipX, pagePos.y - tipY) < 8 / rs.scale) {
          canvas.style.cursor = 'grab';
          cursorSet = true;
        }
      }

      if (!cursorSet) {
        const bbox = getLayerBBox(frame, layer);
        if (bbox) {
          const handleR = 8 / rs.scale;
          const corners = [
            { x: bbox.x, y: bbox.y }, { x: bbox.x + bbox.w, y: bbox.y },
            { x: bbox.x + bbox.w, y: bbox.y + bbox.h }, { x: bbox.x, y: bbox.y + bbox.h },
          ];
          const onCorner = corners.some(c => Math.hypot(pagePos.x - c.x, pagePos.y - c.y) < handleR);
          const inside = pagePos.x >= bbox.x && pagePos.x <= bbox.x + bbox.w &&
                         pagePos.y >= bbox.y && pagePos.y <= bbox.y + bbox.h;
          if (onCorner) canvas.style.cursor = 'nwse-resize';
          else if (inside) canvas.style.cursor = 'move';
          else canvas.style.cursor = '';
        }
      }
    }
  }

  if (rs.tool === 'cut') {
    // Check vertex hover first (for editing existing anchors)
    const vertThreshold = 12 / rs.scale;
    const vertHit = snapToAnyVertex(page, pagePos, vertThreshold);
    if (vertHit && !cutPoint1) {
      // Hovering a vertex — show move cursor
      rs.hoveredVertex = vertHit;
      rs.snapPreview = null;
      rs.hoveredEdge = null;
      cutPoint2Preview = null;
      canvas.style.cursor = 'move';
    } else {
      rs.hoveredVertex = null;
      canvas.style.cursor = 'crosshair';

      // Check edge snap for cutting
      const snapThreshold = 20 / rs.scale;
      const snap = snapToEdge(page, pagePos, snapThreshold);

      if (cutPoint1 && snap && snap.frameId !== cutPoint1.frameId) {
        rs.snapPreview = null;
        rs.hoveredEdge = null;
        rs.rulerSnapX = null;
        rs.rulerSnapY = null;
        cutPoint2Preview = null;
      } else if (snap) {
        // Align axis: if nearly same X or Y, snap to perfect h/v
        if (cutPoint1) {
          snap.pos = alignAxis(cutPoint1.pos, snap.pos, 40);
        }
        // Ruler snap: snap to 10% increments with 2% tolerance
        const rulerMargin = rulerMode === 'frame' ? page.margin : 0;
        const ruler = snapToRuler(page, snap.pos, 0.02, rulerMargin);
        snap.pos = ruler.snapped;
        rs.rulerSnapX = ruler.snapX;
        rs.rulerSnapY = ruler.snapY;

        rs.snapPreview = snap.pos;
        rs.hoveredEdge = { frameId: snap.frameId, edgeIndex: snap.edgeIndex };
        rs.cutTargetFrameId = snap.frameId;
        cutPoint2Preview = snap;
      } else {
        rs.snapPreview = null;
        rs.hoveredEdge = null;
        rs.rulerSnapX = null;
        rs.rulerSnapY = null;
        cutPoint2Preview = null;
        if (!cutPoint1) rs.cutTargetFrameId = null;
      }
    }
  } else if (rs.tool === 'select') {
    const frame = frameAtPoint(page, pagePos);
    rs.hoveredFrameId = frame?.id ?? null;
    canvas.style.cursor = 'default';
  }

  redraw();
});

canvas.addEventListener('mousedown', (e) => {
  const screenPos = getCanvasPos(e);
  const pagePos = screenToPage(rs, screenPos.x, screenPos.y);
  const page = currentPage();

  // Middle mouse button — always pan
  if (e.button === 1) {
    e.preventDefault();
    startPan(e);
    return;
  }

  if (rs.tool === 'select') {
    page.frames.forEach(f => f.selected = false);
    const frame = frameAtPoint(page, pagePos);
    if (frame) frame.selected = true;
    updateAll();
    return;
  }

  if (rs.tool === 'cut') {
    // Check if clicking on an existing vertex anchor to drag it
    const vertThreshold = 12 / rs.scale;
    const vertHit = snapToAnyVertex(page, pagePos, vertThreshold);

    if (vertHit && !cutPoint1) {
      beginVertexDrag(page);
      rs.draggingVertex = vertHit;
      canvas.style.cursor = 'move';

      const dragOrigin = { ...page.frames.find(f => f.id === vertHit.frameId)!.vertices[vertHit.vertexIndex] };
      const onMove = (ev: MouseEvent) => {
        const sp = getCanvasPos(ev);
        let pp = screenToPage(rs, sp.x, sp.y);
        pp = alignAxis(dragOrigin, pp, 40);
        // Ruler snap: snap vertex to 10% increments
        const rulerMargin = rulerMode === 'frame' ? page.margin : 0;
        const ruler = snapToRuler(page, pp, 0.02, rulerMargin);
        pp = ruler.snapped;
        rs.rulerSnapX = ruler.snapX;
        rs.rulerSnapY = ruler.snapY;
        moveSharedVertex(page, vertHit.frameId, vertHit.vertexIndex, pp);
        redraw();
        updateProperties();
      };
      const onUp = () => {
        rs.draggingVertex = null;
        rs.rulerSnapX = null;
        rs.rulerSnapY = null;
        canvas.style.cursor = 'crosshair';
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        updateAll();
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      return;
    }
    const snapThreshold = 20 / rs.scale;
    const snap = snapToEdge(page, pagePos, snapThreshold);
    if (!snap) return;

    if (!cutPoint1) {
      cutPoint1 = snap;
      rs.cutPoints = [snap.pos];
      rs.cutTargetFrameId = snap.frameId;
      updateProperties();
      redraw();
    } else {
      if (snap.frameId !== cutPoint1.frameId) return;
      if (snap.edgeIndex === cutPoint1.edgeIndex) return;

      snapshotLayersByReadingOrder(page);
      const success = executeCut(page, cutPoint1, snap);
      if (success) {
        reassignLayersByReadingOrder(page);
        clearCutState();
        updateAll();
      }
    }
    return;
  }
});

function startPan(e: MouseEvent) {
  const prevCursor = canvas.style.cursor;
  canvas.style.cursor = 'grabbing';
  const startX = e.clientX;
  const startY = e.clientY;
  const origOX = rs.offsetX;
  const origOY = rs.offsetY;

  const onMove = (ev: MouseEvent) => {
    rs.offsetX = origOX + (ev.clientX - startX);
    rs.offsetY = origOY + (ev.clientY - startY);
    redraw();
  };
  const onUp = () => {
    canvas.style.cursor = prevCursor;
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
  };
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
}

// Prevent middle-click paste/scroll
canvas.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); });

// Right-click on edge in cut mode to merge frames (delete the shared edge)
canvas.addEventListener('contextmenu', (e) => {
  if (rs.tool !== 'cut') return;
  e.preventDefault();

  const screenPos = getCanvasPos(e);
  const pagePos = screenToPage(rs, screenPos.x, screenPos.y);
  const page = currentPage();

  // Find the closest inner edge (non-outer) across all frames
  const threshold = 15 / rs.scale;
  let bestEdge: { frameId: number; edgeIndex: number; dist: number } | null = null;

  for (const frame of page.frames) {
    for (let i = 0; i < frame.vertices.length; i++) {
      if (frame.outerEdges[i]) continue; // skip outer/margin edges
      const a = frame.vertices[i];
      const b = frame.vertices[(i + 1) % frame.vertices.length];
      const dx = b.x - a.x, dy = b.y - a.y;
      const len2 = dx * dx + dy * dy;
      if (len2 === 0) continue;
      const t = Math.max(0, Math.min(1, ((pagePos.x - a.x) * dx + (pagePos.y - a.y) * dy) / len2));
      const proj = { x: a.x + t * dx, y: a.y + t * dy };
      const dist = Math.hypot(pagePos.x - proj.x, pagePos.y - proj.y);
      if (dist < threshold && (!bestEdge || dist < bestEdge.dist)) {
        bestEdge = { frameId: frame.id, edgeIndex: i, dist };
      }
    }
  }

  if (!bestEdge) return;

  // Find the two frames sharing this edge
  const frame1 = page.frames.find(f => f.id === bestEdge!.frameId)!;
  const edgeA = frame1.vertices[bestEdge.edgeIndex];
  const edgeB = frame1.vertices[(bestEdge.edgeIndex + 1) % frame1.vertices.length];
  const eps = 3;

  // Find the other frame that shares both vertices of this edge
  const frame2 = page.frames.find(f => {
    if (f.id === frame1.id) return false;
    let hasA = false, hasB = false;
    for (const v of f.vertices) {
      if (Math.abs(v.x - edgeA.x) < eps && Math.abs(v.y - edgeA.y) < eps) hasA = true;
      if (Math.abs(v.x - edgeB.x) < eps && Math.abs(v.y - edgeB.y) < eps) hasB = true;
    }
    return hasA && hasB;
  });

  if (!frame2) return; // no adjacent frame on this edge

  snapshotLayersByReadingOrder(page);
  beginVertexDrag(page); // pushes undo state

  // Find the shared edge in each frame
  // frame1: edgeA → edgeB at index bestEdge.edgeIndex
  // frame2: has the same edge in reverse direction (edgeB → edgeA)

  // Find shared edge indices in frame2
  let f2SharedStart = -1;
  for (let j = 0; j < frame2.vertices.length; j++) {
    const va = frame2.vertices[j];
    const vb = frame2.vertices[(j + 1) % frame2.vertices.length];
    // Shared edge runs opposite direction in frame2
    if ((Math.abs(va.x - edgeB.x) < eps && Math.abs(va.y - edgeB.y) < eps &&
         Math.abs(vb.x - edgeA.x) < eps && Math.abs(vb.y - edgeA.y) < eps) ||
        (Math.abs(va.x - edgeA.x) < eps && Math.abs(va.y - edgeA.y) < eps &&
         Math.abs(vb.x - edgeB.x) < eps && Math.abs(vb.y - edgeB.y) < eps)) {
      f2SharedStart = j;
      break;
    }
  }
  if (f2SharedStart === -1) return;

  // Build merged polygon:
  // Walk frame1, when we reach the shared edge, skip it and walk frame2 instead
  const mergedVerts: Point[] = [];
  const mergedOuter: boolean[] = [];
  const f1Len = frame1.vertices.length;
  const f2Len = frame2.vertices.length;
  const sharedIdx1 = bestEdge.edgeIndex;

  // Always remove the vertices at both endpoints of the deleted edge
  const shouldSkip = (p: Point) => {
    if (Math.abs(p.x - edgeA.x) < eps && Math.abs(p.y - edgeA.y) < eps) return true;
    if (Math.abs(p.x - edgeB.x) < eps && Math.abs(p.y - edgeB.y) < eps) return true;
    return false;
  };

  // Walk frame1, at the shared edge insert frame2's path instead
  for (let i = 0; i < f1Len; i++) {
    const v = frame1.vertices[i];

    if (i === sharedIdx1) {
      // Start of shared edge — add vertex only if it's a margin corner
      if (!shouldSkip(v)) {
        mergedVerts.push({ ...v });
      }
      // Walk frame2's non-shared path
      const f2Start = (f2SharedStart + 1) % f2Len;
      for (let j = 0; j < f2Len - 1; j++) {
        const idx = (f2Start + j) % f2Len;
        const fv = frame2.vertices[idx];
        if (shouldSkip(fv)) continue; // skip shared endpoints
        mergedVerts.push({ ...fv });
        mergedOuter.push(frame2.outerEdges[idx]);
      }
      mergedOuter.push(frame2.outerEdges[f2SharedStart]);
      continue;
    }
    if (i === (sharedIdx1 + 1) % f1Len) {
      // End of shared edge — skip if not margin corner
      if (shouldSkip(v)) continue;
    }
    mergedVerts.push({ ...v });
    mergedOuter.push(frame1.outerEdges[i]);
  }

  // Ensure outerEdges matches vertices
  while (mergedOuter.length < mergedVerts.length) mergedOuter.push(false);
  while (mergedOuter.length > mergedVerts.length) mergedOuter.pop();

  // Replace frame1 with merged result
  frame1.vertices = mergedVerts;
  frame1.outerEdges = mergedOuter;
  page.frames = page.frames.filter(f => f.id !== frame2.id);

  // Remove the shared edge endpoint vertices from all other frames too
  for (const frame of page.frames) {
    if (frame.id === frame1.id) continue;
    const toRemove: number[] = [];
    for (let i = 0; i < frame.vertices.length; i++) {
      const v = frame.vertices[i];
      if (shouldSkip(v)) toRemove.push(i);
    }
    for (let k = toRemove.length - 1; k >= 0; k--) {
      frame.vertices.splice(toRemove[k], 1);
      frame.outerEdges.splice(toRemove[k], 1);
    }
  }

  // Clean up any degenerate frames
  page.frames = page.frames.filter(f => f.vertices.length >= 3);

  reassignLayersByReadingOrder(page);
  clearCutState();
  updateAll();
});

// ── Zoom ──
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const screenPos = getCanvasPos(e);
  const pagePosBefore = screenToPage(rs, screenPos.x, screenPos.y);

  const factor = e.deltaY < 0 ? 1.1 : 0.9;
  rs.scale *= factor;
  rs.scale = Math.max(0.05, Math.min(5, rs.scale));

  rs.offsetX = screenPos.x - pagePosBefore.x * rs.scale;
  rs.offsetY = screenPos.y - pagePosBefore.y * rs.scale;

  redraw();
}, { passive: false });

// ── Keyboard shortcuts ──
window.addEventListener('keydown', (e) => {
  const target = e.target as HTMLElement;
  const isEditing = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT';

  if (!isEditing && !caseMode) {
    if (e.key === 'v' || e.key === 'V') setTool('select');
    if ((e.key === 's' || e.key === 'S') && !e.ctrlKey) {
      setTool(rs.tool === 'cut' ? 'select' : 'cut'); // S toggles between slash and select
    }
  }

  // Case mode: Escape deselects layer
  if (!isEditing && caseMode && selectedLayerIdx !== null) {
    if (e.key === 'Escape') { selectedLayerIdx = null; canvas.style.cursor = ''; redraw(); }
  }

  if (e.key === 'Escape') { clearCutState(); redraw(); }


  if (e.ctrlKey && e.key === 'z' && !e.shiftKey) {
    e.preventDefault();
    if (undo(currentPage())) { clearCutState(); updateAll(); }
  }
  if (e.ctrlKey && (e.key === 'Z' || (e.key === 'z' && e.shiftKey))) {
    e.preventDefault();
    if (redo(currentPage())) { clearCutState(); updateAll(); }
  }

  if (e.key === '0' && e.ctrlKey) {
    e.preventDefault();
    resetView();
    redraw();
  }
});

// ── Page management ──
addPageBtn.addEventListener('click', () => {
  const fmt = PAGE_FORMATS[formatSelect.value] || PAGE_FORMATS.manga;
  pages.push(createPage(fmt, margin));
  currentPageIdx = pages.length - 1;
  clearCutState();
  resetView();
  dirtyStoryboard = true;
  showSaveButton();
  updateAll();
});

deletePageBtn.addEventListener('click', () => {
  if (pages.length <= 1) return;
  pages.splice(currentPageIdx, 1);
  currentPageIdx = Math.min(currentPageIdx, pages.length - 1);
  clearCutState();
  resetView();
  dirtyStoryboard = true;
  showSaveButton();
  updateAll();
});

// ── Reading order ──
const readingOrderSelect = document.getElementById('readingOrderSelect') as HTMLSelectElement;
readingOrderSelect.addEventListener('change', () => {
  currentPage().format.readingOrder = readingOrderSelect.value as 'rtl' | 'ltr';
  updateAll();
});

// ── Format change ──
formatSelect.addEventListener('change', () => {
  const fmt = PAGE_FORMATS[formatSelect.value];
  if (!fmt) return;
  pages.push(createPage(fmt, margin));
  currentPageIdx = pages.length - 1;
  readingOrderSelect.value = fmt.readingOrder;
  clearCutState();
  resetView();
  updateAll();
});

// ── Font change ──
fontSelect.addEventListener('change', () => {
  rs.fontFamily = fontSelect.value;
  redraw();
});

// ── Margin slider ──
marginSlider.addEventListener('input', () => {
  margin = parseInt(marginSlider.value, 10);
  marginValue.textContent = `${margin}`;
  setPageMargin(currentPage(), margin);
  updateAll();
});

// ── Gutter slider ──
gutterSlider.addEventListener('input', () => {
  gutter = parseInt(gutterSlider.value, 10);
  gutterValue.textContent = `${gutter}`;
  redraw();
  updateSidebar();
});

// ── Ruler mode toggle ──
rulerModeFrameBtn.addEventListener('click', () => {
  rulerMode = 'frame';
  rulerModeFrameBtn.classList.add('active');
  rulerModeCanvasBtn.classList.remove('active');
  redraw();
});
rulerModeCanvasBtn.addEventListener('click', () => {
  rulerMode = 'canvas';
  rulerModeCanvasBtn.classList.add('active');
  rulerModeFrameBtn.classList.remove('active');
  redraw();
});

// ── Reset view button ──
document.getElementById('resetViewBtn')!.addEventListener('click', () => {
  resetView();
  redraw();
});

// ── Undo/Redo buttons ──
undoBtn.addEventListener('click', () => {
  if (undo(currentPage())) { clearCutState(); updateAll(); }
});
redoBtn.addEventListener('click', () => {
  if (redo(currentPage())) { clearCutState(); updateAll(); }
});

// ── Resize ──
window.addEventListener('resize', () => {
  resetView();
  redraw();
});

// ── Case mode (double-click a frame) ──
const pageModePanel = document.getElementById('pageModePanel')!;
const caseModePanel = document.getElementById('caseModePanel')!;
const caseBottomPanel = document.getElementById('caseBottomPanel')!;
const caseTitle = document.getElementById('caseTitle')!;
const caseBackBtn = document.getElementById('caseBackBtn')!;
const layerList = document.getElementById('layerList')!;
const canvasViewport = document.getElementById('canvasViewport')!;

function enterCaseMode(frame: Frame) {
  caseMode = true;
  caseModeFrameId = frame.id;
  caseModeFrameRef = frame;

  // Select this frame
  currentPage().frames.forEach(f => f.selected = false);
  frame.selected = true;

  // Switch panels
  pageModePanel.style.display = 'none';
  caseModePanel.style.display = 'flex';
  caseModePanel.style.flexDirection = 'column';
  caseModePanel.style.height = '100%';
  caseBottomPanel.style.display = 'flex';
  document.querySelector('.status-bar')?.setAttribute('style', 'display:none');
  // Upgrade dropdowns inside the now-visible bottom panel (only first time)
  if (!caseBottomPanel.hasAttribute('data-dropdowns-ready')) {
    caseBottomPanel.setAttribute('data-dropdowns-ready', '1');
    upgradeDropdowns(caseBottomPanel);
  }

  // Update title using reading order
  const page = currentPage();
  const rtl = page.format.readingOrder === 'rtl';
  const readingOrder = computeReadingOrder(page.frames, rtl);
  const frameIdx = page.frames.indexOf(frame);
  const orderNum = readingOrder[frameIdx];
  caseTitle.textContent = `Case ${orderNum}`;

  // Store for AI tab
  currentCaseOrderNum = orderNum;

  // Populate script tab with scenario sequence data
  populateCaseScript(orderNum);

  // Populate refs tab with bible entities from this sequence
  populateCaseRefs(orderNum);
  setupCaseRefPicker(orderNum);

  // Save previous case prompt before switching
  if (currentCaseOrderNum > 0) {
    const prevPromptEl = document.getElementById('aiPromptText') as HTMLTextAreaElement;
    if (prevPromptEl?.value) {
      const prevKey = caseRefsKey(currentCaseOrderNum);
      casePrompts[prevKey] = prevPromptEl.value;
    }
  }

  // Restore AI prompt for this case
  const aiPrompt = document.getElementById('aiPromptText') as HTMLTextAreaElement;
  const promptKey = `${currentChapterIdx}-${currentPageIdx}-${orderNum}`;
  if (aiPrompt) aiPrompt.value = casePrompts[promptKey] || '';
  const falResult = document.getElementById('falResult');
  if (falResult) falResult.innerHTML = '<div class="ai-result-empty"><svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round" style="opacity:0.2"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg></div>';
  lastGeneratedImageUrl = '';
  caseCopyDataUrl = null;
  pastedRefUrls = [];

  // Auto-capture previous case for continuity
  const pg = currentPage();
  const rtlPrev = pg.format.readingOrder === 'rtl';
  const roMap = computeReadingOrder(pg.frames, rtlPrev);
  const fIdx = pg.frames.indexOf(frame);
  const thisOrder = roMap[fIdx];
  prevCaseDataUrl = null;
  const prevCheck = document.getElementById('falUsePrevCase') as HTMLInputElement;
  const prevLabel = document.getElementById('aiPrevCaseCheck') as HTMLElement;

  if (thisOrder > 1) {
    // Find the frame with reading order = thisOrder - 1
    const prevFrameIdx = roMap.indexOf(thisOrder - 1);
    if (prevFrameIdx >= 0) {
      const prevFrame = pg.frames[prevFrameIdx];
      prevCaseDataUrl = captureFrame(prevFrame);
    }
  }

  // Show/hide and auto-check prev case toggle
  if (prevCaseDataUrl && prevLabel) {
    prevLabel.style.display = '';
    if (prevCheck) prevCheck.checked = true;
  } else if (prevLabel) {
    prevLabel.style.display = 'none';
    if (prevCheck) prevCheck.checked = false;
  }

  // Auto-set aspect ratio from frame shape
  autoSetAspectRatio(frame);

  // Auto-enable refs if entities are detected
  const refsCheck = document.getElementById('falUseRefs') as HTMLInputElement;
  if (refsCheck) {
    const hasRefs = document.querySelectorAll('#caseRefsList .bible-card').length > 0;
    refsCheck.checked = hasRefs;
  }
  // Update ref thumbnails in AI prompt area
  setTimeout(() => updateAiRefThumbs(), 100);

  // Zoom and center on the selected frame
  zoomToFrame(frame);

  // Render layers
  renderLayerList(frame);

  redraw();
  updateStatus();
}

/** Fill the Script tab with formatted read-only view of the sequence */
function populateCaseScript(readingOrderNum: number) {
  const scriptEl = document.getElementById('caseScript') as HTMLElement;
  if (!scriptEl || !scenarioData) return;

  const sCh = scenarioData.chapters[currentChapterIdx];
  if (!sCh) { scriptEl.innerHTML = ''; return; }

  const fullText = sCh.pages.flatMap(p => p.sequences.map(s => s.text)).join('\n');
  const parsedPages = parseChapterPages(fullText);
  const pp = parsedPages[currentPageIdx];
  if (!pp) { scriptEl.innerHTML = ''; return; }

  const seq = pp.seqs.find(s => s.num === readingOrderNum);
  if (!seq) { scriptEl.innerHTML = '<div style="color:var(--text-3)">No sequence data</div>'; return; }

  // Extract raw lines for this sequence — scope to parsed page boundaries
  const allLines = fullText.split('\n');
  let inPage = false;
  let inSeq = false;
  const rawLines: string[] = [];

  for (const line of allLines) {
    if (line.match(/^@ch:\d+/)) continue;
    const pgMatch = line.match(/^@pg:(\d+)/);
    if (pgMatch) {
      if (inPage) break; // hit next page, stop
      if (parseInt(pgMatch[1]) === pp.num) inPage = true;
      continue;
    }
    if (!inPage) continue;
    const seqMatch = line.match(/^@seq:(\d+)/);
    if (seqMatch) {
      if (inSeq) break;
      if (parseInt(seqMatch[1]) === readingOrderNum) inSeq = true;
      continue;
    }
    if (inSeq) rawLines.push(line);
  }

  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const cleanMentions = (s: string) => s.replace(/#(?:char|env|prop|group|sfx):/g, '');

  // Build HTML
  let html = '';
  const title = seq.name ? `Seq ${seq.num} — ${seq.name}` : `Seq ${seq.num}`;
  html += `<div class="case-script-title">${esc(title)}</div>`;
  html += `<hr class="case-script-sep">`;

  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;

    // Dialogue line
    if (trimmed.startsWith('> ')) {
      const dlgText = cleanMentions(trimmed.slice(2));
      const dlgMatch = dlgText.match(/^([A-Z][A-Za-z0-9 _-]+?)(?:\s*\(([^)]+)\))?\s*:\s*(.*)/);
      const isInner = dlgText.toLowerCase().includes('(inner)');
      if (dlgMatch) {
        const speaker = dlgMatch[1].trim();
        const mood = dlgMatch[2] || '';
        const text = dlgMatch[3] || '';
        html += `<div class="case-script-dlg${isInner ? ' inner' : ''}">`;
        html += `<span class="case-script-speaker">${esc(speaker)}:</span>`;
        if (mood) html += ` <span class="case-script-mood">(${esc(mood)})</span>`;
        html += ` ${esc(text)}`;
        html += `</div>`;
      } else {
        html += `<div class="case-script-dlg${isInner ? ' inner' : ''}">${esc(dlgText)}</div>`;
      }
    } else {
      // Description / action line
      html += `<div class="case-script-desc">${esc(cleanMentions(trimmed))}</div>`;
    }
  }

  scriptEl.innerHTML = html;
}

/** Extra refs manually added by the user for this frame (keyed by chapterIdx-pageIdx-readingOrder) */
const caseExtraRefs: Record<string, number[]> = {};   // manually added
const caseRemovedRefs: Record<string, number[]> = {}; // manually removed (including auto-detected)
const casePrompts: Record<string, string> = {};       // AI prompt text per case

function caseRefsKey(orderNum: number): string {
  return `${currentChapterIdx}-${currentPageIdx}-${orderNum}`;
}

/** Populate the Refs tab with entities mentioned in this sequence + manual adds */
function populateCaseRefs(readingOrderNum: number) {
  const listEl = document.getElementById('caseRefsList')!;
  if (!listEl) return;

  // Get mentions from the sequence text
  const sCh = scenarioData?.chapters[currentChapterIdx];
  const mentionedNames = new Set<string>();
  if (sCh) {
    // Scope to parsed page boundaries so @seq:N matches the right page
    const fullText = sCh.pages.flatMap(p => p.sequences.map(s => s.text)).join('\n');
    const parsedPages = parseChapterPages(fullText);
    const pp = parsedPages[currentPageIdx];
    const allLines = fullText.split('\n');
    let inPage = false;
    let inSeq = false;
    for (const line of allLines) {
      const pgMatch = line.match(/^@pg:(\d+)/);
      if (pgMatch) {
        if (inPage) break;
        if (pp && parseInt(pgMatch[1]) === pp.num) inPage = true;
        continue;
      }
      if (!inPage) continue;
      if (line.match(/^@seq:(\d+)/)) {
        if (inSeq) break;
        const m = line.match(/^@seq:(\d+)/);
        if (m && parseInt(m[1]) === readingOrderNum) inSeq = true;
        continue;
      }
      if (inSeq) {
        // Extract mention names
        const mentionRegex = /#(?:char|env|prop|group|sfx):([A-Z][A-Za-z0-9']*(?:[ \-][A-Z][A-Za-z0-9']*){0,2})\b/g;
        let match;
        while ((match = mentionRegex.exec(line)) !== null) {
          mentionedNames.add(match[1]);
        }
      }
    }
  }

  // Match mentions to bible entities
  const allEntities = allBibleEntities();
  const matched: BibleEntity[] = [];
  const matchedIds = new Set<number>();

  for (const name of mentionedNames) {
    const entity = allEntities.find(e => e.name.toLowerCase() === name.toLowerCase());
    if (entity && !matchedIds.has(entity.id)) {
      matched.push(entity);
      matchedIds.add(entity.id);
    }
  }

  // Add extra manually-added refs
  const key = caseRefsKey(readingOrderNum);
  const extras = caseExtraRefs[key] || [];
  for (const id of extras) {
    if (!matchedIds.has(id)) {
      const entity = allEntities.find(e => e.id === id);
      if (entity) { matched.push(entity); matchedIds.add(id); }
    }
  }

  // Remove manually-removed refs
  const removed = caseRemovedRefs[key] || [];
  const filtered = matched.filter(e => !removed.includes(e.id));

  if (filtered.length === 0) {
    listEl.innerHTML = '<div style="color:var(--text-3);font-size:11px;text-align:center;padding:12px;">No references detected</div>';
    return;
  }

  // Render as bible card grid with remove buttons
  let html = '<div class="bible-card-grid">';
  for (const entity of filtered) {
    html += renderBibleCardHTML(entity, { showDelete: true });
  }
  html += '</div>';
  listEl.innerHTML = html;

  // Wire remove buttons — removes from case refs, not from bible
  listEl.querySelectorAll('.bible-card-delete').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = parseInt((btn as HTMLElement).dataset.deleteId!);
      const k = caseRefsKey(readingOrderNum);

      // If it's a manually added ref, remove from extras
      if (caseExtraRefs[k]) {
        caseExtraRefs[k] = caseExtraRefs[k].filter(i => i !== id);
      }

      // If it's an auto-detected ref (from mentions), add to a blocklist
      if (!caseRemovedRefs[k]) caseRemovedRefs[k] = [];
      if (!caseRemovedRefs[k].includes(id)) caseRemovedRefs[k].push(id);

      populateCaseRefs(readingOrderNum);
    });
  });

  // Wire carousel arrows in the refs cards
  listEl.querySelectorAll('.bible-card-arrow').forEach(arrow => {
    arrow.addEventListener('click', (e) => {
      e.stopPropagation();
      const dir = parseInt((arrow as HTMLElement).dataset.dir!);
      const cardId = (arrow as HTMLElement).dataset.cardId!;
      const carousel = listEl.querySelector(`.bible-card-carousel[data-card-id="${cardId}"]`) as HTMLElement;
      if (!carousel) return;
      const imgs = carousel.querySelectorAll('img');
      const dots = listEl.querySelectorAll(`.bible-card-dots[data-card-id="${cardId}"] .bible-card-dot`);
      let current = 0;
      imgs.forEach((img, i) => { if (img.style.display !== 'none') current = i; });
      imgs.forEach(img => img.style.display = 'none');
      dots.forEach(d => d.classList.remove('active'));
      const next = (current + dir + imgs.length) % imgs.length;
      imgs[next].style.display = '';
      if (dots[next]) dots[next].classList.add('active');
    });
  });
}

/** Setup the "+ Add Reference" picker button */
function setupCaseRefPicker(readingOrderNum: number) {
  const btn = document.getElementById('addCaseRefBtn')!;
  const picker = document.getElementById('caseRefsPicker')!;

  // Remove old listeners by cloning
  const newBtn = btn.cloneNode(true) as HTMLElement;
  btn.parentNode!.replaceChild(newBtn, btn);

  newBtn.addEventListener('click', () => {
    // If already open, close
    if (picker.parentNode === document.body && picker.style.display !== 'none') {
      closePicker();
      return;
    }

    // Build picker content
    const allEntities = allBibleEntities();
    const existing = new Set<number>();
    document.querySelectorAll('#caseRefsList .bible-card').forEach(card => {
      existing.add(parseInt((card as HTMLElement).dataset.id!));
    });
    // Also exclude removed refs
    const removed = caseRemovedRefs[caseRefsKey(readingOrderNum)] || [];
    for (const id of removed) existing.add(id);

    const available = allEntities.filter(e => !existing.has(e.id));
    if (available.length === 0) {
      picker.innerHTML = '<div style="padding:12px;color:var(--text-3);font-size:10px;text-align:center;">All entities already added</div>';
    } else {
      const sections: { label: string; color: string; items: BibleEntity[] }[] = [
        { label: 'Characters', color: '#4ea8ff', items: available.filter(e => e.type === 'character') },
        { label: 'Environments', color: '#22cc66', items: available.filter(e => e.type === 'environment') },
        { label: 'Props', color: '#ffaa33', items: available.filter(e => e.type === 'prop') },
        { label: 'Groups', color: '#ff7b96', items: available.filter(e => e.type === 'group') },
      ];

      let html = '';
      for (const sec of sections) {
        if (sec.items.length === 0) continue;
        html += `<div class="case-refs-section-label" style="color:${sec.color}">${sec.label}</div>`;
        for (const entity of sec.items) {
          const avatarUrl = (entity as any).avatarUrl || '';
          const initial = entity.name.charAt(0).toUpperCase();
          html += `<div class="case-refs-picker-item" data-pick-id="${entity.id}">
            <div class="case-ref-avatar" style="background:${sec.color}30">
              ${avatarUrl ? `<img src="${avatarUrl}" alt="${entity.name}">` : `<span style="color:${sec.color}">${initial}</span>`}
            </div>
            <span>${entity.name}</span>
          </div>`;
        }
      }
      picker.innerHTML = html;
    }

    // Move picker to body so it's outside all overflow containers
    document.body.appendChild(picker);

    // Position relative to button
    const btnRect = newBtn.getBoundingClientRect();
    const spaceAbove = btnRect.top;
    const spaceBelow = window.innerHeight - btnRect.bottom;

    picker.style.position = 'fixed';
    picker.style.width = '220px';

    if (spaceAbove > spaceBelow) {
      // Open upward
      picker.style.bottom = `${window.innerHeight - btnRect.top + 4}px`;
      picker.style.top = 'auto';
    } else {
      // Open downward
      picker.style.top = `${btnRect.bottom + 4}px`;
      picker.style.bottom = 'auto';
    }
    picker.style.left = `${Math.min(btnRect.left, window.innerWidth - 230)}px`;
    picker.style.display = '';

    // Pick handlers
    picker.querySelectorAll('.case-refs-picker-item').forEach(item => {
      item.addEventListener('click', () => {
        const id = parseInt((item as HTMLElement).dataset.pickId!);
        const k = caseRefsKey(readingOrderNum);
        if (!caseExtraRefs[k]) caseExtraRefs[k] = [];
        caseExtraRefs[k].push(id);
        // Also remove from blocklist if re-adding
        if (caseRemovedRefs[k]) caseRemovedRefs[k] = caseRemovedRefs[k].filter(i => i !== id);
        closePicker();
        populateCaseRefs(readingOrderNum);
      });
    });

    // Close on outside click
    setTimeout(() => document.addEventListener('mousedown', outsideClose), 0);

    function outsideClose(ev: MouseEvent) {
      if (!picker.contains(ev.target as Node) && ev.target !== newBtn) {
        closePicker();
        document.removeEventListener('mousedown', outsideClose);
      }
    }

    function closePicker() {
      picker.style.display = 'none';
      // Move back to original parent so it can be found by ID next time
      newBtn.parentNode?.appendChild(picker);
      document.removeEventListener('mousedown', outsideClose);
    }
  });
}

function zoomToFrame(frame: Frame) {
  resizeCanvas();
  const dpr = window.devicePixelRatio || 1;
  const verts = frame.vertices;

  // Find bounding box of frame
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const v of verts) {
    if (v.x < minX) minX = v.x;
    if (v.y < minY) minY = v.y;
    if (v.x > maxX) maxX = v.x;
    if (v.y > maxY) maxY = v.y;
  }

  const frameW = maxX - minX;
  const frameH = maxY - minY;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;

  // Fit with padding
  const pad = 80;
  const canvasW = canvas.width / dpr;
  const canvasH = canvas.height / dpr;
  const scale = Math.min((canvasW - pad * 2) / frameW, (canvasH - pad * 2) / frameH);

  rs.scale = scale;
  rs.offsetX = canvasW / 2 - cx * scale;
  rs.offsetY = canvasH / 2 - cy * scale;
}

function exitCaseMode() {
  caseMode = false;
  caseModeFrameId = null;
  caseModeFrameRef = null;
  selectedLayerIdx = null;
  canvas.style.cursor = '';

  pageModePanel.style.display = '';
  caseModePanel.style.display = 'none';
  caseBottomPanel.style.display = 'none';
  document.querySelector('.status-bar')?.removeAttribute('style');
  // Zoom back to full page
  resetView();
  updateAll();
}

/** Orientation state — landscape ratios in the dropdown, portrait flips them */
let falOrientation: 'landscape' | 'portrait' = 'landscape';

// Landscape ratios (dropdown always shows these labels)
const LANDSCAPE_RATIOS: [string, number][] = [
  ['1:1', 1],
  ['5:4', 5 / 4],
  ['4:3', 4 / 3],
  ['3:2', 3 / 2],
  ['16:9', 16 / 9],
  ['21:9', 21 / 9],
  ['4:1', 4 / 1],
  ['5:1', 5 / 1],
];

/** Get the actual ratio value sent to the server, accounting for orientation */
function getOrientedRatio(): string {
  const select = document.getElementById('falAspectRatio') as HTMLSelectElement;
  if (!select) return '1:1';
  const val = select.value;
  if (val === '1:1' || falOrientation === 'landscape') return val;
  // Flip for portrait
  const parts = val.split(':');
  return `${parts[1]}:${parts[0]}`;
}

function updateOrientationButton() {
  const btn = document.getElementById('falOrientationBtn');
  if (!btn) return;
  const isLandscape = falOrientation === 'landscape';
  btn.title = isLandscape ? 'Landscape' : 'Portrait';
  btn.innerHTML = isLandscape
    ? '<svg width="14" height="10" viewBox="0 0 14 10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="0.5" y="0.5" width="13" height="9" rx="1.5"/></svg>'
    : '<svg width="10" height="14" viewBox="0 0 10 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="0.5" y="0.5" width="9" height="13" rx="1.5"/></svg>';
}

document.getElementById('falOrientationBtn')?.addEventListener('click', () => {
  falOrientation = falOrientation === 'landscape' ? 'portrait' : 'landscape';
  updateOrientationButton();
});

/** Auto-detect the closest supported aspect ratio from a frame's bounding box */
function autoSetAspectRatio(frame: Frame) {
  const select = document.getElementById('falAspectRatio') as HTMLSelectElement;
  if (!select) return;

  // Get bounding box of frame vertices
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const v of frame.vertices) {
    if (v.x < minX) minX = v.x;
    if (v.y < minY) minY = v.y;
    if (v.x > maxX) maxX = v.x;
    if (v.y > maxY) maxY = v.y;
  }
  const w = maxX - minX;
  const h = maxY - minY;
  if (w <= 0 || h <= 0) return;

  // Auto-set orientation from frame shape
  falOrientation = w >= h ? 'landscape' : 'portrait';
  updateOrientationButton();

  // Always match against landscape ratios (wider side : narrower side)
  const frameRatio = Math.max(w, h) / Math.min(w, h);

  let best = LANDSCAPE_RATIOS[0];
  let bestDiff = Infinity;
  for (const r of LANDSCAPE_RATIOS) {
    const diff = Math.abs(frameRatio - r[1]);
    if (diff < bestDiff) { bestDiff = diff; best = r; }
  }

  select.value = best[0];
}

// ── AI Prompt Generation ──
const STYLE_PROMPTS: Record<string, string> = {
  'manga-bw': 'black and white manga panel, high-contrast ink illustration, detailed linework, screentone-free, Japanese manga style',
  'manga-screentone': 'black and white manga panel with screentone shading, detailed ink illustration, Japanese manga style, halftone dots',
  'anime-cel': 'anime cel-shaded illustration, vibrant colors, clean linework, anime key visual style',
  'manhwa-color': 'full color manhwa illustration, digital painting, Korean webtoon style, vivid colors, soft shading',
  'comic-ink': 'American comic book panel, bold ink lines, dramatic shading, dynamic comic art style',
  'concept-art': 'concept art, detailed digital painting, cinematic composition, matte painting quality',
  'watercolor': 'watercolor illustration, soft washes, organic color bleeding, traditional media look',
  'custom': '',
};

/** Convert hex color to a descriptive name */
function hexToColorName(hex: string): string {
  const map: [string, number, number, number][] = [
    ['deep black', 10, 10, 20], ['dark navy', 17, 17, 33], ['midnight blue', 26, 26, 51],
    ['steel blue', 51, 102, 170], ['pale ice blue', 240, 245, 255], ['warm white', 255, 250, 240],
    ['crimson', 180, 30, 30], ['golden amber', 200, 160, 50], ['forest green', 40, 100, 40],
    ['soft lavender', 180, 160, 220], ['charcoal', 50, 50, 50], ['warm grey', 120, 115, 110],
  ];
  const r = parseInt(hex.slice(1, 3), 16) || 0;
  const g = parseInt(hex.slice(3, 5), 16) || 0;
  const b = parseInt(hex.slice(5, 7), 16) || 0;

  // Brightness-based fallback
  const brightness = (r + g + b) / 3;
  const saturation = Math.max(r, g, b) - Math.min(r, g, b);

  if (brightness < 30) return 'deep shadow tones';
  if (brightness < 60 && saturation < 40) return 'dark muted tones';
  if (brightness < 60 && b > r && b > g) return 'deep blue-black';
  if (brightness < 100 && b > r) return 'cool dark blue';
  if (brightness > 220 && saturation < 30) return 'pale near-white';
  if (brightness > 200 && b > r) return 'cold pale blue';
  if (brightness > 200) return 'soft light tones';
  if (r > g && r > b) return saturation > 100 ? 'warm red' : 'muted warm tones';
  if (b > r && b > g) return saturation > 100 ? 'vivid blue' : 'cool blue-grey';
  if (g > r && g > b) return saturation > 100 ? 'rich green' : 'muted green';
  return 'neutral tones';
}

/** Summarize a set of hex colors into a concise palette description */
function describePalette(hexes: string[]): string {
  if (hexes.length === 0) return '';

  // Analyze overall palette character instead of per-color names
  let totalR = 0, totalG = 0, totalB = 0;
  let minBright = 255, maxBright = 0;
  for (const hex of hexes) {
    const r = parseInt(hex.slice(1, 3), 16) || 0;
    const g = parseInt(hex.slice(3, 5), 16) || 0;
    const b = parseInt(hex.slice(5, 7), 16) || 0;
    totalR += r; totalG += g; totalB += b;
    const bright = (r + g + b) / 3;
    if (bright < minBright) minBright = bright;
    if (bright > maxBright) maxBright = bright;
  }
  const n = hexes.length;
  const avgR = totalR / n, avgG = totalG / n, avgB = totalB / n;
  const avgBright = (avgR + avgG + avgB) / 3;
  const contrast = maxBright - minBright;

  // Describe overall feel
  const parts: string[] = [];

  // Temperature
  if (avgB > avgR + 20) parts.push('cool');
  else if (avgR > avgB + 20) parts.push('warm');

  // Brightness
  if (avgBright < 60) parts.push('dark');
  else if (avgBright > 200) parts.push('bright');
  else if (avgBright < 120) parts.push('moody');

  // Contrast
  if (contrast > 180) parts.push('high-contrast');
  else if (contrast < 50) parts.push('low-contrast');

  // Dominant hue
  if (avgB > avgR && avgB > avgG) parts.push('blue-tinted');
  else if (avgR > avgB && avgR > avgG) parts.push('warm-tinted');
  else if (avgG > avgR && avgG > avgB) parts.push('green-tinted');

  if (parts.length === 0) parts.push('neutral');
  return parts.join(', ');
}

/**
 * Convert raw scenario sequence (action lines + dialogues) into a clean
 * visual scene description — natural language, no tags, no labels.
 */
function scriptToVisual(rawText: string, dialogues: string[]): string {
  const lines = rawText.split('\n');
  const visual: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('>')) continue; // skip dialogue lines
    if (trimmed.startsWith('@')) continue; // skip structure tags

    // Strip mention tags, keep the name
    let clean = trimmed.replace(/#(?:char|env|prop|group|sfx):/g, '');
    clean = clean.replace(/\s+/g, ' ').trim();
    if (clean) visual.push(clean);
  }

  // Extract character emotions/actions from dialogue stage directions
  for (const dlg of dialogues) {
    const moodMatch = dlg.match(/\(([^)]+)\)/);
    if (moodMatch) {
      const mood = moodMatch[1].toLowerCase();
      const speaker = dlg.split('(')[0].split(':')[0]?.trim() || '';
      if (mood === 'inner') {
        if (speaker) visual.push(`${speaker} is lost in thought.`);
      } else if (mood !== 'on phone') {
        if (speaker) visual.push(`${speaker} looks ${mood}.`);
      }
    }
  }

  return visual.join(' ');
}

/** Build context data from scenario + bible for the AI to generate an image prompt */
function buildPromptContext(readingOrderNum: number): string {
  const sCh = scenarioData?.chapters[currentChapterIdx];
  if (!sCh) return '';

  const fullText = sCh.pages.flatMap(p => p.sequences.map(s => s.text)).join('\n');
  const parsedPages = parseChapterPages(fullText);
  const pp = parsedPages[currentPageIdx];
  if (!pp) return '';

  const seq = pp.seqs.find(s => s.num === readingOrderNum);
  if (!seq) return '';

  // Extract raw text block for this sequence — scope to parsed page boundaries
  const allEnts = allBibleEntities();
  const mentionRegex = /#(?:char|env|prop|group|sfx):([A-Z][A-Za-z0-9']*(?:[ \-][A-Z][A-Za-z0-9']*){0,2})\b/g;
  const allLines = fullText.split('\n');
  let inPage = false;
  let inSeq = false;
  let rawBlock = '';
  for (const line of allLines) {
    const pgMatch = line.match(/^@pg:(\d+)/);
    if (pgMatch) {
      if (inPage) break;
      if (parseInt(pgMatch[1]) === pp.num) inPage = true;
      continue;
    }
    if (!inPage) continue;
    if (line.match(/^@seq:(\d+)/)) {
      if (inSeq) break;
      const mt = line.match(/^@seq:(\d+)/);
      if (mt && parseInt(mt[1]) === readingOrderNum) inSeq = true;
      continue;
    }
    if (inSeq) rawBlock += line + '\n';
  }

  // Collect mentioned entities
  const mentionedNames = new Set<string>();
  let mt;
  while ((mt = mentionRegex.exec(rawBlock)) !== null) mentionedNames.add(mt[1]);

  const characters: CharacterEntity[] = [];
  const environments: EnvironmentEntity[] = [];
  const props: PropEntity[] = [];
  for (const name of mentionedNames) {
    const entity = allEnts.find(e => e.name.toLowerCase() === name.toLowerCase());
    if (!entity) continue;
    if (entity.type === 'character') characters.push(entity as CharacterEntity);
    else if (entity.type === 'environment') environments.push(entity as EnvironmentEntity);
    else if (entity.type === 'prop') props.push(entity as PropEntity);
  }

  // Build context sections for the AI
  const sections: string[] = [];

  // Scene
  const sceneText = scriptToVisual(rawBlock, seq.dialogues);
  sections.push(`SCENE:\n${sceneText}`);

  // Style
  const styleSelect = document.getElementById('aiStyleSelect') as HTMLSelectElement;
  // Style from @st tags (not format dropdown)
  const styleSuffix = getStylePromptSuffix();
  if (styleSuffix) sections.push(`STYLE DIRECTIVES: ${styleSuffix}`);

  // Characters
  for (const c of characters) {
    const a = c.appearance;
    let charInfo = `CHARACTER: ${c.name}`;
    if (c.age) charInfo += `, ${c.age}`;
    if (c.gender) charInfo += `, ${c.gender}`;
    if (a?.hair) charInfo += `\n  Hair: ${a.hair}`;
    if (a?.eyes) charInfo += `\n  Eyes: ${a.eyes}`;
    if (a?.build) charInfo += `\n  Build: ${a.build}`;
    if (a?.distinguishing) charInfo += `\n  Distinguishing: ${a.distinguishing}`;
    if (c.outfits?.length > 0) charInfo += `\n  Outfit: ${c.outfits[0].description}`;
    sections.push(charInfo);
  }

  // Environments
  for (const e of environments) {
    let envInfo = `ENVIRONMENT: ${e.name}`;
    if (e.description) envInfo += `\n  ${e.description}`;
    if (e.details) envInfo += `\n  Details: ${e.details}`;
    if (e.lighting) envInfo += `\n  Lighting: ${e.lighting}`;
    if (e.timeOfDay) envInfo += `\n  Time: ${e.timeOfDay}`;
    if (e.mood) envInfo += `\n  Mood: ${e.mood}`;
    if (e.colorPalette?.length > 0) envInfo += `\n  Palette: ${e.colorPalette.join(', ')}`;
    sections.push(envInfo);
  }

  // Props
  for (const p of props) {
    let propInfo = `PROP: ${p.name}`;
    if (p.description) propInfo += ` — ${p.description}`;
    sections.push(propInfo);
  }

  return sections.join('\n\n');
}

/** Get the current page's format family for prompt generation */
function getFormatFamily(): 'manga' | 'manhwa' | 'webtoon' | 'comic' {
  const name = currentPage().format.name.toLowerCase();
  if (name.includes('manhwa')) return 'manhwa';
  if (name.includes('webtoon')) return 'webtoon';
  if (name.includes('comic')) return 'comic';
  return 'manga';
}

// ── Color profile system ──
const colorProfileSelect = document.getElementById('colorProfileSelect') as HTMLSelectElement;

interface ColorProfile {
  anchor: string;          // prompt fragment describing the color approach
  negativeTerms: string[]; // terms to ban
  bw: boolean;             // is this a black & white profile
}

const COLOR_PROFILES: Record<string, ColorProfile> = {
  'full-color': {
    anchor: 'full color, rich natural palette, balanced saturation, clean digital coloring',
    negativeTerms: ['black and white', 'monochrome', 'greyscale'],
    bw: false,
  },
  'high-contrast': {
    anchor: 'full color, high contrast saturated palette, punchy vivid colors, dramatic color intensity, deep shadows with vibrant highlights',
    negativeTerms: ['black and white', 'monochrome', 'muted', 'desaturated', 'pastel'],
    bw: false,
  },
  'muted': {
    anchor: 'full color, muted desaturated palette, washed-out atmospheric tones, subdued earthy colors, low saturation',
    negativeTerms: ['black and white', 'monochrome', 'vibrant', 'saturated', 'neon'],
    bw: false,
  },
  'bw-screentone': {
    anchor: 'black and white, screentone dot shading, halftone patterns, traditional manga screentone, clean mechanical tone application, no color',
    negativeTerms: ['color', 'colored', 'vibrant', 'saturated', 'painted'],
    bw: true,
  },
  'bw-inkwash': {
    anchor: 'black and white ink wash, sumi-e brush gradients, wet ink tonal shading, fluid ink diffusion, atmospheric grey values, no color',
    negativeTerms: ['color', 'colored', 'vibrant', 'screentone', 'halftone', 'digital'],
    bw: true,
  },
  'bw-lineart': {
    anchor: 'pure black and white lineart, no grey tones, solid black ink on white paper, clean precise inking, no shading, no screentone, no color',
    negativeTerms: ['color', 'colored', 'grey', 'gradient', 'shading', 'screentone', 'halftone'],
    bw: true,
  },
};

function getColorProfile(): ColorProfile {
  return COLOR_PROFILES[colorProfileSelect.value] || COLOR_PROFILES['full-color'];
}

/** Build the style anchor by combining format + color profile.
 *  Deliberately avoids "Japanese", "seinen", etc. that trigger kanji/katakana in generated images. */
function getStyleAnchor(): string {
  const fmt = getFormatFamily();
  const color = getColorProfile();
  const formatBase: Record<string, string> = {
    manga: 'cinematic manga illustration, thick confident ink linework, heavy dramatic shadows, painterly detail, semi-realistic rendering',
    manhwa: 'cinematic manhwa illustration, detailed painterly coloring, clean digital lineart, semi-realistic rendering, soft dramatic shading',
    webtoon: 'expressive webtoon illustration, clean digital lineart, character-focused rendering, vibrant color work',
    comic: 'bold comic book illustration, heavy ink outlines, dynamic rendering, dramatic sequential art',
  };
  return `${formatBase[fmt]}, ${color.anchor}`;
}

const FORMAT_STYLE_ANCHORS: Record<string, string> = {
  manga: 'cinematic manga illustration, thick confident ink linework, heavy dramatic shadows, painterly detail, semi-realistic rendering',
  manhwa: 'cinematic manhwa illustration, detailed painterly coloring, clean digital lineart, semi-realistic rendering, soft dramatic shading',
  webtoon: 'expressive webtoon illustration, clean digital lineart, character-focused rendering, vibrant color work',
  comic: 'bold comic book illustration, heavy ink outlines, dynamic rendering, dramatic sequential art',
};

const FORMAT_NEGATIVE_TERMS: Record<string, string> = {
  manga: 'Do NOT use any of these terms: photorealistic, 3d render, HDR, film grain, bokeh, soft focus, watercolor, oil painting, 8K, ultra realistic, ray tracing, octane render, DSLR, Japanese, kanji, katakana, hiragana, Japanese text, Japanese writing, seinen, shounen, anime.',
  manhwa: 'Do NOT use any of these terms: photorealistic, 3d render, black and white, screentone, sketchy, rough lines, film grain, bokeh, oil painting, 8K, ultra realistic, ray tracing, octane render, DSLR, Korean text, hangul.',
  webtoon: 'Do NOT use any of these terms: photorealistic, 3d render, black and white, screentone, detailed background, complex shading, film grain, bokeh, 8K, ultra realistic, ray tracing, octane render, DSLR, Korean text, hangul.',
  comic: 'Do NOT use any of these terms: photorealistic, 3d render, anime, manga, screentone, film grain, bokeh, 8K, ultra realistic, ray tracing, octane render, DSLR.',
};

const FORMAT_VISUAL_RULES: Record<string, string> = {
  manga: `Cinematic illustrated panel art — thick confident ink linework, heavy dramatic shadows, painterly detail, semi-realistic character rendering. Heavy blacks in deep shadow recesses, sharp highlight hits on metal and skin. Detailed iris and facial features. Dynamic composition with strong depth layering. NO Japanese text, NO kanji, NO anime exaggeration.`,

  manhwa: `Cinematic illustrated panel art — clean digital lineart, detailed painterly coloring, soft cel shading with dramatic lighting, semi-realistic character rendering. Atmospheric color grading, rich tonal depth, glossy detailed surfaces. Detailed iris rendering and clean emotional reads. NO Korean text, NO hangul.`,

  webtoon: `Vertical-optimized illustrated panel — clean simple digital lineart, vibrant flat coloring with soft shadows, character-focused framing with simplified but atmospheric backgrounds. Expressive faces with clear emotional reads. NO Korean text.`,

  comic: `Bold cinematic illustrated panel art — heavy confident ink outlines, dramatic painted shadows with rim lighting, rich saturated color work, dynamic action-oriented rendering. Strong silhouettes, heroic proportions, environmental storytelling through layered detail.`,
};

function buildStoryboardSystemPrompt(): string {
  const fmt = getFormatFamily();
  const color = getColorProfile();
  const allNegTerms = [FORMAT_NEGATIVE_TERMS[fmt], ...color.negativeTerms.map(t => `Do NOT use: ${t}.`)].join(' ');

  const colorGuidance = color.bw
    ? 'The image is black and white only. Use ink, tone, and contrast language.'
    : `The image is in color. Color profile: ${color.anchor}.`;

  return `You are a ${fmt} panel prompt generator. You receive a scene description (SCENE), character/environment/prop details from the bible, and an art style anchor. Your job is to transform the scene into a single vivid image-generation prompt.

CORE PRINCIPLES:

1. The SCENE is the source of truth. Every visual element mentioned in the SCENE — specific objects (e.g. "ASML apparatus", "red banner"), specific actions, specific architectural features, specific narrative details — MUST appear in your output. Do NOT invent filler details to replace them. Do NOT generalize them ("colossal electronic apparatus" instead of "ASML apparatus" is wrong).

2. Describe a single frozen frame. Static verbs only (dominates, fills, stands, hangs, rests). No temporal verbs (plunges, emerges, reveals, stretches into).

3. Use bible details to render characters and environments correctly — appearance, lighting, palette, mood from the bible entries should match what you describe.

4. Style: ${FORMAT_VISUAL_RULES[fmt]}

5. Color: ${colorGuidance}

6. This is ONE single panel within a multi-panel page, not a splash or spread.

OUTPUT: One flowing paragraph, 120-200 words. Start with the art style anchor provided in the user message, then describe the frame. No labels, no category headers, no bullet points, no colons. Do NOT repeat these instructions. Do NOT list reference artists. ${allNegTerms}`;
}

// Wire AI tab buttons
let currentCaseOrderNum = 0;

document.getElementById('aiGeneratePrompt')?.addEventListener('click', async () => {
  const textarea = document.getElementById('aiPromptText') as HTMLTextAreaElement;
  const btn = document.getElementById('aiGeneratePrompt')!;
  if (!textarea) return;

  const context = buildPromptContext(currentCaseOrderNum);
  if (!context) { textarea.value = 'No sequence data found.'; return; }

  // Show loading state — keep icon, just animate
  const origHTML = btn.innerHTML;
  btn.classList.add('spinning');
  btn.setAttribute('disabled', '');
  textarea.value = '';
  textarea.placeholder = 'Generating prompt...';

  try {
    // Prepend style anchor to the user message so Gemma doesn't echo from system prompt
    const anchor = getStyleAnchor();
    const userMsg = `${context}\n\n---\n\nTransform the SCENE above into a single image-generation prompt for one manga panel.\n\nThe output MUST:\n- Begin with these exact style tags: ${anchor}\n- Include EVERY specific visual element mentioned in the SCENE (specific objects, specific architectural features, specific props, specific actions). Do not replace named specifics with generic descriptions.\n- Describe one frozen frame using static verbs only.\n- Be 120-200 words, one flowing paragraph.`;
    const response = await aiChat(userMsg, buildStoryboardSystemPrompt(), 512, 0.4);
    textarea.value = response.content.trim();
    textarea.placeholder = 'Generate a prompt from sequence data...';
  } catch (e: any) {
    textarea.value = `AI error: ${e.message}\n\nMake sure the AI server is running (http://127.0.0.1:8421)`;
    textarea.placeholder = 'Generate a prompt from sequence data...';
  } finally {
    btn.innerHTML = origHTML;
    btn.classList.remove('spinning');
    btn.removeAttribute('disabled');
  }
});

document.getElementById('aiCopyPrompt')?.addEventListener('click', () => {
  const textarea = document.getElementById('aiPromptText') as HTMLTextAreaElement;
  if (!textarea || !textarea.value) return;
  navigator.clipboard.writeText(textarea.value);
  const btn = document.getElementById('aiCopyPrompt')!;
  const origHTML = btn.innerHTML;
  btn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#22cc66" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>';
  setTimeout(() => { btn.innerHTML = origHTML; }, 1200);
});

// ── Result image viewer (zoom/pan) ──
let lastGeneratedImageUrl = '';

function setupResultImageViewer(container: HTMLElement) {
  const img = container.querySelector('img') as HTMLImageElement;
  if (!img) return;

  let viewScale = 1;
  let viewX = 0, viewY = 0;
  let dragging = false;
  let dragStartX = 0, dragStartY = 0, dragOriginX = 0, dragOriginY = 0;

  const applyTransform = () => {
    img.style.transform = `translate(${viewX}px, ${viewY}px) scale(${viewScale})`;
    img.style.transformOrigin = '0 0';
  };

  img.style.cursor = 'grab';
  img.draggable = false;

  // Wheel zoom — clamped to 1x–4x (no zoom out past fit)
  container.addEventListener('wheel', (e) => {
    e.preventDefault();
    const delta = e.deltaY > 0 ? 0.9 : 1.1;
    viewScale = Math.max(1, Math.min(4, viewScale * delta));
    // Clamp pan so image doesn't fly off
    if (viewScale === 1) { viewX = 0; viewY = 0; }
    applyTransform();
  });

  // Drag pan
  container.addEventListener('mousedown', (e) => {
    if (e.button === 2) return;
    dragging = true;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    dragOriginX = viewX;
    dragOriginY = viewY;
    img.style.cursor = 'grabbing';
  });

  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    viewX = dragOriginX + (e.clientX - dragStartX);
    viewY = dragOriginY + (e.clientY - dragStartY);
    applyTransform();
  });

  window.addEventListener('mouseup', () => {
    if (dragging) {
      dragging = false;
      img.style.cursor = 'grab';
    }
  });

  // Double-click to reset
  container.addEventListener('dblclick', () => {
    viewScale = 1;
    viewX = 0;
    viewY = 0;
    applyTransform();
  });
}

// ── Real-time log stream ──
let logEventSource: EventSource | null = null;

function startLogStream() {
  const logEl = document.getElementById('falLogStream');
  if (!logEl) return;
  logEl.style.display = '';
  logEl.textContent = 'Connecting to server...';
  logEl.className = 'ai-log-stream';

  if (logEventSource) logEventSource.close();
  logEventSource = new EventSource('http://127.0.0.1:8422/logs');
  logEventSource.onmessage = (e) => {
    const raw = e.data || '';
    if (raw.startsWith('Connected') || raw.startsWith(': keepalive')) return;
    logEl.textContent = raw;
    logEl.className = 'ai-log-stream';
    if (raw.toLowerCase().includes('error') || raw.toLowerCase().includes('failed')) logEl.classList.add('error');
    if (raw.includes('Completed') || raw.includes('Downloaded')) logEl.classList.add('success');
  };
}

function stopLogStream() {
  if (logEventSource) { logEventSource.close(); logEventSource = null; }
  const logEl = document.getElementById('falLogStream');
  if (logEl) setTimeout(() => { logEl.style.display = 'none'; }, 3000);
}

/** Show status message in the floating AI bar */
function showAiStatus(msg: string, autoHide = 0) {
  const el = document.getElementById('falStatus');
  if (!el) return;
  el.textContent = msg || '';
  if (autoHide > 0) setTimeout(() => { if (el.textContent === msg) el.textContent = ''; }, autoHide);
}

// ── fal.ai integration ──
import { setFalKey, getFalKey, getCredits, generate as falGenerate, getUsage, getRequests, syncKey, healthCheck, getAllPricing, resetKeySync, downloadImage } from './fal';

// Session tracking
let falSessionCount = 0;
let falSessionCost = 0;

function updateSessionStats() {
  const countEl = document.getElementById('falSessionCount');
  const costEl = document.getElementById('falSessionCost');
  if (countEl) countEl.textContent = `${falSessionCount} gen`;
  if (costEl) costEl.textContent = `$${falSessionCost.toFixed(2)}`;
}

function setFalDot(state: 'connected' | 'working' | 'error') {
  const dot = document.getElementById('falDot');
  if (!dot) return;
  dot.className = 'ai-bar-dot';
  if (state === 'connected') { dot.classList.add('connected'); dot.title = 'Connected'; }
  else if (state === 'working') { dot.classList.add('working'); dot.title = 'Working...'; }
  else { dot.title = 'Disconnected'; }
}

// Load API key and connect to fal server (retries — server may still be starting)
// Priority: localStorage (user-entered) > FAL_KEY from .env (via Electron main) > empty.
(async () => {
  let savedFalKey = localStorage.getItem('fal_api_key') || '';
  if (!savedFalKey) {
    try { savedFalKey = (await (window as any).electronAPI?.getFalEnvKey?.()) || ''; }
    catch { /* non-electron context */ }
  }
  if (savedFalKey) setFalKey(savedFalKey);

  for (let i = 0; i < 10; i++) {
    const alive = await healthCheck();
    if (alive) {
      await syncKey();
      onModelChange();
      refreshFalCredits();
      fetchAllPricing();
      return;
    }
    await new Promise(r => setTimeout(r, 1000));
  }
  setFalDot('error');
  showAiStatus('fal server failed to start');
})();

async function refreshFalCredits() {
  const el = document.getElementById('falCredits');
  if (!el) return;
  if (!getFalKey()) { el.textContent = 'No key'; setFalDot('error'); return; }

  const sepEl = document.getElementById('falCreditsSep');
  try {
    const credits = await getCredits();
    el.textContent = `$${credits.current_balance.toFixed(2)}`;
    el.style.display = '';
    if (sepEl) sepEl.style.display = '';
  } catch {
    el.style.display = 'none';
    if (sepEl) sepEl.style.display = 'none';
  }
  setFalDot('connected');
  showAiStatus('Ready');
}

// API key button — simple prompt for now
document.getElementById('falRefreshBtn')?.addEventListener('click', async () => {
  showAiStatus('Refreshing...');
  setFalDot('working');
  resetKeySync();
  await syncKey();
  await fetchAllPricing();
  onModelChange();
  await refreshFalCredits();
  showAiStatus('Ready', 2000);
});

// Details panel toggle
document.getElementById('falDetailsBtn')?.addEventListener('click', async () => {
  const panel = document.getElementById('falDetails')!;
  if (panel.style.display !== 'none') { panel.style.display = 'none'; return; }
  panel.style.display = '';

  // Update pricing section for current model
  const modelSelect = document.getElementById('falModelSelect') as HTMLSelectElement;
  const modelId = modelSelect?.value || '';
  const config = falModelConfigs[modelId];
  const pricingTitle = document.getElementById('falPricingTitle')!;
  const pricingRows = document.getElementById('falPricingRows')!;
  const modelName = (document.getElementById('falModelSelect') as HTMLSelectElement)?.options[
    (document.getElementById('falModelSelect') as HTMLSelectElement)?.selectedIndex
  ]?.text || modelId;
  pricingTitle.textContent = `Pricing — ${modelName}`;

  const cached = falPricingCache[modelId];
  if (cached) {
    pricingRows.innerHTML = `
      <div class="ai-details-row"><span>Unit price</span><span>$${cached.unit_price}</span></div>
      <div class="ai-details-row"><span>Unit</span><span>${cached.unit}</span></div>
      <div class="ai-details-row"><span>Currency</span><span>${cached.currency}</span></div>`;
  } else {
    pricingRows.innerHTML = '<div class="ai-details-row"><span>Not loaded</span><span>Hit refresh</span></div>';
  }

  // Fetch today's usage
  try {
    const usage = await getUsage(1);
    const todayCount = document.getElementById('falTodayCount')!;
    const todaySpent = document.getElementById('falTodaySpent')!;
    if (usage?.data) {
      const total = usage.data.length;
      const cost = usage.data.reduce((sum: number, r: any) => sum + (r.cost || 0), 0);
      todayCount.textContent = `${total}`;
      todaySpent.textContent = `$${cost.toFixed(2)}`;
    } else {
      todayCount.textContent = '0';
      todaySpent.textContent = '$0.00';
    }
  } catch { /* ignore */ }

  // Fetch recent requests
  try {
    const reqs = await getRequests('fal-ai/nano-banana-2', 5);
    const historyEl = document.getElementById('falHistory')!;
    if (reqs?.data?.length > 0) {
      historyEl.innerHTML = reqs.data.map((r: any) => {
        const time = new Date(r.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        const cost = r.cost ? `$${r.cost.toFixed(2)}` : '—';
        const status = r.status === 'OK' ? '✓' : '✗';
        return `<div class="ai-details-history-item"><span class="time">${time} ${status}</span><span class="cost">${cost}</span></div>`;
      }).join('');
    } else {
      historyEl.textContent = 'No recent requests';
    }
  } catch { /* ignore */ }

  // Close on outside click
  const close = (ev: MouseEvent) => {
    if (!panel.contains(ev.target as Node) && !(ev.target as HTMLElement).closest('#falDetailsBtn')) {
      panel.style.display = 'none';
      document.removeEventListener('click', close);
    }
  };
  setTimeout(() => document.addEventListener('click', close), 0);
});

// Generate image button
// ── Model configs (ratios/resolutions from API docs, pricing fetched live) ──
const falModelConfigs: Record<string, any> = {
  'fal-ai/nano-banana-2': {
    name: 'Nano Banana 2',
    ratios: ['auto', '1:1', '5:4', '4:3', '3:2', '16:9', '21:9', '4:5', '3:4', '2:3', '9:16'],
    resolutions: ['0.5K', '1K', '2K', '4K'],
  },
  'fal-ai/nano-banana-pro': {
    name: 'Nano Banana Pro',
    ratios: ['auto', '1:1', '5:4', '4:3', '3:2', '16:9', '21:9', '4:5', '3:4', '2:3', '9:16'],
    resolutions: ['1K', '2K', '4K'],
  },
  'fal-ai/bytedance/seedream/v5/lite/text-to-image': {
    name: 'Seedream 5.0',
    ratios: ['1:1', '4:3', '3:4', '16:9', '9:16'],
    resolutions: [],
  },
  'fal-ai/bytedance/seedream/v4/text-to-image': {
    name: 'Seedream 4.0',
    ratios: ['1:1', '4:3', '3:4', '16:9', '9:16'],
    resolutions: [],
  },
  'fal-ai/flux-2-pro': {
    name: 'FLUX 2 Pro',
    ratios: ['1:1', '4:3', '3:4', '16:9', '9:16'],
    resolutions: [],
  },
  'fal-ai/flux-pro/v1.1-ultra': {
    name: 'FLUX 1.1 Ultra',
    ratios: ['1:1', '4:3', '3:4', '16:9', '9:16', '21:9'],
    resolutions: [],
  },
  'fal-ai/gpt-image-1/text-to-image': {
    name: 'GPT Image 1',
    ratios: ['1:1', '4:3', '3:4'],
    resolutions: [],
  },
  'fal-ai/ideogram/v3': {
    name: 'Ideogram v3',
    ratios: ['1:1', '5:4', '4:3', '3:2', '16:9', '4:5', '3:4', '2:3', '9:16'],
    resolutions: [],
  },
  'fal-ai/ideogram/v2': {
    name: 'Ideogram v2',
    ratios: ['1:1', '4:3', '3:4', '16:9', '9:16', '3:2', '2:3'],
    resolutions: [],
  },
};

// Pricing cache (fetched from fal API)
const falPricingCache: Record<string, any> = {};

function onModelChange() {
  const modelSelect = document.getElementById('falModelSelect') as HTMLSelectElement;
  if (!modelSelect) return;
  const config = falModelConfigs[modelSelect.value];
  const hasRes = config?.resolutions?.length > 0;

  // Grey out resolution dropdown when model doesn't support it
  const resSelect = document.getElementById('falResolution') as HTMLSelectElement;
  const resWrapper = resSelect?.closest('.kd-dropdown') as HTMLElement;
  if (resWrapper) {
    resWrapper.style.opacity = hasRes ? '1' : '0.3';
    resWrapper.style.pointerEvents = hasRes ? '' : 'none';
  } else if (resSelect) {
    resSelect.style.opacity = hasRes ? '1' : '0.3';
    resSelect.disabled = !hasRes;
  }
}

// Fetch all pricing at once and cache
async function fetchAllPricing() {
  try {
    const data = await getAllPricing();
    if (data?.prices) {
      for (const p of data.prices) {
        falPricingCache[p.endpoint_id] = p; // { endpoint_id, unit_price, unit, currency }
      }
    }
  } catch { /* non-critical */ }
}

// Listen for model changes
document.getElementById('falModelSelect')?.addEventListener('change', () => {
  onModelChange();
});

// ── Ref thumbnails in prompt area ──
// Track which ref images are selected (all selected by default)
// Key: "entityId-imageIndex", value: false if deselected
const aiRefImageSelection: Record<string, boolean> = {};

function getEntityImages(entity: any): { url: string; label: string }[] {
  const images: { url: string; label: string }[] = [];
  if (entity.avatarUrl) images.push({ url: entity.avatarUrl, label: 'Avatar' });
  for (const ref of (entity.refImages || [])) {
    if (ref.url) images.push({ url: ref.url, label: ref.label || 'Ref' });
  }
  return images;
}

function isRefImageSelected(entityId: number, imgIdx: number): boolean {
  return aiRefImageSelection[`${entityId}-${imgIdx}`] !== false;
}

function updateAiRefThumbs() {
  const container = document.getElementById('aiPromptRefs')!;
  const useRefs = (document.getElementById('falUseRefs') as HTMLInputElement)?.checked;
  if (!container) return;

  const cards: string[] = [];

  // Bible refs — only when Refs toggle is on
  const refCards = useRefs ? document.querySelectorAll('#caseRefsList .bible-card') : [];
  for (const card of refCards) {
    const id = parseInt((card as HTMLElement).dataset.id!);
    const entity = allBibleEntities().find(e => e.id === id);
    if (!entity) continue;
    const avatarUrl = (entity as any).avatarUrl || '';
    if (!avatarUrl) continue;
    const images = getEntityImages(entity);
    const selectedCount = images.filter((_, i) => isRefImageSelected(id, i)).length;
    const allSelected = selectedCount === images.length;
    cards.push(`<div class="ai-prompt-ref-thumb" data-eid="${id}">
      <img src="${avatarUrl}" alt="${entity.name}">
      <span class="ref-name">${entity.name}</span>
      ${!allSelected ? `<span class="ref-count">${selectedCount}/${images.length}</span>` : ''}
    </div>`);
  }

  // Add snap thumbnail if captured
  // Add prevCase thumb if enabled
  const prevEnabled = (document.getElementById('falUsePrevCase') as HTMLInputElement)?.checked;
  if (prevEnabled && prevCaseDataUrl) {
    cards.unshift(`<div class="ai-prompt-ref-thumb prev-thumb" title="Previous case context">
      <img src="${prevCaseDataUrl}" alt="Prev">
      <span class="ref-name">Prev</span>
      <span class="ref-snap-badge">◀</span>
    </div>`);
  }

  // Pasted images
  pastedRefUrls.forEach((url, i) => {
    cards.unshift(`<div class="ai-prompt-ref-thumb paste-thumb" data-paste-idx="${i}" title="Pasted image — click to remove">
      <img src="${url}" alt="Paste ${i + 1}">
      <span class="ref-name">Paste</span>
      <span class="ref-snap-badge">📋</span>
    </div>`);
  });

  if (caseCopyDataUrl) {
    cards.unshift(`<div class="ai-prompt-ref-thumb snap-thumb" title="Frame snapshot — click to remove">
      <img src="${caseCopyDataUrl}" alt="Snap">
      <span class="ref-name">Snap</span>
      <span class="ref-snap-badge">📷</span>
    </div>`);
  }

  if (cards.length > 0) {
    container.innerHTML = cards.join('');
    container.style.display = '';

    // Wire snap removal
    container.querySelector('.snap-thumb')?.addEventListener('click', (e) => {
      e.stopPropagation();
      caseCopyDataUrl = null;
      updateAiRefThumbs();
    });

    // Wire paste removal
    container.querySelectorAll('.paste-thumb').forEach(thumb => {
      thumb.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = parseInt((thumb as HTMLElement).dataset.pasteIdx!);
        pastedRefUrls.splice(idx, 1);
        updateAiRefThumbs();
      });
    });

    // Click card to open image picker dropdown
    container.querySelectorAll('.ai-prompt-ref-thumb').forEach(thumb => {
      thumb.addEventListener('click', (e) => {
        e.stopPropagation();
        const eid = parseInt((thumb as HTMLElement).dataset.eid!);
        const entity = allBibleEntities().find(en => en.id === eid);
        if (!entity) return;

        // Close any existing picker
        document.querySelector('.ai-ref-picker')?.remove();

        const images = getEntityImages(entity);
        const picker = document.createElement('div');
        picker.className = 'ai-ref-picker';

        const allSelected = images.every((_, i) => isRefImageSelected(eid, i));
        let html = `<div class="ai-ref-picker-title">${entity.name}</div>`;
        html += `<div class="ai-ref-picker-item ai-ref-picker-all ${allSelected ? 'selected' : ''}" data-eid="${eid}">
          <span class="ai-ref-picker-label" style="font-weight:600;">All</span>
          <span class="ai-ref-picker-check">${allSelected ? '✓' : ''}</span>
        </div>`;
        html += `<div style="border-top:0.5px solid rgba(255,255,255,0.06);margin:2px 0;"></div>`;
        images.forEach((img, idx) => {
          const selected = isRefImageSelected(eid, idx);
          html += `<div class="ai-ref-picker-item ${selected ? 'selected' : ''}" data-eid="${eid}" data-idx="${idx}">
            <img src="${img.url}" alt="${img.label}">
            <span class="ai-ref-picker-label">${img.label}</span>
            <span class="ai-ref-picker-check">${selected ? '✓' : ''}</span>
          </div>`;
        });
        picker.innerHTML = html;

        // Position below the card
        document.body.appendChild(picker);
        const rect = (thumb as HTMLElement).getBoundingClientRect();
        const spaceBelow = window.innerHeight - rect.bottom;
        if (spaceBelow > 200) {
          picker.style.top = `${rect.bottom + 4}px`;
        } else {
          picker.style.bottom = `${window.innerHeight - rect.top + 4}px`;
        }
        picker.style.left = `${Math.max(4, Math.min(rect.left, window.innerWidth - 180))}px`;

        // Wire "All" toggle
        const allBtn = picker.querySelector('.ai-ref-picker-all');
        allBtn?.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const nowAll = allBtn.classList.contains('selected');
          const newState = !nowAll;
          // Set all images
          images.forEach((_, idx) => { aiRefImageSelection[`${eid}-${idx}`] = newState; });
          // Update all items
          picker.querySelectorAll('.ai-ref-picker-item:not(.ai-ref-picker-all)').forEach(item => {
            item.classList.toggle('selected', newState);
            (item.querySelector('.ai-ref-picker-check') as HTMLElement).textContent = newState ? '✓' : '';
          });
          allBtn.classList.toggle('selected', newState);
          (allBtn.querySelector('.ai-ref-picker-check') as HTMLElement).textContent = newState ? '✓' : '';
        });

        // Wire individual toggles
        picker.querySelectorAll('.ai-ref-picker-item:not(.ai-ref-picker-all)').forEach(item => {
          item.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const id = parseInt((item as HTMLElement).dataset.eid!);
            const idx = parseInt((item as HTMLElement).dataset.idx!);
            const key = `${id}-${idx}`;
            const wasSelected = aiRefImageSelection[key] !== false;
            aiRefImageSelection[key] = !wasSelected;
            item.classList.toggle('selected', !wasSelected);
            (item.querySelector('.ai-ref-picker-check') as HTMLElement).textContent = !wasSelected ? '✓' : '';
            // Update "All" state
            const allNow = images.every((_, i) => isRefImageSelected(eid, i));
            allBtn?.classList.toggle('selected', allNow);
            if (allBtn) (allBtn.querySelector('.ai-ref-picker-check') as HTMLElement).textContent = allNow ? '✓' : '';
          });
        });

        // Close on outside click
        const close = (ev: MouseEvent) => {
          if (!picker.contains(ev.target as Node)) {
            picker.remove();
            document.removeEventListener('mousedown', close);
            updateAiRefThumbs(); // refresh card counts
          }
        };
        setTimeout(() => document.addEventListener('mousedown', close), 0);
      });
    });
  } else {
    container.style.display = 'none';
    container.innerHTML = '';
  }
}

// ── CaseCopy: capture current frame state as reference ──
let caseCopyDataUrl: string | null = null;
let prevCaseDataUrl: string | null = null;
let pastedRefUrls: string[] = []; // pasted clipboard images as data URLs

/** Capture a frame's visible layers to a data URL */
function captureFrame(frame: Frame): string | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const v of frame.vertices) {
    if (v.x < minX) minX = v.x;
    if (v.y < minY) minY = v.y;
    if (v.x > maxX) maxX = v.x;
    if (v.y > maxY) maxY = v.y;
  }
  const fW = maxX - minX;
  const fH = maxY - minY;
  if (fW <= 0 || fH <= 0) return null;

  // Check if frame has any visible image layers
  const hasImages = frame.layers.some(l => l.visible && l.imageData);
  if (!hasImages) return null;

  const maxDim = 1024;
  const sc = Math.min(maxDim / fW, maxDim / fH);
  const offscreen = document.createElement('canvas');
  offscreen.width = Math.round(fW * sc);
  offscreen.height = Math.round(fH * sc);
  const ctx = offscreen.getContext('2d')!;
  ctx.setTransform(sc, 0, 0, sc, -minX * sc, -minY * sc);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(minX, minY, fW, fH);

  for (const layer of frame.layers) {
    if (!layer.visible || !layer.imageData) continue;
    const cacheKey = `__img_${layer.id}`;
    const img = (layer as any)[cacheKey] as HTMLImageElement;
    if (!img?.complete || img.naturalWidth === 0) continue;
    ctx.globalAlpha = layer.opacity;
    const imgR = img.naturalWidth / img.naturalHeight;
    const fR = fW / fH;
    let dW: number, dH: number, dX: number, dY: number;
    if (imgR > fR) { dH = fH; dW = fH * imgR; dX = minX + (fW - dW) / 2; dY = minY; }
    else { dW = fW; dH = fW / imgR; dX = minX; dY = minY + (fH - dH) / 2; }
    ctx.drawImage(img, dX, dY, dW, dH);
    ctx.globalAlpha = 1;
  }

  return offscreen.toDataURL('image/png');
}

document.getElementById('aiCaseCopyBtn')?.addEventListener('click', () => {
  if (!caseModeFrameId) return;
  const frame = getCaseModeFrame();
  if (!frame) return;

  caseCopyDataUrl = captureFrame(frame);
  if (!caseCopyDataUrl) {
    // Nothing to capture — empty frame
    showAiStatus('No visible layers to capture', 2000);
    return;
  }

  const btn = document.getElementById('aiCaseCopyBtn')!;
  btn.classList.add('captured');
  setTimeout(() => btn.classList.remove('captured'), 1500);
  updateAiRefThumbs();
});

// Paste image from clipboard as ref
document.getElementById('aiPasteRefBtn')?.addEventListener('click', async () => {
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const imageType = item.types.find(t => t.startsWith('image/'));
      if (imageType) {
        const blob = await item.getType(imageType);
        const reader = new FileReader();
        reader.onload = () => {
          pastedRefUrls.push(reader.result as string);
          updateAiRefThumbs();
          const btn = document.getElementById('aiPasteRefBtn')!;
          btn.classList.add('captured');
          setTimeout(() => btn.classList.remove('captured'), 1500);
        };
        reader.readAsDataURL(blob);
        return;
      }
    }
    showAiStatus('No image in clipboard', 2000);
  } catch {
    showAiStatus('Clipboard access denied', 2000);
  }
});

// ── Style tag system (@st mention) ──
const activeStyleTags: Set<string> = new Set(); // tag names

function renderStyleTags() {
  const container = document.getElementById('aiStyleTags')!;
  if (!container) return;
  if (activeStyleTags.size === 0) { container.innerHTML = ''; return; }

  container.innerHTML = [...activeStyleTags].map(name => {
    const preset = STYLE_PRESETS.find(p => p.name === name);
    if (!preset) return '';
    return `<span class="ai-style-tag" style="background:${preset.color}15;color:${preset.color};border-color:${preset.color}40">
      ${preset.name}
      <span class="tag-remove" data-tag="${name}">×</span>
    </span>`;
  }).join('');

  container.querySelectorAll('.tag-remove').forEach(btn => {
    btn.addEventListener('click', () => {
      activeStyleTags.delete((btn as HTMLElement).dataset.tag!);
      renderStyleTags();
    });
  });
}

function getStylePromptSuffix(): string {
  return [...activeStyleTags]
    .map(name => STYLE_PRESETS.find(p => p.name === name)?.prompt || '')
    .filter(Boolean)
    .join('. ');
}

// Autocomplete on @st in the textarea
function setupStyleAutocomplete() {
  const textarea = document.getElementById('aiPromptText') as HTMLTextAreaElement;
  if (!textarea) return;

  let acEl: HTMLElement | null = null;

  textarea.addEventListener('input', () => {
    const val = textarea.value;
    const cursor = textarea.selectionStart;
    const before = val.substring(0, cursor);

    // Check if user just typed @st
    const match = before.match(/@st(\w*)$/);
    if (!match) { closeAC(); return; }

    const query = match[1].toLowerCase();
    showAC(query, cursor);
  });

  textarea.addEventListener('blur', () => {
    setTimeout(closeAC, 200);
  });

  function showAC(query: string, cursor: number) {
    closeAC();
    const filtered = STYLE_PRESETS.filter(p =>
      !activeStyleTags.has(p.name) &&
      (p.name.toLowerCase().includes(query) || p.category.includes(query))
    );
    if (filtered.length === 0) return;

    acEl = document.createElement('div');
    acEl.className = 'ai-style-autocomplete';

    // Group by category
    const grouped: Record<string, StylePreset[]> = {};
    for (const p of filtered) {
      if (!grouped[p.category]) grouped[p.category] = [];
      grouped[p.category].push(p);
    }

    let html = '';
    for (const cat of STYLE_CATEGORIES) {
      const items = grouped[cat.key];
      if (!items) continue;
      html += `<div class="ai-style-ac-category" style="color:${cat.color}">${cat.label}</div>`;
      for (const p of items) {
        html += `<div class="ai-style-ac-item" data-name="${p.name}">
          <span class="ac-dot" style="background:${p.color}"></span>
          ${p.name}
        </div>`;
      }
    }
    acEl.innerHTML = html;

    document.body.appendChild(acEl);

    // Position near cursor
    const rect = textarea.getBoundingClientRect();
    acEl.style.left = `${rect.left}px`;
    acEl.style.bottom = `${window.innerHeight - rect.top + 4}px`;

    acEl.querySelectorAll('.ai-style-ac-item').forEach(item => {
      item.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const name = (item as HTMLElement).dataset.name!;
        activeStyleTags.add(name);
        renderStyleTags();

        // Remove @st... text from textarea
        const val = textarea.value;
        const before = val.substring(0, cursor);
        const after = val.substring(cursor);
        const cleaned = before.replace(/@st\w*$/, '');
        textarea.value = cleaned + after;
        textarea.selectionStart = textarea.selectionEnd = cleaned.length;
        textarea.focus();

        closeAC();
      });
    });
  }

  function closeAC() {
    if (acEl) { acEl.remove(); acEl = null; }
  }
}

// Init autocomplete when AI tab opens
setTimeout(setupStyleAutocomplete, 500);

// ── Prompt enhancer ──
function getEnhancePrompts(): Record<string, { system: string; temperature: number; maxTokens: number }> {
  const fmt = getFormatFamily();
  const anchor = getStyleAnchor();
  const color = getColorProfile();
  const neg = [FORMAT_NEGATIVE_TERMS[fmt], ...color.negativeTerms.map(t => `Do NOT use: ${t}.`)].join(' ');

  const fmtDeepRules: Record<string, string> = {
    manga: `Rewrite this prompt as a manga panel description using these categories:
- LINEWORK: ink weight, line quality (clean/rough/sketchy), outline thickness
- COMPOSITION: panel framing, character placement, foreground/background depth, manga techniques (bleed, breaking frame)
- SHADING: screentone density, crosshatch direction, solid black fill areas, highlights left as white paper
- EXPRESSION: face detail level, eye rendering, emotional intensity, manga visual shorthand
- ATMOSPHERE: ink wash, negative space, environmental tone, weather/particle effects in ink
- MOVEMENT: speed lines, motion arcs, impact effects, hair/cloth dynamics
- FOCUS: what the reader's eye hits first, depth separation through line weight`,

    manhwa: `Rewrite this prompt as a manhwa panel description using these categories:
- LINEWORK: clean digital line quality, consistent weight, smooth precise curves
- COMPOSITION: panel framing, character placement, layered depth, cinematic color depth
- COLORING: cel shading tones, color palette, ambient color grading, light bloom
- EXPRESSION: detailed iris rendering, emotional intensity, clean reads
- ATMOSPHERE: color-driven mood, atmospheric grading, environmental depth through color
- MOVEMENT: motion effects, dynamic poses, energy trails, cloth flow
- FOCUS: focal point, depth separation through color saturation and detail level`,

    webtoon: `Rewrite this prompt as a webtoon panel description using these categories:
- LINEWORK: clean simple lines, character clarity, minimal background detail
- COMPOSITION: character-centric framing, simple backgrounds, clear focal point
- COLORING: vibrant flat colors, soft shadows, readable at small sizes
- EXPRESSION: highly expressive faces, clear emotional reads, slightly exaggerated
- ATMOSPHERE: vibrant colors, soft lighting, clean inviting tone
- MOVEMENT: simple motion indicators, expressive poses
- FOCUS: character face and expression as primary focus`,

    comic: `Rewrite this prompt as a comic book panel description using these categories:
- LINEWORK: bold confident inks, heavy outlines, dynamic line energy
- COMPOSITION: dynamic angles, forced perspective, action-oriented framing
- COLORING: rich saturated palette, dramatic lighting, painted shadows, rim lighting
- EXPRESSION: strong emotional intensity, heroic proportions
- ATMOSPHERE: environmental storytelling, dramatic contrast, mood through color
- MOVEMENT: action lines, impact effects, dynamic poses, debris
- FOCUS: dramatic focal point, depth through rendering detail`,
  };

  return {
    light: {
      system: `You are a proofreader for ${fmt} image generation prompts. Fix only grammar, spelling, and basic clarity. Do NOT change the meaning, add details, or restructure. Keep the same length. Ensure the prompt maintains ${fmt} art style language. Output ONLY the corrected prompt, nothing else.`,
      temperature: 0.2,
      maxTokens: 256,
    },
    standard: {
      system: `You are an expert ${fmt} panel prompt writer. Take the user's rough prompt and improve it following these rules:
1. Fix grammar and spelling
2. Add ${fmt}-specific visual keywords: ink weight, shading technique, panel composition
3. Structure: art style first, then subject, then composition, then mood
4. Use ${fmt}-native descriptive terms (NOT photographic terms)
5. Keep the original intent intact
6. Remove contradictions and redundancy
7. Keep under 100 words
8. Ensure the prompt uses ${fmt} art style vocabulary throughout

${neg}

Output ONLY the improved prompt, nothing else.`,
      temperature: 0.4,
      maxTokens: 256,
    },
    deep: {
      system: `You are a master ${fmt} panel prompt engineer. Transform the user's rough idea into a detailed, medium-native prompt. Use ${fmt} art style vocabulary throughout. Do NOT repeat these instructions in the output.

${fmtDeepRules[fmt]}

Be specific using ${fmt} art direction terminology. Every word should serve a visual purpose. Output 80-120 words.

${neg}

Output ONLY the enhanced prompt, nothing else.`,
      temperature: 0.5,
      maxTokens: 384,
    },
  };
}

// Toggle enhance menu — event delegation for reliability
document.addEventListener('click', (e) => {
  const enhBtn = (e.target as HTMLElement).closest('#aiEnhancePrompt');
  if (!enhBtn) return;
  e.stopPropagation();

  const menu = document.getElementById('aiEnhanceMenu');
  if (!menu) return;

  if (menu.style.display !== 'none') {
    menu.style.display = 'none';
    return;
  }

  // Move menu to body to escape all overflow contexts
  document.body.appendChild(menu);
  menu.style.display = '';

  const rect = enhBtn.getBoundingClientRect();
  const menuH = menu.offsetHeight;
  menu.style.top = `${rect.top - menuH - 6}px`;
  menu.style.bottom = 'auto';
  menu.style.left = `${Math.max(8, rect.left)}px`;

  const close = (ev: MouseEvent) => {
    if (!menu.contains(ev.target as Node) && !(ev.target as HTMLElement).closest('#aiEnhancePrompt')) {
      menu.style.display = 'none';
      document.removeEventListener('mousedown', close);
    }
  };
  setTimeout(() => document.addEventListener('mousedown', close), 0);
});

// Wire enhance levels
document.querySelectorAll('.ai-enhance-item').forEach(item => {
  item.addEventListener('click', async () => {
    const level = (item as HTMLElement).dataset.level!;
    const config = getEnhancePrompts()[level];
    if (!config) return;

    const textarea = document.getElementById('aiPromptText') as HTMLTextAreaElement;
    if (!textarea?.value.trim()) { showAiStatus('Write a prompt first', 2000); return; }

    document.getElementById('aiEnhanceMenu')!.style.display = 'none';

    const btn = document.getElementById('aiEnhancePrompt')!;
    const origHTML = btn.innerHTML;
    btn.classList.add('spinning');
    btn.setAttribute('disabled', '');
    textarea.placeholder = `Enhancing (${level})...`;

    try {
      // Prepend style anchor in user message so Gemma doesn't echo from system prompt
      const anchor = getStyleAnchor();
      const enhanceMsg = `Style tags to use at the start: ${anchor}\n\nPrompt to enhance:\n${textarea.value}`;
      const response = await aiChat(enhanceMsg, config.system, config.maxTokens, config.temperature);
      textarea.value = response.content.trim();
    } catch (e: any) {
      showAiStatus(`Enhance failed: ${e.message}`, 4000);
    } finally {
      btn.innerHTML = origHTML;
      btn.classList.remove('spinning');
      btn.removeAttribute('disabled');
      textarea.placeholder = 'Type @st to add style tags, or generate a prompt...';
    }
  });
});

// Update ref thumbs when refs checkbox changes
document.getElementById('falUseRefs')?.addEventListener('change', () => updateAiRefThumbs());
document.getElementById('falUsePrevCase')?.addEventListener('change', () => updateAiRefThumbs());

// ── Cost estimation (uses cached API pricing) ──
function getEstimatedCost(model: string): string {
  const cached = falPricingCache[model];
  if (!cached) return '—';
  const price = cached.unit_price;
  const unit = cached.unit === 'images' ? '/img' : cached.unit === 'processed megapixels' ? '/MP' : `/${cached.unit}`;
  return `$${price}${unit}`;
}

function getEstimatedCostNum(model: string): number {
  const cached = falPricingCache[model];
  return cached?.unit_price || 0;
}

// ── Confirmation modal ──
function collectGenerateParams() {
  const promptEl = document.getElementById('aiPromptText') as HTMLTextAreaElement;
  const ratioSelect = document.getElementById('falAspectRatio') as HTMLSelectElement;
  const resSelect = document.getElementById('falResolution') as HTMLSelectElement;
  const modelSelect = document.getElementById('falModelSelect') as HTMLSelectElement;
  const useRefs = (document.getElementById('falUseRefs') as HTMLInputElement)?.checked;

  const refDataUrls: string[] = [];
  const refCdnUrls: string[] = [];
  const refThumbs: { name: string; url: string }[] = [];

  // Include previous case for continuity
  const prevEnabled = (document.getElementById('falUsePrevCase') as HTMLInputElement)?.checked;
  if (prevEnabled && prevCaseDataUrl) {
    refDataUrls.push(prevCaseDataUrl);
    refThumbs.push({ name: 'Previous Case', url: prevCaseDataUrl });
  }

  // Include pasted images
  for (const url of pastedRefUrls) {
    refDataUrls.push(url);
    refThumbs.push({ name: 'Pasted', url });
  }

  // Include frame snap if captured
  if (caseCopyDataUrl) {
    refDataUrls.push(caseCopyDataUrl);
    refThumbs.push({ name: 'Frame Snap', url: caseCopyDataUrl });
  }

  if (useRefs) {
    const refCards = document.querySelectorAll('#caseRefsList .bible-card');
    for (const card of refCards) {
      const id = parseInt((card as HTMLElement).dataset.id!);
      const entity = allBibleEntities().find(e => e.id === id);
      if (!entity) continue;
      const images = getEntityImages(entity);
      images.forEach((img, idx) => {
        if (!isRefImageSelected(id, idx)) return; // skip unselected
        if (img.url.startsWith('data:')) refDataUrls.push(img.url);
        else if (img.url.startsWith('http')) refCdnUrls.push(img.url);
        refThumbs.push({ name: `${entity.name} — ${img.label}`, url: img.url });
      });
    }
  }

  return {
    prompt: [getStylePromptSuffix(), promptEl?.value.trim()].filter(Boolean).join('. ') || '',
    model: modelSelect.value,
    modelName: modelSelect.options[modelSelect.selectedIndex]?.text || '',
    aspectRatio: getOrientedRatio(),
    resolution: resSelect.value,
    refDataUrls,
    refCdnUrls,
    refThumbs,
    cost: getEstimatedCost(modelSelect.value),
  };
}

function showConfirmModal() {
  const params = collectGenerateParams();
  if (!params.prompt) { showAiStatus('Generate a prompt first.', 3000); return; }
  if (!getFalKey()) { showAiStatus('Set your fal.ai API key first.', 3000); return; }

  // Fill modal
  document.getElementById('aiConfirmModel')!.textContent = params.modelName;
  document.getElementById('aiConfirmSettings')!.textContent = `${params.aspectRatio} · ${params.resolution}`;
  document.getElementById('aiConfirmCost')!.textContent = `~${params.cost}`;
  document.getElementById('aiConfirmPrompt')!.textContent = params.prompt;

  const refsSection = document.getElementById('aiConfirmRefsSection')!;
  const refsContainer = document.getElementById('aiConfirmRefs')!;
  if (params.refThumbs.length > 0) {
    refsSection.style.display = '';
    refsContainer.innerHTML = params.refThumbs.map(r =>
      `<div class="ai-confirm-ref"><img src="${r.url}" alt="${r.name}" title="${r.name}"></div>`
    ).join('');
  } else {
    refsSection.style.display = 'none';
  }

  // Show modal
  document.getElementById('aiConfirmBackdrop')!.style.display = '';
  document.getElementById('aiConfirmPopup')!.style.display = '';
}

function hideConfirmModal() {
  document.getElementById('aiConfirmBackdrop')!.style.display = 'none';
  document.getElementById('aiConfirmPopup')!.style.display = 'none';
}

document.getElementById('aiConfirmClose')?.addEventListener('click', hideConfirmModal);
document.getElementById('aiConfirmCancel')?.addEventListener('click', hideConfirmModal);
document.getElementById('aiConfirmBackdrop')?.addEventListener('click', hideConfirmModal);

// Generate button now shows confirmation first
document.getElementById('falGenerateBtn')?.addEventListener('click', () => {
  showConfirmModal();
});

// Actual generation happens when user confirms
document.getElementById('aiConfirmGo')?.addEventListener('click', async () => {
  hideConfirmModal();
  await doGenerate();
});

async function doGenerate() {
  const resultEl = document.getElementById('falResult')!;
  const btn = document.getElementById('falGenerateBtn')!;
  const resSelect = document.getElementById('falResolution') as HTMLSelectElement;
  const params = collectGenerateParams();

  btn.textContent = 'Working...';
  btn.setAttribute('disabled', '');
  setFalDot('working');
  showAiStatus(`${params.modelName} — generating...`);
  startLogStream();
  resultEl.innerHTML = '';

  try {
    const result = await falGenerate(
      params.prompt,
      params.model,
      {
        referenceImages: params.refDataUrls.length > 0 ? params.refDataUrls : undefined,
        referenceUrls: params.refCdnUrls.length > 0 ? params.refCdnUrls : undefined,
        aspectRatio: params.aspectRatio as any,
        resolution: params.resolution as any,
      },
    );

    console.log('[FAL] Result keys:', Object.keys(result));

    if (result.images?.length > 0) {
      const img = result.images[0];
      // Server already downloaded the image as data_url
      const dataUrl = img.data_url || '';

      if (!dataUrl) {
        showAiStatus('Image generated but download failed on server.', 5000);
        setFalDot('error');
        btn.textContent = 'Generate Image';
        btn.removeAttribute('disabled');
        return;
      }

      try {
        lastGeneratedImageUrl = dataUrl;
        falSessionCount++;
        falSessionCost += getEstimatedCostNum(params.model);
        updateSessionStats();
        setFalDot('connected');
        const totalRefs = params.refDataUrls.length + params.refCdnUrls.length;
        showAiStatus(`Done!${totalRefs > 0 ? ` (${totalRefs} refs)` : ''}`, 4000);

        resultEl.innerHTML = `
          <img src="${dataUrl}" alt="Generated">
          <button class="ai-overlay-add-btn" id="aiAddToLayerBtn" title="Add to layers">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
          </button>`;

        setupResultImageViewer(resultEl);

        resultEl.querySelector('#aiAddToLayerBtn')?.addEventListener('click', (e) => {
          e.stopPropagation();
          if (!lastGeneratedImageUrl || !caseModeFrameId) return;
          const frame = getCaseModeFrame();
          if (!frame) return;

          const page = currentPage();
          const rtl = page.format.readingOrder === 'rtl';
          const ro = computeReadingOrder(page.frames, rtl);
          const fi = page.frames.indexOf(frame);
          console.log(`[ADD-LAYER] caseModeFrameId=${caseModeFrameId}, frameIdx=${fi}, readingOrder=${ro[fi]}, totalFrames=${page.frames.length}`);

          frame.layers.push({ id: Date.now(), name: 'AI Generation', type: 'generated', imageData: lastGeneratedImageUrl, opacity: 1, visible: true });
          renderLayerList(frame);
          redraw();

          const addBtn = resultEl.querySelector('#aiAddToLayerBtn') as HTMLElement;
          const origHTML = addBtn.innerHTML;
          addBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#22cc66" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>';
          setTimeout(() => { addBtn.innerHTML = origHTML; }, 1500);
        });
      } catch (dlErr) {
        showAiStatus('Generated but failed to download image.', 5000);
        console.error('Image download failed:', dlErr);
      }

      refreshFalCredits();
    } else {
      showAiStatus('No image returned.', 4000);
    }
  } catch (e: any) {
    console.error('Fal generation error:', e);
    setFalDot('error');
    showAiStatus(`Error: ${e.message}`, 6000);
  } finally {
    btn.textContent = 'Generate Image';
    btn.removeAttribute('disabled');
    stopLogStream();
  }
}

const BLEND_MODES: { value: string; label: string }[] = [
  { value: 'normal', label: 'Normal' },
  { value: 'multiply', label: 'Multiply' },
  { value: 'screen', label: 'Screen' },
  { value: 'overlay', label: 'Overlay' },
  { value: 'soft-light', label: 'Soft Light' },
  { value: 'hard-light', label: 'Hard Light' },
  { value: 'difference', label: 'Difference' },
];

function renderLayerList(frame: Frame) {
  layerList.innerHTML = '';

  if (frame.layers.length === 0) {
    layerList.innerHTML = '<div class="layer-empty">No layers yet</div>';
    return;
  }

  // Render in reverse order (top layer first)
  for (let i = frame.layers.length - 1; i >= 0; i--) {
    const layer = frame.layers[i];
    const locked = layer.locked || false;
    const blend = layer.blendMode || 'normal';
    const div = document.createElement('div');
    div.className = `layer-item${!layer.visible ? ' hidden-layer' : ''}${locked ? ' locked-layer' : ''}`;
    div.dataset.idx = `${i}`;
    div.dataset.layerId = `${layer.id}`;

    let thumbHtml = '<div class="layer-thumb empty"></div>';
    if (layer.type === 'balloon') {
      thumbHtml = `<div class="layer-thumb balloon-thumb"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg></div>`;
    } else if (layer.imageData) {
      thumbHtml = `<div class="layer-thumb"><img src="${layer.imageData}" alt="${layer.name}"></div>`;
    }

    const balloonStyles = ['speech', 'thought', 'shout', 'whisper', 'narration', 'sfx'];
    const isBalloon = layer.type === 'balloon';

    const textLines = isBalloon ? Math.max(2, Math.ceil((layer.balloonText || '').length / 30)) : 0;

    div.innerHTML = `
      ${thumbHtml}
      <div class="layer-info">
        ${isBalloon ? `
          <span class="layer-name" data-idx="${i}" title="Double-click to rename">${layer.name}</span>
          <div class="layer-controls">
            <select class="ai-compact-select layer-balloon-style" data-idx="${i}" title="Balloon style">
              ${balloonStyles.map(s => `<option value="${s}"${s === (layer.balloonStyle || 'speech') ? ' selected' : ''}>${s.charAt(0).toUpperCase() + s.slice(1)}</option>`).join('')}
            </select>
          </div>
          <div class="layer-controls" style="margin-top:2px;">
            <label class="layer-knob-label">Size</label>
            <input type="number" class="layer-num-input layer-font-size" data-idx="${i}" value="${layer.balloonFontSize || 28}" min="10" max="80" step="2" title="Font size">
            <label class="layer-knob-label">Tail</label>
            <input type="range" class="layer-slider layer-tail-width" data-idx="${i}" value="${layer.balloonTailWidth || 10}" min="2" max="40" step="1" title="Tail base width">
          </div>
          <textarea class="layer-balloon-text" data-idx="${i}" placeholder="Type dialogue..." rows="${textLines}">${layer.balloonText || ''}</textarea>
        ` : `
          <span class="layer-name" data-idx="${i}" title="Double-click to rename">${layer.name}</span>
          <div class="layer-controls">
            <input type="range" class="layer-opacity" min="0" max="100" value="${Math.round(layer.opacity * 100)}" data-idx="${i}" title="Opacity ${Math.round(layer.opacity * 100)}%">
            <select class="ai-compact-select layer-blend" data-idx="${i}" title="Blend mode">
              ${BLEND_MODES.map(m => `<option value="${m.value}"${m.value === blend ? ' selected' : ''}>${m.label}</option>`).join('')}
            </select>
          </div>
        `}
      </div>
      <div class="layer-actions">
        <button class="layer-btn layer-visibility ${layer.visible ? 'visible' : ''}" data-idx="${i}" title="${layer.visible ? 'Hide (Alt+click to solo)' : 'Show'}">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            ${layer.visible
              ? '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>'
              : '<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/>'
            }
          </svg>
        </button>
        <button class="layer-btn layer-lock ${locked ? 'active' : ''}" data-idx="${i}" title="${locked ? 'Unlock' : 'Lock'}">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            ${locked
              ? '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>'
              : '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/>'
            }
          </svg>
        </button>
        <button class="layer-btn layer-duplicate" data-idx="${i}" title="Duplicate">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
        </button>
        <button class="layer-btn layer-delete" data-idx="${i}" title="Delete">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
        </button>
      </div>
      <div class="layer-drag-handle" title="Drag to reorder">⠿</div>
    `;
    layerList.appendChild(div);
  }

  // ── Wire events ──

  // Visibility (click = toggle, alt+click = solo)
  layerList.querySelectorAll('.layer-visibility').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const idx = parseInt((btn as HTMLElement).dataset.idx!);
      if ((e as MouseEvent).altKey) {
        // Solo: show only this layer
        const allVisible = frame.layers.every((l, i) => i === idx ? l.visible : !l.visible);
        frame.layers.forEach((l, i) => { l.visible = allVisible ? true : (i === idx); });
      } else {
        frame.layers[idx].visible = !frame.layers[idx].visible;
      }
      renderLayerList(frame);
      redraw();
    });
  });

  // Opacity
  layerList.querySelectorAll('.layer-opacity').forEach(slider => {
    slider.addEventListener('input', () => {
      const idx = parseInt((slider as HTMLInputElement).dataset.idx!);
      frame.layers[idx].opacity = parseInt((slider as HTMLInputElement).value) / 100;
      redraw();
    });
  });

  // Blend mode
  layerList.querySelectorAll('.layer-blend').forEach(sel => {
    sel.addEventListener('change', () => {
      const idx = parseInt((sel as HTMLSelectElement).dataset.idx!);
      frame.layers[idx].blendMode = (sel as HTMLSelectElement).value as any;
      redraw();
    });
  });

  // Balloon style
  layerList.querySelectorAll('.layer-balloon-style').forEach(sel => {
    sel.addEventListener('change', () => {
      const idx = parseInt((sel as HTMLSelectElement).dataset.idx!);
      frame.layers[idx].balloonStyle = (sel as HTMLSelectElement).value as any;
      redraw();
    });
  });

  // Balloon text
  layerList.querySelectorAll('.layer-balloon-text').forEach(textarea => {
    textarea.addEventListener('input', () => {
      const idx = parseInt((textarea as HTMLTextAreaElement).dataset.idx!);
      frame.layers[idx].balloonText = (textarea as HTMLTextAreaElement).value;
      redraw();
    });
  });

  // Balloon font size
  layerList.querySelectorAll('.layer-font-size').forEach(input => {
    input.addEventListener('input', () => {
      const idx = parseInt((input as HTMLInputElement).dataset.idx!);
      frame.layers[idx].balloonFontSize = parseInt((input as HTMLInputElement).value) || 28;
      redraw();
    });
  });

  // Balloon tail width
  layerList.querySelectorAll('.layer-tail-width').forEach(slider => {
    slider.addEventListener('input', () => {
      const idx = parseInt((slider as HTMLInputElement).dataset.idx!);
      frame.layers[idx].balloonTailWidth = parseInt((slider as HTMLInputElement).value) || 10;
      redraw();
    });
  });

  // Lock
  layerList.querySelectorAll('.layer-lock').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt((btn as HTMLElement).dataset.idx!);
      frame.layers[idx].locked = !frame.layers[idx].locked;
      renderLayerList(frame);
    });
  });

  // Duplicate
  layerList.querySelectorAll('.layer-duplicate').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt((btn as HTMLElement).dataset.idx!);
      const src = frame.layers[idx];
      const dup = { ...src, id: Date.now(), name: `${src.name} copy`, locked: false };
      frame.layers.splice(idx + 1, 0, dup);
      renderLayerList(frame);
      redraw();
    });
  });

  // Delete
  layerList.querySelectorAll('.layer-delete').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt((btn as HTMLElement).dataset.idx!);
      const layer = frame.layers[idx];
      if (layer.locked) return;

      // Trash the asset file if it has one
      const api = (window as any).electronAPI;
      if (projectDir && api?.projectTrashFile && layer.imageData) {
        // Find the file path from the save data
        const pageId = `ch${currentChapterIdx + 1}-pg${currentPageIdx + 1}`;
        const safeName = layer.name.replace(/[^a-zA-Z0-9]/g, '_');
        const page = currentPage();
        const rtl = page.format.readingOrder === 'rtl';
        const ro = computeReadingOrder(page.frames, rtl);
        const fi = page.frames.indexOf(frame);
        const seqNum = fi >= 0 ? ro[fi] : 0;
        // Try both new (s#) and legacy (frame-#) paths
        const possibleFiles = [
          `storyboard/assets/${pageId}/pg${currentPageIdx + 1}-s${seqNum}/${safeName}.png`,
          `storyboard/assets/${pageId}/frame-${frame.id}/${safeName}.png`,
        ];
        for (const f of possibleFiles) {
          api.projectTrashFile(projectDir, f);
        }
      }

      // Store for undo
      deletedLayerStack.push({ frameId: frame.id, idx, layer: { ...layer } });

      frame.layers.splice(idx, 1);
      if (selectedLayerIdx !== null && selectedLayerIdx >= frame.layers.length) {
        selectedLayerIdx = frame.layers.length > 0 ? frame.layers.length - 1 : null;
      }
      renderLayerList(frame);
      redraw();
    });
  });

  // Rename (double-click)
  layerList.querySelectorAll('.layer-name').forEach(nameEl => {
    nameEl.addEventListener('dblclick', () => {
      const idx = parseInt((nameEl as HTMLElement).dataset.idx!);
      if (frame.layers[idx].locked) return;
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'layer-rename-input';
      input.value = frame.layers[idx].name;
      nameEl.replaceWith(input);
      input.focus();
      input.select();
      const finish = () => {
        frame.layers[idx].name = input.value.trim() || frame.layers[idx].name;
        renderLayerList(frame);
      };
      input.addEventListener('blur', finish);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); if (e.key === 'Escape') { input.value = frame.layers[idx].name; input.blur(); } });
    });
  });

  // Drag reorder — mouse-based (no HTML5 drag API)
  layerList.querySelectorAll('.layer-drag-handle').forEach(handle => {
    handle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const dragItem = (handle as HTMLElement).closest('.layer-item') as HTMLElement;
      if (!dragItem) return;
      const dragId = parseInt(dragItem.dataset.layerId!);

      dragItem.classList.add('dragging');

      const onMove = (ev: MouseEvent) => {
        // Find which item we're hovering over
        layerList.querySelectorAll('.drag-over').forEach(el => el.classList.remove('drag-over'));
        const hovered = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.layer-item') as HTMLElement;
        if (hovered && hovered !== dragItem) {
          hovered.classList.add('drag-over');
        }
      };

      const onUp = (ev: MouseEvent) => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        dragItem.classList.remove('dragging');
        layerList.querySelectorAll('.drag-over').forEach(el => el.classList.remove('drag-over'));

        // Find drop target
        const dropTarget = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.layer-item') as HTMLElement;
        if (!dropTarget || dropTarget === dragItem) return;

        const targetId = parseInt(dropTarget.dataset.layerId!);
        const fromArr = frame.layers.findIndex(l => l.id === dragId);
        const toArr = frame.layers.findIndex(l => l.id === targetId);
        if (fromArr === -1 || toArr === -1 || fromArr === toArr) return;

        const [moved] = frame.layers.splice(fromArr, 1);
        frame.layers.splice(toArr, 0, moved);

        renderLayerList(frame);
        redraw();
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  });

  // Click to select layer
  layerList.querySelectorAll('.layer-item').forEach(item => {
    item.addEventListener('click', (e) => {
      // Don't select when clicking buttons/sliders
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT' || (e.target as HTMLElement).closest('.layer-btn') || (e.target as HTMLElement).closest('.layer-drag-handle')) return;
      const idx = parseInt((item as HTMLElement).dataset.idx!);
      selectedLayerIdx = idx;
      layerList.querySelectorAll('.layer-item').forEach(el => el.classList.remove('active'));
      item.classList.add('active');
    });
  });

  // Keyboard reorder: PageUp/PageDown moves selected layer
  const layerKeyHandler = (e: KeyboardEvent) => {
    if (!caseMode || selectedLayerIdx === null) return;
    const target = e.target as HTMLElement;
    if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return;

    if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault();
      const idx = selectedLayerIdx;
      const newIdx = e.key === 'PageUp' ? idx + 1 : idx - 1; // PageUp = move layer up (higher in stack = higher index)
      if (newIdx < 0 || newIdx >= frame.layers.length) return;

      // Swap
      const temp = frame.layers[idx];
      frame.layers[idx] = frame.layers[newIdx];
      frame.layers[newIdx] = temp;
      selectedLayerIdx = newIdx;

      console.log(`[Layer] Moved "${temp.name}" from ${idx} to ${newIdx}, order:`, frame.layers.map(l => l.name));
      renderLayerList(frame);
      redraw();

      // Re-select the moved layer
      setTimeout(() => {
        layerList.querySelectorAll('.layer-item').forEach(el => {
          if (parseInt((el as HTMLElement).dataset.idx!) === newIdx) el.classList.add('active');
        });
        selectedLayerIdx = newIdx;
      }, 0);
    }
  };
  window.addEventListener('keydown', layerKeyHandler);

  // Upgrade blend mode dropdowns to custom style
  upgradeDropdowns(layerList);
}

/** Add an image (data URL) as a new layer to the current case frame */
function addImageToCurrentFrame(dataUrl: string, name: string) {
  if (!caseModeFrameId) return;
  const frame = getCaseModeFrame();
  if (!frame) return;

  frame.layers.push({
    id: Date.now(),
    name,
    type: 'image',
    imageData: dataUrl,
    opacity: 1,
    visible: true,
  });
  renderLayerList(frame);
  redraw();
}

/** Read a File as data URL and add to layers */
function addFileToLayers(file: File) {
  if (!file.type.startsWith('image/')) return;
  const reader = new FileReader();
  reader.onload = () => {
    const name = file.name.replace(/\.[^.]+$/, '') || 'Imported';
    addImageToCurrentFrame(reader.result as string, name);
  };
  reader.readAsDataURL(file);
}

// ── Layer bounding box helpers ──
function getFrameInsetBBox(frame: Frame) {
  const inset = insetPolygonPerEdge(frame.vertices, frame.outerEdges, gutter / 2);
  let fMinX = Infinity, fMinY = Infinity, fMaxX = -Infinity, fMaxY = -Infinity;
  for (const v of inset) {
    if (v.x < fMinX) fMinX = v.x;
    if (v.y < fMinY) fMinY = v.y;
    if (v.x > fMaxX) fMaxX = v.x;
    if (v.y > fMaxY) fMaxY = v.y;
  }
  return { fMinX, fMinY, fW: fMaxX - fMinX, fH: fMaxY - fMinY };
}

function getLayerBBox(frame: Frame, layer: Layer) {
  const { fMinX, fMinY, fW, fH } = getFrameInsetBBox(frame);
  const lt = layerTransforms[layer.id] || { offsetX: 0, offsetY: 0, scaleX: 1, scaleY: 1 };

  if (layer.type === 'balloon') {
    if (!layer.balloonText) return null;
    // Approximate balloon bbox using a temporary canvas measurement
    const sf = lt.scaleX || 1;
    const fontSize = (layer.balloonFontSize || 28) * sf;
    ctx.font = `bold ${fontSize}px '${rs.fontFamily}', sans-serif`;
    const lines = layer.balloonText.split('\n');
    const lineHeight = fontSize * 1.3;
    let maxLineW = 0;
    for (const line of lines) { const w = ctx.measureText(line).width; if (w > maxLineW) maxLineW = w; }
    const padX = fontSize * 0.8, padY = fontSize * 0.6;
    const bw = maxLineW + padX * 2;
    const bh = lines.length * lineHeight + padY * 2;
    const cx = fMinX + fW / 2 + (lt.offsetX || 0);
    const cy = fMinY + fH / 2 + (lt.offsetY || 0);
    return { x: cx - bw / 2, y: cy - bh / 2, w: bw, h: bh };
  }

  // Image layer
  if (!layer.imageData) return null;
  const cacheKey = `__img_${layer.id}`;
  const img = (layer as any)[cacheKey] as HTMLImageElement | undefined;
  if (!img?.complete || img.naturalWidth === 0) return null;

  const imgRatio = img.naturalWidth / img.naturalHeight;
  const frameRatio = fW / fH;
  let drawW: number, drawH: number, drawX: number, drawY: number;
  if (imgRatio > frameRatio) {
    drawH = fH; drawW = fH * imgRatio;
    drawX = fMinX + (fW - drawW) / 2; drawY = fMinY;
  } else {
    drawW = fW; drawH = fW / imgRatio;
    drawX = fMinX; drawY = fMinY + (fH - drawH) / 2;
  }
  drawX += lt.offsetX; drawY += lt.offsetY;
  drawW *= lt.scaleX; drawH *= lt.scaleY;
  return { x: drawX, y: drawY, w: drawW, h: drawH };
}

// ── Layer move/scale on canvas ──
canvas.addEventListener('mousedown', (e) => {
  if (!caseMode || selectedLayerIdx === null) return;
  if (e.button !== 0) return;

  const frame = getCaseModeFrame();
  if (!frame || !frame.layers[selectedLayerIdx]) return;
  const layer = frame.layers[selectedLayerIdx];
  if (layer.locked) return;

  const bbox = getLayerBBox(frame, layer);
  if (!bbox) return;

  const screenPos = getCanvasPos(e);
  const pagePos = screenToPage(rs, screenPos.x, screenPos.y);

  // Hit test tail marker for balloon layers
  if (layer.type === 'balloon' && layer.balloonText && (layer.balloonStyle === 'speech' || layer.balloonStyle === 'thought' || !layer.balloonStyle)) {
    const lt = layerTransforms[layer.id] || { offsetX: 0, offsetY: 0, scaleX: 1, scaleY: 1 };
    const { fMinX, fMinY, fW, fH } = getFrameInsetBBox(frame);
    const sf = lt.scaleX || 1;
    const fontSize = (layer.balloonFontSize || 28) * sf;
    const cx = fMinX + fW / 2 + (lt.offsetX || 0);
    const cy = fMinY + fH / 2 + (lt.offsetY || 0);

    // Compute balloon bottom
    ctx.font = `bold ${fontSize}px '${rs.fontFamily}', sans-serif`;
    const lines = layer.balloonText.split('\n');
    const lineHeight = fontSize * 1.3;
    let maxLineW = 0;
    for (const line of lines) { const w = ctx.measureText(line).width; if (w > maxLineW) maxLineW = w; }
    const padY = fontSize * 0.6;
    const bh = lines.length * lineHeight + padY * 2;
    const by = cy - bh / 2;

    const tailTipX = cx + (layer.balloonTailTipX || 0);
    const tailTipY = by + bh + (layer.balloonTailTipY || fontSize * 1.2);
    const markerR = 8 / rs.scale;

    if (Math.hypot(pagePos.x - tailTipX, pagePos.y - tailTipY) < markerR) {
      canvas.style.cursor = 'grab';
      const startTipX = layer.balloonTailTipX || 0;
      const startTipY = layer.balloonTailTipY || fontSize * 1.2;
      const startPage = { ...pagePos };

      const onMove = (ev: MouseEvent) => {
        const sp = getCanvasPos(ev);
        const pp = screenToPage(rs, sp.x, sp.y);
        layer.balloonTailTipX = startTipX + (pp.x - startPage.x);
        layer.balloonTailTipY = startTipY + (pp.y - startPage.y);
        redraw();
      };
      const onUp = () => {
        canvas.style.cursor = '';
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      e.stopPropagation();
      return;
    }
  }

  // Hit test handles — 4 corners + 4 edge midpoints (8 total)
  // Indices: 0=TL, 1=TM, 2=TR, 3=RM, 4=BR, 5=BM, 6=BL, 7=LM
  const handleR = 8 / rs.scale;
  const handles = [
    { x: bbox.x, y: bbox.y },                                   // 0 TL (corner)
    { x: bbox.x + bbox.w / 2, y: bbox.y },                      // 1 TM (edge)
    { x: bbox.x + bbox.w, y: bbox.y },                          // 2 TR (corner)
    { x: bbox.x + bbox.w, y: bbox.y + bbox.h / 2 },             // 3 RM (edge)
    { x: bbox.x + bbox.w, y: bbox.y + bbox.h },                 // 4 BR (corner)
    { x: bbox.x + bbox.w / 2, y: bbox.y + bbox.h },             // 5 BM (edge)
    { x: bbox.x, y: bbox.y + bbox.h },                          // 6 BL (corner)
    { x: bbox.x, y: bbox.y + bbox.h / 2 },                      // 7 LM (edge)
  ];
  const isCornerIdx = (i: number) => i === 0 || i === 2 || i === 4 || i === 6;

  let hitHandle = -1;
  for (let i = 0; i < handles.length; i++) {
    if (Math.hypot(pagePos.x - handles[i].x, pagePos.y - handles[i].y) < handleR) {
      hitHandle = i;
      break;
    }
  }
  // Keep compatibility with old hitCorner variable — maps to corner index 0-3 or -1
  const cornerMap: Record<number, number> = { 0: 0, 2: 1, 4: 2, 6: 3 };
  const hitCorner = hitHandle in cornerMap ? cornerMap[hitHandle] : -1;
  const corners = [handles[0], handles[2], handles[4], handles[6]];

  // Hit test inside bbox
  const insideBBox = pagePos.x >= bbox.x && pagePos.x <= bbox.x + bbox.w &&
                     pagePos.y >= bbox.y && pagePos.y <= bbox.y + bbox.h;

  if (hitHandle === -1 && !insideBBox) return;

  const lt = layerTransforms[layer.id] || { offsetX: 0, offsetY: 0, scaleX: 1, scaleY: 1 };
  const startLt = { ...lt };
  const startPage = { ...pagePos };

  // Edge handle: axis-only scale (width OR height, anchored to opposite edge)
  if (hitHandle !== -1 && !isCornerIdx(hitHandle)) {
    const startBBox = { ...bbox };
    // Determine anchor edge position and scale axis
    // 1 TM: anchor=bottom edge, scale Y (grow up/down from bottom)
    // 3 RM: anchor=left edge, scale X
    // 5 BM: anchor=top edge, scale Y
    // 7 LM: anchor=right edge, scale X
    const isVertical = hitHandle === 1 || hitHandle === 5; // TM or BM = vertical resize
    let anchorX = startBBox.x, anchorY = startBBox.y;
    if (hitHandle === 1) anchorY = startBBox.y + startBBox.h; // TM: anchor bottom
    if (hitHandle === 3) anchorX = startBBox.x;               // RM: anchor left (default)
    if (hitHandle === 5) anchorY = startBBox.y;               // BM: anchor top (default)
    if (hitHandle === 7) anchorX = startBBox.x + startBBox.w; // LM: anchor right

    canvas.style.cursor = isVertical ? 'ns-resize' : 'ew-resize';
    const onMove = (ev: MouseEvent) => {
      const sp = getCanvasPos(ev);
      const pp = screenToPage(rs, sp.x, sp.y);

      let newW = startBBox.w;
      let newH = startBBox.h;
      let newX = startBBox.x;
      let newY = startBBox.y;

      if (isVertical) {
        // Scale Y only
        const curDist = Math.abs(pp.y - anchorY);
        const startDist = startBBox.h;
        const ratio = Math.max(0.1, Math.min(5, curDist / startDist));
        newH = startBBox.h * ratio;
        if (hitHandle === 1) newY = anchorY - newH; // grow upward from bottom
        else newY = anchorY;                        // BM: grow downward from top
      } else {
        // Scale X only
        const curDist = Math.abs(pp.x - anchorX);
        const startDist = startBBox.w;
        const ratio = Math.max(0.1, Math.min(5, curDist / startDist));
        newW = startBBox.w * ratio;
        if (hitHandle === 7) newX = anchorX - newW; // LM: grow leftward from right
        else newX = anchorX;                        // RM: grow rightward from left
      }

      const baseW = startBBox.w / startLt.scaleX;
      const baseH = startBBox.h / startLt.scaleY;
      const newScaleX = newW / baseW;
      const newScaleY = newH / baseH;
      const baseX = startBBox.x - startLt.offsetX;
      const baseY = startBBox.y - startLt.offsetY;

      let newOx = newX - baseX;
      let newOy = newY - baseY;

      const snapThr = 15 / rs.scale;
      const tempTransform = { offsetX: newOx, offsetY: newOy, scaleX: newScaleX, scaleY: newScaleY };
      layerTransforms[layer.id] = tempTransform;
      const tempBBox = getLayerBBox(frame, layer);
      if (tempBBox) {
        const snapped = snapLayerToFrame(frame, tempBBox, newOx, newOy, snapThr);
        newOx = snapped.offsetX;
        newOy = snapped.offsetY;
      }
      layerTransforms[layer.id] = { offsetX: newOx, offsetY: newOy, scaleX: newScaleX, scaleY: newScaleY };
      redraw();
    };
    const onUp = () => {
      canvas.style.cursor = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    e.stopPropagation();
    return;
  }

  if (hitCorner >= 0) {
    // Scale — opposite corner stays fixed
    const anchor = corners[(hitCorner + 2) % 4];
    const startBBox = { ...bbox };
    const startDist = Math.hypot(corners[hitCorner].x - anchor.x, corners[hitCorner].y - anchor.y);

    canvas.style.cursor = 'nwse-resize';
    const onMove = (ev: MouseEvent) => {
      const sp = getCanvasPos(ev);
      const pp = screenToPage(rs, sp.x, sp.y);
      const curDist = Math.hypot(pp.x - anchor.x, pp.y - anchor.y);
      const ratio = Math.max(0.1, Math.min(5, curDist / startDist));

      const newW = startBBox.w * ratio;
      const newH = startBBox.h * ratio;
      const newX = anchor.x + (startBBox.x - anchor.x) * ratio;
      const newY = anchor.y + (startBBox.y - anchor.y) * ratio;

      // Reverse-engineer offset from new bbox position
      // bbox.x = baseX + offsetX, where baseX is the position at scale=1
      // At startLt: startBBox.x = baseX + startLt.offsetX, startBBox.w = baseW * startLt.scaleX
      // baseW = startBBox.w / startLt.scaleX, baseX = startBBox.x - startLt.offsetX
      const baseW = startBBox.w / startLt.scaleX;
      const baseH = startBBox.h / startLt.scaleY;
      const newScaleX = newW / baseW;
      const newScaleY = newH / baseH;
      const baseX = startBBox.x - startLt.offsetX;
      const baseY = startBBox.y - startLt.offsetY;

      let newOx = newX - baseX;
      let newOy = newY - baseY;
      // Snap scaled layer edges to case edges
      const snapThr = 15 / rs.scale;
      const tempTransform = { offsetX: newOx, offsetY: newOy, scaleX: newScaleX, scaleY: newScaleY };
      layerTransforms[layer.id] = tempTransform;
      const tempBBox = getLayerBBox(frame, layer);
      if (tempBBox) {
        const snapped = snapLayerToFrame(frame, tempBBox, newOx, newOy, snapThr);
        newOx = snapped.offsetX;
        newOy = snapped.offsetY;
      }
      layerTransforms[layer.id] = {
        offsetX: newOx,
        offsetY: newOy,
        scaleX: newScaleX,
        scaleY: newScaleY,
      };
      redraw();
    };
    const onUp = () => {
      canvas.style.cursor = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    e.stopPropagation();

  } else {
    // Move
    canvas.style.cursor = 'move';
    const onMove = (ev: MouseEvent) => {
      const sp = getCanvasPos(ev);
      const pp = screenToPage(rs, sp.x, sp.y);
      const dx = pp.x - startPage.x;
      const dy = pp.y - startPage.y;
      let newOx = startLt.offsetX + dx;
      let newOy = startLt.offsetY + dy;
      // Snap layer edges to case edges
      const snapThr = 15 / rs.scale;
      const tempTransform = { ...startLt, offsetX: newOx, offsetY: newOy };
      layerTransforms[layer.id] = tempTransform;
      const tempBBox = getLayerBBox(frame, layer);
      if (tempBBox) {
        const snapped = snapLayerToFrame(frame, tempBBox, newOx, newOy, snapThr);
        newOx = snapped.offsetX;
        newOy = snapped.offsetY;
      }
      layerTransforms[layer.id] = { ...startLt, offsetX: newOx, offsetY: newOy };
      redraw();
    };
    const onUp = () => {
      canvas.style.cursor = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    e.stopPropagation();
  }
});

// Drag & drop images onto canvas or layer panel in case mode
for (const dropTarget of [canvas, caseModePanel]) {
  dropTarget.addEventListener('dragover', (e) => {
    if (!caseMode) return;
    e.preventDefault();
    (e as DragEvent).dataTransfer!.dropEffect = 'copy';
  });

  dropTarget.addEventListener('drop', (e) => {
    if (!caseMode) return;
    e.preventDefault();
    const files = (e as DragEvent).dataTransfer?.files;
    if (files) {
      for (const file of files) addFileToLayers(file);
    }
  });
}

// Paste images from clipboard in case mode
window.addEventListener('paste', (e) => {
  if (!caseMode) return;
  // Don't intercept paste in textareas/inputs
  const target = e.target as HTMLElement;
  if (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT') return;

  const items = e.clipboardData?.items;
  if (!items) return;

  for (const item of items) {
    if (item.type.startsWith('image/')) {
      e.preventDefault();
      const file = item.getAsFile();
      if (file) addFileToLayers(file);
    }
  }
});

// Double-click to enter case mode
canvas.addEventListener('dblclick', (e) => {
  if (rs.tool !== 'select') return;

  const screenPos = getCanvasPos(e);
  const pagePos = screenToPage(rs, screenPos.x, screenPos.y);
  const page = currentPage();
  const frame = frameAtPoint(page, pagePos);

  if (frame) {
    enterCaseMode(frame);
  }
});

// Back button
caseBackBtn.addEventListener('click', exitCaseMode);

// Add layer button — show dropdown menu
const addLayerBtn = document.getElementById('addLayerBtn')!;
const addLayerMenu = document.getElementById('addLayerMenu')!;

addLayerBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  const visible = addLayerMenu.style.display !== 'none';
  addLayerMenu.style.display = visible ? 'none' : 'flex';
  addLayerMenu.style.flexDirection = 'column';
});

// Close menu on outside click
document.addEventListener('click', () => { addLayerMenu.style.display = 'none'; });
addLayerMenu.addEventListener('click', (e) => e.stopPropagation());

// Extract dialogues/SFX from the scenario for a given reading order number
function getSequenceDialogues(orderNum: number): { speaker: string; text: string; style: 'speech' | 'thought' | 'shout' | 'whisper' | 'narration' | 'sfx' }[] {
  if (!scenarioData) return [];
  const sCh = scenarioData.chapters[currentChapterIdx];
  if (!sCh) return [];

  const fullText = sCh.pages.flatMap(p => p.sequences.map(s => s.text)).join('\n');
  const lines = fullText.split('\n');
  let inSeq = false;
  const results: { speaker: string; text: string; style: 'speech' | 'thought' | 'shout' | 'whisper' | 'narration' | 'sfx' }[] = [];

  for (const line of lines) {
    const seqMatch = line.match(/^@seq:(\d+)/);
    if (seqMatch) {
      if (inSeq) break;
      if (parseInt(seqMatch[1]) === orderNum) inSeq = true;
      continue;
    }
    if (line.match(/^@ch:\d+/) || line.match(/^@pg:\d+/)) continue;
    if (!inSeq) continue;

    const trimmed = line.trim();
    if (!trimmed) continue;

    // SFX line
    if (trimmed.match(/#sfx:/i)) {
      const sfxText = trimmed.replace(/#sfx:/gi, '').trim();
      if (sfxText) results.push({ speaker: 'SFX', text: sfxText, style: 'sfx' });
      continue;
    }

    // Dialogue line
    if (trimmed.startsWith('> ')) {
      const cleaned = trimmed.slice(2).replace(/#(?:char|env|prop|group):/g, '');
      const match = cleaned.match(/^([A-Z][A-Za-z0-9 _-]+?)(?:\s*\(([^)]+)\))?\s*:\s*(.*)/);
      if (match) {
        const speaker = match[1].trim();
        const mood = (match[2] || '').toLowerCase();
        const text = match[3].trim();
        let style: 'speech' | 'thought' | 'shout' | 'whisper' = 'speech';
        if (mood.includes('inner') || mood.includes('thought')) style = 'thought';
        else if (mood.includes('shout') || mood.includes('yell')) style = 'shout';
        else if (mood.includes('whisper')) style = 'whisper';
        results.push({ speaker, text, style });
      } else {
        results.push({ speaker: '', text: cleaned, style: 'speech' });
      }
    }
  }
  return results;
}

// Menu options
addLayerMenu.querySelectorAll('.layer-add-option').forEach(btn => {
  btn.addEventListener('click', () => {
    if (!caseModeFrameId) return;
    const frame = getCaseModeFrame();
    if (!frame) return;
    const layerType = (btn as HTMLElement).dataset.type!;
    addLayerMenu.style.display = 'none';

    if (layerType === 'image') {
      frame.layers.push({
        id: Date.now(),
        name: `Layer ${frame.layers.length + 1}`,
        type: 'empty',
        opacity: 1,
        visible: true,
      });
    } else if (layerType === 'balloon') {
      // Auto-populate from scenario dialogues
      const dialogues = getSequenceDialogues(currentCaseOrderNum);
      if (dialogues.length > 0) {
        for (const dlg of dialogues) {
          frame.layers.push({
            id: Date.now() + Math.random(),
            name: dlg.speaker || 'Balloon',
            type: 'balloon',
            balloonStyle: dlg.style,
            balloonText: dlg.text,
            opacity: 1,
            visible: true,
          });
        }
      } else {
        frame.layers.push({
          id: Date.now(),
          name: `Balloon ${frame.layers.filter(l => l.type === 'balloon').length + 1}`,
          type: 'balloon',
          balloonStyle: 'speech',
          balloonText: '',
          opacity: 1,
          visible: true,
        });
      }
    }
    renderLayerList(frame);
    redraw();
  });
});

// Case mode tab switching (bottom panel)
document.querySelectorAll('.case-bottom-tabs .case-tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.case-bottom-tabs .case-tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.case-bottom-content > .case-tab-content').forEach(c => c.classList.remove('active'));
    tab.classList.add('active');
    const target = (tab as HTMLElement).dataset.tab!;
    const id = `tab${target.charAt(0).toUpperCase() + target.slice(1)}`;
    document.getElementById(id)?.classList.add('active');

    // Show floating bar only on AI tab
    const bar = document.getElementById('falFloatingBar');
    if (bar) bar.style.display = target === 'ai' ? '' : 'none';
  });
});

// Collapse/expand bottom panel
document.getElementById('caseBottomCollapse')?.addEventListener('click', () => {
  const content = document.querySelector('.case-bottom-content') as HTMLElement;
  const btn = document.getElementById('caseBottomCollapse')!;
  if (content.style.display === 'none') {
    content.style.display = '';
    btn.style.transform = '';
  } else {
    content.style.display = 'none';
    btn.style.transform = 'rotate(180deg)';
  }
});

// Escape also exits case mode
const origKeydown = window.onkeydown;
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && caseMode) {
    exitCaseMode();
    e.stopPropagation();
  }
}, true); // capture phase so it fires before the cut tool Escape

// ── Workflow tab switching ──
let currentWorkflow = 'bible';

document.querySelectorAll('.workflow-tab').forEach(tab => {
  tab.addEventListener('click', () => {
    const workflow = (tab as HTMLElement).dataset.workflow!;
    if (workflow === currentWorkflow) return;

    // Deactivate all
    document.querySelectorAll('.workflow-tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.workflow-content').forEach(c => {
      c.classList.remove('active');
      (c as HTMLElement).style.display = 'none';
    });

    // Activate selected
    tab.classList.add('active');
    const panel = document.getElementById(`workflow${workflow.charAt(0).toUpperCase() + workflow.slice(1)}`)!;
    panel.style.display = '';
    panel.classList.add('active');

    currentWorkflow = workflow;

    // Resize canvas when switching back to storyboard
    if (workflow === 'storyboard') {
      resetView();
      updateAll();
    }
  });
});

// ── Scenario system ──
import {
  ScenarioData, Chapter, ScenarioPage, Sequence,
  createScenarioData, createChapter, createScenarioPage, createSequence,
  parseMentions, renderScenarioHTML, parseStructureTags, highlightEditorSyntax, MENTION_COLORS, MentionType
} from './scenario';

let scenarioData: ScenarioData = createScenarioData();
let activeChapterIdx = 0;
let activePageIdx = 0;
let activeSeqIdx = 0;

const scenarioTree = document.getElementById('scenarioTree')!;
const scenarioEditor = document.getElementById('scenarioEditor') as HTMLTextAreaElement;
const scenarioHighlight = document.getElementById('scenarioHighlight')!;
const scenarioLineIndicator = document.getElementById('scenarioLineIndicator')!;

let activeSearchQuery = '';

function updateEditorHighlight() {
  let html = highlightEditorSyntax(scenarioEditor.value);

  // Overlay search matches if active
  if (activeSearchQuery) {
    const esc = activeSearchQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(${esc})`, 'gi');
    html = html.replace(regex, (match) => {
      return `<mark class="sh-find-match">${match}</mark>`;
    });
  }

  scenarioHighlight.innerHTML = html + '\n';
}

function updateLineIndicator() {
  const pos = scenarioEditor.selectionStart;
  const textBefore = scenarioEditor.value.substring(0, pos);
  const line = textBefore.split('\n').length;
  const col = pos - textBefore.lastIndexOf('\n');
  scenarioLineIndicator.textContent = `Ln ${line}, Col ${col}`;
}

function getLineNumber(charPos: number): number {
  return scenarioEditor.value.substring(0, charPos).split('\n').length;
}

function getActiveSequence(): Sequence | null {
  const ch = scenarioData.chapters[activeChapterIdx];
  if (!ch) return null;
  const pg = ch.pages[activePageIdx];
  if (!pg) return null;
  return pg.sequences[activeSeqIdx] || null;
}

function renderScenarioTree() {
  scenarioTree.innerHTML = '';

  scenarioData.chapters.forEach((ch, ci) => {
    const chItem = document.createElement('div');
    const isActive = ci === activeChapterIdx;
    chItem.className = `tree-item tree-chapter-label${isActive ? ' active' : ''}`;
    chItem.innerHTML = `
      <svg class="tree-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>
      <span>${ch.label}</span>
      ${scenarioData.chapters.length > 1 ? `<button class="tree-delete-btn" data-delete-ch="${ci}" title="Delete chapter">
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>` : ''}
    `;
    chItem.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('.tree-delete-btn')) return;
      activeChapterIdx = ci;
      activePageIdx = 0;
      activeSeqIdx = 0;
      loadActiveSequence();
      renderScenarioTree();
    });
    scenarioTree.appendChild(chItem);
  });

  // Wire delete buttons
  scenarioTree.querySelectorAll('.tree-delete-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const ci = parseInt((btn as HTMLElement).dataset.deleteCh || '0');
      const ch = scenarioData.chapters[ci];
      if (!confirm(`Delete "${ch.label}"? This cannot be undone.`)) return;
      scenarioData.chapters.splice(ci, 1);
      if (activeChapterIdx >= scenarioData.chapters.length) activeChapterIdx = Math.max(0, scenarioData.chapters.length - 1);
      activePageIdx = 0;
      activeSeqIdx = 0;
      dirtyScenario = true;
      showSaveButton();
      loadActiveSequence();
      renderScenarioTree();
    });
  });
}

function loadActiveSequence() {
  const seq = getActiveSequence();
  scenarioEditor.value = seq?.text || '';
  updateScenarioStats();
  updateEditorHighlight();
}

function saveActiveSequence() {
  const seq = getActiveSequence();
  if (seq) seq.text = scenarioEditor.value;
}

const scenarioPreview = document.getElementById('scenarioPreview')!;

function updateScenarioStats() {
  // Update word count in toolbar
  updateToolbarWordCount();

  // Update live preview
  const currentText = scenarioEditor.value;
  scenarioPreview.innerHTML = renderScenarioHTML(currentText);

  // Wire click-to-navigate on structure tags in preview
  scenarioPreview.querySelectorAll('.struct-tag').forEach(el => {
    el.addEventListener('click', () => {
      const line = parseInt((el as HTMLElement).dataset.line || '0');
      scrollEditorToLine(line);
    });
  });

  // Wire entity hover cards on mention pills
  const hoverCard = document.getElementById('entityHoverCard')!;
  const hoverImage = document.getElementById('entityHoverImage')!;
  const hoverName = document.getElementById('entityHoverName')!;
  const hoverType = document.getElementById('entityHoverType')!;
  const hoverDesc = document.getElementById('entityHoverDesc')!;
  let hoverTimeout: number | null = null;

  const mentionTypeMap: Record<string, string> = { char: 'character', env: 'environment', prop: 'prop', group: 'group', sfx: 'prop' };

  scenarioPreview.querySelectorAll('.mention-pill').forEach(pill => {
    pill.addEventListener('mouseenter', (e) => {
      const el = pill as HTMLElement;
      const name = el.dataset.mentionName || '';
      const mType = el.dataset.mentionType || '';
      const entityType = mentionTypeMap[mType];
      if (!entityType) return;

      const entity = allBibleEntities().find(ent => ent.name.toLowerCase() === name.toLowerCase() && ent.type === entityType);
      if (!entity) return;

      // Fill card content
      hoverName.textContent = entity.name;
      hoverType.textContent = entity.type;

      // Description
      let desc = '';
      if (entity.type === 'character') desc = (entity as any).personality || (entity as any).backstory || '';
      else if (entity.type === 'environment') desc = (entity as any).description || '';
      else if (entity.type === 'prop') desc = (entity as any).description || '';
      else if (entity.type === 'group') desc = (entity as any).description || '';
      hoverDesc.textContent = desc;

      // Image
      const avatarUrl = (entity as any).avatarUrl || '';
      if (avatarUrl) {
        hoverImage.innerHTML = `<img src="${avatarUrl}" alt="${entity.name}">`;
        hoverImage.style.display = '';
      } else {
        hoverImage.innerHTML = `<div class="entity-hover-placeholder">${entity.name.charAt(0)}</div>`;
        hoverImage.style.display = '';
      }

      // Position above the pill using fixed/viewport coords
      const pillRect = el.getBoundingClientRect();

      hoverCard.style.display = 'block';
      const cardH = hoverCard.offsetHeight;
      const cardW = 280;

      let left = pillRect.left;
      let top = pillRect.top - cardH - 8;

      // Keep within viewport
      if (left + cardW > window.innerWidth) left = window.innerWidth - cardW - 10;
      if (left < 10) left = 10;
      if (top < 10) top = pillRect.bottom + 8; // flip below if no room above

      hoverCard.style.left = `${left}px`;
      hoverCard.style.top = `${top}px`;

      if (hoverTimeout) clearTimeout(hoverTimeout);
    });

    pill.addEventListener('mouseleave', () => {
      hoverTimeout = window.setTimeout(() => {
        hoverCard.style.display = 'none';
      }, 200);
    });
  });

  // Collect all text across all sequences
  const allText = scenarioData.chapters
    .flatMap(ch => ch.pages.flatMap(p => p.sequences.map(s => s.text)))
    .join('\n');

  const words = allText.trim() ? allText.trim().split(/\s+/).length : 0;

  // Auto-build structure tree from tags across ALL sequences
  const allStructTags: { type: string; num: number; name: string; line: number; chapterIdx: number; pageIdx: number; seqIdx: number }[] = [];
  scenarioData.chapters.forEach((ch, ci) => {
    ch.pages.forEach((pg, pi) => {
      pg.sequences.forEach((seq, si) => {
        const tags = parseStructureTags(seq.text);
        for (const t of tags) {
          allStructTags.push({ ...t, chapterIdx: ci, pageIdx: pi, seqIdx: si });

          // Auto-update data structure labels from tags
          if (t.type === 'ch' && t.name) ch.label = `Ch ${t.num} — ${t.name}`;
          else if (t.type === 'pg' && t.name) pg.label = `Page ${t.num} — ${t.name}`;
          else if (t.type === 'seq' && t.name) seq.label = `Seq ${t.num} — ${t.name}`;
        }
      });
    });
  });

  const chCount = allStructTags.filter(t => t.type === 'ch').length;
  const pgCount = allStructTags.filter(t => t.type === 'pg').length;
  const seqCount = allStructTags.filter(t => t.type === 'seq').length;

  document.getElementById('scenarioWordCount')!.textContent = `${words}`;
  document.getElementById('scenarioPageCount')!.textContent = `${pgCount || scenarioData.chapters.reduce((s, ch) => s + ch.pages.length, 0)}`;
  document.getElementById('scenarioSeqCount')!.textContent = `${seqCount || scenarioData.chapters.reduce((s, ch) => s + ch.pages.reduce((ps, p) => ps + p.sequences.length, 0), 0)}`;

  // Rebuild tree sidebar — use structure tags if available, fall back to data labels
  if (allStructTags.length > 0) {
    renderStructureTree(allStructTags);
  } else {
    renderScenarioTree();
  }

  // Update mention lists
  const mentions = parseMentions(allText);
  const byType: Record<string, string[]> = { char: [], env: [], prop: [], group: [], sfx: [] };
  for (const m of mentions) {
    byType[m.type].push(m.name);
  }

  const renderMentionTags = (containerId: string, names: string[], type: MentionType) => {
    const el = document.getElementById(containerId)!;
    if (names.length === 0) {
      el.innerHTML = '<span style="font-size:10px;color:var(--text-3);">—</span>';
    } else {
      el.innerHTML = names.map(n =>
        `<span class="mention-tag mention-tag-${type}">${n}</span>`
      ).join('');
    }
  };

  renderMentionTags('mentionChars', byType.char, 'char');
  renderMentionTags('mentionEnvs', byType.env, 'env');
  renderMentionTags('mentionProps', byType.prop, 'prop');
  renderMentionTags('mentionGroups', byType.group, 'group' as MentionType);
  renderMentionTags('mentionSfx', byType.sfx, 'sfx');
}

/** Rebuild the tree sidebar from @ch/@pg/@seq structure tags */
function renderStructureTree(tags: { type: string; num: number; name: string; line: number; chapterIdx: number; pageIdx: number; seqIdx: number }[]) {
  scenarioTree.innerHTML = '';

  // Group tags by chapter
  const chapterTags = tags.filter(t => t.type === 'ch');
  const childTags = tags.filter(t => t.type !== 'ch');

  for (const chTag of chapterTags) {
    const ci = chTag.chapterIdx;
    const isActiveChapter = ci === activeChapterIdx;
    const label = chTag.name ? `Ch ${chTag.num} — ${chTag.name}` : `Ch ${chTag.num}`;

    // Chapter row
    const chItem = document.createElement('div');
    chItem.className = `tree-item tree-chapter-label${isActiveChapter ? ' active' : ''}`;
    if (scenarioData.chapters.length > 1) {
      chItem.innerHTML = `<svg class="tree-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>
        <span>${label}</span>
        <button class="tree-delete-btn" data-delete-ch="${ci}" title="Delete chapter">
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>`;
    } else {
      chItem.innerHTML = `<svg class="tree-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>
        <span>${label}</span>`;
    }

    chItem.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('.tree-delete-btn')) return;
      activeChapterIdx = ci;
      activePageIdx = 0;
      activeSeqIdx = 0;
      loadActiveSequence();
      updateScenarioStats();
    });
    scenarioTree.appendChild(chItem);

    // Show children only for the active chapter
    if (isActiveChapter) {
      const children = childTags.filter(t => t.chapterIdx === ci);
      for (const child of children) {
        const childLabel = child.type === 'pg'
          ? (child.name ? `Page ${child.num} — ${child.name}` : `Page ${child.num}`)
          : (child.name ? `Seq ${child.num} — ${child.name}` : `Seq ${child.num}`);
        const cssLevel = child.type === 'pg' ? 'tree-page-label' : 'tree-seq-label';

        const childItem = document.createElement('div');
        childItem.className = `tree-item ${cssLevel}`;
        childItem.textContent = childLabel;
        childItem.addEventListener('click', () => {
          activeChapterIdx = child.chapterIdx;
          activePageIdx = child.pageIdx;
          activeSeqIdx = child.seqIdx;
          loadActiveSequence();
          scrollEditorToLine(child.line);
          updateScenarioStats();
        });
        scenarioTree.appendChild(childItem);
      }
    }
  }

  // Wire chapter delete buttons
  scenarioTree.querySelectorAll('.tree-delete-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const ci = parseInt((btn as HTMLElement).dataset.deleteCh || '0');
      const ch = scenarioData.chapters[ci];
      if (!confirm(`Delete "${ch.label}"? This cannot be undone.`)) return;
      scenarioData.chapters.splice(ci, 1);
      if (activeChapterIdx >= scenarioData.chapters.length) activeChapterIdx = Math.max(0, scenarioData.chapters.length - 1);
      activePageIdx = 0;
      activeSeqIdx = 0;
      dirtyScenario = true;
      showSaveButton();
      loadActiveSequence();
      updateScenarioStats();
    });
  });
}

/** Scroll the editor textarea to a specific line number */
function scrollEditorToLine(line: number) {
  const text = scenarioEditor.value;
  const lines = text.split('\n');
  // Calculate character position of the line
  let charPos = 0;
  for (let i = 0; i < line && i < lines.length; i++) {
    charPos += lines[i].length + 1;
  }
  scenarioEditor.focus();
  scenarioEditor.setSelectionRange(charPos, charPos);

  // Scroll to approximate position
  const lineHeight = 13 * 1.8; // font-size * line-height
  scenarioEditor.scrollTop = Math.max(0, line * lineHeight - scenarioEditor.clientHeight / 3);
}

// ── Line indicator + word count ──
scenarioEditor?.addEventListener('click', updateLineIndicator);
scenarioEditor?.addEventListener('keyup', updateLineIndicator);
scenarioEditor?.addEventListener('focus', updateLineIndicator);

function updateToolbarWordCount() {
  const allText = scenarioData.chapters
    .flatMap(ch => ch.pages.flatMap(p => p.sequences.map(s => s.text)))
    .join('\n');
  const count = allText.trim() ? allText.trim().split(/\s+/).length : 0;
  const el = document.getElementById('scenarioToolbarWordCount');
  if (el) el.textContent = `${count} words`;
}

// ── Programmatic text replacement that supports undo ──
function setEditorText(newText: string) {
  scenarioEditor.focus();
  scenarioEditor.select();
  document.execCommand('insertText', false, newText);
}

// ── Undo / Redo ──
document.getElementById('scenarioUndo')?.addEventListener('click', () => {
  scenarioEditor.focus();
  document.execCommand('undo');
  saveActiveSequence();
  updateEditorHighlight();
  updateScenarioStats();
});

document.getElementById('scenarioRedo')?.addEventListener('click', () => {
  scenarioEditor.focus();
  document.execCommand('redo');
  saveActiveSequence();
  updateEditorHighlight();
  updateScenarioStats();
});

// ── Find & Replace ──
const findBar = document.getElementById('scenarioFindBar')!;
const findInput = document.getElementById('scenarioFindInput') as HTMLInputElement;
const replaceInput = document.getElementById('scenarioReplaceInput') as HTMLInputElement;
const findCount = document.getElementById('scenarioFindCount')!;
let findMatches: number[] = [];
let findCurrentIdx = -1;

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
    const activeEl = document.activeElement;
    if (activeEl === scenarioEditor || findBar.contains(activeEl as Node)) {
      e.preventDefault();
      toggleFindBar();
    }
  }
});

function toggleFindBar() {
  if (findBar.style.display === 'none') {
    findBar.style.display = '';
    findInput.focus();
    // Pre-fill with selection
    const sel = scenarioEditor.value.substring(scenarioEditor.selectionStart, scenarioEditor.selectionEnd);
    if (sel.trim()) findInput.value = sel.trim();
    doFind();
  } else {
    findBar.style.display = 'none';
  }
}

document.getElementById('scenarioFindClose')?.addEventListener('click', () => {
  findBar.style.display = 'none';
  activeSearchQuery = '';
  updateEditorHighlight();
  scenarioEditor.focus();
});

// Find on Enter only, not on every keystroke

function doFind() {
  const query = findInput.value;
  findMatches = [];
  findCurrentIdx = -1;
  activeSearchQuery = query;
  updateEditorHighlight();
  if (!query) { findCount.textContent = ''; return; }

  const text = scenarioEditor.value.toLowerCase();
  const q = query.toLowerCase();
  let idx = text.indexOf(q);
  while (idx !== -1) {
    findMatches.push(idx);
    idx = text.indexOf(q, idx + 1);
  }

  if (findMatches.length > 0) {
    findCurrentIdx = 0;
    findCount.textContent = `1/${findMatches.length}`;
    goToMatch();
  } else {
    findCount.textContent = 'No results';
  }
}

function goToMatch() {
  if (findCurrentIdx < 0 || findCurrentIdx >= findMatches.length) return;
  const pos = findMatches[findCurrentIdx];
  const len = findInput.value.length;
  scenarioEditor.focus();
  scenarioEditor.setSelectionRange(pos, pos + len);
  // Scroll to selection
  const linesBefore = scenarioEditor.value.substring(0, pos).split('\n').length;
  const lineH = 13 * 1.8;
  scenarioEditor.scrollTop = Math.max(0, (linesBefore - 3) * lineH);
  findCount.textContent = `${findCurrentIdx + 1}/${findMatches.length}`;
}

document.getElementById('scenarioFindNext')?.addEventListener('click', () => {
  if (findMatches.length === 0) return;
  findCurrentIdx = (findCurrentIdx + 1) % findMatches.length;
  goToMatch();
});

document.getElementById('scenarioFindPrev')?.addEventListener('click', () => {
  if (findMatches.length === 0) return;
  findCurrentIdx = (findCurrentIdx - 1 + findMatches.length) % findMatches.length;
  goToMatch();
});

findInput?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    // First Enter runs the search, subsequent Enters cycle through results
    if (findMatches.length === 0 || activeSearchQuery !== findInput.value) {
      doFind();
    } else {
      if (e.shiftKey) {
        findCurrentIdx = (findCurrentIdx - 1 + findMatches.length) % findMatches.length;
      } else {
        findCurrentIdx = (findCurrentIdx + 1) % findMatches.length;
      }
      goToMatch();
    }
  } else if (e.key === 'Escape') {
    findBar.style.display = 'none';
    activeSearchQuery = '';
    updateEditorHighlight();
    scenarioEditor.focus();
  }
});

document.getElementById('scenarioReplaceOne')?.addEventListener('click', () => {
  if (findCurrentIdx < 0 || findCurrentIdx >= findMatches.length) return;
  const pos = findMatches[findCurrentIdx];
  const len = findInput.value.length;
  const replacement = replaceInput.value;
  const text = scenarioEditor.value;
  setEditorText(text.substring(0, pos) + replacement + text.substring(pos + len));
  saveActiveSequence();
  updateEditorHighlight();
  updateScenarioStats();
  dirtyScenario = true;
  showSaveButton();
  doFind();
});

document.getElementById('scenarioReplaceAll')?.addEventListener('click', () => {
  if (findMatches.length === 0) return;
  const query = findInput.value;
  const replacement = replaceInput.value;
  setEditorText(scenarioEditor.value.split(query).join(replacement));
  saveActiveSequence();
  updateEditorHighlight();
  updateScenarioStats();
  dirtyScenario = true;
  showSaveButton();
  doFind();
});

// ── Export ──
function convertToMarkdown(text: string): string {
  let md = '';
  const lines = text.split('\n');

  for (const line of lines) {
    // @ch:N Title → # Title
    const chMatch = line.match(/^@ch:(\d+)\s+(.*)/);
    if (chMatch) { md += `# ${chMatch[2]}\n\n`; continue; }

    // @pg:N Title → ## Title
    const pgMatch = line.match(/^@pg:(\d+)\s+(.*)/);
    if (pgMatch) { md += `## ${pgMatch[2]}\n\n`; continue; }

    // @seq:N Title → ### Title
    const seqMatch = line.match(/^@seq:(\d+)\s+(.*)/);
    if (seqMatch) { md += `### ${seqMatch[2]}\n\n`; continue; }

    // Strip entity tags: #char:Kai → Kai, #env:Dark Apartment → Dark Apartment
    let cleaned = line.replace(/#(?:char|env|prop|group|sfx):([A-Z][A-Za-z0-9']*(?:[ \-][A-Z][A-Za-z0-9']*){0,2})/g, '**$1**');

    // > CHARACTER (mood): text → **CHARACTER** *(mood)*: text
    const dlgMatch = cleaned.match(/^> ([A-Z][A-Za-z0-9 _-]+?)(?:\s*\(([^)]+)\))?\s*:\s*(.*)/);
    if (dlgMatch) {
      const speaker = dlgMatch[1].trim();
      const mood = dlgMatch[2] ? ` *(${dlgMatch[2]})*` : '';
      cleaned = `> **${speaker}**${mood}: ${dlgMatch[3]}`;
    }

    md += cleaned + '\n';
  }

  // Clean up excessive blank lines
  md = md.replace(/\n{3,}/g, '\n\n');
  return md.trim();
}

document.getElementById('scenarioExport')?.addEventListener('click', () => {
  const allText = scenarioData.chapters
    .flatMap(ch => ch.pages.flatMap(p => p.sequences.map(s => s.text)))
    .join('\n\n');

  const markdown = convertToMarkdown(allText);
  const blob = new Blob([markdown], { type: 'text/markdown' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'scenario.md';
  a.click();
  URL.revokeObjectURL(url);
});

// ── Import ──
const importModal = document.getElementById('scenarioImportModal')!;
const importRawText = document.getElementById('importRawText') as HTMLTextAreaElement;
const importStep1 = document.getElementById('importStep1')!;
const importStep2 = document.getElementById('importStep2')!;
const importStep3 = document.getElementById('importStep3')!;
const importStatus = document.getElementById('importStatus')!;
const importPreviewList = document.getElementById('importPreviewList')!;
const importParseBtn = document.getElementById('importParse')!;
const importConfirmBtn = document.getElementById('importConfirm')!;
let importParsedSections: { type: string; num: number; title: string; text: string; checked: boolean }[] = [];

document.getElementById('scenarioImport')?.addEventListener('click', () => {
  importRawText.value = '';
  importParsedSections = [];
  importStep1.style.display = '';
  importStep2.style.display = 'none';
  importStep3.style.display = 'none';
  importParseBtn.style.display = '';
  (document.getElementById('importParseMd') as HTMLElement).style.display = '';
  importConfirmBtn.style.display = 'none';
  importModal.style.display = 'flex';
});

document.getElementById('importFileBtn')?.addEventListener('click', () => {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.txt,.md,.text';
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    importRawText.value = await file.text();
    // Trigger auto-detect
    importRawText.dispatchEvent(new Event('input'));
  });
  input.click();
});

document.getElementById('importCancel')?.addEventListener('click', () => {
  importModal.style.display = 'none';
});

// Parse with AI
importParseBtn.addEventListener('click', async () => {
  const raw = importRawText.value.trim();
  if (!raw) return;

  importStep1.style.display = 'none';
  importStep2.style.display = '';
  importParseBtn.style.display = 'none';
  importStatus.textContent = 'Parsing with AI...';

  // Build bible entity names for the AI to reference
  const knownEntities: string[] = [];
  for (const c of bibleData.characters) knownEntities.push(`#char:${c.name} (character)`);
  for (const e of bibleData.environments) knownEntities.push(`#env:${e.name} (environment)`);
  for (const p of bibleData.props) knownEntities.push(`#prop:${p.name} (prop)`);
  for (const g of bibleData.groups) knownEntities.push(`#group:${g.name} (group)`);

  const systemPrompt = `You convert raw script/story text into KEISHADAI scenario format.

KNOWN ENTITIES (use ONLY these — do NOT invent new ones):
${knownEntities.join('\n')}

YOUR TASK:
1. Read the input text carefully. Keep the FULL narrative prose — do not summarize or shorten it.
2. Break it into sections (chapters, pages, sequences) based on headings, scene breaks (---), or logical scene changes.
3. Add entity tags INLINE where characters, environments, or props are first mentioned in each section.
   - Write: "#char:Kai leans forward slowly" — NOT "#char:Kai, #env:Unknown"
   - Tags go naturally into the sentence, not as a comma-separated list
4. Keep dialogue exactly as written in > CHARACTER (mood): format.
5. Keep all descriptive/action text as-is. Do NOT compress or rewrite the prose.

OUTPUT FORMAT: A JSON array where each section is:
{"type": "seq", "num": 3, "title": "Realization", "text": "the full formatted text of this section"}

- type: "ch" for chapter, "pg" for page, "seq" for sequence
- text: the COMPLETE section content with entity tags added inline. Keep every sentence.
- If input has "# Sequence 3 — Title" headings, extract the number and title from them.
- If input has --- breaks, treat them as section separators.

IMPORTANT FORMATTING:
- Dialogue lines (> CHARACTER:) MUST be on their own line, separated by a blank line before them.
- Use \\n for newlines in the JSON text field. Every paragraph and dialogue should be separated by \\n\\n.
- Entity tags must start with # — write #char:Kai NOT char:Kai, write #prop:Kai's Phone NOT prop:Kai's Phone.

Output ONLY the JSON array. No markdown. No explanation.`;

  try {
    const res = await aiChat(raw, systemPrompt, 4096, 0.4);
    const jsonMatch = res.content.match(/\[[\s\S]*\]/);
    if (!jsonMatch) throw new Error('No JSON');

    let parsed = jsonMatch[0];
    // Fix unescaped newlines in strings
    parsed = parsed.replace(/"((?:[^"\\]|\\.)*)"/g, (match) => match.replace(/\n/g, '\\n'));

    importParsedSections = JSON.parse(parsed).map((s: any) => {
      let text = (s.text || '').replace(/\\n/g, '\n');

      // Post-process: fix common AI formatting issues
      // Ensure dialogue lines (> NAME) are on their own line
      text = text.replace(/([^\n])(> [A-Z])/g, '$1\n\n$2');
      // Ensure @seq/@pg/@ch tags are on their own line
      text = text.replace(/([^\n])(@(?:seq|pg|ch):)/g, '$1\n\n$2');
      // Fix missing # on entity tags (e.g. "prop:" → "#prop:")
      text = text.replace(/(?<![#\w])prop:/g, '#prop:');
      text = text.replace(/(?<![#\w])char:/g, '#char:');
      text = text.replace(/(?<![#\w])env:/g, '#env:');
      text = text.replace(/(?<![#\w])group:/g, '#group:');
      // Clean up excessive blank lines
      text = text.replace(/\n{3,}/g, '\n\n');

      return { ...s, text: text.trim(), checked: true };
    });

    renderImportPreview();
    populateImportPlacement();
    importStep2.style.display = 'none';
    importStep3.style.display = '';
    importConfirmBtn.style.display = '';
  } catch (err) {
    importStatus.textContent = 'AI parsing failed. Try pasting simpler text or check if AI server is running.';
    importParseBtn.style.display = '';
    importStep1.style.display = '';
    importStep2.style.display = 'none';
  }
});

function getExistingSection(type: string, num: number): string | null {
  // Find existing content for this section in the current chapter
  const chText = scenarioData.chapters[activeChapterIdx]
    ?.pages.flatMap(p => p.sequences.map(s => s.text)).join('\n\n') || '';

  const tag = type === 'ch' ? '@ch' : type === 'pg' ? '@pg' : '@seq';
  const regex = new RegExp(`${tag}:${num}\\s+[^\\n]*\\n([\\s\\S]*?)(?=\\n@(?:ch|pg|seq):|$)`);
  const match = chText.match(regex);
  return match ? match[0].trim() : null;
}

function renderImportPreview() {
  importPreviewList.innerHTML = importParsedSections.map((s, i) => {
    const typeClass = `import-item-type-${s.type}`;
    const typeLabel = s.type === 'ch' ? 'Chapter' : s.type === 'pg' ? 'Page' : 'Sequence';
    const importPreview = s.text.substring(0, 150).replace(/\n/g, ' ');

    // Check if this section already exists
    const existing = getExistingSection(s.type, s.num);
    const existingPreview = existing ? existing.substring(0, 150).replace(/\n/g, ' ') : null;

    let compareHtml = '';
    if (existingPreview) {
      compareHtml = `
        <div class="import-compare">
          <div class="import-compare-side">
            <span class="import-compare-label">Current</span>
            <div class="import-compare-text">${existingPreview}${existing!.length > 150 ? '...' : ''}</div>
          </div>
          <div class="import-compare-side import-compare-new">
            <span class="import-compare-label">Imported</span>
            <div class="import-compare-text">${importPreview}${s.text.length > 150 ? '...' : ''}</div>
          </div>
        </div>`;
    } else {
      compareHtml = `<div class="import-item-preview">${importPreview}${s.text.length > 150 ? '...' : ''}</div>`;
    }

    return `
      <div class="import-item${s.checked ? '' : ' unchecked'}" data-idx="${i}">
        <div class="import-item-check${s.checked ? ' checked' : ''}" data-idx="${i}">${s.checked ? '✓' : ''}</div>
        <span class="import-item-type ${typeClass}">${typeLabel} ${s.num}</span>
        <div class="import-item-content">
          <div class="import-item-title">${s.title || 'Untitled'}${existingPreview ? ' <span class="import-exists-badge">exists</span>' : ' <span class="import-new-badge">new</span>'}</div>
          ${compareHtml}
        </div>
      </div>`;
  }).join('');

  // Wire toggle
  importPreviewList.querySelectorAll('.import-item').forEach(item => {
    item.addEventListener('click', () => {
      const idx = parseInt((item as HTMLElement).dataset.idx!);
      importParsedSections[idx].checked = !importParsedSections[idx].checked;
      renderImportPreview();
    });
  });
}

// ── Auto-detect format and parse ──
function isNativeFormat(text: string): boolean {
  return /^@(ch|pg|seq):\d+/m.test(text);
}

function parseNativeFormat(text: string): { type: string; num: number; title: string; text: string; checked: boolean }[] {
  const sections: { type: string; num: number; title: string; text: string; checked: boolean }[] = [];
  // Split on @ch:, @pg:, @seq: tags
  const parts = text.split(/(?=^@(?:ch|pg|seq):\d+)/m);

  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;

    const match = trimmed.match(/^@(ch|pg|seq):(\d+)\s*(.*)/);
    if (match) {
      const type = match[1];
      const num = parseInt(match[2]);
      const titleLine = match[3] || '';
      // Everything after the first line is the content
      const firstNewline = trimmed.indexOf('\n');
      const content = firstNewline >= 0 ? trimmed.substring(firstNewline + 1).trim() : '';

      sections.push({ type, num, title: titleLine.trim(), text: content, checked: true });
    }
  }

  return sections;
}

// Auto-detect on paste/file load
importRawText?.addEventListener('input', () => {
  const raw = importRawText.value.trim();
  if (isNativeFormat(raw)) {
    // Native format detected — auto-parse, skip AI
    importParsedSections = parseNativeFormat(raw);
    renderImportPreview();
    populateImportPlacement();
    importStep1.style.display = 'none';
    importStep3.style.display = '';
    importParseBtn.style.display = 'none';
    (document.getElementById('importParseMd') as HTMLElement).style.display = 'none';
    importConfirmBtn.style.display = '';
  }
});

// Parse Markdown (no AI)
document.getElementById('importParseMd')?.addEventListener('click', () => {
  const raw = importRawText.value.trim();
  if (!raw) return;

  importParsedSections = parseMarkdownToSections(raw);

  if (importParsedSections.length === 0) {
    importParsedSections = [{ type: 'seq', num: 1, title: 'Imported', text: convertMarkdownToFormat(raw), checked: true }];
  }

  renderImportPreview();
  populateImportPlacement();
  importStep1.style.display = 'none';
  importStep3.style.display = '';
  importParseBtn.style.display = 'none';
  (document.getElementById('importParseMd') as HTMLElement).style.display = 'none';
  importConfirmBtn.style.display = '';
});

function parseMarkdownToSections(text: string): { type: string; num: number; title: string; text: string; checked: boolean }[] {
  const sections: { type: string; num: number; title: string; text: string; checked: boolean }[] = [];
  const lines = text.split('\n');
  let current: { type: string; num: number; title: string; lines: string[] } | null = null;
  let autoNum = { ch: 0, pg: 0, seq: 0 };

  for (const line of lines) {
    // # Title → chapter
    const h1 = line.match(/^#\s+(.+)/);
    // ## Title → page
    const h2 = line.match(/^##\s+(.+)/);
    // ### Title → sequence
    const h3 = line.match(/^###\s+(.+)/);
    // --- → section break (new sequence)
    const isBreak = /^---+$/.test(line.trim());

    let newSection: { type: string; num: number; title: string } | null = null;

    if (h1) {
      autoNum.ch++;
      autoNum.pg = 0;
      autoNum.seq = 0;
      newSection = { type: 'ch', num: autoNum.ch, title: h1[1].trim() };
    } else if (h2) {
      autoNum.pg++;
      autoNum.seq = 0;
      newSection = { type: 'pg', num: autoNum.pg, title: h2[1].trim() };
    } else if (h3) {
      autoNum.seq++;
      newSection = { type: 'seq', num: autoNum.seq, title: h3[1].trim() };
    } else if (isBreak && current) {
      // --- as sequence break
      autoNum.seq++;
      newSection = { type: 'seq', num: autoNum.seq, title: '' };
    }

    if (newSection) {
      if (current && current.lines.length > 0) {
        sections.push({
          type: current.type,
          num: current.num,
          title: current.title,
          text: convertMarkdownToFormat(current.lines.join('\n')).trim(),
          checked: true,
        });
      }
      current = { ...newSection, lines: [] };
      continue;
    }

    if (current) {
      current.lines.push(line);
    } else {
      // Content before any heading — start a default sequence
      autoNum.seq++;
      current = { type: 'seq', num: autoNum.seq, title: 'Untitled', lines: [line] };
    }
  }

  // Flush last section
  if (current && current.lines.length > 0) {
    sections.push({
      type: current.type,
      num: current.num,
      title: current.title,
      text: convertMarkdownToFormat(current.lines.join('\n')).trim(),
      checked: true,
    });
  }

  return sections;
}

function convertMarkdownToFormat(text: string): string {
  let result = text;

  // **Name** → #char:Name (if the name matches a known character)
  for (const c of bibleData.characters) {
    const escaped = c.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    result = result.replace(new RegExp(`\\*\\*${escaped}\\*\\*`, 'g'), `#char:${c.name}`);
  }
  for (const e of bibleData.environments) {
    const escaped = e.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    result = result.replace(new RegExp(`\\*\\*${escaped}\\*\\*`, 'g'), `#env:${e.name}`);
  }
  for (const p of bibleData.props) {
    const escaped = p.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    result = result.replace(new RegExp(`\\*\\*${escaped}\\*\\*`, 'g'), `#prop:${p.name}`);
  }
  for (const g of bibleData.groups) {
    const escaped = g.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    result = result.replace(new RegExp(`\\*\\*${escaped}\\*\\*`, 'g'), `#group:${g.name}`);
  }

  // > **SPEAKER** *(mood)*: text → > SPEAKER (mood): text
  result = result.replace(/^>\s*\*\*([^*]+)\*\*\s*(?:\*\(([^)]+)\)\*)?\s*:\s*/gm, (_, speaker, mood) => {
    return mood ? `> ${speaker} (${mood}): ` : `> ${speaker}: `;
  });

  return result;
}

function populateImportPlacement() {
  const select = document.getElementById('importPlacement') as HTMLSelectElement;

  let options = '<option value="append">Append to current chapter</option><option value="new">As new chapter</option>';
  scenarioData.chapters.forEach((ch, ci) => {
    const label = ch.label || `Chapter ${ci + 1}`;
    options += `<option value="ch:${ci}"${ci === activeChapterIdx ? ' selected' : ''}>Place in: ${label}</option>`;
  });
  select.innerHTML = options;
}

// Confirm import
importConfirmBtn.addEventListener('click', () => {
  const selected = importParsedSections.filter(s => s.checked);
  if (selected.length === 0) { importModal.style.display = 'none'; return; }

  const placement = (document.getElementById('importPlacement') as HTMLSelectElement).value;

  // Build the formatted script from selected sections
  let script = '';
  for (const s of selected) {
    if (s.type === 'ch') script += `@ch:${s.num} ${s.title}\n\n`;
    else if (s.type === 'pg') script += `@pg:${s.num} ${s.title}\n\n`;
    else if (s.type === 'seq') script += `@seq:${s.num} ${s.title}\n`;
    script += s.text.trim() + '\n\n';
  }

  if (placement === 'new') {
    const newCh = createChapter(scenarioData.chapters.length + 1);
    newCh.pages[0].sequences[0].text = script.trim();
    scenarioData.chapters.push(newCh);
    activeChapterIdx = scenarioData.chapters.length - 1;
    activePageIdx = 0;
    activeSeqIdx = 0;
    loadActiveSequence();
  } else {
    let targetIdx = activeChapterIdx;
    if (placement.startsWith('ch:')) targetIdx = parseInt(placement.split(':')[1]);

    // For each selected section, replace if exists or append if new
    let editorText = targetIdx === activeChapterIdx ? scenarioEditor.value :
      scenarioData.chapters[targetIdx].pages.flatMap(p => p.sequences.map(s => s.text)).join('\n\n');

    for (const s of selected) {
      const tag = s.type === 'ch' ? '@ch' : s.type === 'pg' ? '@pg' : '@seq';
      const newBlock = (s.type === 'ch' ? `@ch:${s.num} ${s.title}\n\n` : s.type === 'pg' ? `@pg:${s.num} ${s.title}\n\n` : `@seq:${s.num} ${s.title}\n`) + s.text.trim();

      // Try to find and replace existing section
      const regex = new RegExp(`${tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:${s.num}\\s+[^\\n]*\\n[\\s\\S]*?(?=\\n@(?:ch|pg|seq):|$)`);
      if (regex.test(editorText)) {
        editorText = editorText.replace(regex, newBlock);
      } else {
        editorText = editorText.trim() + '\n\n' + newBlock;
      }
    }

    if (targetIdx === activeChapterIdx) {
      setEditorText(editorText.trim());
      saveActiveSequence();
    } else {
      const ch = scenarioData.chapters[targetIdx];
      ch.pages[0].sequences[0].text = editorText.trim();
    }
  }

  updateEditorHighlight();
  updateScenarioStats();
  dirtyScenario = true;
  showSaveButton();
  importModal.style.display = 'none';
});

// ── Write / Read mode toggle ──
const scenarioSplit = document.querySelector('.scenario-split') as HTMLElement;
document.getElementById('scenarioModeWrite')?.addEventListener('click', () => {
  scenarioSplit?.classList.remove('read-mode');
  document.getElementById('scenarioModeWrite')!.classList.add('active');
  document.getElementById('scenarioModeRead')!.classList.remove('active');
});
document.getElementById('scenarioModeRead')?.addEventListener('click', () => {
  scenarioSplit?.classList.add('read-mode');
  document.getElementById('scenarioModeRead')!.classList.add('active');
  document.getElementById('scenarioModeWrite')!.classList.remove('active');
  // Refresh preview when entering read mode
  updateScenarioStats();
});

// ── Move help popup to body to escape toolbar stacking context ──
const helpBackdrop = document.getElementById('scenarioHelpBackdrop');
const helpPopup = document.getElementById('scenarioHelpPopup');
if (helpBackdrop) document.body.appendChild(helpBackdrop);
if (helpPopup) document.body.appendChild(helpPopup);

// Show/hide help on button hover
const helpBtn = document.querySelector('.scenario-help-btn');
let helpVisible = false;
function showHelp() {
  helpVisible = true;
  if (helpBackdrop) helpBackdrop.style.display = 'block';
  if (helpPopup) helpPopup.style.display = 'block';
}
function hideHelp() {
  helpVisible = false;
  setTimeout(() => {
    if (!helpVisible) {
      if (helpBackdrop) helpBackdrop.style.display = 'none';
      if (helpPopup) helpPopup.style.display = 'none';
    }
  }, 150);
}
helpBtn?.addEventListener('mouseenter', showHelp);
helpBtn?.addEventListener('mouseleave', hideHelp);
helpPopup?.addEventListener('mouseenter', () => { helpVisible = true; });
helpPopup?.addEventListener('mouseleave', hideHelp);
helpBackdrop?.addEventListener('mouseenter', hideHelp);

// ── Toggle AI panel ──
document.getElementById('scenarioToggleAI')?.addEventListener('click', () => {
  const panel = document.querySelector('.scenario-chat-panel') as HTMLElement;
  const btn = document.getElementById('scenarioToggleAI')!;
  if (panel.style.display === 'none') {
    panel.style.display = '';
    btn.classList.add('active');
  } else {
    panel.style.display = 'none';
    btn.classList.remove('active');
  }
});

// ── Scenario mention autocomplete ──
const scenarioAC = document.getElementById('scenarioAutocomplete')!;
let scenarioACIndex = 0;

function getScenarioMentionContext(): { type: string; query: string; start: number } | null {
  const text = scenarioEditor.value;
  const cursor = scenarioEditor.selectionStart;
  const before = text.substring(0, cursor);
  const match = before.match(/#(char|env|prop|sfx):([A-Za-z0-9 ']*)$/);
  if (!match) return null;
  return { type: match[1], query: match[2].toLowerCase(), start: cursor - match[2].length };
}

function getEntitiesForMentionType(type: string): { name: string; entityType: string }[] {
  const typeMap: Record<string, string> = { char: 'character', env: 'environment', prop: 'prop', group: 'group', sfx: 'prop' };
  const bibleType = typeMap[type];
  if (!bibleType) return [];
  return allBibleEntities().filter(e => e.type === bibleType).map(e => ({ name: e.name, entityType: e.type }));
}

function updateScenarioAC() {
  const ctx = getScenarioMentionContext();
  if (!ctx) { scenarioAC.style.display = 'none'; return; }

  const candidates = getEntitiesForMentionType(ctx.type).filter(e =>
    e.name.toLowerCase().includes(ctx.query)
  );

  if (candidates.length === 0) { scenarioAC.style.display = 'none'; return; }

  scenarioACIndex = Math.min(scenarioACIndex, candidates.length - 1);

  scenarioAC.innerHTML = candidates.map((c, i) =>
    `<div class="scenario-ac-item${i === scenarioACIndex ? ' selected' : ''}" data-name="${c.name}">
      <span>${c.name}</span>
      <span class="scenario-ac-type">${c.entityType}</span>
    </div>`
  ).join('');

  // Position above cursor
  const coords = getTextareaCursorXY(scenarioEditor);
  scenarioAC.style.left = `${coords.x}px`;
  scenarioAC.style.display = 'block';
  const acHeight = scenarioAC.offsetHeight;
  scenarioAC.style.top = `${coords.y - acHeight - 6}px`;

  // Wire clicks
  scenarioAC.querySelectorAll('.scenario-ac-item').forEach(item => {
    item.addEventListener('mousedown', (e) => {
      e.preventDefault();
      insertMentionName((item as HTMLElement).dataset.name!);
    });
  });
}

function insertMentionName(name: string) {
  const ctx = getScenarioMentionContext();
  if (!ctx) return;
  const text = scenarioEditor.value;
  const before = text.substring(0, ctx.start);
  const after = text.substring(scenarioEditor.selectionStart);
  scenarioEditor.value = before + name + after;
  const newCursor = ctx.start + name.length;
  scenarioEditor.selectionStart = scenarioEditor.selectionEnd = newCursor;
  scenarioAC.style.display = 'none';
  scenarioACIndex = 0;
  scenarioEditor.focus();
  saveActiveSequence();
  updateEditorHighlight();
  updateScenarioStats();
}

function getTextareaCursorXY(textarea: HTMLTextAreaElement): { x: number; y: number } {
  // Create a mirror div to measure exact cursor position
  const mirror = document.createElement('div');
  const style = getComputedStyle(textarea);

  // Copy all relevant styles
  const props = ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing',
    'whiteSpace', 'wordWrap', 'padding', 'border', 'boxSizing', 'width'] as const;
  for (const p of props) (mirror.style as any)[p] = style[p];

  mirror.style.position = 'absolute';
  mirror.style.visibility = 'hidden';
  mirror.style.overflow = 'hidden';
  mirror.style.height = 'auto';

  // Insert text up to cursor, with a span at the end to measure
  const textBefore = textarea.value.substring(0, textarea.selectionStart);
  mirror.textContent = textBefore;
  const marker = document.createElement('span');
  marker.textContent = '|';
  mirror.appendChild(marker);

  // Append remaining text to maintain wrapping
  const textAfter = textarea.value.substring(textarea.selectionStart);
  mirror.appendChild(document.createTextNode(textAfter));

  textarea.parentElement!.appendChild(mirror);

  const markerRect = marker.getBoundingClientRect();
  const wrapRect = textarea.parentElement!.getBoundingClientRect();

  const x = markerRect.left - wrapRect.left;
  const y = markerRect.top - wrapRect.top - textarea.scrollTop;

  mirror.remove();

  return {
    x: Math.min(Math.max(x, 10), textarea.clientWidth - 220),
    y: Math.min(Math.max(y, 0), textarea.clientHeight - 40),
  };
}

scenarioEditor?.addEventListener('keydown', (e) => {
  if (scenarioAC.style.display === 'none') return;
  const items = scenarioAC.querySelectorAll('.scenario-ac-item');
  if (items.length === 0) return;

  if (e.key === 'ArrowDown') {
    e.preventDefault();
    scenarioACIndex = (scenarioACIndex + 1) % items.length;
    items.forEach((el, i) => el.classList.toggle('selected', i === scenarioACIndex));
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    scenarioACIndex = (scenarioACIndex - 1 + items.length) % items.length;
    items.forEach((el, i) => el.classList.toggle('selected', i === scenarioACIndex));
  } else if (e.key === 'Enter' || e.key === 'Tab') {
    const selected = items[scenarioACIndex] as HTMLElement;
    if (selected) {
      e.preventDefault();
      insertMentionName(selected.dataset.name!);
    }
  } else if (e.key === 'Escape') {
    scenarioAC.style.display = 'none';
  }
});

// ── Shorthand expansion ──
const MENTION_SHORTHANDS: Record<string, string> = {
  '#ch': '#char:',
  '#en': '#env:',
  '#pr': '#prop:',
  '#gr': '#group:',
  '#sf': '#sfx:',
};

function expandShorthands() {
  const text = scenarioEditor.value;
  const cursor = scenarioEditor.selectionStart;
  const before = text.substring(0, cursor);

  // Mention shorthands: #ch → #char: etc
  for (const [short, full] of Object.entries(MENTION_SHORTHANDS)) {
    // Match shorthand at end of text before cursor, followed by nothing or a non-alpha
    if (before.endsWith(short) && !before.endsWith(full.slice(0, short.length + 1))) {
      // Make sure it's not a partial of the full form already
      const charAfterShort = text[cursor] || '';
      if (charAfterShort === '' || /[^a-z]/i.test(charAfterShort)) {
        const newBefore = before.slice(0, -short.length) + full;
        scenarioEditor.value = newBefore + text.substring(cursor);
        scenarioEditor.selectionStart = scenarioEditor.selectionEnd = newBefore.length;
        return true;
      }
    }
  }

  // Structure shorthands: @ch → @ch:N, @pg → @pg:N, @sq → @seq:N
  const structMatch = before.match(/(?:^|\n)(@(?:ch|pg|sq))$/);
  if (structMatch) {
    const tag = structMatch[1];
    const seq = getActiveSequence();
    const fullText = seq?.text || text;

    if (tag === '@ch') {
      // Count chapters globally across all sequences
      let maxCh = 0;
      for (const ch of scenarioData.chapters) {
        for (const pg of ch.pages) {
          for (const s of pg.sequences) {
            const matches = s.text.match(/@ch:(\d+)/g) || [];
            for (const m of matches) {
              const n = parseInt(m.replace('@ch:', ''));
              if (n > maxCh) maxCh = n;
            }
          }
        }
      }
      const expanded = `@ch:${maxCh + 1} `;
      const newBefore = before.slice(0, -tag.length) + expanded;
      scenarioEditor.value = newBefore + text.substring(cursor);
      scenarioEditor.selectionStart = scenarioEditor.selectionEnd = newBefore.length;
      return true;
    } else if (tag === '@pg') {
      const count = (fullText.match(/^@pg:\d+/gm) || []).length;
      const expanded = `@pg:${count + 1} `;
      const newBefore = before.slice(0, -tag.length) + expanded;
      scenarioEditor.value = newBefore + text.substring(cursor);
      scenarioEditor.selectionStart = scenarioEditor.selectionEnd = newBefore.length;
      return true;
    } else if (tag === '@sq') {
      const count = (fullText.match(/^@seq:\d+/gm) || []).length;
      const expanded = `@seq:${count + 1} `;
      const newBefore = before.slice(0, -3) + expanded;
      scenarioEditor.value = newBefore + text.substring(cursor);
      scenarioEditor.selectionStart = scenarioEditor.selectionEnd = newBefore.length;
      return true;
    }
  }

  return false;
}

scenarioEditor?.addEventListener('input', () => {
  expandShorthands();
  saveActiveSequence();
  dirtyScenario = true;
  showSaveButton();
  updateScenarioStats();
  updateEditorHighlight();
  updateScenarioAC();
});

// Sync scroll between editor and highlight layer
scenarioEditor?.addEventListener('scroll', () => {
  scenarioHighlight.scrollTop = scenarioEditor.scrollTop;
  scenarioHighlight.scrollLeft = scenarioEditor.scrollLeft;
});

// Add chapter button
document.getElementById('addChapter')?.addEventListener('click', () => {
  // Find the highest chapter number globally
  let maxCh = 0;
  for (const ch of scenarioData.chapters) {
    for (const pg of ch.pages) {
      for (const s of pg.sequences) {
        const matches = s.text.match(/@ch:(\d+)/g) || [];
        for (const m of matches) {
          const n = parseInt(m.replace('@ch:', ''));
          if (n > maxCh) maxCh = n;
        }
      }
    }
  }
  const newNum = maxCh + 1;
  const newChapter = createChapter(newNum);
  // Pre-fill with structure tags
  newChapter.pages[0].sequences[0].text = `@ch:${newNum} \n\n@pg:1 \n\n@seq:1 \n`;
  newChapter.label = `Chapter ${newNum}`;
  scenarioData.chapters.push(newChapter);
  activeChapterIdx = scenarioData.chapters.length - 1;
  activePageIdx = 0;
  activeSeqIdx = 0;
  dirtyScenario = true;
  showSaveButton();
  loadActiveSequence();
  updateScenarioStats();
});

// Init scenario (safe — don't block welcome screen)
try { renderScenarioTree(); loadActiveSequence(); } catch (e) { console.warn('Scenario init:', e); }

// ── Bridge live sync (Krita/Blender) ──
(window as any).electronAPI?.onBridgeLayerSynced?.((data: { frameId: number; layers: { layerName: string; file: string; imageData: string }[] }) => {
  if (!data.layers) return;
  for (const page of pages) {
    const frame = page.frames.find(f => f.id === data.frameId);
    if (!frame) continue;

    // Sync layers in order (Krita sends bottom-to-top)
    for (let si = 0; si < data.layers.length; si++) {
      const sl = data.layers[si];
      let layer = frame.layers.find(l => l.name === sl.layerName);
      if (!layer) {
        layer = {
          id: Date.now() + si,
          name: sl.layerName,
          type: 'image' as const,
          imageData: '',
          opacity: 1,
          visible: true,
        };
        // Insert at position matching Krita order (bottom = index 0)
        frame.layers.splice(si, 0, layer);
      }
      layer.imageData = sl.imageData;
      delete (layer as any)[`__img_${layer.id}`];
    }

    if (caseMode && caseModeFrameId === frame.id) {
      renderLayerList(frame);
    }
    redraw();
    break;
  }
});

// ── AI chat + project ──
import { aiHealthCheck, aiChat } from './ai';

let projectDir: string | null = null;

// ── Project buttons ──
document.getElementById('scenarioNewBtn')?.addEventListener('click', async () => {
  const dir = await (window as any).electronAPI?.projectNew?.();
  if (dir) {
    projectDir = dir;
    // Save current scenario
    await saveProject();
  }
});

document.getElementById('scenarioOpenBtn')?.addEventListener('click', async () => {
  const dir = await (window as any).electronAPI?.projectOpen?.();
  if (dir) {
    projectDir = dir;
    await loadProject();
  }
});

document.getElementById('scenarioSaveBtn')?.addEventListener('click', () => saveProject());

async function saveProject() {
  if (!projectDir) return;
  const api = (window as any).electronAPI;
  if (!api?.projectSaveFile) return;
  api.bridgeSetProject?.(projectDir);

  // Save current case prompt if in case mode
  if (caseMode && currentCaseOrderNum > 0) {
    const promptEl = document.getElementById('aiPromptText') as HTMLTextAreaElement;
    if (promptEl?.value) {
      casePrompts[caseRefsKey(currentCaseOrderNum)] = promptEl.value;
    }
  }

  await api.projectSaveFile(projectDir, 'project.json', JSON.stringify({
    name: projectDir.split('/').pop(),
    version: '1.0.0',
    updatedAt: new Date().toISOString(),
  }, null, 2));

  await api.projectSaveFile(projectDir, 'scenario/scenario.json', JSON.stringify(scenarioData, null, 2));

  // Also save each chapter as a .md file for easy reading/editing
  for (let ci = 0; ci < scenarioData.chapters.length; ci++) {
    const ch = scenarioData.chapters[ci];
    const chText = ch.pages.flatMap(p => p.sequences.map(s => s.text)).join('\n\n');
    const filename = `scenario/chapter-${ci + 1}.md`;
    await api.projectSaveFile(projectDir, filename, chText);
  }

  // Save bible — convert to file-based format matching bible.json spec
  const bibleOut: any = { characters: [], environments: [], props: [], groups: [] };

  const sanitize = (s: string) => s.replace(/[^a-zA-Z0-9_\- ]/g, '').replace(/\s+/g, '_');

  for (const c of bibleData.characters) {
    const entry: any = { ...c };
    delete entry.type;
    delete entry.refImages;
    delete entry.avatarUrl;
    delete entry.bannerUrl;
    const folder = sanitize(c.name);

    entry.images = [];
    if (c.avatarUrl) {
      const filename = `${folder}/avatar.png`;
      if (c.avatarUrl.startsWith('data:')) {
        await api.projectSaveFile(projectDir, `bible/assets/${filename}`, c.avatarUrl);
      }
      entry.images.push({ file: filename, label: 'Avatar', category: 'main', isAvatar: true });
    }

    for (const img of c.refImages || []) {
      const filename = `${folder}/${sanitize(img.label)}.png`;
      if (img.url.startsWith('data:')) {
        await api.projectSaveFile(projectDir, `bible/assets/${filename}`, img.url);
      }
      entry.images.push({ file: filename, label: img.label, category: img.category });
    }

    bibleOut.characters.push(entry);
  }

  for (const e of bibleData.environments) {
    const entry: any = { ...e };
    delete entry.type;
    delete entry.refImages;
    const folder = sanitize(e.name);

    entry.images = [];
    for (const img of e.refImages || []) {
      const filename = `${folder}/${sanitize(img.label)}.png`;
      if (img.url.startsWith('data:')) {
        await api.projectSaveFile(projectDir, `bible/assets/${filename}`, img.url);
      }
      entry.images.push({ file: filename, label: img.label, category: img.category });
    }
    bibleOut.environments.push(entry);
  }

  for (const p of bibleData.props) {
    const entry: any = { ...p };
    delete entry.type;
    delete entry.refImages;
    const folder = sanitize(p.name);

    entry.images = [];
    for (const img of p.refImages || []) {
      const filename = `${folder}/${sanitize(img.label)}.png`;
      if (img.url.startsWith('data:')) {
        await api.projectSaveFile(projectDir, `bible/assets/${filename}`, img.url);
      }
      entry.images.push({ file: filename, label: img.label, category: img.category });
    }
    bibleOut.props.push(entry);
  }

  for (const f of bibleData.groups) {
    const entry: any = { ...f };
    delete entry.type;
    bibleOut.groups.push(entry);
  }

  await api.projectSaveFile(projectDir, 'bible/bible.json', JSON.stringify(bibleOut, null, 2));

  // ── Save storyboard ──
  const storyboardOut: any = {
    settings: {
      defaultFormat: formatSelect.value,
      readingOrder: (document.getElementById('readingOrderSelect') as HTMLSelectElement).value,
      fontFamily: fontSelect.value,
      styleTags: [...activeStyleTags],
      gutter,
      margin,
    },
    chapters: storyboardChapters.map((ch, ci) => ({
      label: ch.label,
      pages: ch.pages.map((page, pi) => {
        const pageId = `ch${ci + 1}-pg${pi + 1}`;
        // Save each page as a separate file
        const pageData: any = {
          format: { name: page.format.name, width: page.format.width, height: page.format.height, readingOrder: page.format.readingOrder },
          margin: page.margin,
          frames: page.frames.map(f => {
            // Save ref overrides for this frame
            const rtl = page.format.readingOrder === 'rtl';
            const readingOrder = computeReadingOrder(page.frames, rtl);
            const frameIdx = page.frames.indexOf(f);
            const orderNum = readingOrder[frameIdx];
            const refKey = `${ci}-${pi}-${orderNum}`;

            const seqFolder = `storyboard/assets/${pageId}/pg${pi + 1}-s${orderNum}`;

            const frameOut: any = {
              id: f.id,
              vertices: f.vertices.map(v => ({ x: Math.round(v.x), y: Math.round(v.y) })),
              outerEdges: f.outerEdges,
              addedRefs: caseExtraRefs[refKey] || [],
              removedRefs: caseRemovedRefs[refKey] || [],
              prompt: casePrompts[refKey] || '',
              layers: f.layers.map(l => {
                const lt = layerTransforms[l.id];
                const layerOut: any = { id: l.id, name: l.name, type: l.type, opacity: l.opacity, visible: l.visible, locked: l.locked || false, blendMode: l.blendMode || 'normal',
                  transform: lt ? { offsetX: lt.offsetX, offsetY: lt.offsetY, scaleX: lt.scaleX, scaleY: lt.scaleY } : undefined };
                // Balloon-specific fields
                if (l.type === 'balloon') {
                  layerOut.balloonStyle = l.balloonStyle || 'speech';
                  layerOut.balloonText = l.balloonText || '';
                  layerOut.balloonFontSize = l.balloonFontSize || 28;
                  layerOut.balloonTailTipX = l.balloonTailTipX || 0;
                  layerOut.balloonTailTipY = l.balloonTailTipY || 0;
                  layerOut.balloonTailWidth = l.balloonTailWidth || 10;
                }
                if (l.imageData && l.imageData.startsWith('data:')) {
                  const layerFile = `${seqFolder}/${l.name.replace(/[^a-zA-Z0-9]/g, '_')}.png`;
                  api.projectSaveFile(projectDir, layerFile, l.imageData);
                  layerOut.file = layerFile;
                } else if (l.imageData) {
                  layerOut.file = l.imageData;
                }
                return layerOut;
              }),
            };
            return frameOut;
          }),
        };
        api.projectSaveFile(projectDir, `storyboard/pages/${pageId}.json`, JSON.stringify(pageData, null, 2));
        return { file: `${pageId}.json`, format: page.format.name };
      }),
    })),
  };
  await api.projectSaveFile(projectDir, 'storyboard/storyboard.json', JSON.stringify(storyboardOut, null, 2));
}

async function loadProject() {
  if (!projectDir) return;
  const api = (window as any).electronAPI;
  if (!api?.projectLoadFile) return;
  api.bridgeSetProject?.(projectDir);

  const raw = await api.projectLoadFile(projectDir, 'scenario/scenario.json');
  if (raw) {
    scenarioData = JSON.parse(raw);
    activeChapterIdx = 0;
    activePageIdx = 0;
    activeSeqIdx = 0;
    renderScenarioTree();
    loadActiveSequence();
  }

  // Load storyboard
  const sbRaw = await api.projectLoadFile(projectDir, 'storyboard/storyboard.json');
  if (sbRaw) {
    try {
      const sb = JSON.parse(sbRaw);

      // Restore settings
      if (sb.settings) {
        formatSelect.value = sb.settings.defaultFormat || 'manga';
        gutter = sb.settings.gutter || 40;
        margin = sb.settings.margin || 100;
        gutterSlider.value = `${gutter}`;
        marginSlider.value = `${margin}`;
        gutterValue.textContent = `${gutter}`;
        marginValue.textContent = `${margin}`;
        const readOrd = document.getElementById('readingOrderSelect') as HTMLSelectElement;
        if (sb.settings.readingOrder) readOrd.value = sb.settings.readingOrder;
        if (sb.settings.fontFamily) { fontSelect.value = sb.settings.fontFamily; rs.fontFamily = sb.settings.fontFamily; }
        if (sb.settings.styleTags) { activeStyleTags.clear(); for (const t of sb.settings.styleTags) activeStyleTags.add(t); renderStyleTags(); }
      }

      // Restore chapters and pages
      storyboardChapters = [];
      for (const ch of sb.chapters || []) {
        const chapter: StoryboardChapter = { label: ch.label, pages: [] };

        for (const pageRef of ch.pages || []) {
          const pageRaw = await api.projectLoadFile(projectDir, `storyboard/pages/${pageRef.file}`);
          if (pageRaw) {
            const pd = JSON.parse(pageRaw);
            const fmt = PAGE_FORMATS[formatSelect.value] || { ...PAGE_FORMATS.manga, ...pd.format };
            const page = createPage(fmt, pd.margin || margin);
            page.frames = pd.frames.map((f: any) => ({
              id: f.id,
              vertices: f.vertices.map((v: any) => ({ x: v.x, y: v.y })),
              outerEdges: f.outerEdges || [],
              selected: false,
              layers: (f.layers || []).map((l: any) => ({
                id: l.id,
                name: l.name,
                type: l.type || 'empty',
                imageData: '', // loaded below
                _file: l.file || '', // temp: file path for loading
                opacity: l.opacity ?? 1,
                visible: l.visible ?? true,
                locked: l.locked || false,
                blendMode: l.blendMode || 'normal',
                _transform: l.transform || null,
                // Balloon fields
                balloonStyle: l.balloonStyle,
                balloonText: l.balloonText,
                balloonFontSize: l.balloonFontSize,
                balloonTailTipX: l.balloonTailTipX,
                balloonTailTipY: l.balloonTailTipY,
                balloonTailWidth: l.balloonTailWidth,
              })),
            }));

            // Load layer images from project files
            for (const frame of page.frames) {
              for (const layer of frame.layers) {
                const filePath = (layer as any)._file;
                if (filePath) {
                  try {
                    const imgData = await api.projectLoadFile(projectDir, filePath);
                    if (imgData) layer.imageData = imgData;
                  } catch { /* image missing, skip */ }
                  delete (layer as any)._file;
                }
                // Restore transform
                if ((layer as any)._transform) {
                  layerTransforms[layer.id] = (layer as any)._transform;
                  delete (layer as any)._transform;
                }
              }
            }

            // Restore ref overrides
            const ciLoad = sb.chapters.indexOf(ch);
            const piLoad = chapter.pages.length; // current page index
            const rtlLoad = fmt.readingOrder === 'rtl';
            const roLoad = computeReadingOrder(page.frames, rtlLoad);
            pd.frames.forEach((f: any, fi: number) => {
              const refKey = `${ciLoad}-${piLoad}-${roLoad[fi]}`;
              if (f.addedRefs?.length > 0) caseExtraRefs[refKey] = f.addedRefs;
              if (f.removedRefs?.length > 0) caseRemovedRefs[refKey] = f.removedRefs;
              if (f.prompt) casePrompts[refKey] = f.prompt;
            });

            chapter.pages.push(page);
          }
        }

        if (chapter.pages.length === 0) {
          chapter.pages.push(createPage(PAGE_FORMATS[formatSelect.value] || PAGE_FORMATS.manga, margin));
        }
        storyboardChapters.push(chapter);
      }

      if (storyboardChapters.length === 0) {
        storyboardChapters.push({ label: 'Chapter 1', pages: [createPage(PAGE_FORMATS.manga, margin)] });
      }

      currentChapterIdx = 0;
      syncPagesAlias();
      currentPageIdx = 0;

      // Fix duplicate frame IDs and sync the ID counter
      const allPages = storyboardChapters.flatMap(ch => ch.pages);
      syncIdCounter(allPages);

      resetView();
      updateAll();
      // Re-render after images finish loading
      setTimeout(() => updateAll(), 300);
    } catch (e) {
      console.warn('Storyboard load failed:', e);
    }
  }
}

// Ctrl+S to save
window.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.key === 's') {
    e.preventDefault();
    saveProject();
  }
}, true);

// ── AI Chat bar ──
const aiChatInput = document.getElementById('aiChatInput') as HTMLInputElement;
const aiChatSend = document.getElementById('aiChatSend')!;
const aiChatMessages = document.getElementById('aiChatMessages')!;
const aiChatContext = document.getElementById('aiChatContext')!;

// Show selected text as context
scenarioEditor?.addEventListener('mouseup', () => {
  const sel = scenarioEditor.value.substring(scenarioEditor.selectionStart, scenarioEditor.selectionEnd);
  if (sel.trim().length > 0) {
    aiChatContext.style.display = '';
    aiChatContext.textContent = `Editing: "${sel.trim().substring(0, 40)}${sel.trim().length > 40 ? '...' : ''}"`;
    aiChatContext.dataset.fullText = sel.trim();
    aiChatInput.placeholder = 'Describe the change to selected text...';
  } else {
    aiChatContext.style.display = 'none';
    delete aiChatContext.dataset.fullText;
    aiChatInput.placeholder = 'Chat with AI, or type /edit to modify the script...';
  }
});

const SCENARIO_RULES_EDIT = `You edit manga/webtoon scripts. You receive a script and a user request.

OUTPUT FORMAT: A JSON object with "find" and "replace" fields.
- "find": copy the EXACT text from the script that needs to change or be extended. Character for character.
- "replace": the full replacement including any new content.

RULES:
- Read the script carefully. Find the EXACT text the user is talking about.
- "find" must match the script EXACTLY or the edit will fail.
- For multiple changes, output a JSON array: [{"find":"...","replace":"..."},{"find":"...","replace":"..."}]
- When adding new content (like a new sequence), include the preceding sequence in "find" and output it unchanged in "replace" followed by the new content.
- Keep the script format: #char:Name, #env:Name, #prop:Name, #group:Name, > CHARACTER (mood): dialogue
- Write vivid, visual, manga-style content. Short and punchy.
- Output ONLY JSON. No explanation. No markdown.`;

const SCENARIO_RULES_CHAT = `You are an AI assistant for a manga/webtoon script editor called KEISHADAI.
Answer questions about the script, suggest improvements, discuss pacing, characters, and story.
Be concise and practical. This is manga — short, visual, punchy.
Use ONLY entities from the BIBLE section. Do NOT invent characters, places, or items.
Do NOT output JSON. Just plain conversational text.`;

function cleanEntityForContext(e: any): any {
  const copy = { ...e };
  delete copy.refImages; delete copy.avatarUrl; delete copy.bannerUrl;
  delete copy.images; delete copy.id; delete copy.type; delete copy.color;
  delete copy.colorPalette; delete copy.tags; delete copy.graphX; delete copy.graphY;
  return copy;
}

function parseAIChatMentions(text: string): { chapters: number[]; pages: number[]; entities: string[] } {
  const chapters: number[] = [];
  const pages: number[] = [];
  const entities: string[] = [];

  // @ch:N references
  const chMatches = text.matchAll(/@ch:(\d+)/g);
  for (const m of chMatches) chapters.push(parseInt(m[1]));

  // @pg: references — supports @pg:3, @pg:1-5 (range), @pg:1,3,5 (list)
  const pgMatches = text.matchAll(/@pg:([\d,\- ]+)/g);
  for (const m of pgMatches) {
    const spec = m[1].replace(/\s/g, '');
    for (const part of spec.split(',')) {
      if (part.includes('-')) {
        const [a, b] = part.split('-').map(Number);
        if (a && b) for (let i = Math.min(a, b); i <= Math.max(a, b); i++) pages.push(i);
      } else {
        const n = parseInt(part);
        if (n) pages.push(n);
      }
    }
  }

  // #Name or #char:Name style — extract entity names
  const hashMatches = text.matchAll(/#(?:char:|env:|prop:|group:)?([A-Z][A-Za-z0-9']*(?:[ \-][A-Z][A-Za-z0-9']*){0,2})\b/g);
  for (const m of hashMatches) entities.push(m[1].trim());

  return { chapters, pages, entities };
}

function buildSmartContext(userText: string, selectedContext?: string): string {
  const { chapters: refChapters, pages: refPages, entities: refEntities } = parseAIChatMentions(userText);

  const activeChapter = scenarioData.chapters[activeChapterIdx];
  if (!activeChapter) return userText;

  // Parse the chapter into pages
  const fullChapterText = activeChapter.pages.flatMap(p => p.sequences.map(s => s.text)).join('\n\n');
  const chapterPages = parseChapterPages(fullChapterText);

  let activeChapterText: string;

  if (refPages.length > 0) {
    // User specified pages — only include those
    const filtered = chapterPages.filter(p => refPages.includes(p.num));
    activeChapterText = filtered.map(p =>
      `@pg:${p.num} ${p.name}\n` + p.seqs.map(s =>
        `@seq:${s.num} ${s.name}\n${s.description}\n${s.dialogues.map(d => `> ${d}`).join('\n')}`
      ).join('\n\n')
    ).join('\n\n');
  } else if (chapterPages.length > 5) {
    // Large chapter, no page specified — default to current storyboard page
    const currentPgNum = currentPageIdx + 1;
    const currentPg = chapterPages.find(p => p.num === currentPgNum);
    if (currentPg) {
      activeChapterText = `@pg:${currentPg.num} ${currentPg.name}\n` + currentPg.seqs.map(s =>
        `@seq:${s.num} ${s.name}\n${s.description}\n${s.dialogues.map(d => `> ${d}`).join('\n')}`
      ).join('\n\n');
      activeChapterText += `\n\n(Showing page ${currentPgNum} of ${chapterPages.length}. Use @pg:N to target other pages.)`;
    } else {
      activeChapterText = fullChapterText;
    }
  } else {
    // Small chapter — send everything
    activeChapterText = fullChapterText;
  }

  // Add explicitly referenced chapters (if different from active)
  let extraChapters = '';
  for (const chNum of refChapters) {
    for (const ch of scenarioData.chapters) {
      const chText = ch.pages.flatMap(p => p.sequences.map(s => s.text)).join('\n\n');
      if (chText.includes(`@ch:${chNum}`) && chText !== fullChapterText) {
        extraChapters += `\n\n--- REFERENCED CHAPTER ${chNum} ---\n${chText}`;
      }
    }
  }

  // Combine all script text for entity detection
  const allScriptText = activeChapterText + extraChapters;

  // Build bible context — full data for entities in the prompt OR in the active chapter
  let bibleContext = '\nBIBLE:';
  const allEntities = allBibleEntities();
  const mentionedFull: string[] = [];
  const otherNames: string[] = [];

  for (const entity of allEntities) {
    // Explicitly mentioned in the user prompt
    const inPrompt = refEntities.some(name =>
      entity.name.toLowerCase() === name.toLowerCase()
    );
    // Referenced in the active chapter script (via #char:, #env: tags or raw name)
    const inScript = allScriptText.toLowerCase().includes(entity.name.toLowerCase());
    // Also check if the user's text mentions the entity name directly
    const inUserText = userText.toLowerCase().includes(entity.name.toLowerCase());

    if (inPrompt || inScript || inUserText) {
      mentionedFull.push(`\n[${entity.type.toUpperCase()}] ${entity.name}:\n${JSON.stringify(cleanEntityForContext(entity), null, 1)}`);
    } else {
      otherNames.push(`${entity.type}: ${entity.name}`);
    }
  }

  if (mentionedFull.length) bibleContext += '\n\nENTITIES (full data):' + mentionedFull.join('');
  if (otherNames.length) bibleContext += `\n\nOTHER ENTITIES (names only): ${otherNames.join(', ')}`;

  const chapterInfo = `ACTIVE CHAPTER: ${activeChapter?.label || 'Chapter ' + (activeChapterIdx + 1)}`;

  let prompt = `${bibleContext}\n\n${chapterInfo}\n\nSCRIPT:\n${activeChapterText}`;
  if (extraChapters) prompt += extraChapters;
  if (selectedContext) prompt += `\n\nSELECTED TEXT:\n${selectedContext}`;
  prompt += `\n\nUSER REQUEST: ${userText}`;

  return prompt;
}

function buildSmartPromptWithMode(userText: string, selectedContext: string | undefined, forceEdit: boolean): string {
  return buildSmartContext(userText, selectedContext);
}

let pendingAIDiff: { oldText: string; newText: string; start: number; end: number } | null = null;

async function sendAIChat() {
  const text = aiChatInput.value.trim();
  if (!text) return;

  const selectedContext = aiChatContext.dataset.fullText;
  const selStart = scenarioEditor.selectionStart;
  const selEnd = scenarioEditor.selectionEnd;

  // Detect /edit command
  const isEditCommand = text.startsWith('/edit ');
  const cleanText = isEditCommand ? text.slice(6).trim() : text;
  const forceEdit = isEditCommand || !!(selectedContext && selStart !== selEnd);

  const prompt = buildSmartPromptWithMode(cleanText, selectedContext, forceEdit);

  // User message — highlight @pg:, @ch:, and #entity mentions
  const highlightMentions = (s: string) => escapeHtml(s)
    .replace(/@pg:([\d,\-\s]+)/g, '<span class="ai-mention ai-mention-pg">@pg:$1</span>')
    .replace(/@ch:(\d+)/g, '<span class="ai-mention ai-mention-ch">@ch:$1</span>')
    .replace(/@seq:(\d+)/g, '<span class="ai-mention ai-mention-seq">@seq:$1</span>')
    .replace(/#(?:char:|env:|prop:|group:)?([A-Z][A-Za-z0-9&#39;]*(?:[ \-][A-Z][A-Za-z0-9&#39;]*){0,2})/g,
      '<span class="ai-mention ai-mention-entity">#$1</span>');

  const userDiv = document.createElement('div');
  userDiv.className = 'ai-msg ai-msg-user';
  userDiv.innerHTML = isEditCommand
    ? `<span style="color:var(--accent);font-weight:700;">/edit</span> ${highlightMentions(cleanText)}`
    : highlightMentions(text);
  aiChatMessages.appendChild(userDiv);

  // Loading
  const loadDiv = document.createElement('div');
  loadDiv.className = 'ai-msg ai-msg-loading';
  loadDiv.textContent = 'Thinking...';
  aiChatMessages.appendChild(loadDiv);
  aiChatMessages.scrollTop = aiChatMessages.scrollHeight;

  aiChatInput.value = '';

  try {
    const rules = forceEdit ? SCENARIO_RULES_EDIT : SCENARIO_RULES_CHAT;
    const res = await aiChat(prompt, rules, 2048, forceEdit ? 0.3 : 0.85);
    loadDiv.remove();

    const suggestion = res.content.trim();

    // Try to parse as JSON edit response (single object or array)
    let edits: { find: string; replace: string }[] = [];
    try {
      let jsonStr = suggestion.trim();
      const arrayMatch = jsonStr.match(/\[[\s\S]*\]/);
      const objMatch = jsonStr.match(/\{[\s\S]*\}/);
      let raw = arrayMatch ? arrayMatch[0] : objMatch ? objMatch[0] : null;
      if (raw) {
        // Fix common AI issues: real newlines inside JSON strings → \n
        // Replace actual newlines between quotes with \n escape
        raw = raw.replace(/"((?:[^"\\]|\\.)*)"/g, (match) => {
          return match.replace(/\n/g, '\\n');
        });

        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0 && parsed[0]?.find) {
          edits = parsed;
        } else if (parsed.find && parsed.replace !== undefined) {
          edits = [parsed];
        }
      }
    } catch (err) {
      console.warn('AI JSON parse failed:', err, suggestion.substring(0, 300));

      // Last resort: try to extract find/replace with regex
      const findMatch = suggestion.match(/"find"\s*:\s*"([\s\S]*?)"\s*,\s*"replace"\s*:\s*"([\s\S]*?)"\s*[}\]]/);
      if (findMatch) {
        edits = [{ find: findMatch[1].replace(/\\n/g, '\n'), replace: findMatch[2].replace(/\\n/g, '\n') }];
      }
    }

    if (edits.length > 0) {
      // EDIT MODE — show each edit as a separate diff
      const editorText = scenarioEditor.value;

      for (const edit of edits) {
        let matchStart = editorText.indexOf(edit.find);
        let matchEnd = matchStart >= 0 ? matchStart + edit.find.length : -1;

        // If exact match fails, try line-by-line: find the last few lines of "find" in the editor
        if (matchStart === -1) {
          // Try matching the first significant line of the find text
          const findLines = edit.find.split('\n').filter(l => l.trim().length > 5);
          for (const line of findLines) {
            const lineIdx = editorText.indexOf(line.trim());
            if (lineIdx >= 0) {
              // Found a line — expand to cover the full find region
              matchStart = lineIdx;
              // Find the end by looking for the last line
              const lastLine = findLines[findLines.length - 1].trim();
              const lastIdx = editorText.indexOf(lastLine, matchStart);
              matchEnd = lastIdx >= 0 ? lastIdx + lastLine.length : matchStart + edit.find.length;
              break;
            }
          }
        }

        // Still no match — try normalized whitespace
        if (matchStart === -1) {
          const normalFind = edit.find.replace(/\s+/g, ' ').trim();
          const normalEditor = editorText.replace(/\s+/g, ' ');
          const fuzzyIdx = normalEditor.indexOf(normalFind);
          if (fuzzyIdx >= 0) {
            // Map back to original text position
            let origPos = 0, normPos = 0;
            while (normPos < fuzzyIdx && origPos < editorText.length) {
              if (/\s/.test(editorText[origPos]) && (origPos === 0 || /\s/.test(editorText[origPos - 1]))) {
                origPos++;
              } else {
                origPos++;
                normPos++;
              }
            }
            matchStart = origPos;
            matchEnd = matchStart + edit.find.length;
          }
        }

        if (matchStart === -1) {
          const aiDiv = document.createElement('div');
          aiDiv.className = 'ai-msg ai-msg-ai';
          aiDiv.textContent = `Could not locate the text to edit. Suggestion:\n${edit.replace}`;
          aiChatMessages.appendChild(aiDiv);
          continue;
        }

        // Use original editor text for the old display
        const actualOld = editorText.substring(matchStart, matchEnd);

        pendingAIDiff = { oldText: actualOld, newText: edit.replace, start: matchStart, end: matchEnd };
        showAIDiff(actualOld, edit.replace, text, matchStart, matchEnd);
      }
    } else if (selectedContext && selStart !== selEnd) {
      // Selection mode — treat entire response as replacement
      pendingAIDiff = { oldText: selectedContext, newText: suggestion, start: selStart, end: selEnd };
      showAIDiff(selectedContext, suggestion, text, selStart, selEnd);
    } else {
      // CHAT MODE — render markdown
      const aiDiv = document.createElement('div');
      aiDiv.className = 'ai-msg ai-msg-ai ai-msg-markdown';
      aiDiv.innerHTML = renderChatMarkdown(suggestion);
      aiChatMessages.appendChild(aiDiv);
    }
  } catch {
    loadDiv.textContent = 'AI offline — start server with: python3 ai/server.py';
    loadDiv.className = 'ai-msg ai-msg-ai';
  }

  aiChatMessages.scrollTop = aiChatMessages.scrollHeight;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function renderChatMarkdown(text: string): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const lines = text.split('\n');
  let html = '';
  let inList = false;

  for (let line of lines) {
    line = esc(line);

    // Headers
    if (line.startsWith('### ')) { if (inList) { html += '</ul>'; inList = false; } html += `<h4>${line.slice(4)}</h4>`; continue; }
    if (line.startsWith('## ')) { if (inList) { html += '</ul>'; inList = false; } html += `<h3>${line.slice(3)}</h3>`; continue; }
    if (line.startsWith('# ')) { if (inList) { html += '</ul>'; inList = false; } html += `<h2>${line.slice(2)}</h2>`; continue; }

    // Bullet list
    if (/^\*\s/.test(line) || /^-\s/.test(line)) {
      if (!inList) { html += '<ul>'; inList = true; }
      html += `<li>${inlineMd(line.slice(2))}</li>`;
      continue;
    }
    // Numbered list
    if (/^\d+\.\s/.test(line)) {
      if (!inList) { html += '<ol>'; inList = true; }
      html += `<li>${inlineMd(line.replace(/^\d+\.\s/, ''))}</li>`;
      continue;
    }

    if (inList) { html += inList ? '</ul>' : '</ol>'; inList = false; }

    // Empty line
    if (line.trim() === '') { html += '<br>'; continue; }

    // Paragraph
    html += `<p>${inlineMd(line)}</p>`;
  }
  if (inList) html += '</ul>';
  return html;
}

function inlineMd(text: string): string {
  // Code
  text = text.replace(/`([^`]+)`/g, '<code>$1</code>');
  // Bold
  text = text.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  // Italic
  text = text.replace(/\*(.+?)\*/g, '<em>$1</em>');
  return text;
}

function showAIDiff(oldText: string, newText: string, originalPrompt: string, selStart: number, selEnd: number) {
  // Find the common prefix between old and new to only show what actually changed
  let commonLen = 0;
  const minLen = Math.min(oldText.length, newText.length);
  while (commonLen < minLen && oldText[commonLen] === newText[commonLen]) commonLen++;
  // Snap to last newline to keep clean line breaks
  const snap = oldText.lastIndexOf('\n', commonLen);
  if (snap > commonLen - 50 && snap > 0) commonLen = snap + 1;

  const oldUnique = oldText.substring(commonLen).trim();
  const newUnique = newText.substring(commonLen).trim();

  let diffHtml = '';
  if (oldUnique && newUnique) {
    // Both have unique parts — show changed + added
    diffHtml = `<div class="ai-diff-old-block">${escapeHtml(oldUnique)}</div><div class="ai-diff-new-block">${escapeHtml(newUnique)}</div>`;
  } else if (!oldUnique && newUnique) {
    // Pure addition — only show green
    diffHtml = `<div class="ai-diff-new-block">${escapeHtml(newUnique)}</div>`;
  } else if (oldUnique && !newUnique) {
    // Pure deletion — only show red
    diffHtml = `<div class="ai-diff-old-block">${escapeHtml(oldUnique)}</div>`;
  } else {
    // Identical — show as-is
    diffHtml = `<div class="ai-diff-old-block">${escapeHtml(oldText)}</div><div class="ai-diff-new-block">${escapeHtml(newText)}</div>`;
  }

  // Show context line if there was a common prefix
  const contextLine = commonLen > 0 ? `<div class="ai-diff-context-line">${escapeHtml(oldText.substring(Math.max(0, commonLen - 60), commonLen).trim())}</div>` : '';

  const diffDiv = document.createElement('div');
  diffDiv.className = 'ai-msg ai-msg-diff';
  diffDiv.innerHTML = `
    <div class="ai-diff-inline">
      ${contextLine}
      ${diffHtml}
    </div>
    <div class="ai-diff-actions">
      <button class="ai-diff-btn ai-diff-accept" title="Accept">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
      </button>
      <button class="ai-diff-btn ai-diff-reject" title="Reject">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>
      <button class="ai-diff-btn ai-diff-redo" title="Regenerate">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
      </button>
    </div>`;
  aiChatMessages.appendChild(diffDiv);
  aiChatMessages.scrollTop = aiChatMessages.scrollHeight;

  diffDiv.querySelector('.ai-diff-accept')!.addEventListener('click', () => {
    if (!pendingAIDiff) return;
    const editorText = scenarioEditor.value;
    const insertStart = pendingAIDiff.start;
    setEditorText(editorText.substring(0, insertStart) + pendingAIDiff.newText + editorText.substring(pendingAIDiff.end));

    const lineNum = getLineNumber(insertStart);

    saveActiveSequence();
    updateEditorHighlight();
    updateScenarioStats();
    dirtyScenario = true;
    showSaveButton();

    diffDiv.innerHTML = `<span style="color:#22cc66;font-size:11px;">Applied at line ${lineNum}</span>`;
    pendingAIDiff = null;
  });

  diffDiv.querySelector('.ai-diff-reject')!.addEventListener('click', () => {
    diffDiv.innerHTML = '<span style="color:var(--text-3);font-size:11px;">Discarded</span>';
    pendingAIDiff = null;
  });

  diffDiv.querySelector('.ai-diff-redo')!.addEventListener('click', () => {
    diffDiv.remove();
    pendingAIDiff = null;
    aiChatInput.value = originalPrompt;
    if (selStart !== selEnd) {
      scenarioEditor.selectionStart = selStart;
      scenarioEditor.selectionEnd = selEnd;
    }
    sendAIChat();
  });
}

aiChatSend.addEventListener('click', sendAIChat);
aiChatInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendAIChat();
  }
});

// Visual feedback when typing /edit
aiChatInput.addEventListener('input', () => {
  aiChatInput.classList.toggle('edit-mode', aiChatInput.value.startsWith('/edit'));
});

const aiDot = document.getElementById('aiDot')!;

async function checkAI() {
  const online = await aiHealthCheck();
  aiDot.className = `ai-dot ${online ? 'online' : 'offline'}`;
}

// Check on startup then every 10s
checkAI();
setInterval(checkAI, 10000);

// ── Unsaved changes modal ──
const unsavedModal = document.getElementById('unsavedModal')!;
const unsavedChangesList = document.getElementById('unsavedChangesList')!;
let unsavedResolve: ((action: 'save' | 'discard' | 'cancel') => void) | null = null;

function showUnsavedModal(): Promise<'save' | 'discard' | 'cancel'> {
  const changes = getChangedSections();
  unsavedChangesList.innerHTML = changes.map(c => `<li>${c}</li>`).join('');
  unsavedModal.style.display = 'flex';
  return new Promise(resolve => { unsavedResolve = resolve; });
}

document.getElementById('unsavedSave')?.addEventListener('click', () => {
  unsavedModal.style.display = 'none';
  unsavedResolve?.('save');
});
document.getElementById('unsavedDiscard')?.addEventListener('click', () => {
  unsavedModal.style.display = 'none';
  unsavedResolve?.('discard');
});
document.getElementById('unsavedCancel')?.addEventListener('click', () => {
  unsavedModal.style.display = 'none';
  unsavedResolve?.('cancel');
});

// Intercept window close
window.addEventListener('beforeunload', (e) => {
  if (isDirty()) {
    e.preventDefault();
    e.returnValue = '';
  }
});

// ── Bible system ──
import {
  BibleData, BibleEntity, CharacterEntity, EnvironmentEntity, PropEntity, GroupEntity,
  createBibleData, createTemplateBible, parseBibleJson, createCharacter, createEnvironment, createProp, createGroup,
} from './bible';

let bibleData: BibleData = createBibleData();

// ── Dirty tracking ──
let dirtyBible = false;
let dirtyScenario = false;
let dirtyStoryboard = false;
let savedBibleSnapshot = '';
let savedScenarioSnapshot = '';

const floatingActionBar = document.getElementById('floatingActionBar')!;
const floatingSaveBtn = document.getElementById('floatingSaveBtn')!;
const floatingSaveLabel = document.getElementById('floatingSaveLabel')!;

function showSaveButton() {
  floatingActionBar.style.display = 'flex';
}

function hideSaveButton() {
  floatingActionBar.style.display = 'none';
}

function markBibleDirty() {
  dirtyBible = true;
  showSaveButton();
}

function markBibleClean() {
  dirtyBible = false;
  savedBibleSnapshot = JSON.stringify(bibleData);
  if (!isDirty()) hideSaveButton();
}

function snapshotState() {
  savedBibleSnapshot = JSON.stringify(bibleData);
  savedScenarioSnapshot = JSON.stringify(scenarioData);
  dirtyBible = false;
  dirtyScenario = false;
  dirtyStoryboard = false;
}

function getChangedSections(): string[] {
  const changed: string[] = [];
  if (JSON.stringify(bibleData) !== savedBibleSnapshot) changed.push('Bible — characters, environments, props, groups');
  if (JSON.stringify(scenarioData) !== savedScenarioSnapshot) changed.push('Scenario — script and chapter structure');
  if (dirtyStoryboard) changed.push('Storyboard — pages and panel layouts');
  return changed;
}

function isDirty(): boolean {
  return getChangedSections().length > 0;
}

const bibleTree = document.getElementById('bibleTree')!;
const bibleCardsArea = document.getElementById('bibleCardsArea')!;

function allBibleEntities(): BibleEntity[] {
  return [
    ...bibleData.characters,
    ...bibleData.environments,
    ...bibleData.props,
    ...bibleData.groups,
  ];
}

const TYPE_COLORS: Record<string, string> = {
  character: '#4ea8ff', environment: '#22cc66', prop: '#ffaa33', group: '#ff7b96',
};



function renderBibleTree() {
  bibleTree.innerHTML = '';
  const sections: { label: string; icon: string; items: BibleEntity[] }[] = [
    { label: 'Characters', icon: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>', items: bibleData.characters },
    { label: 'Environments', icon: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>', items: bibleData.environments },
    { label: 'Props', icon: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/></svg>', items: bibleData.props },
    { label: 'Groups', icon: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>', items: bibleData.groups },
  ];

  for (const sec of sections) {
    const div = document.createElement('div');
    div.className = 'bible-tree-section';
    div.innerHTML = `<div class="bible-tree-header">${sec.icon} ${sec.label}</div>`;
    for (const entity of sec.items) {
      const item = document.createElement('div');
      item.className = 'bible-tree-item';
      item.textContent = entity.name;
      item.addEventListener('click', () => openBibleCard(entity));
      div.appendChild(item);
    }
    bibleTree.appendChild(div);
  }
}

/** Generate HTML for a single bible card (grid view). Reused in bible grid + case refs. */
function renderBibleCardHTML(entity: BibleEntity, options?: { showDelete?: boolean }): string {
  const showDelete = options?.showDelete ?? true;
  const color = TYPE_COLORS[entity.type];
  const initial = entity.name.charAt(0).toUpperCase();
  const avatarUrl = (entity as any).avatarUrl || '';
  let sub = '';
  if (entity.type === 'character') sub = (entity as CharacterEntity).role || (entity as CharacterEntity).age;
  else if (entity.type === 'environment') sub = (entity as EnvironmentEntity).mood;
  else if (entity.type === 'prop') sub = (entity as PropEntity).description?.substring(0, 30) || '';
  else if (entity.type === 'group') sub = `${(entity as GroupEntity).members.length} members`;

  const refs: { url: string; label: string }[] = [];
  if (avatarUrl) refs.push({ url: avatarUrl, label: 'Avatar' });
  for (const r of ((entity as any).refImages || [])) refs.push({ url: r.url, label: r.label });

  let carouselHtml = '';
  if (refs.length > 0) {
    carouselHtml = `<div class="bible-card-carousel" data-card-id="${entity.id}">`;
    for (const r of refs) carouselHtml += `<img src="${r.url}" alt="${r.label}">`;
    carouselHtml += '</div>';
    if (refs.length > 1) {
      carouselHtml += `<button class="bible-card-arrow bible-card-arrow-left" data-dir="-1" data-card-id="${entity.id}">‹</button>`;
      carouselHtml += `<button class="bible-card-arrow bible-card-arrow-right" data-dir="1" data-card-id="${entity.id}">›</button>`;
      carouselHtml += `<div class="bible-card-dots" data-card-id="${entity.id}">`;
      refs.forEach((_, i) => carouselHtml += `<div class="bible-card-dot${i === 0 ? ' active' : ''}"></div>`);
      carouselHtml += '</div>';
    }
  } else {
    carouselHtml = `<div class="bible-card-carousel"><div class="bible-card-carousel-placeholder">${initial}</div></div>`;
  }

  const palette: string[] = (entity as any).colorPalette || [];
  let paletteDots = '';
  if (palette.length > 0) {
    paletteDots = '<div class="bible-card-palette-dots">';
    for (const c of palette) paletteDots += `<span class="bible-card-palette-dot" style="background:${c}"></span>`;
    paletteDots += '</div>';
  }

  let brief = '';
  if (entity.type === 'character') { const c = entity as CharacterEntity; brief = c.personality || c.backstory || ''; }
  else if (entity.type === 'environment') brief = (entity as EnvironmentEntity).description || '';
  else if (entity.type === 'prop') brief = (entity as PropEntity).description || '';
  else if (entity.type === 'group') brief = (entity as GroupEntity).description || '';

  let metaHtml = '';
  if (entity.type === 'character') {
    const c = entity as CharacterEntity;
    const tags: string[] = [];
    if (c.age) tags.push(c.age);
    if (c.gender) tags.push(c.gender);
    if (c.appearance?.build) tags.push(c.appearance.build.substring(0, 40));
    const relNames = c.relationships?.map(r => r.name).join(', ') || '';
    metaHtml = `<div class="bible-card-meta">
      <div class="bible-card-meta-tags">${tags.map(t => `<span class="bible-card-meta-tag">${t}</span>`).join('')}</div>
      ${c.abilities ? `<div class="bible-card-meta-row"><span class="bible-card-meta-label">Abilities</span><span class="bible-card-meta-value">${c.abilities.substring(0, 80)}${c.abilities.length > 80 ? '…' : ''}</span></div>` : ''}
      ${relNames ? `<div class="bible-card-meta-row"><span class="bible-card-meta-label">Relations</span><span class="bible-card-meta-value">${relNames}</span></div>` : ''}
    </div>`;
  } else if (entity.type === 'environment') {
    const e = entity as EnvironmentEntity;
    const tags: string[] = [];
    if (e.mood) tags.push(e.mood.substring(0, 30));
    if (e.timeOfDay) tags.push(e.timeOfDay);
    if (e.lighting) tags.push(e.lighting.substring(0, 40));
    metaHtml = `<div class="bible-card-meta">
      <div class="bible-card-meta-tags">${tags.map(t => `<span class="bible-card-meta-tag">${t}</span>`).join('')}</div>
      ${e.details ? `<div class="bible-card-meta-row"><span class="bible-card-meta-label">Details</span><span class="bible-card-meta-value">${e.details.substring(0, 100)}${e.details.length > 100 ? '…' : ''}</span></div>` : ''}
    </div>`;
  } else if (entity.type === 'prop') {
    const p = entity as PropEntity;
    metaHtml = `<div class="bible-card-meta">
      ${p.significance ? `<div class="bible-card-meta-row"><span class="bible-card-meta-label">Significance</span><span class="bible-card-meta-value">${p.significance.substring(0, 100)}${p.significance.length > 100 ? '…' : ''}</span></div>` : ''}
    </div>`;
  } else if (entity.type === 'group') {
    const g = entity as GroupEntity;
    const members = g.members?.join(', ') || '';
    metaHtml = `<div class="bible-card-meta">
      ${members ? `<div class="bible-card-meta-row"><span class="bible-card-meta-label">Members</span><span class="bible-card-meta-value">${members}</span></div>` : ''}
      ${g.goals ? `<div class="bible-card-meta-row"><span class="bible-card-meta-label">Goals</span><span class="bible-card-meta-value">${g.goals.substring(0, 100)}${g.goals.length > 100 ? '…' : ''}</span></div>` : ''}
    </div>`;
  }

  const deleteBtn = showDelete ? `<button class="bible-card-delete" data-delete-id="${entity.id}" title="Delete">
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
  </button>` : '';

  return `<div class="bible-card" data-id="${entity.id}">
    <div class="bible-card-carousel-wrap">${carouselHtml}</div>
    <div class="bible-card-overlay">
      <div class="bible-card-top-row">
        <span class="bible-card-type-badge" style="background:${color}20;color:${color};border-color:${color}40">${entity.type}</span>
        ${deleteBtn}
      </div>
      <div class="bible-card-bottom">
        ${paletteDots}
        <div class="bible-card-name">${entity.name}</div>
        ${sub ? `<div class="bible-card-role">${sub}</div>` : ''}
        ${brief ? `<div class="bible-card-brief">${brief}</div>` : ''}
      </div>
    </div>
    ${metaHtml}
  </div>`;
}

function renderBibleCardGrid() {
  renderBibleTree();

  const all = allBibleEntities();
  if (all.length === 0) {
    bibleCardsArea.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;color:var(--text-3);font-size:12px;">Add characters, environments, props or groups below</div>';
    return;
  }

  const filterEntity = (e: BibleEntity) => {
    if (!bibleSearchQuery) return true;
    return deepSearchEntity(e, bibleSearchQuery).matched;
  };

  const sections: { label: string; color: string; items: BibleEntity[] }[] = [
    { label: 'Characters', color: '#4ea8ff', items: bibleData.characters.filter(filterEntity) },
    { label: 'Environments', color: '#22cc66', items: bibleData.environments.filter(filterEntity) },
    { label: 'Props', color: '#ffaa33', items: bibleData.props.filter(filterEntity) },
    { label: 'Groups', color: '#ff7b96', items: bibleData.groups.filter(filterEntity) },
  ];

  let html = '';
  for (const sec of sections) {
    if (sec.items.length === 0) continue;
    html += `<div class="bible-section-header">
      <h2 class="bible-section-title" style="color:${sec.color}">${sec.label}</h2>
      <span class="bible-section-count">${sec.items.length}</span>
    </div><div class="bible-card-grid${bibleViewMode === 'list' ? ' list-view' : ''}">`;
    for (const entity of sec.items) {
      html += renderBibleCardHTML(entity);
    }
    html += '</div>';
  }
  bibleCardsArea.innerHTML = html;

  // Wire card clicks (but not on arrows or delete)
  bibleCardsArea.querySelectorAll('.bible-card').forEach(card => {
    card.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('.bible-card-arrow')) return;
      if ((e.target as HTMLElement).closest('.bible-card-delete')) return;
      const id = parseInt((card as HTMLElement).dataset.id!);
      const entity = allBibleEntities().find(e => e.id === id);
      if (entity) openBibleCard(entity);
    });
  });

  // Wire card delete buttons
  bibleCardsArea.querySelectorAll('.bible-card-delete').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = parseInt((btn as HTMLElement).dataset.deleteId!);
      const entity = allBibleEntities().find(e => e.id === id);
      if (!entity) return;
      if (!confirm(`Delete "${entity.name}"?`)) return;
      if (entity.type === 'character') bibleData.characters = bibleData.characters.filter(c => c.id !== id);
      else if (entity.type === 'environment') bibleData.environments = bibleData.environments.filter(e => e.id !== id);
      else if (entity.type === 'prop') bibleData.props = bibleData.props.filter(p => p.id !== id);
      else if (entity.type === 'group') bibleData.groups = bibleData.groups.filter(f => f.id !== id);
      markBibleDirty();
      renderBibleCardGrid();
    });
  });

  // Wire carousel arrows
  bibleCardsArea.querySelectorAll('.bible-card-arrow').forEach(arrow => {
    arrow.addEventListener('click', (e) => {
      e.stopPropagation();
      const dir = parseInt((arrow as HTMLElement).dataset.dir!);
      const cardId = (arrow as HTMLElement).dataset.cardId!;
      const carousel = bibleCardsArea.querySelector(`.bible-card-carousel[data-card-id="${cardId}"]`) as HTMLElement;
      if (!carousel) return;
      const imgCount = carousel.querySelectorAll('img').length;
      let current = parseInt(carousel.dataset.idx || '0');
      current = (current + dir + imgCount) % imgCount;
      carousel.dataset.idx = `${current}`;
      carousel.style.transform = `translateX(-${current * 100}%)`;
      // Update dots
      const dots = bibleCardsArea.querySelectorAll(`.bible-card-dots[data-card-id="${cardId}"] .bible-card-dot`);
      dots.forEach((d, i) => d.classList.toggle('active', i === current));
    });
  });

  // Auto-slide on hover
  bibleCardsArea.querySelectorAll('.bible-card').forEach(card => {
    let interval: number | null = null;
    const carousel = card.querySelector('.bible-card-carousel') as HTMLElement;
    if (!carousel) return;
    const imgCount = carousel.querySelectorAll('img').length;
    if (imgCount <= 1) return;
    const cardId = carousel.dataset.cardId;

    card.addEventListener('mouseenter', () => {
      interval = window.setInterval(() => {
        let current = parseInt(carousel.dataset.idx || '0');
        current = (current + 1) % imgCount;
        carousel.dataset.idx = `${current}`;
        carousel.style.transform = `translateX(-${current * 100}%)`;
        const dots = bibleCardsArea.querySelectorAll(`.bible-card-dots[data-card-id="${cardId}"] .bible-card-dot`);
        dots.forEach((d, i) => d.classList.toggle('active', i === current));
      }, 2000);
    });

    card.addEventListener('mouseleave', () => {
      if (interval) { clearInterval(interval); interval = null; }
    });
  });
}

function openBibleCard(entity: BibleEntity) {
  const color = TYPE_COLORS[entity.type];
  const initial = entity.name.charAt(0).toUpperCase();

  // Helpers
  const chip = (label: string, value: string, key: string, ph = '') =>
    `<div class="bp-chip"><span class="bp-chip-label">${label}</span><span class="bp-chip-value" contenteditable="true" data-key="${key}" data-ph="${ph}">${value || ''}</span></div>`;

  const textBlock = (value: string, key: string, ph = '') =>
    `<div class="bp-text" contenteditable="true" data-key="${key}" data-ph="${ph}">${value || ''}</div>`;

  const renderRefBoard = (images: { id: number; url: string; label: string; category: string }[]) => {
    let html = '<div class="bible-ref-board">';
    for (const img of images) {
      html += `<div class="bible-ref-img" data-img-id="${img.id}">
        <img src="${img.url}" alt="${img.label}">
        <div class="bible-ref-overlay">
          <span class="bible-ref-label">${img.label || img.category}</span>
          <button class="bible-ref-delete" data-delete-id="${img.id}" title="Delete">×</button>
        </div>
      </div>`;
    }
    html += `<div class="bible-dropzone" data-action="add-ref">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
      Drop or click
    </div>`;
    html += '</div>';
    return html;
  };

  const renderPalette = (colors: string[]) => {
    let html = '<div class="bible-palette">';
    colors.forEach((c, i) => {
      html += `<div class="bible-swatch" style="background:${c}" data-idx="${i}" title="${c}"></div>`;
    });
    html += `<div class="bible-swatch-add" data-action="add-color" title="Add color">+</div>`;
    html += '<input type="color" class="bible-palette-input" data-action="color-picker">';
    html += '</div>';
    return html;
  };

  let sections = '';

  if (entity.type === 'character') {
    const c = entity as CharacterEntity;

    // Outfits
    let outfitHtml = '<div class="bp-outfits">';
    c.outfits.forEach((o, i) => {
      outfitHtml += `<div class="bp-outfit">
        <div class="bp-outfit-name" contenteditable="true" data-outfit-idx="${i}" data-outfit-field="name">${o.name}</div>
        <div class="bp-outfit-desc" contenteditable="true" data-outfit-idx="${i}" data-outfit-field="description">${o.description || ''}</div>
      </div>`;
    });
    outfitHtml += `<button class="bp-add-btn" data-action="add-outfit">+ Outfit</button></div>`;

    // Relationships
    let relHtml = '<div class="bp-rels">';
    c.relationships.forEach((r, i) => {
      relHtml += `<div class="bp-rel">
        <span class="bp-rel-name" contenteditable="true" data-rel-idx="${i}" data-rel-field="name">${r.name}</span>
        <span class="bp-rel-desc" contenteditable="true" data-rel-idx="${i}" data-rel-field="relation">${r.relation}</span>
      </div>`;
    });
    relHtml += `<button class="bp-add-btn" data-action="add-relationship">+ Relationship</button></div>`;

    sections = `
      <div class="bp-block">
        <div class="bp-block-title">References</div>
        ${renderRefBoard(c.refImages)}
      </div>
      <div class="bp-block">
        <div class="bp-block-title">Palette</div>
        ${renderPalette(c.colorPalette)}
      </div>
      <div class="bp-block">
        <div class="bp-chips">
          ${chip('Age', c.age, 'age', 'Age')}
          ${chip('Gender', c.gender, 'gender', 'Gender')}
          ${chip('Height', c.appearance.height, 'appearance.height', 'Height')}
          ${chip('Build', c.appearance.build, 'appearance.build', 'Build')}
          ${chip('Role', c.role, 'role', 'Role')}
          ${chip('Aliases', c.aliases.join(', '), 'aliases', 'Other names')}
          ${chip('Tags', (c as any).tags?.join(', ') || '', 'tags', 'Tags')}
        </div>
      </div>
      <div class="bp-block">
        <div class="bp-block-title">Appearance</div>
        <div class="bp-chips">
          ${chip('Hair', c.appearance.hair, 'appearance.hair', 'Hair')}
          ${chip('Eyes', c.appearance.eyes, 'appearance.eyes', 'Eyes')}
          ${chip('Face', c.appearance.face, 'appearance.face', 'Face')}
          ${chip('Skin', c.appearance.skin, 'appearance.skin', 'Skin')}
        </div>
        ${textBlock(c.appearance.distinguishing, 'appearance.distinguishing', 'Scars, tattoos, distinguishing marks...')}
      </div>
      <div class="bp-block">
        <div class="bp-block-title">Outfits</div>
        ${outfitHtml}
      </div>
      <div class="bp-block">
        <div class="bp-block-title">Personality</div>
        ${textBlock(c.personality, 'personality', 'Core traits, behavior patterns...')}
      </div>
      <div class="bp-block">
        <div class="bp-block-title">Speech</div>
        ${textBlock(c.speechStyle, 'speechStyle', 'How they talk, verbal tics...')}
      </div>
      <div class="bp-block">
        <div class="bp-block-title">Abilities</div>
        ${textBlock(c.abilities, 'abilities', 'Skills, powers, expertise...')}
      </div>
      <div class="bp-block">
        <div class="bp-block-title">Relationships</div>
        ${relHtml}
      </div>
      <div class="bp-block">
        <div class="bp-block-title">Backstory</div>
        ${textBlock(c.backstory, 'backstory', 'Their history and motivations...')}
      </div>
      <div class="bp-block">
        <div class="bp-block-title">Notes</div>
        ${textBlock(c.notes, 'notes', 'Drawing notes, visual direction...')}
      </div>`;
  } else if (entity.type === 'environment') {
    const e = entity as EnvironmentEntity;
    sections = `
      <div class="bp-block">
        <div class="bp-block-title">References</div>
        ${renderRefBoard(e.refImages)}
      </div>
      <div class="bp-block">
        <div class="bp-block-title">Palette</div>
        ${renderPalette(e.colorPalette)}
      </div>
      <div class="bp-block">
        <div class="bp-chips">
          ${chip('Mood', e.mood, 'mood', 'Mood')}
          ${chip('Time', e.timeOfDay, 'timeOfDay', 'Time of day')}
          ${chip('Weather', e.weather, 'weather', 'Weather')}
          ${chip('Lighting', e.lighting, 'lighting', 'Lighting')}
        </div>
      </div>
      <div class="bp-block">
        <div class="bp-block-title">Description</div>
        ${textBlock(e.description, 'description', 'What is this place?')}
      </div>
      <div class="bp-block">
        <div class="bp-block-title">Details</div>
        ${textBlock(e.details, 'details', 'Furniture, objects, textures...')}
      </div>
      <div class="bp-block">
        <div class="bp-block-title">Notes</div>
        ${textBlock(e.notes, 'notes', 'Drawing direction...')}
      </div>`;
  } else if (entity.type === 'prop') {
    const p = entity as PropEntity;
    sections = `
      <div class="bp-block">
        <div class="bp-block-title">References</div>
        ${renderRefBoard(p.refImages)}
      </div>
      <div class="bp-block">
        <div class="bp-block-title">Palette</div>
        ${renderPalette(p.colorPalette)}
      </div>
      <div class="bp-block">
        <div class="bp-block-title">Description</div>
        ${textBlock(p.description, 'description', 'What it looks like')}
      </div>
      <div class="bp-block">
        <div class="bp-block-title">Significance</div>
        ${textBlock(p.significance, 'significance', 'Why it matters to the story')}
      </div>
      <div class="bp-block">
        <div class="bp-block-title">Notes</div>
        ${textBlock(p.notes, 'notes', 'Drawing direction...')}
      </div>`;
  } else if (entity.type === 'group') {
    const fa = entity as GroupEntity;
    sections = `
      <div class="bp-block">
        <div class="bp-block-title">References</div>
        ${renderRefBoard(fa.refImages)}
      </div>
      <div class="bp-block">
        <div class="bp-block-title">Palette</div>
        ${renderPalette(fa.colorPalette)}
      </div>
      <div class="bp-block">
        <div class="bp-block-title">Organization</div>
        ${textBlock(fa.description, 'description', 'What is this group?')}
      </div>
      <div class="bp-block">
        <div class="bp-block-title">Members</div>
        ${textBlock(fa.members.join(', '), 'members', 'Comma-separated names')}
      </div>
      <div class="bp-block">
        <div class="bp-block-title">Goals</div>
        ${textBlock(fa.goals, 'goals', 'What they want')}
      </div>
      <div class="bp-block">
        <div class="bp-block-title">Notes</div>
        ${textBlock(fa.notes, 'notes', 'Extra details...')}
      </div>`;
  }

  const avatarUrl = (entity as any).avatarUrl || '';
  const roleText = (entity as any).role || (entity as any).description?.substring(0, 40) || '';

  // Find the best hero image — prefer a wide/reference image, fall back to avatar
  const heroRefs: { url: string; label: string }[] = [];
  if (avatarUrl) heroRefs.push({ url: avatarUrl, label: 'Avatar' });
  for (const r of ((entity as any).refImages || [])) heroRefs.push({ url: r.url, label: r.label });
  const heroImg = heroRefs.length > 0 ? heroRefs[0].url : '';

  bibleCardsArea.innerHTML = `
    <div class="bible-profile">
      <div class="bible-profile-hero">
        <div class="bible-profile-hero-media" data-action="edit-avatar">
          ${heroImg
            ? `<img src="${heroImg}" alt="${entity.name}">`
            : `<div class="bible-profile-hero-placeholder">${initial}</div>`}
          <div class="bible-profile-hero-edit">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
          </div>
        </div>
        <div class="bible-profile-hero-gradient"></div>
        <button class="glass-btn bible-profile-back" id="bibleBack" title="Back">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
        </button>
        <div class="bible-profile-hero-content">
          <span class="bible-profile-type-badge" style="background:${color}20;color:${color};border-color:${color}40">${entity.type}</span>
          <div class="bible-profile-name" contenteditable="true" data-key="name">${entity.name}</div>
          ${roleText ? `<div class="bible-profile-role">${roleText}</div>` : ''}
        </div>
      </div>
      <div class="bible-profile-body">${sections}</div>
    </div>`;

  // Back — check unsaved changes
  document.getElementById('bibleBack')!.addEventListener('click', async () => {
    if (isDirty()) {
      const action = await showUnsavedModal();
      if (action === 'save') {
        await saveProject();
        snapshotState();
      } else if (action === 'cancel') {
        return;
      } else {
        // discard — revert
        if (savedBibleSnapshot) {
          try { bibleData = JSON.parse(savedBibleSnapshot); } catch {}
        }
        snapshotState();
      }
    }
    hideSaveButton();
    renderBibleCardGrid();
  });

  // Wire live editing on all fields
  bibleCardsArea.querySelectorAll('[contenteditable]').forEach(el => {
    el.addEventListener('blur', () => {
      const key = (el as HTMLElement).dataset.key;
      if (!key) return;
      const value = (el as HTMLElement).textContent || '';
      const parts = key.split('.');
      let obj: any = entity;
      for (let i = 0; i < parts.length - 1; i++) obj = obj[parts[i]];
      const fk = parts[parts.length - 1];
      if (fk === 'members' || fk === 'aliases' || fk === 'tags') obj[fk] = value.split(',').map((s: string) => s.trim()).filter(Boolean);
      else obj[fk] = value;
      markBibleDirty();
      renderBibleTree();
    });
  });

  const infoTitle = document.getElementById('bibleInfoTitle');
  if (infoTitle) infoTitle.textContent = entity.name;

  // ── Wire color palette ──
  const paletteInput = bibleCardsArea.querySelector('.bible-palette-input') as HTMLInputElement;
  bibleCardsArea.querySelectorAll('.bible-swatch-add').forEach(btn => {
    btn.addEventListener('click', () => paletteInput?.click());
  });
  paletteInput?.addEventListener('input', () => {
    const ent = entity as any;
    if (!ent.colorPalette) ent.colorPalette = [];
    ent.colorPalette.push(paletteInput.value);
    markBibleDirty();
    openBibleCard(entity);
  });
  // Click swatch to change color
  bibleCardsArea.querySelectorAll('.bible-swatch').forEach(sw => {
    sw.addEventListener('click', () => {
      const idx = parseInt((sw as HTMLElement).dataset.idx!);
      const picker = document.createElement('input');
      picker.type = 'color';
      picker.value = (entity as any).colorPalette[idx] || '#ffffff';
      picker.addEventListener('input', () => {
        (entity as any).colorPalette[idx] = picker.value;
        (sw as HTMLElement).style.background = picker.value;
      });
      picker.click();
    });
  });

  // ── Wire image drop zones ──
  bibleCardsArea.querySelectorAll('.bible-dropzone').forEach(zone => {
    const dz = zone as HTMLElement;

    dz.addEventListener('click', () => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.multiple = true;
      input.addEventListener('change', () => {
        if (!input.files) return;
        for (const file of Array.from(input.files)) {
          const reader = new FileReader();
          reader.onload = () => {
            const ent = entity as any;
            if (!ent.refImages) ent.refImages = [];
            ent.refImages.push({
              id: Date.now() + Math.random(),
              url: reader.result as string,
              label: file.name.replace(/\.[^.]+$/, ''),
              category: 'moodboard',
            });
            markBibleDirty();
            openBibleCard(entity);
          };
          reader.readAsDataURL(file);
        }
      });
      input.click();
    });

    dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('drag-over'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('drag-over'));
    dz.addEventListener('drop', (e) => {
      e.preventDefault();
      dz.classList.remove('drag-over');
      const files = e.dataTransfer?.files;
      if (!files) return;
      for (const file of Array.from(files)) {
        if (!file.type.startsWith('image/')) continue;
        const reader = new FileReader();
        reader.onload = () => {
          const ent = entity as any;
          if (!ent.refImages) ent.refImages = [];
          ent.refImages.push({
            id: Date.now() + Math.random(),
            url: reader.result as string,
            label: file.name.replace(/\.[^.]+$/, ''),
            category: 'moodboard',
          });
          markBibleDirty();
          openBibleCard(entity);
        };
        reader.readAsDataURL(file);
      }
    });
  });

  // ── Wire ref image delete ──
  bibleCardsArea.querySelectorAll('.bible-ref-delete').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const deleteId = parseFloat((btn as HTMLElement).dataset.deleteId!);
      const ent = entity as any;
      if (ent.refImages) {
        ent.refImages = ent.refImages.filter((img: any) => img.id !== deleteId);
      }
      markBibleDirty();
      openBibleCard(entity);
    });
  });

  // ── Wire add outfit ──
  bibleCardsArea.querySelector('[data-action="add-outfit"]')?.addEventListener('click', () => {
    const c = entity as CharacterEntity;
    c.outfits.push({ name: 'New Outfit', description: '' });
    openBibleCard(entity);
  });

  // ── Wire outfit editing ──
  bibleCardsArea.querySelectorAll('[data-outfit-idx]').forEach(el => {
    el.addEventListener('blur', () => {
      const idx = parseInt((el as HTMLElement).dataset.outfitIdx!);
      const field = (el as HTMLElement).dataset.outfitField!;
      const c = entity as CharacterEntity;
      if (c.outfits[idx]) (c.outfits[idx] as any)[field] = (el as HTMLElement).textContent || '';
    });
  });

  // ── Wire add relationship ──
  bibleCardsArea.querySelector('[data-action="add-relationship"]')?.addEventListener('click', () => {
    const c = entity as CharacterEntity;
    c.relationships.push({ name: 'Character', relation: 'Describe relationship...' });
    openBibleCard(entity);
  });

  // ── Wire relationship editing (bidirectional) ──
  bibleCardsArea.querySelectorAll('[data-rel-idx]').forEach(el => {
    el.addEventListener('blur', () => {
      const idx = parseInt((el as HTMLElement).dataset.relIdx!);
      const field = (el as HTMLElement).dataset.relField!;
      const c = entity as CharacterEntity;
      if (!c.relationships[idx]) return;

      const oldName = c.relationships[idx].name;
      const newValue = (el as HTMLElement).textContent || '';
      (c.relationships[idx] as any)[field] = newValue;

      // Sync the mirror relationship on the target character
      const rel = c.relationships[idx];
      const targetName = field === 'name' ? newValue : rel.name;
      const target = bibleData.characters.find(ch => ch.name === targetName && ch.id !== entity.id);
      if (target) {
        // Find existing mirror entry pointing back to this entity
        const mirror = target.relationships.find(r => r.name === entity.name);
        if (mirror) {
          // Update the mirror's relation to match
          if (field === 'relation') mirror.relation = newValue;
        } else {
          // Create mirror entry
          target.relationships.push({ name: entity.name, relation: rel.relation });
        }
      }

      // If the name field changed, update the old target's mirror too (remove stale)
      if (field === 'name' && oldName !== newValue) {
        const oldTarget = bibleData.characters.find(ch => ch.name === oldName && ch.id !== entity.id);
        if (oldTarget) {
          oldTarget.relationships = oldTarget.relationships.filter(r => r.name !== entity.name);
        }
      }

      markBibleDirty();
    });
  });

  // ── Wire avatar image upload ──
  bibleCardsArea.querySelector('[data-action="edit-avatar"]')?.addEventListener('click', () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        (entity as any).avatarUrl = reader.result as string;
        markBibleDirty();
        openBibleCard(entity);
      };
      reader.readAsDataURL(file);
    });
    input.click();
  });
}

// Add buttons
document.getElementById('addCharBtn')?.addEventListener('click', () => {
  const e = createCharacter('New Character');
  bibleData.characters.push(e);
  markBibleDirty();
  openBibleCard(e);
});
document.getElementById('addEnvBtn')?.addEventListener('click', () => {
  const e = createEnvironment('New Environment');
  bibleData.environments.push(e);
  markBibleDirty();
  openBibleCard(e);
});
document.getElementById('addPropBtn')?.addEventListener('click', () => {
  const e = createProp('New Prop');
  bibleData.props.push(e);
  markBibleDirty();
  openBibleCard(e);
});
document.getElementById('addFactionBtn')?.addEventListener('click', () => {
  const e = createGroup('New Group');
  bibleData.groups.push(e);
  markBibleDirty();
  openBibleCard(e);
});

// Floating save button
floatingSaveBtn.addEventListener('click', async () => {
  // If no project folder, prompt to pick one
  if (!projectDir) {
    const api = (window as any).electronAPI;
    if (api?.openFolderDialog) {
      const dir = await api.openFolderDialog();
      if (!dir) return;
      // Create project structure there
      if (api.projectCreate) {
        const created = await api.projectCreate(dir, 'My Project', formatSelect.value);
        if (created) projectDir = created;
        else return;
      } else {
        projectDir = dir;
      }
    } else return;
  }

  floatingSaveLabel.textContent = 'Saving...';
  floatingSaveBtn.classList.add('saving');
  await saveProject();
  snapshotState();
  floatingSaveLabel.textContent = 'Saved!';
  setTimeout(() => {
    floatingSaveLabel.textContent = 'Save';
    floatingSaveBtn.classList.remove('saving');
    hideSaveButton();
  }, 1500);
});

// ── Checkpoint system ──
document.getElementById('floatingCheckpointBtn')?.addEventListener('click', () => {
  if (!projectDir) return;
  (document.getElementById('checkpointMessage') as HTMLInputElement).value = '';
  document.getElementById('checkpointModal')!.style.display = 'flex';
  (document.getElementById('checkpointMessage') as HTMLInputElement).focus();
});

document.getElementById('checkpointCancel')?.addEventListener('click', () => {
  document.getElementById('checkpointModal')!.style.display = 'none';
});

document.getElementById('checkpointConfirm')?.addEventListener('click', async () => {
  const message = (document.getElementById('checkpointMessage') as HTMLInputElement).value.trim() || 'Checkpoint';
  const api = (window as any).electronAPI;
  if (!api?.checkpointSave || !projectDir) return;

  // Save current state first
  await saveProject();

  // Bundle all data for checkpoint
  const data = JSON.stringify({
    bible: bibleData,
    scenario: scenarioData,
  });

  await api.checkpointSave(projectDir, message, data);

  document.getElementById('checkpointModal')!.style.display = 'none';
  snapshotState();

  // Brief feedback
  floatingSaveLabel.textContent = 'Checkpointed!';
  floatingSaveBtn.classList.add('saving');
  setTimeout(() => {
    floatingSaveLabel.textContent = 'Save';
    floatingSaveBtn.classList.remove('saving');
    if (!isDirty()) hideSaveButton();
  }, 1500);
});

// ── Discard changes ──
document.getElementById('floatingDiscardBtn')?.addEventListener('click', () => {
  // Build a summary of what changed
  const changes: string[] = [];

  if (savedBibleSnapshot && JSON.stringify(bibleData) !== savedBibleSnapshot) {
    try {
      const saved = JSON.parse(savedBibleSnapshot);
      const curChars = bibleData.characters.map(c => c.name).join(', ');
      const savedChars = saved.characters?.map((c: any) => c.name).join(', ') || '';
      if (curChars !== savedChars) changes.push(`<div class="discard-diff-section"><div class="discard-diff-label">Characters</div>${curChars || '(empty)'} → reverts to → ${savedChars || '(empty)'}</div>`);

      const curEnvs = bibleData.environments.map(e => e.name).join(', ');
      const savedEnvs = saved.environments?.map((e: any) => e.name).join(', ') || '';
      if (curEnvs !== savedEnvs) changes.push(`<div class="discard-diff-section"><div class="discard-diff-label">Environments</div>${curEnvs} → reverts to → ${savedEnvs}</div>`);

      const curProps = bibleData.props.map(p => p.name).join(', ');
      const savedProps = saved.props?.map((p: any) => p.name).join(', ') || '';
      if (curProps !== savedProps) changes.push(`<div class="discard-diff-section"><div class="discard-diff-label">Props</div>${curProps} → reverts to → ${savedProps}</div>`);

      if (changes.length === 0) changes.push('<div class="discard-diff-section"><div class="discard-diff-label">Bible</div>Entity data modified (field-level changes)</div>');
    } catch {
      changes.push('<div class="discard-diff-section"><div class="discard-diff-label">Bible</div>Changes detected</div>');
    }
  }

  if (dirtyScenario) {
    changes.push('<div class="discard-diff-section"><div class="discard-diff-label">Scenario</div>Script content modified</div>');
  }

  if (changes.length === 0) {
    changes.push('<div style="color:var(--text-3);">No changes to discard.</div>');
  }

  document.getElementById('discardDiff')!.innerHTML = changes.join('');
  document.getElementById('discardModal')!.style.display = 'flex';
});

document.getElementById('discardCancel')?.addEventListener('click', () => {
  document.getElementById('discardModal')!.style.display = 'none';
});

document.getElementById('discardConfirm')?.addEventListener('click', () => {
  // Revert bible to last saved state
  if (savedBibleSnapshot) {
    try { bibleData = JSON.parse(savedBibleSnapshot); } catch {}
  }
  snapshotState();
  dirtyScenario = false;

  // Reload UI
  renderBibleCardGrid();
  loadActiveSequence();
  hideSaveButton();
  document.getElementById('discardModal')!.style.display = 'none';
});

// ── Relationship Graph ──
import { buildGraph, renderGraph, nodeAtPoint, screenToWorld, GraphState } from './graph';

let graphActive = false;
let graphState: GraphState | null = null;
const bibleGraphEl = document.getElementById('bibleGraph')!;
const bibleGraphCanvas = document.getElementById('bibleGraphCanvas') as HTMLCanvasElement;

document.getElementById('bibleGraphToggle')?.addEventListener('click', () => {
  graphActive = !graphActive;
  document.getElementById('bibleGraphToggle')!.classList.toggle('active', graphActive);

  if (graphActive) {
    bibleGraphEl.style.display = 'flex';
    initGraph();
  } else {
    bibleGraphEl.style.display = 'none';
  }
});

let graphTypeFilter = 'all';
let graphTagFilter = '';

// Graph type filter buttons
document.querySelectorAll('.graph-filter-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.graph-filter-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    graphTypeFilter = (btn as HTMLElement).dataset.gfilter || 'all';
    if (graphActive) initGraph();
  });
});

// Graph tag filter
document.getElementById('graphTagFilter')?.addEventListener('input', (e) => {
  graphTagFilter = (e.target as HTMLInputElement).value.toLowerCase().trim();
  if (graphActive) initGraph();
});

function initGraph() {
  const dpr = window.devicePixelRatio || 1;
  const rect = bibleGraphCanvas.getBoundingClientRect();
  bibleGraphCanvas.width = rect.width * dpr;
  bibleGraphCanvas.height = rect.height * dpr;
  bibleGraphCanvas.style.width = `${rect.width}px`;
  bibleGraphCanvas.style.height = `${rect.height}px`;

  // Filter entities for graph
  let graphEntities = allBibleEntities();
  if (graphTypeFilter !== 'all') {
    graphEntities = graphEntities.filter(e => e.type === graphTypeFilter);
  }
  if (graphTagFilter) {
    graphEntities = graphEntities.filter(e => {
      const tags: string[] = (e as any).tags || [];
      const haystack = [e.name, ...tags, (e as any).role || ''].join(' ').toLowerCase();
      return haystack.includes(graphTagFilter);
    });
  }

  const { nodes, edges } = buildGraph(graphEntities, rect.width, rect.height);

  // Center the graph
  const cx = rect.width / 2;
  const cy = rect.height / 2;

  graphState = {
    nodes,
    edges,
    canvas: bibleGraphCanvas,
    ctx: bibleGraphCanvas.getContext('2d')!,
    offsetX: cx - 400,
    offsetY: cy - 300,
    scale: 1,
    dragging: null,
    panning: false,
    panStart: { x: 0, y: 0 },
    hoveredNode: null,
  };

  renderGraph(graphState);
}

// Graph mouse events
bibleGraphCanvas.addEventListener('mousemove', (e) => {
  if (!graphState) return;
  const rect = bibleGraphCanvas.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;

  if (graphState.dragging) {
    const world = screenToWorld(graphState, sx, sy);
    graphState.dragging.x = world.x;
    graphState.dragging.y = world.y;
    renderGraph(graphState);
    return;
  }

  if (graphState.panning) {
    const dx = e.clientX - graphState.panStart.x;
    const dy = e.clientY - graphState.panStart.y;
    graphState.offsetX += dx;
    graphState.offsetY += dy;
    graphState.panStart = { x: e.clientX, y: e.clientY };
    renderGraph(graphState);
    return;
  }

  const node = nodeAtPoint(graphState, sx, sy);
  graphState.hoveredNode = node;
  bibleGraphCanvas.style.cursor = node ? 'grab' : 'default';
  renderGraph(graphState);
});

bibleGraphCanvas.addEventListener('mousedown', (e) => {
  if (!graphState) return;
  const rect = bibleGraphCanvas.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;

  // Middle mouse → pan
  if (e.button === 1) {
    e.preventDefault();
    graphState.panning = true;
    graphState.panStart = { x: e.clientX, y: e.clientY };
    return;
  }

  const node = nodeAtPoint(graphState, sx, sy);
  if (node) {
    graphState.dragging = node;
    bibleGraphCanvas.style.cursor = 'grabbing';
  } else {
    // Pan with left click on empty space
    graphState.panning = true;
    graphState.panStart = { x: e.clientX, y: e.clientY };
  }
});

bibleGraphCanvas.addEventListener('mouseup', () => {
  if (!graphState) return;
  if (graphState.dragging) {
    // Save position back to the entity
    const node = graphState.dragging;
    const entity = allBibleEntities().find(e => e.id === node.id);
    if (entity) {
      (entity as any).graphX = node.x;
      (entity as any).graphY = node.y;
      markBibleDirty();
    }
    graphState.dragging = null;
    bibleGraphCanvas.style.cursor = 'default';
  }
  graphState.panning = false;
});

bibleGraphCanvas.addEventListener('dblclick', (e) => {
  if (!graphState) return;
  const rect = bibleGraphCanvas.getBoundingClientRect();
  const node = nodeAtPoint(graphState, e.clientX - rect.left, e.clientY - rect.top);
  if (node) {
    // Open the entity card
    const entity = allBibleEntities().find(en => en.id === node.id);
    if (entity) {
      graphActive = false;
      bibleGraphEl.style.display = 'none';
      document.getElementById('bibleGraphToggle')!.classList.remove('active');
      openBibleCard(entity);
    }
  }
});

bibleGraphCanvas.addEventListener('wheel', (e) => {
  if (!graphState) return;
  e.preventDefault();
  const rect = bibleGraphCanvas.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;

  const before = screenToWorld(graphState, sx, sy);
  const factor = e.deltaY < 0 ? 1.1 : 0.9;
  graphState.scale *= factor;
  graphState.scale = Math.max(0.3, Math.min(3, graphState.scale));

  graphState.offsetX = sx - before.x * graphState.scale;
  graphState.offsetY = sy - before.y * graphState.scale;

  renderGraph(graphState);
}, { passive: false });

bibleGraphCanvas.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); });

// Connection tool — right-click to start, left-click to connect
let connectingFrom: any = null;

bibleGraphCanvas.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (!graphState) return;
  const rect = bibleGraphCanvas.getBoundingClientRect();
  const node = nodeAtPoint(graphState, e.clientX - rect.left, e.clientY - rect.top);

  if (node) {
    if (!connectingFrom) {
      // Start connection
      connectingFrom = node;
      bibleGraphCanvas.style.cursor = 'crosshair';
    } else if (connectingFrom.id !== node.id) {
      // Complete connection — prompt for label
      const label = prompt(`Relationship: ${connectingFrom.name} → ${node.name}\n\nDescribe the connection:`);
      if (label) {
        // Add to graph
        graphState.edges.push({
          from: connectingFrom.id,
          to: node.id,
          label,
          color: 'rgba(255,255,255,0.35)',
        });

        // Save to entity relationships
        const fromEntity = allBibleEntities().find(en => en.id === connectingFrom.id);
        if (fromEntity && fromEntity.type === 'character') {
          const c = fromEntity as CharacterEntity;
          if (!c.relationships) c.relationships = [];
          c.relationships.push({ name: node.name, relation: label });
          markBibleDirty();
        }

        renderGraph(graphState);
      }
      connectingFrom = null;
      bibleGraphCanvas.style.cursor = 'default';
    }
  } else {
    // Cancel connection
    connectingFrom = null;
    bibleGraphCanvas.style.cursor = 'default';
  }
});

// Draw connecting line while dragging
const origRender = renderGraph;
bibleGraphCanvas.addEventListener('mousemove', (e) => {
  if (!graphState || !connectingFrom) return;
  renderGraph(graphState);

  // Draw temporary line from connectingFrom to cursor
  const rect = bibleGraphCanvas.getBoundingClientRect();
  const world = screenToWorld(graphState, e.clientX - rect.left, e.clientY - rect.top);
  const dpr = window.devicePixelRatio || 1;
  const ctx = graphState.ctx;
  ctx.setTransform(dpr * graphState.scale, 0, 0, dpr * graphState.scale, dpr * graphState.offsetX, dpr * graphState.offsetY);
  ctx.beginPath();
  ctx.setLineDash([6 / graphState.scale, 4 / graphState.scale]);
  ctx.moveTo(connectingFrom.x, connectingFrom.y);
  ctx.lineTo(world.x, world.y);
  ctx.strokeStyle = '#4ea8ff';
  ctx.lineWidth = 2 / graphState.scale;
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
});

// Bible AI Generate
const aiGenModal = document.getElementById('aiGenModal')!;

// ── Custom dropdown wiring ──
function initDropdown(container: HTMLElement, onChange?: (value: string) => void) {
  const trigger = container.querySelector('.ai-dropdown-trigger') as HTMLElement;
  const menu = container.querySelector('.ai-dropdown-menu') as HTMLElement;

  trigger.addEventListener('click', (e) => {
    e.stopPropagation();
    const isOpen = menu.classList.contains('open');
    // Close all other dropdowns first
    document.querySelectorAll('.ai-dropdown-menu.open').forEach(m => m.classList.remove('open'));
    document.querySelectorAll('.ai-dropdown-trigger.open').forEach(t => t.classList.remove('open'));
    if (!isOpen) {
      menu.classList.add('open');
      trigger.classList.add('open');
    }
  });

  menu.addEventListener('click', (e) => {
    const item = (e.target as HTMLElement).closest('.ai-dropdown-item') as HTMLElement;
    if (!item) return;
    const value = item.dataset.value || '';
    trigger.textContent = item.textContent!.trim();
    trigger.dataset.value = value;
    menu.querySelectorAll('.ai-dropdown-item').forEach(i => i.classList.remove('selected'));
    item.classList.add('selected');
    menu.classList.remove('open');
    trigger.classList.remove('open');
    if (onChange) onChange(value);
  });
}

// Close dropdowns on outside click
document.addEventListener('click', () => {
  document.querySelectorAll('.ai-dropdown-menu.open').forEach(m => m.classList.remove('open'));
  document.querySelectorAll('.ai-dropdown-trigger.open').forEach(t => t.classList.remove('open'));
});

// Init the Generate type dropdown
initDropdown(document.getElementById('aiGenTypeDropdown')!);

// Init the Edit entity dropdown
initDropdown(document.getElementById('aiEditEntityDropdown')!, (value) => {
  const id = parseInt(value);
  const entity = allBibleEntities().find(e => e.id === id);
  const previewWrap = document.getElementById('aiEditPreviewWrap')!;
  const preview = document.getElementById('aiEditPreview')!;
  if (!entity) { previewWrap.style.display = 'none'; return; }
  const copy: any = { ...entity };
  delete copy.refImages; delete copy.avatarUrl; delete copy.bannerUrl; delete copy.type; delete copy.id; delete copy.images;
  preview.textContent = JSON.stringify(copy, null, 2);
  previewWrap.style.display = 'block';
});

document.getElementById('bibleAIGenerate')?.addEventListener('click', () => {
  aiGenReferencedEntities = [];
  updateMentionTags();
  (document.getElementById('aiGenPrompt') as HTMLTextAreaElement).value = '';
  document.getElementById('aiGenStatus')!.textContent = '';
  aiGenModal.style.display = 'flex';
});

document.getElementById('aiGenClose')?.addEventListener('click', () => {
  aiGenModal.style.display = 'none';
});

// ── AI Engine mode tabs ──
let aiEngineMode: 'generate' | 'edit' = 'generate';

document.querySelectorAll('.ai-gen-tab').forEach(tab => {
  tab.addEventListener('click', () => {
    aiEngineMode = (tab as HTMLElement).dataset.aiMode as 'generate' | 'edit';
    document.querySelectorAll('.ai-gen-tab').forEach(t => t.classList.remove('active'));
    tab.classList.add('active');

    // Toggle mode panels
    document.getElementById('aiGenModeGenerate')!.style.display = aiEngineMode === 'generate' ? 'flex' : 'none';
    document.getElementById('aiGenModeEdit')!.style.display = aiEngineMode === 'edit' ? 'flex' : 'none';

    // Update buttons for mode
    const submitBtn = document.getElementById('aiGenSubmit')!;
    const previewBtn = document.getElementById('aiEditGenerate')!;
    if (aiEngineMode === 'generate') {
      submitBtn.textContent = 'Generate';
      submitBtn.style.display = '';
      previewBtn.style.display = 'none';
    } else {
      submitBtn.textContent = 'Apply Changes';
      submitBtn.style.display = 'none'; // hidden until preview is generated
      previewBtn.style.display = '';
    }

    // Reset edit preview state
    aiEditPendingResult = null;
    document.getElementById('aiEditDiffWrap')!.style.display = 'none';

    // Populate entity selector when switching to edit
    if (aiEngineMode === 'edit') populateEditEntitySelector();

    document.getElementById('aiGenStatus')!.textContent = '';
  });
});

function populateEditEntitySelector() {
  const menu = document.getElementById('aiEditEntityMenu')!;
  const trigger = document.getElementById('aiEditEntityDropdown')!.querySelector('.ai-dropdown-trigger') as HTMLElement;
  const entities = allBibleEntities();
  const typeLabels: Record<string, string> = { character: 'Character', environment: 'Environment', prop: 'Prop', group: 'Group' };
  const typeColors: Record<string, string> = { character: '#4ea8ff', environment: '#22cc66', prop: '#ffaa33', group: '#ff7b96' };

  trigger.textContent = 'Choose an entity...';
  trigger.dataset.value = '';

  let html = '';
  const groups: Record<string, BibleEntity[]> = {};
  for (const e of entities) {
    if (!groups[e.type]) groups[e.type] = [];
    groups[e.type].push(e);
  }
  let first = true;
  for (const [type, items] of Object.entries(groups)) {
    if (!first) html += '<div class="ai-dropdown-divider"></div>';
    html += `<div class="ai-dropdown-group-label" style="color:${typeColors[type]}">${typeLabels[type] || type}</div>`;
    for (const e of items) {
      html += `<div class="ai-dropdown-item" data-value="${e.id}">${e.name}</div>`;
    }
    first = false;
  }
  menu.innerHTML = html;
}

// AI Gen @mention system
const aiGenPromptEl = document.getElementById('aiGenPrompt') as HTMLTextAreaElement;
const aiGenAutocomplete = document.getElementById('aiGenAutocomplete')!;
const aiGenMentionsEl = document.getElementById('aiGenMentions')!;
let aiGenReferencedEntities: BibleEntity[] = [];

function updateMentionTags() {
  if (aiGenReferencedEntities.length === 0) {
    aiGenMentionsEl.innerHTML = '<span style="font-size:10px;color:var(--text-3);">Type @ in the prompt to reference entities</span>';
    return;
  }
  aiGenMentionsEl.innerHTML = aiGenReferencedEntities.map((e, i) =>
    `<span class="ai-gen-mention-tag">@${e.name} <span class="remove-mention" data-mention-idx="${i}">×</span></span>`
  ).join('');

  aiGenMentionsEl.querySelectorAll('.remove-mention').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt((btn as HTMLElement).dataset.mentionIdx!);
      aiGenReferencedEntities.splice(idx, 1);
      updateMentionTags();
    });
  });
}

aiGenPromptEl?.addEventListener('input', () => {
  const text = aiGenPromptEl.value;
  const cursorPos = aiGenPromptEl.selectionStart;

  // Find @ trigger near cursor
  const textBeforeCursor = text.substring(0, cursorPos);
  const atMatch = textBeforeCursor.match(/@([A-Za-z0-9_ -]*)$/);

  if (atMatch) {
    const query = atMatch[1].toLowerCase();
    const all = allBibleEntities();
    const matches = all.filter(e =>
      e.name.toLowerCase().includes(query) &&
      !aiGenReferencedEntities.some(r => r.id === e.id)
    );

    if (matches.length > 0) {
      aiGenAutocomplete.style.display = 'block';
      aiGenAutocomplete.innerHTML = matches.map(e =>
        `<div class="ai-gen-autocomplete-item" data-entity-id="${e.id}">
          <span>${e.name}</span>
          <span class="ai-gen-autocomplete-type">${e.type}</span>
        </div>`
      ).join('');

      aiGenAutocomplete.querySelectorAll('.ai-gen-autocomplete-item').forEach(item => {
        item.addEventListener('click', () => {
          const id = parseInt((item as HTMLElement).dataset.entityId!);
          const entity = all.find(e => e.id === id);
          if (!entity) return;

          // Replace @query with @Name in the text
          const before = text.substring(0, cursorPos - atMatch[0].length);
          const after = text.substring(cursorPos);
          aiGenPromptEl.value = `${before}@${entity.name}${after}`;

          // Add to referenced list
          if (!aiGenReferencedEntities.some(r => r.id === entity.id)) {
            aiGenReferencedEntities.push(entity);
          }
          updateMentionTags();
          aiGenAutocomplete.style.display = 'none';
          aiGenPromptEl.focus();
        });
      });
    } else {
      aiGenAutocomplete.style.display = 'none';
    }
  } else {
    aiGenAutocomplete.style.display = 'none';
  }

  // Also scan full text for @mentions and auto-add
  const mentionRegex = /@([A-Za-z0-9_ -]+)/g;
  let m;
  while ((m = mentionRegex.exec(text)) !== null) {
    const name = m[1].trim();
    const entity = allBibleEntities().find(e => e.name.toLowerCase() === name.toLowerCase());
    if (entity && !aiGenReferencedEntities.some(r => r.id === entity.id)) {
      aiGenReferencedEntities.push(entity);
    }
  }
  updateMentionTags();
});

// Hide autocomplete on blur (with delay for click)
aiGenPromptEl?.addEventListener('blur', () => {
  setTimeout(() => { aiGenAutocomplete.style.display = 'none'; }, 200);
});

let aiEditPendingResult: any = null; // Holds preview data before apply

document.getElementById('aiGenSubmit')?.addEventListener('click', async () => {
  if (aiEngineMode === 'generate') {
    await aiEngineGenerate();
  } else if (aiEditPendingResult) {
    // Apply the previewed changes
    aiEngineApplyEdit();
  }
});

document.getElementById('aiEditGenerate')?.addEventListener('click', async () => {
  await aiEngineEdit();
});

async function aiEngineGenerate() {
  const type = (document.getElementById('aiGenTypeDropdown')!.querySelector('.ai-dropdown-trigger') as HTMLElement).dataset.value || 'character';
  const prompt = (document.getElementById('aiGenPrompt') as HTMLTextAreaElement).value.trim();
  if (!prompt) return;

  const status = document.getElementById('aiGenStatus')!;
  status.textContent = 'Generating...';
  status.style.color = '#ffc45c';

  const referencedData = aiGenReferencedEntities.map(e => {
    const copy = { ...e };
    delete (copy as any).refImages;
    delete (copy as any).avatarUrl;
    delete (copy as any).bannerUrl;
    return JSON.stringify(copy);
  }).join('\n');

  const otherNames = allBibleEntities()
    .filter(e => !aiGenReferencedEntities.some(r => r.id === e.id))
    .map(e => `${e.type}: ${e.name}`)
    .join(', ');

  const systemPrompt = `You are a character/world designer for manga. Generate a ${type} profile as valid JSON.

REFERENCED ENTITIES (full data — use these for consistency):
${referencedData || 'none'}

Other entities in this project: ${otherNames || 'none'}

For character, output this exact JSON structure:
{"name":"","age":"","gender":"","role":"","appearance":{"height":"","build":"","hair":"","eyes":"","face":"","skin":"","distinguishing":""},"outfits":[{"name":"Default","description":""}],"personality":"","backstory":"","speechStyle":"","abilities":"","notes":""}

For environment: {"name":"","description":"","mood":"","lighting":"","timeOfDay":"","weather":"","details":"","notes":""}
For prop: {"name":"","description":"","significance":"","notes":""}
For group: {"name":"","description":"","members":[],"goals":"","notes":""}

Output ONLY the JSON object. No markdown, no explanation, no code blocks.`;

  try {
    const { aiChat } = await import('./ai');
    const res = await aiChat(prompt, systemPrompt, 1024, 0.8);

    let parsed: any;
    try {
      const jsonMatch = res.content.match(/\{[\s\S]*\}/);
      parsed = jsonMatch ? JSON.parse(jsonMatch[0]) : JSON.parse(res.content);
    } catch {
      status.textContent = 'Failed to parse AI response';
      status.style.color = '#ff4466';
      return;
    }

    if (type === 'character') {
      const c = createCharacter(parsed.name || 'Generated Character');
      Object.assign(c, { ...parsed, type: 'character', id: c.id, refImages: [], avatarUrl: '', bannerUrl: '', colorPalette: [], color: '#4ea8ff' });
      if (!c.outfits || c.outfits.length === 0) c.outfits = [{ name: 'Default', description: '' }];
      if (!c.relationships) c.relationships = [];
      bibleData.characters.push(c);
    } else if (type === 'environment') {
      const e = createEnvironment(parsed.name || 'Generated Environment');
      Object.assign(e, { ...parsed, type: 'environment', id: e.id, refImages: [], colorPalette: [] });
      bibleData.environments.push(e);
    } else if (type === 'prop') {
      const p = createProp(parsed.name || 'Generated Prop');
      Object.assign(p, { ...parsed, type: 'prop', id: p.id, refImages: [], colorPalette: [] });
      bibleData.props.push(p);
    } else if (type === 'group') {
      const f = createGroup(parsed.name || 'Generated Faction');
      Object.assign(f, { ...parsed, type: 'group', id: f.id });
      bibleData.groups.push(f);
    }

    markBibleDirty();
    renderBibleCardGrid();
    status.textContent = `Created: ${parsed.name}`;
    status.style.color = '#22cc66';

    setTimeout(() => {
      aiGenModal.style.display = 'none';
      status.textContent = '';
      (document.getElementById('aiGenPrompt') as HTMLTextAreaElement).value = '';
    }, 1500);

  } catch (e) {
    status.textContent = 'AI offline — start server with: python3 ai/server.py';
    status.style.color = '#ff4466';
  }
}

async function aiEngineEdit() {
  const entityId = parseInt((document.getElementById('aiEditEntityDropdown')!.querySelector('.ai-dropdown-trigger') as HTMLElement).dataset.value || '0');
  const prompt = (document.getElementById('aiEditPrompt') as HTMLTextAreaElement).value.trim();
  if (!entityId || !prompt) return;

  const entity = allBibleEntities().find(e => e.id === entityId);
  if (!entity) return;

  const status = document.getElementById('aiGenStatus')!;
  status.textContent = 'Generating preview...';
  status.style.color = '#ffc45c';

  const entityCopy: any = { ...entity };
  delete entityCopy.refImages;
  delete entityCopy.avatarUrl;
  delete entityCopy.bannerUrl;
  delete entityCopy.images;

  const otherNames = allBibleEntities()
    .filter(e => e.id !== entityId)
    .map(e => `${e.type}: ${e.name}`)
    .join(', ');

  const systemPrompt = `You are a character/world designer for manga/webtoon. You are editing an existing ${entity.type} entity.

CURRENT ENTITY DATA:
${JSON.stringify(entityCopy, null, 2)}

Other entities in this project: ${otherNames || 'none'}

The user wants to modify this entity. Apply their changes to the existing data. Keep all fields that the user didn't mention. Merge new content with existing content where appropriate (e.g. adding to backstory, not replacing it, unless the user says to replace).

Output the COMPLETE updated entity as valid JSON. Same structure as the input. Output ONLY the JSON object. No markdown, no explanation, no code blocks.`;

  try {
    const { aiChat } = await import('./ai');
    const res = await aiChat(prompt, systemPrompt, 2048, 0.7);

    let parsed: any;
    try {
      const jsonMatch = res.content.match(/\{[\s\S]*\}/);
      parsed = jsonMatch ? JSON.parse(jsonMatch[0]) : JSON.parse(res.content);
    } catch {
      status.textContent = 'Failed to parse AI response';
      status.style.color = '#ff4466';
      return;
    }

    // Build diff view
    const diffHtml = buildDiffHtml(entityCopy, parsed);
    document.getElementById('aiEditDiff')!.innerHTML = diffHtml;
    document.getElementById('aiEditDiffWrap')!.style.display = 'block';

    // Store pending result and show Apply button
    aiEditPendingResult = { entityId, parsed };
    document.getElementById('aiGenSubmit')!.style.display = '';
    document.getElementById('aiGenSubmit')!.textContent = 'Apply Changes';
    status.textContent = 'Review the changes below';
    status.style.color = '#4ea8ff';

  } catch (e) {
    status.textContent = 'AI offline — start server with: python3 ai/server.py';
    status.style.color = '#ff4466';
  }
}

function buildDiffHtml(oldData: any, newData: any, prefix = ''): string {
  let html = '';

  const allKeys = new Set([...Object.keys(oldData), ...Object.keys(newData)]);
  for (const key of allKeys) {
    if (['id', 'type'].includes(key)) continue;
    const fullKey = prefix ? `${prefix}.${key}` : key;
    const oldVal = oldData[key];
    const newVal = newData[key];

    const oldStr = typeof oldVal === 'object' ? JSON.stringify(oldVal, null, 2) : String(oldVal ?? '');
    const newStr = typeof newVal === 'object' ? JSON.stringify(newVal, null, 2) : String(newVal ?? '');

    if (oldStr === newStr) continue;

    html += `<div class="ai-diff-field">`;
    html += `<div class="ai-diff-key">${fullKey}</div>`;

    if (oldVal === undefined || oldVal === '' || (Array.isArray(oldVal) && oldVal.length === 0)) {
      html += `<div class="ai-diff-added">+ ${escHtml(newStr)}</div>`;
    } else if (newVal === undefined || newVal === '') {
      html += `<div class="ai-diff-old">${escHtml(oldStr)}</div>`;
    } else {
      // Inline diff — show only what changed
      html += inlineDiff(oldStr, newStr);
    }

    html += `</div>`;
  }

  return html || '<div style="color:var(--text-3);font-size:11px;">No changes detected</div>';
}

function escHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function inlineDiff(oldStr: string, newStr: string): string {
  // Find common prefix
  let prefixLen = 0;
  while (prefixLen < oldStr.length && prefixLen < newStr.length && oldStr[prefixLen] === newStr[prefixLen]) prefixLen++;
  // Snap to word boundary (don't cut mid-word)
  if (prefixLen > 0) {
    const snap = oldStr.lastIndexOf(' ', prefixLen);
    if (snap > prefixLen - 30 && snap > 0) prefixLen = snap + 1;
  }

  // Find common suffix
  let suffixLen = 0;
  while (suffixLen < (oldStr.length - prefixLen) && suffixLen < (newStr.length - prefixLen) &&
    oldStr[oldStr.length - 1 - suffixLen] === newStr[newStr.length - 1 - suffixLen]) suffixLen++;
  if (suffixLen > 0) {
    const tail = oldStr.substring(oldStr.length - suffixLen);
    const snap = tail.indexOf(' ');
    if (snap >= 0 && snap < 30) suffixLen -= (snap + 1);
    if (suffixLen < 0) suffixLen = 0;
  }

  const commonBefore = oldStr.substring(0, prefixLen);
  const commonAfter = suffixLen > 0 ? oldStr.substring(oldStr.length - suffixLen) : '';
  const removedMid = oldStr.substring(prefixLen, oldStr.length - suffixLen);
  const addedMid = newStr.substring(prefixLen, newStr.length - suffixLen);

  // If the change is the entire string, just show old/new
  if (!commonBefore && !commonAfter) {
    return `<div class="ai-diff-old">${escHtml(oldStr)}</div><div class="ai-diff-new">${escHtml(newStr)}</div>`;
  }

  // Truncate shared context if long
  const ctxBefore = commonBefore.length > 60 ? '…' + escHtml(commonBefore.substring(commonBefore.length - 60)) : escHtml(commonBefore);
  const ctxAfter = commonAfter.length > 60 ? escHtml(commonAfter.substring(0, 60)) + '…' : escHtml(commonAfter);

  let result = '<div style="white-space:pre-wrap;word-break:break-word;line-height:1.7;">';
  result += `<span class="ai-diff-context">${ctxBefore}</span>`;
  if (removedMid) result += `<span class="ai-diff-removed">${escHtml(removedMid)}</span>`;
  if (addedMid) result += `<span class="ai-diff-inserted">${escHtml(addedMid)}</span>`;
  result += `<span class="ai-diff-context">${ctxAfter}</span>`;
  result += '</div>';
  return result;
}

function aiEngineApplyEdit() {
  if (!aiEditPendingResult) return;
  const { entityId, parsed } = aiEditPendingResult;
  const entity = allBibleEntities().find(e => e.id === entityId);
  if (!entity) return;

  const preserved = {
    id: entity.id,
    type: entity.type,
    refImages: (entity as any).refImages,
    avatarUrl: (entity as any).avatarUrl,
    bannerUrl: (entity as any).bannerUrl,
    images: (entity as any).images,
  };
  Object.assign(entity, parsed, preserved);

  markBibleDirty();
  renderBibleCardGrid();

  const status = document.getElementById('aiGenStatus')!;
  status.textContent = `Applied changes to: ${entity.name}`;
  status.style.color = '#22cc66';

  aiEditPendingResult = null;

  setTimeout(() => {
    aiGenModal.style.display = 'none';
    status.textContent = '';
    (document.getElementById('aiEditPrompt') as HTMLTextAreaElement).value = '';
    document.getElementById('aiEditDiffWrap')!.style.display = 'none';
    document.getElementById('aiGenSubmit')!.style.display = 'none';
  }, 1500);
}

// ── AI Smart Import ──
const smartImportModal = document.getElementById('smartImportModal')!;
let smartImportParsed: any[] = []; // parsed entities from AI
let smartImportChecked: boolean[] = [];

document.getElementById('bibleSmartImport')?.addEventListener('click', () => {
  bibleIOMenu.classList.remove('visible');
  (document.getElementById('smartImportText') as HTMLTextAreaElement).value = '';
  document.getElementById('smartImportStep1')!.style.display = '';
  document.getElementById('smartImportStep2')!.style.display = 'none';
  document.getElementById('smartImportStatus1')!.textContent = '';
  smartImportParsed = [];
  smartImportModal.style.display = 'flex';
});

document.getElementById('smartImportClose')?.addEventListener('click', () => {
  smartImportModal.style.display = 'none';
});

// File upload
document.getElementById('smartImportFile')?.addEventListener('click', () => {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.txt,.md,.json,.csv,.rtf';
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    const text = await file.text();
    (document.getElementById('smartImportText') as HTMLTextAreaElement).value = text;
  });
  input.click();
});

// Analyze with AI
document.getElementById('smartImportAnalyze')?.addEventListener('click', async () => {
  const text = (document.getElementById('smartImportText') as HTMLTextAreaElement).value.trim();
  if (!text) return;

  const status = document.getElementById('smartImportStatus1')!;
  status.textContent = 'Analyzing...';
  status.style.color = '#ffc45c';

  const existingNames = allBibleEntities().map(e => `${e.type}: ${e.name}`).join(', ');

  const systemPrompt = `You are a data parser for a manga/webtoon Bible system. Analyze the following text and extract ALL characters, environments, props, and groups mentioned.

For each entity, output as much detail as you can infer from the text.

Existing entities in this project (skip these if they appear): ${existingNames || 'none'}

Output a JSON array of objects. Each object must have a "type" field ("character", "environment", "prop", or "group") plus all relevant fields.

Character fields: name, age, gender, role, appearance (height, build, hair, eyes, face, skin, distinguishing), personality, backstory, speechStyle, abilities, notes
Environment fields: name, description, mood, lighting, timeOfDay, details, notes
Prop fields: name, description, significance, notes
Faction fields: name, description, members (array of names), goals, notes

Output ONLY the JSON array. No markdown, no explanation, no code blocks. If a field is unknown, use empty string "".`;

  try {
    const { aiChat } = await import('./ai');
    const res = await aiChat(text, systemPrompt, 2048, 0.5);

    // Parse response
    const jsonMatch = res.content.match(/\[[\s\S]*\]/);
    if (!jsonMatch) throw new Error('No JSON array found');
    smartImportParsed = JSON.parse(jsonMatch[0]);
    smartImportChecked = smartImportParsed.map(() => true);

    // Show step 2
    document.getElementById('smartImportStep1')!.style.display = 'none';
    document.getElementById('smartImportStep2')!.style.display = '';
    renderSmartImportPreview();

  } catch (e) {
    status.textContent = 'AI failed — check if the server is running';
    status.style.color = '#ff4466';
  }
});

function renderSmartImportPreview() {
  const container = document.getElementById('smartImportPreview')!;
  const typeColors: Record<string, string> = { character: '#4ea8ff', environment: '#22cc66', prop: '#ffaa33', group: '#ff7b96' };

  container.innerHTML = smartImportParsed.map((entity, i) => {
    const color = typeColors[entity.type] || '#888';
    const checked = smartImportChecked[i];
    const exists = allBibleEntities().some(e => e.name.toLowerCase() === (entity.name || '').toLowerCase());

    // Build a summary of what was detected
    let details = '';
    if (entity.type === 'character') {
      const parts = [entity.role, entity.age, entity.gender, entity.appearance?.hair, entity.personality?.substring(0, 60)].filter(Boolean);
      details = parts.join(' · ');
    } else if (entity.type === 'environment') {
      details = entity.description?.substring(0, 80) || entity.mood || '';
    } else if (entity.type === 'prop') {
      details = entity.description?.substring(0, 80) || '';
    } else if (entity.type === 'group') {
      details = entity.description?.substring(0, 80) || '';
    }

    return `
      <div class="smart-import-entity ${checked ? '' : 'unchecked'}" data-idx="${i}">
        <div class="smart-import-check ${checked ? 'checked' : ''}" data-idx="${i}">
          ${checked ? '✓' : ''}
        </div>
        <div class="smart-import-entity-info">
          <span class="smart-import-entity-name">${entity.name || 'Unnamed'}</span>
          <span class="smart-import-entity-type" style="background:${color}18;color:${color}">${entity.type}</span>
          ${details ? `<div class="smart-import-entity-details">${details}</div>` : ''}
          ${exists ? `<div class="smart-import-entity-exists">⚠ Already exists — will be skipped</div>` : ''}
        </div>
      </div>`;
  }).join('');

  // Wire checkboxes
  container.querySelectorAll('.smart-import-check').forEach(check => {
    check.addEventListener('click', () => {
      const idx = parseInt((check as HTMLElement).dataset.idx!);
      smartImportChecked[idx] = !smartImportChecked[idx];
      renderSmartImportPreview();
    });
  });

  // Update count
  const selected = smartImportChecked.filter(Boolean).length;
  document.getElementById('smartImportStatus2')!.textContent = `${selected} of ${smartImportParsed.length} selected`;
}

// Back button
document.getElementById('smartImportBack')?.addEventListener('click', () => {
  document.getElementById('smartImportStep1')!.style.display = '';
  document.getElementById('smartImportStep2')!.style.display = 'none';
});

// Confirm import
document.getElementById('smartImportConfirm')?.addEventListener('click', () => {
  let imported = 0;

  for (let i = 0; i < smartImportParsed.length; i++) {
    if (!smartImportChecked[i]) continue;
    const entity = smartImportParsed[i];

    // Skip if already exists
    if (allBibleEntities().some(e => e.name.toLowerCase() === (entity.name || '').toLowerCase())) continue;

    if (entity.type === 'character') {
      const c = createCharacter(entity.name || 'Unnamed');
      Object.assign(c, { ...entity, type: 'character', id: c.id, refImages: [], avatarUrl: '', colorPalette: entity.colorPalette || [], color: '#4ea8ff' });
      if (!c.outfits?.length) c.outfits = [{ name: 'Default', description: '' }];
      if (!c.relationships) c.relationships = [];
      bibleData.characters.push(c);
      imported++;
    } else if (entity.type === 'environment') {
      const e = createEnvironment(entity.name || 'Unnamed');
      Object.assign(e, { ...entity, type: 'environment', id: e.id, refImages: [], colorPalette: entity.colorPalette || [] });
      bibleData.environments.push(e);
      imported++;
    } else if (entity.type === 'prop') {
      const p = createProp(entity.name || 'Unnamed');
      Object.assign(p, { ...entity, type: 'prop', id: p.id, refImages: [], colorPalette: entity.colorPalette || [] });
      bibleData.props.push(p);
      imported++;
    } else if (entity.type === 'group') {
      const f = createGroup(entity.name || 'Unnamed');
      Object.assign(f, { ...entity, type: 'group', id: f.id });
      bibleData.groups.push(f);
      imported++;
    }
  }

  if (imported > 0) {
    markBibleDirty();
    renderBibleCardGrid();
  }

  smartImportModal.style.display = 'none';
});

// Bible Import/Export
const bibleIOMenu = document.getElementById('bibleIOMenu')!;
document.getElementById('bibleIOToggle')?.addEventListener('click', () => {
  bibleIOMenu.classList.toggle('visible');
});
document.addEventListener('click', (e) => {
  if (!(e.target as HTMLElement).closest('.bible-io-wrapper')) {
    bibleIOMenu.classList.remove('visible');
  }
});

// Import from Scenario mentions
document.getElementById('bibleImportScenario')?.addEventListener('click', () => {
  bibleIOMenu.classList.remove('visible');
  const allText = scenarioData.chapters
    .flatMap(ch => ch.pages.flatMap(p => p.sequences.map(s => s.text)))
    .join('\n');
  const mentions = parseMentions(allText);

  let added = 0;
  for (const m of mentions) {
    if (m.type === 'char' && !bibleData.characters.some(c => c.name.toLowerCase() === m.name.toLowerCase())) {
      bibleData.characters.push(createCharacter(m.name));
      added++;
    }
    if (m.type === 'env' && !bibleData.environments.some(e => e.name.toLowerCase() === m.name.toLowerCase())) {
      bibleData.environments.push(createEnvironment(m.name));
      added++;
    }
    if (m.type === 'prop' && !bibleData.props.some(p => p.name.toLowerCase() === m.name.toLowerCase())) {
      bibleData.props.push(createProp(m.name));
      added++;
    }
  }

  if (added > 0) {
    markBibleDirty();
    renderBibleCardGrid();
  }
});

// Import from JSON file
document.getElementById('bibleImportJSON')?.addEventListener('click', async () => {
  bibleIOMenu.classList.remove('visible');
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json';
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    const text = await file.text();
    try {
      const imported = JSON.parse(text);
      // Merge into existing bible
      for (const c of imported.characters || []) {
        const char = createCharacter(c.name);
        Object.assign(char, { ...c, type: 'character', id: char.id, refImages: [], avatarUrl: '', colorPalette: c.colorPalette || [] });
        if (!char.outfits?.length) char.outfits = [{ name: 'Default', description: '' }];
        if (!char.relationships) char.relationships = [];
        bibleData.characters.push(char);
      }
      for (const e of imported.environments || []) {
        const env = createEnvironment(e.name);
        Object.assign(env, { ...e, type: 'environment', id: env.id, refImages: [], colorPalette: e.colorPalette || [] });
        bibleData.environments.push(env);
      }
      for (const p of imported.props || []) {
        const prop = createProp(p.name);
        Object.assign(prop, { ...p, type: 'prop', id: prop.id, refImages: [], colorPalette: p.colorPalette || [] });
        bibleData.props.push(prop);
      }
      for (const f of imported.groups || []) {
        const fac = createGroup(f.name);
        Object.assign(fac, { ...f, type: 'group', id: fac.id });
        bibleData.groups.push(fac);
      }
      markBibleDirty();
      renderBibleCardGrid();
    } catch { console.error('Invalid JSON file'); }
  });
  input.click();
});

// Export as JSON
document.getElementById('bibleExportJSON')?.addEventListener('click', () => {
  bibleIOMenu.classList.remove('visible');
  const data = JSON.stringify(bibleData, (key, val) => {
    // Strip large data URLs from export
    if (key === 'avatarUrl' || key === 'bannerUrl') return val?.startsWith('data:') ? '' : val;
    if (key === 'url' && typeof val === 'string' && val.startsWith('data:')) return '[image]';
    return val;
  }, 2);

  const blob = new Blob([data], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'bible-export.json';
  a.click();
  URL.revokeObjectURL(url);
});

// Export as PDF (placeholder — opens print dialog with styled content)
document.getElementById('bibleExportPDF')?.addEventListener('click', () => {
  bibleIOMenu.classList.remove('visible');
  // For now, trigger print
  const printWindow = window.open('', '_blank');
  if (!printWindow) return;

  let html = '<html><head><title>Bible Export</title><style>body{font-family:sans-serif;padding:40px;color:#222;}h1{font-size:28px;margin-bottom:20px;}h2{font-size:20px;margin-top:30px;color:#555;border-bottom:1px solid #ddd;padding-bottom:4px;}h3{font-size:16px;margin-top:16px;}.field{display:flex;gap:10px;margin:4px 0;font-size:13px;}.label{font-weight:700;min-width:100px;color:#888;text-transform:uppercase;font-size:11px;}.value{flex:1;}</style></head><body>';
  html += '<h1>Bible — Character & World Reference</h1>';

  for (const c of bibleData.characters) {
    html += `<h2>${c.name}</h2>`;
    const fields: [string, string][] = [
      ['Role', c.role], ['Age', c.age], ['Gender', c.gender],
      ['Height', c.appearance.height], ['Build', c.appearance.build], ['Hair', c.appearance.hair],
      ['Eyes', c.appearance.eyes], ['Face', c.appearance.face], ['Personality', c.personality],
      ['Backstory', c.backstory], ['Notes', c.notes],
    ];
    for (const [l, v] of fields) {
      if (v) html += `<div class="field"><span class="label">${l}</span><span class="value">${v}</span></div>`;
    }
  }

  for (const e of bibleData.environments) {
    html += `<h2>${e.name} (Environment)</h2>`;
    const fields: [string, string][] = [['Description', e.description], ['Mood', e.mood], ['Lighting', e.lighting], ['Details', e.details]];
    for (const [l, v] of fields) if (v) html += `<div class="field"><span class="label">${l}</span><span class="value">${v}</span></div>`;
  }

  html += '</body></html>';
  printWindow.document.write(html);
  printWindow.document.close();
  printWindow.print();
});

// Bible view toggle
let bibleViewMode: 'grid' | 'list' = 'grid';

document.getElementById('bibleViewGrid')?.addEventListener('click', () => {
  bibleViewMode = 'grid';
  document.getElementById('bibleViewGrid')!.classList.add('active');
  document.getElementById('bibleViewList')!.classList.remove('active');
  renderBibleCardGrid();
});

document.getElementById('bibleViewList')?.addEventListener('click', () => {
  bibleViewMode = 'list';
  document.getElementById('bibleViewList')!.classList.add('active');
  document.getElementById('bibleViewGrid')!.classList.remove('active');
  renderBibleCardGrid();
});

// Bible search
let bibleSearchQuery = '';
const bibleSearchInput = document.getElementById('bibleSearchInput') as HTMLInputElement;

// Dropdown — appended to the search pill container
const searchDropdown = document.createElement('div');
searchDropdown.className = 'bible-search-dropdown';
searchDropdown.style.display = 'none';
bibleSearchInput?.closest('.bible-search')?.appendChild(searchDropdown);

/** Deep search an entity — returns the field name where the match was found */
function deepSearchEntity(e: BibleEntity, query: string): { matched: boolean; field: string; snippet: string } {
  // Build searchable fields with labels
  const fields: [string, string][] = [
    ['Name', e.name],
    ['Type', e.type],
    ['Role', (e as any).role || ''],
    ['Age', (e as any).age || ''],
    ['Gender', (e as any).gender || ''],
    ['Personality', (e as any).personality || ''],
    ['Backstory', (e as any).backstory || ''],
    ['Description', (e as any).description || ''],
    ['Notes', (e as any).notes || ''],
    ['Abilities', (e as any).abilities || ''],
    ['Speech', (e as any).speechStyle || ''],
    ['Hair', (e as any).appearance?.hair || ''],
    ['Eyes', (e as any).appearance?.eyes || ''],
    ['Face', (e as any).appearance?.face || ''],
    ['Build', (e as any).appearance?.build || ''],
    ['Distinguishing', (e as any).appearance?.distinguishing || ''],
    ['Goals', (e as any).goals || ''],
    ['Mood', (e as any).mood || ''],
    ['Lighting', (e as any).lighting || ''],
    ['Details', (e as any).details || ''],
    ['Significance', (e as any).significance || ''],
  ];

  // Tags and aliases
  for (const t of ((e as any).tags || [])) fields.push(['Tag', t]);
  for (const a of ((e as any).aliases || [])) fields.push(['Alias', a]);
  for (const o of ((e as any).outfits || [])) fields.push(['Outfit', `${o.name}: ${o.description}`]);
  for (const r of ((e as any).relationships || [])) fields.push(['Relationship', `${r.name} — ${r.relation}`]);
  for (const m of ((e as any).members || [])) fields.push(['Member', m]);

  for (const [label, value] of fields) {
    if (!value) continue;
    const idx = value.toLowerCase().indexOf(query);
    if (idx !== -1) {
      // Extract snippet around the match
      const start = Math.max(0, idx - 20);
      const end = Math.min(value.length, idx + query.length + 30);
      const before = (start > 0 ? '...' : '') + value.substring(start, idx);
      const match = value.substring(idx, idx + query.length);
      const after = value.substring(idx + query.length, end) + (end < value.length ? '...' : '');
      return { matched: true, field: label, snippet: `${before}<em>${match}</em>${after}` };
    }
  }

  return { matched: false, field: '', snippet: '' };
}

function updateSearchDropdown(query: string) {
  if (!query) { searchDropdown.style.display = 'none'; return; }

  const all = allBibleEntities();
  const results: { entity: BibleEntity; field: string; snippet: string }[] = [];

  for (const e of all) {
    const { matched, field, snippet } = deepSearchEntity(e, query);
    if (matched) results.push({ entity: e, field, snippet });
  }

  if (results.length === 0) {
    searchDropdown.style.display = 'block';
    searchDropdown.innerHTML = '<div class="search-dd-empty">No results</div>';
    return;
  }

  searchDropdown.style.display = 'block';
  searchDropdown.innerHTML = results.slice(0, 10).map(r => {
    const e = r.entity;
    const avatarUrl = (e as any).avatarUrl || '';
    const avatarContent = avatarUrl
      ? `<img src="${avatarUrl}">`
      : e.name.charAt(0).toUpperCase();

    return `<div class="search-dd-item" data-name="${e.name}">
      <div class="search-dd-avatar">${avatarContent}</div>
      <div class="search-dd-info">
        <div class="search-dd-name">${e.name}</div>
        <div class="search-dd-match">${r.field}: ${r.snippet}</div>
      </div>
      <span class="search-dd-type search-dd-type-${e.type}">${e.type}</span>
    </div>`;
  }).join('');

  searchDropdown.querySelectorAll('.search-dd-item').forEach(item => {
    item.addEventListener('mousedown', (ev) => {
      ev.preventDefault();
      const name = (item as HTMLElement).dataset.name!;
      bibleSearchInput.value = '@' + name;
      bibleSearchQuery = name.toLowerCase();
      searchDropdown.style.display = 'none';
      renderBibleCardGrid();
    });
  });
}

bibleSearchInput?.addEventListener('input', () => {
  const raw = bibleSearchInput.value.trim();

  // Strip @ prefix for the actual query
  const clean = raw.startsWith('@') ? raw.slice(1).trim() : raw.trim();
  bibleSearchQuery = clean.toLowerCase();

  // Show dropdown when typing @ or any text
  updateSearchDropdown(bibleSearchQuery);
  renderBibleCardGrid();
});

bibleSearchInput?.addEventListener('focus', () => {
  const clean = bibleSearchInput.value.replace(/^@/, '').trim().toLowerCase();
  if (clean) updateSearchDropdown(clean);
});

bibleSearchInput?.addEventListener('blur', () => {
  setTimeout(() => { searchDropdown.style.display = 'none'; }, 150);
});

bibleSearchInput?.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    bibleSearchInput.value = '';
    bibleSearchQuery = '';
    searchDropdown.style.display = 'none';
    renderBibleCardGrid();
  }
});

// Bible add menu toggle
const bibleAddMenu = document.getElementById('bibleAddMenu')!;
document.getElementById('bibleAddToggle')?.addEventListener('click', () => {
  bibleAddMenu.classList.toggle('visible');
});
// Close menu when clicking an option or outside
document.addEventListener('click', (e) => {
  if (!(e.target as HTMLElement).closest('.bible-toolbar-add-wrapper')) {
    bibleAddMenu.classList.remove('visible');
  }
});

// Update add buttons to also close menu
const origAddChar = document.getElementById('addCharBtn');
const origAddEnv = document.getElementById('addEnvBtn');
const origAddProp = document.getElementById('addPropBtn');
const origAddFaction = document.getElementById('addFactionBtn');

[origAddChar, origAddEnv, origAddProp, origAddFaction].forEach(btn => {
  btn?.addEventListener('click', () => bibleAddMenu.classList.remove('visible'));
});

// Init bible (safe — don't block welcome screen)
try { renderBibleCardGrid(); } catch (e) { console.warn('Bible init:', e); }

// ── Welcome screen ──
const welcomeScreen = document.getElementById('welcomeScreen')!;
const appEl = document.getElementById('app')!;

function showApp() {
  welcomeScreen.style.display = 'none';
  appEl.style.display = '';
  upgradeDropdowns();
  snapshotState();
  resetView();
  updateAll();
}

async function loadRecentProjects() {
  const api = (window as any).electronAPI;
  const list = document.getElementById('welcomeRecent')!;

  let recent: any[] = [];
  if (api?.registryList) {
    recent = await api.registryList();
  }

  if (recent.length === 0) {
    list.innerHTML = '<div class="welcome-empty">No recent projects</div>';
    return;
  }

  list.innerHTML = '';
  for (const p of recent.slice(0, 8)) {
    const item = document.createElement('div');
    item.className = 'welcome-recent-item';

    // Load thumbnail if available
    let thumbHtml = '';
    if (p.thumbnail && api?.registryGetThumbnail) {
      const thumbUrl = await api.registryGetThumbnail(p.thumbnail);
      if (thumbUrl) thumbHtml = `<img src="${thumbUrl}" style="width:40px;height:40px;border-radius:6px;object-fit:cover;flex-shrink:0;">`;
    }

    item.innerHTML = `
      ${thumbHtml}
      <div>
        <div class="welcome-recent-name">${p.name}</div>
        <div class="welcome-recent-path">${p.path}</div>
      </div>
    `;
    item.addEventListener('click', async () => {
      projectDir = p.path;
      await loadProject();
      if (api?.registryUpdate) await api.registryUpdate(p.path, { revisions: (p.revisions || 0) + 1 });
      showApp();
    });
    list.appendChild(item);
  }
}

async function loadTemplatesList() {
  const api = (window as any).electronAPI;
  const container = document.getElementById('welcomeTemplates')!;

  let templates: any[] = [];
  if (api?.templatesList) {
    templates = await api.templatesList();
  }

  if (templates.length === 0) {
    container.innerHTML = '<div class="welcome-empty">No templates found</div>';
    return;
  }

  container.innerHTML = '';
  for (const t of templates) {
    const item = document.createElement('div');
    item.className = 'welcome-template-item';
    item.innerHTML = `
      <div class="welcome-template-icon">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>
      </div>
      <div class="welcome-template-info">
        <div class="welcome-template-name">${t.name}</div>
        <div class="welcome-template-format">${t.format}</div>
      </div>
    `;
    item.addEventListener('click', () => loadTemplateProject(t.id));
    container.appendChild(item);
  }
}

async function loadTemplateProject(templateId: string) {
  try {
    const api = (window as any).electronAPI;
    // Set projectDir to the template's actual folder
    if (api?.getAppPath) {
      const appPath = await api.getAppPath();
      projectDir = `${appPath}/templates/${templateId}`;
    } else {
      projectDir = null;
    }
    const files = api?.loadTemplate ? await api.loadTemplate(templateId) : null;

    if (files) {
      // Load Bible from JSON
      if (files['bible.json']) {
        const raw = JSON.parse(files['bible.json']);
        const assetKeys = Object.keys(files).filter(k => k.startsWith('assets/'));
        const assetMap: Record<string, string> = {};
        for (const k of assetKeys) assetMap[k.replace('assets/', '')] = files[k];
        bibleData = parseBibleJson(raw, assetMap);
      }

      // Load Scenario — prefer scenario.json (full structure), fall back to .md files
      if (files['scenario.json']) {
        scenarioData = JSON.parse(files['scenario.json']);
      } else {
        const scenarioFiles = Object.keys(files).filter(k => k.startsWith('scenario/') && k.endsWith('.md')).sort();
        if (scenarioFiles.length > 0) {
          scenarioData = createScenarioData();
          scenarioData.chapters[0].pages[0].sequences[0].text = files[scenarioFiles[0]];
        }
      }
    } else {
      bibleData = createTemplateBible();
      scenarioData = createScenarioData();
    }

    activeChapterIdx = 0;
    activePageIdx = 0;
    activeSeqIdx = 0;
    try { renderBibleCardGrid(); } catch(e) { console.warn('bible:', e); }
    try { renderScenarioTree(); loadActiveSequence(); } catch(e) { console.warn('scenario:', e); }

    // Load storyboard from template if available
    let storyboardLoaded = false;
    if (files && files['storyboard.json']) {
      try {
        const sb = JSON.parse(files['storyboard.json']);

        if (sb.settings) {
          formatSelect.value = sb.settings.defaultFormat || 'manga';
          gutter = sb.settings.gutter || 40;
          margin = sb.settings.margin || 100;
          gutterSlider.value = `${gutter}`;
          marginSlider.value = `${margin}`;
          gutterValue.textContent = `${gutter}`;
          marginValue.textContent = `${margin}`;
          const readOrd = document.getElementById('readingOrderSelect') as HTMLSelectElement;
          if (sb.settings.readingOrder) readOrd.value = sb.settings.readingOrder;
          if (sb.settings.fontFamily) { fontSelect.value = sb.settings.fontFamily; rs.fontFamily = sb.settings.fontFamily; }
          if (sb.settings.styleTags) { activeStyleTags.clear(); for (const t of sb.settings.styleTags) activeStyleTags.add(t); renderStyleTags(); }
        }

        storyboardChapters = [];
        for (const ch of sb.chapters || []) {
          const chapter: StoryboardChapter = { label: ch.label, pages: [] };

          for (const pageRef of ch.pages || []) {
            const pageRaw = files[`storyboard/pages/${pageRef.file}`];
            if (pageRaw) {
              const pd = JSON.parse(pageRaw);
              const fmt = PAGE_FORMATS[formatSelect.value] || { ...PAGE_FORMATS.manga, ...pd.format };
              const page = createPage(fmt, pd.margin || margin);
              page.frames = pd.frames.map((f: any) => ({
                id: f.id,
                vertices: f.vertices.map((v: any) => ({ x: v.x, y: v.y })),
                outerEdges: f.outerEdges || [],
                selected: false,
                layers: (f.layers || []).map((l: any) => ({
                  id: l.id,
                  name: l.name,
                  type: l.type || 'empty',
                  imageData: '',
                  _file: l.file || '',
                  opacity: l.opacity ?? 1,
                  visible: l.visible ?? true,
                locked: l.locked || false,
                blendMode: l.blendMode || 'normal',
                _transform: l.transform || null,
                })),
              }));

              // Load layer images from template files
              if (projectDir && api?.projectLoadFile) {
                for (const frame of page.frames) {
                  for (const layer of frame.layers) {
                    const filePath = (layer as any)._file;
                    if (filePath) {
                      try {
                        const imgData = await api.projectLoadFile(projectDir, filePath);
                        if (imgData) layer.imageData = imgData;
                      } catch { /* image missing */ }
                      delete (layer as any)._file;
                    }
                    // Restore transform
                    if ((layer as any)._transform) {
                      layerTransforms[layer.id] = (layer as any)._transform;
                      delete (layer as any)._transform;
                    }
                  }
                }
              }

              // Restore ref overrides
              const ciT = sb.chapters.indexOf(ch);
              const piT = chapter.pages.length;
              const rtlT = fmt.readingOrder === 'rtl';
              const roT = computeReadingOrder(page.frames, rtlT);
              pd.frames.forEach((f: any, fi: number) => {
                const refKey = `${ciT}-${piT}-${roT[fi]}`;
                if (f.addedRefs?.length > 0) caseExtraRefs[refKey] = f.addedRefs;
                if (f.removedRefs?.length > 0) caseRemovedRefs[refKey] = f.removedRefs;
              });

              chapter.pages.push(page);
            }
          }

          if (chapter.pages.length === 0) {
            chapter.pages.push(createPage(PAGE_FORMATS[formatSelect.value] || PAGE_FORMATS.manga, margin));
          }
          storyboardChapters.push(chapter);
        }

        if (storyboardChapters.length > 0) {
          storyboardLoaded = true;
          currentChapterIdx = 0;
          syncPagesAlias();
          currentPageIdx = 0;
        }
      } catch (e) {
        console.warn('Template storyboard load failed:', e);
      }
    }

    if (!storyboardLoaded) init();
    showApp();
    // Re-render after a short delay to let layer images finish loading
    setTimeout(() => updateAll(), 300);
  } catch (e) {
    console.error('Template load failed:', e);
    showApp();
  }
}

// New project button → show form
document.getElementById('welcomeNewProject')?.addEventListener('click', () => {
  document.getElementById('welcomeForm')!.style.display = '';
  (document.getElementById('welcomeProjectName') as HTMLInputElement).focus();
});

document.getElementById('welcomeFormCancel')?.addEventListener('click', () => {
  document.getElementById('welcomeForm')!.style.display = 'none';
});

// Browse workspace path
document.getElementById('welcomeBrowsePath')?.addEventListener('click', async () => {
  const api = (window as any).electronAPI;
  if (!api?.openFolderDialog) return;
  const dir = await api.openFolderDialog();
  if (dir) {
    (document.getElementById('welcomeWorkspacePath') as HTMLInputElement).value = dir;
  }
});

// Create project from form
document.getElementById('welcomeFormCreate')?.addEventListener('click', async () => {
  const name = (document.getElementById('welcomeProjectName') as HTMLInputElement).value.trim() || 'Untitled';
  const wsPath = (document.getElementById('welcomeWorkspacePath') as HTMLInputElement).value;
  const format = (document.getElementById('welcomeFormat') as HTMLSelectElement).value;
  const api = (window as any).electronAPI;

  if (!wsPath) {
    const dir = await api?.openFolderDialog?.();
    if (!dir) return;
    (document.getElementById('welcomeWorkspacePath') as HTMLInputElement).value = dir;
    return; // user needs to click Create again after choosing
  }

  if (api?.projectCreate) {
    const dir = await api.projectCreate(wsPath, name, format);
    if (!dir) return;
    projectDir = dir;
  }

  formatSelect.value = format;
  scenarioData = createScenarioData();
  bibleData = createBibleData();
  init(); // creates storyboard chapters from scenario
  await saveProject();
  document.getElementById('welcomeForm')!.style.display = 'none';
  showApp();
});

// Open existing project
document.getElementById('welcomeOpenProject')?.addEventListener('click', async () => {
  const api = (window as any).electronAPI;
  if (!api?.openFolderDialog) return;
  const dir = await api.openFolderDialog();
  if (!dir) return;

  await openProjectFromDir(dir);
});

async function openProjectFromDir(dir: string) {
  const api = (window as any).electronAPI;

  // Detect if this is a valid project by checking for project.json
  const projectJson = api?.projectLoadFile ? await api.projectLoadFile(dir, 'project.json') : null;

  if (!projectJson) {
    // Not a project — check if it contains a subfolder that is a project
    const files = api?.projectListFiles ? await api.projectListFiles(dir, '.') : [];
    let found = false;
    for (const f of files) {
      if (f === 'project.json') { found = true; break; }
    }
    // Check subdirs
    if (!found) {
      for (const f of files) {
        const sub = api?.projectLoadFile ? await api.projectLoadFile(dir + '/' + f, 'project.json') : null;
        if (sub) {
          dir = dir + '/' + f;
          found = true;
          break;
        }
      }
    }
    if (!found) {
      alert('No project found in this folder. A valid project needs a project.json file.');
      return;
    }
  }

  projectDir = dir;
  await loadProject();

  // Read project name from project.json
  let projectName = dir.split('/').pop() || 'Project';
  try {
    const meta = JSON.parse(await api.projectLoadFile(dir, 'project.json'));
    if (meta.name) projectName = meta.name;
  } catch {}

  // Register it if not already in registry
  if (api?.registryList && api?.registryAdd) {
    const existing = await api.registryList();
    if (!existing.some((e: any) => e.path === dir)) {
      await api.registryAdd({
        id: '',
        name: projectName,
        path: dir,
        format: 'manga',
        thumbnail: '',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        revisions: 0,
      });
    }
  }

  showApp();
}

// Tutorial template
// Tutorial script is loaded from templates/tutorial/scenario/chapter-1.md via IPC

document.getElementById('welcomeTemplate')?.addEventListener('click', async () => {
  try {
    projectDir = null;
    const api = (window as any).electronAPI;
    const files = api?.loadTemplate ? await api.loadTemplate('tutorial') : null;

    if (files) {
      // ── Load Bible from JSON ──
      if (files['bible.json']) {
        const raw = JSON.parse(files['bible.json']);
        const assetKeys = Object.keys(files).filter(k => k.startsWith('assets/'));
        const assetMap: Record<string, string> = {};
        for (const k of assetKeys) assetMap[k.replace('assets/', '')] = files[k];
        bibleData = parseBibleJson(raw, assetMap);
      }

      // ── Load Scenario from MD files ──
      const scenarioFiles = Object.keys(files).filter(k => k.startsWith('scenario/') && k.endsWith('.md')).sort();
      if (scenarioFiles.length > 0) {
        scenarioData = createScenarioData();
        scenarioData.chapters[0].pages[0].sequences[0].text = files[scenarioFiles[0]];
      }
    } else {
      // Fallback if no IPC
      bibleData = createTemplateBible();
      scenarioData = createScenarioData();
    }

    activeChapterIdx = 0;
    activePageIdx = 0;
    activeSeqIdx = 0;

    try { renderBibleCardGrid(); } catch(e) { console.warn('bible:', e); }
    try { renderScenarioTree(); loadActiveSequence(); } catch(e) { console.warn('scenario:', e); }

    showApp();
  } catch (e) {
    console.error('Tutorial load failed:', e);
    showApp();
  }
});

// Load welcome screen data
loadRecentProjects();
loadTemplatesList();

// ── Start ──
init();
