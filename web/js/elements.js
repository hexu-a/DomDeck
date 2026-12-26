// PowerPoint-Style Element & Parametric Shapes Gallery Factory
// Uses Parametric Shapes Engine (yellow diamond handles + sliders) for adjustable PowerPoint shapes!

import { api } from './api.js';
import { PARAM_SHAPES, createParametricShapeSvg } from './shapes_parametric.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

export class ElementFactory {
  constructor({ canvas, onInserted, showToast }) {
    this.canvas = canvas;
    this.onInserted = onInserted;
    this.showToast = showToast;
    this._counter = 0;
  }

  _nextOffset() {
    const step = (this._counter++ % 6) * 24;
    return { x: 760 + step, y: 420 + step };
  }

  _uid(prefix) {
    return `${prefix}${Date.now().toString(36)}_${this._counter}`;
  }

  _createSvgBox(doc, x, y, w, h, viewBox, innerSvg) {
    const el = doc.createElementNS(SVG_NS, 'svg');
    el.setAttribute('viewBox', viewBox);
    el.setAttribute('preserveAspectRatio', 'none');
    el.setAttribute('fill', 'none');
    el.style.cssText = [
      'position: absolute',
      `left: ${x}px`,
      `top: ${y}px`,
      `width: ${w}px`,
      `height: ${h}px`,
      'overflow: visible',
      'z-index: 30',
    ].join('; ');
    el.innerHTML = innerSvg;
    return el;
  }

  insertText() {
    const doc = this.canvas.doc;
    const root = this.canvas.slideRoot;
    if (!doc || !root) return;

    const { x, y } = this._nextOffset();
    const el = doc.createElement('div');
    el.textContent = '双击编辑文本内容';
    el.style.cssText = [
      'position: absolute',
      `left: ${x}px`,
      `top: ${y}px`,
      'width: 420px',
      'min-height: 64px',
      'padding: 12px 18px',
      "font-family: 'OPPOSans', 'SourceHanSansCN', sans-serif",
      'font-size: 32px',
      'font-weight: 700',
      'line-height: 1.4',
      'color: #162436',
      'z-index: 30',
    ].join('; ');

    root.appendChild(el);
    this.onInserted?.(el, 'insert-text');
    this.canvas.startTextEdit(el);
  }

  async insertImageFromFile(file) {
    const doc = this.canvas.doc;
    const root = this.canvas.slideRoot;
    if (!doc || !root || !file) return;

    try {
      const dataUrl = await new Promise((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(r.result);
        r.onerror = rej;
        r.readAsDataURL(file);
      });
      const uploaded = await api.uploadAsset(file.name, dataUrl);
      const { x, y } = this._nextOffset();

      const img = doc.createElement('img');
      img.setAttribute('src', uploaded.previewUrl || uploaded.relPath);
      if (uploaded.previewUrl) img.setAttribute('data-sf-orig-src', uploaded.relPath);
      img.setAttribute('alt', file.name);
      img.style.cssText = [
        'position: absolute',
        `left: ${x - 60}px`,
        `top: ${y - 80}px`,
        'width: 520px',
        'height: 320px',
        'object-fit: cover',
        'object-position: 50% 50%',
        'border-radius: 12px',
        'box-shadow: 0 10px 26px rgba(15, 72, 150, 0.16)',
        'z-index: 30',
      ].join('; ');

      root.appendChild(img);
      this.showToast(`已插入图片并保存至 ${uploaded.relPath}`);
      this.onInserted?.(img, 'insert-image');
    } catch (err) {
      this.showToast(`插入图片失败: ${err.message}`, true);
    }
  }

  insertShape(kind) {
    const doc = this.canvas.doc;
    const root = this.canvas.slideRoot;
    if (!doc || !root) return;

    const { x, y } = this._nextOffset();
    let el = null;

    // Unified Parametric Shapes (圆角矩形/胶囊合一, 切角, 平行四边形, 梯形, 块状箭, 双向块箭, 燕尾箭, 五边形箭, 多角星, 正多边形, 圆环, 扇形, 十字, 对话气泡)
    if (kind === 'rect') {
      el = createParametricShapeSvg(doc, 'round-rect', x, y, { radius: 0 });
    } else if (kind === 'pill') {
      el = createParametricShapeSvg(doc, 'round-rect', x, y, { radius: 0.5 });
      if (el) {
        el.style.width = '300px';
        el.style.height = '76px';
        el.setAttribute('viewBox', '0 0 300 76');
        el.querySelector('path')?.setAttribute('d', PARAM_SHAPES['round-rect'].buildPath(300, 76, { radius: 0.5 }));
      }
    } else if (kind === 'triangle') {
      el = createParametricShapeSvg(doc, 'polygon', x + 60, y - 10, { sides: 3 });
    } else if (kind === 'diamond') {
      el = createParametricShapeSvg(doc, 'polygon', x + 60, y - 10, { sides: 4 });
    } else if (kind === 'pentagon') {
      el = createParametricShapeSvg(doc, 'polygon', x + 60, y - 10, { sides: 5 });
    } else if (kind === 'hexagon') {
      el = createParametricShapeSvg(doc, 'polygon', x + 50, y - 10, { sides: 6 });
    } else if (PARAM_SHAPES[kind]) {
      el = createParametricShapeSvg(doc, kind, x, y);
    }

    // Circle / Oval
    else if (kind === 'circle') {
      el = doc.createElement('div');
      el.style.cssText = `position: absolute; left: ${x + 80}px; top: ${y - 20}px; width: 180px; height: 180px; background: linear-gradient(145deg, #2482EE 0%, #0D4FA8 100%); border: 4px solid rgba(255,255,255,0.95); border-radius: 50%; box-shadow: 0 10px 24px rgba(15, 72, 150, 0.24); z-index: 30;`;
    } else if (kind === 'right-triangle') {
      el = this._createSvgBox(
        doc, x + 60, y - 10, 220, 190, '0 0 100 100',
        `<polygon points="4,4 96,96 4,96" fill="#2482EE" stroke="#FFFFFF" stroke-width="3" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>`
      );
    }

    // Lines & Arrows
    else if (kind === 'line') {
      el = this._createSvgBox(
        doc, x, y + 40, 320, 24, '0 0 320 24',
        `<line x1="4" y1="12" x2="316" y2="12" stroke="#1B6EC2" stroke-width="4" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`
      );
    } else if (kind === 'dashed-line') {
      el = this._createSvgBox(
        doc, x, y + 40, 320, 24, '0 0 320 24',
        `<line x1="4" y1="12" x2="316" y2="12" stroke="#1B6EC2" stroke-width="4" stroke-dasharray="14 8" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`
      );
    } else if (kind === 'arrow') {
      const uid = this._uid('sfArrEnd');
      el = this._createSvgBox(
        doc, x, y + 36, 300, 44, '0 0 300 44',
        `<defs><marker id="${uid}" markerWidth="10" markerHeight="10" refX="8" refY="5" orient="auto" markerUnits="strokeWidth"><path d="M0,1 L9,5 L0,9 Z" fill="#E8621A"/></marker></defs><line x1="6" y1="22" x2="278" y2="22" stroke="#E8621A" stroke-width="5" stroke-linecap="round" vector-effect="non-scaling-stroke" marker-end="url(#${uid})"/>`
      );
    } else if (kind === 'double-arrow') {
      const uidS = this._uid('sfArrStart');
      const uidE = this._uid('sfArrEnd');
      el = this._createSvgBox(
        doc, x, y + 36, 300, 44, '0 0 300 44',
        `<defs><marker id="${uidS}" markerWidth="10" markerHeight="10" refX="2" refY="5" orient="auto" markerUnits="strokeWidth"><path d="M9,1 L0,5 L9,9 Z" fill="#1B6EC2"/></marker><marker id="${uidE}" markerWidth="10" markerHeight="10" refX="8" refY="5" orient="auto" markerUnits="strokeWidth"><path d="M0,1 L9,5 L0,9 Z" fill="#1B6EC2"/></marker></defs><line x1="22" y1="22" x2="278" y2="22" stroke="#1B6EC2" stroke-width="5" stroke-linecap="round" vector-effect="non-scaling-stroke" marker-start="url(#${uidS})" marker-end="url(#${uidE})"/>`
      );
    } else if (kind === 'elbow-arrow') {
      const uid = this._uid('sfArrElbow');
      el = this._createSvgBox(
        doc, x, y, 260, 140, '0 0 260 140',
        `<defs><marker id="${uid}" markerWidth="10" markerHeight="10" refX="8" refY="5" orient="auto" markerUnits="strokeWidth"><path d="M0,1 L9,5 L0,9 Z" fill="#E8621A"/></marker></defs><polyline points="10,12 130,12 130,124 242,124" fill="none" stroke="#E8621A" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" marker-end="url(#${uid})"/>`
      );
    }

    // Cards & Badges
    else if (kind === 'badge') {
      el = doc.createElement('div');
      el.textContent = '01 重点突破';
      el.style.cssText = `position: absolute; left: ${x}px; top: ${y}px; padding: 8px 24px; background: linear-gradient(90deg, #E8621A 0%, #F59E0B 100%); border: 2px solid #FFFFFF; border-radius: 8px; font-family: 'OPPOSans', sans-serif; font-size: 24px; font-weight: 900; color: #FFFFFF; box-shadow: 0 6px 16px rgba(232, 98, 26, 0.28); z-index: 30;`;
    } else if (kind === 'glass-card') {
      el = doc.createElement('div');
      el.style.cssText = `position: absolute; left: ${x - 40}px; top: ${y - 40}px; width: 460px; height: 260px; background: rgba(255, 255, 255, 0.88); backdrop-filter: blur(10px); border: 2px solid rgba(36, 120, 214, 0.28); border-radius: 16px; box-shadow: 0 12px 30px rgba(15, 72, 150, 0.12); z-index: 30;`;
    } else if (kind === 'v-divider') {
      el = doc.createElement('div');
      el.style.cssText = `position: absolute; left: ${x + 140}px; top: ${y - 40}px; width: 3px; height: 240px; background: linear-gradient(180deg, rgba(27,110,194,0.08) 0%, #1B6EC2 50%, rgba(27,110,194,0.08) 100%); z-index: 30;`;
    } else {
      return;
    }

    root.appendChild(el);
    this.onInserted?.(el, `insert-${kind}`);
  }
}
