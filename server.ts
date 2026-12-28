import { readFile } from "node:fs/promises";
import { pluginFile } from "@earendil-works/chord/plugins";
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { admitOwner, Http } from "@earendil-works/pi-roam/v1/server";
import { captureModulePath } from "./capture-path.ts";
import { LocalSpeech } from "./own.ts";
import { Recognizer } from "./recognizer.ts";
import { VoiceSetup } from "./voice-setup.ts";

export default defineFacet((host, self) => {
	self.contribute(Http, {
		scripts: [captureModulePath],
		routes: {
			[`GET ${captureModulePath}`]: {
				public: true,
				handler: async () => {
					const bytes = await readFile(pluginFile("capture.mjs"));
					return {
						kind: "bytes",
						mime: "text/javascript; charset=utf-8",
						size: bytes.length,
						read: async (offset, length) => bytes.subarray(offset, offset + length),
					};
				},
			},
		},
	});
	const entry = pluginFile("scripts/silero-parakeet.mjs");
	const setup = new VoiceSetup(pluginFile("scripts/setup-voice.mjs"), pluginFile("voice-runtime"));
	host.serve(
		LocalSpeech,
		(_params, _principal, _admitted, life) => {
			const native = life.open(
				async () => ({ runner: undefined as Recognizer | undefined }),
				({ runner }) => runner?.stop(),
			);
			return {
				status: async () => setup.status(),
				setup: async () => setup.setup(),
				audio: async (request) => {
					const state = native.value;
					if (!state.runner) {
						if (request.command === "cancel") return [];
						const root = setup.root();
						if (!root) throw new Error("Set up local voice on this Pi first");
						state.runner = new Recognizer(entry, root);
					}
					return state.runner.audio(request);
				},
			};
		},
		{ admit: admitOwner, untraced: true },
	);
});
