// Project Management Hub (/projects) — Clean single-layer IA, Import Folder Modal (strict 1-level HTML),
// New Project Modal, Live 16:9 cover previews, Fixed-Position Portal `···` Card Action Menu,
// and Zero-Cloud-Storage Client-Side Local FS Engine when running on a public cloud server.

import {
  canUseFSA,
  listLocalProjects,
  saveLocalProjectMeta,
  deleteLocalProject,
  importLocalFolderFSA,
  importLocalFolderFiles,
  createLocalBlankProject,
  buildLocalCoverSrcdoc,
  LocalDeckSession,
} from './local_fs.js';

const SUN_SVG = '<svg class="ico" viewBox="0 0 24 24"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>';
const MOON_SVG = '<svg class="ico" viewBox="0 0 24 24"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
const MORE_SVG = '<svg class="ico" viewBox="0 0 24 24"><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none"/></svg>';

async function req(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败 (${res.status})`);
  return data;
}

function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatTime(iso) {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } catch {
    return '—';
  }
}

let toastTimer = null;
function showToast(msg, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.toggle('error', isError);
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3600);
}

const state = {
  projects: [],
  defaultParentDir: '',
  readonly: false,
  filter: 'all',
  search: '',
  selectedTpl: 'competition_3',
  coverDisposers: [],
  renderSeq: 0,
};

// Hidden <input webkitdirectory> for HTTP / non-FSA local folder import
const localFolderInput = document.createElement('input');
localFolderInput.type = 'file';
localFolderInput.multiple = true;
localFolderInput.setAttribute('webkitdirectory', '');
localFolderInput.setAttribute('directory', '');
localFolderInput.style.display = 'none';
document.body.appendChild(localFolderInput);

function disposeLocalCovers() {
  for (const fn of state.coverDisposers) {
    try { fn(); } catch {}
  }
  state.coverDisposers = [];
}
window.addEventListener('pagehide', disposeLocalCovers);

const gridEl = document.getElementById('proj-grid');
const cardMenuEl = document.getElementById('card-menu');
let activeMenuTrigger = null;

function closeCardMenu() {
  cardMenuEl.classList.add('hidden');
  activeMenuTrigger = null;
}

function updateCoverScales() {
  gridEl.querySelectorAll('.proj-cover').forEach((box) => {
    const w = box.clientWidth;
    if (w > 20) box.style.setProperty('--card-scale', String(w / 1920));
  });
}

if (typeof ResizeObserver !== 'undefined') {
  const ro = new ResizeObserver(() => updateCoverScales());
  ro.observe(gridEl);
}
window.addEventListener('resize', () => {
  updateCoverScales();
  closeCardMenu();
});
window.addEventListener('scroll', closeCardMenu, { passive: true });
document.addEventListener('click', (e) => {
  if (!cardMenuEl.classList.contains('hidden') && !cardMenuEl.contains(e.target) && e.target.closest('[data-act="more"]') !== activeMenuTrigger) {
    closeCardMenu();
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeCardMenu();
    document.getElementById('modal-import').classList.add('hidden');
    document.getElementById('modal-new').classList.add('hidden');
  }
});

function initTheme() {
  const btn = document.getElementById('btn-theme');
  const apply = (mode) => {
    const isLight = mode === 'light';
    if (isLight) document.documentElement.setAttribute('data-theme', 'light');
    else document.documentElement.removeAttribute('data-theme');
    btn.innerHTML = isLight ? MOON_SVG : SUN_SVG;
    btn.title = isLight ? '切换到暗黑模式' : '切换到白天模式';
    try { localStorage.setItem('sf_theme', isLight ? 'light' : 'dark'); } catch {}
  };
  try { apply(localStorage.getItem('sf_theme') || 'dark'); } catch { apply('dark'); }
  btn.addEventListener('click', () => {
    apply(document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light');
  });
}

async function runProjectAction(act, p) {
  closeCardMenu();
  try {
    if (p.isLocal) {
      if (act === 'open') {
        window.location.href = `/editor?local=${encodeURIComponent(p.id)}`;
      } else if (act === 'pin') {
        const meta = { ...p._meta, pinned: !p._meta.pinned };
        await saveLocalProjectMeta(meta);
        await loadProjects();
      } else if (act === 'rename') {
        const next = prompt('请输入新的项目显示名称：', p.name);
        if (!next || !next.trim() || next.trim() === p.name) return;
        await saveLocalProjectMeta({ ...p._meta, name: next.trim().slice(0, 80) });
        showToast(`已将显示名称更新为「${next.trim()}」`);
        await loadProjects();
      } else if (act === 'export-zip') {
        const session = new LocalDeckSession(p._meta);
        try {
          await session.init();
          const res = await session.saveAll({});
          showToast(res.downloaded ? `已打包下载：${res.downloaded}` : '已保存本地项目');
        } finally {
          session.dispose();
        }
      } else if (act === 'remove') {
        if (!confirm(`确定将「${p.name}」从当前浏览器项目列表移除吗？\n（绝不会删除你电脑硬盘上的原始文件夹）`)) return;
        await deleteLocalProject(p.id);
        showToast('已从本地项目列表移除');
        await loadProjects();
      }
      return;
    }

    if (act === 'open') {
      if (!p.exists) return;
      await req('/api/projects/open', { method: 'POST', body: JSON.stringify({ id: p.id }) });
      window.location.href = `/editor?project=${encodeURIComponent(p.id)}`;
    } else if (act === 'pin') {
      await req('/api/projects/pin', { method: 'POST', body: JSON.stringify({ id: p.id }) });
      await loadProjects();
    } else if (act === 'rename') {
      const next = prompt('请输入新的项目显示名称（仅修改列表名称，不改动磁盘文件夹）：', p.name);
      if (!next || !next.trim() || next.trim() === p.name) return;
      await req('/api/projects/rename', { method: 'POST', body: JSON.stringify({ id: p.id, name: next.trim() }) });
      showToast(`已将显示名称更新为「${next.trim()}」`);
      await loadProjects();
    } else if (act === 'reveal') {
      await req('/api/projects/reveal', { method: 'POST', body: JSON.stringify({ id: p.id }) });
    } else if (act === 'reveal-exports') {
      await req('/api/projects/reveal', { method: 'POST', body: JSON.stringify({ id: p.id, sub: 'exports' }) });
    } else if (act === 'export') {
      if (state.readonly) {
        showToast('4K 整图渲染依赖本地浏览器引擎，请在本地运行 DomDeck 解锁一键 4K 导出');
        return;
      }
      showToast(`正在为「${p.name}」批量渲染 ${p.slideCount} 页 4K PPTX...`);
      const res = await req('/api/projects/export-pptx', { method: 'POST', body: JSON.stringify({ id: p.id }) });
      showToast(`4K PPTX 导出成功：${res.outputPath}`);
      await loadProjects();
    } else if (act === 'remove') {
      if (!confirm(`确定将「${p.name}」从项目中心列表移除吗？\n（仅移除记录，绝不会删除本地磁盘文件夹）`)) return;
      await req('/api/projects/remove', { method: 'POST', body: JSON.stringify({ id: p.id }) });
      showToast('已从项目列表移除');
      await loadProjects();
    }
  } catch (err) {
    showToast(err.message, true);
  }
}

function openCardMenu(triggerBtn, p) {
  if (activeMenuTrigger === triggerBtn && !cardMenuEl.classList.contains('hidden')) {
    closeCardMenu();
    return;
  }
  activeMenuTrigger = triggerBtn;

  const items = p.isLocal
    ? [
        ...(p.localMode === 'idb' ? [{ act: 'export-zip', label: '打包下载 HTML / ZIP', disabled: p.slideCount === 0 }] : []),
        { act: 'pin', label: p.pinned ? '取消置顶' : '置顶项目' },
        { act: 'rename', label: '修改显示名称' },
        { sep: true },
        { act: 'remove', label: '从列表移除', danger: true },
      ]
    : state.readonly
      ? [{ act: 'open', label: '进入编辑试玩' }]
      : [
          { act: 'export', label: '导出 4K PPTX', disabled: !p.exists || p.slideCount === 0 },
          { act: 'reveal', label: '在资源管理器打开', disabled: !p.exists },
          ...(p.hasExports ? [{ act: 'reveal-exports', label: '打开 exports 成品目录' }] : []),
          { sep: true },
          { act: 'pin', label: p.pinned ? '取消置顶' : '置顶项目' },
          { act: 'rename', label: '修改显示名称' },
          { sep: true },
          { act: 'remove', label: '从列表移除', danger: true },
        ];

  cardMenuEl.innerHTML = '';
  for (const it of items) {
    if (it.sep) {
      const sep = document.createElement('div');
      sep.className = 'cm-sep';
      cardMenuEl.appendChild(sep);
      continue;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'cm-item' + (it.danger ? ' danger' : '');
    b.disabled = !!it.disabled;
    b.textContent = it.label;
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      runProjectAction(it.act, p);
    });
    cardMenuEl.appendChild(b);
  }

  cardMenuEl.classList.remove('hidden');
  const tr = triggerBtn.getBoundingClientRect();
  const mw = cardMenuEl.offsetWidth || 180;
  const mh = cardMenuEl.offsetHeight || 200;
  const left = Math.max(8, Math.min(window.innerWidth - mw - 8, tr.right - mw));
  const openUp = tr.bottom + mh + 12 > window.innerHeight;
  const top = openUp ? Math.max(8, tr.top - mh - 6) : tr.bottom + 6;
  cardMenuEl.style.left = `${Math.round(left)}px`;
  cardMenuEl.style.top = `${Math.round(top)}px`;
}

async function loadProjects() {
  try {
    disposeLocalCovers();
    const data = await req('/api/projects');
    const serverProjects = data.projects || [];
    state.defaultParentDir = data.defaultParentDir || '';
    state.readonly = Boolean(data.readonly);

    let localCards = [];
    if (state.readonly) {
      try {
        const localList = await listLocalProjects();
        localCards = localList.map((m) => ({
          id: m.id,
          name: m.name,
          path: m.mode === 'fsa' ? '本机文件夹（直写硬盘 · 零云端存储）' : '本机浏览器工作区（零云端存储）',
          pinned: !!m.pinned,
          lastOpened: m.lastOpened || m.createdAt || '',
          isActive: false,
          exists: true,
          isLocal: true,
          localMode: m.mode,
          slideCount: m.slideCount || (m.order?.length || 0),
          coverSlide: m.coverSlide || (m.order?.[0] || ''),
          ignoredSubdirs: m.ignoredSubdirs || [],
          hasBackup: !!m.hasBackup,
          hasExports: false,
          coverThumbUrl: '',
          _meta: m,
        }));
      } catch {}
    }

    state.projects = [...localCards, ...serverProjects];

    // Only surface font warning banner if fonts directory is actually broken/missing (hide in online cloud mode)
    const fs = data.fontsStatus || {};
    document.getElementById('fonts-warn').classList.toggle('hidden', state.readonly || !!fs.ready);

    const parentInp = document.getElementById('new-parent-dir');
    if (parentInp && !parentInp.value && state.defaultParentDir) {
      parentInp.value = state.defaultParentDir;
    }

    renderProjects();
  } catch (err) {
    showToast(`加载项目列表失败: ${err.message}`, true);
  }
}

function renderProjects() {
  closeCardMenu();
  disposeLocalCovers();
  const seq = ++state.renderSeq;
  const q = state.search.trim().toLowerCase();
  const pinnedCnt = state.projects.filter((p) => p.pinned).length;
  const exportedCnt = state.projects.filter((p) => p.hasExports).length;
  document.getElementById('cnt-all').textContent = String(state.projects.length);
  document.getElementById('cnt-pinned').textContent = String(pinnedCnt);
  document.getElementById('cnt-exported').textContent = String(exportedCnt);

  const list = state.projects.filter((p) => {
    if (state.filter === 'pinned' && !p.pinned) return false;
    if (state.filter === 'exported' && !p.hasExports) return false;
    if (q) {
      const hay = `${p.name} ${p.path}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  gridEl.innerHTML = '';
  if (!list.length) {
    gridEl.innerHTML = `
      <div class="empty-state">
        <div style="font-size:15px;font-weight:700;color:var(--text);margin-bottom:6px;">
          ${state.projects.length ? '没有匹配当前筛选条件的项目' : '还没有项目'}
        </div>
        <div>点击右上角「导入文件夹」或「新建项目」开始精修 1920×1080 幻灯片。</div>
      </div>
    `;
    return;
  }

  const frag = document.createDocumentFragment();
  for (const p of list) {
    const card = document.createElement('article');
    card.className = 'proj-card' + (p.isActive ? ' is-active' : '');

    const coverContent = !p.exists
      ? `<div class="proj-cover-empty"><span>文件夹不存在或已移动</span></div>`
      : p.isLocal
        ? `<div class="proj-cover-inner" data-local-cover="${escHtml(p.id)}"><div class="proj-cover-empty"><span>${p.localMode === 'fsa' ? '点击进入并授权本地文件夹' : '正在加载本地封面...'}</span></div></div>`
        : p.coverThumbUrl
          ? `<div class="proj-cover-inner"><iframe src="${escHtml(p.coverThumbUrl)}" loading="lazy" sandbox="allow-same-origin" tabindex="-1"></iframe></div>`
          : `<div class="proj-cover-empty"><span>一级目录下暂无 .html 幻灯片</span></div>`;

    const leftBadges = [
      p.isLocal
        ? `<span class="badge accent">${p.localMode === 'fsa' ? '本机直写' : '本机存储'}</span>`
        : (p.isActive ? '<span class="badge accent">当前项目</span>' : ''),
      p.pinned ? '<span class="badge">已置顶</span>' : '',
      !p.exists ? '<span class="badge danger">目录丢失</span>' : '',
    ].filter(Boolean).join(' ');

    const rightBadge = p.exists
      ? `<span class="badge ${p.slideCount > 0 ? '' : 'danger'}">${p.slideCount} 页</span>`
      : '';

    const ignoredNote =
      p.ignoredSubdirs && p.ignoredSubdirs.length
        ? `<span title="已按规则忽略含 HTML 的子目录：${escHtml(p.ignoredSubdirs.join(', '))}">忽略 ${p.ignoredSubdirs.length} 个子目录</span>`
        : '';

    card.innerHTML = `
      <div class="proj-cover" data-act="open">
        ${coverContent}
        ${p.exists ? '<div class="proj-cover-overlay"><span class="proj-cover-cta">进入编辑</span></div>' : ''}
        <div class="proj-badges">
          <div style="display:flex;gap:5px;">${leftBadges}</div>
          <div>${rightBadge}</div>
        </div>
      </div>
      <div class="proj-body">
        <div class="proj-name-row">
          <div class="proj-name" title="${escHtml(p.name)}">${escHtml(p.name)}</div>
        </div>
        <div class="proj-path" title="${escHtml(p.path)}">${escHtml(p.path)}</div>
        <div class="proj-meta">
          <span>${formatTime(p.lastOpened)}</span>
          ${p.hasBackup ? '<span>· 已备份</span>' : ''}
          ${p.hasExports ? '<span class="meta-tag-green">· 已有导出</span>' : ''}
          ${ignoredNote ? `<span>· ${ignoredNote}</span>` : ''}
        </div>
      </div>
      <div class="proj-actions">
        <div class="proj-actions-left">
          <button class="btn btn-primary btn-sm" data-act="open" ${!p.exists ? 'disabled' : ''}>进入编辑</button>
          ${p.isLocal
            ? (p.localMode === 'idb' ? `<button class="btn btn-sm" data-act="export-zip" ${p.slideCount === 0 ? 'disabled' : ''}>下载包</button>` : '')
            : (state.readonly ? '' : `<button class="btn btn-sm" data-act="export" ${!p.exists || p.slideCount === 0 ? 'disabled' : ''}>导出 4K</button>`)}
        </div>
        <button class="btn btn-icon btn-ghost" data-act="more" title="更多操作" aria-label="更多操作">${MORE_SVG}</button>
      </div>
    `;

    if (p.isLocal && p.coverSlide) {
      buildLocalCoverSrcdoc(p._meta).then((res) => {
        if (!res?.srcdoc) return;
        if (seq !== state.renderSeq) {
          res.dispose();
          return;
        }
        state.coverDisposers.push(res.dispose);
        const box = card.querySelector(`[data-local-cover="${CSS.escape(p.id)}"]`);
        if (!box) {
          res.dispose();
          return;
        }
        const iframe = document.createElement('iframe');
        iframe.setAttribute('sandbox', 'allow-same-origin');
        iframe.tabIndex = -1;
        iframe.srcdoc = res.srcdoc;
        box.innerHTML = '';
        box.appendChild(iframe);
        requestAnimationFrame(updateCoverScales);
      });
    }

    card.addEventListener('click', (e) => {
      const trigger = e.target.closest('[data-act]');
      if (!trigger) return;
      const act = trigger.dataset.act;
      if (act === 'more') {
        e.stopPropagation();
        openCardMenu(trigger, p);
        return;
      }
      runProjectAction(act, p);
    });

    frag.appendChild(card);
  }
  gridEl.appendChild(frag);
  requestAnimationFrame(updateCoverScales);
}

async function importFolderPath(folderPath) {
  const p = (folderPath || '').trim();
  if (!p) {
    showToast('请先选择或输入项目文件夹路径', true);
    return false;
  }
  try {
    const res = await req('/api/projects/import', {
      method: 'POST',
      body: JSON.stringify({ path: p, open: true }),
    });
    const proj = res.project;
    const subNote = proj.ignoredSubdirs?.length
      ? `（已按规则忽略 ${proj.ignoredSubdirs.length} 个子文件夹）`
      : '';
    showToast(`导入成功：检索到 ${proj.slideCount} 页一级 HTML 幻灯片${subNote}`);
    document.getElementById('inp-import-path').value = '';
    await loadProjects();
    return true;
  } catch (err) {
    showToast(err.message, true);
    return false;
  }
}

function bindEvents() {
  document.getElementById('btn-refresh').addEventListener('click', loadProjects);

  // Filter & Search
  document.querySelectorAll('.filter-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.filter-tab').forEach((t) => t.classList.toggle('active', t === tab));
      state.filter = tab.dataset.filter;
      renderProjects();
    });
  });
  document.getElementById('inp-search').addEventListener('input', (e) => {
    state.search = e.target.value;
    renderProjects();
  });

  // Import Folder Modal (or direct client-side local folder picker in cloud mode)
  const impModal = document.getElementById('modal-import');
  const impInput = document.getElementById('inp-import-path');
  localFolderInput.addEventListener('change', async () => {
    const files = localFolderInput.files;
    if (!files || !files.length) return;
    try {
      showToast('正在本地解析文件夹（数据仅留存在你的电脑，不上传云端）...');
      const meta = await importLocalFolderFiles(files);
      const subNote = meta.ignoredSubdirs?.length ? `（忽略 ${meta.ignoredSubdirs.length} 个子目录）` : '';
      showToast(`已导入 ${meta.slideCount} 页一级 HTML 幻灯片${subNote}`);
      window.location.href = `/editor?local=${encodeURIComponent(meta.id)}`;
    } catch (err) {
      showToast(err.message || '导入本地文件夹失败', true);
    } finally {
      localFolderInput.value = '';
    }
  });

  const openImport = async () => {
    if (state.readonly) {
      if (canUseFSA()) {
        try {
          const meta = await importLocalFolderFSA();
          window.location.href = `/editor?local=${encodeURIComponent(meta.id)}`;
        } catch (err) {
          if (err?.name !== 'AbortError') showToast(err.message || '打开本地文件夹失败', true);
        }
      } else {
        localFolderInput.click();
      }
      return;
    }
    impModal.classList.remove('hidden');
    impInput.focus();
  };
  const closeImport = () => impModal.classList.add('hidden');

  document.getElementById('btn-open-import-modal').addEventListener('click', openImport);
  document.getElementById('btn-close-import').addEventListener('click', closeImport);
  document.getElementById('btn-cancel-import').addEventListener('click', closeImport);
  impModal.addEventListener('click', (e) => { if (e.target === impModal) closeImport(); });

  document.getElementById('btn-browse-import').addEventListener('click', async () => {
    try {
      const res = await req('/api/browse', { method: 'POST', body: JSON.stringify({ mode: 'folder' }) });
      if (res.path) impInput.value = res.path;
    } catch (err) {
      showToast(err.message, true);
    }
  });

  const confirmImport = async () => {
    const ok = await importFolderPath(impInput.value);
    if (ok) closeImport();
  };
  document.getElementById('btn-confirm-import').addEventListener('click', confirmImport);
  impInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') confirmImport(); });

  // New Project Modal
  const newModal = document.getElementById('modal-new');
  const parentFieldGroup = document.getElementById('new-parent-dir')?.closest('.form-field');
  const openNew = () => {
    if (parentFieldGroup) {
      parentFieldGroup.style.display = state.readonly ? 'none' : '';
    }
    if (!state.readonly && state.defaultParentDir && !document.getElementById('new-parent-dir').value) {
      document.getElementById('new-parent-dir').value = state.defaultParentDir;
    }
    newModal.classList.remove('hidden');
    document.getElementById('new-folder-name').focus();
  };
  const closeNew = () => newModal.classList.add('hidden');

  document.getElementById('btn-open-new-modal').addEventListener('click', openNew);
  document.getElementById('btn-close-new').addEventListener('click', closeNew);
  document.getElementById('btn-cancel-new').addEventListener('click', closeNew);
  newModal.addEventListener('click', (e) => { if (e.target === newModal) closeNew(); });

  document.getElementById('btn-browse-parent').addEventListener('click', async () => {
    try {
      const res = await req('/api/browse', { method: 'POST', body: JSON.stringify({ mode: 'folder' }) });
      if (res.path) document.getElementById('new-parent-dir').value = res.path;
    } catch (err) {
      showToast(err.message, true);
    }
  });

  const confirmNew = document.getElementById('btn-confirm-new');
  const nameInp = document.getElementById('new-folder-name');
  const submitNew = async () => {
    const folderName = nameInp.value.trim();
    if (!folderName) { showToast('请输入项目名称', true); return; }

    if (state.readonly) {
      confirmNew.disabled = true;
      try {
        const meta = await createLocalBlankProject(folderName, { useFSA: canUseFSA() });
        closeNew();
        window.location.href = `/editor?local=${encodeURIComponent(meta.id)}`;
      } catch (err) {
        if (err?.name !== 'AbortError') showToast(err.message || '新建本地项目失败', true);
      } finally {
        confirmNew.disabled = false;
      }
      return;
    }

    const parentDir = document.getElementById('new-parent-dir').value.trim();
    if (!parentDir) { showToast('请选择存放目录', true); return; }

    confirmNew.disabled = true;
    try {
      const res = await req('/api/projects/create', {
        method: 'POST',
        body: JSON.stringify({
          parentDir,
          folderName,
          projectName: folderName,
          template: 'blank',
          open: true,
        }),
      });
      closeNew();
      window.location.href = `/editor?project=${encodeURIComponent(res.project.id)}`;
    } catch (err) {
      showToast(err.message, true);
    } finally {
      confirmNew.disabled = false;
    }
  };
  confirmNew.addEventListener('click', submitNew);
  nameInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitNew(); });
}

initTheme();
bindEvents();
loadProjects();
