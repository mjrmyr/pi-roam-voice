import assert from "node:assert/strict";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { BROWSER_SKIP, DESKTOP, openPage, owner, PHONE } from "@earendil-works/pi-roam/v1/testing";

const plugin = fileURLToPath(new URL("..", import.meta.url));

it(
	"places one microphone beside the account on desktop and in the center on phones",
	{ skip: BROWSER_SKIP },
	async () => {
		const stagedPlugin = await mkdtemp(join(tmpdir(), "pi-voice-phone-"));
		try {
			await cp(plugin, stagedPlugin, {
				recursive: true,
				filter(path) {
					const [top] = relative(plugin, path).split(sep);
					return !["node_modules", ".git", ".agent", "voice-runtime"].includes(top);
				},
			});
			const page = await openPage({ plugins: [stagedPlugin], viewport: DESKTOP, as: owner }, context);
			try {
				await page.open("/");
				await page.browser.wait(`(() => {
				const microphones = document.querySelectorAll('button[aria-label="Set up local voice"]');
				if (microphones.length !== 1) return false;
				const microphone = microphones[0];
				const end = document.querySelector('[data-title-bar-slot="end"]');
				const account = end?.querySelector('a[href*="modal=pi.chrome.me"]');
				return end?.contains(microphone) && account && microphone.getClientRects().length > 0 &&
					microphone.getBoundingClientRect().right <= account.getBoundingClientRect().left;
			})()`);
				await page.browser.size(PHONE);
				await page.browser.wait(`(() => {
			const microphones = document.querySelectorAll('button[aria-label="Set up local voice"]');
			if (microphones.length !== 1) return false;
			const microphone = microphones[0];
			const rect = microphone.getBoundingClientRect();
			return microphone.closest('[data-top-bar="phone"]') && !microphone.disabled &&
				rect.width >= 44 && rect.height >= 44 && Math.abs(rect.left + rect.width / 2 - innerWidth / 2) <= 1 &&
				microphone.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
		})()`);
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
	},
);
