export const sampleRate = 16000;
export const frameSize = 512;
// Reject short bursts without raising the volume floor for quiet voices.
const minimumSpeech = sampleRate * 0.25;
const minimumVolume = 0.012;
const preRoll = sampleRate * 0.2;
const pause = sampleRate * 2;

export type SpeechUpdate = (pcm: Uint8Array, kind: "preview" | "segment" | "final") => void;
export class SpeechDetector {
	private samples = new Int16Array(sampleRate * 15);
	private length = 0;
	private voiced = 0;
	private quiet = 0;
	private speaking = false;
	private lastPreview = 0;
	private noise = 0.001;
	private readonly emit: SpeechUpdate;
	constructor(emit: SpeechUpdate) {
		this.emit = emit;
	}

	append(frame: Float32Array) {
		let energy = 0;
		for (const sample of frame) {
			energy += sample * sample;
			this.samples[this.length++] = Math.round(Math.max(-1, Math.min(1, sample)) * 32767);
		}
		const volume = Math.sqrt(energy / frame.length);
		if (volume > Math.max(minimumVolume, this.noise * 2)) {
			this.voiced += frame.length;
			this.quiet = 0;
		} else {
			this.noise = this.noise * 0.94 + volume * 0.06;
			this.quiet += frame.length;
			if (!this.speaking) this.voiced = 0;
		}
		if (!this.speaking) {
			if (this.voiced < minimumSpeech) {
				if (this.length >= preRoll * 2) {
					this.samples.copyWithin(0, this.length - preRoll, this.length);
					this.length = preRoll;
				}
				return volume;
			}
			this.speaking = true;
		}
		if (this.quiet >= pause) this.finish();
		else if (
			this.length >= 14 * sampleRate ||
			(this.length >= 10 * sampleRate &&
				this.quiet >= 0.25 * sampleRate &&
				this.quiet < 0.25 * sampleRate + frame.length)
		)
			this.publish("segment");
		else if (
			this.voiced >= minimumSpeech &&
			((this.quiet === 0 && this.length - this.lastPreview >= sampleRate * 0.8) ||
				(this.quiet >= sampleRate * 0.3 && this.quiet - frame.length < sampleRate * 0.3))
		)
			this.publish("preview");
		return volume;
	}
	finish() {
		if (this.speaking) this.publish("final");
	}
	private publish(kind: Parameters<SpeechUpdate>[1]) {
		const end = this.length - Math.max(0, this.quiet - 0.3 * sampleRate);
		const audio = this.voiced === 0 ? new Uint8Array() : new Uint8Array(this.samples.buffer.slice(0, end * 2));
		this.emit(audio, kind);
		if (kind === "preview") {
			this.lastPreview = this.length;
			return;
		}
		this.lastPreview = 0;
		this.speaking = kind === "segment";
		this.length = 0;
		this.voiced = 0;
		if (kind === "final") this.quiet = 0;
	}
}
