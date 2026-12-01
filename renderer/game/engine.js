'use strict';
/**
 * engine.js —— 游戏状态机 + 渲染循环（Canvas 2D / requestAnimationFrame）。
 *
 * 状态流转：
 *   idle ──start()──▶ countdown(3s) ──▶ running(duration 秒) ──▶ result(6s) ──▶ idle
 *                         │                     │
 *                         └────── stop() ───────┘  (hotkey / 面板中止 → 直接回 idle，不提交)
 *
 *   countdown : 期间点击无效，只更新光标位置；中央大数字 3·2·1
 *   running   : 模式逻辑接管（见 modes.js），左上角 HUD，顶部进度条
 *   result    : 调 submitResult() 后显示居中成绩卡，6 秒后自动消失
 *               （主进程收到 result 会再广播一次 session stop，此态下忽略）
 *   idle      : 画布全透明，只在右下角画半透明提示条
 *
 * 隐身视觉（config.layer === 'overlay'，悬浮 / 摸鱼模式）：
 *   只换画法，不碰判定、计分与状态机。Engine.layer / Engine.stealth 供各绘制逻辑读取。
 *     - 不画暗底（scrim）、不画 HUD / 准心 / 待机提示条 / 模式提示条
 *     - 右上角 12px 剩余秒数；倒计时数字画在光标旁（14px）
 *     - 命中 / 未命中反馈线更细、更淡，不上浮文字（见 effects.js）
 *     - 结果态改为右下角小 toast，2.5 秒后消失
 *     - 一律静音（忽略 config.sound）
 *
 * 对外：
 *   Engine.init(canvas, api)          绑定画布、开始 rAF 循环（resize 自动上报视口）
 *   Engine.start(session) / Engine.stop() / Engine.input(e)
 *   Engine.state / Engine.mode / Engine.lastResult 供入口脚本做心跳日志
 */
(function (AD) {
  const U = AD.U;
  const FX = AD.FX;
  const Modes = AD.Modes;
  const Audio = AD.Audio;

  const COUNTDOWN_MS = 3000;
  const RESULT_MS = 6000;
  const TOAST_MS = 2500; // 隐身视觉：结果 toast 的停留时长
  const TOAST_W = 260;
  const TOAST_H = 80;
  const BG = 'rgba(8, 10, 14, 0.55)';
  const IDLE_HINT = 'AimDesk · Ctrl+Alt+Q 开始训练';

  const Engine = {
    api: null,
    canvas: null,
    ctx: null,
    W: 0,
    H: 0,
    dpr: 1,

    state: 'idle', // idle | countdown | running | result
    mode: null,
    cfg: null,
    layer: 'wallpaper', // 'wallpaper'（默认视觉）| 'overlay'（隐身视觉），由 session.config.layer 决定
    durationMs: 60000,
    countdownEnd: 0,
    endAt: 0,
    resultAt: 0,
    lastCount: 0,
    lastResult: null,
    cursor: { x: -1, y: -1, seen: false, at: 0 },
    frames: 0, // 心跳计数
    lastFrame: 0,

    /** 当前会话是否使用隐身视觉 */
    get stealth() {
      return this.layer === 'overlay';
    },

    /** 结果态停留时长：壁纸 6 秒，悬浮 toast 2.5 秒 */
    resultMs() {
      return this.stealth ? TOAST_MS : RESULT_MS;
    },

    // ------------------------------------------------------------ 生命周期
    init(canvas, api) {
      this.api = api;
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.resize();
      window.addEventListener('resize', () => this.resize());
      this.lastFrame = performance.now();
      requestAnimationFrame((t) => this.frame(t));
    },

    /** 画布 = innerWidth × innerHeight；DPR>1 时（dev 窗口）放大后备存储，坐标仍是 CSS px */
    resize() {
      this.W = Math.max(1, window.innerWidth);
      this.H = Math.max(1, window.innerHeight);
      this.dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.canvas.width = Math.round(this.W * this.dpr);
      this.canvas.height = Math.round(this.H * this.dpr);
      this.canvas.style.width = this.W + 'px';
      this.canvas.style.height = this.H + 'px';
      this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      if (this.state === 'running' && this.mode && this.mode.onResize) this.mode.onResize(this);
      try {
        this.api.reportViewport({ w: this.W, h: this.H, dpr: window.devicePixelRatio || 1 });
      } catch (_) {
        /* 上报失败不影响渲染 */
      }
    },

    // ------------------------------------------------------------ 会话控制
    start(s) {
      const cfg = (s && s.config) || {};
      this.cfg = cfg;
      this.layer = cfg.layer === 'overlay' ? 'overlay' : 'wallpaper';
      this.mode = Modes[s && s.mode] || Modes.flick;
      this.durationMs = Math.max(1, Number(cfg.duration) || 60) * 1000;
      const c = s && s.cursor;
      if (c && Number.isFinite(c.x) && Number.isFinite(c.y)) {
        this.cursor = { x: c.x, y: c.y, seen: true, at: performance.now() };
      }
      this.lastCount = 0;
      FX.clear();
      FX.stealth = this.stealth; // 命中 / 未命中反馈改用低调画法
      this.lastResult = null;
      Audio.enabled = !!cfg.sound && !this.stealth; // 悬浮模式一律静音
      this.state = 'countdown';
      this.countdownEnd = performance.now() + COUNTDOWN_MS;
    },

    /** 中止（倒计时 / 计时中）：立即回待机，不提交结果。result 态的 stop 是主进程回声，忽略 */
    stop() {
      if (this.state === 'countdown' || this.state === 'running') {
        this.state = 'idle';
        FX.clear();
      }
    },

    go(now) {
      this.state = 'running';
      this.endAt = now + this.durationMs;
      this.mode.init(this, now);
      Audio.play('go');
    },

    finish() {
      const now = performance.now();
      const r = this.mode.result();
      const result = {
        mode: this.mode.id,
        duration: Math.round(this.durationMs / 1000),
        hits: r.hits,
        shots: r.shots,
        accuracy: Math.round(r.accuracy * 1000) / 1000,
        avgTtk: Math.round(r.avgTtk),
        medianTtk: Math.round(r.medianTtk),
        avgRt: Math.round(r.avgRt),
        bestRt: Math.round(r.bestRt),
        early: r.early,
        onTargetPct: Math.round(r.onTargetPct * 10) / 10,
        score: this.mode.score(r),
        at: new Date().toISOString(),
        completed: true,
      };
      this.lastResult = result;
      this.state = 'result';
      this.resultAt = now;
      FX.clear();
      try {
        Promise.resolve(this.api.submitResult(result)).catch((e) => this.log('submitResult failed', e));
      } catch (e) {
        this.log('submitResult threw', e);
      }
    },

    log(...args) {
      try {
        this.api.log(...args);
      } catch (_) {
        /* ignore */
      }
    },

    // ------------------------------------------------------------ 输入
    input(e) {
      if (!e || !Number.isFinite(e.x) || !Number.isFinite(e.y)) return;
      const now = performance.now();
      this.cursor.x = e.x;
      this.cursor.y = e.y;
      this.cursor.seen = true;
      this.cursor.at = now;
      if (e.type === 'down' && this.state === 'running') this.mode.onDown(this, e.x, e.y, now);
    },

    // ------------------------------------------------------------ 主循环
    frame(now) {
      this.frames++;
      const dt = Math.min(Math.max(now - this.lastFrame, 0), 50); // 单帧最多累计 50ms，防止卡顿后跳变
      this.lastFrame = now;

      if (this.state === 'countdown') {
        const left = this.countdownEnd - now;
        const n = Math.max(1, Math.ceil(left / 1000));
        if (n !== this.lastCount) {
          this.lastCount = n;
          if (left > 0) Audio.play('tick');
        }
        if (left <= 0) this.go(now);
      } else if (this.state === 'running') {
        this.mode.update(this, now, dt);
        if (now >= this.endAt) this.finish();
      } else if (this.state === 'result') {
        if (now - this.resultAt >= this.resultMs()) this.state = 'idle';
      }

      this.draw(now);
      requestAnimationFrame((t) => this.frame(t));
    },

    // ------------------------------------------------------------ 绘制
    draw(now) {
      const ctx = this.ctx;
      const W = this.W;
      const H = this.H;
      ctx.clearRect(0, 0, W, H);
      ctx.globalAlpha = 1;

      if (this.state === 'idle') {
        // 悬浮模式不画待机提示条（待机时窗口由主进程隐藏）
        if (!this.stealth) this.drawIdle(ctx);
        return;
      }

      if (this.stealth) {
        this.drawStealth(ctx, now);
        ctx.globalAlpha = 1;
        return;
      }

      ctx.fillStyle = BG;
      ctx.fillRect(0, 0, W, H);

      if (this.state === 'running') {
        this.mode.draw(this, ctx, now);
        FX.draw(ctx, now);
        this.drawCrosshair(ctx);
      }
      if (this.state === 'countdown') this.drawCountdown(ctx, now);
      if (this.state !== 'result') {
        this.drawHud(ctx, now);
        this.drawBanner(ctx);
      }
      if (this.state === 'result') this.drawResult(ctx, now);
      ctx.globalAlpha = 1;
    },

    /** 待机：右下角半透明提示条 */
    drawIdle(ctx) {
      U.pill(ctx, IDLE_HINT, this.W - 16, this.H - 16, { anchor: 'br' });
    },

    drawCountdown(ctx, now) {
      const left = this.countdownEnd - now;
      const n = Math.max(1, Math.ceil(left / 1000));
      const frac = 1 - (left / 1000 - Math.floor(left / 1000)); // 当前这一秒内的进度（1 → 0）
      const cx = this.W / 2;
      const cy = this.H / 2;

      U.font(ctx, 16, '600');
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(255, 255, 255, 0.6)';
      ctx.fillText(`${this.mode.name} · ${Math.round(this.durationMs / 1000)} 秒`, cx, cy - 96);

      ctx.save();
      ctx.globalAlpha = 0.35 + 0.65 * frac;
      ctx.shadowColor = this.mode.color;
      ctx.shadowBlur = 30;
      U.font(ctx, 120, '700');
      ctx.fillStyle = '#ffffff';
      ctx.fillText(String(n), cx, cy);
      ctx.restore();

      U.font(ctx, 14, '400');
      ctx.fillStyle = 'rgba(255, 255, 255, 0.5)';
      ctx.fillText('准备… 倒计时期间点击无效', cx, cy + 92);
    },

    drawCrosshair(ctx) {
      const c = this.cursor;
      if (!c.seen || c.x < 0 || c.y < 0) return;
      const hot = this.state === 'running' && this.mode.onTarget === true;
      const gap = 5;
      const len = 7;
      ctx.save();
      ctx.lineCap = 'round';
      const lines = (width, color) => {
        ctx.lineWidth = width;
        ctx.strokeStyle = color;
        ctx.beginPath();
        ctx.moveTo(c.x - gap - len, c.y);
        ctx.lineTo(c.x - gap, c.y);
        ctx.moveTo(c.x + gap, c.y);
        ctx.lineTo(c.x + gap + len, c.y);
        ctx.moveTo(c.x, c.y - gap - len);
        ctx.lineTo(c.x, c.y - gap);
        ctx.moveTo(c.x, c.y + gap);
        ctx.lineTo(c.x, c.y + gap + len);
        ctx.stroke();
      };
      lines(3.5, 'rgba(0, 0, 0, 0.55)');
      lines(1.5, hot ? '#4ade80' : 'rgba(255, 255, 255, 0.95)');
      ctx.restore();
    },

    /** 左上角 HUD：模式名、剩余时间、模式指标；顶部细进度条 */
    drawHud(ctx, now) {
      const m = this.mode;
      const W = this.W;
      const running = this.state === 'running';
      const leftSec = running ? Math.max(0, (this.endAt - now) / 1000) : this.durationMs / 1000;
      const rows = m.hudRows(this);

      const x = 16;
      const y = 16;
      const w = 252;
      const rowH = 24;
      const h = 60 + rows.length * rowH;
      U.panel(ctx, x, y, w, h);

      // 标题：色点 + 模式名
      ctx.fillStyle = m.color;
      ctx.beginPath();
      ctx.arc(x + 22, y + 30, 5, 0, U.TAU);
      ctx.fill();
      U.font(ctx, 15, '600');
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.fillText(m.name, x + 36, y + 30);

      // 剩余时间
      ctx.textAlign = 'right';
      U.font(ctx, 12, '400');
      ctx.fillStyle = 'rgba(255, 255, 255, 0.5)';
      ctx.fillText('剩余', x + w - 16, y + 20);
      U.font(ctx, 26, '700');
      ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
      ctx.fillText(leftSec.toFixed(1) + ' s', x + w - 16, y + 40);

      rows.forEach(([k, v], i) => U.keyValue(ctx, k, v, x + 16, y + 60 + rowH * i + rowH / 2, w - 32));

      // 顶部进度条
      if (running) {
        const p = this.durationMs > 0 ? Math.max(0, (this.endAt - now) / this.durationMs) : 0;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
        ctx.fillRect(0, 0, W, 3);
        ctx.fillStyle = m.color;
        ctx.fillRect(0, 0, W * p, 3);
      }
    },

    /** 模式提示条（顶部居中），如跟枪暂停 */
    drawBanner(ctx) {
      const text = this.mode.banner ? this.mode.banner(this) : '';
      if (!text) return;
      U.pill(ctx, text, this.W / 2, 14, { anchor: 'tc', bg: 'rgba(120, 30, 30, 0.7)', color: 'rgba(255, 230, 230, 0.95)' });
    },

    // ------------------------------------------------------------ 隐身视觉（layer === 'overlay'）
    /** 悬浮模式整帧：不画暗底、不画 HUD / 准心 / 提示条；只有目标、轻量反馈、右上角秒数 */
    drawStealth(ctx, now) {
      if (this.state === 'running') {
        this.mode.draw(this, ctx, now);
        FX.draw(ctx, now);
      }
      if (this.state === 'countdown') this.drawStealthCountdown(ctx, now);
      if (this.state !== 'result') {
        this.drawStealthClock(ctx, now);
        this.drawStealthBanner(ctx);
      }
      if (this.state === 'result') this.drawStealthToast(ctx, now);
    },

    /** 倒计时：光标旁很小的 3 / 2 / 1（14px，不透明度 0.6） */
    drawStealthCountdown(ctx, now) {
      const n = Math.max(1, Math.ceil((this.countdownEnd - now) / 1000));
      const c = this.cursor;
      const seen = c.seen && c.x >= 0 && c.y >= 0;
      const x = seen ? U.clamp(c.x + 16, 4, this.W - 24) : this.W / 2;
      const y = seen ? U.clamp(c.y + 16, 4, this.H - 24) : this.H / 2;
      ctx.save();
      ctx.globalAlpha = 0.6;
      U.font(ctx, 14, '600');
      ctx.textAlign = seen ? 'left' : 'center';
      ctx.textBaseline = 'top';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.35)';
      ctx.strokeText(String(n), x, y);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(String(n), x, y);
      ctx.restore();
    },

    /** 右上角：很小的剩余秒数（12px，不透明度 0.5），如 "42s" */
    drawStealthClock(ctx, now) {
      const running = this.state === 'running';
      const leftSec = running ? Math.max(0, (this.endAt - now) / 1000) : this.durationMs / 1000;
      const text = `${Math.ceil(leftSec)}s`;
      ctx.save();
      ctx.globalAlpha = 0.5;
      U.font(ctx, 12, '500');
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)';
      ctx.strokeText(text, this.W - 12, 10);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(text, this.W - 12, 10);
      ctx.restore();
    },

    /** 跟枪"计时已暂停"：不用红色提示条，只在顶部居中写一行很小的字 */
    drawStealthBanner(ctx) {
      const text = this.mode && this.mode.banner ? this.mode.banner(this) : '';
      if (!text) return;
      ctx.save();
      ctx.globalAlpha = 0.5;
      U.font(ctx, 12, '500');
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)';
      ctx.strokeText(text, this.W / 2, 10);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(text, this.W / 2, 10);
      ctx.restore();
    },

    /** 结果：右下角小 toast（260×80，深色圆角块，不透明度 0.85），得分 + 两行关键指标，2.5 秒后消失 */
    drawStealthToast(ctx, now) {
      const age = now - this.resultAt;
      const life = this.resultMs();
      let alpha = 0.85;
      if (age < 120) alpha *= age / 120;
      else if (life - age < 250) alpha *= Math.max(0, (life - age) / 250);
      const r = this.lastResult;
      const m = this.mode;
      if (!r || !m) return;

      const w = Math.min(TOAST_W, this.W - 24);
      const h = TOAST_H;
      const x = this.W - w - 16;
      const y = this.H - h - 16;
      const lines = m.toastLines ? m.toastLines.call(m, r) : [];

      ctx.save();
      ctx.globalAlpha = alpha;
      U.panel(ctx, x, y, w, h, { radius: 10, bg: '#14171c', border: 'rgba(255, 255, 255, 0.08)' });

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      // 第 1 行：模式 · 得分
      U.font(ctx, 13, '700');
      ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
      ctx.fillText(`${m.name} · 得分 ${r.score}`, x + 14, y + 18);
      // 第 2–3 行：关键指标
      U.font(ctx, 12, '400');
      ctx.fillStyle = 'rgba(255, 255, 255, 0.7)';
      lines.slice(0, 2).forEach((t, i) => ctx.fillText(t, x + 14, y + 40 + i * 18));
      ctx.restore();
    },

    /** 居中结果卡：6 秒后自动消失（前 200ms 淡入、末 500ms 淡出） */
    drawResult(ctx, now) {
      const age = now - this.resultAt;
      let alpha = 1;
      if (age < 200) alpha = age / 200;
      else if (RESULT_MS - age < 500) alpha = Math.max(0, (RESULT_MS - age) / 500);
      const r = this.lastResult;
      if (!r) return;
      const m = this.mode;
      const rows = (m.resultRows || m.hudRows).call(m, this); // 模式未定义 resultRows 时沿用 HUD 指标

      const w = Math.min(480, this.W - 32);
      const rowH = 28;
      const h = Math.min(196 + rows.length * rowH, this.H - 32);
      const x = (this.W - w) / 2;
      const y = (this.H - h) / 2;

      ctx.save();
      ctx.globalAlpha = alpha;
      U.panel(ctx, x, y, w, h, { radius: 14, bg: 'rgba(12, 16, 24, 0.92)', border: 'rgba(255, 255, 255, 0.12)' });

      // 标题 + 模式
      U.font(ctx, 13, '600');
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.fillText('AimDesk · 本局成绩', x + 24, y + 30);
      U.font(ctx, 18, '600');
      ctx.fillStyle = m.color;
      ctx.fillText(m.name, x + 24, y + 56);

      // 综合分
      ctx.textAlign = 'right';
      U.font(ctx, 40, '700');
      ctx.fillStyle = '#ffffff';
      ctx.fillText(String(r.score), x + w - 24, y + 48);
      U.font(ctx, 12, '400');
      ctx.fillStyle = 'rgba(255, 255, 255, 0.5)';
      ctx.fillText('综合分', x + w - 24, y + 76);

      // 分隔线
      ctx.fillStyle = 'rgba(255, 255, 255, 0.1)';
      ctx.fillRect(x + 24, y + 96, w - 48, 1);

      // 指标
      rows.forEach(([k, v], i) => U.keyValue(ctx, k, v, x + 24, y + 96 + rowH * i + rowH / 2 + 8, w - 48, { size: 15 }));

      // 页脚
      U.font(ctx, 12, '400');
      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
      ctx.fillText(`${r.duration} 秒 · ${U.fmtClock(new Date(r.at))}`, x + 24, y + h - 20);
      ctx.textAlign = 'right';
      ctx.fillText(`${Math.max(0, Math.ceil((RESULT_MS - age) / 1000))} 秒后关闭`, x + w - 24, y + h - 20);
      ctx.restore();
    },
  };

  AD.Engine = Engine;
})(window.AimDesk = window.AimDesk || {});
