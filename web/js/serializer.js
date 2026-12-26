// Clean HTML serializer — strips any editor-injected nodes/attributes and preserves
// original DOCTYPE, <head>, <style>, comments, SVG namespaces, and relative paths.

export function serializeCleanHtml(doc, { keepShapeMeta = false } = {}) {
  const clone = doc.documentElement.cloneNode(true);

  // Remove any editor-injected elements (e.g., preview font stylesheet link)
  for (const injected of clone.querySelectorAll('[data-sf-injected]')) {
    injected.remove();
  }

  // Strip transient editing attributes on <html> and all descendants
  const cleanNode = (el) => {
    if (el.hasAttribute('contenteditable')) el.removeAttribute('contenteditable');
    if (el.hasAttribute('spellcheck')) el.removeAttribute('spellcheck');

    for (const attr of Array.from(el.attributes)) {
      if (attr.name.startsWith('data-sf-')) {
        if (keepShapeMeta && attr.name === 'data-sf-shape') continue;
        el.removeAttribute(attr.name);
      }
    }

    if (el.hasAttribute('style') && !el.getAttribute('style').trim()) {
      el.removeAttribute('style');
    }
  };

  cleanNode(clone);
  for (const el of clone.querySelectorAll('*')) {
    cleanNode(el);
  }

  // Reconstruct DOCTYPE
  let doctype = '<!DOCTYPE html>';
  if (doc.doctype) {
    doctype = `<!DOCTYPE ${doc.doctype.name}>`;
  }

  return `${doctype}\n${clone.outerHTML}`;
}
