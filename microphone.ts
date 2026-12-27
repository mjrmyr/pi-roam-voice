import { SpeechFrames } from "./resample.ts";
import { SpeechDetector, type SpeechUpdate } from "./speech.ts";

export async function listen(
	signal: AbortSignal,
	emit: SpeechUpdate,
	level: (volume: number) => void,
	failed: (message: string) => void,
) {
	const context = new AudioContext();
	let stream: MediaStream | undefined;
	let audioTimeout: ReturnType<typeof setTimeout> | undefined;
	function release() {
		clearTimeout(audioTimeout);
		for (const track of stream?.getTracks() ?? []) track.stop();
		if (context.state !== "closed") void context.close();
	}
	signal.addEventListener("abort", release, { once: true });
	const resumed = context.resume().catch(() => failed("The browser could not start microphone audio"));
	stream = await navigator.mediaDevices.getUserMedia({
		audio: { channelCount: 1, noiseSuppression: true, echoCancellation: true },
	});
	if (signal.aborted) {
		release();
		return;
	}
	const track = stream.getAudioTracks()[0];
	audioTimeout = setTimeout(() => {
		if (context.state !== "running") failed(`Browser audio did not start (${context.state})`);
		else if (track?.muted) failed("The browser muted the microphone");
		else failed("Microphone permission granted, but the browser sent no audio");
	}, 4000);
	await resumed;
	if (signal.aborted) return;
	const input = context.createMediaStreamSource(stream);
	const processor = context.createScriptProcessor(2048, 1, 1);
	const detector = new SpeechDetector(emit);
	const frames = new SpeechFrames(context.sampleRate, (frame) => level(detector.append(frame)));
	processor.onaudioprocess = (event) => {
		if (audioTimeout !== undefined) {
			clearTimeout(audioTimeout);
			audioTimeout = undefined;
		}
		frames.append(event.inputBuffer.getChannelData(0));
	};
	track?.addEventListener("ended", () => failed("Microphone disconnected"), { signal });
	input.connect(processor).connect(context.destination);
	return () => {
		processor.onaudioprocess = null;
		release();
		detector.finish();
	};
}
