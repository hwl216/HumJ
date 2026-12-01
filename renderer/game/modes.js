'use strict';
/**
 * modes.js —— 三种训练模式的玩法实现。每个模式是一个同接口的对象：
 *
 *   id / name / color          标识、HUD 名称、主题色
 *   init(g, now)               一局计时开始（倒计时结束）时调用，重置全部统计
 *   update(g, now, dt)         每帧（running 态）：推进模式内部状态机；dt 为本帧毫秒（≤50）
 *   onDown(g, x, y, now)       鼠标按下（running 态）；命中 / 未命中判定都在这里
 *   draw(g, ctx, now)          画目标
 *   hudRows(g)                 HUD 指标行 [[标签, 值]]
 *   resultRows(g)              结果卡指标行（默认同 hudRows）
 *   banner(g)                  顶部提示文字（返回 '' 表示不显示）
 *   result()                   → result 中与模式相关的原始字段（未取整）
 *   score(res)                 → 综合分
 *   onResize(g)                窗口尺寸变化时修正目标 / 轨迹范围
 *
 * g 是 Engine（只读使用 g.W / g.H / g.cursor / g.cfg / g.stealth）。
 * 悬浮视觉（g.stealth）：目标一律为红色实心圆点，半径见 cfgRadius；计分与判定不变。
 *
 * 计分（同模式内可比）：
 *   flick     score = hits × accuracy × 10                 （accuracy 为 0–1）
 *   reaction  score = 10000 × hits / avgRt(ms)             （avgRt 为 0 时记 0 分）
 *   tracking  score = onTargetPct × 10                     （onTargetPct 为 0–100）
 */
(function (AD) {
  const U = AD.U;
  const FX = AD.FX;

  const EDGE = 80; // 目标距屏幕边缘的最小距离
  const HUD_TOP = 110; // 顶部让出 HUD
  const MIN_GAP = 150; // 与上一个目标的最小间距
  const NOT_ON_DESKTOP_MS = 200; // 跟枪：多久没有 move 事件视为"未在桌面"

  // ---------------------------------------------------------------- 共用：位置与绘制

  /** 悬浮模式目标：红色实心圆点（三模式同色，不再按模式区分） */
  const STEALTH_FILL = 'rgba(229, 72, 77, 0.9)'; // #e5484d
  const STEALTH_STROKE = 'rgba(255, 255, 255, 0.5)';
  /** 目标圆心可取的范围（已含半径与边距） */
  function area(W, H, r) {
    return {
      x0: Math.min(EDGE + r, W / 2),
      x1: Math.max(W - EDGE - r, W / 2),
      y0: Math.min(HUD_TOP + r, H / 2),
      y1: Math.max(H - EDGE - r, H / 2),
    };
  }

  /** 随机取一个位置：距上一个 ≥ MIN_GAP；前 20 次尝试尽量避开光标正下方 */
  function pickPos(W, H, r, prev, cursor) {
    const a = area(W, H, r);
    let fallback = null;
    for (let i = 0; i < 48; i++) {
      const x = U.rand(a.x0, a.x1);
      const y = U.rand(a.y0, a.y1);
      if (prev && U.dist(x, y, prev.x, prev.y) < MIN_GAP) continue;
      if (!fallback) fallback = { x, y };
      if (i < 20 && cursor && cursor.seen && U.dist(x, y, cursor.x, cursor.y) < r * 2 + 30) continue;
      return { x, y };
    }
    return fallback || { x: (a.x0 + a.x1) / 2, y: (a.y0 + a.y1) / 2 };
  }

  /**
   * 目标样式。壁纸视觉：实心圆 + 白描边 + 中心点 + 发光，90ms 弹入。
   * 隐身视觉（stealth）：红色实心圆点，填充不透明度 0.9，1px 白描边不透明度 0.5，
   * 不发光、无中心点、不做放大动画（仅 80ms 内从 0.94 极轻微放大）；hot 为跟枪"在靶"，描边略提亮。
   */
  function drawTarget(ctx, x, y, r, color, ageMs, hot, stealth) {
    if (stealth) {
      const rr = r * (ageMs < 80 ? 0.94 + (0.06 * ageMs) / 80 : 1);
      ctx.save();
      ctx.fillStyle = STEALTH_FILL;
      ctx.beginPath();
      ctx.arc(x, y, rr, 0, U.TAU);
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = hot ? 'rgba(255, 255, 255, 0.85)' : STEALTH_STROKE;
      ctx.stroke();
      ctx.restore();
      return;
    }
    const s = ageMs < 90 ? 0.6 + (0.4 * ageMs) / 90 : 1;
    const rr = r * s;
    ctx.save();
    if (hot) {
      ctx.shadowColor = 'rgba(74, 222, 128, 0.9)';
      ctx.shadowBlur = 24;
    } else {
      ctx.shadowColor = color;
      ctx.shadowBlur = 16;
    }
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, rr, 0, U.TAU);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.lineWidth = 2;
    ctx.strokeStyle = hot ? '#4ade80' : 'rgba(255, 255, 255, 0.95)';
    ctx.stroke();
    // 中心点
    ctx.fillStyle = 'rgba(8, 10, 14, 0.45)';
    ctx.beginPath();
    ctx.arc(x, y, Math.max(2, rr * 0.32), 0, U.TAU);
    ctx.fill();
    ctx.restore();
  }

  function cfgTargetSize(cfg, factor) {
    const v = Number(cfg && cfg.targetSize);
    return U.clamp(Math.round((Number.isFinite(v) ? v : 28) * factor), 6, 160);
  }

  /**
   * 目标半径。壁纸视觉沿用 targetSize × factor（reaction 稍大）。
   * 悬浮视觉：直径 = config.targetDiameterPx（主进程按厘米换算），缺失时回退 targetSize × 2；
   * 三模式同一系数，绘制与命中判定都用这个半径。
   */
  function cfgRadius(g, factor) {
    if (g.stealth) {
      const raw = Number(g.cfg && g.cfg.targetDiameterPx);
      const d = Number.isFinite(raw) && raw > 0 ? raw : cfgTargetSize(g.cfg, 2);
      return U.clamp(d / 2, 3, 200);
    }
    return cfgTargetSize(g.cfg, factor);
  }

  function pct(v) {
    return Math.round(v * 1000) / 1000;
  }

  // ---------------------------------------------------------------- 1) 定位 Flick
  const Flick = {
    id: 'flick',
    name: '定位 Flick',
    color: '#22d3ee',
    // 统计初值（init 会重置；倒计时阶段 HUD 读到的是这组零值）
    r: 28,
    ttks: [],
    hits: 0,
    shots: 0,
    target: null,
    prev: null,

    init(g, now) {
      this.r = cfgRadius(g, 1);
      this.ttks = [];
      this.hits = 0;
      this.shots = 0;
      this.target = null;
      this.prev = null;
      this.next(g, now);
    },

    next(g, now) {
      const p = pickPos(g.W, g.H, this.r, this.prev, g.cursor);
      this.prev = p;
      this.target = { x: p.x, y: p.y, at: now };
    },

    onDown(g, x, y, now) {
      this.shots++;
      const t = this.target;
      if (t && U.dist(x, y, t.x, t.y) <= this.r) {
        const ttk = now - t.at;
        this.ttks.push(ttk);
        this.hits++;
        FX.hit(t.x, t.y, this.r, `${Math.round(ttk)} ms`, this.color);
        AD.Audio.play('hit');
        this.next(g, now);
      } else {
        FX.miss(x, y);
        AD.Audio.play('miss');
      }
    },

    update() {},

    draw(g, ctx, now) {
      const t = this.target;
      if (t) drawTarget(ctx, t.x, t.y, this.r, this.color, now - t.at, false, g.stealth);
    },

    hudRows() {
      const acc = this.shots ? this.hits / this.shots : 0;
      return [
        ['命中 / 总', `${this.hits} / ${this.shots}`],
        ['命中率', U.fmtPct(acc * 100)],
        ['平均 TTK', U.fmtMs(U.mean(this.ttks))],
        ['中位 TTK', U.fmtMs(U.median(this.ttks))],
      ];
    },

    /** 悬浮模式结果 toast 的两行关键指标 */
    toastLines(r) {
      return [
        `命中 ${r.hits} / ${r.shots} · 命中率 ${U.fmtPct(r.accuracy * 100)}`,
        `平均 TTK ${U.fmtMs(r.avgTtk)} · 中位 ${U.fmtMs(r.medianTtk)}`,
      ];
    },

    result() {
      return {
        hits: this.hits,
        shots: this.shots,
        accuracy: this.shots ? this.hits / this.shots : 0,
        avgTtk: U.mean(this.ttks),
        medianTtk: U.median(this.ttks),
        avgRt: 0,
        bestRt: 0,
        early: 0,
        onTargetPct: 0,
      };
    },

    score(res) {
      return Math.round(res.hits * res.accuracy * 10);
    },

    onResize(g) {
      if (!this.target) return;
      const a = area(g.W, g.H, this.r);
      this.target.x = U.clamp(this.target.x, a.x0, a.x1);
      this.target.y = U.clamp(this.target.y, a.y0, a.y1);
    },
  };

  // ---------------------------------------------------------------- 2) 反应 Reaction
  const REVEAL_MS = 1500; // 目标出现后多久没点到算失误
  const PAUSE_MS = 400; // 命中后的停顿
  const WAIT_MIN = 800;
  const WAIT_MAX = 2500;

  const Reaction = {
    id: 'reaction',
    name: '反应 Reaction',
    color: '#fbbf24',
    r: 35,
    rts: [],
    hits: 0,
    shots: 0,
    early: 0,
    target: null,
    prev: null,
    phase: 'wait',
    phaseAt: 0,
    waitMs: 1000,

    init(g, now) {
      this.r = cfgRadius(g, 1.25); // 壁纸视觉目标稍大；悬浮视觉与其他模式同直径
      this.rts = [];
      this.hits = 0;
      this.shots = 0;
      this.early = 0;
      this.target = null;
      this.prev = null;
      this.phase = 'wait';
      this.phaseAt = now;
      this.waitMs = U.rand(WAIT_MIN, WAIT_MAX);
    },

    update(g, now) {
      if (this.phase === 'wait') {
        if (now - this.phaseAt >= this.waitMs) {
          const p = pickPos(g.W, g.H, this.r, this.prev, g.cursor);
          this.prev = p;
          this.target = { x: p.x, y: p.y, at: now };
          this.phase = 'show';
          this.phaseAt = now;
        }
      } else if (this.phase === 'show') {
        if (now - this.phaseAt >= REVEAL_MS) {
          // 超时未点：记一次失误
          this.shots++;
          FX.timeout(this.target.x, this.target.y - this.r - 8, '超时');
          AD.Audio.play('miss');
          this.target = null;
          this.phase = 'pause';
          this.phaseAt = now;
        }
      } else if (now - this.phaseAt >= PAUSE_MS) {
        this.phase = 'wait';
        this.phaseAt = now;
        this.waitMs = U.rand(WAIT_MIN, WAIT_MAX);
      }
    },

    onDown(g, x, y, now) {
      if (this.phase === 'wait') {
        // 抢跑：记一次，不刷新等待计时
        this.early++;
        this.shots++;
        FX.early(x, y);
        AD.Audio.play('miss');
        return;
      }
      if (this.phase === 'pause') return; // 命中后的停顿，不计
      const t = this.target;
      if (t && U.dist(x, y, t.x, t.y) <= this.r) {
        this.rts.push(now - t.at);
        this.hits++;
        this.shots++;
        FX.hit(t.x, t.y, this.r, `${Math.round(now - t.at)} ms`, this.color);
        AD.Audio.play('hit');
        this.target = null;
        this.phase = 'pause';
        this.phaseAt = now;
      } else {
        this.shots++;
        FX.miss(x, y);
        AD.Audio.play('miss');
      }
    },

    draw(g, ctx, now) {
      const t = this.target;
      if (t) drawTarget(ctx, t.x, t.y, this.r, this.color, now - t.at, false, g.stealth);
    },

    hudRows() {
      return [
        ['命中', String(this.hits)],
        ['抢跑', String(this.early)],
        ['平均反应', U.fmtMs(U.mean(this.rts))],
        ['最快反应', U.fmtMs(U.min(this.rts))],
      ];
    },

    toastLines(r) {
      return [
        `命中 ${r.hits} / ${r.shots} · 抢跑 ${r.early}`,
        `平均反应 ${U.fmtMs(r.avgRt)} · 最快 ${U.fmtMs(r.bestRt)}`,
      ];
    },

    resultRows() {
      const acc = this.shots ? this.hits / this.shots : 0;
      return [
        ['命中 / 总', `${this.hits} / ${this.shots}`],
        ['命中率', U.fmtPct(acc * 100)],
        ...this.hudRows(),
      ];
    },

    result() {
      return {
        hits: this.hits,
        shots: this.shots,
        accuracy: this.shots ? this.hits / this.shots : 0,
        avgTtk: 0,
        medianTtk: 0,
        avgRt: U.mean(this.rts),
        bestRt: U.min(this.rts),
        early: this.early,
        onTargetPct: 0,
      };
    },

    score(res) {
      return res.avgRt > 0 ? Math.round((10000 * res.hits) / res.avgRt) : 0;
    },

    onResize(g) {
      if (!this.target) return;
      const a = area(g.W, g.H, this.r);
      this.target.x = U.clamp(this.target.x, a.x0, a.x1);
      this.target.y = U.clamp(this.target.y, a.y0, a.y1);
    },
  };

  // ---------------------------------------------------------------- 3) 跟枪 Tracking
  // 轨迹 = 多组不同频率的正弦叠加（相位每局随机），x/y 各自归一化到边缘以内：
  //   x = cx + ax × (0.60·sin(0.45t+φ1) + 0.40·sin(1.10t+φ2))
  //   y = cy + ay × (0.50·sin(0.37t+φ3) + 0.30·sin(0.90t+φ4) + 0.20·sin(1.90t+φ5))
  // 其中 t = 经过秒数 × config.speed，所以速度随 speed 线性缩放。
  const TRAIL_MS = 40;
  const TRAIL_N = 12;

  const Tracking = {
    id: 'tracking',
    name: '跟枪 Tracking',
    color: '#a78bfa',
    r: 28,
    t0: 0,
    ph: [0, 0, 0, 0, 0],
    onMs: 0,
    activeMs: 0,
    entries: 0,
    inside: false,
    onTarget: false,
    paused: true,
    pos: { x: 0, y: 0 },
    trail: [],
    lastTrailAt: 0,
    cx: 0,
    cy: 0,
    ax: 0,
    ay: 0,

    init(g, now) {
      this.r = cfgRadius(g, 1);
      this.t0 = now;
      this.ph = [0, 0, 0, 0, 0].map(() => U.rand(0, U.TAU));
      this.onMs = 0; // 在靶时间
      this.activeMs = 0; // 有效时长（光标在桌面的时间）
      this.entries = 0; // 进入目标的次数
      this.inside = false;
      this.onTarget = false;
      this.paused = true;
      this.pos = { x: g.W / 2, y: g.H / 2 };
      this.trail = [];
      this.lastTrailAt = 0;
      this.layout(g);
      this.step(g, now, 0);
    },

    layout(g) {
      // y 方向可用范围是 [HUD_TOP + r, H - EDGE - r]，中心与半幅高据此推出
      this.cx = g.W / 2;
      this.cy = (HUD_TOP + g.H - EDGE) / 2;
      this.ax = Math.max(0, g.W / 2 - EDGE - this.r);
      this.ay = Math.max(0, (g.H - EDGE - HUD_TOP) / 2 - this.r);
    },

    posAt(t) {
      const p = this.ph;
      const x = this.cx + this.ax * (0.6 * Math.sin(0.45 * t + p[0]) + 0.4 * Math.sin(1.1 * t + p[1]));
      const y =
        this.cy + this.ay * (0.5 * Math.sin(0.37 * t + p[2]) + 0.3 * Math.sin(0.9 * t + p[3]) + 0.2 * Math.sin(1.9 * t + p[4]));
      return { x, y };
    },

    update(g, now, dt) {
      this.step(g, now, dt);
    },

    step(g, now, dt) {
      const speed = U.clamp(Number(g.cfg && g.cfg.speed) || 1, 0.2, 3);
      const t = ((now - this.t0) / 1000) * speed;
      this.pos = this.posAt(t);

      if (now - this.lastTrailAt >= TRAIL_MS) {
        this.lastTrailAt = now;
        this.trail.push({ x: this.pos.x, y: this.pos.y });
        if (this.trail.length > TRAIL_N) this.trail.shift();
      }

      // 光标 200ms 内有 move 事件才算"在桌面"；否则暂停累计（不计入分母）
      const c = g.cursor;
      const present = c.seen && now - c.at <= NOT_ON_DESKTOP_MS;
      this.paused = !present;
      if (!present) {
        this.inside = false;
        this.onTarget = false;
        return;
      }
      this.activeMs += dt;
      const inside = U.dist(c.x, c.y, this.pos.x, this.pos.y) <= this.r + 1;
      if (inside) this.onMs += dt;
      if (inside && !this.inside) this.entries++;
      this.inside = inside;
      this.onTarget = inside;
    },

    onDown() { /* 跟枪不判定点击 */ },

    draw(g, ctx, now) {
      const stealth = g.stealth;
      // 轨迹拖尾（悬浮模式下更淡，用目标的红色）
      const n = this.trail.length;
      for (let i = 0; i < n; i++) {
        const p = this.trail[i];
        const a = stealth ? ((i + 1) / n) * 0.1 : ((i + 1) / n) * 0.22;
        ctx.globalAlpha = a;
        ctx.fillStyle = stealth ? '#e5484d' : this.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, this.r * 0.3, 0, U.TAU);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      drawTarget(ctx, this.pos.x, this.pos.y, this.r, this.color, 1e9, this.onTarget, stealth);
    },

    hudRows() {
      const pctV = this.activeMs > 0 ? (this.onMs / this.activeMs) * 100 : 0;
      return [
        ['在靶率', U.fmtPct(pctV, 1)],
        ['有效时长', U.fmtSec(this.activeMs)],
        ['进入目标', String(this.entries)],
      ];
    },

    toastLines(r) {
      return [
        `在靶率 ${U.fmtPct(r.onTargetPct, 1)}`,
        `有效时长 ${U.fmtSec(this.activeMs)} · 进入目标 ${this.entries}`,
      ];
    },

    banner() {
      return this.paused ? '光标不在桌面 · 计时已暂停' : '';
    },

    result() {
      return {
        hits: 0,
        shots: 0,
        accuracy: 0,
        avgTtk: 0,
        medianTtk: 0,
        avgRt: 0,
        bestRt: 0,
        early: 0,
        onTargetPct: this.activeMs > 0 ? (this.onMs / this.activeMs) * 100 : 0,
      };
    },

    score(res) {
      return Math.round(res.onTargetPct * 10);
    },

    onResize(g) {
      this.layout(g);
    },
  };

  const MODES = { flick: Flick, reaction: Reaction, tracking: Tracking };
  AD.Modes = MODES;
})(window.AimDesk = window.AimDesk || {});
