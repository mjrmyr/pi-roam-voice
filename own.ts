import { arr, bytes, lit, method, obj, Server, str, union } from "@earendil-works/pi-roam/v1";
import { batchBytes } from "./audio-client.ts";
import { voicePlugin } from "./plugin.ts";

const status = obj({
	phase: union([lit("ready"), lit("needed"), lit("installing"), lit("failed"), lit("unsupported")]),
	message: str(),
});

export const LocalSpeech = voicePlugin.remote("local-speech", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		status: method(obj({}), status),
		setup: method(obj({}), status),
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
