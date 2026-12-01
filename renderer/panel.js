'use strict';
/**
 * AimDesk 控制面板。
 * 只通过 window.aimDesk（preload.js）与主进程通信：
 *   getConfig / setConfig / getHistory / clearHistory / getDisplays / start / stop / hidePanel / quit / log
 *   onConfig / onState / onResult
 * 所有统计（最佳指标、趋势、平均）都在面板侧由 getHistory() 的结果计算。
 */
(() => {
  const $ = (id) => document.getElementById(id);
  const api = window.aimDesk;

  if (!api) {
    while (document.body.firstChild) document.body.removeChild(document.body.firstChild);
    const div = document.createElement('div');
    div.className = 'fatal';
    div.textContent = '未检测到 AimDesk 运行环境（window.aimDesk 不存在）。请通过 pnpm start 打开控制面板。';
    document.body.appendChild(div);
    return;
  }

  // ---------------------------------------------------------------- 常量

  const MODES = [
    { id: 'flick', name: '定位', en: 'Flick', desc: '目标随机出现，快速甩镜一击命中', metricKey: 'acc', metricLabel: '最佳命中率' },
    { id: 'reaction', name: '反应', en: 'Reaction', desc: '目标出现瞬间尽快点击，练反应速度', metricKey: 'rt', metricLabel: '最快反应' },
    { id: 'tracking', name: '跟枪', en: 'Tracking', desc: '准心持续贴合移动目标，练压枪跟枪', metricKey: 'on', metricLabel: '最高在靶占比' },
  ];
  const DURATIONS = [15, 30, 60, 120];
  /** 显示层：'overlay' 悬浮（缺省，旧配置没有 layer 字段时也按它处理）/ 'wallpaper' 壁纸 */
  const LAYERS = [
    { id: 'overlay', name: '悬浮（摸鱼）', short: '悬浮', desc: '窗口置顶在任何软件之上，截图 / 屏幕共享中不可见。训练开始后点击由训练层接管，结束即恢复。' },
    { id: 'wallpaper', name: '壁纸', short: '壁纸', desc: '画在桌面壁纸上，训练前请先 Win+D 回到桌面。' },
  ];
  const DEFAULT_LAYER = 'overlay';
  const HISTORY_ROWS = 20;
  const CHART_POINTS = 30;
  const SVG_NS = 'http://www.w3.org/2000/svg';

  // ---------------------------------------------------------------- 状态

  const S = {
    config: null,        // 主进程返回的完整 config
    active: false,       // 来自 onState
    mode: 'flick',       // 训练中的模式
    history: [],         // 最近在前
    last: null,          // 最近一局 result（onResult）
    chartMode: 'flick',
    busy: false,         // 开始/结束按钮请求中
    displays: [],       // getDisplays() 的结果（[{ id, label, primary, width, height }]），尚未取得 / 失败时为空
    displaySeq: 0,       // getDisplays 请求序号，丢弃过期结果
    dragging: new Set(), // 正在拖动的滑块 id（此时不接受配置回写）
    clearTimer: 0,
    toastTimer: 0,
    configSeq: 0,
  };

  // ---------------------------------------------------------------- 工具

  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

  function toNum(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
    if (typeof v === 'string' && v.trim() !== '') {
      const n = Number(v);
      if (Number.isFinite(n)) return n;
    }
    return NaN;
  }

  function fmtScore(v) {
    const n = toNum(v);
    if (!Number.isFinite(n)) return '—';
    return Number.isInteger(n) ? String(n) : n.toFixed(1);
  }
  function fmtDelta(v) {
    if (!Number.isFinite(v)) return '—';
    return Number.isInteger(v) ? String(Math.abs(v)) : Math.abs(v).toFixed(1);
  }
  function fmtTime(at) {
    const d = new Date(at);
    if (Number.isNaN(d.getTime())) return '—';
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function fmtMs(v) {
    return Number.isFinite(v) ? `${Math.round(v)} ms` : '—';
  }
  function fmtPct(p) {
    if (!Number.isFinite(p)) return '—';
    return `${Math.max(0, p).toFixed(1)}%`;
  }

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const modeInfo = (id) => MODES.find((m) => m.id === id) || null;
  const meanOf = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : NaN);
  /** 当前配置对应的显示层；缺省 / 非法值一律回落到悬浮 */
  function layerOf(cfg) {
    return isObj(cfg) && LAYERS.some((l) => l.id === cfg.layer) ? cfg.layer : DEFAULT_LAYER;
  }
  const layerInfo = (id) => LAYERS.find((l) => l.id === id) || null;

  /** 当前配置对应的显示器 id；缺省 / 非法值按 0（主屏）处理 */
  function displayIdOf(cfg) {
    const n = isObj(cfg) ? toNum(cfg.displayId) : NaN;
    return Number.isFinite(n) ? Math.trunc(n) : 0;
  }

  // ---- 指标取值（字段单位按 B 包约定：accuracy 为 0–1 比值，onTargetPct 为 0–100 百分数，
  //      avgTtk / medianTtk / avgRt / bestRt 为整数毫秒，early 为次数；缺失字段一律 NaN → 显示 "—"）

  /** 命中率百分数 */
  function accuracyPct(r) {
    const v = toNum(r.accuracy);
    if (!Number.isFinite(v)) return NaN;
    return v > 1 ? v : v * 100; // 正常是 0–1 比值；> 1 的旧记录按百分数兜底
  }
  /** 在靶占比百分数 */
  function onTargetPct(r) {
    return toNum(r.onTargetPct);
  }
  /** 各模式的关键指标：定位→命中率、反应→最快反应、跟枪→在靶占比 */
  function keyMetric(r) {
    const info = modeInfo(r && r.mode);
    if (!info) return { label: '', value: NaN, text: () => '—' };
    if (info.metricKey === 'acc') return { label: '命中率', value: accuracyPct(r), text: fmtPct };
    if (info.metricKey === 'rt') return { label: '最快反应', value: toNum(r.bestRt), text: fmtMs };
    return { label: '在靶占比', value: onTargetPct(r), text: fmtPct };
  }
  /** 是否计入最佳指标 / 趋势 / 较上局比较：
   *  提前结束（completed === false）的局，以及 A 包链路测试留下的占位记录（带 note 字段）都不计 */
  const countsForStats = (r) => isObj(r) && r.completed !== false && !r.note;

  // ---------------------------------------------------------------- DOM 助手

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function svgEl(tag, attrs, parent) {
    const n = document.createElementNS(SVG_NS, tag);
    for (const k in attrs) {
      if (attrs[k] !== undefined && attrs[k] !== null) n.setAttribute(k, attrs[k]);
    }
    if (parent) parent.appendChild(n);
    return n;
  }
  function replaceChildren(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
    return node;
  }

  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(S.toastTimer);
    S.toastTimer = setTimeout(() => { t.hidden = true; }, 4000);
  }

  function logErr(where, e) {
    try {
      api.log(`[panel] ${where} failed:`, e && e.message ? e.message : String(e));
    } catch (_) {
      /* ignore */
    }
  }

  // ---------------------------------------------------------------- 配置

  function applyConfig(cfg) {
    if (!isObj(cfg)) return;
    S.config = cfg;
    renderStatus();
    renderLayer();
    renderDisplay();   // 先按手头的列表选中，避免等 getDisplays 回来才更新
    refreshDisplays();
    renderModes();
    renderSettings();
  }

  /** 立即保存。主进程随后会广播 config，面板按回写渲染。 */
  function saveConfig(patch, where) {
    S.configSeq += 1;
    const seq = S.configSeq;
    return Promise.resolve()
      .then(() => api.setConfig(patch))
      .then((cfg) => {
        if (seq === S.configSeq) applyConfig(cfg);
        return cfg;
      })
      .catch((e) => {
        logErr(`setConfig(${where || ''})`, e);
        toast('设置保存失败');
        throw e;
      });
  }

  // ---------------------------------------------------------------- 显示器

  /** 向主进程拉取显示器列表。失败 / 空数组 / preload 没有该接口时一律回落为"主屏"一项，不抛错。 */
  function refreshDisplays() {
    const seq = ++S.displaySeq;
    const p = typeof api.getDisplays === 'function' ? api.getDisplays() : null;
    return Promise.resolve(p)
      .then((list) => {
        if (seq !== S.displaySeq) return;
        S.displays = normalizeDisplays(list);
        renderDisplay();
      })
      .catch((e) => {
        if (seq !== S.displaySeq) return;
        S.displays = [];
        renderDisplay();
        logErr('getDisplays', e);
      });
  }

  function normalizeDisplays(list) {
    if (!Array.isArray(list)) return [];
    return list
      .filter((d) => isObj(d) && Number.isFinite(toNum(d.id)))
      .map((d) => ({
        id: Math.trunc(toNum(d.id)),
        label: typeof d.label === 'string' && d.label ? d.label : `显示器 ${toNum(d.id)}`,
        primary: !!d.primary,
      }));
  }

  /** 用 S.displays 重建下拉并选中 config.displayId；列表为空时只有"主屏"一项 */
  function renderDisplay() {
    const sel = $('display');
    const cur = displayIdOf(S.config);
    const list = S.displays;

    // 选项 = 主屏 / 列表；按需重建，避免每次 config 回写都重绘下拉（重绘会收起展开中的菜单）
    const sig = list.length ? list.map((d) => `${d.id}:${d.label}`).join('|') : 'fallback';
    if (sel.dataset.sig !== sig) {
      sel.dataset.sig = sig;
      replaceChildren(sel);
      if (!list.length) {
        sel.appendChild(el('option', '', '主屏')).value = '0';
      } else {
        for (const d of list) {
          const o = el('option', '', d.label);
          o.value = String(d.id);
          sel.appendChild(o);
        }
      }
    }

    // 选中项：id > 0 且在列表里 → 它；否则（0 / 缺省 / 已拔掉的显示器）→ 主屏那项，没有主屏则第一项
    let pick = list.find((d) => d.id === cur);
    if (!pick) pick = list.find((d) => d.primary) || list[0];
    sel.value = pick ? String(pick.id) : '0';

    sel.disabled = S.active;
  }

  function selectDisplay() {
    const sel = $('display');
    const id = toNum(sel.value);
    if (S.active) {
      renderDisplay(); // 训练中锁定：回退到当前配置
      toast('训练中无法切换显示器，请先结束训练');
      return;
    }
    if (!Number.isFinite(id) || id === displayIdOf(S.config)) return;
    saveConfig({ displayId: id }, 'displayId').catch(() => { renderDisplay(); });
  }

  // ---------------------------------------------------------------- 渲染：状态

  function renderStatus() {
    const badge = $('badge');
    badge.textContent = S.active ? '训练中' : '就绪';
    badge.classList.toggle('on', S.active);

    const btn = $('toggle');
    const label = S.active ? '结束训练' : '开始训练';
    if (btn.textContent !== label) btn.textContent = label;
    btn.classList.toggle('stop', S.active);

    const cfg = S.config || {};
    const mode = modeInfo(S.active ? S.mode : cfg.mode);
    const modeText = mode ? `${mode.name} ${mode.en}` : '—';
    const dur = toNum(cfg.duration);
    const durText = Number.isFinite(dur) && dur > 0 ? `${Math.round(dur)} 秒` : '';
    const layer = layerInfo(layerOf(cfg));
    const layerText = layer ? ` · ${layer.short}` : '';
    $('toggle-sub').textContent = S.active
      ? `${modeText} 进行中 · Ctrl+Alt+Q 结束`
      : `${modeText}${durText ? ' · ' + durText : ''}${layerText}`;

    $('settings').classList.toggle('locked', S.active);
    $('lock-hint').hidden = !S.active;
    $('layer').classList.toggle('locked', S.active);
    $('layer-lock-hint').hidden = !S.active;
  }

  // ---------------------------------------------------------------- 渲染：显示层

  function renderLayer() {
    const wrap = $('layer-seg');
    const cur = layerOf(S.config);
    // 按需重建，避免每次 config 回写都重绘按钮
    const existing = Array.from(wrap.children);
    if (existing.length !== LAYERS.length || existing.some((n, i) => n.dataset.layer !== LAYERS[i].id)) {
      replaceChildren(wrap);
      for (const l of LAYERS) {
        const b = el('button', '', l.name);
        b.type = 'button';
        b.dataset.layer = l.id;
        b.setAttribute('role', 'radio');
        b.addEventListener('click', () => selectLayer(l.id));
        wrap.appendChild(b);
      }
    }
    for (const b of wrap.children) {
      const on = b.dataset.layer === cur;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    }
    const info = layerInfo(cur) || LAYERS[0];
    $('layer-note').textContent = info.desc;
    $('sound-note').hidden = cur !== 'overlay';
  }

  function selectLayer(id) {
    if (S.active) {
      toast('训练中无法切换显示层，请先结束训练');
      return;
    }
    if (layerOf(S.config) === id) return;
    saveConfig({ layer: id }, 'layer').catch(() => {});
  }

  // ---------------------------------------------------------------- 渲染：模式

  function modeBestText(modeId) {
    const info = modeInfo(modeId);
    if (!info) return '—';
    let best = NaN;
    for (const r of S.history) {
      if (!countsForStats(r) || r.mode !== modeId) continue;
      const v = keyMetric(r).value;
      if (!Number.isFinite(v)) continue;
      if (!Number.isFinite(best)) best = v;
      else if (info.metricKey === 'rt') best = Math.min(best, v);
      else best = Math.max(best, v);
    }
    return keyMetric({ mode: modeId }).text(best);
  }

  function renderModes() {
    const wrap = replaceChildren($('modes'));
    const current = S.config ? S.config.mode : null;
    for (const m of MODES) {
      const card = el('button', 'mode-card');
      card.type = 'button';
      card.dataset.mode = m.id;
      card.setAttribute('aria-pressed', String(m.id === current));
      if (m.id === current) card.classList.add('active');
      const name = el('span', 'mc-name', m.name);
      name.appendChild(el('i', '', m.en));
      card.appendChild(name);
      card.appendChild(el('span', 'mc-desc', m.desc));
      const metric = el('span', 'mc-metric');
      metric.appendChild(el('b', 'v', modeBestText(m.id)));
      metric.appendChild(el('small', '', m.metricLabel));
      card.appendChild(metric);
      card.addEventListener('click', () => selectMode(m.id));
      wrap.appendChild(card);
    }
  }

  function selectMode(id) {
    if (S.active) {
      toast('训练中无法切换模式，请先结束训练');
      return;
    }
    S.chartMode = id;
    renderChart();
    if (S.config && S.config.mode === id) return;
    saveConfig({ mode: id }, 'mode').catch(() => {});
  }

  // ---------------------------------------------------------------- 渲染：设置

  function renderDuration(cfg) {
    const wrap = replaceChildren($('duration'));
    const cur = toNum(cfg.duration);
    const opts = DURATIONS.includes(cur) ? DURATIONS : DURATIONS.concat(Number.isFinite(cur) ? [cur] : []);
    for (const d of opts) {
      const b = el('button', d === cur ? 'active' : '', `${d} 秒`);
      b.type = 'button';
      b.addEventListener('click', () => saveConfig({ duration: d }, 'duration').catch(() => {}));
      wrap.appendChild(b);
    }
  }

  function renderSlider(id, cfg, min, max, fmt, dflt, dfltLabel) {
    const input = $(id);
    const v = toNum(cfg[id]);
    const valid = Number.isFinite(v);
    const label = $(id + '-val');
    // dfltLabel：字段缺失（旧配置）时标签显示默认值而不是 "—"
    if (!S.dragging.has(id)) label.textContent = valid ? fmt(v) : (dfltLabel ? fmt(dflt) : '—');

    const field = input.parentElement;
    let note = field.querySelector('.field-note');
    const out = valid && (v < min || v > max);
    if (out) {
      if (!note) note = el('div', 'field-note');
      note.textContent = `当前值超出滑块范围（${min}–${max}），拖动滑块后会被覆盖`;
      if (!note.parentNode) field.appendChild(note);
    }
    if (note) note.hidden = !out;

    if (S.dragging.has(id)) return; // 用户正在拖动，不回写
    input.value = String(valid ? clamp(v, min, max) : dflt);
  }

  function renderToggle(key, cfg) {
    const row = document.querySelector(`.toggle-row[data-key="${key}"]`);
    if (!row) return;
    const on = !!cfg[key];
    row.querySelector('.toggle').setAttribute('aria-checked', String(on));
  }

  function renderSettings() {
    const cfg = S.config || {};
    renderDuration(cfg);
    renderSlider('targetSize', cfg, 16, 60, (v) => `${Math.round(v)} px`, 28);
    renderSlider('speed', cfg, 0.5, 2, (v) => `${v.toFixed(1)}×`, 1);
    // 目标直径（厘米）：悬浮模式下按物理尺寸换算红球大小；旧配置缺省时显示 1.5
    renderSlider('targetDiameterCm', cfg, 0.5, 8, (v) => `${v.toFixed(1)} cm`, 1.5, true);
    renderToggle('hideIcons', cfg);
    renderToggle('sound', cfg);
    $('td-note').hidden = layerOf(cfg) === 'overlay';
  }

  // ---------------------------------------------------------------- 渲染：最近一局

  function metricCell(label, value, cls) {
    const m = el('div', 'metric' + (cls ? ' ' + cls : ''));
    m.appendChild(el('small', '', label));
    m.appendChild(el('b', cls && cls !== 'neg' ? cls : '', value));
    return m;
  }

  function renderLast() {
    const wrap = replaceChildren($('last'));
    const r = S.last;
    if (!isObj(r)) {
      wrap.appendChild(el('div', 'empty', '还没有成绩，开始一局训练吧'));
      return;
    }
    const info = modeInfo(r.mode);
    const head = el('div', 'last-head');
    head.appendChild(el('b', '', info ? `${info.name} ${info.en}` : String(r.mode || '未知模式')));
    head.appendChild(el('span', '', fmtTime(r.at)));
    const dur = toNum(r.duration);
    if (Number.isFinite(dur) && dur > 0) head.appendChild(el('span', '', `· ${Math.round(dur)} 秒`));
    if (r.completed === false) head.appendChild(el('span', 'tag warn', '提前结束'));
    if (typeof r.note === 'string' && r.note) wrap.title = r.note; // A 包链路测试留下的占位记录
    wrap.appendChild(head);

    const s = toNum(r.score);
    const score = el('div', 'last-score');
    score.appendChild(el('b', '', fmtScore(r.score)));
    score.appendChild(el('span', '', '得分'));
    const prev = previousOf(r);
    const ps = prev ? toNum(prev.score) : NaN;
    if (Number.isFinite(s) && Number.isFinite(ps)) {
      const d = s - ps;
      const text = d === 0 ? '与上局持平' : `${d > 0 ? '▲' : '▼'} ${fmtDelta(d)} 较上局`;
      score.appendChild(el('span', d > 0 ? 'up' : d < 0 ? 'down' : '', text));
    }
    wrap.appendChild(score);

    const hits = toNum(r.hits);
    const shots = toNum(r.shots);
    const early = toNum(r.early);
    const grid = el('div', 'metric-grid');
    grid.appendChild(metricCell('命中率', fmtPct(accuracyPct(r))));
    grid.appendChild(metricCell('平均击杀时间 TTK', fmtMs(toNum(r.avgTtk))));
    grid.appendChild(metricCell('中位 TTK', fmtMs(toNum(r.medianTtk))));
    grid.appendChild(metricCell('平均反应', fmtMs(toNum(r.avgRt))));
    grid.appendChild(metricCell('最快反应', fmtMs(toNum(r.bestRt))));
    grid.appendChild(metricCell('抢跑', Number.isFinite(early) ? String(Math.round(early)) : '—', Number.isFinite(early) && early > 0 ? 'neg' : ''));
    grid.appendChild(metricCell('在靶占比', fmtPct(onTargetPct(r))));
    grid.appendChild(metricCell('命中 / 次数', Number.isFinite(hits) || Number.isFinite(shots) ? `${Number.isFinite(hits) ? hits : '—'} / ${Number.isFinite(shots) ? shots : '—'}` : '—'));
    grid.appendChild(metricCell('时长', Number.isFinite(dur) ? `${Math.round(dur)} 秒` : '—'));
    wrap.appendChild(grid);
  }

  /** 历史里同模式、时间上早于 r 的最近一局 */
  function previousOf(r) {
    const t = Date.parse(r.at);
    const candidates = [];
    for (const h of S.history) {
      if (!countsForStats(h) || h.mode !== r.mode) continue;
      if (h.at && r.at && h.at === r.at) continue; // 同一局
      const ht = Date.parse(h.at);
      if (Number.isNaN(t) || Number.isNaN(ht)) continue;
      if (ht < t) candidates.push({ h, ht });
    }
    if (!candidates.length) return null;
    candidates.sort((a, b) => b.ht - a.ht); // 取最近的一局
    return candidates[0].h;
  }

  // ---------------------------------------------------------------- 渲染：趋势

  function renderChartTabs() {
    const wrap = replaceChildren($('chart-tabs'));
    for (const m of MODES) {
      const b = el('button', m.id === S.chartMode ? 'active' : '', m.name);
      b.type = 'button';
      b.addEventListener('click', () => {
        S.chartMode = m.id;
        renderChart();
      });
      wrap.appendChild(b);
    }
  }

  function renderChart() {
    renderChartTabs();
    const box = replaceChildren($('chart'));
    const stats = replaceChildren($('chart-stats'));

    const list = S.history
      .filter((r) => countsForStats(r) && r.mode === S.chartMode && Number.isFinite(toNum(r.score)))
      .slice(0, CHART_POINTS)
      .reverse(); // 最早 → 最近
    const info = modeInfo(S.chartMode);

    if (!list.length) {
      box.appendChild(el('div', 'empty', `暂无${info ? info.name : ''}成绩，完成一局后显示趋势`));
      return;
    }

    const vals = list.map((r) => toNum(r.score));
    const W = Math.max(200, box.clientWidth || 400);
    const H = 150;
    const padL = 10;
    const padR = 10;
    const padT = 16;
    const padB = 22;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;

    const lo0 = Math.min(...vals);
    const hi0 = Math.max(...vals);
    let lo = lo0;
    let hi = hi0;
    if (lo === hi) { lo -= 1; hi += 1; } // 所有点相同也要留出范围
    const pad = (hi - lo) * 0.1;
    lo -= pad;
    hi += pad;
    const span = hi - lo || 1;
    const X = (i) => padL + (list.length === 1 ? innerW / 2 : (i * innerW) / (list.length - 1));
    const Y = (v) => padT + ((hi - v) / span) * innerH;

    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img' });
    const avg = meanOf(vals);

    // 网格 + 平均线
    for (let i = 0; i <= 2; i++) {
      const y = padT + (innerH * i) / 2;
      svgEl('line', { x1: padL, x2: W - padR, y1: y, y2: y, stroke: 'rgba(255,255,255,0.06)', 'stroke-width': 1 }, svg);
    }
    svgEl('line', { x1: padL, x2: W - padR, y1: Y(avg), y2: Y(avg), stroke: '#fbbf24', 'stroke-width': 1, 'stroke-dasharray': '4 4', opacity: 0.6 }, svg);
    const avgText = svgEl('text', { x: W - padR, y: Y(avg) - 4, 'text-anchor': 'end', fill: '#fbbf24', 'font-size': 10 }, svg);
    avgText.textContent = `均值 ${fmtScore(avg)}`;

    // 面积 + 折线
    const pts = vals.map((v, i) => [X(i), Y(v)]);
    const line = pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
    const defs = svgEl('defs', {}, svg);
    const grad = svgEl('linearGradient', { id: 'area', x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
    svgEl('stop', { offset: '0%', 'stop-color': '#38bdf8', 'stop-opacity': 0.35 }, grad);
    svgEl('stop', { offset: '100%', 'stop-color': '#38bdf8', 'stop-opacity': 0.02 }, grad);
    svgEl('polygon', { points: `${padL},${H - padB} ${line} ${W - padR},${H - padB}`, fill: 'url(#area)' }, svg);
    if (pts.length > 1) {
      svgEl('polyline', { points: line, fill: 'none', stroke: '#38bdf8', 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, svg);
    }

    // 数据点（带悬浮提示）
    pts.forEach((p, i) => {
      const last = i === pts.length - 1;
      const c = svgEl('circle', { cx: p[0], cy: p[1], r: last ? 4 : 2.5, fill: last ? '#34d399' : '#38bdf8', stroke: '#151c25', 'stroke-width': 1.5 }, svg);
      const km = keyMetric(list[i]);
      const t = svgEl('title', {}, c);
      t.textContent = `${fmtTime(list[i].at)}　得分 ${fmtScore(list[i].score)}　${km.label} ${km.text(km.value)}`;
    });

    // 轴标签
    const tl = svgEl('text', { x: padL, y: 11, fill: '#8b949e', 'font-size': 10 }, svg);
    tl.textContent = fmtScore(hi0);
    const bl = svgEl('text', { x: padL, y: H - 7, fill: '#8b949e', 'font-size': 10 }, svg);
    bl.textContent = fmtScore(lo0);
    const xr = svgEl('text', { x: W - padR, y: H - 7, fill: '#8b949e', 'font-size': 10, 'text-anchor': 'end' }, svg);
    xr.textContent = list.length > 1 ? '最近' : '';
    const xl = svgEl('text', { x: padL + 40, y: H - 7, fill: '#8b949e', 'font-size': 10 }, svg);
    xl.textContent = list.length > 1 ? '← 最早' : '';
    box.appendChild(svg);

    // 统计
    const l5 = meanOf(vals.slice(-5));
    const p5 = meanOf(vals.slice(0, -5).slice(-5));
    const delta = Number.isFinite(l5) && Number.isFinite(p5) ? l5 - p5 : NaN;
    stats.appendChild(metricCell('局数', String(vals.length)));
    stats.appendChild(metricCell('平均', fmtScore(avg)));
    stats.appendChild(metricCell('最高', fmtScore(hi0)));
    stats.appendChild(metricCell('最近 5 局', fmtScore(l5)));
    const trend = el('div', 'metric');
    trend.appendChild(el('small', '', '较前 5 局'));
    let trendText = '—';
    let trendCls = '';
    if (Number.isFinite(delta)) {
      if (delta === 0) trendText = '持平';
      else {
        trendText = `${delta > 0 ? '▲' : '▼'} ${fmtDelta(delta)}`;
        trendCls = delta > 0 ? 'up' : 'down';
      }
    }
    const tb = el('b', trendCls, trendText);
    trend.appendChild(tb);
    stats.appendChild(trend);
  }

  // ---------------------------------------------------------------- 渲染：历史

  function renderHistory() {
    const rows = S.history.slice(0, HISTORY_ROWS);
    const body = replaceChildren($('hist-body'));
    $('hist-count').textContent = String(S.history.length);
    if (!rows.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 4;
      td.appendChild(el('span', 'empty-row', '暂无历史记录'));
      tr.appendChild(td);
      body.appendChild(tr);
      return;
    }
    for (const r of rows) {
      const tr = document.createElement('tr');
      const info = modeInfo(r.mode);
      const km = keyMetric(r);
      tr.appendChild(el('td', '', fmtTime(r.at)));
      const tdMode = document.createElement('td');
      tdMode.appendChild(el('span', 'tag', info ? info.name : String(r.mode || '—')));
      if (r.note) tdMode.appendChild(el('span', 'tag warn', '测试记录'));
      // 该局使用的显示层（result.layer 由渲染层提交，可能缺失 / 非法 → 不显示）
      const rLayer = layerInfo(r.layer);
      if (rLayer) tdMode.appendChild(el('span', 'tag layer', rLayer.short));
      tr.appendChild(tdMode);
      tr.appendChild(el('td', 'num', fmtScore(r.score)));
      const tdK = document.createElement('td');
      tdK.title = km.label;
      tdK.appendChild(el('span', 'tag', km.text(km.value)));
      tr.appendChild(tdK);
      const tips = [];
      if (r.completed === false) tips.push('提前结束（不计入最佳与趋势）');
      if (typeof r.note === 'string' && r.note) tips.push(r.note);
      if (tips.length) tr.title = tips.join(' · ');
      body.appendChild(tr);
    }
  }

  function normalizeHistory(h) {
    if (!Array.isArray(h)) return [];
    return h.filter(isObj).sort((a, b) => {
      const ta = Date.parse(a.at);
      const tb = Date.parse(b.at);
      if (Number.isNaN(ta) || Number.isNaN(tb)) return 0;
      return tb - ta; // 最近在前
    });
  }

  function refreshHistory() {
    return Promise.resolve()
      .then(() => api.getHistory())
      .then((h) => {
        S.history = normalizeHistory(h);
        renderModes();
        renderLast();
        renderChart();
        renderHistory();
        return h;
      })
      .catch((e) => logErr('getHistory', e));
  }

  function renderAll() {
    renderStatus();
    renderLayer();
    renderDisplay();
    renderModes();
    renderSettings();
    renderLast();
    renderChart();
    renderHistory();
  }

  // ---------------------------------------------------------------- 初始化

  function init() {
    if (api.dev) $('dev-note').hidden = false;
    refreshDisplays(); // 打开面板时拉一次显示器列表（applyConfig 时还会再刷新）

    Promise.all([
      Promise.resolve().then(() => api.getConfig()),
      Promise.resolve().then(() => api.getHistory()).then((h) => { S.history = normalizeHistory(h); return h; }),
    ]).then(([cfg, h]) => {
      applyConfig(cfg);
      S.last = S.history[0] || null; // 面板打开时用历史里最新一局作为"最近一局"
      const m = cfg && modeInfo(cfg.mode) ? cfg.mode : 'flick';
      S.chartMode = S.history.some((r) => r.mode === m) ? m : (S.history[0] ? S.history[0].mode : m);
      if (!modeInfo(S.chartMode)) S.chartMode = m;
      renderAll();
    }).catch((e) => {
      logErr('init', e);
      renderAll();
      toast('读取设置失败');
    });

    // 订阅事件
    api.onConfig((cfg) => {
      applyConfig(cfg);
    });
    api.onState((s) => {
      if (!isObj(s)) return;
      S.active = !!s.active;
      if (modeInfo(s.mode)) S.mode = s.mode;
      renderStatus();
      renderDisplay(); // 训练开始 / 结束时锁定 / 解锁下拉
    });
    api.onResult((r) => {
      if (!isObj(r)) return;
      S.last = r;
      renderLast();
      refreshHistory();
    });

    window.addEventListener('resize', renderChart);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      renderChart();
      refreshHistory();
      Promise.resolve().then(() => api.getConfig()).then(applyConfig).catch(() => {});
    });

    bindControls();
  }

  // ---------------------------------------------------------------- 交互绑定

  function bindControls() {
    // 开始 / 结束
    $('toggle').addEventListener('click', () => {
      if (S.busy) return;
      S.busy = true;
      const btn = $('toggle');
      btn.disabled = true;
      const p = S.active ? api.stop() : api.start();
      Promise.resolve(p).then((res) => {
        if (isObj(res) && res.ok === false) {
          if (res.reason === 'already active') { S.active = true; renderStatus(); }
          else if (res.reason === 'not active') { S.active = false; renderStatus(); }
          else toast(`操作失败：${res.reason || '未知原因'}`);
        }
      }).catch((e) => {
        logErr('toggle', e);
        toast('操作失败，请查看日志');
      }).finally(() => {
        S.busy = false;
        btn.disabled = false;
      });
    });

    // 显示器
    $('display').addEventListener('change', selectDisplay);

    // 滑块：input 实时更新标签 + 防抖保存；松手 / change 立即保存
    function bindSlider(id, key, fmt, round) {
      const input = $(id);
      const label = $(id + '-val');
      let timer = 0;
      let pending;
      const flush = () => {
        clearTimeout(timer);
        timer = 0;
        if (pending === undefined) return;
        const v = pending;
        pending = undefined;
        saveConfig({ [key]: v }, key).catch(() => {});
      };
      input.addEventListener('pointerdown', () => S.dragging.add(id));
      const end = () => {
        if (!S.dragging.has(id)) return;
        S.dragging.delete(id);
        flush();
      };
      window.addEventListener('pointerup', end);
      window.addEventListener('pointercancel', end);
      input.addEventListener('input', () => {
        if (S.active) return;
        const raw = Number(input.value);
        if (!Number.isFinite(raw)) return;
        const v = round(raw);
        pending = v;
        label.textContent = fmt(v);
        clearTimeout(timer);
        timer = setTimeout(flush, 120);
      });
      input.addEventListener('change', () => {
        if (S.active) return;
        const raw = Number(input.value);
        if (!Number.isFinite(raw)) return;
        pending = undefined;
        clearTimeout(timer);
        timer = 0;
        saveConfig({ [key]: round(raw) }, key).catch(() => {});
      });
    }
    bindSlider('targetSize', 'targetSize', (v) => `${Math.round(v)} px`, (v) => Math.round(v));
    bindSlider('speed', 'speed', (v) => `${v.toFixed(1)}×`, (v) => Math.round(v * 100) / 100);
    bindSlider('targetDiameterCm', 'targetDiameterCm', (v) => `${v.toFixed(1)} cm`, (v) => Math.round(v * 2) / 2);

    // 开关
    document.querySelectorAll('.toggle-row').forEach((row) => {
      row.addEventListener('click', () => {
        if (S.active) return;
        const key = row.dataset.key;
        saveConfig({ [key]: !(S.config && S.config[key]) }, key).catch(() => {});
      });
    });

    // 清空历史：二次确认，6 秒后自动取消
    const btnClear = $('clear');
    const boxConfirm = $('clear-confirm');
    const disarm = () => {
      clearTimeout(S.clearTimer);
      btnClear.hidden = false;
      boxConfirm.hidden = true;
    };
    const arm = () => {
      btnClear.hidden = true;
      boxConfirm.hidden = false;
      clearTimeout(S.clearTimer);
      S.clearTimer = setTimeout(disarm, 6000);
    };
    btnClear.addEventListener('click', () => {
      if (!S.history.length) { toast('没有可清空的历史'); return; }
      arm();
    });
    $('clear-no').addEventListener('click', disarm);
    $('clear-yes').addEventListener('click', () => {
      disarm();
      Promise.resolve()
        .then(() => api.clearHistory())
        .then(() => refreshHistory())
        .then(() => toast('历史已清空'))
        .catch((e) => {
          logErr('clearHistory', e);
          toast('清空失败');
        });
    });

    // 底部
    $('hide').addEventListener('click', () => {
      Promise.resolve().then(() => api.hidePanel()).catch((e) => logErr('hidePanel', e));
    });
    $('quit').addEventListener('click', () => {
      Promise.resolve().then(() => api.quit()).catch((e) => logErr('quit', e));
    });
  }

  init();
})();
