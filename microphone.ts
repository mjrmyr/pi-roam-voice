import { SpeechFrames } from "./resample.ts";
import { SpeechDetector, type SpeechUpdate } from "./speech.ts";

export async function listen(
	signal: AbortSignal,
	emit: SpeechUpdate,
	level: (volume: number) => void,
	failed: () => void,
) {
	const context = new AudioContext();
	let stream: MediaStream | undefined;
	function release() {
		for (const track of stream?.getTracks() ?? []) track.stop();
		if (context.state !== "closed") void context.close();
	}
	signal.addEventListener("abort", release, { once: true });
	const resumed = context.resume();
	stream = await navigator.mediaDevices.getUserMedia({
		audio: { channelCount: 1, noiseSuppression: true, echoCancellation: true },
	});
	if (signal.aborted) {
		release();
		return;
	}
	await resumed;
	if (signal.aborted) return;
	const input = context.createMediaStreamSource(stream);
	const processor = context.createScriptProcessor(2048, 1, 1);
	const detector = new SpeechDetector(emit);
	const frames = new SpeechFrames(context.sampleRate, (frame) => level(detector.append(frame)));
	processor.onaudioprocess = (event) => frames.append(event.inputBuffer.getChannelData(0));
	stream.getAudioTracks()[0]?.addEventListener("ended", failed, { signal });
	input.connect(processor).connect(context.destination);
	return () => {
		processor.onaudioprocess = null;
		release();
		detector.finish();
	};
}
