import { arr, bytes, lit, method, obj, Server, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { batchBytes } from "./audio-client.ts";
import { pauseSecondsSchema } from "./pause.ts";
import { voicePlugin } from "./plugin.ts";

const status = obj({
	phase: union([lit("ready"), lit("needed"), lit("installing"), lit("failed"), lit("unsupported")]),
	message: str(),
});

const audioFields = { id: str({ max: 64 }), pcm: bytes({ max: batchBytes }) };
const audioRequest = union([
	obj({ ...audioFields, command: lit("begin"), pauseSeconds: pauseSecondsSchema }),
	obj({ ...audioFields, command: union([lit("push"), lit("finish"), lit("cancel")]) }),
]);
export type AudioRequest = Static<typeof audioRequest>;

export const LocalSpeech = voicePlugin.remote("local-speech", {
	version: 2,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		status: method(obj({}), status),
		setup: method(obj({}), status),
		audio: method(audioRequest, arr(str())),
	},
});
