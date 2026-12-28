import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Context, FollowAttach } from "@earendil-works/pi-roam/v1";
import type { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { voicePlugin } from "./plugin.ts";
import { voiceCache } from "./runtime-paths.ts";

type SourceList = ServerRuntime["plugins"]["sources"]["listed"] extends FollowAttach<infer T> ? T : never;

async function sourcesNow(runtime: ServerRuntime, context: Context): Promise<SourceList | undefined> {
	const attached = await runtime.plugins.sources.listed({ advance: () => {}, end: () => {} }, context);
	try {
		return attached?.value;
	} finally {
		attached?.detach();
	}
}

export class CacheOwner {
	private readonly runtime: ServerRuntime;
	private readonly cache: string;
	private source?: string;

	constructor(runtime: ServerRuntime) {
		this.runtime = runtime;
		this.cache = voiceCache(runtime.cacheDir);
	}

	private repository() {
		return this.runtime.plugins.rows().byName(voicePlugin.name)?.plugin.split("/")[0];
	}

	async remember(context: Context) {
		if (this.source) return;
		const list = await sourcesNow(this.runtime, context);
		if (list?.kind !== "ready") return;
		const repository = this.repository();
		this.source = list.sources.find(
			(source) => source.repository === repository && source.case !== "dropped",
		)?.source;
		if (this.source) {
			// Initial discovery can lag an activation. Keep a confirmed owner for later uninstalls.
			try {
				await mkdir(this.cache, { recursive: true, mode: 0o700 });
				await writeFile(join(this.cache, ".source"), this.source, { mode: 0o600 });
			} catch {
				// The in-memory owner is still usable in this run.
			}
		}
	}

	async uninstalled(context: Context) {
		const owner = this.source ?? (await readFile(join(this.cache, ".source"), "utf8").catch(() => undefined));
		if (!owner) return false;
		const list = await sourcesNow(this.runtime, context);
		// These lists distinguish a source being uninstalled from a plugin being switched off,
		// updated, or reloaded. If the owner can't be established, leave the cache alone.
		if (list?.kind !== "ready") return false;
		const current = this.repository();
		return !list.sources.some(
			(source) =>
				source.case !== "dropped" &&
				(source.source === owner ||
					source.repository === current ||
					source.boundary.some(({ plugin }) => plugin === voicePlugin.name)),
		);
	}
}
