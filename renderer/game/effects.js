'use strict';
/**
 * effects.js —— 瞬时视觉反馈（命中环 / × 标记 / 漂浮文字 / 未命中红圈 / 抢跑）。
 *
 *   AD.FX.hit(x, y, r, text, color)   命中：200ms 扩散环 + × 标记 + 上浮文字（如 "412 ms"）
 *   AD.FX.miss(x, y)                  未命中：点击处红色小圈
 *   AD.FX.early(x, y)                 抢跑：红环 + "抢跑"
 *   AD.FX.timeout(x, y)               反应模式目标超时消失
 *   AD.FX.draw(ctx, now)              每帧绘制并清理过期项
 *   AD.FX.clear()
 *   AD.FX.stealth                     隐身视觉（悬浮模式）：环更细更淡、不出文字、不画 × 标记
 */
(function (AD) {
  const U = AD.U;

  const LIFE = { hit: 700, miss: 450, early: 600, timeout: 700 };
  const HIT_RING_MS = 200; // 扩散环时长（契约要求 200ms）

  const FX = {
    list: [],
    /** 隐身视觉（悬浮模式）：由 Engine.start 按 config.layer 设置 */
    stealth: false,

    clear() {
      this.list.length = 0;
    },
    hit(x, y, r, text, color) {
      this.list.push({ kind: 'hit', x, y, r, text, color, at: performance.now() });
    },
    miss(x, y) {
      this.list.push({ kind: 'miss', x, y, at: performance.now() });
    },
    early(x, y) {
      this.list.push({ kind: 'early', x, y, at: performance.now() });
    },
    timeout(x, y, text) {
      this.list.push({ kind: 'timeout', x, y, text, at: performance.now() });
    },

    draw(ctx, now) {
      this.list = this.list.filter((e) => now - e.at < LIFE[e.kind]);
      ctx.save();
      ctx.lineCap = 'round';
      for (const e of this.list) {
        const k = (now - e.at) / LIFE[e.kind]; // 0 → 1
        if (e.kind === 'hit') this.drawHit(ctx, e, now);
        else if (e.kind === 'miss') this.drawMiss(ctx, e, k);
        else if (e.kind === 'early') this.drawEarly(ctx, e, k);
        else if (e.kind === 'timeout') {
          if (this.stealth) {
            // 隐身视觉：不出"超时"文字，只在目标上方画一个很淡的小环
            ctx.globalAlpha = 0.35 * (1 - k);
            ctx.strokeStyle = '#e5484d';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.arc(e.x, e.y, 4, 0, U.TAU);
            ctx.stroke();
          } else this.drawText(ctx, e.x, e.y, e.text || '超时', k, '#fbbf24');
        }
      }
      ctx.restore();
    },

    drawHit(ctx, e, now) {
      const age = now - e.at;
      // 1) 扩散环：200ms
      const kr = age / HIT_RING_MS;
      if (kr < 1) {
        // 隐身视觉：线宽 1.5、不透明度 ≤ 0.7，不上浮文字、不画 × 标记
        const a = this.stealth ? 0.7 : 1;
        ctx.globalAlpha = a * (1 - kr);
        ctx.strokeStyle = this.stealth ? '#e5484d' : e.color;
        ctx.lineWidth = this.stealth ? 1.5 : 3;
        ctx.beginPath();
        ctx.arc(e.x, e.y, e.r + kr * (this.stealth ? 18 : 28), 0, U.TAU);
        ctx.stroke();
      }
      if (this.stealth) {
        ctx.globalAlpha = 1;
        return;
      }
      // 2) × 命中标记：300ms 后开始淡出
      const kx = U.clamp((age - 300) / 300, 0, 1);
      if (kx < 1) {
        const s = 9;
        ctx.globalAlpha = 1 - kx;
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)';
        ctx.lineWidth = 4;
        this.cross(ctx, e.x, e.y, s);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        this.cross(ctx, e.x, e.y, s);
      }
      // 3) 上浮文字
      if (e.text) this.drawText(ctx, e.x, e.y - e.r - 6 - age * 0.03, e.text, age / LIFE.hit, e.color);
    },

    cross(ctx, x, y, s) {
      ctx.beginPath();
      ctx.moveTo(x - s, y - s);
      ctx.lineTo(x + s, y + s);
      ctx.moveTo(x + s, y - s);
      ctx.lineTo(x - s, y + s);
      ctx.stroke();
    },

    drawMiss(ctx, e, k) {
      // 隐身视觉：半径 5、线宽 1、不透明度 0.5，不画中心点
      if (this.stealth) {
        ctx.globalAlpha = 0.5 * (1 - k);
        ctx.strokeStyle = '#e5484d';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(e.x, e.y, 5, 0, U.TAU);
        ctx.stroke();
        return;
      }
      ctx.globalAlpha = 1 - k;
      ctx.strokeStyle = '#f87171';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(e.x, e.y, 9, 0, U.TAU);
      ctx.stroke();
      ctx.fillStyle = '#f87171';
      ctx.beginPath();
      ctx.arc(e.x, e.y, 2.5, 0, U.TAU);
      ctx.fill();
    },

    drawEarly(ctx, e, k) {
      // 隐身视觉：只画一个淡红小环，不出文字
      if (this.stealth) {
        ctx.globalAlpha = 0.5 * (1 - k);
        ctx.strokeStyle = '#e5484d';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(e.x, e.y, 6 + k * 4, 0, U.TAU);
        ctx.stroke();
        return;
      }
      ctx.globalAlpha = 1 - k;
      ctx.strokeStyle = '#f87171';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(e.x, e.y, 14 + k * 10, 0, U.TAU);
      ctx.stroke();
      this.drawText(ctx, e.x, e.y - 24 - k * 10, '抢跑', k, '#f87171');
    },

    drawText(ctx, x, y, text, k, color) {
      ctx.globalAlpha = U.clamp(1 - k, 0, 1);
      U.font(ctx, 13, '600');
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)';
      ctx.strokeText(text, x, y);
      ctx.fillStyle = color;
      ctx.fillText(text, x, y);
    },
  };

  AD.FX = FX;
})(window.AimDesk = window.AimDesk || {});
