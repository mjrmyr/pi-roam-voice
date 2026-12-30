import assert from "node:assert/strict";
import { it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, PI_WORKSPACE } from "@earendil-works/pi-roam/v1";
import type { MentionWhere } from "@earendil-works/pi-roam/v1/mentions";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { pageStandIns, type StandIn } from "@earendil-works/pi-roam/v1/testing/page";
import { Composer, type ComposerHandle } from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor } from "@testing-library/dom";
import { createRef } from "react";
import { batchBytes, voiceCapture } from "../audio-client.ts";
import { WhenPiIsWorking } from "../busy-dictation.ts";
import { VoiceDictation } from "../contract.web.ts";
import { KeepMicOnAfterSending } from "../keep-mic-on.ts";
import { LocalSpeech } from "../own.ts";
import { PauseBeforeSending } from "../pause.ts";
import { SpeechFrames } from "../resample.ts";
import { frameSize, sampleRate } from "../speech.ts";
import { downloadOf } from "../speech-executables.ts";
import { matchesStopPhrase, StopPhrases, UseStopPhrases } from "../stop-phrases.ts";
import { cleanTranscript } from "../transcript.ts";
import voice from "../web.tsx";

const talking = new Float32Array(frameSize).fill(0.1);
const quiet = new Float32Array(frameSize);

it("pins a speech helper for every supported host", () => {
	for (const os of ["darwin", "linux"])
		for (const arch of ["arm64", "x64"]) {
			const release = downloadOf(`pi-speech-${os}-${arch}`);
			assert.ok(release?.size);
			assert.match(release.sha256, /^[a-f0-9]{64}$/);
		}
	assert.equal(downloadOf("pi-speech-win32-x64"), undefined);
});

it("batches live microphone audio in order and flushes the trailing frames on stop", async () => {
	const controller = new AbortController();
	const calls: [string, number][] = [];
	const text: string[] = [];
	const capture = voiceCapture(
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

it("filters known noise markers and standalone fillers without dropping dictated words", () => {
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
		assert.equal(cleanTranscript(noise), "");
	assert.equal(cleanTranscript("  Please [BLANK_AUDIO]\n continue (coughs) today.  "), "Please continue today.");
	assert.equal(
		cleanTranscript("Mm-hmm, send yes. Keep [draft] (for tomorrow)."),
		"Mm-hmm, send yes. Keep [draft] (for tomorrow).",
	);
	assert.equal(cleanTranscript("Yeah."), "Yeah.");
	assert.equal(cleanTranscript("Yes."), "Yes.");
	assert.equal(cleanTranscript("Yes. I heard a bell. Keep *this* word."), "Yes. I heard a bell. Keep *this* word.");
});

it("matches whole stop phrases regardless of punctuation or case", () => {
	for (const phrase of ["Wait!", "NO.", " stop "]) assert.ok(matchesStopPhrase(phrase, StopPhrases.default));
	assert.ok(matchesStopPhrase("PI, HOLD ON!", ["Pi hold on"]));
	assert.equal(matchesStopPhrase("Wait for the tests", StopPhrases.default), false);
	assert.equal(matchesStopPhrase("Stop", ["Pi hold on"]), false);
});

const session = ids.session("session");
it("uses the same microphone for notes without sending a chat message", () =>
	testVoiceMessages({ workspace: session }, "note", false));

it("uses normal Send in a busy chat when stop phrases are on and the dictation is a sentence", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "steer"));
it("sends a would-be stop phrase normally in a busy chat when stop phrases are off", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "steer-without-commands"));
it("can stop and send ordinary dictation with stop phrases on", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "interrupt-with-commands"));
it("stops a busy agent on a default stop phrase without sending or changing the draft", () =>
	testVoiceMessages(
		{ workspace: session, session, conversation: ids.conversation("1") },
		"default-stop-phrase",
		false,
	));
it("stops a busy agent on a custom stop phrase", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "custom-stop-phrase"));
it("sends no as a normal reply when the agent is idle", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "idle-stop-phrase"));
it("stops recording when leaving the session for a new chat", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "leave"));
it("sends voice messages in an existing session", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }));
it("sends voice messages from a new chat's composer", () => testVoiceMessages({ workspace: PI_WORKSPACE }));

it("releases the mic after sending the first dictated message when keep mic on is off", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "send", false));

it("waits for stop and send to finish before releasing the mic", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "interrupt", false));

it("uses the saved silence period when starting dictation", () =>
	testVoiceMessages({ workspace: PI_WORKSPACE }, "long-pause"));

it("stops a busy run before sending finalized dictation, without changing typed sends", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "interrupt"));

it("restores the combined message to the draft if interrupting fails", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "refused"));

it("leaves the mic in the phone composer", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "phone"));

it("auto-sends dictation at the caret of an existing draft", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "draft"));

it("sends a long paste with the dictation through the composer", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "paste"));

it("sends a quote added while the mic is on and keeps listening", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "quote"));

it("shows when a browser grants permission but delivers no audio", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "no-audio"));

it("loads the worklet during the permission prompt and stops when backgrounded", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "permission"));

it("keeps recording inside a widget and stops when the whole Pi window loses focus", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "window-blur"));

it("keeps recording when a focused widget frame is replaced", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "widget-update"));

it("does not write or send filler", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "filler"));

it("requires confirmation for the one-time voice setup and does not start the mic", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "setup"));

async function testVoiceMessages(
	where: MentionWhere,
	mode:
		| "note"
		| "send"
		| "leave"
		| "long-pause"
		| "draft"
		| "quote"
		| "paste"
		| "filler"
		| "no-audio"
		| "permission"
		| "window-blur"
		| "widget-update"
		| "phone"
		| "steer"
		| "steer-without-commands"
		| "interrupt-with-commands"
		| "default-stop-phrase"
		| "custom-stop-phrase"
		| "idle-stop-phrase"
		| "interrupt"
		| "refused"
		| "setup" = "send",
	keepMicOn = true,
) {
	const messages: unknown[] = [];
	const note: string[] = [];
	let transcription = 0;
	let setupCalls = 0;
	let setupPolls = 0;
	let audioCalls = 0;
	let quietFrames = 0;
	let voiced = false;
	const interrupt = mode === "interrupt" || mode === "interrupt-with-commands" || mode === "refused";
	const steer = mode === "steer" || mode === "steer-without-commands";
	const command = mode === "default-stop-phrase" || mode === "custom-stop-phrase";
	const stopPhrasesEnabled =
		command || mode === "steer" || mode === "interrupt-with-commands" || mode === "idle-stop-phrase";
	const usesComposerSend = steer || mode === "idle-stop-phrase";
	const busy = interrupt || command || steer;
	const dictated =
		mode === "steer"
			? "Wait for the tests."
			: mode === "default-stop-phrase" || mode === "idle-stop-phrase" || mode === "steer-without-commands"
				? "No."
				: mode === "custom-stop-phrase"
					? "Pi, hold on!"
					: undefined;
	const calls: string[] = [];
	const { promise: stopping, resolve: stoppedRun } = Promise.withResolvers<void>();
	const expectedPauseSeconds = mode === "long-pause" ? 2.5 : PauseBeforeSending.default;
	const speechEndFrames = Math.ceil((expectedPauseSeconds * sampleRate) / frameSize);
	const agentConversation: StandIn = {
		session,
		serve(host) {
			host.serve(
				AgentConversation,
				() => ({
					view: () => constant({ docs: { "pi.live": busy ? { run: {} } : {} } }),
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
			preferences: [
				[PauseBeforeSending, expectedPauseSeconds],
				...(keepMicOn ? [] : [[KeepMicOnAfterSending, false] as const]),
				[UseStopPhrases, stopPhrasesEnabled],
				...(steer || mode === "custom-stop-phrase" ? [[WhenPiIsWorking, "send-normally"] as const] : []),
				[StopPhrases, mode === "custom-stop-phrase" ? ["Pi hold on"] : StopPhrases.default],
			],
			tree: {
				workspace: PI_WORKSPACE,
				kind: ids.kind("pi.pi"),
				name: "Pi",
				children: [{ workspace: session, kind: ids.kind("pi.sessions.session"), name: "New session" }],
			},
			builtIns: ["things", "transcript", "mentions", "preferences", "files"],
			facets: [{ name: "mjrmyr.pi-roam-voice", facet: voice }],
			serve: [
				agentConversation,
				{
					serve(host) {
						host.serve(
							LocalSpeech,
							() => ({
								status: async () => ({
									phase:
										mode !== "setup"
											? "ready"
											: !setupCalls
												? "needed"
												: setupPolls++ > 0
													? "ready"
													: "installing",
									message: "",
								}),
								setup: async () => {
									setupCalls++;
									return { phase: "installing", message: "Downloading and checking voice models…" };
								},
								audio: async (request) => {
									const { command, pcm } = request;
									if (command === "begin") assert.equal(request.pauseSeconds, expectedPauseSeconds);
									audioCalls++;
									const texts: string[] = [];
									const final = () => {
										if (!voiced) return;
										voiced = false;
										quietFrames = 0;
										transcription++;
										if (mode !== "filler") texts.push(dictated ?? `Phrase ${transcription}`);
									};
									if (command === "begin" || command === "cancel") {
										quietFrames = 0;
										voiced = false;
										return texts;
									}
									const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
									for (let offset = 0; offset < pcm.length; offset += frameSize * 2) {
										if (view.getInt16(offset, true)) {
											voiced = true;
											quietFrames = 0;
										} else if (voiced && ++quietFrames >= speechEndFrames) final();
									}
									if (command === "finish") final();
									return texts;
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
		const composer = createRef<ComposerHandle>();
		function show(target: MentionWhere) {
			if (mode === "note") {
				page.render(
					<VoiceDictation
						target="note"
						onPhrase={(text) => {
							note.push(text);
						}}
					/>,
				);
				return;
			}
			page.render(
				<Composer
					ref={composer}
					key={target.workspace}
					draft={target.workspace}
					send={async (parts, how) => {
						if (usesComposerSend) {
							assert.deepEqual(how, { whenBusy: "steer", to: "agent" });
							calls.push("composer send");
						}
						messages.push(parts);
					}}
					where={target}
				/>,
			);
		}
		show(where);
		if (mode === "setup") {
			const setup = await page.screen.findByRole("button", { name: "Set up local voice" });
			assert.equal(setupCalls, 0);
			setup.click();
			const install = await page.screen.findByRole("button", { name: "Install voice models" });
			assert.equal(setupCalls, 0);
			install.click();
			await page.screen.findByRole("button", { name: /Start listening/ });
			assert.equal(setupCalls, 1);
			assert.equal(audioCalls, 0);
			return;
		}
		const button = await page.screen.findByRole("button", {
			name: mode === "note" ? "Dictate into note" : /Start listening/,
		});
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
		let piFocused = true;
		Object.defineProperty(document, "hasFocus", { value: () => piFocused, configurable: true });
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
		function feed(frame: Float32Array, count: number) {
			const nativeFrame = new Float32Array((frame.length * nativeRate) / sampleRate).fill(frame[0]);
			for (let index = 0; index < count; index++)
				processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => nativeFrame } });
		}
		if (mode === "note") {
			button.click();
			await waitFor(() => assert.ok(processor.onaudioprocess));
			feed(quiet, 1);
			await page.screen.findByRole("button", { name: "Stop dictation" });
			assert.ok(button.querySelector("i"));
			feed(talking, 25);
			feed(quiet, 71);
			await waitFor(() => assert.deepEqual(note, ["Phrase 1"]));
			feed(talking, 20);
			button.click();
			await waitFor(() => assert.deepEqual(note, ["Phrase 1", "Phrase 2"]));
			await page.screen.findByRole("button", { name: "Dictate into note" });
			assert.deepEqual(messages, []);
			assert.equal(stopped, true);
			return;
		}
		const input = page.screen.getByRole("textbox");
		if (mode === "draft" || interrupt || command) {
			await page.user.type(input, "Before after");
			const text = input.querySelector("[data-composer-text]")?.firstChild ?? input.firstChild;
			assert.equal(text?.nodeType, Node.TEXT_NODE);
			document.getSelection()?.collapse(text, 7);
			document.dispatchEvent(new Event("selectionchange"));
		}
		const pastedText = Array.from({ length: 11 }, (_, index) => `Line ${index + 1}`).join("\n");
		if (mode === "paste") {
			await page.user.click(input);
			await page.user.paste(pastedText);
			assert.notEqual(input.textContent, pastedText);
			assert.ok(input.textContent);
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
		await page.screen.findByRole("button", { name: "Stop listening and send" });
		assert.ok(button.querySelector("i"));
		if (mode === "window-blur" || mode === "widget-update") {
			assert.equal(document.hidden, false);
			const widget = document.createElement("iframe");
			widget.dataset.htmlWidgetsFrame = "1";
			document.body.append(widget);
			widget.focus();
			assert.ok(document.activeElement === widget);
			window.dispatchEvent(new Event("blur"));
			assert.equal(stopped, false, "a widget taking focus must not stop recording");
			if (mode === "widget-update") {
				widget.replaceWith(widget.cloneNode());
				piFocused = false;
				button.addEventListener(
					"focus",
					() => {
						piFocused = true;
					},
					{ once: true },
				);
				await waitFor(() => assert.ok(document.activeElement === button));
			}
			feed(talking, 25);
			feed(quiet, speechEndFrames + 8);
			await waitFor(() => assert.deepEqual(messages, [["Phrase 1"]]));
			feed(talking, 25);
			piFocused = false;
			await page.screen.findByRole("button", { name: /Start listening/ });
			assert.equal(stopped, true, "leaving Pi must release the mic even without another blur event");
			assert.deepEqual(messages, [["Phrase 1"]]);
			return;
		}
		if (mode === "filler") {
			feed(talking, 25);
			feed(quiet, 71);
			await waitFor(() => assert.equal(transcription, 1));
			assert.equal(input.textContent, "");
			assert.deepEqual(messages, []);
			assert.ok(!page.screen.queryByRole("alert"));
			assert.equal(button.getAttribute("aria-pressed"), "true");
			return;
		}
		if (mode === "draft") {
			feed(talking, 25);
			feed(quiet, 71);
			await waitFor(() => assert.deepEqual(messages, [["Before Phrase 1 after"]]));
			assert.equal(input.textContent, "");
			assert.equal(button.getAttribute("aria-pressed"), "true");
			feed(talking, 20);
			button.click();
			await waitFor(() => assert.deepEqual(messages, [["Before Phrase 1 after"], ["Phrase 2"]]));
			await waitFor(() => assert.equal(button.getAttribute("aria-pressed"), "false"));
			assert.deepEqual(page.errors, []);
			return;
		}
		if (mode === "paste") {
			feed(talking, 25);
			feed(quiet, 71);
			await waitFor(() => assert.deepEqual(messages, [[`${pastedText} Phrase 1`]]));
			assert.equal(input.textContent, "");
			assert.deepEqual(page.errors, []);
			return;
		}
		if (mode === "quote") {
			assert.ok(composer.current);
			composer.current.insert("> Quoted reply\n\n");
			feed(talking, 25);
			feed(quiet, 71);
			await waitFor(() => assert.deepEqual(messages, [["> Quoted reply\n\nPhrase 1"]]));
			assert.equal(button.getAttribute("aria-pressed"), "true");
			feed(talking, 25);
			feed(quiet, 71);
			await waitFor(() => assert.deepEqual(messages, [["> Quoted reply\n\nPhrase 1"], ["Phrase 2"]]));
			return;
		}
		if (command || usesComposerSend) {
			feed(talking, 25);
			await waitFor(() => assert.ok(audioCalls >= 3));
			assert.deepEqual(calls, [], "no stop before the phrase is finalized");
			feed(quiet, speechEndFrames + 8);
			if (command) {
				await waitFor(() => assert.deepEqual(calls, ["stop"]));
				stoppedRun();
				assert.deepEqual(messages, []);
				assert.equal(input.textContent, "Before after");
				assert.equal(button.getAttribute("aria-pressed"), "true");
				assert.equal(stopped, false);
			} else {
				await waitFor(() => assert.deepEqual(messages, [[dictated]]));
				assert.deepEqual(calls, ["composer send"]);
			}
			return;
		}
		if (interrupt) {
			feed(talking, 25);
			await waitFor(() => assert.ok(audioCalls >= 3));
			assert.equal(input.textContent, "Before after");
			assert.deepEqual(calls, [], "audio before the final endpoint must not interrupt");
			if (mode === "refused") button.click();
			else feed(quiet, 71);
			await waitFor(() => assert.deepEqual(calls, ["stop"]));
			assert.deepEqual(messages, [], "send must wait for Stop to settle");
			if (mode !== "refused") assert.equal(stopped, false);
			assert.equal(input.textContent, "");
			await page.user.type(input, "Typed");
			stoppedRun();
			if (mode === "refused") {
				await page.screen.findByRole("alert");
				assert.match(input.textContent ?? "", /^Before Phrase 1 after\s*Typed$/);
				assert.deepEqual(calls, ["stop"]);
				assert.deepEqual(messages, []);
				return;
			}
			await waitFor(() => assert.deepEqual(messages, [["Before Phrase 1 after"]]));
			assert.deepEqual(calls, ["stop", "send"]);
			if (!keepMicOn) {
				await page.screen.findByRole("button", { name: /Start listening/ });
				assert.equal(stopped, true);
			}
			assert.equal(input.textContent, "Typed", "dictation must not send or erase later draft edits");
			await page.user.type(input, "{Enter}");
			await waitFor(() => assert.deepEqual(messages, [["Before Phrase 1 after"], ["Typed"]]));
			assert.deepEqual(calls, ["stop", "send"], "text sends use the normal composer");
			assert.deepEqual(page.errors, []);
			return;
		}
		if (!keepMicOn) {
			feed(talking, 25);
			feed(quiet, speechEndFrames + 8);
			await waitFor(() => assert.deepEqual(messages, [["Phrase 1"]]));
			await page.screen.findByRole("button", { name: /Start listening/ });
			assert.equal(stopped, true);
			assert.equal(processor.onaudioprocess, null);
			return;
		}
		for (let phrase = 1; phrase <= 2; phrase++) {
			feed(talking, 25);
			const wave = button.querySelector("span[aria-hidden=true]");
			const bar = wave?.querySelector("i");
			assert.ok(bar && Number.parseFloat(bar.style.height) > 10);
			assert.equal(input.textContent, "");
			feed(quiet, speechEndFrames - 1);
			assert.equal(bar.style.height, "3px");
			assert.equal(messages.length, phrase - 1);
			feed(quiet, 9);
			await waitFor(() => assert.equal(messages.length, phrase));
			if (mode === "leave") {
				feed(talking, 20);
				show({ workspace: PI_WORKSPACE });
				await waitFor(() => assert.equal(stopped, true));
				const newChatMic = await page.screen.findByRole("button", { name: /Start listening/ });
				assert.equal(newChatMic.getAttribute("aria-pressed"), "false");
				show(where);
				const mic = await page.screen.findByRole("button", { name: /Start listening/ });
				assert.equal(mic.getAttribute("aria-pressed"), "false");
				assert.deepEqual(messages, [["Phrase 1"]]);
				return;
			}
			assert.equal(button.getAttribute("aria-pressed"), "true");
		}
		feed(talking, 20);
		button.click();
		await waitFor(() => assert.equal(button.getAttribute("aria-pressed"), "false"));
		assert.equal(stopped, true);
		assert.deepEqual(messages, [["Phrase 1"], ["Phrase 2"], ["Phrase 3"]]);
		assert.deepEqual(page.errors, []);
	} finally {
		stoppedRun();
		Reflect.deleteProperty(document, "hidden");
		Reflect.deleteProperty(document, "hasFocus");
		Reflect.deleteProperty(globalThis, "AudioContext");
		await page.close(context);
	}
}
