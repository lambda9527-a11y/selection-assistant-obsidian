import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import {
	getCatalogModelById,
	getCatalogModelInstallDir,
	getRuntimeAssetForPlatform,
	getRuntimeInstallDir,
	inspectLocalTtsModelDir,
	inspectSherpaRuntimeDir,
	listCatalogModelStatuses,
	mapTtsRateToSherpaSpeed,
	OFFLINE_TTS_CATALOG,
	resolveActiveSherpaPayload,
	resolveDefaultSherpaThreads,
	resolveDefaultTtsStorageDir,
	resolveEffectiveTtsStorageDir,
	SHERPA_RUNTIME_VERSION,
} from "../src/offline-tts.ts";
import {
	DEFAULT_SETTINGS,
	normalizeCustomTtsModels,
	normalizeSherpaSpeakerId,
	normalizeSherpaThreads,
	normalizeTtsEngine,
} from "../src/policy.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "osa-tts-"): string {
	const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function writeDummyFile(filePath: string, content = "x"): void {
	mkdirSync(path.dirname(filePath), { recursive: true });
	writeFileSync(filePath, content, "utf8");
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		rmSync(dir, { recursive: true, force: true });
	}
});

describe("OFFLINE_TTS_CATALOG & runtime metadata", () => {
	it("contains valid unique catalog entries with HTTPS URLs and curated speakers", () => {
		assert.ok(OFFLINE_TTS_CATALOG.length >= 5);
		const ids = new Set<string>();
		for (const m of OFFLINE_TTS_CATALOG) {
			assert.ok(m.id.length > 0 && !ids.has(m.id));
			ids.add(m.id);
			assert.ok(m.url.startsWith("https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/"));
			assert.ok(m.sizeMb > 0);
			assert.ok(m.numSpeakers >= 1);
			assert.ok(m.speakerPresets.length >= 1);
			assert.equal(getCatalogModelById(m.id)?.id, m.id);
		}
		const winRt = getRuntimeAssetForPlatform("win32");
		assert.ok(winRt);
		assert.match(winRt.url, new RegExp(SHERPA_RUNTIME_VERSION));
		assert.match(winRt.sha256, /^[0-9a-f]{64}$/);
		assert.ok(winRt.requiredFiles.includes("sherpa-onnx-c-api.dll"));
	});

	it("DEFAULT_SETTINGS initializes offline TTS defaults safely", () => {
		assert.equal(DEFAULT_SETTINGS.ttsEngine, "system");
		assert.equal(DEFAULT_SETTINGS.ttsSherpaModelId, "");
		assert.equal(DEFAULT_SETTINGS.ttsSherpaSpeakerId, -1);
		assert.equal(DEFAULT_SETTINGS.ttsSherpaThreads, 0);
		assert.equal(DEFAULT_SETTINGS.ttsModelStorageDir, "");
		assert.deepEqual(DEFAULT_SETTINGS.customTtsModels, []);
	});
});

describe("storage path and normalizers", () => {
	it("resolves OS-native local cache dirs outside the vault", () => {
		const winDir = resolveDefaultTtsStorageDir({
			platform: "win32",
			env: { LOCALAPPDATA: "C:\\Users\\demo\\AppData\\Local" },
			homeDir: "C:\\Users\\demo",
		});
		assert.match(winDir, /obsidian-selection-assistant[\\/]tts$/);

		const macDir = resolveDefaultTtsStorageDir({
			platform: "darwin",
			env: {},
			homeDir: "/Users/demo",
		});
		assert.equal(macDir, path.join("/Users/demo", "Library", "Caches", "obsidian-selection-assistant", "tts"));

		const linuxXdg = resolveDefaultTtsStorageDir({
			platform: "linux",
			env: { XDG_DATA_HOME: "/home/demo/.xdg-data" },
			homeDir: "/home/demo",
		});
		assert.equal(linuxXdg, path.join("/home/demo/.xdg-data", "obsidian-selection-assistant", "tts"));

		const tildeExpanded = resolveEffectiveTtsStorageDir("~/my-tts", { platform: "linux", homeDir: "/home/demo" });
		assert.equal(tildeExpanded, path.join("/home/demo", "my-tts"));
	});

	it("normalizes TTS policy settings and speed/thread helpers", () => {
		assert.equal(normalizeTtsEngine("sherpa"), "sherpa");
		assert.equal(normalizeTtsEngine("other"), "system");
		assert.equal(normalizeSherpaSpeakerId(-5), -1);
		assert.equal(normalizeSherpaSpeakerId(12.9), 12);
		assert.equal(normalizeSherpaThreads(-1), 0);
		assert.equal(normalizeSherpaThreads(32), 16);
		assert.equal(mapTtsRateToSherpaSpeed(-5), 0.5);
		assert.equal(mapTtsRateToSherpaSpeed(0), 1.0);
		assert.equal(mapTtsRateToSherpaSpeed(5), 1.5);
		assert.equal(resolveDefaultSherpaThreads(0, 16), 4);
		assert.equal(resolveDefaultSherpaThreads(0, 4), 2);
		assert.equal(resolveDefaultSherpaThreads(6, 16), 6);

		const custom = normalizeCustomTtsModels([
			null,
			{ id: "", name: "Bad", dirPath: "/tmp/a" },
			{ id: "c1", name: "My Kokoro", dirPath: "/tmp/kokoro", language: "zh-en" },
			{ id: "c1", name: "Dup", dirPath: "/tmp/dup", language: "en" },
		]);
		assert.equal(custom.length, 1);
		assert.deepEqual(custom[0], { id: "c1", name: "My Kokoro", dirPath: "/tmp/kokoro", language: "zh-en" });
	});
});

describe("inspectSherpaRuntimeDir & inspectLocalTtsModelDir", () => {
	it("detects runtime libraries in nested lib/ directory and reports missing files", () => {
		const root = makeTempDir();
		const nested = path.join(root, "sherpa-onnx-v1.13.8-win-x64", "lib");
		writeDummyFile(path.join(nested, "sherpa-onnx-c-api.dll"));
		writeDummyFile(path.join(nested, "onnxruntime.dll"));

		const ok = inspectSherpaRuntimeDir(root, "win32");
		assert.equal(ok.installed, true);
		assert.equal(ok.runtimeDir, path.normalize(nested));
		assert.deepEqual(ok.missingFiles, []);

		const emptyDir = makeTempDir();
		const missing = inspectSherpaRuntimeDir(emptyDir, "win32");
		assert.equal(missing.installed, false);
		assert.deepEqual(missing.missingFiles, ["sherpa-onnx-c-api.dll", "onnxruntime.dll"]);
	});

	it("auto-detects Kokoro (nested wrapper), Matcha, Kitten, and VITS/Piper/MeloTTS layouts", () => {
		const root = makeTempDir();

		// 1. Nested Kokoro multi-lang
		const kokoroOuter = path.join(root, "kokoro-install");
		const kokoroInner = path.join(kokoroOuter, "kokoro-int8-multi-lang-v1_1");
		writeDummyFile(path.join(kokoroInner, "model.int8.onnx"));
		writeDummyFile(path.join(kokoroInner, "voices.bin"));
		writeDummyFile(path.join(kokoroInner, "tokens.txt"));
		writeDummyFile(path.join(kokoroInner, "lexicon-us-en.txt"));
		writeDummyFile(path.join(kokoroInner, "lexicon-zh.txt"));
		writeDummyFile(path.join(kokoroInner, "number-zh.fst"));
		writeDummyFile(path.join(kokoroInner, "phone-zh.fst"));
		writeDummyFile(path.join(kokoroInner, "date-zh.fst"));
		mkdirSync(path.join(kokoroInner, "espeak-ng-data"), { recursive: true });

		const kRes = inspectLocalTtsModelDir(kokoroOuter);
		assert.equal(kRes.ok, true);
		if (kRes.ok) {
			assert.equal(kRes.family, "kokoro");
			assert.equal(kRes.modelPath, path.join(kokoroInner, "model.int8.onnx"));
			assert.equal(kRes.voicesPath, path.join(kokoroInner, "voices.bin"));
			assert.equal(kRes.dataDir, path.join(kokoroInner, "espeak-ng-data"));
			assert.equal(
				kRes.lexiconPath,
				`${path.join(kokoroInner, "lexicon-us-en.txt")},${path.join(kokoroInner, "lexicon-zh.txt")}`,
			);
			assert.equal(
				kRes.ruleFsts,
				`${path.join(kokoroInner, "phone-zh.fst")},${path.join(kokoroInner, "date-zh.fst")},${path.join(kokoroInner, "number-zh.fst")}`,
			);
		}

		// 2. Matcha
		const matchaDir = path.join(root, "matcha-zh");
		writeDummyFile(path.join(matchaDir, "model-steps-3.onnx"));
		writeDummyFile(path.join(matchaDir, "vocos-22khz-univ.onnx"));
		writeDummyFile(path.join(matchaDir, "tokens.txt"));
		writeDummyFile(path.join(matchaDir, "lexicon.txt"));
		const mRes = inspectLocalTtsModelDir(matchaDir);
		assert.equal(mRes.ok, true);
		if (mRes.ok) {
			assert.equal(mRes.family, "matcha");
			assert.equal(mRes.modelPath, path.join(matchaDir, "model-steps-3.onnx"));
			assert.equal(mRes.vocoderPath, path.join(matchaDir, "vocos-22khz-univ.onnx"));
		}

		// 3. Piper VITS
		const piperDir = path.join(root, "piper-en");
		writeDummyFile(path.join(piperDir, "en_US-lessac-medium.int8.onnx"));
		writeDummyFile(path.join(piperDir, "tokens.txt"));
		mkdirSync(path.join(piperDir, "espeak-ng-data"), { recursive: true });
		const pRes = inspectLocalTtsModelDir(piperDir);
		assert.equal(pRes.ok, true);
		if (pRes.ok) {
			assert.equal(pRes.family, "vits");
			assert.equal(pRes.modelPath, path.join(piperDir, "en_US-lessac-medium.int8.onnx"));
			assert.equal(pRes.dataDir, path.join(piperDir, "espeak-ng-data"));
		}

		// 4. Invalid dir missing tokens.txt
		const badDir = path.join(root, "bad-dir");
		writeDummyFile(path.join(badDir, "model.onnx"));
		const badRes = inspectLocalTtsModelDir(badDir);
		assert.equal(badRes.ok, false);
	});

	it("resolves active Sherpa payload for both catalog and custom imported models", () => {
		const storage = makeTempDir();
		const rtDir = path.join(getRuntimeInstallDir(storage), "lib");
		writeDummyFile(path.join(rtDir, "sherpa-onnx-c-api.dll"));
		writeDummyFile(path.join(rtDir, "onnxruntime.dll"));

		const catId = "vits-piper-en_US-lessac-medium-int8";
		const catDir = getCatalogModelInstallDir(storage, catId);
		writeDummyFile(path.join(catDir, "en_US-lessac-medium.int8.onnx"));
		writeDummyFile(path.join(catDir, "tokens.txt"));

		const resolved = resolveActiveSherpaPayload(
			{
				ttsEngine: "sherpa",
				ttsSherpaModelId: catId,
				ttsSherpaSpeakerId: 0,
				ttsSherpaThreads: 2,
				ttsModelStorageDir: storage,
				customTtsModels: [],
			},
			{ platform: "win32" },
		);
		assert.equal(resolved.reason, "ok");
		assert.ok(resolved.payload);
		assert.equal(resolved.payload.family, "vits");
		assert.equal(resolved.payload.runtimeDir, path.normalize(rtDir));
		assert.equal(resolved.payload.threads, 2);

		const statuses = listCatalogModelStatuses({
			ttsEngine: "sherpa",
			ttsSherpaModelId: catId,
			ttsModelStorageDir: storage,
		});
		const activeItem = statuses.find((s) => s.model.id === catId);
		assert.equal(activeItem?.installed, true);
		assert.equal(activeItem?.isActive, true);
	});
});
