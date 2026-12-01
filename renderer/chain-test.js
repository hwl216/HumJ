'use strict';
/**
 * chain-test.js —— 壁纸页入口（B 包）。文件名沿用 A 包的链路测试页，内容已是真正的游戏核心。
 *
 * 职责：
 *   1. 启动 Engine（renderer/game/engine.js），由它负责全部绘制与状态机
 *   2. 把 window.aimDesk 的 IPC 事件接到 Engine：
 *        onSession  start → Engine.start()  /  stop → Engine.stop()
 *        onInput    move / down / up → Engine.input()
 *        onState    {active:false} 作为中止的兜底（防止漏掉 session stop）
 *        onConfig   仅记录（开局的 config 以 onSession 带的为准）
 *   3. 每 2 秒输出心跳日志：fps / 可见性 / 画布尺寸 / 状态 / 提示条像素 alpha
 *
 * 坐标：主进程已把物理鼠标坐标映射成画布 CSS 像素；壁纸层下 devicePixelRatio === 1，原点 = 主屏左上角。
 * --dev 模式（api.dev）：鼠标走 DOM 事件；空格键可开始 / 中止一局，方便不用面板调试。
 */
(function () {
  const api = window.aimDesk;
  const AD = window.AimDesk;
  const Engine = AD.Engine;
  const canvas = document.getElementById('c');

  if (!api) {
    console.error('[AimDesk] window.aimDesk 不存在：preload 未注入');
    return;
  }

  Engine.init(canvas, api);

  // ---------------------------------------------------------------- IPC 接线
  api.onSession((s) => {
    if (!s) return;
    if (s.type === 'start') Engine.start(s);
    else if (s.type === 'stop') Engine.stop();
  });

  api.onInput((e) => Engine.input(e));

  api.onState((s) => {
    // 兜底：主进程认为会话已结束，而页面还在倒计时 / 计时 → 中止
    if (s && s.active === false && (Engine.state === 'countdown' || Engine.state === 'running')) Engine.stop();
  });

  api.onConfig(() => {
    /* 开局时 onSession 会带上 config，这里无需处理 */
  });

  // ---------------------------------------------------------------- dev 便利
  if (api.dev) {
    window.addEventListener('keydown', (e) => {
      if (e.code !== 'Space' || e.repeat) return;
      e.preventDefault();
      if (Engine.state === 'idle' || Engine.state === 'result') api.start();
      else api.stop();
    });
  }

  // ---------------------------------------------------------------- 心跳
  // 挂在壁纸层时 rAF 是否持续、画布尺寸是否正确、提示条是否真的画出来了——都从这里看。
  const ctx = canvas.getContext('2d');
  setInterval(() => {
    const fps = Engine.frames / 2;
    Engine.frames = 0;
    let pillAlpha = 'n/a';
    if (Engine.state === 'idle' && Engine.W > 200) {
      try {
        const dpr = Engine.dpr;
        pillAlpha = ctx.getImageData(Math.round((Engine.W - 60) * dpr), Math.round((Engine.H - 32) * dpr), 1, 1).data[3];
      } catch (_) {
        pillAlpha = 'err';
      }
    }
    const c = Engine.cursor;
    api.log(
      `heartbeat fps=${fps.toFixed(0)} visibility=${document.visibilityState} ` +
        `canvas=${Engine.W}x${Engine.H} dpr=${window.devicePixelRatio} inner=${window.innerWidth}x${window.innerHeight} ` +
        `pillAlpha=${pillAlpha} state=${Engine.state} mode=${Engine.mode ? Engine.mode.id : '-'} ` +
        `cursor=${c.seen ? `${Math.round(c.x)},${Math.round(c.y)}` : '未收到'}`,
    );
  }, 2000);
})();
