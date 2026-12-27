export const sampleRate = 16000;
export const frameSize = 512;
const minimumSpeech = sampleRate * 0.12;
const pause = sampleRate * 2;

export class SpeechDetector {
	private samples = new Int16Array(sampleRate * 15);
	private length = 0;
	private voiced = 0;
	private quiet = 0;
	private continuing = false;
	private noise = 0.001;
	private readonly emit: (pcm: Uint8Array, final: boolean) => void;
	constructor(emit: (pcm: Uint8Array, final: boolean) => void) {
		this.emit = emit;
	}

	append(frame: Float32Array) {
		let energy = 0;
		for (const sample of frame) {
			energy += sample * sample;
			this.samples[this.length++] = Math.round(Math.max(-1, Math.min(1, sample)) * 32767);
		}
		const volume = Math.sqrt(energy / frame.length);
		if (volume > Math.max(0.005, this.noise * 3)) {
			this.voiced += frame.length;
			this.quiet = 0;
		} else {
			this.noise = this.noise * 0.94 + volume * 0.06;
			this.quiet += frame.length;
		}
		if (!this.continuing && this.voiced < minimumSpeech && this.quiet >= sampleRate * 0.4) {
			this.samples.copyWithin(0, this.length - 3200, this.length);
			this.length = 3200;
			this.voiced = 0;
			this.quiet = 0;
		}
		if (this.quiet >= pause) this.finish();
		else if (
			this.length >= 14 * sampleRate ||
			(this.length >= 10 * sampleRate &&
				this.quiet >= 0.25 * sampleRate &&
				this.quiet < 0.25 * sampleRate + frame.length)
		)
			this.flush(false);
	}
	finish() {
		if (this.continuing || this.voiced >= minimumSpeech) this.flush(true);
	}
	private flush(final: boolean) {
		const end = this.length - Math.max(0, this.quiet - 0.3 * sampleRate);
		const audio = this.voiced === 0 ? new Uint8Array() : new Uint8Array(this.samples.buffer.slice(0, end * 2));
		this.emit(audio, final);
		this.continuing = !final;
		this.length = 0;
		this.voiced = 0;
		if (final) this.quiet = 0;
	}
}
