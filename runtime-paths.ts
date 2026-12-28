import { statSync } from "node:fs";
import { delimiter, join } from "node:path";

export const runtimeVersion = "parakeet-v3-silero-sherpa-2.0.4";
export const platformPackage = `sherpa-onnx-${process.platform}-${process.arch}`;
export const modelFiles = [
	"encoder.int8.onnx",
	"encoder.int8.weights",
	"decoder.int8.onnx",
	"joiner.int8.onnx",
	"tokens.txt",
	"silero_vad.onnx",
];

export function voiceCache(piCacheDir: string) {
	return join(piCacheDir, "mjrmyr.pi-roam-voice");
}

export function nativePackageDir(root: string) {
	return join(root, "node_modules", platformPackage);
}

export function recognizerEnv(root: string, platform = process.platform, env = process.env) {
	if (platform !== "darwin") return env;
	return {
		...env,
		DYLD_LIBRARY_PATH: [nativePackageDir(root), env.DYLD_LIBRARY_PATH].filter(Boolean).join(delimiter),
	};
}

export function runtimeReady(root: string) {
	return [
		join(root, ".verified"),
		join(root, "node_modules", "sherpa-onnx-node", "sherpa-onnx.js"),
		join(nativePackageDir(root), "sherpa-onnx.node"),
		...modelFiles.map((name) => join(root, "models", name)),
	].every((file) => statSync(file, { throwIfNoEntry: false })?.isFile());
}

export function runtimeSupported() {
	return ["linux", "darwin"].includes(process.platform) && ["x64", "arm64"].includes(process.arch);
}
