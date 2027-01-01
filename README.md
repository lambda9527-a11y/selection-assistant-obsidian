# Selection Assistant

A floating selection toolbar plugin for [Obsidian](https://obsidian.md) — providing streaming AI translation (with in-place editor replacement, structured word dictionary cards, AI failure recovery actions, and clipboard image translation), explanation, summary, prompt optimization, and read-aloud out of the box inside Obsidian on **Windows, macOS, and Linux desktop**, plus **optional** user-installed desktop companions (`selection-helper.exe` for Windows and `selection-helper-darwin` for macOS) for system-wide cross-app selection, smart/long-scroll screenshots, screenshot translation & local OCR text extraction, and user-managed local Sherpa-ONNX TTS.

---

## Operating Modes / 运行模式

### 1. Built-in Mode (Default — Zero External Binaries)
Works immediately after installing from Obsidian Community Plugins on **Windows, macOS, and Linux desktop**:
- **Multi-window desktop floating cards (`Alt+A`) & right-sidebar translation companion**: Open independent desktop floating translation cards near your cursor via `Alt+A` (`Alt+Shift+N` parallel card, `Alt+Shift+I` incognito card, or 📌 pin any in-app card to a floating window), or dock/manage multiple tabs inside Obsidian's Right Sidebar. Includes live model catalog refresh & dropdown model picker, translated-text font dimmer (`+` / `−`), Dark / Light / Follow System theme switch, code-block copy buttons, URL click-to-copy & `Ctrl`+click open, Secret Guard protection against pasting API keys/private keys, and optional default URL/code translation skip.
- **Floating selection toolbar inside Obsidian (including `Ctrl+A` / `⌘+A` compact input toolbar)**: Drag-select or double-click text in Markdown editors (Live Preview / Source), Reading View, popout windows, or text inputs — or press `Ctrl+A` / `⌘+A` inside non-empty editable inputs to pop up a compact `Translate` + `Optimize Prompt` toolbar (`»` expands the rest).
- **Draggable, collapsible & hover-paired toolbar**: Reorderable actions (`Translate`, `Copy`, `Explain`, `Read Aloud`, `Summary`, `Optimize Prompt`), 4-button default with an always-available `»` / `«` expand toggle, **per-button 90%-size hover sub-actions** (e.g., hover `Translate` → `Read Aloud`, hover `Explain` → `Summary`, hover `Copy` → `Optimize Prompt`), copy confirmation toast + auto-close, East 24 Solar Terms & West Holidays skin galleries, UI scale, font zoom, and bold/color customization.
- **Streaming AI result card + structured word lookup + error recovery**: Connects to your configured **OpenAI-compatible** (`/chat/completions`) or **Anthropic** (`/v1/messages`) endpoint with SSE streaming, automatic source language detection, smart primary/secondary target flipping, structured dictionary-card formatting for single words/technical terms (definition, part of speech, IPA, common collocations, and example sentence rendered with clean rich-text formatting), Custom Translation Prompts, optional `SKILL.md` skills (scoped strictly to `Translate`), and contextual **Retry** / **Open Settings** recovery buttons on transient network/rate-limit/timeout or auth/config errors.
- **Cross-platform Clipboard Image Translation (`Translate clipboard image`)**: Run the Command Palette command **Translate clipboard image** on Windows, macOS, or Linux to read the current clipboard image (only when you explicitly invoke the command), resize/compress it locally, and stream a translation from your configured Vision-capable endpoint (reusing your main connection by default, or an optional independent Vision Profile in **Settings → 截图与唤起 → 截图翻译**).
- **Built-in Read Aloud**: Uses the browser/Electron **Web Speech API** with configurable rate, volume, Markdown stripping for smooth speech, and a hover popup menu (`播放原文` / `播放译文` / `播放解释`) at the bottom-right of completed cards.

### 2. Optional Desktop Global Companions (`selection-helper.exe` & `selection-helper-darwin`)
Power users on **Windows 10 / 11 (x64)** or **macOS 13+ (universal2)** who also want **system-wide selection outside Obsidian** (including deep multi-webview Electron apps such as Antigravity 2.0), **smart / content-only / long-scroll desktop screenshots**, **desktop screenshot translation & OCR text extraction**, or **local Sherpa-ONNX CPU TTS** can manually install the optional open-source companion built from `helper/*.cs` or `helper-macos/*.swift`:
- **Screenshot Translation & Text Extraction (`截图翻译` / `提取全文`)**: Capture any screen region from the floating toolbar (`Screenshot` hover → `Screenshot Translate`), quick toolbar, Command Palette, or an optional custom global hotkey. Defaults to **local OCR** (**Windows WinRT OCR** or **macOS Vision OCR** — image pixels stay 100% on-device; only extracted text is sent to your configured translation LLM), or optionally switches to **Multimodal Vision LLM** (using either your main connection or an independent Vision Profile) with **Retry**, **Open Settings**, and one-click **Switch to Local OCR** error recovery actions on the floating card. On Windows, hovering over **`仅正文`** exposes the **`提取全文`** sub-action to OCR the locked region into a copyable plain-text card without modifying the clipboard until you click Copy.
- **macOS companion permissions**: `selection-helper-darwin` uses macOS **Accessibility** (for cross-app selection reading/replacement), **Screen Recording** (optional for non-interactive capture; otherwise falls back to interactive system `screencapture`), and `AVSpeechSynthesizer` (plus user-managed local Sherpa-ONNX libraries/models).
- Download `selection-helper.exe` (Windows) or `selection-helper-darwin` (macOS) from this repository's GitHub Releases (or build it yourself via `npm run build:helper` / `npm run build:helper:macos`).
- Place it in `<YourVault>/.obsidian/plugins/selection-assistant/` (or configure its local path in **Settings → Selection Assistant → 截图与唤起**).
- This plugin **never** automatically downloads, installs, or updates executables, DLLs, dylibs, or external dependencies.

---

## Disclosures / 合规与权限披露

Per Obsidian's [Developer Policies](https://docs.obsidian.md/community-directory/developer-policies):

1. **Network use**:
   - **AI translation, explanation, summary, prompt optimization, and model catalog refresh**: Text is sent **only after you explicitly click** an AI action, click **Retry**, trigger a clipboard floating card (`Alt+A` when auto-translate is enabled and Secret Guard passes), or click **Refresh models** (`/models` on your configured endpoint), strictly to the **OpenAI-compatible or Anthropic API endpoint you configure** (e.g., `api.anthropic.com`, `api.openai.com`, or your own local proxy/Ollama instance).
   - **Clipboard & screenshot image translation / local OCR**:
     - Built-in Mode **Translate clipboard image** reads the clipboard image **only when you explicitly run the command**, resizes/compresses it locally, and sends the encoded image solely to your configured Vision-capable endpoint (main connection or independent Vision Profile).
     - Optional Desktop Companions **Screenshot Translation** and Windows **`提取全文`** default to **local OCR** (**Windows WinRT OCR** / **macOS Vision OCR**) so screenshot pixels never leave your machine (only recognized text is sent to your configured LLM for translation, and `提取全文` makes zero network requests). Switching the engine to **Multimodal Vision LLM** sends the captured region image solely to your configured Vision endpoint after you confirm the capture.
   - **Zero telemetry & zero background network**: No analytics, no crash reporting, no automatic update checks, and no automatic dependency or model downloads.
2. **Accessing files outside of Obsidian vaults**:
   - **Local Electron preload shim (`floating-preload.cjs`)**: Desktop floating `BrowserWindow` cards run with `contextIsolation: true` and `nodeIntegration: false`. Because Obsidian's Community Plugins installer downloads `main.js`, `manifest.json`, and `styles.css`, the plugin materializes its built-in 14-line `contextBridge` IPC preload shim (`floating-preload.cjs`) inside its own plugin folder on startup if missing (100% local static string, zero network requests).
   - **Optional local `SKILL.md` rules**: Only reads user-selected Markdown skill files if you explicitly mount or scan local skill directories in **Settings → 提示词与 Skill**.
   - **Optional desktop companion screenshots**: When the user manually installs `selection-helper.exe` or `selection-helper-darwin` and confirms a screenshot, PNG files are saved to the OS-native Pictures directory (or a user-selected folder).
   - **Optional macOS companion staging cache**: On macOS, when the user manually places `selection-helper-darwin`, the plugin stages an executable copy into `~/Library/Caches/obsidian-selection-assistant/bin/selection-helper-darwin` so it can be launched cleanly with execute permissions without modifying vault files.
   - **Optional local Sherpa-ONNX TTS**: If you manually download [k2-fsa/sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (`v1.13.8`) runtime libraries and voice models to a local cache directory outside your vault and point Settings to that directory, the plugin inspects those local files read-only and passes the paths to your local desktop companion.
3. **Privacy safeguards**:
   - Selected text and responses are kept only in volatile RAM and wiped on dismiss, replace, or card close.
   - Built-in diagnostics store metadata only (event type, latency, process category) — never selected text or API keys.
   - Password fields and security/credential manager apps (including macOS `Keychain Access`, `Passwords`, `SecurityAgent`, `coreautha`, and `loginwindow`) are ignored; terminal apps (including `Terminal`, `iTerm2`, `Warp`, `Ghostty`, `Rio`, `cmux`, `zsh`, and `fish`) are read-only in companion mode.

---

## Installation & Setup / 安装与配置

### From Obsidian Community Plugins
1. Open **Settings → Community Plugins → Browse** and search for **Selection Assistant**.
2. Install and enable the plugin.
3. Open **Settings → Selection Assistant → 翻译服务**, choose **OpenAI-compatible** or **Anthropic**, set your endpoint, API key (stored in Obsidian Secret Storage), and model ID.

### Optional: Enabling Desktop Global Companion Mode
1. Download `selection-helper.exe` (Windows) or `selection-helper-darwin` (macOS) from the matching GitHub Release (or run `npm run build:helper` / `npm run build:helper:macos`).
2. Copy the binary into `<YourVault>/.obsidian/plugins/selection-assistant/` (or specify its local path under **Settings → Selection Assistant → 截图与唤起**).
3. Click **重新检测启动** (or reload Obsidian) to activate global cross-app selection and screenshots. On macOS, grant **Accessibility** permission in **System Settings → Privacy & Security → Accessibility** if prompted (use the CTA button in **Settings → Selection Assistant → 安全与诊断**).

---

## Building From Source / 本地构建

Prerequisites: Node.js `>= 22.6` (Windows `.NET Framework 4.8` is only required for `build:helper`; macOS Xcode Command Line Tools `swiftc` is only required for `build:helper:macos`).

```bash
npm install
npm run lint          # Official eslint-plugin-obsidianmd check
npm run typecheck     # Strict TypeScript check
npm test              # Run unit test suite (node:test)
npm run build         # Build ./main.js (cross-platform)

# Optional (Windows / WSL only): build optional Windows companion -> ./dist/selection-helper.exe
npm run build:helper

# Optional (macOS only): build optional macOS universal2 companion -> ./dist/selection-helper-darwin
npm run build:helper:macos
```

---

## License

[MIT](./LICENSE)
