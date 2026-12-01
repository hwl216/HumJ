'use strict';
/** 诊断：某屏幕坐标上盖着什么窗口。用法：node scripts/whatis.js 960,540 100,100 */
const koffi = require('koffi');
const u = koffi.load('user32.dll');
const F = (s) => u.func(s);
const RECT = koffi.struct('RECT', { l: 'int32', t: 'int32', r: 'int32', b: 'int32' });
const WFP = F('intptr_t __stdcall WindowFromPoint(int32 x, int32 y)');
const GA = F('intptr_t __stdcall GetAncestor(intptr_t, uint32)');
const GC = F('int32 __stdcall GetClassNameW(intptr_t, void*, int32)');
const GR = F('int32 __stdcall GetWindowRect(intptr_t, _Out_ RECT *r)');
const PID = F('uint32 __stdcall GetWindowThreadProcessId(intptr_t, void *pid)');
const GWT = F('int32 __stdcall GetWindowTextW(intptr_t, void*, int32)');
const FW = F('intptr_t __stdcall FindWindowW(str16, str16)');
const FGW = F('intptr_t __stdcall GetForegroundWindow()');
const prog = BigInt(FW('Progman', null));

function describe(h) {
  const root = BigInt(GA(h, 2));
  const b = Buffer.alloc(512); GC(root, b, 256); const cls = b.toString('utf16le').split('\0')[0];
  const r = {}; GR(root, r);
  const pb = Buffer.alloc(4); PID(root, pb); const pid = pb.readUInt32LE(0);
  const tb = Buffer.alloc(1024); GWT(root, tb, 512); const title = tb.toString('utf16le').split('\0')[0].slice(0, 60);
  const childBuf = Buffer.alloc(512); GC(h, childBuf, 256); const childCls = childBuf.toString('utf16le').split('\0')[0];
  return { cls, childCls, isDesktop: root === prog, rect: [r.l, r.t, r.r, r.b], pid, title };
}

for (const arg of process.argv.slice(2)) {
  const [x, y] = arg.split(',').map(Number);
  const d = describe(BigInt(WFP(x, y)));
  console.log(`${arg} → top=${d.cls} under-cursor=${d.childCls} pid=${d.pid} rect=${d.rect.join(',')} title="${d.title}" desktop=${d.isDesktop}`);
}
const fg = describe(BigInt(FGW()));
console.log(`foreground → ${fg.cls} pid=${fg.pid} rect=${fg.rect.join(',')} title="${fg.title}"`);
