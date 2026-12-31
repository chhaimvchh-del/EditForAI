/** IndexedDB 封装：background（service worker）与 editor 页面共用同一扩展源。 */

const DB_NAME = 'snapspec';
const DB_VERSION = 2;
export const STORE_CAPTURES = 'captures';
export const STORE_DRAFTS = 'drafts';
export const STORE_WORKPAGES = 'workpages';

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_CAPTURES)) {
        db.createObjectStore(STORE_CAPTURES, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_DRAFTS)) {
        db.createObjectStore(STORE_DRAFTS, { keyPath: 'captureId' });
      }
      if (!db.objectStoreNames.contains(STORE_WORKPAGES)) {
        db.createObjectStore(STORE_WORKPAGES, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('无法打开本地数据库'));
  });
  return dbPromise;
}

function tx(store, mode, fn) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(store, mode);
        const s = t.objectStore(store);
        let req;
        try {
          req = fn(s);
        } catch (err) {
          reject(err);
          return;
        }
        t.oncomplete = () => resolve(req && typeof req === 'object' && 'result' in req ? req.result : undefined);
        t.onerror = () => reject(t.error || new Error('本地存储失败'));
        t.onabort = () => reject(t.error || new Error('本地存储被中止'));
      }),
  );
}

export function putCapture(record) {
  return tx(STORE_CAPTURES, 'readwrite', (store) => store.put(record));
}

export function getCapture(id) {
  return tx(STORE_CAPTURES, 'readonly', (store) => store.get(id));
}

export function deleteCapture(id) {
  return tx(STORE_CAPTURES, 'readwrite', (store) => store.delete(id));
}

export function getAllCaptures() {
  return tx(STORE_CAPTURES, 'readonly', (store) => store.getAll());
}

/** 只保留最近的 max 张截图（及其草稿），并从工作页里移除，避免本地存储无限增长。 */
export async function pruneCaptures(max = 40) {
  const all = await getAllCaptures();
  if (!Array.isArray(all) || all.length <= max) return 0;
  const sorted = all.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const stale = sorted.slice(max);
  const staleIds = new Set(stale.map((r) => r.id));
  for (const rec of stale) {
    await deleteCapture(rec.id);
    await deleteDraft(rec.id);
  }
  try {
    const pages = await getAllWorkPages();
    for (const page of pages || []) {
      const next = (page.captureIds || []).filter((id) => !staleIds.has(id));
      if (next.length !== (page.captureIds || []).length) {
        await putWorkPage({ ...page, captureIds: next, updatedAt: Date.now() });
      }
    }
  } catch (_) {}
  return stale.length;
}

export function saveDraft(draft) {
  return tx(STORE_DRAFTS, 'readwrite', (store) => store.put(draft));
}

export function getDraft(captureId) {
  return tx(STORE_DRAFTS, 'readonly', (store) => store.get(captureId));
}

export function deleteDraft(captureId) {
  return tx(STORE_DRAFTS, 'readwrite', (store) => store.delete(captureId));
}

/* ------------------------------------------------------------------ */
/* 工作页（Work Page）：一页收集全部截图与备注，统一交给 AI            */
/* ------------------------------------------------------------------ */

export function putWorkPage(page) {
  return tx(STORE_WORKPAGES, 'readwrite', (store) => store.put(page));
}

export function getWorkPage(id) {
  return tx(STORE_WORKPAGES, 'readonly', (store) => store.get(id));
}

export function deleteWorkPage(id) {
  return tx(STORE_WORKPAGES, 'readwrite', (store) => store.delete(id));
}

export function getAllWorkPages() {
  return tx(STORE_WORKPAGES, 'readonly', (store) => store.getAll());
}

export async function createWorkPage({ captureIds = [], overallNote = '', title = '' } = {}) {
  const now = Date.now();
  const page = {
    id: `wp_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    captureIds: [...captureIds],
    overallNote: String(overallNote || ''),
    title: String(title || ''),
    createdAt: now,
    updatedAt: now,
  };
  await putWorkPage(page);
  return page;
}

export async function getCurrentWorkPageId() {
  try {
    const s = await chrome.storage.local.get({ currentWorkPageId: '' });
    return s.currentWorkPageId || '';
  } catch (_) {
    return '';
  }
}

export async function setCurrentWorkPageId(id) {
  try {
    await chrome.storage.local.set({ currentWorkPageId: id || '' });
  } catch (_) {}
}

/** 取当前工作页；没有或已丢失时自动创建一个。 */
export async function getOrCreateCurrentWorkPage() {
  const id = await getCurrentWorkPageId();
  if (id) {
    const page = await getWorkPage(id);
    if (page) return page;
  }
  const page = await createWorkPage();
  await setCurrentWorkPageId(page.id);
  return page;
}

/** 把一张新截图追加到工作页（默认当前工作页），并设为当前工作页。 */
export async function appendCaptureToWorkPage(captureId, workPageId = '') {
  let page = null;
  if (workPageId) page = await getWorkPage(workPageId);
  if (!page) page = await getOrCreateCurrentWorkPage();
  if (!Array.isArray(page.captureIds)) page.captureIds = [];
  if (!page.captureIds.includes(captureId)) page.captureIds.push(captureId);
  page.updatedAt = Date.now();
  await putWorkPage(page);
  await setCurrentWorkPageId(page.id);
  return page;
}

export async function clearAllData() {
  await tx(STORE_CAPTURES, 'readwrite', (store) => store.clear());
  await tx(STORE_DRAFTS, 'readwrite', (store) => store.clear());
  await tx(STORE_WORKPAGES, 'readwrite', (store) => store.clear());
  try {
    await chrome.storage.local.remove('currentWorkPageId');
  } catch (_) {}
}
