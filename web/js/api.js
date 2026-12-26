// REST API client for DomDeck local Python backend,
// with transparent client-side LocalDeckSession driver override for zero-cloud-storage mode.

async function req(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `请求失败 (${res.status})`);
  }
  return data;
}

let _localDriver = null;

export const api = {
  setLocalDriver(driver) {
    _localDriver = driver || null;
  },
  getLocalDriver() {
    return _localDriver;
  },
  getConfig: () => req('/api/config'),
  getSlides: () => (_localDriver ? _localDriver.getSlides() : req('/api/slides')),
  browse: (mode = 'folder') =>
    req('/api/browse', { method: 'POST', body: JSON.stringify({ mode }) }),
  openDeck: (path) =>
    req('/api/open-deck', { method: 'POST', body: JSON.stringify({ path }) }),
  openProjectById: (id) =>
    req('/api/projects/open', { method: 'POST', body: JSON.stringify({ id }) }),
  updateDraft: (name, html) =>
    _localDriver
      ? _localDriver.updateDraft(name, html)
      : req('/api/drafts/update', { method: 'POST', body: JSON.stringify({ name, html }) }),
  discardDraft: (name) =>
    _localDriver
      ? _localDriver.discardDraft(name)
      : req('/api/drafts/discard', { method: 'POST', body: JSON.stringify({ name }) }),
  saveSlide: (name, html) =>
    _localDriver
      ? _localDriver.saveAll({ [name]: html })
      : req('/api/slides/save', { method: 'POST', body: JSON.stringify({ name, html }) }),
  saveAll: (drafts = {}) =>
    _localDriver
      ? _localDriver.saveAll(drafts)
      : req('/api/slides/save-all', { method: 'POST', body: JSON.stringify({ drafts }) }),
  uploadAsset: (filename, dataUrl) =>
    _localDriver
      ? _localDriver.uploadAsset(filename, dataUrl)
      : req('/api/upload-asset', { method: 'POST', body: JSON.stringify({ filename, dataUrl }) }),
  createSlide: (afterName = '', title = '新建幻灯片') =>
    _localDriver
      ? _localDriver.createSlide(afterName, title)
      : req('/api/slides/create', { method: 'POST', body: JSON.stringify({ afterName, title }) }),
  renameSlide: (oldName, newName) =>
    _localDriver
      ? _localDriver.renameSlide(oldName, newName)
      : req('/api/slides/rename', { method: 'POST', body: JSON.stringify({ oldName, newName }) }),
  deleteSlide: (name) =>
    _localDriver
      ? _localDriver.deleteSlide(name)
      : req('/api/slides/delete', { method: 'POST', body: JSON.stringify({ name }) }),
  reorderSlides: (order) =>
    _localDriver
      ? _localDriver.reorderSlides(order)
      : req('/api/slides/reorder', { method: 'POST', body: JSON.stringify({ order }) }),
  duplicateSlide: (name) =>
    _localDriver
      ? _localDriver.duplicateSlide(name)
      : req('/api/slides/duplicate', { method: 'POST', body: JSON.stringify({ name }) }),
  exportPng: (name) =>
    req('/api/export/png', { method: 'POST', body: JSON.stringify({ name }) }),
  exportPptx: () =>
    req('/api/export/pptx', { method: 'POST', body: JSON.stringify({}) }),
};
