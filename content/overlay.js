/**
 * EditForAI 页面取景器（注入到当前标签页的经典脚本，无外部依赖）。
 * 交互：拖拽框选任意区域；单击直接截取元素；Enter 截整屏；Esc / 右键取消。
 */
(() => {
  // 再次触发快捷键时，如果取景器已经打开，则关闭它（toggle）。
  if (window.__snapSpecPicker) {
    window.__snapSpecPicker.cancel();
    return;
  }

  const host = document.createElement('div');
  host.id = 'snapspec-picker-host';
  host.style.cssText = 'all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: none;';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
    <style>
      :host { all: initial; }
      * { box-sizing: border-box; }
      .wrap {
        position: fixed; inset: 0; pointer-events: none;
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
        -webkit-font-smoothing: antialiased;
      }
      .hover {
        position: fixed; display: none; border: 2px solid #7c6cff; border-radius: 4px;
        background: rgba(124, 108, 255, 0.08);
        box-shadow: 0 0 0 1px rgba(255,255,255,0.55) inset;
        transition: none;
      }
      .sel {
        position: fixed; display: none; border: 2px solid #9d8fff; border-radius: 3px;
        background: rgba(124, 108, 255, 0.10);
        box-shadow: 0 0 0 9999px rgba(9, 10, 20, 0.42), 0 0 0 1px rgba(255,255,255,0.5) inset;
      }
      .sel::before, .sel::after {
        content: ""; position: absolute; width: 8px; height: 8px; border-radius: 50%;
        background: #ffffff; border: 2px solid #6c5ce7; box-shadow: 0 1px 4px rgba(0,0,0,0.3);
      }
      .sel::before { left: -6px; top: -6px; }
      .sel::after { right: -6px; bottom: -6px; }
      .tag {
        position: fixed; display: none; max-width: 320px; padding: 6px 10px;
        border-radius: 8px; background: #12131c; color: #ffffff;
        font-size: 12px; font-weight: 600; line-height: 1.3; letter-spacing: 0.01em;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        box-shadow: 0 8px 24px rgba(0,0,0,0.28);
      }
      .tag .dim { color: #a9adbd; font-weight: 500; margin-left: 6px; }
      .size {
        position: fixed; display: none; padding: 4px 8px; border-radius: 6px;
        background: #6c5ce7; color: #ffffff; font-size: 12px; font-weight: 700;
        font-variant-numeric: tabular-nums; box-shadow: 0 4px 12px rgba(30,20,90,0.35);
        white-space: nowrap;
      }
      .hint {
        position: fixed; left: 50%; bottom: 28px; transform: translateX(-50%);
        display: flex; align-items: center; gap: 10px; max-width: calc(100vw - 32px);
        padding: 10px 16px; border-radius: 999px;
        background: rgba(17, 18, 28, 0.94); color: #f3f3f8;
        font-size: 13px; line-height: 1.2; white-space: nowrap;
        box-shadow: 0 12px 36px rgba(0, 0, 0, 0.34), 0 0 0 1px rgba(255,255,255,0.08) inset;
        backdrop-filter: blur(10px);
      }
      .hint b { color: #ffffff; font-weight: 600; }
      .hint .dot {
        width: 8px; height: 8px; border-radius: 50%; flex: none;
        background: linear-gradient(135deg, #8b7cff, #ff5a4f);
        box-shadow: 0 0 0 3px rgba(139, 124, 255, 0.22);
      }
      .hint .divider { width: 1px; height: 14px; background: rgba(255,255,255,0.18); }
      .hint kbd {
        display: inline-block; padding: 1px 6px; margin-right: 3px; border-radius: 5px;
        background: rgba(255,255,255,0.12); border: 1px solid rgba(255,255,255,0.12);
        font: inherit; font-size: 11px; font-weight: 600; color: #ffffff;
      }
      .hint .brand { color: #b9b0ff; font-weight: 700; letter-spacing: 0.02em; }
      .hint .error { color: #ffb4ad; font-weight: 600; }
      .hint .muted { color: #b9bcc9; }
      @media (max-width: 560px) {
        .hint .wide-only { display: none; }
      }
      .editor-frame {
        position: fixed; inset: 0; width: 100vw; height: 100vh;
        display: none; border: 0; background: #14151b;
        pointer-events: auto;
      }
    </style>
    <div class="wrap">
      <div class="hover" id="hover"></div>
      <div class="sel" id="sel"></div>
      <div class="tag" id="hoverTag"></div>
      <div class="size" id="sizeTag"></div>
      <div class="hint" id="hint">
        <span class="dot"></span>
        <span class="brand">EditForAI</span>
        <span class="divider"></span>
        <span id="hintMain"><b>拖拽框选</b> <span class="muted">或</span> <b>单击元素</b></span>
        <span class="error" id="hintError" style="display:none"></span>
        <span class="divider wide-only"></span>
        <span class="wide-only"><kbd>Enter</kbd>整屏</span>
        <span class="wide-only"><kbd>Esc</kbd>取消</span>
      </div>
      <iframe class="editor-frame" id="editorFrame" title="EditForAI 编辑器" allow="microphone; clipboard-write; clipboard-read"></iframe>
    </div>
  `;

  const $ = (id) => shadow.getElementById(id);
  const hoverEl = $('hover');
  const selEl = $('sel');
  const hoverTag = $('hoverTag');
  const sizeTag = $('sizeTag');
  const hintMain = $('hintMain');
  const hintError = $('hintError');
  const hintEl = $('hint');
  const editorFrame = $('editorFrame');

  const previousCursor = document.documentElement.style.cursor;
  document.documentElement.style.cursor = 'crosshair';
  document.documentElement.appendChild(host);

  let locked = false;
  let start = null; // { x, y, target }
  let dragging = false;
  let currentHoverEl = null;
  let errorTimer = null;
  let editorReady = false;
  let editorFallbackTimer = null;
  let editorOverlayOpen = false;

  const DRAG_THRESHOLD = 5;

  function clamp(n, min, max) {
    return Math.min(Math.max(n, min), max);
  }

  function viewport() {
    return { width: window.innerWidth, height: window.innerHeight };
  }

  function intersectViewport(r) {
    const x = clamp(r.left, 0, window.innerWidth);
    const y = clamp(r.top, 0, window.innerHeight);
    const right = clamp(r.right, 0, window.innerWidth);
    const bottom = clamp(r.bottom, 0, window.innerHeight);
    return { x, y, w: Math.max(0, right - x), h: Math.max(0, bottom - y) };
  }

  function dragRect(x, y, origin = start) {
    const x1 = clamp(origin.x, 0, window.innerWidth);
    const y1 = clamp(origin.y, 0, window.innerHeight);
    const x2 = clamp(x, 0, window.innerWidth);
    const y2 = clamp(y, 0, window.innerHeight);
    return {
      x: Math.min(x1, x2),
      y: Math.min(y1, y2),
      w: Math.abs(x2 - x1),
      h: Math.abs(y2 - y1),
    };
  }

  function setBox(el, r) {
    el.style.left = `${r.x}px`;
    el.style.top = `${r.y}px`;
    el.style.width = `${r.w}px`;
    el.style.height = `${r.h}px`;
  }

  function findElementAt(x, y) {
    const el = document.elementFromPoint(x, y);
    if (!el || el === host) return null;
    return el;
  }

  function isFullPageElement(el) {
    if (!el) return true;
    return el === document.documentElement || el === document.body;
  }

  function hoverElement(el, clientX, clientY) {
    if (locked) return;
    if (!el || isFullPageElement(el)) {
      hoverEl.style.display = 'none';
      hoverTag.style.display = 'none';
      currentHoverEl = null;
      return;
    }
    if (el !== currentHoverEl) {
      currentHoverEl = el;
      const r = intersectViewport(el.getBoundingClientRect());
      if (r.w < 2 || r.h < 2) {
        hoverEl.style.display = 'none';
        hoverTag.style.display = 'none';
        return;
      }
      setBox(hoverEl, r);
      hoverEl.style.display = 'block';
      const label = `${elementLabel(el)}`;
      hoverTag.innerHTML = '';
      const name = document.createElement('span');
      name.textContent = label;
      const dim = document.createElement('span');
      dim.className = 'dim';
      dim.textContent = `${Math.round(r.w)} × ${Math.round(r.h)}`;
      hoverTag.append(name, dim);
      hoverTag.style.display = 'block';
      const tagW = Math.min(320, hoverTag.offsetWidth || 200);
      const left = clamp(clientX + 14, 8, window.innerWidth - tagW - 8);
      const top = clientY + 20 > window.innerHeight - 40 ? clientY - 38 : clientY + 20;
      hoverTag.style.left = `${left}px`;
      hoverTag.style.top = `${top}px`;
    }
  }

  function elementLabel(el) {
    const tag = el.tagName ? el.tagName.toLowerCase() : 'element';
    let label = tag;
    const id = el.id ? `#${el.id}` : '';
    label += id;
    if (!id && el.classList && el.classList.length) {
      label += `.${Array.from(el.classList)[0]}`;
    }
    const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 22);
    if (text) label += ` 「${text}${text.length >= 22 ? '…' : ''}」`;
    return label.length > 42 ? `${label.slice(0, 41)}…` : label;
  }

  function updateErrored() {
    if (errorTimer) clearTimeout(errorTimer);
    hintError.textContent = '';
    hintError.style.display = 'none';
    hintMain.style.display = '';
  }

  function showError(message) {
    if (errorTimer) clearTimeout(errorTimer);
    hintMain.style.display = 'none';
    hintError.textContent = message;
    hintError.style.display = '';
  }

  function onPointerDown(e) {
    if (locked) return;
    if (e.button === 2) {
      cancel();
      return;
    }
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    updateErrored();
    if (hintError) hintError.style.display = 'none';
    hintMain.style.display = '';
    start = {
      x: e.clientX,
      y: e.clientY,
      target: findElementAt(e.clientX, e.clientY),
    };
    dragging = false;
  }

  function onPointerMove(e) {
    if (locked) return;
    if (start) {
      e.preventDefault();
      e.stopImmediatePropagation();
      const moved = Math.hypot(e.clientX - start.x, e.clientY - start.y) > DRAG_THRESHOLD;
      if (moved || dragging) {
        dragging = true;
        const r = dragRect(e.clientX, e.clientY);
        setBox(selEl, r);
        selEl.style.display = 'block';
        hoverEl.style.display = 'none';
        hoverTag.style.display = 'none';
        const w = Math.round(r.w);
        const h = Math.round(r.h);
        sizeTag.textContent = `${w} × ${h}`;
        sizeTag.style.display = 'block';
        const tw = sizeTag.offsetWidth || 72;
        const left = clamp(r.x + r.w - tw, 8, window.innerWidth - tw - 8);
        const top = r.y + r.h + 10 + 24 > window.innerHeight ? r.y - 30 : r.y + r.h + 10;
        sizeTag.style.left = `${left}px`;
        sizeTag.style.top = `${top}px`;
      } else {
        hoverElement(findElementAt(e.clientX, e.clientY), e.clientX, e.clientY);
      }
      return;
    }
    // 未按下时只做悬停高亮（不拦截页面滚动等非指针行为）。
    hoverElement(findElementAt(e.clientX, e.clientY), e.clientX, e.clientY);
  }

  function onPointerUp(e) {
    if (locked || !start) return;
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopImmediatePropagation();

    const wasDrag = dragging;
    const s = start;
    start = null;
    dragging = false;

    if (wasDrag) {
      const r = dragRect(e.clientX, e.clientY, s);
      if (r.w < 6 || r.h < 6) {
        resetVisuals();
        return;
      }
      finish(r, null);
      return;
    }

    // 单击：截取指针下的元素
    const el = s.target || findElementAt(e.clientX, e.clientY);
    if (!el || isFullPageElement(el)) {
      finish({ x: 0, y: 0, ...viewport() }, null);
      return;
    }
    const r = intersectViewport(el.getBoundingClientRect());
    if (r.w < 6 || r.h < 6) {
      finish({ x: 0, y: 0, ...viewport() }, null);
      return;
    }
    finish(r, collectElementMeta(el));
  }

  function resetVisuals() {
    hoverEl.style.display = 'none';
    selEl.style.display = 'none';
    hoverTag.style.display = 'none';
    sizeTag.style.display = 'none';
    currentHoverEl = null;
  }

  function onKeyDown(e) {
    if (locked) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      cancel();
    } else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      e.stopImmediatePropagation();
      finish({ x: 0, y: 0, ...viewport() }, null);
    }
  }

  function onContextMenu(e) {
    if (locked) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    cancel();
  }

  async function finish(rect, element) {
    if (locked) return;
    locked = true;
    resetVisuals();

    const page = collectPageMeta();
    hintMain.style.display = '';
    hintError.style.display = 'none';
    hintMain.innerHTML = '<span class="muted">正在生成截图…</span>';

    // 先隐藏取景器并等待浏览器完成绘制，否则截图里会出现遮罩。
    host.style.display = 'none';
    await nextPaint();
    await sleep(70);

    try {
      const res = await chrome.runtime.sendMessage({
        type: 'SNAPSPEC_CAPTURE',
        rect: {
          x: Math.round(rect.x * 100) / 100,
          y: Math.round(rect.y * 100) / 100,
          w: Math.round(rect.w * 100) / 100,
          h: Math.round(rect.h * 100) / 100,
        },
        element: element || null,
        page,
      });
      if (!res || !res.ok) {
        throw new Error(res?.error || '截图失败，请重试');
      }
      // 不跳转标签页：直接在当前位置弹出编辑器浮层
      showEditorOverlay(res.id, res.workPageId);
    } catch (err) {
      // 恢复取景器，让用户可以重试或取消。
      host.style.display = '';
      locked = false;
      hintMain.innerHTML = '<b>拖拽框选</b> <span class="muted">或</span> <b>单击元素</b>';
      showError(String(err?.message || '截图失败，请重试'));
      errorTimer = setTimeout(() => {
        if (locked) return;
        hintError.style.display = 'none';
        hintMain.style.display = '';
      }, 4000);
    }
  }

  function nextPaint() {
    return new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(resolve));
    });
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function collectPageMeta() {
    return {
      url: location.href,
      title: document.title || '',
      viewport: { width: window.innerWidth, height: window.innerHeight },
      scroll: { x: Math.round(window.scrollX), y: Math.round(window.scrollY) },
      dpr: window.devicePixelRatio || 1,
      capturedAt: Date.now(),
    };
  }

  function cssAttrValue(v) {
    return String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  }

  function isStableClass(c) {
    if (!c || c.length > 30) return false;
    if (!/^[A-Za-z_-][\w-]*$/.test(c)) return false;
    if (/^(css|sc|jsx|emotion|svelte|jss|makeStyles|Styled)[-_A-Za-z0-9]*$/i.test(c)) return false;
    if (/^(is-|has-)|(active|hover|focus|focused|selected|open|show|hidden|disabled|loading)$/i.test(c)) return false;
    if (/\d{5,}/.test(c)) return false;
    return true;
  }

  function uniqueSelector(el) {
    const doc = el.ownerDocument || document;
    const tag = el.tagName.toLowerCase();
    try {
      if (el.id) {
        const s = `#${CSS.escape(el.id)}`;
        if (doc.querySelectorAll(s).length === 1) return s;
      }
    } catch (_) {}

    for (const attr of ['data-testid', 'data-test-id', 'data-test', 'data-cy', 'data-qa', 'name']) {
      const v = el.getAttribute && el.getAttribute(attr);
      if (v && v.length <= 80) {
        try {
          const s = `${tag}[${attr}="${cssAttrValue(v)}"]`;
          if (doc.querySelectorAll(s).length === 1) return s;
        } catch (_) {}
      }
    }

    const parts = [];
    let node = el;
    let depth = 0;
    while (node && node.nodeType === 1 && depth < 7) {
      const nodeTag = node.tagName.toLowerCase();
      if (node.id) {
        try {
          const idSel = `#${CSS.escape(node.id)}`;
          if (doc.querySelectorAll(idSel).length === 1) {
            parts.unshift(idSel);
            break;
          }
        } catch (_) {}
      }
      let seg = nodeTag;
      const classes = Array.from(node.classList || []).filter(isStableClass).slice(0, 2);
      if (classes.length) seg += `.${classes.map((c) => CSS.escape(c)).join('.')}`;
      const parent = node.parentElement;
      if (parent) {
        const sameTag = Array.from(parent.children).filter((c) => c.tagName === node.tagName);
        if (sameTag.length > 1) seg += `:nth-of-type(${sameTag.indexOf(node) + 1})`;
      }
      parts.unshift(seg);
      const candidate = parts.join(' > ');
      try {
        if (doc.querySelectorAll(candidate).length === 1) break;
      } catch (_) {}
      node = parent;
      depth += 1;
    }
    return parts.join(' > ');
  }

  function collectElementMeta(el) {
    let text = '';
    try {
      if (el instanceof HTMLElement) {
        text = el.innerText || el.value || '';
        if (!text && el.tagName === 'INPUT') text = el.getAttribute('aria-label') || '';
      } else {
        text = el.textContent || '';
      }
    } catch (_) {}
    text = String(text).replace(/\s+/g, ' ').trim().slice(0, 180);

    const styles = {};
    try {
      const cs = getComputedStyle(el);
      const props = [
        'display', 'position', 'font-size', 'font-weight', 'line-height', 'color',
        'background-color', 'border', 'border-radius', 'padding', 'margin', 'box-shadow',
      ];
      for (const p of props) {
        const v = cs.getPropertyValue(p);
        if (v) styles[p] = v.length > 90 ? `${v.slice(0, 88)}…` : v;
      }
    } catch (_) {}

    let html = '';
    try {
      html = el.outerHTML || '';
      if (html.length > 700) {
        const openEnd = html.indexOf('>');
        const open = openEnd > 0 ? html.slice(0, openEnd + 1) : '';
        const shortText = (text || '').slice(0, 80);
        html = `${open}${shortText ? `${shortText}…` : '…'}</${el.tagName.toLowerCase()}>`;
      }
    } catch (_) {}
    html = html.replace(/\s+/g, ' ').slice(0, 520);

    const rect = el.getBoundingClientRect();
    return {
      tag: el.tagName.toLowerCase(),
      id: el.id || '',
      classes: Array.from(el.classList || []).slice(0, 8),
      selector: uniqueSelector(el),
      role: el.getAttribute('role') || '',
      ariaLabel: el.getAttribute('aria-label') || '',
      text,
      html,
      href: el.tagName === 'A' ? String(el.getAttribute('href') || '').slice(0, 200) : '',
      styles,
      rect: {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        w: Math.round(rect.width),
        h: Math.round(rect.height),
      },
    };
  }

  /** 只移除取景阶段的输入监听（保留 host 与浮层）。 */
  function detachPickerInputs() {
    window.removeEventListener('pointerdown', onPointerDown, true);
    window.removeEventListener('pointermove', onPointerMove, true);
    window.removeEventListener('pointerup', onPointerUp, true);
    window.removeEventListener('pointercancel', onPointerCancel, true);
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('contextmenu', onContextMenu, true);
    window.removeEventListener('blur', onWindowBlur);
    document.documentElement.style.cursor = previousCursor;
  }

  /**
   * 在当前网页上直接显示编辑器浮层（iframe 指向扩展的 editor.html）。
   * 若页面 CSP 拦截 iframe，2.2 秒内收不到编辑器 READY 握手则退回独立编辑器标签页。
   */
  function showEditorOverlay(captureId, workPageId) {
    editorOverlayOpen = true;
    editorReady = false;
    resetVisuals();
    hintEl.style.display = 'none';
    detachPickerInputs();
    host.style.display = '';
    editorFrame.src = chrome.runtime.getURL(
      `editor/editor.html?capture=${encodeURIComponent(captureId)}&wp=${encodeURIComponent(workPageId)}&embedded=1`,
    );
    editorFrame.style.display = 'block';
    window.addEventListener('message', onEditorMessage);
    editorFallbackTimer = setTimeout(() => {
      if (!editorReady && editorOverlayOpen) fallbackToEditorTab(captureId, workPageId);
    }, 2200);
    try {
      editorFrame.focus();
    } catch (_) {}
  }

  function onEditorMessage(e) {
    if (!editorOverlayOpen || !editorFrame || e.source !== editorFrame.contentWindow || !e.data) return;
    if (e.data.type === 'SNAPSPEC_EDITOR_READY') {
      editorReady = true;
      if (editorFallbackTimer) {
        clearTimeout(editorFallbackTimer);
        editorFallbackTimer = null;
      }
    } else if (e.data.type === 'SNAPSPEC_CLOSE_EDITOR') {
      cleanup();
    }
  }

  async function fallbackToEditorTab(captureId, workPageId) {
    if (editorReady || !editorOverlayOpen) return;
    try {
      await chrome.runtime.sendMessage({ type: 'SNAPSPEC_OPEN_EDITOR_TAB', captureId, workPageId });
    } catch (_) {}
    cleanup();
  }

  function cleanup() {
    if (errorTimer) clearTimeout(errorTimer);
    if (editorFallbackTimer) clearTimeout(editorFallbackTimer);
    editorFallbackTimer = null;
    editorReady = false;
    editorOverlayOpen = false;
    detachPickerInputs();
    window.removeEventListener('message', onEditorMessage);
    try {
      editorFrame.src = 'about:blank';
    } catch (_) {}
    host.remove();
    if (window.__snapSpecPicker === controller) delete window.__snapSpecPicker;
  }

  function onPointerCancel(e) {
    if (locked) return;
    start = null;
    dragging = false;
    resetVisuals();
  }

  function onWindowBlur() {
    // 窗口失焦（切换应用等）时取消未完成的拖拽，避免状态卡住。
    if (!locked) {
      start = null;
      dragging = false;
      resetVisuals();
    }
  }

  function cancel() {
    cleanup();
  }

  const controller = { cancel };

  window.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('pointermove', onPointerMove, true);
  window.addEventListener('pointerup', onPointerUp, true);
  window.addEventListener('pointercancel', onPointerCancel, true);
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('contextmenu', onContextMenu, true);
  window.addEventListener('blur', onWindowBlur);

  window.__snapSpecPicker = controller;
})();
