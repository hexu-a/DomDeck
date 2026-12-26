// Right-pane Property Inspector — Full Element Coverage:
// - Single & Multi-select (PowerPoint Boolean Ops + Align/Distribute)
// - Visual Bounding Box sync (getVisualRect) + Rotation + Safe Layer Reordering + Universal Opacity
// - Parametric Shape Sliders
// - Text & SVG <text>: Font, Size, Weight, Italic, Alignment (H+V), Solid/Multi-Stop Gradient,
//   Text Stroke (-webkit-text-stroke / SVG stroke+paint-order), Text Shadow (text-shadow / SVG feDropShadow)
// - Appearance: Fill (None/Solid/Multi-Stop Gradient), Border/Line, Radius, Custom Shadow
//   (box-shadow / filter:drop-shadow / SVG feDropShadow), Padding, Backdrop Blur
// - Advanced Fallback: Raw Inline Style + DOM/SVG Attribute Inspector

import { api } from './api.js';
import { getVisualRect } from './canvas.js';
import { getElementMoveMode, parseTranslateProp, getSvgScale, resolveSvgCoord } from './drag_resize.js';
import { PARAM_SHAPES, getShapeMeta, updateParametricShape } from './shapes_parametric.js';
import { applyStyleToRange, clearFormattingInRange, getRangeSampleElement } from './richtext.js';
import {
  GradientEditor,
  gradientToCss,
  parseCssGradient,
  applySvgMultiStopGradient,
  parseSvgGradient,
  hexToRgba,
  parseColorWithAlpha,
} from './gradient_editor.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
let shFilterSeq = 0;

function rgbToHex(rgb) {
  if (!rgb) return '#000000';
  if (rgb.startsWith('#')) return rgb.length === 7 ? rgb.toUpperCase() : '#000000';
  const m = rgb.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
  if (!m) return '#000000';
  return (
    '#' +
    [m[1], m[2], m[3]]
      .map((n) => parseInt(n, 10).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

function getSvgShapePrimitives(svgEl) {
  const prims = [];
  for (const child of Array.from(svgEl.children)) {
    const t = child.tagName.toLowerCase();
    if (t === 'defs' || t === 'text' || t === 'title' || t === 'desc') continue;
    if (['path', 'polygon', 'rect', 'circle', 'ellipse', 'line', 'polyline'].includes(t)) {
      prims.push(child);
    } else if (t === 'g') {
      for (const sub of child.querySelectorAll('path, polygon, rect, circle, ellipse, line, polyline')) {
        if (!sub.closest('defs')) prims.push(sub);
      }
    }
  }
  return prims;
}

function isPureLinePrimitive(prim) {
  const t = prim.tagName.toLowerCase();
  return t === 'line' || t === 'polyline';
}

function syncSvgMarkerColors(svgEl, prim, colorHex) {
  for (const attr of ['marker-start', 'marker-end']) {
    const val = prim.getAttribute(attr);
    const m = val && val.match(/url\(#([^)]+)\)/);
    if (!m) continue;
    const marker = svgEl.querySelector(`#${CSS.escape(m[1])}`);
    if (!marker) continue;
    for (const shape of marker.querySelectorAll('path, polygon, circle, rect')) {
      shape.setAttribute('fill', colorHex);
    }
  }
}

/** Parse CSS shadow string (box-shadow, text-shadow, or drop-shadow(...)) into { x, y, blur, color, alpha }. */
function parseCssShadow(raw, { requireDropShadow = false } = {}) {
  if (!raw || raw === 'none') return null;
  let str = raw.trim();
  const dsMatch = str.match(/drop-shadow\(([^)]+\)?[^)]*)\)/i);
  if (requireDropShadow && !dsMatch) return null;
  if (dsMatch) str = dsMatch[1].trim();

  // Extract color token (rgb/rgba or hex)
  let color = '#0C346E', alpha = 0.24;
  const colMatch = str.match(/rgba?\([^)]+\)|#[0-9a-fA-F]{3,8}/i);
  if (colMatch) {
    const parsed = parseColorWithAlpha(colMatch[0]);
    color = parsed.color;
    alpha = parsed.alpha;
    str = str.replace(colMatch[0], '').trim();
  }

  const nums = str.match(/-?[\d.]+px/g) || [];
  const x = nums[0] ? parseFloat(nums[0]) : 0;
  const y = nums[1] ? parseFloat(nums[1]) : 4;
  const blur = nums[2] ? parseFloat(nums[2]) : 8;
  return { x: Math.round(x), y: Math.round(y), blur: Math.round(blur), color, alpha };
}

/** Find active SVG <feDropShadow> referenced by el or its parent <g> (or inside <svg> itself). */
function findSvgDropShadow(el) {
  const tag = el.tagName.toLowerCase();
  const svg = tag === 'svg' ? el : el.closest('svg');
  if (!svg) return null;

  let filterRef = el.getAttribute('filter') || '';
  let holder = el;
  if (!filterRef && tag === 'text' && el.parentElement?.tagName.toLowerCase() === 'g') {
    filterRef = el.parentElement.getAttribute('filter') || '';
    holder = el.parentElement;
  }
  if (!filterRef && tag === 'svg') {
    const gWithFilter = svg.querySelector('g[filter^="url(#"]');
    if (gWithFilter) {
      filterRef = gWithFilter.getAttribute('filter') || '';
      holder = gWithFilter;
    }
  }
  const m = filterRef.match(/url\(#([^)]+)\)/);
  if (!m) return null;
  const filterEl = svg.querySelector(`#${CSS.escape(m[1])}`);
  const fe = filterEl?.querySelector('feDropShadow');
  if (!fe) return null;
  return { svg, holder, filterEl, fe };
}

function readSvgDropShadow(el) {
  const found = findSvgDropShadow(el);
  if (!found) return null;
  const { fe } = found;
  const dx = parseFloat(fe.getAttribute('dx')) || 0;
  const dy = parseFloat(fe.getAttribute('dy')) || 0;
  const blur = parseFloat(fe.getAttribute('stdDeviation')) || 0;
  const col = parseColorWithAlpha(fe.getAttribute('flood-color') || '#0C346E');
  const opAttr = fe.getAttribute('flood-opacity');
  const alpha = opAttr !== null && Number.isFinite(parseFloat(opAttr)) ? parseFloat(opAttr) : col.alpha;
  return { x: Math.round(dx), y: Math.round(dy), blur: Math.round(blur), color: col.color, alpha };
}

function writeSvgDropShadow(el, enabled, { x, y, blur, color, alpha }) {
  const tag = el.tagName.toLowerCase();
  const svg = tag === 'svg' ? el : el.closest('svg');
  if (!svg) return;
  const doc = svg.ownerDocument;
  const found = findSvgDropShadow(el);

  // In SVG, <g filter="..."> applies to the whole group as a composited layer (child filter="none" cannot override it).
  // Push the parent <g>'s filter down onto untouched sibling <text> nodes before modifying or disabling this <text>!
  if (tag === 'text' && found && found.holder !== el && found.holder.tagName.toLowerCase() === 'g') {
    const groupFilter = found.holder.getAttribute('filter');
    if (groupFilter) {
      for (const sib of Array.from(found.holder.children)) {
        if (sib !== el && !sib.getAttribute('filter')) {
          sib.setAttribute('filter', groupFilter);
        }
      }
      found.holder.removeAttribute('filter');
    }
  }

  if (!enabled) {
    if (tag === 'text') {
      el.removeAttribute('filter');
    } else if (found) {
      found.holder.removeAttribute('filter');
    }
    return;
  }

  let targetFilter = null;
  let targetFe = null;

  // If editing a single <text> whose filter is inherited from a shared parent <g>, clone an exclusive filter!
  if (tag === 'text' && (!found || found.holder !== el)) {
    let defs = svg.querySelector(':scope > defs');
    if (!defs) {
      defs = doc.createElementNS(SVG_NS, 'defs');
      svg.insertBefore(defs, svg.firstChild);
    }
    const id = `sf_tsh_${Date.now().toString(36)}_${++shFilterSeq}`;
    targetFilter = doc.createElementNS(SVG_NS, 'filter');
    targetFilter.setAttribute('id', id);
    targetFilter.setAttribute('x', '-25%');
    targetFilter.setAttribute('y', '-25%');
    targetFilter.setAttribute('width', '150%');
    targetFilter.setAttribute('height', '150%');
    targetFe = doc.createElementNS(SVG_NS, 'feDropShadow');
    targetFilter.appendChild(targetFe);
    defs.appendChild(targetFilter);
    el.setAttribute('filter', `url(#${id})`);
  } else if (found) {
    targetFilter = found.filterEl;
    targetFe = found.fe;
    // Widen filter bounds so larger blur doesn't clip
    targetFilter.setAttribute('x', '-25%');
    targetFilter.setAttribute('y', '-25%');
    targetFilter.setAttribute('width', '150%');
    targetFilter.setAttribute('height', '150%');
  } else {
    let defs = svg.querySelector(':scope > defs');
    if (!defs) {
      defs = doc.createElementNS(SVG_NS, 'defs');
      svg.insertBefore(defs, svg.firstChild);
    }
    const id = `sf_sh_${Date.now().toString(36)}_${++shFilterSeq}`;
    targetFilter = doc.createElementNS(SVG_NS, 'filter');
    targetFilter.setAttribute('id', id);
    targetFilter.setAttribute('x', '-25%');
    targetFilter.setAttribute('y', '-25%');
    targetFilter.setAttribute('width', '150%');
    targetFilter.setAttribute('height', '150%');
    targetFe = doc.createElementNS(SVG_NS, 'feDropShadow');
    targetFilter.appendChild(targetFe);
    defs.appendChild(targetFilter);
    el.setAttribute('filter', `url(#${id})`);
  }

  targetFe.setAttribute('dx', String(x));
  targetFe.setAttribute('dy', String(y));
  targetFe.setAttribute('stdDeviation', String(Math.max(0, blur)));
  targetFe.setAttribute('flood-color', color);
  targetFe.setAttribute('flood-opacity', String(Number(alpha.toFixed(2))));
}

function readRotationDeg(el, win) {
  const rProp = (el.style.rotate || '').trim();
  if (rProp && rProp !== 'none') {
    const m = rProp.match(/(-?[\d.]+)deg/i);
    if (m) return Math.round(parseFloat(m[1]));
  }
  const tInline = (el.style.transform || '').trim();
  const m2 = tInline.match(/rotate\((-?[\d.]+)deg\)/i);
  if (m2) return Math.round(parseFloat(m2[1]));
  const csRot = (win.getComputedStyle(el).rotate || '').trim();
  if (csRot && csRot !== 'none') {
    const m3 = csRot.match(/(-?[\d.]+)deg/i);
    if (m3) return Math.round(parseFloat(m3[1]));
  }
  return 0;
}

export class InspectorController {
  constructor({ canvas, onMutate, onDuplicate, onBooleanOp, onMultiAlign, showToast }) {
    this.canvas = canvas;
    this.onMutate = onMutate;
    this.onDuplicate = onDuplicate;
    this.onBooleanOp = onBooleanOp;
    this.onMultiAlign = onMultiAlign;
    this.showToast = showToast;
    this.el = null;
    this._syncing = false;

    this._cacheDom();
    this._initGradientEditors();
    this._bindEvents();
  }

  _cacheDom() {
    const $ = (id) => document.getElementById(id);
    this.dom = {
      empty: $('inspector-empty'),
      multi: $('inspector-multi'),
      multiCount: $('multi-count-label'),
      btnMultiDup: $('btn-multi-dup'),
      btnMultiDel: $('btn-multi-del'),
      boolBtns: document.querySelectorAll('.bool-btn'),
      malignBtns: document.querySelectorAll('.malign-btn'),
      body: $('inspector-body'),
      elName: $('prop-el-name'),
      posBadge: $('prop-pos-badge'),
      btnParent: $('prop-btn-parent'),
      btnDup: $('prop-btn-dup'),
      btnLock: $('prop-btn-lock'),
      btnVis: $('prop-btn-vis'),
      btnDel: $('prop-btn-del'),
      x: $('inp-x'),
      y: $('inp-y'),
      w: $('inp-w'),
      h: $('inp-h'),
      rotate: $('inp-rotate'),
      z: $('inp-z'),
      btnZTop: $('btn-z-top'),
      btnZUp: $('btn-z-up'),
      btnZDown: $('btn-z-down'),
      btnZBottom: $('btn-z-bottom'),
      btnBreakoutTop: $('btn-breakout-top'),
      btnUngroup: $('btn-ungroup'),
      btnMultiGroup: $('btn-multi-group'),
      opacity: $('inp-opacity'),
      lblOpacity: $('lbl-opacity'),
      secParam: $('sec-param-shape'),
      paramWrap: $('param-sliders-wrap'),
      secText: $('sec-text'),
      textRangeBanner: $('text-range-banner'),
      textRangeLabel: $('text-range-label'),
      btnClearRangeFmt: $('btn-clear-range-fmt'),
      svgTextWrap: $('svg-text-edit-wrap'),
      svgText: $('inp-svg-text'),
      fontFamily: $('inp-font-family'),
      fontSize: $('inp-font-size'),
      fontWeight: $('inp-font-weight'),
      lineHeight: $('inp-line-height'),
      letterSpacing: $('inp-letter-spacing'),
      alignBtns: document.querySelectorAll('.align-btn'),
      valignBtns: document.querySelectorAll('.valign-btn'),
      btnItalic: $('btn-italic'),
      textFillModeBtns: document.querySelectorAll('.text-fill-mode-btn'),
      textSolidBox: $('text-solid-box'),
      textGradBox: $('text-grad-box'),
      textColor: $('inp-text-color'),
      textColorHex: $('inp-text-color-hex'),
      tstrokeW: $('inp-tstroke-w'),
      tstrokeColor: $('inp-tstroke-color'),
      btnTstrokeClear: $('btn-tstroke-clear'),
      chkTshadow: $('chk-tshadow'),
      tshadowBox: $('tshadow-box'),
      tshX: $('inp-tsh-x'),
      tshY: $('inp-tsh-y'),
      tshBlur: $('inp-tsh-blur'),
      tshColor: $('inp-tsh-color'),
      tshAlpha: $('inp-tsh-alpha'),
      secImage: $('sec-image'),
      btnReplaceImg: $('btn-replace-img'),
      fileReplaceImg: $('file-replace-img'),
      btnCropImg: $('btn-crop-img'),
      btnCropReset: $('btn-crop-reset'),
      objFit: $('inp-obj-fit'),
      objX: $('inp-obj-x'),
      objY: $('inp-obj-y'),
      btnFocalMode: $('btn-focal-mode'),
      secAppearance: $('sec-appearance'),
      fillModeBtns: document.querySelectorAll('.fill-mode-btn'),
      fillSolidBox: $('fill-solid-box'),
      fillGradBox: $('fill-grad-box'),
      fillSwatches: document.querySelectorAll('#fill-swatches .swatch'),
      bgColor: $('inp-bg-color'),
      bgHex: $('inp-bg-hex'),
      btnBgClear: $('btn-bg-clear'),
      borderW: $('inp-border-w'),
      borderStyle: $('inp-border-style'),
      radius: $('inp-radius'),
      borderColor: $('inp-border-color'),
      shadow: $('inp-shadow'),
      chkBshadow: $('chk-bshadow'),
      bshadowBox: $('bshadow-box'),
      bshX: $('inp-bsh-x'),
      bshY: $('inp-bsh-y'),
      bshBlur: $('inp-bsh-blur'),
      bshColor: $('inp-bsh-color'),
      bshAlpha: $('inp-bsh-alpha'),
      htmlExtraBox: $('html-extra-box'),
      padV: $('inp-pad-v'),
      padH: $('inp-pad-h'),
      blur: $('inp-blur'),
      rawStyle: $('inp-raw-style'),
      btnApplyRawStyle: $('btn-apply-raw-style'),
      advAttrList: $('adv-attr-list'),
      attrName: $('inp-attr-name'),
      attrVal: $('inp-attr-val'),
      btnApplyAttr: $('btn-apply-attr'),
    };
  }

  _initGradientEditors() {
    this.textGradEditor = new GradientEditor(document.getElementById('text-gradient-editor'), {
      onChange: (grad) => {
        if (this._syncing || !this._guardUnlocked()) return;
        this._applyTextGradient(grad);
        this.canvas.refreshSelectionOverlay();
        this.onMutate?.('color');
      },
    });
    this.fillGradEditor = new GradientEditor(document.getElementById('fill-gradient-editor'), {
      onChange: (grad) => {
        if (this._syncing || !this._guardUnlocked()) return;
        this._applyFillGradient(grad);
        this.canvas.refreshSelectionOverlay();
        this.onMutate?.('style');
      },
    });
  }

  populateFontCatalog(catalog) {
    const sel = this.dom.fontFamily;
    sel.innerHTML = '';

    const defaultOpt = document.createElement('option');
    defaultOpt.value = '';
    defaultOpt.textContent = '（保持当前字体）';
    sel.appendChild(defaultOpt);

    const calGroup = document.createElement('optgroup');
    calGroup.label = `毛笔书法体 (${(catalog.calligraphy || []).length}款)`;
    for (const f of catalog.calligraphy || []) {
      const opt = document.createElement('option');
      opt.value = `'${f.family}', serif`;
      opt.dataset.family = f.family.toLowerCase();
      opt.textContent = `${f.name_cn} · ${f.tier?.split('-')[0] || ''}`;
      calGroup.appendChild(opt);
    }
    sel.appendChild(calGroup);

    const nonGroup = document.createElement('optgroup');
    nonGroup.label = `非书法正文字体 (${(catalog.non_calligraphy || []).length}款)`;
    for (const f of catalog.non_calligraphy || []) {
      const opt = document.createElement('option');
      opt.value = `'${f.family}', sans-serif`;
      opt.dataset.family = f.family.toLowerCase();
      opt.textContent = f.name_cn;
      nonGroup.appendChild(opt);
    }
    sel.appendChild(nonGroup);
  }

  _guardUnlocked() {
    if (!this.el) return false;
    if (this.canvas.layers.isLocked(this.el)) {
      this.showToast('当前图层已锁定，请先点击“🔒 已锁”解锁后再修改', true);
      return false;
    }
    return true;
  }

  _isSvgShape() {
    return this.el && this.el.tagName.toLowerCase() === 'svg';
  }

  _setFillModeUI(mode) {
    this.dom.fillModeBtns.forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
    this.dom.fillSolidBox.classList.toggle('hidden', mode !== 'solid');
    this.dom.fillGradBox.classList.toggle('hidden', mode !== 'gradient');
  }

  _setTextFillModeUI(mode) {
    this.dom.textFillModeBtns.forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
    this.dom.textSolidBox.classList.toggle('hidden', mode !== 'solid');
    this.dom.textGradBox.classList.toggle('hidden', mode !== 'gradient');
  }

  _renderParametricControls(el) {
    const meta = getShapeMeta(el);
    if (!meta) {
      this.dom.secParam.classList.add('hidden');
      return;
    }
    const spec = PARAM_SHAPES[meta.kind];
    this.dom.secParam.classList.remove('hidden');
    this.dom.paramWrap.innerHTML = '';

    for (const sl of spec.sliders || []) {
      const val = meta.params[sl.key];
      const row = document.createElement('label');
      row.className = 'param-slider-row';
      const fmtVal = (v) => (sl.pct ? `${Math.round(v * 100)}%` : `${Math.round(v)}`);
      row.innerHTML = `
        <span>${sl.label}</span>
        <input type="range" min="${sl.min}" max="${sl.max}" step="${sl.step}" value="${val}" />
        <span class="param-slider-val">${fmtVal(val)}</span>
      `;
      const range = row.querySelector('input');
      const valEl = row.querySelector('.param-slider-val');
      range.addEventListener('input', () => {
        if (!this._guardUnlocked()) return;
        const nv = parseFloat(range.value);
        valEl.textContent = fmtVal(nv);
        updateParametricShape(el, { [sl.key]: nv });
        this.canvas.refreshSelectionOverlay();
        this.onMutate?.('style');
      });
      this.dom.paramWrap.appendChild(row);
    }
  }

  _renderAdvancedAttrs(el) {
    this.dom.rawStyle.value = el.getAttribute('style') || '';
    const listEl = this.dom.advAttrList;
    listEl.innerHTML = '';
    const attrs = Array.from(el.attributes).filter(
      (a) => a.name !== 'style' && !a.name.startsWith('data-sf-') && a.name !== 'contenteditable' && a.name !== 'spellcheck'
    );
    if (!attrs.length) {
      listEl.innerHTML = '<span class="hint-micro">无额外内联属性，可在下方直接新增</span>';
      return;
    }
    for (const a of attrs) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'adv-attr-chip';
      const shortVal = a.value.length > 18 ? a.value.slice(0, 18) + '…' : a.value;
      chip.textContent = `${a.name}="${shortVal}"`;
      chip.title = `${a.name}="${a.value}"（点击载入编辑）`;
      chip.addEventListener('click', () => {
        this.dom.attrName.value = a.name;
        this.dom.attrVal.value = a.value;
        this.dom.attrVal.focus();
      });
      listEl.appendChild(chip);
    }
  }

  sync(el, opts = {}) {
    const selectedEls = opts.selectedEls || this.canvas.selectedEls || (el ? [el] : []);
    this.el = selectedEls[0] || null;

    if (!selectedEls.length || !this.canvas.win) {
      this.dom.empty.classList.remove('hidden');
      this.dom.multi.classList.add('hidden');
      this.dom.body.classList.add('hidden');
      return;
    }

    if (selectedEls.length > 1) {
      this.dom.empty.classList.add('hidden');
      this.dom.body.classList.add('hidden');
      this.dom.multi.classList.remove('hidden');
      this.dom.multiCount.textContent = `已多选 ${selectedEls.length} 个元素`;
      return;
    }

    this._syncing = true;
    this.dom.empty.classList.add('hidden');
    this.dom.multi.classList.add('hidden');
    this.dom.body.classList.remove('hidden');

    const win = this.canvas.win;
    const cs = win.getComputedStyle(this.el);
    const rect = getVisualRect(this.el, win);
    const tag = this.el.tagName.toLowerCase();
    const isSvgText = tag === 'text' && this.el instanceof win.SVGElement;
    const isSvgShape = tag === 'svg';
    const isImg = tag === 'img';
    const mode = getElementMoveMode(this.el, win);

    const cls = (typeof this.el.className === 'string' ? this.el.className : (this.el.className?.baseVal || ''))
      .trim()
      .split(/\s+/)
      .filter(Boolean)[0];
    this.dom.elName.textContent = cls ? `${tag}.${cls}` : tag;

    this.dom.posBadge.className = 'pos-badge' + (mode === 'flow-translate' ? ' flow' : (isSvgText || isSvgShape) ? ' svg' : '');
    this.dom.posBadge.textContent =
      isSvgText ? 'SVG 书法字' : isSvgShape ? (getShapeMeta(this.el) ? '参数化形状' : 'SVG 图形/字组') : mode === 'absolute' ? '绝对定位' : '流式/安全偏移';

    const locked = this.canvas.layers.isDirectlyLocked(this.el);
    this.dom.btnLock.textContent = locked ? '🔒 已锁' : '🔓 锁';
    const hidden = this.el.style.visibility === 'hidden' || this.el.style.display === 'none';
    this.dom.btnVis.textContent = hidden ? '🙈' : '👁️';

    this.dom.x.value = Math.round(rect.left);
    this.dom.y.value = Math.round(rect.top);
    this.dom.w.value = Math.round(rect.width);
    this.dom.h.value = Math.round(rect.height);
    this.dom.rotate.value = readRotationDeg(this.el, win);
    this.dom.z.value = cs.zIndex === 'auto' ? 0 : parseInt(cs.zIndex, 10) || 0;
    this.dom.btnBreakoutTop.classList.toggle('hidden', this.el.parentElement === this.canvas.slideRoot || isSvgText);
    const canUngroup = this.el.classList?.contains('dd-group') && this.el.children.length > 0;
    this.dom.btnUngroup?.classList.toggle('hidden', !canUngroup);

    const rawOp = parseFloat(cs.opacity);
    const op = Math.round((Number.isFinite(rawOp) ? rawOp : 1) * 100);
    this.dom.opacity.value = op;
    this.dom.lblOpacity.textContent = `${op}%`;

    this._renderParametricControls(this.el);

    // ===== Text Section (HTML text & SVG <text>, with partial-selection awareness!) =====
    const hasText = isSvgText || (!isImg && !isSvgShape && (this.el.textContent || '').trim().length > 0);
    this.dom.secText.classList.toggle('hidden', !hasText);
    if (hasText) {
      const hasRange = !isSvgText && this.canvas.hasTextSelection() && this.canvas.editingTextEl === this.el;
      this.dom.textRangeBanner.classList.toggle('hidden', !hasRange);
      if (hasRange) {
        const pv = this.canvas.savedTextPreview || '';
        this.dom.textRangeLabel.textContent = `局部选字: "${pv.length > 10 ? pv.slice(0, 10) + '…' : pv}"`;
      }
      const sampleEl = hasRange ? getRangeSampleElement(this.el, this.canvas.savedTextOffsets) : this.el;
      const tcs = sampleEl === this.el ? cs : win.getComputedStyle(sampleEl);

      this.dom.svgTextWrap.classList.toggle('hidden', !isSvgText);
      if (isSvgText) this.dom.svgText.value = this.el.textContent || '';

      const primaryFam = (tcs.fontFamily || '').split(',')[0].replace(/['"]/g, '').trim().toLowerCase();
      const matchOpt = Array.from(this.dom.fontFamily.options).find(
        (o) => o.dataset.family && o.dataset.family === primaryFam
      );
      this.dom.fontFamily.value = matchOpt ? matchOpt.value : '';

      const fsVal = isSvgText
        ? parseFloat(this.el.getAttribute('font-size')) || parseFloat(this.el.parentElement?.getAttribute?.('font-size')) || parseFloat(tcs.fontSize) || 48
        : parseFloat(tcs.fontSize) || 24;
      this.dom.fontSize.value = Math.round(fsVal);

      const fwRaw = String(tcs.fontWeight || '400');
      const fwNorm = fwRaw === 'normal' ? '400' : fwRaw === 'bold' ? '700' : fwRaw;
      this.dom.fontWeight.value = ['300', '400', '500', '600', '700', '900'].includes(fwNorm) ? fwNorm : '400';
      this.dom.btnItalic.classList.toggle('active', tcs.fontStyle === 'italic');

      const lh = parseFloat(tcs.lineHeight);
      const cssFs = parseFloat(tcs.fontSize) || 24;
      this.dom.lineHeight.value = Number.isFinite(lh) ? (lh / cssFs).toFixed(2) : '1.40';
      const ls = parseFloat(tcs.letterSpacing);
      this.dom.letterSpacing.value = tcs.letterSpacing === 'normal' || !Number.isFinite(ls) ? 0 : ls;

      const curHAlign = isSvgText
        ? (this.el.getAttribute('text-anchor') === 'middle' ? 'center' : this.el.getAttribute('text-anchor') === 'end' ? 'right' : 'left')
        : cs.textAlign;
      this.dom.alignBtns.forEach((b) => b.classList.toggle('active', curHAlign === b.dataset.align));

      let curVAlign = '';
      if (!isSvgText && cs.display.includes('flex')) {
        const isRow = !cs.flexDirection.includes('column');
        const prop = isRow ? cs.alignItems : cs.justifyContent;
        if (prop === 'flex-start' || prop === 'start') curVAlign = 'top';
        else if (prop === 'center') curVAlign = 'middle';
        else if (prop === 'flex-end' || prop === 'end') curVAlign = 'bottom';
      }
      this.dom.valignBtns.forEach((b) => {
        b.disabled = isSvgText;
        b.classList.toggle('active', !isSvgText && curVAlign === b.dataset.valign);
      });

      const isTextGrad = isSvgText
        ? (this.el.getAttribute('fill') || '').startsWith('url(')
        : (tcs.backgroundImage || '').includes('gradient(') &&
          (tcs.webkitBackgroundClip === 'text' || tcs.backgroundClip === 'text');

      if (isTextGrad) {
        this._setTextFillModeUI('gradient');
        const parsed = isSvgText
          ? parseSvgGradient(this.el.closest('svg'), this.el.getAttribute('fill'))
          : parseCssGradient(tcs.backgroundImage);
        if (parsed) this.textGradEditor.setValue(parsed);
      } else {
        this._setTextFillModeUI('solid');
        const colorSrc = isSvgText ? (this.el.getAttribute('fill') || tcs.fill) : tcs.color;
        const hex = colorSrc && !colorSrc.startsWith('url(') ? rgbToHex(colorSrc) : '#1B6EC2';
        this.dom.textColor.value = hex;
        this.dom.textColorHex.value = hex;
      }

      // Text Stroke sync
      if (isSvgText) {
        const swRaw = this.el.getAttribute('stroke-width') ?? this.el.parentElement?.getAttribute?.('stroke-width') ?? tcs.strokeWidth;
        const scRaw = this.el.getAttribute('stroke') ?? this.el.parentElement?.getAttribute?.('stroke') ?? tcs.stroke;
        const hasStroke = scRaw && scRaw !== 'none' && parseFloat(swRaw) > 0;
        this.dom.tstrokeW.value = hasStroke ? Math.round(parseFloat(swRaw)) : 0;
        this.dom.tstrokeColor.value = hasStroke ? rgbToHex(scRaw) : '#FFFFFF';
      } else {
        const sw = parseFloat(tcs.webkitTextStrokeWidth) || 0;
        this.dom.tstrokeW.value = Math.round(sw);
        this.dom.tstrokeColor.value = sw > 0 ? rgbToHex(tcs.webkitTextStrokeColor) : '#FFFFFF';
      }

      // Text Shadow sync
      const tsh = isSvgText ? readSvgDropShadow(this.el) : parseCssShadow(tcs.textShadow);
      this.dom.chkTshadow.checked = !!tsh;
      this.dom.tshadowBox.classList.toggle('hidden', !tsh);
      if (tsh) {
        this.dom.tshX.value = tsh.x;
        this.dom.tshY.value = tsh.y;
        this.dom.tshBlur.value = tsh.blur;
        this.dom.tshColor.value = tsh.color;
        this.dom.tshAlpha.value = Math.round(tsh.alpha * 100);
      }
    }

    // ===== Image Section =====
    this.dom.secImage.classList.toggle('hidden', !isImg);
    if (isImg) {
      this.dom.btnCropImg?.classList.toggle('active', this.canvas.cropMode);
      this.dom.objFit.value = cs.objectFit || 'cover';
      const posParts = (cs.objectPosition || '50% 50%').split(/\s+/);
      const px = parseFloat(posParts[0]);
      const py = parseFloat(posParts[1]);
      this.dom.objX.value = Math.round(Number.isFinite(px) ? px : 50);
      this.dom.objY.value = Math.round(Number.isFinite(py) ? py : 50);
      this.dom.btnFocalMode.classList.toggle('active', this.canvas.focalMode);
    }

    // ===== Appearance, Shadow, Padding & Blur Section =====
    this.dom.secAppearance.classList.toggle('hidden', isSvgText);
    if (!isSvgText) {
      this.dom.htmlExtraBox.classList.toggle('hidden', isSvgShape);
      if (isSvgShape) {
        const prims = getSvgShapePrimitives(this.el);
        const first = prims[0];
        if (first) {
          const fillAttr = (first.getAttribute('fill') || '').trim();
          if (fillAttr.startsWith('url(')) {
            this._setFillModeUI('gradient');
            const parsed = parseSvgGradient(this.el, fillAttr);
            if (parsed) this.fillGradEditor.setValue(parsed);
          } else if (!fillAttr || fillAttr === 'none' || isPureLinePrimitive(first)) {
            this._setFillModeUI('none');
          } else {
            this._setFillModeUI('solid');
            const hex = rgbToHex(fillAttr);
            this.dom.bgColor.value = hex;
            this.dom.bgHex.value = hex;
          }
          const sw = parseFloat(first.getAttribute('stroke-width'));
          this.dom.borderW.value = Number.isFinite(sw) ? Math.round(sw) : 0;
          const sc = first.getAttribute('stroke');
          this.dom.borderColor.value = sc && sc !== 'none' ? rgbToHex(sc) : '#1B6EC2';
          const dash = (first.getAttribute('stroke-dasharray') || '').trim();
          if (!dash) this.dom.borderStyle.value = 'solid';
          else {
            const d1 = parseFloat(dash.split(/[\s,]+/)[0]) || 0;
            const swNum = Number.isFinite(sw) ? sw : 2;
            this.dom.borderStyle.value = d1 <= Math.max(4, swNum * 1.2) ? 'dotted' : 'dashed';
          }
        }
        this.dom.radius.value = 0;

        const svgSh = readSvgDropShadow(this.el) || parseCssShadow(cs.filter, { requireDropShadow: true });
        this.dom.chkBshadow.checked = !!svgSh;
        this.dom.bshadowBox.classList.toggle('hidden', !svgSh);
        this.dom.shadow.value = svgSh ? 'custom' : 'none';
        if (svgSh) {
          this.dom.bshX.value = svgSh.x;
          this.dom.bshY.value = svgSh.y;
          this.dom.bshBlur.value = svgSh.blur;
          this.dom.bshColor.value = svgSh.color;
          this.dom.bshAlpha.value = Math.round(svgSh.alpha * 100);
        }
      } else {
        const isClippedText = cs.webkitBackgroundClip === 'text' || cs.backgroundClip === 'text';
        const hasGrad = !isClippedText && (cs.backgroundImage || '').includes('gradient(');
        const isTransparent = cs.backgroundColor === 'rgba(0, 0, 0, 0)' && !hasGrad;
        this._setFillModeUI(hasGrad ? 'gradient' : isTransparent ? 'none' : 'solid');
        if (hasGrad) {
          const parsed = parseCssGradient(cs.backgroundImage);
          if (parsed) this.fillGradEditor.setValue(parsed);
        }
        const bgHex = rgbToHex(cs.backgroundColor);
        this.dom.bgColor.value = bgHex;
        this.dom.bgHex.value = isTransparent ? 'transparent' : bgHex;

        const bw = Math.max(parseFloat(cs.borderTopWidth) || 0, parseFloat(cs.borderLeftWidth) || 0);
        this.dom.borderW.value = Math.round(bw);
        this.dom.borderStyle.value = ['solid', 'dashed', 'dotted'].includes(cs.borderTopStyle) ? cs.borderTopStyle : 'solid';
        this.dom.radius.value = Math.round(parseFloat(cs.borderTopLeftRadius) || 0);
        this.dom.borderColor.value = rgbToHex(cs.borderTopColor || cs.borderLeftColor);

        // Padding & Backdrop Blur
        this.dom.padV.value = Math.round(parseFloat(cs.paddingTop) || 0);
        this.dom.padH.value = Math.round(parseFloat(cs.paddingLeft) || 0);
        const bf = cs.backdropFilter || cs.webkitBackdropFilter || '';
        const bm = bf.match(/blur\(([\d.]+)px\)/i);
        this.dom.blur.value = bm ? Math.round(parseFloat(bm[1])) : 0;

        // Box-shadow or drop-shadow sync
        const bsh = parseCssShadow(cs.boxShadow) || (isImg ? parseCssShadow(cs.filter, { requireDropShadow: true }) : null);
        this.dom.chkBshadow.checked = !!bsh;
        this.dom.bshadowBox.classList.toggle('hidden', !bsh);
        if (bsh) {
          this.dom.bshX.value = bsh.x;
          this.dom.bshY.value = bsh.y;
          this.dom.bshBlur.value = bsh.blur;
          this.dom.bshColor.value = bsh.color;
          this.dom.bshAlpha.value = Math.round(bsh.alpha * 100);
          const curSh = this.el.style.boxShadow || '';
          const hasOpt = Array.from(this.dom.shadow.options).some((o) => o.value === curSh);
          this.dom.shadow.value = hasOpt ? curSh : 'custom';
        } else {
          this.dom.shadow.value = 'none';
        }
      }
    }

    // ===== Advanced Fallback Section =====
    this._renderAdvancedAttrs(this.el);

    this._syncing = false;
  }

  _isPartialTextActive() {
    return !!(
      this.el &&
      this.el.tagName.toLowerCase() !== 'text' &&
      this.canvas.editingTextEl === this.el &&
      this.canvas.hasTextSelection()
    );
  }

  _applyTextRangeStyle(styleSpec) {
    if (!this._isPartialTextActive()) return false;
    const ok = applyStyleToRange(this.el, this.canvas.savedTextOffsets, styleSpec);
    if (ok) this.canvas._renderTextSelOverlay();
    return ok;
  }

  _applyTextSolid(hex) {
    if (this._isPartialTextActive()) {
      this._applyTextRangeStyle({
        color: hex,
        webkitTextFillColor: hex,
        backgroundImage: 'none',
        webkitBackgroundClip: '',
        backgroundClip: '',
      });
    } else if (this.el.tagName.toLowerCase() === 'text') {
      this.el.setAttribute('fill', hex);
    } else {
      this.el.style.color = hex;
      this.el.style.webkitTextFillColor = '';
      this.el.style.webkitBackgroundClip = '';
      this.el.style.backgroundClip = '';
      if ((this.el.style.backgroundImage || '').includes('gradient(')) {
        this.el.style.backgroundImage = 'none';
      }
    }
    this.dom.textColor.value = hex;
    this.dom.textColorHex.value = hex;
    this._setTextFillModeUI('solid');
  }

  _applyTextGradient(grad) {
    if (this._isPartialTextActive()) {
      this._applyTextRangeStyle({
        backgroundImage: gradientToCss(grad),
        webkitBackgroundClip: 'text',
        backgroundClip: 'text',
        webkitTextFillColor: 'transparent',
        color: 'transparent',
      });
    } else if (this.el.tagName.toLowerCase() === 'text') {
      const svg = this.el.closest('svg');
      if (svg) applySvgMultiStopGradient(svg, [this.el], grad, 'sf_tgrad_');
    } else {
      this.el.style.backgroundImage = gradientToCss(grad);
      this.el.style.webkitBackgroundClip = 'text';
      this.el.style.backgroundClip = 'text';
      this.el.style.webkitTextFillColor = 'transparent';
      this.el.style.color = 'transparent';
    }
    this._setTextFillModeUI('gradient');
  }

  _applyTextStroke() {
    const w = Math.max(0, parseFloat(this.dom.tstrokeW.value) || 0);
    const color = this.dom.tstrokeColor.value || '#FFFFFF';
    if (this._isPartialTextActive()) {
      this._applyTextRangeStyle(
        w <= 0
          ? { webkitTextStroke: '', paintOrder: '' }
          : { webkitTextStroke: `${w}px ${color}`, paintOrder: 'stroke fill' }
      );
      return;
    }
    if (this.el.tagName.toLowerCase() === 'text') {
      if (w <= 0) {
        this.el.setAttribute('stroke', 'none');
        this.el.setAttribute('stroke-width', '0');
      } else {
        this.el.setAttribute('stroke', color);
        this.el.setAttribute('stroke-width', String(w));
        this.el.setAttribute('stroke-linejoin', 'round');
        this.el.setAttribute('stroke-linecap', 'round');
        this.el.setAttribute('paint-order', 'stroke fill');
      }
    } else {
      if (w <= 0) {
        this.el.style.webkitTextStroke = '';
        this.el.style.paintOrder = '';
      } else {
        this.el.style.webkitTextStroke = `${w}px ${color}`;
        this.el.style.paintOrder = 'stroke fill';
      }
    }
  }

  _applyTextShadow() {
    const enabled = this.dom.chkTshadow.checked;
    this.dom.tshadowBox.classList.toggle('hidden', !enabled);
    const x = parseFloat(this.dom.tshX.value) || 0;
    const y = parseFloat(this.dom.tshY.value) || 0;
    const blur = Math.max(0, parseFloat(this.dom.tshBlur.value) || 0);
    const color = this.dom.tshColor.value || '#0C346E';
    const alpha = Math.min(1, Math.max(0, (parseFloat(this.dom.tshAlpha.value) || 0) / 100));

    if (this._isPartialTextActive()) {
      this._applyTextRangeStyle({ textShadow: enabled ? `${x}px ${y}px ${blur}px ${hexToRgba(color, alpha)}` : 'none' });
      return;
    }
    if (this.el.tagName.toLowerCase() === 'text') {
      writeSvgDropShadow(this.el, enabled, { x, y, blur, color, alpha });
    } else {
      this.el.style.textShadow = enabled ? `${x}px ${y}px ${blur}px ${hexToRgba(color, alpha)}` : 'none';
    }
  }

  _applyBoxShadow() {
    const enabled = this.dom.chkBshadow.checked;
    this.dom.bshadowBox.classList.toggle('hidden', !enabled);
    const x = parseFloat(this.dom.bshX.value) || 0;
    const y = parseFloat(this.dom.bshY.value) || 0;
    const blur = Math.max(0, parseFloat(this.dom.bshBlur.value) || 0);
    const color = this.dom.bshColor.value || '#0F4896';
    const alpha = Math.min(1, Math.max(0, (parseFloat(this.dom.bshAlpha.value) || 0) / 100));

    if (this._isSvgShape()) {
      if (findSvgDropShadow(this.el)) {
        writeSvgDropShadow(this.el, enabled, { x, y, blur, color, alpha });
      } else {
        this.el.style.filter = enabled ? `drop-shadow(${x}px ${y}px ${blur}px ${hexToRgba(color, alpha)})` : 'none';
      }
    } else if (this.el.tagName.toLowerCase() === 'img' && (this.canvas.win.getComputedStyle(this.el).filter || '').includes('drop-shadow')) {
      this.el.style.filter = enabled ? `drop-shadow(${x}px ${y}px ${blur}px ${hexToRgba(color, alpha)})` : 'none';
    } else {
      this.el.style.boxShadow = enabled ? `${x}px ${y}px ${blur}px ${hexToRgba(color, alpha)}` : 'none';
    }
    this.dom.shadow.value = enabled ? 'custom' : 'none';
  }

  _applyFillSolid(hex) {
    if (this._isSvgShape()) {
      for (const p of getSvgShapePrimitives(this.el)) {
        if (!isPureLinePrimitive(p)) p.setAttribute('fill', hex);
      }
    } else {
      this.el.style.background = hex;
    }
    this.dom.bgColor.value = hex;
    this.dom.bgHex.value = hex;
    this._setFillModeUI('solid');
  }

  _applyFillNone() {
    if (this._isSvgShape()) {
      for (const p of getSvgShapePrimitives(this.el)) {
        if (!isPureLinePrimitive(p)) p.setAttribute('fill', 'none');
      }
    } else {
      this.el.style.background = 'transparent';
    }
    this.dom.bgHex.value = 'transparent';
    this._setFillModeUI('none');
  }

  _applyFillGradient(grad) {
    if (this._isSvgShape()) {
      const prims = getSvgShapePrimitives(this.el).filter((p) => !isPureLinePrimitive(p));
      if (prims.length) applySvgMultiStopGradient(this.el, prims, grad, 'sf_grad_');
    } else {
      this.el.style.background = gradientToCss(grad);
    }
    this._setFillModeUI('gradient');
  }

  _applyLineStyle() {
    const w = Math.max(0, parseFloat(this.dom.borderW.value) || 0);
    const style = this.dom.borderStyle.value || 'solid';
    const color = this.dom.borderColor.value;

    if (this._isSvgShape()) {
      for (const p of getSvgShapePrimitives(this.el)) {
        if (w <= 0) {
          p.setAttribute('stroke', 'none');
          p.setAttribute('stroke-width', '0');
        } else {
          p.setAttribute('stroke', color);
          p.setAttribute('stroke-width', String(w));
          p.setAttribute('vector-effect', 'non-scaling-stroke');
          if (style === 'dashed') p.setAttribute('stroke-dasharray', `${Math.max(8, w * 3)} ${Math.max(5, w * 2)}`);
          else if (style === 'dotted') p.setAttribute('stroke-dasharray', `${Math.max(2, w)} ${Math.max(4, w * 1.6)}`);
          else p.removeAttribute('stroke-dasharray');
          syncSvgMarkerColors(this.el, p, color);
        }
      }
    } else {
      this.el.style.border = w > 0 ? `${w}px ${style} ${color}` : 'none';
    }
  }

  _bindEvents() {
    const mutate = (reason) => {
      if (this._syncing || !this.el) return;
      this.canvas.refreshSelectionOverlay();
      this._renderAdvancedAttrs(this.el);
      this.onMutate?.(reason);
    };

    // Multi-selection actions
    this.dom.btnMultiDup.addEventListener('click', () => this.onDuplicate?.());
    this.dom.btnMultiDel.addEventListener('click', () => {
      const targets = this.canvas.selectedEls.filter((e) => !this.canvas.layers.isLocked(e) && e !== this.canvas.slideRoot);
      if (!targets.length) return;
      this.canvas.select(null);
      targets.forEach((t) => t.remove());
      this.canvas.layers.render();
      this.onMutate?.('delete');
    });
    this.dom.boolBtns.forEach((b) => b.addEventListener('click', () => this.onBooleanOp?.(b.dataset.op)));
    this.dom.malignBtns.forEach((b) => b.addEventListener('click', () => this.onMultiAlign?.(b.dataset.align)));

    // Header actions
    this.dom.btnParent.addEventListener('click', () => {
      if (!this.el) return;
      const p = this.el.parentElement;
      if (p && p !== this.canvas.slideRoot && this.canvas.slideRoot.contains(p)) this.canvas.select(p);
    });
    this.dom.btnDup.addEventListener('click', () => this.onDuplicate?.());
    this.dom.btnLock.addEventListener('click', () => {
      if (!this.el) return;
      this.canvas.layers.toggleLock(this.el);
      this.sync(this.el);
      this.canvas.refreshSelectionOverlay();
    });
    this.dom.btnVis.addEventListener('click', () => {
      if (!this.el) return;
      this.canvas.layers.toggleVisibility(this.el);
      this.sync(this.el);
    });
    this.dom.btnDel.addEventListener('click', () => {
      if (!this._guardUnlocked() || this.el === this.canvas.slideRoot) return;
      const target = this.el;
      this.canvas.select(null);
      target.remove();
      this.canvas.layers.render();
      this.onMutate?.('delete');
    });

    // Geometry (uses getVisualRect so X/Y always match the visible blue box!)
    const applyXY = () => {
      if (this._syncing || !this._guardUnlocked()) return;
      const rect = getVisualRect(this.el, this.canvas.win);
      const dx = (parseFloat(this.dom.x.value) || 0) - rect.left;
      const dy = (parseFloat(this.dom.y.value) || 0) - rect.top;
      const mode = getElementMoveMode(this.el, this.canvas.win);
      const cs = this.canvas.win.getComputedStyle(this.el);

      if (mode === 'absolute') {
        this.el.style.left = `${Math.round((parseFloat(cs.left) || 0) + dx)}px`;
        this.el.style.top = `${Math.round((parseFloat(cs.top) || 0) + dy)}px`;
      } else if (mode === 'svg-text') {
        const { vb, scaleX, scaleY } = getSvgScale(this.el);
        const cx = resolveSvgCoord(this.el, 'x', vb?.width || 0);
        const cy = resolveSvgCoord(this.el, 'y', vb?.height || 0);
        this.el.setAttribute('x', String(Math.round(cx + dx * scaleX)));
        this.el.setAttribute('y', String(Math.round(cy + dy * scaleY)));
      } else {
        const tr = parseTranslateProp(this.el, this.canvas.win);
        this.el.style.translate = `${Math.round(tr.x + dx)}px ${Math.round(tr.y + dy)}px`;
      }
      mutate('geometry');
    };
    this.dom.x.addEventListener('change', applyXY);
    this.dom.y.addEventListener('change', applyXY);

    this.dom.w.addEventListener('change', () => {
      if (this._syncing || !this._guardUnlocked() || this.el.tagName.toLowerCase() === 'text') return;
      const nw = Math.max(4, parseFloat(this.dom.w.value) || 40);
      this.el.style.width = `${nw}px`;
      if (getShapeMeta(this.el)) updateParametricShape(this.el, null, nw, null);
      mutate('geometry');
    });
    this.dom.h.addEventListener('change', () => {
      if (this._syncing || !this._guardUnlocked() || this.el.tagName.toLowerCase() === 'text') return;
      const nh = Math.max(4, parseFloat(this.dom.h.value) || 40);
      this.el.style.height = `${nh}px`;
      if (getShapeMeta(this.el)) updateParametricShape(this.el, null, null, nh);
      mutate('geometry');
    });

    // Orthogonal CSS `rotate` property (never clobbers skewX / translate!)
    this.dom.rotate.addEventListener('input', () => {
      if (this._syncing || !this._guardUnlocked()) return;
      const deg = parseFloat(this.dom.rotate.value) || 0;
      this.el.style.rotate = deg === 0 ? '' : `${deg}deg`;
      mutate('geometry');
    });

    // Z-index & Layering
    this.dom.z.addEventListener('change', () => {
      if (this._syncing || !this._guardUnlocked()) return;
      const val = parseInt(this.dom.z.value, 10) || 0;
      const cs = this.canvas.win.getComputedStyle(this.el);
      const pDisp = this.el.parentElement ? this.canvas.win.getComputedStyle(this.el.parentElement).display : '';
      if (cs.position === 'static' && !pDisp.includes('flex') && !pDisp.includes('grid')) {
        this.el.style.position = 'relative';
      }
      this.el.style.zIndex = String(val);
      this.canvas.layers.render();
      mutate('z-index');
    });
    const reorder = (act) => {
      if (!this._guardUnlocked()) return;
      if (this.canvas.layers.reorderElement(this.el, act)) this.sync(this.el);
    };
    this.dom.btnZTop.addEventListener('click', () => reorder('top'));
    this.dom.btnZUp.addEventListener('click', () => reorder('up'));
    this.dom.btnZDown.addEventListener('click', () => reorder('down'));
    this.dom.btnZBottom.addEventListener('click', () => reorder('bottom'));
    this.dom.btnBreakoutTop.addEventListener('click', () => {
      if (!this._guardUnlocked()) return;
      if (this.canvas.layers.breakOutToTop(this.el)) {
        this.canvas.refreshSelectionOverlay();
        this.sync(this.el);
        this.showToast('已安全脱离父容器并提升至画布顶层（原父级保持完整）');
      }
    });
    this.dom.btnMultiGroup?.addEventListener('click', () => {
      const res = this.canvas.layers.groupElements(this.canvas.selectedEls);
      if (!res.ok) {
        this.showToast(res.error || '无法创建组合', true);
        return;
      }
      this.canvas.select(res.groupEl);
      this.showToast('已按原前后层序创建组合（双击或再点可钻入内部子元素）');
    });
    this.dom.btnUngroup?.addEventListener('click', () => {
      if (!this._guardUnlocked()) return;
      const res = this.canvas.layers.ungroupElement(this.el);
      if (!res.ok) {
        this.showToast(res.error || '无法取消组合', true);
        return;
      }
      this.canvas.selectMultiple(res.children);
      this.showToast(`已取消组合，释放 ${res.children.length} 个子元素`);
    });

    // Universal Opacity
    this.dom.opacity.addEventListener('input', () => {
      if (this._syncing || !this._guardUnlocked()) return;
      const v = parseInt(this.dom.opacity.value, 10);
      this.dom.lblOpacity.textContent = `${v}%`;
      this.el.style.opacity = String(v / 100);
      mutate('style');
    });

    // Text & SVG Text (routes to selected substring when in partial-text selection mode!)
    this.dom.btnClearRangeFmt.addEventListener('mousedown', (e) => e.preventDefault());
    this.dom.btnClearRangeFmt.addEventListener('click', () => {
      if (!this._isPartialTextActive()) return;
      if (clearFormattingInRange(this.el, this.canvas.savedTextOffsets)) {
        this.canvas._renderTextSelOverlay();
        this.sync(this.el);
        mutate('color');
        this.showToast('已清除选中文字的局部样式');
      }
    });

    this.dom.svgText.addEventListener('input', () => {
      if (this._syncing || !this._guardUnlocked()) return;
      this.el.textContent = this.dom.svgText.value;
      mutate('svg-text');
    });
    this.dom.fontFamily.addEventListener('change', () => {
      if (this._syncing || !this._guardUnlocked() || !this.dom.fontFamily.value) return;
      if (this._isPartialTextActive()) this._applyTextRangeStyle({ fontFamily: this.dom.fontFamily.value });
      else if (this.el.tagName.toLowerCase() === 'text') this.el.setAttribute('font-family', this.dom.fontFamily.value);
      else this.el.style.fontFamily = this.dom.fontFamily.value;
      mutate('font');
    });
    const applyFontSize = (clampFallback) => {
      if (this._syncing || !this._guardUnlocked()) return;
      const raw = parseFloat(this.dom.fontSize.value);
      if (!Number.isFinite(raw) || raw < 8) {
        if (!clampFallback) return;
      }
      const v = Math.max(8, Math.min(600, Number.isFinite(raw) ? raw : 24));
      if (clampFallback) this.dom.fontSize.value = String(v);
      if (this._isPartialTextActive()) {
        this._applyTextRangeStyle({ fontSize: `${v}px` });
        this.canvas._repositionTextSelectionUI();
      } else if (this.el.tagName.toLowerCase() === 'text') {
        this.el.setAttribute('font-size', String(v));
      } else {
        this.el.style.fontSize = `${v}px`;
      }
      mutate('font');
    };
    this.dom.fontSize.addEventListener('input', () => applyFontSize(false));
    this.dom.fontSize.addEventListener('change', () => applyFontSize(true));
    this.dom.fontWeight.addEventListener('change', () => {
      if (this._syncing || !this._guardUnlocked()) return;
      if (this._isPartialTextActive()) this._applyTextRangeStyle({ fontWeight: this.dom.fontWeight.value });
      else this.el.style.fontWeight = this.dom.fontWeight.value;
      mutate('font');
    });
    this.dom.btnItalic.addEventListener('mousedown', (e) => e.preventDefault());
    this.dom.btnItalic.addEventListener('click', () => {
      if (!this._guardUnlocked()) return;
      const next = !this.dom.btnItalic.classList.contains('active');
      if (this._isPartialTextActive()) this._applyTextRangeStyle({ fontStyle: next ? 'italic' : 'normal' });
      else this.el.style.fontStyle = next ? 'italic' : 'normal';
      this.dom.btnItalic.classList.toggle('active', next);
      mutate('font');
    });
    this.dom.lineHeight.addEventListener('change', () => {
      if (this._syncing || !this._guardUnlocked()) return;
      this.el.style.lineHeight = this.dom.lineHeight.value;
      mutate('font');
    });
    this.dom.letterSpacing.addEventListener('change', () => {
      if (this._syncing || !this._guardUnlocked()) return;
      if (this._isPartialTextActive()) this._applyTextRangeStyle({ letterSpacing: `${this.dom.letterSpacing.value}px` });
      else this.el.style.letterSpacing = `${this.dom.letterSpacing.value}px`;
      mutate('font');
    });

    // Horizontal & Vertical Alignment
    this.dom.alignBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!this._guardUnlocked()) return;
        const a = btn.dataset.align;
        if (this.el.tagName.toLowerCase() === 'text') {
          this.el.setAttribute('text-anchor', a === 'center' ? 'middle' : a === 'right' ? 'end' : 'start');
        } else {
          this.el.style.textAlign = a;
          const cs = this.canvas.win.getComputedStyle(this.el);
          if (cs.display.includes('flex')) {
            const map = { left: 'flex-start', center: 'center', right: 'flex-end' };
            if (cs.flexDirection.includes('column')) this.el.style.alignItems = map[a];
            else this.el.style.justifyContent = map[a];
          }
        }
        this.dom.alignBtns.forEach((b) => b.classList.toggle('active', b === btn));
        mutate('align');
      });
    });
    this.dom.valignBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!this._guardUnlocked() || this.el.tagName.toLowerCase() === 'text') return;
        const v = btn.dataset.valign;
        const map = { top: 'flex-start', middle: 'center', bottom: 'flex-end' };
        const cs = this.canvas.win.getComputedStyle(this.el);
        if (cs.display.includes('flex') && !cs.flexDirection.includes('column')) {
          this.el.style.alignItems = map[v];
        } else {
          this.el.style.display = 'flex';
          this.el.style.flexDirection = 'column';
          this.el.style.justifyContent = map[v];
        }
        this.dom.valignBtns.forEach((b) => b.classList.toggle('active', b === btn));
        mutate('align');
      });
    });

    // Text Solid / Gradient
    this.dom.textFillModeBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!this._guardUnlocked()) return;
        if (btn.dataset.mode === 'solid') this._applyTextSolid(this.dom.textColor.value || '#162436');
        else this._applyTextGradient(this.textGradEditor.getValue());
        mutate('color');
      });
    });
    this.dom.textColor.addEventListener('input', () => {
      if (this._syncing || !this._guardUnlocked()) return;
      this._applyTextSolid(this.dom.textColor.value);
      mutate('color');
    });
    this.dom.textColorHex.addEventListener('change', () => {
      if (this._syncing || !this._guardUnlocked()) return;
      if (/^#[0-9a-fA-F]{6}$/.test(this.dom.textColorHex.value)) {
        this._applyTextSolid(this.dom.textColorHex.value);
        mutate('color');
      }
    });

    // Text Stroke
    const onTStroke = () => {
      if (this._syncing || !this._guardUnlocked()) return;
      this._applyTextStroke();
      mutate('style');
    };
    this.dom.tstrokeW.addEventListener('input', onTStroke);
    this.dom.tstrokeColor.addEventListener('input', onTStroke);
    this.dom.btnTstrokeClear.addEventListener('click', () => {
      if (!this._guardUnlocked()) return;
      this.dom.tstrokeW.value = '0';
      this._applyTextStroke();
      mutate('style');
    });

    // Text Shadow
    const onTShadow = () => {
      if (this._syncing || !this._guardUnlocked()) return;
      this._applyTextShadow();
      mutate('style');
    };
    this.dom.chkTshadow.addEventListener('change', onTShadow);
    this.dom.tshX.addEventListener('input', onTShadow);
    this.dom.tshY.addEventListener('input', onTShadow);
    this.dom.tshBlur.addEventListener('input', onTShadow);
    this.dom.tshColor.addEventListener('input', onTShadow);
    this.dom.tshAlpha.addEventListener('input', onTShadow);

    // Image
    this.dom.btnReplaceImg.addEventListener('click', () => {
      if (this._guardUnlocked()) this.dom.fileReplaceImg.click();
    });
    this.dom.fileReplaceImg.addEventListener('change', async () => {
      const file = this.dom.fileReplaceImg.files?.[0];
      if (!file || !this.el) return;
      try {
        const dataUrl = await new Promise((res, rej) => {
          const r = new FileReader();
          r.onload = () => res(r.result);
          r.onerror = rej;
          r.readAsDataURL(file);
        });
        const uploaded = await api.uploadAsset(file.name, dataUrl);
        this.el.setAttribute('src', uploaded.previewUrl || uploaded.relPath);
        if (uploaded.previewUrl) this.el.setAttribute('data-sf-orig-src', uploaded.relPath);
        else this.el.removeAttribute('data-sf-orig-src');
        this.showToast(`图片已存入 ${uploaded.relPath} 并替换`);
        mutate('image');
      } catch (err) {
        this.showToast(`图片替换失败: ${err.message}`, true);
      } finally {
        this.dom.fileReplaceImg.value = '';
      }
    });
    this.dom.objFit.addEventListener('change', () => {
      if (this._syncing || !this._guardUnlocked()) return;
      this.el.style.objectFit = this.dom.objFit.value;
      mutate('image');
    });
    const applyObjPos = () => {
      if (this._syncing || !this._guardUnlocked()) return;
      this.el.style.objectPosition = `${this.dom.objX.value}% ${this.dom.objY.value}%`;
      mutate('image');
    };
    this.dom.objX.addEventListener('change', applyObjPos);
    this.dom.objY.addEventListener('change', applyObjPos);
    this.dom.btnCropImg?.addEventListener('click', () => {
      if (!this._guardUnlocked()) return;
      const next = !this.canvas.cropMode;
      this.canvas.setCropMode(next);
      this.dom.btnCropImg.classList.toggle('active', next);
      if (next) this.showToast('裁剪模式已开启：拖动黑色手柄只裁切边缘，图片本体大小不变');
    });
    this.dom.btnCropReset?.addEventListener('click', () => {
      if (!this._guardUnlocked()) return;
      this.el.style.clipPath = '';
      this.canvas.setCropMode(false);
      this.canvas.refreshSelectionOverlay();
      mutate('image');
      this.showToast('已还原完整图片');
    });
    this.dom.btnFocalMode.addEventListener('click', () => {
      if (!this._guardUnlocked()) return;
      const next = !this.canvas.focalMode;
      this.canvas.setFocalMode(next);
      this.dom.btnFocalMode.classList.toggle('active', next);
      if (next) this.showToast('焦点拖拽模式已开启：在图片上按住拖拽即可微调裁切焦点');
    });

    // Fill Mode Tabs
    this.dom.fillModeBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!this._guardUnlocked()) return;
        const m = btn.dataset.mode;
        if (m === 'none') this._applyFillNone();
        else if (m === 'solid') this._applyFillSolid(this.dom.bgColor.value || '#1B6EC2');
        else if (m === 'gradient') this._applyFillGradient(this.fillGradEditor.getValue());
        mutate('style');
      });
    });
    this.dom.bgColor.addEventListener('input', () => {
      if (this._syncing || !this._guardUnlocked()) return;
      this._applyFillSolid(this.dom.bgColor.value);
      mutate('style');
    });
    this.dom.bgHex.addEventListener('change', () => {
      if (this._syncing || !this._guardUnlocked()) return;
      if (/^#[0-9a-fA-F]{6}$/.test(this.dom.bgHex.value)) {
        this._applyFillSolid(this.dom.bgHex.value);
        mutate('style');
      }
    });
    this.dom.btnBgClear.addEventListener('click', () => {
      if (!this._guardUnlocked()) return;
      this._applyFillNone();
      mutate('style');
    });
    this.dom.fillSwatches.forEach((sw) => {
      sw.addEventListener('click', () => {
        if (!this._guardUnlocked()) return;
        this._applyFillSolid(sw.dataset.color);
        mutate('style');
      });
    });

    // Line / Border / Radius / Shadow / Padding / Blur
    const onLineChange = () => {
      if (this._syncing || !this._guardUnlocked()) return;
      this._applyLineStyle();
      mutate('style');
    };
    this.dom.borderW.addEventListener('change', onLineChange);
    this.dom.borderStyle.addEventListener('change', onLineChange);
    this.dom.borderColor.addEventListener('input', onLineChange);

    this.dom.radius.addEventListener('change', () => {
      if (this._syncing || !this._guardUnlocked() || this._isSvgShape()) return;
      this.el.style.borderRadius = `${Math.max(0, parseFloat(this.dom.radius.value) || 0)}px`;
      mutate('style');
    });

    this.dom.shadow.addEventListener('change', () => {
      if (this._syncing || !this._guardUnlocked()) return;
      const v = this.dom.shadow.value;
      if (v === 'none') {
        this.dom.chkBshadow.checked = false;
        this._applyBoxShadow();
      } else if (v === 'custom') {
        this.dom.chkBshadow.checked = true;
        this._applyBoxShadow();
      } else {
        const parsed = parseCssShadow(v);
        if (parsed) {
          this.dom.chkBshadow.checked = true;
          this.dom.bshX.value = parsed.x;
          this.dom.bshY.value = parsed.y;
          this.dom.bshBlur.value = parsed.blur;
          this.dom.bshColor.value = parsed.color;
          this.dom.bshAlpha.value = Math.round(parsed.alpha * 100);
          this._applyBoxShadow();
          this.dom.shadow.value = v;
        }
      }
      mutate('style');
    });

    const onBShadow = () => {
      if (this._syncing || !this._guardUnlocked()) return;
      this._applyBoxShadow();
      mutate('style');
    };
    this.dom.chkBshadow.addEventListener('change', onBShadow);
    this.dom.bshX.addEventListener('input', onBShadow);
    this.dom.bshY.addEventListener('input', onBShadow);
    this.dom.bshBlur.addEventListener('input', onBShadow);
    this.dom.bshColor.addEventListener('input', onBShadow);
    this.dom.bshAlpha.addEventListener('input', onBShadow);

    const onPadding = () => {
      if (this._syncing || !this._guardUnlocked() || this._isSvgShape()) return;
      const pv = Math.max(0, parseFloat(this.dom.padV.value) || 0);
      const ph = Math.max(0, parseFloat(this.dom.padH.value) || 0);
      this.el.style.paddingBlock = `${pv}px`;
      this.el.style.paddingInline = `${ph}px`;
      mutate('style');
    };
    this.dom.padV.addEventListener('change', onPadding);
    this.dom.padH.addEventListener('change', onPadding);

    this.dom.blur.addEventListener('change', () => {
      if (this._syncing || !this._guardUnlocked() || this._isSvgShape()) return;
      const bv = Math.max(0, parseFloat(this.dom.blur.value) || 0);
      const val = bv > 0 ? `blur(${bv}px)` : '';
      this.el.style.backdropFilter = val;
      this.el.style.webkitBackdropFilter = val;
      mutate('style');
    });

    // Advanced Fallback: Raw Inline Style & DOM/SVG Attributes
    const applyRawStyle = () => {
      if (!this._guardUnlocked()) return;
      const css = this.dom.rawStyle.value.trim();
      if (css) this.el.setAttribute('style', css);
      else this.el.removeAttribute('style');
      this.canvas.refreshSelectionOverlay();
      this.sync(this.el);
      this.onMutate?.('style');
      this.showToast('已应用内联样式');
    };
    this.dom.btnApplyRawStyle.addEventListener('click', applyRawStyle);
    this.dom.rawStyle.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        applyRawStyle();
      }
    });

    this.dom.btnApplyAttr.addEventListener('click', () => {
      if (!this._guardUnlocked()) return;
      const k = this.dom.attrName.value.trim();
      const v = this.dom.attrVal.value;
      if (!k || k.toLowerCase().startsWith('on')) {
        this.showToast('请输入有效的属性名', true);
        return;
      }
      if (v === '') this.el.removeAttribute(k);
      else this.el.setAttribute(k, v);
      this.canvas.refreshSelectionOverlay();
      this.sync(this.el);
      this.onMutate?.('style');
      this.showToast(v === '' ? `已移除属性 ${k}` : `已设置 ${k}="${v}"`);
    });
  }
}
