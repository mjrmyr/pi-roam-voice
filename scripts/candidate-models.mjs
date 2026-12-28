import { join } from "node:path";
import sherpa from "sherpa-onnx-node";
import { frameSize, sampleRate } from "../speech.ts";
import { cleanWhisperTranscript } from "../whisper.ts";

export function loadCandidate(models) {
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
	return { recognizer, vad, loadMs: Math.round(performance.now() - start) };
}

export function decodeCandidate(recognizer, samples) {
	const stream = recognizer.createStream();
	stream.acceptWaveform({ sampleRate, samples });
	recognizer.decode(stream);
	return cleanWhisperTranscript(recognizer.getResult(stream).text);
}
