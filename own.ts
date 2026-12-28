import { arr, bytes, lit, method, obj, Server, str, union } from "@earendil-works/pi-roam/v1";
import { batchBytes } from "./candidate-client.ts";
import { voicePlugin } from "./plugin.ts";
export const Speech = voicePlugin.remote("speech", {
	version: 3,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	methods: { transcribe: method(obj({ pcm: bytes({ max: 480000 }) }), str()) },
});

export const CandidateSpeech = voicePlugin.remote("candidate-speech", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		audio: method(
			obj({
				id: str({ max: 64 }),
				command: union([lit("begin"), lit("push"), lit("finish"), lit("cancel")]),
				pcm: bytes({ max: batchBytes }),
			}),
			arr(str()),
		),
	},
});
