import assert from "node:assert/strict";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, sessionOf } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	BROWSER_SKIP,
	DESKTOP,
	ids,
	openPage,
	owner,
	PHONE,
	TEST_MODEL_PROVIDER,
	testModelProvider,
} from "@earendil-works/pi-roam/v1/testing";

const plugin = fileURLToPath(new URL("..", import.meta.url));

it("places one microphone in the session composer on desktop and phones", { skip: BROWSER_SKIP }, async () => {
	const stagedPlugin = await mkdtemp(join(tmpdir(), "pi-voice-phone-"));
	try {
		await cp(plugin, stagedPlugin, {
			recursive: true,
			filter(path) {
				const [top] = relative(plugin, path).split(sep);
				return !["node_modules", ".git", ".agent", "voice-runtime"].includes(top);
			},
		});
		const page = await openPage(
			{ plugins: [stagedPlugin, TEST_MODEL_PROVIDER], viewport: DESKTOP, as: owner },
			context,
		);
		try {
			const { server, as: by } = page;
			const workspace = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
			const script = ["Done."];
			const provider = await testModelProvider(server, { workspace, by, script }, context);
			const session = await server.host.root(async (ctx) => {
				const things = await ctx.get(Things, {});
				const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
				const made = await makeWorkspace(
					things,
					SessionWorkspace,
					{ workspace, name: "Voice", input: { model }, by: { kind: "person", person: by.person } },
					ctx,
				);
				return sessionOf(made.workspace);
			}, context);
			await page.open(`/w/${workspace}/${session}?app=pi.coding.app`);

			for (const viewport of [DESKTOP, PHONE]) {
				await page.browser.size(viewport);
				await page.browser.wait(`(() => {
						const microphones = document.querySelectorAll('button[aria-label="Set up local voice"]');
						const mic = microphones[0];
						return microphones.length === 1 && mic.closest('[data-composer-field]') &&
							!mic.disabled && mic.getClientRects().length > 0;
					})()`);
			}
			await page.browser.click('button[aria-label="Set up local voice"]');
			await page.browser.wait(`Array.from(document.querySelectorAll('button')).some(button =>
				button.textContent === 'Install voice models' && button.getClientRects().length > 0)`);
			assert.deepEqual(page.browser.errors, []);
		} finally {
			await page.close(context);
		}
	} finally {
		await rm(stagedPlugin, { recursive: true, force: true });
	}
});
