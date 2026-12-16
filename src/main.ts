import { FileSystemAdapter, Notice, Plugin } from "obsidian";
import {
	DEFAULT_SCREENSHOT_HOTKEY,
	normalizeHotkeyString,
	resolveEffectiveScreenshotDir,
} from "./capture-paths.ts";
import { normalizeSkinCategory, normalizeSkinId } from "./skins.ts";
import { resolveConnection, resolveEndpoint, type ApiKeys, type Connection, type Endpoint } from "./connection.ts";
import { detectLanguage, type Detection } from "./detect.ts";
import { HelperBridge, type HelperStatusSnapshot } from "./helper-bridge.ts";
import { InAppOverlayManager, InAppSpeechController } from "./in-app-overlay.ts";
import { getLanguage, resolveSmartTargetLanguage, type Language } from "./languages.ts";
import {
	probeObsidianContentRect,
	probeObsidianSelection,
	probeObsidianSubRegions,
	readObsidianSelection,
	replaceObsidianSelection,
	type TargetWindowBounds,
} from "./obsidian-bridge.ts";
import {
	getCatalogModelById,
	getRuntimeInstallDir,
	inspectLocalTtsModelDir,
	inspectSherpaRuntimeDir,
	listCatalogModelStatuses,
	resolveActiveSherpaPayload,
	resolveEffectiveTtsStorageDir,
	type CatalogModelStatus,
	type RuntimeInspectionResult,
} from "./offline-tts.ts";
import {
	canOfferReplace,
	clampScale,
	DEFAULT_SETTINGS,
	DiagnosticBuffer,
	MAX_FONT_SCALE,
	MAX_TOOLBAR_SCALE,
	MIN_FONT_SCALE,
	MIN_TOOLBAR_SCALE,
	normalizeCustomTtsModels,
	normalizeHexColor,
	normalizeProcessList,
	normalizeSherpaSpeakerId,
	normalizeSherpaThreads,
	normalizeTtsEngine,
	resolveToolbarLayout,
} from "./policy.ts";
import { isWordLookupCandidate } from "./prompt.ts";
import { SelectionAssistantSettingTab } from "./settings-tab.ts";
import {
	discoverLocalSkills,
	normalizeCustomPrompt,
	normalizeCustomTranslationSkills,
	normalizeSkillPathList,
	resolveActiveTranslationSkills,
	type DiscoveredSkill,
} from "./translation-skills.ts";
import { startSelectionTranslation } from "./translator.ts";
import {
	TranslationCancelled,
	type ActiveSkillInstruction,
	type CardActionMode,
	type CustomTtsModelEntry,
	type DiagnosticRecord,
	type Editability,
	type HelperEvent,
	type SelectionAssistantSettings,
	type SherpaTtsPayload,
	type TranslationJob,
} from "./types.ts";

const CARD_ACTION_META: Record<CardActionMode, { title: string; doneEvent: string }> = {
	translate: { title: "翻译", doneEvent: "translated" },
	summary: { title: "总结", doneEvent: "summarized" },
	optimize_prompt: { title: "提示词优化", doneEvent: "optimized_prompt" },
	explain: { title: "解释", doneEvent: "explained" },
};

function formatErrorMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

function isCardActionMode(action: string): action is CardActionMode {
	return action === "translate" || action === "summary" || action === "optimize_prompt" || action === "explain";
}

function extractWindowBounds(ev: {
	winX?: number;
	winY?: number;
	winW?: number;
	winH?: number;
}): TargetWindowBounds | undefined {
	if (
		typeof ev.winX === "number" &&
		typeof ev.winY === "number" &&
		typeof ev.winW === "number" &&
		typeof ev.winH === "number"
	) {
		return { x: ev.winX, y: ev.winY, w: ev.winW, h: ev.winH };
	}
	return undefined;
}

function hydrateSettings(
	saved: Partial<SelectionAssistantSettings> | null,
	vaultBase: string | undefined,
): { settings: SelectionAssistantSettings; migrated: boolean } {
	const boolOr = (val: unknown, fallback: boolean): boolean => (typeof val === "boolean" ? val : fallback);
	const trimmedStr = (val: unknown): string => (typeof val === "string" ? val.trim() : "");
	const layout = resolveToolbarLayout(saved);
	return {
		migrated: layout.migrated,
		settings: {
			...DEFAULT_SETTINGS,
			...saved,
			helperExePath: trimmedStr(saved?.helperExePath),
			toolbarScale: clampScale(saved?.toolbarScale, MIN_TOOLBAR_SCALE, MAX_TOOLBAR_SCALE, DEFAULT_SETTINGS.toolbarScale),
			translationFontScale: clampScale(
				saved?.translationFontScale,
				MIN_FONT_SCALE,
				MAX_FONT_SCALE,
				DEFAULT_SETTINGS.translationFontScale,
			),
			toolbarFontBold: boolOr(saved?.toolbarFontBold, DEFAULT_SETTINGS.toolbarFontBold),
			toolbarTextColor: normalizeHexColor(saved?.toolbarTextColor),
			toolbarOrder: layout.toolbarOrder,
			toolbarHoverEnabled: layout.toolbarHoverEnabled,
			toolbarHoverMap: layout.toolbarHoverMap,
			toolbarLayoutVersion: layout.toolbarLayoutVersion,
			translationCustomPrompt:
				typeof saved?.translationCustomPrompt === "string"
					? normalizeCustomPrompt(saved.translationCustomPrompt)
					: DEFAULT_SETTINGS.translationCustomPrompt,
			wordDictionaryCardEnabled: boolOr(
				saved?.wordDictionaryCardEnabled,
				DEFAULT_SETTINGS.wordDictionaryCardEnabled,
			),
			enabledSkillPaths: normalizeSkillPathList(saved?.enabledSkillPaths, { vaultBasePath: vaultBase }),
			extraSkillPaths: normalizeSkillPathList(saved?.extraSkillPaths, { vaultBasePath: vaultBase }),
			customTranslationSkills: normalizeCustomTranslationSkills(saved?.customTranslationSkills),
			ttsEngine: normalizeTtsEngine(saved?.ttsEngine),
			ttsSherpaModelId: trimmedStr(saved?.ttsSherpaModelId),
			ttsSherpaSpeakerId: normalizeSherpaSpeakerId(saved?.ttsSherpaSpeakerId),
			ttsSherpaThreads: normalizeSherpaThreads(saved?.ttsSherpaThreads),
			ttsModelStorageDir: trimmedStr(saved?.ttsModelStorageDir),
			customTtsModels: normalizeCustomTtsModels(saved?.customTtsModels),
			skinCategory: normalizeSkinCategory(saved?.skinCategory),
			eastSkinId: normalizeSkinId("east", saved?.eastSkinId),
			westSkinId: normalizeSkinId("west", saved?.westSkinId),
			screenshotSaveDir: trimmedStr(saved?.screenshotSaveDir),
			screenshotWindowFocusEnabled: boolOr(
				saved?.screenshotWindowFocusEnabled,
				DEFAULT_SETTINGS.screenshotWindowFocusEnabled,
			),
			screenshotHotkey: normalizeHotkeyString(saved?.screenshotHotkey, DEFAULT_SCREENSHOT_HOTKEY),
			screenshotHotkeyDirectCapture: boolOr(
				saved?.screenshotHotkeyDirectCapture,
				DEFAULT_SETTINGS.screenshotHotkeyDirectCapture,
			),
			altRightClickToolbarEnabled: boolOr(
				saved?.altRightClickToolbarEnabled,
				DEFAULT_SETTINGS.altRightClickToolbarEnabled,
			),
			blacklist: normalizeProcessList(Array.isArray(saved?.blacklist) ? saved.blacklist : DEFAULT_SETTINGS.blacklist),
		},
	};
}

interface ActiveTranslationSession {
	token: string;
	host: "companion" | "inapp";
	mode: CardActionMode;
	/** Kept strictly in volatile RAM for re-translation on target switch; cleared on dismiss/replace/cancel. */
	sourceText: string;
	detection: Detection;
	processName: string;
	editability: Editability;
	isObsidian: boolean;
	job?: TranslationJob;
}

export default class SelectionAssistantPlugin extends Plugin {
	settings: SelectionAssistantSettings = { ...DEFAULT_SETTINGS };
	readonly diagnostics = new DiagnosticBuffer(40);

	private helper!: HelperBridge;
	private inAppOverlay!: InAppOverlayManager;
	private testSpeech!: InAppSpeechController;
	private popoutDisposers = new Map<Window, () => void>();
	private wasCompanionRunning = false;
	private statusBarEl?: HTMLElement;
	private activeSession: ActiveTranslationSession | null = null;
	private diagListeners = new Set<() => void>();
	private uiPrefsListeners = new Set<() => void>();
	private saveTimer: number | null = null;

	async onload(): Promise<void> {
		const saved = (await this.loadData()) as Partial<SelectionAssistantSettings> | null;
		const hydrated = hydrateSettings(saved, this.getVaultBasePath());
		this.settings = hydrated.settings;
		if (hydrated.migrated) {
			this.scheduleSaveSettings(1000);
		}

		this.testSpeech = new InAppSpeechController({
			onError: (msg) => {
				new Notice(msg);
				this.recordDiagnostic({
					event: "tts_error",
					reason: msg,
					processName: "obsidian",
					strategy: "inapp",
				});
			},
		});

		this.helper = new HelperBridge(this.app, this.manifest.id, {
			onEvent: (ev) => this.handleHelperEvent(ev),
			onStatusChange: (status) => {
				const nowRunning = status.state === "running";
				if (nowRunning && !this.wasCompanionRunning) {
					if (this.activeSession?.host === "inapp") {
						this.clearActiveSession(true);
					}
					this.inAppOverlay?.dismissAll();
				}
				this.wasCompanionRunning = nowRunning;
				this.updateStatusBar();
				this.notifyDiagnostics();
			},
			onDiagnostic: (event, reason) => {
				this.recordDiagnostic({ event, reason });
			},
		});
		this.helper.setCustomHelperPath(this.settings.helperExePath);

		this.inAppOverlay = new InAppOverlayManager({
			app: this.app,
			getSettings: () => this.settings,
			isDarkTheme: () => this.currentTheme() === "dark",
			isYieldedToCompanion: () => this.isCompanionRunning(),
			onStartAiAction: (req) => this.handleInAppAiAction(req),
			onCancelAiAction: () => {
				if (this.activeSession?.host === "inapp") {
					this.clearActiveSession(true);
				}
			},
			onReplaceText: (text) => {
				const res = replaceObsidianSelection(this.app, text);
				this.recordDiagnostic({
					event: "replace",
					reason: res.reason,
					processName: "obsidian",
					strategy: "inapp",
					editability: "editable",
				});
				if (res.ok && this.activeSession?.host === "inapp") {
					this.clearActiveSession(false);
				}
				return res;
			},
			onDiagnostic: (event, reason) => {
				this.recordDiagnostic({
					event,
					reason,
					processName: "obsidian",
					strategy: "inapp",
				});
			},
		});

		this.register(this.inAppOverlay.attachWindow(window));
		this.registerEvent(
			this.app.workspace.on("window-open", (_workspaceWin, win) => {
				const detach = this.inAppOverlay.attachWindow(win);
				this.popoutDisposers.set(win, detach);
			}),
		);
		this.registerEvent(
			this.app.workspace.on("window-close", (_workspaceWin, win) => {
				const detach = this.popoutDisposers.get(win);
				if (detach) {
					this.popoutDisposers.delete(win);
					detach();
				}
			}),
		);

		this.addSettingTab(new SelectionAssistantSettingTab(this.app, this));

		this.statusBarEl = this.addStatusBarItem();
		this.statusBarEl.addClass("sa-status-item");
		this.statusBarEl.addEventListener("click", () => {
			void this.toggleEnabled();
		});
		this.updateStatusBar();

		this.addCommand({
			id: "toggle",
			name: "Toggle floating toolbar",
			callback: () => {
				void this.toggleEnabled();
			},
		});

		this.addCommand({
			id: "translate-selection",
			name: "Translate current selection",
			callback: () => this.runSelectionCommand("translate"),
		});

		this.addCommand({
			id: "summarize-selection",
			name: "Summarize current selection",
			callback: () => this.runSelectionCommand("summary"),
		});

		this.addCommand({
			id: "optimize-prompt",
			name: "Optimize selected prompt",
			callback: () => this.runSelectionCommand("optimize_prompt"),
		});

		this.addCommand({
			id: "explain-selection",
			name: "Explain selected text",
			callback: () => this.runSelectionCommand("explain"),
		});

		this.addCommand({
			id: "read-aloud",
			name: "Read selected text aloud",
			callback: () => this.runSelectionCommand("speak"),
		});

		this.addCommand({
			id: "stop-read-aloud",
			name: "Stop reading aloud",
			callback: () => this.stopSpeak(),
		});

		this.addCommand({
			id: "restart-helper",
			name: "Restart optional Windows companion",
			callback: () => {
				if (process.platform !== "win32") {
					new Notice("可选 Windows 全局伴生程序仅支持 Windows 系统；当前已运行在内置模式。");
					return;
				}
				this.restartHelper();
				new Notice("正在重新检测并启动可选 Windows 伴生程序…");
			},
		});

		this.addCommand({
			id: "open-screenshot-capture",
			name: "Start screenshot capture",
			callback: () => {
				if (!this.isCompanionRunning()) {
					new Notice("桌面截图需要可选的 Windows 伴生程序（selection-helper.exe）。请在设置 → 截图与唤起中配置。");
					return;
				}
				this.runWhenEnabledAndHelperReady(
					() => this.startScreenshotCapture(),
					"可选 Windows 伴生程序当前未运行，无法启动截图。",
				);
			},
		});

		this.addCommand({
			id: "show-quick-toolbar",
			name: "Show quick screenshot toolbar",
			callback: () => {
				if (!this.isCompanionRunning()) {
					new Notice("快捷截图浮栏需要可选的 Windows 伴生程序（selection-helper.exe）。请在设置 → 截图与唤起中配置。");
					return;
				}
				this.runWhenEnabledAndHelperReady(
					() => this.showQuickToolbar(),
					"可选 Windows 伴生程序当前未运行，无法呼出浮栏。",
				);
			},
		});

		this.registerEvent(
			this.app.workspace.on("css-change", () => {
				this.syncHelperState();
			}),
		);

		this.helper.start(this.settings, this.currentTheme());
	}

	onunload(): void {
		if (this.saveTimer !== null) {
			window.clearTimeout(this.saveTimer);
			this.saveTimer = null;
			void this.saveSettings();
		}
		this.clearActiveSession(true);
		this.testSpeech?.stop();
		this.popoutDisposers.clear();
		this.inAppOverlay?.destroy();
		this.helper?.stop();
	}

	async saveSettings(): Promise<void> {
		if (this.saveTimer !== null) {
			window.clearTimeout(this.saveTimer);
			this.saveTimer = null;
		}
		await this.saveData(this.settings);
	}

	scheduleSaveSettings(delayMs = 250): void {
		if (this.saveTimer !== null) {
			window.clearTimeout(this.saveTimer);
		}
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = null;
			void this.saveData(this.settings);
		}, delayMs);
	}

	private async toggleEnabled(): Promise<void> {
		this.settings.enabled = !this.settings.enabled;
		await this.saveSettings();
		this.syncHelperState();
		new Notice(this.settings.enabled ? "划词翻译/朗读助手：已开启" : "划词翻译/朗读助手：已暂停");
	}

	getConnection(): Connection {
		return resolveConnection(this.settings, this.apiKeys());
	}

	getEndpoint(): Endpoint {
		return resolveEndpoint(this.settings, this.apiKeys());
	}

	getHelperStatus(): HelperStatusSnapshot {
		return this.helper.getStatus();
	}

	isCompanionRunning(): boolean {
		return this.helper.getStatus().state === "running";
	}

	setCustomHelperPath(customPath: string): void {
		this.helper.setCustomHelperPath(customPath);
		this.notifyDiagnostics();
	}

	getVaultBasePath(): string | undefined {
		const adapter = this.app.vault.adapter;
		return adapter instanceof FileSystemAdapter ? adapter.getBasePath() : undefined;
	}

	discoverAvailableSkills(): DiscoveredSkill[] {
		return discoverLocalSkills({
			vaultBasePath: this.getVaultBasePath(),
			extraPaths: this.settings.extraSkillPaths,
		});
	}

	onDiagnosticsUpdated(fn: () => void): () => void {
		this.diagListeners.add(fn);
		return () => this.diagListeners.delete(fn);
	}

	onUiPrefsUpdated(fn: () => void): () => void {
		this.uiPrefsListeners.add(fn);
		return () => this.uiPrefsListeners.delete(fn);
	}

	syncOverlayPreferences(): void {
		this.inAppOverlay?.refreshAppearance();
		const st = this.helper.getStatus().state;
		if (st === "running" || st === "starting") {
			this.helper.configure(this.settings, this.currentTheme());
		}
	}

	clearDiagnostics(): void {
		this.diagnostics.clear();
		this.notifyDiagnostics();
	}

	syncHelperState(): void {
		const theme = this.currentTheme();
		this.inAppOverlay?.refreshAppearance();
		if (!this.settings.enabled) {
			this.inAppOverlay?.dismissAll();
			this.inAppOverlay?.stopSpeech();
			this.testSpeech?.stop();
		}
		const st = this.helper.getStatus().state;
		if (st === "stopped" || st === "error") {
			if (this.settings.enabled) {
				this.helper.start(this.settings, theme);
			}
		} else if (st === "running" || st === "starting") {
			this.helper.configure(this.settings, theme);
		}
		this.updateStatusBar();
		this.notifyDiagnostics();
	}

	restartHelper(): void {
		this.clearActiveSession(true);
		this.helper.setCustomHelperPath(this.settings.helperExePath);
		this.helper.restart(this.settings, this.currentTheme());
	}

	runHelperSelfTest(): void {
		if (!this.isCompanionRunning()) {
			new Notice("当前运行在内置模式（未启动可选 Windows 伴生程序），无需伴生自检。");
			return;
		}
		const sent = this.helper.requestSelfTest();
		if (!sent) {
			new Notice("可选 Windows 伴生程序当前未运行，请先重新检测启动。");
		}
	}

	testSpeak(): void {
		const sample = "你好，划词翻译与本地朗读已就绪。Selection assistant is ready.";
		if (this.isCompanionRunning()) {
			this.helper.send({
				type: "speak",
				text: sample,
				voice: this.settings.ttsVoice,
				rate: this.settings.ttsRate,
				volume: this.settings.ttsVolume,
			});
			return;
		}
		this.inAppOverlay?.stopSpeech();
		const targetWin = typeof activeWindow !== "undefined" ? activeWindow : window;
		this.testSpeech.speak(
			targetWin,
			sample,
			"selection",
			"zh-Hans",
			this.settings.ttsRate,
			this.settings.ttsVolume,
			this.settings.ttsVoice,
		);
	}

	stopSpeak(): void {
		if (this.isCompanionRunning()) {
			this.helper.send({ type: "stop_speak" });
		}
		this.inAppOverlay?.stopSpeech();
		this.testSpeech?.stop();
	}

	previewOverlayUi(): void {
		if (this.isCompanionRunning()) {
			this.helper.send({ type: "preview_ui" });
			return;
		}
		this.clearActiveSession(true);
		this.inAppOverlay.showPreview();
	}

	dismissOverlayUi(): void {
		this.inAppOverlay?.dismissAll();
		if (this.isCompanionRunning()) {
			this.helper.send({ type: "dismiss" });
		}
	}

	getDefaultPicturesDir(): string {
		return this.helper.getStatus().defaultPicturesDir;
	}

	getResolvedScreenshotDir(): string {
		return resolveEffectiveScreenshotDir(this.settings.screenshotSaveDir, this.getDefaultPicturesDir());
	}

	pickScreenshotFolder(): Promise<string | null> {
		return this.helper.pickFolder(this.getResolvedScreenshotDir());
	}

	pickFolder(initialDir: string): Promise<string | null> {
		return this.helper.pickFolder(initialDir);
	}

	getTtsStorageDir(): string {
		return resolveEffectiveTtsStorageDir(this.settings.ttsModelStorageDir);
	}

	inspectSherpaRuntime(): RuntimeInspectionResult {
		return inspectSherpaRuntimeDir(getRuntimeInstallDir(this.getTtsStorageDir()));
	}

	listCatalogModels(): CatalogModelStatus[] {
		return listCatalogModelStatuses(this.settings);
	}

	getActiveSherpaResolution(): { payload: SherpaTtsPayload | null; reason: string } {
		return resolveActiveSherpaPayload(this.settings);
	}

	unloadSherpaRuntime(): void {
		this.helper.unloadSherpa();
	}

	async activateSherpaModel(modelId: string): Promise<void> {
		const catalog = getCatalogModelById(modelId);
		this.settings.ttsEngine = "sherpa";
		this.settings.ttsSherpaModelId = modelId;
		this.settings.ttsSherpaSpeakerId = catalog && catalog.numSpeakers > 1 ? -1 : 0;
		await this.saveSettings();
		this.syncHelperState();
	}

	async importCustomTtsModel(
		name: string,
		dirPath: string,
		language: CustomTtsModelEntry["language"],
	): Promise<{ ok: true; entry: CustomTtsModelEntry } | { ok: false; error: string }> {
		const check = inspectLocalTtsModelDir(dirPath);
		if (!check.ok) {
			return { ok: false, error: check.error };
		}
		const cleanName = name.trim().slice(0, 80) || check.rootDir.split(/[\\/]/).pop() || "自定义模型";
		const entry: CustomTtsModelEntry = {
			id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
			name: cleanName,
			dirPath: check.rootDir,
			language,
		};
		this.settings.customTtsModels = [...this.settings.customTtsModels, entry];
		await this.saveSettings();
		return { ok: true, entry };
	}

	async removeCustomTtsModel(modelId: string): Promise<void> {
		const wasActive = this.settings.ttsSherpaModelId === modelId;
		this.settings.customTtsModels = this.settings.customTtsModels.filter((m) => m.id !== modelId);
		if (wasActive) {
			this.settings.ttsSherpaModelId = "";
			this.settings.ttsEngine = "system";
			this.helper.unloadSherpa();
		}
		await this.saveSettings();
		this.syncHelperState();
	}

	setHotkeyCapturePaused(paused: boolean): void {
		this.helper.send({ type: "pause_hotkey", paused });
	}

	startScreenshotCapture(): boolean {
		return this.helper.send({ type: "start_screenshot" });
	}

	showQuickToolbar(): boolean {
		return this.helper.send({ type: "show_quick_toolbar" });
	}

	private apiKeys(): ApiKeys {
		const readSecret = (name: string) => (name ? this.app.secretStorage.getSecret(name) : null);
		return {
			anthropic: readSecret(this.settings.apiKeySecret),
			custom: readSecret(this.settings.customApiKeySecret),
		};
	}

	private currentTheme(): "dark" | "light" {
		return activeDocument.body.classList.contains("theme-light") ? "light" : "dark";
	}

	private updateStatusBar(): void {
		if (!this.statusBarEl) return;
		const st = this.helper.getStatus();
		const active = this.settings.enabled && st.state !== "error";
		this.statusBarEl.toggleClass("is-active", active);
		if (!this.settings.enabled) {
			this.statusBarEl.setText("划词助手（已暂停）");
			this.statusBarEl.setAttr("aria-label", "划词助手已暂停（点击开启）");
		} else if (st.state === "running") {
			this.statusBarEl.setText("划词助手 · 全局");
			this.statusBarEl.setAttr("aria-label", `划词助手 · Windows 全局伴生运行中 (PID ${st.pid})，点击暂停`);
		} else if (st.state === "starting") {
			this.statusBarEl.setText("划词助手（伴生启动中…）");
			this.statusBarEl.setAttr("aria-label", "正在启动可选 Windows 伴生程序…");
		} else if (st.state === "error") {
			this.statusBarEl.setText("划词助手（伴生异常）");
			this.statusBarEl.setAttr("aria-label", st.lastError || "可选 Windows 伴生程序异常（内置模式仍可用）");
		} else {
			this.statusBarEl.setText("划词助手");
			this.statusBarEl.setAttr("aria-label", "划词助手 · 内置模式运行中（点击暂停）");
		}
	}

	private runSelectionCommand(mode: CardActionMode | "speak"): void {
		const snap = readObsidianSelection(this.app);
		if (!snap.ok) {
			if (snap.isPassword) {
				this.recordDiagnostic({
					event: "rejected",
					reason: snap.reason,
					processName: "obsidian",
					strategy: "command",
					editability: snap.isEditable ? "editable" : "readonly",
				});
				new Notice("安全策略：密码输入框禁止取词或朗读。");
			} else {
				new Notice("请先在当前笔记或输入框中选中一段文本。");
			}
			return;
		}

		if (mode === "speak" && this.isCompanionRunning()) {
			this.helper.send({
				type: "speak",
				text: snap.text,
				target: "selection",
				voice: this.settings.ttsVoice,
				rate: this.settings.ttsRate,
				volume: this.settings.ttsVolume,
			});
			return;
		}

		if (!this.inAppOverlay.triggerFromCommand(mode)) {
			new Notice("无法读取当前选区，请重新选中文本后再试。");
		}
	}

	private handleInAppAiAction(req: {
		mode: CardActionMode;
		text: string;
		editable: boolean;
		targetLangCode?: string;
	}): void {
		if (!req.text.trim()) return;
		this.clearActiveSession(true);
		const detection = detectLanguage(req.text);
		let target: Language | undefined;
		if (req.targetLangCode) {
			target = getLanguage(req.targetLangCode);
		}
		if (!target && (req.mode === "summary" || req.mode === "explain")) {
			target = getLanguage(this.settings.primaryTargetLanguage);
		}
		if (!target) {
			target = resolveSmartTargetLanguage(
				detection,
				this.settings.primaryTargetLanguage,
				this.settings.secondaryTargetLanguage,
			);
		}

		this.activeSession = {
			token: `inapp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
			host: "inapp",
			mode: req.mode,
			sourceText: req.text,
			detection,
			processName: "obsidian",
			editability: req.editable ? "editable" : "readonly",
			isObsidian: true,
		};

		this.runTranslation(this.activeSession, target);
	}

	private runWhenEnabledAndHelperReady(action: () => boolean, notRunningMessage: string): void {
		if (!this.settings.enabled) {
			new Notice("划词/截图助手当前已暂停，请先开启后再使用。");
			return;
		}
		if (!action()) {
			new Notice(notRunningMessage);
		}
	}

	private recordDiagnostic(input: Partial<DiagnosticRecord> & { event: string; reason: string }): void {
		this.diagnostics.push(input);
		this.notifyDiagnostics();
	}

	private notifyDiagnostics(): void {
		for (const fn of this.diagListeners) fn();
	}

	private notifyUiPrefs(): void {
		for (const fn of this.uiPrefsListeners) fn();
	}

	private handleHelperEvent(ev: HelperEvent): void {
		switch (ev.type) {
			case "diagnostic":
				this.recordDiagnostic({
					timestamp: ev.timestamp,
					event: ev.event,
					reason: ev.reason,
					processName: ev.processName,
					trigger: ev.trigger,
					strategy: ev.strategy,
					editability: ev.editability,
				});
				break;

			case "obsidian_probe": {
				const probe = probeObsidianSelection(this.app);
				this.helper.send({
					type: "obsidian_probe_result",
					probeId: ev.probeId,
					hasSelection: probe.hasSelection,
					isPassword: probe.isPassword,
					isEditable: probe.isEditable,
				});
				break;
			}

			case "obsidian_content_rect_probe": {
				const rect = probeObsidianContentRect(this.app, extractWindowBounds(ev));
				this.helper.send({
					type: "obsidian_content_rect_result",
					probeId: ev.probeId,
					ok: rect.ok,
					clientX: rect.clientX,
					clientY: rect.clientY,
					width: rect.width,
					height: rect.height,
					reason: rect.reason,
				});
				break;
			}

			case "obsidian_regions_probe": {
				const regions = probeObsidianSubRegions(this.app, extractWindowBounds(ev));
				this.helper.send({
					type: "obsidian_regions_result",
					probeId: ev.probeId,
					regions,
				});
				break;
			}

			case "screenshot_result": {
				let diagReason: string;
				if (ev.cancelled) {
					diagReason = "cancelled";
				} else if (ev.ok) {
					diagReason = `${ev.mode}:${ev.width}x${ev.height}`;
				} else {
					diagReason = `failed:${ev.reason || "unknown"}`;
				}
				this.recordDiagnostic({
					event: "screenshot",
					reason: diagReason,
					processName: "",
					strategy: ev.mode,
					editability: "unknown",
				});
				if (!ev.cancelled) {
					this.notifyScreenshotOutcome(ev);
				}
				break;
			}

			case "action_clicked":
				this.handleActionClicked(ev);
				break;

			case "retranslate_requested":
				this.handleRetranslate(ev.token, ev.targetLanguage);
				break;

			case "replace_obsidian": {
				const res = replaceObsidianSelection(this.app, ev.text);
				this.helper.send({
					type: "obsidian_replace_done",
					token: ev.token,
					ok: res.ok,
					reason: res.reason,
				});
				this.recordDiagnostic({
					event: "replace",
					reason: res.reason,
					processName: "obsidian",
					strategy: "obsidian",
					editability: "editable",
				});
				if (res.ok) this.clearActiveSession(false);
				break;
			}

			case "replace_result":
				if (ev.ok) this.clearActiveSession(false);
				break;

			case "cancel_translation":
				if (this.activeSession?.token === ev.token) {
					this.clearActiveSession(true);
				}
				break;

			case "tts_state":
				if (ev.state === "error" && ev.message) {
					this.recordDiagnostic({ event: "tts_error", reason: ev.message });
				}
				break;

			case "ui_prefs_changed": {
				let changed = false;
				if (typeof ev.toolbarScale === "number") {
					const next = clampScale(ev.toolbarScale, MIN_TOOLBAR_SCALE, MAX_TOOLBAR_SCALE, this.settings.toolbarScale);
					if (next !== this.settings.toolbarScale) {
						this.settings.toolbarScale = next;
						changed = true;
					}
				}
				if (typeof ev.translationFontScale === "number") {
					const next = clampScale(
						ev.translationFontScale,
						MIN_FONT_SCALE,
						MAX_FONT_SCALE,
						this.settings.translationFontScale,
					);
					if (next !== this.settings.translationFontScale) {
						this.settings.translationFontScale = next;
						changed = true;
					}
				}
				if (changed) {
					this.scheduleSaveSettings();
					this.notifyUiPrefs();
				}
				break;
			}

			default:
				break;
		}
	}

	private handleActionClicked(ev: Extract<HelperEvent, { type: "action_clicked" }>): void {
		let text = ev.text;
		let editability: Editability = ev.editability;
		const cardMode = isCardActionMode(ev.action) ? ev.action : null;

		if (ev.isObsidian) {
			const snap = readObsidianSelection(this.app);
			if (!snap.ok) {
				this.recordDiagnostic({
					event: "rejected",
					reason: snap.reason,
					processName: "obsidian",
					strategy: "obsidian",
					editability: snap.isEditable ? "editable" : "readonly",
				});
				if (cardMode) {
					this.helper.send({
						type: "translation_error",
						token: ev.token,
						mode: cardMode,
						error: snap.isPassword ? "安全策略：密码输入框禁止取词发送模型。" : "未检测到有效选区，请重新划选或双击文本。",
					});
				} else if (ev.action === "copy") {
					this.helper.send({ type: "dismiss" });
				}
				return;
			}
			text = snap.text;
			editability = snap.isEditable ? "editable" : "readonly";

			if (ev.action === "speak") {
				this.helper.send({
					type: "speak",
					text,
					target: "selection",
					voice: this.settings.ttsVoice,
					rate: this.settings.ttsRate,
					volume: this.settings.ttsVolume,
				});
				return;
			}

			if (ev.action === "copy") {
				this.helper.send({
					type: "copy_text",
					token: ev.token,
					text,
				});
				return;
			}
		}

		if (!cardMode || !text.trim()) return;

		this.clearActiveSession(true);
		const detection = detectLanguage(text);
		let target: Language | undefined;
		if (cardMode === "summary" || cardMode === "explain") {
			target = getLanguage(this.settings.primaryTargetLanguage);
		}
		if (!target) {
			target = resolveSmartTargetLanguage(
				detection,
				this.settings.primaryTargetLanguage,
				this.settings.secondaryTargetLanguage,
			);
		}

		this.activeSession = {
			token: ev.token,
			host: "companion",
			mode: cardMode,
			sourceText: text,
			detection,
			processName: ev.processName,
			editability,
			isObsidian: ev.isObsidian,
		};

		this.runTranslation(this.activeSession, target);
	}

	private handleRetranslate(token: string, targetCode: string): void {
		if (!this.activeSession || this.activeSession.token !== token) return;
		if (this.activeSession.mode === "optimize_prompt") return;
		const target = getLanguage(targetCode);
		if (!target) return;
		this.activeSession.job?.cancel();
		this.activeSession.job = undefined;
		this.runTranslation(this.activeSession, target);
	}

	private runTranslation(session: ActiveTranslationSession, target: Language): void {
		const wordCard =
			session.mode === "translate" &&
			this.settings.wordDictionaryCardEnabled &&
			isWordLookupCandidate(session.sourceText);
		const canReplace =
			session.mode === "explain" || wordCard ? false : canOfferReplace(session.editability, session.processName);
		const sourceLabel = session.detection.language?.label ?? "自动检测";
		const actionMeta = CARD_ACTION_META[session.mode];

		if (session.host === "inapp") {
			this.inAppOverlay.beginCardStream({
				mode: session.mode,
				sourceText: session.sourceText,
				sourceLangCode: session.detection.language?.code ?? null,
				targetLangCode: target.code,
				targetLangLabel: target.label,
				editable: canReplace,
			});
		} else {
			this.helper.send({
				type: "translation_start",
				token: session.token,
				mode: session.mode,
				sourceText: session.sourceText,
				sourceLabel,
				targetCode: target.code,
				targetLabel: target.label,
				canReplace,
			});
		}

		let conn: Connection;
		try {
			conn = this.getConnection();
		} catch (err) {
			const errMsg = formatErrorMessage(err);
			if (session.host === "inapp") {
				this.inAppOverlay.failCardStream(errMsg);
			} else {
				this.helper.send({ type: "translation_error", token: session.token, error: errMsg });
			}
			this.recordDiagnostic({
				event: "error",
				reason: "config-invalid",
				processName: session.processName,
				strategy: session.host,
				editability: session.editability,
			});
			return;
		}

		let hasText = false;
		let thinkingStart = 0;
		let lastThinkingUpdate = 0;
		let timedOut = false;

		let customPrompt = "";
		let skills: ActiveSkillInstruction[] = [];
		if (session.mode === "translate") {
			customPrompt = normalizeCustomPrompt(this.settings.translationCustomPrompt);
			const skillBundle = resolveActiveTranslationSkills(this.settings, {
				vaultBasePath: this.getVaultBasePath(),
			});
			skills = skillBundle.skills;
			if (skillBundle.missingPaths.length > 0) {
				this.recordDiagnostic({
					event: "skill",
					reason: `missing:${skillBundle.missingPaths.length}`,
					processName: session.processName,
					strategy: session.host,
					editability: session.editability,
				});
			}
		}

		let job: TranslationJob | undefined;
		const isCurrentJob = (): boolean =>
			job !== undefined && this.activeSession?.token === session.token && session.job === job;

		job = startSelectionTranslation(conn, {
			text: session.sourceText,
			source: session.detection,
			target,
			mode: session.mode,
			wordDictionaryCard: wordCard,
			customPrompt,
			skills,
			onReasoning: () => {
				if (hasText || !isCurrentJob()) return;
				const now = Date.now();
				if (!thinkingStart) thinkingStart = now;
				if (now - lastThinkingUpdate < 300) return;
				lastThinkingUpdate = now;
				const sec = Math.max(1, Math.round((now - thinkingStart) / 1000));
				const status = `思考中 (${sec}s)…`;
				if (session.host === "inapp") {
					this.inAppOverlay.updateCardStatus(status);
				} else {
					this.helper.send({ type: "translation_status", token: session.token, status });
				}
			},
			onText: (delta) => {
				if (!isCurrentJob()) return;
				hasText = true;
				if (session.host === "inapp") {
					this.inAppOverlay.appendCardDelta(delta);
				} else {
					this.helper.send({ type: "translation_delta", token: session.token, delta });
				}
			},
		});

		session.job = job;
		const activeJob = job;
		const timeoutHandle = window.setTimeout(() => {
			if (isCurrentJob()) {
				timedOut = true;
				activeJob.cancel();
			}
		}, 45_000);

		job.result
			.then(({ text, truncated }) => {
				window.clearTimeout(timeoutHandle);
				if (!isCurrentJob()) return;
				session.job = undefined;
				if (session.host === "inapp") {
					this.inAppOverlay.finishCardStream(text, truncated);
				} else {
					this.helper.send({ type: "translation_done", token: session.token, text, truncated });
				}
				this.recordDiagnostic({
					event: actionMeta.doneEvent,
					reason: truncated ? "truncated" : "ok",
					processName: session.processName,
					strategy: session.host,
					editability: session.editability,
				});
			})
			.catch((err) => {
				window.clearTimeout(timeoutHandle);
				if (!isCurrentJob()) return;
				session.job = undefined;
				if (err instanceof TranslationCancelled && !timedOut) return;
				const msg = timedOut
					? `${actionMeta.title}请求超时（45秒），请检查模型服务或重试。`
					: formatErrorMessage(err);
				if (session.host === "inapp") {
					this.inAppOverlay.failCardStream(msg);
				} else {
					this.helper.send({ type: "translation_error", token: session.token, error: msg });
				}
				this.recordDiagnostic({
					event: "error",
					reason: timedOut ? `${session.mode}-timeout` : `${session.mode}-failed`,
					processName: session.processName,
					strategy: session.host,
					editability: session.editability,
				});
			});
	}

	private notifyScreenshotOutcome(ev: Extract<HelperEvent, { type: "screenshot_result" }>): void {
		if (!ev.ok) {
			new Notice(`截图失败：${ev.reason || "未知错误"}`, 5000);
			return;
		}
		let modeLabel = "截图";
		if (ev.mode === "scroll") modeLabel = "长图";
		else if (ev.mode === "content_only") modeLabel = "正文截图";

		const clipInfo = ev.copiedToClipboard ? "已复制至剪贴板" : "剪贴板写入失败";
		let savedInfo = "";
		if (ev.savedPath) {
			savedInfo = `，已保存至 ${ev.savedPath}`;
			if (ev.reason && ev.reason !== "ok") {
				savedInfo += ` — ${ev.reason}`;
			}
		} else if (ev.reason) {
			savedInfo = `（保存失败：${ev.reason}）`;
		}
		new Notice(`${modeLabel}完成 (${ev.width}×${ev.height})：${clipInfo}${savedInfo}`, 5000);
	}

	private clearActiveSession(cancelJob: boolean): void {
		if (!this.activeSession) return;
		if (cancelJob) {
			this.activeSession.job?.cancel();
		}
		// Immediately drop volatile in-memory selected text.
		this.activeSession.sourceText = "";
		this.activeSession = null;
	}
}
