'use strict';
/**
 * preload —— window.aimDesk 的唯一实现处（IPC 契约）。
 *
 * 事件（主进程 → 渲染层），均返回取消订阅函数：
 *   onSession(cb)  {type:'start'|'stop', mode, config, cursor:{x,y}}
 *   onInput(cb)    {type:'move'|'down'|'up', x, y, t}
 *   onConfig(cb)   config
 *   onState(cb)    {active, mode}
 *   onResult(cb)   result
 * 调用（渲染层 → 主进程，Promise）：
 *   start() stop() getConfig() setConfig(patch) submitResult(result)
 *   getHistory() clearHistory() openPanel() hidePanel() quit() log(...)
 *
 * 坐标：DIP，原点 = 主显示器左上角。
 * --dev 模式：鼠标事件改由 DOM 提供，页面可当普通窗口开发。
 */
const { contextBridge, ipcRenderer } = require('electron');

// 由主进程通过 webPreferences.additionalArguments 传入（渲染进程自己的 argv 里没有 --dev）
const dev = process.argv.includes('--aimdesk-dev') || process.argv.includes('--dev');

function on(channel, cb) {
  const handler = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const inputListeners = new Set();

const api = {
  dev,
  platform: process.platform,
  onSession: (cb) => on('session', cb),
  onConfig: (cb) => on('config', cb),
  onState: (cb) => on('state', cb),
  onResult: (cb) => on('result', cb),
  onInput: (cb) => {
    if (dev) {
      inputListeners.add(cb);
      return () => inputListeners.delete(cb);
    }
    return on('input', cb);
  },
  start: (mode) => ipcRenderer.invoke('session:start', mode),
  stop: () => ipcRenderer.invoke('session:stop'),
  getConfig: () => ipcRenderer.invoke('config:get'),
  getDisplays: () => ipcRenderer.invoke('displays:get'),
  setConfig: (patch) => ipcRenderer.invoke('config:set', patch),
  submitResult: (result) => ipcRenderer.invoke('result:submit', result),
  getHistory: () => ipcRenderer.invoke('history:get'),
  clearHistory: () => ipcRenderer.invoke('history:clear'),
  openPanel: () => ipcRenderer.invoke('panel:open'),
  hidePanel: () => ipcRenderer.invoke('panel:hide'),
  quit: () => ipcRenderer.invoke('app:quit'),
  log: (...args) => ipcRenderer.invoke('renderer:log', ...args),
  // 渲染层上报自己的视口（CSS 像素），主进程据此把物理鼠标坐标映射进画布
  reportViewport: (v) => ipcRenderer.send('viewport:report', v),
};

if (dev) {
  const emit = (type, e) => {
    const payload = { type, x: e.clientX, y: e.clientY, t: Date.now() };
    for (const cb of inputListeners) cb(payload);
  };
  window.addEventListener('mousemove', (e) => emit('move', e));
  window.addEventListener('mousedown', (e) => e.button === 0 && emit('down', e));
  window.addEventListener('mouseup', (e) => e.button === 0 && emit('up', e));
}

contextBridge.exposeInMainWorld('aimDesk', api);
