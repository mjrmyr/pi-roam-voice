import { Button, IconButton, Input, Stack } from "@earendil-works/elanor-react";
import { type Context, type FacetSelf, type Preference, Translations } from "@earendil-works/pi-roam/v1";
import {
	DeleteIcon,
	ErrorLine,
	RowList,
	SheetFrame,
	SwitchRow,
	useAction,
	useMessages,
	useSheet,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import {
	PreferenceChoice,
	type PreferenceControlProps,
	preferenceView,
	usePreference,
} from "@earendil-works/pi-roam/v1/web/preferences";
import { useState } from "react";
import { WhenPiIsWorking } from "./busy-dictation.ts";
import { KeepMicOnAfterSending } from "./keep-mic-on.ts";
import { PauseBeforeSending, pauseChoices } from "./pause.ts";
import { voicePlugin } from "./plugin.ts";
import { matchesStopPhrase, StopPhrases, UseStopPhrases } from "./stop-phrases.ts";

const messages = voicePlugin.messages({
	en: {
		group: "Voice dictation",
		pause: "Pause before sending",
		description: "How long to wait after you stop speaking. Applies the next time you turn on the mic.",
		keepMicOn: "Keep mic on after sending",
		keepMicOnHint: "Turn off to stop listening after one dictated chat message.",
		whenPiIsWorking: "When Pi is working",
		whenPiIsWorkingHint: "Choose how to send dictated text while Pi is working.",
		stopAndSend: "Stop and send",
		sendNormally: "Send normally",
		useStopPhrases: "Use stop phrases",
		useStopPhrasesHint: "Say a stop phrase on its own to stop Pi without sending a message.",
		stopPhrases: "Stop phrases",
		stopPhrasesHint: "Say a phrase on its own while Pi is working to stop it.",
		phraseCount: (count: number) => (count === 1 ? "1 phrase" : `${count} phrases`),
		newPhrase: "New stop phrase",
		addPhrase: "Add",
		removePhrase: (phrase: string) => `Remove ${phrase}`,
		emptyPhrases: "No stop phrases",
		cancel: "Cancel",
		save: "Save",
	},
});

export function registerVoicePreferences(self: FacetSelf) {
	self.contribute(Translations, messages.translations);
	preferenceView(self, {
		preference: PauseBeforeSending,
		title: messages.message("pause"),
		group: messages.message("group"),
		description: messages.message("description"),
		component: PausePicker,
	});
	preferenceView(self, {
		preference: KeepMicOnAfterSending,
		title: messages.message("keepMicOn"),
		group: messages.message("group"),
		description: messages.message("keepMicOnHint"),
		component: (props) => <VoiceSwitch {...props} preference={KeepMicOnAfterSending} />,
	});
	preferenceView(self, {
		preference: WhenPiIsWorking,
		title: messages.message("whenPiIsWorking"),
		group: messages.message("group"),
		description: messages.message("whenPiIsWorkingHint"),
		component: BusyDictationPicker,
	});
	preferenceView(self, {
		preference: UseStopPhrases,
		title: messages.message("useStopPhrases"),
		group: messages.message("group"),
		description: messages.message("useStopPhrasesHint"),
		component: (props) => <VoiceSwitch {...props} preference={UseStopPhrases} />,
	});
	preferenceView(self, {
		preference: StopPhrases,
		title: messages.message("stopPhrases"),
		group: messages.message("group"),
		description: messages.message("stopPhrasesHint"),
		component: StopPhrasesRow,
	});
}

function PausePicker(props: PreferenceControlProps) {
	const [value, set] = usePreference(PauseBeforeSending);
	return (
		<PreferenceChoice
			{...props}
			value={value}
			onPick={set}
			options={pauseChoices.map((seconds) => ({ value: seconds, label: `${seconds} s` }))}
		/>
	);
}

function BusyDictationPicker(props: PreferenceControlProps) {
	const [value, set] = usePreference(WhenPiIsWorking);
	const { t } = useMessages(messages);
	return (
		<PreferenceChoice
			{...props}
			value={value}
			onPick={set}
			options={[
				{ value: "stop-and-send", label: t("stopAndSend") },
				{ value: "send-normally", label: t("sendNormally") },
			]}
		/>
	);
}

function VoiceSwitch({ preference, ...props }: PreferenceControlProps & { preference: Preference<boolean> }) {
	const [enabled, setEnabled] = usePreference(preference);
	const save = useAction();
	return (
		<>
			<SwitchRow
				{...props}
				checked={enabled}
				disabled={save.pending}
				onChange={(next) => void save.run((ctx) => setEnabled(next, ctx))}
			/>
			<ErrorLine text={save.error} />
		</>
	);
}

function StopPhrasesRow(props: PreferenceControlProps) {
	const [phrases, setPhrases] = usePreference(StopPhrases);
	const sheet = useSheet();
	const { t } = useMessages(messages);
	return (
		<>
			<ValueRow {...props} value={t("phraseCount", phrases.length)} onChoose={() => sheet.open("stop-phrases")} />
			{sheet.isOpen("stop-phrases") && (
				<StopPhrasesEditor title={props.label} phrases={phrases} setPhrases={setPhrases} close={sheet.close} />
			)}
		</>
	);
}

function StopPhrasesEditor({
	title,
	phrases,
	setPhrases,
	close,
}: {
	readonly title: string;
	readonly phrases: readonly string[];
	readonly setPhrases: (phrases: string[], context: Context) => Promise<void>;
	readonly close: () => void;
}) {
	const [draft, setDraft] = useState(phrases);
	const [input, setInput] = useState("");
	const save = useAction();
	const { t } = useMessages(messages);
	const phrase = input.trim();
	const canAdd = matchesStopPhrase(phrase, [phrase]) && !matchesStopPhrase(phrase, draft);
	const nextPhrases = canAdd ? [...draft, phrase] : [...draft];
	const edited = nextPhrases.length !== phrases.length || nextPhrases.some((item, index) => item !== phrases[index]);
	async function savePhrases() {
		const result = await save.run((ctx) => setPhrases(nextPhrases, ctx));
		if (result.kind === "done") close();
	}
	return (
		<SheetFrame title={title} onClose={close}>
			<Stack align="stretch" gap="small">
				{draft.length ? (
					<RowList>
						{draft.map((item) => (
							<ValueRow
								key={item}
								label={item}
								control={
									<IconButton
										aria-label={t("removePhrase", item)}
										disabled={save.pending}
										onClick={() => setDraft(draft.filter((phrase) => phrase !== item))}
									>
										<DeleteIcon />
									</IconButton>
								}
							/>
						))}
					</RowList>
				) : (
					<p>{t("emptyPhrases")}</p>
				)}
				<form
					onSubmit={(event) => {
						event.preventDefault();
						if (!canAdd || save.pending) return;
						setDraft(nextPhrases);
						setInput("");
					}}
				>
					<Stack direction="row" align="center" gap="xSmall">
						<Input
							aria-label={t("newPhrase")}
							placeholder={t("newPhrase")}
							value={input}
							readOnly={save.pending}
							onValueChange={setInput}
						/>
						<Button type="submit" hierarchy="secondary" disabled={!canAdd || save.pending}>
							{t("addPhrase")}
						</Button>
					</Stack>
				</form>
				<ErrorLine text={save.error} />
				<Stack align="end">
					<Stack direction="row" gap="xSmall">
						<Button type="button" hierarchy="secondary" disabled={save.pending} onClick={close}>
							{t("cancel")}
						</Button>
						<Button type="button" disabled={!edited} pending={save.pending} onClick={savePhrases}>
							{t("save")}
						</Button>
					</Stack>
				</Stack>
			</Stack>
		</SheetFrame>
	);
}
