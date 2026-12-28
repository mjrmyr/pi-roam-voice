# Voice dictation

Dictate into Pi using local **Silero VAD** and **Parakeet TDT 0.6B v3**. The plugin does not read replies aloud and does not show partial text while you speak.

## One-time setup

1. Add this repository as a plugin source in Pi Roam and enable **Voice dictation**. The Pi host needs x64 or arm64 Linux or macOS with `curl` and `tar` (including bzip2 support).
2. As the Pi owner, click the mic and choose **Install voice models**. Nothing downloads before you confirm. Setup downloads about 500 MB to the Pi host, checks the pinned downloads and runs a local inference check before marking the installation ready. Allow roughly 1.2 GB of free space for setup.
3. Once the install finishes, click the mic again to start dictating. The models are shared across sessions on that Pi. No `npm ci`, model files, separate speech server or runtime package installation are needed for plugin users.

On the Pi host, the optional `node scripts/setup-voice.mjs --check` command checks an existing installation without downloading anything. The installation lives under `pi-roam-voice` in the Pi user's cache (`$XDG_CACHE_HOME` or `~/.cache`).

## Dictation

Click the mic in an empty Pi chat and speak once the icon turns into a waveform. About two seconds of quiet send one message and keep the mic on. Click again to send the last phrase and stop. Leaving the chat cancels unsent speech. The CPU worker loads on first use and exits after three minutes idle. Internal long-speech chunks stay in one message until the pause or manual stop.

When a voice message is ready to auto-send and Pi is working, the plugin stops the current run, waits for it to stop, then sends the message. If stopping or sending fails, the dictation goes back into the draft. Stop can also return queued messages to their authors' drafts; it does not undo work Pi already did.

If the input already has a draft when you turn on the mic, each finished phrase goes at the caret instead. Review the draft and send it yourself. Typed and manually sent messages keep their normal behavior.

The Pi owner can record from a connected device. The device sends 16 kHz mono audio to the Pi server. The server transcribes it without saving audio. Only the text goes to the chat.

[Silero VAD](https://github.com/snakers4/silero-vad) is MIT-licensed. [NVIDIA Parakeet TDT v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) is CC BY 4.0, exported to ONNX by [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (Apache-2.0).

## Development

Use Node 26.15.1 or later. The test harness uses Pi Roam 1.11 and applies its composer handover and transcript patches to the local dependency before tests.

```sh
npm ci
npm run check
npm test
```
