// 1920x1080 Live Canvas Controller: same-origin iframe, cursor/selection-anchored zoom,
// wheel & Shift+wheel scrolling when zoomed in, multi-select + marquee box,
// visual-content bounding box (getVisualRect), PPT group-then-drill-in for multi-text SVGs,
// parametric yellow diamond handles overlay, right-click context menu, and inline text editing.

import { getSelectionOffsets, createRangeFromOffsets } from './richtext.js';

/**
 * Compute the true visual bounding rect of an element in 1920x1080 slide coordinates.
 * - For <svg> containers (e.g. hero-title-svg with overflow:visible whose <text> children were moved):
 *   returns the tight union of all visible rendered descendants so the blue box ALWAYS follows the text!
 * - For transparent HTML wrapper containers (e.g. .hero-title-box, .subtitle-wrap, .meta-row) with overflow:visible:
 *   returns the union of visible children's visual rects.
 * - For concrete elements (cards, pills, images, text, parametric SVGs): returns el.getBoundingClientRect().
 */
/** Parse CSS clip-path: inset(t% r% b% l% ...) into percentage object { top, right, bottom, left }. */
export function parseClipInset(el, win) {
  if (!el || !win) return { top: 0, right: 0, bottom: 0, left: 0 };
  const raw = (el.style.clipPath || win.getComputedStyle(el).clipPath || '').trim();
  const m = raw.match(/inset\(\s*([0-9.]+)(?:%|px)?(?:\s+([0-9.]+)(?:%|px)?)?(?:\s+([0-9.]+)(?:%|px)?)?(?:\s+([0-9.]+)(?:%|px)?)?/i);
  if (!m) return { top: 0, right: 0, bottom: 0, left: 0 };
  const num = (v, fb = 0) => {
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : fb;
  };
  const t = num(m[1], 0);
  const r = m[2] !== undefined ? num(m[2], t) : t;
  const b = m[3] !== undefined ? num(m[3], t) : t;
  const l = m[4] !== undefined ? num(m[4], r) : r;
  return { top: t, right: r, bottom: b, left: l };
}

/** Apply non-destructive CSS clip-path: inset(...) while preserving element border-radius. */
export function applyClipInset(el, win, { top = 0, right = 0, bottom = 0, left = 0 }) {
  if (!el) return;
  const clamp = (v) => Math.max(0, Math.min(95, Math.round((Number.isFinite(v) ? v : 0) * 10) / 10));
  const t = clamp(top), r = clamp(right), b = clamp(bottom), l = clamp(left);
  if (t <= 0.1 && r <= 0.1 && b <= 0.1 && l <= 0.1) {
    el.style.clipPath = '';
    return;
  }
  const rad = win ? parseFloat(win.getComputedStyle(el).borderTopLeftRadius) || 0 : 0;
  const roundStr = rad > 0.5 ? ` round ${Math.round(rad)}px` : '';
  el.style.clipPath = `inset(${t}% ${r}% ${b}% ${l}%${roundStr})`;
}

export function getVisualRect(el, win, depth = 0) {
  if (!el || !win) return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  const raw = el.getBoundingClientRect();
  if (depth > 3) return raw;

  const tag = el.tagName.toLowerCase();
  if (tag === 'img') {
    const ins = parseClipInset(el, win);
    if (ins.top > 0 || ins.right > 0 || ins.bottom > 0 || ins.left > 0) {
      const left = raw.left + (raw.width * ins.left) / 100;
      const top = raw.top + (raw.height * ins.top) / 100;
      const right = raw.right - (raw.width * ins.right) / 100;
      const bottom = raw.bottom - (raw.height * ins.bottom) / 100;
      return { left, top, right, bottom, width: Math.max(4, right - left), height: Math.max(4, bottom - top) };
    }
    return raw;
  }
  if (tag === 'svg') {
    if (el.hasAttribute('data-sf-shape') || (raw.width >= 1900 && raw.height >= 1060)) {
      return raw;
    }
    const nodes = el.querySelectorAll('text, path, rect, circle, ellipse, polygon, polyline, line, image');
    let minL = Infinity, minT = Infinity, maxR = -Infinity, maxB = -Infinity;
    for (const n of nodes) {
      if (n.closest('defs, clipPath, mask, marker, pattern')) continue;
      const ncs = win.getComputedStyle(n);
      if (ncs.display === 'none' || ncs.visibility === 'hidden') continue;
      const r = n.getBoundingClientRect();
      if (r.width <= 0.5 && r.height <= 0.5) continue;
      if (r.left < minL) minL = r.left;
      if (r.top < minT) minT = r.top;
      if (r.right > maxR) maxR = r.right;
      if (r.bottom > maxB) maxB = r.bottom;
    }
    if (minL < maxR && minT < maxB) {
      return { left: minL, top: minT, right: maxR, bottom: maxB, width: maxR - minL, height: maxB - minT };
    }
    return raw;
  }

  // Transparent HTML layout wrapper check
  if (tag !== 'img' && !(el instanceof win.SVGElement) && el.children.length > 0 && !(raw.width >= 1900 && raw.height >= 1060)) {
    const cs = win.getComputedStyle(el);
    const isTransparentBox =
      cs.overflow === 'visible' &&
      (cs.backgroundColor === 'rgba(0, 0, 0, 0)' || cs.backgroundColor === 'transparent') &&
      cs.backgroundImage === 'none' &&
      (parseFloat(cs.borderTopWidth) || 0) === 0 &&
      (parseFloat(cs.borderLeftWidth) || 0) === 0 &&
      (parseFloat(cs.borderRightWidth) || 0) === 0 &&
      (parseFloat(cs.borderBottomWidth) || 0) === 0 &&
      cs.boxShadow === 'none';

    const hasDirectText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim().length > 0);
    if (isTransparentBox && !hasDirectText) {
      let minL = Infinity, minT = Infinity, maxR = -Infinity, maxB = -Infinity;
      for (const child of Array.from(el.children)) {
        const ccs = win.getComputedStyle(child);
        if (ccs.display === 'none' || ccs.visibility === 'hidden') continue;
        const r = getVisualRect(child, win, depth + 1);
        if (r.width <= 0.5 && r.height <= 0.5) continue;
        if (r.left < minL) minL = r.left;
        if (r.top < minT) minT = r.top;
        if (r.right > maxR) maxR = r.right;
        if (r.bottom > maxB) maxB = r.bottom;
      }
      if (minL < maxR && minT < maxB) {
        return { left: minL, top: minT, right: maxR, bottom: maxB, width: maxR - minL, height: maxB - minT };
      }
    }
  }

  return raw;
}

export class CanvasController {
  constructor({ layers, onSelect, onMutate, onStartDrag, onContextMenu, onParamHandleDown, onTextSelectionChange, onTextMiniBarReposition, onBeforeStartTextEdit }) {
    this.layers = layers;
    this.onSelect = onSelect;
    this.onMutate = onMutate;
    this.onStartDrag = onStartDrag;
    this.onContextMenu = onContextMenu;
    this.onParamHandleDown = onParamHandleDown;
    this.onTextSelectionChange = onTextSelectionChange;
    this.onTextMiniBarReposition = onTextMiniBarReposition;
    this.onBeforeStartTextEdit = onBeforeStartTextEdit;

    this.stage = document.getElementById('stage');
    this.scaler = document.getElementById('canvas-scaler');
    this.iframe = document.getElementById('slide-iframe');
    this.overlay = document.getElementById('canvas-overlay');
    this.hoverBox = document.getElementById('hover-box');
    this.selectBox = document.getElementById('select-box');
    this.selTag = document.getElementById('sel-tag');
    this.cropOverlay = document.getElementById('crop-overlay');
    this.cropBox = document.getElementById('crop-box');
    this.cropMode = false;
    this.panShield = document.getElementById('pan-shield');

    // Create multi-select boxes container, marquee box, and parametric handles container inside overlay
    this.multiBoxesEl = document.createElement('div');
    this.multiBoxesEl.className = 'multi-boxes';
    this.overlay.appendChild(this.multiBoxesEl);

    this.paramHandlesEl = document.createElement('div');
    this.paramHandlesEl.className = 'param-handles';
    this.overlay.appendChild(this.paramHandlesEl);

    this.marqueeEl = document.createElement('div');
    this.marqueeEl.className = 'marquee-box hidden';
    this.overlay.appendChild(this.marqueeEl);

    // Visual selection highlight layer (stays visible while user clicks right Inspector!)
    this.textSelOverlayEl = document.createElement('div');
    this.textSelOverlayEl.className = 'text-sel-overlay';
    this.overlay.appendChild(this.textSelOverlayEl);

    // PowerPoint-style dashed-border drag edges on #select-box (only active in TEXT_EDITING mode!)
    for (const side of ['top', 'right', 'bottom', 'left']) {
      const edge = document.createElement('div');
      edge.className = `edit-drag-edge edge-${side}`;
      edge.title = '拖拽虚线边框移动文本框';
      edge.addEventListener('mousedown', (e) => {
        if (!this.editingTextEl || e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        const el = this.editingTextEl;
        const fr = this.iframe.getBoundingClientRect();
        const fakeIframeEvent = {
          clientX: (e.clientX - fr.left) / this.zoom,
          clientY: (e.clientY - fr.top) / this.zoom,
        };
        this.onStartDrag?.(el, fakeIframeEvent, { forceImmediate: true });
      });
      this.selectBox.appendChild(edge);
    }

    this.zoom = 0.5;
    this.panX = 0;
    this.panY = 0;
    this.fitMode = true;

    this.doc = null;
    this.win = null;
    this.slideRoot = null;
    this.selectedEls = [];
    this.editingTextEl = null;
    this.savedTextOffsets = null;
    this.savedTextPreview = '';
    this.focalMode = false;
    this._paramHandleProvider = null;

    this._spaceDown = false;
    this._panning = false;
    this._panStart = null;
    this._marquee = null;
    this._lastBgClick = null;

    this._bindStageEvents();
  }

  get selectedEl() {
    return this.selectedEls[0] || null;
  }

  hasTextSelection() {
    return !!(this.editingTextEl && this.savedTextOffsets && this.savedTextOffsets.end > this.savedTextOffsets.start);
  }

  _updateSavedTextSelection() {
    if (!this.editingTextEl || !this.win) {
      this.savedTextOffsets = null;
      this.savedTextPreview = '';
      this._renderTextSelOverlay();
      return;
    }
    const sel = this.win.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (!this.editingTextEl.contains(range.startContainer) || !this.editingTextEl.contains(range.endContainer)) {
      return;
    }
    const offsets = getSelectionOffsets(this.editingTextEl, range);
    if (!offsets) return;
    const preview = offsets.end > offsets.start ? range.toString().replace(/\s+/g, ' ').trim() : '';
    const unchanged =
      this.savedTextOffsets &&
      this.savedTextOffsets.start === offsets.start &&
      this.savedTextOffsets.end === offsets.end &&
      this.savedTextPreview === preview;
    this.savedTextOffsets = offsets;
    this.savedTextPreview = preview;
    this._renderTextSelOverlay();
    if (!unchanged) {
      this.onTextSelectionChange?.({
        el: this.editingTextEl,
        offsets: this.savedTextOffsets,
        preview: this.savedTextPreview,
        rects: offsets.end > offsets.start ? Array.from(range.getClientRects()) : [],
      });
    }
  }

  _repositionTextSelectionUI() {
    if (!this.hasTextSelection()) return;
    const r = createRangeFromOffsets(this.editingTextEl, this.savedTextOffsets);
    if (!r) return;
    const rects = Array.from(r.getClientRects());
    this._renderTextSelOverlay(rects);
    this.onTextMiniBarReposition?.({ rects });
  }

  _renderTextSelOverlay(precomputedRects = null) {
    this.textSelOverlayEl.innerHTML = '';
    if (!this.hasTextSelection()) return;
    const rects = precomputedRects || (() => {
      const r = createRangeFromOffsets(this.editingTextEl, this.savedTextOffsets);
      return r ? Array.from(r.getClientRects()) : [];
    })();
    for (const rect of rects) {
      if (rect.width < 1 || rect.height < 1) continue;
      const box = document.createElement('div');
      box.className = 'text-sel-rect';
      this._positionBox(box, rect);
      this.textSelOverlayEl.appendChild(box);
    }
  }

  setParamHandleProvider(fn) {
    this._paramHandleProvider = fn;
  }

  _clampPan() {
    const W = this.stage.clientWidth || 800;
    const H = Math.max(200, (this.stage.clientHeight || 600) - 26);
    const cw = 1920 * this.zoom;
    const ch = 1080 * this.zoom;
    const margin = 120;

    if (cw <= W - 40) {
      // Allow gentle range around center
      const minX = Math.min(20, W - cw - 20);
      const maxX = Math.max(20, W - cw - 20);
      this.panX = Math.min(maxX + 160, Math.max(minX - 160, this.panX));
    } else {
      this.panX = Math.min(margin, Math.max(W - cw - margin, this.panX));
    }

    if (ch <= H - 40) {
      const minY = Math.min(20, H - ch - 20);
      const maxY = Math.max(20, H - ch - 20);
      this.panY = Math.min(maxY + 160, Math.max(minY - 160, this.panY));
    } else {
      this.panY = Math.min(margin, Math.max(H - ch - margin, this.panY));
    }
  }

  _handleWheel(e, fromIframe = false) {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      let anchor;
      if (fromIframe) {
        anchor = {
          x: this.panX + e.clientX * this.zoom,
          y: this.panY + e.clientY * this.zoom,
        };
      } else {
        const sr = this.stage.getBoundingClientRect();
        anchor = {
          x: e.clientX - sr.left,
          y: e.clientY - sr.top,
        };
      }
      this.setZoom(this.zoom * factor, false, anchor);
      return;
    }

    // Normal wheel / Shift+wheel scrolling when canvas exceeds viewport (or zoomed in)
    const W = this.stage.clientWidth || 800;
    const H = Math.max(200, (this.stage.clientHeight || 600) - 26);
    const cw = 1920 * this.zoom;
    const ch = 1080 * this.zoom;
    if (cw > W - 20 || ch > H - 20 || !this.fitMode) {
      e.preventDefault();
      this.fitMode = false;
      const horiz = e.shiftKey && Math.abs(e.deltaX) < 1;
      const dx = horiz ? -e.deltaY : -e.deltaX;
      const dy = horiz ? 0 : -e.deltaY;
      this.panX = Math.round(this.panX + dx);
      this.panY = Math.round(this.panY + dy);
      this._clampPan();
      this._applyTransform();
    }
  }

  _bindStageEvents() {
    window.addEventListener('resize', () => {
      if (this.fitMode) this.fitToWindow();
    });

    // Click empty dark stage margin outside 1920x1080 slide -> deselect
    this.stage.addEventListener('mousedown', (e) => {
      if (e.target === this.stage && e.button === 0) {
        this.select(null);
      }
    });

    // Wheel zoom (Ctrl+Wheel) & scroll-pan (Wheel / Shift+Wheel)
    this.stage.addEventListener('wheel', (e) => this._handleWheel(e, false), { passive: false });

    // Space + drag pan
    this.panShield.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      this._panning = true;
      this.panShield.classList.add('grabbing');
      this._panStart = { x: e.clientX, y: e.clientY, panX: this.panX, panY: this.panY };
    });

    window.addEventListener('mousemove', (e) => {
      if (this._panning) {
        this.fitMode = false;
        this.panX = this._panStart.panX + (e.clientX - this._panStart.x);
        this.panY = this._panStart.panY + (e.clientY - this._panStart.y);
        this._clampPan();
        this._applyTransform();
      } else if (this._marquee) {
        this._updateMarquee(e);
      }
    });

    window.addEventListener('mouseup', () => {
      if (this._panning) {
        this._panning = false;
        this.panShield.classList.remove('grabbing');
      }
      if (this._marquee) {
        this._finishMarquee();
      }
    });

    window.addEventListener('blur', () => {
      this._panning = false;
      this.panShield.classList.remove('grabbing');
      this.setSpacePan(false);
      if (this._marquee) {
        this._marquee = null;
        this.marqueeEl.classList.add('hidden');
      }
    });
  }

  _startMarquee(slideX, slideY) {
    this._marquee = { x0: slideX, y0: slideY, x1: slideX, y1: slideY, active: false };
  }

  _updateMarquee(e) {
    const m = this._marquee;
    if (!m) return;
    const frameRect = this.iframe.getBoundingClientRect();
    m.x1 = (e.clientX - frameRect.left) / this.zoom;
    m.y1 = (e.clientY - frameRect.top) / this.zoom;
    if (!m.active && Math.hypot(m.x1 - m.x0, m.y1 - m.y0) < 6) return;
    m.active = true;
    const left = Math.min(m.x0, m.x1);
    const top = Math.min(m.y0, m.y1);
    const width = Math.abs(m.x1 - m.x0);
    const height = Math.abs(m.y1 - m.y0);
    this.marqueeEl.style.left = `${left}px`;
    this.marqueeEl.style.top = `${top}px`;
    this.marqueeEl.style.width = `${width}px`;
    this.marqueeEl.style.height = `${height}px`;
    this.marqueeEl.classList.remove('hidden');
  }

  _finishMarquee() {
    const m = this._marquee;
    this._marquee = null;
    this.marqueeEl.classList.add('hidden');
    if (!m || !m.active || !this.slideRoot) return;

    const left = Math.min(m.x0, m.x1);
    const top = Math.min(m.y0, m.y1);
    const right = Math.max(m.x0, m.x1);
    const bottom = Math.max(m.y0, m.y1);

    const hits = [];
    for (const child of Array.from(this.slideRoot.children)) {
      if (this.layers.isLocked(child)) continue;
      const cs = this.win.getComputedStyle(child);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.pointerEvents === 'none') continue;
      const r = child.getBoundingClientRect();
      // Skip full-bleed background elements in marquee selection
      if (r.width >= 1900 && r.height >= 1060) continue;
      if (r.right >= left && r.left <= right && r.bottom >= top && r.top <= bottom) {
        hits.push(child);
      }
    }
    if (hits.length) {
      this.selectMultiple(hits);
    }
  }

  setSpacePan(active) {
    if (this.editingTextEl) return;
    this._spaceDown = active;
    this.panShield.classList.toggle('hidden', !active);
  }

  fitToWindow() {
    this.fitMode = true;
    const padX = 48;
    const padY = 58;
    const availW = Math.max(200, this.stage.clientWidth - padX);
    const availH = Math.max(150, this.stage.clientHeight - padY);
    const z = Math.min(availW / 1920, availH / 1080, 1.5);
    this.zoom = Math.max(0.15, z);
    this.panX = Math.round((this.stage.clientWidth - 1920 * this.zoom) / 2);
    this.panY = Math.round((this.stage.clientHeight - 26 - 1080 * this.zoom) / 2);
    this._applyTransform();
  }

  /**
   * Zoom with smart anchor:
   * - If `anchor` ({x,y} in stage coords) is passed (Ctrl+Wheel), zooms around cursor.
   * - Otherwise, if an element is selected, keeps the selected element centered in viewport!
   * - Otherwise, zooms around viewport center.
   */
  setZoom(nextZoom, fit = false, anchor = null) {
    if (fit) {
      this.fitToWindow();
      return;
    }
    this.fitMode = false;
    const clamped = Math.min(3.0, Math.max(0.25, nextZoom));
    const W = this.stage.clientWidth || 800;
    const H = Math.max(200, (this.stage.clientHeight || 600) - 26);

    if (anchor) {
      const ratio = clamped / this.zoom;
      this.panX = Math.round(anchor.x - (anchor.x - this.panX) * ratio);
      this.panY = Math.round(anchor.y - (anchor.y - this.panY) * ratio);
    } else if (this.selectedEl && this.doc?.contains(this.selectedEl)) {
      const r = getVisualRect(this.selectedEl, this.win);
      const elCx = r.left + r.width / 2;
      const elCy = r.top + r.height / 2;
      this.panX = Math.round(W / 2 - elCx * clamped);
      this.panY = Math.round(H / 2 - elCy * clamped);
    } else {
      const cx = W / 2;
      const cy = H / 2;
      const ratio = clamped / this.zoom;
      this.panX = Math.round(cx - (cx - this.panX) * ratio);
      this.panY = Math.round(cy - (cy - this.panY) * ratio);
    }

    this.zoom = clamped;
    this._clampPan();
    this._applyTransform();
  }

  centerOnSelected() {
    if (!this.selectedEl || !this.doc?.contains(this.selectedEl)) return;
    const W = this.stage.clientWidth || 800;
    const H = Math.max(200, (this.stage.clientHeight || 600) - 26);
    const r = getVisualRect(this.selectedEl, this.win);
    this.fitMode = false;
    this.panX = Math.round(W / 2 - (r.left + r.width / 2) * this.zoom);
    this.panY = Math.round(H / 2 - (r.top + r.height / 2) * this.zoom);
    this._clampPan();
    this._applyTransform();
  }

  _applyTransform() {
    this.scaler.style.transform = `translate(${this.panX}px, ${this.panY}px) scale(${this.zoom})`;
    document.documentElement.style.setProperty('--zoom', String(this.zoom));
    const pct = Math.round(this.zoom * 100);
    const stZoom = document.getElementById('status-zoom');
    if (stZoom) stZoom.textContent = `${pct}%`;
    const sel = document.getElementById('zoom-select');
    if (sel) {
      if (this.fitMode) sel.value = 'fit';
      else {
        const match = Array.from(sel.options).find((o) => Math.abs(parseFloat(o.value) - this.zoom) < 0.03);
        if (match) sel.value = match.value;
      }
    }
    if (this.hasTextSelection()) this._repositionTextSelectionUI();
  }

  loadSlide(slideName, opts = null) {
    return new Promise((resolve, reject) => {
      this.stopTextEdit();
      this.select(null);
      this.doc = null;
      this.win = null;
      this.slideRoot = null;
      this.hoverBox.classList.add('hidden');

      const useSrcdoc = opts && typeof opts.srcdoc === 'string';
      this.iframe.onload = () => {
        try {
          this.doc = this.iframe.contentDocument;
          this.win = this.iframe.contentWindow;
          if (opts?.reverseMap) {
            this.doc.__sfReverseMap = opts.reverseMap;
          }
          this.slideRoot = this.doc.querySelector('.slide') || this.doc.body;
          if (this.doc.head && !this.doc.head.querySelector('link[data-sf-injected="fonts"]')) {
            const link = this.doc.createElement('link');
            link.rel = 'stylesheet';
            link.href = new URL('/api/fonts/css', window.location.origin).href;
            link.setAttribute('data-sf-injected', 'fonts');
            this.doc.head.appendChild(link);
          }
          this._attachIframeListeners();
          this.layers.setSlideRoot(this.slideRoot);
          this.fitToWindow();
          resolve();
        } catch (err) {
          reject(err);
        }
      };
      this.iframe.onerror = () => reject(new Error('幻灯片加载失败'));

      if (useSrcdoc) {
        // Strict sandbox: allow-same-origin ONLY (NO allow-scripts) for safe local HTML editing
        this.iframe.setAttribute('sandbox', 'allow-same-origin');
        this.iframe.removeAttribute('src');
        this.iframe.srcdoc = opts.srcdoc;
      } else {
        this.iframe.removeAttribute('sandbox');
        this.iframe.removeAttribute('srcdoc');
        this.iframe.src = `/deck/${encodeURIComponent(slideName)}?t=${Date.now()}`;
      }
    });
  }

  _attachIframeListeners() {
    if (!this.doc) return;

    // Defensive guards for arbitrary normal HTML web pages:
    // 1. Block <a> link navigation and <form> submit so the editor iframe never navigates away or loses drafts
    this.doc.addEventListener('click', (e) => {
      if (e.target?.closest?.('a[href], area[href], button[type="submit"], input[type="submit"]')) {
        e.preventDefault();
      }
    }, true);
    this.doc.addEventListener('submit', (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
    }, true);
    // 2. Keep external selection/crop overlay synced if a long webpage scrolls inside the iframe
    this.win.addEventListener('scroll', () => {
      this.hoverBox.classList.add('hidden');
      this.refreshSelectionOverlay();
    }, { passive: true });

    // Track text selection changes inside contenteditable so partial-text styling works across Inspector focus
    this.doc.addEventListener('selectionchange', () => {
      if (this.editingTextEl) this._updateSavedTextSelection();
    });

    // Forward key events from iframe to parent window so shortcuts work seamlessly
    this.doc.addEventListener('keydown', (e) => {
      if (this.editingTextEl) {
        if (e.key === 'Escape') {
          e.preventDefault();
          this.stopTextEdit();
        }
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        this.setSpacePan(true);
        return;
      }
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: e.key,
          code: e.code,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          shiftKey: e.shiftKey,
          altKey: e.altKey,
          bubbles: true,
        })
      );
      if (
        ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Delete', 'Backspace'].includes(e.key) ||
        ((e.ctrlKey || e.metaKey) && ['s', 'z', 'y', 'd', 'g'].includes(e.key.toLowerCase()))
      ) {
        e.preventDefault();
      }
    });

    this.doc.addEventListener('keyup', (e) => {
      if (e.code === 'Space') this.setSpacePan(false);
    });

    // Forward wheel events inside iframe for both Ctrl+Zoom AND normal/Shift scroll-pan!
    this.doc.addEventListener('wheel', (e) => this._handleWheel(e, true), { passive: false });

    // Hover outline + marquee tracking inside iframe
    this.doc.addEventListener('mousemove', (e) => {
      if (this._marquee) {
        const fr = this.iframe.getBoundingClientRect();
        this._updateMarquee({
          clientX: fr.left + e.clientX * this.zoom,
          clientY: fr.top + e.clientY * this.zoom,
        });
        return;
      }
      if (this.editingTextEl || this._spaceDown) {
        this.hoverBox.classList.add('hidden');
        return;
      }
      const target = this.hitTest(e.clientX, e.clientY, { deepSelect: e.ctrlKey || e.metaKey });
      if (target && !this.selectedEls.includes(target)) {
        this._positionBox(this.hoverBox, getVisualRect(target, this.win));
        this.hoverBox.classList.remove('hidden');
      } else {
        this.hoverBox.classList.add('hidden');
      }
    });

    this.doc.addEventListener('mouseup', () => {
      if (this._marquee) this._finishMarquee();
    });

    this.doc.addEventListener('mouseleave', () => {
      this.hoverBox.classList.add('hidden');
    });

    // Right-click context menu on canvas elements
    this.doc.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (this.editingTextEl) return;
      const target = this.hitTest(e.clientX, e.clientY);
      if (target && !this.selectedEls.includes(target)) {
        this.select(target);
      }
      if (this.selectedEls.length) {
        const fr = this.iframe.getBoundingClientRect();
        const sx = fr.left + e.clientX * this.zoom;
        const sy = fr.top + e.clientY * this.zoom;
        this.onContextMenu?.(this.selectedEls, sx, sy);
      }
    });

    // Select & start drag — with PowerPoint-grade text-edit isolation!
    this.doc.addEventListener('mousedown', (e) => {
      // Dismiss any open parent context menus or shape gallery popover when clicking inside iframe
      document.querySelectorAll('.ctx-menu').forEach((m) => m.classList.add('hidden'));
      document.getElementById('shapes-dropdown')?.classList.add('hidden');
      if (e.button !== 0 || this._spaceDown) return;

      // If currently editing text inside this element, let native caret/drag-selection work 100% (NEVER drag box!)
      if (this.editingTextEl && (this.editingTextEl === e.target || this.editingTextEl.contains(e.target))) {
        return;
      }
      this.stopTextEdit();

      // Alt+Drag always starts marquee box selection
      if (e.altKey) {
        e.preventDefault();
        this._startMarquee(e.clientX, e.clientY);
        return;
      }

      let target = null;
      if (this.focalMode && this.selectedEl && this.selectedEl.tagName.toLowerCase() === 'img') {
        const r = this.selectedEl.getBoundingClientRect();
        if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
          target = this.selectedEl;
        }
      }
      if (!target) {
        target = this.hitTest(e.clientX, e.clientY, { allowCycleBg: !e.shiftKey, deepSelect: e.ctrlKey || e.metaKey });
      }
      if (!target) {
        this.select(null);
        this._startMarquee(e.clientX, e.clientY);
        return;
      }

      e.preventDefault();

      if (e.shiftKey) {
        this.toggleSelect(target);
        return;
      }

      // If clicking an already-selected element in a multi-selection, drag all selected elements together
      if (!this.selectedEls.includes(target)) {
        this.select(target);
      }
      this.hoverBox.classList.add('hidden');

      if (!this.layers.isLocked(target)) {
        if (this.selectedEls.length > 1) {
          this.onStartDrag?.(this.selectedEls, e, { multi: true });
        } else {
          this.onStartDrag?.(target, e, { focalMode: this.focalMode && target.tagName.toLowerCase() === 'img' });
        }
      }
    });

    this.doc.addEventListener('dblclick', (e) => {
      if (this._spaceDown) return;
      const target = this.hitTest(e.clientX, e.clientY, { deepSelect: true });
      if (!target || this.layers.isLocked(target)) return;
      e.preventDefault();
      this.startTextEdit(target);
    });
  }

  hitTest(x, y, { allowCycleBg = false, deepSelect = false } = {}) {
    if (!this.doc || !this.slideRoot) return null;

    const list = this.doc.elementsFromPoint(x, y);
    for (const raw of list) {
      if (raw === this.slideRoot || raw === this.doc.body || raw === this.doc.documentElement) continue;
      if (!this.slideRoot.contains(raw)) continue;

      let el = raw;
      const tag = el.tagName.toLowerCase();
      if (tag === 'tspan' && el.parentElement?.tagName.toLowerCase() === 'text') {
        el = el.parentElement;
      } else if (el instanceof this.win.SVGElement && tag !== 'text' && tag !== 'svg') {
        el = el.closest('svg') || el;
      }

      // PPT/Figma group-then-drill-in: for multi-<text> SVG title groups (like hero-title-svg),
      // first click selects the whole <svg> so dragging moves all characters together;
      // clicking again (or Ctrl+click / dblclick) drills into the individual <text>!
      if (el.tagName.toLowerCase() === 'text' && !deepSelect) {
        const parentSvg = el.closest('svg');
        if (parentSvg && parentSvg.querySelectorAll('text').length > 1) {
          const alreadyInside = this.selectedEls.some((s) => s === parentSvg || parentSvg.contains(s));
          if (!alreadyInside && !this.layers.isLocked(parentSvg)) {
            el = parentSvg;
          }
        }
      }

      if (
        (tag === 'span' || tag === 'strong' || tag === 'em' || tag === 'b') &&
        el.parentElement &&
        el.parentElement !== this.slideRoot &&
        this.win.getComputedStyle(el).display === 'inline'
      ) {
        el = el.parentElement;
      }

      // Group-then-drill-in for `.dd-group` containers (PPT/Figma behavior)
      const groupAncestor = el.closest?.('.dd-group');
      if (groupAncestor && groupAncestor !== this.slideRoot && !this.layers.isLocked(groupAncestor)) {
        const alreadyInsideGroup =
          deepSelect ||
          this.selectedEls.includes(groupAncestor) ||
          this.selectedEls.some((s) => s !== groupAncestor && groupAncestor.contains(s));
        if (!alreadyInsideGroup) {
          el = groupAncestor;
        }
      }

      if (this.layers.isLocked(el)) continue;
      return el;
    }

    const bgCandidates = [];
    for (const child of Array.from(this.slideRoot.children)) {
      if (this.layers.isLocked(child)) continue;
      const cs = this.win.getComputedStyle(child);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const r = child.getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
        const isFull = r.width >= 1900 && r.height >= 1060;
        const tag = child.tagName.toLowerCase();
        const prio = !isFull ? 1 : tag === 'img' ? 2 : 3;
        bgCandidates.push({ el: child, prio });
      }
    }

    if (!bgCandidates.length) return null;
    bgCandidates.sort((a, b) => a.prio - b.prio);

    if (allowCycleBg && bgCandidates.length > 1 && this._lastBgClick) {
      const sameSpot = Math.hypot(x - this._lastBgClick.x, y - this._lastBgClick.y) <= 6;
      if (sameSpot && this.selectedEl) {
        const curIdx = bgCandidates.findIndex((c) => c.el === this.selectedEl);
        if (curIdx >= 0) {
          const next = bgCandidates[(curIdx + 1) % bgCandidates.length].el;
          this._lastBgClick = { x, y };
          return next;
        }
      }
    }
    if (allowCycleBg) this._lastBgClick = { x, y };
    return bgCandidates[0].el;
  }

  select(el, opts = {}) {
    if (opts.shiftKey && el) {
      this.toggleSelect(el);
      return;
    }
    if (this.editingTextEl && this.editingTextEl !== el) {
      this.stopTextEdit();
    } else if (!el) {
      try { this.win?.getSelection?.()?.removeAllRanges(); } catch {}
    }
    const prevPrimary = this.selectedEl;
    this.selectedEls = el ? [el] : [];
    if (prevPrimary !== el) {
      this.setFocalMode(false);
      this.setCropMode(false);
    }
    this.layers.setSelected(this.selectedEls);
    this.refreshSelectionOverlay();
    this.onSelect?.(this.selectedEl, { ...opts, selectedEls: this.selectedEls });
  }

  selectMultiple(els) {
    this.stopTextEdit();
    this.setFocalMode(false);
    this.setCropMode(false);
    this.selectedEls = Array.from(new Set(els.filter((e) => e && this.doc?.contains(e))));
    this.layers.setSelected(this.selectedEls);
    this.refreshSelectionOverlay();
    this.onSelect?.(this.selectedEl, { selectedEls: this.selectedEls });
  }

  toggleSelect(el) {
    if (!el) return;
    this.stopTextEdit();
    this.setFocalMode(false);
    this.setCropMode(false);
    const idx = this.selectedEls.indexOf(el);
    if (idx >= 0) {
      this.selectedEls.splice(idx, 1);
    } else {
      this.selectedEls.push(el);
    }
    this.layers.setSelected(this.selectedEls);
    this.refreshSelectionOverlay();
    this.onSelect?.(this.selectedEl, { selectedEls: this.selectedEls });
  }

  setFocalMode(enabled) {
    if (enabled) this.setCropMode(false);
    this.focalMode = enabled;
    this.selectBox.classList.toggle('focal-mode', enabled);
    const hint = document.getElementById('status-hint');
    if (hint) {
      hint.textContent = enabled
        ? '🎯 焦点拖拽模式：在图片上拖拽可调整裁切焦点 · 按 Esc 退出'
        : '双击文字原地编辑 · Shift+点击多选 · 滚轮/Shift+滚轮移动画布 · Ctrl+滚轮缩放';
    }
  }

  setCropMode(enabled) {
    if (enabled) {
      if (!this.selectedEl || this.selectedEl.tagName.toLowerCase() !== 'img' || this.layers.isLocked(this.selectedEl)) {
        enabled = false;
      } else {
        this.focalMode = false;
        this.selectBox.classList.remove('focal-mode');
      }
    }
    this.cropMode = Boolean(enabled);
    const btn = document.getElementById('btn-crop-img');
    if (btn) btn.classList.toggle('active', this.cropMode);
    const hint = document.getElementById('status-hint');
    if (hint) {
      hint.textContent = this.cropMode
        ? '✂️ 裁剪模式：拖动黑色裁剪手柄只裁切边缘、图片本体大小不变 · 按 Esc / Enter 完成'
        : '双击文字原地编辑 · Shift+点击多选 · 滚轮/Shift+滚轮移动画布 · Ctrl+滚轮缩放';
    }
    this.refreshSelectionOverlay();
  }

  _refreshCropOverlay(el) {
    if (!this.cropOverlay || !this.cropBox || !el || !this.win) return;
    const raw = el.getBoundingClientRect();
    const ins = parseClipInset(el, this.win);
    const cLeft = raw.left + (raw.width * ins.left) / 100;
    const cTop = raw.top + (raw.height * ins.top) / 100;
    const cW = Math.max(12, raw.width * (100 - ins.left - ins.right) / 100);
    const cH = Math.max(12, raw.height * (100 - ins.top - ins.bottom) / 100);
    const cRight = cLeft + cW;
    const cBottom = cTop + cH;

    this.cropBox.style.left = `${cLeft}px`;
    this.cropBox.style.top = `${cTop}px`;
    this.cropBox.style.width = `${cW}px`;
    this.cropBox.style.height = `${cH}px`;

    const setShade = (name, l, t, w, h) => {
      const s = this.cropOverlay.querySelector(`[data-shade="${name}"]`);
      if (!s) return;
      s.style.left = `${l}px`;
      s.style.top = `${t}px`;
      s.style.width = `${Math.max(0, w)}px`;
      s.style.height = `${Math.max(0, h)}px`;
    };
    setShade('top', raw.left, raw.top, raw.width, cTop - raw.top);
    setShade('bottom', raw.left, cBottom, raw.width, raw.bottom - cBottom);
    setShade('left', raw.left, cTop, cLeft - raw.left, cH);
    setShade('right', cRight, cTop, raw.right - cRight, cH);

    this.cropOverlay.classList.remove('hidden');
    this.selectBox.classList.add('hidden');
  }

  refreshSelectionOverlay() {
    this.multiBoxesEl.innerHTML = '';
    this.paramHandlesEl.innerHTML = '';
    this.cropOverlay?.classList.add('hidden');

    this.selectedEls = this.selectedEls.filter((e) => e && this.doc?.contains(e));
    if (!this.selectedEls.length) {
      this.selectBox.classList.add('hidden');
      return;
    }

    if (this.cropMode && this.selectedEls.length === 1 && this.selectedEls[0].tagName.toLowerCase() === 'img') {
      this._refreshCropOverlay(this.selectedEls[0]);
      return;
    }

    if (this.selectedEls.length === 1) {
      const el = this.selectedEls[0];
      const rect = getVisualRect(el, this.win);
      this._positionBox(this.selectBox, rect);
      this.selectBox.classList.remove('hidden', 'multi-mode');

      const tag = el.tagName.toLowerCase();
      const cls = (typeof el.className === 'string' ? el.className : (el.className?.baseVal || ''))
        .trim()
        .split(/\s+/)
        .filter(Boolean)[0];
      const name = cls ? `${tag}.${cls}` : tag;
      const locked = this.layers.isLocked(el);
      const isMultiTextSvg = tag === 'svg' && el.querySelectorAll('text').length > 1;
      this.selTag.textContent = `${locked ? '🔒 ' : ''}${name} (${Math.round(rect.width)}×${Math.round(rect.height)})${isMultiTextSvg ? ' · 再点选单字' : ''}`;

      // Render yellow PowerPoint diamond parametric handles if applicable
      if (!locked && this._paramHandleProvider) {
        const handles = this._paramHandleProvider(el, rect) || [];
        for (const h of handles) {
          const dot = document.createElement('div');
          dot.className = 'param-handle';
          dot.style.left = `${h.x}px`;
          dot.style.top = `${h.y}px`;
          dot.title = h.title || '拖拽调整形状参数';
          dot.addEventListener('mousedown', (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.onParamHandleDown?.(el, h, e);
          });
          this.paramHandlesEl.appendChild(dot);
        }
      }
      if (this.hasTextSelection()) this._repositionTextSelectionUI();
      return;
    }

    // Multi-select: draw thin individual boxes + union bounding box
    let minL = Infinity, minT = Infinity, maxR = -Infinity, maxB = -Infinity;
    for (const el of this.selectedEls) {
      const r = getVisualRect(el, this.win);
      minL = Math.min(minL, r.left);
      minT = Math.min(minT, r.top);
      maxR = Math.max(maxR, r.right);
      maxB = Math.max(maxB, r.bottom);
      const sub = document.createElement('div');
      sub.className = 'multi-sub-box';
      this._positionBox(sub, r);
      this.multiBoxesEl.appendChild(sub);
    }
    this._positionBox(this.selectBox, { left: minL, top: minT, width: maxR - minL, height: maxB - minT });
    this.selectBox.classList.remove('hidden');
    this.selectBox.classList.add('multi-mode');
    this.selTag.textContent = `已多选 ${this.selectedEls.length} 个元素（支持对齐 / 布尔运算）`;
  }

  _positionBox(boxEl, rect) {
    boxEl.style.left = `${rect.left}px`;
    boxEl.style.top = `${rect.top}px`;
    boxEl.style.width = `${Math.max(4, rect.width)}px`;
    boxEl.style.height = `${Math.max(4, rect.height)}px`;
  }

  startTextEdit(el) {
    const tag = el.tagName.toLowerCase();
    if (tag === 'img') return;

    if (tag === 'text') {
      this.select(el);
      const inp = document.getElementById('inp-svg-text');
      if (inp) {
        inp.focus();
        inp.select();
      }
      return;
    }

    if (tag === 'svg') return;
    if (this.win.getComputedStyle(el).pointerEvents === 'none' && !(el.textContent || '').trim()) return;
    const hasBlockChild = Array.from(el.children).some((c) => {
      const ct = c.tagName.toLowerCase();
      if (['div', 'section', 'article', 'ul', 'ol', 'table', 'img', 'svg', 'p', 'header', 'footer'].includes(ct)) {
        return true;
      }
      const d = this.win.getComputedStyle(c).display;
      return d === 'block' || d === 'flex' || d === 'grid';
    });
    if (hasBlockChild) return;

    // Roll back any tiny accidental drag that happened during the first click of a fast double-click!
    this.onBeforeStartTextEdit?.(el);

    this.select(el);
    this.editingTextEl = el;
    this.savedTextOffsets = null;
    this.savedTextPreview = '';
    el.setAttribute('contenteditable', 'true');
    el.setAttribute('spellcheck', 'false');
    el.focus();
    this.selectBox.classList.add('editing-text');

    const onInput = () => {
      this.refreshSelectionOverlay();
      this._updateSavedTextSelection();
      this.onMutate?.('text');
    };
    const onPaste = (e) => {
      e.preventDefault();
      const plain = (e.clipboardData || window.clipboardData)?.getData('text/plain') || '';
      this.doc.execCommand('insertText', false, plain);
    };
    const onPointerUp = () => {
      setTimeout(() => this._updateSavedTextSelection(), 0);
    };
    el._sfOnInput = onInput;
    el._sfOnPaste = onPaste;
    el._sfOnPointerUp = onPointerUp;
    el.addEventListener('input', onInput);
    el.addEventListener('paste', onPaste);
    el.addEventListener('mouseup', onPointerUp);
    el.addEventListener('keyup', onPointerUp);
    // NOTE: Do NOT exit text-edit on `blur` — clicking the right Inspector or mini-toolbar
    // must keep text-edit mode & selection alive so users can style selected words!
  }

  stopTextEdit() {
    if (!this.editingTextEl) return;
    const el = this.editingTextEl;
    if (el._sfOnInput) el.removeEventListener('input', el._sfOnInput);
    if (el._sfOnPaste) el.removeEventListener('paste', el._sfOnPaste);
    if (el._sfOnPointerUp) {
      el.removeEventListener('mouseup', el._sfOnPointerUp);
      el.removeEventListener('keyup', el._sfOnPointerUp);
    }
    delete el._sfOnInput;
    delete el._sfOnPaste;
    delete el._sfOnPointerUp;
    el.removeAttribute('contenteditable');
    el.removeAttribute('spellcheck');
    try { el.blur(); } catch {}
    try { this.win?.getSelection?.()?.removeAllRanges(); } catch {}
    this.editingTextEl = null;
    this.savedTextOffsets = null;
    this.savedTextPreview = '';
    this.textSelOverlayEl.innerHTML = '';
    this.selectBox.classList.remove('editing-text');
    this.onTextSelectionChange?.(null);
    this.refreshSelectionOverlay();
    this.layers.render();
  }
}
