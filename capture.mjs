class MicrophoneCapture extends AudioWorkletProcessor {
	buffer = new Float32Array(1024);
	offset = 0;

	process(inputs) {
		const channel = inputs[0]?.[0];
		if (!channel) return true;
		for (const sample of channel) {
			this.buffer[this.offset++] = sample;
			if (this.offset !== this.buffer.length) continue;
			this.port.postMessage(this.buffer);
			this.offset = 0;
		}
		return true;
	}
}

registerProcessor("mjrmyr-pi-roam-voice-capture", MicrophoneCapture);
