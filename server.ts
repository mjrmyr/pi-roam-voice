import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { admitOwner } from "@earendil-works/pi-roam/v1/server";
import { Speech } from "./own.ts";

function transcribe(pcm: Uint8Array): Promise<string> {
	return new Promise((resolve, reject) => {
		const process = execFile(join(homedir(), ".local/bin/km-parakeet"), { timeout: 60000 }, (error, text) => {
			if (error) reject(new Error("Local Parakeet failed"));
			else resolve(text.trim());
		});
		process.stdin?.on("error", reject).end(pcm);
	});
}
export default defineFacet((host) => {
	host.serve(Speech, () => ({ transcribe: ({ pcm }) => transcribe(pcm) }), { admit: admitOwner });
});
