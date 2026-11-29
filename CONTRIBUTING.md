# 贡献指南

感谢愿意帮 zhulightApk 变得更好。这个项目体量不大，改起来不难，但有几条硬约定请先看一眼。

---

## 一、开发环境

| 项 | 版本 |
|---|---|
| Node.js | ≥ 20 |
| Electron | 33.x（`devDependencies` 已锁） |
| 系统 | Windows 10 / 11 x64（项目只支持 Windows） |

```bat
cd app
npm install          :: 或 pnpm install
npm start            :: electron .
npm run dev          :: electron . --dev
```

> **重要**：启动前确认环境变量 `ELECTRON_RUN_AS_NODE` 为空。
> 它一旦被设成 1，`electron.exe` 会退化成纯 Node 进程，界面起不来，报的错还很难懂。

开发模式（`electron .`）**不是便携模式**：`process.execPath` 指向 `node_modules\electron\dist\electron.exe`，
无法当便携根，所以开发时数据仍写 `%APPDATA%\zhulightapk`。只有打包版才真正把数据放进 `data\`。

## 二、提交前必跑

```bat
cd app
npm run check:license    :: MIT 归属与分发合规
npm run check:wiring     :: require 路径 / IPC / preload / DOM id 一致性
npm run plugins:check    :: 插件 JSON schema 校验
npm run plugins:selftest :: 插件匹配逻辑自测
```

另外建议对改动的 JS 跑 `node --check`：

```bat
node --check src/main.js
```

改动涉及核心引擎时，请在 PR 说明里写清楚**你实测了什么**（哪台机器、什么显卡、跑到了哪个阶段）。
本项目的惯例是：没实测过的结论不写成「已验证」。

## 三、代码约定

- **中文注释**：解释「为什么这么做」，不解释「这行代码在干什么」；
- **零第三方依赖**：除原生 lzma 解压外，尽量用手写实现，不要为了省事引包；
- **错误必须归因**：每个失败路径都要落到具体错误码（见 `src/core/errcodes.js`），不要抛裸 `Error` 让上层显示 `UNKNOWN`；
- **日志**：写 `data\logs\app.log`，格式 `ISO时间 事件 说明`，不要用 `console.log` 当日志（打包后看不见）；
- **不要假设 asar**：打包是 `asar: false`，窗口代理需要真实的 `.ps1` 路径；新代码不要依赖 `app.asar` 布局；
- **路径要能便携**：不要硬编码 `%APPDATA%`，统一走 `store.DATA_DIR` / `store.INSTALL_ROOT`。

## 四、贡献插件

插件比改代码更受欢迎，因为不用动引擎就能适配新机器：

1. 按 [docs/PLUGIN-SPEC.md](docs/PLUGIN-SPEC.md) 写 JSON；
2. `npm run plugins:check` 通过；
3. 在 PR 里说明 **match 条件、目标机器、实测结果**（例如「AMD 760M 核显 + 驱动 24.x，加 `-feature -Vulkan` 后不再闪退」）。

如果是针对某款游戏的按键映射，放到 `plugins/keymaps/` 或作为独立插件提交均可。

## 五、不要提交的东西

`.gitignore` 已经挡掉了这些，但手动 `git add` / 添加文件时也请绕开：

- `node_modules/`
- `app/dist/`（打包产物，几百 MB）
- `_src/`（上游源码副本，仅本地参考）
- `data/`、`*.log`（运行期数据）
- `test-plugins/`（本地测试样例）

## 六、许可

本项目以 **MIT License** 发布，版权声明为 `Copyright (c) 2026 ApkStart contributors`。

提交 PR 即表示你同意你的贡献以同样的 MIT 许可发布，并保留上游的版权与许可声明。
**不要移除或替换** `LICENSE`、`NOTICE.md`、界面里的「基于 ApkStart · MIT」入口。

## 七、报告问题

提 issue 时请附上：

```bat
zhulightApk.exe --diagnose
```

生成的报告在 `data\logs\diagnostic-*.txt`，包含系统版本、虚拟化状态、显卡、运行时状态和最近日志，比截图有用得多。
