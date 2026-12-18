<div align="center">
  <img src="assets/logo.svg" alt="Sidecar Studio Logo" width="96" height="96" />
  <h1>Sidecar Studio</h1>
  <p><strong>把文档工作台装进 Google Antigravity 全局侧边栏</strong></p>
  <p>
    <a href="https://github.com/burnerous/antigravity-sidecar-studio/releases/latest">
      <img src="https://img.shields.io/badge/Release-v1.6.7-3b82f6?style=flat-square" alt="Release" />
    </a>
    <a href="./LICENSE">
      <img src="https://img.shields.io/badge/License-MIT-10b981?style=flat-square" alt="MIT License" />
    </a>
    <img src="https://img.shields.io/badge/Node-%3E%3D20.0.0-14b8a6?style=flat-square" alt="Node >= 20" />
    <img src="https://img.shields.io/badge/Runtime-100%25%20Offline-6366f1?style=flat-square" alt="100% Offline" />
  </p>
  <p>
    <strong>简体中文</strong> · <a href="./README.en.md">English</a>
  </p>
  <p>
    <a href="#界面预览">界面预览</a> ·
    <a href="#核心功能">核心功能</a> ·
    <a href="#快速安装">快速安装</a> ·
    <a href="#跨平台与引擎兼容矩阵">兼容矩阵</a> ·
    <a href="#问题反馈">问题反馈</a> ·
    <a href="./CHANGELOG.md">更新日志</a> ·
    <a href="https://www.bilibili.com/video/BV1SWyhzAE55/">演示视频</a>
  </p>
</div>

**Sidecar Studio**（`antigravity-sidecar-studio`）是面向 Google Antigravity 的离线侧边栏工作台插件（`SIDECAR_UI_ENTRYPOINT_AUX_PANE`），在一个面板内集成工作区文件树、多格式文档预览与编辑、划词引用联动 AI 以及只读对话轨迹查看器。

> **English Documentation**: Looking for the full English guide? See **[README.en.md](./README.en.md)** and **[CHANGELOG.en.md](./CHANGELOG.en.md)**, or download the prebuilt offline archive from [GitHub Releases](https://github.com/burnerous/antigravity-sidecar-studio/releases/latest).

## 界面预览

演示视频：[Antigravity 侧边栏增强插件「Sidecar Studio」](https://www.bilibili.com/video/BV1SWyhzAE55/)（Bilibili · `BV1SWyhzAE55` · UP 主 `Lu0H1N`）

| 三合一工作台（对话 / 文件树 / 文档） | MP4 视频原生预览（倍速 / 快捷键 / 引用时间点） |
| :---: | :---: |
| ![三合一工作台](docs/images/preview-workbench.png) | ![MP4 视频原生预览](docs/images/preview-video.png) |

| 划词与选表引用发给 AI | 只读对话轨迹与变更溯源 |
| :---: | :---: |
| ![划词引用发给AI](docs/images/preview-ai-quote.png) | ![对话轨迹查看器](docs/images/preview-trajectory.png) |

## 核心功能

### 多格式离线预览与编辑

所有核心渲染与编辑引擎均打包在本地，不依赖外部 CDN。

- **Word (`.docx`)**：默认使用本地 `docx-preview` 与 `jszip` 保留原生排版和内嵌图片（禁用 `renderAltChunks` 并净化 DOM 与协议）；可切换 `mammoth` 精简阅读视图（含大纲），或调用本机 Word COM / LibreOffice 生成像素级 PDF 视图；支持正文与混排 Run 原位编辑并无损写回。
- **Excel / CSV (`.xlsx` / `.xls` / `.csv`)**：基于本地 SheetJS 解析与编辑，支持多工作表、合并单元格锚点保护、冻结表头与首列、实时搜索与列筛选、UTF-8 / GB18030 自动识别以及 CSV（RFC 4180）原样写回（`.xls` 为避免公式丢失默认只读）；选中单元格区域可直接转为 Markdown 表格引用发给 AI。
- **PowerPoint (`.pptx`)**：使用内置纯 JS OOXML 渲染器即时打开，支持文本框、表格与演讲者备注原位编辑写回；后台可调用本机 PowerPoint COM / LibreOffice 生成缓存 PDF，自动切换为像素级幻灯片视图。
- **PDF (`.pdf`)**：基于本地 `pdfjs-dist`（`isEvalSupported: false`，内置 `cmaps/` 与 `standard_fonts/`），支持按需懒渲染、离屏画布内存回收、翻页、缩放、目录大纲与文本层划词。
- **HTML (`.html`, `.htm`)** 支持单文件沙箱预览和源码查看。可写文件支持编辑和实时分栏预览。
- **Markdown 与代码**：支持 Markdown「预览直编」（点击任意渲染区块原地编辑、直接勾选任务清单复选框、双击排版预览进入编辑、内置快捷格式条与跨块键盘导航，未改区块及表格/代码块字节无损保留）与离线 KaTeX 数学公式渲染（`$...$` / `$$...$$` / `\(...\)` / `\[...\]`，划词引用自动还原原始 LaTeX），同时提供源码编辑、双栏预览与自动换行。
- **图片标注与编辑**：独立三层非破坏性画布与底部悬浮工具栏，支持画笔、矩形、椭圆、箭头、文字、马赛克、`#1/#2` 区域评论图钉、标注/像素双模式擦除、8 手柄裁剪/等比缩放/90° 旋转翻转与撤销重做；支持覆盖原图、另存副本、复制剪贴板，或将标注图保存至同目录并携带坐标批注发给 AI（支持工作区与当前会话产物目录）。
- **MP4 视频预览**：通过本地 HTTP Byte-Range 接口（`/api/file/stream`，支持 `200`/`206`/`416` 分片拖拽与大文件流式读取）驱动原生 HTML5 `<video>` 播放，支持倍速（`0.5x`–`2x`）、循环、静音、分辨率/时长/体积显示、快捷键（`Space` 播放/暂停、`←`/`→` 快退/快进 5 秒、`M` 静音）、切换标签状态恢复、一键引用时间点发给 AI，以及不兼容编码（如 HEVC/H.265）提示。

### 工作区文件树与对话联动

- **项目文件树**：通过 `window.sidecar.getWorkspaceUris()` 与 `onWorkspaceChange()` 自动同步单根或多根工作区；支持侧滑展开收起、目录懒加载、模糊搜索（拦截符号链接越界与循环）、忽略目录切换、监听断线自动重连、原生 `fileView` 打开，以及路径快捷复制与发送。
- **产出标签与文件追踪**：自动汇总对话产出文档并生成顶部可关闭标签栏，支持已打开标签速查过滤、鼠标中键关闭、右键菜单（定位文件 / 关闭其他 / 关闭右侧 / 关闭全部）及顶部「关闭全部」长按防误触确认；预览栏可一键定位当前文件至左侧目录树或在系统资源管理器中打开所在目录；已打开文件变更后 2 秒内自动刷新。
- **划词引用与待发批注**：划词或选表后可直接引用发送给 AI，也可先加入「待发批注」暂存篮，支持跨文档叠加多条记录、按工作区/会话隔离持久化、内联修改、一键合并发送，以及点击锚点胶囊直接跳回原文位置（源文件变更时自动提示）。
- **离线版本对比、文档溯源与命令面板**：内置纯 JS 离线 Diff 复核（支持合并/并排视图、行内词级高亮与单块引用给 AI）及脏编辑冲突防护；预览栏支持「溯源」查看文档关联轨迹并一键跳转/返回；支持 `Ctrl/Cmd+K` 命令面板、`Ctrl/Cmd+Shift+F` 作用域内容检索、Markdown 悬浮大纲与 `?` 快捷键速查。

### 只读对话轨迹查看器

- 严格只读解析 `<appDataDir>/brain/<conversationId>/.system_generated/logs/transcript.jsonl`，按宿主绑定会话隔离。
- 支持增量字节游标解析、`transcript_full.jsonl` 按需流式展开、筛选搜索，以及从轨迹中的文档路径一键跳转预览。

### 外观主题、语言与应用内更新

- **离线外观主题与界面语言**：顶栏右上角提供「外观与语言」切换面板，内置「原生默认」、「光学棱镜 · 自动（跟随宿主明暗）」及四套独立离线色板——深曜黑（`Obsidian Dark`）、暖炭灰（`Warm Charcoal`）、日光晶白（`Daylight Crystal`）和暖雪花石（`Warm Alabaster`），附带「减弱弹簧动效」开关（遵循系统 `prefers-reduced-motion` 设置），以及内置界面语言切换（`跟随系统 (Auto)` / `简体中文` / `English`，持久化于 `localStorage` 并在切换后自动重载）。
- **保真与持久化**：Word / PDF / PPT 纸面保持纯白 `#ffffff` 不偏色，Markdown、代码高亮极性、Excel 表格与轨迹卡片同步适配主题，长列表卡片禁用 `backdrop-filter` 以保障滚动性能；主题偏好通过 `<head>` 同步读取 `localStorage` 避免闪烁，并经 `GET/POST /api/ui/prefs` 原子写入 `ui-prefs.json`，跨端口、重启与升级均不丢失。
- **应用内更新中心**：顶栏内置检查更新入口，默认每 6 小时静默检查，支持查看 Markdown 更新日志、配置可选 HTTPS 镜像前缀、SHA-256 完整性校验、失败自动回滚与热重启重载，兼容离线整合包和干净 `main` 分支源码安装；也可在对话中让 AI 协助更新，或直接运行 `scripts/update.mjs`。

## 快速安装

### 环境要求

- **Node.js `>= 20.0.0`**（推荐 `>= 22`，可在终端执行 `node -v` 确认）
- **Google Antigravity IDE**（支持 `plugin.json` 与 `SIDECAR_UI_ENTRYPOINT_AUX_PANE`）

### 方式一：离线整合包（推荐）

离线整合包已预先打包全部纯 JS 离线前端依赖，跨 Windows / macOS / Linux 通用，解压即用，无需运行 `npm install`。

1. 前往 [Releases 页面](https://github.com/burnerous/antigravity-sidecar-studio/releases/latest) 下载 `antigravity-sidecar-studio-v1.6.7-offline.zip`。
2. 解压到 Antigravity 全局插件目录：
   - **Windows**：`%USERPROFILE%\.gemini\config\plugins\`
   - **macOS / Linux**：`~/.gemini/config/plugins/`
3. 确认解压后的目录仅有一层同名文件夹（切勿嵌套两层 `antigravity-sidecar-studio/antigravity-sidecar-studio/`）：
   ```text
   ~/.gemini/config/plugins/antigravity-sidecar-studio/
   ├── plugin.json        # 确保此层直接包含 plugin.json
   ├── assets/
   ├── rules/
   ├── skills/
   └── sidecars/
       └── studio/
           ├── node_modules/
           └── server.mjs
   ```
4. 也可直接使用下方命令行一键下载并解压：

   <details>
   <summary>展开一键命令行安装（Windows PowerShell / macOS & Linux Bash）</summary>

   **Windows (PowerShell)**

   ```powershell
   $pluginsDir = Join-Path $env:USERPROFILE ".gemini\config\plugins"
   New-Item -ItemType Directory -Force -Path $pluginsDir | Out-Null
   $zipPath = Join-Path $env:TEMP "antigravity-sidecar-studio-v1.6.7-offline.zip"
   Invoke-WebRequest -Uri "https://github.com/burnerous/antigravity-sidecar-studio/releases/latest/download/antigravity-sidecar-studio-v1.6.7-offline.zip" -OutFile $zipPath
   Expand-Archive -Path $zipPath -DestinationPath $pluginsDir -Force
   Remove-Item $zipPath -Force
   ```

   **macOS / Linux (Bash)**

   ```bash
   PLUGINS_DIR="$HOME/.gemini/config/plugins"
   mkdir -p "$PLUGINS_DIR"
   curl -fsSL -o /tmp/antigravity-sidecar-studio.zip \
     "https://github.com/burnerous/antigravity-sidecar-studio/releases/latest/download/antigravity-sidecar-studio-v1.6.7-offline.zip"
   unzip -oq /tmp/antigravity-sidecar-studio.zip -d "$PLUGINS_DIR"
   rm -f /tmp/antigravity-sidecar-studio.zip
   ```

   </details>

5. 打开或重启 Antigravity，在插件管理（`Customizations / Plugins`）中确认 `Sidecar Studio` 已启用。点击顶部辅助面板的 `+` 按钮，或点击对话中的 `sidecar://` 预览链接即可打开。

### 方式二：源码安装（开发者）

**Windows (PowerShell)**

```powershell
$pluginsDir = Join-Path $env:USERPROFILE ".gemini\config\plugins"
New-Item -ItemType Directory -Force -Path $pluginsDir | Out-Null
Set-Location $pluginsDir
git clone https://github.com/burnerous/antigravity-sidecar-studio.git
Set-Location ".\antigravity-sidecar-studio\sidecars\studio"
npm ci
npm test   # 可选：运行本地自测
```

**macOS / Linux (Bash)**

```bash
mkdir -p ~/.gemini/config/plugins && cd ~/.gemini/config/plugins
git clone https://github.com/burnerous/antigravity-sidecar-studio.git
cd antigravity-sidecar-studio/sidecars/studio
npm ci
npm test   # 可选：运行本地自测
```

> [!NOTE]
> `package.json` 中的 `xlsx@0.20.3` 直接拉取 SheetJS 官方安全修复包（`cdn.sheetjs.com`），切换 npm 镜像不会代理该地址。如果国内或内网环境下载 `xlsx` 较慢，建议直接使用方式一的离线整合包。

## 跨平台与引擎兼容矩阵

| 格式 | Windows（已安装 Microsoft Office） | Windows（无 Office）/ macOS / Linux（已安装 LibreOffice） | 无外部依赖兜底（全平台） |
| :--- | :--- | :--- | :--- |
| `.pptx` | 纯 JS 即时渲染 + PowerPoint COM PDF 缓存 + 原位编辑 | 纯 JS 即时渲染 + LibreOffice PDF 缓存 + 原位编辑 | 纯 JS OOXML 渲染 + 原位编辑 |
| `.docx` | `docx-preview` 原生排版/原位编辑 + `mammoth` + Word COM PDF | `docx-preview` 原生排版/原位编辑 + `mammoth` + LibreOffice PDF | `docx-preview` 原生排版/原位编辑 + `mammoth` |
| `.xlsx` / `.csv` | SheetJS 全功能预览 + `.xlsx` / `.csv` 原位写回 | 同左 | 同左 |
| `.pdf` / `.md` / 代码 | 本地 `pdf.js` / `marked` / `KaTeX` / `highlight.js`（全平台一致） | 同左 | 同左 |
| `.html` / `.htm` | 通过 `blob:` iframe 提供离线静态预览和源码查看 | 同左 | 同左 |
| `.png` / `.jpg` / `.webp` / `.svg` | 本地三层 Canvas 预览与标注编辑（全平台一致） | 同左 | 同左 |
| `.mp4` | 原生 HTML5 `<video>` + HTTP Range 流式传输（全平台一致） | 同左 | 同左 |

## 安全与架构

- **写入边界与原子保存**：`POST /api/file/save` 禁止写入 `brain/` 及工作区外路径（含符号链接越界检测），要求通过 `baseVersion` 内容摘要与 `baseMtimeMs` 乐观锁校验，并以同目录排他临时文件执行原子替换；文件被外部锁定时返回 HTTP `423`，不退化为不安全的原地覆写。
- **原始读取、流式传输与缓存隔离**：`/api/file/raw` 与 `/api/doc/cache-pdf` 强制设置 `Content-Disposition: attachment`、`X-Content-Type-Options: nosniff` 和 `Content-Security-Policy: default-src 'none'; sandbox`，并将 `.html` / `.htm` / `.svg` / `.xml` 降级为纯文本 MIME；`/api/file/stream` 严格校验路径白名单与 `.mp4` 扩展名，同样附带 `nosniff` 与沙箱 CSP；Office PDF 缓存按源文件路径权限重验授权。
- **HTML 预览隔离**。主页面的 `frame-src blob:` 只允许 Blob iframe，`object-src 'none'` 禁用嵌入式对象。默认静态预览严格离线，禁用脚本并阻止外链、本地引用资源和跨文档导航。仅为可信的本地 HTML 启用脚本，设置只在本次打开期间有效。启用后，沙箱、CSP 和浏览器 API 限制会约束网络访问。对不可信的活动脚本实施严格离线需要宿主提供网络隔离。
- **前端依赖安全**：`xlsx` 锁定至 SheetJS 官方版本 `0.20.3`（`cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`，修复 `CVE-2023-30533` 与 `CVE-2024-22363`）；`pdfjs-dist` 使用 `3.11.174` 以兼容离线非 ESM 打包，运行时强制开启 `isEvalSupported: false` 并配合无 `unsafe-eval` 的页面 CSP 缓解 `CVE-2024-4367`。
- **缓存目录**：Office 转换 PDF 缓存与任务临时目录位于宿主分配的 `ANTIGRAVITY_EXECUTABLE_DATA_DIR/cache/office-pdf/`。

## 常见问题

<details>
<summary>1. 安装后侧边栏不显示，或插件报错无法启动怎么办？</summary>

1. 检查目录层级：确认路径为 `.../.gemini/config/plugins/antigravity-sidecar-studio/plugin.json`，没有两层同名文件夹嵌套，且不存在冲突的旧版插件目录。
2. 检查 Node.js 版本：确认终端中 `node -v` 输出为 `>= 20.0.0`。
3. 检查依赖是否完整：通过 `git clone` 安装时，需进入 `sidecars/studio` 执行 `npm ci`；或改用 Releases 中的离线整合包。

</details>

<details>
<summary>2. 没有安装 Microsoft Office，还能使用吗？</summary>

可以。Microsoft Office（Windows）或 LibreOffice（macOS / Linux / 无 Office 的 Windows）仅用于在后台将 `.docx` 与 `.pptx` 转换为像素级 PDF 对比视图；未安装时，所有 Word、Excel、CSV、PPT、PDF 和 Markdown 均可通过内置纯 JS 引擎完全离线预览与原位编辑。

</details>

<details>
<summary>3. 运行 <code>npm test</code> 时为什么会探测宿主 <code>sidecar_sdk</code>？</summary>

运行在 Antigravity 宿主内时会自动挂载宿主自带的 `sidecar_sdk`；在独立终端执行 `npm test` 且当前目录未单独安装 `sidecar_sdk` 时，[server.mjs](sidecars/studio/server.mjs) 会按 `~/.gemini/antigravity/lib/node_modules/sidecar_sdk/index.mjs` 探测本机宿主随附的 SDK。

</details>

<details>
<summary>4. 如何更新或卸载？</summary>

- **应用内更新（推荐）**：点击 Sidecar Studio 顶栏右上角的「检查更新」查看日志并一键升级重启；也可在 Antigravity 对话中发送「帮我检查并更新 Sidecar Studio」，或在终端运行 `node ~/.gemini/config/plugins/antigravity-sidecar-studio/sidecars/studio/scripts/update.mjs --apply`。
- **手动更新**：源码安装可在仓库根目录执行 `git pull`，依赖有变动时进入 `sidecars/studio` 执行 `npm ci`；离线包安装直接下载新版压缩包覆盖解压即可。
- **卸载**：在 Antigravity 插件管理中禁用或移除插件，再删除 `~/.gemini/config/plugins/antigravity-sidecar-studio` 目录。

</details>

## 问题反馈

使用过程中遇到预览异常、编辑报错或安装问题，欢迎通过 GitHub Issues 反馈（提交前建议先查看上方 [常见问题](#常见问题) 或检索是否已有同类 Issue）：

- **反馈通道**：[提交 Bug 反馈](https://github.com/burnerous/antigravity-sidecar-studio/issues/new?template=bug_report.yml) · [提交功能建议](https://github.com/burnerous/antigravity-sidecar-studio/issues/new?template=feature_request.yml) · [浏览已有 Issues](https://github.com/burnerous/antigravity-sidecar-studio/issues)
- **最快提供环境信息**：在 Sidecar Studio 右上角打开 **「更新与反馈」** 弹窗，点击 **「复制诊断信息」** 即可一键生成脱敏后的运行环境摘要（自动剔除本机路径、文件名与操作系统用户名），直接粘贴到 Bug 表单即可。
- **无法启动时排查**：若面板本身无法加载，可在终端运行 `npm --prefix sidecars/studio test` 并附上结果，或粘贴 Antigravity 开发者工具 Console 中的报错片段；上传截图或最小复现样例前请先对敏感内容打码脱敏。

## 开源协议与作者

- **作者**：Lu0H1N（GitHub：[@burnerous](https://github.com/burnerous) · Bilibili：`Lu0H1N`）
- **许可证**：基于 [MIT License](./LICENSE) 开源，欢迎提交 [Issue](https://github.com/burnerous/antigravity-sidecar-studio/issues) 与 [Pull Request](https://github.com/burnerous/antigravity-sidecar-studio/pulls)。
