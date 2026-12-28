import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { sampleRate } from "./speech.ts";

export function whisperWav(pcm: Uint8Array): Buffer {
	if (pcm.length % 2 !== 0) throw new Error("Expected 16-bit mono audio");
	const header = Buffer.alloc(44);
	header.write("RIFF", 0);
	header.writeUInt32LE(36 + pcm.length, 4);
	header.write("WAVEfmt ", 8);
	header.writeUInt32LE(16, 16);
	header.writeUInt16LE(1, 20);
	header.writeUInt16LE(1, 22);
	header.writeUInt32LE(sampleRate, 24);
	header.writeUInt32LE(sampleRate * 2, 28);
	header.writeUInt16LE(2, 32);
	header.writeUInt16LE(16, 34);
	header.write("data", 36);
	header.writeUInt32LE(pcm.length, 40);
	return Buffer.concat([header, pcm]);
}

export function cleanWhisperTranscript(text: string): string {
	const nonSpeech =
		/^(?:blank[ _-]+audio|no[ _-]+speech|silence|cough(?:s|ing)?|(?:background )?noise|bell(?: ringing)?|snor(?:e|es|ing)|(?:air )?whooshing)$/i;
	const cleaned = text
		.replace(/\[[^\]]*\]|\([^)]*\)|\*[^*\r\n]+\*/g, (cue) => (nonSpeech.test(cue.slice(1, -1).trim()) ? " " : cue))
		.replace(/\s+/g, " ")
		.trim();
	// Ignore acknowledgements and hesitations only when they are the whole result.
	return /^(?:m+[- ]?h+m+|h+m+|um+|uh+|uh[- ]huh)[.!?,…]*$/i.test(cleaned) ? "" : cleaned;
}

export function whisperPaths() {
	return {
		cli: join(homedir(), ".local/bin/whisper-cli"),
		model: process.env.PI_VOICE_WHISPER_MODEL || join(homedir(), ".local/share/whisper.cpp/ggml-base.bin"),
	};
}

export async function transcribeWithWhisper(pcm: Uint8Array, { cli, model } = whisperPaths()): Promise<string> {
	const wav = whisperWav(pcm);
	return new Promise((resolve, reject) => {
		const whisper = execFile(
			cli,
			["-m", model, "-f", "-", "-ng", "-l", "en", "-nth", "0.45", "-sns", "-otxt", "-of", "-", "-np"],
			{ timeout: 60000 },
			(error, text) => {
				if (error) reject(new Error("Local Whisper failed"));
				else resolve(cleanWhisperTranscript(text));
			},
		);
		whisper.stdin?.on("error", reject).end(wav);
	});
}
