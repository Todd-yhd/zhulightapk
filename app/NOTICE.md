# 许可与归属

zhulightApk 是对 **ApkStart** 的裁剪与重做，基于其 MIT 许可发布。

---

## 上游项目

| 项 | 内容 |
|---|---|
| 项目 | ApkStart |
| 地址 | https://github.com/RoutineMiku/apkstart |
| 作者 | RoutineMiku 与 ApkStart contributors |
| 许可 | MIT License |
| 版权 | Copyright (c) 2026 ApkStart contributors |

完整的 MIT 许可原文见本目录下的 [`LICENSE`](LICENSE)。

---

## 本项目的修改

zhulightApk 并非从零编写，而是在 ApkStart v0.6.4 的基础上：

- **删除**了原版的应用管理系统（应用列表、九类设置页、内置手册、多语言）
- **删除**了应用级窗口体验（每应用独立壳窗口、SetWindowOpto 嵌入、屏幕方向记忆）
- **删除**了在线更新、多源测速、增量更新、兼容补丁 JSON
- **重写**了主进程与界面（轻量状态页）
- **新增**了插件体系、按键映射编辑器、拖放安装
- **保留**了 Android 引擎层（emulator / provision / adb / userdata / doctor）与输入映射

原版 `src/` 约 23,346 行，其中引擎与输入相关的约 8,000 行被保留。

---

## MIT 合规说明

MIT 许可要求：

> The above copyright notice and this permission notice shall be included in all
> copies or substantial portions of the Software.

因此进行以下处理：

1. **`LICENSE` 文件原样保留**，版权行是 `Copyright (c) 2026 ApkStart contributors`，
   未替换为任何其他名字。
2. **分发时必须随身携带**：打包脚本与 `electron-builder.yml` 都把 `LICENSE`
   列在 `files` 白名单里。
3. **界面上可见**：状态页底部与「关于」区显示上游项目名、作者、许可类型。
4. **`package.json` 保留上游归属**：`contributors` 字段记录 ApkStart contributors，
   `license` 为 `MIT`。
5. **源码文件头**：保留下来的引擎文件保留了原有的文件级注释与作者信息。

---

## 第三方组件

| 组件 | 许可 | 用途 |
|---|---|---|
| Electron | MIT | 应用外壳 |
| @napi-rs/lzma | MIT | 解压 `.xz` 系统镜像 |
| Android Emulator | Google SDK License | 运行时引擎（由用户首次启动时从官方源下载，不随本项目分发） |
| Android 系统镜像 | Google SDK License / AOSP | 同上 |
| AOSP 拼音输入法（PinyinIME.apk） | Apache-2.0 | 内置中文输入法 |

**注意**：本项目不分发 Android 系统镜像、QEMU 二进制或 Google 组件。这些由用户在
首次启动时从 Google 官方源下载，遵循各自的许可协议。

---

## 保留原版权声明的要求（给二次修改者）

如果你基于本项目继续修改并分发，请同样：

- 保留 `LICENSE` 文件与其中的 `Copyright (c) 2026 ApkStart contributors`
- 在界面上保留上游归属
- 不要移除源码中已有的版权注释

MIT 许可允许商用、修改、闭源分发，唯一义务就是**保留版权声明与许可全文**。