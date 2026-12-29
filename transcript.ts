export function cleanTranscript(text: string): string {
	const nonSpeech =
		/^(?:blank[ _-]+audio|no[ _-]+speech|silence|cough(?:s|ing)?|(?:background )?noise|bell(?: ringing)?|snor(?:e|es|ing)|(?:air )?whooshing)$/i;
	const cleaned = text
		.replace(/\[[^\]]*\]|\([^)]*\)|\*[^*\r\n]+\*/g, (cue) => (nonSpeech.test(cue.slice(1, -1).trim()) ? " " : cue))
		.replace(/\s+/g, " ")
		.trim();
	// Ignore acknowledgements and hesitations only when they are the whole result.
	return /^(?:m{2,}|m+[- ]?h+m+|h+m+|um+|uh+|uh[- ]huh|yeah)[.!?,…]*$/i.test(cleaned) ? "" : cleaned;
}
