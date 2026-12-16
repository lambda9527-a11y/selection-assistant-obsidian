import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	BUILTIN_TOOLBAR_META,
	clampDraggedPosition,
	clampHoverPillPosition,
	clampOverlayPosition,
	getBuiltInToolbarButtons,
	getCardModeTitle,
	getCardResultNoun,
	mapTtsRateToSpeechRate,
	mapTtsVolumeToSpeechVolume,
	parseInlineMarkdown,
	parseMarkdownCardBlocks,
	pickWebSpeechLang,
	resolveBuiltInHoverSubAction,
	resolveInAppSkinCssVars,
	splitCollapsibleButtons,
	stripMarkdownForSpeech,
	type BuiltInToolbarButtonId,
} from "../src/in-app-overlay-utils.ts";
import { DEFAULT_SETTINGS } from "../src/policy.ts";
import { EAST_SOLAR_TERM_SKINS, WEST_HOLIDAY_SKINS } from "../src/skins.ts";
import type { ToolbarButtonId } from "../src/types.ts";

describe("in-app overlay toolbar button normalization and collapsing", () => {
	it("filters out screenshot while preserving normalized order and deduplicating", () => {
		const order: ToolbarButtonId[] = ["copy", "screenshot", "translate", "copy", "speak"];
		const result = getBuiltInToolbarButtons(order);

		assert.deepEqual(result, ["copy", "translate", "speak", "explain", "summary", "optimize_prompt"]);
		assert.equal(result.includes("screenshot"), false);
		assert.equal(new Set(result).size, result.length);
	});

	it("backfills all 6 built-in buttons and provides metadata for each", () => {
		const buttons = getBuiltInToolbarButtons([]);
		assert.deepEqual(buttons, ["translate", "copy", "explain", "speak", "summary", "optimize_prompt"]);
		assert.equal(buttons.length, 6);
		assert.deepEqual(BUILTIN_TOOLBAR_META.explain, {
			icon: "？",
			label: "解释",
			ariaLabel: "解释选中文本",
		});

		for (const id of buttons) {
			const meta = BUILTIN_TOOLBAR_META[id as BuiltInToolbarButtonId];
			assert.ok(meta, `missing toolbar metadata for ${id}`);
			assert.ok(meta.icon.length > 0);
			assert.ok(meta.label.length > 0);
			assert.ok(meta.ariaLabel.length > 0);
		}
	});

	it("splits 6 built-in buttons into primary (default max 4) and overflow", () => {
		const buttons = getBuiltInToolbarButtons(DEFAULT_SETTINGS.toolbarOrder);
		const split = splitCollapsibleButtons(buttons);
		assert.deepEqual(split.primary, ["translate", "copy", "explain", "speak"]);
		assert.deepEqual(split.overflow, ["summary", "optimize_prompt"]);

		const noOverflow = splitCollapsibleButtons(["translate", "copy"], 4);
		assert.deepEqual(noOverflow.primary, ["translate", "copy"]);
		assert.deepEqual(noOverflow.overflow, []);

		const customLimit = splitCollapsibleButtons(buttons, 2);
		assert.deepEqual(customLimit.primary, ["translate", "copy"]);
		assert.deepEqual(customLimit.overflow, ["explain", "speak", "summary", "optimize_prompt"]);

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
	it("returns localized titles and result nouns for all card action modes", () => {
		assert.equal(getCardModeTitle("translate"), "划词翻译");
		assert.equal(getCardModeTitle("explain"), "划词解释");
		assert.equal(getCardModeTitle("summary"), "划词总结");
		assert.equal(getCardModeTitle("optimize_prompt"), "提示词优化");

		assert.equal(getCardResultNoun("translate"), "译文");
		assert.equal(getCardResultNoun("explain"), "解释");
		assert.equal(getCardResultNoun("summary"), "总结");
		assert.equal(getCardResultNoun("optimize_prompt"), "结果");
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

describe("built-in hover sub-action resolution and positioning", () => {
	it("resolves default hover pairings and respects toolbarHoverEnabled", () => {
		assert.equal(resolveBuiltInHoverSubAction("translate", DEFAULT_SETTINGS), "speak");
		assert.equal(resolveBuiltInHoverSubAction("explain", DEFAULT_SETTINGS), "summary");
		assert.equal(resolveBuiltInHoverSubAction("copy", DEFAULT_SETTINGS), "optimize_prompt");
		assert.equal(resolveBuiltInHoverSubAction("speak", DEFAULT_SETTINGS), null);

		const disabled = { ...DEFAULT_SETTINGS, toolbarHoverEnabled: false };
		assert.equal(resolveBuiltInHoverSubAction("translate", disabled), null);
		assert.equal(resolveBuiltInHoverSubAction("explain", disabled), null);
	});

	it("filters out screenshot, self-pairings, and invalid entries cleanly", () => {
		const settings = {
			toolbarHoverEnabled: true,
			toolbarHoverMap: {
				translate: "screenshot" as ToolbarButtonId,
				copy: "copy" as ToolbarButtonId,
				explain: "summary" as ToolbarButtonId,
			},
		};
		assert.equal(resolveBuiltInHoverSubAction("translate", settings), null);
		assert.equal(resolveBuiltInHoverSubAction("copy", settings), null);
		assert.equal(resolveBuiltInHoverSubAction("explain", settings), "summary");
		assert.equal(resolveBuiltInHoverSubAction("summary", settings), null);
	});

	it("positions hover pill centered 4px above host and flips 4px below near top edge", () => {
		const viewport = { width: 1200, height: 800 };

		const above = clampHoverPillPosition(
			{ left: 400, top: 100, right: 480, bottom: 130 },
			{ width: 64, height: 28 },
			viewport,
		);
		assert.deepEqual(above, { x: 408, y: 68 });

		const flippedBelow = clampHoverPillPosition(
			{ left: 400, top: 24, right: 480, bottom: 54 },
			{ width: 64, height: 28 },
			viewport,
		);
		assert.deepEqual(flippedBelow, { x: 408, y: 58 });
	});

	it("clamps hover pill coordinates within 6px viewport margins on all edges", () => {
		const viewport = { width: 1000, height: 600 };

		const leftClamped = clampHoverPillPosition(
			{ left: 0, top: 100, right: 20, bottom: 130 },
			{ width: 80, height: 28 },
			viewport,
		);
		assert.deepEqual(leftClamped, { x: 6, y: 68 });

		const rightClamped = clampHoverPillPosition(
			{ left: 970, top: 100, right: 998, bottom: 130 },
			{ width: 80, height: 28 },
			viewport,
		);
		assert.deepEqual(rightClamped, { x: 914, y: 68 });

		const bottomClamped = clampHoverPillPosition(
			{ left: 400, top: 12, right: 460, bottom: 590 },
			{ width: 70, height: 30 },
			viewport,
		);
		assert.deepEqual(bottomClamped, { x: 395, y: 564 });

		const oversized = clampHoverPillPosition(
			{ left: 50, top: 50, right: 100, bottom: 80 },
			{ width: 500, height: 400 },
			{ width: 200, height: 150 },
		);
		assert.deepEqual(oversized, { x: 6, y: 6 });
	});
});

describe("Markdown card block parser and speech stripper", () => {
	it("parses bold and inline code segments while preserving unmatched markers literally", () => {
		assert.deepEqual(parseInlineMarkdown(""), []);
		assert.deepEqual(parseInlineMarkdown("plain text"), [{ kind: "text", text: "plain text" }]);
		assert.deepEqual(parseInlineMarkdown("**词性**：`n.` / `v.`"), [
			{ kind: "bold", text: "词性" },
			{ kind: "text", text: "：" },
			{ kind: "code", text: "n." },
			{ kind: "text", text: " / " },
			{ kind: "code", text: "v." },
		]);
		assert.deepEqual(parseInlineMarkdown("unmatched **bold and `code"), [
			{ kind: "text", text: "unmatched **bold and `code" },
		]);
		assert.deepEqual(parseInlineMarkdown("`**literal**` and **bold `code`**"), [
			{ kind: "code", text: "**literal**" },
			{ kind: "text", text: " and " },
			{ kind: "bold", text: "bold " },
			{ kind: "code", text: "code" },
		]);
	});

	it("parses headings, top-level bullets, nested sub-bullets, blank lines, and paragraphs", () => {
		assert.deepEqual(parseMarkdownCardBlocks(""), []);

		const sample = [
			"## 核心概念",
			"“debounce”最常见的意思是**防抖**，常用于高频事件节流。",
			"- **词性**：动词 (v.) / 名词 (n.)",
			" * **常见搭配**：",
			"    - `debounce(fn, 300)`（延迟 300ms 触发）",
			"\t- input **debouncing**（输入防抖）",
			"",
			"总结完毕。",
		].join("\r\n");

		const blocks = parseMarkdownCardBlocks(sample);
		assert.deepEqual(blocks, [
			{ kind: "heading", segments: [{ kind: "text", text: "核心概念" }] },
			{
				kind: "paragraph",
				segments: [
					{ kind: "text", text: "“debounce”最常见的意思是" },
					{ kind: "bold", text: "防抖" },
					{ kind: "text", text: "，常用于高频事件节流。" },
				],
			},
			{
				kind: "bullet",
				segments: [
					{ kind: "bold", text: "词性" },
					{ kind: "text", text: "：动词 (v.) / 名词 (n.)" },
				],
			},
			{
				kind: "bullet",
				segments: [
					{ kind: "bold", text: "常见搭配" },
					{ kind: "text", text: "：" },
				],
			},
			{
				kind: "sub-bullet",
				segments: [
					{ kind: "code", text: "debounce(fn, 300)" },
					{ kind: "text", text: "（延迟 300ms 触发）" },
				],
			},
			{
				kind: "sub-bullet",
				segments: [
					{ kind: "text", text: "input " },
					{ kind: "bold", text: "debouncing" },
					{ kind: "text", text: "（输入防抖）" },
				],
			},
			{ kind: "blank", segments: [] },
			{ kind: "paragraph", segments: [{ kind: "text", text: "总结完毕。" }] },
		]);
	});

	it("strips Markdown markers and collapses excessive blank lines for clean TTS playback", () => {
		assert.equal(stripMarkdownForSpeech(""), "");

		const raw = [
			"",
			"### 术语解释",
			"",
			"",
			"- **定义**：`Promise` 表示异步操作的最终结果。",
			"    - *常见用法*：配合 `async` / `await` 使用",
			"  * **注意**：避免未捕获的 rejection",
			"",
			"",
			"",
			"结束说明。",
			"",
		].join("\r\n");

		assert.equal(
			stripMarkdownForSpeech(raw),
			[
				"术语解释",
				"",
				"定义：Promise 表示异步操作的最终结果。",
				"*常见用法*：配合 async / await 使用",
				"注意：避免未捕获的 rejection",
				"",
				"结束说明。",
			].join("\n"),
		);
	});
});
