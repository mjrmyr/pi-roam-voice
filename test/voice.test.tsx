import assert from "node:assert/strict";
import { it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, PI_WORKSPACE } from "@earendil-works/pi-roam/v1";
import type { MentionWhere } from "@earendil-works/pi-roam/v1/mentions";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { pageStandIns, type StandIn } from "@earendil-works/pi-roam/v1/testing/page";
import { Composer } from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor } from "@testing-library/dom";
import { batchBytes, candidateCapture } from "../candidate-client.ts";
import { Speech } from "../own.ts";
import { SpeechFrames } from "../resample.ts";
import { frameSize, SpeechDetector, sampleRate } from "../speech.ts";
import voice from "../web.tsx";
import { cleanWhisperTranscript, whisperWav } from "../whisper.ts";

const talking = new Float32Array(frameSize).fill(0.1);
const quiet = new Float32Array(frameSize);

it("batches live candidate audio in order and flushes the trailing frames on stop", async () => {
	const controller = new AbortController();
	const calls: [string, number][] = [];
	const text: string[] = [];
	const capture = candidateCapture(
		controller.signal,
		async (command, pcm) => {
			calls.push([command, pcm.length]);
			if (pcm.length) assert.equal(new DataView(pcm.buffer, pcm.byteOffset).getInt16(0, true), 3277);
			return command === "finish" ? ["final words"] : [];
		},
		(phrase) => text.push(phrase),
		assert.fail,
	);
	for (let index = 0; index < 9; index++) capture.append(talking);
	await capture.finish();
	assert.deepEqual(calls, [
		["begin", 0],
		["push", batchBytes],
		["finish", frameSize * 2],
	]);
	assert.deepEqual(text, ["final words"]);
	controller.abort();
	assert.deepEqual(calls.at(-1), ["cancel", 0]);
});

it("ignores idle silence, keeps long speech together and flushes manual stop once", () => {
	const finals: boolean[] = [];
	const detector = new SpeechDetector((pcm, final) => {
		assert.ok(pcm.length <= 480000);
		if (final !== "preview") finals.push(final === "final");
	});
	for (let index = 0; index < 100; index++) detector.append(quiet);
	assert.deepEqual(finals, []);
	for (let index = 0; index < 500; index++) detector.append(talking);
	assert.deepEqual(finals, [false]);
	detector.finish();
	detector.finish();
	assert.deepEqual(finals, [false, true]);
});

it("does not transcribe low background noise or isolated bumps", () => {
	const updates: string[] = [];
	const detector = new SpeechDetector((_pcm, kind) => updates.push(kind));
	const background = new Float32Array(frameSize).fill(0.008);
	for (let frame = 0; frame < 100; frame++) detector.append(background);
	for (let frame = 0; frame < 500; frame++) detector.append(frame % 10 < 2 ? talking : background);
	for (let frame = 0; frame < 63; frame++) detector.append(background);
	detector.finish();
	assert.deepEqual(updates, []);
});

it("ignores a loud burst shorter than a quarter second, even on manual stop", () => {
	const updates: string[] = [];
	const detector = new SpeechDetector((_pcm, kind) => updates.push(kind));
	for (let frame = 0; frame < 7; frame++) detector.append(talking);
	for (let frame = 0; frame < 63; frame++) detector.append(quiet);
	for (let frame = 0; frame < 7; frame++) detector.append(talking);
	detector.finish();
	assert.deepEqual(updates, []);
});

it("recognizes short, soft speech and still waits two seconds before sending", () => {
	const updates: string[] = [];
	const detector = new SpeechDetector((_pcm, kind) => updates.push(kind));
	const softSpeech = new Float32Array(frameSize).fill(0.018);
	const background = new Float32Array(frameSize).fill(0.008);
	for (let frame = 0; frame < 100; frame++) detector.append(background);
	for (let frame = 0; frame < 8; frame++) detector.append(softSpeech);
	for (let frame = 0; frame < 62; frame++) detector.append(background);
	assert.deepEqual(updates, ["preview"]);
	detector.append(background);
	assert.deepEqual(updates, ["preview", "final"]);
});

it("converts device-rate audio to continuous 16 kHz frames across input buffers", () => {
	for (const inputRate of [44100, 48000]) {
		const recorded: number[] = [];
		const frames = new SpeechFrames(inputRate, (frame) => recorded.push(...frame));
		const input = Float32Array.from({ length: inputRate }, (_, index) =>
			Math.sin((2 * Math.PI * 1000 * (index + 0.5)) / inputRate),
		);
		for (let offset = 0; offset < input.length; offset += 2048) frames.append(input.subarray(offset, offset + 2048));
		assert.equal(recorded.length, Math.floor(sampleRate / frameSize) * frameSize);
		for (const [index, sample] of recorded.entries()) {
			const expected = Math.sin((2 * Math.PI * 1000 * (index + 0.5)) / sampleRate);
			assert.ok(Math.abs(sample - expected) < 0.02);
		}
	}
});

it("wraps 16 kHz mono PCM as a WAV without changing its samples", () => {
	const pcm = Uint8Array.of(0x01, 0x02, 0x03, 0x04);
	const wav = whisperWav(pcm);
	assert.equal(wav.toString("ascii", 0, 4), "RIFF");
	assert.equal(wav.readUInt32LE(4), wav.length - 8);
	assert.equal(wav.toString("ascii", 8, 16), "WAVEfmt ");
	assert.equal(wav.readUInt16LE(20), 1);
	assert.equal(wav.readUInt16LE(22), 1);
	assert.equal(wav.readUInt32LE(24), 16000);
	assert.equal(wav.readUInt16LE(34), 16);
	assert.equal(wav.readUInt32LE(40), pcm.length);
	assert.deepEqual(wav.subarray(44), Buffer.from(pcm));
	assert.throws(() => whisperWav(Uint8Array.of(1)), /Expected 16-bit mono audio/);
});

it("filters known Whisper noise markers and standalone fillers without dropping dictated words", () => {
	for (const noise of [
		"[BLANK_AUDIO]",
		"(coughing)\n[Silence]",
		"[NO_SPEECH]",
		"Mm-hmm.",
		"(coughs) Mhm!",
		"[Bell]",
		"*snoring*",
		"(air whooshing)",
	])
		assert.equal(cleanWhisperTranscript(noise), "");
	assert.equal(
		cleanWhisperTranscript("  Please [BLANK_AUDIO]\n continue (coughs) today.  "),
		"Please continue today.",
	);
	assert.equal(
		cleanWhisperTranscript("Mm-hmm, send yes. Keep [draft] (for tomorrow)."),
		"Mm-hmm, send yes. Keep [draft] (for tomorrow).",
	);
	assert.equal(
		cleanWhisperTranscript("Yes. I heard a bell. Keep *this* word."),
		"Yes. I heard a bell. Keep *this* word.",
	);
});

const session = ids.session("session");
it("keeps listening only in the session created by the first voice message", () =>
	testVoiceMessages({ workspace: PI_WORKSPACE }));
it("sends voice messages in an existing session", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }));

it("stops a busy run before sending finalized dictation, without changing typed sends", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "interrupt"));

it("keeps the dictation in the draft if interrupting fails", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "refused"));

it("leaves the mic in the phone composer", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "phone"));

it("inserts dictation at the caret of an existing draft without sending it", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "draft"));

it("shows when a browser grants permission but delivers no audio", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "no-audio"));

it("loads the worklet during the permission prompt and stops when backgrounded", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "permission"));

it("clears a stale preview without sending when the final transcript is only filler", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "filler"));

async function testVoiceMessages(
	where: MentionWhere,
	mode: "send" | "draft" | "filler" | "no-audio" | "permission" | "phone" | "interrupt" | "refused" = "send",
) {
	const messages: unknown[] = [];
	let transcription = 0;
	const interrupt = mode === "interrupt" || mode === "refused";
	const calls: string[] = [];
	const { promise: stopping, resolve: stoppedRun } = Promise.withResolvers<void>();
	const fresh = where.session === undefined;
	const agentConversation: StandIn = {
		session,
		serve(host) {
			host.serve(
				AgentConversation,
				() => ({
					view: () => constant({ docs: { "pi.live": interrupt ? { run: {} } : {} } }),
					returned: () => constant([]),
					compact: async () => null,
					cancelCompaction: async () => null,
					entries: async () => {
						throw new Error("Unexpected entries request");
					},
					image: async () => {
						throw new Error("Unexpected image request");
					},
					withdraw: async () => "gone",
					take: async () => false,
					abort: async () => {
						calls.push("stop");
						await stopping;
						if (mode === "refused") throw new Error("Stop refused");
						return null;
					},
					submit: async ({ parts, whenBusy, to }) => {
						calls.push("send");
						assert.equal(whenBusy, "steer");
						assert.equal(to, "agent");
						messages.push(parts);
						return null;
					},
				}),
				{ admit: () => constant(allow({ granted: ["read", "send", "stop"] })) },
			);
		},
	};
	const page = await pageStandIns(
		{
			viewport: mode === "phone" ? { width: 390, height: 844, phone: true } : undefined,
			as: { person: ids.person("owner"), name: "Owner", owner: true },
			tree: {
				workspace: PI_WORKSPACE,
				kind: ids.kind("pi.pi"),
				name: "Pi",
				children: [{ workspace: session, kind: ids.kind("pi.sessions.session"), name: "New session" }],
			},
			builtIns: ["things", "transcript", "mentions", "preferences", "files"],
			facets: [{ name: "mjrmyr.voice", facet: voice }],
			serve: [
				...(fresh ? [] : [agentConversation]),
				{
					serve(host) {
						host.serve(
							Speech,
							() => ({
								transcribe: async () => {
									transcription++;
									return mode === "filler" && transcription > 1
										? cleanWhisperTranscript("[BLANK_AUDIO] Mm-hmm.")
										: `Phrase ${transcription}`;
								},
							}),
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
		},
		context,
	);
	try {
		function show(target: MentionWhere) {
			page.render(
				<Composer
					key={target.workspace}
					draft={target.workspace}
					send={async (parts, _how, _context, handOver) => {
						messages.push(parts);
						if (!target.session) handOver?.(session);
					}}
					where={target}
				/>,
			);
		}
		show(where);
		let button = await page.screen.findByRole("button", { name: /Start listening/ });
		if (mode === "phone") assert.equal(page.screen.queryByRole("button", { name: "More" }), null);
		const prototype = Object.getPrototypeOf(button) as HTMLButtonElement;
		Object.defineProperty(prototype, "getClientRects", { value: () => [{}], configurable: true });
		let stopped = false;
		let workletLoading = false;
		const processor = { onaudioprocess: undefined as undefined | ((event: unknown) => void), connect() {} };
		const nativeRate = 48000;
		class AudioInput {
			readonly sampleRate = nativeRate;
			readonly state = "running";
			readonly audioWorklet =
				mode === "permission"
					? {
							async addModule() {
								workletLoading = true;
								throw new Error("Test the fallback");
							},
						}
					: undefined;
			constructor(...options: unknown[]) {
				assert.equal(options.length, 0);
			}
			async resume() {}
			close() {}
			createMediaStreamSource() {
				return { connect: () => processor };
			}
			createScriptProcessor() {
				return processor;
			}
		}
		Object.defineProperty(globalThis, "AudioContext", { value: AudioInput, configurable: true });
		function setHidden(hidden: boolean) {
			Object.defineProperty(document, "hidden", { value: hidden, configurable: true });
			document.dispatchEvent(new Event("visibilitychange"));
		}
		let permissionOpened = false;
		let grantPermission: () => void = () => {};
		const permission = new Promise<void>((grant) => {
			grantPermission = grant;
		});
		Object.defineProperty(navigator, "mediaDevices", {
			value: {
				getUserMedia: async () => {
					if (mode === "permission") {
						setHidden(true);
						permissionOpened = true;
						await permission;
					}
					return {
						getTracks: () => [
							{
								stop() {
									stopped = true;
								},
							},
						],
						getAudioTracks: () => [],
					};
				},
			},
			configurable: true,
		});
		await waitFor(() => assert.ok(!button.hasAttribute("disabled")));
		const input = page.screen.getByRole("textbox");
		if (mode === "draft") {
			await page.user.type(input, "Before after");
			const text = input.querySelector("[data-composer-text]")?.firstChild ?? input.firstChild;
			assert.equal(text?.nodeType, Node.TEXT_NODE);
			document.getSelection()?.collapse(text, 7);
			document.dispatchEvent(new Event("selectionchange"));
		}
		function feed(frame: Float32Array, count: number) {
			const nativeFrame = new Float32Array((frame.length * nativeRate) / sampleRate).fill(frame[0]);
			for (let index = 0; index < count; index++)
				processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => nativeFrame } });
		}
		button.click();
		await page.screen.findByRole("button", { name: "Cancel microphone startup" });
		assert.ok(!page.screen.queryByText("Starting mic…"));
		assert.equal(button.querySelector("i"), null);
		if (mode === "permission") {
			await waitFor(() => assert.ok(permissionOpened));
			assert.equal(workletLoading, true);
			assert.equal(stopped, false);
			setHidden(false);
			grantPermission();
			await waitFor(() => assert.ok(processor.onaudioprocess));
			assert.ok(!page.screen.queryByText("Starting mic…"));
			feed(quiet, 1);
			await page.screen.findByRole("button", { name: /Stop listening and send/ });
			setHidden(true);
			await waitFor(() =>
				assert.match(page.screen.getByRole("alert").textContent ?? "", /went into the background/),
			);
			assert.equal(stopped, true);
			assert.deepEqual(messages, []);
			return;
		}
		await waitFor(() => assert.ok(processor.onaudioprocess));
		if (mode === "no-audio") {
			const alert = await page.screen.findByRole("alert", {}, { timeout: 6000 });
			assert.match(alert.textContent ?? "", /browser sent no audio/);
			assert.equal(stopped, true);
			assert.deepEqual(messages, []);
			return;
		}
		feed(quiet, 1);
		await page.screen.findByRole("button", { name: /Stop listening|Stop dictating/ });
		assert.ok(button.querySelector("i"));
		if (mode === "filler") {
			feed(talking, 25);
			await waitFor(() => assert.equal(input.textContent, "Phrase 1"));
			feed(talking, 10);
			feed(quiet, 63);
			await waitFor(() => assert.equal(input.textContent, ""));
			assert.deepEqual(messages, []);
			assert.ok(!page.screen.queryByRole("alert"));
			assert.equal(button.getAttribute("aria-pressed"), "true");
			return;
		}
		if (mode === "draft") {
			feed(talking, 25);
			feed(quiet, 63);
			await waitFor(() => assert.equal(input.textContent, "Before Phrase 1 after"));
			assert.deepEqual(messages, []);
			feed(talking, 20);
			button.click();
			await waitFor(() => assert.equal(input.textContent, "Before Phrase 1 Phrase 2 after"));
			assert.deepEqual(messages, []);
			assert.deepEqual(page.errors, []);
			return;
		}
		if (interrupt) {
			feed(talking, 25);
			await waitFor(() => assert.equal(input.textContent, "Phrase 1"));
			assert.deepEqual(calls, [], "a preview must not interrupt");
			if (mode === "refused") button.click();
			else feed(quiet, 63);
			await waitFor(() => assert.deepEqual(calls, ["stop"]));
			assert.deepEqual(messages, [], "send must wait for Stop to settle");
			assert.equal(input.textContent, "");
			await page.user.type(input, "Typed");
			stoppedRun();
			if (mode === "refused") {
				await page.screen.findByRole("alert");
				assert.match(input.textContent ?? "", /^Phrase 2\s*Typed$/);
				assert.deepEqual(calls, ["stop"]);
				assert.deepEqual(messages, []);
				return;
			}
			await waitFor(() => assert.deepEqual(messages, [["Phrase 2"]]));
			assert.deepEqual(calls, ["stop", "send"]);
			assert.equal(input.textContent, "Typed", "dictation must not send or erase later draft edits");
			await page.user.type(input, "{Enter}");
			await waitFor(() => assert.deepEqual(messages, [["Phrase 2"], ["Typed"]]));
			assert.deepEqual(calls, ["stop", "send"], "text sends use the normal composer");
			assert.deepEqual(page.errors, []);
			return;
		}
		for (let phrase = 1; phrase <= 2; phrase++) {
			feed(talking, 25);
			const wave = button.querySelector("span[aria-hidden=true]");
			const bar = wave?.querySelector("i");
			assert.ok(bar && Number.parseFloat(bar.style.height) > 10);
			await waitFor(() => assert.equal(page.screen.getByRole("textbox").textContent, `Phrase ${phrase * 2 - 1}`));
			feed(quiet, 62);
			assert.equal(bar?.style.height, "3px");
			await waitFor(() => assert.equal(page.screen.getByRole("textbox").textContent, `Phrase ${phrase * 2}`));
			assert.equal(messages.length, phrase - 1);
			feed(quiet, 1);
			await waitFor(() => assert.equal(messages.length, phrase));
			if (fresh && phrase === 1) {
				const unrelated = ids.session("unrelated");
				show({ workspace: unrelated, session: unrelated, conversation: ids.conversation("1") });
				const unrelatedMic = await page.screen.findByRole("button", { name: /Start listening/ });
				await waitFor(() => assert.ok(!unrelatedMic.hasAttribute("disabled")));
				assert.equal(unrelatedMic.getAttribute("aria-pressed"), "false");
				processor.onaudioprocess = undefined;
				show({ workspace: session, session, conversation: ids.conversation("1") });
				await page.screen.findByRole("button", { name: "Cancel microphone startup" });
				await waitFor(() => assert.ok(processor.onaudioprocess));
				feed(quiet, 1);
				button = await page.screen.findByRole("button", { name: /Stop listening/ });
			}
			assert.equal(button.getAttribute("aria-pressed"), "true");
		}
		feed(talking, 20);
		button.click();
		await waitFor(() => assert.equal(button.getAttribute("aria-pressed"), "false"));
		assert.equal(stopped, true);
		assert.deepEqual(messages, [["Phrase 2"], ["Phrase 4"], ["Phrase 5"]]);
		assert.deepEqual(page.errors, []);
	} finally {
		stoppedRun();
		Reflect.deleteProperty(document, "hidden");
		Reflect.deleteProperty(globalThis, "AudioContext");
		await page.close(context);
	}
}
