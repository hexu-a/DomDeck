// Layer manager: WeakSet-based lock state (zero DOM pollution), safe Flex/Grid-friendly
// visual stacking order (z-index normalization + SVG DOM reorder + break-out-to-top),
// and drag-and-drop front-to-back layer tree.

const BG_ONLY_CLASS_RE =
  /\b(bg|hero-bg|campus-bg|veil|glow|atmosphere|wave|frame-bar|anchor-bar|backdrop)\b/i;

const SKIP_TAGS = new Set([
  'defs', 'style', 'script', 'lineargradient', 'radialgradient',
  'filter', 'path', 'line', 'circle', 'rect', 'polygon', 'polyline', 'ellipse', 'marker', 'clippath',
]);

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export class LayerManager {
  constructor({ onSelect, onMutate }) {
    this.locked = new WeakSet();
    this.onSelect = onSelect;
    this.onMutate = onMutate;
    this.treeEl = document.getElementById('layers-tree');
    this.slideRoot = null;
    this.selectedEls = [];
    this.bgLockedActive = false;
    this._dragEl = null;
  }

  setSlideRoot(root, { preserveBgLock = false } = {}) {
    const wasBgLocked = preserveBgLock && this.bgLockedActive;
    this.slideRoot = root;
    this.locked = new WeakSet();
    this.bgLockedActive = false;
    const btn = document.getElementById('btn-lock-bg');
    if (btn) {
      btn.classList.remove('active');
      btn.innerHTML = '<span class="ico">🔓</span><span>锁底图</span>';
    }
    if (wasBgLocked) {
      this.lockBackgroundAndHeader(true);
    } else {
      this.render();
    }
  }

  setSelected(els) {
    if (!els) this.selectedEls = [];
    else if (Array.isArray(els)) this.selectedEls = els;
    else this.selectedEls = [els];
    this.render();
  }

  isLocked(el) {
    if (!el || el === this.slideRoot) return true;
    let cur = el;
    while (cur && cur !== this.slideRoot) {
      if (this.locked.has(cur)) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  isDirectlyLocked(el) {
    return this.locked.has(el);
  }

  toggleLock(el) {
    if (!el || el === this.slideRoot) return;
    if (this.locked.has(el)) this.locked.delete(el);
    else this.locked.add(el);
    this.render();
  }

  isBackgroundOrHeader(el) {
    if (!el || el === this.slideRoot || el.nodeType !== 1) return false;
    const cls = typeof el.className === 'string' ? el.className : (el.className?.baseVal || '');
    if (/\b(top-header|comp-header)\b/i.test(cls)) return false;
    if (BG_ONLY_CLASS_RE.test(cls)) return true;

    const win = el.ownerDocument?.defaultView;
    if (!win) return false;
    const cs = win.getComputedStyle(el);
    if (cs.pointerEvents === 'none') return true;

    const rect = el.getBoundingClientRect();
    const tag = el.tagName.toLowerCase();
    if (rect.width >= 1900 && rect.height >= 1060 && (tag === 'img' || tag === 'svg' || tag === 'video' || el.children.length === 0)) {
      return true;
    }
    return false;
  }

  lockBackgroundAndHeader(forceLock = null) {
    if (!this.slideRoot) return false;
    const targets = [];
    for (const child of Array.from(this.slideRoot.children)) {
      if (this.isBackgroundOrHeader(child)) targets.push(child);
    }
    const shouldLock = forceLock !== null ? forceLock : !this.bgLockedActive;
    for (const el of targets) {
      if (shouldLock) this.locked.add(el);
      else this.locked.delete(el);
    }
    this.bgLockedActive = shouldLock;
    const btn = document.getElementById('btn-lock-bg');
    if (btn) {
      btn.classList.toggle('active', shouldLock);
      btn.innerHTML = shouldLock
        ? '<span class="ico">🔒</span><span>已锁底图</span>'
        : '<span class="ico">🔓</span><span>锁底图</span>';
    }
    this.render();
    return shouldLock;
  }

  unlockAll() {
    this.locked = new WeakSet();
    this.bgLockedActive = false;
    const btn = document.getElementById('btn-lock-bg');
    if (btn) {
      btn.classList.remove('active');
      btn.innerHTML = '<span class="ico">🔓</span><span>锁底图</span>';
    }
    this.render();
  }

  toggleVisibility(el) {
    if (!el || el === this.slideRoot) return;
    const hidden = el.style.visibility === 'hidden' || el.style.display === 'none';
    if (hidden) {
      el.style.visibility = '';
      if (el.style.display === 'none') el.style.display = '';
    } else {
      el.style.visibility = 'hidden';
    }
    this.onMutate?.('visibility');
    this.render();
  }

  /** Effective stacking z-index for an element (auto -> 0). */
  getEffectiveZ(el) {
    const win = el.ownerDocument?.defaultView;
    if (!win) return 0;
    const z = win.getComputedStyle(el).zIndex;
    const n = parseInt(z, 10);
    return Number.isFinite(n) ? n : 0;
  }

  /** Return renderable sibling elements sorted back-to-front (lowest visual layer first). */
  getVisualSiblings(parent) {
    if (!parent) return [];
    const list = Array.from(parent.children)
      .filter((c) => !SKIP_TAGS.has(c.tagName.toLowerCase()))
      .map((el, domIdx) => ({ el, domIdx, z: this.getEffectiveZ(el) }));
    list.sort((a, b) => (a.z !== b.z ? a.z - b.z : a.domIdx - b.domIdx));
    return list.map((x) => x.el);
  }

  /**
   * Safely reorder an element's visual layer among its siblings:
   * - Inside <svg>: directly reorders SVG DOM nodes (since SVG ignores CSS z-index).
   * - Inside HTML: normalizes sibling z-index values WITHOUT changing DOM order,
   *   so Flex/Grid layouts NEVER break! Adds position:relative ONLY if static & non-flex/grid.
   */
  reorderElement(el, action, targetEl = null, placeAbove = true) {
    if (!el || !el.parentElement || el === this.slideRoot || this.isLocked(el)) return false;
    const parent = el.parentElement;
    const win = el.ownerDocument?.defaultView;
    const isInsideSvg = parent instanceof win.SVGElement;

    if (isInsideSvg) {
      const svgSkip = new Set(['defs', 'style', 'script', 'title', 'desc', 'metadata', 'lineargradient', 'radialgradient', 'filter', 'marker', 'clippath']);
      const sibs = Array.from(parent.children).filter((c) => !svgSkip.has(c.tagName.toLowerCase()));
      const idx = sibs.indexOf(el);
      if (idx < 0) return false;
      if (action === 'top') parent.appendChild(el);
      else if (action === 'bottom') {
        const firstRender = sibs[0];
        if (firstRender && firstRender !== el) parent.insertBefore(el, firstRender);
      } else if (action === 'up' && idx < sibs.length - 1) {
        parent.insertBefore(el, sibs[idx + 1].nextSibling);
      } else if (action === 'down' && idx > 0) {
        parent.insertBefore(el, sibs[idx - 1]);
      } else if (action === 'move-to' && targetEl && targetEl.parentElement === parent && targetEl !== el) {
        if (placeAbove) parent.insertBefore(el, targetEl.nextSibling);
        else parent.insertBefore(el, targetEl);
      }
      this.onMutate?.('z-index');
      this.render();
      return true;
    }

    // HTML / top-level SVG sibling z-index normalization (back-to-front array)
    // Protect locked background layers inside slideRoot so foreground content never sinks behind them
    const allSibs = this.getVisualSiblings(parent);
    const isLockedBg = (s) => parent === this.slideRoot && this.isLocked(s) && this.isBackgroundOrHeader(s);
    const lockedBgs = allSibs.filter(isLockedBg);
    const ordered = allSibs.filter((s) => !isLockedBg(s));
    const curIdx = ordered.indexOf(el);
    if (curIdx < 0) return false;

    ordered.splice(curIdx, 1);
    if (action === 'top') {
      ordered.push(el);
    } else if (action === 'bottom') {
      ordered.unshift(el);
    } else if (action === 'up') {
      ordered.splice(Math.min(ordered.length, curIdx + 1), 0, el);
    } else if (action === 'down') {
      ordered.splice(Math.max(0, curIdx - 1), 0, el);
    } else if (action === 'move-to' && targetEl && targetEl.parentElement === parent && targetEl !== el) {
      const tIdx = ordered.indexOf(targetEl);
      if (tIdx < 0) return false;
      ordered.splice(placeAbove ? tIdx + 1 : tIdx, 0, el);
    } else {
      return false;
    }

    const parentDisplay = win.getComputedStyle(parent).display || '';
    const isFlexOrGridParent = parentDisplay.includes('flex') || parentDisplay.includes('grid');
    const baseZ = lockedBgs.reduce((m, s) => Math.max(m, this.getEffectiveZ(s)), 0) + 5;

    ordered.forEach((sib, idx) => {
      const cs = win.getComputedStyle(sib);
      if (cs.position === 'static' && !isFlexOrGridParent) {
        sib.style.position = 'relative';
      }
      sib.style.zIndex = String(baseZ + idx * 5);
    });

    this.onMutate?.('z-index');
    this.render();
    return true;
  }

  /**
   * Parse CSS `translate` property ("12px -8px") into {x, y}.
   */
  _parseTranslate(el) {
    const raw = (el.style.translate || '').trim();
    if (!raw || raw === 'none') return { x: 0, y: 0 };
    const parts = raw.split(/\s+/);
    return { x: parseFloat(parts[0]) || 0, y: parseFloat(parts[1]) || 0 };
  }

  /**
   * Safely reparent `el` into `targetParent` while keeping:
   * 1. Exact visual screen position, size & typography of `el`
   * 2. Original `oldParent` size locked so it NEVER collapses/disappears!
   * 3. Remaining Flex/Grid siblings compensated via `translate` so layout never jumps!
   */
  reparentElement(el, targetParent, { targetSibling = null, placeAbove = true, targetZ = null, silent = false } = {}) {
    if (!el || !targetParent || !this.slideRoot || el === this.slideRoot) return false;
    if (el === targetParent || el.contains(targetParent)) return false;
    if (this.isLocked(el) || (targetParent !== this.slideRoot && this.isLocked(targetParent))) return false;

    const win = el.ownerDocument?.defaultView;
    if (!win) return false;
    // Block mixing HTML and inner SVG sub-nodes (top-level <svg> is allowed)
    if (el instanceof win.SVGElement && el.tagName.toLowerCase() !== 'svg') return false;
    if (targetParent instanceof win.SVGElement) return false;

    const oldParent = el.parentElement;
    if (!oldParent || oldParent === targetParent) return false;

    // 1. Snapshot before moving
    const elRect = el.getBoundingClientRect();
    const cs = win.getComputedStyle(el);
    const oldParentRect = oldParent !== this.slideRoot ? oldParent.getBoundingClientRect() : null;
    const oldParentDisplay = oldParent !== this.slideRoot ? (win.getComputedStyle(oldParent).display || '') : '';
    const isOldFlexGrid = oldParentDisplay.includes('flex') || oldParentDisplay.includes('grid');
    const siblingSnapshots = [];
    if (isOldFlexGrid && oldParent !== targetParent) {
      for (const sib of Array.from(oldParent.children)) {
        if (sib !== el && !SKIP_TAGS.has(sib.tagName.toLowerCase())) {
          siblingSnapshots.push({ sib, rect: sib.getBoundingClientRect() });
        }
      }
    }

    // Preserve inherited typography if text/container element leaves its CSS parent
    const tag = el.tagName.toLowerCase();
    if (tag !== 'svg' && tag !== 'img') {
      if (!el.style.fontFamily) el.style.fontFamily = cs.fontFamily;
      if (!el.style.fontSize) el.style.fontSize = cs.fontSize;
      if (!el.style.fontWeight) el.style.fontWeight = cs.fontWeight;
      if (!el.style.lineHeight) el.style.lineHeight = cs.lineHeight;
      if (!el.style.letterSpacing && cs.letterSpacing !== 'normal') el.style.letterSpacing = cs.letterSpacing;
      if (!el.style.textAlign) el.style.textAlign = cs.textAlign;
      if (cs.webkitTextFillColor === 'rgba(0, 0, 0, 0)' && cs.backgroundImage && cs.backgroundImage !== 'none') {
        if (!el.style.backgroundImage) el.style.backgroundImage = cs.backgroundImage;
        el.style.webkitBackgroundClip = 'text';
        el.style.backgroundClip = 'text';
        el.style.webkitTextFillColor = 'transparent';
      } else if (!el.style.color) {
        el.style.color = cs.color;
      }
    }

    // Ensure targetParent establishes positioning context
    const tpCs = win.getComputedStyle(targetParent);
    if (targetParent !== this.slideRoot && tpCs.position === 'static') {
      targetParent.style.position = 'relative';
    }
    const tpRect = targetParent.getBoundingClientRect();
    const ox = tpRect.left + (parseFloat(tpCs.borderLeftWidth) || 0);
    const oy = tpRect.top + (parseFloat(tpCs.borderTopWidth) || 0);

    // 2. Move DOM node into targetParent
    targetParent.appendChild(el);

    // 3. Apply exact visual box relative to targetParent padding-box
    el.style.position = 'absolute';
    el.style.left = `${Math.round(elRect.left - ox)}px`;
    el.style.top = `${Math.round(elRect.top - oy)}px`;
    el.style.right = 'auto';
    el.style.bottom = 'auto';
    el.style.boxSizing = 'border-box';
    el.style.width = `${Math.max(2, Math.round(elRect.width))}px`;
    el.style.height = `${Math.max(2, Math.round(elRect.height))}px`;
    el.style.margin = '0';
    el.style.translate = 'none';
    el.style.flex = 'none';

    if (targetZ !== null && targetZ !== undefined) {
      el.style.zIndex = String(targetZ);
    }

    // 4. Prevent oldParent from collapsing/disappearing when child leaves!
    if (oldParentRect && oldParent !== targetParent) {
      const afterRect = oldParent.getBoundingClientRect();
      if (afterRect.width < oldParentRect.width - 2 || afterRect.height < oldParentRect.height - 2) {
        oldParent.style.boxSizing = 'border-box';
        if (afterRect.width < oldParentRect.width - 2) {
          oldParent.style.width = `${Math.round(oldParentRect.width)}px`;
          oldParent.style.minWidth = `${Math.round(oldParentRect.width)}px`;
        }
        if (afterRect.height < oldParentRect.height - 2) {
          oldParent.style.height = `${Math.round(oldParentRect.height)}px`;
          oldParent.style.minHeight = `${Math.round(oldParentRect.height)}px`;
        }
      }
      // Compensate any Flex/Grid reflow on remaining siblings so they stay rock-solid
      for (const { sib, rect: bRect } of siblingSnapshots) {
        const aRect = sib.getBoundingClientRect();
        const dx = Math.round(bRect.left - aRect.left);
        const dy = Math.round(bRect.top - aRect.top);
        if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) {
          const cur = this._parseTranslate(sib);
          sib.style.translate = `${cur.x + dx}px ${cur.y + dy}px`;
        }
      }
    }

    // 5. Place at exact requested z-order relative to targetSibling if provided
    if (targetSibling && targetSibling.parentElement === targetParent && targetSibling !== el) {
      this.reorderElement(el, 'move-to', targetSibling, placeAbove);
    } else {
      if (targetZ === null) {
        const sibs = this.getVisualSiblings(targetParent);
        const maxZ = sibs.reduce((m, s) => (s === el ? m : Math.max(m, this.getEffectiveZ(s))), 0);
        el.style.zIndex = String(maxZ + 5);
      }
      if (!silent) {
        this.onMutate?.('z-index');
        this.render();
      }
    }
    return true;
  }

  /**
   * Break a nested element out of a lower stacking context and promote it to top-level .slide
   * while preserving its exact position AND keeping the old parent container intact!
   */
  breakOutToTop(el) {
    if (!el || !this.slideRoot || el === this.slideRoot || el.parentElement === this.slideRoot) return false;
    const topSibs = this.getVisualSiblings(this.slideRoot);
    const maxZ = topSibs.reduce((m, s) => Math.max(m, this.getEffectiveZ(s)), 10);
    return this.reparentElement(el, this.slideRoot, { targetZ: maxZ + 10 });
  }

  /** Return global visual stacking key [topAncestorZ, topAncestorDomIdx, selfZ, selfDomIdx] for sorting back-to-front. */
  _getGlobalOrderKey(el) {
    let topAnc = el;
    while (topAnc.parentElement && topAnc.parentElement !== this.slideRoot) {
      topAnc = topAnc.parentElement;
    }
    const topSibs = Array.from(this.slideRoot.children);
    const topDomIdx = topSibs.indexOf(topAnc);
    const topZ = this.getEffectiveZ(topAnc);
    const selfSibs = el.parentElement ? Array.from(el.parentElement.children) : [];
    const selfDomIdx = selfSibs.indexOf(el);
    const selfZ = this.getEffectiveZ(el);
    return [topZ, topDomIdx, selfZ, selfDomIdx];
  }

  /**
   * Group multiple selected elements into a new clean parent container `<div class="dd-group">`.
   * Rules enforced:
   * - Requires >= 2 valid unlocked elements
   * - Elements must NOT already share the same non-root parent container
   * - Elements must NOT be ancestor/descendant of each other
   * - Selected elements MAY themselves be parent containers / groups
   * - Preserves original front-to-back visual stacking order!
   */
  groupElements(els) {
    if (!this.slideRoot || !Array.isArray(els)) return { ok: false, error: '无效选择' };
    const doc = this.slideRoot.ownerDocument;
    const win = doc?.defaultView;
    if (!doc || !win) return { ok: false, error: '画布未就绪' };

    const valid = Array.from(new Set(els)).filter((el) => {
      if (!el || el === this.slideRoot || !this.slideRoot.contains(el)) return false;
      if (this.isLocked(el)) return false;
      if (el instanceof win.SVGElement && el.tagName.toLowerCase() !== 'svg') return false;
      return true;
    });

    if (valid.length < 2) {
      return { ok: false, error: '请至少多选 2 个未锁定的元素以创建组合' };
    }

    // Rule 1: Reject ancestor/descendant overlap
    for (let i = 0; i < valid.length; i++) {
      for (let j = 0; j < valid.length; j++) {
        if (i !== j && valid[i].contains(valid[j])) {
          return { ok: false, error: '所选元素存在父子包含关系，请勿同时选择父元素与内部子元素' };
        }
      }
    }

    // Rule 2: Reject if all selected elements already share the same non-root parent
    const parents = new Set(valid.map((e) => e.parentElement));
    if (parents.size === 1 && !parents.has(this.slideRoot)) {
      return { ok: false, error: '所选元素已同属同一个父层级内，无需重复组合' };
    }

    // Sort back-to-front by global visual order so stacking order is 100% preserved
    const ordered = [...valid].sort((a, b) => {
      const ka = this._getGlobalOrderKey(a);
      const kb = this._getGlobalOrderKey(b);
      for (let i = 0; i < 4; i++) {
        if (ka[i] !== kb[i]) return ka[i] - kb[i];
      }
      return 0;
    });

    // Compute union bounding box in slide coordinates
    let minL = Infinity, minT = Infinity, maxR = -Infinity, maxB = -Infinity;
    let maxTopZ = 10;
    for (const el of ordered) {
      const r = el.getBoundingClientRect();
      minL = Math.min(minL, r.left);
      minT = Math.min(minT, r.top);
      maxR = Math.max(maxR, r.right);
      maxB = Math.max(maxB, r.bottom);
      const [tz] = this._getGlobalOrderKey(el);
      maxTopZ = Math.max(maxTopZ, tz);
    }

    const rootRect = this.slideRoot.getBoundingClientRect();
    const rootCs = win.getComputedStyle(this.slideRoot);
    const rootOx = rootRect.left + (parseFloat(rootCs.borderLeftWidth) || 0);
    const rootOy = rootRect.top + (parseFloat(rootCs.borderTopWidth) || 0);

    const groupEl = doc.createElement('div');
    groupEl.className = 'dd-group';
    groupEl.style.position = 'absolute';
    groupEl.style.left = `${Math.round(minL - rootOx)}px`;
    groupEl.style.top = `${Math.round(minT - rootOy)}px`;
    groupEl.style.width = `${Math.max(24, Math.round(maxR - minL))}px`;
    groupEl.style.height = `${Math.max(24, Math.round(maxB - minT))}px`;
    groupEl.style.zIndex = String(maxTopZ);
    this.slideRoot.appendChild(groupEl);

    // Reparent each element into the group preserving back-to-front order (atomic single undo snapshot)
    ordered.forEach((el, idx) => {
      this.reparentElement(el, groupEl, { targetZ: (idx + 1) * 5, silent: true });
    });

    this.onMutate?.('group');
    this.render();
    return { ok: true, groupEl };
  }

  /**
   * Ungroup a `.dd-group` container: promote all direct children back to its parent
   * while preserving exact positions and relative z-order, then remove the empty group wrapper.
   */
  ungroupElement(groupEl) {
    if (!groupEl || !this.slideRoot || groupEl === this.slideRoot || this.isLocked(groupEl)) {
      return { ok: false, error: '无法取消组合' };
    }
    const parent = groupEl.parentElement || this.slideRoot;
    const children = this.getVisualSiblings(groupEl);
    if (!children.length) {
      return { ok: false, error: '该容器内没有可拆分的子元素' };
    }
    const baseZ = Math.max(5, this.getEffectiveZ(groupEl));
    const moved = [];
    children.forEach((child, idx) => {
      if (this.reparentElement(child, parent, { targetZ: baseZ + idx, silent: true })) {
        moved.push(child);
      }
    });
    if (!moved.length) {
      return { ok: false, error: '子元素均已锁定，无法取消组合' };
    }
    if (groupEl.children.length === 0) {
      groupEl.remove();
    }
    this.onMutate?.('ungroup');
    this.render();
    return { ok: true, children: moved };
  }

  describeElement(el) {
    const tag = el.tagName.toLowerCase();
    const cls = (typeof el.className === 'string' ? el.className : (el.className?.baseVal || ''))
      .trim()
      .split(/\s+/)
      .filter(Boolean)[0];
    let icon = '▢';
    if (tag === 'img') icon = '🖼️';
    else if (tag === 'svg') icon = '✦';
    else if (tag === 'text') icon = '𝒯';
    else if (el.children.length === 0 && (el.textContent || '').trim()) icon = 'T';

    let text = '';
    if (tag === 'text' || (el.children.length === 0 && tag !== 'img' && tag !== 'svg')) {
      text = (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 14);
    } else if (tag === 'img') {
      text = el.getAttribute('alt') || (el.getAttribute('src') || '').split('/').pop();
    }

    const base = cls ? `.${cls}` : tag;
    const label = text ? `${base} "${text}"` : base;
    return { icon, label };
  }

  render() {
    if (!this.treeEl) return;
    this.treeEl.innerHTML = '';
    if (!this.slideRoot) return;

    const frag = document.createDocumentFragment();
    const walk = (parent, depth) => {
      if (depth > 4) return;
      // Display FRONT-TO-BACK (highest visual layer at top, just like PowerPoint / Figma!)
      const visualFrontToBack = this.getVisualSiblings(parent).reverse();
      for (const el of visualFrontToBack) {
        const tag = el.tagName.toLowerCase();
        const { icon, label } = this.describeElement(el);
        const row = document.createElement('div');
        const isLocked = this.isDirectlyLocked(el);
        const isHidden = el.style.visibility === 'hidden' || el.style.display === 'none';
        const isSelected = this.selectedEls.includes(el);
        const zVal = this.getEffectiveZ(el);

        row.className =
          'layer-row' +
          (isSelected ? ' selected' : '') +
          (isLocked ? ' locked' : '') +
          (isHidden ? ' hidden-el' : '');
        row.style.paddingLeft = `${6 + depth * 14}px`;
        row.draggable = !isLocked;

        const safeLabel = escHtml(label);
        row.innerHTML = `
          <span class="layer-drag-grip" title="拖拽调整同级前后顺序">⋮⋮</span>
          <span class="layer-ico">${icon}</span>
          <span class="layer-label" title="${safeLabel}">${safeLabel}</span>
          <span class="layer-z" title="当前层级 z-index">z${zVal}</span>
          <button class="layer-act" data-act="up" title="上移一层">▲</button>
          <button class="layer-act" data-act="down" title="下移一层">▼</button>
          <button class="layer-act ${isLocked ? 'on' : ''}" data-act="lock" title="${isLocked ? '解锁' : '锁定'}">${isLocked ? '🔒' : '🔓'}</button>
          <button class="layer-act ${isHidden ? 'on' : ''}" data-act="vis" title="${isHidden ? '显示' : '隐藏'}">${isHidden ? '🙈' : '👁️'}</button>
        `;

        row.addEventListener('click', (e) => {
          const actBtn = e.target.closest('.layer-act');
          if (actBtn) {
            e.stopPropagation();
            const act = actBtn.dataset.act;
            if (act === 'lock') {
              this.toggleLock(el);
              if (this.selectedEls.includes(el) && this.isLocked(el)) {
                this.onSelect?.(null);
              }
            } else if (act === 'vis') {
              this.toggleVisibility(el);
            } else if (act === 'up' || act === 'down') {
              this.reorderElement(el, act);
              this.onSelect?.(el, { fromLayers: true });
            }
            return;
          }
          this.onSelect?.(el, { fromLayers: true, shiftKey: e.shiftKey });
        });

        // Cross-level & sibling drag-and-drop layer reordering!
        row.addEventListener('dragstart', (e) => {
          this._dragEl = el;
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', 'layer');
          row.style.opacity = '0.45';
        });
        row.addEventListener('dragend', () => {
          this._dragEl = null;
          row.style.opacity = '';
          this.treeEl.querySelectorAll('.layer-row').forEach((r) => {
            r.classList.remove('drop-above', 'drop-below', 'drop-inside');
          });
        });
        row.addEventListener('dragover', (e) => {
          const src = this._dragEl;
          if (!src || src === el || src.contains(el)) return;
          const win = el.ownerDocument?.defaultView;
          const isSrcInnerSvg = win && src instanceof win.SVGElement && src.tagName.toLowerCase() !== 'svg';
          if (isSrcInnerSvg && src.parentElement !== el.parentElement) return;
          if (this.isLocked(el) && el.parentElement === this.slideRoot && this.isBackgroundOrHeader(el)) return;

          e.preventDefault();
          const rect = row.getBoundingClientRect();
          const relY = (e.clientY - rect.top) / Math.max(1, rect.height);
          const canDropInside =
            !isSrcInnerSvg &&
            el !== src.parentElement &&
            !this.isLocked(el) &&
            tag !== 'img' &&
            tag !== 'svg' &&
            tag !== 'text' &&
            tag !== 'hr' &&
            tag !== 'br';

          let mode = 'below';
          if (canDropInside && relY > 0.28 && relY < 0.72) mode = 'inside';
          else if (relY <= 0.5) mode = 'above';
          if (mode !== 'inside' && el.parentElement && el.parentElement !== this.slideRoot && this.isLocked(el.parentElement)) {
            return;
          }
          row.dataset.dropMode = mode;
          row.classList.toggle('drop-above', mode === 'above');
          row.classList.toggle('drop-below', mode === 'below');
          row.classList.toggle('drop-inside', mode === 'inside');
        });
        row.addEventListener('dragleave', () => {
          row.classList.remove('drop-above', 'drop-below', 'drop-inside');
          delete row.dataset.dropMode;
        });
        row.addEventListener('drop', (e) => {
          e.preventDefault();
          const mode = row.dataset.dropMode || 'above';
          row.classList.remove('drop-above', 'drop-below', 'drop-inside');
          delete row.dataset.dropMode;
          const src = this._dragEl;
          this._dragEl = null;
          if (!src || src === el || src.contains(el)) return;

          if (mode === 'inside') {
            if (this.reparentElement(src, el)) {
              this.onSelect?.(src, { fromLayers: true });
            }
          } else if (src.parentElement === el.parentElement) {
            this.reorderElement(src, 'move-to', el, mode === 'above');
            this.onSelect?.(src, { fromLayers: true });
          } else if (el.parentElement) {
            if (this.reparentElement(src, el.parentElement, { targetSibling: el, placeAbove: mode === 'above' })) {
              this.onSelect?.(src, { fromLayers: true });
            }
          }
        });

        frag.appendChild(row);

        // Expand children for container elements and SVG groups containing <text>
        if (tag === 'svg') {
          const svgTexts = Array.from(el.querySelectorAll('text')).reverse();
          for (const t of svgTexts) {
            const tInfo = this.describeElement(t);
            const tRow = document.createElement('div');
            const tLocked = this.isDirectlyLocked(t);
            tRow.className =
              'layer-row' +
              (this.selectedEls.includes(t) ? ' selected' : '') +
              (tLocked ? ' locked' : '');
            tRow.style.paddingLeft = `${6 + (depth + 1) * 14}px`;
            const safeTLabel = escHtml(tInfo.label);
            tRow.innerHTML = `
              <span class="layer-ico">${tInfo.icon}</span>
              <span class="layer-label" title="${safeTLabel}">${safeTLabel}</span>
              <button class="layer-act ${tLocked ? 'on' : ''}" data-act="lock">${tLocked ? '🔒' : '🔓'}</button>
            `;
            tRow.addEventListener('click', (e) => {
              const actBtn = e.target.closest('.layer-act');
              if (actBtn) {
                e.stopPropagation();
                this.toggleLock(t);
                return;
              }
              this.onSelect?.(t, { fromLayers: true, shiftKey: e.shiftKey });
            });
            frag.appendChild(tRow);
          }
        } else if (el.children.length > 0 && depth < 3) {
          walk(el, depth + 1);
        }
      }
    };

    walk(this.slideRoot, 0);
    this.treeEl.appendChild(frag);
  }
}
