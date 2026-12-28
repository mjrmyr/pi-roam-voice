import { type ChildProcess, fork } from "node:child_process";
import { recognizerEnv } from "./runtime-paths.ts";

type Audio = { id: string; command: "begin" | "push" | "finish" | "cancel"; pcm: Uint8Array };
type Reply = { serial: number; texts?: string[]; error?: string };

export class Recognizer {
	private child?: ChildProcess;
	private idle?: ReturnType<typeof setTimeout>;
	private serial = 0;
	private waiting = new Map<number, (error?: Error, texts?: string[]) => void>();
	private readonly entry: string;
	private readonly root: string;

	constructor(entry: string, root: string) {
		this.entry = entry;
		this.root = root;
	}

	stop(error = new Error("Local speech worker stopped")) {
		clearTimeout(this.idle);
		const child = this.child;
		this.child = undefined;
		for (const done of this.waiting.values()) done(error);
		this.waiting.clear();
		child?.kill();
	}

	private start() {
		const child = fork(this.entry, [this.root], {
			execArgv: [],
			env: recognizerEnv(this.root),
			stdio: ["ignore", "ignore", "inherit", "ipc"],
			serialization: "advanced",
		});
		this.child = child;
		child.on("message", (reply: Reply) => {
			if (this.child !== child) return;
			this.waiting.get(reply.serial)?.(reply.error ? new Error(reply.error) : undefined, reply.texts);
		});
		const failed = () => {
			if (this.child === child) this.stop(new Error("Local Silero + Parakeet worker failed to run"));
		};
		child.on("error", failed);
		child.on("exit", failed);
		child.on("disconnect", failed);
		return child;
	}

	async audio(request: Audio): Promise<string[]> {
		if (!this.child && request.command === "cancel") return [];
		if (!this.child && request.command !== "begin") throw new Error("Voice recording expired; start it again");
		if (this.waiting.size >= 16) throw new Error("Local speech recognition fell behind");
		const child = this.child ?? this.start();
		clearTimeout(this.idle);
		this.idle = setTimeout(() => this.stop(), 3 * 60 * 1000).unref();
		const serial = ++this.serial;
		return new Promise((resolve, reject) => {
			const timeout = setTimeout(() => this.stop(new Error("Local speech recognition timed out")), 15000).unref();
			const done = (error?: Error, texts?: string[]) => {
				clearTimeout(timeout);
				this.waiting.delete(serial);
				if (error) reject(error);
				else resolve(texts ?? []);
			};
			this.waiting.set(serial, done);
			child.send({ ...request, serial }, (error) => {
				if (error) done(new Error("Could not reach the local speech worker"));
			});
		});
	}
}
