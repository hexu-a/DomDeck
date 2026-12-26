// Phase 2: Undo / Redo History Manager (Ctrl+Z / Ctrl+Y)
// Stores clean innerHTML snapshots of .slide root (stripping transient contenteditable/spellcheck)
// and flushes pending debounced edits before undo/redo to avoid race conditions.

const MAX_HISTORY = 60;

function captureCleanInnerHtml(slideRoot) {
  const clone = slideRoot.cloneNode(true);
  for (const el of clone.querySelectorAll('[contenteditable], [spellcheck]')) {
    el.removeAttribute('contenteditable');
    el.removeAttribute('spellcheck');
  }
  return clone.innerHTML;
}

export class HistoryManager {
  constructor({ onChange }) {
    this.onChange = onChange;
    this.stack = [];
    this.index = -1;
    this._timer = null;
    this._pendingRoot = null;
  }

  reset(slideRoot) {
    clearTimeout(this._timer);
    this._timer = null;
    this._pendingRoot = null;
    if (!slideRoot) {
      this.stack = [];
      this.index = -1;
    } else {
      this.stack = [captureCleanInnerHtml(slideRoot)];
      this.index = 0;
    }
    this._updateButtons();
  }

  _commit(slideRoot) {
    if (!slideRoot) return;
    const snap = captureCleanInnerHtml(slideRoot);
    if (this.stack[this.index] === snap) return;
    this.stack = this.stack.slice(0, this.index + 1);
    this.stack.push(snap);
    if (this.stack.length > MAX_HISTORY) {
      this.stack.shift();
    } else {
      this.index++;
    }
    this._updateButtons();
  }

  flush(slideRoot) {
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
      this._commit(slideRoot || this._pendingRoot);
      this._pendingRoot = null;
    }
  }

  push(slideRoot, { debounce = false } = {}) {
    if (!slideRoot) return;
    clearTimeout(this._timer);
    this._timer = null;
    if (debounce) {
      this._pendingRoot = slideRoot;
      this._timer = setTimeout(() => {
        this._timer = null;
        this._pendingRoot = null;
        this._commit(slideRoot);
      }, 320);
      this._updateButtons();
    } else {
      this._pendingRoot = null;
      this._commit(slideRoot);
    }
  }

  canUndo() {
    return this.index > 0 || this._timer !== null;
  }

  canRedo() {
    return this.index >= 0 && this.index < this.stack.length - 1;
  }

  undo(slideRoot) {
    if (!slideRoot) return false;
    // Flush any pending debounced edit first so Ctrl+Z undoes THAT edit instead of skipping it!
    this.flush(slideRoot);
    if (this.index <= 0) return false;
    this.index--;
    slideRoot.innerHTML = this.stack[this.index];
    this._updateButtons();
    this.onChange?.('undo');
    return true;
  }

  redo(slideRoot) {
    if (!slideRoot) return false;
    clearTimeout(this._timer);
    this._timer = null;
    this._pendingRoot = null;
    if (!this.canRedo()) return false;
    this.index++;
    slideRoot.innerHTML = this.stack[this.index];
    this._updateButtons();
    this.onChange?.('redo');
    return true;
  }

  _updateButtons() {
    const btnUndo = document.getElementById('btn-undo');
    const btnRedo = document.getElementById('btn-redo');
    if (btnUndo) btnUndo.disabled = !this.canUndo();
    if (btnRedo) btnRedo.disabled = !this.canRedo();
  }
}
