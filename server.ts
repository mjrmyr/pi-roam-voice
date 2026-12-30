import { readFile } from "node:fs/promises";
import { pluginFile } from "@earendil-works/chord/plugins";
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { admitOwner, Http, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { CacheOwner } from "./cache-lifecycle.ts";
import { captureModulePath } from "./capture-path.ts";
import { LocalSpeech } from "./own.ts";
import { PauseBeforeSending } from "./pause.ts";
import { voicePlugin } from "./plugin.ts";
import { Recognizer } from "./recognizer.ts";
import { voiceCache } from "./runtime-paths.ts";
import { StopPhrases, UseStopPhrases } from "./stop-phrases.ts";
import { VoiceSetup } from "./voice-setup.ts";

export default defineFacet((host, self) => {
	self.contribute(Preferences, [PauseBeforeSending, UseStopPhrases, StopPhrases]);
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
	const installer = pluginFile("scripts/setup-voice.mjs");
	let setup: VoiceSetup | undefined;
	let owner: CacheOwner | undefined;
	contribute(host, voicePlugin.id("cache-owner"), (life) => {
		const runtime = life.registry(ServerRuntime);
		life.open(
			async (context) => {
				owner ??= new CacheOwner(runtime.value);
				await owner.remember(context);
				setup ??= new VoiceSetup(installer, voiceCache(runtime.value.cacheDir));
				return { owner, setup };
			},
			async (state, reason, context) => {
				if (reason.kind !== "close" && (await state.owner.uninstalled(context))) await state.setup.remove();
			},
		);
	});
	host.serve(
		LocalSpeech,
		(_params, _principal, _admitted, life) => {
			const runtime = life.registry(ServerRuntime);
			const local = () => {
				setup ??= new VoiceSetup(installer, voiceCache(runtime.value.cacheDir));
				return setup;
			};
			const native = life.open(
				async () => ({ runner: undefined as Recognizer | undefined }),
				({ runner }) => runner?.stop(),
			);
			return {
				status: async (_request, context) => {
					owner ??= new CacheOwner(runtime.value);
					await owner.remember(context);
					return local().status();
				},
				setup: async () => local().setup(),
				audio: async (request) => {
					const state = native.value;
					if (!state.runner) {
						if (request.command === "cancel") return [];
						const root = local().root();
						if (!root) throw new Error("Set up local voice on this Pi first");
						state.runner = new Recognizer(root);
					}
					return state.runner.audio(request);
				},
			};
		},
		{ admit: admitOwner, untraced: true },
	);
});
