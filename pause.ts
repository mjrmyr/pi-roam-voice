import { oneOf } from "@earendil-works/pi-roam/v1";
import { voicePlugin } from "./plugin.ts";

export const pauseChoices = [0.75, 1, 1.25, 1.5, 2, 2.5, 3] as const;
export const pauseSecondsSchema = oneOf(...pauseChoices);

export const PauseBeforeSending = voicePlugin.preference<(typeof pauseChoices)[number]>("pause-before-sending", {
	version: 1,
	schema: pauseSecondsSchema,
	default: 1.25,
});
