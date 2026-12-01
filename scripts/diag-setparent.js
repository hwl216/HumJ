'use strict';
/** 诊断：SetParent 到 WorkerW 为何失败。用法：node scripts/diag-setparent.js [--pm]  (--pm 开启 per-monitor DPI awareness，模拟 Electron) */
const koffi = require('koffi');
const u = koffi.load('user32.dll');
const k = koffi.load('kernel32.dll');
const shcore = koffi.load('shcore.dll');
const F = (m, s) => m.func(s);
const GetModuleHandleW = F(k, 'intptr_t __stdcall GetModuleHandleW(str16)');
const CreateWindowExW = F(u, 'intptr_t __stdcall CreateWindowExW(uint32 ex, str16 cls, str16 title, uint32 style, int32 x, int32 y, int32 w, int32 h, intptr_t parent, intptr_t menu, intptr_t inst, void *param)');
const SetParent = F(u, 'intptr_t __stdcall SetParent(intptr_t, intptr_t)');
const GetParent = F(u, 'intptr_t __stdcall GetParent(intptr_t)');
const GetLastError = F(k, 'uint32 __stdcall GetLastError()');
const SetLastError = F(k, 'void __stdcall SetLastError(uint32)');
const DestroyWindow = F(u, 'int32 __stdcall DestroyWindow(intptr_t)');
const FindWindowW = F(u, 'intptr_t __stdcall FindWindowW(str16, str16)');
const FindWindowExW = F(u, 'intptr_t __stdcall FindWindowExW(intptr_t, intptr_t, str16, str16)');
const GetWindowLongW = F(u, 'int32 __stdcall GetWindowLongW(intptr_t, int32)');
const SetWindowLongW = F(u, 'int32 __stdcall SetWindowLongW(intptr_t, int32, int32)');
const GetThreadDpiAwarenessContext = F(u, 'void* __stdcall GetThreadDpiAwarenessContext()');
const GetAwarenessFromDpiAwarenessContext = F(u, 'int32 __stdcall GetAwarenessFromDpiAwarenessContext(void*)');
const SetProcessDpiAwarenessContext = F(u, 'int32 __stdcall SetProcessDpiAwarenessContext(void*)');

if (process.argv.includes('--pm')) {
  // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = (DPI_CONTEXT_HANDLE)-4
  const pmv2 = koffi.decode(Buffer.from(koffi.encode ? koffi.encode('int64', -4) : Buffer.alloc(8)), 'int64');
  console.log('SetProcessDpiAwarenessContext(PMv2) →', SetProcessDpiAwarenessContext(koffi.pointer ? -4 : 0), ' (可能失败，无妨)');
}
console.log('process DPI awareness:', GetAwarenessFromDpiAwarenessContext(GetThreadDpiAwarenessContext()), '(0=unaware 1=system 2=per-monitor)');

const progman = BigInt(FindWindowW('Progman', null));
const workerw = BigInt(FindWindowExW(progman, 0n, 'WorkerW', null));
console.log('progman', progman, 'workerw', workerw);
const inst = GetModuleHandleW(null);

function tryAttach(label, hwnd) {
  SetLastError(0);
  SetParent(hwnd, workerw);
  const err = GetLastError();
  const now = BigInt(GetParent(hwnd));
  console.log(`  ${label}: GetLastError=${err} (0x${err.toString(16)})  GetParent=${now}  ${now === workerw ? '✅ attached' : '❌ failed'}`);
  return now === workerw;
}

const WS_POPUP = 0x80000000, WS_CHILD = 0x40000000;
const WS_EX_LAYERED = 0x80000, WS_EX_TOOLWINDOW = 0x80, WS_EX_NOREDIRECTIONBITMAP = 0x200000, WS_EX_NOACTIVATE = 0x8000000;

const variants = [
  ['A  WS_POPUP (plain)', WS_EX_TOOLWINDOW, WS_POPUP],
  ['B  WS_POPUP + LAYERED + NOREDIRECTIONBITMAP', WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_NOREDIRECTIONBITMAP, WS_POPUP],
  ['C  WS_POPUP + LAYERED + NOACTIVATE + NOREDIRECTIONBITMAP (像 Electron 透明窗)', WS_EX_LAYERED | WS_EX_NOACTIVATE | WS_EX_NOREDIRECTIONBITMAP, WS_POPUP],
  ['D  带 WS_CHILD 样式', WS_EX_LAYERED | WS_EX_NOACTIVATE | WS_EX_NOREDIRECTIONBITMAP, WS_POPUP | WS_CHILD],
];
for (const [label, ex, style] of variants) {
  SetLastError(0);
  const h = BigInt(CreateWindowExW(ex, 'STATIC', 'AimDeskDiag', style, 0, 0, 200, 200, 0n, 0n, inst, null));
  console.log(`\n${label}  hwnd=${h}  style=0x${(GetWindowLongW(h, -16) >>> 0).toString(16)} ex=0x${(GetWindowLongW(h, -20) >>> 0).toString(16)}  createErr=${GetLastError()}`);
  let ok = tryAttach('第一次', h);
  if (!ok) {
    SetWindowLongW(h, -16, WS_POPUP | WS_CHILD);
    ok = tryAttach('改 WS_CHILD 后重试', h);
  }
  if (!ok) {
    // 换目标：Progman 本身
    SetLastError(0);
    SetParent(h, progman);
    console.log(`  改挂 Progman: GetLastError=${GetLastError()} GetParent=${BigInt(GetParent(h))} ${BigInt(GetParent(h)) === progman ? '✅' : '❌'}`);
  }
  DestroyWindow(h);
}
