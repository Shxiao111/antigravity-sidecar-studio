# 更新日志

**简体中文** · [English](./CHANGELOG.en.md) · [返回 README](./README.md) · [GitHub Releases](https://github.com/burnerous/antigravity-sidecar-studio/releases)

本文件记录 Sidecar Studio（`antigravity-sidecar-studio`）所有正式版本的主要变更。各版本离线整合包与 SHA-256 校验信息请前往对应的 [GitHub Releases](https://github.com/burnerous/antigravity-sidecar-studio/releases) 页面获取。

## [v1.6.7](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.6.7) (2026-12-18)

- **非 UTF-8 写入防护与换行/BOM 无损往返**：
  - **严格 UTF-8 校验与只读降级**：后端 `GET /api/file/read` 与 `POST /api/file/save` 新增严格 UTF-8 校验（`encoding === 'utf8'` 时若目标文件为非 UTF-8 编码或超过 128 MiB，返回 HTTP `422` / `UNSUPPORTED_ENCODING`）；前端对非 UTF-8 文本/Markdown 文件自动降级为只读预览并展示中英双语横幅提示（`text.unsupportedEncoding`），防止误保存损坏原文件。
  - **无损行尾与 BOM 往返**：`text-viewer.js` 与 `diff-review.js` 在编辑、保存与差异对比全链路中完整保留原始 `CRLF` / `LF` / `CR` 换行符与 UTF-8 BOM。
- **文本编辑器状态同步与随机压力验证**：
  - 修复前后端编辑与撤销/重做状态同步问题，并通过上万次随机编辑及撤销/重做压力测试验证。
- **Markdown 分屏生命周期加固与本地图片刷新**：
  - **分屏内存与 O(1) 引用回收**：修复分屏高频重绘导致的 `mountedEntries` 累积与已退役 `blob:` URL 滞留，并以 O(1) 引用计数替代批量恢复时的全量 `document.images` / 缓存扫描。
  - **自动增量失效与手动刷新**：接入 `WorkspaceWatcher` 路径级增量失效与溢出重新核对（含并发上限 4、超时重试与快照竞态防护），并在 Markdown 工具栏新增「刷新图片」按钮，刷新时保留编辑草稿、选区与焦点。
- **测试可靠性与覆盖率扩展**：
  - 修复 `run-property-tests.mjs` 失败状态传播问题，抽取共用 JSDOM 测试底座 `studio-harness.mjs` 并新增 `test-text-encoding-and-roundtrip.mjs`；全量覆盖扩展至 95 项单测/集成测试与 45 项属性测试（11,337 组用例）。

## [v1.6.6](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.6.6) (2026-12-16)

- **Markdown 本地图片预览与细分占位提示（Issue #14）**：
  - **多路径解析与工作区权限边界**：新增 `markdown-image-utils.js` 与 `markdown-local-images.js`，支持文档相对路径、工作区根相对路径（`/assets/...`）、本机绝对路径与 `file://` URI（含中文、空格及混合百分号文件名）；通过 `renderer.image` + 每轮渲染独立的 `tokenMap` 保护 Windows 路径与 `file://` URI 穿过 `DOMPurify`，经现有 `/api/file/raw` 转 `blob:` 加载，不放宽严格 CSP；前后端（含 `security.mjs`）在触达文件系统前拦截未授权 UNC 网络路径，并拒绝编码分隔符（`%2F` / `%5C`）与非图片扩展名。
  - **SVG 安全净化与占位文案细分**：`.svg` 资源先经 DOMPurify 净化、过滤外部 `url(...)` 并用 `XMLSerializer` 序列化为有效独立 XML 后再生成 `image/svg+xml` Blob；占位文案明确区分「正在加载本地图片」「本地图片不存在」「本地图片超出工作区范围」「本地图片加载失败」，远程图片保持默认屏蔽（`viewer.externalImage`）。
  - **并发、缓存与生命周期**：限制并发请求上限（4）与单图大小上限（SVG 2 MiB / 位图 20 MiB），实现 100 条 LRU 缓存（跳过当前 DOM 已挂载 URL），支持工作区切换时通过 `onWorkspaceChange()` 实时刷新已挂载图片而不丢失编辑草稿，预览销毁与解码失败时及时 `revokeObjectURL`。
- **PDF 真实 Web Worker 与前后端同步阻塞治理（Issue #12 / PR #13，感谢 [@liangshengsheng12333](https://github.com/liangshengsheng12333)）**：
  - **恢复真实 PDF.js Web Worker**：移除主文档中的 `pdf.worker.min.js` 脚本标签，恢复在独立 Web Worker 线程完成 PDF 解析与字体转码；连续滚动模式新增优先可见页的串行渲染队列与 `ResizeObserver` 防重复全量重绘，并在加载失败时销毁 Worker。
  - **轨迹按需懒加载与后端 I/O 优化**：对话轨迹视图改为切入页签或跳步时按需加载；后端拆分 `resolveConversationId`（`lib/conversation-id.mjs`）并加入 2s TTL 缓存、`GET /api/workspace/tree` 跳过全盘会话扫描，为 `createStudioServer` 增加 `fileVersionCache` 乐观锁缓存，并在 `WorkspaceWatcher` 中过滤忽略目录及 Office 临时文件。

## [v1.6.5](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.6.5) (2026-12-15)

- **PPT 预览新增区域框选批注、OOXML 空间反查与惰性 Set-of-Mark (SoM) 标注图（Issue #11）**：
  - **视口无关归一化坐标与通用叠加层**：抽离纯函数几何/OOXML 反查模块 `region-geometry.js`（及 Node 导入入口 `lib/region-geometry.mjs`）与通用叠加层 `region-annotator.js`，所有框选与落点统一以 `{ x, y, w, h } ∈ [0, 1]` 存储；为 `pdf-viewer.js` 的 `renderPageIntoBox` 暴露 `onPageRendered` 渲染完成钩子（兼顾单页放映、连续滚动虚拟化重绘与缩放），本次仅向 PPT 预览启用并保留原生 PDF 扩展口。
  - **Visual-to-OOXML Spatial Grounding 结构反查**：完善 `pptx-viewer.js` 的 `parsePptxBuffer`，提取 `p:cNvPr`（`id`/`name`）、占位符类型（含 `slideLayout` 继承几何回退）、非表格 `graphicFrame`（图表/SmartArt 边界）以及嵌套 `grpSp` 的 `off`/`ext`/`chOff`/`chExt` 缩放平移仿射变换；对框选/落点执行 AABB 相交检测，按重叠面积降序返回前 5 个命中元素（含 `shape_id`、名称、类型与 ≤ 40 字摘录，无命中时注明「空白/背景区域」），同时输出百分比与英寸（`1 inch = 914400 EMU`）范围。
  - **双引擎互斥交互与全局待发队列双向同步**：PPT 工具栏新增「框选批注」模态开关（与 OOXML 编辑及 PDF `.textLayer` 划词严格互斥），基于 `setPointerCapture` 支持拖拽框选、点击落点、已有框点击编辑与拖拽平移、`Esc` 取消及轻量浮层（加入待发 / 仅此条发送 / 删除 / 取消）；全量接入全局 `stagedComments` 与 `WSAnchoredNotes`，删除队列卡片同步删框并重排编号，点击卡片直达对应 `Slide N` 并脉冲高亮框选区域。
  - **惰性 SoM 合图与隔离落盘**：PDF 模式下将纯净底图缓存于内存 LRU（上限 16 页），仅在发送时按 `(file, slideIndex)` 将同页所有未删除框合并绘制为单张高清 `#1/#2` SoM PNG，无底图缓存或刷新后自动降级为纯文本结构化定位；新增 `POST /api/annotation/snapshot`（`lib/annotation-snapshots.mjs`，复用 token、`workspaceGen`、`CONV_ID_RE`、`assertAllowedPath`、PNG 魔数/`IHDR` 校验与原子写入），有活跃会话写入 `brain/<convId>/scratch/sidecar-annotations/`，独立模式回退 `cacheDir/annotations/`，均保留最近 40 张自动 LRU 清理，不污染 `.pptx` 目录。
  - **双语 i18n 与测试覆盖**：补齐中英双语 i18n 与样式，新增 `tests/test-region-annotations.mjs`（鉴权、跨会话隔离、路径穿越、PNG 校验、40 张 LRU 清理、OOXML 反查与双引擎交互）及 `tests/prop-region-annotations.mjs`（9 项属性 3,000 组用例覆盖归一化↔像素↔EMU↔英寸投影、`grpSp` 变换与 Hit-Testing 不变量）。

## [v1.6.4](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.6.4) (2026-12-13)

- **修复标签栏自动灌入对话产生物、关闭后复活与重载顶替问题（Issue #10）**：
  - **标签栏与对话产生物彻底解耦**：顶部标签栏仅管理用户显式打开的文件（通过文件树、`sidecar://?file=` 链接、`Ctrl+K`、欢迎页或「对话产物」弹窗），不再将整段对话提及/读取/修改的所有文件自动合并进标签栏，也不再因文件被修改而复活已关闭标签或自动抢占预览区。
  - **非侵入式「对话产物」入口与欢迎页分组**：标签栏右侧原「仅看文档」按钮升级为「对话产物 (`N`)」按需弹窗（内置「仅看文档 / 全部文件」切换与「已打开」标记，会话运行期出现新/更新产物时仅亮轻量圆点提示，点开弹窗消点、点击条目才打开）；无激活标签且无 `?file=` 时默认停留欢迎页，并分组展示「本对话产物」与「工作区文档」快捷入口。
  - **服务端按工作区持久化标签页状态**：新增 `lib/tab-sessions.mjs`（`dataDir/tab-sessions.json` 原子写入）与 `GET/POST /api/workspace/tabs`，按工作区根路径集合隔离保存已打开标签与激活文件（跨重启/换端口不丢失）；仅落盘工作区内真实文件（跳过工作区外临时授权与 `brain/<convId>` 产物），恢复时静默跳过已删文件并兜底回退激活项；`?file=` 深链优先激活目标并保留原有标签，运行中切换工作区自动切换目标工作区标签并保护未保存编辑；内置单工作区上限 30 标签、LRU 最多 30 工作区及 hydration 防覆盖保护。
  - **测试覆盖**：新增 `tests/test-tab-sessions-api.mjs`、`tests/test-tab-sessions-ui.mjs`（`TabSessionStore` 单测、`/api/workspace/tabs` 集成测试、Issue #10 完整 JSDOM 前端回归测试）与属性测试覆盖。

## [v1.6.3](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.6.3) (2026-12-12)

- **新增 HTML 离线沙箱预览与源码切换支持（Issue #9）**：
  - **多模式切换与编辑复用**：点击 `.html` / `.htm` 文件默认进入渲染预览视图；工作区内可写文件提供 **预览 / 编辑 / 分栏（左码右实时防抖预览）/ 源码** 四种模式，工作区外只读或截断大文件提供 **预览 / 源码** 两种模式，完整保留保存、自动保存、`Ctrl+S`、一键复制与源码划词锚点定位；自动换行仅在源码视图显示，截断大文件警告与预览区统一收口于单面板内避免双竖向滚动条。
  - **严格离线沙箱与按需脚本隔离**：主页面 CSP 最小化收紧为 `frame-src blob:`，通过自动 `URL.revokeObjectURL` 回收的 `blob:` iframe 隔离渲染，彻底阻断同源（Studio 本地服务）与跨源导航；默认 `sandbox=""` 严格禁止脚本执行，工具栏提供**单次有效**的「启用脚本」开关（切换为 `sandbox="allow-scripts"`，始终不授予 `allow-same-origin` / `allow-top-navigation` / `allow-popups` / `allow-forms`，切文件或重开自动恢复禁脚本）。
  - **DOM 序列化前置加固与按需提示条**：预览 HTML 经 `DOMParser` 统一解析序列化，在 `<head>` 最前置注入严格离线 CSP、`x-dns-prefetch-control: off` 与启用脚本时的 `RTCPeerConnection` / `RTCDataChannel` / `sendBeacon` 纵深防御冻结，移除 `<base>`、`meta refresh` 与网络预取提示，同时保留带 XML 声明文档的 `lang`/`dir`/`class` 元数据；按需显示可关闭轻量提示条（精准识别可执行脚本、事件处理器及受阻的外链/本地相对/SVG/CSS `image-set()`/`file:` 资源，忽略纯静态 HTML 与 JSON/模板数据块）。
  - **生态接入与回归验证**：将 `.html` / `.htm` 纳入文档分类（「仅文档/媒体」筛选）、外部只读预览白名单（`/api/file/allow-preview`，保持 `/api/file/raw` 纯文本降级与 `ACTIVE_DOC_EXTS` 隔离头不变）、内容搜索、轨迹引用、Diff Review、`sidecar.json`、`rules/AGENTS.md` 与中英双语 i18n；新增 `html-preview.js`、`test-html-preview.mjs`（12 项单测）与 Edge 回环安全回归脚本 `test-html-preview-edge.mjs`。

## [v1.6.2](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.6.2) (2026-12-07)

- **工作台图标体系升级为 Google Material Symbols Rounded（Issue #8）**：
  - 全量替换工作台 38 个 UI/导航图标与 15 个文件/文件夹/空态 Hero 图标为 **Google Material Symbols Rounded（Weight 400）**，统一收口 `index.html` 6 处散落内联 `<svg>` 及弹窗关闭 `×`、文件树展开箭头 `▸`/`▾`（保留长按确认 `stroke-dashoffset` 动效与插件品牌 Logo `assets/logo.svg` 不变）。
  - **新版文件树与双皮肤配色**：默认采用柔和实心文件夹（`fill=1`）+ 镂空线框文件（`fill=0`）与低饱和 CSS 分类语义色，彻底移除高饱和 iOS 拟物方块与投影，空态 Hero 改用克制的 52px 圆角卡片承托居中图标；完整适配原生默认（深/浅色）与光学棱镜（`obsidian-prism` 4 套色板），并保障亮色模式下忽略文件夹对比度达标（>= 3:1）。
  - **支持切回经典彩色文件图标**：在「外观与语言」面板新增「文件图标风格」设置（`fileIconStyle`：`Material 简约` 默认 / `经典彩色方块`），通过 `localStorage` 与 `/api/ui/prefs` 持久化并在首屏同步注入防闪烁；切换仅作用于文件、文件夹与空态 Hero 图标，顶部栏/工具栏/菜单/弹窗 UI 图标始终保持统一 Material 风格，并即时原地刷新已渲染节点。
  - **100% 离线提取与安全加固**：开发期通过 `@material-symbols/svg-400`（`devDependencies`）与 `scripts/sync-icons.mjs` 按清单 `icons-manifest.json` 提取实际用到的精简离线 SVG Sprite（发布打包裁剪 `devDependencies` 后零新增运行依赖、0 外部请求），附带完整 Apache-2.0 许可声明（`sidecars/studio/THIRD_PARTY_NOTICES.md`）；加固 `WSIcons` 图标名白名单、尺寸与类名校验及预览正文隔离，新增 `test-icons.mjs`（7 项测试）并扩展偏好与集成回归测试。

## [v1.6.1](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.6.1) (2026-12-07)

- **Markdown 长代码块水平滚动条支持 `sticky` 吸附视口底部（Issue #7）**：
  - 为 Markdown 排版预览（`rendered`）、预览直编（`live` 非编辑态）与双栏同屏（`split` 右栏）中的 `<pre>` 代码块升级一体框体（`overflow: clip`）及底部镜像横向滚动条托盘，隐藏 `<pre>` 原生重复滚动条并保留触控板、`Shift+滚轮` 与划词拖拽横向滚动。
  - **双向同步与高度阈值**：与 `<pre>` 实时双向同步 `scrollLeft`（兼容窄 `<pre>` 视口与 `ltr`/`rtl` 方向），无溢出时隐藏托盘零占高（留 `1px` 分数 DPI 缩放容差），短溢出块保持静态贴底，长代码块（高度 `>= 120px`）自动启用 `position: sticky; bottom: 0` 吸附视口底部并在滚到底端时自然回归。
  - **编辑隔离、分栏恢复与生命周期清理**：排除托盘点击/双击/指针事件以防误触直编切换，隔离划词引用；接入 `ResizeObserver`（附 `window.resize` 回退）与字号变更重算，切换模式、双击直编切入与销毁时完整清理监听及悬浮大纲；双栏实时编辑防抖重渲染时通过前后缀与唯一内容匹配（含延迟布局恢复）保持各代码块横向滚动位置。
  - **主题适配与测试**：同步适配原生默认（深/浅色）与光学棱镜（`obsidian-prism`）皮肤及 Markdown 字号联动，隔离 DOCX 与代码源码视图；拆分独立模块 `markdown-code-scrollbar.js` 并新增 `test-sticky-code-scrollbar.mjs`（6 组前端测试）与 `test-repo-guards.mjs`（13 项 CSS/结构守卫）。

## [v1.6.0](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.6.0) (2026-12-06)

- **编辑冲突防护与离线版本对比（Diff Review）**：
  - 修复脏编辑状态下外部变更轮询覆写保存基准版本的问题：将 `loadedBaseVersion` / `loadedBaseMtimeMs` 与 `observedDiskVersion` / `observedDiskMtimeMs` 严格分离，避免并发修改时静默覆盖。
  - 新增纯 JS 离线 Myers/LCS 行级与行内词级差异引擎（`diff-engine.js`）及复核面板（`diff-review.js`），支持 **合并（Unified）** / **并排（Split）** 视图、变更块上下跳转、未变更行折叠、单块一键「引用变更给 AI」，并在发现外部二次修改时自动失效旧的覆盖确认。
  - 新增会话级版本快照环缓冲区（`revision-store.js`，单文件最多 6 份、总预算 16 MiB），支持在打开、保存与外部变更快照间对比。
- **文档 ↔ 对话轨迹双向溯源**：
  - 新增后端只读接口 `GET /api/transcript/file-history`（`lib/artifact-history.mjs`），按当前授权文件检索轨迹记录并严格区分 `写入 (write)` / `读取 (read)` / `提及 (mention)` 关系。
  - 预览顶栏新增「溯源 / History」弹窗（`provenance-panel.js`），支持直达对应轨迹步骤高亮定位，并在轨迹工具栏显示浮动「返回文档」胶囊一键恢复原文档与锚点。
- **可跳转锚点批注（Anchored Review Notes）**：
  - 「待发批注」升级为按工作区根与会话隔离持久化（`anchored-notes.js`），自动记录行号范围、PDF 页码、Excel 工作表/区域、PPT 幻灯片、图片图钉或视频时间点，以及源文件版本；点击锚点胶囊即可重新授权打开并定位至原文位置，源文件变更时显示「源文件已变更」提示。
- **全局命令面板、作用域内容搜索与效率工具**：
  - 新增 `Ctrl/Cmd+K` 命令面板与 `Ctrl/Cmd+Shift+F` 内容搜索（`command-palette.js` + `GET /api/workspace/grep`），支持跨「工作区 / 已打开标签 / 已生成文档」进行无 ReDoS 风险的纯文本子串检索与安全高亮跳转；移除已打开标签弹窗内的冗余搜索框，统一顶栏搜索图标。
  - 新增 Markdown 悬浮大纲（`md-outline.js`，`h1`–`h4` 自动生成与当前章节跟踪）、`?` 快捷键速查弹窗（`shortcuts-modal.js`）、欢迎页快捷启动栏以及支持键盘与双击复位的无障碍分割条。
- **测试与工程护栏**：
  - 新增 `test-v2-backend.mjs` 与 `test-v2-frontend.mjs`（含脏编辑防覆盖、二次外部变更失效、XSS 文本节点转义与双语词典 1:1 校验），保持 100% 离线、零构建、零原生二进制与严格 CSP。

## [v1.5.10](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.5.10) (2026-12-06)

- **记住文件树展开/收起状态（Issue #6）**：
  - 新增宽屏（`>= 520px`）文件树折叠偏好 `treeCollapsed`（默认 `false`），通过 `localStorage` 与后端 `/api/ui/prefs`（`ui-prefs.json`）双层持久化，跨标签打开、重新加载面板及动态端口变更均不丢失。
  - **窄屏抽屉解耦与跨断点同步**：窄屏（`< 520px`）下文件树以覆盖式抽屉运行，启动始终收起防遮屏，且窄屏内切换/点选文件/点遮罩不覆写宽屏偏好；监听 `matchMedia('(max-width: 519px)')` 变化，拖窄自动收起抽屉、拉宽自动恢复已记忆的宽屏偏好。
  - **定位临时展开与首屏防闪烁**：「在文件树中定位」仅当前会话临时展开而不改写长期偏好；`<head>` 同步预置折叠态并在首次服务端回填时采用无过渡 snap + 竞态保护，避免闪烁与覆盖抢先操作，同时确保切换皮肤/字号不误收起临时展开的文件树。
  - **测试与文档**：补齐 `test-ui-prefs.mjs`、`prop-updater-and-prefs.mjs` 及 JSDOM 端到端回归测试 `test-tree-collapse.mjs`，并固化 Issue #6 的折叠持久化设计约束。

## [v1.5.9](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.5.9) (2026-12-05)

- **底层安全与隐式不变量加固**：
  - `security.mjs` 新增 Windows 扩展/设备路径前缀归一化（`normalizeWinDevicePrefix`）与本地环回管理共享拦截（`\\localhost\c$\Windows` 等），并在 `assertAllowedPath(..., { mustExist: false })` 中通过 `resolveWithExistingAncestor` 解析已存在祖先真实路径，彻底封堵尚未创建文件通过符号链接/Junction 逃逸工作区的边界。
  - `updater.mjs` 修复 `compareSemver` 在规范版本与非规范版本混比时的传递性三元环（建立 `V_sem > V_other` 分层全序并用 `BigInt` 比较数字 prerelease），修复 `parseSha256Sums` 空文件名误匹配首行及 `extractZipSafely` 根目录前缀边界检查。
  - `local-opener.mjs`、`transcript.mjs`、`workspace.mjs` 与 `markdown-math.js` 分别修复：非字符串目标返回 `400 HttpError`、`appendBounded` 严格按 UTF-8 字节截断、`parseJsonlLines` 排除数组与非对象行推进偏移、`fuzzyScore` 子串匹配严格占优（`[400, 1000]` vs `[1, 399]`）与负数 `limit` 保护、`renderMathInFragment` 短占位符拦截以及行内 `$` 对跨行反引号代码片段的识别。
- **热点路径性能优化**：
  - `transcript.mjs`：`extractProducedDocs` 与 `readTranscriptSteps` 引入请求级路径/元数据记忆化缓存（`resolvedCache` / `metaCache`），`readFullTranscriptStep` 引入字节偏移 LRU 索引并保留 `> 32 MiB` 流式回退；`getCachedTranscriptObjects` 改为单 FD 读取与 LRU 淘汰。
  - `workspace.mjs` & `markdown-math.js`：`searchWorkspace` 采用索引队列、非符号链接先算分再按需 `lstatSync` 及复用 `Intl.Collator`；`markdown-math.js` 对未闭合定界符按段落/换行限界，消除病理输入下的 $O(N^2)$ 回溯。
- **属性测试工程与发版门禁**：
  - 新增零依赖属性测试引擎（`sidecars/studio/tests/pbt-engine.mjs`）与 4 套属性回归套件（覆盖 `v1.0.0`–`v1.5.8` 历史缺陷与隐式不变量，支持 `npm run test:prop` 与 `npm run bench`），全面覆盖隐式不变量与反例回归。
  - 将 `npm run test:prop` 接入 `scripts/release.mjs` 发版门禁，同时打包离线整合包时自动排除 `sidecars/studio/tests/`。

## [v1.5.8](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.5.8) (2026-12-05)

- **修复标签栏速查按钮点击无反应**：修正 `compact-chrome.css` 中展开态常驻 `transform: translateY(0)` 与 `will-change` 导致 `.ws-produced-strip` 创建低层级层叠上下文的问题，改为展开态 `transform: none` 并仅在 `.is-chrome-animating` 过渡期间启用 `will-change`，使 `#openTabsPopover`（及长按关闭提示）正常浮于工作台之上。
- **预览栏操作精简与「打开所在目录」升级**：
  - 移除预览顶栏及窄屏「更多」菜单中的「发路径」按钮（保留文件树内的「引用 / 发送文件路径给 AI」入口）。
  - 将预览栏「本地打开」改为「打开所在目录 / Reveal in Folder」：Windows 调用 `explorer.exe /select,"<path>"` 直接定位并选中文件，macOS 使用 `open -R`，Linux 使用 `xdg-open` 打开父目录；因不再直接执行文件，同步放开工作区内任意文件类型的目录定位（工作区与对话安全边界校验不变），并同步更新中英双语 i18n 与视频预览提示文案。

## [v1.5.7](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.5.7) (2026-12-05)

- **Markdown 离线 LaTeX 数学公式渲染（KaTeX，Issue #5）**：
  - 集成纯 JS 离线 `katex`（含本地 CSS 与字体），支持 `$...$`、`$$...$$`、`\(...\)` 与 `\[...\]`，覆盖只读渲染、行内编辑（Live Edit，数学块自动使用等宽编辑框并保持源码字节/换行无损）与双栏实时预览三种模式，超宽公式支持容器内横向滚动。
  - 内置行内 `$` 防误伤规则（跳过货币金额、环境变量、转义 `\$` 及行内/围栏代码块），仅作用于文档预览器，保持更新日志弹窗隔离。
- **安全边界、降级与划词引用还原**：
  - 采用独立 `marked` 实例输出占位节点，保持 `DOMPurify` 原有白名单零放宽；后置 `katex.render` 启用 `trust: false`、`throwOnError: false` 与 `maxSize: 10` / `maxExpand: 1000` 尺寸限幅。
  - `/vendor/katex/katex.min.js`、`katex.min.css` 与 `/vendor/katex/fonts/` 纳入 `vendorReady` 健康检查与动态热恢复路由，前端缺失时优雅降级为原始公式文本。
  - 划词引用通过私有 `WeakMap` 仅映射真实渲染公式，还原原始 `$...$` / `$$...$$` LaTeX 源码（消除 MathML 重复拼接并防御伪造 `data-ws-math-raw` 属性）。
- **离线发版与测试工程**：新增 `markdown-math.js` 与 `test-markdown-math.mjs` 回归测试；`scripts/release.mjs` 打包离线整合包时自动裁剪测试期 `devDependencies`，避免额外体积膨胀。

## [v1.5.6](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.5.6) (2026-12-05)

- **顶部工作栏紧凑化与一键平滑折叠（Issue #4）**：
  - 收紧顶栏、标签栏与单行文档头（悬停文件名查看完整路径），预览区宽度 `≤ 540px` 时通过 CSS 容器查询将「定位文件 / 本地打开 / 发路径」收进 `⋯` 键盘无障碍下拉菜单。
  - 在文档工具栏右侧新增原地切换的「收起/展开顶部工具栏」按钮与 `Alt+Z` 快捷键，支持平滑过渡动画、减弱动效回退、`inert` 焦点隔离与收起态「待发批注」入口，并在空欢迎页与对话轨迹视图自动临时展开防迷路；折叠偏好持久化至 `localStorage` 与 `/api/ui/prefs`。
- **Markdown 全模式字号自定义调节（Issue #4）**：
  - Markdown 正文默认字号提升至 `14px`，支持 `12px–24px`（步进 `1px`）自由调节，覆盖排版预览、预览直编、源码编辑、双栏同屏与源码只读视图（代码块与 Markdown 源码按正文 `-1px` 联动，不影响普通代码文件）。
  - 在 Markdown 子工具栏与「外观与语言」面板双处同步调节（点击字号数字重置为 `14px`），启动内联脚本提前注入防闪烁并持久化至 `localStorage` 与 `/api/ui/prefs`。
- **主题适配与工程整理**：完整适配原生默认（深/浅色）与光学棱镜 4 套色板及中英双语 i18n；新增独立模块 `compact-chrome.css` / `compact-chrome.js` 及 `test-ui-prefs.mjs`；优化 `scripts/check-file-size.mjs` 支持历史大文件基线控制与更新日志放行。

## [v1.5.5](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.5.5) (2026-12-01)

- **界面中英文切换（Issue #3）**：
  - 原「外观风格」弹窗升级为「外观与语言 / Appearance & Language」，新增 `跟随系统 (Auto)` / `简体中文` / `English` 三档，默认 `Auto`。
  - `Auto` 模式读取 `navigator.language`：`zh` 开头显示简体中文，其余回落英文；选择保存在 `localStorage`（`ws-studio-language`），切换后自动重载页面，`<html lang>` 同步更新。
  - 零依赖、同步加载的 `i18n.js` 配合按模块拆分的中/英词典（约 600 条词条一一对应），覆盖顶栏、文件树、预览工具栏、6 类文档/媒体预览器、更新与反馈弹窗及对话轨迹视图。
- **英文版 Agent 规则（Issue #3）**：`rules/AGENTS.md` 改写为英文，并要求 Agent 按当前对话语言输出预览胶囊文本（中文对话输出「在 Sidecar Studio 中打开 <文件名>」，英文对话输出 `Open <filename> in Sidecar Studio`）。
- **内部整理**：前端公共工具抽取至 `public/shared.js`；后端合并重复的路径判断与 base64 解析逻辑；新增单文件体积检查脚本 `scripts/check-file-size.mjs`。

## [v1.5.4](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.5.4) (2026-11-30)

- **全局 Aux Pane 跨对话与对话选择修复（Issue #2）**：
  - 全局模式下优先采纳合法且存在的请求参数 `conversationId`，否则回退本地对话发现；宿主绑定对话 ID 时继续严格锁定，防止参数越权。
  - 新增全局模式跨对话 `brain/<UUID>/` 产物只读预览支持（硬性排除 `.system_generated/`，且写操作与本机默认应用打开继续保持严格隔离）。
- **工作区外文件人工确认只读预览（Issue #2）**：
  - 未授权的工作区外路径默认保持 `403` 安全拦截；对受支持的文件类型与非敏感路径，预览区会展示完整路径与「仅本次会话只读预览」内联确认卡片。
  - 用户手动点击确认后，前端携带 `X-Sidecar-Token` 调用 `POST /api/file/allow-preview` 将单个文件加入会话级 LRU 白名单（上限 32 个文件），顶栏显示「工作区外 · 只读」徽章并禁用编辑、保存与「本地打开」。
- **深链解码与后端错误详情透传（Issue #2）**：
  - 修复 `parseDeepLinkFileParam` 对 `URLSearchParams` 已解码路径重复调用 `decodeURIComponent` 的问题，保留普通路径中的字面 `%20` 与 `#`（仅剥离 `#L...` 行号锚点）。
  - 统一 `app.js` 与全部 6 个文档/媒体预览器（`text` / `docx` / `xlsx` / `pptx` / `pdf` / `image`）在非 `2xx` 响应时解析并展示后端 JSON `error` 详情。

## [v1.5.3](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.5.3) (2026-11-30)

- **预览栏「本地打开」**：将顶部预览栏「原生打开」更改为「本地打开」（悬停提示「使用本机的默认应用打开」），新增跨平台接口 `POST /api/file/open-local` 与 `sidecars/studio/lib/local-opener.mjs`（Windows 使用 `ProcessStartInfo` 并在未关联扩展名时自动回退系统「打开方式」，macOS 使用 `/usr/bin/open`，Linux 使用 `xdg-open`），无 Shell 字符串拼接，具备 Token 鉴权、工作区与当前会话 `brain` 边界校验以及可执行/快捷方式后缀拦截；同步更新视频解码失败与缺依赖卡片提示，同时保留文件树内的 Antigravity 原生标签页打开入口。
- **应用内问题反馈与脱敏诊断**：在右上角「更新与反馈」弹窗新增「问题反馈与诊断」卡片，支持一键复制自动脱敏的运行环境摘要（含插件版本、安装模式、OS/Node 版本与本地转换引擎状态，不含本机路径与用户名）及直达反馈入口；同步升级仓库 GitHub Issue 模板为结构化 YAML 表单（`bug_report.yml` / `feature_request.yml` / `config.yml`）。

## [v1.5.2](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.5.2) (2026-11-28)

- **离线依赖路由自愈**：`static-registry.mjs` 无条件注册固定白名单 `/vendor/*` 路由，并为 `pdf.js` 静态资源目录增加安全动态兜底（含路径遍历与符号链接防护）。首次启动缺少 `sidecars/studio/node_modules/` 后再补装依赖，无需重启 Antigravity 即可正常加载资源。
- **缺依赖诊断提示与友好报错**：`/api/health` 新增脱敏依赖状态字段（`vendorReady` / `missingVendorCount` / `missingVendorAssets`）；各文档预览器（Word / Excel / PPT / PDF / Markdown）前置拦截缺失全局库，统一弹出中文诊断卡片（支持一键「复制修复命令」与「重载面板」），不再暴露 `Cannot read properties of undefined (reading 'renderAsync')` 原始异常。
- **智能刷新与恢复自动重载**：运行期间检测到依赖补齐后自动执行一次防循环重载；点击右上角全局刷新或预览区刷新时会比对后端 `bootId` 与依赖就绪状态，若检测到后台热重启或依赖就绪则执行完整页面重载（存在未保存修改时提供内联确认），避免手动或命令行更新后前后端状态不同步。

## [v1.5.1](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.5.1) (2026-11-28)

- **光学棱镜主题微交互与过渡动效（仅作用于光学棱镜系列）**：
  - 新增离线动效模块 `prism-motion.js`，覆盖光学棱镜全部 4 套色板及自动模式，为主导航标签、文档预览模式分段控件与对话轨迹筛选条提供弹性滑动高亮指示条（支持跨 DOM 重建保留几何位置）。
  - 为顶部按钮、文档标签、表格工作表标签及菜单控件加入按压回弹效果，并补充刷新图标 360° 旋转、外观按钮 45° 展开与切肤高光、更新提醒呼吸态及计数徽章微跳动反馈。
  - 弹出面板、右键菜单、划词悬浮条、模态框与居中提示支持防竞态进出场过渡，工作台与对话轨迹切换加入方向交叉淡入；全面遵循「减弱弹簧动效」开关与系统 `prefers-reduced-motion` 设置。
- **左侧文件树侧滑展开与收起**：
  - 宽屏分栏与窄屏抽屉统一为平滑侧滑过渡，拖拽分割条调整宽度时自动暂停过渡以保持跟手；收起时同步维护 `aria-expanded`、`aria-hidden` 与 `inert` 焦点隔离。
- **顶部「关闭全部」长按防误触确认**：
  - 参考 UI Moments `hold-confirm`（MIT），将标签栏「关闭全部」由单击立即执行调整为 `1100ms` 长按进度填充确认：轻点提示「长按以关闭全部」，临近完成时文字轻微提示，提前松手回退进度，按满后转为完成态并关闭全部标签。
  - 支持鼠标、触屏及键盘长按 `Space` / `Enter`，兼容减弱动效模式，并补充 `WSPrismMotion` 与 `bindHoldConfirm` 单元测试。

## [v1.5.0](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.5.0) (2026-11-28)

- **内置光学棱镜外观主题引擎（MIT 原创、完全离线）**：
  - 顶栏新增「外观风格」弹出面板，支持在「原生默认」、「光学棱镜 · 自动」及四套离线色板间切换：深曜黑（`Obsidian Dark`）、暖炭灰（`Warm Charcoal`）、日光晶白（`Daylight Crystal`）与暖雪花石（`Warm Alabaster`），并附带「减弱弹簧动效」开关。
  - 深曜黑采用与 Antigravity 主窗口一致的中性黑曜石（`#09090b`）和磨砂石墨控制栏，配合 1px 顶部高光、白色主按钮与高对比度语义色。
  - 区分外壳视觉与文档保真：Word / PDF / PPT 纸面保持纯白 `#ffffff` 不偏色；Markdown、代码语法高亮极性（自动切换 `hljs-dark.css` / `hljs-light.css`）、Excel 表格与对话轨迹卡片适配主题风格；长列表卡片禁用 `backdrop-filter` 以保证滚动流畅。
  - 采用 `<head>` 同步读取 `localStorage` 防止启动闪烁，并结合后端 `GET/POST /api/ui/prefs`（`ui-prefs.json` 严格白名单原子写入）双层持久化，跨端口或升级不丢失偏好。
- **MP4 视频原生离线预览**：
  - 新增本地 HTTP Byte-Range 流式端点 `/api/file/stream`（支持 `200`/`206`/`416` 分片拖拽、`HEAD` 请求以及严格路径与 `.mp4` 扩展名隔离头）。
  - 驱动原生 HTML5 `<video>` 播放，支持倍速调节（`0.5x`–`2x`）、循环与静音、快捷键控制、切换标签状态恢复，以及一键「引用时间点」发送给 AI。

## [v1.4.1](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.4.1) (2026-11-26)

- **支持 `sidecar://` 深链直达指定文件预览**：
  - 完善前端 `?file=` 参数解析（`parseDeepLinkFileParam` / `openDeepLinkFile`），兼容 Windows 路径、`file:///C:/...`、`file:///Users/...`、URL 编码的中文/空格/括号/`#`、`#L10-L20` 行号锚点清理以及相对路径与工作区路径映射，覆盖 Office、PDF、Markdown、图片与代码文件。
  - 打开深链后使用 `history.replaceState` 清理 `file` / `uri` / `path` 查询参数（保留 `conversationId`），并监听 `popstate` 支持同页内切链跳转。
- **修复深链打开误报「已自动刷新」**：
  - 修复 `openFilePreview` 初始化文件签名时的 `workspaceGen` 竞态及 `pollActiveFileStat` 空签名兜底逻辑，避免首次加载后 2 秒内误触发重载与「已自动刷新」提示；同时在 `pollProducedDocs` 中避免首屏深链被自动轮询切走。
- **扩展支持后缀与交付规则**：
  - 在 `sidecar.json` 的 `file_extensions` 中补充 `.md` 与 `.csv`。
  - 更新 `rules/AGENTS.md` 与 `skills/sidecar-studio/SKILL.md`，在交付 `.docx`、`.xlsx`、`.xls`、`.csv`、`.pptx`、`.pdf`、`.md` 及常见图片时附带直达文件预览的 `sidecar://` 链接。

## [v1.4.0](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.4.0) (2026-11-25)

- **新增应用内「更新中心」**：
  - 侧边栏顶栏新增更新中心入口与新版本绿点提醒，支持启动后每 6 小时静默检查，升级重启后展示「已更新至 vX.Y.Z」提示。
  - 更新中心弹窗支持当前/最新版本对比、Markdown 更新日志安全渲染、未保存编辑内联确认、实时下载/解压进度条与自动重连刷新；高级选项支持开关自动检查、配置可选 HTTPS 镜像前缀、复制终端命令或发送给 AI 协助升级。
- **双模式安全升级引擎（离线整合包 / Git 源码）**：
  - **离线整合包模式**：强制 HTTPS 与 GitHub 官方域名白名单（逐跳校验重定向）、SHA-256 完整性校验、纯 Node 零依赖 Central Directory ZIP 安全解压（拦截 Zip-Slip、符号链接与 Zip Bomb）；`package-lock.json` 未变更时跳过 `node_modules` 替换；按 `server.mjs` 倒数第二、`plugin.json` 最后落盘，任意步骤或语法校验失败时自动回滚。
  - **Git 源码模式**：仅允许在干净的 `main` 分支执行 `git fetch --tags origin && git pull --ff-only origin main`（按需运行 `npm ci`），存在未提交改动或非 `main` 分支时拦截并提示。
  - **网络代理与镜像约束**：默认遵循 `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY`；启用自定义 HTTPS 镜像前缀时强制要求具备官方 SHA-256 校验值。
- **对话内 CLI 与 `SHA256SUMS.txt` 发布联动**：
  - 新增 `sidecars/studio/scripts/update.mjs`（支持 `--check` / `--apply` / `--force` / `--mirror` / `--json`）并更新 `skills/sidecar-studio/SKILL.md`，支持直接在对话中检查和升级插件。
  - 发版脚本 `scripts/release.mjs` 同步生成并上传 `SHA256SUMS.txt`，配合 GitHub API 限流时的 302 重定向降级通道保障校验可用。

## [v1.3.0](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.3.0) (2026-11-25)

- **新增 Markdown「预览直编」模式**：
  - **区块级原地无损编辑**：在预览排版下点击任意标题、段落、列表、引用、表格或代码块即可就地编辑，保留原有字号与字体风格，未编辑区域保持渲染排版与字节无损；在默认「排版预览」中双击任意段落可直接进入「预览直编」并定位到该块。
  - **任务清单直接勾选**：点击 `- [ ]` / `- [x]` 复选框可直接切换状态并触发自动保存。
  - **快捷格式条与输入体验**：活动块提供 `B` / `I` / `` ` `` / `H2` / `H3` / `列表` / `引用` / `+ 插块` / `删除` / `完成` 工具条，支持 `Ctrl/Cmd+B/I/E`、`Ctrl/Cmd+S`、`Tab` 缩进、首尾行 `↑` / `↓` 跨块跳转以及原生中文输入法（IME）组合；通过 `marked.lexer` 偏移映射保留原始 `\r\n` / `\n`、UTF-8 BOM 与文档引用链接定义。
- **内置「待发批注」暂存篮与沙箱清空修复**：
  - 修复此前点击「暂存为批注」无法在侧边栏叠加多条记录的问题：改为由 Sidecar Studio 原生维护按会话隔离、支持 `localStorage` 持久化的待发批注队列，划词或选表后可跨文档叠加多条记录并实时更新顶栏计数。
  - 点击右上角「待发批注」可展开浮层查看引用原文、跳转至对应文件、内联改写批注、单条删除、复制全部，或补充整体要求后一键合并发送给 AI（发送失败时自动保留队列）。
  - 修复沙箱 `<iframe>` 拦截 `window.confirm()` 导致「清空」按钮无响应的问题，改为按钮内联二次确认（点击「清空」后 3 秒内点击「确认清空?」）。

## [v1.2.0](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.2.0) (2026-11-24)

- **新增离线图片标注与编辑预览器（`image-viewer.js`）**：
  - 采用独立三层非破坏性画布与底部悬浮工具栏，完全离线运行。
  - **标注工具**：支持画笔、矩形框、椭圆圈、箭头、画布内联文字与马赛克打码，提供 6 色色板与 4 档线宽。
  - **区域评论图钉**：支持点击或框选放置 `#1` / `#2` 等可拖拽图钉，并支持内联输入批注。
  - **双模式擦除**：支持「擦除标注」（不修改原图）与「像素擦除」（透明擦除，搭配棋盘格预览）。
  - **裁剪、缩放与旋转**：支持 8 手柄自由裁剪及 `1:1` / `16:9` / `4:3` 比例裁剪、锁定比例宽高缩放、90° 旋转及水平/垂直翻转。
  - **保存与发给 AI**：支持 `Ctrl+Z` / `Ctrl+Shift+Z` 撤销重做、`Ctrl+滚轮` 缩放与 `空格+拖拽` 平移；支持覆盖原图（自动保护 `.svg` / `.gif` / `.bmp` / `.ico`）、另存为 PNG 副本、复制到剪贴板，以及一键将标注图保存至原图同目录并携带 `#N` 坐标批注发送给当前对话。
- **新增 `POST /api/file/save-as` 安全另存接口**：
  - 严格校验 `.png` / `.jpg` / `.jpeg` / `.webp` 扩展名白名单、单层文件名与符号链接安全，支持同目录原子写入与重名自动顺延；放行当前会话 `brain/` 产物图同目录另存，并禁止访问 `.system_generated/` 及跨会话目录（附带完整回归自测）。

## [v1.1.0](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.1.0) (2026-11-23)

- **标签栏交互增强**：
  - 标签栏右侧新增「关闭全部」按钮（无标签时自动隐藏，关闭前校验未保存修改防止误丢）。
  - 新增已打开标签速查与实时过滤下拉面板（显示数量徽标，支持按文件名或相对路径过滤、回车跳转及单条快速关闭）。
  - 新增标签右键快捷菜单（在文件树中定位、关闭此标签、关闭其他标签、关闭右侧标签、关闭全部标签）及鼠标中键关闭标签。
  - 切换文件时自动将当前激活标签滚入可视区域。
- **文件树定位增强**：
  - 预览区顶部新增「定位文件」按钮，点击后切回工作台并逐级展开嵌套目录（自动放开被忽略的目录），滚动居中并高亮目标文件。
- **超长对话轨迹性能优化**：
  - 将对话轨迹列表由 Flexbox 切换为块级流，并为步骤卡片启用 `content-visibility: auto` 与 `contain: layout style`，避免展开单个折叠面板时触发整表重排。
  - 折叠卡片（思考过程 / 工具调用参数 / 工具返回）改为点击展开时按需惰性挂载正文与 `JSON.stringify`，并记住已展开状态。
  - 「点击按需加载全文」改为单卡原地替换，`2.5s` 轮询改为尾部增量追加，避免整表重建导致卡顿与折叠状态丢失。
  - 超长列表采用 `requestAnimationFrame` 分批挂载，轨迹搜索增加预索引缓存与 `120ms` 防抖。

## [v1.0.0](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.0.0) (2026-11-21)

Sidecar Studio 首个开源版本发布，在 Google Antigravity 右侧辅助面板中集成项目文件树、多格式文档离线预览与编辑，以及只读对话轨迹查看器。

- **多格式离线预览与原位编辑**：
  - **Word (`.docx`)**：基于 `docx-preview` 保留原生排版，支持书签与混排保护、`mammoth` 精简阅读、Word COM / LibreOffice PDF 视图及原子写回。
  - **Excel / CSV (`.xlsx` / `.xls` / `.csv`)**：基于 SheetJS `0.20.3`，支持公式保留、多表切换、搜索筛选、UTF-8 / GB18030 自适应以及选中区域转 Markdown 表格引用发给 AI。
  - **PowerPoint (`.pptx`)**：纯 JS OOXML 即时渲染与原位编辑，后台可通过本机 PowerPoint COM / LibreOffice 升级为像素级幻灯片视图。
  - **PDF / Markdown / 图片 / 代码**：内置 `pdfjs-dist`（`isEvalSupported: false`）支持大纲与懒渲染，支持 Markdown 双栏预览与代码语法高亮。
- **划词与选表引用联动 AI**：选中内容点击「引用发给 AI」即可带入对话，AI 修改写回后 2 秒内自动刷新。
- **项目文件树与只读对话轨迹查看器**：自动同步单/多根工作区，严格只读解析 `transcript.jsonl` 与 `transcript_full.jsonl`。
