import assert from "node:assert/strict";
import { it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, defineFacet, PI_WORKSPACE } from "@earendil-works/pi-roam/v1";
import type { MentionWhere } from "@earendil-works/pi-roam/v1/mentions";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { pageStandIns, type StandIn } from "@earendil-works/pi-roam/v1/testing/page";
import { Components, componentOf } from "@earendil-works/pi-roam/v1/web";
import { TitleBarItem } from "@earendil-works/pi-roam/v1/web/chrome";
import { Composer } from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor } from "@testing-library/dom";
import { batchBytes, voiceCapture } from "../audio-client.ts";
import { LocalSpeech } from "../own.ts";
import { SpeechFrames } from "../resample.ts";
import { frameSize, sampleRate, speechEndPauseSeconds } from "../speech.ts";
import { downloadOf } from "../speech-executables.ts";
import { cleanTranscript } from "../transcript.ts";
import { UtteranceHooks } from "../utterance-routing.ts";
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
		() => undefined,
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
		"Mmm…",
		"Yeah.",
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
	assert.equal(cleanTranscript("Yeah, let's keep going."), "Yeah, let's keep going.");
	assert.equal(cleanTranscript("Yes."), "Yes.");
	assert.equal(cleanTranscript("Yes. I heard a bell. Keep *this* word."), "Yes. I heard a bell. Keep *this* word.");
});

const session = ids.session("session");
it("keeps listening only in the session created by the first voice message", () =>
	testVoiceMessages({ workspace: PI_WORKSPACE }));
it("sends voice messages in an existing session", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }));

it("stops a busy run before sending finalized dictation, without changing typed sends", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "interrupt"));

it("restores the combined message to the draft if interrupting fails", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "refused"));

it("offers the same top-bar microphone on phones", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "phone"));

it("routes finalized speech before sending it", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "route"));

it("sends the next phrase to the new chat after quiet background noise in the old chat", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "switch-after-noise"));

it("sends a phrase still processing to its original chat and the next phrase to the new chat", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "switch-during-processing"));

it("auto-sends dictation at the caret of an existing draft without routing that draft", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "draft"));

it("sends a long paste with the dictation through the composer", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "paste"));

it("does not auto-send edits made after voice starts", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "edited"));

it("shows when a browser grants permission but delivers no audio", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "no-audio"));

it("loads the worklet during the permission prompt and stops when backgrounded", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "permission"));

it("does not write or send filler", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "filler"));

it("requires confirmation for the one-time voice setup and does not start the mic", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }, "setup"));

async function testVoiceMessages(
	where: MentionWhere,
	mode:
		| "send"
		| "route"
		| "switch-after-noise"
		| "switch-during-processing"
		| "draft"
		| "edited"
		| "paste"
		| "filler"
		| "no-audio"
		| "permission"
		| "phone"
		| "interrupt"
		| "refused"
		| "setup" = "send",
) {
	const messages: unknown[] = [];
	const routed: string[] = [];
	const destinations: string[] = [];
	const topBar = defineFacet((_host, self) => {
		self.contribute(Components, [
			componentOf(TitleBarItem, ({ children }) => <header data-test-title-bar="">{children}</header>),
		]);
	});
	const routingHost = defineFacet((host) => {
		host.serve(UtteranceHooks, {
			compose: () => ({
				async router({ text, from }, { canUsePage }) {
					const inDestination =
						mode === "route" ? text !== "Phrase 1" : mode === "switch-during-processing" && text === "Phrase 2";
					assert.equal(from.workspace, inDestination ? destination : where.workspace);
					if (mode === "switch-during-processing") assert.equal(canUsePage?.(), inDestination);
					routed.push(text);
					if (mode === "route" && text === "Phrase 1") {
						show({ workspace: destination, session: destination, conversation: ids.conversation("1") });
						return { kind: "handled" };
					}
					if (mode === "route" && text === "Phrase 2") return { kind: "show-message", message: "Which session?" };
					return { kind: "send" };
				},
			}),
		});
	});
	let transcription = 0;
	let setupCalls = 0;
	let setupPolls = 0;
	let audioCalls = 0;
	const speechEndFrames = Math.ceil((speechEndPauseSeconds * sampleRate) / frameSize);
	const fakeSpeechEndFrames = mode === "switch-during-processing" ? speechEndFrames + 32 : speechEndFrames;
	let quietFrames = 0;
	let voiced = false;
	const interrupt = mode === "interrupt" || mode === "refused";
	const calls: string[] = [];
	const { promise: stopping, resolve: stoppedRun } = Promise.withResolvers<void>();
	const fresh = where.session === undefined;
	const destination = ids.session("destination");
	const agentConversation: StandIn = {
		session,
		serve(host) {
			host.serve(
				AgentConversation,
				() => ({
					view: () =>
						constant({
							docs: { "pi.live": interrupt || mode === "switch-during-processing" ? { run: {} } : {} },
						}),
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
						destinations.push(session);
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
			facets: [
				{ name: "mjrmyr.pi-roam-voice", facet: voice },
				{ name: "test.top-bar", facet: topBar },
				...(mode === "route" || mode === "draft" || mode === "switch-during-processing"
					? [{ name: "test.routing-host", facet: routingHost }]
					: []),
			],
			serve: [
				...(fresh ? [] : [agentConversation]),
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
								audio: async ({ command, pcm }) => {
									audioCalls++;
									const texts: string[] = [];
									const final = () => {
										if (!voiced) return;
										voiced = false;
										quietFrames = 0;
										transcription++;
										if (mode !== "filler") texts.push(`Phrase ${transcription}`);
									};
									if (command === "begin" || command === "cancel") {
										quietFrames = 0;
										voiced = false;
										return texts;
									}
									const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
									for (let offset = 0; offset < pcm.length; offset += frameSize * 2) {
										if (Math.abs(view.getInt16(offset, true)) > 500) {
											voiced = true;
											quietFrames = 0;
										} else if (voiced && ++quietFrames >= fakeSpeechEndFrames) final();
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
	const composerRects = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "getClientRects");
	Object.defineProperty(HTMLElement.prototype, "getClientRects", {
		configurable: true,
		value(this: HTMLElement) {
			return this.matches("[data-composer-field]") ? [{}] : Element.prototype.getClientRects.call(this);
		},
	});
	function show(target: MentionWhere) {
		page.render(
			<div data-test-workspace={target.workspace}>
				<Composer
					key={target.workspace}
					draft={target.workspace}
					send={async (parts, _how, _context, handOver) => {
						destinations.push(target.workspace);
						messages.push(parts);
						if (!target.session) handOver?.(session);
					}}
					where={target}
				/>
			</div>,
		);
	}
	try {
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
		const button = await page.screen.findByRole("button", { name: /Start listening/ });
		if (mode === "phone") {
			assert.ok(button.closest("[data-test-title-bar]"));
			assert.equal(page.screen.getAllByRole("button", { name: /Start listening/ }).length, 1);
		}
		let stopped = false;
		let microphoneOpens = 0;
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
					microphoneOpens++;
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
		if (mode === "draft" || mode === "edited" || interrupt) {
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
		await page.screen.findByRole("button", { name: "Stop listening and send" });
		assert.ok(button.querySelector("i"));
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
		if (mode === "switch-after-noise") {
			const backgroundNoise = new Float32Array(frameSize).fill(0.01);
			feed(backgroundNoise, 8);
			feed(quiet, speechEndFrames);
			assert.deepEqual(messages, []);

			show({ workspace: destination, session: destination, conversation: ids.conversation("1") });
			await waitFor(() =>
				assert.equal(
					document.querySelector("[data-test-workspace]")?.getAttribute("data-test-workspace"),
					destination,
				),
			);
			feed(talking, 25);
			feed(quiet, 71);
			await waitFor(() => assert.deepEqual(messages, [["Phrase 1"]]));
			assert.deepEqual(destinations, [destination]);
			assert.equal(microphoneOpens, 1);
			assert.equal(page.screen.queryByRole("alert"), null);
			return;
		}
		if (mode === "switch-during-processing") {
			feed(talking, 25);
			feed(quiet, speechEndFrames - 12);
			show({ workspace: destination, session: destination, conversation: ids.conversation("1") });
			await waitFor(() =>
				assert.equal(
					document.querySelector("[data-test-workspace]")?.getAttribute("data-test-workspace"),
					destination,
				),
			);
			feed(quiet, 12);
			assert.deepEqual(messages, []);
			feed(talking, 25);
			feed(quiet, fakeSpeechEndFrames + 8);
			await waitFor(() => assert.deepEqual(calls, ["stop"]));
			assert.deepEqual(messages, []);
			stoppedRun();
			await waitFor(() => assert.deepEqual(messages, [["Phrase 1"], ["Phrase 2"]]));
			assert.deepEqual(calls, ["stop", "send"]);
			assert.deepEqual(destinations, [session, destination]);
			assert.deepEqual(routed, ["Phrase 1", "Phrase 2"]);
			assert.equal(microphoneOpens, 1);
			assert.equal(page.screen.queryByRole("alert"), null);
			return;
		}
		if (mode === "route") {
			feed(talking, 25);
			feed(quiet, 71);
			await waitFor(() => assert.deepEqual(routed, ["Phrase 1"]));
			assert.equal(input.textContent, "");
			assert.deepEqual(messages, []);

			feed(talking, 25);
			feed(quiet, 71);
			await waitFor(() => assert.match(page.screen.getByRole("alert").textContent ?? "", /Which session/));
			assert.equal(input.textContent, "");
			assert.deepEqual(messages, []);

			feed(talking, 25);
			feed(quiet, 71);
			await waitFor(() => assert.deepEqual(messages, [["Phrase 3"]]));
			assert.deepEqual(routed, ["Phrase 1", "Phrase 2", "Phrase 3"]);
			assert.deepEqual(destinations, [destination]);
			assert.equal(microphoneOpens, 1);
			assert.equal(button.getAttribute("aria-pressed"), "true");

			assert.equal(button.getAttribute("aria-pressed"), "true");
			assert.deepEqual(page.errors, []);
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
			assert.deepEqual(routed, ["Phrase 2"]);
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
		if (mode === "edited") {
			await page.user.type(input, " later");
			feed(talking, 25);
			feed(quiet, 71);
			const alert = await page.screen.findByRole("alert");
			assert.match(alert.textContent ?? "", /Draft changed/);
			assert.equal(input.textContent, "Before after later");
			assert.deepEqual(messages, []);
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
			assert.equal(input.textContent, "Typed", "dictation must not send or erase later draft edits");
			await page.user.type(input, "{Enter}");
			await waitFor(() => assert.deepEqual(messages, [["Before Phrase 1 after"], ["Typed"]]));
			assert.deepEqual(calls, ["stop", "send"], "text sends use the normal composer");
			assert.deepEqual(page.errors, []);
			return;
		}
		for (let phrase = 1; phrase <= 2; phrase++) {
			feed(talking, 25);
			const wave = button.querySelector("span[aria-hidden=true]");
			const bar = wave?.querySelector("i");
			assert.ok(bar && Number.parseFloat(bar.style.height) > 4);
			assert.equal(input.textContent, "");
			feed(quiet, speechEndFrames - 1);
			assert.equal(bar.style.height, "4px");
			assert.equal(messages.length, phrase - 1);
			feed(quiet, 9);
			await waitFor(
				() =>
					assert.equal(
						messages.length,
						phrase,
						page.screen.queryByRole("alert")?.textContent ?? `Phrase ${phrase} did not send`,
					),
				{ timeout: 1500 },
			);
			if (fresh && phrase === 1) {
				const unrelated = ids.session("unrelated");
				show({ workspace: unrelated, session: unrelated, conversation: ids.conversation("1") });
				assert.equal(button.getAttribute("aria-pressed"), "true");
				show({ workspace: session, session, conversation: ids.conversation("1") });
				await waitFor(() =>
					assert.equal(
						document.querySelector("[data-test-workspace]")?.getAttribute("data-test-workspace"),
						session,
					),
				);
				assert.equal(microphoneOpens, 1);
				assert.equal(stopped, false);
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
		Reflect.deleteProperty(globalThis, "AudioContext");
		if (composerRects) Object.defineProperty(HTMLElement.prototype, "getClientRects", composerRects);
		else Reflect.deleteProperty(HTMLElement.prototype, "getClientRects");
		await page.close(context);
	}
}
