// Reusable Multi-Stop Gradient Editor Component (2 to N color stops, per-stop opacity, linear/radial)
// Supports both CSS gradients (HTML boxes & HTML text clip) and SVG <linearGradient>/<radialGradient> (shapes & SVG <text>).

const SVG_NS = 'http://www.w3.org/2000/svg';
let svgGradSeq = 0;

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

export function hexToRgba(hex, alpha = 1) {
  const h = (hex || '#1B6EC2').replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.padEnd(6, '0').slice(0, 6);
  const r = parseInt(full.slice(0, 2), 16) || 0;
  const g = parseInt(full.slice(2, 4), 16) || 0;
  const b = parseInt(full.slice(4, 6), 16) || 0;
  const a = clamp(Number.isFinite(alpha) ? alpha : 1, 0, 1);
  if (a >= 0.995) return `#${full.toUpperCase()}`;
  return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(2))})`;
}

export function parseColorWithAlpha(str) {
  if (!str) return { color: '#1B6EC2', alpha: 1 };
  const s = str.trim();
  if (s.startsWith('#')) {
    const h = s.slice(1);
    if (h.length === 3) {
      return { color: '#' + h.split('').map((c) => c + c).join('').toUpperCase(), alpha: 1 };
    }
    return { color: '#' + h.slice(0, 6).toUpperCase(), alpha: 1 };
  }
  const m = s.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*[,/]\s*([\d.]+))?\s*\)/i);
  if (m) {
    const hex =
      '#' +
      [m[1], m[2], m[3]]
        .map((n) => clamp(parseInt(n, 10) || 0, 0, 255).toString(16).padStart(2, '0'))
        .join('')
        .toUpperCase();
    const alpha = m[4] !== undefined ? clamp(parseFloat(m[4]), 0, 1) : 1;
    return { color: hex, alpha };
  }
  return { color: '#1B6EC2', alpha: 1 };
}

export function gradientToCss(grad) {
  const stops = [...(grad.stops || [])].sort((a, b) => a.pos - b.pos);
  const stopStr = stops.map((s) => `${hexToRgba(s.color, s.alpha)} ${Math.round(s.pos)}%`).join(', ');
  if (grad.type === 'radial') {
    return `radial-gradient(circle, ${stopStr})`;
  }
  return `linear-gradient(${Math.round(grad.angle ?? 90)}deg, ${stopStr})`;
}

export function parseCssGradient(cssStr) {
  if (!cssStr || !cssStr.includes('gradient(')) return null;
  const isRadial = cssStr.includes('radial-gradient(');
  const startIdx = cssStr.indexOf('(');
  const endIdx = cssStr.lastIndexOf(')');
  if (startIdx < 0 || endIdx <= startIdx) return null;
  const inner = cssStr.slice(startIdx + 1, endIdx);

  // Split by top-level commas (ignoring commas inside rgb/rgba())
  const parts = [];
  let depth = 0, cur = '';
  for (const ch of inner) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      parts.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur.trim());
  if (parts.length < 2) return null;

  let angle = 90;
  let stopStart = 0;
  if (!isRadial && /deg$/i.test(parts[0])) {
    angle = parseFloat(parts[0]) || 90;
    stopStart = 1;
  } else if (parts[0].startsWith('to ') || parts[0].includes('circle') || parts[0].includes('ellipse')) {
    stopStart = 1;
  }

  const rawStops = parts.slice(stopStart);
  if (rawStops.length < 2) return null;
  const stops = rawStops.map((rs, i) => {
    const pctMatch = rs.match(/([\d.]+)%\s*$/);
    const pos = pctMatch ? clamp(parseFloat(pctMatch[1]), 0, 100) : Math.round((i / (rawStops.length - 1)) * 100);
    const colPart = pctMatch ? rs.slice(0, pctMatch.index).trim() : rs.trim();
    const { color, alpha } = parseColorWithAlpha(colPart);
    return { pos, color, alpha };
  });

  return { type: isRadial ? 'radial' : 'linear', angle, stops };
}

export function applySvgMultiStopGradient(svgEl, targetEls, grad, prefix = 'sf_grad_') {
  const doc = svgEl.ownerDocument;
  let defs = svgEl.querySelector(':scope > defs');
  if (!defs) {
    defs = doc.createElementNS(SVG_NS, 'defs');
    svgEl.insertBefore(defs, svgEl.firstChild);
  }

  // Clean up previous editor gradients with the same prefix only if not referenced by OTHER elements
  const usedIds = new Set();
  for (const node of svgEl.querySelectorAll('[fill^="url(#"]')) {
    if (targetEls.includes(node)) continue;
    const m = (node.getAttribute('fill') || '').match(/url\(#([^)]+)\)/);
    if (m) usedIds.add(m[1]);
  }
  for (const old of Array.from(defs.querySelectorAll(`[id^="${prefix}"]`))) {
    if (!usedIds.has(old.id)) old.remove();
  }

  const gradId = `${prefix}${Date.now().toString(36)}_${++svgGradSeq}`;
  let gradEl;
  if (grad.type === 'radial') {
    gradEl = doc.createElementNS(SVG_NS, 'radialGradient');
    gradEl.setAttribute('id', gradId);
    gradEl.setAttribute('cx', '50%');
    gradEl.setAttribute('cy', '50%');
    gradEl.setAttribute('r', '55%');
  } else {
    gradEl = doc.createElementNS(SVG_NS, 'linearGradient');
    gradEl.setAttribute('id', gradId);
    gradEl.setAttribute('gradientUnits', 'objectBoundingBox');
    const rad = ((90 - (grad.angle ?? 90)) * Math.PI) / 180;
    const x1 = Math.round((0.5 - Math.cos(rad) * 0.5) * 100);
    const y1 = Math.round((0.5 + Math.sin(rad) * 0.5) * 100);
    const x2 = Math.round((0.5 + Math.cos(rad) * 0.5) * 100);
    const y2 = Math.round((0.5 - Math.sin(rad) * 0.5) * 100);
    gradEl.setAttribute('x1', `${x1}%`);
    gradEl.setAttribute('y1', `${y1}%`);
    gradEl.setAttribute('x2', `${x2}%`);
    gradEl.setAttribute('y2', `${y2}%`);
  }

  const sorted = [...(grad.stops || [])].sort((a, b) => a.pos - b.pos);
  for (const s of sorted) {
    const st = doc.createElementNS(SVG_NS, 'stop');
    st.setAttribute('offset', `${Math.round(s.pos)}%`);
    st.setAttribute('stop-color', s.color);
    if (s.alpha < 0.995) st.setAttribute('stop-opacity', String(Number(s.alpha.toFixed(2))));
    gradEl.appendChild(st);
  }
  defs.appendChild(gradEl);

  for (const t of targetEls) {
    t.setAttribute('fill', `url(#${gradId})`);
  }
  return gradId;
}

export function parseSvgGradient(svgEl, fillAttr) {
  const m = (fillAttr || '').match(/url\(#([^)]+)\)/);
  if (!m || !svgEl) return null;
  const g = svgEl.querySelector(`#${CSS.escape(m[1])}`);
  if (!g) return null;
  const isRadial = g.tagName.toLowerCase() === 'radialgradient';
  const stopNodes = Array.from(g.querySelectorAll('stop'));
  if (stopNodes.length < 2) return null;

  const stops = stopNodes.map((st, i) => {
    const rawOff = st.getAttribute('offset') || '';
    const pos = rawOff.endsWith('%')
      ? parseFloat(rawOff)
      : rawOff
        ? parseFloat(rawOff) * 100
        : Math.round((i / (stopNodes.length - 1)) * 100);
    const col = parseColorWithAlpha(st.getAttribute('stop-color') || '#1B6EC2');
    const opAttr = st.getAttribute('stop-opacity');
    const alpha = opAttr !== null ? clamp(parseFloat(opAttr), 0, 1) : col.alpha;
    return { pos: clamp(pos, 0, 100), color: col.color, alpha };
  });

  let angle = 90;
  if (!isRadial) {
    const pNum = (attr, fallback) => {
      const raw = g.getAttribute(attr);
      const v = raw !== null ? parseFloat(raw) : NaN;
      return Number.isFinite(v) ? v : fallback;
    };
    const x1 = pNum('x1', 0);
    const y1 = pNum('y1', 0);
    const x2 = pNum('x2', 100);
    const y2 = pNum('y2', 0);
    angle = Math.round(((Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI + 90 + 360) % 360);
  }

  return { type: isRadial ? 'radial' : 'linear', angle, stops };
}

const PRESETS = [
  { title: '科技蓝', type: 'linear', angle: 90, stops: [{ pos: 0, color: '#0D5ED0', alpha: 1 }, { pos: 100, color: '#2B8BF6', alpha: 1 }] },
  { title: '三色极光蓝', type: 'linear', angle: 135, stops: [{ pos: 0, color: '#093A8A', alpha: 1 }, { pos: 50, color: '#1B6EC2', alpha: 1 }, { pos: 100, color: '#38BDF8', alpha: 1 }] },
  { title: '琥珀暖橙', type: 'linear', angle: 90, stops: [{ pos: 0, color: '#D85810', alpha: 1 }, { pos: 55, color: '#F59E0B', alpha: 1 }, { pos: 100, color: '#FDE047', alpha: 1 }] },
  { title: '红金国风', type: 'linear', angle: 90, stops: [{ pos: 0, color: '#9B151B', alpha: 1 }, { pos: 50, color: '#D9531E', alpha: 1 }, { pos: 100, color: '#EAB308', alpha: 1 }] },
  { title: '生态翠绿', type: 'linear', angle: 135, stops: [{ pos: 0, color: '#124D30', alpha: 1 }, { pos: 100, color: '#34D399', alpha: 1 }] },
  { title: '透明淡出', type: 'linear', angle: 180, stops: [{ pos: 0, color: '#FFFFFF', alpha: 0.95 }, { pos: 100, color: '#E8F4FC', alpha: 0.15 }] },
];

export class GradientEditor {
  constructor(containerEl, { onChange }) {
    this.container = containerEl;
    this.onChange = onChange;
    this.value = {
      type: 'linear',
      angle: 90,
      stops: [
        { pos: 0, color: '#0D5ED0', alpha: 1 },
        { pos: 50, color: '#2B8BF6', alpha: 1 },
        { pos: 100, color: '#38BDF8', alpha: 1 },
      ],
    };
    this.activeIdx = 0;
    this._draggingPin = null;
    this._build();
  }

  setValue(grad) {
    if (!grad || !grad.stops || grad.stops.length < 2) return;
    this.value = {
      type: grad.type || 'linear',
      angle: Number.isFinite(grad.angle) ? grad.angle : 90,
      stops: grad.stops.map((s) => ({
        pos: clamp(Number(s.pos) || 0, 0, 100),
        color: s.color || '#1B6EC2',
        alpha: clamp(Number.isFinite(s.alpha) ? s.alpha : 1, 0, 1),
      })),
    };
    this.activeIdx = Math.min(this.activeIdx, this.value.stops.length - 1);
    this._render();
  }

  getValue() {
    return {
      type: this.value.type,
      angle: this.value.angle,
      stops: this.value.stops.map((s) => ({ ...s })),
    };
  }

  _emit() {
    this._render();
    this.onChange?.(this.getValue());
  }

  _build() {
    this.container.innerHTML = `
      <div class="ge-row">
        <select class="mini-select ge-type">
          <option value="linear">线性</option>
          <option value="radial">径向</option>
        </select>
        <label class="ge-angle-wrap">角度 <input type="number" class="deg-inp ge-angle" min="0" max="360" step="15" value="90" />°</label>
        <button type="button" class="mini-btn ge-add" title="添加一个新色标">+ 色标</button>
      </div>
      <div class="ge-bar-wrap" title="点击渐变条新增色标，拖拽色标调整位置">
        <div class="ge-bar"></div>
        <div class="ge-pins"></div>
      </div>
      <div class="ge-stop-ctrl">
        <input type="color" class="ge-stop-color" title="当前色标颜色" />
        <label class="ge-mini-f">位置<input type="number" class="ge-stop-pos" min="0" max="100" step="1" />%</label>
        <label class="ge-mini-f">透明<input type="number" class="ge-stop-alpha" min="0" max="100" step="5" />%</label>
        <button type="button" class="mini-btn danger ge-del" title="删除当前色标">✕</button>
      </div>
      <div class="swatch-row mt-6 ge-presets"></div>
    `;

    this.elType = this.container.querySelector('.ge-type');
    this.elAngle = this.container.querySelector('.ge-angle');
    this.elAdd = this.container.querySelector('.ge-add');
    this.elBarWrap = this.container.querySelector('.ge-bar-wrap');
    this.elBar = this.container.querySelector('.ge-bar');
    this.elPins = this.container.querySelector('.ge-pins');
    this.elStopColor = this.container.querySelector('.ge-stop-color');
    this.elStopPos = this.container.querySelector('.ge-stop-pos');
    this.elStopAlpha = this.container.querySelector('.ge-stop-alpha');
    this.elDel = this.container.querySelector('.ge-del');
    const presetsEl = this.container.querySelector('.ge-presets');

    for (const p of PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'swatch grad-sw';
      btn.title = p.title;
      btn.style.background = gradientToCss(p);
      btn.addEventListener('click', () => {
        this.value = { type: p.type, angle: p.angle, stops: p.stops.map((s) => ({ ...s })) };
        this.activeIdx = 0;
        this._emit();
      });
      presetsEl.appendChild(btn);
    }

    this.elType.addEventListener('change', () => {
      this.value.type = this.elType.value;
      this._emit();
    });
    this.elAngle.addEventListener('input', () => {
      this.value.angle = parseFloat(this.elAngle.value) || 0;
      this._emit();
    });
    this.elAdd.addEventListener('click', () => {
      this._addStopAt(50);
    });
    this.elBarWrap.addEventListener('mousedown', (e) => {
      if (e.target.closest('.ge-pin')) return;
      const r = this.elBarWrap.getBoundingClientRect();
      const pos = Math.round(clamp(((e.clientX - r.left) / Math.max(1, r.width)) * 100, 0, 100));
      this._addStopAt(pos);
    });

    this.elStopColor.addEventListener('input', () => {
      const s = this.value.stops[this.activeIdx];
      if (!s) return;
      s.color = this.elStopColor.value.toUpperCase();
      this._emit();
    });
    this.elStopPos.addEventListener('input', () => {
      const s = this.value.stops[this.activeIdx];
      if (!s) return;
      s.pos = clamp(parseFloat(this.elStopPos.value) || 0, 0, 100);
      this._emit();
    });
    this.elStopAlpha.addEventListener('input', () => {
      const s = this.value.stops[this.activeIdx];
      if (!s) return;
      s.alpha = clamp((parseFloat(this.elStopAlpha.value) || 0) / 100, 0, 1);
      this._emit();
    });
    this.elDel.addEventListener('click', () => {
      if (this.value.stops.length <= 2) return;
      this.value.stops.splice(this.activeIdx, 1);
      this.activeIdx = Math.max(0, this.activeIdx - 1);
      this._emit();
    });

    window.addEventListener('mousemove', (e) => {
      if (this._draggingPin === null) return;
      const r = this.elBarWrap.getBoundingClientRect();
      const pos = Math.round(clamp(((e.clientX - r.left) / Math.max(1, r.width)) * 100, 0, 100));
      const s = this.value.stops[this._draggingPin];
      if (s) {
        s.pos = pos;
        this._emit();
      }
    });
    window.addEventListener('mouseup', () => {
      this._draggingPin = null;
    });

    this._render();
  }

  _addStopAt(pos) {
    const base = this.value.stops[this.activeIdx] || { color: '#38BDF8', alpha: 1 };
    this.value.stops.push({ pos, color: base.color, alpha: base.alpha });
    this.activeIdx = this.value.stops.length - 1;
    this._emit();
  }

  _render() {
    this.elType.value = this.value.type;
    this.elAngle.value = String(Math.round(this.value.angle));
    this.elAngle.disabled = this.value.type === 'radial';

    // Always display bar horizontally left-to-right so stop pins match bar colors visually!
    const previewBarGrad = { type: 'linear', angle: 90, stops: this.value.stops };
    this.elBar.style.background = gradientToCss(previewBarGrad);

    this.elPins.innerHTML = '';
    this.value.stops.forEach((s, idx) => {
      const pin = document.createElement('button');
      pin.type = 'button';
      pin.className = 'ge-pin' + (idx === this.activeIdx ? ' active' : '');
      pin.style.left = `${s.pos}%`;
      pin.style.background = hexToRgba(s.color, s.alpha);
      pin.title = `色标 ${idx + 1}: ${s.color} (${Math.round(s.pos)}%)`;
      pin.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        this.activeIdx = idx;
        this._draggingPin = idx;
        this._render();
      });
      this.elPins.appendChild(pin);
    });

    const cur = this.value.stops[this.activeIdx] || this.value.stops[0];
    if (cur) {
      this.elStopColor.value = cur.color;
      this.elStopPos.value = String(Math.round(cur.pos));
      this.elStopAlpha.value = String(Math.round(cur.alpha * 100));
    }
    this.elDel.disabled = this.value.stops.length <= 2;
  }
}
