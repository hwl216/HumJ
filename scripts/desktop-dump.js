'use strict';
/** 诊断桌面层各窗口的状态：矩形 / 样式 / 可见性 / cloaked。用法：node scripts/desktop-dump.js */
const koffi = require('koffi');
const u = koffi.load('user32.dll');
const dwm = koffi.load('dwmapi.dll');
const F = (m, s) => m.func(s);
const RECT = koffi.struct('RECT', { l: 'int32', t: 'int32', r: 'int32', b: 'int32' });
const FW = F(u, 'intptr_t __stdcall FindWindowW(str16, str16)');
const FX = F(u, 'intptr_t __stdcall FindWindowExW(intptr_t, intptr_t, str16, str16)');
const GC = F(u, 'int32 __stdcall GetClassNameW(intptr_t, void*, int32)');
const GWL = F(u, 'int32 __stdcall GetWindowLongW(intptr_t, int32)');
const VIS = F(u, 'int32 __stdcall IsWindowVisible(intptr_t)');
const ICON = F(u, 'int32 __stdcall IsIconic(intptr_t)');
const GR = F(u, 'int32 __stdcall GetWindowRect(intptr_t, _Out_ RECT *r)');
const CR = F(u, 'int32 __stdcall GetClientRect(intptr_t, _Out_ RECT *r)');
const PID = F(u, 'uint32 __stdcall GetWindowThreadProcessId(intptr_t, void *pid)');
const DWM_CLOAKED = F(dwm, 'int32 __stdcall DwmGetWindowAttribute(intptr_t, uint32, void *pv, uint32 cb)');
const PID_BUF = Buffer.alloc(4);
const CLOAK_BUF = Buffer.alloc(4);

function cls(h) { const b = Buffer.alloc(512); GC(h, b, 256); return b.toString('utf16le').split('\0')[0]; }
function row(h, depth) {
  const r = {}; GR(h, r); const c = {}; CR(h, c);
  PID(h, PID_BUF); const pid = PID_BUF.readUInt32LE(0);
  let cloaked = '?';
  const hr = DWM_CLOAKED(h, 14, CLOAK_BUF, 4);
  if (hr === 0) cloaked = CLOAK_BUF.readUInt32LE(0);
  return `${'  '.repeat(depth)}${String(h).padStart(10)} ${cls(h).padEnd(22)} vis=${VIS(h)} iconic=${ICON(h)} win=[${r.l},${r.t},${r.r},${r.b}] client=${c.r}x${c.b} style=0x${(GWL(h, -16) >>> 0).toString(16)} ex=0x${(GWL(h, -20) >>> 0).toString(16)} cloaked=${cloaked} pid=${pid}`;
}
function walk(h, depth, maxDepth) {
  console.log(row(h, depth));
  if (depth >= maxDepth) return;
  let c = 0n;
  for (;;) {
    c = BigInt(FX(h, c, null, null));
    if (!c) break;
    walk(c, depth + 1, maxDepth);
  }
}
const prog = BigInt(FW('Progman', null));
console.log('virtual screen origin =', F(u, 'int32 __stdcall GetSystemMetrics(int32)')(76), F(u, 'int32 __stdcall GetSystemMetrics(int32)')(77));
console.log('--- Progman subtree (children listed top->bottom) ---');
walk(prog, 0, 2);
