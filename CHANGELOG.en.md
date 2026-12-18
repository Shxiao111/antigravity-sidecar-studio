# Changelog

[简体中文](./CHANGELOG.md) · **English** · [Back to README](./README.en.md) · [GitHub Releases](https://github.com/burnerous/antigravity-sidecar-studio/releases)

All notable changes to Sidecar Studio (`antigravity-sidecar-studio`) are documented here. Prebuilt offline archives and SHA-256 checksums for each release are available on [GitHub Releases](https://github.com/burnerous/antigravity-sidecar-studio/releases).

## [v1.6.7](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.6.7) (2026-12-18)

- **Non-UTF-8 write protection & lossless EOL/BOM round-trip**:
  - **Strict UTF-8 validation & read-only fallback**: Added strict UTF-8 validation to `GET /api/file/read` and `POST /api/file/save` (returning HTTP `422` / `UNSUPPORTED_ENCODING` when saving to an existing non-UTF-8 or >128 MiB file); frontend automatically switches non-UTF-8 text/Markdown files to read-only preview with a bilingual warning banner (`text.unsupportedEncoding`).
  - **Lossless line-ending & BOM preservation**: `text-viewer.js` and `diff-review.js` preserve original `CRLF` / `LF` / `CR` line endings and UTF-8 BOM across editing, saving, and Diff Review.
- **Deterministic text editor & undo/redo state sync**:
  - Fixed frontend/backend edit state synchronization and verified with randomized edit and undo/redo stress tests.
- **Markdown split-view lifecycle hardening & local image refresh**:
  - **O(1) URL & entry lifecycle**: Fixed `mountedEntries` retention and retired `blob:` URL cleanup across split-view redraws, mode switches, and controller teardown, replacing quadratic `document.images` / cache scans during bulk recovery with O(1) reference tracking.
  - **Automatic invalidation & manual refresh**: Wired `WorkspaceWatcher` path invalidation and overflow `/api/file/stat` revalidation (bounded concurrency, timeout retries, and snapshot guards), plus a Markdown toolbar **Refresh Images** button preserving editor draft, selection, and focus.
- **Test reliability & expanded coverage**:
  - Fixed failure exit propagation in `run-property-tests.mjs`, extracted reusable `studio-harness.mjs`, added `test-text-encoding-and-roundtrip.mjs`, and expanded coverage to 95 unit/integration tests and 45 property tests (11,337 cases).

## [v1.6.6](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.6.6) (2026-12-16)

- **Markdown local image preview & differentiated placeholders (Issue #14)**:
  - **Path resolution & workspace boundary**: Added `markdown-image-utils.js` and `markdown-local-images.js` supporting document-relative paths, workspace root-relative paths (`/assets/...`), local absolute paths, and `file://` URIs (including CJK, spaces, and mixed percent-encoded filenames). Preserves Windows drive paths and `file://` URIs across `DOMPurify` via a per-render `renderer.image` `tokenMap`, loads images through `/api/file/raw` into `blob:` URLs with zero CSP relaxation, blocks unauthorized UNC paths before any filesystem call on both frontend and backend (`security.mjs`), and rejects encoded separators (`%2F` / `%5C`) and non-image extensions.
  - **SVG sanitization & distinct placeholder messages**: Sanitizes `.svg` text with DOMPurify, filters external CSS/attribute `url(...)` references, and serializes standalone XML via `XMLSerializer` before creating `image/svg+xml` blobs. Differentiates loading, not-found (`404`), outside-workspace (`403`), and load-failure placeholders while keeping remote images blocked by default (`viewer.externalImage`).
  - **Concurrency, caching & lifecycle**: Caps concurrent image fetches (4) and per-image bytes (2 MiB SVG / 20 MiB raster), enforces a 100-entry LRU cache that never evicts mounted image URLs, refreshes mounted images in-place via `onWorkspaceChange()` on workspace updates without discarding editor drafts, and revokes object URLs on decode error or controller destruction.
- **Real PDF.js Web Worker & frontend/backend sync-blocking fixes (Issue #12 / PR #13, thanks [@liangshengsheng12333](https://github.com/liangshengsheng12333))**:
  - **Real PDF.js Web Worker**: Removed the main-document `pdf.worker.min.js` script tag so `pdfjs-dist` runs parsing and font transcoding in a real Web Worker; added a visible-page-prioritized serial render queue and `ResizeObserver` baseline checks in `pdf-viewer.js`, and ensured failed loads destroy the worker.
  - **Lazy trajectory loading & backend I/O**: Switched `trajectory-view.js` to lazy-load on tab activation or step jump; extracted `resolveConversationId` (`lib/conversation-id.mjs`) with a 2s TTL cache, skipped brain discovery on `GET /api/workspace/tree`, added `fileVersionCache` with racy-window guards in `server.mjs`, and filtered ignored/Office-temp watch paths in `WorkspaceWatcher`.

## [v1.6.5](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.6.5) (2026-12-15)

- **PPTX region annotation with viewport-independent normalized coordinates, OOXML spatial grounding, and lazy Set-of-Mark (SoM) snapshots (Issue #11)**:
  - **Viewport-independent normalized overlay & PDF render hook**: Extracted pure geometry and OOXML hit-testing helpers into `region-geometry.js` (with Node ESM bridge `lib/region-geometry.mjs`) and a reusable overlay controller in `region-annotator.js`, storing all regions as `{ x, y, w, h } ∈ [0, 1]`. Added an `onPageRendered` hook to `pdf-viewer.js` (`renderPageIntoBox`, supporting single-page, virtualized continuous scroll, and zoom), enabled for PPTX while keeping native PDF untouched for future opt-in.
  - **Visual-to-OOXML spatial grounding**: Enhanced `parsePptxBuffer` in `pptx-viewer.js` to extract `p:cNvPr` (`id`/`name`), placeholder types (with `slideLayout` geometry fallback), non-table `graphicFrame` bounds (Charts & SmartArt), and nested `grpSp` affine scale/translate transforms (`off`/`ext`/`chOff`/`chExt`). Runs AABB intersection against slide elements and returns the top 5 hits sorted by overlap area descending (with `shape_id`, name, kind, and ≤ 40-char excerpt, or an explicit blank/background note on zero hits), alongside both percentage and inch (`1 inch = 914400 EMU`) ranges.
  - **Dual-engine modal interaction & bidirectional queue sync**: Added an **Annotate** toggle to the PPTX toolbar (mutually exclusive with OOXML editing and PDF `.textLayer` text selection) using `setPointerCapture` for drag boxes, click points, click-to-edit, drag-to-translate, `Esc` cancel, and a floating composer popover (**Add to Queue** / **Send Only This** / **Delete** / **Cancel**). Fully wired into global `stagedComments` and `WSAnchoredNotes`: deleting a card removes and renumbers boxes live, while clicking a card jumps to `Slide N` and highlights the target box.
  - **Lazy SoM compositing & isolated snapshot storage**: Caches clean PDF base canvases in an in-memory LRU (cap 16) and lazily composites all active boxes per `(file, slideIndex)` into a single high-DPI `#1/#2` SoM PNG only on send, gracefully degrading to structured text-only grounding when no base image is cached. Added `POST /api/annotation/snapshot` (`lib/annotation-snapshots.mjs`, enforcing token auth, `workspaceGen`, `CONV_ID_RE`, `assertAllowedPath`, PNG signature/`IHDR` validation, and atomic writes) writing to `brain/<convId>/scratch/sidecar-annotations/` for active sessions or `cacheDir/annotations/` in standalone mode with automatic 40-image LRU eviction—never polluting the `.pptx` folder.
  - **Bilingual i18n & tests**: Added full `zh-CN`/`en` i18n keys and styling, `tests/test-region-annotations.mjs` (auth, cross-conversation isolation, path traversal, PNG validation, 40-file LRU pruning, OOXML grounding, and dual-engine UI), and `tests/prop-region-annotations.mjs` (9 properties, 3,000 randomized cases covering normalized/pixel/EMU/inch projections, `grpSp` transforms, and hit-testing invariants).

## [v1.6.4](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.6.4) (2026-12-13)

- **Fix auto-loading conversation artifacts into tabs, tab resurrection on edits, and active file hijacking (Issue #10)**:
  - **Decoupled open tabs from conversation artifacts**: The top tab strip now displays only files explicitly opened by the user (via the file tree, `sidecar://?file=` links, `Ctrl+K`, the welcome screen, or the Chat Files popover). Conversation artifacts are no longer auto-merged into the tab strip, closed tabs no longer resurrect when files change on disk, and polling no longer auto-opens files over the preview stage.
  - **Non-intrusive Chat Files popover & grouped welcome entries**: Replaced the old `Docs Only` tab-strip filter button with an on-demand **Chat Files (`N`)** popover (with built-in `Docs Only / All Files` filtering, `Open` badges, and a lightweight unread dot that appears only for new/updated artifacts during an active session and clears when opened). Opening Sidecar Studio with no restored active tab and no `?file=` parameter now stays on the welcome screen, displaying grouped **Conversation Files** and **Workspace Documents** quick pills.
  - **Server-side workspace-scoped tab persistence**: Added `lib/tab-sessions.mjs` (atomic `dataDir/tab-sessions.json` storage) and `GET/POST /api/workspace/tabs` keyed by normalized workspace root sets so open tabs and active files survive sidecar restarts and port changes. Persists workspace files only (excluding temporary external grants and `brain/<convId>` artifacts), silently prunes deleted files with active-tab fallback on restore, preserves restored tabs while activating `?file=` deep links, switches tab sessions on live workspace changes while preserving dirty unsaved editors, and enforces 30-tab / 30-workspace LRU bounds plus hydration-race protection.
  - **Tests**: Added `tests/test-tab-sessions-api.mjs`, `tests/test-tab-sessions-ui.mjs` (store unit tests, `/api/workspace/tabs` API tests, and JSDOM regressions for Issue #10), plus property-based tests for `TabSessionStore`.

## [v1.6.3](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.6.3) (2026-12-12)

- **Sandboxed offline HTML preview and source toggle (Issue #9)**:
  - **Multi-mode preview & editing**: Opening `.html` / `.htm` files defaults to rendered preview; writable workspace files offer **Preview / Edit / Split (live debounced preview) / Source**, while read-only and truncated files offer **Preview / Source**, preserving save, auto-save, `Ctrl+S`, copy all, and source selection anchors; **Wrap Lines** appears only in Source mode and truncated previews keep the warning and iframe inside a single constrained flex pane.
  - **Strict offline sandbox & single-open script opt-in**: Tightened parent CSP to `frame-src blob:` and rendered HTML inside revoked `blob:` iframes to block both same-origin (Studio localhost) and cross-origin navigation; defaults to `sandbox=""` (scripts disabled) with a **single-open** toolbar toggle to opt into `sandbox="allow-scripts"` for trusted local HTML (never granting `allow-same-origin`, `allow-top-navigation`, `allow-popups`, or `allow-forms`, automatically resetting to disabled on file switch or reopen).
  - **DOM-serialized security preamble & on-demand notice banner**: Parses and serializes HTML through `DOMParser` before emitting the `blob:` document, prepending strict offline CSP, `x-dns-prefetch-control: off`, and (when scripts are enabled) non-configurable hardening for `RTCPeerConnection` / `RTCDataChannel` / `sendBeacon` while stripping `<base>`, `meta refresh`, and network hints and preserving root `lang`/`dir`/`class` attributes even after XML declarations; displays a dismissible notice bar only when executable scripts, event handlers, or blocked external/relative/SVG/CSS `image-set()`/`file:` resources are detected (staying hidden for pure static HTML and inert JSON/template script blocks).
  - **Full ecosystem integration & regression tests**: Added `.html` / `.htm` to document classification (Docs/Media filter), explicit external read-only preview grants (`/api/file/allow-preview`, leaving `/api/file/raw` plain-text downgrade and `ACTIVE_DOC_EXTS` headers untouched), workspace search, transcript references, Diff Review, `sidecar.json`, `rules/AGENTS.md`, and bilingual i18n; added `html-preview.js`, `test-html-preview.mjs` (12 unit tests), and repeatable Edge loopback security verification `test-html-preview-edge.mjs`.

## [v1.6.2](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.6.2) (2026-12-07)

- **Material Symbols Rounded icon library modernization (Issue #8)**:
  - Replaced all 38 workbench UI/navigation icons and 15 file/folder/empty-hero icons with **Google Material Symbols Rounded (Weight 400)**, consolidating all 6 scattered inline `<svg>` controls in `index.html` plus remaining modal `×` close glyphs and `▸`/`▾` tree disclosure arrows (preserving the hold-to-confirm checkmark `stroke-dashoffset` animation and keeping the plugin brand logo `assets/logo.svg` unchanged).
  - **Modern file tree hierarchy & theme parity**: Default Material style pairs soft solid folders (`fill=1`) with outline files (`fill=0`), low-saturation semantic CSS colors, and a restrained 52px rounded card badge for the empty-state hero; fully adapted across Native Default (dark/light) and all four Optical Prism (`obsidian-prism`) palettes, maintaining >= 3:1 contrast for ignored folders in light themes.
  - **Optional Classic file icon toggle**: Added a **File Icon Style** setting (`fileIconStyle`: `Material Minimal` default / `Classic Color Tiles`) in Appearance & Language persisted via `localStorage` and `/api/ui/prefs` with early-boot attribute application; toggling updates file, folder, and empty-hero icons live in place while keeping all toolbar, menu, tab, and modal UI controls consistently on Material Symbols.
  - **100% offline asset extraction & hardening**: Uses dev-only `@material-symbols/svg-400` and deterministic `scripts/sync-icons.mjs` + `icons-manifest.json` to bundle only the required SVG sprites with zero runtime dependencies or external requests after `npm prune --omit=dev`, shipping Apache-2.0 attribution in `sidecars/studio/THIRD_PARTY_NOTICES.md`; hardened `WSIcons` with symbol allowlisting, bounded sizes, safe class tokens, and preview-content isolation, plus `test-icons.mjs` (7 tests) and expanded preference/tree regression tests.

## [v1.6.1](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.6.1) (2026-12-07)

- **Sticky horizontal scrollbar for long Markdown code blocks (Issue #7)**:
  - Upgraded Markdown `<pre>` code blocks across **Rendered**, **Live Edit** (preview state), and **Split** (right preview pane) into an integrated `overflow: clip` frame with a bottom mirror horizontal scrollbar tray, hiding `<pre>`'s duplicate native horizontal scrollbar while keeping trackpad, `Shift+wheel`, and drag-selection scrolling intact.
  - **Bidirectional sync & height threshold**: Synchronizes `scrollLeft` bidirectionally between `<pre>` and the mirror track (including narrowed raw HTML `<pre>` viewports and explicit `ltr`/`rtl` directions), collapses the tray to zero height when not overflowing (with a `1px` fractional-DPI tolerance), docks short overflowing blocks statically at the bottom, and enables `position: sticky; bottom: 0` on tall overflowing code blocks (`>= 120px`) so the bar stays reachable until the block bottom enters the viewport.
  - **Interaction isolation, split preservation & cleanup**: Ignores tray pointer/click/dblclick events so scrolling never accidentally enters edit mode, marks the tray `user-select: none` / `aria-hidden="true"` to keep quote selection clean, recalculates via `ResizeObserver` (with `window.resize` fallback) and Markdown font-size changes, disposes observers and outline cleanly across transitions (`rendered` dblclick → `live`, mode switches, destroy), and preserves code block `scrollLeft` across `split` debounced rebuilds via prefix/suffix/unique-content matching and deferred layout restoration.
  - **Themes & tests**: Full parity across Native Default and Optical Prism (`obsidian-prism`) dark/light skins and Markdown font scaling without affecting DOCX `.ws-reader-paper pre` or `.ws-code-table`; extracted `markdown-code-scrollbar.js` and added `test-sticky-code-scrollbar.mjs` (6 groups) alongside `test-repo-guards.mjs` (13 checks).

## [v1.6.0](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.6.0) (2026-12-06)

- **Dirty-Editor Conflict Safety & Offline Diff Review**:
  - Fixed silent overwrite risk during concurrent edits by separating `loadedBaseVersion` / `loadedBaseMtimeMs` from `observedDiskVersion` / `observedDiskMtimeMs`.
  - Added a pure-JS offline Myers/LCS line and inline word diff engine (`diff-engine.js`) with a full review overlay (`diff-review.js`): Unified / Split views, prev/next hunk navigation, foldable unchanged context, one-click **Quote change to AI**, and automatic invalidation of prior overwrite approvals if the file changes again on disk.
  - Added a bounded session revision ring buffer (`revision-store.js`, up to 6 snapshots per file, 16 MiB total budget) to compare opened, saved, and external revisions.
- **Bidirectional Document ↔ Trajectory Provenance**:
  - Added `GET /api/transcript/file-history` (`lib/artifact-history.mjs`) classifying transcript evidence per authorized file as `Write`, `Read`, or `Mention`.
  - Added the **History** popover (`provenance-panel.js`) in the preview header to jump directly to exact trajectory steps and return via a floating **Back to Document** pill restoring the document and anchor.
- **Clickable Anchored Review Notes**:
  - Upgraded Pending Notes (`anchored-notes.js`) with workspace/conversation-scoped persistence, structured location anchors (text line ranges, PDF pages, Excel sheets/ranges, PPT slides, image pins, video timestamps), source version tracking, one-click jump-to-source pills, and a `Source changed` staleness indicator.
- **Command Palette, Scoped Content Search & Productivity**:
  - Added `Ctrl/Cmd+K` Command Palette and `Ctrl/Cmd+Shift+F` Scoped Content Search (`command-palette.js` + `GET /api/workspace/grep`) supporting `Workspace`, `Open tabs`, and `Produced documents` scopes with literal substring matching, safe text-node highlighting, and jump-to-line; removed the redundant search box from the open-tabs popover and unified the topbar search trigger icon.
  - Added a floating Markdown Outline (`md-outline.js`), `?` Keyboard Shortcuts modal (`shortcuts-modal.js`), Welcome Launchpad quick actions, and a keyboard-accessible pane splitter.
- **Tests & Architecture**:
  - Added `test-v2-backend.mjs` and `test-v2-frontend.mjs` (covering dirty-conflict safety, double-external-change invalidation, XSS text-node rendering, and 1:1 `zh-CN`/`en` key parity) while preserving 100% offline execution, zero build step, zero native binaries, and strict CSP.

## [v1.5.10](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.5.10) (2026-12-06)

- **Persist file tree expand/collapse state (Issue #6)**:
  - Added the wide-screen (`>= 520px`) `treeCollapsed` preference (default `false`) persisted across both `localStorage` and `/api/ui/prefs` (`ui-prefs.json`), surviving deep-link file opens, panel reloads, and dynamic port changes.
  - **Narrow drawer decoupling & breakpoint sync**: Narrow viewports (`< 520px`) always boot with the overlay drawer collapsed, and drawer toggles, file clicks, or backdrop clicks never overwrite the persisted wide-screen preference; listening to `matchMedia('(max-width: 519px)')` automatically collapses on wide-to-narrow resize and restores the saved preference on narrow-to-wide resize.
  - **Temporary reveal & zero-FOUC hydration**: **Locate File** (`revealFileInTree`) temporarily expands the tree for the current session without modifying persisted preferences; `<head>` pre-applies the initial collapsed state with transitionless snapping and hydration race protection, while isolating `applyAppearanceToDom()` from tree collapse state.
  - **Tests & docs**: Expanded `test-ui-prefs.mjs` and `prop-updater-and-prefs.mjs`, and added JSDOM regression suite `test-tree-collapse.mjs` covering the Issue #6 collapse-persistence invariants.

## [v1.5.9](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.5.9) (2026-12-05)

- **Security & Implicit Invariant Hardening**:
  - `security.mjs`: Added `normalizeWinDevicePrefix` to strip/block `\\?\`, `\\.\`, and loopback admin-share (`\\localhost\c$\Windows`) bypasses, and added `resolveWithExistingAncestor` so `assertAllowedPath(..., { mustExist: false })` resolves existing symlink/junction ancestors and blocks non-existent escape paths.
  - `updater.mjs`: Fixed `compareSemver` transitivity across valid and non-semver strings (stratified total order `V_sem > V_other` with `BigInt` numeric prerelease comparison), required non-empty `assetName` in `parseSha256Sums`, and normalized root-directory prefix checks in `extractZipSafely`.
  - `local-opener.mjs`, `transcript.mjs`, `workspace.mjs`, and `markdown-math.js`: Ensured `assertSafeLocalOpenTarget` throws `400 HttpError` on non-strings, enforced UTF-8 byte bounds in `appendBounded`, ignored top-level JSON arrays while advancing `parseJsonlLines` offsets, capped `fuzzyScore` subsequence scores below substring matches (`<= 399` vs `[400, 1000]`) with non-negative `limit`, guarded short math placeholders, and prevented multiline backtick code spans from triggering inline `$` math.
- **Hot-Path Performance Optimizations**:
  - `transcript.mjs`: Added per-request `resolvedCache` / `metaCache` memoization in `extractProducedDocs` and `readTranscriptSteps`, added byte-offset LRU indexing for `readFullTranscriptStep` (with automatic streaming fallback above `32 MiB`), and switched `getCachedTranscriptObjects` to single-FD reads with LRU eviction.
  - `workspace.mjs` & `markdown-math.js`: Optimized `searchWorkspace` with an indexed queue, deferred `lstatSync` on non-symlinks, and a shared `Intl.Collator`; bounded `findClosingDelimiter` scans to line/paragraph limits to eliminate quadratic backtracking on unclosed delimiters.
- **Property-Based Testing & Release Gate**:
  - Added a zero-dependency property-based testing engine (`sidecars/studio/tests/pbt-engine.mjs`) and 4 regression suites covering `v1.0.0`–`v1.5.8` fixes (`npm run test:prop` and `npm run bench`).
  - Integrated `npm run test:prop` into `scripts/release.mjs` and excluded `sidecars/studio/tests/` from staged offline release archives.

## [v1.5.8](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.5.8) (2026-12-05)

- **Fix unresponsive open-tabs quick-switcher button**: Removed the resting `transform: translateY(0)` and permanent `will-change` from `#ws-app :is(.ws-topbar, .ws-produced-strip, #previewHeader)` in `compact-chrome.css` (using `transform: none` at rest and applying `will-change` only during `.is-chrome-animating`), preventing `.ws-produced-strip` from trapping `#openTabsPopover` (and `#closeAllHoldHint`) in a lower stacking context behind `#workbenchPane`.
- **Streamline preview toolbar & switch "Open Locally" to "Reveal in Folder"**:
  - Removed the **Send Path** (`#previewSendPathBtn`) button from the preview header and its narrow-mode `⋯` overflow menu (while keeping the file tree's **Quote / Send File Path to AI** actions).
  - Replaced **Open Locally** with **Reveal in Folder**: runs `explorer.exe /select,"<path>"` on Windows, `open -R` on macOS, and `xdg-open <parentDir>` on Linux. Since revealing a file never executes it, extension-based execution blocking was removed while keeping workspace and active-conversation boundary checks intact; updated bilingual i18n strings and video fallback hints accordingly.

## [v1.5.7](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.5.7) (2026-12-05)

- **Offline LaTeX math rendering in Markdown preview (KaTeX, Issue #5)**:
  - Bundled pure-JS offline `katex` (JS, CSS, and local fonts) supporting `$...$`, `$$...$$`, `\(...\)`, and `\[...\]` across **Rendered**, **Live Edit** (monospace block editor with lossless byte/EOL preservation), and **Split** modes, with horizontal scrolling for wide display equations.
  - Added anti-false-positive guards for inline `$` (skipping currency amounts, env vars, escaped `\$`, and inline/fenced code) and isolated the math extensions from the Release Notes renderer.
- **Security, graceful fallback & LaTeX-preserving quotes**:
  - Uses an isolated `marked.Marked()` instance emitting placeholders through the unchanged `DOMPurify` policy (zero whitelist relaxation), followed by `katex.render` with `trust: false`, `throwOnError: false`, and `maxSize: 10` / `maxExpand: 1000`.
  - Registered `/vendor/katex/katex.min.js`, `katex.min.css`, and `/vendor/katex/fonts/` in `vendorReady` checks and hot-restore routing, with graceful plain-text fallback if `katex` is missing.
  - Quote selection uses a private `WeakMap` to restore genuine rendered formulas to their original `$...$` / `$$...$$` LaTeX source without MathML duplication or forged `data-ws-math-raw` spoofing.
- **Packaging & tests**: Added `markdown-math.js` and `test-markdown-math.mjs`; updated `scripts/release.mjs` to run `npm prune --omit=dev` on the staged offline bundle so test-only `devDependencies` are excluded.

## [v1.5.6](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.5.6) (2026-12-05)

- **Compact & smoothly collapsible header chrome (Issue #4)**:
  - Tightened the top bar, open-tabs strip, and single-line preview header (full path on filename hover), using CSS container queries (`≤ 540px`) to collapse **Locate File**, **Open Locally**, and **Send Path** into a keyboard-accessible `⋯` overflow menu.
  - Added an in-place **Collapse / Expand Header** toggle at the trailing end of the document toolbar plus an `Alt+Z` shortcut, featuring smooth intrinsic-size transitions, reduced-motion fallbacks, `inert` focus isolation, and a collapsed-state **Staged Notes** trigger; automatically restores top bars temporarily on the welcome screen and Trajectory view to prevent getting lost, with state persisted to `localStorage` and `/api/ui/prefs`.
- **Adjustable Markdown font size across all modes (Issue #4)**:
  - Raised the default Markdown font size to `14px` and added `12px–24px` (`1px` step) customization across Rendered, Inline Edit, Source Edit, Split, and Source views (code blocks and Markdown source follow at `-1px`, leaving non-Markdown code files unchanged).
  - Provided synchronized `A- / size / A+` controls in both the Markdown subtoolbar and the **Appearance & Language** popover (click the size value to reset to `14px`), with startup pre-injection to prevent flash and persistence to `localStorage` and `/api/ui/prefs`.
- **Theme parity & internal cleanup**: Full parity across Native Default (dark/light), all 4 Optical Prism palettes, and bilingual `zh-CN`/`en` i18n; extracted `compact-chrome.css`, `compact-chrome.js`, and `test-ui-prefs.mjs`; updated `scripts/check-file-size.mjs` to allow bounded legacy growth and changelogs.

## [v1.5.5](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.5.5) (2026-12-01)

- **English / Simplified Chinese UI language switch (Issue #3)**:
  - Upgraded the Appearance popover to **Appearance & Language**, adding `Auto` / `简体中文` / `English` options (defaulting to `Auto`).
  - `Auto` reads `navigator.language`: locales starting with `zh` display Simplified Chinese, and all others fall back to English. The choice is saved in `localStorage` (`ws-studio-language`), reloads the pane on change, and updates `<html lang>` at startup.
  - Added zero-dependency synchronous `i18n.js` with modular Chinese/English dictionaries (~600 matched keys) covering the top bar, file tree, preview toolbar, all 6 document/media previewers, the Update & Feedback modal, and the conversation trajectory view.
- **English agent rule (Issue #3)**: Rewrote `rules/AGENTS.md` in English and instructed agents to match the preview capsule label to the user's conversation language (`Open <filename> in Sidecar Studio` in English, `在 Sidecar Studio 中打开 <文件名>` in Chinese).
- **Internal cleanup**: Extracted shared frontend helpers to `public/shared.js`, deduplicated backend path and base64 helpers, and added a pre-commit file-size check script (`scripts/check-file-size.mjs`).

## [v1.5.4](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.5.4) (2026-11-30)

- **Global Aux Pane cross-conversation & conversation selection fixes (Issue #2)**:
  - In global mode, valid existing `conversationId` query parameters are now honored first before falling back to local conversation discovery; host-bound conversation IDs remain strictly locked to prevent parameter escalation.
  - Added read-only preview support for cross-conversation `brain/<UUID>/` artifacts in global mode (strictly excluding `.system_generated/`, while keeping writes and local app opening strictly isolated).
- **Manual-confirmation read-only preview for outside-workspace files (Issue #2)**:
  - Unauthorized paths outside the workspace remain blocked with HTTP `403` by default. For supported file types and non-sensitive paths, the preview pane displays the full path alongside an inline **"Read-only preview for this session"** confirmation card.
  - After manual confirmation, the frontend calls `POST /api/file/allow-preview` with `X-Sidecar-Token` to add that single file to a session-scoped LRU allowlist (up to 32 files), showing an **Outside Workspace · Read-only** badge and disabling edit, save, and Open Locally.
- **Deep-link decoding & backend error passthrough (Issue #2)**:
  - Fixed `parseDeepLinkFileParam` double-calling `decodeURIComponent` on paths already decoded by `URLSearchParams`, preserving literal `%20` and `#` in regular paths (stripping only `#L...` line anchors).
  - Unified `app.js` and all 6 document/media previewers (`text`, `docx`, `xlsx`, `pptx`, `pdf`, `image`) to parse and display backend JSON `error` details on non-`2xx` responses.

## [v1.5.3](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.5.3) (2026-11-30)

- **"Open Locally" in the preview toolbar**: Replaced **Open Natively** in the top preview bar with **Open Locally** (opens with the OS default application), backed by a new cross-platform endpoint `POST /api/file/open-local` and `sidecars/studio/lib/local-opener.mjs` (`ProcessStartInfo` with "Open With" fallback on Windows, `/usr/bin/open` on macOS, `xdg-open` on Linux) — zero shell string interpolation, token-authenticated, bounded to workspace and active-conversation `brain`, and blocking executable/shortcut extensions. Updated video decode failure and missing-dependency cards while keeping Antigravity native tab opening in the file tree.
- **In-app feedback & redacted diagnostics**: Added a **Feedback & Diagnostics** card to the top-right **Update & Feedback** modal with one-click copying of a redacted environment summary (plugin version, install mode, OS/Node versions, local conversion engine status — zero local paths or usernames) and direct issue links. Upgraded repository GitHub Issue templates to structured YAML forms (`bug_report.yml`, `feature_request.yml`, `config.yml`).

## [v1.5.2](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.5.2) (2026-11-28)

- **Self-healing offline vendor routes**: `static-registry.mjs` now unconditionally registers fixed allowlisted `/vendor/*` routes and adds a safe dynamic fallback for `pdf.js` static asset directories (with path-traversal and symlink protection). Installing missing `sidecars/studio/node_modules/` after first launch now works without restarting Antigravity.
- **Missing-dependency diagnostics & friendly errors**: Added redacted dependency fields (`vendorReady`, `missingVendorCount`, `missingVendorAssets`) to `/api/health`. All document previewers (Word / Excel / PPT / PDF / Markdown) now check for missing globals upfront and show a clear diagnostic card with one-click **Copy Fix Command** and **Reload Pane** instead of raw `Cannot read properties of undefined (reading 'renderAsync')` exceptions.
- **Smart refresh & automatic recovery reload**: Automatically runs a single loop-guarded reload when dependencies become ready at runtime. Clicking global or preview refresh compares backend `bootId` and dependency readiness, triggering a full reload when a hot restart or dependency recovery is detected (with inline confirmation if unsaved edits exist).

## [v1.5.1](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.5.1) (2026-11-28)

- **Optical Prism micro-interactions & transitions (Optical Prism themes only)**:
  - Added offline motion module `prism-motion.js` across all 4 Optical Prism palettes and Auto mode, providing spring sliding highlight indicators for primary nav tabs, document preview segmented controls, and trajectory filter bars (preserving geometry across DOM rebuilds).
  - Added tactile press bounce to top-bar buttons, document tabs, sheet tabs, and menus, plus 360° refresh spin, 45° appearance button tilt and theme-switch shimmer, breathing update indicator, and subtle count-badge bounce.
  - Added race-free enter/exit transitions for popovers, context menus, selection bars, modals, and toasts, plus directional cross-fade between Workbench and Trajectory views; respects both **Reduce spring motion** and `prefers-reduced-motion`.
- **Smooth slide-out file tree**: Unified wide-screen split pane and narrow-screen drawer into a smooth slide transition, automatically pausing transitions during splitter drag and maintaining `aria-expanded`, `aria-hidden`, and `inert` focus isolation when collapsed.
- **Press-and-hold "Close All" confirmation**: Inspired by UI Moments `hold-confirm` (MIT), changed **Close All** from an instant click to an `1100ms` hold-to-fill progress confirmation with tap hint, near-complete feedback, rollback on early release, and support for mouse, touch, keyboard (`Space`/`Enter`), and reduced motion, plus unit tests for `WSPrismMotion` and `bindHoldConfirm`.

## [v1.5.0](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.5.0) (2026-11-28)

- **Built-in Optical Prism theme engine (MIT, 100% offline)**:
  - Added the top-bar **Appearance** popover to switch between **Native Default**, **Optical Prism · Auto**, and four offline palettes (`Obsidian Dark`, `Warm Charcoal`, `Daylight Crystal`, `Warm Alabaster`), plus a **Reduce spring motion** toggle.
  - `Obsidian Dark` matches Antigravity's neutral obsidian (`#09090b`) and frosted graphite toolbar with 1px top highlights, crisp white primary buttons, and high-contrast semantic colors.
  - Separates chrome styling from document fidelity: Word, PDF, and PPT paper stays pure `#ffffff`, while Markdown, code syntax highlighting (`hljs-dark.css` / `hljs-light.css`), Excel tables, and trajectory cards adapt to the theme. Long-list cards disable `backdrop-filter` for smooth scrolling.
  - Dual-layer persistence: synchronous `localStorage` read in `<head>` prevents startup flash, paired with atomic allowlisted `GET/POST /api/ui/prefs` (`ui-prefs.json`) so preferences survive port changes and upgrades.
- **Native offline MP4 video preview**:
  - Added local HTTP Byte-Range streaming endpoint `/api/file/stream` (`200`/`206`/`416` seeking, `HEAD` support, strict path and `.mp4` extension isolation headers).
  - Drives a native HTML5 `<video>` player with speed (`0.5x`–`2x`), loop, mute, keyboard shortcuts, tab-switch state restore, and one-click **Quote Timestamp** to AI.

## [v1.4.1](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.4.1) (2026-11-26)

- **Direct file opening via `sidecar://` deep links (`?file=<path>`)**:
  - Improved `?file=` parsing (`parseDeepLinkFileParam` / `openDeepLinkFile`) for Windows paths, `file:///C:/...`, `file:///Users/...`, percent-encoded CJK/spaces/parentheses/`#`, `#L10-L20` line-anchor stripping, and relative/workspace path resolution across Office, PDF, Markdown, image, and code files.
  - Cleans `file` / `uri` / `path` query params via `history.replaceState` (preserving `conversationId`) and listens to `popstate` for in-page link navigation.
- **Spurious auto-refresh toast fix**: Fixed the `activeFileSig` baseline and `workspaceGen` race on deep-linked file open so the auto-refresh notice no longer triggers falsely 2 seconds after load, and prevented `pollProducedDocs` from switching away from an initial deep-linked file.
- **Expanded extensions & prompt rules**: Added `.md` and `.csv` to `sidecar.json` `file_extensions`, and updated `rules/AGENTS.md` and `skills/sidecar-studio/SKILL.md` to emit direct `sidecar://` preview links for supported deliverables.

## [v1.4.0](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.4.0) (2026-11-25)

- **In-app Update Center**:
  - Added a top-bar Update Center button with a green badge for new releases, silent checks every 6 hours after startup, and a post-restart **"Updated to vX.Y.Z"** notice.
  - Displays current vs. latest versions, safe Markdown changelog rendering, inline confirmation for unsaved edits, live download/extraction progress, and automatic reconnect/reload; advanced options include auto-check toggle, optional HTTPS mirror prefix, CLI command copy, and AI-assisted upgrade.
- **Dual-mode safe upgrade engine (Offline Bundle / Git Source)**:
  - **Offline Bundle mode**: Enforces HTTPS and official GitHub domain allowlists (validating every redirect hop), SHA-256 verification, and a zero-dependency pure-Node Central Directory ZIP extractor (blocking Zip-Slip, symlinks, and Zip Bombs). Skips `node_modules` replacement when `package-lock.json` is unchanged; writes `server.mjs` second-to-last and `plugin.json` last, with automatic rollback on any failure.
  - **Git Source mode**: Only allows `git fetch --tags origin && git pull --ff-only origin main` (plus `npm ci` when needed) on a clean `main` branch, blocking dirty working trees or non-`main` branches.
  - **Proxy & mirror safeguards**: Respects `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY`; requires an official SHA-256 checksum whenever a custom HTTPS mirror prefix is configured.
- **In-chat CLI & `SHA256SUMS.txt` release integration**:
  - Added `sidecars/studio/scripts/update.mjs` (`--check`, `--apply`, `--force`, `--mirror`, `--json`) and updated `skills/sidecar-studio/SKILL.md` for in-chat update checks and upgrades.
  - Updated `scripts/release.mjs` to generate and upload `SHA256SUMS.txt`, paired with a 302-redirect fallback when GitHub API rate limits hit.

## [v1.3.0](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.3.0) (2026-11-25)

- **Markdown "Live Edit" mode**:
  - **Block-level lossless in-place editing**: Click any heading, paragraph, list, blockquote, table, or code block in preview to edit in place while preserving typography and keeping untouched regions byte-for-byte intact; double-click any paragraph in Rendered Preview to jump straight into Live Edit at that block.
  - **Interactive task lists**: Click `- [ ]` / `- [x]` checkboxes directly to toggle and auto-save.
  - **Quick formatting bar & editing UX**: Active blocks show a `B` / `I` / `` ` `` / `H2` / `H3` / `List` / `Quote` / `+ Block` / `Delete` / `Done` bar with `Ctrl/Cmd+B/I/E`, `Ctrl/Cmd+S`, `Tab` indent, `↑`/`↓` cross-block navigation, and native IME composition; preserves `\r\n`/`\n`, UTF-8 BOM, and reference-link definitions via `marked.lexer` offset mapping.
- **Built-in "Pending Notes" basket & sandbox clear fix**:
  - Replaced single-item staging with a native, conversation-scoped, `localStorage`-persisted Pending Notes queue that accumulates quotes across multiple documents with a live top-bar counter.
  - Clicking **Pending Notes** opens a popover to review quoted text, jump to source files, edit notes inline, delete items, copy all, or merge and send to AI in one click (preserving the queue on failure).
  - Replaced `window.confirm()` (blocked in sandboxed `<iframe>`) with an inline 3-second double-click confirmation on **Clear**.

## [v1.2.0](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.2.0) (2026-11-24)

- **Offline image annotation & editing previewer (`image-viewer.js`)**:
  - Runs 100% offline with an independent 3-layer non-destructive canvas and floating bottom toolbar.
  - **Annotation tools**: Brush, rectangle, ellipse, arrow, inline canvas text, and mosaic blur with a 6-color palette and 4 stroke widths.
  - **Numbered comment pins**: Click or drag to place `#1`/`#2` draggable pins with inline comments.
  - **Dual-mode eraser**: Annotation eraser (leaves base image untouched) and pixel eraser (transparent erase with checkerboard preview).
  - **Crop, resize & rotate**: 8-handle free crop plus `1:1` / `16:9` / `4:3` aspect presets, aspect-locked resize, 90° rotation, and horizontal/vertical flip.
  - **Save & send to AI**: Supports `Ctrl+Z` / `Ctrl+Shift+Z` undo/redo, `Ctrl+Wheel` zoom, `Space+Drag` pan, overwrite original (protecting `.svg`/`.gif`/`.bmp`/`.ico`), save PNG copy, copy to clipboard, and one-click save alongside original + send `#N` coordinate notes to the active conversation.
- **Safe save-as endpoint (`POST /api/file/save-as`)**: Validates `.png`/`.jpg`/`.jpeg`/`.webp` allowlist, single-segment filenames, and symlink safety with atomic same-directory writes and auto-incrementing names; allows saving next to active-conversation `brain/` artifacts while strictly blocking `.system_generated/` and cross-conversation directories.

## [v1.1.0](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.1.0) (2026-11-23)

- **Tab bar UX enhancements**:
  - Added a **Close All** button on the right of the tab bar (auto-hidden when empty, checks unsaved edits before closing).
  - Added an open-tabs quick-filter dropdown with count badge, filename/relative-path filtering, `Enter` jump, and per-item quick close.
  - Added tab context menu (Reveal in Tree, Close Tab, Close Others, Close to the Right, Close All) and middle-click close, plus auto-scrolling the active tab into view.
- **Reveal in File Tree**: Added a **Reveal in Tree** button in the preview toolbar that switches to Workbench, expands nested directories (automatically revealing ignored folders), scrolls to center, and highlights the file.
- **Long conversation trajectory performance**:
  - Switched the trajectory list from Flexbox to block flow with `content-visibility: auto` and `contain: layout style` on step cards to prevent full-list reflows when expanding a single panel.
  - Lazy-mounted collapsible card bodies (thinking / tool args / tool output) and `JSON.stringify` on expand while remembering open state.
  - Made **"Load full text"** replace a single card in place, changed `2.5s` polling to tail-only incremental appends, batched long lists via `requestAnimationFrame`, and added a pre-indexed search cache with `120ms` debounce.

## [v1.0.0](https://github.com/burnerous/antigravity-sidecar-studio/releases/tag/v1.0.0) (2026-11-21)

Initial open-source release of Sidecar Studio, bringing a workspace file tree, multi-format offline document preview & editing, and a read-only conversation trajectory inspector into the Google Antigravity auxiliary pane.

- **Multi-format offline preview & in-place editing**:
  - **Word (`.docx`)**: Native layout via `docx-preview` with bookmark/mixed-run protection, `mammoth` clean reading view, Word COM / LibreOffice PDF view, and atomic write-back.
  - **Excel / CSV (`.xlsx` / `.xls` / `.csv`)**: Powered by SheetJS `0.20.3` with formula preservation, multi-sheet switching, search/filter, UTF-8 / GB18030 detection, and cell-range quoting to AI as Markdown tables.
  - **PowerPoint (`.pptx`)**: Instant pure-JS OOXML rendering and in-place editing, with background PowerPoint COM / LibreOffice upgrade to a pixel-accurate slide view.
  - **PDF / Markdown / Images / Code**: Bundled `pdfjs-dist` (`isEvalSupported: false`) with outline and lazy rendering, split Markdown preview, and syntax highlighting.
- **Quote-to-AI workflow**: Select text or table cells and click **Quote to AI** to send directly to chat, with <2s auto-refresh after AI edits.
- **Workspace file tree & read-only trajectory inspector**: Auto-syncs single/multi-root workspaces and parses `transcript.jsonl` / `transcript_full.jsonl` strictly read-only.
