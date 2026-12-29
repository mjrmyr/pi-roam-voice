import { type Host, type PiRoamPrincipal, plugin } from "@earendil-works/pi-roam/v1";
import type { MentionWhere } from "@earendil-works/pi-roam/v1/mentions";
import type { Links } from "@earendil-works/pi-roam/v1/web";

export type UtteranceResult =
	| { readonly kind: "send" }
	| { readonly kind: "handled" }
	| { readonly kind: "show-message"; readonly message: string };

export type UtteranceRouter = (
	utterance: { readonly text: string; readonly from: MentionWhere; readonly signal: AbortSignal },
	page: {
		readonly host: Pick<Host<PiRoamPrincipal>, "root">;
		readonly links: Links;
		readonly canUsePage?: () => boolean;
	},
) => Promise<UtteranceResult>;

export type UtteranceHook = {
	readonly router: UtteranceRouter | undefined;
};

export const UtteranceHooks = plugin("mjrmyr.utterance-routing").registry<never, UtteranceHook>("router", {
	version: 1,
});
