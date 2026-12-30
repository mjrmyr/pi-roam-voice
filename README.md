# Voice dictation

Dictate into Pi using local **Silero VAD** and **Parakeet TDT 0.6B v3**. The plugin does not read replies aloud and does not show partial text while you speak.

## One-time setup

1. Add this repository as a plugin source in Pi Roam and enable **Voice dictation**. The Pi host needs x64 or arm64 Linux or macOS.
2. As the Pi owner, open a session, click the mic in the composer and choose **Install voice models**. Nothing downloads before you confirm. Setup verifies and launches the pinned `pi-speech` helper, which downloads and verifies about 1.1 GB of models. The upstream bundle includes a speech synthesis model that this plugin does not use.
3. Once the install finishes, click the mic again to start dictating. The models are shared across sessions on that Pi, not across Pis. No `npm ci`, manual model downloads, or separate speech server are needed.

The speech helper runs as a separate local process on both platforms. This avoids loading native addons into Pi’s bundled Node on macOS. No separate Node install or changes to macOS security settings are needed.

The runtime and models live under `mjrmyr.pi-roam-voice/` in **this Pi’s cache**, as reported by `pi-roam paths`. If this Pi has no verified models in that location, it offers first-run setup. It does not import models from another cache.

Uninstall the plugin source **while the plugin is enabled** to remove its cached models too. Disabling the plugin or updating it keeps the cache. If it was already disabled or removed outside Pi Roam, the plugin cannot run cleanup; remove just `mjrmyr.pi-roam-voice/` from that Pi’s cache if you want to free the space.

## Dictation

Tap the mic in the composer of a session or a new chat, on desktop or mobile. Speak once the waveform appears. By default, about 1.25 seconds of silence sends the phrase and keeps the mic on. To change it, open **Your settings → Preferences → Voice dictation → Pause before sending**. The change applies the next time you turn on the mic. Tap again to send the last phrase and stop. Leaving the session or putting Pi in the background stops recording and cancels unsent speech.

The CPU worker loads on first use and exits after three minutes idle. Internal long-speech chunks stay in one message until the pause or manual stop.

If the input already has a draft when you turn on the mic, the first finished phrase goes at the caret and sends together with the draft. If you edit the draft while listening, voice stops instead of sending your edits.

When an automatic voice message contains only text and Pi is working, the plugin stops the current run, waits for it to stop, then sends the message. If stopping or sending fails, the message goes back into the draft. Stop can also return queued messages to their authors' drafts; it does not undo work Pi already did. Drafts with items like files or mentions use Pi's normal send behavior, as do manually sent messages.

To interrupt only on a command, turn on **Use stop phrases** under **Your settings → Preferences → Voice dictation**. While Pi is working, say **wait**, **no**, or **stop** on its own to stop the current run without sending a message. Other dictation goes through the normal Send action. Edit the list under **Stop phrases**, one per line.

The Pi owner can record from a connected device. The device sends 16 kHz mono audio to the Pi server. The server transcribes it without saving audio. Only the text goes to the chat.

The helper is [Mario Zechner’s `pi-speech`](https://github.com/badlogic/pi-roam-voice/tree/73ac44f1bdf9a855eb6e578b295ac4129e87b6ff/speech) (`LICENSE.pi-speech`; [upstream third-party notices](https://github.com/badlogic/pi-roam-voice/blob/73ac44f1bdf9a855eb6e578b295ac4129e87b6ff/THIRD-PARTY-NOTICES.md)). It uses MIT-licensed [Silero VAD](https://github.com/snakers4/silero-vad) and CC BY 4.0 [NVIDIA Parakeet TDT v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3).

## Development

Use Node 26.15.1 or later. The test harness uses Pi Roam 1.11 and applies its transcript patch to the local dependency before tests.

```sh
npm ci
npm run check
npm test
```
