import assert from "node:assert/strict";
import { describe, it } from "node:test";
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
	type BuiltInToolbarButtonId,
} from "../src/in-app-overlay-utils.ts";
import { DEFAULT_SETTINGS } from "../src/policy.ts";
import { EAST_SOLAR_TERM_SKINS, WEST_HOLIDAY_SKINS } from "../src/skins.ts";
import type { ToolbarButtonId } from "../src/types.ts";

describe("in-app overlay toolbar button normalization and collapsing", () => {
	it("filters out screenshot while preserving normalized order and deduplicating", () => {
		const order: ToolbarButtonId[] = ["copy", "screenshot", "translate", "copy", "speak"];
		const result = getBuiltInToolbarButtons(order);

		assert.deepEqual(result, ["copy", "translate", "speak", "summary", "optimize_prompt"]);
		assert.equal(result.includes("screenshot"), false);
		assert.equal(new Set(result).size, result.length);
	});

	it("backfills all built-in buttons and provides metadata for each", () => {
		const buttons = getBuiltInToolbarButtons([]);
		assert.deepEqual(buttons, ["translate", "summary", "optimize_prompt", "speak", "copy"]);

		for (const id of buttons) {
			const meta = BUILTIN_TOOLBAR_META[id as BuiltInToolbarButtonId];
			assert.ok(meta, `missing toolbar metadata for ${id}`);
			assert.ok(meta.icon.length > 0);
			assert.ok(meta.label.length > 0);
			assert.ok(meta.ariaLabel.length > 0);
		}
	});

	it("splits buttons into primary (default max 4) and overflow", () => {
		const buttons = getBuiltInToolbarButtons(DEFAULT_SETTINGS.toolbarOrder);
		const split = splitCollapsibleButtons(buttons);
		assert.deepEqual(split.primary, ["translate", "summary", "optimize_prompt", "speak"]);
		assert.deepEqual(split.overflow, ["copy"]);

		const noOverflow = splitCollapsibleButtons(["translate", "copy"], 4);
		assert.deepEqual(noOverflow.primary, ["translate", "copy"]);
		assert.deepEqual(noOverflow.overflow, []);

		const customLimit = splitCollapsibleButtons(buttons, 2);
		assert.deepEqual(customLimit.primary, ["translate", "summary"]);
		assert.deepEqual(customLimit.overflow, ["optimize_prompt", "speak", "copy"]);

		const zeroLimit = splitCollapsibleButtons(buttons, 0);
		assert.deepEqual(zeroLimit.primary, []);
		assert.deepEqual(zeroLimit.overflow, buttons);
	});
});

describe("in-app overlay viewport positioning and clamping", () => {
	const viewport = { width: 1200, height: 800 };

	it("places overlay centered above anchor when preferAbove is true and space allows", () => {
		const pos = clampOverlayPosition(
			{ left: 500, top: 300, right: 600, bottom: 324 },
			{ width: 240, height: 36 },
			viewport,
			true,
		);
		assert.equal(pos.x, 430);
		assert.equal(pos.y, 254);
	});

	it("flips below anchor when preferAbove is true but top edge lacks space", () => {
		const pos = clampOverlayPosition(
			{ left: 500, top: 18, right: 600, bottom: 38 },
			{ width: 240, height: 36 },
			viewport,
			true,
		);
		assert.equal(pos.x, 430);
		assert.equal(pos.y, 48);
	});

	it("places below anchor when preferAbove is false and flips above near bottom edge", () => {
		const below = clampOverlayPosition(
			{ left: 400, top: 200, right: 500, bottom: 224 },
			{ width: 380, height: 220 },
			viewport,
			false,
		);
		assert.equal(below.y, 234);

		const flippedAbove = clampOverlayPosition(
			{ left: 400, top: 680, right: 500, bottom: 704 },
			{ width: 380, height: 220 },
			viewport,
			false,
		);
		assert.equal(flippedAbove.y, 450);
	});

	it("clamps horizontally at left and right viewport edges and handles oversized overlays", () => {
		const nearLeft = clampOverlayPosition(
			{ left: 0, top: 200, right: 20, bottom: 220 },
			{ width: 300, height: 40 },
			viewport,
			true,
		);
		assert.equal(nearLeft.x, 10);

		const nearRight = clampOverlayPosition(
			{ left: 1160, top: 200, right: 1195, bottom: 220 },
			{ width: 300, height: 40 },
			viewport,
			true,
		);
		assert.equal(nearRight.x, 890);

		const oversized = clampOverlayPosition(
			{ left: 100, top: 100, right: 150, bottom: 120 },
			{ width: 600, height: 500 },
			{ width: 320, height: 240 },
			false,
		);
		assert.equal(oversized.x, 10);
		assert.equal(oversized.y, 10);
	});

	it("clamps dragged coordinates cleanly inside viewport margins", () => {
		assert.deepEqual(
			clampDraggedPosition(-80, -40, { width: 260, height: 36 }, viewport),
			{ x: 6, y: 6 },
		);
		assert.deepEqual(
			clampDraggedPosition(2000, 1200, { width: 260, height: 36 }, viewport),
			{ x: 934, y: 758 },
		);
	});
});

describe("Web Speech API parameter mapping helpers", () => {
	it("maps TTS rate (-5..+5) to speech rate (0.5..1.5) with clamping", () => {
		assert.equal(mapTtsRateToSpeechRate(-5), 0.5);
		assert.equal(mapTtsRateToSpeechRate(-2), 0.8);
		assert.equal(mapTtsRateToSpeechRate(0), 1);
		assert.equal(mapTtsRateToSpeechRate(3), 1.3);
		assert.equal(mapTtsRateToSpeechRate(5), 1.5);
		assert.equal(mapTtsRateToSpeechRate(-99), 0.5);
		assert.equal(mapTtsRateToSpeechRate(99), 1.5);
		assert.equal(mapTtsRateToSpeechRate(Number.NaN), 1);
	});

	it("maps TTS volume (0..100) to speech volume (0..1) with clamping", () => {
		assert.equal(mapTtsVolumeToSpeechVolume(0), 0);
		assert.equal(mapTtsVolumeToSpeechVolume(50), 0.5);
		assert.equal(mapTtsVolumeToSpeechVolume(100), 1);
		assert.equal(mapTtsVolumeToSpeechVolume(-15), 0);
		assert.equal(mapTtsVolumeToSpeechVolume(200), 1);
		assert.equal(mapTtsVolumeToSpeechVolume(Number.POSITIVE_INFINITY), 1);
	});

	it("maps internal language codes and BCP-47 hints to Web Speech tags", () => {
		assert.equal(pickWebSpeechLang("zh-Hans"), "zh-CN");
		assert.equal(pickWebSpeechLang("zh-Hant"), "zh-TW");
		assert.equal(pickWebSpeechLang("zh_hk"), "zh-HK");
		assert.equal(pickWebSpeechLang("ja"), "ja-JP");
		assert.equal(pickWebSpeechLang("ko"), "ko-KR");
		assert.equal(pickWebSpeechLang("en"), "en-US");
		assert.equal(pickWebSpeechLang("fr"), "fr-FR");
		assert.equal(pickWebSpeechLang("de"), "de-DE");
		assert.equal(pickWebSpeechLang("es"), "es-ES");
		assert.equal(pickWebSpeechLang("pt"), "pt-BR");
		assert.equal(pickWebSpeechLang("it"), "it-IT");
		assert.equal(pickWebSpeechLang("ru"), "ru-RU");
		assert.equal(pickWebSpeechLang("ar"), "ar-SA");
		assert.equal(pickWebSpeechLang("en_gb"), "en-GB");
		assert.equal(pickWebSpeechLang(null), "");
		assert.equal(pickWebSpeechLang("   "), "");
	});
});

describe("in-app overlay mode titles and skin CSS variable resolution", () => {
	it("returns localized titles for all card action modes", () => {
		assert.equal(getCardModeTitle("translate"), "划词翻译");
		assert.equal(getCardModeTitle("summary"), "划词总结");
		assert.equal(getCardModeTitle("optimize_prompt"), "提示词优化");
	});

	it("resolves Obsidian theme variables for default skin and respects scale/weight/color", () => {
		const vars = resolveInAppSkinCssVars(
			{
				...DEFAULT_SETTINGS,
				skinCategory: "default",
				toolbarScale: 120,
				translationFontScale: 135,
				toolbarFontBold: false,
				toolbarTextColor: "#336699",
			},
			true,
		);
		assert.equal(vars["--sa-pill-scale"], "1.20");
		assert.equal(vars["--sa-card-font-scale"], "1.35");
		assert.equal(vars["--sa-pill-font-weight"], "400");
		assert.equal(vars["--sa-text"], "#336699");
		assert.match(vars["--sa-border"], /^var\(--/);
		assert.match(vars["--sa-accent"], /^var\(--/);
	});

	it("resolves East Solar Term and West Holiday skin color tokens cleanly", () => {
		const eastPreset = EAST_SOLAR_TERM_SKINS.find((s) => s.id === "qingming");
		assert.ok(eastPreset);
		const eastVars = resolveInAppSkinCssVars(
			{
				...DEFAULT_SETTINGS,
				skinCategory: "east",
				eastSkinId: "qingming",
				toolbarTextColor: "",
			},
			false,
		);
		assert.equal(eastVars["--sa-bg"], eastPreset.colors.surfaceTop);
		assert.equal(eastVars["--sa-bg-bottom"], eastPreset.colors.surfaceBottom);
		assert.equal(eastVars["--sa-border"], eastPreset.colors.border);
		assert.equal(eastVars["--sa-accent"], eastPreset.colors.accentBg);
		assert.equal(eastVars["--sa-text"], eastPreset.colors.textPrimary);
		assert.equal(eastVars["--sa-text-muted"], eastPreset.colors.textMuted);

		const westPreset = WEST_HOLIDAY_SKINS.find((s) => s.id === "halloween");
		assert.ok(westPreset);
		const westVars = resolveInAppSkinCssVars(
			{
				...DEFAULT_SETTINGS,
				skinCategory: "west",
				westSkinId: "halloween",
				toolbarTextColor: "not-a-color",
			},
			true,
		);
		assert.equal(westVars["--sa-bg"], westPreset.colors.surfaceTop);
		assert.equal(westVars["--sa-accent"], westPreset.colors.accentBg);
		assert.equal(westVars["--sa-text"], westPreset.colors.textPrimary);
	});
});
