# AimDesk — 运行在桌面壁纸层的 FPS 准心训练器

Windows 11 · Electron。透明窗口挂在桌面 **WorkerW 层**（图标之下、壁纸之上），直接在你现有的壁纸（包括 Wallpaper Engine）上绘制目标；鼠标输入由主进程在后台读取。

## 运行

```powershell
cd F:\大肥鱼\aim-desk
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue   # 在某些宿主终端里必须先清掉，否则 Electron 会退化成纯 Node
pnpm start             # 正常模式（托盘驻留 + 控制面板）
pnpm run selftest      # 自检：挂载 → 截图 → 8 秒会话 → 结果 → 退出（截图在 .selftest/）
pnpm start -- --dev    # 开发模式：壁纸页当普通窗口打开，鼠标走 DOM 事件（空格键开始/中止）
node_modules\.bin\electron.cmd scripts/smoke.js --dev   # 集成冒烟：面板点开始 → 注入鼠标 → 一局结束 → 检查历史/状态/截图
```

| 热键 | 作用 |
|---|---|
| `Ctrl+Alt+Q` | 开始 / 结束一局 |
| `Ctrl+Alt+I` | 打开 / 显示控制面板 |
| `Ctrl+Alt+X` | 老板键：立即结束并隐藏训练层与面板 |
| `Esc` | **训练中**立即结束并隐藏（只在训练期间接管 Esc） |

## 两种显示层（面板里切换）

| | 悬浮（摸鱼） | 壁纸 |
|---|---|---|
| 位置 | 置顶透明窗口，盖在任何软件之上（独占全屏的游戏 / 视频除外） | 桌面 WorkerW 层，图标之下、壁纸之上 |
| 视觉 | 无暗底、无 HUD、无准心、静音；目标是红色实心圆点（直径按厘米设定，主进程换算像素），右上角小秒表，结果为右下角 2.5s 小 toast | 暗底 + HUD + 结果卡片 |
| 点击 | 平时点击穿透；**训练中悬浮层接管鼠标**，下面的软件收不到任何点击 | 后台轮询，光标在桌面上才计入 |
| 防截屏 | `setContentProtection(true)`：截图 / 录屏 / 屏幕共享里看不到 | 无 |
| 注意 | `setContentProtection` 必须在 `showInactive()` **之后**调用，否则被 Electron 重置 | 训练前 `Win+D` |

训练显示器在面板"显示层"卡片里选择（`config.displayId`）。

## 调试 / 验证脚本

| 脚本 | 用途 |
|---|---|
| `scripts/smoke.js --dev` | 集成冒烟（独立 userData） |
| `scripts/live-capture.ps1 [-Opaque]` | 壁纸层真实屏幕截图验证（会切换桌面） |
| `scripts/overlay-capture.ps1 [-Shield] [-Secondary]` | 悬浮层真实屏幕截图验证（不切桌面） |
| `scripts/desktop-dump.js` | 导出 Progman / WorkerW 窗口树、样式、cloaked 状态 |
| `scripts/red-test*.ps1`、`affinity-test.js` | 桌面层合成 / 防截屏的最小对照实验 |

开始训练前先 `Win+D` 回到桌面；只有光标下方的窗口是桌面时，点击才会计入。

## 目录

| 文件 | 归属 | 说明 |
|---|---|---|
| `main.js` | A | 窗口、会话状态机、热键、托盘、看门狗、鼠标轮询、IPC |
| `lib/win32.js` | A | koffi 绑定：WorkerW 挂载、图标隐藏、光标读取、窗口矩形 |
| `lib/store.js` | A → C 扩展 | config + history 的 JSON 存储 |
| `preload.js` | A（契约） | `window.aimDesk`，唯一的 IPC 入口 |
| `renderer/wallpaper.html` + `renderer/chain-test.js` + `renderer/game/*.js` | B | 游戏核心：状态机、三模式、HUD、特效、音效（入口文件沿用旧名） |
| `renderer/panel.html/.css/.js` | C | 控制面板：模式 / 设置 / 成绩 / 趋势图 / 历史 |
| `scripts/smoke.js` | D | 集成冒烟测试（独立 userData，不碰单实例锁） |
| `scripts/diag-setparent.js` | 诊断 | `node scripts/diag-setparent.js` 验证本机能否挂载 WorkerW |

## IPC 契约（`window.aimDesk`）

```js
// 事件（返回取消订阅函数）
onSession(cb)  // {type:'start'|'stop', mode, config, cursor:{x,y}}
onInput(cb)    // {type:'move'|'down'|'up', x, y, t}
onConfig(cb)   // config
onState(cb)    // {active, mode}
onResult(cb)   // result
// 调用（Promise）
start() stop() getConfig() setConfig(patch) submitResult(result)
getHistory() clearHistory() openPanel() hidePanel() quit() log(...args)
reportViewport({w, h, dpr})   // 壁纸页在 resize 时上报，主进程据此映射鼠标坐标
```

```js
// config（lib/store.js 中 sanitize）
{ mode:'flick'|'reaction'|'tracking', layer:'overlay'|'wallpaper', displayId:0, duration:60,
  targetSize:28, targetDiameterCm:1.5, speed:1, hideIcons:true, sound:true }
// 悬浮模式下主进程在 session.config 里额外写入 targetDiameterPx，并把 targetSize 设为半径（厘米 × 显示器 px/cm）
// getDisplays() → [{ id, label, primary, width, height }]
// result（B 包提交）
{ mode, duration, hits, shots, accuracy, avgTtk, medianTtk, avgRt, bestRt, early, onTargetPct, score, at }
```

**坐标系**：全部为**物理像素**（已强制 1 倍缩放，`devicePixelRatio === 1`），原点 = 主显示器左上角，`innerWidth × innerHeight` = 主显示器分辨率。

## A 包踩过的坑（B / C 不用再踩）

- **最重要**：跨进程挂到桌面层后，窗口必须在挂载后调用 `SetLayeredWindowAttributes` + `WS_EX_LAYERED`（`win32.makeLayered`），否则 DWM 根本不合成它 —— `capturePage` 一切正常、心跳 75fps、Z 序在顶端，但**屏幕上一个像素都没有**。验证只能靠屏幕截图（`scripts/live-capture.ps1`），`capturePage` 不可信。
- 往桌面层加的普通 GDI 子窗口（无 LAYERED）同样不会被合成，别用它做探针。
- `GetParent` / `IsChild` 对跨进程挂载的窗口**不可靠**（返回 0），判定挂载状态必须枚举父窗口的子窗口。
- 挂到 WorkerW 后 `SetWindowPos` 的坐标是**父客户区坐标**，原点 = 虚拟屏幕左上角（不是主屏左上角）。
- Electron 会把 `resizable:false` 的窗口钳到工作区尺寸，壁纸窗口必须 `resizable:true`（frameless 下用户无法拖边框）。
- 挂载后 Chromium 误判窗口所在显示器 → `force-device-scale-factor=1`。
- 不要动 Z 序（`HWND_TOP` 会和兄弟窗口的线程同步）；新子窗口默认就在顶端。
- 渲染进程 / preload 的 `process.argv` 里没有 `--dev`，dev 标记要通过 `webPreferences.additionalArguments` 传进去。
- `dispatchEvent` 合成的鼠标事件到不了 preload 的隔离世界监听器；自动化测试用 `webContents.sendInputEvent`。
- 主进程未捕获异常默认弹模态框会把托盘程序卡死，已改为记日志。
- 静止的光标不发 move 事件，主进程每 100ms 补一次心跳，跟枪模式据此区分"静止"与"不在桌面"。
- 前台是全屏远程桌面（mstsc）时，系统热键可能被它截走（ESC / Ctrl+Alt+Q 不灵）。

## result 字段单位

`accuracy` 为 0–1 比值，`onTargetPct` 为 0–100 百分数，`avgTtk / medianTtk / avgRt / bestRt` 为整数毫秒，`score` 各模式量级不同（flick 约数百，reaction 约数百，tracking 0–1000）。

## 尚未验证（需要真人操作）

- 真实鼠标在桌面上移动 / 点击是否计入（逻辑与采样已验证，但没有真人点击过）
- `hideIcons` 开关在真实一局中的隐藏 / 恢复
- Explorer 重启后的自动重建
