export function checkFailure({
	stderr,
	error,
	signal,
	status,
}: {
	stderr?: string | null;
	error?: NodeJS.ErrnoException;
	signal?: NodeJS.Signals | null;
	status?: number | null;
}) {
	if (error?.code === "ETIMEDOUT") return "the local check timed out";
	if (error) return `could not start the local check (${error.code ?? "unknown error"})`;
	const output = stderr ?? "";
	if (/code signature|library load disallowed|different team IDs|not valid for use in process/i.test(output))
		return "macOS blocked a native speech library because of its signature";
	if (/incompatible architecture|wrong architecture/i.test(output))
		return "the native speech library does not match the Pi server’s architecture";
	if (/Library not loaded|cannot open shared object file/i.test(output))
		return "a native speech library could not be loaded";
	if (signal) return `the local check stopped with ${signal}`;
	const line = output.split(/\r?\n/).find((text) => /^(?:[\w]*Error:|Reason:)/.test(text.trim()));
	return line?.trim().slice(0, 130) || `the local check exited with status ${status ?? "unknown"}`;
}
