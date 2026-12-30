import { Composer, IconButton } from "@earendil-works/elanor-react";
import { defineFacet, uuidv7 } from "@earendil-works/pi-roam/v1";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { type ConversationView, type LiveState, useAction, useHeld, useMe } from "@earendil-works/pi-roam/v1/web";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { type ComposerButtonProps, composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { voiceCapture } from "./audio-client.ts";
import { listen } from "./microphone.ts";
import { LocalSpeech } from "./own.ts";
import { PauseBeforeSending } from "./pause.ts";
import { matchesStopPhrase, StopPhrases, UseStopPhrases } from "./stop-phrases.ts";
import styles from "./voice.module.css";
import { registerVoicePreferences } from "./voice-preferences.tsx";
import type { SetupState } from "./voice-setup.ts";

export default defineFacet((_host, self) => {
	registerVoicePreferences(self);
	composerPart(self, { slot: "controls", part: "mjrmyr.pi-roam-voice.microphone", component: VoiceControl });
});
function VoiceControl({ where }: ComposerButtonProps) {
	const me = useMe();
	const { session, conversation } = where;
	if (me?.kind !== "person" || !me.owner) return null;
	if (!session || !conversation) return <Dictation chat={undefined} />;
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
	return <Dictation chat={useChat(target)} />;
}

function Dictation({ chat }: { chat: ReturnType<typeof useChat> | undefined }) {
	const composer = Composer.useActions();
	const [pauseSeconds] = usePreference(PauseBeforeSending);
	const [stopPhrasesEnabled] = usePreference(UseStopPhrases);
	const [stopPhrases] = usePreference(StopPhrases);
	const hold = useHeld(LocalSpeech, {}, [] as const);
	const speech = hold.kind === "ready" ? hold.held : undefined;
	const { overlap: callSpeech } = useAction(speech);
	const [setup, setSetup] = useState<SetupState>();
	const [confirmSetup, setConfirmSetup] = useState(false);
	const installing = setup?.phase === "installing";
	useEffect(() => {
		if (!speech) return;
		let disposed = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		async function refresh() {
			if (!speech) return;
			const result = await callSpeech((ctx) => speech.plain.status({}, ctx));
			if (disposed) return;
			if (result.kind === "done") {
				setSetup(result.value);
				if (result.value.phase === "installing") timer = setTimeout(refresh, 1000);
			} else setSetup({ phase: "failed", message: "Could not check local voice setup" });
		}
		if (installing) timer = setTimeout(refresh, 1000);
		else void refresh();
		return () => {
			disposed = true;
			clearTimeout(timer);
		};
	}, [speech, callSpeech, installing]);
	async function installVoice() {
		if (!speech || installing) return;
		setConfirmSetup(false);
		setSetup({ phase: "installing", message: "Downloading and checking voice models…" });
		const result = await callSpeech((ctx) => speech.plain.setup({}, ctx));
		if (result.kind === "done") setSetup(result.value);
		else setSetup({ phase: "failed", message: "Could not start local voice setup" });
	}
	const latest = useRef({ chat, stopPhrasesEnabled, stopPhrases });
	useLayoutEffect(() => {
		latest.current = { chat, stopPhrasesEnabled, stopPhrases };
	}, [chat, stopPhrasesEnabled, stopPhrases]);
	const wave = useRef<HTMLSpanElement>(null);
	const button = useRef<HTMLButtonElement>(null);
	const current = useRef<AbortController | undefined>(undefined);
	const [stop, setStop] = useState<() => void>();
	const [error, setError] = useState("");
	const [starting, setStarting] = useState(false);
	const [finishing, setFinishing] = useState(false);
	const [interrupting, setInterrupting] = useState(false);
	useLayoutEffect(() => () => current.current?.abort(), []);
	function checkComposerVisible() {
		if (document.hidden) throw new Error("Pi is not visible");
		if (!button.current?.getClientRects().length) throw new Error("Chat no longer visible");
		if (button.current.closest("[data-composer-field]")?.querySelector('[data-composer-chat-mode="on"]'))
			throw new Error("Switch to Pi to use voice");
	}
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
	async function start() {
		if (!speech || setup?.phase !== "ready") return;
		let draftBeforePhrase = composer.getValue();
		const controller = new AbortController();
		current.current = controller;
		const { signal } = controller;
		signal.addEventListener("abort", () => {
			setStop(undefined);
			setStarting(false);
			setFinishing(false);
		});

		setError("");
		setStarting(true);
		setStop(() => () => controller.abort());
		let pending = Promise.resolve();
		function fail(message: string) {
			if (signal.aborted) return;
			controller.abort();
			setError(message);
		}
		const levels = [0, 0, 0, 0, 0];
		function level(volume: number) {
			levels.shift();
			levels.push(Math.min(1, Math.sqrt(Math.max(0, volume - 0.004) * 10)));
			const bars = wave.current?.querySelectorAll("i");
			if (!bars) return;
			for (const [index, bar] of bars.entries()) {
				bar.style.height = `${3 + 15 * levels[index]}px`;
			}
		}
		function emit(text: string) {
			if (!text.trim()) return;
			pending = pending
				.then(async () => {
					if (signal.aborted) return;
					checkComposerVisible();
					const stopPhraseMode = latest.current.stopPhrasesEnabled;
					if (stopPhraseMode && (await stopAgent(text))) return;
					if (signal.aborted) return;
					const draft = composer.getValue();
					if (
						draft.length !== draftBeforePhrase.length ||
						draft.some((part, index) => part !== draftBeforePhrase[index])
					)
						throw new Error("Draft changed · voice stopped");
					if (!composer.insert(text, { at: "caret", space: true }))
						throw new Error("Could not insert dictation into the draft");
					draftBeforePhrase = [];
					const message = composer.getValue();
					const interrupted =
						!stopPhraseMode && message.length === 1 && typeof message[0] === "string"
							? interruptAndSend(message[0])
							: undefined;
					if (interrupted) await interrupted;
					else composer.submit();
				})
				.catch((reason) => fail(reason.message));
		}
		try {
			checkComposerVisible();
		} catch (reason) {
			fail(String(reason));
			return;
		}
		try {
			const id = uuidv7();
			const capture = voiceCapture(
				signal,
				async (command, pcm) => {
					const request = command === "begin" ? { id, command, pcm, pauseSeconds } : { id, command, pcm };
					const result = await callSpeech((ctx) => speech.plain.audio(request, ctx));
					if (result.kind === "failed") throw new Error(result.error);
					if (result.kind !== "done") throw new Error("Local speech recognition stopped");
					return result.value;
				},
				emit,
				fail,
			);
			const finish = await listen(signal, capture, level, fail, () => setStarting(false));
			if (!finish || signal.aborted) return;
			function stopWhenHidden() {
				if (document.hidden) fail("Voice stopped because Pi went into the background");
			}
			document.addEventListener("visibilitychange", stopWhenHidden, { signal });
			stopWhenHidden();
			if (signal.aborted) return;
			setStop(() => () => {
				setFinishing(true);
				void Promise.resolve(finish())
					.then(() => pending)
					.then(
						() => controller.abort(),
						() => fail("Could not finish voice dictation"),
					);
			});
		} catch {
			fail("Check microphone access");
		}
	}
	const needsSetup = setup?.phase === "needed" || setup?.phase === "failed";
	let title = "Start listening · sends the draft with your dictation";
	if (needsSetup) title = "Set up local voice";
	else if (installing) title = "Installing local voice";
	else if (setup?.phase !== "ready") title = "Local voice unavailable";
	if (starting) title = "Cancel microphone startup";
	else if (stop) title = "Stop listening and send";
	const icon =
		stop && !starting ? (
			<span className={styles.wave} ref={wave} aria-hidden="true">
				<i />
				<i />
				<i />
				<i />
				<i />
			</span>
		) : (
			<svg
				aria-hidden="true"
				width="20"
				height="20"
				viewBox="0 0 24 24"
				stroke="currentColor"
				strokeWidth="1.8"
				fill="none"
				strokeLinecap="round"
			>
				<rect x="9" y="2" width="6" height="13" rx="3" />
				<path d="M5 11v1a7 7 0 0 0 14 0v-1M12 19v3" />
			</svg>
		);
	return (
		<>
			{needsSetup && confirmSetup && (
				<div className={styles.setup}>
					<span>Download about 1.1 GB once to run Silero + Parakeet on this Pi.</span>
					<button type="button" onClick={installVoice}>
						Install voice models
					</button>
					<button type="button" onClick={() => setConfirmSetup(false)}>
						Cancel
					</button>
				</div>
			)}
			{installing && <output className={styles.status}>{setup.message}</output>}
			{(setup?.phase === "failed" || setup?.phase === "unsupported") && (
				<span role="alert" className={styles.error}>
					{setup.message}
				</span>
			)}
			{interrupting && <output className={styles.status}>Interrupting Pi…</output>}
			{error && (
				<span role="alert" className={styles.error}>
					{error}
				</span>
			)}
			<IconButton
				ref={button}
				type="button"
				density="default"
				hierarchy="tertiary"
				aria-pressed={!!stop}
				aria-label={title}
				title={title}
				disabled={finishing || !speech || (!needsSetup && setup?.phase !== "ready")}
				onClick={
					needsSetup
						? () => setConfirmSetup((open) => !open)
						: starting
							? () => current.current?.abort()
							: (stop ?? start)
				}
			>
				{icon}
			</IconButton>
		</>
	);
}
