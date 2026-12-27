import { plugin } from "@earendil-works/pi-roam/v1/web";
export type VoiceDestination = {
	update: (text: string, final: boolean) => void;
	cancel: AbortSignal;
	listening: (active: boolean) => void;
	error: (message: string) => void;
	shortcut: (event: KeyboardEvent) => boolean;
};
export const CommandMicrophone = plugin("km.voice").component<VoiceDestination>("command-microphone");
