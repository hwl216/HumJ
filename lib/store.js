'use strict';
/**
 * 极简 JSON 存储：设置 + 历史成绩。
 * C 包可以在这里扩展（按模式分表、统计聚合等），但保持 getConfig/setConfig/addResult 三个接口不变。
 */
const fs = require('fs');
const path = require('path');

const MODES = ['flick', 'reaction', 'tracking'];

const DEFAULT_CONFIG = {
  mode: 'flick',
  layer: 'overlay', // 'overlay' = 悬浮在任何软件之上（摸鱼），'wallpaper' = 桌面壁纸层
  duration: 60,
  targetSize: 28,
  targetDiameterCm: 1.5,
  displayId: 0, // 训练所在显示器（Electron display.id），0 = 主屏
  speed: 1,
  hideIcons: true,
  sound: true,
};

function clamp(v, lo, hi, dflt) {
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt;
}

function sanitizeConfig(cfg) {
  const c = { ...DEFAULT_CONFIG, ...(cfg || {}) };
  return {
    mode: MODES.includes(c.mode) ? c.mode : DEFAULT_CONFIG.mode,
    layer: c.layer === 'wallpaper' ? 'wallpaper' : 'overlay',
    duration: Math.round(clamp(c.duration, 5, 600, DEFAULT_CONFIG.duration)),
    targetSize: Math.round(clamp(c.targetSize, 8, 120, DEFAULT_CONFIG.targetSize)),
    targetDiameterCm: clamp(c.targetDiameterCm, 0.5, 8, 1.5), // 悬浮模式：目标直径（厘米），主进程换算成像素
    displayId: Number.isFinite(Number(c.displayId)) ? Math.trunc(Number(c.displayId)) : 0,
    speed: clamp(c.speed, 0.2, 3, DEFAULT_CONFIG.speed),
    hideIcons: !!c.hideIcons,
    sound: !!c.sound,
  };
}

class Store {
  constructor(dir) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'data.json');
    this.data = { config: { ...DEFAULT_CONFIG }, history: [] };
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (raw && typeof raw === 'object') {
        this.data.config = sanitizeConfig(raw.config);
        this.data.history = Array.isArray(raw.history) ? raw.history : [];
      }
    } catch (_) {
      /* 首次运行或文件损坏 → 使用默认值 */
    }
  }

  save() {
    try {
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
    } catch (e) {
      console.error('[store] save failed', e);
    }
  }

  getConfig() {
    return { ...this.data.config };
  }

  setConfig(patch) {
    this.data.config = sanitizeConfig({ ...this.data.config, ...patch });
    this.save();
    return this.getConfig();
  }

  getHistory() {
    return this.data.history.slice();
  }

  addResult(result) {
    if (!result || !MODES.includes(result.mode)) return;
    this.data.history.unshift({ ...result, at: result.at || new Date().toISOString() });
    if (this.data.history.length > 500) this.data.history.length = 500;
    this.save();
  }

  clearHistory() {
    this.data.history = [];
    this.save();
  }
}

module.exports = { Store, DEFAULT_CONFIG, MODES, sanitizeConfig };
