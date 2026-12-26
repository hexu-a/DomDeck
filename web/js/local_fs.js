// DomDeck Client-Side Local File System Engine (Zero Cloud Storage)
// Supports:
//  - Mode 'fsa': File System Access API (HTTPS + Chromium) -> direct read/write to user's disk + .backup/
//  - Mode 'idb': IndexedDB + <input webkitdirectory> fallback (HTTP / Firefox / Safari) -> edit locally & download clean HTML / ZIP
// Security:
//  - Never uploads user files to the cloud server.
//  - Dual-layer defense: iframe sandbox="allow-same-origin" (NO allow-scripts) + lossless DOMParser script/event neutralization.

const DB_NAME = 'domdeck_local_v1';
const DB_VERSION = 1;
const MAX_IDB_FILE_BYTES = 12 * 1024 * 1024;   // 12 MB per file
const MAX_IDB_TOTAL_BYTES = 80 * 1024 * 1024;  // 80 MB per imported project
const ALLOWED_ASSET_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.ttf', '.otf', '.woff', '.woff2', '.css']);
const ALLOWED_UPLOAD_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

export function canUseFSA() {
  return Boolean(window.isSecureContext && typeof window.showDirectoryPicker === 'function');
}

function nowIso() {
  return new Date().toISOString();
}

function makeLocalId() {
  return `loc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildBlankSlideHtml(title = '新建幻灯片') {
  const safeTitle = escHtml(title || '新建幻灯片');
  return [
    '<!DOCTYPE html>',
    '<html lang="zh-CN">',
    '<head>',
    '  <meta charset="UTF-8" />',
    `  <title>${safeTitle}</title>`,
    '  <style>',
    '    * { box-sizing: border-box; margin: 0; padding: 0; }',
    '    html, body { width: 1920px; height: 1080px; overflow: hidden; background: #FFFFFF; }',
    "    .slide { position: relative; width: 1920px; height: 1080px; overflow: hidden; background: linear-gradient(180deg, #F8FBFF 0%, #FFFFFF 100%); font-family: 'OPPOSans', 'SourceHanSansCN', 'Microsoft YaHei', sans-serif; }",
    '  </style>',
    '</head>',
    '<body>',
    '  <div class="slide">',
    `    <div style="position: absolute; left: 96px; top: 88px; font-size: 56px; font-weight: 800; color: #0E417A;">${safeTitle}</div>`,
    '    <div style="position: absolute; left: 96px; top: 186px; width: 1728px; height: 3px; background: linear-gradient(90deg, #1B6EC2 0%, rgba(27,110,194,0.08) 100%);"></div>',
    '  </div>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

// ---------- IndexedDB Helpers ----------

let _dbPromise = null;

function openDb() {
  if (_dbPromise) return _dbPromise;
  _dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('projects')) {
        db.createObjectStore('projects', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('files')) {
        const fsStore = db.createObjectStore('files', { keyPath: ['projectId', 'relPath'] });
        fsStore.createIndex('by_project', 'projectId', { unique: false });
      }
      if (!db.objectStoreNames.contains('drafts')) {
        const dStore = db.createObjectStore('drafts', { keyPath: ['projectId', 'slideName'] });
        dStore.createIndex('by_project', 'projectId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('无法打开浏览器本地数据库 IndexedDB'));
  });
  return _dbPromise;
}

function idbReq(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB 操作失败'));
  });
}

function idbTxDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB 事务失败'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB 事务中止'));
  });
}

export async function listLocalProjects() {
  const db = await openDb();
  const tx = db.transaction('projects', 'readonly');
  const all = await idbReq(tx.objectStore('projects').getAll());
  return (all || []).sort((a, b) => {
    const pa = a.pinned ? 1 : 0;
    const pb = b.pinned ? 1 : 0;
    if (pa !== pb) return pb - pa;
    return String(b.lastOpened || '').localeCompare(String(a.lastOpened || ''));
  });
}

export async function getLocalProject(id) {
  const db = await openDb();
  const tx = db.transaction('projects', 'readonly');
  return idbReq(tx.objectStore('projects').get(id));
}

export async function saveLocalProjectMeta(meta) {
  const db = await openDb();
  const tx = db.transaction('projects', 'readwrite');
  tx.objectStore('projects').put(meta);
  await idbTxDone(tx);
  return meta;
}

export async function deleteLocalProject(id) {
  const db = await openDb();
  const tx = db.transaction(['projects', 'files', 'drafts'], 'readwrite');
  tx.objectStore('projects').delete(id);

  const delByProj = (store) => new Promise((resolve, reject) => {
    const idx = store.index('by_project');
    const curReq = idx.openCursor(IDBKeyRange.only(id));
    curReq.onsuccess = () => {
      const cur = curReq.result;
      if (cur) {
        cur.delete();
        cur.continue();
      } else {
        resolve();
      }
    };
    curReq.onerror = () => reject(curReq.error);
  });

  await Promise.all([
    delByProj(tx.objectStore('files')),
    delByProj(tx.objectStore('drafts')),
  ]);
  await idbTxDone(tx);
}

async function getAllProjectFiles(projectId) {
  const db = await openDb();
  const tx = db.transaction('files', 'readonly');
  return idbReq(tx.objectStore('files').index('by_project').getAll(IDBKeyRange.only(projectId)));
}

async function putProjectFile(projectId, relPath, blob, mime = '') {
  const db = await openDb();
  const tx = db.transaction('files', 'readwrite');
  tx.objectStore('files').put({
    projectId,
    relPath,
    blob,
    mime: mime || blob.type || guessMime(relPath),
    updatedAt: nowIso(),
  });
  await idbTxDone(tx);
}

async function deleteProjectFile(projectId, relPath) {
  const db = await openDb();
  const tx = db.transaction('files', 'readwrite');
  tx.objectStore('files').delete([projectId, relPath]);
  await idbTxDone(tx);
}

async function getAllProjectDrafts(projectId) {
  const db = await openDb();
  const tx = db.transaction('drafts', 'readonly');
  const rows = await idbReq(tx.objectStore('drafts').index('by_project').getAll(IDBKeyRange.only(projectId)));
  const map = new Map();
  for (const r of rows || []) map.set(r.slideName, r.html);
  return map;
}

async function putProjectDraft(projectId, slideName, html) {
  const db = await openDb();
  const tx = db.transaction('drafts', 'readwrite');
  tx.objectStore('drafts').put({ projectId, slideName, html, updatedAt: nowIso() });
  await idbTxDone(tx);
}

async function deleteProjectDraft(projectId, slideName) {
  const db = await openDb();
  const tx = db.transaction('drafts', 'readwrite');
  tx.objectStore('drafts').delete([projectId, slideName]);
  await idbTxDone(tx);
}

// ---------- Path & MIME Utilities ----------

function normRelPath(p) {
  let s = String(p || '').replace(/\\/g, '/').trim();
  while (s.startsWith('./')) s = s.slice(2);
  if (s.startsWith('/')) s = s.slice(1);
  return s;
}

function extOf(name) {
  const m = String(name || '').toLowerCase().match(/(\.[^./\\]+)$/);
  return m ? m[1] : '';
}

function guessMime(name) {
  const e = extOf(name);
  const map = {
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.ttf': 'font/ttf',
    '.otf': 'font/otf',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.json': 'application/json; charset=utf-8',
  };
  return map[e] || 'application/octet-stream';
}

function resolveRelativePath(baseDir, rawRef) {
  const clean = String(rawRef || '').split('#')[0].split('?')[0].trim();
  let decoded = clean;
  try { decoded = decodeURIComponent(clean); } catch {}
  const baseParts = baseDir ? normRelPath(baseDir).split('/').filter(Boolean) : [];
  const refParts = decoded.replace(/\\/g, '/').split('/');
  const out = [...baseParts];
  for (const pt of refParts) {
    if (!pt || pt === '.') continue;
    if (pt === '..') {
      if (out.length) out.pop();
      else out.push('..');
    } else {
      out.push(pt);
    }
  }
  return out.join('/');
}

function extractTitleFromHtml(html, fallback) {
  const m = String(html || '').match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const t = m ? m[1].replace(/\s+/g, ' ').trim() : '';
  return t || fallback;
}

function orderSlideNames(names, savedOrder = []) {
  const set = new Set(names);
  const out = [];
  for (const n of savedOrder || []) {
    if (set.has(n) && !out.includes(n)) out.push(n);
  }
  const rest = names.filter((n) => !out.includes(n)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return [...out, ...rest];
}

// ---------- Zero-Dependency Store-Only ZIP Builder (CRC32 + Standard PKZIP) ----------

const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

export async function buildZipBlob(entries) {
  // entries: Array<{ path: string, data: Uint8Array | Blob | string }>
  const enc = new TextEncoder();
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  const now = new Date();
  const dosTime = ((now.getHours() & 0x1F) << 11) | ((now.getMinutes() & 0x3F) << 5) | ((now.getSeconds() >> 1) & 0x1F);
  const dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 0x7F) << 9) | (((now.getMonth() + 1) & 0x0F) << 5) | (now.getDate() & 0x1F);

  for (const entry of entries) {
    const nameBytes = enc.encode(normRelPath(entry.path));
    let dataBytes;
    if (entry.data instanceof Uint8Array) dataBytes = entry.data;
    else if (typeof entry.data === 'string') dataBytes = enc.encode(entry.data);
    else dataBytes = new Uint8Array(await entry.data.arrayBuffer());

    const crc = crc32(dataBytes);
    const size = dataBytes.length;

    const lh = new ArrayBuffer(30);
    const lv = new DataView(lh);
    lv.setUint32(0, 0x04034B50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true);      // Store (no compression)
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);

    localChunks.push(new Uint8Array(lh), nameBytes, dataBytes);

    const ch = new ArrayBuffer(46);
    const cv = new DataView(ch);
    cv.setUint32(0, 0x02014B50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);

    centralChunks.push(new Uint8Array(ch), nameBytes);
    offset += 30 + nameBytes.length + size;
  }

  let cdSize = 0;
  for (const c of centralChunks) cdSize += c.length;

  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054B50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  return new Blob([...localChunks, ...centralChunks, new Uint8Array(eocd)], { type: 'application/zip' });
}

export function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// ---------- FSA Helpers ----------

export async function queryDirPermission(handle, mode = 'readwrite') {
  if (!handle?.queryPermission) return 'denied';
  try {
    return await handle.queryPermission({ mode });
  } catch {
    return 'denied';
  }
}

export async function requestDirPermission(handle, mode = 'readwrite') {
  if (!handle?.requestPermission) return 'denied';
  try {
    return await handle.requestPermission({ mode });
  } catch {
    return 'denied';
  }
}

async function fsaReadText(dirHandle, filename) {
  const fh = await dirHandle.getFileHandle(filename);
  const f = await fh.getFile();
  return f.text();
}

async function fsaWriteBlob(dirHandle, filename, data) {
  const fh = await dirHandle.getFileHandle(filename, { create: true });
  const writable = await fh.createWritable();
  await writable.write(data);
  await writable.close();
}

async function fsaEnsureSubdir(dirHandle, subName) {
  return dirHandle.getDirectoryHandle(subName, { create: true });
}

async function fsaCollectAssets(dirHandle, prefix = '', out = new Map()) {
  for await (const [name, handle] of dirHandle.entries()) {
    if (name.startsWith('.')) continue;
    const rel = prefix ? `${prefix}/${name}` : name;
    if (handle.kind === 'file') {
      if (ALLOWED_ASSET_EXTS.has(extOf(name))) {
        const f = await handle.getFile();
        out.set(rel, f);
      }
    } else if (handle.kind === 'directory') {
      await fsaCollectAssets(handle, rel, out);
    }
  }
  return out;
}

async function inspectFsaDirectory(dirHandle) {
  const slideNames = [];
  const ignoredSubdirs = [];
  let hasBackup = false;
  let savedOrder = [];

  for await (const [name, handle] of dirHandle.entries()) {
    if (handle.kind === 'file') {
      if (name === '.slide_order.json') {
        try {
          const txt = await (await handle.getFile()).text();
          const parsed = JSON.parse(txt);
          if (Array.isArray(parsed)) savedOrder = parsed;
        } catch {}
      } else if (!name.startsWith('.') && (name.toLowerCase().endsWith('.html') || name.toLowerCase().endsWith('.htm'))) {
        slideNames.push(name);
      }
    } else if (handle.kind === 'directory') {
      if (name === '.backup') {
        for await (const _ of handle.entries()) { hasBackup = true; break; }
      } else if (!name.startsWith('.') && name.toLowerCase() !== 'assets' && name.toLowerCase() !== 'exports') {
        try {
          for await (const [subName, subHandle] of handle.entries()) {
            if (subHandle.kind === 'file' && subName.toLowerCase().endsWith('.html')) {
              ignoredSubdirs.push(name);
              break;
            }
          }
        } catch {}
      }
    }
  }

  const ordered = orderSlideNames(slideNames, savedOrder);
  return {
    slideNames: ordered,
    slideCount: ordered.length,
    coverSlide: ordered[0] || '',
    ignoredSubdirs,
    hasBackup,
  };
}

// ---------- Project Creation & Import Entrypoints ----------

export async function importLocalFolderFSA() {
  const dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
  const info = await inspectFsaDirectory(dirHandle);
  const id = makeLocalId();
  const meta = {
    id,
    name: dirHandle.name || '本地幻灯片项目',
    mode: 'fsa',
    dirHandle,
    order: info.slideNames,
    pinned: false,
    lastOpened: nowIso(),
    createdAt: nowIso(),
    hasBackup: info.hasBackup,
    ignoredSubdirs: info.ignoredSubdirs,
    coverSlide: info.coverSlide,
    slideCount: info.slideCount,
  };
  await saveLocalProjectMeta(meta);
  return meta;
}

export async function importLocalFolderFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) throw new Error('未选择任何文件');

  const firstRel = (files[0].webkitRelativePath || files[0].name).replace(/\\/g, '/');
  const rootName = firstRel.includes('/') ? firstRel.split('/')[0] : '本地幻灯片项目';

  const slideNames = [];
  const ignoredSet = new Set();
  const toStore = [];
  let savedOrder = [];
  let totalBytes = 0;

  for (const f of files) {
    const full = (f.webkitRelativePath || f.name).replace(/\\/g, '/');
    const parts = full.split('/').filter(Boolean);
    const relParts = parts.length > 1 ? parts.slice(1) : parts;
    if (!relParts.length) continue;

    const top = relParts[0];
    if (top === '.slide_order.json' && relParts.length === 1) {
      try {
        const parsed = JSON.parse(await f.text());
        if (Array.isArray(parsed)) savedOrder = parsed;
      } catch {}
      continue;
    }
    if (top.startsWith('.')) continue;

    if (relParts.length === 1) {
      const ext = extOf(top);
      if (ext === '.html' || ext === '.htm') {
        if (f.size > MAX_IDB_FILE_BYTES) throw new Error(`文件 ${top} 超过 12MB 限制`);
        totalBytes += f.size;
        if (totalBytes > MAX_IDB_TOTAL_BYTES) throw new Error('项目体积超过浏览器本地 80MB 限制，建议使用 HTTPS 直连本地文件夹模式');
        slideNames.push(top);
        toStore.push({ relPath: top, blob: f, mime: 'text/html; charset=utf-8' });
      } else if (ext === '.css') {
        totalBytes += f.size;
        toStore.push({ relPath: top, blob: f, mime: 'text/css; charset=utf-8' });
      }
    } else if (top.toLowerCase() === 'assets') {
      const relPath = relParts.join('/');
      if (!ALLOWED_ASSET_EXTS.has(extOf(relPath))) continue;
      if (f.size > MAX_IDB_FILE_BYTES) continue;
      totalBytes += f.size;
      if (totalBytes > MAX_IDB_TOTAL_BYTES) throw new Error('项目资源总大小超过 80MB 浏览器存储上限');
      toStore.push({ relPath, blob: f, mime: f.type || guessMime(relPath) });
    } else if (relParts.length === 2 && (extOf(relParts[1]) === '.html' || extOf(relParts[1]) === '.htm')) {
      if (top.toLowerCase() !== 'exports') ignoredSet.add(top);
    }
  }

  const ordered = orderSlideNames(slideNames, savedOrder);
  const id = makeLocalId();
  const meta = {
    id,
    name: rootName,
    mode: 'idb',
    dirHandle: null,
    order: ordered,
    pinned: false,
    lastOpened: nowIso(),
    createdAt: nowIso(),
    hasBackup: false,
    ignoredSubdirs: Array.from(ignoredSet),
    coverSlide: ordered[0] || '',
    slideCount: ordered.length,
  };

  try {
    const db = await openDb();
    const tx = db.transaction(['projects', 'files'], 'readwrite');
    tx.objectStore('projects').put(meta);
    const fStore = tx.objectStore('files');
    for (const item of toStore) {
      fStore.put({
        projectId: id,
        relPath: item.relPath,
        blob: item.blob,
        mime: item.mime,
        updatedAt: nowIso(),
      });
    }
    await idbTxDone(tx);
  } catch (err) {
    if (err?.name === 'QuotaExceededError') {
      throw new Error('浏览器本地存储空间不足，请清理旧项目后重试');
    }
    throw err;
  }

  return meta;
}

export async function createLocalBlankProject(projectName, { useFSA = false } = {}) {
  const cleanName = (projectName || '').trim() || '未命名幻灯片';
  const slideName = 'slide_01_cover.html';
  const html = buildBlankSlideHtml(cleanName);

  if (useFSA && canUseFSA()) {
    const parentHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
    const baseFolder = cleanName.replace(/[\\/:*?"<>|]/g, '_').replace(/[. ]+$/, '') || 'domdeck_project';
    // Avoid silently overwriting an existing directory with the same name
    let safeFolder = baseFolder;
    let suffix = 2;
    while (true) {
      let exists = false;
      try {
        await parentHandle.getDirectoryHandle(safeFolder);
        exists = true;
      } catch {
        exists = false;
      }
      if (!exists) break;
      safeFolder = `${baseFolder}_${suffix}`;
      suffix += 1;
    }
    const projHandle = await parentHandle.getDirectoryHandle(safeFolder, { create: true });
    await fsaEnsureSubdir(projHandle, 'assets');
    await fsaWriteBlob(projHandle, slideName, html);
    await fsaWriteBlob(projHandle, '.slide_order.json', JSON.stringify([slideName], null, 2));

    const id = makeLocalId();
    const meta = {
      id,
      name: cleanName,
      mode: 'fsa',
      dirHandle: projHandle,
      order: [slideName],
      pinned: false,
      lastOpened: nowIso(),
      createdAt: nowIso(),
      hasBackup: false,
      ignoredSubdirs: [],
      coverSlide: slideName,
      slideCount: 1,
    };
    await saveLocalProjectMeta(meta);
    return meta;
  }

  const id = makeLocalId();
  const meta = {
    id,
    name: cleanName,
    mode: 'idb',
    dirHandle: null,
    order: [slideName],
    pinned: false,
    lastOpened: nowIso(),
    createdAt: nowIso(),
    hasBackup: false,
    ignoredSubdirs: [],
    coverSlide: slideName,
    slideCount: 1,
  };
  await saveLocalProjectMeta(meta);
  await putProjectFile(id, slideName, new Blob([html], { type: 'text/html; charset=utf-8' }), 'text/html; charset=utf-8');
  return meta;
}

// ---------- Asset URL Mapping & Dual-Layer Security Neutralization ----------

const CSS_URL_RE = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;

function lookupBlobUrl(relToBlob, relToBlobLower, resolved, raw) {
  const norm = normRelPath(raw);
  return (
    relToBlob.get(resolved) ||
    relToBlob.get(norm) ||
    relToBlobLower?.get(resolved.toLowerCase()) ||
    relToBlobLower?.get(norm.toLowerCase()) ||
    null
  );
}

function rewriteCssUrls(cssText, cssDir, relToBlob, reverseMap, relToBlobLower = null) {
  return String(cssText || '').replace(CSS_URL_RE, (full, quote, rawRef) => {
    const trimmed = rawRef.trim();
    if (!trimmed || /^(data:|blob:|https?:|#|\/\/)/i.test(trimmed)) return full;
    const resolved = resolveRelativePath(cssDir, trimmed);
    const localUrl = lookupBlobUrl(relToBlob, relToBlobLower, resolved, trimmed);
    if (localUrl) {
      if (reverseMap) reverseMap.set(localUrl, trimmed);
      return `url(${quote || '"'}${localUrl}${quote || '"'})`;
    }
    // Cloud built-in font library fallback (../assets/fonts/... or assets/fonts/...)
    const fontMatch = resolved.match(/(?:^|\/)assets\/fonts\/(.+)$/i);
    if (fontMatch) {
      const absFontUrl = `${window.location.origin}/assets/fonts/${fontMatch[1]}`;
      if (reverseMap) reverseMap.set(absFontUrl, trimmed);
      return `url(${quote || '"'}${absFontUrl}${quote || '"'})`;
    }
    return full;
  });
}

/**
 * Prepare a raw slide HTML string for safe, asset-complete rendering inside
 * <iframe sandbox="allow-same-origin" srcdoc="...">.
 * Returns { srcdoc, reverseMap }.
 */
export function prepareSlideForPreview(rawHtml, relToBlob, relToBlobLower = null) {
  const lowerMap = relToBlobLower || (() => {
    const m = new Map();
    for (const [k, v] of relToBlob.entries()) m.set(k.toLowerCase(), v);
    return m;
  })();
  const reverseMap = new Map();
  const parser = new DOMParser();
  const doc = parser.parseFromString(String(rawHtml || ''), 'text/html');

  // 1. Neutralize <script> tags losslessly (preserve original type & DOM position)
  for (const s of Array.from(doc.querySelectorAll('script'))) {
    const origType = s.getAttribute('type');
    s.setAttribute('data-sf-orig-type', origType === null ? '' : origType);
    s.setAttribute('type', 'application/x-domdeck-inert');
  }

  // 2. Neutralize <meta http-equiv="refresh"> and <base href>
  for (const m of Array.from(doc.querySelectorAll('meta[http-equiv]'))) {
    const he = (m.getAttribute('http-equiv') || '').trim();
    if (/^refresh$/i.test(he)) {
      m.setAttribute('data-sf-orig-http-equiv', he);
      m.removeAttribute('http-equiv');
    }
  }
  for (const b of Array.from(doc.querySelectorAll('base[href]'))) {
    b.setAttribute('data-sf-orig-base-href', b.getAttribute('href') || '');
    b.removeAttribute('href');
  }

  // 3. Neutralize nested <iframe>/<object>/<embed> losslessly (including srcdoc & original sandbox)
  for (const emb of Array.from(doc.querySelectorAll('iframe, object, embed'))) {
    const tag = emb.tagName.toLowerCase();
    const attr = tag === 'object' ? 'data' : 'src';
    if (emb.hasAttribute(attr)) {
      emb.setAttribute(`data-sf-orig-${attr}`, emb.getAttribute(attr) || '');
      emb.removeAttribute(attr);
    }
    if (tag === 'iframe') {
      if (emb.hasAttribute('srcdoc')) {
        emb.setAttribute('data-sf-orig-srcdoc', emb.getAttribute('srcdoc') || '');
        emb.removeAttribute('srcdoc');
      }
      emb.setAttribute('data-sf-orig-sandbox', emb.hasAttribute('sandbox') ? (emb.getAttribute('sandbox') || '') : '__NONE__');
      emb.setAttribute('sandbox', '');
    }
  }

  // 4. Rewrite <style> blocks
  for (const st of Array.from(doc.querySelectorAll('style'))) {
    if (st.textContent && /url\(/i.test(st.textContent)) {
      st.textContent = rewriteCssUrls(st.textContent, '', relToBlob, reverseMap, lowerMap);
    }
  }

  // 5. Walk all elements: neutralize on* handlers & javascript: URLs, rewrite local asset URLs
  for (const el of Array.from(doc.querySelectorAll('*'))) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const val = attr.value;

      // Neutralize inline event handlers (onclick, onerror, onload, ...)
      if (name.startsWith('on') && name.length > 2) {
        el.setAttribute(`data-sf-on-${name}`, val);
        el.removeAttribute(attr.name);
        continue;
      }

      // Neutralize javascript:/vbscript: URLs (strip control chars & whitespace to prevent java\tscript: bypass)
      if (['href', 'src', 'xlink:href', 'action', 'formaction'].includes(name)) {
        if (/^(javascript|vbscript):/i.test(val.replace(/[\u0000-\u001f\s]+/g, ''))) {
          el.setAttribute(`data-sf-orig-${name.replace(':', '-')}`, val);
          el.setAttribute(attr.name, name === 'href' ? '#' : '');
          continue;
        }
      }

      // Rewrite inline style url(...)
      if (name === 'style' && /url\(/i.test(val)) {
        const nextStyle = rewriteCssUrls(val, '', relToBlob, reverseMap, lowerMap);
        if (nextStyle !== val) el.setAttribute('style', nextStyle);
        continue;
      }

      // Rewrite relative <img src>, <source src>, <audio src>, <video poster>, <link href>, SVG <image href/xlink:href>
      const tag = el.tagName.toLowerCase();
      const isMediaSrc = (name === 'src' && ['img', 'source', 'audio', 'video'].includes(tag)) || (name === 'poster' && tag === 'video');
      const isCssLink = name === 'href' && tag === 'link' && /stylesheet/i.test(el.getAttribute('rel') || '');
      const isSvgHref = (name === 'href' || name === 'xlink:href') && (tag === 'image' || tag === 'feimage');

      if ((isMediaSrc || isCssLink || isSvgHref) && val && !/^(data:|blob:|https?:|#|\/\/)/i.test(val.trim())) {
        const resolved = resolveRelativePath('', val);
        const mapped = lookupBlobUrl(relToBlob, lowerMap, resolved, val);
        if (mapped) {
          const origKey = name === 'xlink:href' ? 'data-sf-orig-xlink-href' : `data-sf-orig-${name}`;
          el.setAttribute(origKey, val);
          el.setAttribute(attr.name, mapped);
          reverseMap.set(mapped, val);
        }
      }
    }
  }

  const doctype = doc.doctype ? `<!DOCTYPE ${doc.doctype.name}>` : '<!DOCTYPE html>';
  return {
    srcdoc: `${doctype}\n${doc.documentElement.outerHTML}`,
    reverseMap,
  };
}

// ---------- LocalDeckSession (Implements api.* Driver for /editor?local=<id>) ----------

export class LocalDeckSession {
  constructor(meta) {
    this.meta = meta;
    this.id = meta.id;
    this.mode = meta.mode; // 'fsa' | 'idb'
    this.dirHandle = meta.dirHandle || null;
    this.relToBlob = new Map();
    this.relToBlobLower = new Map();
    this.drafts = new Map();
    this.slides = [];
    this._blobUrls = [];
  }

  dispose() {
    for (const u of this._blobUrls) {
      try { URL.revokeObjectURL(u); } catch {}
    }
    this._blobUrls = [];
    this.relToBlob.clear();
    this.relToBlobLower.clear();
  }

  _registerBlob(relPath, blob) {
    const key = normRelPath(relPath);
    const old = this.relToBlob.get(key);
    if (old) {
      try { URL.revokeObjectURL(old); } catch {}
    }
    const url = URL.createObjectURL(blob);
    this._blobUrls.push(url);
    this.relToBlob.set(key, url);
    this.relToBlobLower.set(key.toLowerCase(), url);
    return url;
  }

  async init() {
    this.dispose();
    this.drafts = await getAllProjectDrafts(this.id);

    // 1. Collect all non-CSS assets first, then CSS files (so CSS url(...) can resolve against assets)
    const rawAssets = new Map();
    const cssFiles = new Map();

    if (this.mode === 'fsa') {
      const info = await inspectFsaDirectory(this.dirHandle);
      this.meta.order = info.slideNames;
      this.meta.slideCount = info.slideCount;
      this.meta.coverSlide = info.coverSlide;
      this.meta.hasBackup = info.hasBackup;

      // Root CSS + assets/**
      for await (const [name, handle] of this.dirHandle.entries()) {
        if (handle.kind === 'file' && extOf(name) === '.css') {
          cssFiles.set(name, await (await handle.getFile()).text());
        } else if (handle.kind === 'directory' && name.toLowerCase() === 'assets') {
          const sub = await fsaCollectAssets(handle, 'assets');
          for (const [k, f] of sub.entries()) {
            if (extOf(k) === '.css') cssFiles.set(k, await f.text());
            else rawAssets.set(k, f);
          }
        }
      }
    } else {
      const rows = await getAllProjectFiles(this.id);
      const htmlNames = [];
      for (const row of rows) {
        const rp = normRelPath(row.relPath);
        if (!rp.includes('/') && (extOf(rp) === '.html' || extOf(rp) === '.htm')) {
          htmlNames.push(rp);
        } else if (extOf(rp) === '.css') {
          cssFiles.set(rp, await row.blob.text());
        } else {
          rawAssets.set(rp, row.blob);
        }
      }
      this.meta.order = orderSlideNames(htmlNames, this.meta.order);
      this.meta.slideCount = this.meta.order.length;
      this.meta.coverSlide = this.meta.order[0] || '';
    }

    for (const [rel, blob] of rawAssets.entries()) {
      this._registerBlob(rel, blob);
    }
    for (const [rel, cssText] of cssFiles.entries()) {
      const cssDir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
      const rewritten = rewriteCssUrls(cssText, cssDir, this.relToBlob, null, this.relToBlobLower);
      this._registerBlob(rel, new Blob([rewritten], { type: 'text/css; charset=utf-8' }));
    }

    await this._rebuildSlideList();
    this.meta.lastOpened = nowIso();
    await saveLocalProjectMeta(this.meta);
    return this;
  }

  async _readRawSlideHtml(name) {
    if (this.drafts.has(name)) return this.drafts.get(name);
    if (this.mode === 'fsa') {
      return fsaReadText(this.dirHandle, name);
    }
    const db = await openDb();
    const tx = db.transaction('files', 'readonly');
    const row = await idbReq(tx.objectStore('files').get([this.id, name]));
    if (!row) throw new Error(`找不到幻灯片: ${name}`);
    return row.blob.text();
  }

  async _rebuildSlideList() {
    const out = [];
    for (const name of this.meta.order) {
      let title = name;
      try {
        const html = await this._readRawSlideHtml(name);
        title = extractTitleFromHtml(html, name);
      } catch {}
      out.push({ name, title, dirty: this.drafts.has(name) });
    }
    this.slides = out;
    this.meta.slideCount = out.length;
    this.meta.coverSlide = out[0]?.name || '';
    return out;
  }

  async getSlidePreview(name) {
    const rawHtml = await this._readRawSlideHtml(name);
    return prepareSlideForPreview(rawHtml, this.relToBlob, this.relToBlobLower);
  }

  // ---------- api.* Driver Methods ----------

  async getSlides() {
    return { deckDir: this.meta.name, slides: this.slides };
  }

  async updateDraft(name, html) {
    this.drafts.set(name, html);
    await putProjectDraft(this.id, name, html);
    const s = this.slides.find((x) => x.name === name);
    if (s) s.dirty = true;
    return { ok: true, dirtySlides: Array.from(this.drafts.keys()) };
  }

  async discardDraft(name) {
    this.drafts.delete(name);
    await deleteProjectDraft(this.id, name);
    await this._rebuildSlideList();
    return { ok: true, dirtySlides: Array.from(this.drafts.keys()), slides: this.slides };
  }

  async saveAll(extraDrafts = {}) {
    for (const [k, v] of Object.entries(extraDrafts || {})) {
      if (typeof k === 'string' && typeof v === 'string') {
        this.drafts.set(k, v);
      }
    }
    const snapshot = Array.from(this.drafts.entries());
    const saved = [];
    const backedUp = [];

    if (this.mode === 'fsa') {
      let backupDir = null;
      for (const [name, html] of snapshot) {
        const cleanHtml = html.replace(/\s+data-sf-shape="[^"]*"/g, '');
        // First-time automatic backup to .backup/
        try {
          const origFh = await this.dirHandle.getFileHandle(name);
          if (!backupDir) backupDir = await fsaEnsureSubdir(this.dirHandle, '.backup');
          let backupExists = false;
          try { await backupDir.getFileHandle(name); backupExists = true; } catch {}
          if (!backupExists) {
            await fsaWriteBlob(backupDir, name, await origFh.getFile());
            backedUp.push(name);
            this.meta.hasBackup = true;
          }
        } catch {}

        await fsaWriteBlob(this.dirHandle, name, cleanHtml);
        saved.push(name);
        this.drafts.delete(name);
        await deleteProjectDraft(this.id, name);
      }
      await saveLocalProjectMeta(this.meta);
      await this._rebuildSlideList();
      return { ok: true, saved, backedUp, mode: 'fsa' };
    }

    // IDB mode: persist into IndexedDB AND trigger clean HTML / ZIP download
    for (const [name, html] of snapshot) {
      const cleanHtml = html.replace(/\s+data-sf-shape="[^"]*"/g, '');
      await putProjectFile(this.id, name, new Blob([cleanHtml], { type: 'text/html; charset=utf-8' }), 'text/html; charset=utf-8');
      saved.push(name);
      this.drafts.delete(name);
      await deleteProjectDraft(this.id, name);
    }
    await saveLocalProjectMeta(this.meta);
    await this._rebuildSlideList();

    // Download clean output to user's computer
    const allFiles = await getAllProjectFiles(this.id);
    if (allFiles.length === 1 && saved.length <= 1) {
      const only = allFiles[0];
      triggerDownload(only.blob, only.relPath);
      return { ok: true, saved, backedUp, mode: 'idb', downloaded: only.relPath };
    }
    const zipEntries = allFiles.map((f) => ({ path: f.relPath, data: f.blob }));
    zipEntries.push({ path: '.slide_order.json', data: JSON.stringify(this.meta.order, null, 2) });
    const zipBlob = await buildZipBlob(zipEntries);
    const safeZipName = `${this.meta.name.replace(/[\\/:*?"<>|]/g, '_') || 'domdeck_project'}.zip`;
    triggerDownload(zipBlob, safeZipName);
    return { ok: true, saved, backedUp, mode: 'idb', downloaded: safeZipName };
  }

  async uploadAsset(filename, dataUrl) {
    if (!dataUrl || !dataUrl.includes(',')) throw new Error('无效的图片数据');
    const safeBase = String(filename || 'image.png').replace(/[^\w.\-\u4e00-\u9fff]/g, '_') || 'image.png';
    const ext = extOf(safeBase) || '.png';
    if (!ALLOWED_UPLOAD_EXTS.has(ext)) {
      throw new Error(`不支持的图片格式 ${ext}，仅支持 PNG/JPG/WebP/GIF`);
    }
    const stem = safeBase.slice(0, safeBase.length - ext.length) || 'image';

    const res = await fetch(dataUrl);
    const blob = await res.blob();
    if (blob.size > MAX_IDB_FILE_BYTES) throw new Error('单张图片超过 12MB 限制');

    let finalName = `${stem}${ext}`;
    let idx = 1;
    while (this.relToBlob.has(`assets/${finalName}`)) {
      finalName = `${stem}_${idx}${ext}`;
      idx += 1;
    }
    const relPath = `assets/${finalName}`;

    if (this.mode === 'fsa') {
      const assetsDir = await fsaEnsureSubdir(this.dirHandle, 'assets');
      await fsaWriteBlob(assetsDir, finalName, blob);
    } else {
      await putProjectFile(this.id, relPath, blob, blob.type || guessMime(finalName));
    }

    const previewUrl = this._registerBlob(relPath, blob);
    return { ok: true, relPath, previewUrl };
  }

  async _persistOrder() {
    if (this.mode === 'fsa') {
      await fsaWriteBlob(this.dirHandle, '.slide_order.json', JSON.stringify(this.meta.order, null, 2));
    }
    await saveLocalProjectMeta(this.meta);
  }

  async createSlide(afterName = '', title = '新建幻灯片') {
    let idx = 1;
    let newName = '';
    while (true) {
      newName = `slide_new_${String(idx).padStart(2, '0')}.html`;
      if (!this.meta.order.includes(newName)) break;
      idx += 1;
    }
    const html = buildBlankSlideHtml(title);
    if (this.mode === 'fsa') {
      await fsaWriteBlob(this.dirHandle, newName, html);
    } else {
      await putProjectFile(this.id, newName, new Blob([html], { type: 'text/html; charset=utf-8' }), 'text/html; charset=utf-8');
    }
    const pos = afterName && this.meta.order.includes(afterName) ? this.meta.order.indexOf(afterName) + 1 : this.meta.order.length;
    this.meta.order.splice(pos, 0, newName);
    await this._persistOrder();
    await this._rebuildSlideList();
    return { ok: true, newName, slides: this.slides };
  }

  async duplicateSlide(name) {
    const srcHtml = await this._readRawSlideHtml(name);
    const stem = name.replace(/\.html?$/i, '');
    let idx = 1;
    let newName = '';
    while (true) {
      newName = `${stem}_copy${idx === 1 ? '' : idx}.html`;
      if (!this.meta.order.includes(newName)) break;
      idx += 1;
    }
    if (this.mode === 'fsa') {
      await fsaWriteBlob(this.dirHandle, newName, srcHtml);
    } else {
      await putProjectFile(this.id, newName, new Blob([srcHtml], { type: 'text/html; charset=utf-8' }), 'text/html; charset=utf-8');
    }
    const pos = this.meta.order.includes(name) ? this.meta.order.indexOf(name) + 1 : this.meta.order.length;
    this.meta.order.splice(pos, 0, newName);
    await this._persistOrder();
    await this._rebuildSlideList();
    return { ok: true, newName, slides: this.slides };
  }

  async renameSlide(oldName, rawNew) {
    let safeNew = String(rawNew || '').trim().replace(/[\\/:*?"<>|]/g, '_');
    if (!safeNew) throw new Error('文件名不能为空');
    if (!safeNew.toLowerCase().endsWith('.html')) safeNew += '.html';
    if (safeNew.startsWith('.') || safeNew.toLowerCase() === '.html') throw new Error('无效的文件名');
    if (safeNew === oldName) return { ok: true, oldName, newName: safeNew, slides: this.slides };
    if (this.meta.order.includes(safeNew)) throw new Error(`已存在同名文件: ${safeNew}`);

    const html = await this._readRawSlideHtml(oldName);
    if (this.mode === 'fsa') {
      await fsaWriteBlob(this.dirHandle, safeNew, html);
      try { await this.dirHandle.removeEntry(oldName); } catch {}
    } else {
      await putProjectFile(this.id, safeNew, new Blob([html], { type: 'text/html; charset=utf-8' }), 'text/html; charset=utf-8');
      await deleteProjectFile(this.id, oldName);
    }
    if (this.drafts.has(oldName)) {
      const d = this.drafts.get(oldName);
      this.drafts.delete(oldName);
      this.drafts.set(safeNew, d);
      await deleteProjectDraft(this.id, oldName);
      await putProjectDraft(this.id, safeNew, d);
    }
    this.meta.order = this.meta.order.map((x) => (x === oldName ? safeNew : x));
    await this._persistOrder();
    await this._rebuildSlideList();
    return { ok: true, oldName, newName: safeNew, slides: this.slides };
  }

  async deleteSlide(name) {
    if (this.meta.order.length <= 1) throw new Error('至少保留一页幻灯片');
    if (this.mode === 'fsa') {
      try {
        const fh = await this.dirHandle.getFileHandle(name);
        const trashDir = await fsaEnsureSubdir(this.dirHandle, '.trash');
        await fsaWriteBlob(trashDir, `${Date.now()}_${name}`, await fh.getFile());
        await this.dirHandle.removeEntry(name);
      } catch {}
    } else {
      await deleteProjectFile(this.id, name);
    }
    this.drafts.delete(name);
    await deleteProjectDraft(this.id, name);
    this.meta.order = this.meta.order.filter((x) => x !== name);
    await this._persistOrder();
    await this._rebuildSlideList();
    return { ok: true, deleted: name, slides: this.slides };
  }

  async reorderSlides(order) {
    this.meta.order = orderSlideNames(this.meta.order, order);
    await this._persistOrder();
    await this._rebuildSlideList();
    return { ok: true, slides: this.slides };
  }
}

/** Build a cover preview srcdoc for a local project card on /projects */
export async function buildLocalCoverSrcdoc(meta) {
  if (!meta?.coverSlide) return null;
  if (meta.mode === 'fsa') {
    const perm = await queryDirPermission(meta.dirHandle, 'read');
    if (perm !== 'granted') return null;
  }
  const session = new LocalDeckSession(meta);
  try {
    await session.init();
    const { srcdoc } = await session.getSlidePreview(meta.coverSlide);
    // Keep blob URLs alive on window for card lifetime; caller may revoke on reload
    return { srcdoc, dispose: () => session.dispose() };
  } catch {
    session.dispose();
    return null;
  }
}
