import { frameSize, sampleRate } from "./speech.ts";

export class SpeechFrames {
	private readonly frame = new Float32Array(frameSize);
	private offset = 0;
	private weight = 0;
	private total = 0;

	private readonly inputRate: number;
	private readonly emit: (frame: Float32Array) => void;

	constructor(inputRate: number, emit: (frame: Float32Array) => void) {
		this.inputRate = inputRate;
		this.emit = emit;
	}

	append(input: Float32Array) {
		for (const sample of input) {
			let remaining = sampleRate;
			while (remaining > 0) {
				const weight = Math.min(remaining, this.inputRate - this.weight);
				this.total += sample * weight;
				this.weight += weight;
				remaining -= weight;
				if (this.weight !== this.inputRate) continue;
				this.frame[this.offset++] = this.total / this.inputRate;
				this.total = 0;
				this.weight = 0;
				if (this.offset !== frameSize) continue;
				this.offset = 0;
				this.emit(this.frame);
			}
		}
	}
}
