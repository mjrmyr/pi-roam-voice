import { Button, Field, Stack, TextArea } from "@earendil-works/elanor-react";
import { type Context, type FacetSelf, Translations } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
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
		stopPhrasesHint: "Say a phrase on its own while Pi is working to stop it.",
		phraseCount: (count: number) => (count === 1 ? "1 phrase" : `${count} phrases`),
		editHint: "One phrase per line",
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
	const saved = phrases.join("\n");
	const [text, setText] = useState(saved);
	const save = useAction();
	const { t } = useMessages(messages);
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
		if (result.kind === "done") close();
	}
	return (
		<SheetFrame title={title} onClose={close}>
			<Stack align="stretch" gap="small">
				<Field.Root>
					<Field.Label>{t("editHint")}</Field.Label>
					<TextArea rows={5} value={text} readOnly={save.pending} onValueChange={setText} />
				</Field.Root>
				<ErrorLine text={save.error} />
				<Stack align="end">
					<Stack direction="row" gap="xSmall">
						<Button type="button" hierarchy="secondary" disabled={save.pending} onClick={close}>
							{t("cancel")}
						</Button>
						<Button type="button" disabled={text === saved} pending={save.pending} onClick={savePhrases}>
							{t("save")}
						</Button>
					</Stack>
				</Stack>
			</Stack>
		</SheetFrame>
	);
}
