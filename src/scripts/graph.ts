/**
 * KEISHADAI — Relationship Graph (Pinboard style)
 * Renders characters as nodes, relationships as lines on a canvas.
 * Supports drag to move nodes, pan, zoom.
 */

import { CharacterEntity, GroupEntity, PropEntity, EnvironmentEntity, BibleEntity } from './bible';

interface GraphNode {
  id: number;
  name: string;
  type: string;
  x: number;
  y: number;
  radius: number;
  color: string;
  avatarUrl: string;
  avatarImg: HTMLImageElement | null;
}

interface GraphEdge {
  from: number;
  to: number;
  label: string;
  color: string;
}

export interface GraphState {
  nodes: GraphNode[];
  edges: GraphEdge[];
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  offsetX: number;
  offsetY: number;
  scale: number;
  dragging: GraphNode | null;
  panning: boolean;
  panStart: { x: number; y: number };
  hoveredNode: GraphNode | null;
}

const NODE_COLORS: Record<string, string> = {
  character: '#4ea8ff',
  environment: '#22cc66',
  prop: '#ffaa33',
  group: '#ff7b96',
};

export function buildGraph(entities: BibleEntity[], canvasW = 800, canvasH = 600): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const nameToId: Record<string, number> = {};

  // Separate entity types
  const chars = entities.filter(e => e.type === 'character') as CharacterEntity[];
  const groups = entities.filter(e => e.type === 'group') as GroupEntity[];
  const props = entities.filter(e => e.type === 'prop');
  const envs = entities.filter(e => e.type === 'environment');

  // Primary entities (characters + groups) go on the main circle
  const primary = [...chars, ...groups];
  const centerX = canvasW / 2;
  const centerY = canvasH / 2;
  const mainRadius = Math.max(180, Math.min(canvasW, canvasH) * 0.32, primary.length * 55);

  const nodeRadius: Record<string, number> = { character: 40, environment: 28, prop: 24, group: 45 };

  // Place primary entities on circle (or use saved positions)
  for (let i = 0; i < primary.length; i++) {
    const entity = primary[i];
    const angle = (i / primary.length) * Math.PI * 2 - Math.PI / 2;
    const avatarUrl = (entity as any).avatarUrl || '';
    const savedX = (entity as any).graphX;
    const savedY = (entity as any).graphY;
    const node: GraphNode = {
      id: entity.id,
      name: entity.name,
      type: entity.type,
      x: savedX != null ? savedX : centerX + Math.cos(angle) * mainRadius,
      y: savedY != null ? savedY : centerY + Math.sin(angle) * mainRadius,
      radius: nodeRadius[entity.type] || 30,
      color: NODE_COLORS[entity.type] || '#888',
      avatarUrl,
      avatarImg: null,
    };
    if (node.avatarUrl) { const img = new Image(); img.src = node.avatarUrl; node.avatarImg = img; }
    nodes.push(node);
    nameToId[entity.name.toLowerCase()] = entity.id;
  }

  // Find which character or group a prop/environment is associated with (by name mention)
  // Priority: name field match > description/notes match. Longest name first to avoid partial matches.
  function findOwner(entity: BibleEntity): GraphNode | null {
    const entityName = entity.name.toLowerCase();
    const fullText = [
      (entity as any).description || '',
      (entity as any).significance || '',
      (entity as any).notes || '',
      (entity as any).details || '',
    ].join(' ').toLowerCase();

    // Search both characters and groups, sorted by name length descending
    const candidates = [...chars, ...groups].sort((a, b) => b.name.length - a.name.length);

    // First pass: match in the entity's NAME (strongest signal)
    for (const c of candidates) {
      if (entityName.includes(c.name.toLowerCase())) {
        return nodes.find(n => n.id === c.id) || null;
      }
    }

    // Second pass: match in description/notes (weaker signal)
    for (const c of candidates) {
      if (fullText.includes(c.name.toLowerCase())) {
        return nodes.find(n => n.id === c.id) || null;
      }
    }

    return null;
  }

  // Place props and environments near their owner character, or on a secondary ring
  const secondary = [...props, ...envs];
  const orphans: BibleEntity[] = [];
  let satelliteIdx = 0;

  for (const entity of secondary) {
    const owner = findOwner(entity);
    const avatarUrl = (entity as any).avatarUrl || '';
    let x: number, y: number;

    const savedX = (entity as any).graphX;
    const savedY = (entity as any).graphY;
    const hasSaved = savedX != null && savedY != null;

    if (hasSaved) {
      x = savedX;
      y = savedY;
    } else if (owner) {
      const owned = nodes.filter(n => n.type === 'prop' || n.type === 'environment')
        .filter(n => {
          const ownerOfN = findOwner(entities.find(e => e.id === n.id)!);
          return ownerOfN?.id === owner.id;
        });
      const orbitIdx = owned.length;
      const orbitAngle = (orbitIdx * Math.PI * 2 / 5) - Math.PI / 4;
      const orbitDist = 90 + orbitIdx * 15;
      x = owner.x + Math.cos(orbitAngle) * orbitDist;
      y = owner.y + Math.sin(orbitAngle) * orbitDist;
    } else {
      orphans.push(entity);
      const angle = (satelliteIdx / Math.max(secondary.length, 4)) * Math.PI * 2;
      const outerRadius = mainRadius + 120;
      x = centerX + Math.cos(angle) * outerRadius;
      y = centerY + Math.sin(angle) * outerRadius;
      satelliteIdx++;
    }

    // Always create association edge if there's an owner
    if (owner) {
      edges.push({
        from: owner.id,
        to: entity.id,
        label: entity.type === 'prop' ? 'owns' : 'location',
        color: entity.type === 'prop' ? 'rgba(255,170,51,0.25)' : 'rgba(34,204,102,0.25)',
      });
    }

    const node: GraphNode = {
      id: entity.id,
      name: entity.name,
      type: entity.type,
      x, y,
      radius: nodeRadius[entity.type] || 24,
      color: NODE_COLORS[entity.type] || '#888',
      avatarUrl,
      avatarImg: null,
    };
    if (node.avatarUrl) { const img = new Image(); img.src = node.avatarUrl; node.avatarImg = img; }
    nodes.push(node);
    nameToId[entity.name.toLowerCase()] = entity.id;
  }

  // Create edges from character relationships
  for (const c of chars) {
    for (const rel of c.relationships || []) {
      const targetId = nameToId[rel.name.toLowerCase()];
      if (targetId !== undefined) {
        const exists = edges.some(e =>
          (e.from === c.id && e.to === targetId) || (e.from === targetId && e.to === c.id)
        );
        if (!exists) {
          edges.push({ from: c.id, to: targetId, label: rel.relation, color: 'rgba(255,255,255,0.35)' });
        }
      }
    }
  }

  // Create edges from group membership
  for (const f of groups) {
    for (const memberName of f.members || []) {
      const memberId = nameToId[memberName.toLowerCase()];
      if (memberId !== undefined) {
        edges.push({ from: f.id, to: memberId, label: 'member', color: 'rgba(255,120,150,0.35)' });
      }
    }
  }

  return { nodes, edges };
}

export function renderGraph(state: GraphState) {
  const { ctx, canvas, nodes, edges, offsetX, offsetY, scale } = state;
  const dpr = window.devicePixelRatio || 1;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  // Background grid
  ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * offsetX, dpr * offsetY);
  const gridSize = 40;
  ctx.strokeStyle = 'rgba(255,255,255,0.03)';
  ctx.lineWidth = 1 / scale;
  for (let x = -2000; x < 2000; x += gridSize) {
    ctx.beginPath();
    ctx.moveTo(x, -2000);
    ctx.lineTo(x, 2000);
    ctx.stroke();
  }
  for (let y = -2000; y < 2000; y += gridSize) {
    ctx.beginPath();
    ctx.moveTo(-2000, y);
    ctx.lineTo(2000, y);
    ctx.stroke();
  }

  // Draw edges
  for (const edge of edges) {
    const from = nodes.find(n => n.id === edge.from);
    const to = nodes.find(n => n.id === edge.to);
    if (!from || !to) continue;

    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.strokeStyle = edge.color;
    ctx.lineWidth = 2 / scale;
    ctx.stroke();

    // Edge label — offset from midpoint perpendicular to the edge to avoid overlap
    const mx = (from.x + to.x) / 2;
    const my = (from.y + to.y) / 2;

    // Perpendicular offset so labels don't sit on top of each other
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const len = Math.hypot(dx, dy) || 1;
    const perpX = -dy / len;
    const perpY = dx / len;
    const offsetDist = 14 / scale;
    const labelX = mx + perpX * offsetDist;
    const labelY = my + perpY * offsetDist;

    const label = edge.label.length > 35 ? edge.label.substring(0, 35) + '...' : edge.label;
    const fontSize = 10 / scale;
    ctx.font = `500 ${fontSize}px sans-serif`;
    const textW = ctx.measureText(label).width;
    const pillPad = 8 / scale;
    const pillH = 18 / scale;

    // Pill background
    const pillX = labelX - textW / 2 - pillPad;
    const pillY = labelY - pillH / 2 - 1 / scale;
    ctx.fillStyle = 'rgba(0,0,0,0.75)';
    ctx.beginPath();
    const pillR = 5 / scale;
    ctx.roundRect(pillX, pillY, textW + pillPad * 2, pillH, pillR);
    ctx.fill();

    // Text
    ctx.fillStyle = 'rgba(255,255,255,0.8)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, labelX, labelY);
  }

  // ── Helper: draw image center-cropped into a rect ──
  function drawCroppedImage(img: HTMLImageElement, dx: number, dy: number, dw: number, dh: number) {
    const imgAspect = img.naturalWidth / img.naturalHeight;
    const targetAspect = dw / dh;
    let sx = 0, sy = 0, sw = img.naturalWidth, sh = img.naturalHeight;
    if (imgAspect > targetAspect) {
      sw = img.naturalHeight * targetAspect;
      sx = (img.naturalWidth - sw) / 2;
    } else {
      sh = img.naturalWidth / targetAspect;
      sy = (img.naturalHeight - sh) * 0.2;
    }
    ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
  }

  // ── Helper: draw a polaroid/instax frame ──
  function drawPolaroid(x: number, y: number, w: number, h: number, rotation: number, img: HTMLImageElement | null, initial: string, color: string, isHovered: boolean) {
    const pad = 4;
    const bottomPad = 14;
    const frameW = w + pad * 2;
    const frameH = h + pad + bottomPad;
    const cornerR = 3;

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rotation);

    // Shadow
    ctx.shadowColor = 'rgba(0,0,0,0.4)';
    ctx.shadowBlur = 8;
    ctx.shadowOffsetX = 2;
    ctx.shadowOffsetY = 3;

    // White frame
    ctx.fillStyle = isHovered ? '#ffffff' : 'rgba(240,240,235,0.95)';
    ctx.beginPath();
    ctx.roundRect(-frameW / 2, -frameH / 2, frameW, frameH, cornerR);
    ctx.fill();

    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;

    // Image area
    const imgX = -w / 2;
    const imgY = -frameH / 2 + pad;
    if (img && img.complete) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(imgX, imgY, w, h);
      ctx.clip();
      drawCroppedImage(img, imgX, imgY, w, h);
      ctx.restore();
    } else {
      ctx.fillStyle = `${color}20`;
      ctx.fillRect(imgX, imgY, w, h);
      ctx.fillStyle = color;
      ctx.font = `bold 18px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(initial, 0, imgY + h / 2);
    }

    ctx.restore();
  }

  // Draw nodes — type-specific rendering
  for (const node of nodes) {
    const isHovered = state.hoveredNode?.id === node.id;
    const r = node.radius;

    if (node.type === 'character') {
      // ── Character: Instax photo ──
      const photoW = 56;
      const photoH = 68;
      const hoverBump = isHovered ? 1.08 : 1;

      ctx.save();
      ctx.translate(node.x, node.y);
      ctx.scale(hoverBump, hoverBump);
      ctx.translate(-node.x, -node.y);

      drawPolaroid(node.x, node.y, photoW, photoH, 0, node.avatarImg, node.name.charAt(0), node.color, isHovered);

      ctx.restore();

      // Name below
      const labelY = node.y + 52;
      ctx.fillStyle = isHovered ? '#fff' : 'rgba(255,255,255,0.8)';
      ctx.font = `600 11px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(node.name, node.x, labelY);
      ctx.fillStyle = 'rgba(255,255,255,0.25)';
      ctx.font = `8px sans-serif`;
      ctx.fillText(node.type, node.x, labelY + 14);

    } else if (node.type === 'group') {
      // ── Group: Stacked polaroids ──
      const photoW = 52;
      const photoH = 62;
      const hoverBump = isHovered ? 1.08 : 1;

      ctx.save();
      ctx.translate(node.x, node.y);
      ctx.scale(hoverBump, hoverBump);
      ctx.translate(-node.x, -node.y);

      // Back cards (no image, just white frames)
      drawPolaroid(node.x, node.y, photoW, photoH, 0.12, null, '', node.color, false);
      drawPolaroid(node.x, node.y, photoW, photoH, -0.08, null, '', node.color, false);
      // Front card with image
      drawPolaroid(node.x, node.y, photoW, photoH, 0.02, node.avatarImg, node.name.charAt(0), node.color, isHovered);

      ctx.restore();

      const labelY = node.y + 52;
      ctx.fillStyle = isHovered ? '#fff' : 'rgba(255,255,255,0.8)';
      ctx.font = `600 11px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(node.name, node.x, labelY);
      ctx.fillStyle = 'rgba(255,255,255,0.25)';
      ctx.font = `8px sans-serif`;
      ctx.fillText(node.type, node.x, labelY + 14);

    } else if (node.type === 'environment') {
      // ── Environment: Horizontal landscape card ──
      const cardW = 90;
      const cardH = 50;
      const cornerR = 5;
      const hoverBump = isHovered ? 1.06 : 1;

      ctx.save();
      ctx.translate(node.x, node.y);
      ctx.scale(hoverBump, hoverBump);
      ctx.translate(-node.x, -node.y);

      // Shadow
      ctx.shadowColor = 'rgba(0,0,0,0.35)';
      ctx.shadowBlur = 6;
      ctx.shadowOffsetY = 2;

      // Card background
      const cx = node.x - cardW / 2;
      const cy = node.y - cardH / 2;
      ctx.beginPath();
      ctx.roundRect(cx, cy, cardW, cardH, cornerR);

      if (node.avatarImg && node.avatarImg.complete) {
        ctx.save();
        ctx.clip();
        drawCroppedImage(node.avatarImg, cx, cy, cardW, cardH);
        ctx.restore();

        // Gradient overlay at bottom for readability
        ctx.beginPath();
        ctx.roundRect(cx, cy, cardW, cardH, cornerR);
        const grad = ctx.createLinearGradient(cx, cy + cardH * 0.4, cx, cy + cardH);
        grad.addColorStop(0, 'rgba(0,0,0,0)');
        grad.addColorStop(1, 'rgba(0,0,0,0.6)');
        ctx.fillStyle = grad;
        ctx.fill();
      } else {
        ctx.fillStyle = `${node.color}20`;
        ctx.fill();
      }

      // Border
      ctx.shadowColor = 'transparent';
      ctx.beginPath();
      ctx.roundRect(cx, cy, cardW, cardH, cornerR);
      ctx.strokeStyle = isHovered ? '#fff' : `${node.color}60`;
      ctx.lineWidth = isHovered ? 2 : 1;
      ctx.stroke();

      // Map pin icon (top-left)
      ctx.fillStyle = node.color;
      ctx.font = `10px sans-serif`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText('📍', cx + 4, cy + 4);

      ctx.restore();

      // Name below
      const labelY = node.y + cardH / 2 + 6;
      ctx.fillStyle = isHovered ? '#fff' : 'rgba(255,255,255,0.8)';
      ctx.font = `600 10px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(node.name, node.x, labelY);
      ctx.fillStyle = 'rgba(255,255,255,0.25)';
      ctx.font = `8px sans-serif`;
      ctx.fillText(node.type, node.x, labelY + 13);

    } else {
      // ── Props: Circle (existing style) ──
      const pr = r + (isHovered ? 3 : 0);

      if (isHovered) {
        ctx.beginPath();
        ctx.arc(node.x, node.y, pr + 6, 0, Math.PI * 2);
        ctx.fillStyle = `${node.color}15`;
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(node.x, node.y, pr, 0, Math.PI * 2);

      if (node.avatarImg && node.avatarImg.complete) {
        ctx.save();
        ctx.clip();
        drawCroppedImage(node.avatarImg, node.x - pr, node.y - pr, pr * 2, pr * 2);
        ctx.restore();
        ctx.beginPath();
        ctx.arc(node.x, node.y, pr, 0, Math.PI * 2);
        ctx.strokeStyle = isHovered ? '#fff' : node.color;
        ctx.lineWidth = isHovered ? 2.5 : 1.5;
        ctx.stroke();
      } else {
        ctx.fillStyle = `${node.color}25`;
        ctx.fill();
        ctx.strokeStyle = isHovered ? '#fff' : node.color;
        ctx.lineWidth = isHovered ? 2.5 : 1.5;
        ctx.stroke();
        ctx.fillStyle = node.color;
        ctx.font = `bold 13px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(node.name.charAt(0), node.x, node.y);
      }

      // Name below
      ctx.fillStyle = isHovered ? '#fff' : 'rgba(255,255,255,0.7)';
      ctx.font = `${isHovered ? 10 : 9}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(node.name, node.x, node.y + pr + 5);
      ctx.fillStyle = 'rgba(255,255,255,0.2)';
      ctx.font = `7px sans-serif`;
      ctx.fillText(node.type, node.x, node.y + pr + 16);
    }
  }

  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

export function nodeAtPoint(state: GraphState, screenX: number, screenY: number): GraphNode | null {
  const { nodes, offsetX, offsetY, scale } = state;
  const dpr = window.devicePixelRatio || 1;
  const wx = (screenX * dpr - dpr * offsetX) / (dpr * scale);
  const wy = (screenY * dpr - dpr * offsetY) / (dpr * scale);

  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    if (n.type === 'environment') {
      // Rectangular hit area for landscape cards
      const hw = 50 / scale, hh = 30 / scale;
      if (Math.abs(wx - n.x) < hw && Math.abs(wy - n.y) < hh) return n;
    } else if (n.type === 'character' || n.type === 'group') {
      // Rectangular hit area for polaroid frames
      const hw = 35 / scale, hh = 48 / scale;
      if (Math.abs(wx - n.x) < hw && Math.abs(wy - n.y) < hh) return n;
    } else {
      // Circle hit area for props
      const dist = Math.hypot(wx - n.x, wy - n.y);
      if (dist < n.radius + 5) return n;
    }
  }
  return null;
}

export function screenToWorld(state: GraphState, sx: number, sy: number): { x: number; y: number } {
  const dpr = window.devicePixelRatio || 1;
  return {
    x: (sx * dpr - dpr * state.offsetX) / (dpr * state.scale),
    y: (sy * dpr - dpr * state.offsetY) / (dpr * state.scale),
  };
}
