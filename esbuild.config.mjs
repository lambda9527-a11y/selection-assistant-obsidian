import esbuild from "esbuild";
import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";

const outdir = process.env.OUT_DIR || ".";
if (outdir !== ".") {
	await mkdir(outdir, { recursive: true });
}

await esbuild.build({
	entryPoints: ["src/main.ts"],
	bundle: true,
	format: "cjs",
	platform: "node",
	target: "es2022",
	external: ["obsidian", "electron", "@codemirror/*", "@lezer/*"],
	outfile: path.join(outdir, "main.js"),
	minify: true,
	logLevel: "info",
});

if (outdir !== ".") {
	await copyFile("manifest.json", path.join(outdir, "manifest.json"));
	await copyFile("styles.css", path.join(outdir, "styles.css"));
	await copyFile("floating-preload.cjs", path.join(outdir, "floating-preload.cjs"));
}
