import { frameSize } from "./speech.ts";

export const batchBytes = 8 * frameSize * 2;

type TranscriptReceiver = (text: string) => void;

type Send = (command: "begin" | "push" | "finish" | "cancel", pcm: Uint8Array) => Promise<readonly string[]>;

export function voiceCapture(
	signal: AbortSignal,
	send: Send,
	receiveTranscript: TranscriptReceiver,
	failed: (message: string) => void,
	receiveAfterChatSwitch: (volume: number) => TranscriptReceiver | undefined,
) {
	const empty = new Uint8Array();
	let batch = new Uint8Array(batchBytes);
	let offset = 0;
	let queued = 0;
	let pending = Promise.resolve();
	function queue(command: "begin" | "push" | "finish", pcm: Uint8Array) {
		if (signal.aborted) return;
		if (++queued > 24) {
			failed("Local speech recognition fell behind · voice stopped");
			return;
		}
		const receive = receiveTranscript;
		pending = pending
			.then(async () => {
				if (signal.aborted) return;
				for (const text of await send(command, pcm)) {
					if (signal.aborted) return;
					receive(text);
				}
			})
			.catch((error) => failed(error instanceof Error ? error.message : "Local speech recognition failed"))
			.finally(() => queued--);
	}
	signal.addEventListener(
		"abort",
		() => {
			void send("cancel", empty).catch(() => {});
		},
		{ once: true },
	);
	queue("begin", empty);
	return {
		append(frame: Float32Array) {
			let energy = 0;
			const view = new DataView(batch.buffer);
			for (const sample of frame) {
				energy += sample * sample;
				view.setInt16(offset, Math.round(Math.max(-1, Math.min(1, sample)) * 32767), true);
				offset += 2;
			}
			const receiveNext = receiveAfterChatSwitch(Math.sqrt(energy / frame.length));
			if (receiveNext) {
				const frameBytes = frame.length * 2;
				queue("finish", batch.subarray(0, offset - frameBytes));
				const nextBatch = new Uint8Array(batchBytes);
				nextBatch.set(batch.subarray(offset - frameBytes, offset));
				batch = nextBatch;
				offset = frameBytes;
				receiveTranscript = receiveNext;
				queue("begin", empty);
			}
			if (offset === batchBytes) {
				queue("push", batch);
				batch = new Uint8Array(batchBytes);
				offset = 0;
			}
		},
		finish() {
			queue("finish", batch.subarray(0, offset));
			return pending;
		},
	};
}
