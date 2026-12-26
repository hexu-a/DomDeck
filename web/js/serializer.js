// Clean HTML serializer — strips any editor-injected nodes/attributes, restores
// lossless security neutralizations & local-mode blob URLs back to clean relative paths,
// and preserves original DOCTYPE, <head>, <style>, comments, and SVG namespaces.

function restoreUrlsInText(text, reverseMap) {
  if (!text || !reverseMap || !reverseMap.size) return text;
  let out = text;
  for (const [mappedUrl, origUrl] of reverseMap.entries()) {
    if (mappedUrl && out.includes(mappedUrl)) {
      out = out.split(mappedUrl).join(origUrl);
    }
  }
  return out;
}

export function serializeCleanHtml(doc, { keepShapeMeta = false, reverseMap = null } = {}) {
  const map = reverseMap || doc.__sfReverseMap || null;
  const clone = doc.documentElement.cloneNode(true);

  // Remove any editor-injected elements (e.g., preview font stylesheet link)
  for (const injected of clone.querySelectorAll('[data-sf-injected]')) {
    injected.remove();
  }

  // Restore <style> block relative URLs
  if (map && map.size) {
    for (const st of clone.querySelectorAll('style')) {
      if (st.textContent) {
        st.textContent = restoreUrlsInText(st.textContent, map);
      }
    }
  }

  // Restore neutralized attributes & strip transient editing attributes
  const cleanNode = (el) => {
    if (el.hasAttribute('contenteditable')) el.removeAttribute('contenteditable');
    if (el.hasAttribute('spellcheck')) el.removeAttribute('spellcheck');

    // 1. Restore neutralized <script> type
    if (el.tagName.toLowerCase() === 'script' && el.hasAttribute('data-sf-orig-type')) {
      const origType = el.getAttribute('data-sf-orig-type');
      if (origType) el.setAttribute('type', origType);
      else el.removeAttribute('type');
    }

    // 2. Restore neutralized <meta http-equiv="refresh">, <base href>, and nested <iframe srcdoc / sandbox>
    if (el.hasAttribute('data-sf-orig-http-equiv')) {
      el.setAttribute('http-equiv', el.getAttribute('data-sf-orig-http-equiv'));
    }
    if (el.hasAttribute('data-sf-orig-base-href')) {
      el.setAttribute('href', el.getAttribute('data-sf-orig-base-href'));
    }
    if (el.hasAttribute('data-sf-orig-srcdoc')) {
      el.setAttribute('srcdoc', el.getAttribute('data-sf-orig-srcdoc'));
    }
    if (el.hasAttribute('data-sf-orig-sandbox')) {
      const origSb = el.getAttribute('data-sf-orig-sandbox');
      if (origSb === '__NONE__') el.removeAttribute('sandbox');
      else el.setAttribute('sandbox', origSb);
    }

    // 3. Restore neutralized on* inline event handlers
    for (const attr of Array.from(el.attributes)) {
      if (attr.name.startsWith('data-sf-on-')) {
        const origEvent = attr.name.slice('data-sf-on-'.length);
        if (origEvent) el.setAttribute(origEvent, attr.value);
      }
    }

    // 4. Restore relative paths for src / href / xlink:href / poster / data / action / formaction
    const restorePairs = [
      ['data-sf-orig-src', 'src'],
      ['data-sf-orig-href', 'href'],
      ['data-sf-orig-xlink-href', 'xlink:href'],
      ['data-sf-orig-poster', 'poster'],
      ['data-sf-orig-data', 'data'],
      ['data-sf-orig-action', 'action'],
      ['data-sf-orig-formaction', 'formaction'],
    ];
    for (const [origAttr, realAttr] of restorePairs) {
      if (el.hasAttribute(origAttr)) {
        const origVal = el.getAttribute(origAttr);
        const curVal = el.getAttribute(realAttr) || '';
        // Restore if still pointing to blob:, neutralized empty/#, or unchanged preview URL
        if (!curVal || curVal === '#' || curVal.startsWith('blob:') || (map && map.has(curVal))) {
          if (realAttr === 'xlink:href') {
            el.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', origVal);
          } else {
            el.setAttribute(realAttr, origVal);
          }
        }
      } else if (map && map.size && el.hasAttribute(realAttr)) {
        const curVal = el.getAttribute(realAttr);
        if (map.has(curVal)) {
          el.setAttribute(realAttr, map.get(curVal));
        }
      }
    }

    // 5. Restore inline style url(...)
    if (map && map.size && el.hasAttribute('style')) {
      const stVal = el.getAttribute('style');
      if (stVal && (stVal.includes('blob:') || stVal.includes('/assets/fonts/'))) {
        el.setAttribute('style', restoreUrlsInText(stVal, map));
      }
    }

    // 6. Strip all transient data-sf-* attributes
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
