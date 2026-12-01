'use strict';
/**
 * AimDesk 主进程（A 包：桌面层与输入）
 *
 * 启动参数：
 *   electron .             正常模式：透明窗口挂到 WorkerW 壁纸层，后台轮询鼠标
 *   electron . --dev       开发模式：壁纸页当普通窗口打开，鼠标由 DOM 提供（给 B/C 包用）
 *   electron . --selftest  自检：挂载 → 截图 → 跑 8 秒会话 → 记录结果 → 退出
 */
const { app, BrowserWindow, screen, ipcMain, globalShortcut, Tray, Menu, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const win32 = require('./lib/win32');
const { Store } = require('./lib/store');

const argv = process.argv.slice(1);
const DEV = argv.includes('--dev');
const SELFTEST = argv.includes('--selftest');
const HOTKEY_TOGGLE = 'CommandOrControl+Alt+Q';
const HOTKEY_PANEL = 'CommandOrControl+Alt+I';
const HOTKEY_BOSS = 'CommandOrControl+Alt+X'; // 老板键：立即结束并隐藏
// 自检使用独立的 userData，不污染用户配置（单实例锁也随之独立）
if (SELFTEST && !process.env.AIMDESK_TEST_OPAQUE) {
  try {
    app.setPath('userData', path.join(require('os').tmpdir(), 'aimdesk-selftest'));
  } catch (e) {
    log('[selftest] setPath userData failed', e.message);
  }
}

// ---- Chromium 调优：窗口被压在最底层、无焦点时也要满帧渲染、不节流 ----
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// 跨进程挂到 WorkerW 后 Chromium 会误判窗口所在显示器（本机被判到 150% 副屏上），
// 强制 1 倍缩放：CSS 像素 == 物理像素，目标尺寸 / 坐标全部按物理像素算，简单且精确。
app.commandLine.appendSwitch('force-device-scale-factor', '1');

function log(...args) {
  console.log(new Date().toISOString().slice(11, 23), ...args);
}

// 主进程未捕获异常：默认会弹模态框把托盘驻留的程序卡死，这里改为只记日志
process.on('uncaughtException', (err) => {
  log('[uncaughtException]', err && err.stack ? err.stack : err);
  if (SELFTEST) {
    quitting = true;
    app.exit(2);
  }
});

let store = null;
let wall = null; // 壁纸窗口
let panel = null; // 控制面板窗口
let tray = null;
let quitting = false;

const state = { active: false, mode: 'flick', layer: 'overlay', startedAt: 0, iconsHiddenByUs: false };
let lastMouse = { x: -1, y: -1, down: false, sentAt: 0 };

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => openPanel());
}

// ---------------------------------------------------------------- helpers

/** 显示层：'overlay' = 悬浮在任何软件之上（摸鱼），'wallpaper' = 桌面壁纸层 */
function currentLayer() {
  const l = store ? store.getConfig().layer : 'overlay';
  return l === 'wallpaper' ? 'wallpaper' : 'overlay';
}
const isOverlay = () => state.layer === 'overlay';

/** 训练所在显示器：config.displayId（0 = 主屏） */
function currentDisplay() {
  const all = screen.getAllDisplays();
  const id = store ? store.getConfig().displayId : 0;
  return (id && all.find((d) => d.id === id)) || screen.getPrimaryDisplay();
}

function hwndOf(win) {
  return win.getNativeWindowHandle().readBigUInt64LE(0) & 0xffffffffn;
}

function broadcast(channel, payload) {
  for (const w of [wall, panel]) {
    if (w && !w.isDestroyed()) w.webContents.send(channel, payload);
  }
}

function cursorDip() {
  if (DEV) return { x: 0, y: 0 };
  return toCanvas(win32.readMouse());
}

function restoreIcons() {
  if (state.iconsHiddenByUs) {
    win32.setIconsHidden(false);
    state.iconsHiddenByUs = false;
  }
}

// ---------------------------------------------------------------- session

function startSession({ noHide = false } = {}) {
  if (state.active) return { ok: false, reason: 'already active' };
  if (!wall || wall.isDestroyed()) return { ok: false, reason: 'window not ready' };
  const config = store.getConfig();
  if (wall.layer !== currentLayer()) applyLayer(); // 面板刚切了显示层：按新模式重建窗口
  if (config.layer === 'overlay') applyOverlayTargetSize(config);
  state.active = true;
  state.mode = config.mode;
  state.layer = currentLayer();
  state.startedAt = Date.now();
  // 训练期间 ESC = 立即结束并隐藏（只在训练中接管，平时不碰 ESC）
  escRegistered = globalShortcut.register('Escape', bossHide);
  if (!escRegistered) log('[hotkey] Escape register failed (被其他程序占用？)');
  if (state.layer === 'wallpaper' && !DEV && config.hideIcons && !noHide) {
    state.iconsHiddenByUs = win32.setIconsHidden(true);
  }
  if (state.layer === 'overlay') enterOverlayCapture();

  lastMouse = { x: -1, y: -1, down: false, sentAt: 0 };
  broadcast('session', { type: 'start', mode: state.mode, config, cursor: cursorDip() });
  broadcast('state', { active: true, mode: state.mode, layer: state.layer });
  broadcast('config', config);
  log('[session] start', state.mode, state.layer, `iconsHidden=${state.iconsHiddenByUs}`);
  return { ok: true, mode: state.mode, layer: state.layer };
}

function stopSession() {
  if (!state.active) return { ok: false, reason: 'not active' };
  const layer = state.layer;
  state.active = false;
  if (escRegistered) {
    globalShortcut.unregister('Escape');
    escRegistered = false;
  }
  restoreIcons();
  if (layer === 'overlay') exitOverlayCapture(true);
  broadcast('session', { type: 'stop', mode: state.mode });
  broadcast('state', { active: false, mode: state.mode, layer });
  log('[session] stop');
  return { ok: true };
}

function toggleSession() {
  return state.active ? stopSession() : startSession();
}

let escRegistered = false;

/** 悬浮模式：按显示器物理尺寸把"目标直径 N 厘米"换算成像素，写回 config（半径 targetSize + 直径 targetDiameterPx） */
function applyOverlayTargetSize(config) {
  const d = currentDisplay();
  const ps = d.physicalSize && d.physicalSize.width > 20 ? d.physicalSize.width : 0;
  const pxPerCm = ps ? d.size.width / (ps / 10) : 38; // 读不到物理尺寸时兜底 ~38 px/cm（24 寸 1080p 约 37）
  const diameterPx = Math.round(Math.min(160, Math.max(20, config.targetDiameterCm * pxPerCm)));
  config.targetDiameterPx = diameterPx;
  config.targetSize = Math.round(diameterPx / 2);
  if (!applyOverlayTargetSize.logged) {
    log(`[overlay] display ${d.size.width}x${d.size.height}px / physical=${ps || '?'}cm → ${pxPerCm.toFixed(1)} px/cm; target ${config.targetDiameterCm}cm = ${diameterPx}px`);
    applyOverlayTargetSize.logged = true;
  }
  return config;
}

/** 老板键：立即结束本局、隐藏悬浮层和面板 */
function bossHide() {
  if (state.active) stopSession();
  if (wall && !wall.isDestroyed() && wall.layer === 'overlay') wall.hide();
  if (panel && !panel.isDestroyed()) panel.hide();
  log('[boss] hidden');
}

// ---------------------------------------------------------------- overlay layer（悬浮模式）

const WDA_EXCLUDEFROMCAPTURE = 0x11;
// 测试用：AIMDESK_TEST_CAPTURE=0 关闭防截屏，这样屏幕截图才能看到悬浮层（用于验证）
const CAPTURE_SHIELD = process.env.AIMDESK_TEST_CAPTURE !== '0';

/** 悬浮窗口平时点击穿透；一局开始后接管鼠标：窗口显示 + 吃掉点击（下面的软件收不到任何点击） */
function enterOverlayCapture() {
  if (DEV || !wall || wall.isDestroyed()) return;
  wall.setAlwaysOnTop(true, 'screen-saver');
  wall.setBounds(currentDisplay().bounds);
  wall.setIgnoreMouseEvents(false);
  wall.showInactive(); // 不抢焦点：下面的软件保持键盘焦点
  // 防截屏必须在 show 之后设置：Electron 显示窗口时会把之前设置的 display affinity 重置掉。
  // setContentProtection(true) 是 Electron 的正式 API（内部即 WDA_EXCLUDEFROMCAPTURE）。
  if (CAPTURE_SHIELD) wall.setContentProtection(true);
  log(`[overlay] capture shield=${CAPTURE_SHIELD} affinity=0x${win32.getWindowDisplayAffinity(hwndOf(wall)).toString(16)}`);
  // 实验：AIMDESK_TEST_LAYERED=1 让 Electron 窗口改走 WS_EX_LAYERED 路径（验证防截屏是否依赖合成方式）
  if (process.env.AIMDESK_TEST_LAYERED === '1') setTimeout(() => log('[overlay] makeLayered →', win32.makeLayered(hwndOf(wall))), 100);
}

function exitOverlayCapture(hide) {
  if (DEV || !wall || wall.isDestroyed()) return;
  wall.setIgnoreMouseEvents(true);
  if (hide) setTimeout(() => {
    // 等结果 toast 显示完再隐藏；若期间又开始新一局则不动
    if (!state.active && wall && !wall.isDestroyed() && wall.layer === 'overlay') wall.hide();
  }, 3200);
}

// ---------------------------------------------------------------- input polling

function pointInRect(p, r) {
  return p.x >= r.x && p.y >= r.y && p.x < r.x + r.width && p.y < r.y + r.height;
}

/** 把物理像素坐标映射到壁纸窗口画布坐标（按渲染层上报的视口比例） */
let viewport = { w: 0, h: 0, dpr: 1 };
function toCanvas(m) {
  const r = primaryPhysicalRect();
  const sx = viewport.w > 0 ? viewport.w / r.width : 1;
  const sy = viewport.h > 0 ? viewport.h / r.height : 1;
  return { x: Math.round((m.x - r.x) * sx), y: Math.round((m.y - r.y) * sy) };
}

function pollMouse() {
  if (!state.active || DEV || !wall || wall.isDestroyed()) return;
  const m = win32.readMouse();
  // 壁纸模式：只有光标下方是桌面才计入；悬浮模式：窗口盖住整个主屏，光标在主屏内就计入
  const onDesktop = state.layer === 'overlay' ? pointInRect(m, primaryPhysicalRect()) : win32.isPointOnDesktop(m.x, m.y);
  const down = onDesktop && m.down;
  const { x, y } = toCanvas(m);

  // 坐标变化时立即发送；光标静止时每 100ms 发一次心跳，让渲染层能区分"静止"和"不在桌面"
  const now = Date.now();
  if (onDesktop && ((x !== lastMouse.x || y !== lastMouse.y) || now - lastMouse.sentAt >= 100)) {
    wall.webContents.send('input', { type: 'move', x, y, t: now });
    lastMouse.sentAt = now;
  }
  if (down !== lastMouse.down) {
    log(`[input] ${down ? 'down' : 'up'} at ${x},${y} (onDesktop=${onDesktop}, rawDown=${m.down})`);
    wall.webContents.send('input', { type: down ? 'down' : 'up', x, y, t: Date.now() });
  }
  lastMouse = { x: onDesktop ? x : -1, y: onDesktop ? y : -1, down, sentAt: lastMouse.sentAt };
}

// ---------------------------------------------------------------- windows

function createWallpaperWindow() {
  const d = currentDisplay();
  const common = {
    title: 'AimDesk',
    x: d.bounds.x,
    y: d.bounds.y,
    width: d.bounds.width,
    height: d.bounds.height,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
      // 渲染进程的 argv 里没有主进程的 --dev，要显式传给 preload
      additionalArguments: DEV ? ['--aimdesk-dev'] : [],
    },
  };
  const OPAQUE_TEST = process.env.AIMDESK_TEST_OPAQUE === '1'; // 诊断：不透明窗口能否显示（scripts/live-capture.ps1 -Opaque）
  const layer = currentLayer();
  wall = DEV
    ? new BrowserWindow({ ...common, backgroundColor: '#1b2430' })
    : new BrowserWindow({
        ...common,
        // 注意 resizable 必须为 true：Electron 对不可调整大小的窗口会强制钳到工作区尺寸（扣掉任务栏）。
        // frameless + thickFrame:false 下用户并不能拖边框调整。
        resizable: true,
        transparent: !OPAQUE_TEST,
        backgroundColor: OPAQUE_TEST ? '#203040' : '#00000000',
        skipTaskbar: true,
        focusable: false, // 不抢焦点、不进 Alt+Tab
        hasShadow: false,
        thickFrame: false,
        roundedCorners: false,
        alwaysOnTop: layer === 'overlay', // 悬浮模式：盖在任何软件之上（等级在下方设为 screen-saver）
        ...(layer === 'overlay' ? { type: 'toolbar' } : {}), // 工具窗口：任务栏 / Alt+Tab 都不出现
      });
  wall.layer = layer;
  wall.displayId = d.id;
  const w = wall;
  log(`[wall] created layer=${layer}`);

  wall.webContents.setBackgroundThrottling(false);
  wall.loadFile(path.join(__dirname, 'renderer', 'wallpaper.html'));

  wall.webContents.on('did-finish-load', () => {
    if (wall !== w) return; // 已被另一种显示层的窗口取代
    wall.webContents.send('config', store.getConfig());
    wall.webContents.send('state', { active: state.active, mode: state.mode, layer: state.layer });
    setTimeout(() => {
      if (!wall || wall !== w || wall.isDestroyed()) return;
      if (DEV) {
        wall.show();
        log('[wall] shown (dev mode)');
      } else if (layer === 'overlay') {
        // 悬浮模式：平时隐藏且点击穿透，开始一局时才显示（enterOverlayCapture）
        wall.setAlwaysOnTop(true, 'screen-saver');
        wall.setIgnoreMouseEvents(true);
        wall.setBounds(currentDisplay().bounds);
        log('[wall] overlay ready (hidden until a session starts)');
      } else {
        attachWallpaper();
        const t0 = Date.now();
        wall.setIgnoreMouseEvents(true);
        const t1 = Date.now();
        wall.show();
        // Electron 的 show() 会按自己的 DPI 逻辑异步再改一次尺寸（跨进程挂载后它算不准，本机会被钳到 1032 高），
        // 所以 show 之后多次用 Win32 强制回全屏物理矩形；看门狗之后也会持续校正。
        forceWallRect('show');
        setTimeout(() => forceWallRect('show+150ms'), 150);
        setTimeout(() => forceWallRect('show+700ms'), 700);
        // 关键步骤：给挂载后的窗口设置分层属性，DWM 才会把它作为独立图层合成到桌面层（否则屏幕上完全看不到）
        setTimeout(() => log('[wall] makeLayered →', win32.makeLayered(hwndOf(wall))), 250);
        log(`[wall] shown setIgnoreMouseEvents=${t1 - t0}ms show=${Date.now() - t1}ms`);
      }
      if (SELFTEST) runSelftest();
    }, 200);
  });

  // Explorer 重启时，作为子窗口的我们会一起被销毁 → 自动重建并重新挂载
  wall.on('closed', () => {
    if (wall === w) wall = null;
    if (!quitting && !w.superseded) setTimeout(createWallpaperWindow, 800);
  });
}

/** 显示层 / 显示器切换：销毁旧窗口、按新设置重建 */
function applyLayer() {
  if (!wall || wall.isDestroyed()) return;
  if (wall.layer === currentLayer() && wall.displayId === currentDisplay().id) return;
  if (state.active) stopSession();
  const old = wall;
  old.superseded = true;
  wall = null;
  old.destroy();
  log(`[wall] window rebuild → layer=${currentLayer()} display=${currentDisplay().id}`);
  createWallpaperWindow();
}

function attachWallpaper() {
  if (!wall || wall.isDestroyed()) return;
  const r = primaryPhysicalRect();
  const res = win32.attachToWallpaper(hwndOf(wall), r);
  log('[wall] attach →', JSON.stringify(res));
}

/** 训练显示器的物理像素矩形（窗口的目标尺寸） */
function primaryPhysicalRect() {
  const r = screen.dipToScreenRect(null, currentDisplay().bounds);
  return { x: r.x, y: r.y, width: r.width, height: r.height };
}

/** 把壁纸窗口强制设为主显示器全屏物理矩形；尺寸一致时不做任何操作 */
function forceWallRect(reason) {
  if (DEV || !wall || wall.isDestroyed()) return false;
  const target = primaryPhysicalRect();
  const hwnd = hwndOf(wall);
  const now = win32.getWindowRect(hwnd);
  if (now.x === target.x && now.y === target.y && now.width === target.width && now.height === target.height) return false;
  win32.setWindowRect(hwnd, target);
  log(`[wall] rect corrected (${reason}): ${now.width}x${now.height}@${now.x},${now.y} → ${target.width}x${target.height}@${target.x},${target.y}`);
  return true;
}

function openPanel() {
  if (panel && !panel.isDestroyed()) {
    panel.show();
    panel.focus();
    return;
  }
  panel = new BrowserWindow({
    title: 'AimDesk 控制面板',
    width: 460,
    height: 720,
    minWidth: 380,
    minHeight: 520,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#0f141a',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  panel.loadFile(path.join(__dirname, 'renderer', 'panel.html'));
  panel.once('ready-to-show', () => panel.show());
  // 关闭 = 隐藏到托盘，程序继续驻留
  panel.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      panel.hide();
    }
  });
}

function createTray() {
  const iconPath = path.join(__dirname, 'assets', 'tray.png');
  const img = fs.existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
  tray = new Tray(img);
  tray.setToolTip('AimDesk');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '开始 / 结束训练  (Ctrl+Alt+Q)', click: () => toggleSession() },
      { label: '控制面板  (Ctrl+Alt+I)', click: () => openPanel() },
      { type: 'separator' },
      {
        label: '退出',
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ])
  );
  tray.on('click', () => openPanel());
}

// ---------------------------------------------------------------- watchdog（Explorer 重启 / 挂载失效）

let lastTrayHwnd = null;
function watchdog() {
  if (DEV || !wall || wall.isDestroyed()) return;
  if (wall.layer === 'overlay') {
    // 悬浮模式：别的软件可能把自己也置顶，定期把训练层重新压到最上面；训练中保持点击接管
    if (!wall.isAlwaysOnTop() || wall.getAlwaysOnTopLevel?.() !== 'screen-saver') {
      wall.setAlwaysOnTop(true, 'screen-saver');
      log('[watchdog] re-assert topmost');
    }
    if (state.active && !win32.isWindowVisible(hwndOf(wall))) wall.showInactive();
    return;
  }
  const st = win32.checkAttached(hwndOf(wall));
  if (st.isWindow && !st.attached) {
    log(`[watchdog] detached (expected parent=${st.parent}), re-attaching…`);
    attachWallpaper();
  }
  forceWallRect('watchdog');
  if (state.active && state.iconsHiddenByUs && st.hasIconListView && !st.iconsHidden) {
    win32.setIconsHidden(true); // Explorer 重绘后图标可能重新出现，补一次
  }
  // 任务栏重建（Explorer 重启）→ 托盘图标需要重建
  const trayHwnd = win32.getTrayHwnd();
  if (trayHwnd && lastTrayHwnd && trayHwnd !== lastTrayHwnd && tray) {
    tray.destroy();
    createTray();
    log('[watchdog] tray recreated');
  }
  lastTrayHwnd = trayHwnd || lastTrayHwnd;
}

// ---------------------------------------------------------------- selftest

function runSelftest() {
  // 打包后 __dirname 在只读的 asar 里，截图写到 userData
  const dir = path.join(app.getPath('userData'), 'shots');
  fs.mkdirSync(dir, { recursive: true });
  const snap = async (name) => {
    try {
      const img = await wall.webContents.capturePage();
      fs.writeFileSync(path.join(dir, name), img.toPNG());
      log('[selftest] snapshot', name);
    } catch (e) {
      log('[selftest] snapshot failed', e.message);
    }
  };
  setTimeout(async () => {
    await snap('1-attached-idle.png');
    startSession({ noHide: true });
    setTimeout(() => snap('2-session-active.png'), 3000);
  }, 2500);
}

// ---------------------------------------------------------------- IPC

function registerIpc() {
  ipcMain.handle('session:start', () => startSession());
  ipcMain.handle('session:stop', () => stopSession());
  ipcMain.handle('config:get', () => store.getConfig());
  ipcMain.handle('config:set', (_e, patch) => {
    const changingDisplay = patch && 'displayId' in patch && Number(patch.displayId) !== store.getConfig().displayId;
    const changingLayer = patch && patch.layer && patch.layer !== currentLayer();
    if (state.active && (changingDisplay || changingLayer)) {
      return { ...store.getConfig(), error: '训练中不能切换显示层 / 显示器' };
    }
    const before = currentLayer();
    const beforeDisplay = currentDisplay().id;
    const config = store.setConfig(patch || {});
    if (currentLayer() !== before || currentDisplay().id !== beforeDisplay) applyLayer();
    broadcast('config', config);
    return config;
  });
  ipcMain.handle('displays:get', () =>
    screen.getAllDisplays().map((d, i) => ({
      id: d.id,
      primary: d.id === screen.getPrimaryDisplay().id,
      width: d.size.width,
      height: d.size.height,
      label: `${i + 1} · ${d.id === screen.getPrimaryDisplay().id ? '主屏' : '副屏'} · ${d.size.width}×${d.size.height}`,
    }))
  );
  ipcMain.handle('result:submit', (_e, result) => {
    if (!result || typeof result !== 'object') return false;
    if (state.active) stopSession();
    store.addResult(result);
    broadcast('result', result);
    log('[result]', JSON.stringify(result));
    if (SELFTEST) {
      quitting = true;
      setTimeout(() => app.quit(), 1500);
    }
    return true;
  });
  ipcMain.handle('history:get', () => store.getHistory());
  ipcMain.handle('history:clear', () => {
    store.clearHistory();
    return true;
  });
  ipcMain.handle('panel:open', () => openPanel());
  ipcMain.handle('panel:hide', () => panel && !panel.isDestroyed() && panel.hide());
  ipcMain.handle('app:quit', () => {
    quitting = true;
    app.quit();
  });
  ipcMain.handle('renderer:log', (_e, ...args) => log('[renderer]', ...args));
  ipcMain.on('viewport:report', (e, v) => {
    if (!wall || wall.isDestroyed() || e.sender !== wall.webContents) return; // 只接受壁纸窗口的上报
    if (v && v.w > 0 && v.h > 0) viewport = { w: v.w, h: v.h, dpr: v.dpr || 1 };
  });
}

// ---------------------------------------------------------------- lifecycle

app.whenReady().then(() => {
  store = new Store(app.getPath('userData'));
  if (SELFTEST) {
    const cfg = store.getConfig();
    const patch = { duration: 8 };
    if (process.env.AIMDESK_SELFTEST_LAYER !== 'overlay') patch.layer = 'wallpaper'; // 自检默认验证壁纸层链路
    if (process.env.AIMDESK_SELFTEST_DISPLAY) patch.displayId = Number(process.env.AIMDESK_SELFTEST_DISPLAY);
    store.setConfig({ ...cfg, ...patch });
  }
  log(`[app] ready  dev=${DEV} selftest=${SELFTEST}  electron=${process.versions.electron}`);
  log('[app] displays', screen.getAllDisplays().map((d) => `${d.size.width}x${d.size.height}@${d.scaleFactor}`).join(', '));

  registerIpc();
  createWallpaperWindow();
  createTray();
  lastTrayHwnd = win32.getTrayHwnd();
  setInterval(watchdog, 2000);
  setInterval(pollMouse, 1);

  for (const [accel, fn] of [
    [HOTKEY_TOGGLE, toggleSession],
    [HOTKEY_PANEL, openPanel],
    [HOTKEY_BOSS, bossHide],
  ]) {
    const ok = globalShortcut.register(accel, fn);
    log('[hotkey]', accel, ok ? 'registered' : 'FAILED');
  }

  if (!SELFTEST) openPanel();
  if (SELFTEST) setTimeout(() => app.quit(), 40000); // 兜底：自检最多 40 秒
});

app.on('will-quit', () => {
  restoreIcons();
  globalShortcut.unregisterAll();
});
app.on('before-quit', () => {
  quitting = true;
});
app.on('window-all-closed', () => {
  /* 托盘驻留，不退出 */
});
