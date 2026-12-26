// Pure ES6 Zero-Dependency 2D Vector Boolean Operations Engine (PowerPoint "合并形状")
// Supports: Union (联合), Combine/XOR (组合), Fragment (拆分), Intersect (相交), Subtract (剪除)
// Handles collinear overlapping edges, concentric holes/donuts, SVG+HTML mixed shapes, and unique <defs> IDs.

const SVG_NS = 'http://www.w3.org/2000/svg';
const EPS = 1e-4;
let boolSeq = 0;

function ptKey(x, y) {
  return `${Math.round(x * 100)},${Math.round(y * 100)}`;
}

function signedArea(ring) {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % ring.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a * 0.5;
}

/** Even-odd point-in-polygon test against a multi-ring shape (handles holes like donuts!). */
function pointInShape(pt, rings) {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i].x, yi = ring[i].y;
      const xj = ring[j].x, yj = ring[j].y;
      const intersect =
        (yi > pt.y) !== (yj > pt.y) &&
        pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-12) + xi;
      if (intersect) inside = !inside;
    }
  }
  return inside;
}

/** Find a guaranteed interior point strictly inside `outerRing` and strictly outside all `holes`. */
function getInteriorPoint(outerRing, holes = []) {
  const allRings = [outerRing, ...holes];
  const ysSet = [];
  for (const r of allRings) {
    for (const p of r) ysSet.push(p.y);
  }
  ysSet.sort((a, b) => a - b);

  let bestPt = null;
  let bestSpan = -1;
  for (let k = 0; k < ysSet.length - 1; k++) {
    if (ysSet[k + 1] - ysSet[k] < 0.05) continue;
    const midY = (ysSet[k] + ysSet[k + 1]) / 2;
    const xs = [];
    for (const ring of allRings) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[i], b = ring[j];
        if ((a.y > midY) !== (b.y > midY)) {
          xs.push(a.x + ((midY - a.y) * (b.x - a.x)) / (b.y - a.y));
        }
      }
    }
    xs.sort((a, b) => a - b);
    for (let m = 0; m + 1 < xs.length; m += 2) {
      const span = xs[m + 1] - xs[m];
      if (span > bestSpan) {
        bestSpan = span;
        bestPt = { x: (xs[m] + xs[m + 1]) / 2, y: midY };
      }
    }
  }
  if (bestPt) return bestPt;
  let cx = 0, cy = 0;
  for (const p of outerRing) { cx += p.x; cy += p.y; }
  return { x: cx / Math.max(1, outerRing.length), y: cy / Math.max(1, outerRing.length) };
}

/** Flatten any HTML box or SVG shape into an array of closed rings in 1920x1080 slide coordinates. */
export function extractElementRings(el, win) {
  const tag = el.tagName.toLowerCase();
  const rect = el.getBoundingClientRect();

  if (tag !== 'svg') {
    const cs = win.getComputedStyle(el);
    const w = rect.width;
    const h = rect.height;
    let r = parseFloat(cs.borderTopLeftRadius) || 0;
    if (cs.borderTopLeftRadius.includes('%')) {
      r = (parseFloat(cs.borderTopLeftRadius) / 100) * Math.min(w, h);
    }
    r = Math.min(r, w / 2, h / 2);
    const pts = [];
    if (r < 1) {
      pts.push(
        { x: rect.left, y: rect.top },
        { x: rect.right, y: rect.top },
        { x: rect.right, y: rect.bottom },
        { x: rect.left, y: rect.bottom }
      );
    } else {
      const segs = 12;
      const corners = [
        { cx: rect.right - r, cy: rect.top + r, a0: -Math.PI / 2, a1: 0 },
        { cx: rect.right - r, cy: rect.bottom - r, a0: 0, a1: Math.PI / 2 },
        { cx: rect.left + r, cy: rect.bottom - r, a0: Math.PI / 2, a1: Math.PI },
        { cx: rect.left + r, cy: rect.top + r, a0: Math.PI, a1: Math.PI * 1.5 },
      ];
      for (const c of corners) {
        for (let i = 0; i <= segs; i++) {
          const a = c.a0 + ((c.a1 - c.a0) * i) / segs;
          pts.push({ x: c.cx + Math.cos(a) * r, y: c.cy + Math.sin(a) * r });
        }
      }
    }
    return [dedupeRing(pts)];
  }

  const vb = el.viewBox?.baseVal;
  const vbX = vb && vb.width ? vb.x : 0;
  const vbY = vb && vb.height ? vb.y : 0;
  const vbW = vb && vb.width ? vb.width : rect.width || 100;
  const vbH = vb && vb.height ? vb.height : rect.height || 100;
  const sx = rect.width / vbW;
  const sy = rect.height / vbH;
  const toSlide = (p) => ({ x: rect.left + (p.x - vbX) * sx, y: rect.top + (p.y - vbY) * sy });

  const rings = [];
  const prims = el.querySelectorAll('path, polygon, rect, circle, ellipse');
  for (const prim of prims) {
    if (prim.closest('defs')) continue;
    const ptTag = prim.tagName.toLowerCase();

    if (ptTag === 'polygon') {
      const pts = [];
      for (let i = 0; i < prim.points.numberOfItems; i++) {
        pts.push(toSlide(prim.points.getItem(i)));
      }
      if (pts.length >= 3) rings.push(dedupeRing(pts));
      continue;
    }

    if (ptTag === 'path') {
      const d = prim.getAttribute('d') || '';
      const subDs = d.match(/[Mm][^Mm]*/g) || [d];
      const doc = el.ownerDocument;
      for (const sub of subDs) {
        const tmp = doc.createElementNS(SVG_NS, 'path');
        tmp.setAttribute('d', sub.trim());
        el.appendChild(tmp);
        try {
          const len = tmp.getTotalLength();
          if (len > 1) {
            const steps = Math.max(24, Math.min(180, Math.ceil(len / 4)));
            const pts = [];
            for (let i = 0; i < steps; i++) {
              pts.push(toSlide(tmp.getPointAtLength((len * i) / steps)));
            }
            if (pts.length >= 3) rings.push(dedupeRing(pts));
          }
        } finally {
          tmp.remove();
        }
      }
      continue;
    }

    if (typeof prim.getTotalLength === 'function') {
      const len = prim.getTotalLength();
      const steps = ptTag === 'rect' ? 64 : 72;
      const pts = [];
      for (let i = 0; i < steps; i++) {
        pts.push(toSlide(prim.getPointAtLength((len * i) / steps)));
      }
      if (pts.length >= 3) rings.push(dedupeRing(pts));
    }
  }
  return rings;
}

function dedupeRing(pts) {
  const out = [];
  for (const p of pts) {
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > 0.25) {
      out.push(p);
    }
  }
  if (out.length > 2 && Math.hypot(out[0].x - out[out.length - 1].x, out[0].y - out[out.length - 1].y) <= 0.25) {
    out.pop();
  }
  return out;
}

function projectPointOnSeg(px, py, ax, ay, dx, dy, lenSq) {
  return ((px - ax) * dx + (py - ay) * dy) / lenSq;
}

/** Compute planar arrangement faces WITH hole containment tree (handles concentric shapes & donuts!). */
function computePlanarFaces(shapesRings) {
  const segs = [];
  for (const rings of shapesRings) {
    for (const ring of rings) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        if (Math.hypot(b.x - a.x, b.y - a.y) > 0.1) {
          segs.push({ a, b, splits: [0, 1] });
        }
      }
    }
  }

  // Pairwise intersection + collinear overlapping edge splitting
  for (let i = 0; i < segs.length; i++) {
    const s1 = segs[i];
    const ax = s1.a.x, ay = s1.a.y, bx = s1.b.x, by = s1.b.y;
    const minX1 = Math.min(ax, bx) - 1, maxX1 = Math.max(ax, bx) + 1;
    const minY1 = Math.min(ay, by) - 1, maxY1 = Math.max(ay, by) + 1;
    const dx1 = bx - ax, dy1 = by - ay;
    const len1Sq = dx1 * dx1 + dy1 * dy1;
    const len1 = Math.sqrt(len1Sq);

    for (let j = i + 1; j < segs.length; j++) {
      const s2 = segs[j];
      const cx = s2.a.x, cy = s2.a.y, dx = s2.b.x, dy = s2.b.y;
      if (Math.max(cx, dx) < minX1 || Math.min(cx, dx) > maxX1) continue;
      if (Math.max(cy, dy) < minY1 || Math.min(cy, dy) > maxY1) continue;

      const dx2 = dx - cx, dy2 = dy - cy;
      const denom = dx1 * dy2 - dy1 * dx2;

      if (Math.abs(denom) < 1e-6) {
        // Collinear check: perpendicular distance from s2.a to line s1
        const perpDist = Math.abs((cx - ax) * dy1 - (cy - ay) * dx1) / Math.max(1e-6, len1);
        if (perpDist < 0.05) {
          const len2Sq = dx2 * dx2 + dy2 * dy2;
          const tc = projectPointOnSeg(cx, cy, ax, ay, dx1, dy1, len1Sq);
          const td = projectPointOnSeg(dx, dy, ax, ay, dx1, dy1, len1Sq);
          if (tc > EPS && tc < 1 - EPS) s1.splits.push(tc);
          if (td > EPS && td < 1 - EPS) s1.splits.push(td);
          const ua = projectPointOnSeg(ax, ay, cx, cy, dx2, dy2, len2Sq);
          const ub = projectPointOnSeg(bx, by, cx, cy, dx2, dy2, len2Sq);
          if (ua > EPS && ua < 1 - EPS) s2.splits.push(ua);
          if (ub > EPS && ub < 1 - EPS) s2.splits.push(ub);
        }
        continue;
      }

      const t = ((cx - ax) * dy2 - (cy - ay) * dx2) / denom;
      const u = ((cx - ax) * dy1 - (cy - ay) * dx1) / denom;
      if (t >= -EPS && t <= 1 + EPS && u >= -EPS && u <= 1 + EPS) {
        const tc = Math.min(1, Math.max(0, t));
        const uc = Math.min(1, Math.max(0, u));
        if (tc > EPS && tc < 1 - EPS) s1.splits.push(tc);
        if (uc > EPS && uc < 1 - EPS) s2.splits.push(uc);
      }
    }
  }

  // Build snapped vertex map & deduplicated atomic half-edges
  const verts = new Map();
  const getV = (x, y) => {
    const k = ptKey(x, y);
    let v = verts.get(k);
    if (!v) {
      v = { id: k, x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100, out: [] };
      verts.set(k, v);
    }
    return v;
  };

  const edgeSet = new Set();
  const halfEdges = [];
  for (const s of segs) {
    s.splits.sort((a, b) => a - b);
    const uniq = [s.splits[0]];
    for (let k = 1; k < s.splits.length; k++) {
      if (s.splits[k] - uniq[uniq.length - 1] > 1e-4) uniq.push(s.splits[k]);
    }
    for (let k = 0; k < uniq.length - 1; k++) {
      const t0 = uniq[k], t1 = uniq[k + 1];
      const v0 = getV(s.a.x + (s.b.x - s.a.x) * t0, s.a.y + (s.b.y - s.a.y) * t0);
      const v1 = getV(s.a.x + (s.b.x - s.a.x) * t1, s.a.y + (s.b.y - s.a.y) * t1);
      if (v0.id === v1.id) continue;
      const ek = v0.id < v1.id ? `${v0.id}|${v1.id}` : `${v1.id}|${v0.id}`;
      if (edgeSet.has(ek)) continue;
      edgeSet.add(ek);

      const he1 = { from: v0, to: v1, angle: Math.atan2(v1.y - v0.y, v1.x - v0.x), visited: false, twin: null };
      const he2 = { from: v1, to: v0, angle: Math.atan2(v0.y - v1.y, v0.x - v1.x), visited: false, twin: he1 };
      he1.twin = he2;
      v0.out.push(he1);
      v1.out.push(he2);
      halfEdges.push(he1, he2);
    }
  }

  for (const v of verts.values()) {
    v.out.sort((a, b) => a.angle - b.angle);
  }

  // Trace all bounded positive-area faces
  const faces = [];
  for (const startHe of halfEdges) {
    if (startHe.visited) continue;
    const ring = [];
    let cur = startHe;
    let guard = 0;
    while (cur && !cur.visited && guard++ < 5000) {
      cur.visited = true;
      ring.push({ x: cur.from.x, y: cur.from.y });
      const out = cur.to.out;
      const twinIdx = out.indexOf(cur.twin);
      if (twinIdx < 0) break;
      const nextIdx = (twinIdx - 1 + out.length) % out.length;
      cur = out[nextIdx];
      if (cur === startHe) break;
    }
    if (ring.length >= 3) {
      const area = signedArea(ring);
      if (area > 2) {
        faces.push({ ring, area, holes: [], parent: null });
      }
    }
  }

  // Build face containment tree so concentric inner faces become direct holes of their enclosing face!
  faces.sort((a, b) => a.area - b.area);
  for (let i = 0; i < faces.length; i++) {
    const f = faces[i];
    const probe = getInteriorPoint(f.ring);
    for (let j = i + 1; j < faces.length; j++) {
      const cand = faces[j];
      if (pointInShape(probe, [cand.ring])) {
        f.parent = cand;
        cand.holes.push(f.ring);
        break;
      }
    }
  }

  return faces;
}

/** Merge a subset of faces (including holes!) by cancelling shared opposite directed edges. */
function mergeFaceRings(selectedFaces) {
  const dirCount = new Map();
  const edgeData = new Map();

  const emitRing = (ring, reverse = false) => {
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const a = reverse ? ring[(n - i) % n] : ring[i];
      const b = reverse ? ring[(n - i - 1 + n) % n] : ring[(i + 1) % n];
      const ka = ptKey(a.x, a.y);
      const kb = ptKey(b.x, b.y);
      if (ka === kb) continue;
      const fwd = `${ka}>${kb}`;
      const rev = `${kb}>${ka}`;
      if ((dirCount.get(rev) || 0) > 0) {
        dirCount.set(rev, dirCount.get(rev) - 1);
      } else {
        dirCount.set(fwd, (dirCount.get(fwd) || 0) + 1);
        edgeData.set(fwd, { a, b, ka, kb });
      }
    }
  };

  for (const face of selectedFaces) {
    emitRing(face.ring, false);
    for (const hole of face.holes || []) {
      emitRing(hole, true);
    }
  }

  const adj = new Map();
  for (const [k, cnt] of dirCount.entries()) {
    if (cnt <= 0) continue;
    const e = edgeData.get(k);
    if (!adj.has(e.ka)) adj.set(e.ka, []);
    adj.get(e.ka).push(e);
  }

  const loops = [];
  for (const [startK, list] of adj.entries()) {
    while (list.length) {
      const first = list.pop();
      const loop = [first.a];
      let cur = first;
      let guard = 0;
      while (cur.kb !== startK && guard++ < 5000) {
        loop.push(cur.b);
        const nextList = adj.get(cur.kb);
        if (!nextList || !nextList.length) break;
        cur = nextList.pop();
      }
      if (loop.length >= 3 && Math.abs(signedArea(loop)) > 2) {
        loops.push(loop);
      }
    }
  }
  return loops;
}

function ringsToSvgPath(rings, offsetX, offsetY) {
  return rings
    .map((ring) => {
      const cmds = ring.map((p, i) => `${i === 0 ? 'M' : 'L'} ${(p.x - offsetX).toFixed(2)},${(p.y - offsetY).toFixed(2)}`);
      return cmds.join(' ') + ' Z';
    })
    .join(' ');
}

function extractVisualStyle(el, win) {
  const tag = el.tagName.toLowerCase();
  const cs = win.getComputedStyle(el);
  if (tag === 'svg') {
    const prim = el.querySelector('path, polygon, rect, circle, ellipse');
    const defs = el.querySelector(':scope > defs');
    return {
      fill: prim?.getAttribute('fill') || '#1B6EC2',
      stroke: prim?.getAttribute('stroke') || '#FFFFFF',
      strokeWidth: prim?.getAttribute('stroke-width') || '2',
      defsHtml: defs ? defs.outerHTML : '',
      opacity: el.style.opacity || '',
      zIndex: cs.zIndex === 'auto' ? '30' : cs.zIndex,
    };
  }
  const bg = cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' ? cs.backgroundColor : '#1B6EC2';
  const bw = parseFloat(cs.borderTopWidth) || 0;
  return {
    fill: bg,
    stroke: bw > 0 ? cs.borderTopColor : 'none',
    strokeWidth: String(bw),
    defsHtml: '',
    opacity: el.style.opacity || '',
    zIndex: cs.zIndex === 'auto' ? '30' : cs.zIndex,
  };
}

function createResultSvg(doc, rings, style) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const r of rings) {
    for (const p of r) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  const w = Math.max(4, Math.ceil(maxX - minX));
  const h = Math.max(4, Math.ceil(maxY - minY));
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('fill', 'none');
  svg.style.cssText = [
    'position: absolute',
    `left: ${Math.round(minX)}px`,
    `top: ${Math.round(minY)}px`,
    `width: ${w}px`,
    `height: ${h}px`,
    'overflow: visible',
    `z-index: ${style.zIndex || 30}`,
    style.opacity ? `opacity: ${style.opacity}` : '',
  ]
    .filter(Boolean)
    .join('; ');

  // Deduplicate any <defs> IDs per generated SVG so Fragment pieces never collide!
  let defsHtml = style.defsHtml || '';
  let fill = style.fill;
  let stroke = style.stroke;
  if (defsHtml) {
    const uniq = `_b${++boolSeq}_${Date.now().toString(36).slice(-3)}`;
    const ids = Array.from(defsHtml.matchAll(/\bid="([^"]+)"/g)).map((m) => m[1]);
    for (const oldId of ids) {
      const newId = `${oldId}${uniq}`;
      defsHtml = defsHtml.split(`id="${oldId}"`).join(`id="${newId}"`);
      defsHtml = defsHtml.split(`url(#${oldId})`).join(`url(#${newId})`);
      if (fill) fill = fill.split(`url(#${oldId})`).join(`url(#${newId})`);
      if (stroke) stroke = stroke.split(`url(#${oldId})`).join(`url(#${newId})`);
    }
  }

  const d = ringsToSvgPath(rings, minX, minY);
  svg.innerHTML = `${defsHtml}<path d="${d}" fill="${fill}" fill-rule="evenodd" stroke="${stroke}" stroke-width="${style.strokeWidth}" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`;
  return svg;
}

export function runBooleanOp(op, els, win, slideRoot) {
  if (!els || els.length < 2 || !win || !slideRoot) return [];
  const doc = slideRoot.ownerDocument;
  const shapesRings = els.map((el) => extractElementRings(el, win)).filter((r) => r.length > 0);
  if (shapesRings.length < 2) return [];

  const faces = computePlanarFaces(shapesRings);
  if (!faces.length) return [];

  const classified = faces.map((face) => {
    const pt = getInteriorPoint(face.ring, face.holes);
    const membership = shapesRings.map((rings) => pointInShape(pt, rings));
    const inA = membership[0];
    const inAnyOther = membership.slice(1).some(Boolean);
    const count = membership.filter(Boolean).length;
    return { face, inA, inAnyOther, count };
  });

  const style = extractVisualStyle(els[0], win);
  const created = [];

  if (op === 'fragment') {
    const kept = classified.filter((c) => c.count > 0);
    if (!kept.length) return [];
    for (const k of kept) {
      const pieceRings = mergeFaceRings([k.face]);
      if (!pieceRings.length) continue;
      const svg = createResultSvg(doc, pieceRings, style);
      slideRoot.appendChild(svg);
      created.push(svg);
    }
  } else {
    let kept = [];
    if (op === 'union') kept = classified.filter((c) => c.count > 0);
    else if (op === 'combine') kept = classified.filter((c) => c.count % 2 === 1);
    else if (op === 'intersect') kept = classified.filter((c) => c.count === shapesRings.length);
    else if (op === 'subtract') kept = classified.filter((c) => c.inA && !c.inAnyOther);

    if (!kept.length) return [];
    const mergedRings = mergeFaceRings(kept.map((k) => k.face));
    if (!mergedRings.length) return [];
    const svg = createResultSvg(doc, mergedRings, style);
    slideRoot.appendChild(svg);
    created.push(svg);
  }

  for (const el of els) el.remove();
  return created;
}
