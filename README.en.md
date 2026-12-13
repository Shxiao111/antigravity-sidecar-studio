<div align="center">
  <img src="assets/logo.svg" alt="Sidecar Studio Logo" width="96" height="96" />
  <h1>Sidecar Studio</h1>
  <p><strong>Bring a full offline document workbench into the Google Antigravity global sidebar</strong></p>
  <p>
    <a href="https://github.com/burnerous/antigravity-sidecar-studio/releases/latest">
      <img src="https://img.shields.io/badge/Release-v1.6.4-3b82f6?style=flat-square" alt="Release" />
    </a>
    <a href="./LICENSE">
      <img src="https://img.shields.io/badge/License-MIT-10b981?style=flat-square" alt="MIT License" />
    </a>
    <img src="https://img.shields.io/badge/Node-%3E%3D20.0.0-14b8a6?style=flat-square" alt="Node >= 20" />
    <img src="https://img.shields.io/badge/Runtime-100%25%20Offline-6366f1?style=flat-square" alt="100% Offline" />
  </p>
  <p>
    <a href="./README.md">简体中文</a> · <strong>English</strong>
  </p>
  <p>
    <a href="#preview">Preview</a> ·
    <a href="#features">Features</a> ·
    <a href="#quick-start">Quick Start</a> ·
    <a href="#cross-platform--engine-compatibility-matrix">Compatibility Matrix</a> ·
    <a href="#feedback">Feedback</a> ·
    <a href="./CHANGELOG.en.md">Changelog</a> ·
    <a href="https://www.bilibili.com/video/BV1SWyhzAE55/">Demo Video</a>
  </p>
</div>

**Sidecar Studio** (`antigravity-sidecar-studio`) is an offline-first auxiliary pane plugin for Google Antigravity (`SIDECAR_UI_ENTRYPOINT_AUX_PANE`). It combines a workspace file tree, multi-format document preview and in-place editing, quote-to-AI feedback, and a read-only conversation trajectory inspector in one sidebar.

## Preview

Demo video: [Antigravity Sidebar Enhancement Plugin "Sidecar Studio"](https://www.bilibili.com/video/BV1SWyhzAE55/) (Bilibili · `BV1SWyhzAE55` · by `Lu0H1N`)

| 3-in-1 Workbench (Chat / File Tree / Document) | Native MP4 Video Preview (Speed / Shortcuts / Timestamp Quote) |
| :---: | :---: |
| ![3-in-1 Workbench](docs/images/preview-workbench.png) | ![Native MP4 Video Preview](docs/images/preview-video.png) |

| Quote Text & Table Selections to AI | Read-Only Conversation Trajectory & Change Trace |
| :---: | :---: |
| ![Quote to AI](docs/images/preview-ai-quote.png) | ![Conversation Trajectory Inspector](docs/images/preview-trajectory.png) |

## Features

### Multi-Format Offline Preview & Editing

All core rendering and editing engines are bundled locally with zero external CDN dependencies.

- **Word (`.docx`)**: Uses local `docx-preview` and `jszip` by default to preserve native layout and embedded images (with `renderAltChunks` disabled and DOM/protocol sanitization). Supports switching to a clean `mammoth` reading view with an outline, or invoking local Word COM / LibreOffice for a pixel-accurate PDF view. Supports in-place editing of body text and mixed runs with lossless write-back.
- **Excel / CSV (`.xlsx` / `.xls` / `.csv`)**: Powered by local SheetJS for parsing and editing, with multi-sheet support, merged-cell anchor protection, frozen headers and first column, live search and column filtering, automatic UTF-8 / GB18030 detection, and RFC 4180 CSV write-back (`.xls` defaults to read-only to prevent formula loss). Selected cell ranges can be quoted directly to AI as Markdown tables.
- **PowerPoint (`.pptx`)**: Opens instantly via the built-in pure-JS OOXML renderer with in-place editing for text boxes, tables, and speaker notes. In the background, local PowerPoint COM / LibreOffice can generate a cached PDF and upgrade to a pixel-accurate slide view.
- **PDF (`.pdf`)**: Powered by local `pdfjs-dist` (`isEvalSupported: false`, bundled `cmaps/` and `standard_fonts/`) with on-demand lazy rendering, off-screen canvas memory reclamation, page navigation, zoom, document outline, and text-layer selection.
- **HTML (`.html`, `.htm`)** supports sandboxed single-file preview and source view. Writable files also support editing and live split preview.
- **Markdown & Code**: Features Markdown **Live Edit** (click any rendered block to edit in place, toggle task-list checkboxes directly, double-click the rendered preview to enter editing, quick formatting bar, and cross-block keyboard navigation while keeping untouched blocks, tables, and code blocks byte-for-byte intact) and offline KaTeX LaTeX math rendering (`$...$`, `$$...$$`, `\(...\)`, `\[...\]`, with quote selection restoring raw LaTeX), alongside source editing, split preview, and word wrap.
- **Image Annotation & Editing**: Independent 3-layer non-destructive canvas with a floating bottom toolbar supporting brush, rectangle, ellipse, arrow, inline text, mosaic blur, `#1`/`#2` numbered comment pins, dual-mode eraser (annotation vs. pixel), 8-handle crop/aspect-locked resize/90° rotate/flip, and undo/redo. Supports overwriting the original image, saving a copy, copying to clipboard, or saving an annotated copy alongside the original and sending `#N` coordinate notes to AI (works for both workspace files and active-conversation artifacts).
- **MP4 Video Preview**: Streams local files via an HTTP Byte-Range endpoint (`/api/file/stream`, supporting `200`/`206`/`416` seeking and large-file streaming) into a native HTML5 `<video>` player with playback speed (`0.5x`–`2x`), loop, mute, resolution/duration/size metadata, keyboard shortcuts (`Space` play/pause, `←`/`→` seek ±5s, `M` mute), tab-switch state restore, one-click timestamp quoting to AI, and incompatible-codec (e.g., HEVC/H.265) hints.

### Workspace File Tree & Conversation Integration

- **Project File Tree**: Automatically syncs single-root or multi-root workspaces via `window.sidecar.getWorkspaceUris()` and `onWorkspaceChange()`. Supports smooth slide-out expand/collapse, lazy directory loading, fuzzy search (with symlink escape and cycle protection), ignored-directory toggle, automatic watcher reconnection, native `fileView` opening, and quick path copy/send.
- **Produced Tabs & File Tracking**: Automatically collects conversation-produced documents into a closeable top tab bar with quick-filter tab search, middle-click close, context menu (Reveal in Tree / Close Others / Close to the Right / Close All), and press-and-hold confirmation on **Close All** to prevent accidental clicks. The preview toolbar includes one-click **Reveal in Tree** and **Reveal in Folder** (system file manager). Open files auto-refresh within 2 seconds of external changes.
- **Quote-to-AI & Anchored Pending Notes**: Selected text or table ranges can be sent straight to AI or staged in the **Pending Notes** basket, supporting multi-document accumulation, workspace/conversation-scoped persistence, inline editing, one-click merged submission, and clickable location-anchor pills that jump back to the exact source (with a `Source changed` indicator when modified).
- **Offline Diff Review, Provenance & Command Palette**: Built-in pure-JS offline Diff Review (Unified/Split modes, inline word diff, hunk quoting) with dirty-editor conflict safety; preview **History** popover linking documents to trajectory steps with a floating **Back to Document** pill; `Ctrl/Cmd+K` Command Palette, `Ctrl/Cmd+Shift+F` scoped content search, Markdown Outline, and `?` keyboard shortcuts cheat sheet.

### Read-Only Conversation Trajectory Inspector

- Strictly read-only parser for `<appDataDir>/brain/<conversationId>/.system_generated/logs/transcript.jsonl`, isolated per host-bound conversation.
- Supports incremental byte-cursor parsing, on-demand streaming expansion of `transcript_full.jsonl`, filtering/search, and one-click preview navigation for document paths referenced in the trajectory.

### Appearance, Language & In-App Updates

- **Offline Themes & UI Language Switch**: The top-right **Appearance & Language** popover offers **Native Default**, **Optical Prism · Auto** (follows host dark/light mode), and four standalone offline palettes — `Obsidian Dark`, `Warm Charcoal`, `Daylight Crystal`, and `Warm Alabaster` — plus a **Reduce spring motion** toggle (respecting `prefers-reduced-motion`) and a built-in **UI Language** switch (`Auto` / `简体中文` / `English`, persisted in `localStorage` and auto-reloading on change).
- **Document Fidelity & Persistence**: Word, PDF, and PPT paper surfaces stay pure `#ffffff` without tinting, while Markdown, code syntax highlighting polarity, Excel tables, and trajectory cards adapt to the active theme. Long-list cards disable `backdrop-filter` for smooth scrolling. Theme preferences are read synchronously in `<head>` from `localStorage` to avoid flicker and persisted atomically to `ui-prefs.json` via `GET/POST /api/ui/prefs` across ports, restarts, and upgrades.
- **In-App Update Center**: Built-in update checker in the top bar (silent check every 6 hours by default) with Markdown changelog preview, optional HTTPS mirror prefix, SHA-256 integrity verification, automatic rollback on failure, and hot-restart reload. Compatible with both offline bundle installs and clean `main`-branch source installs. You can also ask AI to update in chat or run `scripts/update.mjs` directly.

## Quick Start

### Requirements

- **Node.js `>= 20.0.0`** (`>= 22` recommended; verify with `node -v`)
- **Google Antigravity IDE** (with `plugin.json` and `SIDECAR_UI_ENTRYPOINT_AUX_PANE` support)

### Option 1: Offline Bundle (Recommended)

The offline bundle pre-packages all pure-JS frontend dependencies, works across Windows / macOS / Linux, and requires no `npm install`.

1. Download `antigravity-sidecar-studio-v1.6.4-offline.zip` from the [Releases page](https://github.com/burnerous/antigravity-sidecar-studio/releases/latest).
2. Extract it into the Antigravity global plugins directory:
   - **Windows**: `%USERPROFILE%\.gemini\config\plugins\`
   - **macOS / Linux**: `~/.gemini/config/plugins/`
3. Verify there is only one `antigravity-sidecar-studio/` folder level (do not nest `antigravity-sidecar-studio/antigravity-sidecar-studio/`):
   ```text
   ~/.gemini/config/plugins/antigravity-sidecar-studio/
   ├── plugin.json        # plugin.json must sit directly at this level
   ├── assets/
   ├── rules/
   ├── skills/
   └── sidecars/
       └── studio/
           ├── node_modules/
           └── server.mjs
   ```
4. Or download and extract in one command:

   <details>
   <summary>One-line CLI install (Windows PowerShell / macOS & Linux Bash)</summary>

   **Windows (PowerShell)**

   ```powershell
   $pluginsDir = Join-Path $env:USERPROFILE ".gemini\config\plugins"
   New-Item -ItemType Directory -Force -Path $pluginsDir | Out-Null
   $zipPath = Join-Path $env:TEMP "antigravity-sidecar-studio-v1.6.4-offline.zip"
   Invoke-WebRequest -Uri "https://github.com/burnerous/antigravity-sidecar-studio/releases/latest/download/antigravity-sidecar-studio-v1.6.4-offline.zip" -OutFile $zipPath
   Expand-Archive -Path $zipPath -DestinationPath $pluginsDir -Force
   Remove-Item $zipPath -Force
   ```

   **macOS / Linux (Bash)**

   ```bash
   PLUGINS_DIR="$HOME/.gemini/config/plugins"
   mkdir -p "$PLUGINS_DIR"
   curl -fsSL -o /tmp/antigravity-sidecar-studio.zip \
     "https://github.com/burnerous/antigravity-sidecar-studio/releases/latest/download/antigravity-sidecar-studio-v1.6.4-offline.zip"
   unzip -oq /tmp/antigravity-sidecar-studio.zip -d "$PLUGINS_DIR"
   rm -f /tmp/antigravity-sidecar-studio.zip
   ```

   </details>

5. Launch or restart Antigravity and verify `Sidecar Studio` is enabled under **Customizations / Plugins**. Click the `+` button in the top auxiliary pane, or click any `sidecar://` preview link in chat to open it.

### Option 2: Install from Source (Developers)

**Windows (PowerShell)**

```powershell
$pluginsDir = Join-Path $env:USERPROFILE ".gemini\config\plugins"
New-Item -ItemType Directory -Force -Path $pluginsDir | Out-Null
Set-Location $pluginsDir
git clone https://github.com/burnerous/antigravity-sidecar-studio.git
Set-Location ".\antigravity-sidecar-studio\sidecars\studio"
npm ci
npm test   # Optional: run local self-tests
```

**macOS / Linux (Bash)**

```bash
mkdir -p ~/.gemini/config/plugins && cd ~/.gemini/config/plugins
git clone https://github.com/burnerous/antigravity-sidecar-studio.git
cd antigravity-sidecar-studio/sidecars/studio
npm ci
npm test   # Optional: run local self-tests
```

> [!NOTE]
> `xlsx@0.20.3` in `package.json` is fetched directly from SheetJS's official security-patched tarball (`cdn.sheetjs.com`), which npm registry mirrors do not proxy. If downloading `xlsx` is slow in your network environment, use **Option 1 (Offline Bundle)** instead.

## Cross-Platform & Engine Compatibility Matrix

| Format | Windows (with Microsoft Office) | Windows (no Office) / macOS / Linux (with LibreOffice) | Zero-External-Dependency Fallback (All Platforms) |
| :--- | :--- | :--- | :--- |
| `.pptx` | Pure-JS instant render + PowerPoint COM PDF cache + in-place edit | Pure-JS instant render + LibreOffice PDF cache + in-place edit | Pure-JS OOXML render + in-place edit |
| `.docx` | `docx-preview` native layout/in-place edit + `mammoth` + Word COM PDF | `docx-preview` native layout/in-place edit + `mammoth` + LibreOffice PDF | `docx-preview` native layout/in-place edit + `mammoth` |
| `.xlsx` / `.csv` | Full SheetJS preview + `.xlsx` / `.csv` in-place write-back | Same as left | Same as left |
| `.pdf` / `.md` / Code | Local `pdf.js` / `marked` / `KaTeX` / `highlight.js` (identical across platforms) | Same as left | Same as left |
| `.html` / `.htm` | Offline static preview in a `blob:` iframe, plus source view | Same as left | Same as left |
| `.png` / `.jpg` / `.webp` / `.svg` | Local 3-layer Canvas preview & annotation editor (identical across platforms) | Same as left | Same as left |
| `.mp4` | Native HTML5 `<video>` + HTTP Range streaming (identical across platforms) | Same as left | Same as left |

## Security & Architecture

- **Write Boundaries & Atomic Saves**: `POST /api/file/save` blocks writes to `brain/` and paths outside the workspace (including symlink escape detection), enforces optimistic locking via `baseVersion` content digest and `baseMtimeMs`, and performs atomic replacement using an exclusive temp file in the same directory. Locked files return HTTP `423` instead of falling back to unsafe in-place overwrites.
- **Raw Reads, Streaming & Cache Isolation**: `/api/file/raw` and `/api/doc/cache-pdf` enforce `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: default-src 'none'; sandbox`, downgrading `.html` / `.htm` / `.svg` / `.xml` to plain-text MIME types. `/api/file/stream` strictly validates the path allowlist and `.mp4` extension with `nosniff` and sandbox CSP. Cached Office PDFs re-verify authorization against the source file path.
- **HTML Preview Isolation**. The parent page allows only Blob iframe documents with `frame-src blob:` and blocks embedded objects with `object-src 'none'`. The default static preview is strictly offline. It disables scripts and blocks linked resources and cross-document navigation. Enable scripts only for trusted local HTML during the current open. The sandbox, CSP, and browser API hardening restrict network access in that mode. Strict offline enforcement for untrusted active scripts requires host-level network isolation.
- **Frontend Dependency Security**: `xlsx` is pinned to SheetJS official `0.20.3` (`cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`, fixing `CVE-2023-30533` and `CVE-2024-22363`). `pdfjs-dist` uses `3.11.174` for offline non-ESM compatibility with `isEvalSupported: false` enforced at runtime alongside a CSP without `unsafe-eval` to mitigate `CVE-2024-4367`.
- **Cache Directory**: Converted Office PDF caches and temporary task files are stored under host-assigned `ANTIGRAVITY_EXECUTABLE_DATA_DIR/cache/office-pdf/`.

## FAQ

<details>
<summary>1. The sidebar doesn't appear after installation, or the plugin fails to start.</summary>

1. **Check folder depth**: Verify the path is `.../.gemini/config/plugins/antigravity-sidecar-studio/plugin.json` with no nested duplicate folder and no conflicting legacy plugin folder.
2. **Check Node.js version**: Confirm `node -v` outputs `>= 20.0.0`.
3. **Check dependencies**: If installed via `git clone`, run `npm ci` inside `sidecars/studio`, or switch to the prebuilt offline bundle from Releases.

</details>

<details>
<summary>2. Can I use Sidecar Studio without Microsoft Office installed?</summary>

Yes. Microsoft Office (Windows) or LibreOffice (macOS / Linux / Windows without Office) is only used in the background to render pixel-accurate PDF comparison views for `.docx` and `.pptx`. Without them, Word, Excel, CSV, PowerPoint, PDF, and Markdown all preview and edit completely offline using the built-in pure-JS engines.

</details>

<details>
<summary>3. Why does <code>npm test</code> probe for the host <code>sidecar_sdk</code>?</summary>

Inside Antigravity, the host automatically mounts its bundled `sidecar_sdk`. When running `npm test` from a standalone terminal without a local `sidecar_sdk` install, [server.mjs](sidecars/studio/server.mjs) probes the host-bundled SDK at `~/.gemini/antigravity/lib/node_modules/sidecar_sdk/index.mjs`.

</details>

<details>
<summary>4. How do I update or uninstall?</summary>

- **In-App Update (Recommended)**: Click **Check for Updates** in the top-right corner of Sidecar Studio to inspect the changelog and upgrade with one click. You can also ask Antigravity in chat ("Check and update Sidecar Studio") or run `node ~/.gemini/config/plugins/antigravity-sidecar-studio/sidecars/studio/scripts/update.mjs --apply`.
- **Manual Update**: For source installs, run `git pull` in the repo root (and `npm ci` in `sidecars/studio` if dependencies changed). For offline bundle installs, download the latest archive and extract it over the existing folder.
- **Uninstall**: Disable or remove the plugin in Antigravity's Plugin Manager, then delete `~/.gemini/config/plugins/antigravity-sidecar-studio`.

</details>

## Feedback

If you run into preview glitches, editing errors, or installation issues, please open a GitHub Issue (check the [FAQ](#faq) or existing issues first):

- **Channels**: [Report a Bug](https://github.com/burnerous/antigravity-sidecar-studio/issues/new?template=bug_report.yml) · [Request a Feature](https://github.com/burnerous/antigravity-sidecar-studio/issues/new?template=feature_request.yml) · [Browse Issues](https://github.com/burnerous/antigravity-sidecar-studio/issues)
- **Fastest way to share environment info**: Open the **Update & Feedback** modal in the top-right corner of Sidecar Studio and click **Copy Diagnostics** to copy a redacted environment summary (automatically strips local paths, filenames, and OS usernames) ready to paste into a bug report.
- **Startup troubleshooting**: If the pane fails to load, run `npm --prefix sidecars/studio test` in a terminal and include the output, or paste errors from the Antigravity DevTools Console. Redact any sensitive information before attaching screenshots or minimal repro files.

## License & Author

- **Author**: Lu0H1N (GitHub: [@burnerous](https://github.com/burnerous) · Bilibili: `Lu0H1N`)
- **License**: Released under the [MIT License](./LICENSE). [Issues](https://github.com/burnerous/antigravity-sidecar-studio/issues) and [Pull Requests](https://github.com/burnerous/antigravity-sidecar-studio/pulls) are welcome.
