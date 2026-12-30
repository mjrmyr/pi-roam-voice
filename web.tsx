import { Composer } from "@earendil-works/elanor-react";
import { defineFacet, uuidv7 } from "@earendil-works/pi-roam/v1";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import {
	Components,
	type ConversationView,
	componentOf,
	type LiveState,
	useAction,
	useHeld,
	useMe,
} from "@earendil-works/pi-roam/v1/web";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { type ComposerButtonProps, composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect, useRef, useState } from "react";
import { WhenPiIsWorking } from "./busy-dictation.ts";
import { VoiceDictation } from "./contract.web.ts";
import { DictationControl, VoiceDictationControl } from "./dictation-control.tsx";
import { KeepMicOnAfterSending } from "./keep-mic-on.ts";
import { matchesStopPhrase, StopPhrases, UseStopPhrases } from "./stop-phrases.ts";
import styles from "./voice.module.css";
import { registerVoicePreferences } from "./voice-preferences.tsx";

export default defineFacet((_host, self) => {
	registerVoicePreferences(self);
	self.contribute(Components, [componentOf(VoiceDictation, VoiceDictationControl)]);
	composerPart(self, { slot: "controls", part: "mjrmyr.pi-roam-voice.microphone", component: VoiceControl });
});
function VoiceControl({ where }: ComposerButtonProps) {
	const me = useMe();
	const { session, conversation } = where;
	if (me?.kind !== "person" || !me.owner) return null;
	if (!session || !conversation) return <ChatVoice chat={undefined} />;
	return <ChatDictation key={`${session}/${conversation}`} session={session} conversation={conversation} />;
}

type ChatTarget = Required<Pick<ComposerButtonProps["where"], "session" | "conversation">>;

function useChat(target: ChatTarget) {
	const conversation = useHeld(AgentConversation, target, [] as const);
	const feed = conversation.kind === "ready" ? conversation.held : undefined;
	const { overlap } = useAction(feed);
	return { feed, overlap };
}

function ChatDictation(target: ChatTarget) {
	return <ChatVoice chat={useChat(target)} />;
}

function ChatVoice({ chat }: { chat: ReturnType<typeof useChat> | undefined }) {
	const composer = Composer.useActions();
	const [whenPiIsWorking] = usePreference(WhenPiIsWorking);
	const [keepMicOnAfterSending] = usePreference(KeepMicOnAfterSending);
	const [stopPhrasesEnabled] = usePreference(UseStopPhrases);
	const [stopPhrases] = usePreference(StopPhrases);
	const [interrupting, setInterrupting] = useState(false);
	const latest = useRef({ chat, whenPiIsWorking, keepMicOnAfterSending, stopPhrasesEnabled, stopPhrases });
	useLayoutEffect(() => {
		latest.current = { chat, whenPiIsWorking, keepMicOnAfterSending, stopPhrasesEnabled, stopPhrases };
	}, [chat, whenPiIsWorking, keepMicOnAfterSending, stopPhrasesEnabled, stopPhrases]);
	function busyChat() {
		const chat = latest.current.chat;
		const view = chat?.feed?.can.read?.view.value as ConversationView | null | undefined;
		const live = view?.docs["pi.live"] as LiveState | undefined;
		return live?.run ? chat : undefined;
	}
	async function stopAgent(text: string): Promise<boolean> {
		if (!matchesStopPhrase(text, latest.current.stopPhrases)) return false;
		const chat = busyChat();
		if (!chat) return false;
		const stop = chat.feed?.can.stop?.abort;
		if (!stop) throw new Error("You can’t stop Pi in this chat");
		setInterrupting(true);
		try {
			const result = await chat.overlap((ctx) => stop(ctx));
			if (result.kind === "failed") throw new Error(result.error);
			return true;
		} finally {
			setInterrupting(false);
		}
	}
	function interruptAndSend(text: string): Promise<void> | undefined {
		const chat = busyChat();
		if (!chat) return;
		const { feed, overlap } = chat;
		const stop = feed?.can.stop?.abort;
		const send = feed?.can.send?.submit;
		if (!stop || !send) return;

		if (!composer.insert([], { at: { start: 0, end: text.length } })) throw new Error("Check your draft");
		setInterrupting(true);
		const requestId = uuidv7();
		return overlap(async (ctx) => {
			await stop(ctx);
			await send({ parts: [text], whenBusy: "steer", to: "agent", requestId }, ctx);
		})
			.then((result) => {
				if (result.kind === "failed") {
					composer.insert(composer.getValue().length ? `${text}\n\n` : text, { at: { start: 0, end: 0 } });
					throw new Error(result.error);
				}
			})
			.finally(() => setInterrupting(false));
	}
	async function submitPhrase(text: string, signal: AbortSignal, stopListening: () => void) {
		const { stopPhrasesEnabled, whenPiIsWorking } = latest.current;
		if (stopPhrasesEnabled && (await stopAgent(text))) return;
		if (signal.aborted) return;
		if (!composer.insert(text, { at: "caret", space: true }))
			throw new Error("Could not insert dictation into the draft");
		const message = composer.getValue();
		const interrupted =
			whenPiIsWorking === "stop-and-send" && message.length === 1 && typeof message[0] === "string"
				? interruptAndSend(message[0])
				: undefined;
		if (interrupted) await interrupted;
		else composer.submit();
		if (!latest.current.keepMicOnAfterSending) stopListening();
	}

	return (
		<>
			{interrupting && <output className={styles.status}>Interrupting Pi…</output>}
			<DictationControl target="chat" onPhrase={submitPhrase} />
		</>
	);
}
