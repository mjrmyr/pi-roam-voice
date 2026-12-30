import { oneOf } from "@earendil-works/pi-roam/v1";
import { voicePlugin } from "./plugin.ts";

export const WhenPiIsWorking = voicePlugin.preference<"stop-and-send" | "send-normally">("when-pi-is-working", {
	version: 1,
	schema: oneOf("stop-and-send", "send-normally"),
	default: "stop-and-send",
});
