// PowerPoint-Style Parametric Shapes Engine
// Supports 13 parametric shapes with yellow diamond on-canvas adjustment handles + Inspector sliders.
// Uses pixel-accurate viewBox="0 0 W H" so corners, arrows, and rings never distort on resize.
// Stores transient metadata in `data-sf-shape` (preserved across Undo/Redo, auto-stripped on Save by serializer.js).

const SVG_NS = 'http://www.w3.org/2000/svg';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const f = (n) => Number(n.toFixed(2));

function buildRoundedRectPath(w, h, rRatio) {
  const m = Math.min(w, h);
  const r = clamp(rRatio, 0, 0.5) * m;
  if (r <= 0.5) return `M 0,0 H ${f(w)} V ${f(h)} H 0 Z`;
  return [
    `M ${f(r)},0`,
    `H ${f(w - r)}`,
    `A ${f(r)},${f(r)} 0 0 1 ${f(w)},${f(r)}`,
    `V ${f(h - r)}`,
    `A ${f(r)},${f(r)} 0 0 1 ${f(w - r)},${f(h)}`,
    `H ${f(r)}`,
    `A ${f(r)},${f(r)} 0 0 1 0,${f(h - r)}`,
    `V ${f(r)}`,
    `A ${f(r)},${f(r)} 0 0 1 ${f(r)},0 Z`,
  ].join(' ');
}

function buildSnipRectPath(w, h, cRatio) {
  const m = Math.min(w, h);
  const c = clamp(cRatio, 0, 0.5) * m;
  if (c <= 0.5) return `M 0,0 H ${f(w)} V ${f(h)} H 0 Z`;
  return `M ${f(c)},0 H ${f(w - c)} L ${f(w)},${f(c)} V ${f(h - c)} L ${f(w - c)},${f(h)} H ${f(c)} L 0,${f(h - c)} V ${f(c)} Z`;
}

function buildParallelogramPath(w, h, skew) {
  const dx = clamp(skew, 0, 0.48) * w;
  return `M ${f(dx)},0 H ${f(w)} L ${f(w - dx)},${f(h)} H 0 Z`;
}

function buildTrapezoidPath(w, h, inset) {
  const dx = clamp(inset, 0, 0.48) * w;
  return `M ${f(dx)},0 H ${f(w - dx)} L ${f(w)},${f(h)} H 0 Z`;
}

function buildBlockArrowPath(w, h, headW, shaftH) {
  const hw = clamp(headW, 0.06, 0.92) * w;
  const sh = clamp(shaftH, 0.1, 0.96) * h;
  const neckX = w - hw;
  const topY = (h - sh) / 2;
  const botY = h - topY;
  return `M 0,${f(topY)} H ${f(neckX)} V 0 L ${f(w)},${f(h / 2)} L ${f(neckX)},${f(h)} V ${f(botY)} H 0 Z`;
}

function buildDoubleBlockArrowPath(w, h, headW, shaftH) {
  const hw = clamp(headW, 0.06, 0.46) * w;
  const sh = clamp(shaftH, 0.1, 0.96) * h;
  const topY = (h - sh) / 2;
  const botY = h - topY;
  return `M 0,${f(h / 2)} L ${f(hw)},0 V ${f(topY)} H ${f(w - hw)} V 0 L ${f(w)},${f(h / 2)} L ${f(w - hw)},${f(h)} V ${f(botY)} H ${f(hw)} V ${f(h)} Z`;
}

function buildChevronPath(w, h, tip) {
  const dx = clamp(tip, 0.02, 0.48) * w;
  return `M 0,0 H ${f(w - dx)} L ${f(w)},${f(h / 2)} L ${f(w - dx)},${f(h)} H 0 L ${f(dx)},${f(h / 2)} Z`;
}

function buildHomePlatePath(w, h, tip) {
  const dx = clamp(tip, 0.02, 0.48) * w;
  return `M 0,0 H ${f(w - dx)} L ${f(w)},${f(h / 2)} L ${f(w - dx)},${f(h)} H 0 Z`;
}

function buildStarPath(w, h, points, innerRatio) {
  const n = Math.max(3, Math.min(24, Math.round(points)));
  const ir = clamp(innerRatio, 0.12, 0.92);
  const cx = w / 2;
  const cy = h / 2;
  const rx = w / 2;
  const ry = h / 2;
  const cmds = [];
  for (let i = 0; i < n * 2; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / n;
    const radScale = i % 2 === 0 ? 1 : ir;
    const px = cx + Math.cos(a) * rx * radScale;
    const py = cy + Math.sin(a) * ry * radScale;
    cmds.push(`${i === 0 ? 'M' : 'L'} ${f(px)},${f(py)}`);
  }
  cmds.push('Z');
  return cmds.join(' ');
}

function buildPolygonPath(w, h, sides) {
  const n = Math.max(3, Math.min(16, Math.round(sides)));
  const cx = w / 2;
  const cy = h / 2;
  const rx = w / 2;
  const ry = h / 2;
  const cmds = [];
  for (let i = 0; i < n; i++) {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
    const px = cx + Math.cos(a) * rx;
    const py = cy + Math.sin(a) * ry;
    cmds.push(`${i === 0 ? 'M' : 'L'} ${f(px)},${f(py)}`);
  }
  cmds.push('Z');
  return cmds.join(' ');
}

function buildDonutPath(w, h, thickness) {
  const t = clamp(thickness, 0.05, 0.47);
  const cx = w / 2;
  const cy = h / 2;
  const rx1 = w / 2;
  const ry1 = h / 2;
  const rx2 = Math.max(2, rx1 * (1 - 2 * t));
  const ry2 = Math.max(2, ry1 * (1 - 2 * t));
  // Outer ellipse CW + inner ellipse CCW (with fill-rule="evenodd")
  return [
    `M ${f(cx - rx1)},${f(cy)}`,
    `A ${f(rx1)},${f(ry1)} 0 1 0 ${f(cx + rx1)},${f(cy)}`,
    `A ${f(rx1)},${f(ry1)} 0 1 0 ${f(cx - rx1)},${f(cy)} Z`,
    `M ${f(cx - rx2)},${f(cy)}`,
    `A ${f(rx2)},${f(ry2)} 0 1 1 ${f(cx + rx2)},${f(cy)}`,
    `A ${f(rx2)},${f(ry2)} 0 1 1 ${f(cx - rx2)},${f(cy)} Z`,
  ].join(' ');
}

function buildPiePath(w, h, startDeg, sweepDeg) {
  const cx = w / 2;
  const cy = h / 2;
  const rx = w / 2;
  const ry = h / 2;
  const sweep = clamp(sweepDeg, 5, 359);
  const a1 = ((startDeg - 90) * Math.PI) / 180;
  const a2 = ((startDeg + sweep - 90) * Math.PI) / 180;
  const x1 = cx + Math.cos(a1) * rx;
  const y1 = cy + Math.sin(a1) * ry;
  const x2 = cx + Math.cos(a2) * rx;
  const y2 = cy + Math.sin(a2) * ry;
  const largeArc = sweep > 180 ? 1 : 0;
  return `M ${f(cx)},${f(cy)} L ${f(x1)},${f(y1)} A ${f(rx)},${f(ry)} 0 ${largeArc} 1 ${f(x2)},${f(y2)} Z`;
}

function buildCrossPath(w, h, arm) {
  const m = Math.min(w, h);
  const a = clamp(arm, 0.08, 0.85) * m;
  const x1 = (w - a) / 2;
  const x2 = (w + a) / 2;
  const y1 = (h - a) / 2;
  const y2 = (h + a) / 2;
  return `M ${f(x1)},0 H ${f(x2)} V ${f(y1)} H ${f(w)} V ${f(y2)} H ${f(x2)} V ${f(h)} H ${f(x1)} V ${f(y2)} H 0 V ${f(y1)} H ${f(x1)} Z`;
}

function buildCalloutPath(w, h, radius, tailX, tailY) {
  const boxH = h * 0.76;
  const r = clamp(radius, 0, 0.4) * Math.min(w, boxH);
  const tx = clamp(tailX, 0.05, 0.95) * w;
  const ty = clamp(tailY, 0.8, 1.0) * h;
  const baseL = clamp(tx - w * 0.06, r + 4, w - r - 24);
  const baseR = clamp(baseL + w * 0.14, baseL + 12, w - r - 4);
  return [
    `M ${f(r)},0 H ${f(w - r)}`,
    `Q ${f(w)},0 ${f(w)},${f(r)}`,
    `V ${f(boxH - r)}`,
    `Q ${f(w)},${f(boxH)} ${f(w - r)},${f(boxH)}`,
    `H ${f(baseR)} L ${f(tx)},${f(ty)} L ${f(baseL)},${f(boxH)}`,
    `H ${f(r)}`,
    `Q 0,${f(boxH)} 0,${f(boxH - r)}`,
    `V ${f(r)}`,
    `Q 0,0 ${f(r)},0 Z`,
  ].join(' ');
}

export const PARAM_SHAPES = {
  'round-rect': {
    label: '圆角矩形 / 胶囊',
    defaults: { radius: 0.16 },
    defaultSize: [340, 160],
    fill: '#1B6EC2',
    stroke: '#FFFFFF',
    sliders: [{ key: 'radius', label: '圆角弧度', min: 0, max: 0.5, step: 0.01, pct: true }],
    buildPath: (w, h, p) => buildRoundedRectPath(w, h, p.radius),
    getHandles: (r, p) => [
      { id: 'radius', x: r.left + p.radius * Math.min(r.width, r.height), y: r.top, title: '拖拽调整圆角弧度 (0%=直角, 50%=胶囊)' },
    ],
    onDrag: (id, lx, ly, r, p) => {
      const m = Math.max(10, Math.min(r.width, r.height));
      return { ...p, radius: clamp(lx / m, 0, 0.5) };
    },
  },
  'snip-rect': {
    label: '切角矩形',
    defaults: { cut: 0.18 },
    defaultSize: [340, 160],
    fill: '#1B6EC2',
    stroke: '#FFFFFF',
    sliders: [{ key: 'cut', label: '切角大小', min: 0, max: 0.5, step: 0.01, pct: true }],
    buildPath: (w, h, p) => buildSnipRectPath(w, h, p.cut),
    getHandles: (r, p) => [
      { id: 'cut', x: r.left + p.cut * Math.min(r.width, r.height), y: r.top, title: '拖拽调整切角大小' },
    ],
    onDrag: (id, lx, ly, r, p) => {
      const m = Math.max(10, Math.min(r.width, r.height));
      return { ...p, cut: clamp(lx / m, 0, 0.5) };
    },
  },
  parallelogram: {
    label: '平行四边形',
    defaults: { skew: 0.18 },
    defaultSize: [320, 140],
    fill: '#1B6EC2',
    stroke: '#FFFFFF',
    sliders: [{ key: 'skew', label: '倾斜幅度', min: 0, max: 0.48, step: 0.01, pct: true }],
    buildPath: (w, h, p) => buildParallelogramPath(w, h, p.skew),
    getHandles: (r, p) => [
      { id: 'skew', x: r.left + p.skew * r.width, y: r.top, title: '拖拽调整平行四边形倾角' },
    ],
    onDrag: (id, lx, ly, r, p) => ({ ...p, skew: clamp(lx / Math.max(10, r.width), 0, 0.48) }),
  },
  trapezoid: {
    label: '梯形',
    defaults: { inset: 0.18 },
    defaultSize: [300, 150],
    fill: '#1B6EC2',
    stroke: '#FFFFFF',
    sliders: [{ key: 'inset', label: '顶边内缩', min: 0, max: 0.48, step: 0.01, pct: true }],
    buildPath: (w, h, p) => buildTrapezoidPath(w, h, p.inset),
    getHandles: (r, p) => [
      { id: 'inset', x: r.left + p.inset * r.width, y: r.top, title: '拖拽调整梯形顶边宽度' },
    ],
    onDrag: (id, lx, ly, r, p) => ({ ...p, inset: clamp(lx / Math.max(10, r.width), 0, 0.48) }),
  },
  'block-arrow': {
    label: '块状箭头',
    defaults: { headW: 0.35, shaftH: 0.46 },
    defaultSize: [300, 120],
    fill: '#1B6EC2',
    stroke: '#FFFFFF',
    sliders: [
      { key: 'headW', label: '箭头长度', min: 0.08, max: 0.9, step: 0.01, pct: true },
      { key: 'shaftH', label: '箭杆粗细', min: 0.12, max: 0.94, step: 0.01, pct: true },
    ],
    buildPath: (w, h, p) => buildBlockArrowPath(w, h, p.headW, p.shaftH),
    getHandles: (r, p) => [
      { id: 'neck', x: r.left + (1 - p.headW) * r.width, y: r.top + (0.5 - p.shaftH / 2) * r.height, title: '拖拽同时调整箭头长度与箭杆粗细' },
    ],
    onDrag: (id, lx, ly, r, p) => ({
      ...p,
      headW: clamp(1 - lx / Math.max(10, r.width), 0.08, 0.9),
      shaftH: clamp((0.5 - ly / Math.max(10, r.height)) * 2, 0.12, 0.94),
    }),
  },
  'double-block-arrow': {
    label: '双向块状箭',
    defaults: { headW: 0.25, shaftH: 0.46 },
    defaultSize: [320, 120],
    fill: '#2482EE',
    stroke: '#FFFFFF',
    sliders: [
      { key: 'headW', label: '箭头长度', min: 0.08, max: 0.46, step: 0.01, pct: true },
      { key: 'shaftH', label: '箭杆粗细', min: 0.12, max: 0.94, step: 0.01, pct: true },
    ],
    buildPath: (w, h, p) => buildDoubleBlockArrowPath(w, h, p.headW, p.shaftH),
    getHandles: (r, p) => [
      { id: 'neck', x: r.left + p.headW * r.width, y: r.top + (0.5 - p.shaftH / 2) * r.height, title: '拖拽调整双向箭头长度与粗细' },
    ],
    onDrag: (id, lx, ly, r, p) => ({
      ...p,
      headW: clamp(lx / Math.max(10, r.width), 0.08, 0.46),
      shaftH: clamp((0.5 - ly / Math.max(10, r.height)) * 2, 0.12, 0.94),
    }),
  },
  chevron: {
    label: '燕尾流程箭',
    defaults: { tip: 0.22 },
    defaultSize: [280, 100],
    fill: '#2482EE',
    stroke: '#FFFFFF',
    sliders: [{ key: 'tip', label: '箭头深度', min: 0.02, max: 0.48, step: 0.01, pct: true }],
    buildPath: (w, h, p) => buildChevronPath(w, h, p.tip),
    getHandles: (r, p) => [
      { id: 'tip', x: r.left + (1 - p.tip) * r.width, y: r.top, title: '拖拽调整燕尾深度' },
    ],
    onDrag: (id, lx, ly, r, p) => ({ ...p, tip: clamp(1 - lx / Math.max(10, r.width), 0.02, 0.48) }),
  },
  'home-plate': {
    label: '五边形流程箭',
    defaults: { tip: 0.22 },
    defaultSize: [280, 100],
    fill: '#0E417A',
    stroke: '#FFFFFF',
    sliders: [{ key: 'tip', label: '尖端深度', min: 0.02, max: 0.48, step: 0.01, pct: true }],
    buildPath: (w, h, p) => buildHomePlatePath(w, h, p.tip),
    getHandles: (r, p) => [
      { id: 'tip', x: r.left + (1 - p.tip) * r.width, y: r.top, title: '拖拽调整尖端深度' },
    ],
    onDrag: (id, lx, ly, r, p) => ({ ...p, tip: clamp(1 - lx / Math.max(10, r.width), 0.02, 0.48) }),
  },
  star: {
    label: '多角星',
    defaults: { points: 5, innerRatio: 0.42 },
    defaultSize: [200, 200],
    fill: '#F59E0B',
    stroke: '#FFFFFF',
    sliders: [
      { key: 'points', label: '角数', min: 3, max: 20, step: 1, pct: false },
      { key: 'innerRatio', label: '内凹半径', min: 0.14, max: 0.9, step: 0.01, pct: true },
    ],
    buildPath: (w, h, p) => buildStarPath(w, h, p.points, p.innerRatio),
    getHandles: (r, p) => {
      const a = -Math.PI / 2 + Math.PI / Math.max(3, Math.round(p.points));
      return [
        {
          id: 'innerRatio',
          x: r.left + r.width / 2 + Math.cos(a) * (r.width / 2) * p.innerRatio,
          y: r.top + r.height / 2 + Math.sin(a) * (r.height / 2) * p.innerRatio,
          title: '拖拽调整星形尖锐度',
        },
      ];
    },
    onDrag: (id, lx, ly, r, p) => {
      const dx = (lx - r.width / 2) / Math.max(1, r.width / 2);
      const dy = (ly - r.height / 2) / Math.max(1, r.height / 2);
      return { ...p, innerRatio: clamp(Math.hypot(dx, dy), 0.14, 0.9) };
    },
  },
  polygon: {
    label: '正多边形',
    defaults: { sides: 6 },
    defaultSize: [210, 210],
    fill: '#1B6EC2',
    stroke: '#FFFFFF',
    sliders: [{ key: 'sides', label: '边数', min: 3, max: 12, step: 1, pct: false }],
    buildPath: (w, h, p) => buildPolygonPath(w, h, p.sides),
    getHandles: () => [],
    onDrag: (id, lx, ly, r, p) => p,
  },
  donut: {
    label: '圆环',
    defaults: { thickness: 0.22 },
    defaultSize: [210, 210],
    fill: '#1B6EC2',
    stroke: '#FFFFFF',
    sliders: [{ key: 'thickness', label: '环宽', min: 0.06, max: 0.46, step: 0.01, pct: true }],
    buildPath: (w, h, p) => buildDonutPath(w, h, p.thickness),
    getHandles: (r, p) => [
      { id: 'thickness', x: r.left + p.thickness * r.width, y: r.top + r.height / 2, title: '拖拽调整圆环粗细' },
    ],
    onDrag: (id, lx, ly, r, p) => ({ ...p, thickness: clamp(lx / Math.max(10, r.width), 0.06, 0.46) }),
  },
  pie: {
    label: '扇形',
    defaults: { startDeg: 0, sweepDeg: 270 },
    defaultSize: [210, 210],
    fill: '#E8621A',
    stroke: '#FFFFFF',
    sliders: [
      { key: 'startDeg', label: '起始角°', min: 0, max: 359, step: 1, pct: false },
      { key: 'sweepDeg', label: '张角°', min: 10, max: 355, step: 1, pct: false },
    ],
    buildPath: (w, h, p) => buildPiePath(w, h, p.startDeg, p.sweepDeg),
    getHandles: (r, p) => {
      const a1 = ((p.startDeg - 90) * Math.PI) / 180;
      const a2 = ((p.startDeg + p.sweepDeg - 90) * Math.PI) / 180;
      return [
        { id: 'start', x: r.left + r.width / 2 + Math.cos(a1) * (r.width / 2), y: r.top + r.height / 2 + Math.sin(a1) * (r.height / 2), title: '拖拽调整起始角' },
        { id: 'end', x: r.left + r.width / 2 + Math.cos(a2) * (r.width / 2), y: r.top + r.height / 2 + Math.sin(a2) * (r.height / 2), title: '拖拽调整扇形张角' },
      ];
    },
    onDrag: (id, lx, ly, r, p) => {
      const deg = ((Math.atan2(ly - r.height / 2, lx - r.width / 2) * 180) / Math.PI + 90 + 360) % 360;
      if (id === 'start') return { ...p, startDeg: Math.round(deg) };
      let sweep = (deg - p.startDeg + 360) % 360;
      if (sweep < 10) sweep = 10;
      return { ...p, sweepDeg: Math.round(sweep) };
    },
  },
  cross: {
    label: '十字形',
    defaults: { arm: 0.34 },
    defaultSize: [200, 200],
    fill: '#1F7A4D',
    stroke: '#FFFFFF',
    sliders: [{ key: 'arm', label: '臂宽', min: 0.1, max: 0.84, step: 0.01, pct: true }],
    buildPath: (w, h, p) => buildCrossPath(w, h, p.arm),
    getHandles: (r, p) => {
      const m = Math.min(r.width, r.height);
      return [{ id: 'arm', x: r.left + (r.width - p.arm * m) / 2, y: r.top, title: '拖拽调整十字臂宽' }];
    },
    onDrag: (id, lx, ly, r, p) => {
      const m = Math.max(10, Math.min(r.width, r.height));
      const arm = clamp((r.width - 2 * lx) / m, 0.1, 0.84);
      return { ...p, arm };
    },
  },
  callout: {
    label: '对话气泡',
    defaults: { radius: 0.14, tailX: 0.24, tailY: 1.0 },
    defaultSize: [320, 180],
    fill: '#FFFFFF',
    stroke: '#1B6EC2',
    sliders: [
      { key: 'radius', label: '圆角', min: 0, max: 0.4, step: 0.01, pct: true },
      { key: 'tailX', label: '尖角位置', min: 0.08, max: 0.92, step: 0.01, pct: true },
    ],
    buildPath: (w, h, p) => buildCalloutPath(w, h, p.radius, p.tailX, p.tailY),
    getHandles: (r, p) => [
      { id: 'tail', x: r.left + p.tailX * r.width, y: r.top + p.tailY * r.height, title: '拖拽调整气泡尖角位置' },
      { id: 'radius', x: r.left + p.radius * Math.min(r.width, r.height * 0.76), y: r.top, title: '拖拽调整气泡圆角' },
    ],
    onDrag: (id, lx, ly, r, p) => {
      if (id === 'tail') {
        return { ...p, tailX: clamp(lx / Math.max(10, r.width), 0.08, 0.92), tailY: clamp(ly / Math.max(10, r.height), 0.82, 1.0) };
      }
      const m = Math.max(10, Math.min(r.width, r.height * 0.76));
      return { ...p, radius: clamp(lx / m, 0, 0.4) };
    },
  },
};

export function getShapeMeta(el) {
  if (!el || el.tagName?.toLowerCase() !== 'svg') return null;
  const raw = el.getAttribute('data-sf-shape');
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && PARAM_SHAPES[parsed.kind]) return parsed;
  } catch {
    return null;
  }
  return null;
}

export function createParametricShapeSvg(doc, kind, x, y, overrideParams = {}) {
  const spec = PARAM_SHAPES[kind];
  if (!spec) return null;
  const [w, h] = spec.defaultSize;
  const params = { ...spec.defaults, ...overrideParams };

  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('fill', 'none');
  svg.setAttribute('data-sf-shape', JSON.stringify({ kind, params }));
  svg.style.cssText = [
    'position: absolute',
    `left: ${x}px`,
    `top: ${y}px`,
    `width: ${w}px`,
    `height: ${h}px`,
    'overflow: visible',
    'z-index: 30',
  ].join('; ');

  const path = doc.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', spec.buildPath(w, h, params));
  path.setAttribute('fill', spec.fill);
  path.setAttribute('fill-rule', 'evenodd');
  path.setAttribute('stroke', spec.stroke);
  path.setAttribute('stroke-width', '3');
  path.setAttribute('stroke-linejoin', 'round');
  path.setAttribute('vector-effect', 'non-scaling-stroke');
  svg.appendChild(path);
  return svg;
}

export function updateParametricShape(el, nextParams = null, explicitW = null, explicitH = null) {
  const meta = getShapeMeta(el);
  if (!meta) return false;
  const spec = PARAM_SHAPES[meta.kind];
  const params = nextParams ? { ...meta.params, ...nextParams } : meta.params;
  const rect = el.getBoundingClientRect();
  const w = Math.max(8, Math.round(explicitW || rect.width || parseFloat(el.style.width) || 100));
  const h = Math.max(8, Math.round(explicitH || rect.height || parseFloat(el.style.height) || 100));

  el.setAttribute('viewBox', `0 0 ${w} ${h}`);
  el.setAttribute('data-sf-shape', JSON.stringify({ kind: meta.kind, params }));
  const path = el.querySelector(':scope > path');
  if (path) {
    path.setAttribute('d', spec.buildPath(w, h, params));
  }
  return true;
}

export function getParametricHandles(el, rect) {
  const meta = getShapeMeta(el);
  if (!meta) return [];
  const spec = PARAM_SHAPES[meta.kind];
  return spec.getHandles(rect, meta.params) || [];
}
