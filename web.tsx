import { Composer, IconButton } from "@earendil-works/elanor-react";
import { defineFacet, type PiRoamPrincipal, type SessionId, uuidv7 } from "@earendil-works/pi-roam/v1";
import type { MentionWhere } from "@earendil-works/pi-roam/v1/mentions";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import {
	type ConversationView,
	type LiveState,
	useAction,
	useHeld,
	useHost,
	useLinks,
	useMe,
} from "@earendil-works/pi-roam/v1/web";
import { useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
import { type ComposerButtonProps, composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { voiceCapture } from "./audio-client.ts";
import { listen } from "./microphone.ts";
import { LocalSpeech } from "./own.ts";
import { UtteranceHooks } from "./utterance-routing.ts";
import styles from "./voice.module.css";
import type { SetupState } from "./voice-setup.ts";

export default defineFacet((_host, self) => {
	composerPart(self, { slot: "controls", part: "mjrmyr.pi-roam-voice.microphone", component: VoiceControl });
});
function VoiceControl({ where }: ComposerButtonProps) {
	const me = useMe();
	if (me?.kind !== "person" || !me.owner) return null;
	return <Dictation key={`${where.workspace}/${where.conversation ?? ""}`} where={where} />;
}
let resumeIn: { session: SessionId; expires: number } | undefined;
function ResumeVoice({
	session,
	conversation,
	start,
}: {
	session: SessionId;
	conversation: MentionWhere["conversation"];
	start: () => Promise<void>;
}) {
	const main = useMainConversation(session);
	useEffect(() => {
		if (main.kind !== "ready" || main.main !== conversation) return;
		const resume = setTimeout(() => {
			if (resumeIn?.session !== session || resumeIn.expires < Date.now()) return;
			void start();
		}, 0);
		return () => clearTimeout(resume);
	}, [main, conversation, session, start]);
	return null;
}
let active: AbortController | undefined;
function Dictation({ where }: { where: MentionWhere }) {
	const composer = Composer.useActions();
	const host = useHost<PiRoamPrincipal>();
	const links = useLinks();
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
	const target =
		where.session !== undefined && where.conversation !== undefined
			? { session: where.session, conversation: where.conversation }
			: undefined;
	const conversation = useHeld(AgentConversation, target, [] as const);
	const feed = conversation.kind === "ready" ? conversation.held : undefined;
	const { overlap } = useAction(feed);
	const latest = useRef({ feed, overlap });
	useLayoutEffect(() => {
		latest.current = { feed, overlap };
	}, [feed, overlap]);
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
	function interruptAndSend(text: string): Promise<void> | undefined {
		const { feed, overlap } = latest.current;
		const stop = feed?.can.stop?.abort;
		const send = feed?.can.send?.submit;
		const view = feed?.can.read?.view.value as ConversationView | null | undefined;
		const live = view?.docs["pi.live"] as LiveState | undefined;
		if (!stop || !send || !live?.run) return;

		// Stop may return queued messages to this draft while we wait.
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
		resumeIn = undefined;
		let draftBeforePhrase = composer.getValue();
		active?.abort();
		const controller = new AbortController();
		active = current.current = controller;
		const { signal } = controller;
		signal.addEventListener("abort", () => {
			setStop(undefined);
			setStarting(false);
			setFinishing(false);
			if (active === controller) active = undefined;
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
		let opening = false;
		let keepListening = true;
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
		function checkDraft() {
			const draft = composer.getValue();
			if (
				draft.length !== draftBeforePhrase.length ||
				draft.some((part, index) => part !== draftBeforePhrase[index])
			)
				throw new Error("Draft changed · voice stopped");
		}
		function emit(text: string) {
			if (!text.trim()) return;
			pending = pending
				.then(async () => {
					if (signal.aborted || opening) return;
					checkComposerVisible();
					checkDraft();
					const routeUtterance =
						draftBeforePhrase.length === 0 ? host.usableRegistry(UtteranceHooks)?.value.router : undefined;
					if (routeUtterance) {
						setError("");
						const route = await routeUtterance({ text, from: where, signal }, { host, links });
						if (signal.aborted || route.kind === "handled") return;
						if (route.kind === "show-message") {
							setError(`${route.message} Say the full request again.`);
							return;
						}
						checkComposerVisible();
						checkDraft();
					}
					if (!composer.insert(text, { at: "caret", space: true }))
						throw new Error("Could not insert dictation into the draft");
					draftBeforePhrase = [];
					if (where.session === undefined && keepListening) {
						const handover = new window.EventTarget();
						opening = true;
						handover.addEventListener(
							"session",
							(event) => {
								if (!keepListening || document.hidden || !button.current?.getClientRects().length) return;
								resumeIn = { session: (event as CustomEvent<SessionId>).detail, expires: Date.now() + 5000 };
								controller.abort();
							},
							{ signal, once: true },
						);
						const timeout = setTimeout(() => fail("Session did not open · voice stopped"), 15000);
						signal.addEventListener("abort", () => clearTimeout(timeout), { once: true });
						composer.submit(new CustomEvent("pi:composer-handover", { detail: handover }));
					} else {
						const message = composer.getValue();
						const interrupted =
							message.length === 1 && typeof message[0] === "string" ? interruptAndSend(message[0]) : undefined;
						if (interrupted) await interrupted;
						else composer.submit();
					}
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
					const result = await callSpeech((ctx) => speech.plain.audio({ id, command, pcm }, ctx));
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
				keepListening = false;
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
			{setup?.phase === "ready" && where.session && resumeIn?.session === where.session && (
				<ResumeVoice session={where.session} conversation={where.conversation} start={start} />
			)}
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
				className={styles.microphone}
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
