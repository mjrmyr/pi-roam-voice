#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { platformPackage, recognizerEnv, runtimeReady, runtimeSupported } from "../runtime-paths.ts";
import { checkFailure } from "../setup-diagnostics.ts";
import { download, run } from "./download.mjs";

const parakeet = {
	url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2",
	sha256: "45894326b0394a80b928be7f80dad937e94275acd0ebbd8de356c95f4d539f9d",
};
const silero = {
	url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx",
	sha256: "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6",
};
// Pinned integrity for the corresponding npm release tarballs. No package install scripts are run.
const hashes = {
	"sherpa-onnx-node": "VAwp1vsgjFH7k9OyLiAldKujzEGW7fUqXxBLgYfxIA4nQoJL5sHbpuMA+xfT0bo6XIIlOMPQUMTHaVR96++BhA==",
	"sherpa-onnx-linux-x64": "jN2ZD8zg7WNLJtE9+qBytyQ6okyppEEfnjOZYE2dRQL1fLlfCwpA94y2W1RoF99dI6KxYHanvWILIqs0jsRSBQ==",
	"sherpa-onnx-linux-arm64":
		"iou2bxfwlEhQ+mx5D44dBL3RtpkZGdPmpFUrNEy2wORZRVJHZKSI4o+GyafWw/IkCpRF9eCGGZtFM0K1Nx6eMA==",
	"sherpa-onnx-darwin-x64": "5xy7EAeHETMxumpvH9XVNCu6ObK9SuSdqgYUoU73Ov3POAh7VM0axUGjPrfenRrdfkoomcs2jaTg48NvHama1Q==",
	"sherpa-onnx-darwin-arm64":
		"s4NckU2HXB+cdWVELMnSGcTEzPUXB4lHGipESIuCWnUdsLWE68YmGuxczykgaWqci5uHFp2Szd19YRcjsSAv4Q==",
};

function check(root, nativeOnly = false) {
	const result = spawnSync(
		process.execPath,
		[
			fileURLToPath(new URL("./silero-parakeet.mjs", import.meta.url)),
			root,
			nativeOnly ? "--check-native" : "--check",
		],
		{ encoding: "utf8", env: recognizerEnv(root), timeout: 45000 },
	);
	if (result.status !== 0 || result.error) {
		const phase = nativeOnly ? "Loading the local speech engine" : "Checking Silero and Parakeet";
		const detail = [result.error?.message, result.stderr?.trim()].filter(Boolean).join("\n");
		if (detail) console.error(`Voice setup details (${process.platform}/${process.arch}):\n${detail}`);
		throw new Error(`${phase}: ${checkFailure(result)}`);
	}
}

async function setup(root) {
	if (runtimeReady(root)) return check(root);
	if (existsSync(root)) throw new Error(`Move the incomplete voice cache at ${root} and retry`);
	mkdirSync(dirname(root), { recursive: true, mode: 0o700 });
	const stage = mkdtempSync(join(dirname(root), ".voice-setup-"));
	try {
		const unpacked = join(stage, "runtime");
		const models = join(unpacked, "models");
		mkdirSync(models, { recursive: true });
		for (const name of ["sherpa-onnx-node", platformPackage]) {
			const archive = join(stage, `${name}.tgz`);
			await download(
				{ url: `https://registry.npmjs.org/${name}/-/${name}-2.0.4.tgz`, sha512: hashes[name] },
				archive,
			);
			const dir = join(unpacked, "node_modules", name);
			mkdirSync(dir, { recursive: true });
			run("tar", ["-xzf", archive, "--strip-components=1", "-C", dir]);
		}
		check(unpacked, true);
		const archive = join(stage, "parakeet.tar.bz2");
		await download(parakeet, archive);
		await download(silero, join(models, "silero_vad.onnx"));
		run("tar", ["-xjf", archive, "--strip-components=1", "-C", models]);
		check(unpacked);
		writeFileSync(join(unpacked, ".verified"), "Silero and Parakeet checked locally\n");
		if (runtimeReady(root)) return;
		renameSync(unpacked, root);
	} finally {
		rmSync(stage, { recursive: true, force: true });
	}
}

try {
	if (!runtimeSupported()) throw new Error("Setup needs an x64 or arm64 Linux or macOS host");
	const [flag, path] = process.argv.slice(2);
	const usage = "Usage: node scripts/setup-voice.mjs --check <runtime-directory>";
	if (flag === "--help") console.log(usage);
	else if (path && (flag === "--check" || flag === "--install")) {
		const root = resolve(path);
		if (flag === "--check") check(root);
		else await setup(root);
		console.log("Local voice is ready.");
	} else throw new Error(usage);
} catch (error) {
	console.error(`Voice setup: ${error.message}`);
	process.exitCode = 1;
}
