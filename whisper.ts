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

export async function transcribeWithWhisper(pcm: Uint8Array): Promise<string> {
	const wav = whisperWav(pcm);
	const model = process.env.PI_VOICE_WHISPER_MODEL || join(homedir(), ".local/share/whisper.cpp/ggml-base.bin");
	return new Promise((resolve, reject) => {
		const whisper = execFile(
			join(homedir(), ".local/bin/whisper-cli"),
			["-m", model, "-f", "-", "-ng", "-l", "en", "-otxt", "-of", "-", "-np"],
			{ timeout: 60000 },
			(error, text) => {
				if (error) reject(new Error("Local Whisper failed"));
				else
					resolve(
						text
							.trim()
							.split(/\s*\n\s*/)
							.join(" "),
					);
			},
		);
		whisper.stdin?.on("error", reject).end(wav);
	});
}
