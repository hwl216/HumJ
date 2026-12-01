'use strict';
/**
 * util.js —— 通用小工具：数值 / 统计 / 格式化 / Canvas 绘制辅助。
 *
 * 挂到 window.AimDesk.U，后续文件用 `const U = AD.U` 取用。
 * 约定：坐标全部是 CSS 像素（壁纸层下 1 CSS px = 1 物理像素），时间用 performance.now() 毫秒。
 */
(function (AD) {
  const U = {};

  // ---------------------------------------------------------------- 数值
  U.clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  U.rand = (a, b) => a + Math.random() * (b - a);
  U.dist = (x1, y1, x2, y2) => Math.hypot(x2 - x1, y2 - y1);

  // ---------------------------------------------------------------- 统计
  // 统计（容忍 undefined：倒计时阶段 HUD 在 init() 之前就会读取指标）
  U.mean = (arr) => (arr && arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
  U.min = (arr) => (arr && arr.length ? Math.min.apply(null, arr) : 0);
  U.median = (arr) => {
    if (!arr || !arr.length) return 0;
    const s = arr.slice().sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };

  // ---------------------------------------------------------------- 格式化
  U.fmtMs = (v) => (v > 0 ? `${Math.round(v)} ms` : '—');
  U.fmtPct = (v, digits = 0) => `${Number(v || 0).toFixed(digits)}%`;
  U.fmtSec = (ms) => `${(ms / 1000).toFixed(1)} s`;
  U.fmtClock = (d) =>
    `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;

  // ---------------------------------------------------------------- Canvas
  U.FONT = '"Segoe UI", "Microsoft YaHei UI", sans-serif';
  U.TAU = Math.PI * 2;

  U.font = (ctx, size, weight = '400') => {
    ctx.font = `${weight} ${size}px ${U.FONT}`;
  };

  U.roundRect = (ctx, x, y, w, h, r) => {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  };

  /** 半透明圆角面板（HUD / 结果卡 / 提示条共用） */
  U.panel = (ctx, x, y, w, h, o = {}) => {
    U.roundRect(ctx, x, y, w, h, o.radius == null ? 10 : o.radius);
    ctx.fillStyle = o.bg || 'rgba(10, 14, 20, 0.62)';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = o.border || 'rgba(255, 255, 255, 0.08)';
    ctx.stroke();
  };

  /** 圆角提示条，返回提示条矩形；anchor: 'br' 右下角 / 'tc' 顶部居中 */
  U.pill = (ctx, text, x, y, o = {}) => {
    U.font(ctx, o.size || 13, o.weight || '500');
    const padX = o.padX || 16;
    const h = o.h || 32;
    const w = ctx.measureText(text).width + padX * 2;
    let left = x;
    let top = y;
    if (o.anchor === 'br') {
      left = x - w;
      top = y - h;
    } else if (o.anchor === 'tc') {
      left = x - w / 2;
    } else if (o.anchor === 'tc-center') {
      left = x - w / 2;
      top = y - h / 2;
    }
    U.panel(ctx, left, top, w, h, { radius: h / 2, bg: o.bg || 'rgba(10, 14, 20, 0.55)', border: o.border || 'rgba(255,255,255,0.06)' });
    ctx.fillStyle = o.color || 'rgba(255, 255, 255, 0.82)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, left + w / 2, top + h / 2 + 0.5);
    return { x: left, y: top, w, h };
  };

  /** 画一行 "左标签 / 右数值" */
  U.keyValue = (ctx, key, value, x, y, w, o = {}) => {
    const size = o.size || 14;
    U.font(ctx, size, '400');
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillStyle = o.keyColor || 'rgba(255, 255, 255, 0.6)';
    ctx.fillText(key, x, y);
    ctx.textAlign = 'right';
    U.font(ctx, size, '600');
    ctx.fillStyle = o.valueColor || 'rgba(255, 255, 255, 0.95)';
    ctx.fillText(value, x + w, y);
  };

  AD.U = U;
})(window.AimDesk = window.AimDesk || {});
