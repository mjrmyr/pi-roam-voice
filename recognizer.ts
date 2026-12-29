import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { AudioRequest } from "./own.ts";
import { executableName } from "./runtime-paths.ts";
import { frameSize, sampleRate } from "./speech.ts";
import { cleanTranscript } from "./transcript.ts";

const SPEECH_HELPER_TAIL_SECONDS = 0.25;
// Node's built-in WebSocket accepts request headers as an options object.
const LocalSocket = WebSocket as unknown as new (
	url: string,
	options: { headers: Record<string, string> },
) => WebSocket;

class Recording {
	readonly id: string;
	readonly socket: WebSocket;
	private readonly vadSilenceSeconds: number;
	private failure?: Error;
	private ready = false;
	private barrier = false;
	private pending = 0;
	private texts: string[] = [];
	private notify?: () => void;

	constructor(id: string, socket: WebSocket, vadSilenceSeconds: number) {
		this.id = id;
		this.socket = socket;
		this.vadSilenceSeconds = vadSilenceSeconds;
		socket.addEventListener("message", ({ data }) => {
			try {
				const message = JSON.parse(String(data));
				if (message.type === "ready") this.ready = message.sampleRate === sampleRate;
				if (message.type === "vad") this.barrier = true;
				if (message.type === "speech_end") this.pending++;
				if (message.type === "final") {
					this.pending = Math.max(0, this.pending - 1);
					const text = cleanTranscript(String(message.text ?? ""));
					if (text) this.texts.push(text);
				}
				if (message.type === "error") this.fail();
			} catch {
				this.fail();
			}
			this.notify?.();
		});
		socket.addEventListener("close", () => this.fail());
		socket.addEventListener("error", () => this.fail());
	}

	private fail() {
		this.failure ??= new Error("Local speech worker disconnected");
		this.notify?.();
	}

	close() {
		this.fail();
		this.socket.close();
	}

	private wait(check: () => boolean) {
		return new Promise<void>((resolve, reject) => {
			const timeout = setTimeout(() => {
				this.failure = new Error("Local speech recognition timed out");
				this.close();
			}, 15000).unref();
			this.notify = () => {
				if (!this.failure && !check()) return;
				this.notify = undefined;
				clearTimeout(timeout);
				if (this.failure) reject(this.failure);
				else resolve();
			};
			this.notify();
		});
	}

	start() {
		return this.wait(() => this.ready);
	}

	async feed(pcm: Uint8Array, finish: boolean) {
		if (this.failure) throw this.failure;
		if (pcm.length > frameSize * 16 || pcm.length % (frameSize * 2) !== 0)
			throw new Error("Invalid microphone audio batch");
		if (pcm.length) this.socket.send(Buffer.from(pcm));
		if (finish) {
			// /listen has no flush command. End the last utterance with silence, then use
			// the VAD acknowledgement to know the helper has consumed that audio.
			this.socket.send(new Uint8Array(sampleRate * 2 * 4));
			this.socket.send(JSON.stringify({ type: "vad", silence: this.vadSilenceSeconds }));
			await this.wait(() => this.barrier && this.pending === 0);
		}
		return this.texts.splice(0);
	}
}

export class Recognizer {
	private child?: ChildProcessWithoutNullStreams;
	private endpoint?: Promise<{ port: number; token: string }>;
	private recording?: Recording;
	private opening?: string;
	private idle?: ReturnType<typeof setTimeout>;

	private readonly root: string;

	constructor(root: string) {
		this.root = root;
	}

	stop() {
		clearTimeout(this.idle);
		this.opening = undefined;
		this.recording?.close();
		this.recording = undefined;
		this.endpoint = undefined;
		const child = this.child;
		this.child = undefined;
		child?.stdin.end();
	}

	private start() {
		const token = randomBytes(32).toString("hex");
		const child = spawn(
			join(this.root, executableName),
			["serve", "--with-parent", "--data", join(this.root, "models")],
			{
				env: { VOICE_VAD_THRESHOLD: "0.65", ...process.env, HOST: "127.0.0.1", PORT: "0", VOICE_TOKEN: token },
			},
		);
		this.child = child;
		child.stdin.on("error", () => {});
		child.stderr.resume();
		return new Promise<{ port: number; token: string }>((resolve, reject) => {
			const fail = () => {
				clearTimeout(timeout);
				if (this.child === child) this.stop();
				reject(new Error("Local speech helper failed to start"));
			};
			const timeout = setTimeout(fail, 10000).unref();
			child.once("error", fail);
			child.once("exit", fail);
			const lines = createInterface({ input: child.stdout });
			lines.once("line", (line) => {
				try {
					const { listening: port } = JSON.parse(line);
					if (!Number.isInteger(port) || port < 1 || port > 65535) return fail();
					clearTimeout(timeout);
					resolve({ port, token });
				} catch {
					fail();
				}
			});
		});
	}

	async audio(request: AudioRequest): Promise<string[]> {
		const { id, command, pcm } = request;
		if (command === "cancel") {
			if (this.opening === id) this.opening = undefined;
			if (this.recording?.id === id) {
				this.recording.close();
				this.recording = undefined;
			}
			return [];
		}
		clearTimeout(this.idle);
		this.idle = setTimeout(() => this.stop(), 3 * 60 * 1000).unref();
		if (command === "begin") {
			this.recording?.close();
			this.opening = id;
			this.endpoint ??= this.start();
			const { port, token } = await this.endpoint;
			if (this.opening !== id) return [];
			this.opening = undefined;
			const vadSilenceSeconds = request.pauseSeconds - SPEECH_HELPER_TAIL_SECONDS;
			const socket = new LocalSocket(`ws://127.0.0.1:${port}/listen?silence=${vadSilenceSeconds}`, {
				headers: { Authorization: `Bearer ${token}` },
			});
			this.recording = new Recording(id, socket, vadSilenceSeconds);
			await this.recording.start();
			return [];
		}
		const recording = this.recording;
		if (recording?.id !== id) throw new Error("Voice recording expired; start it again");
		try {
			return await recording.feed(pcm, command === "finish");
		} finally {
			if (command === "finish") {
				recording.close();
				if (this.recording === recording) this.recording = undefined;
			}
		}
	}
}
