#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	copyFileSync,
	createReadStream,
	linkSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
} from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { sampleRate } from "../speech.ts";
import { transcribeWithWhisper, whisperPaths } from "../whisper.ts";

// Pin both downloads; fail closed if either one changes.
const source = {
	url: "https://codeload.github.com/ggml-org/whisper.cpp/tar.gz/96ec4d9823e9d0211944172da35f9f29134af990",
	sha256: "4d46e659151f31535b3947e322a58b0c604d3cbe93dfb284294e989a19d25ad7",
};
const base = {
	url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base.bin",
	sha256: "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe",
};

function run(file, args) {
	execFileSync(file, args, { stdio: ["ignore", "inherit", "inherit"] });
}

async function download({ url, sha256 }, path) {
	run("curl", [
		"--fail",
		"--location",
		"--proto",
		"=https",
		"--proto-redir",
		"=https",
		"--retry",
		"2",
		"--connect-timeout",
		"15",
		"--output",
		path,
		url,
	]);
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(path)) hash.update(chunk);
	if (hash.digest("hex") !== sha256) throw new Error("Download checksum did not match; nothing from it was installed");
}

// Stage on the destination filesystem. A hard link publishes the complete file
// without replacing anything another process might have installed in the meantime.
function install(sourcePath, dest, mode) {
	mkdirSync(dirname(dest), { recursive: true });
	const stage = mkdtempSync(join(dirname(dest), ".pi-voice-setup-"));
	try {
		const file = join(stage, "ready");
		copyFileSync(sourcePath, file);
		chmodSync(file, mode);
		linkSync(file, dest);
	} finally {
		rmSync(stage, { recursive: true, force: true });
	}
}

async function check(paths) {
	// Use the same WAV pipe, model and decoding flags as a real message. No mic recording is needed.
	try {
		await transcribeWithWhisper(new Uint8Array(2 * sampleRate * 2), paths);
	} catch {
		throw new Error(
			`Whisper could not decode a test WAV. Check that ${paths.cli} runs and can load ${paths.model}. Existing files were not replaced.`,
		);
	}
}

async function main(args) {
	if (args.length === 1 && ["-h", "--help"].includes(args[0])) {
		console.log(
			"Usage: node scripts/setup-whisper.mjs [--check]\nNo arguments: install missing Linux Whisper files and verify them. --check: verify only; no downloads.",
		);
		return;
	}
	const checkOnly = args.length === 1 && args[0] === "--check";
	if (args.length && !checkOnly) throw new Error("Expected --check or no arguments");
	if (process.platform !== "linux") throw new Error("This setup command is for Linux Pi Roam hosts only");
	const paths = whisperPaths();
	const cliMissing = !lstatSync(paths.cli, { throwIfNoEntry: false });
	const modelMissing = !lstatSync(paths.model, { throwIfNoEntry: false });
	if (modelMissing && process.env.PI_VOICE_WHISPER_MODEL) {
		throw new Error(
			`PI_VOICE_WHISPER_MODEL points to a missing file: ${paths.model}. Provide it or unset the override to use the default model.`,
		);
	}
	if (checkOnly || (!cliMissing && !modelMissing)) {
		if (cliMissing || modelMissing)
			throw new Error(`Whisper is not installed at ${paths.cli} and ${paths.model}. Run setup without --check.`);
		await check(paths);
		console.log("Local Whisper check passed.");
		return;
	}

	const work = mkdtempSync(join(tmpdir(), "pi-voice-setup-"));
	try {
		const files = { ...paths };
		if (cliMissing) {
			console.log("Building whisper.cpp v1.9.6 for this machine (CPU only)…");
			const archive = join(work, "whisper.tar.gz");
			const tree = join(work, "source");
			const build = join(work, "build");
			await download(source, archive);
			mkdirSync(tree);
			run("tar", ["-xzf", archive, "--strip-components=1", "-C", tree]);
			run("cmake", [
				"-S",
				tree,
				"-B",
				build,
				"-DCMAKE_BUILD_TYPE=Release",
				"-DBUILD_SHARED_LIBS=OFF",
				"-DWHISPER_BUILD_TESTS=OFF",
				"-DWHISPER_BUILD_EXAMPLES=ON",
				"-DWHISPER_BUILD_SERVER=OFF",
				"-DWHISPER_CURL=OFF",
			]);
			run("cmake", [
				"--build",
				build,
				"--target",
				"whisper-cli",
				"--parallel",
				String(Math.min(availableParallelism(), 4)),
			]);
			files.cli = join(build, "bin", "whisper-cli");
		}
		if (modelMissing) {
			console.log("Downloading the local Whisper base model (148 MB)…");
			files.model = join(work, "ggml-base.bin");
			await download(base, files.model);
		}
		console.log("Checking local transcription before installing…");
		await check(files);
		if (modelMissing) install(files.model, paths.model, 0o644);
		if (cliMissing) install(files.cli, paths.cli, 0o755);
		console.log(`Local Whisper is ready.\nExecutable: ${paths.cli}\nModel: ${paths.model}`);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}

try {
	await main(process.argv.slice(2));
} catch (error) {
	console.error(`Voice setup: ${error.message}`);
	process.exitCode = 1;
}
