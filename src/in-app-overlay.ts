import type { App } from "obsidian";
import { detectLanguage } from "./detect.ts";
import { getLanguage, QUICK_CARD_LANGUAGES } from "./languages.ts";
import { readObsidianSelection } from "./obsidian-bridge.ts";
import { MAX_VISIBLE_TOOLBAR_BUTTONS } from "./policy.ts";
import {
	BUILTIN_TOOLBAR_META,
	clampDraggedPosition,
	clampOverlayPosition,
	getBuiltInToolbarButtons,
	getCardModeTitle,
	mapTtsRateToSpeechRate,
	mapTtsVolumeToSpeechVolume,
	pickWebSpeechLang,
	resolveInAppSkinCssVars,
	splitCollapsibleButtons,
	type AnchorBox,
	type BuiltInToolbarButtonId,
	type InAppSpeechTarget,
	type Point2D,
	type SizeBox,
} from "./in-app-overlay-utils.ts";
import type { CardActionMode, SelectionAssistantSettings, ToolbarButtonId } from "./types.ts";

export {
	BUILTIN_TOOLBAR_META,
	clampDraggedPosition,
	clampOverlayPosition,
	getBuiltInToolbarButtons,
	getCardModeTitle,
	mapTtsRateToSpeechRate,
	mapTtsVolumeToSpeechVolume,
	pickWebSpeechLang,
	resolveInAppSkinCssVars,
	splitCollapsibleButtons,
	type AnchorBox,
	type BuiltInToolbarButtonId,
	type InAppSpeechTarget,
	type Point2D,
	type SizeBox,
};

export interface InAppSpeechState {
	speaking: boolean;
	target: InAppSpeechTarget | null;
}

export interface InAppSpeechControllerCallbacks {
	onStateChange?: (state: InAppSpeechState) => void;
	onError?: (message: string) => void;
}

export interface InAppOverlayHost {
	app: App;
	getSettings: () => SelectionAssistantSettings;
	isDarkTheme: () => boolean;
	isYieldedToCompanion: () => boolean;
	onStartAiAction: (req: {
		mode: CardActionMode;
		text: string;
		editable: boolean;
		targetLangCode?: string;
	}) => void;
	onCancelAiAction: () => void;
	onReplaceText: (text: string) => { ok: boolean; reason: string };
	onDiagnostic: (event: string, reason: string) => void;
}

export interface BeginCardStreamInfo {
	mode: CardActionMode;
	sourceText: string;
	sourceLangCode: string | null;
	targetLangCode: string;
	targetLangLabel: string;
	editable: boolean;
}

interface ManagedTimer {
	win: Window;
	id: number;
}

interface WindowWithSpeech extends Window {
	SpeechSynthesisUtterance?: typeof SpeechSynthesisUtterance;
}

interface PointerDownRecord {
	x: number;
	y: number;
	button: number;
	startedInsideOverlay: boolean;
}

const SELECTION_PROBE_DELAY_MS = 30;
const SELECTION_DRAG_THRESHOLD_PX = 4;
const PILL_BUTTON_DRAG_THRESHOLD_PX = 6;
const PILL_GRIP_DRAG_THRESHOLD_PX = 2;
const PILL_COPY_FEEDBACK_MS = 500;
const CARD_COPY_FEEDBACK_MS = 900;
const SPEAK_MENU_LEAVE_DEBOUNCE_MS = 150;

function clearManagedTimer(timer: ManagedTimer | null): null {
	if (timer) {
		timer.win.clearTimeout(timer.id);
	}
	return null;
}

function asEventNode(target: EventTarget | null): Node | null {
	if (target !== null && typeof target === "object" && "nodeType" in target) {
		return target as Node;
	}
	return null;
}

function asHtmlElement(node: Node | null): HTMLElement | null {
	if (!node) return null;
	if (node.nodeType === 1) return node as HTMLElement;
	return node.parentElement;
}

function isBuiltInButtonId(id: ToolbarButtonId): id is BuiltInToolbarButtonId {
	return id !== "screenshot";
}

function isCardActionMode(id: BuiltInToolbarButtonId): id is CardActionMode {
	return id === "translate" || id === "summary" || id === "optimize_prompt";
}

function getDefaultActiveWindow(): Window {
	if (typeof activeWindow !== "undefined" && activeWindow.document) {
		return activeWindow;
	}
	return window;
}

function isInteractiveHeaderControl(target: EventTarget | null): boolean {
	const el = asHtmlElement(asEventNode(target));
	return Boolean(el && el.closest("button, select, option, input, textarea, a"));
}

async function writeClipboardText(win: Window, text: string): Promise<boolean> {
	try {
		if (!win.navigator?.clipboard?.writeText) return false;
		await win.navigator.clipboard.writeText(text);
		return true;
	} catch {
		return false;
	}
}

function pickBestSpeechVoice(
	voices: SpeechSynthesisVoice[],
	langTag: string,
	preferredVoiceName?: string,
): SpeechSynthesisVoice | null {
	if (voices.length === 0) return null;
	const cleanPref = preferredVoiceName?.trim();
	if (cleanPref && cleanPref.toLowerCase() !== "auto") {
		const exact = voices.find((v) => v.name === cleanPref);
		if (exact) return exact;
		const prefLower = cleanPref.toLowerCase();
		const fuzzy = voices.find((v) => v.name.toLowerCase().includes(prefLower));
		if (fuzzy) return fuzzy;
	}
	if (!langTag) return null;
	const targetLower = langTag.toLowerCase();
	const exactLang = voices.find((v) => v.lang.toLowerCase() === targetLower);
	if (exactLang) return exactLang;
	const primary = targetLower.split("-")[0];
	return voices.find((v) => v.lang.toLowerCase().startsWith(`${primary}-`) || v.lang.toLowerCase() === primary) ?? null;
}

/**
 * Mutually-exclusive Web Speech API controller for cross-platform in-Obsidian read-aloud.
 */
export class InAppSpeechController {
	private readonly callbacks: InAppSpeechControllerCallbacks;
	private activeWin: Window | null = null;
	private activeUtterance: SpeechSynthesisUtterance | null = null;
	private speaking = false;
	private currentTarget: InAppSpeechTarget | null = null;
	private generation = 0;

	constructor(callbacks: InAppSpeechControllerCallbacks = {}) {
		this.callbacks = callbacks;
	}

	speak(
		win: Window,
		text: string,
		target: InAppSpeechTarget,
		langHint: string | null,
		rate: number,
		volume: number,
		preferredVoiceName?: string,
	): boolean {
		const cleanText = text.trim();
		if (!cleanText) {
			this.callbacks.onError?.("没有可朗读的文本内容。");
			return false;
		}

		const synth = win.speechSynthesis;
		const speechWin = win as WindowWithSpeech;
		const UtteranceCtor =
			speechWin.SpeechSynthesisUtterance ??
			(typeof SpeechSynthesisUtterance !== "undefined" ? SpeechSynthesisUtterance : undefined);
		if (!synth || !UtteranceCtor) {
			this.callbacks.onError?.("当前环境不支持 Web Speech 语音朗读。");
			return false;
		}

		// Strictly mutually exclusive: cancel any active speech before starting a new utterance.
		this.stop();
		try {
			synth.cancel();
		} catch {
			// Ignore synth cancel errors on idle engines.
		}

		this.generation += 1;
		const gen = this.generation;

		const utterance = new UtteranceCtor(cleanText);
		utterance.rate = mapTtsRateToSpeechRate(rate);
		utterance.volume = mapTtsVolumeToSpeechVolume(volume);

		const langTag = pickWebSpeechLang(langHint);
		if (langTag) {
			utterance.lang = langTag;
		}

		try {
			const voices = typeof synth.getVoices === "function" ? synth.getVoices() : [];
			const matchedVoice = pickBestSpeechVoice(voices, langTag, preferredVoiceName);
			if (matchedVoice) {
				utterance.voice = matchedVoice;
			}
		} catch {
			// Fall back to default OS voice when voice enumeration is unavailable.
		}

		utterance.onend = () => {
			if (this.generation !== gen) return;
			this.activeUtterance = null;
			this.activeWin = null;
			this.speaking = false;
			this.currentTarget = null;
			this.emitState();
		};

		utterance.onerror = (ev) => {
			if (this.generation !== gen) return;
			this.activeUtterance = null;
			this.activeWin = null;
			this.speaking = false;
			this.currentTarget = null;
			this.emitState();
			if (ev.error !== "canceled" && ev.error !== "interrupted") {
				this.callbacks.onError?.(`朗读失败：${ev.error || "unknown"}`);
			}
		};

		this.activeWin = win;
		this.activeUtterance = utterance;
		this.speaking = true;
		this.currentTarget = target;
		this.emitState();

		try {
			synth.speak(utterance);
			return true;
		} catch (err) {
			this.activeUtterance = null;
			this.activeWin = null;
			this.speaking = false;
			this.currentTarget = null;
			this.emitState();
			const detail = err instanceof Error ? err.message : String(err);
			this.callbacks.onError?.(`朗读启动失败：${detail}`);
			return false;
		}
	}

	stop(): void {
		this.generation += 1;
		const wasActive = this.speaking || this.currentTarget !== null;
		const win = this.activeWin;
		if (this.activeUtterance) {
			this.activeUtterance.onend = null;
			this.activeUtterance.onerror = null;
			this.activeUtterance = null;
		}
		this.activeWin = null;
		this.speaking = false;
		this.currentTarget = null;

		if (win?.speechSynthesis) {
			try {
				win.speechSynthesis.cancel();
			} catch {
				// Ignore cancellation errors during teardown.
			}
		}

		if (wasActive) {
			this.emitState();
		}
	}

	stopIfWindow(win: Window): void {
		if (this.activeWin === win) {
			this.stop();
		}
	}

	isSpeaking(target?: InAppSpeechTarget): boolean {
		if (!this.speaking) return false;
		if (target === undefined) return true;
		return this.currentTarget === target;
	}

	private emitState(): void {
		this.callbacks.onStateChange?.({
			speaking: this.speaking,
			target: this.currentTarget,
		});
	}
}

/**
 * Zero-binary, cross-platform in-Obsidian floating selection toolbar,
 * streaming AI result card, and Web Speech TTS overlay manager.
 */
export class InAppOverlayManager {
	private readonly host: InAppOverlayHost;
	private readonly speech: InAppSpeechController;
	private readonly attachedWindows = new Map<Window, () => void>();
	private readonly pointerState = new Map<Window, PointerDownRecord>();

	private activeOverlayWin: Window | null = null;

	// Floating toolbar DOM refs
	private pillEl: HTMLDivElement | null = null;
	private pillPrimaryEl: HTMLDivElement | null = null;
	private pillOverflowEl: HTMLDivElement | null = null;
	private pillMoreBtnEl: HTMLButtonElement | null = null;
	private readonly pillActionButtons = new Map<BuiltInToolbarButtonId, HTMLButtonElement>();
	private pillVisible = false;
	private pillExpanded = false;
	private pillPos: Point2D = { x: 0, y: 0 };
	private suppressNextPillClick = false;

	// Streaming AI result card DOM refs
	private cardEl: HTMLDivElement | null = null;
	private cardTitleEl: HTMLSpanElement | null = null;
	private cardLangSelectEl: HTMLSelectElement | null = null;
	private cardBodyEl: HTMLDivElement | null = null;
	private cardStatusEl: HTMLDivElement | null = null;
	private cardStatusTextEl: HTMLSpanElement | null = null;
	private cardTextEl: HTMLDivElement | null = null;
	private cardErrorEl: HTMLDivElement | null = null;
	private cardNoteEl: HTMLDivElement | null = null;
	private cardCopyBtnEl: HTMLButtonElement | null = null;
	private cardReplaceBtnEl: HTMLButtonElement | null = null;
	private cardSpeakWrapEl: HTMLDivElement | null = null;
	private cardSpeakBtnEl: HTMLButtonElement | null = null;
	private cardSpeakMenuEl: HTMLDivElement | null = null;
	private cardSpeakSourceItemEl: HTMLButtonElement | null = null;
	private cardSpeakTransItemEl: HTMLButtonElement | null = null;

	// Streaming card runtime state (volatile RAM only; wiped on dismissAll / destroy)
	private cardVisible = false;
	private cardHasManualPos = false;
	private cardPos: Point2D = { x: 0, y: 0 };
	private cardState: "idle" | "streaming" | "done" | "error" = "idle";
	private cardMode: CardActionMode = "translate";
	private cardEditable = false;
	private sourceText = "";
	private resultText = "";
	private sourceLangCode: string | null = null;
	private targetLangCode = "";

	private lastAnchor: AnchorBox | null = null;
	private savedFocusEl: HTMLElement | null = null;
	private savedEditableRange: Range | null = null;
	private activeDragCleanup: (() => void) | null = null;

	// Managed timers (always owned by a Window, never bare setTimeout)
	private probeTimer: ManagedTimer | null = null;
	private pillCopyTimer: ManagedTimer | null = null;
	private cardCopyTimer: ManagedTimer | null = null;
	private speakMenuHideTimer: ManagedTimer | null = null;
	private clickSuppressTimer: ManagedTimer | null = null;

	constructor(host: InAppOverlayHost) {
		this.host = host;
		this.speech = new InAppSpeechController({
			onStateChange: () => {
				this.syncSpeechButtonStates();
			},
			onError: (message) => {
				this.host.onDiagnostic("inapp_tts_error", message);
				if (this.cardVisible && this.cardErrorEl) {
					this.cardErrorEl.setText(message);
					this.cardErrorEl.removeClass("is-hidden");
				}
			},
		});
	}

	attachWindow(win: Window): () => void {
		const existing = this.attachedWindows.get(win);
		if (existing) return existing;

		const doc = win.document;

		const onMouseDown = (ev: MouseEvent) => {
			const insideOverlay = this.isEventInsideOverlay(ev);
			this.pointerState.set(win, {
				x: ev.clientX,
				y: ev.clientY,
				button: ev.button,
				startedInsideOverlay: insideOverlay,
			});

			if (!insideOverlay && (this.pillVisible || this.cardVisible)) {
				this.dismissFromOutsideInteraction();
			}
		};

		const onMouseUp = (ev: MouseEvent) => {
			const down = this.pointerState.get(win);
			this.pointerState.delete(win);

			if (ev.button !== 0) return;
			if (down?.startedInsideOverlay || this.isEventInsideOverlay(ev)) return;

			const settings = this.host.getSettings();
			if (!settings.enabled) return;
			if (this.host.isYieldedToCompanion()) {
				this.hidePill();
				return;
			}

			// Double-click is handled by the dedicated dblclick listener.
			if (ev.detail === 2) return;

			// Triple-click selects an entire paragraph/line.
			if (ev.detail >= 3) {
				if (!settings.dblClickEnabled) return;
				this.scheduleSelectionProbe(win, { x: ev.clientX, y: ev.clientY });
				return;
			}

			if (!settings.dragEnabled) return;
			const movedDist = down ? Math.hypot(ev.clientX - down.x, ev.clientY - down.y) : 0;
			if (movedDist < SELECTION_DRAG_THRESHOLD_PX && !ev.shiftKey) return;

			this.scheduleSelectionProbe(win, { x: ev.clientX, y: ev.clientY });
		};

		const onDblClick = (ev: MouseEvent) => {
			if (ev.button !== 0) return;
			if (this.isEventInsideOverlay(ev)) return;

			const settings = this.host.getSettings();
			if (!settings.enabled || !settings.dblClickEnabled) return;
			if (this.host.isYieldedToCompanion()) {
				this.hidePill();
				return;
			}

			this.scheduleSelectionProbe(win, { x: ev.clientX, y: ev.clientY });
		};

		const onKeyDown = (ev: KeyboardEvent) => {
			if (ev.key !== "Escape") return;
			if (!this.pillVisible && !this.cardVisible) return;

			ev.preventDefault();
			if (this.cardVisible) {
				this.host.onCancelAiAction();
			}
			if (this.speech.isSpeaking()) {
				this.speech.stop();
			}
			this.dismissAll();
		};

		const onScroll = (ev: Event) => {
			if (!this.pillVisible) return;
			if (this.isEventInsideOverlay(ev)) return;
			this.hidePill();
		};

		doc.addEventListener("mousedown", onMouseDown, true);
		doc.addEventListener("mouseup", onMouseUp);
		doc.addEventListener("dblclick", onDblClick);
		doc.addEventListener("keydown", onKeyDown, true);
		win.addEventListener("scroll", onScroll, true);

		const cleanup = () => {
			doc.removeEventListener("mousedown", onMouseDown, true);
			doc.removeEventListener("mouseup", onMouseUp);
			doc.removeEventListener("dblclick", onDblClick);
			doc.removeEventListener("keydown", onKeyDown, true);
			win.removeEventListener("scroll", onScroll, true);
			this.pointerState.delete(win);
			this.attachedWindows.delete(win);
			this.speech.stopIfWindow(win);
			if (this.activeOverlayWin === win) {
				if (this.cardVisible) {
					this.host.onCancelAiAction();
				}
				this.speech.stop();
				this.dismissAll();
				this.unmountOverlayDom();
			}
		};

		this.attachedWindows.set(win, cleanup);
		return cleanup;
	}

	refreshAppearance(): void {
		const cssVars = resolveInAppSkinCssVars(this.host.getSettings(), this.host.isDarkTheme());
		if (this.pillEl) {
			this.pillEl.setCssProps(cssVars);
			if (this.pillVisible) {
				this.renderPillButtons();
				this.syncSpeechButtonStates();
				this.reclampPillInViewport();
			}
		}
		if (this.cardEl) {
			this.cardEl.setCssProps(cssVars);
			if (this.cardVisible) {
				this.reclampCardInViewport();
			}
		}
	}

	triggerFromCommand(mode: CardActionMode | "speak"): boolean {
		const win = this.resolveTargetWindow();
		const snap = readObsidianSelection(this.host.app);
		if (!snap.ok) {
			if (snap.isPassword) {
				this.host.onDiagnostic("inapp_rejected", "rejected:password");
			}
			return false;
		}

		this.lastAnchor = this.computeSelectionAnchor(win);
		this.captureSavedFocus(win);
		this.hidePill();

		if (mode === "speak") {
			if (this.speech.isSpeaking("selection")) {
				this.speech.stop();
				return true;
			}
			const settings = this.host.getSettings();
			const langCode = detectLanguage(snap.text).language?.code ?? null;
			return this.speech.speak(
				win,
				snap.text,
				"selection",
				langCode,
				settings.ttsRate,
				settings.ttsVolume,
				settings.ttsVoice,
			);
		}

		this.activeOverlayWin = win;
		this.host.onStartAiAction({
			mode,
			text: snap.text,
			editable: snap.isEditable,
		});
		return true;
	}

	beginCardStream(info: BeginCardStreamInfo): void {
		const reuseActiveWin = (this.pillVisible || this.cardVisible) && this.activeOverlayWin && this.activeOverlayWin.document;
		const win = reuseActiveWin && this.activeOverlayWin ? this.activeOverlayWin : this.resolveTargetWindow();
		this.hidePill();
		this.speech.stop();
		this.cardCopyTimer = clearManagedTimer(this.cardCopyTimer);
		this.speakMenuHideTimer = clearManagedTimer(this.speakMenuHideTimer);

		this.ensureOverlayMounted(win);
		if (!this.cardEl || !this.cardTitleEl || !this.cardLangSelectEl || !this.cardStatusEl || !this.cardStatusTextEl) {
			return;
		}

		if (!this.savedFocusEl || !this.savedFocusEl.isConnected) {
			this.captureSavedFocus(win);
		}

		this.cardMode = info.mode;
		this.cardEditable = info.editable;
		this.cardState = "streaming";
		this.sourceText = info.sourceText;
		this.resultText = "";
		this.sourceLangCode = info.sourceLangCode;
		this.targetLangCode = info.targetLangCode;

		const title = getCardModeTitle(info.mode);
		this.cardTitleEl.setText(title);
		this.cardEl.setAttr("aria-label", title);

		this.populateLanguageSelect(info.mode, info.targetLangCode, info.targetLangLabel);

		this.cardStatusTextEl.setText("正在思考…");
		this.cardStatusEl.removeClass("is-hidden");

		if (this.cardTextEl) {
			this.cardTextEl.setText("");
			this.cardTextEl.addClass("is-hidden");
		}
		if (this.cardErrorEl) {
			this.cardErrorEl.setText("");
			this.cardErrorEl.addClass("is-hidden");
		}
		if (this.cardNoteEl) {
			this.cardNoteEl.setText("");
			this.cardNoteEl.addClass("is-hidden");
		}

		this.resetCardCopyButton();
		if (this.cardCopyBtnEl) {
			this.cardCopyBtnEl.disabled = true;
		}
		if (this.cardReplaceBtnEl) {
			this.cardReplaceBtnEl.addClass("is-hidden");
		}
		if (this.cardSpeakWrapEl) {
			this.cardSpeakWrapEl.addClass("is-hidden");
		}
		this.closeSpeakMenuImmediate();

		const cssVars = resolveInAppSkinCssVars(this.host.getSettings(), this.host.isDarkTheme());
		this.cardEl.setCssProps(cssVars);
		this.cardEl.addClass("is-visible");
		this.cardVisible = true;

		if (!this.cardHasManualPos) {
			const anchor = this.lastAnchor ?? this.computeSelectionAnchor(win);
			this.lastAnchor = anchor;
			const rect = this.cardEl.getBoundingClientRect();
			const size: SizeBox = {
				width: rect.width > 0 ? rect.width : 380,
				height: rect.height > 0 ? rect.height : 190,
			};
			this.cardPos = clampOverlayPosition(
				anchor,
				size,
				{ width: win.innerWidth, height: win.innerHeight },
				false,
			);
			this.applyCardPosition(this.cardPos);
		} else {
			this.reclampCardInViewport();
		}

		this.syncSpeechButtonStates();
	}

	updateCardStatus(status: string): void {
		if (!this.cardVisible || !this.cardStatusEl || !this.cardStatusTextEl) return;
		const clean = status.trim();
		if (!clean) {
			this.cardStatusEl.addClass("is-hidden");
			return;
		}
		this.cardStatusTextEl.setText(clean);
		this.cardStatusEl.removeClass("is-hidden");
	}

	appendCardDelta(delta: string): void {
		if (!this.cardVisible || this.cardState !== "streaming" || !delta) return;
		this.resultText += delta;
		if (this.cardTextEl) {
			this.cardTextEl.setText(this.resultText);
			this.cardTextEl.removeClass("is-hidden");
		}
		if (this.cardStatusEl && this.resultText.trim().length > 0) {
			this.cardStatusEl.addClass("is-hidden");
		}
		if (this.cardCopyBtnEl) {
			this.cardCopyBtnEl.disabled = this.resultText.length === 0;
		}
		if (this.cardBodyEl) {
			const distanceFromBottom =
				this.cardBodyEl.scrollHeight - this.cardBodyEl.scrollTop - this.cardBodyEl.clientHeight;
			if (distanceFromBottom < 48) {
				this.cardBodyEl.scrollTop = this.cardBodyEl.scrollHeight;
			}
		}
	}

	finishCardStream(text: string, truncated: boolean): void {
		if (!this.cardVisible) return;
		this.resultText = text;
		this.cardState = "done";

		if (this.cardStatusEl) {
			this.cardStatusEl.addClass("is-hidden");
		}
		if (this.cardErrorEl) {
			this.cardErrorEl.setText("");
			this.cardErrorEl.addClass("is-hidden");
		}
		if (this.cardTextEl) {
			this.cardTextEl.setText(text);
			this.cardTextEl.removeClass("is-hidden");
		}
		if (this.cardNoteEl) {
			if (truncated) {
				this.cardNoteEl.setText("⚠ 输出已达到最大 Token 限制，结果可能被截断。");
				this.cardNoteEl.removeClass("is-hidden");
			} else {
				this.cardNoteEl.setText("");
				this.cardNoteEl.addClass("is-hidden");
			}
		}

		const hasResult = text.trim().length > 0;
		if (this.cardCopyBtnEl) {
			this.cardCopyBtnEl.disabled = !hasResult;
		}
		if (this.cardReplaceBtnEl) {
			if (this.cardEditable && hasResult) {
				this.cardReplaceBtnEl.removeClass("is-hidden");
			} else {
				this.cardReplaceBtnEl.addClass("is-hidden");
			}
		}
		if (this.cardSpeakWrapEl) {
			if (hasResult) {
				this.cardSpeakWrapEl.removeClass("is-hidden");
			} else {
				this.cardSpeakWrapEl.addClass("is-hidden");
			}
		}

		this.syncSpeechButtonStates();
		this.reclampCardInViewport();
	}

	failCardStream(message: string): void {
		if (!this.cardVisible) return;
		this.cardState = "error";
		if (this.cardStatusEl) {
			this.cardStatusEl.addClass("is-hidden");
		}
		if (this.cardErrorEl) {
			this.cardErrorEl.setText(message || "请求失败，请稍后重试。");
			this.cardErrorEl.removeClass("is-hidden");
		}
		if (this.cardReplaceBtnEl) {
			this.cardReplaceBtnEl.addClass("is-hidden");
		}
		if (this.cardSpeakWrapEl) {
			this.cardSpeakWrapEl.addClass("is-hidden");
		}
		this.closeSpeakMenuImmediate();
		this.reclampCardInViewport();
	}

	stopSpeech(): void {
		this.speech.stop();
	}

	dismissAll(): void {
		this.probeTimer = clearManagedTimer(this.probeTimer);
		this.pillCopyTimer = clearManagedTimer(this.pillCopyTimer);
		this.cardCopyTimer = clearManagedTimer(this.cardCopyTimer);
		this.speakMenuHideTimer = clearManagedTimer(this.speakMenuHideTimer);
		this.clickSuppressTimer = clearManagedTimer(this.clickSuppressTimer);

		if (this.activeDragCleanup) {
			this.activeDragCleanup();
			this.activeDragCleanup = null;
		}

		this.hidePill();
		this.closeSpeakMenuImmediate();

		if (this.cardEl) {
			this.cardEl.removeClass("is-visible");
		}
		if (this.cardTextEl) {
			this.cardTextEl.setText("");
		}
		if (this.cardErrorEl) {
			this.cardErrorEl.setText("");
			this.cardErrorEl.addClass("is-hidden");
		}
		if (this.cardNoteEl) {
			this.cardNoteEl.setText("");
			this.cardNoteEl.addClass("is-hidden");
		}
		if (this.cardStatusTextEl) {
			this.cardStatusTextEl.setText("");
		}

		this.cardVisible = false;
		this.cardHasManualPos = false;
		this.cardState = "idle";
		this.cardEditable = false;
		this.suppressNextPillClick = false;
		this.savedFocusEl = null;
		this.savedEditableRange = null;

		// Privacy P0: wipe all volatile RAM strings immediately on dismiss.
		this.sourceText = "";
		this.resultText = "";
		this.sourceLangCode = null;
		this.targetLangCode = "";
	}

	destroy(): void {
		this.dismissAll();
		this.stopSpeech();
		const disposers = [...this.attachedWindows.values()];
		for (const dispose of disposers) {
			dispose();
		}
		this.attachedWindows.clear();
		this.pointerState.clear();
		this.unmountOverlayDom();
	}

	// ── Selection probing & floating toolbar lifecycle ────────────────────

	private scheduleSelectionProbe(win: Window, pointerPoint: Point2D): void {
		this.probeTimer = clearManagedTimer(this.probeTimer);
		const id = win.setTimeout(() => {
			this.probeTimer = null;
			const settings = this.host.getSettings();
			if (!settings.enabled || this.host.isYieldedToCompanion()) {
				this.hidePill();
				return;
			}
			const snap = readObsidianSelection(this.host.app);
			if (!snap.ok) {
				if (snap.isPassword) {
					this.host.onDiagnostic("inapp_rejected", "rejected:password");
				}
				this.hidePill();
				return;
			}
			const anchor = this.computeSelectionAnchor(win, pointerPoint);
			this.lastAnchor = anchor;
			this.captureSavedFocus(win);
			this.showPill(win, anchor);
		}, SELECTION_PROBE_DELAY_MS);
		this.probeTimer = { win, id };
	}

	private showPill(win: Window, anchor: AnchorBox): void {
		this.ensureOverlayMounted(win);
		if (!this.pillEl) return;

		this.pillCopyTimer = clearManagedTimer(this.pillCopyTimer);
		this.pillExpanded = false;
		this.renderPillButtons();
		this.syncSpeechButtonStates();

		const cssVars = resolveInAppSkinCssVars(this.host.getSettings(), this.host.isDarkTheme());
		this.pillEl.setCssProps(cssVars);
		this.pillEl.addClass("is-visible");
		this.pillVisible = true;

		const rect = this.pillEl.getBoundingClientRect();
		const size: SizeBox = {
			width: rect.width > 0 ? rect.width : 260,
			height: rect.height > 0 ? rect.height : 36,
		};
		this.pillPos = clampOverlayPosition(
			anchor,
			size,
			{ width: win.innerWidth, height: win.innerHeight },
			true,
		);
		this.applyPillPosition(this.pillPos);
	}

	private hidePill(): void {
		this.pillCopyTimer = clearManagedTimer(this.pillCopyTimer);
		this.pillVisible = false;
		this.pillExpanded = false;
		if (this.pillEl) {
			this.pillEl.removeClass("is-visible");
			this.pillEl.removeClass("is-dragging");
		}
	}

	private dismissFromOutsideInteraction(): void {
		const hadCard = this.cardVisible;
		if (hadCard) {
			this.host.onCancelAiAction();
		}
		if (hadCard && (this.speech.isSpeaking("source") || this.speech.isSpeaking("translation"))) {
			this.speech.stop();
		}
		this.dismissAll();
	}

	// ── Overlay DOM construction & teardown ───────────────────────────────

	private ensureOverlayMounted(win: Window): void {
		if (this.activeOverlayWin === win && this.pillEl?.isConnected && this.cardEl?.isConnected) {
			return;
		}
		this.unmountOverlayDom();
		this.activeOverlayWin = win;

		const body = win.document.body;
		this.buildPillDom(body, win);
		this.buildCardDom(body, win);
	}

	private unmountOverlayDom(): void {
		if (this.activeDragCleanup) {
			this.activeDragCleanup();
			this.activeDragCleanup = null;
		}
		this.pillEl?.remove();
		this.cardEl?.remove();
		this.pillEl = null;
		this.pillPrimaryEl = null;
		this.pillOverflowEl = null;
		this.pillMoreBtnEl = null;
		this.pillActionButtons.clear();

		this.cardEl = null;
		this.cardTitleEl = null;
		this.cardLangSelectEl = null;
		this.cardBodyEl = null;
		this.cardStatusEl = null;
		this.cardStatusTextEl = null;
		this.cardTextEl = null;
		this.cardErrorEl = null;
		this.cardNoteEl = null;
		this.cardCopyBtnEl = null;
		this.cardReplaceBtnEl = null;
		this.cardSpeakWrapEl = null;
		this.cardSpeakBtnEl = null;
		this.cardSpeakMenuEl = null;
		this.cardSpeakSourceItemEl = null;
		this.cardSpeakTransItemEl = null;
		this.activeOverlayWin = null;
	}

	private buildPillDom(body: HTMLElement, win: Window): void {
		const pill = body.createDiv({
			cls: "sa-inapp-pill",
			attr: { role: "toolbar", "aria-label": "划词工具栏" },
		});

		const grip = pill.createDiv({
			cls: "sa-inapp-grip",
			text: "⋮⋮",
			attr: { "aria-label": "拖动工具栏", title: "拖动工具栏" },
		});

		const primaryGroup = pill.createDiv({ cls: "sa-inapp-btn-group" });
		const overflowGroup = pill.createDiv({ cls: "sa-inapp-overflow is-collapsed" });
		const moreBtn = pill.createEl("button", {
			cls: "sa-inapp-btn sa-inapp-more-btn is-hidden",
			text: "»",
			attr: { type: "button", "aria-label": "展开更多按钮", "aria-expanded": "false" },
		});

		// Preserve Obsidian editor selection on mousedown and support drag with 6px threshold on buttons.
		pill.addEventListener("mousedown", (ev: MouseEvent) => {
			if (ev.button !== 0) return;
			ev.preventDefault();
			const targetNode = asEventNode(ev.target);
			const isGrip = Boolean(targetNode && grip.contains(targetNode));
			this.beginPillDrag(win, ev, isGrip);
		});

		moreBtn.addEventListener("click", () => {
			if (this.consumeSuppressedPillClick()) return;
			this.pillExpanded = !this.pillExpanded;
			this.syncPillOverflowUi();
			this.reclampPillInViewport();
		});

		this.pillEl = pill;
		this.pillPrimaryEl = primaryGroup;
		this.pillOverflowEl = overflowGroup;
		this.pillMoreBtnEl = moreBtn;
	}

	private renderPillButtons(): void {
		if (!this.pillPrimaryEl || !this.pillOverflowEl || !this.pillMoreBtnEl) return;
		this.pillPrimaryEl.empty();
		this.pillOverflowEl.empty();
		this.pillActionButtons.clear();

		const ordered = getBuiltInToolbarButtons(this.host.getSettings().toolbarOrder);
		const { primary, overflow } = splitCollapsibleButtons(ordered, MAX_VISIBLE_TOOLBAR_BUTTONS);

		for (const id of primary) {
			if (isBuiltInButtonId(id)) {
				this.appendPillActionButton(this.pillPrimaryEl, id);
			}
		}
		for (const id of overflow) {
			if (isBuiltInButtonId(id)) {
				this.appendPillActionButton(this.pillOverflowEl, id);
			}
		}

		if (overflow.length > 0) {
			this.pillMoreBtnEl.removeClass("is-hidden");
		} else {
			this.pillExpanded = false;
			this.pillMoreBtnEl.addClass("is-hidden");
		}
		this.syncPillOverflowUi();
	}

	private appendPillActionButton(container: HTMLElement, id: BuiltInToolbarButtonId): void {
		const meta = BUILTIN_TOOLBAR_META[id];
		const btn = container.createEl("button", {
			cls: "sa-inapp-btn",
			attr: {
				type: "button",
				"data-action": id,
				"aria-label": meta.ariaLabel,
			},
		});
		btn.createSpan({ cls: "sa-inapp-btn-icon", text: meta.icon });
		btn.createSpan({ cls: "sa-inapp-btn-label", text: meta.label });

		btn.addEventListener("click", () => {
			if (this.consumeSuppressedPillClick()) return;
			this.handlePillButtonClick(id);
		});

		this.pillActionButtons.set(id, btn);
	}

	private syncPillOverflowUi(): void {
		if (!this.pillOverflowEl || !this.pillMoreBtnEl) return;
		this.pillOverflowEl.toggleClass("is-collapsed", !this.pillExpanded);
		this.pillMoreBtnEl.setText(this.pillExpanded ? "«" : "»");
		this.pillMoreBtnEl.setAttr("aria-label", this.pillExpanded ? "收起更多按钮" : "展开更多按钮");
		this.pillMoreBtnEl.setAttr("aria-expanded", this.pillExpanded ? "true" : "false");
	}

	private handlePillButtonClick(id: BuiltInToolbarButtonId): void {
		const win = this.activeOverlayWin ?? this.resolveTargetWindow();

		if (id === "speak") {
			if (this.speech.isSpeaking("selection")) {
				this.speech.stop();
				return;
			}
			const snap = readObsidianSelection(this.host.app);
			if (!snap.ok) {
				if (snap.isPassword) this.host.onDiagnostic("inapp_rejected", "rejected:password");
				this.hidePill();
				return;
			}
			const settings = this.host.getSettings();
			const langCode = detectLanguage(snap.text).language?.code ?? null;
			this.speech.speak(
				win,
				snap.text,
				"selection",
				langCode,
				settings.ttsRate,
				settings.ttsVolume,
				settings.ttsVoice,
			);
			return;
		}

		if (id === "copy") {
			void this.handlePillCopy(win);
			return;
		}

		if (isCardActionMode(id)) {
			const snap = readObsidianSelection(this.host.app);
			if (!snap.ok) {
				if (snap.isPassword) this.host.onDiagnostic("inapp_rejected", "rejected:password");
				this.hidePill();
				return;
			}
			this.hidePill();
			this.host.onStartAiAction({
				mode: id,
				text: snap.text,
				editable: snap.isEditable,
			});
		}
	}

	private async handlePillCopy(win: Window): Promise<void> {
		const snap = readObsidianSelection(this.host.app);
		if (!snap.ok) {
			if (snap.isPassword) this.host.onDiagnostic("inapp_rejected", "rejected:password");
			this.hidePill();
			return;
		}

		const copied = await writeClipboardText(win, snap.text);
		if (!copied) {
			this.host.onDiagnostic("inapp_copy_failed", "clipboard-write-failed");
			this.hidePill();
			return;
		}

		const copyBtn = this.pillActionButtons.get("copy");
		if (copyBtn && this.pillVisible) {
			copyBtn.empty();
			copyBtn.createSpan({ cls: "sa-inapp-btn-label", text: "✓ 已复制" });
			copyBtn.addClass("is-copied");
		}

		this.pillCopyTimer = clearManagedTimer(this.pillCopyTimer);
		const id = win.setTimeout(() => {
			this.pillCopyTimer = null;
			this.hidePill();
		}, PILL_COPY_FEEDBACK_MS);
		this.pillCopyTimer = { win, id };
	}

	private buildCardDom(body: HTMLElement, win: Window): void {
		const card = body.createDiv({
			cls: "sa-inapp-card",
			attr: { role: "dialog", "aria-label": "划词翻译" },
		});

		const header = card.createDiv({ cls: "sa-inapp-card-header" });
		const titleWrap = header.createDiv({ cls: "sa-inapp-card-title-wrap" });
		titleWrap.createSpan({ cls: "sa-inapp-card-accent-dot" });
		const titleEl = titleWrap.createSpan({ cls: "sa-inapp-card-title", text: "划词翻译" });

		const headerOps = header.createDiv({ cls: "sa-inapp-card-header-ops" });
		const langSelect = headerOps.createEl("select", {
			cls: "sa-inapp-lang-select",
			attr: { "aria-label": "目标语言" },
		});
		const closeBtn = headerOps.createEl("button", {
			cls: "sa-inapp-icon-btn sa-inapp-close-btn",
			text: "✕",
			attr: { type: "button", "aria-label": "关闭" },
		});

		header.addEventListener("mousedown", (ev: MouseEvent) => {
			if (ev.button !== 0) return;
			if (isInteractiveHeaderControl(ev.target)) return;
			ev.preventDefault();
			this.beginCardDrag(win, ev);
		});

		langSelect.addEventListener("change", () => {
			const nextLang = langSelect.value;
			if (!nextLang || !this.sourceText) return;
			this.speech.stop();
			this.restoreSavedFocusIfNeeded(win);
			this.host.onStartAiAction({
				mode: this.cardMode,
				text: this.sourceText,
				editable: this.cardEditable,
				targetLangCode: nextLang,
			});
		});

		closeBtn.addEventListener("mousedown", (ev: MouseEvent) => {
			ev.preventDefault();
		});
		closeBtn.addEventListener("click", () => {
			if (this.cardVisible) {
				this.host.onCancelAiAction();
			}
			this.speech.stop();
			this.dismissAll();
		});

		const bodyEl = card.createDiv({ cls: "sa-inapp-card-body" });
		const statusEl = bodyEl.createDiv({ cls: "sa-inapp-card-status is-hidden" });
		statusEl.createSpan({ cls: "sa-inapp-status-dot" });
		const statusTextEl = statusEl.createSpan({ cls: "sa-inapp-card-status-text", text: "正在思考…" });
		const textEl = bodyEl.createDiv({ cls: "sa-inapp-card-text is-hidden" });
		const errorEl = bodyEl.createDiv({ cls: "sa-inapp-card-error is-hidden" });
		const noteEl = bodyEl.createDiv({ cls: "sa-inapp-card-note is-hidden" });

		const footer = card.createDiv({ cls: "sa-inapp-card-footer" });
		const leftActions = footer.createDiv({ cls: "sa-inapp-card-actions" });

		const copyBtn = leftActions.createEl("button", {
			cls: "sa-inapp-card-btn",
			text: "⎘ 复制",
			attr: { type: "button", "aria-label": "复制结果" },
		});
		copyBtn.addEventListener("mousedown", (ev: MouseEvent) => {
			ev.preventDefault();
		});
		copyBtn.addEventListener("click", () => {
			void this.handleCardCopy(win);
		});

		const replaceBtn = leftActions.createEl("button", {
			cls: "sa-inapp-card-btn is-primary is-hidden",
			text: "⇄ 替换",
			attr: { type: "button", "aria-label": "替换选中文本" },
		});
		replaceBtn.addEventListener("mousedown", (ev: MouseEvent) => {
			ev.preventDefault();
		});
		replaceBtn.addEventListener("click", () => {
			this.handleCardReplace(win);
		});

		const speakWrap = footer.createDiv({ cls: "sa-inapp-card-speak-wrap is-hidden" });
		const speakMenu = speakWrap.createDiv({
			cls: "sa-inapp-speak-menu",
			attr: { role: "menu", "aria-label": "朗读选项" },
		});
		const speakMenuPanel = speakMenu.createDiv({ cls: "sa-inapp-speak-menu-panel" });

		const speakSourceItem = speakMenuPanel.createEl("button", {
			cls: "sa-inapp-speak-menu-item",
			text: "▶ 播放原文",
			attr: { type: "button", role: "menuitem" },
		});
		const speakTransItem = speakMenuPanel.createEl("button", {
			cls: "sa-inapp-speak-menu-item",
			text: "▶ 播放译文",
			attr: { type: "button", role: "menuitem" },
		});

		const speakBtn = speakWrap.createEl("button", {
			cls: "sa-inapp-card-btn sa-inapp-speak-btn",
			text: "🔊 朗读",
			attr: { type: "button", "aria-label": "朗读结果", "aria-haspopup": "menu" },
		});

		const cancelHideSpeakMenu = () => {
			this.speakMenuHideTimer = clearManagedTimer(this.speakMenuHideTimer);
			if (this.cardState === "done" && this.resultText.trim().length > 0) {
				speakMenu.addClass("is-open");
			}
		};
		const scheduleHideSpeakMenu = () => {
			this.speakMenuHideTimer = clearManagedTimer(this.speakMenuHideTimer);
			const id = win.setTimeout(() => {
				this.speakMenuHideTimer = null;
				speakMenu.removeClass("is-open");
			}, SPEAK_MENU_LEAVE_DEBOUNCE_MS);
			this.speakMenuHideTimer = { win, id };
		};

		// Unified hover hit-zone with 150ms leave debounce across button + popup menu.
		speakWrap.addEventListener("mouseenter", cancelHideSpeakMenu);
		speakWrap.addEventListener("mouseleave", scheduleHideSpeakMenu);
		speakMenu.addEventListener("mouseenter", cancelHideSpeakMenu);
		speakMenu.addEventListener("mouseleave", scheduleHideSpeakMenu);

		speakBtn.addEventListener("mousedown", (ev: MouseEvent) => {
			ev.preventDefault();
		});
		speakBtn.addEventListener("click", () => {
			if (this.speech.isSpeaking("source") || this.speech.isSpeaking("translation")) {
				this.speech.stop();
				return;
			}
			this.toggleCardSpeech(win, "translation");
		});

		speakSourceItem.addEventListener("mousedown", (ev: MouseEvent) => {
			ev.preventDefault();
		});
		speakSourceItem.addEventListener("click", () => {
			this.closeSpeakMenuImmediate();
			this.toggleCardSpeech(win, "source");
		});

		speakTransItem.addEventListener("mousedown", (ev: MouseEvent) => {
			ev.preventDefault();
		});
		speakTransItem.addEventListener("click", () => {
			this.closeSpeakMenuImmediate();
			this.toggleCardSpeech(win, "translation");
		});

		this.cardEl = card;
		this.cardTitleEl = titleEl;
		this.cardLangSelectEl = langSelect;
		this.cardBodyEl = bodyEl;
		this.cardStatusEl = statusEl;
		this.cardStatusTextEl = statusTextEl;
		this.cardTextEl = textEl;
		this.cardErrorEl = errorEl;
		this.cardNoteEl = noteEl;
		this.cardCopyBtnEl = copyBtn;
		this.cardReplaceBtnEl = replaceBtn;
		this.cardSpeakWrapEl = speakWrap;
		this.cardSpeakBtnEl = speakBtn;
		this.cardSpeakMenuEl = speakMenu;
		this.cardSpeakSourceItemEl = speakSourceItem;
		this.cardSpeakTransItemEl = speakTransItem;
	}

	private populateLanguageSelect(mode: CardActionMode, targetLangCode: string, targetLangLabel: string): void {
		if (!this.cardLangSelectEl) return;
		this.cardLangSelectEl.empty();

		if (mode === "optimize_prompt") {
			this.cardLangSelectEl.addClass("is-hidden");
			return;
		}
		this.cardLangSelectEl.removeClass("is-hidden");

		let hasTarget = false;
		for (const lang of QUICK_CARD_LANGUAGES) {
			this.cardLangSelectEl.createEl("option", {
				value: lang.code,
				text: lang.label,
			});
			if (lang.code === targetLangCode) {
				hasTarget = true;
			}
		}

		if (targetLangCode && !hasTarget) {
			const fallbackLabel = targetLangLabel || getLanguage(targetLangCode)?.label || targetLangCode;
			this.cardLangSelectEl.createEl("option", {
				value: targetLangCode,
				text: fallbackLabel,
			});
		}

		if (targetLangCode) {
			this.cardLangSelectEl.value = targetLangCode;
		}
	}

	private async handleCardCopy(win: Window): Promise<void> {
		if (!this.resultText) return;
		const copied = await writeClipboardText(win, this.resultText);
		if (!copied) {
			this.host.onDiagnostic("inapp_copy_failed", "clipboard-write-failed");
			return;
		}

		if (this.cardCopyBtnEl) {
			this.cardCopyBtnEl.setText("✓ 已复制");
			this.cardCopyBtnEl.addClass("is-copied");
		}
		this.cardCopyTimer = clearManagedTimer(this.cardCopyTimer);
		const id = win.setTimeout(() => {
			this.cardCopyTimer = null;
			this.resetCardCopyButton();
		}, CARD_COPY_FEEDBACK_MS);
		this.cardCopyTimer = { win, id };
	}

	private resetCardCopyButton(): void {
		if (!this.cardCopyBtnEl) return;
		this.cardCopyBtnEl.setText("⎘ 复制");
		this.cardCopyBtnEl.removeClass("is-copied");
	}

	private handleCardReplace(win: Window): void {
		if (this.cardState !== "done" || !this.cardEditable || !this.resultText) return;
		this.restoreSavedFocusIfNeeded(win);
		const res = this.host.onReplaceText(this.resultText);
		if (res.ok) {
			this.speech.stop();
			this.dismissAll();
			return;
		}
		this.host.onDiagnostic("inapp_replace_failed", res.reason);
		if (this.cardErrorEl) {
			this.cardErrorEl.setText(`替换失败：${res.reason}`);
			this.cardErrorEl.removeClass("is-hidden");
		}
	}

	private toggleCardSpeech(win: Window, target: "source" | "translation"): void {
		if (this.speech.isSpeaking(target)) {
			this.speech.stop();
			return;
		}
		const text = target === "source" ? this.sourceText : this.resultText;
		if (!text.trim()) return;

		let langHint: string | null;
		if (target === "source") {
			langHint = this.sourceLangCode ?? detectLanguage(text).language?.code ?? null;
		} else {
			langHint =
				this.cardMode === "optimize_prompt"
					? (detectLanguage(text).language?.code ?? this.sourceLangCode)
					: (this.targetLangCode || detectLanguage(text).language?.code || null);
		}

		const settings = this.host.getSettings();
		this.speech.speak(win, text, target, langHint, settings.ttsRate, settings.ttsVolume, settings.ttsVoice);
	}

	private closeSpeakMenuImmediate(): void {
		this.speakMenuHideTimer = clearManagedTimer(this.speakMenuHideTimer);
		this.cardSpeakMenuEl?.removeClass("is-open");
	}

	private syncSpeechButtonStates(): void {
		const speakingSelection = this.speech.isSpeaking("selection");
		const speakPillBtn = this.pillActionButtons.get("speak");
		if (speakPillBtn) {
			speakPillBtn.empty();
			if (speakingSelection) {
				speakPillBtn.createSpan({ cls: "sa-inapp-btn-icon", text: "■" });
				speakPillBtn.createSpan({ cls: "sa-inapp-btn-label", text: "停止" });
				speakPillBtn.addClass("is-speaking");
				speakPillBtn.setAttr("aria-label", "停止朗读");
			} else {
				const meta = BUILTIN_TOOLBAR_META.speak;
				speakPillBtn.createSpan({ cls: "sa-inapp-btn-icon", text: meta.icon });
				speakPillBtn.createSpan({ cls: "sa-inapp-btn-label", text: meta.label });
				speakPillBtn.removeClass("is-speaking");
				speakPillBtn.setAttr("aria-label", meta.ariaLabel);
			}
		}

		const speakingSource = this.speech.isSpeaking("source");
		const speakingTrans = this.speech.isSpeaking("translation");
		const speakingCard = speakingSource || speakingTrans;

		if (this.cardSpeakBtnEl) {
			this.cardSpeakBtnEl.setText(speakingCard ? "■ 停止" : "🔊 朗读");
			this.cardSpeakBtnEl.toggleClass("is-speaking", speakingCard);
			this.cardSpeakBtnEl.setAttr("aria-label", speakingCard ? "停止朗读" : "朗读结果");
		}
		if (this.cardSpeakSourceItemEl) {
			this.cardSpeakSourceItemEl.setText(speakingSource ? "■ 停止原文" : "▶ 播放原文");
			this.cardSpeakSourceItemEl.toggleClass("is-speaking", speakingSource);
		}
		if (this.cardSpeakTransItemEl) {
			this.cardSpeakTransItemEl.setText(speakingTrans ? "■ 停止译文" : "▶ 播放译文");
			this.cardSpeakTransItemEl.toggleClass("is-speaking", speakingTrans);
		}
	}

	// ── Dragging & positioning ────────────────────────────────────────────

	private beginPillDrag(win: Window, downEv: MouseEvent, isGrip: boolean): void {
		if (!this.pillEl) return;
		if (this.activeDragCleanup) {
			this.activeDragCleanup();
			this.activeDragCleanup = null;
		}

		const startX = downEv.clientX;
		const startY = downEv.clientY;
		const originX = this.pillPos.x;
		const originY = this.pillPos.y;
		const threshold = isGrip ? PILL_GRIP_DRAG_THRESHOLD_PX : PILL_BUTTON_DRAG_THRESHOLD_PX;
		let moved = false;

		const onMove = (moveEv: MouseEvent) => {
			const dx = moveEv.clientX - startX;
			const dy = moveEv.clientY - startY;
			if (!moved && Math.hypot(dx, dy) < threshold) return;
			moved = true;
			if (!this.pillEl) return;
			this.pillEl.addClass("is-dragging");
			const rect = this.pillEl.getBoundingClientRect();
			const clamped = clampDraggedPosition(
				originX + dx,
				originY + dy,
				{ width: rect.width, height: rect.height },
				{ width: win.innerWidth, height: win.innerHeight },
			);
			this.pillPos = clamped;
			this.applyPillPosition(clamped);
		};

		const stopDrag = () => {
			win.removeEventListener("mousemove", onMove, true);
			win.removeEventListener("mouseup", stopDrag, true);
			win.removeEventListener("blur", stopDrag);
			this.activeDragCleanup = null;
			this.pillEl?.removeClass("is-dragging");
			if (moved) {
				this.suppressNextPillClick = true;
				this.clickSuppressTimer = clearManagedTimer(this.clickSuppressTimer);
				const id = win.setTimeout(() => {
					this.clickSuppressTimer = null;
					this.suppressNextPillClick = false;
				}, 0);
				this.clickSuppressTimer = { win, id };
			}
		};

		win.addEventListener("mousemove", onMove, true);
		win.addEventListener("mouseup", stopDrag, true);
		win.addEventListener("blur", stopDrag);
		this.activeDragCleanup = stopDrag;
	}

	private consumeSuppressedPillClick(): boolean {
		if (!this.suppressNextPillClick) return false;
		this.suppressNextPillClick = false;
		this.clickSuppressTimer = clearManagedTimer(this.clickSuppressTimer);
		return true;
	}

	private beginCardDrag(win: Window, downEv: MouseEvent): void {
		if (!this.cardEl) return;
		if (this.activeDragCleanup) {
			this.activeDragCleanup();
			this.activeDragCleanup = null;
		}

		const startX = downEv.clientX;
		const startY = downEv.clientY;
		const originX = this.cardPos.x;
		const originY = this.cardPos.y;
		this.cardEl.addClass("is-dragging");

		const onMove = (moveEv: MouseEvent) => {
			if (!this.cardEl) return;
			const rect = this.cardEl.getBoundingClientRect();
			const clamped = clampDraggedPosition(
				originX + (moveEv.clientX - startX),
				originY + (moveEv.clientY - startY),
				{ width: rect.width, height: rect.height },
				{ width: win.innerWidth, height: win.innerHeight },
			);
			this.cardPos = clamped;
			this.cardHasManualPos = true;
			this.applyCardPosition(clamped);
		};

		const stopDrag = () => {
			win.removeEventListener("mousemove", onMove, true);
			win.removeEventListener("mouseup", stopDrag, true);
			win.removeEventListener("blur", stopDrag);
			this.activeDragCleanup = null;
			this.cardEl?.removeClass("is-dragging");
		};

		win.addEventListener("mousemove", onMove, true);
		win.addEventListener("mouseup", stopDrag, true);
		win.addEventListener("blur", stopDrag);
		this.activeDragCleanup = stopDrag;
	}

	private applyPillPosition(pos: Point2D): void {
		this.pillEl?.setCssProps({
			"--sa-x": `${pos.x}px`,
			"--sa-y": `${pos.y}px`,
		});
	}

	private applyCardPosition(pos: Point2D): void {
		this.cardEl?.setCssProps({
			"--sa-x": `${pos.x}px`,
			"--sa-y": `${pos.y}px`,
		});
	}

	private reclampPillInViewport(): void {
		if (!this.pillEl || !this.activeOverlayWin || !this.pillVisible) return;
		const rect = this.pillEl.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return;
		this.pillPos = clampDraggedPosition(
			this.pillPos.x,
			this.pillPos.y,
			{ width: rect.width, height: rect.height },
			{ width: this.activeOverlayWin.innerWidth, height: this.activeOverlayWin.innerHeight },
		);
		this.applyPillPosition(this.pillPos);
	}

	private reclampCardInViewport(): void {
		if (!this.cardEl || !this.activeOverlayWin || !this.cardVisible) return;
		const rect = this.cardEl.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return;
		this.cardPos = clampDraggedPosition(
			this.cardPos.x,
			this.cardPos.y,
			{ width: rect.width, height: rect.height },
			{ width: this.activeOverlayWin.innerWidth, height: this.activeOverlayWin.innerHeight },
		);
		this.applyCardPosition(this.cardPos);
	}

	// ── Window, focus & anchor helpers ────────────────────────────────────

	private isEventInsideOverlay(ev: Event): boolean {
		const node = asEventNode(ev.target);
		if (!node) return false;
		if (this.pillEl && this.pillEl.contains(node)) return true;
		if (this.cardEl && this.cardEl.contains(node)) return true;
		return false;
	}

	private resolveTargetWindow(): Window {
		const candidate = getDefaultActiveWindow();
		if (this.attachedWindows.has(candidate)) return candidate;
		if (this.activeOverlayWin && this.activeOverlayWin.document) return this.activeOverlayWin;
		return candidate;
	}

	private captureSavedFocus(win: Window): void {
		const activeEl = asHtmlElement(win.document.activeElement);
		if (!activeEl) return;
		if (this.pillEl?.contains(activeEl) || this.cardEl?.contains(activeEl)) return;
		this.savedFocusEl = activeEl;
		this.savedEditableRange = null;
		if (activeEl.isContentEditable && !activeEl.closest(".cm-editor")) {
			const sel = win.getSelection();
			if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
				try {
					const range = sel.getRangeAt(0);
					if (activeEl.contains(range.commonAncestorContainer)) {
						this.savedEditableRange = range.cloneRange();
					}
				} catch {
					this.savedEditableRange = null;
				}
			}
		}
	}

	private restoreSavedFocusIfNeeded(win: Window): void {
		const activeEl = asHtmlElement(win.document.activeElement);
		const insideOverlay = Boolean(
			activeEl && (this.pillEl?.contains(activeEl) || this.cardEl?.contains(activeEl)),
		);
		const shouldRestoreFocus = !activeEl || activeEl === win.document.body || insideOverlay;
		if (shouldRestoreFocus && this.savedFocusEl?.isConnected) {
			try {
				this.savedFocusEl.focus({ preventScroll: true });
			} catch {
				// Ignore focus restore errors if element is no longer focusable.
			}
		}
		if (
			this.savedEditableRange &&
			this.savedFocusEl?.isConnected &&
			this.savedFocusEl.isContentEditable &&
			this.savedEditableRange.startContainer.isConnected &&
			this.savedEditableRange.endContainer.isConnected &&
			this.savedFocusEl.contains(this.savedEditableRange.commonAncestorContainer)
		) {
			const sel = win.getSelection();
			if (sel) {
				try {
					sel.removeAllRanges();
					sel.addRange(this.savedEditableRange.cloneRange());
				} catch {
					// Ignore stale range restore errors.
				}
			}
		}
	}

	private computeSelectionAnchor(win: Window, fallbackPoint?: Point2D): AnchorBox {
		const sel = win.getSelection();
		if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
			try {
				const range = sel.getRangeAt(0);
				const rect = range.getBoundingClientRect();
				if (rect.width > 0 || rect.height > 0) {
					return {
						left: rect.left,
						top: rect.top,
						right: rect.right,
						bottom: rect.bottom,
					};
				}
				const clientRects = range.getClientRects();
				for (let i = 0; i < clientRects.length; i += 1) {
					const r = clientRects.item(i);
					if (r && (r.width > 0 || r.height > 0)) {
						return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
					}
				}
			} catch {
				// Fall through to activeElement / pointer anchor.
			}
		}

		const activeEl = asHtmlElement(win.document.activeElement);
		if (activeEl) {
			const tag = activeEl.tagName.toUpperCase();
			if (tag === "INPUT" || tag === "TEXTAREA") {
				const inputRect = activeEl.getBoundingClientRect();
				if (fallbackPoint) {
					const px = Math.max(inputRect.left, Math.min(inputRect.right, fallbackPoint.x));
					const py = Math.max(inputRect.top, Math.min(inputRect.bottom, fallbackPoint.y));
					return { left: px - 16, top: py - 16, right: px + 16, bottom: py + 8 };
				}
				if (inputRect.width > 0 || inputRect.height > 0) {
					return {
						left: inputRect.left,
						top: inputRect.top,
						right: inputRect.right,
						bottom: inputRect.bottom,
					};
				}
			}
		}

		if (fallbackPoint) {
			return {
				left: fallbackPoint.x - 14,
				top: fallbackPoint.y - 18,
				right: fallbackPoint.x + 14,
				bottom: fallbackPoint.y + 6,
			};
		}

		const cx = Math.round(win.innerWidth / 2);
		const cy = Math.round(win.innerHeight * 0.34);
		return { left: cx - 40, top: cy - 12, right: cx + 40, bottom: cy + 12 };
	}
}
