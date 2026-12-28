import { execFile } from "node:child_process";
import { runtimeCache, runtimeReady, runtimeSupported } from "./runtime-paths.ts";

export type SetupState = {
	phase: "ready" | "needed" | "installing" | "failed" | "unsupported";
	message: string;
};

export class VoiceSetup {
	private readonly installer: string;
	private readonly bundled: string;
	private readonly cache = runtimeCache();
	private installing = false;
	private error = "";

	constructor(installer: string, bundled: string) {
		this.installer = installer;
		this.bundled = bundled;
	}

	root() {
		if (runtimeReady(this.cache)) return this.cache;
		if (runtimeReady(this.bundled)) return this.bundled;
		return undefined;
	}

	status(): SetupState {
		if (!runtimeSupported())
			return { phase: "unsupported", message: "Voice setup needs an x64 or arm64 Linux or macOS host." };
		if (this.root()) return { phase: "ready", message: "" };
		if (this.installing) return { phase: "installing", message: "Downloading and checking voice models…" };
		if (this.error) return { phase: "failed", message: this.error };
		return { phase: "needed", message: "" };
	}

	setup() {
		const state = this.status();
		if (state.phase !== "needed" && state.phase !== "failed") return state;
		this.installing = true;
		this.error = "";
		execFile(process.execPath, [this.installer], { timeout: 20 * 60 * 1000 }, (error, _stdout, stderr) => {
			this.installing = false;
			if (error || !this.root()) {
				const reason = stderr.match(/^Voice setup: (.+)/m)?.[1];
				this.error = reason
					? `Voice setup failed: ${reason.slice(0, 250)}`
					: "Voice setup failed. Check the Pi host’s network and try again.";
			}
		});
		return this.status();
	}
}
