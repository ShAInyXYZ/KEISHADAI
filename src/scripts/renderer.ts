import { Frame, Point, insetPolygonPerEdge, computeReadingOrder } from './geometry';
import { Page } from './page';

/** Scenario text overlay for a single frame/sequence */
export interface FrameOverlay {
  seqLabel: string;       // e.g. "Seq 3 — The Alley"
  dialogues: string[];    // e.g. ["LEA: You saw it.", "KAI: The whole country saw it."]
  description: string;    // action/narration (first few words)
}

/** Full page overlay from scenario data */
export interface PageOverlay {
  pageLabel: string;      // e.g. "Page 1 — The Apartment"
  chapterLabel: string;   // e.g. "Ch 1 — The Awakening"
  frames: FrameOverlay[]; // indexed by reading order (0-based)
}

export interface RenderState {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  scale: number;
  offsetX: number;
  offsetY: number;
  gutter: number;
  hoveredFrameId: number | null;
  cutPoints: Point[];
  snapPreview: Point | null;
  hoveredEdge: { frameId: number; edgeIndex: number } | null;
  cutTargetFrameId: number | null;
  /** Vertex being dragged: [frameId, vertexIndex] */
  draggingVertex: { frameId: number; vertexIndex: number } | null;
  /** Hovered vertex for cursor feedback */
  hoveredVertex: { frameId: number; vertexIndex: number } | null;
  tool: 'select' | 'cut';
  fontFamily: string;
  /** Active ruler snap lines (percentage, e.g. 30 = 30%). null = no snap. */
  rulerSnapX: number | null;
  rulerSnapY: number | null;
}

export function screenToPage(r: RenderState, sx: number, sy: number): Point {
  return {
    x: (sx - r.offsetX) / r.scale,
    y: (sy - r.offsetY) / r.scale,
  };
}

export function pageToScreen(r: RenderState, px: number, py: number): { x: number; y: number } {
  return {
    x: px * r.scale + r.offsetX,
    y: py * r.scale + r.offsetY,
  };
}

export function fitPage(
  canvas: HTMLCanvasElement, pageW: number, pageH: number
): { scale: number; offsetX: number; offsetY: number } {
  const pad = 60;
  const availW = canvas.width - pad * 2;
  const availH = canvas.height - pad * 2;
  const scale = Math.min(availW / pageW, availH / pageH);
  const offsetX = (canvas.width - pageW * scale) / 2;
  const offsetY = (canvas.height - pageH * scale) / 2;
  return { scale, offsetX, offsetY };
}

export interface LayerTransformMap { [layerId: number]: { offsetX: number; offsetY: number; scaleX: number; scaleY: number } }

export interface CaseModeState {
  frameId: number;
  layerId: number | null;
}

export function render(r: RenderState, page: Page, overlay?: PageOverlay, transforms?: LayerTransformMap, caseModeState?: CaseModeState) {
  const { ctx, canvas, scale, offsetX, offsetY, gutter } = r;
  const dpr = window.devicePixelRatio || 1;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * offsetX, dpr * offsetY);

  // Page background
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, page.format.width, page.format.height);

  // Page border
  ctx.strokeStyle = 'rgba(0,0,0,0.3)';
  ctx.lineWidth = 1 / scale;
  ctx.strokeRect(0, 0, page.format.width, page.format.height);

  // Margin guide
  const m = page.margin;
  if (m > 0) {
    ctx.setLineDash([8 / scale, 4 / scale]);
    ctx.strokeStyle = 'rgba(0, 150, 255, 0.25)';
    ctx.lineWidth = 1 / scale;
    ctx.strokeRect(m, m, page.format.width - m * 2, page.format.height - m * 2);
    ctx.setLineDash([]);
  }

  // Draw frames
  const halfGutter = gutter / 2;
  const isCutMode = r.tool === 'cut';
  const rtl = page.format.readingOrder === 'rtl';
  const readingOrder = computeReadingOrder(page.frames, rtl);

  for (const frame of page.frames) {
    // Use per-edge gutter: outer edges get 0, inner edges get halfGutter
    const inset = insetPolygonPerEdge(frame.vertices, frame.outerEdges, halfGutter);
    if (inset.length < 3) continue;

    // Frame fill
    ctx.beginPath();
    ctx.moveTo(inset[0].x, inset[0].y);
    for (let i = 1; i < inset.length; i++) {
      ctx.lineTo(inset[i].x, inset[i].y);
    }
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();

    // Draw layer images (bottom to top), clipped to frame
    if (frame.layers && frame.layers.length > 0) {
      // Compute bounding box of inset polygon
      let fMinX = Infinity, fMinY = Infinity, fMaxX = -Infinity, fMaxY = -Infinity;
      for (const v of inset) {
        if (v.x < fMinX) fMinX = v.x;
        if (v.y < fMinY) fMinY = v.y;
        if (v.x > fMaxX) fMaxX = v.x;
        if (v.y > fMaxY) fMaxY = v.y;
      }
      const fW = fMaxX - fMinX;
      const fH = fMaxY - fMinY;

      for (const layer of frame.layers) {
        if (!layer.visible) continue;

        // ── Balloon layer ──
        if (layer.type === 'balloon') {
          if (!layer.balloonText) continue;
          ctx.save();
          ctx.globalAlpha = layer.opacity;

          const lt = transforms?.[layer.id];
          const cx = fMinX + fW / 2 + (lt?.offsetX || 0);
          const cy = fMinY + fH / 2 + (lt?.offsetY || 0);
          const sf = lt?.scaleX || 1;

          const fontSize = (layer.balloonFontSize || 28) * sf;
          const fontFamily = `'${r.fontFamily}', sans-serif`;
          ctx.font = `bold ${fontSize}px ${fontFamily}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';

          const lines = layer.balloonText.split('\n');
          const lineHeight = fontSize * 1.3;
          let maxLineW = 0;
          for (const line of lines) {
            const w = ctx.measureText(line).width;
            if (w > maxLineW) maxLineW = w;
          }

          const padX = fontSize * 0.8;
          const padY = fontSize * 0.6;
          const bw = maxLineW + padX * 2;
          const bh = lines.length * lineHeight + padY * 2;
          const bx = cx - bw / 2;
          const by = cy - bh / 2;
          const style = layer.balloonStyle || 'speech';
          const tailW = (layer.balloonTailWidth || 10) * sf;
          const tailTipX = cx + (layer.balloonTailTipX || 0);
          const tailTipY = by + bh + (layer.balloonTailTipY || fontSize * 1.2);

          // Draw balloon shape
          ctx.beginPath();
          if (style === 'thought') {
            const rx = bw / 2, ry = bh / 2;
            ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
          } else if (style === 'shout' || style === 'sfx') {
            const spikes = 12;
            const outerR = Math.max(bw, bh) / 2 * 1.15;
            const innerR = outerR * 0.78;
            for (let s = 0; s < spikes * 2; s++) {
              const angle = (s * Math.PI) / spikes - Math.PI / 2;
              const r2 = s % 2 === 0 ? outerR : innerR;
              const px = cx + Math.cos(angle) * r2 * (bw / bh > 1 ? 1 : bh / bw * 0.7);
              const py = cy + Math.sin(angle) * r2 * (bh / bw > 1 ? 1 : bw / bh * 0.7);
              if (s === 0) ctx.moveTo(px, py);
              else ctx.lineTo(px, py);
            }
            ctx.closePath();
          } else if (style === 'narration') {
            ctx.rect(bx, by, bw, bh);
          } else if (style === 'speech') {
            // Rounded rect with integrated tail
            const cr = fontSize * 0.5;
            const tL = cx - tailW;
            const tR = cx + tailW;
            ctx.moveTo(bx + cr, by);
            ctx.lineTo(bx + bw - cr, by);
            ctx.arcTo(bx + bw, by, bx + bw, by + cr, cr);
            ctx.lineTo(bx + bw, by + bh - cr);
            ctx.arcTo(bx + bw, by + bh, bx + bw - cr, by + bh, cr);
            ctx.lineTo(tR, by + bh);
            ctx.lineTo(tailTipX, tailTipY);
            ctx.lineTo(tL, by + bh);
            ctx.lineTo(bx + cr, by + bh);
            ctx.arcTo(bx, by + bh, bx, by + bh - cr, cr);
            ctx.lineTo(bx, by + cr);
            ctx.arcTo(bx, by, bx + cr, by, cr);
            ctx.closePath();
          } else {
            const cr = fontSize * 0.5;
            ctx.roundRect(bx, by, bw, bh, cr);
          }

          // Fill & stroke
          const sw = 2 * sf;
          if (style === 'sfx') {
            ctx.strokeStyle = '#000000';
            ctx.lineWidth = sw * 1.5;
            ctx.stroke();
          } else {
            ctx.fillStyle = '#ffffff';
            ctx.fill();
            ctx.strokeStyle = '#000000';
            ctx.lineWidth = style === 'whisper' ? sw * 0.5 : sw;
            if (style === 'whisper') ctx.setLineDash([6 * sf, 4 * sf]);
            ctx.stroke();
            if (style === 'whisper') ctx.setLineDash([]);
          }

          // Thought bubbles
          if (style === 'thought') {
            const dotX = cx + bw * 0.15;
            for (let d = 0; d < 3; d++) {
              const dr = (3 - d) * 4 * sf;
              const dy2 = by + bh + (d + 1) * fontSize * 0.5;
              ctx.beginPath();
              ctx.arc(dotX + d * fontSize * 0.2, dy2, dr, 0, Math.PI * 2);
              ctx.fillStyle = '#ffffff';
              ctx.fill();
              ctx.strokeStyle = '#000000';
              ctx.lineWidth = sw;
              ctx.stroke();
            }
          }

          // Tail tip marker (only in case mode when this layer is selected)
          if (caseModeState?.layerId === layer.id && (style === 'speech' || style === 'thought')) {
            ctx.beginPath();
            ctx.arc(tailTipX, tailTipY, 6 / scale, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(78,168,255,0.8)';
            ctx.fill();
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 1.5 / scale;
            ctx.stroke();
          }

          // Draw text
          ctx.fillStyle = '#000000';
          ctx.font = `bold ${fontSize}px ${fontFamily}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          const textStartY = cy - ((lines.length - 1) * lineHeight) / 2;
          for (let li = 0; li < lines.length; li++) {
            ctx.fillText(lines[li], cx, textStartY + li * lineHeight);
          }

          ctx.restore();
          continue;
        }

        // ── Image layer ──
        if (!layer.imageData) continue;

        // Get or create cached HTMLImageElement
        const cacheKey = `__img_${layer.id}`;
        let img = (layer as any)[cacheKey] as HTMLImageElement | undefined;
        if (!img || img.src !== layer.imageData) {
          img = new Image();
          img.src = layer.imageData;
          (layer as any)[cacheKey] = img;
          // Trigger re-render when loaded
          img.onload = () => { render(r, page, overlay); };
        }
        if (!img.complete || img.naturalWidth === 0) continue;

        ctx.save();
        ctx.globalAlpha = layer.opacity;
        if (layer.blendMode && layer.blendMode !== 'normal') {
          ctx.globalCompositeOperation = layer.blendMode as GlobalCompositeOperation;
        }

        // Clip to frame polygon
        ctx.beginPath();
        ctx.moveTo(inset[0].x, inset[0].y);
        for (let i = 1; i < inset.length; i++) ctx.lineTo(inset[i].x, inset[i].y);
        ctx.closePath();
        ctx.clip();

        // Draw image to cover the frame bounding box, with optional transform
        const imgRatio = img.naturalWidth / img.naturalHeight;
        const frameRatio = fW / fH;
        let drawW: number, drawH: number, drawX: number, drawY: number;

        if (imgRatio > frameRatio) {
          drawH = fH;
          drawW = fH * imgRatio;
          drawX = fMinX + (fW - drawW) / 2;
          drawY = fMinY;
        } else {
          drawW = fW;
          drawH = fW / imgRatio;
          drawX = fMinX;
          drawY = fMinY + (fH - drawH) / 2;
        }

        // Apply layer transform (move/scale)
        const lt = transforms?.[layer.id];
        if (lt) {
          drawX += lt.offsetX;
          drawY += lt.offsetY;
          drawW *= lt.scaleX;
          drawH *= lt.scaleY;
        }

        ctx.drawImage(img, drawX, drawY, drawW, drawH);
        ctx.restore();
      }
    }

    // Frame border
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 2.5 / scale;
    // Re-trace the path for border (clip consumed the previous one)
    ctx.beginPath();
    ctx.moveTo(inset[0].x, inset[0].y);
    for (let i = 1; i < inset.length; i++) ctx.lineTo(inset[i].x, inset[i].y);
    ctx.closePath();
    ctx.stroke();

    // Hover highlight (select mode)
    if (!isCutMode && r.hoveredFrameId === frame.id) {
      ctx.fillStyle = 'rgba(78, 168, 255, 0.08)';
      ctx.fill();
    }

    // Cut target tint
    if (isCutMode && r.cutTargetFrameId === frame.id) {
      ctx.fillStyle = 'rgba(255, 68, 102, 0.04)';
      ctx.fill();
    }

    // Selected highlight
    if (frame.selected) {
      ctx.strokeStyle = '#4ea8ff';
      ctx.lineWidth = 3 / scale;
      ctx.stroke();
    }

    // Reading order number — badge at the top-right vertex of the inset polygon
    const frameIdx = page.frames.indexOf(frame);
    const orderNum = readingOrder[frameIdx];

    // Find the vertex of the inset polygon closest to "top-right":
    // score each vertex by (x - y) — highest score = most top-right
    let bestVert = inset[0];
    let bestScore = -Infinity;
    for (const v of inset) {
      const score = v.x - v.y; // high x, low y = top-right
      if (score > bestScore) {
        bestScore = score;
        bestVert = v;
      }
    }

    // Offset inward from that vertex
    const pad = 18 / scale;
    const badgeX = bestVert.x - pad;
    const badgeY = bestVert.y + pad;

    const badgeR = Math.abs(10 / scale);
    if (badgeR < 0.1) continue;
    ctx.beginPath();
    ctx.arc(badgeX, badgeY, badgeR, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.font = `bold ${11 / scale}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${orderNum}`, badgeX, badgeY);

    // ── Scenario text overlay inside frame (hidden when frame has image layers) ──
    const hasVisibleImages = frame.layers?.some(l => l.visible && l.imageData);
    if (overlay && !hasVisibleImages) {
      const ff = `'${r.fontFamily}', sans-serif`;
      const seqIdx = orderNum - 1; // reading order is 1-based
      const fo = overlay.frames[seqIdx];
      if (fo) {
        // Find the widest horizontal band in the polygon to place text
        const textRegion = findWidestRegion(inset, scale);
        if (textRegion) {
          const inPad = 12 / scale;
          const textX = textRegion.left + inPad;
          const textW = textRegion.width - inPad * 2 - 24 / scale;
          let textY = textRegion.top + inPad;
          const maxTextY = textRegion.bottom - inPad;

          ctx.save();
          ctx.beginPath();
          ctx.moveTo(inset[0].x, inset[0].y);
          for (let i = 1; i < inset.length; i++) ctx.lineTo(inset[i].x, inset[i].y);
          ctx.closePath();
          ctx.clip();

          const regionH = textRegion.bottom - textRegion.top;

          // Sequence label
          const labelSize = Math.max(9, Math.min(13, regionH * 0.06)) / scale;
          ctx.font = `bold ${labelSize}px ${ff}`;
          ctx.fillStyle = 'rgba(0,0,0,0.45)';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'top';
          ctx.fillText(fo.seqLabel, textX, textY);
          textY += labelSize * 1.4;

          // Description (word-wrapped)
          if (fo.description && textY < maxTextY) {
            const descSize = Math.max(7, Math.min(10, regionH * 0.045)) / scale;
            ctx.font = `${descSize}px ${ff}`;
            ctx.fillStyle = 'rgba(0,0,0,0.3)';
            const descLines = wrapText(ctx, fo.description, textW);
            for (const dl of descLines) {
              if (textY + descSize > maxTextY) break;
              ctx.fillText(dl, textX, textY);
              textY += descSize * 1.3;
            }
            textY += 2 / scale;
          }

          // Dialogues — each in a rounded bubble with wrapped text
          const dlgSize = Math.max(7, Math.min(11, regionH * 0.05)) / scale;
          const bubblePadX = 8 / scale;
          const bubblePadY = 5 / scale;
          const bubbleGap = 4 / scale;
          const bubbleRadius = 6 / scale;
          const bubbleMaxW = textW;
          const lineH = dlgSize * 1.3;

          for (const dlg of fo.dialogues) {
            const colonIdx = dlg.indexOf(':');
            const isInner = dlg.toLowerCase().includes('(inner)');
            const innerW = bubbleMaxW - bubblePadX * 2;

            // Build wrapped lines for the bubble
            const bubbleLines: { text: string; font: string; color: string; x: number }[] = [];

            if (colonIdx > 0) {
              const speaker = dlg.slice(0, colonIdx + 1) + ' ';
              const text = dlg.slice(colonIdx + 1).trim();
              ctx.font = `bold ${dlgSize}px ${ff}`;
              const speakerW = ctx.measureText(speaker).width;

              // Wrap the dialogue text, first line offset by speaker width
              ctx.font = `${dlgSize}px ${ff}`;
              const words = text.split(/\s+/);
              let line = '';
              let firstLine = true;
              const availFirst = innerW - speakerW;

              for (const word of words) {
                const test = line ? line + ' ' + word : word;
                const maxW = firstLine ? availFirst : innerW;
                if (ctx.measureText(test).width > maxW && line) {
                  if (firstLine) {
                    bubbleLines.push({ text: speaker, font: `bold ${dlgSize}px ${ff}`, color: 'rgba(78, 168, 255, 0.7)', x: 0 });
                    bubbleLines[bubbleLines.length - 1].text = speaker;
                    // Append text on same visual line — store as combined entry
                    bubbleLines.push({ text: line, font: `${dlgSize}px ${ff}`, color: 'rgba(0,0,0,0.4)', x: speakerW });
                    // Mark that speaker line and first text share a row
                    bubbleLines[bubbleLines.length - 2].text = '__SPEAKER__';
                    bubbleLines[bubbleLines.length - 1].text = line;
                    firstLine = false;
                  } else {
                    bubbleLines.push({ text: line, font: `${dlgSize}px ${ff}`, color: 'rgba(0,0,0,0.4)', x: 0 });
                  }
                  line = word;
                } else {
                  line = test;
                }
              }
              // Last line
              if (firstLine) {
                bubbleLines.push({ text: '__SPEAKER__', font: `bold ${dlgSize}px ${ff}`, color: 'rgba(78, 168, 255, 0.7)', x: 0 });
                bubbleLines.push({ text: line, font: `${dlgSize}px ${ff}`, color: 'rgba(0,0,0,0.4)', x: speakerW });
              } else {
                if (line) bubbleLines.push({ text: line, font: `${dlgSize}px ${ff}`, color: 'rgba(0,0,0,0.4)', x: 0 });
              }

              // Count actual visual rows (speaker+text on same row count as 1)
              var rowCount = 0;
              for (let li = 0; li < bubbleLines.length; li++) {
                if (bubbleLines[li].text === '__SPEAKER__') { rowCount++; li++; } // skip paired text
                else rowCount++;
              }
              var speakerStr = speaker;
            } else {
              ctx.font = `italic ${dlgSize}px ${ff}`;
              const wrapped = wrapText(ctx, dlg, innerW);
              for (const wl of wrapped) {
                bubbleLines.push({ text: wl, font: `italic ${dlgSize}px ${ff}`, color: 'rgba(0,0,0,0.4)', x: 0 });
              }
              var rowCount = wrapped.length;
              var speakerStr = '';
            }

            const bubbleH = rowCount * lineH + bubblePadY * 2;
            if (textY + bubbleH + bubbleGap > maxTextY) break;

            // Compute bubble width — fit to content
            let maxLineW = 0;
            for (let li = 0; li < bubbleLines.length; li++) {
              const bl = bubbleLines[li];
              ctx.font = bl.font;
              let lw = bl.x + ctx.measureText(bl.text).width;
              if (bl.text === '__SPEAKER__' && li + 1 < bubbleLines.length) {
                ctx.font = bubbleLines[li].font;
                const sw = ctx.measureText(speakerStr).width;
                ctx.font = bubbleLines[li + 1].font;
                lw = sw + ctx.measureText(bubbleLines[li + 1].text).width;
              }
              if (lw > maxLineW) maxLineW = lw;
            }
            const bubbleW = Math.min(maxLineW + bubblePadX * 2, bubbleMaxW);

            // Draw bubble
            const bx = textX;
            const by = textY;
            ctx.beginPath();
            ctx.roundRect(bx, by, bubbleW, bubbleH, bubbleRadius);
            ctx.fillStyle = isInner ? 'rgba(200,200,220,0.12)' : 'rgba(255,255,255,0.5)';
            ctx.fill();
            ctx.strokeStyle = isInner ? 'rgba(0,0,0,0.15)' : 'rgba(0,0,0,0.2)';
            ctx.lineWidth = 1 / scale;
            if (isInner) ctx.setLineDash([3 / scale, 2 / scale]);
            ctx.stroke();
            ctx.setLineDash([]);

            // Draw text lines inside bubble
            const txInner = bx + bubblePadX;
            let tyLine = by + bubblePadY;
            ctx.textBaseline = 'top';

            for (let li = 0; li < bubbleLines.length; li++) {
              const bl = bubbleLines[li];
              if (bl.text === '__SPEAKER__') {
                // Draw speaker + paired text on same row
                ctx.font = bl.font;
                ctx.fillStyle = bl.color;
                ctx.fillText(speakerStr, txInner, tyLine);
                if (li + 1 < bubbleLines.length) {
                  li++;
                  const tl = bubbleLines[li];
                  ctx.font = tl.font;
                  ctx.fillStyle = tl.color;
                  ctx.fillText(tl.text, txInner + tl.x, tyLine);
                }
                tyLine += lineH;
              } else {
                ctx.font = bl.font;
                ctx.fillStyle = bl.color;
                ctx.fillText(bl.text, txInner + bl.x, tyLine);
                tyLine += lineH;
              }
            }

            textY += bubbleH + bubbleGap;
          }

          ctx.restore();
        }
      }
    }
  }

  // ── Page / Chapter header inside top margin ──
  if (overlay && m > 0) {
    const hdrFont = `'${r.fontFamily}', sans-serif`;
    const hdrFontSize = 12 / scale;
    ctx.font = `600 ${hdrFontSize}px ${hdrFont}`;
    ctx.textBaseline = 'middle';
    const headerY = m / 2;

    // Page label (left)
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.fillText(overlay.pageLabel, m, headerY);

    // Chapter label (right)
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(0,0,0,0.2)';
    ctx.fillText(overlay.chapterLabel, page.format.width - m, headerY);
  }

  // ── Cut mode overlays ──
  if (isCutMode) {
    // Draw editable green anchors on all vertices except the 4 margin corners
    const margin = page.margin;
    const pw = page.format.width;
    const ph = page.format.height;
    const marginCorners = [
      { x: margin, y: margin },
      { x: pw - margin, y: margin },
      { x: pw - margin, y: ph - margin },
      { x: margin, y: ph - margin },
    ];
    const isCorner = (v: Point) => marginCorners.some(
      c => Math.abs(c.x - v.x) < 2 && Math.abs(c.y - v.y) < 2
    );

    const drawnPoints = new Set<string>();
    for (const frame of page.frames) {
      for (let i = 0; i < frame.vertices.length; i++) {
        const v = frame.vertices[i];
        if (isCorner(v)) continue; // skip outer corners
        const key = `${Math.round(v.x)},${Math.round(v.y)}`;
        if (drawnPoints.has(key)) continue;
        drawnPoints.add(key);

        let isHovered = false;
        if (r.hoveredVertex) {
          const hf = page.frames.find(f => f.id === r.hoveredVertex!.frameId);
          if (hf) {
            const hv = hf.vertices[r.hoveredVertex!.vertexIndex];
            isHovered = Math.abs(v.x - hv.x) < 2 && Math.abs(v.y - hv.y) < 2;
          }
        }
        const isDragging = r.draggingVertex &&
          r.draggingVertex.frameId === frame.id &&
          r.draggingVertex.vertexIndex === i;
        drawVertexAnchor(ctx, v, scale, !!(isHovered || isDragging));
      }
    }
    // Highlight hovered edge
    if (r.hoveredEdge) {
      const frame = page.frames.find(f => f.id === r.hoveredEdge!.frameId);
      if (frame) {
        const verts = frame.vertices;
        const ei = r.hoveredEdge.edgeIndex;
        const a = verts[ei];
        const b = verts[(ei + 1) % verts.length];

        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.strokeStyle = 'rgba(255, 68, 102, 0.6)';
        ctx.lineWidth = 3 / scale;
        ctx.stroke();
      }
    }

    // Placed cut anchors
    for (const pt of r.cutPoints) {
      drawCutAnchor(ctx, pt, scale, false);
    }

    // Snap preview
    if (r.snapPreview) {
      drawCutAnchor(ctx, r.snapPreview, scale, true);
    }

    // Dashed cut line
    if (r.cutPoints.length === 1 && r.snapPreview) {
      ctx.beginPath();
      ctx.setLineDash([8 / scale, 6 / scale]);
      ctx.moveTo(r.cutPoints[0].x, r.cutPoints[0].y);
      ctx.lineTo(r.snapPreview.x, r.snapPreview.y);
      ctx.strokeStyle = '#ff4466';
      ctx.lineWidth = 2 / scale;
      ctx.stroke();
      ctx.setLineDash([]);
    }

  }

  // ── Layer bounding box overlay (case mode) ──
  if (caseModeState && caseModeState.layerId !== null) {
    const frame = page.frames.find(f => f.id === caseModeState.frameId);
    if (frame) {
      const layer = frame.layers?.find(l => l.id === caseModeState.layerId);
      if (layer) {
        // Compute frame inset bbox
        const bboxInset = insetPolygonPerEdge(frame.vertices, frame.outerEdges, gutter / 2);
        let fMinX = Infinity, fMinY = Infinity, fMaxX = -Infinity, fMaxY = -Infinity;
        for (const v of bboxInset) {
          if (v.x < fMinX) fMinX = v.x;
          if (v.y < fMinY) fMinY = v.y;
          if (v.x > fMaxX) fMaxX = v.x;
          if (v.y > fMaxY) fMaxY = v.y;
        }
        const fW = fMaxX - fMinX;
        const fH = fMaxY - fMinY;

        let drawX: number | null = null, drawY = 0, drawW = 0, drawH = 0;

        if (layer.type === 'balloon' && layer.balloonText) {
          // Compute balloon bbox (mirrors rendering logic)
          const lt = transforms?.[layer.id];
          const cx = fMinX + fW / 2 + (lt?.offsetX || 0);
          const cy = fMinY + fH / 2 + (lt?.offsetY || 0);
          const sf = lt?.scaleX || 1;
          const fontSize = (layer.balloonFontSize || 28) * sf;
          ctx.font = `bold ${fontSize}px '${r.fontFamily}', sans-serif`;
          const lines = layer.balloonText.split('\n');
          const lineHeight = fontSize * 1.3;
          let maxLineW = 0;
          for (const line of lines) { const w = ctx.measureText(line).width; if (w > maxLineW) maxLineW = w; }
          const padX = fontSize * 0.8, padY = fontSize * 0.6;
          drawW = maxLineW + padX * 2;
          drawH = lines.length * lineHeight + padY * 2;
          drawX = cx - drawW / 2;
          drawY = cy - drawH / 2;
        } else if (layer.imageData) {
          const cacheKey = `__img_${layer.id}`;
          const img = (layer as any)[cacheKey] as HTMLImageElement | undefined;
          if (img?.complete && img.naturalWidth > 0) {
            const imgRatio = img.naturalWidth / img.naturalHeight;
            const frameRatio = fW / fH;
            if (imgRatio > frameRatio) {
              drawH = fH; drawW = fH * imgRatio;
              drawX = fMinX + (fW - drawW) / 2; drawY = fMinY;
            } else {
              drawW = fW; drawH = fW / imgRatio;
              drawX = fMinX; drawY = fMinY + (fH - drawH) / 2;
            }
            const lt = transforms?.[layer.id];
            if (lt) {
              drawX += lt.offsetX; drawY += lt.offsetY;
              drawW *= lt.scaleX; drawH *= lt.scaleY;
            }
          }
        }

        if (drawX !== null) {
          ctx.save();
          ctx.setLineDash([6 / scale, 4 / scale]);
          ctx.strokeStyle = '#4ea8ff';
          ctx.lineWidth = 1.5 / scale;
          ctx.strokeRect(drawX, drawY, drawW, drawH);
          ctx.setLineDash([]);

          const hs = 5 / scale;
          const handles = [
            { x: drawX, y: drawY },                              // 0 top-left
            { x: drawX + drawW / 2, y: drawY },                  // 1 top-mid
            { x: drawX + drawW, y: drawY },                      // 2 top-right
            { x: drawX + drawW, y: drawY + drawH / 2 },          // 3 right-mid
            { x: drawX + drawW, y: drawY + drawH },              // 4 bottom-right
            { x: drawX + drawW / 2, y: drawY + drawH },          // 5 bottom-mid
            { x: drawX, y: drawY + drawH },                      // 6 bottom-left
            { x: drawX, y: drawY + drawH / 2 },                  // 7 left-mid
          ];
          for (const c of handles) {
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(c.x - hs, c.y - hs, hs * 2, hs * 2);
            ctx.strokeStyle = '#4ea8ff';
            ctx.lineWidth = 1.5 / scale;
            ctx.strokeRect(c.x - hs, c.y - hs, hs * 2, hs * 2);
          }
          ctx.restore();
        }
      }
    }
  }

  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

/** Diamond-shaped cut anchor with glow */
function drawCutAnchor(ctx: CanvasRenderingContext2D, p: Point, scale: number, preview: boolean) {
  const size = 6 / scale;

  // Glow
  ctx.beginPath();
  ctx.arc(p.x, p.y, size * 2, 0, Math.PI * 2);
  ctx.fillStyle = preview ? 'rgba(255,68,102,0.12)' : 'rgba(255,68,102,0.2)';
  ctx.fill();

  // Diamond
  ctx.beginPath();
  ctx.moveTo(p.x, p.y - size);
  ctx.lineTo(p.x + size, p.y);
  ctx.lineTo(p.x, p.y + size);
  ctx.lineTo(p.x - size, p.y);
  ctx.closePath();
  ctx.fillStyle = preview ? 'rgba(255,68,102,0.5)' : '#ff4466';
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.5 / scale;
  ctx.stroke();
}

/** Square vertex anchor for cut editing (green) */
function drawVertexAnchor(ctx: CanvasRenderingContext2D, p: Point, scale: number, active: boolean) {
  const size = active ? 6 / scale : 4 / scale;

  ctx.beginPath();
  ctx.rect(p.x - size, p.y - size, size * 2, size * 2);
  ctx.fillStyle = active ? '#22cc66' : 'rgba(34, 204, 102, 0.7)';
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.5 / scale;
  ctx.stroke();
}

/**
 * Find the widest usable region in a polygon for placing text.
 * Scans horizontal slices, finds the tallest band where width stays above 70% of max.
 */
function findWidestRegion(
  poly: Point[], scale: number
): { left: number; top: number; bottom: number; width: number } | null {
  if (poly.length < 3) return null;

  let minY = Infinity, maxY = -Infinity;
  for (const v of poly) {
    if (v.y < minY) minY = v.y;
    if (v.y > maxY) maxY = v.y;
  }

  const height = maxY - minY;
  if (height < 1) return null;

  // Sample horizontal spans at N evenly spaced Y positions
  const samples = 20;
  const step = height / samples;
  const spans: { y: number; left: number; right: number; width: number }[] = [];

  for (let i = 0; i <= samples; i++) {
    const y = minY + step * i + 0.5; // offset slightly to avoid exact vertices
    const xs = polygonHorizontalIntersections(poly, y);
    if (xs.length >= 2) {
      const left = Math.min(...xs);
      const right = Math.max(...xs);
      spans.push({ y, left, right, width: right - left });
    }
  }

  if (spans.length === 0) return null;

  const maxWidth = Math.max(...spans.map(s => s.width));
  const threshold = maxWidth * 0.7;

  // Find the longest contiguous run of spans above threshold
  let bestStart = 0, bestLen = 0;
  let curStart = 0, curLen = 0;
  for (let i = 0; i < spans.length; i++) {
    if (spans[i].width >= threshold) {
      if (curLen === 0) curStart = i;
      curLen++;
      if (curLen > bestLen) { bestLen = curLen; bestStart = curStart; }
    } else {
      curLen = 0;
    }
  }

  if (bestLen === 0) return null;

  const region = spans.slice(bestStart, bestStart + bestLen);
  const left = Math.max(...region.map(s => s.left));   // tightest left edge
  const right = Math.min(...region.map(s => s.right)); // tightest right edge

  return {
    left,
    top: region[0].y,
    bottom: region[region.length - 1].y,
    width: right - left,
  };
}

/** Get all X intersections of a horizontal line at Y with polygon edges */
function polygonHorizontalIntersections(poly: Point[], y: number): number[] {
  const xs: number[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if ((a.y <= y && b.y > y) || (b.y <= y && a.y > y)) {
      const t = (y - a.y) / (b.y - a.y);
      xs.push(a.x + t * (b.x - a.x));
    }
  }
  return xs;
}

/** Word-wrap text into lines that fit within maxWidth */
function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  if (maxWidth <= 0) return [text];
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const test = line ? line + ' ' + word : word;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = word;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);
  return lines.length > 0 ? lines : [''];
}

/** Truncate text to fit within maxWidth pixels */
function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (maxWidth <= 0) return '';
  if (ctx.measureText(text).width <= maxWidth) return text;
  let t = text;
  while (t.length > 0 && ctx.measureText(t + '…').width > maxWidth) {
    t = t.slice(0, -1);
  }
  return t + '…';
}

/** Render page thumbnail */
export function renderThumbnail(
  canvas: HTMLCanvasElement, page: Page, gutter: number
) {
  const ctx = canvas.getContext('2d')!;
  const { width, height } = page.format;

  const thumbW = 220;
  const thumbH = thumbW * (height / width);
  canvas.width = thumbW * 2;
  canvas.height = thumbH * 2;
  canvas.style.width = `${thumbW}px`;
  canvas.style.height = `${thumbH}px`;

  const scale = thumbW * 2 / width;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);

  const halfGutter = gutter / 2;
  for (const frame of page.frames) {
    const inset = insetPolygonPerEdge(frame.vertices, frame.outerEdges, halfGutter);
    if (inset.length < 3) continue;

    ctx.beginPath();
    ctx.moveTo(inset[0].x, inset[0].y);
    for (let i = 1; i < inset.length; i++) ctx.lineTo(inset[i].x, inset[i].y);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();

    // Draw layer images in thumbnail
    if (frame.layers && frame.layers.length > 0) {
      let fMinX = Infinity, fMinY = Infinity, fMaxX = -Infinity, fMaxY = -Infinity;
      for (const v of inset) {
        if (v.x < fMinX) fMinX = v.x;
        if (v.y < fMinY) fMinY = v.y;
        if (v.x > fMaxX) fMaxX = v.x;
        if (v.y > fMaxY) fMaxY = v.y;
      }
      const fW = fMaxX - fMinX;
      const fH = fMaxY - fMinY;

      for (const layer of frame.layers) {
        if (!layer.visible || !layer.imageData) continue;
        const cacheKey = `__img_${layer.id}`;
        let img = (layer as any)[cacheKey] as HTMLImageElement | undefined;
        if (!img || img.src !== layer.imageData) {
          img = new Image();
          img.src = layer.imageData;
          (layer as any)[cacheKey] = img;
          // Re-render thumbnail when image loads
          const c = canvas, p = page, g = gutter;
          img.onload = () => { renderThumbnail(c, p, g); };
        }
        if (!img.complete || img.naturalWidth === 0) continue;

        ctx.save();
        ctx.globalAlpha = layer.opacity;
        if (layer.blendMode && layer.blendMode !== 'normal') {
          ctx.globalCompositeOperation = layer.blendMode as GlobalCompositeOperation;
        }
        ctx.beginPath();
        ctx.moveTo(inset[0].x, inset[0].y);
        for (let i = 1; i < inset.length; i++) ctx.lineTo(inset[i].x, inset[i].y);
        ctx.closePath();
        ctx.clip();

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
        ctx.drawImage(img, drawX, drawY, drawW, drawH);
        ctx.restore();
      }
    }

    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 3 / scale;
    ctx.beginPath();
    ctx.moveTo(inset[0].x, inset[0].y);
    for (let i = 1; i < inset.length; i++) ctx.lineTo(inset[i].x, inset[i].y);
    ctx.closePath();
    ctx.stroke();
  }
}
