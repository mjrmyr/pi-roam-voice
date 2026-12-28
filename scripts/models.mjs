import { createRequire } from "node:module";
import { join } from "node:path";
import { nativePackageDir } from "../runtime-paths.ts";
import { frameSize, sampleRate } from "../speech.ts";
import { cleanTranscript } from "../transcript.ts";

export function loadSherpa(root) {
	const require = createRequire(import.meta.url);
	// The wrapper tries several paths and hides the original dlopen error.
	require(join(nativePackageDir(root), "sherpa-onnx.node"));
	return require(join(root, "node_modules", "sherpa-onnx-node"));
}

export function loadModels(root) {
	const sherpa = loadSherpa(root);
	const file = (name) => join(root, "models", name);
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
	return { recognizer, vad };
}

export function decodeSpeech(recognizer, samples) {
	const stream = recognizer.createStream();
	stream.acceptWaveform({ sampleRate, samples });
	recognizer.decode(stream);
	return cleanTranscript(recognizer.getResult(stream).text);
}
