'use strict';
/**
 * Win32 绑定（基于 koffi，无需编译）。
 * 职责：把窗口挂到桌面 WorkerW 层、隐藏/恢复桌面图标、读取全局鼠标、看门狗检查。
 * 所有坐标均为物理像素；HWND 以 BigInt 表示。
 */
const koffi = require('koffi');
const user32 = koffi.load('user32.dll');
const winmm = koffi.load('winmm.dll');

const POINT = koffi.struct('POINT', { x: 'int32', y: 'int32' });
const RECT = koffi.struct('RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' });
const GetWindowRect = user32.func('int32 __stdcall GetWindowRect(intptr_t hwnd, _Out_ RECT *rc)');
const GetSystemMetrics = user32.func('int32 __stdcall GetSystemMetrics(int32 index)');
const GetWindowLongW = user32.func('int32 __stdcall GetWindowLongW(intptr_t hwnd, int32 index)');
const SetWindowLongW = user32.func('int32 __stdcall SetWindowLongW(intptr_t hwnd, int32 index, int32 newLong)');
const SetLayeredWindowAttributes = user32.func('int32 __stdcall SetLayeredWindowAttributes(intptr_t hwnd, uint32 color, uint8 alpha, uint32 flags)');
const SetWindowDisplayAffinity = user32.func('int32 __stdcall SetWindowDisplayAffinity(intptr_t hwnd, uint32 affinity)');
const GetWindowDisplayAffinity = user32.func('int32 __stdcall GetWindowDisplayAffinity(intptr_t hwnd, void *affinity)');
const GetParent = user32.func('intptr_t __stdcall GetParent(intptr_t hwnd)');

const FindWindowW = user32.func('intptr_t __stdcall FindWindowW(str16 cls, str16 title)');
const FindWindowExW = user32.func('intptr_t __stdcall FindWindowExW(intptr_t parent, intptr_t childAfter, str16 cls, str16 title)');
const SendMessageTimeoutW = user32.func('intptr_t __stdcall SendMessageTimeoutW(intptr_t hwnd, uint32 msg, uintptr_t wParam, intptr_t lParam, uint32 flags, uint32 timeout, void *result)');
const SetParent = user32.func('intptr_t __stdcall SetParent(intptr_t child, intptr_t parent)');
const SetWindowPos = user32.func('int32 __stdcall SetWindowPos(intptr_t hwnd, intptr_t after, int32 x, int32 y, int32 cx, int32 cy, uint32 flags)');
const ShowWindow = user32.func('int32 __stdcall ShowWindow(intptr_t hwnd, int32 cmd)');
const IsWindowVisible = user32.func('int32 __stdcall IsWindowVisible(intptr_t hwnd)');
const IsWindow = user32.func('int32 __stdcall IsWindow(intptr_t hwnd)');
const GetAncestor = user32.func('intptr_t __stdcall GetAncestor(intptr_t hwnd, uint32 flags)');
const WindowFromPoint = user32.func('intptr_t __stdcall WindowFromPoint(POINT pt)');
const GetCursorPos = user32.func('int32 __stdcall GetCursorPos(_Out_ POINT *pt)');
const GetAsyncKeyState = user32.func('int16 __stdcall GetAsyncKeyState(int32 vKey)');
const timeBeginPeriod = winmm.func('int32 __stdcall timeBeginPeriod(uint32 ms)');

// 提高系统定时器精度，让 1ms 轮询真正接近 1ms
timeBeginPeriod(1);

const WM_SPAWN_WORKERW = 0x052C;
const SMTO_NOTIMEOUTIFNOTHUNG = 0x0002;
const SW_HIDE = 0, SW_SHOW = 5;
const SWP_NOZORDER = 0x0004, SWP_NOACTIVATE = 0x0010, SWP_FRAMECHANGED = 0x0020;
const GA_ROOT = 2;
const VK_LBUTTON = 0x01;

/** 当前桌面结构缓存（attach / watchdog 时刷新） */
let desktop = null;

function probeDesktop() {
  const progman = BigInt(FindWindowW('Progman', null));
  if (!progman) return null;

  // 让 Progman 生成独立的 WorkerW（已存在则无副作用）
  const out = Buffer.alloc(8);
  SendMessageTimeoutW(progman, WM_SPAWN_WORKERW, 0, 0, SMTO_NOTIMEOUTIFNOTHUNG, 1000, out);

  // 按_Z 序_自顶向下枚举顶层 WorkerW
  const workers = [];
  let prev = 0n;
  for (;;) {
    const w = BigInt(FindWindowExW(0n, prev, 'WorkerW', null));
    if (!w) break;
    workers.push(w);
    prev = w;
  }

  let iconWorker = 0n, wallpaperWorker = 0n, iconListView = 0n;
  for (let i = 0; i < workers.length; i++) {
    const def = FindWindowExW(workers[i], 0n, 'SHELLDLL_DefView', null);
    if (BigInt(def)) {
      iconWorker = workers[i];
      wallpaperWorker = workers[i + 1] || workers.find((w) => w !== workers[i]) || 0n;
      iconListView = BigInt(FindWindowExW(def, 0n, 'SysListView32', null));
      break;
    }
  }
  // 兜底 / Win11 常见布局：DefView 与壁纸宿主 WorkerW 都是 Progman 的直接子窗口
  let progmanWorker = 0n;
  if (!iconListView) {
    const def = FindWindowExW(progman, 0n, 'SHELLDLL_DefView', null);
    if (BigInt(def)) iconListView = BigInt(FindWindowExW(def, 0n, 'SysListView32', null));
    progmanWorker = BigInt(FindWindowExW(progman, 0n, 'WorkerW', null));
  }

  desktop = { progman, workers, iconWorker, wallpaperWorker: wallpaperWorker || progmanWorker, iconListView, tray: BigInt(FindWindowW('Shell_TrayWnd', null)) };
  return desktop;
}

/**
 * 把窗口挂到壁纸层（图标之下、壁纸之上）。
 * @param {bigint} hwnd
 * @param {{x:number,y:number,width:number,height:number}} rect 物理像素
 */
function attachToWallpaper(hwnd, rect) {
  const d = probeDesktop();
  if (!d) return { ok: false, reason: 'no Progman' };
  const target = d.wallpaperWorker || d.progman;
  SetParent(hwnd, target);
  // 关键：Chromium 的无边框窗口是 WS_POPUP，SetParent 不会改样式。没有 WS_CHILD 时 Windows 只把它列进
  // 子窗口列表，DWM 却不会把它的 DirectComposition 画面合成进桌面层（屏幕上完全看不到）。
  // Wallpaper Engine 自己的窗口就是 WS_CHILD，这里对齐。
  const WS_POPUP = 0x80000000, WS_CHILD = 0x40000000, GWL_STYLE = -16;
  const style = GetWindowLongW(hwnd, GWL_STYLE) >>> 0;
  SetWindowLongW(hwnd, GWL_STYLE, ((style & ~WS_POPUP) | WS_CHILD) | 0);
  // 新子窗口默认就在兄弟列表顶端（已外部验证，且高于 Wallpaper Engine 的窗口），所以不动 Z 序。
  setWindowRect(hwnd, rect);
  return {
    ok: true,
    target: target === d.progman ? 'Progman' : 'WorkerW',
    parent: String(target),
    verified: isChildOf(target, hwnd),
    realChild: !!GetParent(hwnd),
    style: '0x' + (GetWindowLongW(hwnd, GWL_STYLE) >>> 0).toString(16),
  };
}

/** 枚举 parent 的直接子窗口判断 hwnd 是否在其中（GetParent/IsChild 对跨进程挂载的弹窗不可靠，必须用枚举） */
function isChildOf(parent, hwnd) {
  if (!parent) return false;
  let c = 0n;
  for (let i = 0; i < 512; i++) {
    c = BigInt(FindWindowExW(parent, c, null, null));
    if (!c) return false;
    if (c === hwnd) return true;
  }
  return false;
}

/** 读取窗口的真实物理矩形 */
function getWindowRect(hwnd) {
  const rc = {};
  GetWindowRect(hwnd, rc);
  return { x: rc.left, y: rc.top, width: rc.right - rc.left, height: rc.bottom - rc.top };
}

/** 给窗口加 WS_EX_LAYERED（独立合成表面）。跨进程挂到桌面层的普通窗口 DWM 不合成，分层的才会。 */
function makeLayered(hwnd, alpha = 255) {
  const WS_EX_LAYERED = 0x00080000, GWL_EXSTYLE = -20, LWA_ALPHA = 0x2;
  const ex = GetWindowLongW(hwnd, GWL_EXSTYLE) >>> 0;
  if (!(ex & WS_EX_LAYERED)) SetWindowLongW(hwnd, GWL_EXSTYLE, (ex | WS_EX_LAYERED) | 0);
  SetLayeredWindowAttributes(hwnd, 0, alpha, LWA_ALPHA);
  return '0x' + (GetWindowLongW(hwnd, GWL_EXSTYLE) >>> 0).toString(16);
}

/** 读取窗口当前的 display affinity（0 = 未设置） */
function getWindowDisplayAffinity(hwnd) {
  const b = Buffer.alloc(4);
  GetWindowDisplayAffinity(hwnd, b);
  return b.readUInt32LE(0);
}

/** 防截屏：窗口在物理屏幕可见，但截图 / 屏幕共享 / 录屏里不存在（Win10 2004+）。返回当前生效的 affinity（0 = 未生效） */
function setWindowDisplayAffinity(hwnd, affinity) {
  SetWindowDisplayAffinity(hwnd, affinity);
  return getWindowDisplayAffinity(hwnd);
}

function isWindowVisible(hwnd) {
  return !!IsWindowVisible(hwnd);
}

/** 把窗口设为指定的屏幕物理矩形。
 *  注意：窗口挂到 WorkerW 后，SetWindowPos 用的是父窗口客户区坐标，而 WorkerW 客户区原点 = 虚拟屏幕左上角
 *  （副屏在主屏左上方时就是副屏左上角），所以这里把屏幕坐标换算成父客户区坐标。 */
function setWindowRect(hwnd, rect) {
  const o = virtualScreenOrigin();
  SetWindowPos(hwnd, 0n, rect.x - o.x, rect.y - o.y, rect.width, rect.height, SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
}

/** 虚拟屏幕（所有显示器）左上角的屏幕坐标 */
function virtualScreenOrigin() {
  return { x: GetSystemMetrics(76 /*SM_XVIRTUALSCREEN*/), y: GetSystemMetrics(77 /*SM_YVIRTUALSCREEN*/) };
}

/** 看门狗检查：窗口是否仍在、是否仍挂在壁纸层、托盘/图标是否变化 */
function checkAttached(hwnd) {
  const d = probeDesktop();
  if (!d) return { isWindow: false, attached: false };
  const isWindow = !!IsWindow(hwnd);
  const expected = d.wallpaperWorker || d.progman;
  const attached = isWindow && (isChildOf(expected, hwnd) || isChildOf(d.progman, hwnd));
  return {
    isWindow: !!isWindow,
    attached,
    parent: String(expected),
    iconsHidden: !!d.iconListView && !IsWindowVisible(d.iconListView),
    hasIconListView: !!d.iconListView,
  };
}

/** 隐藏/显示桌面图标（非持久化，Explorer 重启后恢复原样） */
function setIconsHidden(hidden) {
  const d = probeDesktop();
  if (!d || !d.iconListView) return false;
  ShowWindow(d.iconListView, hidden ? SW_HIDE : SW_SHOW);
  return true;
}

function isPointOnDesktop(x, y) {
  if (!desktop) probeDesktop();
  if (!desktop) return false;
  const h = BigInt(WindowFromPoint({ x, y }));
  if (!h) return false;
  const root = BigInt(GetAncestor(h, GA_ROOT));
  // 只有 Progman 本身或"承载图标的那个 WorkerW"才算桌面；系统里还有大量别的 WorkerW（各程序创建的），不能误判
  return Boolean(root === desktop.progman || (desktop.iconWorker && root === desktop.iconWorker));
}

/** 读取光标位置（物理像素）与左键状态 */
function readMouse() {
  const pt = {};
  GetCursorPos(pt);
  return { x: pt.x, y: pt.y, down: (GetAsyncKeyState(VK_LBUTTON) & 0x8000) !== 0 };
}

function getTrayHwnd() {
  return BigInt(FindWindowW('Shell_TrayWnd', null));
}

module.exports = { attachToWallpaper, setWindowRect, getWindowRect, makeLayered, setWindowDisplayAffinity, getWindowDisplayAffinity, isWindowVisible, checkAttached, setIconsHidden, isPointOnDesktop, readMouse, getTrayHwnd };
