import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";

export function run(file, args) {
	execFileSync(file, args, { stdio: ["ignore", "inherit", "inherit"] });
}

export async function download({ url, sha256, sha512 }, path) {
	run("curl", [
		"--fail",
		"--location",
		"--proto",
		"=https",
		"--proto-redir",
		"=https",
		"--retry",
		"2",
		"--connect-timeout",
		"15",
		"--max-time",
		"600",
		"--output",
		path,
		url,
	]);
	const hash = createHash(sha512 ? "sha512" : "sha256");
	for await (const chunk of createReadStream(path)) hash.update(chunk);
	if (hash.digest(sha512 ? "base64" : "hex") !== (sha512 || sha256))
		throw new Error("Download checksum did not match; nothing from it was installed");
}
