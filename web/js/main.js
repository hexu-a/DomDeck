// DomDeck Main Bootstrapper — PowerPoint Deck-Level Save All, Parametric Shapes,
// Boolean Ops, Multi-Select Align/Distribute, Context Menus, Ctrl+D Duplicate, and 4K Export.

import { api } from './api.js';
import {
  canUseFSA,
  getLocalProject,
  queryDirPermission,
  requestDirPermission,
  importLocalFolderFSA,
  importLocalFolderFiles,
  LocalDeckSession,
} from './local_fs.js';
import { serializeCleanHtml } from './serializer.js';
import { LayerManager } from './layers.js';
import { CanvasController } from './canvas.js';
import { DragResizeController, getElementMoveMode, parseTranslateProp, getSvgScale, resolveSvgCoord } from './drag_resize.js';
import { InspectorController } from './inspector.js';
import { HistoryManager } from './history.js';
import { ElementFactory } from './elements.js';
import { ThumbnailManager } from './thumbnails.js';
import { getParametricHandles } from './shapes_parametric.js';
import { runBooleanOp } from './boolean_ops.js';
import { applyStyleToRange, clearFormattingInRange, getRangeSampleElement } from './richtext.js';

const state = {
  deckDir: '',
  slides: [],
  activeSlide: '',
  switching: false,
  readonly: false,
  localSession: null,
  dirtySlides: new Set(),
};

const READONLY_TIP = '当前正在浏览官方只读示例，点击左上角「打开文件夹」或返回项目中心即可导入/新建你自己的本地项目';

let toastTimer = null;
function showToast(msg, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.toggle('error', isError);
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3000);
}

function updateSaveIndicator() {
  const count = state.dirtySlides.size;
  const dot = document.getElementById('dirty-dot');
  const label = document.getElementById('save-label');
  if (dot) dot.classList.toggle('hidden', count === 0);
  if (label) label.textContent = count > 0 ? `保存全部 (${count})` : '保存全部';
}

function markSlideDirty(slideName) {
  if (!slideName) return;
  state.dirtySlides.add(slideName);
  thumbnails.setSlideDirty(slideName, true);
  updateSaveIndicator();
}

let dragResize = null;
let inspector = null;
let canvas = null;
let canvasCtxMenu = null;

const history = new HistoryManager({
  onChange: () => {
    canvas.select(null);
    layers.setSlideRoot(canvas.slideRoot, { preserveBgLock: true });
    markSlideDirty(state.activeSlide);
  },
});

const onMutate = (reason = 'edit') => {
  markSlideDirty(state.activeSlide);
  const debounce = ['text', 'svg-text', 'nudge', 'font', 'color', 'style'].includes(reason);
  history.push(canvas.slideRoot, { debounce });
};

const layers = new LayerManager({
  onSelect: (el, opts) => canvas.select(el, opts),
  onMutate,
});

/** Duplicate selected element(s) with +24px offset and unique SVG <defs> IDs */
function duplicateSelectedElements() {
  const els = canvas.selectedEls.filter((e) => e && e !== canvas.slideRoot && !layers.isLocked(e));
  if (!els.length || !canvas.win) return;
  const created = [];
  const suffix = `_c${Date.now().toString(36).slice(-4)}`;

  for (const el of els) {
    const clone = el.cloneNode(true);
    // Deduplicate any internal SVG <defs> IDs (gradients / markers) so edits don't collide
    if (clone.tagName.toLowerCase() === 'svg') {
      const idNodes = clone.querySelectorAll('[id]');
      const idMap = new Map();
      idNodes.forEach((n, i) => {
        const oldId = n.id;
        const newId = `${oldId}${suffix}_${i}`;
        idMap.set(oldId, newId);
        n.id = newId;
      });
      if (idMap.size) {
        let html = clone.innerHTML;
        for (const [oldId, newId] of idMap.entries()) {
          html = html.split(`url(#${oldId})`).join(`url(#${newId})`);
        }
        clone.innerHTML = html;
      }
    }

    const mode = getElementMoveMode(el, canvas.win);
    const cs = canvas.win.getComputedStyle(el);
    if (mode === 'absolute') {
      clone.style.left = `${Math.round((parseFloat(cs.left) || 0) + 24)}px`;
      clone.style.top = `${Math.round((parseFloat(cs.top) || 0) + 24)}px`;
    } else if (mode === 'svg-text') {
      const { vb, scaleX, scaleY } = getSvgScale(el);
      const x = resolveSvgCoord(el, 'x', vb?.width || 0);
      const y = resolveSvgCoord(el, 'y', vb?.height || 0);
      clone.setAttribute('x', String(Math.round(x + 24 * scaleX)));
      clone.setAttribute('y', String(Math.round(y + 24 * scaleY)));
    } else {
      const tr = parseTranslateProp(el, canvas.win);
      clone.style.translate = `${Math.round(tr.x + 24)}px ${Math.round(tr.y + 24)}px`;
    }

    el.parentElement.appendChild(clone);
    created.push(clone);
  }

  layers.render();
  if (created.length === 1) canvas.select(created[0]);
  else canvas.selectMultiple(created);
  onMutate('duplicate');
  showToast(`已复制 ${created.length} 个元素`);
}

function executeBooleanOp(op) {
  const els = canvas.selectedEls.filter((e) => e && !layers.isLocked(e));
  if (els.length < 2) {
    showToast('请先按住 Shift 多选至少 2 个形状再执行布尔运算', true);
    return;
  }
  const labels = { union: '联合', combine: '组合', fragment: '拆分', intersect: '相交', subtract: '剪除' };
  try {
    const created = runBooleanOp(op, els, canvas.win, canvas.slideRoot);
    if (!created.length) {
      showToast(`${labels[op] || op}结果为空（所选形状可能没有重叠或完全抵消）`, true);
      return;
    }
    layers.render();
    if (created.length === 1) canvas.select(created[0]);
    else canvas.selectMultiple(created);
    onMutate(`bool-${op}`);
    showToast(`已完成布尔运算：${labels[op]}（生成 ${created.length} 个矢量形状，可 Ctrl+Z 撤销）`);
  } catch (err) {
    showToast(`布尔运算失败: ${err.message}`, true);
  }
}

function executeMultiAlign(kind) {
  const els = canvas.selectedEls.filter((e) => e && !layers.isLocked(e));
  if (els.length < 2 || !canvas.win) return;
  const rects = els.map((el) => ({ el, r: el.getBoundingClientRect() }));
  const minL = Math.min(...rects.map((x) => x.r.left));
  const maxR = Math.max(...rects.map((x) => x.r.right));
  const minT = Math.min(...rects.map((x) => x.r.top));
  const maxB = Math.max(...rects.map((x) => x.r.bottom));
  const midX = (minL + maxR) / 2;
  const midY = (minT + maxB) / 2;

  const shiftEl = (el, dx, dy) => {
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
    dragResize.nudge(el, Math.round(dx), Math.round(dy));
  };

  if (kind === 'left') rects.forEach(({ el, r }) => shiftEl(el, minL - r.left, 0));
  else if (kind === 'right') rects.forEach(({ el, r }) => shiftEl(el, maxR - r.right, 0));
  else if (kind === 'centerX') rects.forEach(({ el, r }) => shiftEl(el, midX - (r.left + r.width / 2), 0));
  else if (kind === 'top') rects.forEach(({ el, r }) => shiftEl(el, 0, minT - r.top));
  else if (kind === 'bottom') rects.forEach(({ el, r }) => shiftEl(el, 0, maxB - r.bottom));
  else if (kind === 'centerY') rects.forEach(({ el, r }) => shiftEl(el, 0, midY - (r.top + r.height / 2)));
  else if (kind === 'distH' && rects.length >= 3) {
    const sorted = [...rects].sort((a, b) => a.r.left - b.r.left);
    const totalW = sorted.reduce((s, x) => s + x.r.width, 0);
    const span = sorted[sorted.length - 1].r.right - sorted[0].r.left;
    const gap = (span - totalW) / (sorted.length - 1);
    let cursor = sorted[0].r.left;
    for (const item of sorted) {
      shiftEl(item.el, cursor - item.r.left, 0);
      cursor += item.r.width + gap;
    }
  } else if (kind === 'distV' && rects.length >= 3) {
    const sorted = [...rects].sort((a, b) => a.r.top - b.r.top);
    const totalH = sorted.reduce((s, x) => s + x.r.height, 0);
    const span = sorted[sorted.length - 1].r.bottom - sorted[0].r.top;
    const gap = (span - totalH) / (sorted.length - 1);
    let cursor = sorted[0].r.top;
    for (const item of sorted) {
      shiftEl(item.el, 0, cursor - item.r.top);
      cursor += item.r.height + gap;
    }
  }
  canvas.refreshSelectionOverlay();
  onMutate('align');
}

function initCanvasContextMenu() {
  canvasCtxMenu = document.createElement('div');
  canvasCtxMenu.id = 'canvas-ctx-menu';
  canvasCtxMenu.className = 'ctx-menu hidden';
  document.body.appendChild(canvasCtxMenu);

  const hide = () => canvasCtxMenu.classList.add('hidden');
  window.addEventListener('click', hide);
  window.addEventListener('blur', hide);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hide();
  });
}

function openCanvasContextMenu(els, sx, sy) {
  if (!canvasCtxMenu || !els.length) return;
  const primary = els[0];
  const isMulti = els.length > 1;
  const isLocked = layers.isLocked(primary);
  const canBreakout = !isMulti && primary.parentElement !== canvas.slideRoot && primary.tagName.toLowerCase() !== 'text';

  const items = isMulti
    ? [
        { icon: '📋', label: `复制 ${els.length} 个元素 (Ctrl+D)`, fn: duplicateSelectedElements },
        { sep: true },
        { icon: '⊕', label: '布尔：联合', fn: () => executeBooleanOp('union') },
        { icon: '⊗', label: '布尔：组合 (镂空)', fn: () => executeBooleanOp('combine') },
        { icon: '⊞', label: '布尔：拆分', fn: () => executeBooleanOp('fragment') },
        { icon: '∩', label: '布尔：相交', fn: () => executeBooleanOp('intersect') },
        { icon: '⊖', label: '布尔：剪除', fn: () => executeBooleanOp('subtract') },
        { sep: true },
        {
          icon: '🗑️',
          label: '删除所选',
          danger: true,
          fn: () => {
            const targets = els.filter((e) => !layers.isLocked(e) && e !== canvas.slideRoot);
            canvas.select(null);
            targets.forEach((t) => t.remove());
            layers.render();
            onMutate('delete');
          },
        },
      ]
    : [
        { icon: '📋', label: '复制元素 (Ctrl+D)', disabled: isLocked, fn: duplicateSelectedElements },
        { sep: true },
        { icon: '⏫', label: '置于顶层', disabled: isLocked, fn: () => { layers.reorderElement(primary, 'top'); inspector.sync(primary); } },
        { icon: '⬆️', label: '上移一层', disabled: isLocked, fn: () => { layers.reorderElement(primary, 'up'); inspector.sync(primary); } },
        { icon: '⬇️', label: '下移一层', disabled: isLocked, fn: () => { layers.reorderElement(primary, 'down'); inspector.sync(primary); } },
        { icon: '⏬', label: '置于底层', disabled: isLocked, fn: () => { layers.reorderElement(primary, 'bottom'); inspector.sync(primary); } },
        ...(canBreakout ? [{ icon: '🚀', label: '脱离容器置顶', disabled: isLocked, fn: () => { layers.breakOutToTop(primary); canvas.refreshSelectionOverlay(); inspector.sync(primary); } }] : []),
        { sep: true },
        { icon: isLocked ? '🔓' : '🔒', label: isLocked ? '解锁图层' : '锁定图层', fn: () => { layers.toggleLock(primary); inspector.sync(primary); canvas.refreshSelectionOverlay(); } },
        { icon: '🎯', label: '居中定位此元素', fn: () => canvas.centerOnSelected() },
        { sep: true },
        {
          icon: '🗑️',
          label: '删除元素 (Delete)',
          danger: true,
          disabled: isLocked,
          fn: () => {
            canvas.select(null);
            primary.remove();
            layers.render();
            onMutate('delete');
          },
        },
      ];

  canvasCtxMenu.innerHTML = '';
  for (const it of items) {
    if (it.sep) {
      const div = document.createElement('div');
      div.className = 'ctx-sep';
      canvasCtxMenu.appendChild(div);
      continue;
    }
    const btn = document.createElement('button');
    btn.className = 'ctx-item' + (it.danger ? ' danger' : '');
    btn.disabled = !!it.disabled;
    btn.innerHTML = `<span class="ctx-ico">${it.icon}</span><span>${it.label}</span>`;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      canvasCtxMenu.classList.add('hidden');
      it.fn?.();
    });
    canvasCtxMenu.appendChild(btn);
  }

  canvasCtxMenu.classList.remove('hidden');
  const mw = canvasCtxMenu.offsetWidth || 184;
  const mh = canvasCtxMenu.offsetHeight || 260;
  canvasCtxMenu.style.left = `${Math.max(4, Math.min(sx, window.innerWidth - mw - 8))}px`;
  canvasCtxMenu.style.top = `${Math.max(4, Math.min(sy, window.innerHeight - mh - 8))}px`;
}

const miniBarEl = document.getElementById('text-mini-bar');

function updateTextMiniBar(info) {
  if (!miniBarEl) return;
  if (!info || !info.rects || !info.rects.length || !canvas.hasTextSelection()) {
    miniBarEl.classList.add('hidden');
    return;
  }
  const fr = canvas.iframe.getBoundingClientRect();
  let minL = Infinity, minT = Infinity, maxR = -Infinity;
  for (const r of info.rects) {
    if (r.left < minL) minL = r.left;
    if (r.top < minT) minT = r.top;
    if (r.right > maxR) maxR = r.right;
  }
  const centerX = fr.left + ((minL + maxR) / 2) * canvas.zoom;
  const topY = fr.top + minT * canvas.zoom;

  miniBarEl.classList.remove('hidden');
  const bw = miniBarEl.offsetWidth || 320;
  const bh = miniBarEl.offsetHeight || 36;
  const left = Math.max(12, Math.min(window.innerWidth - bw - 12, centerX - bw / 2));
  const top = Math.max(54, topY - bh - 12);
  miniBarEl.style.left = `${Math.round(left)}px`;
  miniBarEl.style.top = `${Math.round(top)}px`;

  // Sync current selected substring font-size into #mini-font-size
  const miniFs = document.getElementById('mini-font-size');
  if (miniFs && document.activeElement !== miniFs && canvas.editingTextEl && canvas.savedTextOffsets) {
    const sample = getRangeSampleElement(canvas.editingTextEl, canvas.savedTextOffsets);
    const fs = parseFloat(canvas.win.getComputedStyle(sample).fontSize);
    if (Number.isFinite(fs)) miniFs.value = String(Math.round(fs));
  }
}

function initTextMiniBar() {
  if (!miniBarEl) return;
  // Prevent focus steal on button clicks so native text selection stays highlighted
  miniBarEl.querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('mousedown', (e) => e.preventDefault());
  });

  miniBarEl.querySelectorAll('.mini-swatch').forEach((sw) => {
    sw.addEventListener('click', () => {
      if (!canvas.hasTextSelection() || !canvas.editingTextEl) return;
      const hex = sw.dataset.color;
      applyStyleToRange(canvas.editingTextEl, canvas.savedTextOffsets, {
        color: hex,
        webkitTextFillColor: hex,
        backgroundImage: 'none',
        webkitBackgroundClip: '',
        backgroundClip: '',
      });
      canvas._renderTextSelOverlay();
      inspector.sync(canvas.editingTextEl);
      onMutate('color');
    });
  });

  const colorInp = document.getElementById('mini-color');
  colorInp?.addEventListener('input', () => {
    if (!canvas.hasTextSelection() || !canvas.editingTextEl) return;
    const hex = colorInp.value;
    applyStyleToRange(canvas.editingTextEl, canvas.savedTextOffsets, {
      color: hex,
      webkitTextFillColor: hex,
      backgroundImage: 'none',
      webkitBackgroundClip: '',
      backgroundClip: '',
    });
    canvas._renderTextSelOverlay();
    inspector.sync(canvas.editingTextEl);
    onMutate('color');
  });

  const miniFsInp = document.getElementById('mini-font-size');
  const applyMiniFontSize = (clampFallback) => {
    if (!canvas.hasTextSelection() || !canvas.editingTextEl) return;
    const raw = parseFloat(miniFsInp.value);
    if (!Number.isFinite(raw) || raw < 8) {
      if (!clampFallback) return;
    }
    const v = Math.max(8, Math.min(600, Number.isFinite(raw) ? raw : 24));
    if (clampFallback) miniFsInp.value = String(v);
    applyStyleToRange(canvas.editingTextEl, canvas.savedTextOffsets, { fontSize: `${v}px` });
    canvas._repositionTextSelectionUI();
    inspector.sync(canvas.editingTextEl);
    onMutate('font');
  };
  miniFsInp?.addEventListener('input', () => applyMiniFontSize(false));
  miniFsInp?.addEventListener('change', () => applyMiniFontSize(true));
  miniFsInp?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      applyMiniFontSize(true);
      miniFsInp.blur();
    }
  });

  miniBarEl.querySelectorAll('.mini-tbtn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const act = btn.dataset.act;
      if (act === 'done') {
        canvas.stopTextEdit();
        return;
      }
      if (!canvas.hasTextSelection() || !canvas.editingTextEl) return;
      const el = canvas.editingTextEl;
      const offs = canvas.savedTextOffsets;
      const sample = getRangeSampleElement(el, offs);
      const cs = canvas.win.getComputedStyle(sample);

      if (act === 'bold') {
        const isBold = parseInt(cs.fontWeight, 10) >= 600 || cs.fontWeight === 'bold';
        applyStyleToRange(el, offs, { fontWeight: isBold ? '400' : '900' });
      } else if (act === 'italic') {
        applyStyleToRange(el, offs, { fontStyle: cs.fontStyle === 'italic' ? 'normal' : 'italic' });
      } else if (act === 'size-up' || act === 'size-down') {
        const curFs = parseFloat(cs.fontSize) || 32;
        const nextFs = Math.max(8, Math.min(600, Math.round(curFs + (act === 'size-up' ? 4 : -4))));
        applyStyleToRange(el, offs, { fontSize: `${nextFs}px` });
        if (miniFsInp) miniFsInp.value = String(nextFs);
      } else if (act === 'clear') {
        clearFormattingInRange(el, offs);
      }
      canvas._repositionTextSelectionUI();
      inspector.sync(el);
      onMutate('style');
    });
  });
}

canvas = new CanvasController({
  layers,
  onSelect: (el, opts) => inspector.sync(el, opts),
  onMutate,
  onStartDrag: (elOrEls, e, opts) => dragResize.startDrag(elOrEls, e, opts),
  onContextMenu: (els, sx, sy) => openCanvasContextMenu(els, sx, sy),
  onParamHandleDown: (el, handle, e) => dragResize.startParamDrag(el, handle, e),
  onBeforeStartTextEdit: (el) => {
    if (dragResize.rollbackRecentDragIfSmall(el)) {
      // Remove accidental jitter snapshot from undo stack if present
      if (history.stack && history.index > 0) {
        history.stack.splice(history.index, 1);
        history.index--;
        history._updateButtons?.();
      }
    }
  },
  onTextSelectionChange: (info) => {
    updateTextMiniBar(info);
    if (canvas.editingTextEl) inspector.sync(canvas.editingTextEl);
  },
  onTextMiniBarReposition: (info) => updateTextMiniBar(info),
});
canvas.setParamHandleProvider(getParametricHandles);

dragResize = new DragResizeController({
  canvas,
  onMutate,
  onSelectionChanged: () => inspector.sync(canvas.selectedEl, { selectedEls: canvas.selectedEls }),
});

inspector = new InspectorController({
  canvas,
  onMutate,
  onDuplicate: duplicateSelectedElements,
  onBooleanOp: executeBooleanOp,
  onMultiAlign: executeMultiAlign,
  showToast,
});

const factory = new ElementFactory({
  canvas,
  showToast,
  onInserted: (el, reason) => {
    layers.render();
    canvas.select(el);
    onMutate(reason);
  },
});

async function syncActiveDraftToServer() {
  if (state.readonly && !state.localSession) return;
  if (!state.activeSlide || !canvas.doc || !state.dirtySlides.has(state.activeSlide)) return;
  canvas.stopTextEdit();
  history.flush(canvas.slideRoot);
  const draftHtml = serializeCleanHtml(canvas.doc, { keepShapeMeta: true });
  await api.updateDraft(state.activeSlide, draftHtml);
  thumbnails.refreshThumbnail(state.activeSlide);
}

async function handleSlideContextAction(action, slideObj, idx) {
  const targetName = slideObj.name;
  if (action === 'export-png' && (state.readonly || state.localSession)) {
    showToast('4K PNG 渲染需本机 Chromium 引擎，请按 Ctrl+S 保存纯净 HTML，或在本地运行 DomDeck 一键导出 4K');
    return;
  }
  if (state.readonly && !state.localSession) {
    showToast(READONLY_TIP);
    return;
  }
  try {
    if (action === 'new') {
      await syncActiveDraftToServer();
      const res = await api.createSlide(targetName);
      state.slides = res.slides;
      thumbnails.setSlides(state.slides, res.newName);
      await openSlide(res.newName);
      showToast(`已新建空白页：${res.newName}`);
    } else if (action === 'duplicate') {
      if (targetName === state.activeSlide) await syncActiveDraftToServer();
      const res = await api.duplicateSlide(targetName);
      state.slides = res.slides;
      thumbnails.setSlides(state.slides, res.newName);
      await openSlide(res.newName);
      showToast(`已复制生成新页面：${res.newName}`);
    } else if (action === 'rename') {
      const nextRaw = prompt('请输入新的幻灯片文件名（自动补全 .html）：', targetName);
      if (!nextRaw || nextRaw.trim() === targetName) return;
      if (targetName === state.activeSlide) await syncActiveDraftToServer();
      const res = await api.renameSlide(targetName, nextRaw.trim());
      if (state.dirtySlides.has(targetName)) {
        state.dirtySlides.delete(targetName);
        state.dirtySlides.add(res.newName);
      }
      state.slides = res.slides;
      const nextActive = state.activeSlide === targetName ? res.newName : state.activeSlide;
      thumbnails.setSlides(state.slides, nextActive);
      if (state.activeSlide === targetName) {
        state.activeSlide = res.newName;
        document.getElementById('status-slide').textContent = res.newName;
      }
      updateSaveIndicator();
      showToast(`已重命名为 ${res.newName}`);
    } else if (action === 'move-up' && idx > 0) {
      const names = state.slides.map((x) => x.name);
      [names[idx - 1], names[idx]] = [names[idx], names[idx - 1]];
      await thumbnails.reorderByNames(names);
    } else if (action === 'move-down' && idx < state.slides.length - 1) {
      const names = state.slides.map((x) => x.name);
      [names[idx], names[idx + 1]] = [names[idx + 1], names[idx]];
      await thumbnails.reorderByNames(names);
    } else if (action === 'export-png') {
      if (targetName === state.activeSlide) await syncActiveDraftToServer();
      showToast(`正在导出 ${targetName} 为 4K PNG...`);
      const res = await api.exportPng(targetName);
      showToast(`4K PNG 导出成功：${res.outputPath}`);
    } else if (action === 'discard') {
      if (!confirm(`确定放弃 ${targetName} 的所有未保存修改，恢复到磁盘原稿吗？`)) return;
      const res = await api.discardDraft(targetName);
      state.dirtySlides.delete(targetName);
      state.slides = res.slides;
      thumbnails.setSlideDirty(targetName, false);
      thumbnails.refreshThumbnail(targetName);
      updateSaveIndicator();
      if (targetName === state.activeSlide) {
        await openSlide(targetName);
      }
      showToast(`已放弃 ${targetName} 的未保存修改`);
    } else if (action === 'delete') {
      if (state.slides.length <= 1) return;
      if (!confirm(`确定删除幻灯片 ${targetName} 吗？\n（文件将安全移入目录 .trash/ 回收站，不会永久销毁）`)) return;
      const res = await api.deleteSlide(targetName);
      state.dirtySlides.delete(targetName);
      state.slides = res.slides;
      updateSaveIndicator();
      const nextActive =
        state.activeSlide === targetName
          ? (state.slides[Math.min(idx, state.slides.length - 1)]?.name || '')
          : state.activeSlide;
      thumbnails.setSlides(state.slides, nextActive);
      if (state.activeSlide === targetName && nextActive) {
        await openSlide(nextActive);
      }
      showToast(`已将 ${targetName} 移入 .trash/`);
    }
  } catch (err) {
    showToast(`操作失败: ${err.message}`, true);
  }
}

const thumbnails = new ThumbnailManager({
  showToast,
  onSlidesUpdated: (slides) => {
    state.slides = slides;
  },
  onBeforeReorder: async () => {
    if (state.readonly && !state.localSession) {
      throw new Error(READONLY_TIP);
    }
    await syncActiveDraftToServer();
  },
  onContextAction: handleSlideContextAction,
  onSelectSlide: async (name) => {
    if (state.switching || name === state.activeSlide) return;
    state.switching = true;
    try {
      await syncActiveDraftToServer();
      await openSlide(name);
    } catch (err) {
      showToast(`切换页面失败: ${err.message}`, true);
    } finally {
      state.switching = false;
    }
  },
});

async function openSlide(name) {
  try {
    document.getElementById('status-slide').textContent = `加载中: ${name}`;
    thumbnails.setActive(name);
    if (state.localSession) {
      const preview = await state.localSession.getSlidePreview(name);
      await canvas.loadSlide(name, preview);
    } else {
      await canvas.loadSlide(name);
    }
    state.activeSlide = name;
    document.getElementById('status-slide').textContent = name;
    dragResize.attachIframePointer(canvas.win);
    history.reset(canvas.slideRoot);
  } catch (err) {
    showToast(`打开幻灯片失败: ${err.message}`, true);
  }
}

async function openDeckPath(path) {
  if (state.dirtySlides.size > 0) {
    const saveFirst = confirm(
      `当前整套 PPT 有 ${state.dirtySlides.size} 页未保存修改。\n点击「确定」先保存全部再切换目录；点击「取消」放弃未保存修改直接切换。`
    );
    if (saveFirst) {
      const ok = await saveAllSlides();
      if (!ok) return;
    }
  }
  try {
    const res = await api.openDeck(path);
    state.deckDir = res.deckDir;
    state.slides = res.slides || [];
    state.dirtySlides.clear();
    updateSaveIndicator();
    document.getElementById('status-deck').textContent = state.deckDir;
    document.getElementById('path-input').value = state.deckDir;
    thumbnails.setSlides(state.slides, res.activeSlide || '');
    if (res.activeSlide) {
      await openSlide(res.activeSlide);
    }
    showToast(`已打开目录，共 ${state.slides.length} 页幻灯片`);
  } catch (err) {
    showToast(err.message, true);
  }
}

async function saveAllSlides() {
  if (state.readonly && !state.localSession) {
    showToast(READONLY_TIP);
    return false;
  }
  if (state.switching || !state.activeSlide || !canvas.doc) return false;
  try {
    canvas.stopTextEdit();
    history.flush(canvas.slideRoot);

    const extraDrafts = {};
    if (state.dirtySlides.has(state.activeSlide) || state.dirtySlides.size === 0) {
      extraDrafts[state.activeSlide] = serializeCleanHtml(canvas.doc);
    }

    const res = await api.saveAll(extraDrafts);
    const savedList = res.saved || [];
    for (const sName of savedList) {
      state.dirtySlides.delete(sName);
      thumbnails.setSlideDirty(sName, false);
      thumbnails.refreshThumbnail(sName);
    }
    updateSaveIndicator();

    if (res.mode === 'idb') {
      showToast(res.downloaded ? `已保存并下载 ${res.downloaded}（零云端存储）` : '已保存至本机浏览器工作区');
    } else {
      const backupNote = res.backedUp?.length ? `（${res.backedUp.length} 页原稿已自动备份至 .backup/）` : '';
      showToast(`已保存整套 PPT（共写入 ${savedList.length} 页）${backupNote}`);
    }
    return true;
  } catch (err) {
    showToast(`保存失败: ${err.message}`, true);
    return false;
  }
}

function bindToolbar() {
  initCanvasContextMenu();
  initTextMiniBar();

  let bypassBeforeUnload = false;
  const navigateWithDraftSync = (href) => async (e) => {
    if (state.dirtySlides.size > 0) {
      e.preventDefault();
      try { await syncActiveDraftToServer(); } catch {}
      bypassBeforeUnload = true;
      window.location.href = href;
    }
  };
  document.getElementById('btn-back-projects')?.addEventListener('click', navigateWithDraftSync('/projects'));
  document.getElementById('btn-back-home')?.addEventListener('click', navigateWithDraftSync('/'));

  const localFolderInp = document.createElement('input');
  localFolderInp.type = 'file';
  localFolderInp.multiple = true;
  localFolderInp.setAttribute('webkitdirectory', '');
  localFolderInp.setAttribute('directory', '');
  localFolderInp.style.display = 'none';
  document.body.appendChild(localFolderInp);
  localFolderInp.addEventListener('change', async () => {
    const files = localFolderInp.files;
    if (!files || !files.length) return;
    try {
      const meta = await importLocalFolderFiles(files);
      window.location.href = `/editor?local=${encodeURIComponent(meta.id)}`;
    } catch (err) {
      showToast(err.message || '打开本地文件夹失败', true);
    } finally {
      localFolderInp.value = '';
    }
  });

  document.getElementById('btn-open-folder').addEventListener('click', async () => {
    if (state.readonly || state.localSession) {
      if (canUseFSA()) {
        try {
          const meta = await importLocalFolderFSA();
          window.location.href = `/editor?local=${encodeURIComponent(meta.id)}`;
        } catch (err) {
          if (err?.name !== 'AbortError') showToast(err.message || '打开本地文件夹失败', true);
        }
      } else {
        localFolderInp.click();
      }
      return;
    }
    const res = await api.browse('folder');
    if (res.path) await openDeckPath(res.path);
  });
  document.getElementById('btn-open-file').addEventListener('click', async () => {
    if (state.readonly || state.localSession) {
      document.getElementById('btn-open-folder').click();
      return;
    }
    const res = await api.browse('file');
    if (res.path) await openDeckPath(res.path);
  });

  const pathBar = document.getElementById('path-bar');
  const pathInp = document.getElementById('path-input');
  document.getElementById('btn-path-toggle').addEventListener('click', () => {
    if (state.readonly || state.localSession) {
      document.getElementById('btn-open-folder').click();
      return;
    }
    pathBar.classList.toggle('hidden');
    if (!pathBar.classList.contains('hidden')) pathInp.focus();
  });
  document.getElementById('btn-path-close').addEventListener('click', () => pathBar.classList.add('hidden'));
  document.getElementById('btn-path-go').addEventListener('click', () => {
    if (pathInp.value.trim()) {
      openDeckPath(pathInp.value.trim());
      pathBar.classList.add('hidden');
    }
  });
  pathInp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && pathInp.value.trim()) {
      openDeckPath(pathInp.value.trim());
      pathBar.classList.add('hidden');
    }
  });

  document.getElementById('btn-save').addEventListener('click', saveAllSlides);
  document.getElementById('btn-undo').addEventListener('click', () => {
    canvas.stopTextEdit();
    history.undo(canvas.slideRoot);
  });
  document.getElementById('btn-redo').addEventListener('click', () => {
    canvas.stopTextEdit();
    history.redo(canvas.slideRoot);
  });

  document.getElementById('btn-add-text').addEventListener('click', () => factory.insertText());
  const addImgInp = document.getElementById('file-add-image');
  document.getElementById('btn-add-image').addEventListener('click', () => addImgInp.click());
  addImgInp.addEventListener('change', async () => {
    const f = addImgInp.files?.[0];
    if (f) await factory.insertImageFromFile(f);
    addImgInp.value = '';
  });

  const shapesMenu = document.getElementById('shapes-dropdown');
  document.getElementById('btn-shapes-menu').addEventListener('click', (e) => {
    e.stopPropagation();
    shapesMenu.classList.toggle('hidden');
  });
  shapesMenu.querySelectorAll('.sg-item').forEach((item) => {
    item.addEventListener('click', () => {
      factory.insertShape(item.dataset.shape);
      shapesMenu.classList.add('hidden');
    });
  });
  window.addEventListener('click', () => shapesMenu.classList.add('hidden'));

  // Left pane: New slide & Duplicate slide
  const newBtn = document.getElementById('btn-new-slide');
  newBtn?.addEventListener('click', async () => {
    if (newBtn.disabled) return;
    newBtn.disabled = true;
    try {
      await handleSlideContextAction('new', { name: state.activeSlide }, 0);
    } finally {
      newBtn.disabled = false;
    }
  });

  const dupBtn = document.getElementById('btn-dup-slide');
  dupBtn.addEventListener('click', async () => {
    if (!state.activeSlide || dupBtn.disabled) return;
    dupBtn.disabled = true;
    try {
      await handleSlideContextAction('duplicate', { name: state.activeSlide }, 0);
    } finally {
      dupBtn.disabled = false;
    }
  });

  // Lock Background
  document.getElementById('btn-lock-bg').addEventListener('click', () => {
    const locked = layers.lockBackgroundAndHeader();
    showToast(locked ? '已锁定底层背景图与雾层（顶栏仍可自由编辑）' : '已解锁背景图，点击空白处可直接点选修改');
  });
  document.getElementById('btn-layers-lock-bg').addEventListener('click', () => {
    layers.lockBackgroundAndHeader(true);
    showToast('已锁定底层背景图与雾层');
  });
  document.getElementById('btn-layers-unlock-all').addEventListener('click', () => {
    layers.unlockAll();
    showToast('已解锁所有图层');
  });
  document.getElementById('btn-layers-refresh').addEventListener('click', () => layers.render());

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.tab-panel').forEach((p) =>
        p.classList.toggle('active', p.id === `panel-${btn.dataset.tab}`)
      );
    });
  });

  // Zoom controls (automatically centers selected element when zooming!)
  document.getElementById('btn-zoom-in').addEventListener('click', () => canvas.setZoom(canvas.zoom + 0.2));
  document.getElementById('btn-zoom-out').addEventListener('click', () => canvas.setZoom(canvas.zoom - 0.2));
  document.getElementById('btn-zoom-fit').addEventListener('click', () => canvas.fitToWindow());
  document.getElementById('zoom-select').addEventListener('change', (e) => {
    if (e.target.value === 'fit') canvas.fitToWindow();
    else canvas.setZoom(parseFloat(e.target.value), false);
  });

  // Export
  document.getElementById('btn-export-png').addEventListener('click', async () => {
    if (state.readonly || state.localSession) {
      showToast('4K PNG 渲染需本机 Chromium 引擎，请按 Ctrl+S 保存纯净 HTML，或在本地运行 DomDeck 一键导出 4K');
      return;
    }
    if (!state.activeSlide) return;
    try {
      await syncActiveDraftToServer();
      showToast('正在渲染 4K PNG (3840×2160)...');
      const res = await api.exportPng(state.activeSlide);
      showToast(`4K PNG 导出成功：${res.outputPath}`);
    } catch (err) {
      showToast(`导出 4K PNG 失败: ${err.message}`, true);
    }
  });
  document.getElementById('btn-export-pptx').addEventListener('click', async () => {
    if (state.readonly || state.localSession) {
      showToast('4K PPTX 渲染需本机 Chromium 引擎，请按 Ctrl+S 保存纯净 HTML/ZIP，或在本地运行 DomDeck 一键导出 4K');
      return;
    }
    if (!state.slides.length) return;
    try {
      await syncActiveDraftToServer();
      showToast(`正在批量渲染 ${state.slides.length} 页 4K 整图并打包 .pptx...`);
      const res = await api.exportPptx();
      showToast(`4K PPTX 导出成功（${res.slideCount}页）：${res.outputPath}`);
    } catch (err) {
      showToast(`导出 4K PPTX 失败: ${err.message}`, true);
    }
  });

  // Theme toggle (Day / Night mode, persisted in localStorage)
  const themeBtn = document.getElementById('btn-theme-toggle');
  const applyTheme = (mode) => {
    const isLight = mode === 'light';
    if (isLight) document.documentElement.setAttribute('data-theme', 'light');
    else document.documentElement.removeAttribute('data-theme');
    if (themeBtn) {
      themeBtn.innerHTML = isLight
        ? '<span class="ico">🌙</span><span>暗黑</span>'
        : '<span class="ico">☀️</span><span>白天</span>';
    }
    try { localStorage.setItem('sf_theme', isLight ? 'light' : 'dark'); } catch {}
  };
  try {
    applyTheme(localStorage.getItem('sf_theme') || 'dark');
  } catch {
    applyTheme('dark');
  }
  themeBtn?.addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
    applyTheme(cur === 'light' ? 'dark' : 'light');
  });

  window.addEventListener('beforeunload', (e) => {
    if (!bypassBeforeUnload && (!state.readonly || state.localSession) && state.dirtySlides.size > 0) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
  window.addEventListener('pagehide', () => {
    state.localSession?.dispose();
  });

  // Global keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    const activeTag = document.activeElement?.tagName?.toLowerCase();
    const typingInPanel = ['input', 'textarea', 'select'].includes(activeTag);

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      saveAllSlides();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key === '0') {
      e.preventDefault();
      canvas.fitToWindow();
      return;
    }

    if (e.key === 'Escape') {
      if (canvas.editingTextEl) canvas.stopTextEdit();
      else if (canvas.cropMode) canvas.setCropMode(false);
      else if (canvas.focalMode) canvas.setFocalMode(false);
      else canvas.select(null);
      return;
    }

    if (e.key === 'Enter' && canvas.cropMode) {
      e.preventDefault();
      canvas.setCropMode(false);
      return;
    }

    if (typingInPanel || canvas.editingTextEl) return;

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'g') {
      e.preventDefault();
      if (e.shiftKey) {
        if (canvas.selectedEl?.classList?.contains('dd-group')) {
          const res = layers.ungroupElement(canvas.selectedEl);
          if (res.ok) {
            canvas.selectMultiple(res.children);
            showToast(`已取消组合，释放 ${res.children.length} 个子元素`);
          }
        }
      } else if (canvas.selectedEls.length >= 2) {
        const res = layers.groupElements(canvas.selectedEls);
        if (res.ok) {
          canvas.select(res.groupEl);
          showToast('已创建组合 (Ctrl+Shift+G 可取消组合)');
        } else {
          showToast(res.error || '无法创建组合', true);
        }
      }
      return;
    }

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) history.redo(canvas.slideRoot);
      else history.undo(canvas.slideRoot);
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      history.redo(canvas.slideRoot);
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      duplicateSelectedElements();
      return;
    }

    if (e.code === 'Space') {
      e.preventDefault();
      canvas.setSpacePan(true);
      return;
    }

    if (e.key === 'Escape') {
      if (canvas.focalMode) canvas.setFocalMode(false);
      else canvas.select(null);
      return;
    }

    if (canvas.selectedEls.length) {
      const step = e.shiftKey ? 10 : 1;
      if (e.key === 'ArrowLeft') { e.preventDefault(); dragResize.nudge(canvas.selectedEls, -step, 0); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); dragResize.nudge(canvas.selectedEls, step, 0); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); dragResize.nudge(canvas.selectedEls, 0, -step); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); dragResize.nudge(canvas.selectedEls, 0, step); }
      else if (e.key === 'Delete' || e.key === 'Backspace') {
        const targets = canvas.selectedEls.filter((el) => !layers.isLocked(el) && el !== canvas.slideRoot);
        if (targets.length) {
          e.preventDefault();
          canvas.select(null);
          targets.forEach((t) => t.remove());
          layers.render();
          onMutate('delete');
        }
      }
    }
  });

  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') canvas.setSpacePan(false);
  });
}

function showFsaPermissionOverlay(projectName, onGrant) {
  const ov = document.createElement('div');
  ov.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(15,23,42,0.72);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;';
  ov.innerHTML = `
    <div style="background:var(--panel-bg,#1e293b);color:var(--text,#f8fafc);border:1px solid var(--border,#334155);border-radius:14px;padding:28px 32px;max-width:400px;text-align:center;box-shadow:0 24px 60px rgba(0,0,0,0.4);">
      <div style="font-size:17px;font-weight:700;margin-bottom:8px;">需要重新授权本地文件夹</div>
      <div class="fsa-desc" style="font-size:13px;opacity:0.78;line-height:1.6;margin-bottom:20px;"></div>
      <div style="display:flex;gap:10px;justify-content:center;">
        <button id="btn-fsa-back" style="padding:8px 16px;border-radius:8px;border:1px solid var(--border,#475569);background:transparent;color:inherit;cursor:pointer;">返回项目中心</button>
        <button id="btn-fsa-grant" style="padding:8px 18px;border-radius:8px;border:none;background:#2563eb;color:#fff;font-weight:600;cursor:pointer;">授权并打开</button>
      </div>
    </div>
  `;
  ov.querySelector('.fsa-desc').textContent = `浏览器刷新后需您再次确认对本机文件夹「${projectName}」的读写权限（数据全程不上传云端）。`;
  document.body.appendChild(ov);
  ov.querySelector('#btn-fsa-back').addEventListener('click', () => { window.location.href = '/projects'; });
  ov.querySelector('#btn-fsa-grant').addEventListener('click', async () => {
    try {
      const ok = await onGrant();
      if (ok) ov.remove();
    } catch (err) {
      showToast(err?.message || '打开本机文件夹失败', true);
    }
  });
}

async function bootLocalWorkspace(localId) {
  const meta = await getLocalProject(localId);
  if (!meta) {
    showToast('未找到该本机项目记录，请从项目中心重新导入', true);
    return false;
  }

  const startSession = async () => {
    const session = new LocalDeckSession(meta);
    await session.init();
    state.localSession = session;
    api.setLocalDriver(session);
    thumbnails.setSlideSrcdocProvider((slideName) => session.getSlidePreview(slideName));

    state.deckDir = `${meta.name}（${meta.mode === 'fsa' ? '本机直写' : '本机存储'}）`;
    state.slides = session.slides || [];
    state.dirtySlides.clear();
    for (const s of state.slides) {
      if (s.dirty) state.dirtySlides.add(s.name);
    }
    updateSaveIndicator();
    document.getElementById('status-deck').textContent = state.deckDir;
    document.getElementById('path-input').value = meta.name;
    thumbnails.setSlides(state.slides, state.slides[0]?.name || '');
    if (state.slides.length) {
      await openSlide(state.slides[0].name);
    } else {
      showToast('该项目一级目录下暂无 .html 文件，点击左侧「+ 新建空白页」即可开始');
    }
    return true;
  };

  if (meta.mode === 'fsa') {
    const perm = await queryDirPermission(meta.dirHandle, 'readwrite');
    if (perm !== 'granted') {
      showFsaPermissionOverlay(meta.name, async () => {
        const res = await requestDirPermission(meta.dirHandle, 'readwrite');
        if (res !== 'granted') {
          showToast('未授予读写权限，无法打开本机文件夹', true);
          return false;
        }
        await startSession();
        return true;
      });
      return true;
    }
  }

  await startSession();
  return true;
}

async function boot() {
  bindToolbar();
  try {
    const params = new URLSearchParams(window.location.search);
    const localId = params.get('local');
    const reqProjId = params.get('project');

    if (!localId && reqProjId) {
      try { await api.openProjectById(reqProjId); } catch {}
    }

    const cfg = await api.getConfig();
    state.readonly = Boolean(cfg.readonly);
    if (cfg.fontCatalog) {
      inspector.populateFontCatalog(cfg.fontCatalog);
    }

    if (localId) {
      const ok = await bootLocalWorkspace(localId);
      if (ok) return;
    }

    if (cfg.deckDir) {
      state.deckDir = cfg.deckDir;
      state.slides = cfg.slides || [];
      state.dirtySlides.clear();
      for (const s of state.slides) {
        if (s.dirty) state.dirtySlides.add(s.name);
      }
      updateSaveIndicator();
      document.getElementById('status-deck').textContent = state.deckDir;
      document.getElementById('path-input').value = state.deckDir;
      thumbnails.setSlides(state.slides, state.slides[0]?.name || '');
      if (state.slides.length) {
        await openSlide(state.slides[0].name);
      }
      if (state.dirtySlides.size > 0) {
        showToast(`已恢复 ${state.dirtySlides.size} 页未保存草稿，按 Ctrl+S 可一键保存全部`);
      }
    }
  } catch (err) {
    showToast(`初始化失败: ${err.message}`, true);
  }
}

boot();
