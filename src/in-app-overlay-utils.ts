import {
	clampScale,
	MAX_FONT_SCALE,
	MAX_TOOLBAR_SCALE,
	MAX_VISIBLE_TOOLBAR_BUTTONS,
	MIN_FONT_SCALE,
	MIN_TOOLBAR_SCALE,
	normalizeHexColor,
	normalizeToolbarOrder,
} from "./policy.ts";
import { resolveActiveSkinPreset } from "./skins.ts";
import type { CardActionMode, SelectionAssistantSettings, ToolbarButtonId } from "./types.ts";

export interface AnchorBox {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

export interface SizeBox {
	width: number;
	height: number;
}

export interface Point2D {
	x: number;
	y: number;
}

export type InAppSpeechTarget = "selection" | "source" | "translation";

export type BuiltInToolbarButtonId = Exclude<ToolbarButtonId, "screenshot">;

export interface ToolbarButtonMeta {
	icon: string;
	label: string;
	ariaLabel: string;
}

export const BUILTIN_TOOLBAR_META: Record<BuiltInToolbarButtonId, ToolbarButtonMeta> = {
	translate: { icon: "译", label: "翻译", ariaLabel: "翻译选中文本" },
	summary: { icon: "≡", label: "总结", ariaLabel: "总结选中文本" },
	optimize_prompt: { icon: "✦", label: "优化", ariaLabel: "优化提示词" },
	speak: { icon: "♪", label: "朗读", ariaLabel: "朗读选中文本" },
	copy: { icon: "⎘", label: "复制", ariaLabel: "复制选中文本" },
};

const EDGE_MARGIN = 10;
const ANCHOR_GAP = 10;

const SPEECH_LANG_MAP: Record<string, string> = {
	"zh-hans": "zh-CN",
	"zh-cn": "zh-CN",
	"zh-sg": "zh-CN",
	zh: "zh-CN",
	"zh-hant": "zh-TW",
	"zh-tw": "zh-TW",
	"zh-hk": "zh-HK",
	"zh-mo": "zh-HK",
	en: "en-US",
	ja: "ja-JP",
	ko: "ko-KR",
	fr: "fr-FR",
	de: "de-DE",
	es: "es-ES",
	pt: "pt-BR",
	it: "it-IT",
	ru: "ru-RU",
	ar: "ar-SA",
};

/**
 * Returns the normalized, deduplicated toolbar button order for the cross-platform
 * in-app overlay, filtering out Windows-companion-only actions ("screenshot").
 */
export function getBuiltInToolbarButtons(order: readonly ToolbarButtonId[]): ToolbarButtonId[] {
	return normalizeToolbarOrder(order).filter((id) => id !== "screenshot");
}

/**
 * Splits toolbar buttons into directly visible primary buttons and collapsed overflow buttons.
 */
export function splitCollapsibleButtons(
	buttons: readonly ToolbarButtonId[],
	maxVisible = MAX_VISIBLE_TOOLBAR_BUTTONS,
): { primary: ToolbarButtonId[]; overflow: ToolbarButtonId[] } {
	const limit = Number.isFinite(maxVisible) ? Math.max(0, Math.floor(maxVisible)) : MAX_VISIBLE_TOOLBAR_BUTTONS;
	if (buttons.length <= limit) {
		return { primary: [...buttons], overflow: [] };
	}
	return {
		primary: buttons.slice(0, limit),
		overflow: buttons.slice(limit),
	};
}

function finiteOr(value: number, fallback = 0): number {
	return Number.isFinite(value) ? value : fallback;
}

/**
 * Clamps a floating overlay's top-left viewport coordinates near an anchor rectangle,
 * flipping above/below when the preferred side lacks room and never overflowing the viewport.
 */
export function clampOverlayPosition(
	anchor: AnchorBox,
	overlaySize: SizeBox,
	viewport: SizeBox,
	preferAbove: boolean,
): Point2D {
	const vw = Math.max(0, finiteOr(viewport.width));
	const vh = Math.max(0, finiteOr(viewport.height));
	const ow = Math.max(0, finiteOr(overlaySize.width));
	const oh = Math.max(0, finiteOr(overlaySize.height));

	const aLeft = finiteOr(anchor.left);
	const aRight = finiteOr(anchor.right, aLeft);
	const aTop = finiteOr(anchor.top);
	const aBottom = finiteOr(anchor.bottom, aTop);

	const maxX = Math.max(EDGE_MARGIN, vw - ow - EDGE_MARGIN);
	const rawX = (aLeft + aRight) / 2 - ow / 2;
	const x = Math.round(Math.max(EDGE_MARGIN, Math.min(maxX, rawX)));

	const aboveY = aTop - oh - ANCHOR_GAP;
	const belowY = aBottom + ANCHOR_GAP;
	const fitsAbove = aboveY >= EDGE_MARGIN;
	const fitsBelow = belowY + oh <= vh - EDGE_MARGIN;

	let rawY: number;
	if (preferAbove) {
		if (fitsAbove) {
			rawY = aboveY;
		} else if (fitsBelow) {
			rawY = belowY;
		} else {
			const spaceAbove = aTop - EDGE_MARGIN;
			const spaceBelow = vh - EDGE_MARGIN - aBottom;
			rawY = spaceAbove >= spaceBelow ? aboveY : belowY;
		}
	} else {
		if (fitsBelow) {
			rawY = belowY;
		} else if (fitsAbove) {
			rawY = aboveY;
		} else {
			const spaceBelow = vh - EDGE_MARGIN - aBottom;
			const spaceAbove = aTop - EDGE_MARGIN;
			rawY = spaceBelow >= spaceAbove ? belowY : aboveY;
		}
	}

	const maxY = Math.max(EDGE_MARGIN, vh - oh - EDGE_MARGIN);
	const y = Math.round(Math.max(EDGE_MARGIN, Math.min(maxY, rawY)));
	return { x, y };
}

/**
 * Clamps a free-dragged overlay position within viewport bounds with a small margin.
 */
export function clampDraggedPosition(x: number, y: number, overlaySize: SizeBox, viewport: SizeBox): Point2D {
	const margin = 6;
	const vw = Math.max(0, finiteOr(viewport.width));
	const vh = Math.max(0, finiteOr(viewport.height));
	const ow = Math.max(0, finiteOr(overlaySize.width));
	const oh = Math.max(0, finiteOr(overlaySize.height));
	const maxX = Math.max(margin, vw - ow - margin);
	const maxY = Math.max(margin, vh - oh - margin);
	return {
		x: Math.round(Math.max(margin, Math.min(maxX, finiteOr(x, margin)))),
		y: Math.round(Math.max(margin, Math.min(maxY, finiteOr(y, margin)))),
	};
}

/**
 * Maps settings TTS rate (-5..+5) to Web Speech API utterance.rate (0.5..1.5), clamped.
 */
export function mapTtsRateToSpeechRate(rate: number): number {
	if (!Number.isFinite(rate)) return 1;
	const clamped = Math.max(-5, Math.min(5, rate));
	return Math.round((1 + clamped * 0.1) * 100) / 100;
}

/**
 * Maps settings TTS volume (0..100) to Web Speech API utterance.volume (0..1), clamped.
 */
export function mapTtsVolumeToSpeechVolume(vol: number): number {
	if (!Number.isFinite(vol)) return 1;
	const clamped = Math.max(0, Math.min(100, vol));
	return Math.round((clamped / 100) * 1000) / 1000;
}

/**
 * Converts an internal language code or BCP-47 hint into a Web Speech API language tag.
 */
export function pickWebSpeechLang(detectedLang: string | null): string {
	if (!detectedLang) return "";
	const normalized = detectedLang.trim().replace(/_/g, "-");
	if (!normalized) return "";
	const lower = normalized.toLowerCase();
	const mapped = SPEECH_LANG_MAP[lower];
	if (mapped) return mapped;

	const regionMatch = /^([a-z]{2,3})-([a-z]{2})$/i.exec(normalized);
	if (regionMatch) {
		return `${regionMatch[1].toLowerCase()}-${regionMatch[2].toUpperCase()}`;
	}
	const primary = lower.split("-")[0];
	return SPEECH_LANG_MAP[primary] ?? normalized;
}

/**
 * Resolves the localized header title for a streaming AI card mode.
 */
export function getCardModeTitle(mode: CardActionMode): string {
	switch (mode) {
		case "translate":
			return "划词翻译";
		case "summary":
			return "划词总结";
		case "optimize_prompt":
			return "提示词优化";
	}
}

/**
 * Builds the CSS custom property map passed to Obsidian's `setCssProps(...)`
 * for the floating toolbar pill and streaming AI result card.
 */
export function resolveInAppSkinCssVars(
	settings: Pick<
		SelectionAssistantSettings,
		| "skinCategory"
		| "eastSkinId"
		| "westSkinId"
		| "toolbarScale"
		| "translationFontScale"
		| "toolbarFontBold"
		| "toolbarTextColor"
	>,
	isDarkTheme: boolean,
): Record<string, string> {
	const pillScale = clampScale(settings.toolbarScale, MIN_TOOLBAR_SCALE, MAX_TOOLBAR_SCALE, 100) / 100;
	const cardFontScale = clampScale(settings.translationFontScale, MIN_FONT_SCALE, MAX_FONT_SCALE, 100) / 100;
	const customText = normalizeHexColor(settings.toolbarTextColor);
	const preset = resolveActiveSkinPreset(settings.skinCategory, settings.eastSkinId, settings.westSkinId);

	const baseScaleVars: Record<string, string> = {
		"--sa-pill-scale": pillScale.toFixed(2),
		"--sa-card-font-scale": cardFontScale.toFixed(2),
		"--sa-pill-font-weight": settings.toolbarFontBold ? "600" : "400",
	};

	if (preset) {
		const c = preset.colors;
		return {
			...baseScaleVars,
			"--sa-bg": c.surfaceTop,
			"--sa-bg-bottom": c.surfaceBottom,
			"--sa-surface": c.surface,
			"--sa-surface-alt": c.surfaceAlt,
			"--sa-border": c.border,
			"--sa-divider": c.divider,
			"--sa-highlight-top": c.highlightTop,
			"--sa-hover-bg": c.hoverBg,
			"--sa-accent": c.accentBg,
			"--sa-accent-hover": c.accentHoverBg,
			"--sa-accent-text": c.accentText,
			"--sa-danger-bg": c.dangerBg,
			"--sa-danger-text": c.dangerText,
			"--sa-text": customText || c.textPrimary,
			"--sa-text-muted": c.textMuted,
		};
	}

	return {
		...baseScaleVars,
		"--sa-bg": isDarkTheme ? "var(--background-secondary, #23262d)" : "var(--background-primary, #ffffff)",
		"--sa-bg-bottom": isDarkTheme ? "var(--background-primary, #1b1e24)" : "var(--background-secondary, #f4f6f8)",
		"--sa-surface": "var(--background-primary)",
		"--sa-surface-alt": "var(--background-secondary)",
		"--sa-border": "var(--background-modifier-border)",
		"--sa-divider": "var(--background-modifier-border)",
		"--sa-highlight-top": isDarkTheme ? "rgba(255, 255, 255, 0.08)" : "rgba(255, 255, 255, 0.85)",
		"--sa-hover-bg": "var(--background-modifier-hover)",
		"--sa-accent": "var(--interactive-accent)",
		"--sa-accent-hover": "var(--interactive-accent-hover, var(--interactive-accent))",
		"--sa-accent-text": "var(--text-on-accent)",
		"--sa-danger-bg": "var(--text-error, #dc2626)",
		"--sa-danger-text": "#ffffff",
		"--sa-text": customText || "var(--text-normal)",
		"--sa-text-muted": "var(--text-muted)",
	};
}
