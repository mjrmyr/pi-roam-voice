import { statSync } from "node:fs";
import { join } from "node:path";
import { downloadOf } from "./speech-executables.ts";

export const runtimeVersion = "pi-speech-0.2.0";
export const executableName = `pi-speech-${process.platform}-${process.arch}`;

export function voiceCache(piCacheDir: string) {
	return join(piCacheDir, "mjrmyr.pi-roam-voice");
}

export function runtimeReady(root: string) {
	return [executableName, ".verified"].every((file) =>
		statSync(join(root, file), { throwIfNoEntry: false })?.isFile(),
	);
}

export function runtimeSupported() {
	return Boolean(downloadOf(executableName));
}
