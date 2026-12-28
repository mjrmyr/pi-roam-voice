import { captureModulePath } from "./capture-path.ts";
import { SpeechFrames } from "./resample.ts";
import { SpeechDetector, type SpeechUpdate } from "./speech.ts";

export async function listen(
	signal: AbortSignal,
	emit: SpeechUpdate,
	level: (volume: number) => void,
	failed: (message: string) => void,
	ready: () => void,
	candidate?: { append: (frame: Float32Array) => number; finish: () => Promise<void> },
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
	// Prepare the capture code while the browser opens the microphone.
	const workletLoaded = loadCaptureModule(context);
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
	const detector = candidate ?? new SpeechDetector(emit);
	const frames = new SpeechFrames(context.sampleRate, (frame) => level(detector.append(frame)));
	function receive(input: Float32Array) {
		if (signal.aborted || input.length === 0) return;
		if (audioTimeout !== undefined) {
			clearTimeout(audioTimeout);
			audioTimeout = undefined;
			ready();
		}
		frames.append(input);
	}
	track?.addEventListener("ended", () => failed("Microphone disconnected"), { signal });
	const useWorklet = await workletLoaded;
	if (signal.aborted) return;
	disconnect = connectCapture(context, input, useWorklet, receive);
	if (context.state !== "running") void context.resume().catch(() => {});
	return () => {
		release();
		return detector.finish();
	};
}

async function loadCaptureModule(context: AudioContext): Promise<boolean> {
	try {
		if (!context.audioWorklet) return false;
		await context.audioWorklet.addModule(captureModulePath);
		return true;
	} catch {
		return false;
	}
}

function connectCapture(
	context: AudioContext,
	input: MediaStreamAudioSourceNode,
	useWorklet: boolean,
	receive: (samples: Float32Array) => void,
): () => void {
	if (useWorklet) {
		try {
			const capture = new AudioWorkletNode(context, "mjrmyr-voice-capture");
			capture.port.onmessage = ({ data }: MessageEvent<Float32Array>) => receive(data);
			input.connect(capture).connect(context.destination);
			return () => capture.port.close();
		} catch {
			// Fall back for browsers that cannot create the worklet node.
		}
	}
	const processor = context.createScriptProcessor(2048, 1, 1);
	processor.onaudioprocess = (event) => receive(event.inputBuffer.getChannelData(0));
	input.connect(processor).connect(context.destination);
	return () => {
		processor.onaudioprocess = null;
	};
}
