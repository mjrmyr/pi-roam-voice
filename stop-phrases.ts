import { arr, bool, str } from "@earendil-works/pi-roam/v1";
import { voicePlugin } from "./plugin.ts";

export const UseStopPhrases = voicePlugin.preference<boolean>("use-stop-phrases", {
	version: 1,
	schema: bool(),
	default: false,
});

export const StopPhrases = voicePlugin.preference<string[]>("stop-phrases", {
	version: 1,
	schema: arr(str()),
	default: ["wait", "no", "stop"],
});

export function matchesStopPhrase(text: string, phrases: readonly string[]): boolean {
	const spoken = normalizePhrase(text);
	return spoken !== "" && phrases.some((phrase) => normalizePhrase(phrase) === spoken);
}

function normalizePhrase(text: string): string {
	return text
		.normalize("NFC")
		.toLowerCase()
		.replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
		.trim();
}
