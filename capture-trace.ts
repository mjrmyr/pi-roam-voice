import { method, nul, obj, oneOf, Server, type Static } from "@earendil-works/pi-roam/v1";
import { voicePlugin } from "./plugin.ts";

const CaptureEvent = oneOf(
	"started",
	"permission-requested",
	"permission-granted",
	"capture-worklet",
	"capture-legacy",
	"capture-error",
	"browser-audio-not-running",
	"track-muted",
	"no-frames",
	"frames-arrived",
	"signal-arrived",
	"track-ended",
	"going-background",
	"transcribing",
	"transcription-returned",
	"failed",
	"stopped",
	"composer-unmounted",
	"mic-tapped-again",
	"another-recording-started",
);

export type CaptureTrace = (event: Static<typeof CaptureEvent>) => void;
export const VoiceCaptureTrace = voicePlugin.remote("capture-trace", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	methods: { record: method(obj({ event: CaptureEvent }), nul()) },
});
