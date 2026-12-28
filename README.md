# Voice messages

Dictate into Pi using speech recognition on the Pi Roam server. Add this repository as a plugin source in Pi Roam and enable **Voice messages**. Then set up the local recognizer below on the machine running Pi Roam.

Click the mic in an empty Pi chat. Speak once the mic icon turns into a waveform. Words appear in the input as you speak. Editing the text prevents auto-send. Two seconds of quiet send one message and keep the mic on. Click again to send the last phrase and stop. Leaving the chat cancels unsent speech.

When a voice message is ready to auto-send and Pi is working, the plugin stops the current run, waits for it to stop, then sends the message. It does not interrupt on speech previews. If stopping or sending fails, the dictation goes back into the draft. Stop can also return queued messages to their authors' drafts; it does not undo work Pi already did.

If the input already has a draft when you turn on the mic, each finished phrase goes at the caret instead. Review the draft and send it yourself. Typed and manually sent messages keep their normal behavior.

The mic waits for about a quarter second of continuous voice activity before starting a phrase, so very short sounds and utterances can be ignored.

The Pi owner can record from a connected device. The device sends 16 kHz mono audio to the Pi server. The server transcribes it without saving audio. Only the text goes to the chat.

## macOS

Parakeet runs on the Mac that hosts Pi Roam.

With the compiled Parakeet v3 models in `~/Library/Application Support/FluidAudio/Models/parakeet-ultra/`, build the standalone Core ML reader from the repository root:

```sh
mkdir -p ~/.local/bin
swiftc -O Transcribe.swift -o ~/.local/bin/km-parakeet
```

## Linux

Install a native `whisper-cli` (tested with the whisper.cpp `v1.9.6` tag) at `~/.local/bin/whisper-cli` and the multilingual `ggml-base.bin` model at `~/.local/share/whisper.cpp/ggml-base.bin` for the user running Pi Roam. No container, audio file, or separate speech server is needed. Dictation uses English without auto-detecting the language. Whisper is tuned to reject audio it classifies as non-speech more readily. Known noise markers such as `[BLANK_AUDIO]` and standalone fillers such as “mm-hmm” are not sent.

To try a different Whisper model, set `PI_VOICE_WHISPER_MODEL` in the Pi Roam server environment to the model's absolute path and restart the server. For English dictation, try `ggml-small.en.bin` and compare transcription accuracy and latency against the default model on the same phrases.

## Development

Use Node 26.15.1 or later. The test harness uses Pi Roam 1.11 and applies its composer handover and transcript patches to the local dependency before tests.

```sh
npm ci
npm run check
npm test
```
