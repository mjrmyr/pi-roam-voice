import { captureModulePath } from "./capture-path.ts";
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
	let disconnect: (() => void) | undefined;
	let audioTimeout: ReturnType<typeof setTimeout> | undefined;
	function release() {
		clearTimeout(audioTimeout);
		disconnect?.();
		disconnect = undefined;
		for (const track of stream?.getTracks() ?? []) track.stop();
		if (context.state !== "closed") void context.close();
	}
	signal.addEventListener("abort", release, { once: true });
	void context.resume().catch(() => {});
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
	const input = context.createMediaStreamSource(stream);
	const detector = new SpeechDetector(emit);
	const frames = new SpeechFrames(context.sampleRate, (frame) => level(detector.append(frame)));
	function receive(input: Float32Array) {
		if (audioTimeout !== undefined) {
			clearTimeout(audioTimeout);
			audioTimeout = undefined;
		}
		frames.append(input);
	}
	track?.addEventListener("ended", () => failed("Microphone disconnected"), { signal });
	const stopCapture = await connectCapture(context, input, signal, receive);
	if (signal.aborted) {
		stopCapture?.();
		return;
	}
	disconnect = stopCapture;
	if (context.state !== "running") void context.resume().catch(() => {});
	return () => {
		release();
		detector.finish();
	};
}

async function connectCapture(
	context: AudioContext,
	input: MediaStreamAudioSourceNode,
	signal: AbortSignal,
	receive: (samples: Float32Array) => void,
): Promise<(() => void) | undefined> {
	if (context.audioWorklet) {
		try {
			await context.audioWorklet.addModule(captureModulePath);
			if (signal.aborted) return;
			const capture = new AudioWorkletNode(context, "mjrmyr-voice-capture");
			capture.port.onmessage = ({ data }: MessageEvent<Float32Array>) => receive(data);
			input.connect(capture).connect(context.destination);
			return () => capture.port.close();
		} catch {
			if (signal.aborted) return;
		}
	}
	const processor = context.createScriptProcessor(2048, 1, 1);
	processor.onaudioprocess = (event) => receive(event.inputBuffer.getChannelData(0));
	input.connect(processor).connect(context.destination);
	return () => {
		processor.onaudioprocess = null;
	};
}
