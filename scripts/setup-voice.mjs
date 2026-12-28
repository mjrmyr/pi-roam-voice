#!/usr/bin/env node
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { executableName, runtimeReady } from "../runtime-paths.ts";
import { downloadOf } from "../speech-executables.ts";

const run = promisify(execFile);
const stop = new AbortController();
process.once("SIGTERM", () => stop.abort());

try {
	const release = downloadOf(executableName);
	if (!release) throw new Error("Setup needs an x64 or arm64 Linux or macOS host");
	const [flag, path] = process.argv.slice(2);
	if (flag !== "--install" || !path)
		throw new Error("Usage: node scripts/setup-voice.mjs --install <runtime-directory>");
	const root = resolve(path);
	if (!runtimeReady(root)) {
		await mkdir(root, { recursive: true, mode: 0o700 });
		const executable = join(root, executableName);
		const temp = `${executable}.${process.pid}.part`;
		try {
			const response = await fetch(release.url, {
				signal: AbortSignal.any([stop.signal, AbortSignal.timeout(120000)]),
			});
			if (!response.ok || !response.body) throw new Error(`Speech helper download returned HTTP ${response.status}`);
			const bytes = Buffer.alloc(release.size);
			let length = 0;
			for await (const chunk of response.body) {
				if (length + chunk.length > bytes.length) throw new Error("Speech helper download was too large");
				bytes.set(chunk, length);
				length += chunk.length;
			}
			if (length !== release.size || createHash("sha256").update(bytes).digest("hex") !== release.sha256)
				throw new Error("Speech helper download did not match the pinned release");
			await writeFile(temp, bytes, { mode: 0o700, flag: "wx" });
			await chmod(temp, 0o700);
			await rename(temp, executable);
		} finally {
			await rm(temp, { force: true });
		}
		try {
			await run(executable, ["--version"], { timeout: 10000, signal: stop.signal });
			await run(executable, ["download", "--data", join(root, "models")], {
				timeout: 18 * 60 * 1000,
				signal: stop.signal,
			});
		} catch (error) {
			const detail = String(error.stderr ?? "").match(/^pi-speech: (.+)/m)?.[1];
			throw new Error(
				detail || `Speech helper failed (${error.code ?? error.signal ?? error.status ?? "unknown error"})`,
			);
		}
		stop.signal.throwIfAborted();
		await writeFile(join(root, ".verified"), "pi-speech and its models downloaded and verified\n");
	}
	console.log("Local voice is ready.");
} catch (error) {
	console.error(`Voice setup: ${error.message}`);
	process.exitCode = 1;
}
