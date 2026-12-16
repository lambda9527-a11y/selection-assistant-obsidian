# Selection Assistant

A floating selection toolbar plugin for [Obsidian](https://obsidian.md) — providing streaming AI translation (with in-place editor replacement and structured word dictionary cards), explanation, summary, prompt optimization, and read-aloud out of the box inside Obsidian on **Windows, macOS, and Linux desktop**, plus an **optional** user-installed Windows companion (`selection-helper.exe`) for system-wide cross-app selection, smart/long-scroll screenshots, and user-managed local Sherpa-ONNX TTS.

---

## Operating Modes / 运行模式

### 1. Built-in Mode (Default — Zero External Binaries)
Works immediately after installing from Obsidian Community Plugins on **Windows, macOS, and Linux desktop**:
- **Floating selection toolbar inside Obsidian**: Drag-select or double-click text in Markdown editors (Live Preview / Source), Reading View, popout windows, or text inputs — or invoke any action from the Command Palette.
- **Draggable, collapsible & hover-paired toolbar**: Reorderable actions (`Translate`, `Copy`, `Explain`, `Read Aloud`, `Summary`, `Optimize Prompt`), 4-button default with an always-available `»` / `«` expand toggle, **per-button 90%-size hover sub-actions** (e.g., hover `Translate` → `Read Aloud`, hover `Explain` → `Summary`, hover `Copy` → `Optimize Prompt`), copy confirmation toast + auto-close, East 24 Solar Terms & West Holidays skin galleries, UI scale, font zoom, and bold/color customization.
- **Streaming AI result card + structured word lookup**: Connects to your configured **OpenAI-compatible** (`/chat/completions`) or **Anthropic** (`/v1/messages`) endpoint with SSE streaming, automatic source language detection, smart primary/secondary target flipping, structured dictionary-card formatting for single words/technical terms (definition, part of speech, IPA, common collocations, and example sentence rendered with clean rich-text formatting), Custom Translation Prompts, and optional `SKILL.md` skills (scoped strictly to `Translate`).
- **Built-in Read Aloud**: Uses the browser/Electron **Web Speech API** with configurable rate, volume, Markdown stripping for smooth speech, and a hover popup menu (`播放原文` / `播放译文` / `播放解释`) at the bottom-right of completed cards.

### 2. Optional Windows Global Companion (`selection-helper.exe`)
Power users on **Windows 10 / 11 (x64)** who also want **system-wide selection outside Obsidian** (including deep multi-webview Electron apps such as Antigravity 2.0), **smart / content-only / long-scroll desktop screenshots**, or **local Sherpa-ONNX CPU TTS** can manually install the optional open-source companion built from `helper/*.cs`:
- Download `selection-helper.exe` from this repository's GitHub Releases (or build it yourself via `npm run build:helper` using Windows' built-in `.NET Framework 4.8` `csc.exe`).
- Place it in `<YourVault>/.obsidian/plugins/selection-assistant/selection-helper.exe` (or configure its local path in **Settings → Selection Assistant → 截图与唤起**).
- This plugin **never** automatically downloads, installs, or updates executables, DLLs, or external dependencies.

---

## Disclosures / 合规与权限披露

Per Obsidian's [Developer Policies](https://docs.obsidian.md/community-directory/developer-policies):

1. **Network use**:
   - **AI translation, explanation, summary, and prompt optimization**: Selected text is sent **only after you explicitly click** an AI action or run an AI command, strictly to the **OpenAI-compatible or Anthropic API endpoint you configure** (e.g., `api.anthropic.com`, `api.openai.com`, or your own local proxy/Ollama instance).
   - **Zero telemetry & zero background network**: No analytics, no crash reporting, no automatic update checks, and no automatic dependency or model downloads.
2. **Accessing files outside of Obsidian vaults**:
   - **Optional local `SKILL.md` rules**: Only reads user-selected Markdown skill files if you explicitly mount or scan local skill directories in **Settings → 提示词与 Skill**.
   - **Optional Windows companion screenshots**: When the user manually installs `selection-helper.exe` and confirms a screenshot, PNG files are saved to the OS-native Pictures directory (or a user-selected folder).
   - **Optional local Sherpa-ONNX TTS**: If you manually download [k2-fsa/sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (`v1.13.8`) runtime libraries and voice models to a local cache directory outside your vault and point Settings to that directory, the plugin inspects those local files read-only and passes the paths to your local Windows companion.
3. **Privacy safeguards**:
   - Selected text and responses are kept only in volatile RAM and wiped on dismiss, replace, or card close.
   - Built-in diagnostics store metadata only (event type, latency, process category) — never selected text or API keys.
   - Password fields and security/credential manager apps are ignored; terminal apps are read-only in companion mode.

---

## Installation & Setup / 安装与配置

### From Obsidian Community Plugins
1. Open **Settings → Community Plugins → Browse** and search for **Selection Assistant**.
2. Install and enable the plugin.
3. Open **Settings → Selection Assistant → 翻译服务**, choose **OpenAI-compatible** or **Anthropic**, set your endpoint, API key (stored in Obsidian Secret Storage), and model ID.

### Optional: Enabling Windows Global Companion Mode
1. Download `selection-helper.exe` from the matching GitHub Release (or run `npm run build:helper` on Windows).
2. Copy `selection-helper.exe` into `<YourVault>/.obsidian/plugins/selection-assistant/` (or specify its local path under **Settings → Selection Assistant → 截图与唤起**).
3. Click **重新检测启动** (or reload Obsidian) to activate global cross-app selection and screenshots.

---

## Building From Source / 本地构建

Prerequisites: Node.js `>= 22.6` (Windows `.NET Framework 4.8` is only required if compiling the optional Windows companion).

```bash
npm install
npm run lint          # Official eslint-plugin-obsidianmd check
npm run typecheck     # Strict TypeScript check
npm test              # Run unit test suite (node:test)
npm run build         # Build ./main.js (cross-platform)

# Optional (Windows / WSL only): build optional Windows companion -> ./dist/selection-helper.exe
npm run build:helper
```

---

## License

[MIT](./LICENSE)
