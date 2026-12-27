import assert from "node:assert/strict";
import { it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import type { MentionWhere } from "@earendil-works/pi-roam/v1/mentions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { Composer } from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor } from "@testing-library/dom";
import { Speech } from "../own.ts";
import { frameSize, SpeechDetector } from "../speech.ts";
import voice from "../web.tsx";

const talking = new Float32Array(frameSize).fill(0.1);
const quiet = new Float32Array(frameSize);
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

const session = ids.session("session");
it("sends voice messages from the new session screen", () => testVoiceMessages({ workspace: session }));
it("sends voice messages in an existing session", () =>
	testVoiceMessages({ workspace: session, session, conversation: ids.conversation("1") }));

async function testVoiceMessages(where: MentionWhere) {
	const messages: unknown[] = [];
	let transcription = 0;
	const page = await pageStandIns(
		{
			as: { person: ids.person("owner"), name: "Owner", owner: true },
			builtIns: ["things", "transcript", "mentions", "preferences", "files"],
			facets: [{ name: "km.voice", facet: voice }],
			serve: [
				{
					serve(host) {
						host.serve(Speech, () => ({ transcribe: async () => `Phrase ${++transcription}` }), {
							admit: () => constant(allow({})),
						});
					},
				},
			],
		},
		context,
	);
	try {
		page.render(
			<Composer
				draft={crypto.randomUUID()}
				send={async (parts) => {
					messages.push(parts);
				}}
				where={where}
			/>,
		);
		const button = await page.screen.findByRole("button", { name: /Start listening/ });
		Object.defineProperty(button, "getClientRects", { value: () => [{}] });
		let stopped = false;
		const processor = { onaudioprocess: undefined as undefined | ((event: unknown) => void), connect() {} };
		class AudioInput {
			resume() {}
			close() {}
			createMediaStreamSource() {
				return { connect: () => processor };
			}
			createScriptProcessor() {
				return processor;
			}
		}
		Object.defineProperty(globalThis, "AudioContext", { value: AudioInput, configurable: true });
		Object.defineProperty(navigator, "mediaDevices", {
			value: {
				getUserMedia: async () => ({
					getTracks: () => [
						{
							stop() {
								stopped = true;
							},
						},
					],
					getAudioTracks: () => [],
				}),
			},
			configurable: true,
		});
		await waitFor(() => assert.ok(!button.hasAttribute("disabled")));
		button.click();
		await waitFor(() => assert.ok(processor.onaudioprocess));
		function feed(frame: Float32Array, count: number) {
			for (let index = 0; index < count; index++)
				processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => frame } });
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
			assert.equal(button.getAttribute("aria-pressed"), "true");
		}
		feed(talking, 20);
		button.click();
		await waitFor(() => assert.equal(button.getAttribute("aria-pressed"), "false"));
		assert.equal(stopped, true);
		assert.deepEqual(messages, [["Phrase 2"], ["Phrase 4"], ["Phrase 5"]]);
		assert.deepEqual(page.errors, []);
	} finally {
		Reflect.deleteProperty(globalThis, "AudioContext");
		await page.close(context);
	}
}
