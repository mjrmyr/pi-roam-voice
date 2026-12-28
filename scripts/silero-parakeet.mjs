// Local CPU inference worker. No audio or transcripts are written to disk.
import { frameSize, sampleRate } from "../speech.ts";
import { decodeSpeech, loadModels, loadSherpa } from "./models.mjs";

let engine;
let active;
let expiry;

function clear() {
	clearTimeout(expiry);
	active = undefined;
	engine?.vad.reset();
}

function touch() {
	clearTimeout(expiry);
	expiry = setTimeout(clear, 15000).unref();
}

function processAudio({ id, command, pcm }) {
	if (command === "begin") {
		clear();
		engine ??= loadModels(process.argv[2]);
		active = { id, elapsed: 0, pending: "", earlyEnd: undefined };
		touch();
		return [];
	}
	if (command === "cancel") {
		if (active?.id === id) clear();
		return [];
	}
	if (!active || active.id !== id) throw new Error("Voice recording expired; start it again");
	const { vad, recognizer } = engine;
	const bytes = Buffer.from(pcm);
	if (bytes.length > frameSize * 16 || bytes.length % (frameSize * 2) !== 0)
		throw new Error("Invalid microphone audio batch");
	const texts = [];
	function publish() {
		if (active.pending) texts.push(active.pending);
		active.pending = "";
		active.earlyEnd = undefined;
	}
	function drain(finishing) {
		while (!vad.isEmpty()) {
			const { start, samples } = vad.front(false);
			if (samples.length) {
				const text = decodeSpeech(recognizer, samples);
				if (text) active.pending = [active.pending, text].filter(Boolean).join(" ");
			}
			vad.pop();
			// Silero lowers its pause threshold for long segments. Keep those internal
			// cuts in the same chat message until there is a normal pause or manual stop.
			const end = start + samples.length;
			if (finishing || active.elapsed - end >= 1.5 * sampleRate || active.pending.length >= 16000) publish();
			else active.earlyEnd = end;
		}
	}
	const frame = new Float32Array(frameSize);
	for (let offset = 0; offset < bytes.length; offset += frameSize * 2) {
		for (let i = 0; i < frameSize; i++) frame[i] = bytes.readInt16LE(offset + i * 2) / 32768;
		active.elapsed += frameSize;
		vad.acceptWaveform(frame);
		const detected = vad.isDetected();
		if (detected) active.earlyEnd = undefined;
		drain(false);
		if (!detected && active.earlyEnd !== undefined && active.elapsed - active.earlyEnd >= 2 * sampleRate) publish();
	}
	if (command === "finish") {
		vad.flush();
		drain(true);
		publish();
		clear();
	} else touch();
	return texts;
}

if (process.argv[3] === "--check-native") {
	loadSherpa(process.argv[2]);
	process.exit(0);
}

if (process.argv[3] === "--check") {
	const { vad, recognizer } = loadModels(process.argv[2]);
	vad.acceptWaveform(new Float32Array(frameSize));
	decodeSpeech(recognizer, new Float32Array(sampleRate));
	process.exit(0);
}

process.on("message", (request) => {
	try {
		process.send({ serial: request.serial, texts: processAudio(request) });
	} catch (error) {
		if (active?.id === request.id) clear();
		process.send({
			serial: request.serial,
			error: error instanceof Error ? error.message : "Local speech recognition failed",
		});
	}
});
process.on("disconnect", () => process.exit(0));
