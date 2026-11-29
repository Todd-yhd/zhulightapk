# zhulightApk 品牌图标包

自绘，无第三方素材，商用无授权风险。生成脚本：`brand/make_logo.py`（Python + Pillow，4 倍超采样后降采样）。

![预览](brand-sheet.png)

## 设计说明

| 元素 | 取值 | 理由 |
|---|---|---|
| 主体字形 | 粗体 Z（上横 + 斜带 + 下横，三个多边形并集） | `zhulight` 的首字母；Z 的斜笔天然指向「启动/冲刺」 |
| Z 渐变 | `#A8FCFF` → `#38E0FF` → `#2296FF` | 青→蓝，对应「light（光）」的冷光感，也和 Android 生态的绿色系区分开 |
| 外发光 | 主青 `#38E0FF`，模糊半径 2.2%，仅在磁贴内部 | 让 Z 像自己发光，不是贴上去的 |
| 磁贴底色 | `#162236` → `#080D16`，135° 对角 | 深色底衬托冷光，任务栏/浅色桌面上都有足够对比 |
| 圆角 | 边长 23.5% | 接近 iOS 超椭圆观感，Windows 图标框里不显方 |
| 内描边 | 白色 18% 不透明，宽 0.45% | 玻璃质感，同时防止深色底贴深色壁纸时边界消失 |

## 文件用途

```
png/logo-1024.png   文档、商店素材、README 头图
png/logo-512.png    Electron 主窗口图标（src/ui/assets/logo.png）
png/logo-256.png    关于页、状态页大图标
png/logo-128.png    应用窗口图标（shell.html 兜底图）
png/logo-64/48/32/16.png   列表/头像等小尺寸
win/appicon.ico     Windows exe 图标，内含 16/20/24/32/40/48/64/128/256
                   → 对应原项目 src/ui/assets/appicon.ico
tray/tray-16/20/24/32.png  系统托盘
                   → 对应原项目 src/ui/assets/tray-*.png
lockup/lockup-light.png     深色背景用（启动图、状态页标题栏）
lockup/lockup-dark.png      浅色背景用（README、About、文档）
```

## 小尺寸处理原则

16px 下只有 256 个像素，任何渐变、发光、内描边都会糊成一团白块。所以托盘图标是**另一套设计**：

- 纯色深底 `#0D141F`，无渐变
- 单色青 `#96F5FF` 的 Z，无 halo、无高光
- Z 向内收 16%（`shrink=1.16`），四周留呼吸区

`logo-16.png` 保持完整主标（用于文件列表），`tray-16.png` 是简化版（用于任务栏）。

## 重新生成

```powershell
python brand/make_logo.py
```

改色只需改脚本顶部常量：`CY_TOP` / `CY_MID` / `CY_BOT` / `BG_IN` / `BG_OUT` / `RADIUS_RATIO`。
改字形比例改 `z_polygon()` 里的 `X0/X1/YT0/YT1/YB0/YB1/H`。

## 换用须知

原 ApkStart 的 `build/render-logo.js` 依赖 `build/logo.html`（用 Chromium 离屏渲染文字）和 `src/core/shortcut.js` 的 `pngToIco`。本项目改为 Python 直出，理由：

1. 不依赖 Electron 就能出图，图标更新不用碰构建链；
2. ICO 多尺寸由 Pillow 一次写入，比「渲染 1024 再缩」更容易控制每个尺寸的观感；
3. 纯 HTML/CSS 画几何图形受字体与渲染差异影响，跨机器不一致。
