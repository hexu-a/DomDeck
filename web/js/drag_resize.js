// Safe Drag (single & multi-select), 8-Direction Resize (with live parametric SVG redraw!),
// Yellow Diamond Parametric Handle Drag, Red Snap Guides, Focal-Point Drag, and Keyboard Nudge.

import { PARAM_SHAPES, getShapeMeta, updateParametricShape } from './shapes_parametric.js';
import { getVisualRect, parseClipInset, applyClipInset } from './canvas.js';

const SNAP_THRESHOLD = 5;

export function parseTranslateProp(el, win = null) {
  let raw = (el.style.translate || '').trim();
  if (!raw && win) {
    raw = (win.getComputedStyle(el).translate || '').trim();
  }
  if (!raw || raw === 'none') return { x: 0, y: 0 };
  const parts = raw.split(/\s+/);
  const x = parseFloat(parts[0]);
  const y = parseFloat(parts[1]);
  return { x: Number.isFinite(x) ? x : 0, y: Number.isFinite(y) ? y : 0 };
}

export function getSvgScale(el) {
  const svg = el.closest('svg');
  const vb = svg?.viewBox?.baseVal;
  const svgRect = svg ? svg.getBoundingClientRect() : null;
  const scaleX = vb && vb.width && svgRect && svgRect.width ? vb.width / svgRect.width : 1;
  const scaleY = vb && vb.height && svgRect && svgRect.height ? vb.height / svgRect.height : 1;
  return { svg, vb, scaleX, scaleY };
}

export function resolveSvgCoord(el, attr, vbSize) {
  const raw = (el.getAttribute(attr) || '').trim();
  if (raw.endsWith('%') && vbSize) {
    return (parseFloat(raw) / 100) * vbSize;
  }
  const n = parseFloat(raw);
  return Number.isFinite(n) ? n : 0;
}

export function getElementMoveMode(el, win) {
  const tag = el.tagName.toLowerCase();
  if (tag === 'text' && el instanceof win.SVGElement) return 'svg-text';

  const cs = win.getComputedStyle(el);
  if (cs.position === 'fixed') {
    return 'translate-abs';
  }
  if (cs.position === 'absolute') {
    const hasRight = (el.style.right && el.style.right !== 'auto') || (cs.right && cs.right !== 'auto');
    const hasBottom = (el.style.bottom && el.style.bottom !== 'auto') || (cs.bottom && cs.bottom !== 'auto');
    const rect = el.getBoundingClientRect();
    const isFullBleed = rect.width >= 1900 && rect.height >= 1060;
    if (!hasRight && !hasBottom && !isFullBleed && cs.left !== 'auto' && cs.top !== 'auto') {
      return 'absolute';
    }
    return 'translate-abs';
  }
  return 'flow-translate';
}

export class DragResizeController {
  constructor({ canvas, onMutate, onSelectionChanged }) {
    this.canvas = canvas;
    this.onMutate = onMutate;
    this.onSelectionChanged = onSelectionChanged;
    this.guidesEl = document.getElementById('snap-guides');

    this._action = null;
    this._lastSmallDrag = null;
    this._bindHandles();
    this._bindGlobalPointer();
  }

  /** If a tiny accidental drag (<24px) happened within 350ms before dblclick, roll it back cleanly! */
  rollbackRecentDragIfSmall(el) {
    const rec = this._lastSmallDrag;
    this._lastSmallDrag = null;
    if (!rec || rec.el !== el) return false;
    if (Date.now() - rec.time > 380 || rec.dist > 28) return false;
    rec.restore();
    this.canvas.refreshSelectionOverlay();
    this.onSelectionChanged?.();
    return true;
  }

  _bindHandles() {
    const handles = document.querySelectorAll('#select-box .handle');
    handles.forEach((h) => {
      h.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const el = this.canvas.selectedEl;
        if (!el || this.canvas.selectedEls.length > 1 || this.canvas.layers.isLocked(el)) return;
        this.startResize(el, h.dataset.dir, e);
      });
    });

    // Non-destructive PowerPoint crop handles (only alters clip-path inset, NEVER scales underlying image!)
    document.querySelectorAll('#crop-box .crop-handle').forEach((h) => {
      h.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const el = this.canvas.selectedEl;
        if (!el || !this.canvas.cropMode || this.canvas.layers.isLocked(el)) return;
        this.startCropDrag(el, h.dataset.cdir, e);
      });
    });
    document.getElementById('crop-box')?.addEventListener('mousedown', (e) => {
      if (e.target.closest('.crop-handle')) return;
      e.preventDefault();
      e.stopPropagation();
      const el = this.canvas.selectedEl;
      if (!el || !this.canvas.cropMode || this.canvas.layers.isLocked(el)) return;
      this.startCropDrag(el, 'pan', e);
    });
  }

  startCropDrag(el, dir, e) {
    const win = this.canvas.win;
    const raw = el.getBoundingClientRect();
    const orig = parseClipInset(el, win);
    this._action = {
      type: 'crop',
      el,
      dir,
      startClientX: e.clientX,
      startClientY: e.clientY,
      rawW: Math.max(20, raw.width),
      rawH: Math.max(20, raw.height),
      orig,
      moved: false,
    };
  }

  _onCropMove(e) {
    const act = this._action;
    const dx = (e.clientX - act.startClientX) / this.canvas.zoom;
    const dy = (e.clientY - act.startClientY) / this.canvas.zoom;
    const dxPct = (dx / act.rawW) * 100;
    const dyPct = (dy / act.rawH) * 100;
    const minPctW = Math.min(40, (24 / act.rawW) * 100);
    const minPctH = Math.min(40, (24 / act.rawH) * 100);
    let { top, right, bottom, left } = act.orig;

    if (act.dir === 'pan') {
      const spanW = 100 - left - right;
      const spanH = 100 - top - bottom;
      left = Math.max(0, Math.min(100 - spanW, left + dxPct));
      right = Math.max(0, 100 - spanW - left);
      top = Math.max(0, Math.min(100 - spanH, top + dyPct));
      bottom = Math.max(0, 100 - spanH - top);
    } else {
      if (act.dir.includes('w')) left = Math.max(0, Math.min(100 - right - minPctW, left + dxPct));
      if (act.dir.includes('e')) right = Math.max(0, Math.min(100 - left - minPctW, right - dxPct));
      if (act.dir.includes('n')) top = Math.max(0, Math.min(100 - bottom - minPctH, top + dyPct));
      if (act.dir.includes('s')) bottom = Math.max(0, Math.min(100 - top - minPctH, bottom - dyPct));
    }

    act.moved = true;
    applyClipInset(act.el, this.canvas.win, { top, right, bottom, left });
    this.canvas.refreshSelectionOverlay();
  }

  _bindGlobalPointer() {
    const finish = () => {
      if (!this._action) return;
      const act = this._action;
      this._action = null;
      this._clearGuides();
      if (act.moved) {
        if (act.type === 'drag' && act.restoreOrig) {
          this._lastSmallDrag = {
            el: act.el,
            time: Date.now(),
            dist: act.lastDist || 0,
            restore: act.restoreOrig,
          };
        }
        this.onMutate?.('geometry');
        this.onSelectionChanged?.();
      }
    };

    const onMove = (e) => {
      if (!this._action) return;
      if (typeof e.buttons === 'number' && e.buttons === 0) {
        finish();
        return;
      }
      if (this._action.type === 'drag') this._onDragMove(e);
      else if (this._action.type === 'multi-drag') this._onMultiDragMove(e);
      else if (this._action.type === 'resize') this._onResizeMove(e);
      else if (this._action.type === 'focal') this._onFocalMove(e);
      else if (this._action.type === 'param') this._onParamMove(e);
      else if (this._action.type === 'crop') this._onCropMove(e);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', finish);
    window.addEventListener('blur', finish);

    this.attachIframePointer = (iframeWin) => {
      iframeWin.addEventListener('mousemove', (e) => {
        if (!this._action) return;
        const frameRect = this.canvas.iframe.getBoundingClientRect();
        onMove({
          clientX: frameRect.left + e.clientX * this.canvas.zoom,
          clientY: frameRect.top + e.clientY * this.canvas.zoom,
          shiftKey: e.shiftKey,
          buttons: e.buttons,
        });
      });
      iframeWin.addEventListener('mouseup', finish);
      iframeWin.addEventListener('blur', finish);
    };
  }

  _collectSnapTargets(el) {
    const vLines = [0, 64, 960, 1856, 1920];
    const hLines = [0, 56, 122, 540, 1020, 1080];
    const parent = el.parentElement;
    if (parent) {
      for (const sib of Array.from(parent.children)) {
        if (sib === el) continue;
        const r = getVisualRect(sib, this.canvas.win);
        if (r.width < 2 || r.height < 2) continue;
        vLines.push(r.left, r.left + r.width / 2, r.right);
        hLines.push(r.top, r.top + r.height / 2, r.bottom);
      }
    }
    return { vLines, hLines };
  }

  _computeSnap(rect, dx, dy, targets) {
    const candLeft = rect.left + dx;
    const candCenterX = candLeft + rect.width / 2;
    const candRight = candLeft + rect.width;
    const candTop = rect.top + dy;
    const candCenterY = candTop + rect.height / 2;
    const candBottom = candTop + rect.height;

    let snapDx = dx, snapDy = dy, bestVx = null, bestVDist = SNAP_THRESHOLD + 1;
    for (const vx of targets.vLines) {
      for (const c of [candLeft, candCenterX, candRight]) {
        const d = Math.abs(vx - c);
        if (d < bestVDist) {
          bestVDist = d;
          snapDx = dx + (vx - c);
          bestVx = vx;
        }
      }
    }

    let bestHy = null, bestHDist = SNAP_THRESHOLD + 1;
    for (const hy of targets.hLines) {
      for (const c of [candTop, candCenterY, candBottom]) {
        const d = Math.abs(hy - c);
        if (d < bestHDist) {
          bestHDist = d;
          snapDy = dy + (hy - c);
          bestHy = hy;
        }
      }
    }

    this._renderGuides(bestVx, bestHy);
    return { dx: snapDx, dy: snapDy };
  }

  _renderGuides(vx, hy) {
    this.guidesEl.innerHTML = '';
    if (vx !== null) {
      const line = document.createElement('div');
      line.className = 'snap-line-v';
      line.style.left = `${vx}px`;
      this.guidesEl.appendChild(line);
    }
    if (hy !== null) {
      const line = document.createElement('div');
      line.className = 'snap-line-h';
      line.style.top = `${hy}px`;
      this.guidesEl.appendChild(line);
    }
  }

  _clearGuides() {
    this.guidesEl.innerHTML = '';
  }

  _captureDragItem(el, win) {
    const mode = getElementMoveMode(el, win);
    const cs = win.getComputedStyle(el);
    const item = { el, mode };
    if (mode === 'absolute') {
      item.origLeft = parseFloat(cs.left) || 0;
      item.origTop = parseFloat(cs.top) || 0;
    } else if (mode === 'svg-text') {
      const { vb, scaleX, scaleY } = getSvgScale(el);
      item.svgScaleX = scaleX;
      item.svgScaleY = scaleY;
      item.origX = resolveSvgCoord(el, 'x', vb?.width || 0);
      item.origY = resolveSvgCoord(el, 'y', vb?.height || 0);
    } else {
      const tr = parseTranslateProp(el, win);
      item.origTx = tr.x;
      item.origTy = tr.y;
    }
    return item;
  }

  _applyDragItem(item, dx, dy) {
    if (item.mode === 'absolute') {
      item.el.style.left = `${Math.round(item.origLeft + dx)}px`;
      item.el.style.top = `${Math.round(item.origTop + dy)}px`;
    } else if (item.mode === 'svg-text') {
      const svg = item.el.closest('svg');
      if (svg && this.canvas.win.getComputedStyle(svg).overflow !== 'visible') {
        svg.style.overflow = 'visible';
      }
      item.el.setAttribute('x', String(Math.round(item.origX + dx * item.svgScaleX)));
      item.el.setAttribute('y', String(Math.round(item.origY + dy * item.svgScaleY)));
    } else {
      item.el.style.translate = `${Math.round(item.origTx + dx)}px ${Math.round(item.origTy + dy)}px`;
    }
  }

  startDrag(elOrEls, iframeMouseEvent, { focalMode = false, multi = false, forceImmediate = false } = {}) {
    const win = this.canvas.win;
    const frameRect = this.canvas.iframe.getBoundingClientRect();
    const startClientX = frameRect.left + iframeMouseEvent.clientX * this.canvas.zoom;
    const startClientY = frameRect.top + iframeMouseEvent.clientY * this.canvas.zoom;

    if (multi && Array.isArray(elOrEls)) {
      const items = elOrEls.filter((e) => !this.canvas.layers.isLocked(e)).map((e) => this._captureDragItem(e, win));
      if (!items.length) return;
      this._action = { type: 'multi-drag', items, startClientX, startClientY, moved: false };
      return;
    }

    const el = Array.isArray(elOrEls) ? elOrEls[0] : elOrEls;
    if (focalMode) {
      const cs = win.getComputedStyle(el);
      const posParts = (cs.objectPosition || '50% 50%').split(/\s+/);
      const ox = parseFloat(posParts[0]);
      const oy = parseFloat(posParts[1]);
      this._action = {
        type: 'focal',
        el,
        startClientX,
        startClientY,
        startOx: Number.isFinite(ox) ? ox : 50,
        startOy: Number.isFinite(oy) ? oy : 50,
        moved: false,
      };
      return;
    }

    const item = this._captureDragItem(el, win);
    const tag = el.tagName.toLowerCase();
    const isTextLike = tag !== 'img' && tag !== 'svg' && (el.textContent || '').trim().length > 0;
    const origInlineStyle = el.getAttribute('style');
    const origAttrX = el.getAttribute('x');
    const origAttrY = el.getAttribute('y');

    this._action = {
      type: 'drag',
      ...item,
      startClientX,
      startClientY,
      // Use SCREEN pixels for threshold (10px for text elements to prevent click/dblclick jitter, 6px for shapes/images)
      screenThreshold: forceImmediate ? 2 : isTextLike ? 10 : 6,
      startRect: getVisualRect(el, win),
      targets: this._collectSnapTargets(el),
      moved: false,
      lastDist: 0,
      restoreOrig: () => {
        if (item.mode === 'svg-text') {
          if (origAttrX !== null) el.setAttribute('x', origAttrX);
          if (origAttrY !== null) el.setAttribute('y', origAttrY);
        } else if (origInlineStyle !== null) {
          el.setAttribute('style', origInlineStyle);
        } else {
          el.removeAttribute('style');
        }
      },
    };
  }

  startParamDrag(el, handle, mouseEvent) {
    const meta = getShapeMeta(el);
    if (!meta) return;
    this._action = {
      type: 'param',
      el,
      kind: meta.kind,
      handleId: handle.id,
      rect: el.getBoundingClientRect(),
      params: { ...meta.params },
      moved: false,
    };
  }

  _onParamMove(e) {
    const a = this._action;
    const frameRect = this.canvas.iframe.getBoundingClientRect();
    const slideX = (e.clientX - frameRect.left) / this.canvas.zoom;
    const slideY = (e.clientY - frameRect.top) / this.canvas.zoom;
    const lx = slideX - a.rect.left;
    const ly = slideY - a.rect.top;
    const spec = PARAM_SHAPES[a.kind];
    if (!spec) return;
    a.moved = true;
    a.params = spec.onDrag(a.handleId, lx, ly, a.rect, a.params);
    updateParametricShape(a.el, a.params);
    this.canvas.refreshSelectionOverlay();
    this.onSelectionChanged?.();
  }

  _onDragMove(e) {
    const a = this._action;
    const screenDist = Math.hypot(e.clientX - a.startClientX, e.clientY - a.startClientY);
    if (!a.moved && screenDist < (a.screenThreshold || 6)) return;
    a.moved = true;

    const rawDx = (e.clientX - a.startClientX) / this.canvas.zoom;
    const rawDy = (e.clientY - a.startClientY) / this.canvas.zoom;
    a.lastDist = Math.hypot(rawDx, rawDy);

    const snapped = e.shiftKey
      ? { dx: Math.round(rawDx), dy: Math.round(rawDy) }
      : this._computeSnap(a.startRect, rawDx, rawDy, a.targets);

    this._applyDragItem(a, Math.round(snapped.dx), Math.round(snapped.dy));
    this.canvas.refreshSelectionOverlay();
    this.onSelectionChanged?.();
  }

  _onMultiDragMove(e) {
    const a = this._action;
    const dx = Math.round((e.clientX - a.startClientX) / this.canvas.zoom);
    const dy = Math.round((e.clientY - a.startClientY) / this.canvas.zoom);
    if (!a.moved && Math.hypot(dx, dy) < 4) return;
    a.moved = true;
    for (const item of a.items) {
      this._applyDragItem(item, dx, dy);
    }
    this.canvas.refreshSelectionOverlay();
    this.onSelectionChanged?.();
  }

  _onFocalMove(e) {
    const a = this._action;
    const dx = (e.clientX - a.startClientX) / this.canvas.zoom;
    const dy = (e.clientY - a.startClientY) / this.canvas.zoom;
    if (!a.moved && Math.hypot(dx, dy) < 2) return;
    a.moved = true;
    const nx = Math.min(100, Math.max(0, Math.round(a.startOx - dx * 0.15)));
    const ny = Math.min(100, Math.max(0, Math.round(a.startOy - dy * 0.15)));
    a.el.style.objectPosition = `${nx}% ${ny}%`;
    this.onSelectionChanged?.();
  }

  startResize(el, dir, mouseEvent) {
    const win = this.canvas.win;
    const mode = getElementMoveMode(el, win);
    const cs = win.getComputedStyle(el);
    const rect = el.getBoundingClientRect();

    const state = {
      type: 'resize',
      el,
      dir,
      mode,
      startClientX: mouseEvent.clientX,
      startClientY: mouseEvent.clientY,
      startW: rect.width,
      startH: rect.height,
      isContentBox: cs.boxSizing === 'content-box',
      padBorderW:
        (parseFloat(cs.paddingLeft) || 0) +
        (parseFloat(cs.paddingRight) || 0) +
        (parseFloat(cs.borderLeftWidth) || 0) +
        (parseFloat(cs.borderRightWidth) || 0),
      padBorderH:
        (parseFloat(cs.paddingTop) || 0) +
        (parseFloat(cs.paddingBottom) || 0) +
        (parseFloat(cs.borderTopWidth) || 0) +
        (parseFloat(cs.borderBottomWidth) || 0),
      moved: false,
    };

    if (mode === 'svg-text') {
      const attrFs = parseFloat(el.getAttribute('font-size'));
      const parentFs = parseFloat(el.parentElement?.getAttribute?.('font-size'));
      state.origFontSize = Number.isFinite(attrFs)
        ? attrFs
        : Number.isFinite(parentFs)
          ? parentFs
          : parseFloat(cs.fontSize) || 48;
    } else if (mode === 'absolute') {
      state.origLeft = parseFloat(cs.left) || 0;
      state.origTop = parseFloat(cs.top) || 0;
    } else {
      const tr = parseTranslateProp(el, win);
      state.origTx = tr.x;
      state.origTy = tr.y;
    }

    this._action = state;
  }

  _onResizeMove(e) {
    const a = this._action;
    const dx = (e.clientX - a.startClientX) / this.canvas.zoom;
    const dy = (e.clientY - a.startClientY) / this.canvas.zoom;
    if (!a.moved && Math.hypot(dx, dy) < 2) return;
    a.moved = true;

    if (a.mode === 'svg-text') {
      let ratio = 1;
      if (a.dir === 'e' || a.dir === 'w') {
        ratio = (a.startW + (a.dir === 'w' ? -dx : dx)) / Math.max(10, a.startW);
      } else {
        ratio = (a.startH + (a.dir.includes('n') ? -dy : dy)) / Math.max(10, a.startH);
      }
      const nextFs = Math.max(10, Math.round(a.origFontSize * Math.max(0.2, ratio)));
      a.el.setAttribute('font-size', String(nextFs));
      this.canvas.refreshSelectionOverlay();
      this.onSelectionChanged?.();
      return;
    }

    let newW = a.startW;
    let newH = a.startH;
    let shiftX = 0;
    let shiftY = 0;

    if (a.dir.includes('e')) newW = Math.max(12, a.startW + dx);
    if (a.dir.includes('w')) {
      newW = Math.max(12, a.startW - dx);
      shiftX = a.startW - newW;
    }
    if (a.dir.includes('s')) newH = Math.max(12, a.startH + dy);
    if (a.dir.includes('n')) {
      newH = Math.max(12, a.startH - dy);
      shiftY = a.startH - newH;
    }

    if (a.dir.includes('e') || a.dir.includes('w')) {
      const cssW = a.isContentBox ? Math.max(4, newW - a.padBorderW) : newW;
      a.el.style.width = `${Math.round(cssW)}px`;
      if (a.mode === 'flow-translate') a.el.style.flexShrink = '0';
    }
    if (a.dir.includes('n') || a.dir.includes('s')) {
      const cssH = a.isContentBox ? Math.max(4, newH - a.padBorderH) : newH;
      a.el.style.height = `${Math.round(cssH)}px`;
    }

    if (shiftX !== 0 || shiftY !== 0) {
      if (a.mode === 'absolute') {
        a.el.style.left = `${Math.round(a.origLeft + shiftX)}px`;
        a.el.style.top = `${Math.round(a.origTop + shiftY)}px`;
      } else {
        a.el.style.translate = `${Math.round(a.origTx + shiftX)}px ${Math.round(a.origTy + shiftY)}px`;
      }
    }

    // Live-redraw parametric SVG shapes with pixel-accurate viewBox so corners/arrows never distort!
    if (getShapeMeta(a.el)) {
      updateParametricShape(a.el, null, newW, newH);
    }

    this.canvas.refreshSelectionOverlay();
    this.onSelectionChanged?.();
  }

  nudge(elOrEls, dx, dy) {
    const els = Array.isArray(elOrEls) ? elOrEls : [elOrEls];
    const win = this.canvas.win;
    let moved = false;
    for (const el of els) {
      if (!el || this.canvas.layers.isLocked(el)) continue;
      const item = this._captureDragItem(el, win);
      this._applyDragItem(item, dx, dy);
      moved = true;
    }
    if (!moved) return;
    this.canvas.refreshSelectionOverlay();
    this.onMutate?.('nudge');
    this.onSelectionChanged?.();
  }
}
