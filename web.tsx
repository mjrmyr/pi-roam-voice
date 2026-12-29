import { IconButton } from "@earendil-works/elanor-react";
import {
	BACKGROUND_CONTEXT,
	defineFacet,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	type SessionId,
	uuidv7,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import {
	Components,
	componentOf,
	pageHold,
	useAction,
	useHeld,
	useHost,
	useLinks,
	useMe,
} from "@earendil-works/pi-roam/v1/web";
import { TitleBarItem, TitleBarView, type TitleBarViewProps } from "@earendil-works/pi-roam/v1/web/chrome";
import { composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { voiceCapture } from "./audio-client.ts";
import { activeVoiceTarget, sendDictationToOriginalChat, VoiceComposer, type VoiceTarget } from "./composer-target.tsx";
import { listen } from "./microphone.ts";
import { LocalSpeech } from "./own.ts";
import { frameSize, sampleRate, speechEndPauseSeconds } from "./speech.ts";
import { UtteranceHooks } from "./utterance-routing.ts";
import styles from "./voice.module.css";
import type { SetupState } from "./voice-setup.ts";

const MICROPHONE_ITEM = "mjrmyr.pi-roam-voice.microphone";

function VoiceTitleBar({ BuiltIn, ...bar }: TitleBarViewProps) {
	const microphone = bar.items.find(({ id }) => id === MICROPHONE_ITEM);
	if (!microphone) return <BuiltIn {...bar} BuiltIn={BuiltIn} />;
	return (
		<BuiltIn
			{...bar}
			BuiltIn={BuiltIn}
			items={bar.items.filter((item) => item !== microphone)}
			account={
				<>
					{bar.form === "phone" ? (
						<span className={styles.phoneMicrophone}>{microphone.node}</span>
					) : (
						microphone.node
					)}
					{bar.account}
				</>
			}
		/>
	);
}

export default defineFacet((_host, self) => {
	const targets = new Set<VoiceTarget>();
	self.contribute(Components, [componentOf(TitleBarView, VoiceTitleBar, { replaces: true })]);
	composerPart(self, {
		slot: "controls",
		part: "mjrmyr.pi-roam-voice.target",
		component: ({ where }) => <VoiceComposer where={where} targets={targets} />,
	});
	pageHold(self, function VoicePage() {
		const me = useMe();
		return me?.kind === "person" && me.owner ? <Dictation key={me.person} targets={targets} /> : null;
	});
});

type Draft = ReturnType<VoiceTarget["composer"]["getValue"]>;

function Dictation({ targets }: { targets: ReadonlySet<VoiceTarget> }) {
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
	const wave = useRef<HTMLSpanElement>(null);
	const current = useRef<AbortController | undefined>(undefined);
	const [stop, setStop] = useState<() => void>();
	const [error, setError] = useState("");
	const [starting, setStarting] = useState(false);
	const [finishing, setFinishing] = useState(false);
	const [interrupting, setInterrupting] = useState(false);
	useLayoutEffect(() => () => current.current?.abort(), []);

	async function start() {
		if (!speech || setup?.phase !== "ready" || document.hidden) return;
		current.current?.abort();
		const controller = new AbortController();
		current.current = controller;
		const { signal } = controller;
		let pending = Promise.resolve();
		let keepListening = true;
		let handover: { session?: SessionId; timeout: ReturnType<typeof setTimeout> } | undefined;
		type PhraseCapture = { phrase?: ReturnType<typeof snapshot> };
		const firstRecording: PhraseCapture = {};
		let recording = firstRecording;
		let expected = snapshot(activeVoiceTarget(targets));
		const phraseEndFrames = Math.ceil((speechEndPauseSeconds * sampleRate) / frameSize);
		let quietFrames = 0;
		const levels = [0, 0, 0, 0, 0];

		signal.addEventListener("abort", () => {
			clearTimeout(handover?.timeout);
			setStop(undefined);
			setStarting(false);
			setFinishing(false);
			if (current.current === controller) current.current = undefined;
		});
		setError("");
		setStarting(true);
		setStop(() => () => controller.abort());

		function fail(message: string) {
			if (signal.aborted) return;
			controller.abort();
			setError(message);
		}

		function selectedTarget() {
			const target = activeVoiceTarget(targets);
			if (handover && handover.session !== undefined && target?.where.session === handover.session) {
				clearTimeout(handover.timeout);
				handover = undefined;
			}
			return handover ? undefined : target;
		}

		function snapshot(target: VoiceTarget | undefined) {
			return { target, where: target?.where, draft: target?.composer.getValue() ?? [] };
		}

		function captureTarget() {
			const target = selectedTarget();
			return target === expected.target ? expected : snapshot(target);
		}

		function receiveAfterChatSwitch(volume: number): ((text: string) => void) | undefined {
			let receiveNext: ((text: string) => void) | undefined;
			if (volume > 0.008) {
				if (!recording.phrase) recording.phrase = captureTarget();
				else if (quietFrames >= phraseEndFrames) {
					const nextPhrase = captureTarget();
					if (nextPhrase.target !== recording.phrase.target) {
						const nextRecording = { phrase: nextPhrase };
						recording = nextRecording;
						receiveNext = (text) => emit(nextRecording, text);
					}
				}
				quietFrames = 0;
			} else {
				quietFrames++;
			}
			levels.shift();
			levels.push(Math.min(1, Math.max(0, volume - 0.004) * 10));
			const bars = wave.current?.querySelectorAll("i");
			for (const [index, bar] of (bars ?? []).entries()) {
				bar.style.height = `${4 + 8 * levels[index]}px`;
			}
			return receiveNext;
		}

		function checkDraft(target: VoiceTarget | undefined, previous: Draft) {
			const draft = target?.composer.getValue() ?? [];
			if (draft.length !== previous.length || draft.some((part, index) => part !== previous[index]))
				throw new Error("Draft changed · voice stopped");
		}

		function emit(source: PhraseCapture, text: string) {
			const captured = source.phrase ?? (source === recording ? captureTarget() : undefined);
			delete source.phrase;
			if (!captured || !text.trim() || handover) return;
			const { target, draft, where } = captured;
			const canUsePage = () => !document.hidden && target === selectedTarget();
			pending = pending
				.then(async () => {
					if (signal.aborted || document.hidden) return;
					if (canUsePage()) checkDraft(target, draft);
					setError("");
					const routeUtterance =
						draft.length === 0 ? host.usableRegistry(UtteranceHooks)?.value.router : undefined;
					if (routeUtterance) {
						const from = where ?? { workspace: PI_WORKSPACE };
						const route = await routeUtterance({ text, from, signal }, { host, links, canUsePage });
						if (signal.aborted || route.kind === "handled") return;
						if (route.kind === "show-message") {
							setError(`${route.message} Say the full request again.`);
							return;
						}
					}
					if (!canUsePage()) {
						if (!where || draft.length) {
							setError(
								draft.length
									? "The original draft was left unchanged. Return to that chat to dictate again."
									: "No chat was open when you started speaking. Nothing was sent.",
							);
							return;
						}
						await host.root(
							(context) => sendDictationToOriginalChat(where, text, context),
							withAbortSignal(signal, BACKGROUND_CONTEXT),
						);
						return;
					}
					checkDraft(target, draft);
					if (!target || !where) {
						setError("Open a chat to send dictation.");
						return;
					}
					const { composer } = target;
					if (!composer.insert(text, { at: "caret", space: true }))
						throw new Error("Could not insert dictation into the draft");
					expected = { target, where, draft: [] };
					if (where.session === undefined && keepListening) {
						const eventTarget = new window.EventTarget();
						const opening = {
							session: undefined as SessionId | undefined,
							timeout: setTimeout(() => fail("Session did not open · voice stopped"), 15000),
						};
						handover = opening;
						eventTarget.addEventListener(
							"session",
							(event) => {
								opening.session = (event as CustomEvent<SessionId>).detail;
							},
							{ signal, once: true },
						);
						composer.submit(new CustomEvent("pi:composer-handover", { detail: eventTarget }));
						return;
					}
					const message = composer.getValue();
					const interrupted =
						message.length === 1 && typeof message[0] === "string"
							? target.interruptAndSend(message[0])
							: undefined;
					if (!interrupted) {
						composer.submit();
						return;
					}
					setInterrupting(true);
					try {
						await interrupted;
					} finally {
						setInterrupting(false);
					}
				})
				.catch((reason) => fail(reason instanceof Error ? reason.message : String(reason)));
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
				(text) => emit(firstRecording, text),
				fail,
				receiveAfterChatSwitch,
			);
			const finish = await listen(signal, capture, fail, () => setStarting(false));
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
			<div
				className={styles.feedback}
				hidden={
					!confirmSetup &&
					!installing &&
					setup?.phase !== "failed" &&
					setup?.phase !== "unsupported" &&
					!interrupting &&
					!error
				}
			>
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
			</div>
			<TitleBarItem id={MICROPHONE_ITEM}>
				<IconButton
					type="button"
					className={styles.microphone}
					hierarchy="tertiary"
					aria-pressed={!!stop}
					aria-label={title}
					title={title}
					disabled={finishing || !speech || (!needsSetup && setup?.phase !== "ready")}
					onMouseDown={(event) => event.preventDefault()}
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
			</TitleBarItem>
		</>
	);
}
