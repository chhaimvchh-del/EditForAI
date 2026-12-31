import { computeCrop } from './lib/geometry.js';
import { putCapture, pruneCaptures, appendCaptureToWorkPage } from './lib/db.js';

const EDITOR_URL = chrome.runtime.getURL('editor/editor.html');

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') });
  }
});

// 点工具栏图标：直接截取当前整屏，并在当前网页上弹出全部标注工具（一步到位）。
chrome.action.onClicked.addListener((tab) => {
  startDirectCapture(tab).catch((err) => console.error('[EditForAI] direct capture failed', err));
});

// 快捷键（默认 Alt/Option+Shift+S）：进入框选取景器（拖拽区域 / 单击元素 / Enter 整屏）。
chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== 'capture-region') return;
  (async () => {
    let target = tab && tab.id ? tab : null;
    if (!target) {
      const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
      target = active;
    }
    if (target) await startPicker(target);
  })().catch((err) => console.error('[EditForAI] region command failed', err));
});

/** 点图标直达编辑器：整屏截图 → 追加到工作页 → 页内浮层打开全部工具。 */
async function startDirectCapture(tab) {
  if (!tab || !tab.id) return;
  if (isRestrictedUrl(tab.url || '')) {
    await captureWithoutPicker(tab);
    return;
  }
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content/embed.js'] });
    const metaResults = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        if (window.__snapSpecPicker || window.__snapSpecEditorOverlay?.isOpen?.()) return { alreadyOpen: true };
        return {
          alreadyOpen: false,
          page: {
            url: location.href,
            title: document.title || '',
            viewport: { width: window.innerWidth, height: window.innerHeight },
            scroll: { x: Math.round(window.scrollX), y: Math.round(window.scrollY) },
            dpr: window.devicePixelRatio || 1,
            capturedAt: Date.now(),
          },
        };
      },
    });
    const info = metaResults && metaResults[0] && metaResults[0].result;
    if (!info) throw new Error('无法读取当前页面');
    if (info.alreadyOpen) return;

    const result = await captureAndStore({
      windowId: tab.windowId,
      rect: null,
      element: null,
      page: info.page,
      tab,
    });
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: (args) => {
        window.__snapSpecEditorOverlay?.open(args.id, args.workPageId);
      },
      args: [{ id: result.id, workPageId: result.workPageId }],
    });
  } catch (err) {
    // 页面不允许注入（PDF 阅读器等）或浮层脚本失败：退回整屏截图 + 独立编辑器标签页
    console.warn('[EditForAI] direct overlay failed, falling back to tab', err);
    await captureWithoutPicker(tab);
  }
}

function isRestrictedUrl(url = '') {
  return (
    /^(chrome|edge|about|devtools|view-source|chrome-extension|moz-extension):/i.test(url) ||
    /^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)/i.test(url)
  );
}

async function startPicker(tab) {
  if (!tab || !tab.id) return;

  if (isRestrictedUrl(tab.url || '')) {
    await captureWithoutPicker(tab);
    return;
  }

  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['content/overlay.js'],
    });
  } catch (err) {
    // PDF 阅读器、内置页面等无法注入脚本，退回整屏截图。
    await captureWithoutPicker(tab);
  }
}

/** 无法框选时：直接截取当前可见区域并打开编辑器。 */
async function captureWithoutPicker(tab) {
  try {
    const page = {
      url: tab.url || '',
      title: tab.title || '',
      viewport: null,
      scroll: null,
      dpr: null,
      capturedAt: Date.now(),
    };
    const result = await captureAndStore({ windowId: tab.windowId, rect: null, element: null, page, tab });
    await openOrFocusEditor(result.id, result.workPageId);
  } catch (err) {
    const qs = new URLSearchParams({
      error: 'restricted',
      title: tab?.title || '',
      url: tab?.url || '',
    });
    await chrome.tabs.create({ url: `${EDITOR_URL}?${qs.toString()}` });
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'SNAPSPEC_CAPTURE') {
    // 取景器框选完成：只负责截图 / 裁剪 / 落库 / 追加到工作页；
    // 由取景器在当前网页里直接弹出编辑器浮层（无需新开标签页）。
    const tab = sender.tab;
    captureAndStore({
      windowId: tab?.windowId,
      rect: message.rect || null,
      element: message.element || null,
      page: message.page || {},
      tab,
    })
      .then((result) => sendResponse(result))
      .catch((err) => {
        console.error('[EditForAI] capture failed', err);
        sendResponse({ ok: false, error: toFriendlyError(err) });
      });
    return true;
  }

  if (message?.type === 'SNAPSPEC_OPEN_EDITOR_TAB') {
    // 浮层被页面 CSP 拦截 / 超时未就绪时的兜底：用独立编辑器标签页打开。
    openOrFocusEditor(String(message.captureId || ''), String(message.workPageId || ''))
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
    return true;
  }

  return undefined;
});

function toFriendlyError(err) {
  const msg = String(err?.message || err || '');
  if (/activeTab|permission|not allowed|Cannot access/i.test(msg)) {
    return '当前页面不允许扩展截图，请刷新页面后重试';
  }
  if (/MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND|quota/i.test(msg)) {
    return '截图太频繁了，请稍等一秒再试';
  }
  return '截图失败，请重试';
}

async function captureAndStore({ windowId, rect, element, page, tab }) {
  const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
  const rawBlob = dataUrlToBlob(dataUrl);
  const bitmap = await createImageBitmap(rawBlob);

  let outputBlob = rawBlob;
  let width = bitmap.width;
  let height = bitmap.height;
  let crop = null;

  const viewport = page?.viewport;
  if (rect && viewport && viewport.width > 0 && viewport.height > 0 && rect.w >= 1 && rect.h >= 1) {
    const c = computeCrop(rect, viewport, bitmap.width, bitmap.height);
    const canvas = new OffscreenCanvas(c.sw, c.sh);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, c.sx, c.sy, c.sw, c.sh, 0, 0, c.sw, c.sh);
    outputBlob = await canvas.convertToBlob({ type: 'image/png' });
    width = c.sw;
    height = c.sh;
    crop = { x: c.sx, y: c.sy, w: c.sw, h: c.sh, scaleX: c.scaleX, scaleY: c.scaleY };
  }
  if (typeof bitmap.close === 'function') bitmap.close();

  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const record = {
    id,
    createdAt: Date.now(),
    blob: outputBlob,
    meta: {
      page: {
        url: page?.url || tab?.url || '',
        title: page?.title || tab?.title || '',
        viewport: page?.viewport || null,
        scroll: page?.scroll || null,
        dpr: page?.dpr || null,
        capturedAt: page?.capturedAt || Date.now(),
      },
      element: element || null,
      crop,
      image: { width, height },
    },
  };

  await putCapture(record);
  pruneCaptures(40).catch(() => {});

  // 每张新截图自动追加到当前工作页（同一页收集全部信息）。
  const workPage = await appendCaptureToWorkPage(id);
  return { ok: true, id, workPageId: workPage.id };
}

/** 通过握手找到还开着的编辑器标签页（编辑器会应答自己的 tabId）；找不到返回 0。 */
async function findEditorTab() {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'SNAPSPEC_WHO_IS_EDITOR' });
    return res && res.tabId ? res.tabId : 0;
  } catch (_) {
    return 0;
  }
}

/** 复用已有的编辑器标签页；不存在时新建。 */
async function openOrFocusEditor(captureId, workPageId) {
  const editorUrl = `${EDITOR_URL}?capture=${encodeURIComponent(captureId)}&wp=${encodeURIComponent(workPageId)}`;
  const tabId = await findEditorTab();
  if (tabId) {
    try {
      const tab = await chrome.tabs.get(tabId);
      await chrome.tabs.update(tabId, { url: editorUrl, active: true });
      try {
        await chrome.windows.update(tab.windowId, { focused: true });
      } catch (_) {}
      return;
    } catch (_) {
      // 标签页已关闭：继续走新建
    }
  }
  await chrome.tabs.create({ url: editorUrl });
}

function dataUrlToBlob(dataUrl) {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) throw new Error('Invalid screenshot data');
  const header = dataUrl.slice(0, comma);
  const mime = /data:([^;]+)/.exec(header)?.[1] || 'image/png';
  const binary = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}
