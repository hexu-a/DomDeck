// DomDeck Frontier Landing Interactions (Zero dependencies, 60fps rAF, prefers-reduced-motion aware)
// 1. Global 64px Precision Grid anchored 100% pixel-aligned to #hero-grid-title
// 2. Real 1920x1080 Same-Origin Iframe Sandbox Controller (Move + 8-Handle Resize + Magnetic Snap + Reset, Read-Only)
// 3. 3-Act Sticky Scroll Storytelling hosting real slide_02_engine.html
// 4. 5 Living Micro-Demo Bento Cards (100% Pure Hover Interactions, Zero Buttons)

const REDUCED_MOTION = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || false;
const SUN_SVG = '<svg class="ico" viewBox="0 0 24 24"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>';
const MOON_SVG = '<svg class="ico" viewBox="0 0 24 24"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';

let onThemeChanged = null;

// ===== 1. Theme Sync =====
function initTheme() {
  const themeBtn = document.getElementById('btn-theme');
  if (!themeBtn) return;
  const apply = (mode) => {
    const isLight = mode === 'light';
    if (isLight) document.documentElement.setAttribute('data-theme', 'light');
    else document.documentElement.removeAttribute('data-theme');
    themeBtn.innerHTML = isLight ? MOON_SVG : SUN_SVG;
    themeBtn.title = isLight ? '切换到暗黑模式' : '切换到白天模式';
    try { localStorage.setItem('sf_theme', isLight ? 'light' : 'dark'); } catch {}
    onThemeChanged?.();
  };
  try { apply(localStorage.getItem('sf_theme') || 'dark'); } catch { apply('dark'); }
  themeBtn.addEventListener('click', () => {
    apply(document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light');
  });
}

// ===== 2. Global 64px Grid Anchored 100% to #hero-grid-title =====
function initGlobalGridCanvas() {
  const canvas = document.getElementById('global-grid-canvas');
  const heroTitle = document.getElementById('hero-grid-title');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const STEP = 64;
  let w = 0, h = 0, dpr = 1;
  let rafId = 0;
  let activeSnapEl = null;
  let idleFrames = 0;

  const mouse = { x: -9999, y: -9999, tx: -9999, ty: -9999, alpha: 0, tAlpha: 0 };
  const snap = { x: 0, y: 0, tx: 0, ty: 0 };

  const getGridOrigin = () => {
    if (heroTitle) {
      const r = heroTitle.getBoundingClientRect();
      return {
        ox: ((r.left % STEP) + STEP) % STEP,
        oy: ((r.top % STEP) + STEP) % STEP,
      };
    }
    const scrollY = window.scrollY || 0;
    return {
      ox: Math.round((w % STEP) / 2),
      oy: ((-scrollY % STEP) + STEP) % STEP,
    };
  };

  const snapPx = (v) => (Math.round(v * dpr) + 0.5) / dpr;

  const rebuild = () => {
    w = Math.max(320, window.innerWidth);
    h = Math.max(400, window.innerHeight);
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw();
  };

  const draw = () => {
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const scrollY = window.scrollY || 0;
    const { ox, oy } = getGridOrigin();

    ctx.clearRect(0, 0, w, h);

    // 1. Subtle ambient glow anchored near top of page
    if (scrollY < h * 1.1) {
      const oy1 = h * 0.18 - scrollY * 0.25;
      const g1 = ctx.createRadialGradient(w * 0.28, oy1, 10, w * 0.28, oy1, Math.min(w, 640) * 0.55);
      g1.addColorStop(0, isLight ? 'rgba(37, 99, 235, 0.055)' : 'rgba(59, 130, 246, 0.10)');
      g1.addColorStop(1, 'rgba(37, 99, 235, 0)');
      ctx.fillStyle = g1;
      ctx.fillRect(0, 0, w, h);

      const oy2 = h * 0.36 - scrollY * 0.2;
      const g2 = ctx.createRadialGradient(w * 0.76, oy2, 10, w * 0.76, oy2, Math.min(w, 560) * 0.5);
      g2.addColorStop(0, isLight ? 'rgba(56, 189, 248, 0.045)' : 'rgba(56, 189, 248, 0.065)');
      g2.addColorStop(1, 'rgba(56, 189, 248, 0)');
      ctx.fillStyle = g2;
      ctx.fillRect(0, 0, w, h);
    }

    // 2. Physical-pixel crisp 64px global grid lines (100% locked to hero title cells!)
    ctx.lineWidth = 1 / dpr;
    ctx.strokeStyle = isLight ? 'rgba(15, 23, 42, 0.045)' : 'rgba(255, 255, 255, 0.038)';
    ctx.beginPath();
    for (let x = ox; x < w; x += STEP) {
      const sx = snapPx(x);
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, h);
    }
    for (let y = oy; y < h; y += STEP) {
      const sy = snapPx(y);
      ctx.moveTo(0, sy);
      ctx.lineTo(w, sy);
    }
    ctx.stroke();

    // Crisp intersection crosshairs illuminated near cursor
    const radius = 210;
    const baseCross = isLight ? 'rgba(15, 23, 42, 0.09)' : 'rgba(255, 255, 255, 0.075)';
    for (let y = oy; y < h; y += STEP) {
      const sy = snapPx(y);
      for (let x = ox; x < w; x += STEP) {
        const sx = snapPx(x);
        const dist = mouse.alpha > 0.01 ? Math.hypot(x - mouse.x, y - mouse.y) : radius;
        const prox = dist < radius ? (1 - dist / radius) * mouse.alpha : 0;
        const arm = 2.2 + prox * 3.2;
        ctx.strokeStyle = prox > 0.03
          ? `rgba(59, 130, 246, ${(isLight ? 0.16 + prox * 0.44 : 0.18 + prox * 0.56).toFixed(2)})`
          : baseCross;
        ctx.beginPath();
        ctx.moveTo(sx - arm, sy);
        ctx.lineTo(sx + arm, sy);
        ctx.moveTo(sx, sy - arm);
        ctx.lineTo(sx, sy + arm);
        ctx.stroke();
      }
    }

    // 3. Magnetic cursor snap guide (localized radial fade)
    if (mouse.alpha > 0.02 && !REDUCED_MOTION) {
      const gx = snapPx(snap.x);
      const gy = snapPx(snap.y);
      const span = 160;
      const aLine = (isLight ? 0.24 : 0.30) * mouse.alpha;
      ctx.lineWidth = 1 / dpr;

      const hGrad = ctx.createLinearGradient(gx - span, gy, gx + span, gy);
      hGrad.addColorStop(0, 'rgba(59, 130, 246, 0)');
      hGrad.addColorStop(0.5, `rgba(59, 130, 246, ${aLine.toFixed(2)})`);
      hGrad.addColorStop(1, 'rgba(59, 130, 246, 0)');
      ctx.strokeStyle = hGrad;
      ctx.beginPath();
      ctx.moveTo(gx - span, gy);
      ctx.lineTo(gx + span, gy);
      ctx.stroke();

      const vGrad = ctx.createLinearGradient(gx, gy - span, gx, gy + span);
      vGrad.addColorStop(0, 'rgba(59, 130, 246, 0)');
      vGrad.addColorStop(0.5, `rgba(59, 130, 246, ${aLine.toFixed(2)})`);
      vGrad.addColorStop(1, 'rgba(59, 130, 246, 0)');
      ctx.strokeStyle = vGrad;
      ctx.beginPath();
      ctx.moveTo(gx, gy - span);
      ctx.lineTo(gx, gy + span);
      ctx.stroke();

      ctx.fillStyle = `rgba(59, 130, 246, ${(0.75 * mouse.alpha).toFixed(2)})`;
      ctx.fillRect(gx - 2, gy - 2, 4, 4);
      ctx.font = '600 9.5px Consolas, monospace';
      ctx.fillStyle = isLight
        ? `rgba(37, 99, 235, ${(0.44 * mouse.alpha).toFixed(2)})`
        : `rgba(147, 197, 253, ${(0.46 * mouse.alpha).toFixed(2)})`;
      ctx.fillText(`${Math.round(snap.x)}, ${Math.round(snap.y + scrollY)}`, gx + 8, gy - 6);
    }

    // 4. PPT-Editor Alignment Extension Lines outside hovered block bounds
    if (activeSnapEl && mouse.alpha > 0.05 && !REDUCED_MOTION) {
      const r = activeSnapEl.getBoundingClientRect();
      if (r.width > 40 && r.bottom > 0 && r.top < h) {
        const cx = snapPx(r.left + r.width / 2);
        const left = snapPx(r.left);
        const right = snapPx(r.right);
        const top = snapPx(r.top);
        const guideA = (isLight ? 0.24 : 0.28) * mouse.alpha;

        ctx.save();
        ctx.lineWidth = 1 / dpr;
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = `rgba(59, 130, 246, ${guideA.toFixed(2)})`;
        ctx.beginPath();
        ctx.moveTo(left, Math.max(0, top - 64));
        ctx.lineTo(left, top);
        ctx.moveTo(right, Math.max(0, top - 64));
        ctx.lineTo(right, top);
        ctx.moveTo(Math.max(0, left - 96), top);
        ctx.lineTo(left, top);
        ctx.moveTo(right, top);
        ctx.lineTo(Math.min(w, right + 96), top);
        ctx.stroke();

        ctx.setLineDash([]);
        ctx.strokeStyle = `rgba(244, 63, 94, ${(guideA * 1.15).toFixed(2)})`;
        ctx.beginPath();
        ctx.moveTo(cx, Math.max(0, top - 28));
        ctx.lineTo(cx, top);
        ctx.stroke();
        ctx.restore();
      }
    }
  };

  const loop = () => {
    if (document.hidden || REDUCED_MOTION) {
      rafId = 0;
      return;
    }
    const prevX = mouse.x, prevY = mouse.y, prevA = mouse.alpha;
    mouse.x += (mouse.tx - mouse.x) * 0.18;
    mouse.y += (mouse.ty - mouse.y) * 0.18;
    mouse.alpha += (mouse.tAlpha - mouse.alpha) * 0.14;
    snap.x += (snap.tx - snap.x) * 0.24;
    snap.y += (snap.ty - snap.y) * 0.24;
    draw();

    const settled =
      Math.abs(mouse.x - prevX) < 0.08 &&
      Math.abs(mouse.y - prevY) < 0.08 &&
      Math.abs(mouse.alpha - prevA) < 0.005 &&
      Math.abs(snap.x - snap.tx) < 0.1 &&
      Math.abs(snap.y - snap.ty) < 0.1;

    if (settled) {
      idleFrames++;
      if (idleFrames > 6) { rafId = 0; return; }
    } else {
      idleFrames = 0;
    }
    rafId = requestAnimationFrame(loop);
  };

  const wake = () => {
    idleFrames = 0;
    if (!rafId && !document.hidden && !REDUCED_MOTION) {
      rafId = requestAnimationFrame(loop);
    } else if (REDUCED_MOTION) {
      draw();
    }
  };

  const snapSelector = '#hero-grid-title, #playground, .story-stage-card, .bento-card, .cta-banner';
  window.addEventListener('pointermove', (e) => {
    const { ox, oy } = getGridOrigin();
    mouse.tx = e.clientX;
    mouse.ty = e.clientY;
    if (mouse.alpha < 0.02) { mouse.x = mouse.tx; mouse.y = mouse.ty; }
    mouse.tAlpha = 1;
    snap.tx = Math.round((e.clientX - ox) / STEP) * STEP + ox;
    snap.ty = Math.round((e.clientY - oy) / STEP) * STEP + oy;
    if (Math.abs(snap.x - snap.tx) > 400) { snap.x = snap.tx; snap.y = snap.ty; }
    activeSnapEl = e.target?.closest?.(snapSelector) || null;
    wake();
  }, { passive: true });

  document.documentElement.addEventListener('pointerleave', () => {
    mouse.tAlpha = 0;
    activeSnapEl = null;
    wake();
  });

  let scrollDrawRaf = 0;
  window.addEventListener('scroll', () => {
    if (scrollDrawRaf) return;
    scrollDrawRaf = requestAnimationFrame(() => {
      scrollDrawRaf = 0;
      const { oy } = getGridOrigin();
      if (mouse.alpha > 0.02) {
        snap.ty = Math.round((mouse.ty - oy) / STEP) * STEP + oy;
        snap.y = snap.ty;
      }
      draw();
    });
  }, { passive: true });

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(rebuild, 120);
  });

  if (heroTitle && window.ResizeObserver) {
    new ResizeObserver(() => draw()).observe(heroTitle);
  }
  document.fonts?.ready?.then(() => draw());

  onThemeChanged = () => draw();
  rebuild();
}

// ===== 3. Magnetic CTA Buttons =====
function initMagneticButtons() {
  if (REDUCED_MOTION) return;
  document.querySelectorAll('.btn-magnetic').forEach((btn) => {
    const inner = btn.querySelector('.mag-inner');
    btn.addEventListener('pointermove', (e) => {
      const r = btn.getBoundingClientRect();
      const dx = e.clientX - (r.left + r.width / 2);
      const dy = e.clientY - (r.top + r.height / 2);
      const tx = Math.max(-6, Math.min(6, dx * 0.2));
      const ty = Math.max(-6, Math.min(6, dy * 0.25));
      btn.classList.add('is-pulling');
      btn.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0)`;
      if (inner) inner.style.transform = `translate3d(${(tx * 0.4).toFixed(1)}px, ${(ty * 0.4).toFixed(1)}px, 0)`;
    });
    btn.addEventListener('pointerleave', () => {
      btn.classList.remove('is-pulling');
      btn.style.transform = '';
      if (inner) inner.style.transform = '';
    });
  });
}

// ===== 4. Real 1920x1080 Same-Origin Iframe Interactive Sandbox =====
// Supports: Click Select + Free Drag Move + 8-Handle Resize + 960/540 Magnetic Center Snap + Reset
// Zero text editing, zero element creation, zero disk writes.
function createSlideSandbox({ frameBoxId, iframeId, overlayId, editableSelector, defaultSelector, onSelect, onTransform, onLoaded, onInteractChange }) {
  const frameBox = document.getElementById(frameBoxId);
  const iframe = document.getElementById(iframeId);
  const overlay = document.getElementById(overlayId);
  if (!frameBox || !iframe || !overlay) return null;

  const hoverBox = overlay.querySelector('[data-hover-box]');
  const selBox = overlay.querySelector('[data-sel-box]');
  const selTag = overlay.querySelector('[data-sel-tag]');
  const snapV = overlay.querySelector('[data-snap-v]');
  const snapH = overlay.querySelector('[data-snap-h]');
  const snapVLabel = snapV?.querySelector('span');
  const snapHLabel = snapH?.querySelector('span');
  const dragPill = overlay.querySelector('[data-drag-pill]');

  const IGNORED_SELECTOR = 'html, body, .slide, .slide-canvas, .cover-visual-bg, .right-ambient-glow, .lower-mist, .bg-beams, .bottom-wave';
  let scale = 1;
  let selectedEl = null;
  let enabled = true;
  const origStyles = new Map();
  const txMap = new WeakMap();

  const updateScale = () => {
    const w = frameBox.clientWidth;
    if (!w) return;
    scale = w / 1920;
    iframe.style.transform = `scale(${scale})`;
    syncOverlayBoxes();
  };

  if (window.ResizeObserver) {
    new ResizeObserver(updateScale).observe(frameBox);
  }
  window.addEventListener('resize', updateScale);

  const getDoc = () => iframe.contentDocument;

  const rememberOrig = (el) => {
    if (!origStyles.has(el)) origStyles.set(el, el.getAttribute('style') || '');
  };

  const getTx = (el) => txMap.get(el) || { x: 0, y: 0 };

  const getLabel = (el) => {
    const tag = el.tagName.toLowerCase();
    const cls = typeof el.className === 'string' && el.className.trim()
      ? '.' + el.className.trim().split(/\s+/)[0]
      : '';
    return `${tag}${cls}`;
  };

  const getElSlideRect = (el) => {
    const doc = getDoc();
    if (!doc || !el) return null;
    const r = el.getBoundingClientRect();
    // Inside a scaled iframe, getBoundingClientRect() returns coordinates in the iframe's 1920x1080 CSS viewport!
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  };

  const positionBox = (box, sr) => {
    if (!box || !sr) return;
    box.style.left = `${(sr.left * scale).toFixed(1)}px`;
    box.style.top = `${(sr.top * scale).toFixed(1)}px`;
    box.style.width = `${(sr.width * scale).toFixed(1)}px`;
    box.style.height = `${(sr.height * scale).toFixed(1)}px`;
  };

  const syncOverlayBoxes = () => {
    if (!selectedEl || !enabled) {
      selBox?.classList.remove('show');
      return;
    }
    const sr = getElSlideRect(selectedEl);
    if (!sr || sr.width < 2 || sr.height < 2) {
      selBox?.classList.remove('show');
      return;
    }
    positionBox(selBox, sr);
    selBox.classList.add('show');
    if (selTag) selTag.textContent = `${getLabel(selectedEl)} · ${Math.round(sr.width)}×${Math.round(sr.height)}`;
    const tx = getTx(selectedEl);
    onTransform?.({ el: selectedEl, label: getLabel(selectedEl), rect: sr, tx });
  };

  const pickTargetAt = (clientX, clientY) => {
    const doc = getDoc();
    if (!doc) return null;
    const fr = frameBox.getBoundingClientRect();
    const ix = (clientX - fr.left) / scale;
    const iy = (clientY - fr.top) / scale;
    if (ix < 0 || ix > 1920 || iy < 0 || iy > 1080) return null;

    const stack = doc.elementsFromPoint(ix, iy);
    for (const raw of stack) {
      if (!raw || raw.matches?.(IGNORED_SELECTOR)) continue;
      const target = raw.closest?.(editableSelector);
      if (!target || target.matches?.(IGNORED_SELECTOR)) continue;
      const r = target.getBoundingClientRect();
      if (r.width > 1820 && r.height > 960) continue;
      return target;
    }
    return null;
  };

  const selectEl = (el) => {
    selectedEl = el;
    syncOverlayBoxes();
    if (!el) {
      onSelect?.(null);
      return;
    }
    const sr = getElSlideRect(el);
    onSelect?.({ el, label: getLabel(el), rect: sr, tx: getTx(el) });
  };

  const resetAll = () => {
    origStyles.forEach((styleStr, el) => {
      if (styleStr) el.setAttribute('style', styleStr);
      else el.removeAttribute('style');
      txMap.delete(el);
    });
    origStyles.clear();
    syncOverlayBoxes();
  };

  const setEnabled = (flag) => {
    enabled = flag;
    overlay.classList.toggle('is-disabled', !flag);
    if (!flag) {
      hoverBox?.classList.remove('show');
      selBox?.classList.remove('show');
      snapV?.classList.remove('show');
      snapH?.classList.remove('show');
    } else {
      syncOverlayBoxes();
    }
  };

  // Hover highlight
  overlay.addEventListener('pointermove', (e) => {
    if (!enabled || overlay.hasPointerCapture(e.pointerId)) return;
    if (e.target.closest?.('.lo-handle')) {
      hoverBox?.classList.remove('show');
      return;
    }
    const hit = pickTargetAt(e.clientX, e.clientY);
    if (hit && hit !== selectedEl) {
      positionBox(hoverBox, getElSlideRect(hit));
      hoverBox?.classList.add('show');
    } else {
      hoverBox?.classList.remove('show');
    }
  });
  overlay.addEventListener('pointerleave', () => hoverBox?.classList.remove('show'));

  // Pointerdown: Handle Resize OR Element Select + Drag Move
  overlay.addEventListener('pointerdown', (e) => {
    if (!enabled) return;
    const handle = e.target.closest?.('.lo-handle');

    // Case A: 8-Handle Resize
    if (handle && selectedEl) {
      e.preventDefault();
      const dir = handle.dataset.dir;
      rememberOrig(selectedEl);
      overlay.setPointerCapture(e.pointerId);
      onInteractChange?.(true);
      dragPill?.classList.add('done');

      const startX = e.clientX, startY = e.clientY;
      const startRect = getElSlideRect(selectedEl);
      const startTx = { ...getTx(selectedEl) };
      const curScale = frameBox.clientWidth / 1920;

      const onMove = (ev) => {
        const dx = (ev.clientX - startX) / curScale;
        const dy = (ev.clientY - startY) / curScale;
        let nw = startRect.width, nh = startRect.height;
        let ntx = startTx.x, nty = startTx.y;

        if (dir.includes('e')) nw = Math.max(80, startRect.width + dx);
        if (dir.includes('s')) nh = Math.max(32, startRect.height + dy);
        if (dir.includes('w')) {
          const clamped = Math.min(dx, startRect.width - 80);
          nw = startRect.width - clamped;
          ntx = startTx.x + clamped;
        }
        if (dir.includes('n')) {
          const clamped = Math.min(dy, startRect.height - 32);
          nh = startRect.height - clamped;
          nty = startTx.y + clamped;
        }
        selectedEl.style.width = `${Math.round(nw)}px`;
        selectedEl.style.height = `${Math.round(nh)}px`;
        selectedEl.style.translate = `${Math.round(ntx)}px ${Math.round(nty)}px`;
        txMap.set(selectedEl, { x: Math.round(ntx), y: Math.round(nty) });
        syncOverlayBoxes();
      };
      const onUp = () => {
        onInteractChange?.(false);
        overlay.removeEventListener('pointermove', onMove);
        overlay.removeEventListener('pointerup', onUp);
        overlay.removeEventListener('pointercancel', onUp);
      };
      overlay.addEventListener('pointermove', onMove);
      overlay.addEventListener('pointerup', onUp);
      overlay.addEventListener('pointercancel', onUp);
      return;
    }

    // Case B: Pick & Drag Move with Canvas + Sibling Edge/Center Alignment Snapping!
    const hit = pickTargetAt(e.clientX, e.clientY);
    if (!hit) {
      selectEl(null);
      return;
    }
    e.preventDefault();
    selectEl(hit);
    hoverBox?.classList.remove('show');
    rememberOrig(hit);
    overlay.setPointerCapture(e.pointerId);
    onInteractChange?.(true);

    const startX = e.clientX, startY = e.clientY;
    const startTx = { ...getTx(hit) };
    const startRect = getElSlideRect(hit);
    const curScale = frameBox.clientWidth / 1920;
    const baseLeft = startRect.left - startTx.x;
    const baseTop = startRect.top - startTx.y;
    const wEl = startRect.width;
    const hEl = startRect.height;

    // Collect snap targets from canvas center + all other editable sibling elements
    const xTargets = [{ pos: 960, label: '960px' }];
    const yTargets = [{ pos: 540, label: '540px' }];
    const doc = getDoc();
    if (doc) {
      doc.querySelectorAll(editableSelector).forEach((other) => {
        if (other === hit || hit.contains(other) || other.contains(hit)) return;
        const r = other.getBoundingClientRect();
        if (r.width < 10 || r.height < 10) return;
        xTargets.push({ pos: r.left, label: `左齐 ${Math.round(r.left)}px` });
        xTargets.push({ pos: r.left + r.width / 2, label: `中齐 ${Math.round(r.left + r.width / 2)}px` });
        xTargets.push({ pos: r.right, label: `右齐 ${Math.round(r.right)}px` });
        yTargets.push({ pos: r.top, label: `顶齐 ${Math.round(r.top)}px` });
        yTargets.push({ pos: r.top + r.height / 2, label: `水平中齐 ${Math.round(r.top + r.height / 2)}px` });
        yTargets.push({ pos: r.bottom, label: `底齐 ${Math.round(r.bottom)}px` });
      });
    }

    const SNAP_TOL = 14;
    const onMove = (ev) => {
      const dx = (ev.clientX - startX) / curScale;
      const dy = (ev.clientY - startY) / curScale;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) dragPill?.classList.add('done');

      let ntx = startTx.x + dx;
      let nty = startTx.y + dy;

      // Best vertical snap (left / center / right against all xTargets)
      let bestX = null;
      const curL = baseLeft + ntx, curCx = curL + wEl / 2, curR = curL + wEl;
      for (const t of xTargets) {
        const candidates = [
          { diff: t.pos - curL, line: t.pos, label: t.label },
          { diff: t.pos - curCx, line: t.pos, label: t.label },
          { diff: t.pos - curR, line: t.pos, label: t.label },
        ];
        for (const c of candidates) {
          if (Math.abs(c.diff) < SNAP_TOL && (!bestX || Math.abs(c.diff) < Math.abs(bestX.diff))) {
            bestX = c;
          }
        }
      }
      if (bestX) {
        ntx += bestX.diff;
        if (snapV) {
          snapV.style.left = `${(bestX.line * curScale).toFixed(1)}px`;
          if (snapVLabel) snapVLabel.textContent = bestX.label;
          snapV.classList.add('show');
        }
      } else {
        snapV?.classList.remove('show');
      }

      // Best horizontal snap (top / center / bottom against all yTargets — aligns sibling cards at same height!)
      let bestY = null;
      const curT = baseTop + nty, curCy = curT + hEl / 2, curB = curT + hEl;
      for (const t of yTargets) {
        const candidates = [
          { diff: t.pos - curT, line: t.pos, label: t.label },
          { diff: t.pos - curCy, line: t.pos, label: t.label },
          { diff: t.pos - curB, line: t.pos, label: t.label },
        ];
        for (const c of candidates) {
          if (Math.abs(c.diff) < SNAP_TOL && (!bestY || Math.abs(c.diff) < Math.abs(bestY.diff))) {
            bestY = c;
          }
        }
      }
      if (bestY) {
        nty += bestY.diff;
        if (snapH) {
          snapH.style.top = `${(bestY.line * curScale).toFixed(1)}px`;
          if (snapHLabel) snapHLabel.textContent = bestY.label;
          snapH.classList.add('show');
        }
      } else {
        snapH?.classList.remove('show');
      }

      const rx = Math.round(ntx);
      const ry = Math.round(nty);
      hit.style.translate = `${rx}px ${ry}px`;
      txMap.set(hit, { x: rx, y: ry });
      syncOverlayBoxes();
    };
    const onUp = () => {
      onInteractChange?.(false);
      snapV?.classList.remove('show');
      snapH?.classList.remove('show');
      overlay.removeEventListener('pointermove', onMove);
      overlay.removeEventListener('pointerup', onUp);
      overlay.removeEventListener('pointercancel', onUp);
    };
    overlay.addEventListener('pointermove', onMove);
    overlay.addEventListener('pointerup', onUp);
    overlay.addEventListener('pointercancel', onUp);
  });

  const handleReady = () => {
    updateScale();
    const doc = getDoc();
    if (defaultSelector && doc) {
      const defEl = doc.querySelector(defaultSelector);
      if (defEl) selectEl(defEl);
    }
    onLoaded?.(doc, () => scale);
  };
  iframe.addEventListener('load', handleReady);
  if (iframe.contentDocument?.readyState === 'complete' && iframe.contentDocument.body?.children.length) {
    handleReady();
  }
  updateScale();

  return { selectEl, resetAll, setEnabled, syncOverlayBoxes, getDoc, getScale: () => scale };
}

// ===== 5. Hero Workbench (Real slide_01_cover.html + Spring 3D Tilt) =====
function initHeroWorkbench() {
  const shell = document.getElementById('playground');
  const selName = document.getElementById('pg-sel-name');
  const valX = document.getElementById('pg-val-x');
  const valY = document.getElementById('pg-val-y');
  const valW = document.getElementById('pg-val-w');
  const valH = document.getElementById('pg-val-h');
  const valTx = document.getElementById('pg-val-tx');
  const cssCode = document.getElementById('pg-css-code');

  // Spring-Damped 3D Tilt (auto-flattens smoothly during active drag/resize)
  let lockFlat = false, curRx = 0, curRy = 0, tgtRx = 0, tgtRy = 0, tiltRaf = 0;
  const runTilt = () => {
    if (!shell) { tiltRaf = 0; return; }
    curRx += (tgtRx - curRx) * 0.1;
    curRy += (tgtRy - curRy) * 0.1;
    shell.style.transform = `rotateX(${curRx.toFixed(3)}deg) rotateY(${curRy.toFixed(3)}deg)`;
    if (Math.abs(tgtRx - curRx) > 0.008 || Math.abs(tgtRy - curRy) > 0.008) {
      tiltRaf = requestAnimationFrame(runTilt);
    } else {
      curRx = tgtRx; curRy = tgtRy;
      shell.style.transform = curRx === 0 && curRy === 0 ? '' : `rotateX(${curRx}deg) rotateY(${curRy}deg)`;
      tiltRaf = 0;
    }
  };
  const wakeTilt = () => { if (!tiltRaf && !REDUCED_MOTION) tiltRaf = requestAnimationFrame(runTilt); };

  shell?.addEventListener('pointermove', (e) => {
    const r = shell.getBoundingClientRect();
    shell.style.setProperty('--sheen-x', `${e.clientX - r.left}px`);
    if (REDUCED_MOTION || lockFlat) return;
    const nx = (e.clientX - r.left) / r.width - 0.5;
    const ny = (e.clientY - r.top) / r.height - 0.5;
    tgtRy = nx * 4.4;
    tgtRx = -ny * 3.2;
    wakeTilt();
  });
  shell?.addEventListener('pointerleave', () => {
    tgtRx = 0; tgtRy = 0;
    wakeTilt();
  });

  const updateInspector = (info) => {
    if (!info) return;
    if (selName) selName.textContent = info.label;
    if (valX) valX.textContent = String(Math.round(info.rect.left));
    if (valY) valY.textContent = String(Math.round(info.rect.top));
    if (valW) valW.textContent = String(Math.round(info.rect.width));
    if (valH) valH.textContent = String(Math.round(info.rect.height));
    if (valTx) valTx.textContent = `${info.tx.x}px, ${info.tx.y}px`;
    if (cssCode) {
      cssCode.textContent = `${info.label} {\n  translate: ${info.tx.x}px ${info.tx.y}px;\n  width: ${Math.round(info.rect.width)}px;\n  height: ${Math.round(info.rect.height)}px;\n}`;
    }
  };

  const sb = createSlideSandbox({
    frameBoxId: 'hero-frame-box',
    iframeId: 'hero-slide-iframe',
    overlayId: 'hero-live-overlay',
    editableSelector: '.brand-header, .hero-calligraphy-wrap, .subtitle-bar, .info-pill',
    defaultSelector: '.hero-calligraphy-wrap',
    onSelect: updateInspector,
    onTransform: updateInspector,
    onInteractChange: (dragging) => {
      lockFlat = dragging;
      if (dragging) { tgtRx = 0; tgtRy = 0; wakeTilt(); }
    },
  });

  document.getElementById('pg-reset')?.addEventListener('click', () => sb?.resetAll());
}

// ===== 6. 3-Act Storytelling Stage (Real slide_02_engine.html) =====
function initStoryStage() {
  const track = document.getElementById('story-track');
  const canvas = document.getElementById('story-canvas');
  const railFill = document.getElementById('story-rail-fill');
  const steps = Array.from(document.querySelectorAll('.story-step'));
  const telAct = document.getElementById('st-tel-act');
  const telMetric = document.getElementById('st-tel-metric');
  const xrayLayer = document.getElementById('st-xray-layer');
  if (!track || !canvas) return;

  let currentAct = -1;
  let lastTx = { x: 0, y: 0 };
  const XRAY_SELECTORS = '.tech-banner, .visual-anchor, .kpi-panel, .cap-pod';

  const sb = createSlideSandbox({
    frameBoxId: 'story-frame-box',
    iframeId: 'story-slide-iframe',
    overlayId: 'story-live-overlay',
    editableSelector: '.header-title, .nav-tab, .tech-banner, .visual-anchor, .kpi-cell, .cap-pod',
    onTransform: (info) => {
      if (!info) return;
      lastTx = info.tx;
      if (currentAct === 1 && telMetric) {
        telMetric.textContent = `${info.label} · translate: ${info.tx.x}px, ${info.tx.y}px`;
      }
    },
    onLoaded: () => renderXrayBoxes(),
  });

  const renderXrayBoxes = () => {
    if (!xrayLayer || !sb) return;
    const doc = sb.getDoc();
    const s = sb.getScale();
    if (!doc || !s) return;
    xrayLayer.innerHTML = '';
    doc.querySelectorAll(XRAY_SELECTORS).forEach((el) => {
      const r = el.getBoundingClientRect();
      const box = document.createElement('div');
      box.className = 'st-xray-box';
      box.style.left = `${(r.left * s).toFixed(1)}px`;
      box.style.top = `${(r.top * s).toFixed(1)}px`;
      box.style.width = `${(r.width * s).toFixed(1)}px`;
      box.style.height = `${(r.height * s).toFixed(1)}px`;
      const cls = '.' + (el.className.trim().split(/\s+/)[0] || 'node');
      box.innerHTML = `<span>${el.tagName.toLowerCase()}${cls}</span>`;
      xrayLayer.appendChild(box);
    });
  };
  window.addEventListener('resize', renderXrayBoxes);

  const ACT_META = [
    { act: 'ACT 01 · DOM INSPECT', metric: 'slide_02_engine.html · 同源 DOM 解剖' },
    { act: 'ACT 02 · REFINE & SNAP', metric: () => `translate: ${lastTx.x}px, ${lastTx.y}px · 原排版零破坏` },
    { act: 'ACT 03 · 4K PIPELINE', metric: '3840×2160 · 0 Dirty Attrs' },
  ];

  const setAct = (act) => {
    if (act === currentAct && canvas.dataset.act === String(act)) return;
    currentAct = act;
    canvas.dataset.act = String(act);
    steps.forEach((s) => s.classList.toggle('active', Number(s.dataset.act) === act));
    const meta = ACT_META[act] || ACT_META[0];
    if (telAct) telAct.textContent = meta.act;
    if (telMetric) telMetric.textContent = typeof meta.metric === 'function' ? meta.metric() : meta.metric;
    if (act === 0) renderXrayBoxes();
    sb?.setEnabled(act === 1);
  };
  setAct(0);

  document.getElementById('st-reset-btn')?.addEventListener('click', () => {
    sb?.resetAll();
    renderXrayBoxes();
  });

  let scrollRaf = 0;
  const onScroll = () => {
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0;
      const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
      const pGlobal = maxScroll > 0 ? Math.min(1, Math.max(0, window.scrollY / maxScroll)) : 0;
      const prog = document.getElementById('scroll-progress');
      if (prog) prog.style.transform = `scaleX(${pGlobal.toFixed(4)})`;

      if (REDUCED_MOTION || window.innerWidth <= 960) return;
      const r = track.getBoundingClientRect();
      const total = Math.max(1, track.offsetHeight - window.innerHeight);
      const p = Math.min(1, Math.max(0, -r.top / total));
      if (railFill) railFill.style.transform = `scaleY(${Math.max(0.08, p).toFixed(3)})`;
      const act = p < 0.34 ? 0 : p < 0.68 ? 1 : 2;
      setAct(act);
    });
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  steps.forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.act);
      if (REDUCED_MOTION || window.innerWidth <= 960) {
        setAct(idx);
        if (railFill) railFill.style.transform = `scaleY(${idx === 0 ? 0.33 : idx === 1 ? 0.66 : 1})`;
        return;
      }
      const total = Math.max(1, track.offsetHeight - window.innerHeight);
      const targetP = idx === 0 ? 0.05 : idx === 1 ? 0.5 : 0.92;
      window.scrollTo({ top: track.offsetTop + total * targetP, behavior: 'smooth' });
    });
  });
}

// ===== 7. 5 Living Micro-Demo Bento Cards (100% Pure Hover, Zero Buttons) =====
function initBentoDemos() {
  document.querySelectorAll('.bento-card').forEach((card) => {
    card.addEventListener('pointermove', (e) => {
      const r = card.getBoundingClientRect();
      card.style.setProperty('--mx', `${e.clientX - r.left}px`);
      card.style.setProperty('--my', `${e.clientY - r.top}px`);
    });
  });

  // Card 1: Optical X-Ray Loupe (Hidden by default; spawns exactly where cursor enters!)
  const xray = document.getElementById('demo-xray');
  if (xray) {
    const syncPos = (e) => {
      const r = xray.getBoundingClientRect();
      xray.style.setProperty('--dx', `${(e.clientX - r.left).toFixed(1)}px`);
      xray.style.setProperty('--dy', `${(e.clientY - r.top).toFixed(1)}px`);
    };
    xray.addEventListener('pointerenter', (e) => {
      syncPos(e);
      xray.classList.add('is-active');
    });
    xray.addEventListener('pointermove', (e) => {
      syncPos(e);
      if (!xray.classList.contains('is-active')) xray.classList.add('is-active');
    });
    xray.addEventListener('pointerleave', () => {
      xray.classList.remove('is-active');
    });
  }

  // Card 2: 3D Isometric Layer Stack (Pure Hover Fan + Row Highlight)
  const layersBox = document.getElementById('demo-layers');
  const stack = document.getElementById('demo-layer-stack');
  const lmRows = Array.from(document.querySelectorAll('#layer-mini-panel .lm-row'));
  layersBox?.addEventListener('pointerenter', () => stack?.classList.add('fanned'));
  layersBox?.addEventListener('pointerleave', () => {
    stack?.classList.remove('fanned');
    stack?.querySelectorAll('.ls-plane').forEach((p) => p.classList.remove('is-hl'));
  });
  lmRows.forEach((row) => {
    row.addEventListener('pointerenter', () => {
      stack?.classList.add('fanned');
      const key = row.dataset.target;
      stack?.querySelectorAll('.ls-plane').forEach((p) => p.classList.toggle('is-hl', p.dataset.layer === key));
    });
    row.addEventListener('pointerleave', () => {
      stack?.querySelectorAll('.ls-plane').forEach((p) => p.classList.remove('is-hl'));
    });
  });

  // Card 3: Hover-Scrub 4-Mode Vector Boolean (Zero Buttons)
  const boolBox = document.getElementById('demo-bool');
  const boolModes = ['union', 'intersect', 'subtract', 'xor'];
  const setBoolMode = (mode) => {
    boolModes.forEach((k) => {
      document.getElementById(`db-${k}`)?.classList.toggle('active', k === mode);
    });
    document.querySelectorAll('#bool-indicator-bar .bi-item').forEach((el) => {
      el.classList.toggle('active', el.dataset.bool === mode);
    });
  };
  boolBox?.addEventListener('pointermove', (e) => {
    const r = boolBox.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(0.999, (e.clientX - r.left) / r.width));
    const idx = Math.floor(ratio * boolModes.length);
    setBoolMode(boolModes[idx]);
  });
  boolBox?.addEventListener('pointerleave', () => setBoolMode('union'));

  // Card 4: Hover-Scrub Multi-Stop Gradient (Zero Buttons)
  const gradBox = document.getElementById('demo-grad');
  const dgWord = document.getElementById('dg-word');
  const dgTrack = document.getElementById('dg-track');
  const dgMeta = document.getElementById('dg-live-meta');
  const GRAD_PRESETS = [
    { name: '海天琥珀', stops: ['#1D4ED8', '#38BDF8', '#F59E0B'] },
    { name: '朱砂熔金', stops: ['#9B151B', '#E8621A', '#FACC15'] },
    { name: '青翠碧波', stops: ['#047857', '#10B981', '#38BDF8'] },
  ];
  const applyGradScrub = (ratio) => {
    const pIdx = Math.min(GRAD_PRESETS.length - 1, Math.floor(ratio * GRAD_PRESETS.length));
    const preset = GRAD_PRESETS[pIdx];
    const midPos = Math.round(28 + ratio * 44);
    const angle = Math.round(75 + ratio * 65);
    const css = `linear-gradient(${angle}deg, ${preset.stops[0]} 0%, ${preset.stops[1]} ${midPos}%, ${preset.stops[2]} 100%)`;
    const barCss = `linear-gradient(90deg, ${preset.stops[0]} 0%, ${preset.stops[1]} ${midPos}%, ${preset.stops[2]} 100%)`;
    if (dgWord) dgWord.style.backgroundImage = css;
    if (dgTrack) dgTrack.style.background = barCss;
    const s0 = document.getElementById('dg-s0');
    const s1 = document.getElementById('dg-s1');
    const s2 = document.getElementById('dg-s2');
    if (s0) s0.style.background = preset.stops[0];
    if (s1) { s1.style.background = preset.stops[1]; s1.style.left = `${midPos}%`; }
    if (s2) s2.style.background = preset.stops[2];
    if (dgMeta) dgMeta.textContent = `${angle}° · ${preset.name} · Mid ${midPos}%`;
  };
  gradBox?.addEventListener('pointermove', (e) => {
    const r = gradBox.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(0.999, (e.clientX - r.left) / r.width));
    applyGradScrub(ratio);
  });
  gradBox?.addEventListener('pointerleave', () => applyGradScrub(0.15));

  // Below-the-fold scroll reveal
  const io = new IntersectionObserver(
    (entries) => entries.forEach((e) => { if (e.isIntersecting) e.target.classList.add('in-view'); }),
    { threshold: 0.12 }
  );
  document.querySelectorAll('.reveal').forEach((el) => io.observe(el));
}

initTheme();
initGlobalGridCanvas();
initMagneticButtons();
initHeroWorkbench();
initStoryStage();
initBentoDemos();
