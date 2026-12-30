import { IconButton } from "@earendil-works/elanor-react";
import { uuidv7 } from "@earendil-works/pi-roam/v1";
import { useAction, useHeld, useMe } from "@earendil-works/pi-roam/v1/web";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { voiceCapture } from "./audio-client.ts";
import type { DictationProps } from "./contract.web.ts";
import { listen } from "./microphone.ts";
import { LocalSpeech } from "./own.ts";
import { PauseBeforeSending } from "./pause.ts";
import styles from "./voice.module.css";
import type { SetupState } from "./voice-setup.ts";

export function VoiceDictationControl(props: DictationProps) {
	const me = useMe();
	if (me?.kind !== "person" || !me.owner) return null;
	return <DictationControl {...props} />;
}

type DictationControlProps = {
	target: DictationProps["target"];
	onPhrase: (text: string, signal: AbortSignal, stopListening: () => void) => void | Promise<void>;
};

export function DictationControl({ target, onPhrase }: DictationControlProps) {
	const latestPhrase = useRef(onPhrase);
	useLayoutEffect(() => {
		latestPhrase.current = onPhrase;
	}, [onPhrase]);
	const [pauseSeconds] = usePreference(PauseBeforeSending);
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
	const button = useRef<HTMLButtonElement>(null);
	const current = useRef<AbortController | undefined>(undefined);
	const [stop, setStop] = useState<() => void>();
	const [error, setError] = useState("");
	const [starting, setStarting] = useState(false);
	const [finishing, setFinishing] = useState(false);
	useLayoutEffect(() => () => current.current?.abort(), []);
	function checkTargetVisible() {
		if (document.hidden) throw new Error("Pi is not visible");
		if (!button.current?.getClientRects().length)
			throw new Error(target === "chat" ? "Chat no longer visible" : "Note no longer visible");
		if (
			target === "chat" &&
			button.current.closest("[data-composer-field]")?.querySelector('[data-composer-chat-mode="on"]')
		)
			throw new Error("Switch to Pi to use voice");
	}
	async function start() {
		if (!speech || setup?.phase !== "ready") return;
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
		function stopListening() {
			controller.abort();
		}
		function fail(message: string) {
			if (signal.aborted) return;
			controller.abort();
			setError(message);
		}
		let focusedWidget: Element | undefined;
		function rememberFocusedWidget() {
			if (!document.hasFocus()) return;
			const active = document.activeElement;
			focusedWidget = active?.matches("iframe[data-html-widgets-frame]") ? active : undefined;
		}
		function stopIfBackgrounded() {
			if (!document.hidden) {
				if (!document.hasFocus() && focusedWidget && !focusedWidget.isConnected) {
					focusedWidget = undefined;
					button.current?.focus({ preventScroll: true });
				}
				if (document.hasFocus()) {
					rememberFocusedWidget();
					return;
				}
			}
			fail("Voice stopped because Pi went into the background");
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
					stopIfBackgrounded();
					if (signal.aborted) return;
					checkTargetVisible();
					await latestPhrase.current(text, signal, stopListening);
				})
				.catch((reason) => fail(reason.message));
		}
		try {
			checkTargetVisible();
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
			document.addEventListener("visibilitychange", stopIfBackgrounded, { signal });
			window.addEventListener("blur", rememberFocusedWidget, { signal });
			const focusCheck = window.setInterval(stopIfBackgrounded, 250);
			signal.addEventListener("abort", () => window.clearInterval(focusCheck), { once: true });
			stopIfBackgrounded();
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
	let title = target === "chat" ? "Start listening · sends the draft with your dictation" : "Dictate into note";
	if (needsSetup) title = "Set up local voice";
	else if (installing) title = "Installing local voice";
	else if (setup?.phase !== "ready") title = "Local voice unavailable";
	if (starting) title = "Cancel microphone startup";
	else if (stop) title = target === "chat" ? "Stop listening and send" : "Stop dictation";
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
