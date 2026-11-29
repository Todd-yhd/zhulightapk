# zhulightApk 宣传动画

一个**自包含的单文件 HTML** 动画，Chrome 打开即自动循环播放，可直接录屏。
另附一份录好的 **MP4**（1920×1080 / 30fps / 34 秒 / 1.5 MB）。

## 成品

| 文件 | 说明 |
|---|---|
| `zhulightApk-promo.html` | 1.5 MB 自包含 HTML，**离线可播**，可自己录屏 |
| `zhulightApk-promo.mp4` | 1920×1080 / 30fps / 34 秒 / H.264 / 1.5 MB |

## 怎么用

```powershell
# 推荐：全屏播放（无地址栏/标签栏，画面只有动画）
& 'C:\Program Files\Google\Chrome\Application\chrome.exe' --kiosk --window-size=1536,960 `
   --user-data-dir="$env:TEMP\zhl_chrome_promo" `
   "file:///D:/zhulightapk/promo/zhulightApk-promo.html"
```

也可以直接双击 `zhulightApk-promo.html`，或拖进 Chrome。

- **画面尺寸自适应**：逻辑画布 1600×900，按视口等比缩放并居中，
  1920×1080 / 1536×960 / 2560×1440 / 1366×768 / 1280×1024 都在正中心（见 `verify/`）。
- **时长** 33.5 秒，5 幕，到点自动从头循环。
- **离线可用**：logo 与所有截图以 base64 内嵌，无任何外部请求。

## 分镜

| 时间 | 幕 | 内容 |
|---|---|---|
| 0–4.5s | 1 | 封面：logo + 标题 + 三个卖点标签 |
| 4.5–13.5s | 2 | **真实状态页**四连：环境检查 → 启动引擎 → 正在开机 → 已就绪 |
| 13.5–20.5s | 3 | **真 Android 14 桌面**（真机截图）+ 两侧说明 |
| 20.5–27.5s | 4 | 三张特性卡 + 四个真实数据 |
| 27.5–33.5s | 5 | 结尾：免费 · 开源 · MIT + GitHub 地址 |

## 素材全部是真的

没有一处是画出来的假界面。

### 状态页截图（`assets/need-setup.png` 等）

渲染自 **`app/src/ui/status.html` 源码原件**——`status.html` / `status.css` / `status.js`
一字未改地复制到 `promo/render/`，只注入了一个 `mock-api.js` 提供状态快照。

- UI：源码原件，像素级真实
- 数据：真实运行 zhulightApk v0.1.0 采集（`portable=1`、状态 `need-setup`、错误码 `E2402`）
- 唯一改写：数据目录从 `C:\Users\<用户名>\...\data` 改成 `<程序目录>\data`
  （便携模式的通用写法，避免把个人路径放进宣传素材）

重新生成：

```powershell
cd promo\render
node render-all.js
```

### Android 截图（`assets/android-home.png`）

**真机实拍**，不是模拟：

- 用上游 ApkStart v0.6.5 的运行时整包（`ApkStart-runtime-v0.6.5.zip`）解压到 `data\runtime`
- 真实启动 Android Emulator 37.4.2.0，设备 `emulator-5554`
- `adb exec-out screencap -p` 抓原生分辨率 **720×1280**
- 实测：Android 14（`ro.build.version.release` = 14）、density 320、Nexus Launcher

### 动画里的数字

| 数字 | 出处 |
|---|---|
| Android 14 | `adb shell getprop ro.build.version.release` |
| 720 × 1280 | `adb shell wm size` |
| density 320 | `adb shell wm density` |
| 11 个状态机状态 | `src/core/engine.js` 状态枚举 |
| 47 个具名错误码 | `src/core/errcodes.js` |
| 222 个预装包 | `adb shell pm list packages` 实测 |
| 0 个第三方依赖 | `package.json`（除 `@napi-rs/lzma` 外无其它运行时依赖） |

## 目录

```
promo/
├─ zhulightApk-promo.html     ← 成品（1.5 MB，自包含，直接打开）
├─ assets/                     ← 内嵌用的真实素材原图
│  ├─ need-setup.png / starting.png / booting.png / ready.png
│  └─ android-home.png
├─ render/                     ← 状态页渲染器（源码原件 + mock API）
│  ├─ status.html / status.css / status.js   ← 从 app/src/ui 原样复制
│  ├─ mock-api.js                            ← 状态快照注入层
│  ├─ render-all.js                          ← 批量渲染脚本
│  └─ out/                                   ← 渲染输出
├─ verify/                     ← 校验截图（逐幕 + 多分辨率 + MP4 抽帧）
├─ zhulightApk-promo.mp4       ← 录好的成品视频
├─ inject.js                   ← 把 assets 图片注入 HTML
├─ cdp-check.js                ← 逐幕截图校验（CDP 控时）
├─ res-check.js                ← 多分辨率居中校验
└─ record.js                   ← 逐帧录制 + ffmpeg 合成 MP4
```

## 重新生成完整流程

```powershell
# 1. 重新注入图片到 HTML（改过 HTML 样式后要重跑）
node promo\inject.js

# 2. 逐幕校验
node promo\cdp-check.js        # 输出到 promo\verify\

# 3. 多分辨率居中校验
node promo\res-check.js

# 4. 重新录制 MP4（需要 ffmpeg）
node promo\record.js
```

`record.js` 的做法：CDP 逐帧 `__seekTo(t)` + `Page.captureScreenshot`，
再交给 ffmpeg 合成。这样每一帧都精确落在时间轴上，不受机器卡顿影响。
需要 ffmpeg（本机用的是 `D:\ffmpeg\ffmpeg-9.1-essentials_build\bin\ffmpeg.exe`）。

## 已知取舍

- 状态页四张图里的「磁盘剩余 62.1 GB」是当时实测值，不是动态数据。
- 动画里没放「拖 APK 安装」的过程演示——那需要录制真人操作，
  真机截图已足够说明「拖进来就能装」这件事。
- 窗口标题栏、任务栏等系统元素没有出现（截图走 `PrintWindow` / `adb screencap`，
  只取程序自身画面）。
