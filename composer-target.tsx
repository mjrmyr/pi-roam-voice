import { Composer } from "@earendil-works/elanor-react";
import { type Ctx, uuidv7, withTicks } from "@earendil-works/pi-roam/v1";
import type { MentionWhere } from "@earendil-works/pi-roam/v1/mentions";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { type ConversationView, type LiveState, useAction, useHeld, useMe } from "@earendil-works/pi-roam/v1/web";
import { useLayoutEffect, useRef } from "react";

type ComposerActions = ReturnType<typeof Composer.useActions>;

export type VoiceTarget = {
	readonly where: MentionWhere;
	readonly marker: HTMLElement;
	readonly composer: ComposerActions;
	interruptAndSend(text: string): Promise<void> | undefined;
};

export async function sendDictationToOriginalChat(where: MentionWhere, text: string, context: Ctx): Promise<void> {
	const { session, conversation } = where;
	if (!session || !conversation) throw new Error("The original chat was not open yet. Nothing was sent.");
	const feed = await context.get(AgentConversation, { session, conversation });
	const read = withTicks(feed, "read");
	const send = withTicks(feed, "send");
	if (!read || !send) throw new Error("The original chat is no longer available for dictation. Nothing was sent.");
	const state = await read.view.watch(context);
	const live = (state.value as ConversationView | null)?.docs["pi.live"] as LiveState | undefined;
	await state.stop();
	const stop = withTicks(feed, "stop");
	context.abortSignal?.throwIfAborted();
	if (live?.run && stop) await stop.abort(context);
	context.abortSignal?.throwIfAborted();
	await send.submit({ parts: [text], whenBusy: "steer", to: "agent", requestId: uuidv7() }, context);
}

export function activeVoiceTarget(targets: ReadonlySet<VoiceTarget>): VoiceTarget | undefined {
	const focusedPane = document.querySelector("[data-pane-group][data-focused]");
	const visible = [...targets].filter(({ marker }) => {
		const field = marker.closest("[data-composer-field]");
		return (
			field?.getClientRects().length &&
			(!focusedPane || field.closest("[data-pane-group]") === focusedPane) &&
			!field.querySelector('[data-composer-chat-mode="on"]')
		);
	});
	return visible.length === 1 ? visible[0] : undefined;
}

export function VoiceComposer({ where, targets }: { where: MentionWhere; targets: Set<VoiceTarget> }) {
	const me = useMe();
	return me?.kind === "person" && me.owner ? (
		<ComposerTarget
			key={`${where.workspace}/${where.session ?? ""}/${where.conversation ?? ""}`}
			where={where}
			targets={targets}
		/>
	) : null;
}

function ComposerTarget({ where, targets }: { where: MentionWhere; targets: Set<VoiceTarget> }) {
	const composer = Composer.useActions();
	const { session, conversation } = where;
	const marker = useRef<HTMLSpanElement>(null);
	const hold = useHeld(
		AgentConversation,
		session && conversation ? { session, conversation } : undefined,
		[] as const,
	);
	const feed = hold.kind === "ready" ? hold.held : undefined;
	const { overlap } = useAction(feed);
	const latest = useRef({ composer, feed, overlap, where });
	useLayoutEffect(() => {
		latest.current = { composer, feed, overlap, where };
	});

	useLayoutEffect(() => {
		if (!marker.current) return;
		const target: VoiceTarget = {
			marker: marker.current,
			get where() {
				return latest.current.where;
			},
			get composer() {
				return latest.current.composer;
			},
			interruptAndSend(text) {
				const { composer, feed, overlap } = latest.current;
				const stop = feed?.can.stop?.abort;
				const send = feed?.can.send?.submit;
				const view = feed?.can.read?.view.value as ConversationView | null | undefined;
				const live = view?.docs["pi.live"] as LiveState | undefined;
				if (!stop || !send || !live?.run) return undefined;
				if (!composer.insert([], { at: { start: 0, end: text.length } })) throw new Error("Check your draft");
				const requestId = uuidv7();
				return overlap(async (context) => {
					await stop(context);
					await send({ parts: [text], whenBusy: "steer", to: "agent", requestId }, context);
				}).then((result) => {
					if (result.kind !== "failed") return;
					composer.insert(composer.getValue().length ? `${text}\n\n` : text, { at: { start: 0, end: 0 } });
					throw new Error(result.error);
				});
			},
		};
		targets.add(target);
		return () => {
			targets.delete(target);
		};
	}, [targets]);

	return <span ref={marker} hidden />;
}
