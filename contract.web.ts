import { plugin } from "@earendil-works/pi-roam/v1/web";

export type DictationProps = {
	target: "chat" | "note";
	onPhrase: (text: string, signal: AbortSignal) => void | Promise<void>;
};

export const VoiceDictation = plugin("mjrmyr.pi-roam-voice").component<DictationProps>("dictation");
