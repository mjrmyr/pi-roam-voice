#!/usr/bin/env node
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import sherpa from "sherpa-onnx-node";
import { frameSize, SpeechDetector, sampleRate } from "../speech.ts";
import { cleanWhisperTranscript, transcribeWithWhisper } from "../whisper.ts";
import { download, run } from "./download.mjs";

const parakeet = {
	url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2",
	sha256: "45894326b0394a80b928be7f80dad937e94275acd0ebbd8de356c95f4d539f9d",
};
const silero = {
	url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx",
	sha256: "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6",
};
const models = resolve(
	process.env.PI_VOICE_BENCH_MODELS ||
		join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "pi-roam-voice", "parakeet-v3-silero"),
);
const required = [
	"encoder.int8.onnx",
	"encoder.int8.weights",
	"decoder.int8.onnx",
	"joiner.int8.onnx",
	"tokens.txt",
	"silero_vad.onnx",
];
const roundMs = (ms) => Math.round(ms);

function ready(dir) {
	return required.every((name) => statSync(join(dir, name), { throwIfNoEntry: false })?.isFile());
}

async function setup() {
	if (ready(models)) {
		console.log(`Benchmark models are already present at ${models}`);
		return;
	}
	if (existsSync(models))
		throw new Error(`Incomplete model folder at ${models}; move it or set PI_VOICE_BENCH_MODELS to a fresh path`);
	mkdirSync(dirname(models), { recursive: true });
	const stage = mkdtempSync(join(dirname(models), ".voice-benchmark-"));
	try {
		const archive = join(stage, "parakeet.tar.bz2");
		const unpacked = join(stage, "models");
		mkdirSync(unpacked);
		console.log("Downloading Silero VAD and Parakeet TDT v3 INT8 (489 MB; no speech synthesis)…");
		await download(parakeet, archive);
		await download(silero, join(unpacked, "silero_vad.onnx"));
		run("tar", ["-xjf", archive, "--strip-components=1", "-C", unpacked]);
		if (!ready(unpacked)) throw new Error("The downloaded models are incomplete");
		renameSync(unpacked, models);
		console.log(`Benchmark models installed at ${models}`);
	} finally {
		rmSync(stage, { recursive: true, force: true });
	}
}

function loadCandidate() {
	const file = (name) => join(models, name);
	const start = performance.now();
	const recognizer = new sherpa.OfflineRecognizer({
		featConfig: { sampleRate, featureDim: 80 },
		modelConfig: {
			transducer: {
				encoder: file("encoder.int8.onnx"),
				decoder: file("decoder.int8.onnx"),
				joiner: file("joiner.int8.onnx"),
			},
			tokens: file("tokens.txt"),
			modelType: "nemo_transducer",
			numThreads: 4,
			provider: "cpu",
		},
	});
	const vad = new sherpa.Vad(
		{
			sileroVad: {
				model: file("silero_vad.onnx"),
				threshold: 0.5,
				minSpeechDuration: 0.25,
				minSilenceDuration: 2,
				windowSize: frameSize,
				maxSpeechDuration: 14,
			},
			sampleRate,
			numThreads: 1,
			provider: "cpu",
		},
		25,
	);
	return { recognizer, vad, loadMs: roundMs(performance.now() - start) };
}

function captureEndpoints(wave, vad) {
	const baseline = [];
	const candidate = [];
	let endpointMs = 0;
	let chunks = [];
	let candidateVadMs = 0;
	const detector = new SpeechDetector((pcm, kind) => {
		if (kind === "preview") return;
		if (pcm.length) chunks.push(pcm);
		if (kind === "final") {
			baseline.push({ chunks, endpointMs });
			chunks = [];
		}
	});
	vad.reset();
	// Let each pipeline end speech naturally using its two-second pause, not a manual flush.
	const padded = new Float32Array(Math.ceil((wave.samples.length + 2.5 * sampleRate) / frameSize) * frameSize);
	padded.set(wave.samples);
	for (let offset = 0; offset < padded.length; offset += frameSize) {
		const frame = padded.subarray(offset, offset + frameSize);
		endpointMs = roundMs(((offset + frameSize) * 1000) / sampleRate);
		detector.append(frame);
		const start = performance.now();
		vad.acceptWaveform(frame);
		while (!vad.isEmpty()) {
			candidate.push({ samples: vad.front(false).samples, endpointMs });
			vad.pop();
		}
		candidateVadMs += performance.now() - start;
	}
	return { baseline, candidate, candidateVadMs: roundMs(candidateVadMs) };
}

async function compare(path, { recognizer, vad }) {
	const maxSeconds = 60;
	if (statSync(path).size > sampleRate * 2 * maxSeconds + 4096)
		throw new Error(`${path}: expected a WAV of ${maxSeconds} seconds or less`);
	const wave = sherpa.readWave(path);
	if (!wave?.samples?.length || wave.sampleRate !== sampleRate || wave.samples.length > sampleRate * maxSeconds)
		throw new Error(`${path}: expected a nonempty 16 kHz mono PCM WAV of at most ${maxSeconds} seconds`);
	const { baseline, candidate, candidateVadMs } = captureEndpoints(wave, vad);
	const whisper = [];
	for (const { chunks, endpointMs } of baseline) {
		const start = performance.now();
		const parts = [];
		for (const pcm of chunks) parts.push(await transcribeWithWhisper(pcm));
		whisper.push({ endpointMs, decodeMs: roundMs(performance.now() - start), text: parts.filter(Boolean).join(" ") });
	}
	const parakeet = [];
	for (const { samples, endpointMs } of candidate) {
		const start = performance.now();
		const stream = recognizer.createStream();
		stream.acceptWaveform({ sampleRate, samples });
		recognizer.decode(stream);
		parakeet.push({
			endpointMs,
			decodeMs: roundMs(performance.now() - start),
			text: cleanWhisperTranscript(recognizer.getResult(stream).text),
		});
	}
	return {
		clip: basename(path),
		inputMs: roundMs((wave.samples.length * 1000) / sampleRate),
		whisper,
		parakeet,
		candidateVadMs,
	};
}

async function main(args) {
	if (args.length === 1 && args[0] === "--setup") return setup();
	if (!args.length || (args.length === 1 && args[0] === "--help")) {
		console.log(
			"Usage: node scripts/compare-recognizers.mjs --setup | clip.wav [clip.wav ...]\nUses local CPU models, with no microphone, uploads, chat messages, or speech synthesis.",
		);
		return;
	}
	if (!ready(models)) throw new Error(`Models are missing at ${models}. Run with --setup first.`);
	const candidate = loadCandidate();
	const clips = [];
	for (const path of args) clips.push(await compare(resolve(path), candidate));
	console.log(JSON.stringify({ parakeetLoadMs: candidate.loadMs, clips }, null, 2));
}

try {
	await main(process.argv.slice(2));
} catch (error) {
	console.error(`Voice benchmark: ${error.message}`);
	process.exitCode = 1;
}
