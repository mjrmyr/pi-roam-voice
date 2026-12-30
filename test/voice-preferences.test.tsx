import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { RowList, useMessageText, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PreferenceViews } from "@earendil-works/pi-roam/v1/web/preferences";
import { waitFor } from "@testing-library/dom";
import { WhenPiIsWorking } from "../busy-dictation.ts";
import { KeepMicOnAfterSending } from "../keep-mic-on.ts";
import { PauseBeforeSending } from "../pause.ts";
import { StopPhrases, UseStopPhrases } from "../stop-phrases.ts";
import voice from "../web.tsx";

it("resolves the pause preference labels on the settings page", async () => {
	const page = await pageStandIns(
		{
			builtIns: ["things", "preferences", "transcript"],
			facets: [{ name: "mjrmyr.pi-roam-voice", facet: voice }],
		},
		context,
	);
	try {
		page.render(<PauseLabels />);
		await page.screen.findByText("Voice dictation");
		await page.screen.findByText("Pause before sending");
		await page.screen.findByText(/How long to wait after you stop speaking/);
	} finally {
		await page.close(context);
	}
});

function PauseLabels() {
	const views = useRegistry(PreferenceViews);
	const text = useMessageText();
	const view = views?.find(({ preference }) => preference.name === PauseBeforeSending.name);
	if (!view) return null;
	return (
		<>
			<h2>{view.group && text(view.group)}</h2>
			<p>{text(view.title)}</p>
			<p>{view.description && text(view.description)}</p>
		</>
	);
}

it("saves the voice dictation settings independently", async () => {
	const page = await pageStandIns(
		{
			builtIns: ["things", "preferences", "transcript"],
			facets: [{ name: "mjrmyr.pi-roam-voice", facet: voice }],
		},
		context,
	);
	try {
		page.render(<DictationRows />);
		const keepMicOn = await page.screen.findByRole("switch", { name: /Keep mic on after sending/ });
		assert.equal(keepMicOn.getAttribute("aria-checked"), "true");
		await page.user.click(keepMicOn);
		await waitFor(() => assert.equal(keepMicOn.getAttribute("aria-checked"), "false"));
		const toggle = await page.screen.findByRole("switch", { name: /Use stop phrases/ });
		assert.equal(toggle.getAttribute("aria-checked"), "false");
		const whenBusy = await page.screen.findByRole("button", { name: /^When Pi is working/ });
		assert.match(whenBusy.textContent ?? "", /Stop and send/);
		await page.user.click(whenBusy);
		await page.user.click(await page.screen.findByRole("menuitemradio", { name: "Send normally" }));
		await waitFor(() => assert.match(whenBusy.textContent ?? "", /Send normally/));
		assert.equal(toggle.getAttribute("aria-checked"), "false");
		await page.user.click(toggle);
		await waitFor(() => assert.equal(toggle.getAttribute("aria-checked"), "true"));
		assert.match(whenBusy.textContent ?? "", /Send normally/);
		assert.equal(page.screen.queryByRole("textbox"), null);
		const phrasesRow = await page.screen.findByRole("button", { name: /^Stop phrases/ });
		assert.match(phrasesRow.textContent ?? "", /3 phrases/);
		await page.user.click(phrasesRow);
		const input = await page.screen.findByRole("textbox", { name: "New stop phrase" });
		assert.ok(input instanceof HTMLInputElement);
		for (const phrase of ["wait", "no", "stop"]) {
			await page.user.click(page.screen.getByRole("button", { name: `Remove ${phrase}` }));
		}
		await page.screen.findByText("No stop phrases");
		await page.user.type(input, "Pi hold on{Enter}");
		await page.screen.findByRole("button", { name: "Remove Pi hold on" });
		await page.user.type(input, "Pause there");
		await page.user.click(page.screen.getByRole("button", { name: "Add" }));
		await page.screen.findByRole("button", { name: "Remove Pause there" });
		await page.user.click(page.screen.getByRole("button", { name: "Save" }));
		await waitFor(() => {
			const writes = page.log.calls.filter(
				({ contract, method }) => contract === MyPreferences.name && method === "set",
			);
			assert.deepEqual(
				writes.map(({ args }) => args),
				[
					{ version: 1, value: false },
					{ version: 1, value: "send-normally" },
					{ version: 1, value: true },
					{ version: 1, value: ["Pi hold on", "Pause there"] },
				],
			);
		});
		await waitFor(() => assert.match(phrasesRow.textContent ?? "", /2 phrases/));
		assert.equal(page.screen.queryByRole("textbox"), null);
	} finally {
		await page.close(context);
	}
});

function DictationRows() {
	const views = useRegistry(PreferenceViews);
	const text = useMessageText();
	return (
		<RowList>
			{views
				?.filter(({ preference }) =>
					[KeepMicOnAfterSending.name, WhenPiIsWorking.name, UseStopPhrases.name, StopPhrases.name].includes(
						preference.name,
					),
				)
				.map(({ preference, title, description, component: Row }) => (
					<Row key={preference.name} label={text(title)} description={description && text(description)} />
				))}
		</RowList>
	);
}
