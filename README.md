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

On the Linux host, run this from the checkout as the **same user that runs Pi Roam** (not with `sudo`). For a fresh install, the host needs Node 26.15.1 or later, `curl`, `tar`, CMake, and a C/C++ toolchain with Make or Ninja. No `npm ci` is needed for setup.

```sh
node scripts/setup-whisper.mjs          # opt in: install missing files, then check transcription
node scripts/setup-whisper.mjs --check  # check only, with no downloads
```

The setup verifies the pinned downloads, builds whisper.cpp `v1.9.6` for the host CPU, and fetches the 148 MB Whisper base model. It checks the recognizer with an in-memory test WAV before publishing any new files. It installs the CLI at `~/.local/bin/whisper-cli` and the model at `~/.local/share/whisper.cpp/ggml-base.bin`, preserving existing files. Enabling the plugin alone does not download anything.

Dictation uses English without auto-detecting the language. Whisper is tuned to reject audio it classifies as non-speech more readily, and known noise markers such as `[BLANK_AUDIO]` and standalone fillers such as “mm-hmm” are not sent. No container, saved audio, or separate speech server is needed.

To try a different Whisper model, set `PI_VOICE_WHISPER_MODEL` in the Pi Roam server environment to the model's absolute path and restart the server. For English dictation, try `ggml-small.en.bin` and compare transcription accuracy and latency against the default model on the same phrases.

## Compare recognizers locally

The benchmark replays the **same mic recording** through the current frame detector + Whisper and through Silero VAD + NVIDIA Parakeet TDT 0.6B v3 INT8, using sherpa-onnx on the CPU. It does not change the active plugin, upload audio, send chat messages or install any speech-synthesis models. Silero is MIT-licensed; [Parakeet's weights](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) are CC BY 4.0, exported to ONNX by sherpa-onnx.

```sh
npm ci
node scripts/setup-whisper.mjs --check
node scripts/compare-recognizers.mjs --setup
node scripts/compare-recognizers.mjs speech.wav short-replies.wav noise.wav
```

Setup fetches about 489 MB into the local cache; allow about 1 GB of temporary space for unpacking. Set `PI_VOICE_BENCH_MODELS` to use a different model cache. Inputs are 16 kHz mono PCM WAV clips of at most 60 seconds; convert if needed with `ffmpeg -i recording.m4a -ar 16000 -ac 1 -c:a pcm_s16le speech.wav`.

Use clips with ordinary speech, short words with two-second gaps, and separate noise-only clips. Compare the transcripts and count false endpoints, false messages (nonempty text on noise), and dropped words. The output shows endpoint offsets on the recording timeline and measured decode time separately. Both detectors use a two-second pause. This is a replay, not live send latency: it excludes the browser, message delivery and preview reuse, and reports Parakeet's one-time model load separately from decoding. Test on your mic before choosing a default.

## Try the experimental engine in chat

For a local test checkout only, run `npm ci` and the benchmark `--setup` above, link the resulting model directory as `candidate-models` beside `plugin.json`, and set `useCandidate` to `true` in `candidate-config.ts`. Then apply that local plugin in Pi Roam. This replaces Whisper with Silero and Parakeet for that copy of the plugin. The CPU worker loads on first use and exits after three minutes idle. It keeps internal long-speech chunks in one message until the usual pause or manual stop. There is no live text preview in this mode yet. Change `useCandidate` back to `false` and apply to restore Whisper.

## Development

Use Node 26.15.1 or later. The test harness uses Pi Roam 1.11 and applies its composer handover and transcript patches to the local dependency before tests.

```sh
npm ci
npm run check
npm test
```
