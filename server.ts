import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { pluginFile } from "@earendil-works/chord/plugins";
import { constant, defineFacet } from "@earendil-works/pi-roam/v1";
import { admitOwner, Http } from "@earendil-works/pi-roam/v1/server";
import { captureModulePath } from "./capture-path.ts";
import { Speech } from "./own.ts";
import { transcribeWithWhisper } from "./whisper.ts";

function transcribeWithParakeet(pcm: Uint8Array): Promise<string> {
	return new Promise((resolve, reject) => {
		const process = execFile(join(homedir(), ".local/bin/km-parakeet"), { timeout: 60000 }, (error, text) => {
			if (error) reject(new Error("Local Parakeet failed"));
			else resolve(text.trim());
		});
		process.stdin?.on("error", reject).end(pcm);
	});
}
export default defineFacet((host, self) => {
	self.contribute(Http, {
		scripts: [captureModulePath],
		routes: {
			[`GET ${captureModulePath}`]: {
				public: true,
				handler: async () => {
					const bytes = await readFile(pluginFile("capture.mjs"));
					return {
						kind: "bytes",
						mime: "text/javascript; charset=utf-8",
						size: bytes.length,
						read: async (offset, length) => bytes.subarray(offset, offset + length),
					};
				},
			},
		},
	});
	const useWhisper = process.platform === "linux";
	const transcribe = useWhisper ? transcribeWithWhisper : transcribeWithParakeet;
	host.serve(Speech, () => ({ draftOnly: constant(useWhisper), transcribe: ({ pcm }) => transcribe(pcm) }), {
		admit: admitOwner,
	});
});
