import { type FacetSelf, Translations } from "@earendil-works/pi-roam/v1";
import {
	PreferenceChoice,
	type PreferenceControlProps,
	preferenceView,
	usePreference,
} from "@earendil-works/pi-roam/v1/web/preferences";
import { PauseBeforeSending, pauseChoices } from "./pause.ts";
import { voicePlugin } from "./plugin.ts";

const messages = voicePlugin.messages({
	en: {
		group: "Voice dictation",
		pause: "Pause before sending",
		description: "How long to wait after you stop speaking. Applies the next time you turn on the mic.",
	},
});

export function registerPausePicker(self: FacetSelf) {
	self.contribute(Translations, messages.translations);
	preferenceView(self, {
		preference: PauseBeforeSending,
		title: messages.message("pause"),
		group: messages.message("group"),
		description: messages.message("description"),
		component: PausePicker,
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
