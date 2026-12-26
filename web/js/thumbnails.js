// Left Slide Thumbnails — Responsive 16:9 scaled iframe previews (zero overflow!),
// smooth drag-and-drop reorder without iframe flicker, and PowerPoint-style right-click context menu.

import { api } from './api.js';

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export class ThumbnailManager {
  constructor({ onSelectSlide, onSlidesUpdated, onContextAction, onBeforeReorder, showToast, getSlideSrcdoc = null }) {
    this.onSelectSlide = onSelectSlide;
    this.onSlidesUpdated = onSlidesUpdated;
    this.onContextAction = onContextAction;
    this.onBeforeReorder = onBeforeReorder;
    this.showToast = showToast;
    this.getSlideSrcdoc = getSlideSrcdoc;
    this.listEl = document.getElementById('slide-list');
    this.countEl = document.getElementById('slide-count');
    this.slides = [];
    this.activeSlide = '';
    this._dragSrcName = null;
    this._ctxMenu = null;
    this._io = null;

    this._initResizeObserver();
    this._initContextMenu();
  }

  setSlideSrcdocProvider(fn) {
    this.getSlideSrcdoc = fn || null;
  }

  _initResizeObserver() {
    this._updateThumbScale = () => {
      const box = this.listEl?.querySelector('.thumb-box');
      if (!box) return;
      const w = box.clientWidth;
      if (w > 20) {
        this.listEl.style.setProperty('--thumb-scale', String(w / 1920));
      }
    };
    if (typeof ResizeObserver !== 'undefined' && this.listEl) {
      this._ro = new ResizeObserver(() => this._updateThumbScale());
      this._ro.observe(this.listEl);
    }
    window.addEventListener('resize', this._updateThumbScale);
  }

  _initContextMenu() {
    const menu = document.createElement('div');
    menu.id = 'thumb-ctx-menu';
    menu.className = 'ctx-menu hidden';
    document.body.appendChild(menu);
    this._ctxMenu = menu;

    const hide = () => menu.classList.add('hidden');
    window.addEventListener('click', hide);
    window.addEventListener('blur', hide);
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') hide();
    });
  }

  _openContextMenu(e, slideObj, idx) {
    e.preventDefault();
    e.stopPropagation();
    const menu = this._ctxMenu;
    const isFirst = idx === 0;
    const isLast = idx === this.slides.length - 1;
    const isDirty = !!slideObj.dirty;
    const isOnly = this.slides.length <= 1;

    const items = [
      { id: 'new', icon: '➕', label: '新建空白幻灯片' },
      { id: 'duplicate', icon: '📋', label: '复制此页' },
      { id: 'rename', icon: '✏️', label: '重命名...' },
      { sep: true },
      { id: 'move-up', icon: '⬆️', label: '上移一页', disabled: isFirst },
      { id: 'move-down', icon: '⬇️', label: '下移一页', disabled: isLast },
      { sep: true },
      { id: 'export-png', icon: '📸', label: '导出本页 4K PNG' },
      { id: 'discard', icon: '↩️', label: '放弃本页未保存修改', disabled: !isDirty },
      { sep: true },
      { id: 'delete', icon: '🗑️', label: '删除此页', danger: true, disabled: isOnly },
    ];

    menu.innerHTML = '';
    for (const it of items) {
      if (it.sep) {
        const div = document.createElement('div');
        div.className = 'ctx-sep';
        menu.appendChild(div);
        continue;
      }
      const btn = document.createElement('button');
      btn.className = 'ctx-item' + (it.danger ? ' danger' : '');
      btn.disabled = !!it.disabled;
      btn.innerHTML = `<span class="ctx-ico">${it.icon}</span><span>${it.label}</span>`;
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        menu.classList.add('hidden');
        this.onContextAction?.(it.id, slideObj, idx);
      });
      menu.appendChild(btn);
    }

    menu.classList.remove('hidden');
    const mw = menu.offsetWidth || 180;
    const mh = menu.offsetHeight || 280;
    const x = Math.min(e.clientX, window.innerWidth - mw - 8);
    const y = Math.min(e.clientY, window.innerHeight - mh - 8);
    menu.style.left = `${Math.max(4, x)}px`;
    menu.style.top = `${Math.max(4, y)}px`;
  }

  setSlides(slides, activeSlide) {
    this.slides = slides || [];
    this.activeSlide = activeSlide || '';
    this.renderAll();
  }

  setActive(slideName) {
    this.activeSlide = slideName;
    this.listEl.querySelectorAll('.slide-card').forEach((card) => {
      card.classList.toggle('active', card.dataset.name === slideName);
    });
  }

  async refreshThumbnail(slideName) {
    const card = this.listEl.querySelector(`.slide-card[data-name="${CSS.escape(slideName)}"]`);
    const frame = card?.querySelector('iframe');
    if (!frame) return;
    if (this.getSlideSrcdoc) {
      try {
        const preview = await this.getSlideSrcdoc(slideName);
        if (preview?.srcdoc) {
          frame.setAttribute('sandbox', 'allow-same-origin');
          frame.srcdoc = preview.srcdoc;
          frame.dataset.loaded = '1';
        }
      } catch {}
    } else {
      frame.src = `/deck/${encodeURIComponent(slideName)}?t=${Date.now()}`;
    }
  }

  setSlideDirty(slideName, isDirty) {
    const card = this.listEl.querySelector(`.slide-card[data-name="${CSS.escape(slideName)}"]`);
    const dot = card?.querySelector('.thumb-dirty-dot');
    if (dot) dot.classList.toggle('hidden', !isDirty);
    const s = this.slides.find((x) => x.name === slideName);
    if (s) s.dirty = isDirty;
  }

  clearAllDirty() {
    this.slides.forEach((s) => (s.dirty = false));
    this.listEl.querySelectorAll('.thumb-dirty-dot').forEach((d) => d.classList.add('hidden'));
  }

  /** Reorder DOM cards in place without destroying/reloading iframes (zero flicker!) */
  _syncCardOrderInDom() {
    const cardMap = new Map();
    for (const card of Array.from(this.listEl.querySelectorAll('.slide-card'))) {
      cardMap.set(card.dataset.name, card);
    }
    this.slides.forEach((s, idx) => {
      const card = cardMap.get(s.name);
      if (card) {
        const idxEl = card.querySelector('.thumb-idx');
        if (idxEl) idxEl.textContent = String(idx + 1).padStart(2, '0');
        this.listEl.appendChild(card);
      }
    });
    this.countEl.textContent = String(this.slides.length);
  }

  async reorderByNames(names) {
    try {
      await this.onBeforeReorder?.();
      const res = await api.reorderSlides(names);
      // Preserve dirty flags from current state
      const dirtyMap = new Map(this.slides.map((x) => [x.name, !!x.dirty]));
      this.slides = (res.slides || []).map((x) => ({ ...x, dirty: x.dirty || dirtyMap.get(x.name) || false }));
      this.onSlidesUpdated?.(this.slides);
      this._syncCardOrderInDom();
      this.showToast('已更新幻灯片页序');
    } catch (err) {
      this.showToast(`调整页序失败: ${err.message}`, true);
    }
  }

  renderAll() {
    this.countEl.textContent = String(this.slides.length);
    this.listEl.innerHTML = '';
    if (this._io) {
      this._io.disconnect();
      this._io = null;
    }

    if (!this.slides.length) {
      this.listEl.innerHTML = '<div class="empty-hint">当前目录无 .html 幻灯片</div>';
      return;
    }

    const useLocal = Boolean(this.getSlideSrcdoc);
    if (useLocal && typeof IntersectionObserver !== 'undefined') {
      this._io = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const card = entry.target;
          const frame = card.querySelector('iframe');
          if (frame && !frame.dataset.loaded) {
            frame.dataset.loaded = '1';
            this.refreshThumbnail(card.dataset.name);
          }
          this._io?.unobserve(card);
        }
      }, { root: this.listEl, rootMargin: '200px' });
    }

    const frag = document.createDocumentFragment();
    this.slides.forEach((s, idx) => {
      const card = document.createElement('div');
      card.className = 'slide-card' + (s.name === this.activeSlide ? ' active' : '');
      card.dataset.name = s.name;
      card.draggable = true;

      const safeTitle = escHtml(s.title || s.name);
      const safeName = escHtml(s.name);
      const iframeHtml = useLocal
        ? '<iframe sandbox="allow-same-origin" tabindex="-1"></iframe>'
        : `<iframe src="/deck/${encodeURIComponent(s.name)}" loading="lazy" tabindex="-1"></iframe>`;
      card.innerHTML = `
        <div class="thumb-box">
          ${iframeHtml}
        </div>
        <div class="thumb-meta">
          <span class="thumb-idx">${String(idx + 1).padStart(2, '0')}</span>
          <span class="thumb-name" title="${safeTitle}">${safeName}</span>
          <span class="thumb-dirty-dot ${s.dirty ? '' : 'hidden'}" title="有未保存修改"></span>
        </div>
      `;

      card.addEventListener('click', () => {
        if (s.name !== this.activeSlide) {
          this.onSelectSlide?.(s.name);
        }
      });

      card.addEventListener('contextmenu', (e) => {
        const curIdx = this.slides.findIndex((x) => x.name === card.dataset.name);
        const curObj = this.slides[curIdx] || s;
        this._openContextMenu(e, curObj, curIdx >= 0 ? curIdx : idx);
      });

      // Drag-and-drop slide reordering
      card.addEventListener('dragstart', (e) => {
        this._dragSrcName = card.dataset.name;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', card.dataset.name);
        card.style.opacity = '0.5';
      });
      card.addEventListener('dragend', () => {
        this._dragSrcName = null;
        card.style.opacity = '';
        this.listEl.querySelectorAll('.slide-card').forEach((c) => c.classList.remove('drag-over'));
      });
      card.addEventListener('dragover', (e) => {
        e.preventDefault();
        if (this._dragSrcName && this._dragSrcName !== card.dataset.name) {
          card.classList.add('drag-over');
        }
      });
      card.addEventListener('dragleave', (e) => {
        if (!e.relatedTarget || !card.contains(e.relatedTarget)) {
          card.classList.remove('drag-over');
        }
      });
      card.addEventListener('drop', async (e) => {
        e.preventDefault();
        card.classList.remove('drag-over');
        const srcName = this._dragSrcName;
        this._dragSrcName = null;
        const dstName = card.dataset.name;
        if (!srcName || srcName === dstName) return;

        const names = this.slides.map((x) => x.name);
        const fromIdx = names.indexOf(srcName);
        const toIdx = names.indexOf(dstName);
        if (fromIdx < 0 || toIdx < 0) return;

        names.splice(fromIdx, 1);
        names.splice(toIdx, 0, srcName);
        await this.reorderByNames(names);
      });

      frag.appendChild(card);
    });

    this.listEl.appendChild(frag);
    if (useLocal) {
      this.listEl.querySelectorAll('.slide-card').forEach((card) => {
        if (this._io) this._io.observe(card);
        else this.refreshThumbnail(card.dataset.name);
      });
    }
    requestAnimationFrame(() => this._updateThumbScale());
  }
}
