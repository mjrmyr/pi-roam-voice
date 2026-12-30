import { bool } from "@earendil-works/pi-roam/v1";
import { voicePlugin } from "./plugin.ts";

export const KeepMicOnAfterSending = voicePlugin.preference<boolean>("keep-mic-on-after-sending", {
	version: 1,
	schema: bool(),
	default: true,
});
