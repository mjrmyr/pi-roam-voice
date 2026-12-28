import { Composer, IconButton } from "@earendil-works/elanor-react";
import { defineFacet, type SessionId, uuidv7 } from "@earendil-works/pi-roam/v1";
import type { MentionWhere } from "@earendil-works/pi-roam/v1/mentions";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { type ConversationView, type LiveState, useAction, useHeld, useMe } from "@earendil-works/pi-roam/v1/web";
import { useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
import { type ComposerButtonProps, composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { candidateCapture } from "./candidate-client.ts";
import { useCandidate } from "./candidate-config.ts";
import { listen } from "./microphone.ts";
import { CandidateSpeech, Speech } from "./own.ts";
import type { SpeechUpdate } from "./speech.ts";
import styles from "./voice.module.css";

export default defineFacet((_host, self) => {
	composerPart(self, { slot: "controls", part: "mjrmyr.voice.microphone", component: VoiceControl });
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
	const hold = useHeld(Speech, {}, [] as const);
	const action = useAction(hold.kind === "ready" ? hold.held : undefined);
	const candidateHold = useHeld(CandidateSpeech, useCandidate ? {} : undefined, [] as const);
	const candidate = candidateHold.kind === "ready" ? candidateHold.held : undefined;
	const candidateAction = useAction(candidate);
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
	const [dictatingDraft, setDictatingDraft] = useState(false);
	const [finishing, setFinishing] = useState(false);
	const [interrupting, setInterrupting] = useState(false);
	useLayoutEffect(() => () => current.current?.abort(), []);
	function checkComposerVisible() {
		if (document.hidden) throw new Error("Pi is not visible");
		if (!button.current?.getClientRects().length) throw new Error("Chat no longer visible");
		if (button.current.closest("[data-composer-field]")?.querySelector('[data-composer-chat-mode="on"]'))
			throw new Error("Switch to Pi to use voice");
	}
	function checkAutoSendDraft(preview: string) {
		const value = composer.getValue();
		if (preview ? value.length !== 1 || value[0] !== preview : value.length !== 0)
			throw new Error("Draft changed · voice stopped");
	}
	function interruptAndSend(text: string): Promise<void> | undefined {
		const { feed, overlap } = latest.current;
		const stop = feed?.can.stop?.abort;
		const send = feed?.can.send?.submit;
		const view = feed?.can.read?.view.value as ConversationView | null | undefined;
		const live = view?.docs["pi.live"] as LiveState | undefined;
		if (!stop || !send || !live?.run) return;

		// Capture only the finalized dictation. Stop may return queued messages to this draft while we wait.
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
		if (hold.kind !== "ready" || (useCandidate && !candidate)) return;
		resumeIn = undefined;
		const speech = hold.held.plain;
		const insertIntoDraft = composer.getValue().length > 0;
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
		setDictatingDraft(insertIntoDraft);
		setStop(() => () => controller.abort());
		let pending = Promise.resolve();
		let parts: string[] = [];
		function fail(message: string) {
			if (signal.aborted) return;
			controller.abort();
			setError(message);
		}
		let preview = "";
		let opening = false;
		let keepListening = true;
		let queued = 0;
		let partial: { bytes: number; text: string } | undefined;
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
		const emit = (pcm: Uint8Array, kind: Parameters<SpeechUpdate>[1], recognized?: string) => {
			if (kind === "preview" && (queued || insertIntoDraft)) return;
			queued++;
			pending = pending
				.then(async () => {
					if (signal.aborted || opening) return;
					let phrase = "";
					if (recognized !== undefined) phrase = recognized;
					else if (partial?.bytes === pcm.length) phrase = partial.text;
					else if (pcm.length) {
						const result = await action.overlap((ctx) => speech.transcribe({ pcm }, ctx));
						if (signal.aborted) return;
						if (result.kind !== "done") throw new Error("Pi received audio, but could not transcribe it");
						phrase = result.value;
					}
					partial = kind === "preview" ? { bytes: pcm.length, text: phrase } : undefined;
					const text = [...parts, phrase].join(" ").trim();
					if (kind === "segment" && phrase) parts.push(phrase);
					if (kind === "final") parts = [];
					if (!text && kind !== "final") return;
					checkComposerVisible();
					if (insertIntoDraft) {
						if (kind === "final" && text && !composer.insert(text, { at: "caret", space: true }))
							throw new Error("Could not insert dictation into the draft");
						return;
					}
					checkAutoSendDraft(preview);
					if (text !== preview && !composer.insert(text, { at: { start: 0, end: preview.length } }))
						throw new Error("Check your draft");
					preview = text;
					if (kind !== "final" || !text) return;
					checkAutoSendDraft(text);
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
						const interrupted = interruptAndSend(text);
						if (interrupted) await interrupted;
						else composer.submit();
					}
					preview = "";
				})
				.catch((reason) => fail(reason.message))
				.finally(() => {
					queued--;
				});
		};
		try {
			checkComposerVisible();
		} catch (reason) {
			fail(String(reason));
			return;
		}
		try {
			const id = candidate ? uuidv7() : undefined;
			const capture =
				candidate && id
					? candidateCapture(
							signal,
							async (command, pcm) => {
								const result = await candidateAction.overlap((ctx) =>
									candidate.plain.audio({ id, command, pcm }, ctx),
								);
								if (result.kind === "failed") throw new Error(result.error);
								if (result.kind !== "done") throw new Error("Local speech recognition stopped");
								return result.value;
							},
							(text) => emit(new Uint8Array(), "final", text),
							fail,
						)
					: undefined;
			const finish = await listen(signal, emit, level, fail, () => setStarting(false), capture);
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
	let title = "Start listening · auto-send only when the input starts empty";
	if (starting) title = "Cancel microphone startup";
	else if (stop) title = dictatingDraft ? "Stop dictating into draft" : "Stop listening and send";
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
			{hold.kind === "ready" && where.session && resumeIn?.session === where.session && (
				<ResumeVoice session={where.session} conversation={where.conversation} start={start} />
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
				title={useCandidate ? `${title} · Silero + Parakeet` : title}
				disabled={finishing || hold.kind !== "ready" || (useCandidate && !candidate)}
				onClick={starting ? () => current.current?.abort() : (stop ?? start)}
			>
				{icon}
			</IconButton>
		</>
	);
}
