'use strict';
/**
 * 集成冒烟测试：node_modules\.bin\electron.cmd scripts/smoke.js --dev
 *
 * 以 --dev 模式加载真实的 main.js（壁纸页当普通窗口、鼠标走 DOM），但使用独立的 userData，
 * 因此不受正式实例的单实例锁影响、也不污染真实配置。流程：
 *   1. 启动，收集两个窗口的 console 错误
 *   2. 通过面板窗口点击"开始"按钮
 *   3. 向壁纸页派发合成 mousemove / mousedown / mouseup
 *   4. 等一局结束（倒计时 3s + 最短时长 5s），检查历史里出现了记录、面板状态回到"就绪"
 *   5. 截图保存到 .selftest/，退出。任何一步失败 exit code ≠ 0
 */
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, '.selftest');
fs.mkdirSync(OUT, { recursive: true });
app.setPath('userData', path.join(os.tmpdir(), 'aimdesk-smoke-' + process.pid));
// 最短时长，跑完一局
try {
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  fs.writeFileSync(path.join(app.getPath('userData'), 'data.json'), JSON.stringify({ config: { mode: 'flick', duration: 5, targetSize: 40, speed: 1, hideIcons: false, sound: false }, history: [] }));
} catch (_) {}

require(path.join(ROOT, 'main.js'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(`[smoke ${new Date().toISOString().slice(11, 23)}]`, ...a);
const failures = [];
const fail = (msg) => { failures.push(msg); log('FAIL:', msg); };
const pass = (msg) => log('ok:', msg);

const consoleErrors = [];
function watch(win, label) {
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2 && !/willReadFrequently/.test(message)) { consoleErrors.push(`${label}: ${message}`); log(`[console.${label}] ${message}`); }
  });
}

async function snap(win, name) {
  try { fs.writeFileSync(path.join(OUT, name), (await win.webContents.capturePage()).toPNG()); log('snapshot', name); } catch (e) { log('snapshot failed', name, e.message); }
}

async function findWin(file) {
  for (let i = 0; i < 40; i++) {
    const all = BrowserWindow.getAllWindows();
    const hit = all.find((x) => !x.isDestroyed() && x.webContents.getURL().includes(file));
    if (hit && hit.webContents.isLoading() === false) return hit;
    await sleep(250);
  }
  return null;
}

app.whenReady().then(async () => {
  await sleep(1500);
  const wall = await findWin('wallpaper.html');
  const panel = await findWin('panel.html');
  if (!wall) fail('wallpaper window not found');
  if (!panel) fail('panel window not found');
  if (failures.length) return finish();
  watch(wall, 'wall'); watch(panel, 'panel');
  await sleep(800);

  // 两个页面都能访问契约
  const [wa, pa] = await Promise.all([
    wall.webContents.executeJavaScript('typeof window.aimDesk'),
    panel.webContents.executeJavaScript('typeof window.aimDesk'),
  ]);
  (wa === 'object' ? pass : fail)(`wallpaper window.aimDesk = ${wa}`);
  (pa === 'object' ? pass : fail)(`panel window.aimDesk = ${pa}`);
  await snap(panel, 'smoke-1-panel-idle.png');

  // 通过面板的"开始"按钮启动（找文本含"开始"的 button）
  const clicked = await panel.webContents.executeJavaScript(`(() => {
    const b = [...document.querySelectorAll('button')].find(x => /开始/.test(x.textContent));
    if (!b) return false; b.click(); return true;
  })()`);
  (clicked ? pass : fail)('panel start button clicked');
  await sleep(600);
  const state1 = await panel.webContents.executeJavaScript('document.body.innerText');
  (/训练中/.test(state1) ? pass : fail)('panel shows 训练中 after start');
  await sleep(3400); // 过倒计时

  // 合成输入：走 Chromium 真实输入管道（dispatchEvent 的合成事件到不了 preload 的隔离世界监听器）
  for (let i = 0; i < 20; i++) wall.webContents.sendInputEvent({ type: 'mouseMove', x: 400 + i * 40, y: 300 + (i % 5) * 80 });
  for (const [x, y] of [[500, 400], [1200, 700], [960, 540], [300, 900]]) {
    wall.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    wall.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
  }
  log('synthetic input sent via sendInputEvent');
  await sleep(400);
  const cursorNow = await wall.webContents.executeJavaScript('JSON.stringify(window.AimDesk.Engine.cursor)');
  (/"seen":true/.test(cursorNow) ? pass : fail)(`engine cursor after input = ${cursorNow}`);
  const statsNow = await wall.webContents.executeJavaScript('JSON.stringify(window.AimDesk.Engine.mode && window.AimDesk.Engine.mode.stats ? window.AimDesk.Engine.mode.stats : {})');
  log('mode stats after input:', statsNow);
  await snap(wall, 'smoke-2-wall-active.png');

  // 等一局结束 + 结果浮层
  await sleep(6000);
  const history = await panel.webContents.executeJavaScript('window.aimDesk.getHistory()');
  (Array.isArray(history) && history.length >= 1 ? pass : fail)(`history has ${Array.isArray(history) ? history.length : 'non-array'} entries`);
  if (Array.isArray(history) && history[0]) log('latest result:', JSON.stringify(history[0]));
  await snap(wall, 'smoke-3-wall-result.png');
  await snap(panel, 'smoke-4-panel-after.png');
  const state2 = await panel.webContents.executeJavaScript('document.body.innerText');
  (/就绪/.test(state2) ? pass : fail)('panel back to 就绪');
  const panelText = state2.replace(/\s+/g, ' ');
  (/定位|Flick/i.test(panelText) && /反应|Reaction/i.test(panelText) && /跟枪|Tracking/i.test(panelText) ? pass : fail)('panel lists three modes');
  (/Ctrl\s*\+?\s*Alt\s*\+?\s*Q/i.test(panelText) ? pass : fail)('panel shows hotkey hint');

  // 第二局：切到 tracking 再跑，验证 stop 流程（开始后立刻结束）
  await panel.webContents.executeJavaScript(`window.aimDesk.setConfig({ mode: 'tracking' })`);
  await panel.webContents.executeJavaScript(`(() => { const b = [...document.querySelectorAll('button')].find(x => /开始/.test(x.textContent)); b && b.click(); })()`);
  await sleep(1200);
  const stopped = await wall.webContents.executeJavaScript('window.aimDesk.stop()');
  (stopped && stopped.ok ? pass : fail)(`stop() → ${JSON.stringify(stopped)}`);
  await sleep(500);
  const state3 = await panel.webContents.executeJavaScript('document.body.innerText');
  (/就绪/.test(state3) ? pass : fail)('panel back to 就绪 after stop');

  finish();
});

function finish() {
  log(`console errors: ${consoleErrors.length}`);
  if (consoleErrors.length) fail('renderer console errors (see above)');
  log(failures.length ? `RESULT: ${failures.length} failure(s)` : 'RESULT: all passed');
  setTimeout(() => app.exit(failures.length ? 1 : 0), 500);
}
