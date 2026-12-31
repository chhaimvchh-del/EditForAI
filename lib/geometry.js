/** 纯几何工具：截图裁剪换算、区域归一化，浏览器与 Node 测试共用。 */

export function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

export function normalizeRect(x1, y1, x2, y2) {
  return {
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    w: Math.abs(x2 - x1),
    h: Math.abs(y2 - y1),
  };
}

/**
 * 把视口 CSS 坐标下的选区换算为截图像素坐标，并夹紧到图片范围内。
 * @param {{x:number,y:number,w:number,h:number}} rect 视口选区（CSS px）
 * @param {{width:number,height:number}} viewport 视口 CSS 尺寸
 * @param {number} imageWidth 截图实际像素宽
 * @param {number} imageHeight 截图实际像素高
 */
export function computeCrop(rect, viewport, imageWidth, imageHeight) {
  const scaleX = viewport.width > 0 ? imageWidth / viewport.width : 1;
  const scaleY = viewport.height > 0 ? imageHeight / viewport.height : 1;

  // 先换算为图片坐标下的边界，再裁剪到 [0, imageWidth] × [0, imageHeight]。
  const x0 = clamp(rect.x * scaleX, 0, imageWidth);
  const y0 = clamp(rect.y * scaleY, 0, imageHeight);
  const x1 = clamp((rect.x + rect.w) * scaleX, 0, imageWidth);
  const y1 = clamp((rect.y + rect.h) * scaleY, 0, imageHeight);

  const sx = clamp(Math.round(x0), 0, Math.max(0, imageWidth - 1));
  const sy = clamp(Math.round(y0), 0, Math.max(0, imageHeight - 1));
  const sw = clamp(Math.round(x1 - x0), 1, imageWidth - sx);
  const sh = clamp(Math.round(y1 - y0), 1, imageHeight - sy);

  return { sx, sy, sw, sh, scaleX, scaleY };
}

/** 图片坐标系中的单位缩放：让标注线宽、编号徽章在 1x / 2x 截图上观感一致。 */
export function unitScale(imageWidth) {
  return clamp(imageWidth / 1200, 0.6, 2.4);
}

export function bboxOf(points) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}
