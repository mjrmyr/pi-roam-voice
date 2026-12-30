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

Tap the mic in a chat composer or a Knowledge note, on desktop or mobile. In a note, finished phrases go at the caret without sending a chat message. Speak once the waveform appears. By default, about 1.25 seconds of silence sends the phrase and keeps the mic on. To change it, open **Your settings → Preferences → Voice dictation → Pause before sending**. The change applies the next time you turn on the mic. Tap again to finish the last phrase and stop. Leaving the session, switching away from the Pi window, or hiding the tab stops recording and cancels unsent speech.

The CPU worker loads on first use and exits after three minutes idle. Internal long-speech chunks stay in one message until the pause or manual stop.

In chat, each finished phrase goes at the caret and sends with the current draft, including any text or quotes you added while the mic was on. Turn off **Keep mic on after sending** in **Voice dictation** to stop listening after one dictated chat message. This does not affect dictation in notes or stop phrases.

Under **Your settings → Preferences → Voice dictation → When Pi is working**, choose **Stop and send** (the default) or **Send normally**. **Stop and send** waits for the current run to stop before sending a text-only voice message. If stopping or sending fails, the message goes back into the draft. Stop can also return queued messages to their authors' drafts; it does not undo work Pi already did. **Send normally** works like pressing **Send**, not **Queue**. Drafts with files or mentions and manually sent messages still use the normal send behavior.

**Use stop phrases** is independent of that choice. With it on, say **wait**, **no**, or **stop** on its own while Pi is working to stop the run without sending the phrase, changing the draft, or turning off the mic. When Pi is idle, those words send as normal dictation. Open **Stop phrases** to add or remove phrases.

The Pi owner can record from a connected device. The device sends 16 kHz mono audio to the Pi server. The server transcribes it without saving audio. Only the text is saved.

The helper is [Mario Zechner’s `pi-speech`](https://github.com/badlogic/pi-roam-voice/tree/73ac44f1bdf9a855eb6e578b295ac4129e87b6ff/speech) (`LICENSE.pi-speech`; [upstream third-party notices](https://github.com/badlogic/pi-roam-voice/blob/73ac44f1bdf9a855eb6e578b295ac4129e87b6ff/THIRD-PARTY-NOTICES.md)). It uses MIT-licensed [Silero VAD](https://github.com/snakers4/silero-vad) and CC BY 4.0 [NVIDIA Parakeet TDT v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3).

## Development

Use Node 26.15.1 or later. The test harness uses Pi Roam 1.11 and applies its transcript patch to the local dependency before tests.

```sh
npm ci
npm run check
npm test
```
