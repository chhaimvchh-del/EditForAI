/**
 * EditForAI 页面内编辑器浮层（点工具栏图标直接弹出全部工具时使用）。
 * 注入到当前标签页后，由后台调用 window.__snapSpecEditorOverlay.open(captureId, workPageId)。
 */
(() => {
  if (window.__snapSpecEditorOverlay) return;

  let host = null;
  let frame = null;
  let openState = false;
  let ready = false;
  let fallbackTimer = null;
  let messageListener = null;

  function cleanup() {
    if (fallbackTimer) clearTimeout(fallbackTimer);
    fallbackTimer = null;
    ready = false;
    if (messageListener) {
      window.removeEventListener('message', messageListener);
      messageListener = null;
    }
    if (frame) {
      try {
        frame.src = 'about:blank';
      } catch (_) {}
    }
    if (host) {
      host.remove();
      host = null;
    }
    frame = null;
    openState = false;
  }

  function open(captureId, workPageId) {
    if (openState) return;
    openState = true;
    ready = false;

    host = document.createElement('div');
    host.id = 'snapspec-editor-host';
    host.style.cssText = 'all: initial; position: fixed; inset: 0; z-index: 2147483647;';
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host { all: initial; }
        .frame {
          position: fixed; inset: 0; width: 100vw; height: 100vh;
          display: block; border: 0; background: #14151b;
        }
      </style>
      <iframe class="frame" title="EditForAI 编辑器" allow="microphone; clipboard-write; clipboard-read"></iframe>
    `;
    frame = shadow.querySelector('iframe');
    document.documentElement.appendChild(host);
    frame.src = chrome.runtime.getURL(
      `editor/editor.html?capture=${encodeURIComponent(captureId)}&wp=${encodeURIComponent(workPageId)}&embedded=1`,
    );

    messageListener = (e) => {
      if (!openState || !frame || e.source !== frame.contentWindow || !e.data) return;
      if (e.data.type === 'SNAPSPEC_EDITOR_READY') {
        ready = true;
        if (fallbackTimer) {
          clearTimeout(fallbackTimer);
          fallbackTimer = null;
        }
      } else if (e.data.type === 'SNAPSPEC_CLOSE_EDITOR') {
        cleanup();
      }
    };
    window.addEventListener('message', messageListener);

    // 页面 CSP 拦截 iframe 时收不到 READY：约 2.2 秒后退回独立编辑器标签页
    fallbackTimer = setTimeout(() => {
      if (openState && !ready) {
        try {
          chrome.runtime
            .sendMessage({ type: 'SNAPSPEC_OPEN_EDITOR_TAB', captureId, workPageId })
            .catch(() => {});
        } catch (_) {}
        cleanup();
      }
    }, 2200);

    try {
      frame.focus();
    } catch (_) {}
  }

  window.__snapSpecEditorOverlay = {
    open,
    close: cleanup,
    isOpen: () => openState,
  };
})();
