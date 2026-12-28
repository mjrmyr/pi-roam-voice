/** The `release` branch's commit they are in (v0.2.0, from 73ac44f1bdf9a855eb6e578b295ac4129e87b6ff). */
const COMMIT = "528bc0edfc2f59181224c3976e2149689a624104";

/** Their length and sha256, by their name (`executableName`). */
const FILES: Readonly<Record<string, { size: number; sha256: string }>> = {
	"pi-speech-darwin-arm64": {
		size: 5_247_520,
		sha256: "74b76deab37b8144e058fdeac2f3c0d4088d5a81a1b843e7ee05f8658fcbeaf3",
	},
	"pi-speech-darwin-x64": {
		size: 5_649_344,
		sha256: "42b932b269301e540fd4b324c54265a5ee6c5a632e4d939b41e26fc0f0647480",
	},
	"pi-speech-linux-arm64": {
		size: 5_379_536,
		sha256: "6c3f47b2f9faaf23b97d2e3728584dd264298d4d5747456c1c23720108fc9f30",
	},
	"pi-speech-linux-x64": {
		size: 6_113_256,
		sha256: "8f564fcf2f401bce6719d6d41fbcc6d463c518d79bfba6803264ad5d2e57cbfd",
	},
};

/** Where file `name` is fetched and what it must be; none for a system there is no file for. */
export function downloadOf(name: string) {
	const file = Object.hasOwn(FILES, name) ? FILES[name] : undefined;
	return file && { url: `https://raw.githubusercontent.com/badlogic/pi-roam-voice/${COMMIT}/bin/${name}`, ...file };
}
