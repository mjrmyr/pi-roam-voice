import { bytes, method, obj, Server, str } from "@earendil-works/pi-roam/v1";
import { voicePlugin } from "./plugin.ts";
export const Speech = voicePlugin.remote("speech", {
	version: 3,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	methods: { transcribe: method(obj({ pcm: bytes({ max: 480000 }) }), str()) },
});
