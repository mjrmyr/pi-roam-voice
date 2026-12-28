import { type ChildProcess, execFile } from "node:child_process";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { runtimeReady, runtimeSupported, runtimeVersion } from "./runtime-paths.ts";

export type SetupState = {
	phase: "ready" | "needed" | "installing" | "failed" | "unsupported";
	message: string;
};

export class VoiceSetup {
	private child?: ChildProcess;
	private error = "";
	private removed = false;
	private readonly installer: string;
	private readonly cache: string;
	private readonly runtime: string;

	constructor(installer: string, cache: string) {
		this.installer = installer;
		this.cache = cache;
		this.runtime = join(cache, runtimeVersion);
	}

	root() {
		return !this.removed && runtimeReady(this.runtime) ? this.runtime : undefined;
	}

	async remove() {
		this.removed = true;
		this.child?.kill();
		await rm(this.cache, { recursive: true, force: true });
	}

	status(): SetupState {
		if (!runtimeSupported())
			return { phase: "unsupported", message: "Voice setup needs an x64 or arm64 Linux or macOS host." };
		if (this.root()) return { phase: "ready", message: "" };
		if (this.child) return { phase: "installing", message: "Downloading and checking voice models…" };
		if (this.error) return { phase: "failed", message: this.error };
		return { phase: "needed", message: "" };
	}

	setup() {
		const state = this.status();
		if (this.removed || (state.phase !== "needed" && state.phase !== "failed")) return state;
		this.error = "";
		this.child = execFile(
			process.execPath,
			[this.installer, "--install", this.runtime],
			{ timeout: 20 * 60 * 1000 },
			(error, _stdout, stderr) => {
				this.child = undefined;
				if (this.removed) return;
				if (error || !this.root()) {
					const details = stderr.match(/^Voice setup details[\s\S]*$/m)?.[0];
					if (details) console.error(`[mjrmyr.pi-roam-voice] ${details.slice(0, 4000)}`);
					const reason = stderr.match(/^Voice setup: (.+)/m)?.[1];
					this.error = reason
						? `Voice setup failed: ${reason.slice(0, 250)}`
						: "Voice setup failed. Check the Pi host’s network and try again.";
				}
			},
		);
		return this.status();
	}
}
