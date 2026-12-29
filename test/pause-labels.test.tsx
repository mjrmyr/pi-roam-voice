import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { useMessageText, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PreferenceViews } from "@earendil-works/pi-roam/v1/web/preferences";
import { PauseBeforeSending } from "../pause.ts";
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
