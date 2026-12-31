import { COLORS, INTENT_MAP, SHAPE_TYPES } from '../lib/constants.js';
import { unitScale, clamp, bboxOf } from '../lib/geometry.js';
import { formatDuration, clipWasTranscribed } from '../lib/prompt.js';

export const FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", sans-serif';

export function fontStr(weight, size, stack = FONT_STACK) {
  return `${weight} ${size}px ${stack}`;
}

function rrPath(ctx, x, y, w, h, r) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/* ------------------------------------------------------------------ */
/* 标注几何：绘制 / 命中检测 / 包围盒                                  */
/* ------------------------------------------------------------------ */

export function labelFontSize(a, u) {
  const n = Number(a?.fontSize);
  return n > 0 ? n : 22 * u;
}

function lineWidthOf(a, u, fallback = 4) {
  const n = Number(a?.lineWidth);
  return n > 0 ? n : fallback * u;
}

function hexToRgba(color, alpha) {
  const s = String(color || '').trim();
  let hex = s;
  if (/^#[0-9a-f]{3}$/i.test(hex)) {
    hex = `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`;
  }
  if (/^#[0-9a-f]{6}$/i.test(hex)) {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
  }
  return color;
}

export function annotationBBox(a, ctx, u, imageW, imageH) {
  if (!a) return { x: 0, y: 0, w: 0, h: 0 };
  if (a.type === 'arrow' || a.type === 'line') {
    const pad = 10 * u;
    return {
      x: Math.min(a.x1, a.x2) - pad,
      y: Math.min(a.y1, a.y2) - pad,
      w: Math.abs(a.x2 - a.x1) + pad * 2,
      h: Math.abs(a.y2 - a.y1) + pad * 2,
    };
  }
  if (a.type === 'pen' || a.type === 'highlight') {
    const b = bboxOf(a.points || [[0, 0]]);
    const lw = lineWidthOf(a, u, a.type === 'highlight' ? 16 : 4);
    const pad = Math.max(6 * u, lw / 2 + 4 * u);
    return { x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 };
  }
  if (a.type === 'label') {
    const size = labelFontSize(a, u);
    ctx.save();
    ctx.font = fontStr(700, size);
    const lines = String(a.text || '').split(/\r?\n/);
    let maxW = 0;
    for (const line of lines) maxW = Math.max(maxW, ctx.measureText(line).width);
    ctx.restore();
    return { x: a.x, y: a.y, w: Math.max(maxW, 12 * u), h: lines.length * size * 1.32 };
  }
  return { x: a.x, y: a.y, w: a.w, h: a.h };
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function hitTestAnnotation(a, px, py, tol, ctx, u, imageW, imageH) {
  if (!a) return false;
  if (a.type === 'arrow' || a.type === 'line') {
    return distToSegment(px, py, a.x1, a.y1, a.x2, a.y2) <= tol + lineWidthOf(a, u) / 2 + 3 * u;
  }
  if (a.type === 'pen' || a.type === 'highlight') {
    const pts = a.points || [];
    const lw = lineWidthOf(a, u, a.type === 'highlight' ? 16 : 4);
    const reach = tol + lw / 2 + 3 * u;
    if (pts.length === 1) return Math.hypot(px - pts[0][0], py - pts[0][1]) <= reach;
    for (let i = 0; i < pts.length - 1; i += 1) {
      if (distToSegment(px, py, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]) <= reach) {
        return true;
      }
    }
    return false;
  }
  const b = annotationBBox(a, ctx, u, imageW, imageH);
  const pad = a.type === 'label' ? tol * 0.4 : 0;
  return px >= b.x - tol - pad && px <= b.x + b.w + tol + pad && py >= b.y - tol - pad && py <= b.y + b.h + tol + pad;
}

function drawFreehand(ctx, pts, color, lw, alpha = 1) {
  if (!pts.length) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = lw;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  if (pts.length === 1) {
    ctx.arc(pts[0][0], pts[0][1], lw / 2, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length - 1; i += 1) {
      const mx = (pts[i][0] + pts[i + 1][0]) / 2;
      const my = (pts[i][1] + pts[i + 1][1]) / 2;
      ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(last[0], last[1]);
    ctx.stroke();
  }
  ctx.restore();
}

export function drawAnnotations(ctx, annotations, opts) {
  const { bitmap, imageWidth, imageHeight, selectedId = null, includeSelection = false, unit } = opts;
  const u = unit || unitScale(imageWidth);
  let noteNo = 0;
  let selectedBox = null;

  for (const a of annotations) {
    if (!a) continue;
    const isKnown = a.type === 'region' || Boolean(SHAPE_TYPES[a.type]);
    const no = isKnown ? (noteNo += 1) : 0;
    const selected = includeSelection && a.id && a.id === selectedId;
    const color = a.color || COLORS.ink;
    const lw = lineWidthOf(a, u);
    switch (a.type) {
      case 'region': {
        drawRegion(ctx, a, no, u, imageWidth, imageHeight, selected);
        if (selected) selectedBox = annotationBBox(a, ctx, u, imageWidth, imageHeight);
        break;
      }
      case 'rect': {
        ctx.save();
        ctx.lineJoin = 'round';
        rrPath(ctx, a.x, a.y, a.w, a.h, 8 * u);
        if (a.filled) {
          ctx.fillStyle = hexToRgba(color, 0.16);
          ctx.fill();
        }
        ctx.strokeStyle = color;
        ctx.lineWidth = lw;
        ctx.stroke();
        ctx.restore();
        if (selected) selectedBox = annotationBBox(a, ctx, u, imageWidth, imageHeight);
        break;
      }
      case 'ellipse': {
        ctx.save();
        ctx.beginPath();
        ctx.ellipse(a.x + a.w / 2, a.y + a.h / 2, Math.max(0.5, a.w / 2), Math.max(0.5, a.h / 2), 0, 0, Math.PI * 2);
        if (a.filled) {
          ctx.fillStyle = hexToRgba(color, 0.16);
          ctx.fill();
        }
        ctx.strokeStyle = color;
        ctx.lineWidth = lw;
        ctx.stroke();
        ctx.restore();
        if (selected) selectedBox = annotationBBox(a, ctx, u, imageWidth, imageHeight);
        break;
      }
      case 'line': {
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = lw;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(a.x1, a.y1);
        ctx.lineTo(a.x2, a.y2);
        ctx.stroke();
        ctx.restore();
        if (selected) selectedBox = annotationBBox(a, ctx, u, imageWidth, imageHeight);
        break;
      }
      case 'arrow': {
        const dx = a.x2 - a.x1;
        const dy = a.y2 - a.y1;
        const len = Math.hypot(dx, dy);
        if (len >= 1) {
          const head = Math.min(len * 0.45, Math.max(11 * u, lw * 4.2));
          const ux = dx / len;
          const uy = dy / len;
          const bx = a.x2 - ux * head * 0.86;
          const by = a.y2 - uy * head * 0.86;
          const spread = head * 0.52;
          ctx.save();
          ctx.strokeStyle = color;
          ctx.fillStyle = color;
          ctx.lineWidth = lw;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.beginPath();
          ctx.moveTo(a.x1, a.y1);
          ctx.lineTo(bx, by);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(a.x2, a.y2);
          ctx.lineTo(a.x2 - ux * head - uy * spread, a.y2 - uy * head + ux * spread);
          ctx.lineTo(a.x2 - ux * head + uy * spread, a.y2 - uy * head - ux * spread);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }
        if (selected) selectedBox = annotationBBox(a, ctx, u, imageWidth, imageHeight);
        break;
      }
      case 'pen': {
        drawFreehand(ctx, a.points || [], color, lw);
        if (selected) selectedBox = annotationBBox(a, ctx, u, imageWidth, imageHeight);
        break;
      }
      case 'highlight': {
        drawFreehand(ctx, a.points || [], color, lw, 0.45);
        if (selected) selectedBox = annotationBBox(a, ctx, u, imageWidth, imageHeight);
        break;
      }
      case 'label': {
        drawLabel(ctx, a, u);
        if (selected) selectedBox = annotationBBox(a, ctx, u, imageWidth, imageHeight);
        break;
      }
      case 'mosaic': {
        drawMosaic(ctx, a, u, bitmap);
        if (selected) selectedBox = annotationBBox(a, ctx, u, imageWidth, imageHeight);
        break;
      }
      default:
        break;
    }
    if (a.type !== 'region' && isKnown && no > 0) {
      drawShapeNumberBadge(ctx, annotationBBox(a, ctx, u, imageWidth, imageHeight), no, u, imageWidth, imageHeight, {
        leftOfBox: a.type === 'label',
      });
    }
  }

  if (includeSelection && selectedBox) {
    const pad = 7 * u;
    ctx.save();
    rrPath(ctx, selectedBox.x - pad, selectedBox.y - pad, selectedBox.w + pad * 2, selectedBox.h + pad * 2, 8 * u);
    ctx.lineWidth = 4.5 * u;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.stroke();
    ctx.setLineDash([7 * u, 5 * u]);
    ctx.lineWidth = 2.5 * u;
    ctx.strokeStyle = '#4F46E5';
    ctx.stroke();
    ctx.restore();
  }
}

function drawShapeNumberBadge(ctx, box, number, u, imageW, imageH, { leftOfBox = false } = {}) {
  const r = 15.5 * u;
  // 文字标注的编号放到文字左侧，避免压住文案；其余画图动作贴在包围盒左上角。
  const anchorX = leftOfBox ? box.x - r : box.x;
  const anchorY = leftOfBox ? box.y + Math.min(box.h / 2, r * 1.05) : box.y;
  const cx = clamp(anchorX, r, Math.max(r, imageW - r));
  const cy = clamp(anchorY, r, Math.max(r, imageH - r));
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = '#1B1C24';
  ctx.fill();
  ctx.lineWidth = 2.8 * u;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.font = fontStr(800, 15.5 * u);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(number), cx, cy + 0.6 * u);
  ctx.restore();
}

function drawRegion(ctx, a, n, u, imageW, imageH, selected) {
  const x = a.x;
  const y = a.y;
  const w = a.w;
  const h = a.h;
  const radius = 9 * u;

  ctx.save();
  if (selected) {
    rrPath(ctx, x, y, w, h, radius);
    ctx.strokeStyle = 'rgba(79, 70, 229, 0.22)';
    ctx.lineWidth = 10 * u;
    ctx.stroke();
  }
  rrPath(ctx, x, y, w, h, radius);
  ctx.fillStyle = 'rgba(79, 70, 229, 0.10)';
  ctx.fill();
  ctx.strokeStyle = COLORS.accent;
  ctx.lineWidth = (selected ? 4.2 : 3.4) * u;
  ctx.lineJoin = 'round';
  ctx.stroke();

  // 编号徽章（与画图动作同一尺寸，方便一眼按 1、2、3… 对应清单）
  const r = 15.5 * u;
  const bx = clamp(x, r, Math.max(r, imageW - r));
  const by = clamp(y, r, Math.max(r, imageH - r));
  ctx.beginPath();
  ctx.arc(bx, by, r, 0, Math.PI * 2);
  ctx.fillStyle = COLORS.accent;
  ctx.fill();
  ctx.lineWidth = 2.8 * u;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();

  ctx.fillStyle = '#ffffff';
  ctx.font = fontStr(800, 15.5 * u);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(n), bx, by + 0.6 * u);
  ctx.restore();
}

function drawLabel(ctx, a, u) {
  const size = labelFontSize(a, u);
  const lineH = size * 1.32;
  const lines = String(a.text || '').split(/\r?\n/);
  ctx.save();
  ctx.font = fontStr(700, size);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.lineJoin = 'round';
  for (let i = 0; i < lines.length; i += 1) {
    const y = a.y + i * lineH;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.94)';
    ctx.lineWidth = size * 0.26;
    ctx.strokeText(lines[i], a.x, y);
    ctx.fillStyle = a.color || COLORS.ink;
    ctx.fillText(lines[i], a.x, y);
  }
  ctx.restore();
}

let scratchCanvas = null;

function getScratch(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') {
    if (!scratchCanvas || scratchCanvas.width < w || scratchCanvas.height < h) {
      scratchCanvas = new OffscreenCanvas(Math.max(w, 4), Math.max(h, 4));
    }
    return scratchCanvas;
  }
  if (!scratchCanvas) scratchCanvas = document.createElement('canvas');
  if (scratchCanvas.width < w) scratchCanvas.width = w;
  if (scratchCanvas.height < h) scratchCanvas.height = h;
  return scratchCanvas;
}

function drawMosaic(ctx, a, u, bitmap) {
  const block = Math.max(8, Math.round(11 * u));
  const x = Math.max(0, a.x);
  const y = Math.max(0, a.y);
  const w = a.w;
  const h = a.h;
  if (w < 1 || h < 1) return;
  const tw = Math.max(1, Math.round(w / block));
  const th = Math.max(1, Math.round(h / block));
  const scratch = getScratch(tw, th);
  const sctx = scratch.getContext('2d');
  sctx.clearRect(0, 0, tw, th);
  sctx.imageSmoothingEnabled = true;
  try {
    sctx.drawImage(bitmap, a.x, a.y, w, h, 0, 0, tw, th);
  } catch (_) {
    return;
  }
  ctx.save();
  rrPath(ctx, x, y, w, h, 6 * u);
  ctx.clip();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(scratch, 0, 0, tw, th, a.x, a.y, w, h);
  ctx.restore();
}

/* ------------------------------------------------------------------ */
/* 导出用「截图 + 修改清单」长图                                        */
/* ------------------------------------------------------------------ */

const TOKEN_RE = /[A-Za-z0-9_#./:@%+\-='"()\[\]{}<>*]+|[ \t]+|[\s\S]/g;

export function wrapText(ctx, text, font, firstWidth, restWidth = firstWidth) {
  ctx.font = font;
  const lines = [];
  const limit = () => (lines.length === 0 ? firstWidth : restWidth);
  const paragraphs = String(text ?? '').split(/\r?\n/);

  const wrapParagraph = (para) => {
    if (para.trim() === '') {
      lines.push('');
      return;
    }
    const tokens = para.match(TOKEN_RE) || [para];
    let cur = '';
    const flush = () => {
      lines.push(cur.replace(/\s+$/, ''));
      cur = '';
    };
    const appendBroken = (token) => {
      for (const ch of Array.from(token)) {
        if (cur && ctx.measureText(cur + ch).width > limit()) flush();
        cur += ch;
      }
    };
    for (const tk of tokens) {
      if (/^\s+$/.test(tk)) {
        if (cur && ctx.measureText(`${cur} `).width <= limit()) cur += ' ';
        continue;
      }
      if (ctx.measureText(cur + tk).width <= limit()) {
        cur += tk;
      } else {
        if (cur) flush();
        if (ctx.measureText(tk).width > limit()) appendBroken(tk);
        else cur = tk;
      }
    }
    if (cur || lines.length === 0) flush();
  };

  for (const para of paragraphs) wrapParagraph(para);
  return lines;
}

function truncateText(ctx, text, maxWidth) {
  const s = String(text ?? '');
  if (ctx.measureText(s).width <= maxWidth) return s;
  const chars = Array.from(s);
  let out = '';
  for (const ch of chars) {
    if (ctx.measureText(`${out}${ch}…`).width > maxWidth) break;
    out += ch;
  }
  return `${out}…`;
}

function audioMetaText(region, audioClips) {
  const clips = Array.isArray(region.clips) ? region.clips : [];
  if (!clips.length) return '';
  let total = 0;
  for (const id of clips) total += Number(audioClips?.[id]?.duration) || 0;
  const transcribed = clipWasTranscribed(region, audioClips);
  return `语音 ${clips.length} 段 · 共 ${formatDuration(total)} · ${transcribed ? '已转写' : '未转写，原始音频见素材包'}`;
}

/**
 * 计算并排版底部修改清单。没有区域批注、也没有整体补充时返回 null。
 */
export function planPanel(measureCtx, { imageWidth, annotations = [], overallNote = '', audioClips = {}, page = {}, title = '修改清单' }) {
  const entries = annotations
    .filter((a) => a && (a.type === 'region' || SHAPE_TYPES[a.type]))
    .map((a, i) => {
      if (a.type === 'region') {
        const intent = INTENT_MAP[a.intent] || INTENT_MAP.change;
        return {
          number: i + 1,
          kind: 'region',
          badgeStyle: 'region',
          pillLabel: intent.label,
          pillBg: intent.bg,
          pillColor: intent.color,
          text: a.text,
          clips: a.clips || [],
        };
      }
      const meta = SHAPE_TYPES[a.type] || { label: '标注' };
      return {
        number: i + 1,
        kind: 'shape',
        badgeStyle: 'shape',
        pillLabel: `画图 · ${meta.label}`,
        pillBg: '#FEE4E2',
        pillColor: '#B42318',
        text: a.note || '',
        clips: a.clips || [],
      };
    });
  const overall = String(overallNote || '').trim();
  if (!entries.length && !overall) return null;

  const u = clamp(imageWidth / 1200, 0.85, 2.2);
  const pad = Math.round(32 * u);
  const maxW = imageWidth - pad * 2;
  const badgeR = 15.5 * u;
  const textX = pad + badgeR * 2 + 14 * u;
  const contentW = Math.max(40, imageWidth - textX - pad);

  const f = {
    title: fontStr(800, 26 * u),
    count: fontStr(700, 13 * u),
    meta: fontStr(500, 15.5 * u),
    item: fontStr(500, 20.5 * u),
    itemBold: fontStr(700, 19.5 * u),
    pill: fontStr(700, 13.5 * u),
    audio: fontStr(500, 14.5 * u),
    footer: fontStr(500, 12.5 * u),
  };
  const sizes = {
    title: 26 * u,
    count: 13 * u,
    meta: 15.5 * u,
    item: 20.5 * u,
    itemBold: 19.5 * u,
    pill: 13.5 * u,
    audio: 14.5 * u,
    footer: 12.5 * u,
  };

  const layout = { u, pad, imageWidth, f, sizes, badgeR, textX, contentW, maxW, header: {}, items: [], overall: null, footer: {}, height: 0 };

  // ---- 头部 ----
  let y = pad;
  layout.header.top = 0;
  layout.header.title = title;
  layout.header.count = `共 ${entries.length} 项`;
  layout.header.titleY = y;
  y += sizes.title * 1.25 + 10 * u;

  measureCtx.font = f.meta;
  const pageTitle = String(page?.title || '').replace(/\s+/g, ' ').trim();
  layout.header.meta = pageTitle ? truncateText(measureCtx, `页面：${pageTitle}`, maxW) : '';
  layout.header.metaY = y;
  if (pageTitle) y += sizes.meta * 1.45;
  y += 14 * u;
  layout.header.dividerY = y;
  y += 22 * u;

  // ---- 修改项 ----
  const lineH = sizes.item * 1.55;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    const top = y;

    measureCtx.font = f.pill;
    const pillW = measureCtx.measureText(entry.pillLabel).width + 17 * u;
    const pillH = 24 * u;

    const rawText = String(entry.text || '').trim();
    const instruction =
      rawText || (entry.kind === 'shape' ? '（未填写说明，请以标注位置与图形为准）' : '（未填写说明，请以标注位置为准）');
    const lines = wrapText(measureCtx, instruction, f.item, Math.max(30, contentW - pillW - 9 * u), contentW);
    const audio = audioMetaText({ clips: entry.clips, text: entry.text }, audioClips);

    let iy = top;
    const firstLineCenterY = iy + lineH / 2;
    iy += lines.length * lineH;
    let audioY = null;
    if (audio) {
      audioY = iy + sizes.audio * 0.45;
      iy += sizes.audio * 1.7;
    }
    layout.items.push({
      top,
      ...entry,
      pillW,
      pillH,
      pillY: firstLineCenterY - pillH / 2,
      lines,
      lineH,
      lineTop: top,
      placeholder: !rawText,
      audio,
      audioY,
      bottom: iy,
    });
    y = iy + (i < entries.length - 1 ? 18 * u : 0);
  }

  // ---- 整体补充 ----
  if (overall) {
    y += entries.length ? 14 * u : 0;
    const top = y;
    y += sizes.itemBold * 1.5;
    const lines = wrapText(measureCtx, overall, f.item, contentW, contentW);
    const lineH2 = sizes.item * 1.55;
    y += lines.length * lineH2;
    layout.overall = { top, lines, lineH: lineH2, label: '整体补充' };
    y += 8 * u;
  }

  // ---- 页脚 ----
  y += 18 * u;
  layout.footer.dividerY = y;
  y += 16 * u;
  layout.footer.textY = y;
  layout.footer.left = 'EditForAI · 截图即需求';
  layout.footer.right = '本图自带修改清单，可直接粘贴给 AI';
  y += sizes.footer * 1.4 + pad;
  layout.height = Math.ceil(y);

  return layout;
}

function drawPanel(ctx, layout) {
  const { u, pad, imageWidth, f, sizes, badgeR, textX, contentW, maxW } = layout;
  const W = imageWidth;
  const H = layout.height;

  // 背景 + 顶部品牌色条
  ctx.fillStyle = COLORS.panel;
  ctx.fillRect(0, 0, W, H);
  const grad = ctx.createLinearGradient(0, 0, W, 0);
  grad.addColorStop(0, '#5B5BD6');
  grad.addColorStop(0.55, '#7C5CFF');
  grad.addColorStop(1, '#FF6B5E');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, 4 * u);

  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';

  // 头部标题
  ctx.font = f.title;
  ctx.fillStyle = COLORS.panelText;
  ctx.fillText(layout.header.title, pad, layout.header.titleY);

  const titleW = ctx.measureText(layout.header.title).width;
  ctx.font = f.count;
  const countW = ctx.measureText(layout.header.count).width + 18 * u;
  const countH = 24 * u;
  const countX = Math.min(pad + titleW + 12 * u, W - pad - countW);
  const countY = layout.header.titleY + sizes.title * 0.32;
  rrPath(ctx, countX, countY, countW, countH, 12 * u);
  ctx.fillStyle = '#ECECFF';
  ctx.fill();
  ctx.fillStyle = COLORS.accent;
  ctx.textBaseline = 'middle';
  ctx.fillText(layout.header.count, countX + 9 * u, countY + countH / 2 + 0.5 * u);
  ctx.textBaseline = 'top';

  if (layout.header.meta) {
    ctx.font = f.meta;
    ctx.fillStyle = COLORS.panelMuted;
    ctx.fillText(layout.header.meta, pad, layout.header.metaY);
  }

  ctx.strokeStyle = '#E8E5DD';
  ctx.lineWidth = Math.max(1, 1.5 * u);
  ctx.beginPath();
  ctx.moveTo(pad, layout.header.dividerY);
  ctx.lineTo(W - pad, layout.header.dividerY);
  ctx.stroke();

  // 修改项
  for (const item of layout.items) {
    const cx = pad + badgeR;
    const cy = item.top + item.lineH / 2;

    // 统一数字徽章：区域批注靛蓝圆标，画图批注深色圆标，编号与侧栏 / 画布一致
    ctx.beginPath();
    ctx.arc(cx, cy, badgeR, 0, Math.PI * 2);
    ctx.fillStyle = item.badgeStyle === 'shape' ? '#1B1C24' : COLORS.accent;
    ctx.fill();
    if (item.badgeStyle === 'shape') {
      ctx.lineWidth = 2.4 * u;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
    }
    ctx.fillStyle = '#ffffff';
    ctx.font = fontStr(800, 16.5 * u);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(item.number), cx, cy + 0.5 * u);

    // 类型 / 意图标签
    rrPath(ctx, textX, item.pillY, item.pillW, item.pillH, 6 * u);
    ctx.fillStyle = item.pillBg || '#EEF0FF';
    ctx.fill();
    ctx.fillStyle = item.pillColor || COLORS.accent;
    ctx.font = f.pill;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(item.pillLabel || '', textX + item.pillW / 2, item.pillY + item.pillH / 2 + 0.5 * u);

    // 指令正文
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = f.item;
    ctx.fillStyle = item.placeholder ? '#8E919E' : COLORS.panelText;
    for (let i = 0; i < item.lines.length; i += 1) {
      const lx = i === 0 ? textX + item.pillW + 9 * u : textX;
      const ly = item.lineTop + i * item.lineH + item.lineH / 2 + 0.5 * u;
      ctx.fillText(item.lines[i], lx, ly);
    }

    if (item.audio && item.audioY !== null) {
      ctx.font = f.audio;
      ctx.fillStyle = COLORS.panelMuted;
      ctx.textBaseline = 'top';
      ctx.fillText(item.audio, textX, item.audioY);
    }
    ctx.textBaseline = 'top';
  }

  // 项与项之间的分隔线
  for (let i = 0; i < layout.items.length - 1; i += 1) {
    const cur = layout.items[i];
    const divY = cur.audio ? cur.audioY + sizes.audio * 1.7 + 7 * u : cur.bottom + 7 * u;
    ctx.strokeStyle = '#ECE9E2';
    ctx.lineWidth = Math.max(1, 1.2 * u);
    ctx.beginPath();
    ctx.moveTo(textX, divY);
    ctx.lineTo(W - pad, divY);
    ctx.stroke();
  }

  // 整体补充
  if (layout.overall) {
    ctx.strokeStyle = '#E8E5DD';
    ctx.lineWidth = Math.max(1, 1.5 * u);
    ctx.beginPath();
    ctx.moveTo(pad, layout.overall.top);
    ctx.lineTo(W - pad, layout.overall.top);
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = f.itemBold;
    ctx.fillStyle = COLORS.accent;
    ctx.fillText(layout.overall.label, pad, layout.overall.top + 12 * u);

    ctx.font = f.item;
    ctx.fillStyle = COLORS.panelText;
    const textTop = layout.overall.top + sizes.itemBold * 1.5 + 6 * u;
    for (let i = 0; i < layout.overall.lines.length; i += 1) {
      ctx.fillText(layout.overall.lines[i], pad, textTop + i * layout.overall.lineH + layout.overall.lineH / 2 + 0.5 * u);
    }
  }

  // 页脚
  ctx.strokeStyle = '#E8E5DD';
  ctx.lineWidth = Math.max(1, 1.5 * u);
  ctx.beginPath();
  ctx.moveTo(pad, layout.footer.dividerY);
  ctx.lineTo(W - pad, layout.footer.dividerY);
  ctx.stroke();

  ctx.font = f.footer;
  ctx.fillStyle = '#8A8D99';
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillText(layout.footer.left, pad, layout.footer.textY);

  const leftW = ctx.measureText(layout.footer.left).width;
  const rightW = ctx.measureText(layout.footer.right).width;
  if (pad + leftW + rightW + 24 * u <= W - pad) {
    ctx.textAlign = 'right';
    ctx.fillText(layout.footer.right, W - pad, layout.footer.textY);
  } else if (pad + leftW + 24 * u < W - pad) {
    // 空间不足以放完整右侧文案时，改为展示短句
    const shortRight = '可直接粘贴给 AI';
    const sw = ctx.measureText(shortRight).width;
    if (pad + leftW + sw + 24 * u <= W - pad) {
      ctx.textAlign = 'right';
      ctx.fillText(shortRight, W - pad, layout.footer.textY);
    }
  }
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
}

function makeCanvas(width, height) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  return c;
}

async function canvasToBlob(canvas) {
  if (typeof canvas.convertToBlob === 'function') return canvas.convertToBlob({ type: 'image/png' });
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('无法生成图片'))), 'image/png');
  });
}

/**
 * 渲染导出图。includePanel=true 时在截图下方拼接编号修改清单（单张图即可自解释）。
 */
export async function renderAnnotatedBlob({
  bitmap,
  imageWidth,
  imageHeight,
  annotations = [],
  overallNote = '',
  audioClips = {},
  page = {},
  includePanel = true,
}) {
  const u = unitScale(imageWidth);
  const measureCanvas = makeCanvas(8, 8);
  const mctx = measureCanvas.getContext('2d');
  const panel = includePanel
    ? planPanel(mctx, { imageWidth, annotations, overallNote, audioClips, page })
    : null;
  const panelH = panel ? panel.height : 0;

  const canvas = makeCanvas(imageWidth, imageHeight + panelH);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, imageWidth, imageHeight);
  drawAnnotations(ctx, annotations, { bitmap, imageWidth, imageHeight, unit: u, includeSelection: false });

  if (panel) {
    ctx.save();
    ctx.translate(0, imageHeight);
    drawPanel(ctx, panel);
    ctx.restore();
  }
  return canvasToBlob(canvas);
}

/* ------------------------------------------------------------------ */
/* 工作页（多截图合并）长图                                             */
/* ------------------------------------------------------------------ */

function drawCaptureHeader(ctx, { width, height, index, page = {}, regionCount = 0, u = 1 }) {
  ctx.save();
  ctx.fillStyle = '#1B1C24';
  ctx.fillRect(0, 0, width, height);
  // 左侧强调色条
  ctx.fillStyle = '#6C5CE7';
  ctx.fillRect(0, 0, 6 * u, height);

  const pillFont = fontStr(800, 14.5 * u);
  const pillText = `图 ${index}`;
  ctx.font = pillFont;
  const pillTextW = ctx.measureText(pillText).width;
  const pillH = 25 * u;
  const pillW = pillTextW + 18 * u;
  const padX = 20 * u;
  const pillY = (height - pillH) / 2;
  rrPath(ctx, padX, pillY, pillW, pillH, 12.5 * u);
  ctx.fillStyle = '#EEF0FF';
  ctx.fill();
  ctx.fillStyle = '#4F46E5';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(pillText, padX + pillW / 2, pillY + pillH / 2 + 0.5 * u);

  // 右侧：项数
  const rightText = regionCount ? `${regionCount} 项修改` : '暂无修改项';
  ctx.font = fontStr(500, 13.5 * u);
  const rightW = ctx.measureText(rightText).width;
  ctx.textAlign = 'right';
  ctx.fillStyle = '#A9ADBD';
  ctx.fillText(rightText, width - 20 * u, height / 2 + 0.5 * u);

  // 中间：页面标题
  const title = String(page.title || '未命名页面').replace(/\s+/g, ' ').trim();
  const titleX = padX + pillW + 12 * u;
  const titleMaxW = Math.max(60, width - 20 * u - rightW - 20 * u - titleX);
  if (titleMaxW > 40) {
    ctx.font = fontStr(700, 16 * u);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(truncateText(ctx, title, titleMaxW), titleX, height / 2 + 0.5 * u);
  }
  ctx.restore();
}

/**
 * 工作页合并长图：按顺序把每张截图（带标注）与其修改清单纵向拼接。
 * 只有 1 张截图时直接复用 renderAnnotatedBlob，输出与单页版完全一致。
 */
export async function renderWorkBlob({
  items = [],
  overallNote = '',
  audioClips = {},
  includePanel = true,
}) {
  if (!items.length) throw new Error('No captures to render');
  if (items.length === 1) {
    const only = items[0];
    return renderAnnotatedBlob({
      bitmap: only.bitmap,
      imageWidth: only.imageWidth,
      imageHeight: only.imageHeight,
      annotations: only.annotations || [],
      overallNote,
      audioClips,
      page: only.page || {},
      includePanel,
    });
  }

  const maxW = Math.max(...items.map((it) => it.imageWidth));
  const u = clamp(maxW / 1200, 0.85, 2.2);
  const headerH = Math.round(44 * u);
  const measureCanvas = makeCanvas(8, 8);
  const mctx = measureCanvas.getContext('2d');

  const blocks = items.map((item, idx) => {
    const isLast = idx === items.length - 1;
    const panel = includePanel
      ? planPanel(mctx, {
          imageWidth: item.imageWidth,
          annotations: item.annotations || [],
          overallNote: isLast ? overallNote : '',
          audioClips,
          page: item.page || {},
          title: `图 ${idx + 1} · 修改清单`,
        })
      : null;
    return { item, idx, panelH: panel ? panel.height : 0, panel };
  });

  const totalH = blocks.reduce((sum, b) => sum + headerH + b.item.imageHeight + b.panelH, 0);
  const canvas = makeCanvas(maxW, totalH);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = COLORS.panel;
  ctx.fillRect(0, 0, maxW, totalH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  let y = 0;
  for (const b of blocks) {
    ctx.save();
    ctx.translate(0, y);
    drawCaptureHeader(ctx, {
      width: maxW,
      height: headerH,
      index: b.idx + 1,
      page: b.item.page || {},
      regionCount: (b.item.annotations || []).filter((a) => a && (a.type === 'region' || SHAPE_TYPES[a.type])).length,
      u,
    });
    ctx.restore();
    y += headerH;

    const x = Math.round((maxW - b.item.imageWidth) / 2);
    ctx.save();
    ctx.translate(x, y);
    ctx.drawImage(b.item.bitmap, 0, 0, b.item.imageWidth, b.item.imageHeight);
    drawAnnotations(ctx, b.item.annotations || [], {
      bitmap: b.item.bitmap,
      imageWidth: b.item.imageWidth,
      imageHeight: b.item.imageHeight,
      unit: unitScale(b.item.imageWidth),
      includeSelection: false,
    });
    ctx.restore();
    y += b.item.imageHeight;

    if (b.panel) {
      ctx.save();
      ctx.translate(x, y);
      drawPanel(ctx, b.panel);
      ctx.restore();
      y += b.panelH;
    }
  }
  return canvasToBlob(canvas);
}
