import { Button, Stack, TextArea } from "@earendil-works/elanor-react";
import { type FacetSelf, Translations } from "@earendil-works/pi-roam/v1";
import { ErrorLine, SwitchRow, useAction, useMessages, ValueRow } from "@earendil-works/pi-roam/v1/web";
import {
	PreferenceChoice,
	type PreferenceControlProps,
	preferenceView,
	usePreference,
} from "@earendil-works/pi-roam/v1/web/preferences";
import { useState } from "react";
import { PauseBeforeSending, pauseChoices } from "./pause.ts";
import { voicePlugin } from "./plugin.ts";
import { StopPhrases, UseStopPhrases } from "./stop-phrases.ts";

const messages = voicePlugin.messages({
	en: {
		group: "Voice dictation",
		pause: "Pause before sending",
		description: "How long to wait after you stop speaking. Applies the next time you turn on the mic.",
		useStopPhrases: "Use stop phrases",
		useStopPhrasesHint: "When on, only a stop phrase interrupts Pi. Other dictation works like pressing Send.",
		stopPhrases: "Stop phrases",
		stopPhrasesHint: "One phrase per line. Say a phrase on its own while Pi is working to stop it.",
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
		preference: UseStopPhrases,
		title: messages.message("useStopPhrases"),
		group: messages.message("group"),
		description: messages.message("useStopPhrasesHint"),
		component: StopPhrasesSwitch,
	});
	preferenceView(self, {
		preference: StopPhrases,
		title: messages.message("stopPhrases"),
		group: messages.message("group"),
		description: messages.message("stopPhrasesHint"),
		component: StopPhrasesEditor,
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

function StopPhrasesSwitch(props: PreferenceControlProps) {
	const [enabled, setEnabled] = usePreference(UseStopPhrases);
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

function StopPhrasesEditor(props: PreferenceControlProps) {
	const [phrases, setPhrases] = usePreference(StopPhrases);
	const [draft, setDraft] = useState<string>();
	const save = useAction();
	const { t } = useMessages(messages);
	const saved = phrases.join("\n");
	const text = draft ?? saved;
	async function savePhrases() {
		const next = [
			...new Set(
				text
					.split("\n")
					.map((line) => line.trim())
					.filter(Boolean),
			),
		];
		const result = await save.run((ctx) => setPhrases(next, ctx));
		if (result.kind === "done") setDraft(undefined);
	}
	return (
		<>
			<ValueRow
				{...props}
				control={
					<Stack gap="xSmall">
						<TextArea
							aria-label={props.label}
							rows={3}
							value={text}
							disabled={save.pending}
							onValueChange={setDraft}
						/>
						<Button type="button" disabled={save.pending || text === saved} onClick={savePhrases}>
							{t("save")}
						</Button>
					</Stack>
				}
			/>
			<ErrorLine text={save.error} />
		</>
	);
}
