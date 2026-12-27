# Voice messages

Click the mic in an empty Pi chat. The mic turns into a waveform that follows your voice. Words appear in the input as you speak. Editing the text prevents auto-send. Two seconds of quiet send one message and keep the mic on. Click again to send the last phrase and stop. Leaving the chat cancels unsent speech.

If the input already has a draft when you turn on the mic, each finished phrase goes at the caret instead. Review the draft and send it yourself.

The Pi owner can record from a connected device. The device sends 16 kHz mono audio to the Pi server on your Mac. Parakeet runs there without saving audio. Only the text goes to the chat.

With the compiled Parakeet v3 models in `~/Library/Application Support/FluidAudio/Models/parakeet-ultra/`, build the standalone Core ML reader from the repository root:

```sh
mkdir -p ~/.local/bin
swiftc -O plugins/voice/Transcribe.swift -o ~/.local/bin/km-parakeet
```
