import { Composer, IconButton } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, defineFacet, type SessionId } from "@earendil-works/pi-roam/v1";
import type { MentionWhere } from "@earendil-works/pi-roam/v1/mentions";
import { Components, componentOf, useAction, useHeld, useMe } from "@earendil-works/pi-roam/v1/web";
import { useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
import { type ComposerButtonProps, composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { type CaptureTrace, VoiceCaptureTrace } from "./capture-trace.ts";
import { CommandMicrophone, type VoiceDestination } from "./contract.web.ts";
import { listen } from "./microphone.ts";
import { Speech } from "./own.ts";
import type { SpeechUpdate } from "./speech.ts";
import styles from "./voice.module.css";

export default defineFacet((_host, self) => {
	self.contribute(Components, [componentOf(CommandMicrophone, Commands)]);
	composerPart(self, { slot: "controls", part: "km.voice.microphone", component: VoiceControl });
});
function VoiceControl({ where }: ComposerButtonProps) {
	const me = useMe();
	if (me?.kind !== "person" || !me.owner) return null;
	return <Dictation key={where.conversation ?? where.workspace} where={where} />;
}
function Commands(destination: VoiceDestination) {
	const me = useMe();
	return me?.kind === "person" && me.owner ? (
		<Microphone destination={destination} composer={undefined} where={undefined} />
	) : null;
}
function Dictation({ where }: { where: MentionWhere }) {
	const composer = Composer.useActions();
	return <Microphone destination={undefined} composer={composer} where={where} />;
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
function Microphone({
	destination,
	composer,
	where,
}: {
	destination: VoiceDestination | undefined;
	where: MentionWhere | undefined;
	composer: ReturnType<typeof Composer.useActions> | undefined;
}) {
	const hold = useHeld(Speech, {}, [] as const);
	const traceHold = useHeld(
		VoiceCaptureTrace,
		!destination && /iPhone|iPad/.test(navigator.userAgent) ? {} : undefined,
		[] as const,
	);
	const action = useAction(hold.kind === "ready" ? hold.held : undefined);
	const latest = useRef(destination);
	useLayoutEffect(() => {
		latest.current = destination;
	});
	const wave = useRef<HTMLSpanElement>(null);
	const button = useRef<HTMLButtonElement>(null);
	const current = useRef<AbortController | undefined>(undefined);
	const [stop, setStop] = useState<() => void>();
	const [error, setError] = useState("");
	const [dictatingDraft, setDictatingDraft] = useState(false);
	const [finishing, setFinishing] = useState(false);
	useLayoutEffect(() => () => current.current?.abort("composer-unmounted"), []);
	useLayoutEffect(() => {
		if (!destination) return;
		function toggle(event: KeyboardEvent) {
			if (event.defaultPrevented || event.isComposing || !latest.current?.shortcut(event) || document.hidden) return;
			event.preventDefault();
			if (event.repeat) return;
			if (stop) stop();
			else if (hold.kind === "ready") void start();
			else latest.current.error("Speech recognition is not ready yet.");
		}
		window.addEventListener("keydown", toggle, true);
		return () => {
			window.removeEventListener("keydown", toggle, true);
		};
	});
	function checkDestination() {
		if (document.hidden) throw new Error("Pi is not visible");
		if (!composer) return;
		if (!button.current?.getClientRects().length) throw new Error("Chat no longer visible");
		if (button.current.closest("[data-composer-field]")?.querySelector('[data-composer-chat-mode="on"]'))
			throw new Error("Switch to Pi to use voice");
	}
	function checkAutoSendDraft(preview: string) {
		const value = composer?.getValue();
		if (value && (preview ? value.length !== 1 || value[0] !== preview : value.length !== 0))
			throw new Error("Draft changed · voice stopped");
	}
	async function start() {
		if (hold.kind !== "ready") return;
		const trace: CaptureTrace = (event) => {
			if (traceHold.kind === "ready")
				void traceHold.held.plain.record({ event }, BACKGROUND_CONTEXT).catch(() => {});
		};
		trace("started");
		resumeIn = undefined;
		const speech = hold.held.plain;
		const insertIntoDraft = (composer?.getValue().length ?? 0) > 0;
		active?.abort("another-recording-started");
		const controller = new AbortController();
		active = current.current = controller;
		if (destination)
			destination.cancel.addEventListener("abort", () => controller.abort(), { signal: controller.signal });
		const { signal } = controller;
		signal.addEventListener("abort", () => {
			const reason: unknown = signal.reason;
			if (reason === "composer-unmounted" || reason === "mic-tapped-again" || reason === "another-recording-started")
				trace(reason);
			trace("stopped");
			latest.current?.listening(false);
			setStop(undefined);
			setFinishing(false);
			if (active === controller) active = undefined;
		});

		latest.current?.listening(true);
		setError("");
		setDictatingDraft(insertIntoDraft);
		setStop(() => () => controller.abort("mic-tapped-again"));
		let pending = Promise.resolve();
		let parts: string[] = [];
		function fail(message: string) {
			if (signal.aborted) return;
			trace("failed");
			controller.abort();
			if (latest.current) latest.current.error(message);
			else setError(message);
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
		const emit: SpeechUpdate = (pcm, kind) => {
			if (kind === "preview" && (queued || insertIntoDraft)) return;
			queued++;
			pending = pending
				.then(async () => {
					if (signal.aborted || opening) return;
					let phrase = "";
					if (partial?.bytes === pcm.length) phrase = partial.text;
					else if (pcm.length) {
						trace("transcribing");
						const result = await action.overlap((ctx) => speech.transcribe({ pcm }, ctx));
						if (signal.aborted) return;
						if (result.kind !== "done")
							throw new Error("Pi received audio, but Parakeet could not transcribe it");
						trace("transcription-returned");
						phrase = result.value;
					}
					partial = kind === "preview" ? { bytes: pcm.length, text: phrase } : undefined;
					const text = [...parts, phrase].join(" ").trim();
					if (kind === "segment" && phrase) parts.push(phrase);
					if (kind === "final") parts = [];
					if (composer && kind === "final" && !text && pcm.length)
						setError("Pi received audio, but recognized no words");
					else if (composer && text) setError("");
					if (!text && kind !== "final") return;
					checkDestination();
					if (!composer) {
						latest.current?.update(text, kind === "final");
						return;
					}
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
					if (where?.session === undefined && keepListening) {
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
					} else composer.submit();
					preview = "";
				})
				.catch((reason) => fail(reason.message))
				.finally(() => {
					queued--;
				});
		};
		try {
			checkDestination();
		} catch (reason) {
			fail(String(reason));
			return;
		}
		try {
			const finish = await listen(signal, emit, level, fail, trace);
			if (!finish || signal.aborted) return;
			function stopWhenHidden() {
				if (document.hidden) {
					trace("going-background");
					fail("Voice stopped because Pi went into the background");
				}
			}
			document.addEventListener("visibilitychange", stopWhenHidden, { signal });
			stopWhenHidden();
			if (signal.aborted) return;
			if (destination) return;
			setStop(() => () => {
				keepListening = false;
				setFinishing(true);
				finish();
				void pending.then(() => controller.abort("mic-tapped-again"));
			});
		} catch {
			trace("capture-error");
			fail("Check microphone access");
		}
	}
	const title = destination
		? stop
			? "Stop kaeno listening"
			: "Start kaeno listening"
		: stop
			? dictatingDraft
				? "Stop dictating into draft"
				: "Stop listening and send"
			: "Start listening · auto-send only when the input starts empty";
	const icon = stop ? (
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
	if (destination)
		return (
			<button
				type="button"
				className={styles.command}
				aria-label={title}
				aria-pressed={!!stop}
				title={title}
				disabled={hold.kind !== "ready"}
				onClick={stop ?? start}
			>
				{icon}
				{stop ? "Listening" : "Start listening"}
				{stop && <span className={styles.stop} aria-hidden="true" />}
			</button>
		);
	return (
		<>
			{hold.kind === "ready" && where?.session && resumeIn?.session === where.session && (
				<ResumeVoice session={where.session} conversation={where.conversation} start={start} />
			)}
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
				disabled={finishing || hold.kind !== "ready"}
				onClick={stop ?? start}
			>
				{icon}
			</IconButton>
		</>
	);
}
