import { CONFIG } from '../config.js';
import { INTENTS, INTENT_MAP, COLORS, SHAPE_TYPES } from '../lib/constants.js';
import { unitScale, clamp, normalizeRect, bboxOf } from '../lib/geometry.js';
import {
  getCapture,
  getDraft,
  saveDraft,
  putWorkPage,
  getWorkPage,
  createWorkPage,
  appendCaptureToWorkPage,
  getOrCreateCurrentWorkPage,
  setCurrentWorkPageId,
} from '../lib/db.js';
import {
  buildPrompt,
  buildWorkPrompt,
  buildSpec,
  buildWorkSpec,
  getRegions,
  formatDuration,
} from '../lib/prompt.js';
import { getProState } from '../lib/license.js';
import { DEFAULT_STT, normalizeStt, validateStt, transcribeAudio, convertBlobToWav } from '../lib/stt.js';
import { createZip, dataUrlToBytes, extensionFromMime } from '../lib/zip.js';
import {
  drawAnnotations,
  hitTestAnnotation,
  renderAnnotatedBlob,
  renderWorkBlob,
  fontStr,
} from './render.js';

/* ------------------------------------------------------------------ */
/* 图标与常量                                                          */
/* ------------------------------------------------------------------ */

const ICONS = {
  mic: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M9 21h6"/></svg>',
  stop: '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2.4"/></svg>',
  lock: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="10.5" width="14" height="9.5" rx="2.4"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/></svg>',
  trash: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M7 7l1 12a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2l1-12M10 11v6M14 11v6"/></svg>',
  play: '<svg viewBox="0 0 24 24" width="9" height="9" fill="currentColor"><path d="M8 5.2l10.5 6.8L8 18.8V5.2z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" width="9" height="9" fill="currentColor"><rect x="6.5" y="5" width="4" height="14" rx="1.2"/><rect x="13.5" y="5" width="4" height="14" rx="1.2"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7"/></svg>',
  alert: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.2v.2"/></svg>',
  empty: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8.5V6a2 2 0 0 1 2-2h2.5M15.5 4H18a2 2 0 0 1 2 2v2.5M20 15.5V18a2 2 0 0 1-2 2h-2.5M8.5 20H6a2 2 0 0 1-2-2v-2.5"/><circle cx="12" cy="12" r="2" fill="currentColor" stroke="none"/></svg>',
};

const TOOL_HINTS = {
  select: '拖动标注可移动 · 点选区域卡片可编辑',
  region: '在图上拖拽，框出要修改的区域',
  arrow: '拖拽画箭头，指向问题位置',
  line: '拖拽画直线，可做下划线与分隔',
  ellipse: '拖拽画圆圈，圈出要强调的地方',
  rect: '拖拽画矩形框，圈出重点',
  pen: '按住拖拽手写 / 涂画',
  highlighter: '按住拖拽，半透明标出重点文字',
  text: '点击图上位置输入文字，Enter 完成',
  mosaic: '拖拽框住要隐藏的隐私内容',
  eraser: '点或划过画图标注即可整笔擦除（区域批注请用卡片删除）',
};

const TOOL_KEYS = {
  v: 'select',
  r: 'region',
  a: 'arrow',
  l: 'line',
  o: 'ellipse',
  b: 'rect',
  p: 'pen',
  h: 'highlighter',
  t: 'text',
  m: 'mosaic',
  e: 'eraser',
};

const NORMAL_COLORS = [
  { value: '#FF3B30', name: '红色', en: 'Red' },
  { value: '#4F46E5', name: '靛蓝', en: 'Indigo' },
  { value: '#10B981', name: '绿色', en: 'Green' },
  { value: '#F59E0B', name: '橙色', en: 'Orange' },
  { value: '#111827', name: '黑色', en: 'Black' },
  { value: '#FFFFFF', name: '白色', en: 'White' },
];

const HIGHLIGHT_COLORS = [
  { value: '#FFE066', name: '黄色高亮', en: 'Yellow' },
  { value: '#86EFAC', name: '绿色高亮', en: 'Green' },
  { value: '#F9A8D4', name: '粉色高亮', en: 'Pink' },
  { value: '#93C5FD', name: '蓝色高亮', en: 'Blue' },
  { value: '#FDBA74', name: '橙色高亮', en: 'Orange' },
];

/** 界面提示语言：浏览器（Chrome）界面语言为中文时用中文，否则用英文。 */
function detectUiLang() {
  try {
    // 调试 / 手动覆盖：编辑器地址加 ?lang=en 或 ?lang=zh（不影响普通用户）
    const q = new URLSearchParams(location.search).get('lang');
    if (q === 'en' || q === 'zh') return q;
  } catch (_) {}
  let lang = '';
  try {
    lang = chrome.i18n?.getUILanguage?.() || '';
  } catch (_) {}
  if (!lang) lang = navigator.language || 'zh-CN';
  return /^zh/i.test(lang) ? 'zh' : 'en';
}
const UI_LANG = detectUiLang();
const UI_EN = UI_LANG === 'en';
/** 是否作为网页内的编辑器浮层（iframe）运行。 */
const IS_EMBEDDED = (() => {
  try {
    return new URLSearchParams(location.search).get('embedded') === '1';
  } catch (_) {
    return false;
  }
})();

function notifyParentReady() {
  try {
    window.parent.postMessage({ type: 'SNAPSPEC_EDITOR_READY' }, '*');
  } catch (_) {}
}

/** 嵌入模式下收起浮层：先保存草稿，再通知宿主页面移除 iframe。 */
async function closeOverlayEditor() {
  abortVoice();
  if (state.labelEditing) closeLabelEditor(true);
  if (state.draftTimer) clearTimeout(state.draftTimer);
  try {
    await saveDraftNow();
  } catch (_) {}
  try {
    window.parent.postMessage({ type: 'SNAPSPEC_CLOSE_EDITOR' }, '*');
  } catch (_) {}
}

const TOP_TIPS_EN = {
  undoBtn: 'Undo (⌘Z / Ctrl+Z)',
  redoBtn: 'Redo (⇧⌘Z / Ctrl+Shift+Z)',
  settingsBtn: 'Settings',
  saveBtn: 'Save annotated image to Desktop (PNG)',
  copyAiBtn: 'Copy annotated image with notes (⌘/Ctrl + Enter)',
  moreBtn: 'More export options',
  closeOverlayBtn: 'Close tools and return to page',
};

/** 把双语 data-tip 应用为当前语言的悬停提示（左侧工具栏 / 顶栏图标）。 */
function applyUiTooltips() {
  document.querySelectorAll('[data-tip-zh]').forEach((el) => {
    const tip = UI_EN ? el.dataset.tipEn : el.dataset.tipZh;
    el.dataset.tip = tip || '';
    if (el.classList.contains('tool-btn')) {
      el.setAttribute('aria-label', (tip || '').split(' · ')[0]);
    }
  });
  if (UI_EN) {
    for (const [id, text] of Object.entries(TOP_TIPS_EN)) {
      const el = document.getElementById(id);
      if (el) el.title = text;
    }
  }
}

/** 需要显示颜色 / 粗细选项条的工具。 */
const OPTION_TOOLS = new Set(['arrow', 'line', 'ellipse', 'rect', 'pen', 'highlighter', 'text']);
const SIZE_OPTIONS = [
  { value: 's', tip: '细' },
  { value: 'm', tip: '中' },
  { value: 'l', tip: '粗' },
];
const STROKE_WIDTHS = { s: 2.5, m: 4, l: 6.5 };
const HIGHLIGHT_WIDTHS = { s: 12, m: 18, l: 26 };
const TEXT_SIZES = { s: 16, m: 22, l: 30 };
const STYLE_STORAGE_KEY = 'snapspec-draw-style';

const EMPTY_CARDS_HTML = `
  <div class="empty-cards">
    <div class="empty-icon">${ICONS.empty}</div>
    <b>还没有批注</b>
    <p>点左侧「区域批注」<kbd>R</kbd> 框出要改的地方，或直接用圆圈 / 箭头 / 高亮 / 画笔在图上画重点；每个动作都可以再配文字或语音。</p>
  </div>
`;

const EMPTY_WORK_CARDS_HTML = `
  <div class="empty-cards">
    <div class="empty-icon">${ICONS.empty}</div>
    <b>这一页还没有截图</b>
    <p>切到要截的网页，按截图快捷键或点工具栏的 EditForAI 图标；下一张截图会自动加入这一页。</p>
  </div>
`;

/* ------------------------------------------------------------------ */
/* 应用状态                                                            */
/* ------------------------------------------------------------------ */

const state = {
  workPage: null,
  workPageId: '',
  items: [],
  activeIndex: -1,
  captureId: null,
  capture: null,
  bitmap: null,
  imageW: 0,
  imageH: 0,
  fitScale: 1,
  viewScale: 1,
  annotations: [],
  audioClips: {},
  overallNote: '',
  selectedId: null,
  tool: 'select',
  undoStack: [],
  redoStack: [],
  pro: { pro: true, beta: true, label: '内测全功能' },
  settings: { speechLang: CONFIG.SPEECH_LANG, stt: { ...DEFAULT_STT } },
  draftTimer: null,
  recording: null,
  playingClipId: null,
  audioEl: null,
  drag: null,
  labelEditing: false,
  labelPos: null,
  labelStyle: null,
  style: { color: '#FF3B30', highlight: '#FFE066', size: 'm', fill: false },
  measureCtx: null,
  ready: false,
  busy: false,
};

const $ = (sel) => document.querySelector(sel);
let els = {};
let toastTimer = null;

/* ------------------------------------------------------------------ */
/* 工具函数                                                            */
/* ------------------------------------------------------------------ */

function uid() {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${Date.now().toString(36)}-${rand}`;
}

function icon(name, size) {
  return ICONS[name] || '';
}

function activeItem() {
  return state.items[state.activeIndex] || null;
}

/** 确保当前正在编辑的批注 / 音频写回它所属的工作页截图条目。 */
function syncActiveToItem() {
  const item = activeItem();
  if (!item) return;
  item.annotations = state.annotations;
  item.audioClips = state.audioClips;
}

/** 把当前激活条目的字段同步到 state（供大量沿用单截图逻辑的函数使用）。 */
function syncFieldsFromItem(item) {
  state.captureId = item.captureId;
  state.capture = item.capture;
  state.bitmap = item.bitmap;
  state.imageW = item.imageW;
  state.imageH = item.imageH;
  state.annotations = item.annotations;
  state.audioClips = item.audioClips;
}

function allAudioClips() {
  const merged = {};
  for (const item of state.items) Object.assign(merged, item.audioClips || {});
  return merged;
}

function totalRegions() {
  return state.items.reduce((sum, item) => sum + getRegions(item.annotations || []).length, 0);
}

function pageTitleOfCapture(capture) {
  const t = String(capture?.meta?.page?.title || '').replace(/\s+/g, ' ').trim();
  return t || '未命名页面';
}

function sanitizeAnnotations(annotations, audioClips) {
  const list = Array.isArray(annotations) ? annotations.filter((a) => a && a.type && a.id) : [];
  for (const a of list) {
    if (a.type === 'region') {
      a.intent = INTENT_MAP[a.intent] ? a.intent : 'change';
      a.text = String(a.text || '');
      a.clips = Array.isArray(a.clips) ? a.clips.filter((cid) => audioClips[cid]) : [];
    } else if (SHAPE_TYPES[a.type]) {
      a.note = String(a.note || '');
      a.clips = Array.isArray(a.clips) ? a.clips.filter((cid) => audioClips[cid]) : [];
    }
    if ((a.type === 'pen' || a.type === 'highlight') && !Array.isArray(a.points)) a.points = [];
  }
  return list;
}

function shapeMeta(type) {
  return SHAPE_TYPES[type] || { label: '标注' };
}

/** 某个标注（区域或画图）当前携带的说明文字：区域用 text，画图用 note。 */
function getAnnotationText(a) {
  if (!a) return '';
  return String((a.type === 'region' ? a.text : a.note) || '');
}

function setAnnotationText(a, value) {
  if (!a) return;
  if (a.type === 'region') a.text = value;
  else a.note = value;
}

function countAnnotations(annotations = []) {
  return annotations.filter((a) => a && a.id && (a.type === 'region' || SHAPE_TYPES[a.type])).length;
}

function snapshotState() {
  return JSON.parse(
    JSON.stringify({
      items: state.items.map((item) => ({
        annotations: item.annotations || [],
        audioClips: item.audioClips || {},
      })),
      overallNote: state.overallNote,
    }),
  );
}

function pushUndoSnapshot(snap) {
  state.undoStack.push(snap || snapshotState());
  if (state.undoStack.length > 40) state.undoStack.shift();
  state.redoStack = [];
  updateUndoButtons();
}

function updateUndoButtons() {
  if (!els.undoBtn) return;
  els.undoBtn.disabled = state.undoStack.length === 0;
  els.redoBtn.disabled = state.redoStack.length === 0;
}

function updateDeleteBtn() {
  if (els.deleteBtn) els.deleteBtn.disabled = !state.selectedId;
}

function getMeasureCtx() {
  if (!state.measureCtx) {
    const c = document.createElement('canvas');
    c.width = 8;
    c.height = 8;
    state.measureCtx = c.getContext('2d');
  }
  return state.measureCtx;
}

function joinText(base, addition) {
  const a = String(base || '').replace(/\s+$/, '');
  const b = String(addition || '').trim();
  if (!a) return b;
  if (!b) return a;
  if (/[。！？；，、,.!?;:\n]$/.test(a)) return `${a}${b}`;
  if (/[A-Za-z0-9]$/.test(a) && /^[A-Za-z0-9]/.test(b)) return `${a} ${b}`;
  if (/[\u4e00-\u9fff]$/.test(a) && /^[\u4e00-\u9fff]/.test(b)) return `${a}；${b}`;
  return `${a}${b}`;
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error || new Error('read failed'));
    reader.readAsDataURL(blob);
  });
}

function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function timestampName() {
  const d = new Date();
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

function updateStageInfo() {
  if (!els.stageInfo) return;
  const parts = [];
  if (state.imageW) parts.push(`${state.imageW} × ${state.imageH} px`);
  const hint = TOOL_HINTS[state.tool] || '';
  if (hint) parts.push(hint);
  els.stageInfo.innerHTML = '';
  parts.forEach((text, i) => {
    if (i > 0) {
      const dot = document.createElement('span');
      dot.className = 'dot-sep';
      els.stageInfo.appendChild(dot);
    }
    const span = document.createElement('span');
    span.textContent = text;
    els.stageInfo.appendChild(span);
  });
}

function updateCoach() {
  if (!els.coach) return;
  const hide = getRegions(state.annotations).length > 0 || OPTION_TOOLS.has(state.tool);
  els.coach.classList.toggle('hidden', hide);
}

function loadStylePrefs() {
  try {
    const raw = localStorage.getItem(STYLE_STORAGE_KEY);
    if (!raw) return;
    const s = JSON.parse(raw);
    if (typeof s.color === 'string' && NORMAL_COLORS.some((c) => c.value === s.color)) state.style.color = s.color;
    if (typeof s.highlight === 'string' && HIGHLIGHT_COLORS.some((c) => c.value === s.highlight)) state.style.highlight = s.highlight;
    if (['s', 'm', 'l'].includes(s.size)) state.style.size = s.size;
    state.style.fill = Boolean(s.fill);
  } catch (_) {}
}

function saveStylePrefs() {
  try {
    localStorage.setItem(STYLE_STORAGE_KEY, JSON.stringify(state.style));
  } catch (_) {}
}

function activeDrawColor(tool = state.tool) {
  return tool === 'highlighter' ? state.style.highlight : state.style.color;
}

function widthFor(tool, u) {
  if (tool === 'highlighter') return (HIGHLIGHT_WIDTHS[state.style.size] || 18) * u;
  return (STROKE_WIDTHS[state.style.size] || 4) * u;
}

function textFontSizeFor(u) {
  return (TEXT_SIZES[state.style.size] || 22) * u;
}

/* ------------------------------------------------------------------ */
/* 初始化                                                              */
/* ------------------------------------------------------------------ */

async function init() {
  els = {
    stage: $('#stage'),
    stageInner: $('#stageInner'),
    canvas: $('#viewCanvas'),
    labelEditor: $('#labelEditor'),
    loading: $('#loading'),
    errorState: $('#errorState'),
    errorTitle: $('#errorTitle'),
    errorText: $('#errorText'),
    errorCloseBtn: $('#errorCloseBtn'),
    stageInfo: $('#stageInfo'),
    toolOptions: $('#toolOptions'),
    optColors: $('#optColors'),
    optSizes: $('#optSizes'),
    optFill: $('#optFill'),
    optFillLabel: $('#optFillLabel'),
    coach: $('#coach'),
    cards: $('#cards'),
    regionCount: $('#regionCount'),
    overallNote: $('#overallNote'),
    proBtn: $('#proBtn'),
    proBtnText: $('#proBtnText'),
    undoBtn: $('#undoBtn'),
    redoBtn: $('#redoBtn'),
    settingsBtn: $('#settingsBtn'),
    saveBtn: $('#saveBtn'),
    saveLabel: $('#saveLabel'),
    copyAiBtn: $('#copyAiBtn'),
    copyAiLabel: $('#copyAiLabel'),
    moreBtn: $('#moreBtn'),
    moreMenu: $('#moreMenu'),
    closeOverlayBtn: $('#closeOverlayBtn'),
    deleteBtn: $('#deleteBtn'),
    docTitle: $('#docTitle'),
    docUrl: $('#docUrl'),
    docCount: $('#docCount'),
    captureStrip: $('#captureStrip'),
    newPageBtn: $('#newPageBtn'),
    sideHint: $('#sideHint'),
    emptyWork: $('#emptyWork'),
    emptyBackBtn: $('#emptyBackBtn'),
    toast: $('#toast'),
    toastIcon: $('#toastIcon'),
    toastText: $('#toastText'),
    modal: $('#modal'),
    modalTitle: $('#modalTitle'),
    modalLead: $('#modalLead'),
    modalPrice: $('#modalPrice'),
    modalPrimaryBtn: $('#modalPrimaryBtn'),
    modalSettingsBtn: $('#modalSettingsBtn'),
  };

  applyUiTooltips();
  bindStaticEvents();
  els.modalPrice.textContent = CONFIG.PRICE_TEXT;

  if (IS_EMBEDDED) {
    document.documentElement.classList.add('embedded');
    if (els.closeOverlayBtn) {
      els.closeOverlayBtn.hidden = false;
      const label = els.closeOverlayBtn.querySelector('span');
      if (label) label.textContent = UI_EN ? 'Back to page' : '回到网页';
      els.closeOverlayBtn.addEventListener('click', closeOverlayEditor);
    }
    // 告诉宿主页面的取景器：浮层已加载成功（避免触发“退回标签页”兜底）
    notifyParentReady();
  }

  await Promise.all([loadProState(), loadSettings()]);

  const params = new URLSearchParams(location.search);
  if (params.get('error')) {
    showError(params.get('error'), params);
    return;
  }
  if (!params.get('wp') && !params.get('capture') && !params.get('id')) {
    showError('missing', params);
    return;
  }

  try {
    await loadWorkPageFromParams(params);
  } catch (err) {
    console.error('[EditForAI] load failed', err);
    showError('load', params);
  }
}

/**
 * 加载当前工作页：一个工作页里可以有多张截图（来自不同页面），
 * 新截图由后台自动追加到 currentWorkPageId 指向的工作页。
 */
async function loadWorkPageFromParams(params) {
  const wpParam = params.get('wp') || '';
  const capParam = params.get('capture') || params.get('id') || '';

  let page = null;
  if (wpParam) page = await getWorkPage(wpParam);
  if (!page && capParam) page = await appendCaptureToWorkPage(capParam);
  if (!page) page = await getOrCreateCurrentWorkPage();
  if (capParam && !(page.captureIds || []).includes(capParam)) {
    page = await appendCaptureToWorkPage(capParam, page.id);
  }

  state.workPage = page;
  state.workPageId = page.id;
  await setCurrentWorkPageId(page.id);
  state.overallNote = String(page.overallNote || '');

  const items = [];
  let migratedOverall = state.overallNote;
  let changed = false;
  for (const cid of page.captureIds || []) {
    let record = null;
    try {
      record = await getCapture(cid);
    } catch (_) {}
    if (!record || !record.blob) {
      changed = true;
      continue;
    }
    let bitmap;
    try {
      bitmap = await createImageBitmap(record.blob);
    } catch (_) {
      changed = true;
      continue;
    }
    let annotations = [];
    let audioClips = {};
    try {
      const draft = await getDraft(cid);
      if (draft) {
        annotations = Array.isArray(draft.annotations) ? draft.annotations : [];
        audioClips = draft.audioClips && typeof draft.audioClips === 'object' ? draft.audioClips : {};
        if (!migratedOverall && draft.overallNote) migratedOverall = String(draft.overallNote);
      }
    } catch (_) {
      /* 草稿读取失败不影响截图加载 */
    }
    annotations = sanitizeAnnotations(annotations, audioClips);
    let thumbUrl = '';
    try {
      thumbUrl = URL.createObjectURL(record.blob);
    } catch (_) {}
    items.push({
      captureId: cid,
      capture: record,
      bitmap,
      imageW: bitmap.width,
      imageH: bitmap.height,
      annotations,
      audioClips,
      thumbUrl,
    });
  }

  if (changed) {
    page.captureIds = items.map((it) => it.captureId);
    page.updatedAt = Date.now();
    state.workPage = page;
    await putWorkPage(page);
  }
  if (!state.overallNote && migratedOverall) {
    state.overallNote = migratedOverall;
    page.overallNote = migratedOverall;
    page.updatedAt = Date.now();
    state.workPage = page;
    await putWorkPage(page);
  }

  state.items = items;
  els.overallNote.value = state.overallNote;
  loadStylePrefs();
  els.loading.hidden = true;
  state.ready = true;
  updateProUI();

  if (!items.length) {
    showEmptyWork();
    updateToolUI();
    updateUndoButtons();
    updateDeleteBtn();
    return;
  }

  let targetIdx = items.length - 1;
  if (capParam) {
    const i = items.findIndex((it) => it.captureId === capParam);
    if (i >= 0) targetIdx = i;
  }
  activateItem(targetIdx, { initial: true });
}

/** 把第 index 张截图设为当前画布（同一工作页内切换）。 */
function activateItem(index, opts = {}) {
  if (index < 0 || index >= state.items.length) return;
  if (!opts.initial) {
    if (state.recording) abortVoice();
    if (state.labelEditing) closeLabelEditor(true);
    syncActiveToItem();
  }
  state.activeIndex = index;
  syncFieldsFromItem(state.items[index]);
  state.selectedId = null;
  state.drag = null;
  state.labelEditing = false;
  state.labelPos = null;
  state.labelStyle = null;
  els.labelEditor.hidden = true;
  if (els.emptyWork) els.emptyWork.hidden = true;
  if (els.newPageBtn) els.newPageBtn.hidden = false;
  if (els.stageInner) els.stageInner.style.visibility = '';
  stopPlayback();

  updateDocMeta();
  layoutCanvas();
  renderCaptureStrip();
  renderCards();
  updateToolUI();
  updateUndoButtons();
  updateDeleteBtn();
  updateCoach();
  updateClipChips();
}

function switchItem(index) {
  if (index === state.activeIndex) return;
  if (state.recording) {
    toast('请先结束录音，再切换截图', 'error');
    return;
  }
  activateItem(index);
}

function showEmptyWork() {
  state.activeIndex = -1;
  state.captureId = '';
  state.capture = null;
  state.bitmap = null;
  state.imageW = 0;
  state.imageH = 0;
  state.annotations = [];
  state.audioClips = {};
  state.selectedId = null;
  state.drag = null;
  state.undoStack = [];
  state.redoStack = [];
  stopPlayback();
  if (els.emptyWork) els.emptyWork.hidden = false;
  if (els.newPageBtn) els.newPageBtn.hidden = true;
  if (els.stageInner) els.stageInner.style.visibility = 'hidden';
  if (els.stageInfo) els.stageInfo.innerHTML = '';
  updateDocMeta();
  renderCaptureStrip();
  renderCards();
  updateDeleteBtn();
  updateUndoButtons();

  let prev = '';
  try {
    prev = localStorage.getItem('snapspec-prev-workpage') || '';
  } catch (_) {}
  if (els.emptyBackBtn) {
    els.emptyBackBtn.hidden = true;
    if (prev && prev !== state.workPageId) {
      getWorkPage(prev)
        .then((p) => {
          if (p && (p.captureIds || []).length) els.emptyBackBtn.hidden = false;
        })
        .catch(() => {});
    }
  }
}

/** 从本页移除一张截图（截图文件先保留在本机，避免误删无法找回）。 */
async function removeCaptureFromPage(index) {
  const item = state.items[index];
  if (!item || state.items.length <= 1) return;
  abortVoice();
  closeLabelEditor(false);
  syncActiveToItem();
  const activeCaptureId = activeItem()?.captureId || '';
  const removingActive = item.captureId === activeCaptureId;

  state.items.splice(index, 1);
  try {
    if (item.thumbUrl) URL.revokeObjectURL(item.thumbUrl);
  } catch (_) {}
  state.undoStack = [];
  state.redoStack = [];
  updateUndoButtons();

  const page = state.workPage || (await getWorkPage(state.workPageId));
  if (page) {
    page.captureIds = state.items.map((it) => it.captureId);
    page.updatedAt = Date.now();
    state.workPage = page;
    await putWorkPage(page);
  }

  let nextIdx;
  if (!removingActive && activeCaptureId) {
    nextIdx = state.items.findIndex((it) => it.captureId === activeCaptureId);
  } else {
    nextIdx = Math.min(index, state.items.length - 1);
  }
  if (nextIdx < 0) nextIdx = 0;
  state.activeIndex = -1;
  activateItem(nextIdx);
  scheduleDraftSave();
  toast('已从本页移除这张截图');
}

async function startNewWorkPage() {
  const ok = window.confirm('开始新的一页？当前页会保留在本机，下一张截图将进入新的一页。');
  if (!ok) return;
  abortVoice();
  closeLabelEditor(false);
  syncActiveToItem();
  if (state.draftTimer) clearTimeout(state.draftTimer);
  await saveDraftNow();
  if (state.workPageId) {
    try {
      localStorage.setItem('snapspec-prev-workpage', state.workPageId);
    } catch (_) {}
  }
  const page = await createWorkPage();
  await setCurrentWorkPageId(page.id);
  location.href = `editor.html?wp=${encodeURIComponent(page.id)}`;
}

async function returnToPrevWorkPage() {
  let prev = '';
  try {
    prev = localStorage.getItem('snapspec-prev-workpage') || '';
  } catch (_) {}
  if (!prev) return;
  await setCurrentWorkPageId(prev);
  location.href = `editor.html?wp=${encodeURIComponent(prev)}`;
}

function renderCaptureStrip() {
  const strip = els.captureStrip;
  if (!strip) return;
  strip.innerHTML = '';
  state.items.forEach((item, idx) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `capture-chip${idx === state.activeIndex ? ' active' : ''}`;
    const titleText = pageTitleOfCapture(item.capture);
    chip.title = `图 ${idx + 1} · ${titleText} · 点击切换`;
    chip.setAttribute('aria-label', `切换到图 ${idx + 1}：${titleText}`);

    const img = document.createElement('img');
    img.className = 'capture-thumb';
    img.alt = '';
    img.draggable = false;
    if (item.thumbUrl) img.src = item.thumbUrl;

    const info = document.createElement('span');
    info.className = 'capture-info';
    const label = document.createElement('span');
    label.className = 'capture-label';
    label.textContent = `图 ${idx + 1}`;
    const title = document.createElement('span');
    title.className = 'capture-title';
    title.textContent = titleText;
    const count = document.createElement('span');
    count.className = 'capture-count';
    info.append(label, title, count);
    chip.append(img, info);

    chip.addEventListener('click', () => switchItem(idx));
    if (state.items.length > 1) {
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'capture-remove';
      rm.textContent = '×';
      rm.title = '从本页移除这张截图';
      rm.setAttribute('aria-label', '从本页移除这张截图');
      rm.addEventListener('click', (e) => {
        e.stopPropagation();
        removeCaptureFromPage(idx);
      });
      chip.appendChild(rm);
    }
    strip.appendChild(chip);
  });
  if (state.items.length) {
    const hint = document.createElement('div');
    hint.className = 'capture-addhint';
    hint.innerHTML = '<span>＋ 新截图<br>自动加入本页</span>';
    strip.appendChild(hint);
  }
  updateCaptureStripMeta();
}

/** 只更新缩略条上的数量 / 高亮，不重建 DOM（避免缩略图闪烁、丢失悬停态）。 */
function updateCaptureStripMeta() {
  if (els.sideHint) {
    els.sideHint.textContent = state.items.length
      ? `共 ${state.items.length} 张截图 · 新截图自动加入本页`
      : '新截图会自动加入本页';
  }
  if (!els.captureStrip) return;
  els.captureStrip.querySelectorAll('.capture-chip').forEach((chip, idx) => {
    const item = state.items[idx];
    if (!item) return;
    chip.classList.toggle('active', idx === state.activeIndex);
    const countEl = chip.querySelector('.capture-count');
    if (countEl) {
      const n = countAnnotations(item.annotations || []);
      countEl.textContent = n ? `${n} 项标注` : '未标注';
    }
  });
}

function updateDocMeta() {
  const item = activeItem();
  if (!item) {
    els.docTitle.textContent = '等待第一张截图';
    els.docTitle.title = '';
    els.docUrl.textContent = '';
    els.docUrl.title = '';
    if (els.docCount) els.docCount.textContent = '新工作页';
    return;
  }
  const page = item.capture?.meta?.page || {};
  const title = pageTitleOfCapture(item.capture);
  els.docTitle.textContent = title;
  els.docTitle.title = title;
  els.docUrl.textContent = page.url || '';
  els.docUrl.title = page.url || '';
  if (els.docCount) {
    els.docCount.textContent = state.items.length > 1 ? `图 ${state.activeIndex + 1}/${state.items.length}` : '1 张截图';
  }
}

function showError(kind, params) {
  if (els.loading) els.loading.hidden = true;
  if (els.errorState) els.errorState.hidden = false;
  const title = params?.get?.('title') || '';
  if (kind === 'restricted') {
    els.errorTitle.textContent = '无法截取这个页面';
    els.errorText.textContent = title
      ? `「${title}」属于 Chrome 内置页面或受保护页面，扩展没有权限读取它。`
      : '当前页面属于 Chrome 内置页面或受保护页面，扩展没有权限读取它。';
  } else if (kind === 'missing') {
    els.errorTitle.textContent = '缺少截图内容';
    els.errorText.textContent = '请从网页上重新截图：切回网页后按 Alt + Shift + S（Mac 上为 Option + Shift + S）。';
  } else {
    els.errorTitle.textContent = '找不到这张截图';
    els.errorText.textContent = '它可能已被清理，或者本地数据被清除。请回到网页重新截图。';
  }
}

async function loadProState() {
  try {
    state.pro = await getProState();
  } catch (_) {
    state.pro = { pro: false, beta: false, label: '免费版' };
  }
  updateProUI();
  if (state.ready) renderCards();
}

async function loadSettings() {
  try {
    const s = await chrome.storage.local.get({ speechLang: CONFIG.SPEECH_LANG, sttConfig: DEFAULT_STT });
    state.settings.speechLang = s.speechLang || CONFIG.SPEECH_LANG;
    state.settings.stt = normalizeStt(s.sttConfig || DEFAULT_STT);
  } catch (_) {
    state.settings.speechLang = CONFIG.SPEECH_LANG;
    state.settings.stt = normalizeStt(DEFAULT_STT);
  }
}

function isPro() {
  return Boolean(state.pro?.pro);
}

function updateProUI() {
  if (!els.proBtnText) return;
  const p = state.pro || {};
  els.proBtnText.textContent = p.label || (p.pro ? 'Pro' : '免费版');
  els.proBtn.classList.toggle('free', !p.pro);
  els.proBtn.title = p.pro
    ? p.beta
      ? '内测期间全部功能免费开放'
      : `已授权：${p.label}`
    : `免费版：${p.reason || '每张图最多 3 个区域批注'}，点击查看 Pro`;
}

/* ------------------------------------------------------------------ */
/* 画布布局与绘制                                                      */
/* ------------------------------------------------------------------ */

function layoutCanvas() {
  if (!state.bitmap || !els.stage) return;
  const stage = els.stage;
  const cs = getComputedStyle(stage);
  const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
  const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
  const availW = Math.max(120, stage.clientWidth - padX);
  const availH = Math.max(120, stage.clientHeight - padY);
  // 不放大超过 1 CSS px / 截图像素：小尺寸裁剪图保持清晰，不糊。
  const fit = Math.max(0.03, Math.min(availW / state.imageW, availH / state.imageH, 1));
  const cssW = Math.max(1, Math.round(state.imageW * fit));
  const cssH = Math.max(1, Math.round(state.imageH * fit));

  const canvas = els.canvas;
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;

  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  let bw = Math.max(1, Math.round(cssW * dpr));
  let bh = Math.max(1, Math.round(cssH * dpr));
  const maxDim = 4096;
  const k = Math.min(1, maxDim / Math.max(bw, bh));
  bw = Math.max(1, Math.round(bw * k));
  bh = Math.max(1, Math.round(bh * k));
  canvas.width = bw;
  canvas.height = bh;

  state.fitScale = cssW / state.imageW; // CSS px / natural px
  state.viewScale = bw / state.imageW; // backing px / natural px
  layoutLabelEditor();
  redraw();
  updateStageInfo();
}

let resizeRaf = 0;
function scheduleLayout() {
  cancelAnimationFrame(resizeRaf);
  resizeRaf = requestAnimationFrame(() => layoutCanvas());
}

function redraw() {
  if (!state.bitmap || !els.canvas) return;
  const canvas = els.canvas;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(state.viewScale, 0, 0, state.viewScale, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(state.bitmap, 0, 0, state.imageW, state.imageH);
  drawAnnotations(ctx, state.annotations, {
    bitmap: state.bitmap,
    imageWidth: state.imageW,
    imageHeight: state.imageH,
    selectedId: state.selectedId,
    includeSelection: true,
    unit: unitScale(state.imageW),
  });
}

function eventPos(e) {
  const rect = els.canvas.getBoundingClientRect();
  const x = ((e.clientX - rect.left) / rect.width) * state.imageW;
  const y = ((e.clientY - rect.top) / rect.height) * state.imageH;
  return { x, y, cssX: e.clientX - rect.left, cssY: e.clientY - rect.top };
}

function clampPoint(p) {
  return { x: clamp(p.x, 0, state.imageW), y: clamp(p.y, 0, state.imageH) };
}

/* ------------------------------------------------------------------ */
/* 工具切换与选择                                                      */
/* ------------------------------------------------------------------ */

function updateToolUI() {
  document.querySelectorAll('.tool-btn[data-tool]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tool === state.tool);
  });
  if (els.canvas) {
    els.canvas.style.cursor =
      state.tool === 'select' ? 'default' : state.tool === 'text' ? 'text' : state.tool === 'eraser' ? 'cell' : 'crosshair';
  }
  renderToolOptions();
  updateStageInfo();
}

function renderToolOptions() {
  const tool = state.tool;
  const visible = OPTION_TOOLS.has(tool);
  if (els.toolOptions) els.toolOptions.hidden = !visible;
  if (!visible) {
    updateCoach();
    return;
  }

  const isText = tool === 'text';
  const isShape = tool === 'rect' || tool === 'ellipse';
  const colors = tool === 'highlighter' ? HIGHLIGHT_COLORS : NORMAL_COLORS;
  const currentColor = activeDrawColor(tool).toLowerCase();

  els.optColors.innerHTML = '';
  colors.forEach((c) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'opt-color';
    btn.dataset.color = c.value;
    if (c.value.toLowerCase() === '#ffffff') btn.dataset.light = '1';
    btn.style.setProperty('--c', c.value);
    btn.title = UI_EN ? c.en : c.name;
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-label', btn.title);
    const active = c.value.toLowerCase() === currentColor;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-checked', active ? 'true' : 'false');
    btn.addEventListener('click', () => {
      if (tool === 'highlighter') state.style.highlight = c.value;
      else state.style.color = c.value;
      saveStylePrefs();
      renderToolOptions();
    });
    els.optColors.appendChild(btn);
  });

  els.optSizes.innerHTML = '';
  SIZE_OPTIONS.forEach((s) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'opt-size';
    btn.dataset.size = s.value;
    btn.title = isText
      ? UI_EN
        ? { s: 'Small text', m: 'Medium text', l: 'Large text' }[s.value]
        : { s: '小号文字', m: '中号文字', l: '大号文字' }[s.value]
      : UI_EN
        ? { s: 'Thin', m: 'Medium', l: 'Thick' }[s.value]
        : s.tip;
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-label', btn.title);
    const active = state.style.size === s.value;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-checked', active ? 'true' : 'false');
    btn.appendChild(document.createElement('i'));
    btn.addEventListener('click', () => {
      state.style.size = s.value;
      saveStylePrefs();
      renderToolOptions();
    });
    els.optSizes.appendChild(btn);
  });

  if (els.optFill) {
    els.optFill.hidden = !isShape;
    els.optFill.classList.toggle('active', Boolean(state.style.fill));
    els.optFill.setAttribute('aria-pressed', state.style.fill ? 'true' : 'false');
    els.optFill.title = UI_EN ? 'Add translucent fill' : '给矩形 / 圆圈加半透明填充';
    if (els.optFillLabel) els.optFillLabel.textContent = UI_EN ? 'Fill' : '填充';
  }
  updateCoach();
}

function setTool(tool) {
  if (!tool || !TOOL_HINTS[tool]) return;
  if (state.tool === 'text' && tool !== 'text' && state.labelEditing) {
    closeLabelEditor(true);
  }
  state.tool = tool;
  updateToolUI();
  redraw();
}

function updateCardSelection() {
  if (!els.cards) return;
  els.cards.querySelectorAll('.card').forEach((card) => {
    card.classList.toggle('active', card.dataset.id === state.selectedId);
  });
  updateDeleteBtn();
}

function selectRegion(id, scrollCard = false) {
  state.selectedId = id;
  updateCardSelection();
  redraw();
  if (scrollCard) {
    const card = els.cards.querySelector(`.card[data-id="${CSS.escape(id)}"]`);
    if (card) card.scrollIntoView({ block: 'nearest' });
  }
}

/* ------------------------------------------------------------------ */
/* 标注清单（侧栏卡片）                                                */
/* ------------------------------------------------------------------ */

function cardsSectionTitle(text) {
  const d = document.createElement('div');
  d.className = 'cards-section-title';
  d.textContent = text;
  return d;
}

function renderCards(opts = {}) {
  if (!els.cards) return;
  const items = state.annotations.filter((a) => a && a.id && (a.type === 'region' || SHAPE_TYPES[a.type]));
  const prevScroll = els.cards.scrollTop;
  els.regionCount.textContent = String(items.length);
  updateCaptureStripMeta();
  updateCoach();

  if (!state.items.length) {
    els.cards.innerHTML = EMPTY_WORK_CARDS_HTML;
    updateDeleteBtn();
    return;
  }

  if (!items.length) {
    els.cards.innerHTML = EMPTY_CARDS_HTML;
    updateDeleteBtn();
    return;
  }

  els.cards.innerHTML = '';
  items.forEach((a, idx) => {
    els.cards.appendChild(a.type === 'region' ? buildCard(a, idx + 1) : buildShapeCard(a, idx + 1));
  });

  if (!opts.keepScroll) els.cards.scrollTop = prevScroll;

  if (opts.focusRegionId) {
    const card = els.cards.querySelector(`.card[data-id="${CSS.escape(opts.focusRegionId)}"]`);
    if (card) {
      card.scrollIntoView({ block: 'nearest' });
      const ta = card.querySelector('.note');
      if (ta && !ta.readOnly) {
        ta.focus({ preventScroll: true });
        const len = ta.value.length;
        try {
          ta.setSelectionRange(len, len);
        } catch (_) {}
      }
    }
  }
}

function voiceStatusInfo(session) {
  if (!session) return { warn: false, text: '' };
  if (session.transcribing) return { warn: false, text: '正在转写语音，请稍候…' };
  if (session.stopping) {
    return { warn: false, text: session.sttMode === 'cloud' ? '正在保存录音并转写…' : '正在收尾，保存语音与文字…' };
  }
  if (!session.stream) return { warn: false, text: '正在请求麦克风权限…' };
  if (session.recogBroken) {
    const map = {
      unsupported: '当前浏览器不支持语音转文字，仅保存录音；可在设置 → 语音输入切换云端转写',
      network: 'Chrome 内置语音识别连不上服务，仅保存录音；可在设置 → 语音输入改用云端转写',
      permission: '语音转文字权限不可用，仅保存录音，可直接打字补充',
      other: '语音转文字暂不可用，仅保存录音，可直接打字补充',
    };
    return { warn: true, text: session.errorText || map[session.recogError] || map.other };
  }
  if (session.sttMode === 'cloud') {
    return { warn: false, text: '正在录音（云端转写），说完再点一次麦克风停止' };
  }
  return { warn: false, text: '正在听，说完再点一次麦克风停止', interim: session.interim || '' };
}

function fillVoiceStatus(node, info) {
  if (!node) return;
  node.classList.toggle('warn', Boolean(info.warn));
  node.innerHTML = '';
  const dot = document.createElement('span');
  dot.className = 'live-dot';
  const text = document.createElement('span');
  text.textContent = info.text;
  node.append(dot, text);
  if (info.interim) {
    const interim = document.createElement('span');
    interim.className = 'interim';
    interim.textContent = ` “${info.interim}”`;
    node.appendChild(interim);
  }
}

function annotationMicButton(annotation, rec) {
  const mic = document.createElement('button');
  mic.type = 'button';
  mic.className = 'mic-btn';
  mic.classList.toggle('recording', Boolean(rec));
  if (!isPro()) {
    mic.innerHTML = icon('lock');
    mic.title = '语音批注（Pro）';
    mic.setAttribute('aria-label', '语音批注（Pro）');
  } else if (rec) {
    mic.innerHTML = icon('stop');
    mic.title = rec.stopping ? '正在保存…' : '停止并转成文字';
    mic.setAttribute('aria-label', '停止录音');
  } else {
    mic.innerHTML = icon('mic');
    mic.title = '语音批注：点一下开始说话，再点一下停止';
    mic.setAttribute('aria-label', '语音批注');
  }
  mic.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!isPro()) {
      openUpgrade('voice');
      return;
    }
    const current = state.recording;
    if (current && current.regionId === annotation.id) {
      stopVoice();
    } else if (current) {
      stopVoice();
      toast('已结束上一段语音，请稍候再开始新的录音');
    } else {
      startVoice(annotation.id);
    }
  });
  return mic;
}

function annotationTrashButton(annotation) {
  const trash = document.createElement('button');
  trash.type = 'button';
  trash.className = 'trash-btn';
  trash.innerHTML = icon('trash');
  trash.title = '删除这项批注';
  trash.setAttribute('aria-label', '删除这项批注');
  trash.addEventListener('click', (e) => {
    e.stopPropagation();
    deleteAnnotation(annotation.id);
  });
  return trash;
}

/** 绑定说明输入框：选中联动、输入历史（一次编辑会话只压一次撤销）、同步字段。 */
function bindNoteField(ta, annotation, onInput) {
  let textBase = null;
  let textPushed = false;
  ta.addEventListener('focus', () => {
    textBase = snapshotState();
    textPushed = false;
    if (state.selectedId !== annotation.id) {
      state.selectedId = annotation.id;
      updateCardSelection();
      redraw();
    }
  });
  ta.addEventListener('input', () => {
    if (!textPushed && textBase) {
      pushUndoSnapshot(textBase);
      textPushed = true;
    }
    setAnnotationText(annotation, ta.value);
    if (onInput) onInput();
    scheduleDraftSave();
  });
  ta.addEventListener('blur', () => {
    textBase = null;
    textPushed = false;
  });
}

/** 录音状态 + 语音片段回放（区域批注与画图批注共用）。 */
function appendVoiceWidgets(card, annotation, rec) {
  if (rec) {
    const status = document.createElement('div');
    status.className = 'voice-status';
    status.dataset.role = 'voice-status';
    fillVoiceStatus(status, voiceStatusInfo(rec));
    card.appendChild(status);
  }
  const clipIds = Array.isArray(annotation.clips) ? annotation.clips : [];
  if (clipIds.length) {
    const clips = document.createElement('div');
    clips.className = 'clips';
    clipIds.forEach((clipId, ci) => {
      const clip = state.audioClips[clipId];
      if (!clip) return;
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'clip-chip';
      chip.dataset.clip = clipId;
      const playing = state.playingClipId === clipId;
      chip.classList.toggle('playing', playing);
      chip.title = playing ? '停止播放' : '播放这段语音';
      const play = document.createElement('span');
      play.className = 'clip-play';
      play.innerHTML = playing ? icon('pause') : icon('play');
      const label = document.createElement('span');
      label.textContent = `语音 ${ci + 1} · ${formatDuration(clip.duration || 0)}`;
      chip.append(play, label);
      chip.addEventListener('click', (e) => {
        e.stopPropagation();
        playClip(clipId);
      });
      clips.appendChild(chip);
    });
    if (clips.childNodes.length) card.appendChild(clips);
  }
}

function buildCard(region, n) {
  const intent = INTENT_MAP[region.intent] || INTENT_MAP.change;
  const rec = state.recording && state.recording.regionId === region.id;
  const card = document.createElement('div');
  card.className = 'card';
  card.dataset.id = region.id;
  card.classList.toggle('active', state.selectedId === region.id);
  card.classList.toggle('recording', Boolean(rec));

  card.addEventListener('click', (e) => {
    if (e.target.closest('button, select, textarea, option')) return;
    selectRegion(region.id, false);
  });

  const head = document.createElement('div');
  head.className = 'card-head';

  const badge = document.createElement('span');
  badge.className = 'num-badge';
  badge.textContent = String(n);

  const sel = document.createElement('select');
  sel.className = 'intent-select';
  sel.dataset.intent = intent.value;
  sel.setAttribute('aria-label', `第 ${n} 项意图`);
  for (const it of INTENTS) {
    const opt = document.createElement('option');
    opt.value = it.value;
    opt.textContent = it.label;
    if (it.value === intent.value) opt.selected = true;
    sel.appendChild(opt);
  }
  sel.addEventListener('change', () => {
    pushUndoSnapshot();
    region.intent = sel.value;
    sel.dataset.intent = sel.value;
    scheduleDraftSave();
  });
  sel.addEventListener('click', (e) => e.stopPropagation());

  const spacer = document.createElement('span');
  spacer.className = 'spacer';

  head.append(badge, sel, spacer, annotationMicButton(region, rec), annotationTrashButton(region));
  card.appendChild(head);

  const ta = document.createElement('textarea');
  ta.className = 'note';
  ta.rows = 2;
  ta.placeholder = '这里要怎么改？例如：把按钮改成品牌绿，圆角 12px';
  ta.value = region.text || '';
  ta.readOnly = Boolean(rec);
  ta.setAttribute('aria-label', `第 ${n} 项修改要求`);
  bindNoteField(ta, region);
  card.appendChild(ta);

  appendVoiceWidgets(card, region, rec);
  return card;
}

/** 画图批注卡片：每个画出的动作（圆圈 / 箭头 / 直线 / 高亮 / 画笔 / 文字 / 打码 / 矩形）都可选配文字或语音。 */
function buildShapeCard(shape, n) {
  const meta = shapeMeta(shape.type);
  const rec = state.recording && state.recording.regionId === shape.id;
  const card = document.createElement('div');
  card.className = 'card shape-card';
  card.dataset.id = shape.id;
  card.dataset.shape = shape.type;
  card.classList.toggle('active', state.selectedId === shape.id);
  card.classList.toggle('recording', Boolean(rec));

  card.addEventListener('click', (e) => {
    if (e.target.closest('button, select, textarea, option')) return;
    selectRegion(shape.id, false);
  });

  const head = document.createElement('div');
  head.className = 'card-head';

  const badge = document.createElement('span');
  badge.className = 'shape-badge';
  badge.textContent = String(n);
  badge.title = `第 ${n} 项 · ${meta.label}`;

  const kind = document.createElement('span');
  kind.className = 'shape-kind';
  kind.textContent = meta.label;

  head.append(badge, kind);

  if (shape.type === 'label' && String(shape.text || '').trim()) {
    const raw = String(shape.text).replace(/\s+/g, ' ').trim();
    const hint = document.createElement('span');
    hint.className = 'shape-hint';
    hint.textContent = `“${raw.length > 12 ? `${raw.slice(0, 12)}…` : raw}”`;
    hint.title = raw;
    head.appendChild(hint);
  }

  const spacer = document.createElement('span');
  spacer.className = 'spacer';
  head.append(spacer, annotationMicButton(shape, rec), annotationTrashButton(shape));
  card.appendChild(head);

  const ta = document.createElement('textarea');
  ta.className = 'note shape-note';
  ta.rows = 1;
  ta.placeholder = `可选：说明这个${meta.label}要怎么改，也可以点麦克风`;
  ta.value = shape.note || '';
  ta.readOnly = Boolean(rec);
  ta.setAttribute('aria-label', `${meta.label}批注说明`);
  bindNoteField(ta, shape, () => redraw());
  card.appendChild(ta);

  appendVoiceWidgets(card, shape, rec);
  return card;
}

function stopPlayback() {
  if (state.audioEl) {
    try {
      state.audioEl.pause();
    } catch (_) {}
  }
  state.audioEl = null;
  state.playingClipId = null;
}

function updateClipChips() {
  document.querySelectorAll('.clip-chip').forEach((btn) => {
    const on = btn.dataset.clip === state.playingClipId;
    btn.classList.toggle('playing', on);
    btn.title = on ? '停止播放' : '播放这段语音';
    const iconEl = btn.querySelector('.clip-play');
    if (iconEl) iconEl.innerHTML = on ? icon('pause') : icon('play');
  });
}

function playClip(clipId) {
  if (state.playingClipId === clipId) {
    stopPlayback();
    updateClipChips();
    return;
  }
  stopPlayback();
  const clip = state.audioClips[clipId];
  if (!clip?.dataUrl) {
    toast('这段语音已不存在', 'error');
    updateClipChips();
    return;
  }
  const audio = new Audio(clip.dataUrl);
  state.audioEl = audio;
  state.playingClipId = clipId;
  audio.onended = () => {
    if (state.playingClipId === clipId) {
      state.playingClipId = null;
      state.audioEl = null;
      updateClipChips();
    }
  };
  audio.onerror = () => {
    stopPlayback();
    updateClipChips();
    toast('无法播放这段语音', 'error');
  };
  updateClipChips();
  audio.play().catch(() => {
    stopPlayback();
    updateClipChips();
    toast('无法播放这段语音', 'error');
  });
}

/* ------------------------------------------------------------------ */
/* 删除与撤销                                                          */
/* ------------------------------------------------------------------ */

function deleteAnnotation(id) {
  const target = state.annotations.find((a) => a.id === id);
  if (!target) return;
  if (state.recording && state.recording.regionId === id) abortVoice();
  pushUndoSnapshot();
  for (const clipId of target.clips || []) {
    if (state.playingClipId === clipId) stopPlayback();
    delete state.audioClips[clipId];
  }
  state.annotations = state.annotations.filter((a) => a.id !== id);
  syncActiveToItem();
  if (state.selectedId === id) state.selectedId = null;
  renderCards();
  updateCardSelection();
  redraw();
  updateCoach();
  scheduleDraftSave();
}

function deleteSelected() {
  if (!state.selectedId) return;
  deleteAnnotation(state.selectedId);
}

function abortVoice() {
  const s = state.recording;
  if (!s) return;
  state.recording = null;
  s.finalized = true;
  clearTimeout(s.finalizeTimer);
  clearTimeout(s.maxTimer);
  try {
    if (s.recorder && s.recorder.state !== 'inactive') s.recorder.stop();
  } catch (_) {}
  try {
    s.recog?.abort?.();
  } catch (_) {}
  try {
    s.stream?.getTracks().forEach((t) => t.stop());
  } catch (_) {}
}

function applySnapshot(snap) {
  abortVoice();
  closeLabelEditor(false);
  const snapItems = Array.isArray(snap.items) ? snap.items : [];
  state.items.forEach((item, i) => {
    const si = snapItems[i] || {};
    item.annotations = JSON.parse(JSON.stringify(si.annotations || []));
    item.audioClips = JSON.parse(JSON.stringify(si.audioClips || {}));
  });
  const cur = activeItem();
  if (cur) {
    syncFieldsFromItem(cur);
  }
  state.overallNote = snap.overallNote || '';
  els.overallNote.value = state.overallNote;
  if (state.selectedId && !state.annotations.some((a) => a.id === state.selectedId)) {
    state.selectedId = null;
  }
  stopPlayback();
  renderCards();
  redraw();
  updateCardSelection();
  updateCoach();
  updateUndoButtons();
  scheduleDraftSave();
}

function undo() {
  if (state.recording) {
    toast('请先结束录音，再撤销', 'error');
    return;
  }
  if (!state.undoStack.length) return;
  if (state.labelEditing) closeLabelEditor(true);
  const current = snapshotState();
  const snap = state.undoStack.pop();
  state.redoStack.push(current);
  applySnapshot(snap);
}

function redo() {
  if (state.recording) {
    toast('请先结束录音，再重做', 'error');
    return;
  }
  if (!state.redoStack.length) return;
  if (state.labelEditing) closeLabelEditor(true);
  const current = snapshotState();
  const snap = state.redoStack.pop();
  state.undoStack.push(current);
  applySnapshot(snap);
}

/* ------------------------------------------------------------------ */
/* 画布交互：选择 / 移动 / 绘制                                        */
/* ------------------------------------------------------------------ */

function hitTestAt(p) {
  const ctx = getMeasureCtx();
  const u = unitScale(state.imageW);
  const tol = 9 / Math.max(0.05, state.fitScale);
  for (let i = state.annotations.length - 1; i >= 0; i -= 1) {
    const a = state.annotations[i];
    if (hitTestAnnotation(a, p.x, p.y, tol, ctx, u, state.imageW, state.imageH)) return a;
  }
  return null;
}

/** 橡皮擦：擦掉指针下最上层的一条画图标注（区域批注由右侧卡片管理，不在此擦除）。 */
function eraseAtCanvasPoint(p) {
  const d = state.drag;
  if (!d || d.tool !== 'eraser') return false;
  const ctx = getMeasureCtx();
  const u = unitScale(state.imageW);
  const tol = 9 / Math.max(0.05, state.fitScale);
  for (let i = state.annotations.length - 1; i >= 0; i -= 1) {
    const a = state.annotations[i];
    if (a.type === 'region') continue;
    if (hitTestAnnotation(a, p.x, p.y, tol, ctx, u, state.imageW, state.imageH)) {
      if (!d.pushed) {
        pushUndoSnapshot(d.snapshot);
        d.pushed = true;
      }
      state.annotations.splice(i, 1);
      syncActiveToItem();
      for (const clipId of a.clips || []) {
        if (state.playingClipId === clipId) stopPlayback();
        delete state.audioClips[clipId];
      }
      if (state.selectedId === a.id) {
        state.selectedId = null;
        updateCardSelection();
      }
      d.moved = true;
      renderCards();
      redraw();
      return true;
    }
  }
  return false;
}

function onCanvasPointerDown(e) {
  if (e.button !== 0 || !state.bitmap) return;
  if (state.labelEditing) closeLabelEditor(true);
  e.preventDefault();
  const p = eventPos(e);
  const canvas = els.canvas;

  if (state.tool === 'select') {
    const hit = hitTestAt(p);
    if (hit) {
      state.selectedId = hit.id;
      selectRegion(hit.id, true);
      state.drag = {
        id: hit.id,
        start: p,
        orig: JSON.parse(JSON.stringify(hit)),
        snapshot: snapshotState(),
        moved: false,
        pushed: false,
        pointerId: e.pointerId,
      };
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch (_) {}
    } else {
      state.selectedId = null;
      updateCardSelection();
      redraw();
    }
    return;
  }

  if (state.tool === 'text') {
    startLabelEditor(p.x, p.y);
    return;
  }

  if (state.tool === 'eraser') {
    state.drag = {
      tool: 'eraser',
      snapshot: snapshotState(),
      pushed: false,
      moved: false,
      pointerId: e.pointerId,
    };
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch (_) {}
    eraseAtCanvasPoint(p);
    return;
  }

  if (state.tool === 'region' && !isPro() && getRegions(state.annotations).length >= CONFIG.FREE_MAX_REGIONS) {
    openUpgrade('regions');
    return;
  }

  const snapshot = snapshotState();
  const p0 = clampPoint(p);
  const u = unitScale(state.imageW);
  const color = activeDrawColor(state.tool);
  const lw = widthFor(state.tool, u);
  const filled = Boolean(state.style.fill);
  let draft;
  if (state.tool === 'region') {
    draft = { id: uid(), type: 'region', x: p0.x, y: p0.y, w: 0, h: 0, intent: 'change', text: '', clips: [] };
  } else if (state.tool === 'arrow') {
    draft = { id: uid(), type: 'arrow', x1: p0.x, y1: p0.y, x2: p0.x, y2: p0.y, color, lineWidth: lw };
  } else if (state.tool === 'line') {
    draft = { id: uid(), type: 'line', x1: p0.x, y1: p0.y, x2: p0.x, y2: p0.y, color, lineWidth: lw };
  } else if (state.tool === 'rect') {
    draft = { id: uid(), type: 'rect', x: p0.x, y: p0.y, w: 0, h: 0, color, lineWidth: lw, filled };
  } else if (state.tool === 'ellipse') {
    draft = { id: uid(), type: 'ellipse', x: p0.x, y: p0.y, w: 0, h: 0, color, lineWidth: lw, filled };
  } else if (state.tool === 'mosaic') {
    draft = { id: uid(), type: 'mosaic', x: p0.x, y: p0.y, w: 0, h: 0 };
  } else if (state.tool === 'pen') {
    draft = { id: uid(), type: 'pen', points: [[p0.x, p0.y]], color, lineWidth: lw };
  } else if (state.tool === 'highlighter') {
    draft = { id: uid(), type: 'highlight', points: [[p0.x, p0.y]], color, lineWidth: lw };
  } else {
    return;
  }

  state.annotations.push(draft);
  state.selectedId = null;
  updateCardSelection();
  state.drag = {
    draftId: draft.id,
    tool: state.tool,
    start: p0,
    snapshot,
    moved: false,
    pointerId: e.pointerId,
  };
  try {
    canvas.setPointerCapture(e.pointerId);
  } catch (_) {}
  redraw();
}

function onCanvasPointerMove(e) {
  if (!state.bitmap) return;
  const p = eventPos(e);

  if (!state.drag) {
    if (state.tool === 'select') {
      els.canvas.style.cursor = hitTestAt(p) ? 'move' : 'default';
    }
    return;
  }

  const d = state.drag;
  e.preventDefault();

  if (d.tool === 'eraser') {
    eraseAtCanvasPoint(p);
    return;
  }

  if (d.draftId) {
    const a = state.annotations.find((x) => x.id === d.draftId);
    if (!a) return;
    const cp = clampPoint(p);
    if (d.tool === 'pen' || d.tool === 'highlighter') {
      const last = a.points[a.points.length - 1];
      const dist = Math.hypot(cp.x - last[0], cp.y - last[1]);
      if (dist > 1.2 / Math.max(0.05, state.fitScale)) {
        a.points.push([Math.round(cp.x * 100) / 100, Math.round(cp.y * 100) / 100]);
        d.moved = true;
        redraw();
      }
    } else if (d.tool === 'arrow' || d.tool === 'line') {
      a.x2 = cp.x;
      a.y2 = cp.y;
      if (Math.hypot(a.x2 - a.x1, a.y2 - a.y1) * state.fitScale > 4) d.moved = true;
      redraw();
    } else {
      const r = normalizeRect(d.start.x, d.start.y, cp.x, cp.y);
      a.x = r.x;
      a.y = r.y;
      a.w = r.w;
      a.h = r.h;
      if (r.w * state.fitScale > 4 || r.h * state.fitScale > 4) d.moved = true;
      redraw();
    }
    return;
  }

  if (d.id) {
    const a = state.annotations.find((x) => x.id === d.id);
    if (!a) return;
    const dx = p.x - d.start.x;
    const dy = p.y - d.start.y;
    if (!d.moved && Math.hypot(dx, dy) * state.fitScale < 3) return;
    if (!d.pushed) {
      pushUndoSnapshot(d.snapshot);
      d.pushed = true;
    }
    d.moved = true;
    const o = d.orig;

    if (a.type === 'region' || a.type === 'rect' || a.type === 'ellipse' || a.type === 'mosaic') {
      a.x = clamp(o.x + dx, 0, Math.max(0, state.imageW - o.w));
      a.y = clamp(o.y + dy, 0, Math.max(0, state.imageH - o.h));
    } else if (a.type === 'arrow' || a.type === 'line') {
      const minX = Math.min(o.x1, o.x2);
      const maxX = Math.max(o.x1, o.x2);
      const minY = Math.min(o.y1, o.y2);
      const maxY = Math.max(o.y1, o.y2);
      const cdx = clamp(dx, -minX, state.imageW - maxX);
      const cdy = clamp(dy, -minY, state.imageH - maxY);
      a.x1 = o.x1 + cdx;
      a.y1 = o.y1 + cdy;
      a.x2 = o.x2 + cdx;
      a.y2 = o.y2 + cdy;
    } else if (a.type === 'pen' || a.type === 'highlight') {
      const b = bboxOf(o.points);
      const cdx = clamp(dx, -b.x, state.imageW - (b.x + b.w));
      const cdy = clamp(dy, -b.y, state.imageH - (b.y + b.h));
      a.points = o.points.map(([px, py]) => [px + cdx, py + cdy]);
    } else if (a.type === 'label') {
      a.x = clamp(o.x + dx, 0, Math.max(0, state.imageW - 10));
      a.y = clamp(o.y + dy, 0, Math.max(0, state.imageH - 10));
    }
    redraw();
  }
}

function onCanvasPointerUp(e) {
  const d = state.drag;
  if (!d) return;
  state.drag = null;
  try {
    if (els.canvas.hasPointerCapture?.(d.pointerId)) els.canvas.releasePointerCapture(d.pointerId);
  } catch (_) {}

  if (d.tool === 'eraser') {
    if (d.moved) scheduleDraftSave();
    return;
  }

  if (d.draftId) {
    const a = state.annotations.find((x) => x.id === d.draftId);
    if (!a) {
      redraw();
      return;
    }
    let valid = false;
    if (d.tool === 'pen' || d.tool === 'highlighter') {
      const b = bboxOf(a.points);
      valid = a.points.length >= 2 && Math.max(b.w, b.h) * state.fitScale >= 6;
    } else if (d.tool === 'arrow' || d.tool === 'line') {
      valid = Math.hypot(a.x2 - a.x1, a.y2 - a.y1) * state.fitScale >= 8;
    } else {
      valid = a.w * state.fitScale >= 6 && a.h * state.fitScale >= 6;
    }
    if (!valid) {
      state.annotations = state.annotations.filter((x) => x.id !== d.draftId);
      syncActiveToItem();
      redraw();
      return;
    }
    pushUndoSnapshot(d.snapshot);
    state.selectedId = a.id;
    if (d.tool === 'region') {
      setTool('select');
      renderCards({ focusRegionId: a.id });
      updateCardSelection();
      redraw();
    } else {
      updateCardSelection();
      renderCards();
      redraw();
    }
    scheduleDraftSave();
  } else if (d.id && d.moved) {
    scheduleDraftSave();
  }
}

function onCanvasPointerCancel() {
  const d = state.drag;
  if (!d) return;
  state.drag = null;
  if (d.draftId) {
    state.annotations = state.annotations.filter((x) => x.id !== d.draftId);
    syncActiveToItem();
  }
  if (d.tool === 'eraser' && d.moved) scheduleDraftSave();
  redraw();
}

/* ------------------------------------------------------------------ */
/* 图上文字工具                                                        */
/* ------------------------------------------------------------------ */

function startLabelEditor(nx, ny) {
  const ta = els.labelEditor;
  const u = unitScale(state.imageW);
  state.labelPos = { x: nx, y: ny };
  state.labelStyle = {
    color: state.style.color || COLORS.ink,
    fontSize: Math.max(10, textFontSizeFor(u)),
  };
  state.labelEditing = true;
  ta.hidden = false;
  ta.value = '';
  ta.wrap = 'off';
  ta.style.color = state.labelStyle.color;
  layoutLabelEditor();
  autosizeLabelEditor();
  ta.focus({ preventScroll: true });
}

function layoutLabelEditor() {
  const ta = els.labelEditor;
  if (!ta || ta.hidden || !state.labelPos || !state.imageW) return;
  const u = unitScale(state.imageW);
  const baseSize = state.labelStyle?.fontSize || 22 * u;
  const fontSize = Math.max(11, baseSize * state.fitScale);
  ta.style.fontSize = `${fontSize}px`;
  ta.style.left = `${state.labelPos.x * state.fitScale}px`;
  ta.style.top = `${state.labelPos.y * state.fitScale}px`;
}

function autosizeLabelEditor() {
  const ta = els.labelEditor;
  if (!ta || ta.hidden) return;
  const fontSize = parseFloat(ta.style.fontSize) || 18;
  const ctx = getMeasureCtx();
  ctx.save();
  ctx.font = fontStr(700, fontSize);
  const lines = String(ta.value || '').split(/\r?\n/);
  let maxW = 0;
  for (const line of lines) maxW = Math.max(maxW, ctx.measureText(line || ' ').width);
  ctx.restore();
  ta.style.width = `${Math.max(84, Math.ceil(maxW) + 4)}px`;
  ta.style.height = `${Math.max(1, lines.length) * fontSize * 1.32 + 4}px`;
}

function closeLabelEditor(save) {
  const ta = els.labelEditor;
  if (!ta || ta.hidden) return;
  const text = String(ta.value || '').trim();
  const pos = state.labelPos;
  const style = state.labelStyle || { color: COLORS.ink, fontSize: 22 * unitScale(state.imageW) };
  const wasEditing = state.labelEditing;
  state.labelEditing = false;
  state.labelPos = null;
  state.labelStyle = null;
  ta.hidden = true;
  ta.value = '';
  if (save && wasEditing && pos && text) {
    pushUndoSnapshot();
    state.annotations.push({
      id: uid(),
      type: 'label',
      x: Math.round(pos.x * 100) / 100,
      y: Math.round(pos.y * 100) / 100,
      text,
      color: style.color || COLORS.ink,
      fontSize: style.fontSize,
    });
    state.selectedId = null;
    state.tool = 'select';
    updateToolUI();
    updateCardSelection();
    renderCards();
    redraw();
    scheduleDraftSave();
  }
}

/* ------------------------------------------------------------------ */
/* 语音批注：语音转文字 + 录音片段                                      */
/* ------------------------------------------------------------------ */

function applyVoiceText(session) {
  const target = state.annotations.find((a) => a.id === session.regionId);
  if (!target) return;
  setAnnotationText(target, joinText(session.baseText, session.finalText));
  const card = els.cards.querySelector(`.card[data-id="${CSS.escape(session.regionId)}"]`);
  const ta = card?.querySelector('.note');
  if (ta) ta.value = getAnnotationText(target);
  redraw();
  scheduleDraftSave();
}

function updateVoiceLiveUI(session) {
  if (!session) return;
  const card = els.cards.querySelector(`.card[data-id="${CSS.escape(session.regionId)}"]`);
  const node = card?.querySelector('[data-role="voice-status"]');
  if (node) fillVoiceStatus(node, voiceStatusInfo(session));
}

async function startVoice(regionId) {
  if (state.recording) return;
  if (!isPro()) {
    openUpgrade('voice');
    return;
  }
  const target = state.annotations.find((a) => a.id === regionId);
  if (!target) return;
  const sttCfg = normalizeStt(state.settings.stt || DEFAULT_STT);
  const cloudMode = sttCfg.provider !== 'browser';
  if (cloudMode) {
    const valid = validateStt(sttCfg);
    if (!valid.ok) {
      toast(`语音转写设置未完成：${valid.message}（请打开设置 → 语音输入填写）`, 'error');
      return;
    }
  }
  if (document.activeElement && typeof document.activeElement.blur === 'function') {
    document.activeElement.blur();
  }

  pushUndoSnapshot();

  const session = {
    regionId,
    stream: null,
    recorder: null,
    mime: '',
    chunks: [],
    recog: null,
    recogBroken: false,
    recogError: '',
    sttMode: cloudMode ? 'cloud' : 'browser',
    sttConfig: sttCfg,
    transcribing: false,
    errorText: '',
    endedAt: null,
    stopping: false,
    finalized: false,
    baseText: String(getAnnotationText(target) || ''),
    finalText: '',
    interim: '',
    startedAt: performance.now(),
    maxTimer: null,
    finalizeTimer: null,
  };

  state.recording = session;
  state.selectedId = regionId;
  updateCardSelection();
  renderCards();
  redraw();

  // 1) 麦克风与录音
  try {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      throw new Error('unsupported');
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    if (state.recording !== session) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    session.stream = stream;
    const preferred = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
    let mime = '';
    for (const m of preferred) {
      try {
        if (MediaRecorder.isTypeSupported(m)) {
          mime = m;
          break;
        }
      } catch (_) {}
    }
    const recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    session.mime = recorder.mimeType || mime || 'audio/webm';
    session.chunks = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) session.chunks.push(ev.data);
    };
    recorder.onstop = () => {
      if (state.recording !== session) return;
      if (session.sttMode === 'cloud') {
        runCloudVoice(session).catch((err) => console.error('[EditForAI] cloud voice failed', err));
        return;
      }
      scheduleVoiceFinalize(session, 260);
    };
    recorder.start(250);
    session.recorder = recorder;
  } catch (err) {
    if (state.recording === session) state.recording = null;
    renderCards();
    redraw();
    const denied = err && (err.name === 'NotAllowedError' || err.name === 'SecurityError');
    toast(denied ? '麦克风权限被拒绝，请点击地址栏左侧的权限图标允许麦克风' : '无法使用麦克风，请检查设备或权限', 'error');
    return;
  }

  // 2) 语音识别（失败不影响录音）；云端模式在停止录音后上传转写
  if (!cloudMode) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (SR) {
    try {
      const r = new SR();
      r.lang = state.settings.speechLang || CONFIG.SPEECH_LANG;
      r.continuous = true;
      r.interimResults = true;
      r.maxAlternatives = 1;
      session.recog = r;
      r.onresult = (ev) => {
        if (state.recording !== session) return;
        let interim = '';
        let additions = '';
        for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
          const res = ev.results[i];
          const txt = res[0]?.transcript || '';
          if (res.isFinal) additions = joinText(additions, txt);
          else interim += txt;
        }
        if (additions) {
          session.finalText = joinText(session.finalText, additions);
          applyVoiceText(session);
        }
        session.interim = interim.trim();
        updateVoiceLiveUI(session);
      };
      r.onerror = (ev) => {
        if (state.recording !== session) return;
        const code = ev.error || '';
        if (['not-allowed', 'service-not-allowed', 'network', 'audio-capture', 'language-not-supported'].includes(code)) {
          session.recogBroken = true;
          session.recogError =
            code === 'network' ? 'network' : code === 'language-not-supported' ? 'other' : code === 'audio-capture' ? 'other' : 'permission';
          updateVoiceLiveUI(session);
        }
      };
      r.onend = () => {
        if (state.recording !== session) return;
        if (session.stopping) {
          scheduleVoiceFinalize(session, 80);
          return;
        }
        if (session.recogBroken) return;
        // Chrome 静音一段时间后会自动结束识别；录音仍在继续时自动续上
        setTimeout(() => {
          if (state.recording !== session || session.stopping || session.recogBroken) return;
          try {
            r.start();
          } catch (_) {}
        }, 140);
      };
      r.start();
    } catch (_) {
      session.recogBroken = true;
      session.recogError = 'other';
    }
  } else {
    session.recogBroken = true;
    session.recogError = 'unsupported';
  }
  }

  updateVoiceLiveUI(session);
  session.maxTimer = setTimeout(() => {
    if (state.recording === session) {
      toast('单段语音最长 3 分钟，已自动停止');
      stopVoice();
    }
  }, 180000);
}

async function runCloudVoice(session) {
  if (!session || session.finalized || session.transcribing) return;
  session.transcribing = true;
  session.stopping = true;
  clearTimeout(session.finalizeTimer);
  updateVoiceLiveUI(session);

  try {
    const blob = new Blob(session.chunks, { type: session.mime || 'audio/webm' });
    if (!blob.size || blob.size < 300) {
      session.recogBroken = true;
      session.errorText = '没有录到有效声音，请检查麦克风';
    } else {
      let uploadBlob = blob;
      let filename = `voice.${extensionFromMime(session.mime || 'audio/webm')}`;
      try {
        const wav = await convertBlobToWav(blob, 16000);
        if (wav && wav.size > 44) {
          uploadBlob = wav;
          filename = 'voice.wav';
        }
      } catch (_) {}
      const text = await transcribeAudio({
        blob: uploadBlob,
        filename,
        stt: session.sttConfig || state.settings.stt,
        timeoutMs: 45000,
      });
      if (text) session.finalText = joinText(session.finalText, text);
    }
  } catch (err) {
    session.recogBroken = true;
    session.errorText = (err && err.message) || '语音转写失败，请重试';
    console.warn('[EditForAI] cloud STT failed', err && err.code ? err.code : err);
  }
  session.transcribing = false;
  await finalizeVoice(session);
}

function stopVoice() {
  const s = state.recording;
  if (!s || s.stopping) return;
  s.stopping = true;
  if (!s.endedAt) s.endedAt = performance.now();
  clearTimeout(s.maxTimer);
  if (s.sttMode === 'cloud') {
    try {
      if (s.recorder && s.recorder.state !== 'inactive') s.recorder.stop();
      else runCloudVoice(s).catch((err) => console.error('[EditForAI] cloud voice failed', err));
    } catch (_) {
      runCloudVoice(s).catch((err) => console.error('[EditForAI] cloud voice failed', err));
    }
    // 兜底：转写超时或录音器异常时不会永远卡在“正在转写”
    scheduleVoiceFinalize(s, 55000);
    updateVoiceLiveUI(s);
    return;
  }
  try {
    s.recog?.stop?.();
  } catch (_) {}
  try {
    if (s.recorder && s.recorder.state !== 'inactive') s.recorder.stop();
  } catch (_) {}
  // 兜底：即使 onstop / onend 没有触发，也能完成收尾
  scheduleVoiceFinalize(s, 1100);
  updateVoiceLiveUI(s);
}

function scheduleVoiceFinalize(session, delay) {
  if (!session || session.finalized) return;
  if (session.finalizeTimer) clearTimeout(session.finalizeTimer);
  session.finalizeTimer = setTimeout(() => {
    finalizeVoice(session).catch((err) => console.error('[EditForAI] finalize voice failed', err));
  }, delay);
}

async function finalizeVoice(session) {
  if (session.finalized) return;
  session.finalized = true;
  clearTimeout(session.finalizeTimer);
  clearTimeout(session.maxTimer);
  try {
    session.recog?.abort?.();
  } catch (_) {}
  try {
    session.stream?.getTracks().forEach((t) => t.stop());
  } catch (_) {}
  if (state.recording === session) state.recording = null;

  const target = state.annotations.find((a) => a.id === session.regionId);
  let savedClip = false;

  if (target) {
    setAnnotationText(target, joinText(session.baseText, session.finalText));
    if (session.chunks.length) {
      const blob = new Blob(session.chunks, { type: session.mime || 'audio/webm' });
      if (blob.size > 300) {
        try {
          const dataUrl = await blobToDataUrl(blob);
          const clipId = uid();
          const duration = Math.max(0.1, ((session.endedAt || performance.now()) - session.startedAt) / 1000);
          state.audioClips[clipId] = {
            dataUrl,
            mime: session.mime || 'audio/webm',
            duration: Math.round(duration),
            transcribed: Boolean(String(session.finalText || '').trim()),
          };
          if (!Array.isArray(target.clips)) target.clips = [];
          target.clips.push(clipId);
          savedClip = true;
        } catch (err) {
          console.warn('[EditForAI] could not store audio clip', err);
        }
      }
    }
  }

  renderCards();
  redraw();
  updateUndoButtons();
  scheduleDraftSave();

  if (target) {
    if (session.finalText) {
      toast(savedClip ? '已转成文字，并保存语音' : '已转成文字');
    } else if (savedClip) {
      if (session.errorText) {
        toast(`已保存录音。${session.errorText}`, 'error');
      } else if (session.recogError === 'network') {
        toast('已保存录音。Chrome 内置识别连不上服务，可在设置 → 语音输入改用云端转写');
      } else {
        toast('已保存录音。语音转文字当前不可用，可直接打字补充');
      }
    } else if (session.errorText) {
      toast(session.errorText, 'error');
    } else if (!session.recogBroken) {
      toast('没有听清，请再试一次', 'error');
    } else {
      toast('未录到有效声音，请检查麦克风', 'error');
    }
  }
}

/* ------------------------------------------------------------------ */
/* 导出：图片 / 提示词 / ZIP                                           */
/* ------------------------------------------------------------------ */

function exportAnnotations() {
  return state.annotations;
}

function workExportItems() {
  syncActiveToItem();
  return state.items.map((item) => ({
    capture: item.capture,
    annotations: item.annotations || [],
    audioClips: item.audioClips || {},
  }));
}

function currentPrompt() {
  syncActiveToItem();
  const includeElement = isPro();
  if (state.items.length <= 1) {
    return buildPrompt({
      capture: state.capture,
      annotations: state.annotations,
      overallNote: state.overallNote,
      audioClips: state.audioClips,
      includeElement,
    });
  }
  return buildWorkPrompt({
    items: workExportItems(),
    overallNote: state.overallNote,
    audioClips: allAudioClips(),
    includeElement,
  });
}

function currentSpec() {
  syncActiveToItem();
  const includeElement = isPro();
  if (state.items.length <= 1) {
    return buildSpec({
      capture: state.capture,
      annotations: state.annotations,
      overallNote: state.overallNote,
      audioClips: state.audioClips,
      includeElement,
    });
  }
  return buildWorkSpec({
    items: workExportItems(),
    overallNote: state.overallNote,
    audioClips: allAudioClips(),
    includeElement,
  });
}

async function buildExportBlob(includePanel) {
  syncActiveToItem();
  if (state.items.length <= 1) {
    return renderAnnotatedBlob({
      bitmap: state.bitmap,
      imageWidth: state.imageW,
      imageHeight: state.imageH,
      annotations: exportAnnotations(),
      overallNote: state.overallNote,
      audioClips: state.audioClips,
      page: state.capture?.meta?.page || {},
      includePanel,
    });
  }
  return renderWorkBlob({
    items: state.items.map((item) => ({
      bitmap: item.bitmap,
      imageWidth: item.imageW,
      imageHeight: item.imageH,
      annotations: item.annotations || [],
      page: item.capture?.meta?.page || {},
    })),
    overallNote: state.overallNote,
    audioClips: allAudioClips(),
    includePanel,
  });
}

function ensureExportReady() {
  if (!state.items.length || !state.bitmap) {
    toast('还没有截图：先去网页按快捷键截一张，会自动加入本页', 'error');
    return false;
  }
  if (state.recording) {
    toast('请先结束录音，再复制或导出', 'error');
    return false;
  }
  if (state.labelEditing) closeLabelEditor(true);
  return true;
}

async function copyTextFallback(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (_) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (_) {}
    ta.remove();
    return ok;
  }
}

/** 复制带清单的标注图：单张图就是完整需求，直接粘贴给 AI。 */
async function copyAnnotatedImage() {
  if (!ensureExportReady()) return false;
  try {
    const blob = await buildExportBlob(true);
    if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error('unsupported');
    window.focus();
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    const n = state.items.length;
    toast(n > 1 ? `已复制全部 ${n} 张截图的标注长图，直接粘贴给 AI 即可` : '已复制带清单的标注图，直接粘贴给 AI 即可');
    return true;
  } catch (err) {
    toast('复制图片失败，请点「保存到桌面」再拖给 AI', 'error');
    return false;
  }
}

async function copyPromptOnly() {
  if (!ensureExportReady()) return false;
  const ok = await copyTextFallback(currentPrompt());
  if (ok) toast('已复制 Markdown 提示词');
  else toast('复制失败，请检查剪贴板权限', 'error');
  return ok;
}

/**
 * 保存带清单的标注图：优先弹出系统保存框并默认定位到「桌面」；
 * 浏览器不支持或调用失败时，退回普通下载（可在下载文件夹里找到）。
 */
async function saveAnnotatedToDesktop() {
  if (!ensureExportReady()) return false;
  const filename = `EditForAI-${timestampName()}.png`;
  const what = state.items.length > 1 ? '标注长图' : '标注图';

  if (typeof window.showSaveFilePicker === 'function') {
    let handle = null;
    try {
      handle = await window.showSaveFilePicker({
        suggestedName: filename,
        startIn: 'desktop',
        types: [{ description: 'PNG 图片', accept: { 'image/png': ['.png'] } }],
      });
    } catch (err) {
      // 用户取消保存：安静返回，不弹任何提示
      if (err && err.name === 'AbortError') return false;
      handle = null; // 其它错误（如无用户手势）退回普通下载
    }
    if (handle) {
      setSaveBusy(true);
      try {
        const blob = await buildExportBlob(true);
        const writable = await handle.createWritable();
        await writable.write(blob);
        await writable.close();
        toast(`已保存${what}：${handle.name || filename}，可直接拖给 AI`);
        return true;
      } catch (err) {
        console.error('[EditForAI] save png failed', err);
        toast('保存失败，请重试', 'error');
        return false;
      } finally {
        setSaveBusy(false);
      }
    }
  }

  // 回退：浏览器下载
  setSaveBusy(true);
  try {
    const blob = await buildExportBlob(true);
    downloadBlob(blob, filename);
    toast(`已下载带清单的${what}，可从下载文件夹拖给 AI`);
    return true;
  } catch (err) {
    console.error('[EditForAI] download png failed', err);
    toast('保存失败，请重试', 'error');
    return false;
  } finally {
    setSaveBusy(false);
  }
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function buildReadme(spec, audioCount, captureCount = 1) {
  const multi = captureCount > 1;
  const page = spec.page || {};
  const lines = [
    'EditForAI · AI 素材包',
    '====================',
    '',
    '文件说明',
    `- annotated-with-notes.png  ${multi ? '全部截图的标注长图 + 每张图下方的修改清单（推荐直接拖给 AI）' : '标注图 + 底部编号修改清单（推荐直接拖给 AI）'}`,
    '- annotated.png             仅标注图，不含修改清单',
    '- prompt.md                 结构化提示词（Markdown）',
    `- spec.json                 ${multi ? '机器可读规格（editforai/v2）：captures[] 每张截图的页面信息、统一编号条目与坐标' : '机器可读规格：统一编号条目的坐标、类型、指令与音频索引'}`,
    '- audio/                    各条批注的语音原声（webm / m4a，共 ' + audioCount + ' 段）',
    '',
    '推荐用法',
    multi
      ? '1. 把 annotated-with-notes.png 整张拖进 ChatGPT / Claude / Gemini，它就是全部截图 + 修改清单的长图。'
      : '1. 把 annotated-with-notes.png 拖进 ChatGPT / Claude / Gemini，再粘贴 prompt.md 的内容。',
    multi
      ? '2. 或把 prompt.md 全文粘贴到对话框（按「截图 N」分节，每张截图内的编号单独从 #1 开始）。'
      : '2. 使用 Cursor / Claude Code / Codex 等编码 Agent 时，把整个文件夹提供给 Agent。',
    '3. 如果只粘贴图片，图下方的修改清单也能让 AI 看懂每一处要求。',
    '',
    `截图数量：${captureCount}`,
  ];
  if (multi) {
    for (const c of spec.captures || []) {
      lines.push(`- 图 ${c.index}：${c.page?.title || '未命名页面'} — ${c.page?.url || ''}`);
    }
  } else {
    lines.push('页面标题：' + (page.title || '（未获取）'));
    lines.push('页面地址：' + (page.url || '（未获取）'));
  }
  lines.push('生成时间：' + new Date().toLocaleString('zh-CN', { hour12: false }));
  lines.push('');
  return lines.join('\n');
}

async function downloadZip() {
  if (!isPro()) {
    openUpgrade('zip');
    return;
  }
  if (!ensureExportReady()) return;
  setBusy(true);
  try {
    const annotated = await buildExportBlob(true);
    const shapesOnly = await buildExportBlob(false);
    const prompt = currentPrompt();
    const spec = currentSpec();
    const single = state.items.length <= 1;
    const captureCount = state.items.length;

    const audioFiles = [];
    let audioCount = 0;
    state.items.forEach((item, ci) => {
      const clipsMap = item.audioClips || {};
      const numbered = (item.annotations || []).filter((a) => a && (a.type === 'region' || SHAPE_TYPES[a.type]));
      numbered.forEach((annotation, ai) => {
        (annotation.clips || []).forEach((clipId, ki) => {
          const clip = clipsMap[clipId];
          if (!clip?.dataUrl) return;
          audioCount += 1;
          const name = single
            ? `audio/item-${ai + 1}-clip-${ki + 1}.${extensionFromMime(clip.mime)}`
            : `audio/capture-${ci + 1}-item-${ai + 1}-clip-${ki + 1}.${extensionFromMime(clip.mime)}`;
          audioFiles.push({ name, data: dataUrlToBytes(clip.dataUrl) });
        });
      });
    });

    const files = [
      { name: 'annotated-with-notes.png', data: new Uint8Array(await annotated.arrayBuffer()) },
      { name: 'annotated.png', data: new Uint8Array(await shapesOnly.arrayBuffer()) },
      { name: 'prompt.md', data: prompt },
      { name: 'spec.json', data: JSON.stringify(spec, null, 2) },
      { name: 'README.txt', data: buildReadme(spec, audioCount, captureCount) },
      ...audioFiles,
    ];
    const zip = createZip(files, new Date());
    const blob = new Blob([zip], { type: 'application/zip' });
    downloadBlob(blob, `editforai-${timestampName()}.zip`);
    toast(`已下载 AI 素材包（${formatBytes(blob.size)}${captureCount > 1 ? `，${captureCount} 张截图` : ''}${audioCount ? `，含 ${audioCount} 段语音` : ''}）`);
  } catch (err) {
    console.error('[EditForAI] zip export failed', err);
    toast('导出素材包失败，请重试', 'error');
  } finally {
    setBusy(false);
  }
}

function setBusy(busy) {
  state.busy = busy;
  if (!els.copyAiBtn) return;
  els.copyAiBtn.disabled = busy;
  els.copyAiLabel.textContent = busy ? '正在生成…' : '复制图片';
}

function setSaveBusy(busy) {
  state.saveBusy = busy;
  if (!els.saveBtn) return;
  els.saveBtn.disabled = busy;
  els.saveLabel.textContent = busy ? '正在保存…' : '保存到桌面';
}

async function runCopyImage() {
  if (state.busy) return;
  setBusy(true);
  try {
    await copyAnnotatedImage();
  } finally {
    setBusy(false);
  }
}

async function handleAction(action) {
  if (state.busy || state.saveBusy) return;
  if (action === 'copy-prompt') {
    await copyPromptOnly();
  } else if (action === 'download-zip') {
    await downloadZip();
  }
}

/* ------------------------------------------------------------------ */
/* 草稿自动保存                                                        */
/* ------------------------------------------------------------------ */

function scheduleDraftSave() {
  clearTimeout(state.draftTimer);
  state.draftTimer = setTimeout(() => {
    saveDraftNow();
  }, 420);
}

async function saveDraftNow() {
  if (!state.ready) return;
  syncActiveToItem();
  try {
    for (const item of state.items) {
      await saveDraft({
        captureId: item.captureId,
        annotations: JSON.parse(JSON.stringify(item.annotations || [])),
        audioClips: item.audioClips || {},
        updatedAt: Date.now(),
      });
    }
    if (state.workPageId) {
      const fresh = (await getWorkPage(state.workPageId)) || state.workPage || {};
      const page = {
        ...fresh,
        id: state.workPageId,
        captureIds: state.items.map((it) => it.captureId),
        overallNote: state.overallNote,
        updatedAt: Date.now(),
      };
      state.workPage = page;
      await putWorkPage(page);
    }
  } catch (err) {
    console.warn('[EditForAI] draft save failed', err);
  }
}

/* ------------------------------------------------------------------ */
/* 菜单 / 弹窗 / Toast                                                 */
/* ------------------------------------------------------------------ */

function closeMenu() {
  if (!els.moreMenu) return;
  els.moreMenu.hidden = true;
  els.moreBtn.setAttribute('aria-expanded', 'false');
}

function toggleMenu() {
  const willOpen = els.moreMenu.hidden;
  els.moreMenu.hidden = !willOpen;
  els.moreBtn.setAttribute('aria-expanded', String(willOpen));
}

function openUpgrade(feature) {
  if (isPro()) return;
  const copy = {
    voice: ['语音批注是 Pro 功能', '对着某个区域直接说话，自动转成文字并保留录音，不用再敲一大段描述。'],
    regions: [`免费版每张图最多 ${CONFIG.FREE_MAX_REGIONS} 个区域批注`, '升级 Pro，不限区域数量，一处改动都不漏。'],
    zip: ['AI 素材包是 Pro 功能', '一键导出标注图、提示词、spec.json 与语音原声，适合交给编码 Agent。'],
  }[feature] || ['解锁 EditForAI Pro', '把「圈一下、说一句」的截图需求完整交给 AI。'];
  els.modalTitle.textContent = copy[0];
  els.modalLead.textContent = copy[1];
  els.modal.hidden = false;
}

function closeModal() {
  if (els.modal) els.modal.hidden = true;
}

function toast(message, type = 'ok') {
  if (!els.toast) return;
  els.toastText.textContent = message;
  els.toastIcon.innerHTML = type === 'error' ? icon('alert') : icon('check');
  els.toast.classList.toggle('error', type === 'error');
  els.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('show'), 2800);
}

/* ------------------------------------------------------------------ */
/* 全局事件绑定                                                        */
/* ------------------------------------------------------------------ */

function bindStaticEvents() {
  // 工具栏
  document.querySelectorAll('.tool-btn[data-tool]').forEach((btn) => {
    btn.addEventListener('click', () => setTool(btn.dataset.tool));
  });
  els.optFill?.addEventListener('click', () => {
    state.style.fill = !state.style.fill;
    saveStylePrefs();
    renderToolOptions();
  });
  els.deleteBtn.addEventListener('click', deleteSelected);
  els.undoBtn.addEventListener('click', undo);
  els.redoBtn.addEventListener('click', redo);

  // 画布
  els.canvas.addEventListener('pointerdown', onCanvasPointerDown);
  els.canvas.addEventListener('pointermove', onCanvasPointerMove);
  els.canvas.addEventListener('pointerup', onCanvasPointerUp);
  els.canvas.addEventListener('pointercancel', onCanvasPointerCancel);

  // 图上文字输入
  const le = els.labelEditor;
  le.addEventListener('input', autosizeLabelEditor);
  le.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      closeLabelEditor(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeLabelEditor(false);
      updateToolUI();
    }
  });
  le.addEventListener('blur', () => {
    if (state.labelEditing) closeLabelEditor(true);
  });

  // 整体补充
  const overall = els.overallNote;
  let overallBase = null;
  let overallPushed = false;
  overall.addEventListener('focus', () => {
    overallBase = snapshotState();
    overallPushed = false;
  });
  overall.addEventListener('input', () => {
    if (!overallPushed && overallBase) {
      pushUndoSnapshot(overallBase);
      overallPushed = true;
    }
    state.overallNote = overall.value;
    scheduleDraftSave();
  });
  overall.addEventListener('blur', () => {
    overallBase = null;
    overallPushed = false;
  });

  // 顶栏导出：复制图片 / 保存到桌面 / 更多
  els.copyAiBtn.addEventListener('click', runCopyImage);
  els.saveBtn.addEventListener('click', saveAnnotatedToDesktop);
  els.moreBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleMenu();
  });
  els.moreMenu.addEventListener('click', (e) => {
    const item = e.target.closest('.menu-item');
    if (!item) return;
    e.stopPropagation();
    closeMenu();
    handleAction(item.dataset.action);
  });
  document.addEventListener('click', (e) => {
    if (!els.moreMenu.hidden && !e.target.closest('.export-actions')) closeMenu();
  });
  els.settingsBtn.addEventListener('click', () => chrome.runtime.openOptionsPage());
  els.proBtn.addEventListener('click', () => chrome.runtime.openOptionsPage());
  els.newPageBtn?.addEventListener('click', startNewWorkPage);
  els.emptyBackBtn?.addEventListener('click', returnToPrevWorkPage);

  // 响应后台握手：告诉后台“编辑器标签页还开着”，方便新截图复用同一个标签页
  try {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (msg && msg.type === 'SNAPSPEC_WHO_IS_EDITOR') {
        chrome.tabs.getCurrent((tab) => sendResponse({ tabId: tab?.id || 0 }));
        return true;
      }
      return undefined;
    });
  } catch (_) {}

  // 弹窗
  els.modal.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) closeModal();
  });
  els.modalPrimaryBtn.addEventListener('click', () => {
    if (CONFIG.PURCHASE_URL) {
      window.open(CONFIG.PURCHASE_URL, '_blank', 'noopener');
    } else {
      closeModal();
      chrome.runtime.openOptionsPage();
      toast('购买链接尚未配置：请在设置页查看授权说明');
    }
  });
  els.modalSettingsBtn.addEventListener('click', () => {
    closeModal();
    chrome.runtime.openOptionsPage();
  });

  // 错误页按钮
  els.errorCloseBtn.addEventListener('click', () => {
    window.close();
    setTimeout(() => {
      try {
        if (!window.closed) location.href = chrome.runtime.getURL('welcome.html');
      } catch (_) {}
    }, 350);
  });

  // 快捷键
  document.addEventListener('keydown', onGlobalKeyDown);

  // 窗口尺寸变化
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(scheduleLayout);
    ro.observe(els.stage);
  }
  window.addEventListener('resize', scheduleLayout);

  // 授权 / 语言设置变化
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes.licenseKey) loadProState();
      if (changes.speechLang || changes.sttConfig) loadSettings();
    });
  } catch (_) {}

  window.addEventListener('beforeunload', () => {
    abortVoice();
    if (state.draftTimer) clearTimeout(state.draftTimer);
    saveDraftNow();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      abortVoice();
      if (state.draftTimer) clearTimeout(state.draftTimer);
      saveDraftNow();
    }
  });
}

function onGlobalKeyDown(e) {
  const t = e.target;
  const typing =
    t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.isContentEditable);
  const mod = e.metaKey || e.ctrlKey;

  if (!els.modal.hidden) {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeModal();
    }
    return;
  }

  if (mod && e.key.toLowerCase() === 'z') {
    if (typing) return;
    e.preventDefault();
    if (e.shiftKey) redo();
    else undo();
    return;
  }
  if (mod && e.key.toLowerCase() === 'y') {
    if (typing) return;
    e.preventDefault();
    redo();
    return;
  }
  if (mod && e.key === 'Enter') {
    if (typing) return;
    e.preventDefault();
    runCopyImage();
    return;
  }
  if (typing) return;

  if (e.key === 'Escape') {
    if (!els.moreMenu.hidden) {
      closeMenu();
      return;
    }
    if (state.tool !== 'select') {
      setTool('select');
    } else if (state.selectedId) {
      state.selectedId = null;
      updateCardSelection();
      redraw();
    }
    return;
  }
  if (e.key === 'Delete' || e.key === 'Backspace') {
    if (state.selectedId) {
      e.preventDefault();
      deleteSelected();
    }
    return;
  }
  if (mod || e.altKey) return;
  const tool = TOOL_KEYS[e.key.toLowerCase()];
  if (tool) {
    e.preventDefault();
    setTool(tool);
  }
}

init().catch((err) => {
  console.error('[EditForAI] init failed', err);
  try {
    showError('load', new URLSearchParams(location.search));
  } catch (_) {}
});
