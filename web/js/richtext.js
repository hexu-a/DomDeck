// Clean Inline Rich-Text Range Engine (zero execCommand, zero messy nested spans)
// Supports partial-text color, multi-stop gradient, font-family, font-size, font-weight,
// font-style, letter-spacing, text-stroke, text-shadow, and clearing inline formatting.

const INLINE_TAGS = new Set(['span', 'strong', 'em', 'b', 'i', 'u', 'mark', 'small', 'sub', 'sup']);

/** Compute character offsets { start, end } of a Range relative to all Text nodes inside `root`. */
export function getSelectionOffsets(root, range) {
  if (!root || !range || !root.contains(range.startContainer) || !root.contains(range.endContainer)) {
    return null;
  }
  const doc = root.ownerDocument;
  const preStart = doc.createRange();
  preStart.selectNodeContents(root);
  preStart.setEnd(range.startContainer, range.startOffset);
  const start = preStart.toString().length;

  const preEnd = doc.createRange();
  preEnd.selectNodeContents(root);
  preEnd.setEnd(range.endContainer, range.endOffset);
  const end = preEnd.toString().length;

  return { start: Math.min(start, end), end: Math.max(start, end) };
}

/** Build a live Range inside `root` from character offsets { start, end }. */
export function createRangeFromOffsets(root, offsets) {
  if (!root || !offsets) return null;
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, doc.defaultView.NodeFilter.SHOW_TEXT);
  let pos = 0;
  let startNode = null, startOff = 0;
  let endNode = null, endOff = 0;

  let node;
  while ((node = walker.nextNode())) {
    const len = node.nodeValue.length;
    if (!startNode && pos + len >= offsets.start) {
      startNode = node;
      startOff = Math.max(0, offsets.start - pos);
    }
    if (!endNode && pos + len >= offsets.end) {
      endNode = node;
      endOff = Math.max(0, offsets.end - pos);
      break;
    }
    pos += len;
  }

  if (!startNode || !endNode) return null;
  const r = doc.createRange();
  r.setStart(startNode, startOff);
  r.setEnd(endNode, endOff);
  return r;
}

/** Restore the browser Selection inside `root` from character offsets. */
export function restoreSelectionFromOffsets(root, offsets) {
  const r = createRangeFromOffsets(root, offsets);
  if (!r) return null;
  const sel = root.ownerDocument?.defaultView?.getSelection?.();
  if (sel) {
    sel.removeAllRanges();
    sel.addRange(r);
  }
  return r;
}

/** Get the computed style & element at the start of the active text selection. */
export function getRangeSampleElement(root, offsets) {
  const r = createRangeFromOffsets(root, offsets);
  if (!r) return root;
  let node = r.startContainer;
  if (node.nodeType === 3) {
    // If startOffset is at very end of a text node, prefer next node inside range if available
    if (r.startOffset >= node.nodeValue.length && !r.collapsed) {
      const doc = root.ownerDocument;
      const walker = doc.createTreeWalker(root, doc.defaultView.NodeFilter.SHOW_TEXT);
      walker.currentNode = node;
      const next = walker.nextNode();
      if (next) node = next;
    }
    return node.parentElement || root;
  }
  return node instanceof root.ownerDocument.defaultView.Element ? node : root;
}

function applyStyleProps(el, styleSpec) {
  for (const [k, v] of Object.entries(styleSpec)) {
    if (v === null || v === undefined) continue;
    el.style[k] = v;
  }
}

/**
 * Horizontally split an inline ancestor element `parent` around direct child `targetNode`
 * so `targetNode` gets its own flat sibling clone of `parent` (no nested <span><span>!).
 */
function isolateInlineParentAround(parent, targetNode) {
  const doc = parent.ownerDocument;
  const children = Array.from(parent.childNodes);
  const idx = children.indexOf(targetNode);
  if (idx < 0) return parent;

  const beforeNodes = children.slice(0, idx).filter((n) => n.nodeType !== 3 || n.nodeValue.length > 0);
  const afterNodes = children.slice(idx + 1).filter((n) => n.nodeType !== 3 || n.nodeValue.length > 0);

  if (beforeNodes.length === 0 && afterNodes.length === 0) {
    return parent;
  }

  const grand = parent.parentNode;
  if (beforeNodes.length > 0) {
    const beforeClone = parent.cloneNode(false);
    beforeNodes.forEach((n) => beforeClone.appendChild(n));
    grand.insertBefore(beforeClone, parent);
  }

  const midClone = parent.cloneNode(false);
  midClone.appendChild(targetNode);
  grand.insertBefore(midClone, parent);

  if (afterNodes.length > 0) {
    const afterClone = parent.cloneNode(false);
    afterNodes.forEach((n) => afterClone.appendChild(n));
    grand.insertBefore(afterClone, parent);
  }

  parent.remove();
  return midClone;
}

/** Merge adjacent identical inline <span> siblings and unwrap empty anonymous <span>s. */
function normalizeInlineSpans(root) {
  const unwrapEmpty = (container) => {
    for (const child of Array.from(container.children)) {
      const tag = child.tagName.toLowerCase();
      if (INLINE_TAGS.has(tag)) {
        unwrapEmpty(child);
        if (
          tag === 'span' &&
          !child.className &&
          !child.id &&
          !(child.getAttribute('style') || '').trim()
        ) {
          while (child.firstChild) container.insertBefore(child.firstChild, child);
          child.remove();
        }
      }
    }
  };
  unwrapEmpty(root);

  // Merge adjacent identical <span> siblings
  let changed = true;
  while (changed) {
    changed = false;
    const nodes = Array.from(root.childNodes);
    for (let i = 0; i < nodes.length - 1; i++) {
      const a = nodes[i];
      const b = nodes[i + 1];
      if (
        a.nodeType === 1 &&
        b.nodeType === 1 &&
        a.tagName === b.tagName &&
        INLINE_TAGS.has(a.tagName.toLowerCase()) &&
        a.className === b.className &&
        (a.getAttribute('style') || '').trim() === (b.getAttribute('style') || '').trim() &&
        !a.id &&
        !b.id
      ) {
        while (b.firstChild) a.appendChild(b.firstChild);
        b.remove();
        changed = true;
        break;
      }
    }
  }
  root.normalize();
}

/**
 * Apply inline CSS properties cleanly to ONLY the selected character range inside `root`.
 * Handles cross-<span> selections, preserves parent classes like `.hl` on untouched text,
 * avoids nested spans, and restores the selection afterward!
 */
export function applyStyleToRange(root, offsets, styleSpec) {
  if (!root || !offsets || offsets.end <= offsets.start) return false;
  const doc = root.ownerDocument;
  const range = createRangeFromOffsets(root, offsets);
  if (!range || range.collapsed) return false;

  // 1. Split end boundary first, then start boundary so offsets remain valid
  let startNode = range.startContainer;
  let startOff = range.startOffset;
  let endNode = range.endContainer;
  let endOff = range.endOffset;

  if (endNode.nodeType === 3 && endOff > 0 && endOff < endNode.nodeValue.length) {
    endNode.splitText(endOff);
  }
  if (startNode.nodeType === 3 && startOff > 0 && startOff < startNode.nodeValue.length) {
    const mid = startNode.splitText(startOff);
    if (endNode === startNode) {
      endNode = mid;
      endOff = endOff - startOff;
    }
    startNode = mid;
    startOff = 0;
  }

  // Re-acquire exact text nodes within [offsets.start, offsets.end]
  const walker = doc.createTreeWalker(root, doc.defaultView.NodeFilter.SHOW_TEXT);
  const targets = [];
  let pos = 0;
  let tn;
  while ((tn = walker.nextNode())) {
    const len = tn.nodeValue.length;
    if (len > 0 && pos >= offsets.start && pos + len <= offsets.end) {
      targets.push(tn);
    }
    pos += len;
  }
  if (!targets.length) return false;

  // 2. Apply style flatly to each text node
  for (const textNode of targets) {
    const p = textNode.parentElement;
    if (p && p !== root && INLINE_TAGS.has(p.tagName.toLowerCase())) {
      const flatEl = isolateInlineParentAround(p, textNode);
      applyStyleProps(flatEl, styleSpec);
    } else {
      const span = doc.createElement('span');
      applyStyleProps(span, styleSpec);
      textNode.parentNode.insertBefore(span, textNode);
      span.appendChild(textNode);
    }
  }

  // 3. Clean up & restore selection
  normalizeInlineSpans(root);
  restoreSelectionFromOffsets(root, offsets);
  return true;
}

/** Clear inline formatting (color, gradient, font, weight, italic, stroke, shadow) in selected range. */
export function clearFormattingInRange(root, offsets) {
  if (!root || !offsets || offsets.end <= offsets.start) return false;
  const doc = root.ownerDocument;
  const range = createRangeFromOffsets(root, offsets);
  if (!range || range.collapsed) return false;

  if (range.endContainer.nodeType === 3 && range.endOffset > 0 && range.endOffset < range.endContainer.nodeValue.length) {
    range.endContainer.splitText(range.endOffset);
  }
  if (range.startContainer.nodeType === 3 && range.startOffset > 0 && range.startOffset < range.startContainer.nodeValue.length) {
    range.startContainer.splitText(range.startOffset);
  }

  const walker = doc.createTreeWalker(root, doc.defaultView.NodeFilter.SHOW_TEXT);
  const targets = [];
  let pos = 0;
  let tn;
  while ((tn = walker.nextNode())) {
    const len = tn.nodeValue.length;
    if (len > 0 && pos >= offsets.start && pos + len <= offsets.end) targets.push(tn);
    pos += len;
  }

  for (const textNode of targets) {
    const p = textNode.parentElement;
    if (p && p !== root && INLINE_TAGS.has(p.tagName.toLowerCase())) {
      const flatEl = isolateInlineParentAround(p, textNode);
      // Unwrap completely so text inherits root's base style
      while (flatEl.firstChild) flatEl.parentNode.insertBefore(flatEl.firstChild, flatEl);
      flatEl.remove();
    }
  }

  normalizeInlineSpans(root);
  restoreSelectionFromOffsets(root, offsets);
  return true;
}
